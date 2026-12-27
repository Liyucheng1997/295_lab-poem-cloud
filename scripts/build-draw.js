// 生成「抽诗」数据 public/data/draw.json.gz：首页只需要它和一个诗文分片就能显示今日一诗。
//   themes   题材名
//   authors  [[名字, 朝代], ...]
//   poems    { d: id 差分, a: 作者序号, t: 题材位掩码 }  —— 名家作品池（约 4.8 万首）∪ 名篇
//   famous   名篇在 poems 里的下标
//   daily    每日一诗的轮换顺序（诗 id）；一轮之内不重复
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cleanLines, isBroken, cleanTitle } from '../public/text.js';
import { THEMES, THEME_RULES, FAMOUS } from './famous.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const db = new DatabaseSync(process.env.POETRY_DB || path.join(ROOT, 'data', 'poetry.db'), { readOnly: true });

const POETS = ['李白', '杜甫', '白居易', '王维', '李商隐', '杜牧', '孟浩然', '王昌龄', '李贺', '刘禹锡', '柳宗元', '韩愈', '岑参', '高适', '王之涣', '贺知章', '张九龄', '王勃', '陈子昂', '崔颢', '张继', '韦应物', '元稹', '贾岛', '孟郊', '李益', '卢纶', '钱起', '温庭筠', '韦庄', '李煜', '冯延巳',
  '苏轼', '辛弃疾', '李清照', '陆游', '欧阳修', '王安石', '柳永', '晏殊', '晏几道', '秦观', '周邦彦', '姜夔', '黄庭坚', '范仲淹', '文天祥', '杨万里', '范成大', '贺铸', '张先', '朱熹', '叶绍翁', '林逋', '梅尧臣', '陈与义', '吴文英', '史达祖', '张孝祥', '岳飞', '朱淑真', '蒋捷', '刘过', '刘克庄',
  '关汉卿', '马致远', '白朴', '张养浩', '王实甫', '乔吉', '张可久', '纳兰性德', '屈原', '曹操'];
const POOL_TYPES = new Set([11, 12, 13, 14, 17, 20, 21, 30]); // 绝句 律诗 乐府 宋词 五代词 元曲
const DAILY_MAX_LINES = 12;

const han = (s) => s.replace(/[^\u3400-\u9fff]/g, '');
const rows = db.prepare(`select p.id, p.title, p.type_id ty, p.content, a.name author, d.name dynasty
  from poems_zh_hans p left join authors_zh_hans a on a.id = p.author_id left join dynasties_zh_hans d on d.id = a.dynasty_id order by p.id`).all()
  .map((r) => { const raw = JSON.parse(r.content).map((l) => l.trim()).filter(Boolean); const lines = cleanLines(raw); return { ...r, broken: isBroken(raw), author: r.author || '佚名', dynasty: r.dynasty || '其他', title: cleanTitle(r.title), lines, text: han(lines.join('')) }; });
// 数据坑：低编号的全唐诗版本有约 1 万首缺句（见 text.js 的 isBroken），高编号里通常另有完整版。
const complete = (r) => !r.broken;
const byId = new Map(rows.map((r) => [r.id, r]));
const byAuthor = Map.groupBy(rows, (r) => r.author);

// ---- 名篇：人工题材 ----
const mask = new Map(); // id -> 题材位掩码
const famous = new Set();
const missing = [];
THEMES.forEach((theme, bit) => {
  for (const token of FAMOUS[theme].trim().split(/\s+/)) {
    let poem;
    if (/^\d+$/.test(token)) poem = byId.get(Number(token));
    else {
      const [author, piece] = token.split(':');
      const hits = (byAuthor.get(author) || []).filter((r) => r.text.includes(piece));
      // 同一首常有几个版本：先要完整的，再要以该片段开头的、不是整组合并成一篇的
      const rank = (r) => (complete(r) ? 0 : 1000) + (r.text.startsWith(piece) ? 0 : 100) + (r.text.length > 320 ? 10 : 0);
      poem = hits.sort((x, y) => rank(x) - rank(y) || x.id - y.id)[0];
    }
    if (!poem || !complete(poem)) { missing.push(`${theme} ${token}`); continue; }
    famous.add(poem.id);
    mask.set(poem.id, (mask.get(poem.id) || 0) | (1 << bit));
  }
});
if (missing.length) throw new Error('名篇清单里有找不到的条目：\n' + missing.join('\n'));

// ---- 名家作品池：按规则归类 ----
const poets = new Set(POETS);
const broken = /[□■?？{}\[\]〔〕]|（.*缺|残句|句$/; // 缺字、残句不进池
const pool = rows.filter((r) => famous.has(r.id) || (poets.has(r.author) && POOL_TYPES.has(r.ty)
  && complete(r) && r.lines.length >= 2 && r.lines.length <= 10 && r.text.length >= 20 && !/[□■{}]/.test(r.content) && !broken.test(r.title)));
for (const r of pool) {
  if (famous.has(r.id)) continue; // 名篇只用人工标注
  let m = 0;
  for (const [theme, inTitle, inText] of THEME_RULES) {
    const score = (inTitle.test(r.title) ? 2 : 0) + new Set(r.text.match(inText) || []).size;
    if (score >= 2) m |= 1 << THEMES.indexOf(theme);
  }
  mask.set(r.id, m);
}

// ---- 残诗 → 完整版（星空、搜索里点到缺句的版本时，前端用完整版的正文替换）----
const fix = {};
const goodByStart = new Map();
const startKey = (r) => `${r.author}|${r.text.slice(0, 7)}`;
for (const r of rows) if (complete(r)) { const k = startKey(r); if (!goodByStart.has(k)) goodByStart.set(k, []); goodByStart.get(k).push(r); }
let brokenCount = 0;
for (const r of rows) {
  if (complete(r)) continue;
  brokenCount++;
  // 完整版必须比残本长，且残本的每一行都能在里面找到（开头几个字相同即可，容忍异体字）
  const twin = (goodByStart.get(startKey(r)) || []).filter((g) => g.text.length > r.text.length && g.text.length < r.text.length * 3
    && r.lines.filter((l) => g.text.includes(han(l).slice(-3))).length >= r.lines.length * 0.6).sort((x, y) => x.text.length - y.text.length)[0];
  if (twin) fix[r.id] = twin.id;
}
writeFileSync(path.join(ROOT, 'public', 'data', 'fix.json.gz'), gzipSync(JSON.stringify(fix), { level: 9 }));
console.log(`缺句的诗 ${brokenCount} 首，其中 ${Object.keys(fix).length} 首找到完整版`);

// ---- 每日一诗：固定种子洗牌 ----
let seed = 296;
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const daily = pool.filter((r) => famous.has(r.id) && r.lines.length <= DAILY_MAX_LINES).map((r) => r.id);
for (let i = daily.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [daily[i], daily[j]] = [daily[j], daily[i]]; }

const authors = [], authorIdx = new Map();
const idxOf = (r) => { if (!authorIdx.has(r.author)) { authorIdx.set(r.author, authors.length); authors.push([r.author, r.dynasty]); } return authorIdx.get(r.author); };
const out = {
  themes: THEMES, authors,
  poems: { d: pool.map((r, i) => (i ? r.id - pool[i - 1].id : r.id)), a: pool.map(idxOf), t: pool.map((r) => mask.get(r.id) || 0) },
  famous: pool.flatMap((r, i) => (famous.has(r.id) ? [i] : [])),
  daily,
};
const buf = gzipSync(JSON.stringify(out), { level: 9 });
writeFileSync(path.join(ROOT, 'public', 'data', 'draw.json.gz'), buf);
console.log(`抽诗数据 draw.json.gz ${(buf.length / 1024).toFixed(0)} KB：${pool.length} 首，名篇 ${famous.size} 首，每日一诗 ${daily.length} 首一轮，诗人 ${authors.length} 位`);
THEMES.forEach((t, b) => {
  const all = pool.filter((r) => (mask.get(r.id) || 0) & (1 << b));
  console.log(`  ${t}  名篇 ${all.filter((r) => famous.has(r.id)).length}  全部 ${all.length}`);
  if (process.argv.includes('--sample')) for (let k = 0; k < 7; k++) { const r = all[Math.floor(rand() * all.length)]; console.log(`      ${famous.has(r.id) ? '★' : ' '} ${r.author}《${r.title.slice(0, 20)}》${r.lines.slice(0, 2).join('')}`); }
});
if (process.argv.includes('--sample')) console.log([...famous].filter((id) => byId.get(id).text.length > 130 || byId.get(id).text.length % 5 && byId.get(id).text.length % 7).map((id) => byId.get(id)).map((r) => `${r.author}·${r.title.slice(0, 12)}(${r.text.length})`).join(' '));
