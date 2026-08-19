// 把 poetry.db 导出为可静态托管（GitHub Pages）的数据文件，前端无需服务器即可读诗。
//   public/data/index.json.gz      搜索/作者/悬停索引（列式）：ids、titles、authorIdx、firstLine；authors、dynasties 表
//   public/data/daily.json         每日一诗候选池（名家名篇 id 列表），前端用同样的日期哈希取当天一首
//   public/data/p/<id>>10>.json.gz 诗文分片（每片 1024 个 id）：{ id: [title, authorIdx, type, lines] }
// 所有 .gz 由前端用 DecompressionStream('gzip') 解压。
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = process.env.POETRY_DB || path.join(ROOT, 'data', 'poetry.db');
const OUT = path.join(ROOT, 'public', 'data');
const SHARD_BITS = 10;

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const gz = (obj) => gzipSync(Buffer.from(JSON.stringify(obj)), { level: 9 });

function parseContent(raw) {
  try { const arr = JSON.parse(raw); if (Array.isArray(arr)) return arr.map(s => String(s).trim()).filter(Boolean); } catch { /* 非 JSON */ }
  return String(raw).split(/\n+/).map(s => s.trim()).filter(Boolean);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUT, 'p'), { recursive: true });

// ---- 作者 / 朝代 / 体裁 ----
const dynasties = db.prepare('select id, name from dynasties_zh_hans').all();
const dynNames = ['其他', ...dynasties.map(d => d.name).filter(n => n !== '其他')];
const dynIdxById = new Map(dynasties.map(d => [d.id, dynNames.indexOf(d.name)]));
const types = new Map(db.prepare('select id, name from poetry_types_zh_hans').all().map(t => [t.id, t.name]));

const authorRows = db.prepare('select a.id, a.name, a.dynasty_id, (select count(*) from poems_zh_hans p where p.author_id=a.id) n from authors_zh_hans a').all();
// authorIdx 0 = 佚名
const authors = [['佚名', 0, 0]];
const authorIdxById = new Map();
for (const a of authorRows) {
  authorIdxById.set(a.id, authors.length);
  authors.push([a.name, dynIdxById.get(a.dynasty_id) ?? 0, a.n]);
}

// ---- 遍历全部诗 ----
const rows = db.prepare('select id, title, content, type_id, author_id from poems_zh_hans order by id').all();
const N = rows.length;
const ids = new Array(N), titles = new Array(N), aIdx = new Array(N), first = new Array(N);
let shard = null, shardKey = -1, shardCount = 0, bytes = 0;
const flush = () => {
  if (!shard) return;
  const buf = gz(shard);
  writeFileSync(path.join(OUT, 'p', `${shardKey}.json.gz`), buf);
  bytes += buf.length; shardCount++;
};
rows.forEach((r, i) => {
  const lines = parseContent(r.content);
  const ai = r.author_id ? (authorIdxById.get(r.author_id) ?? 0) : 0;
  if (ai === 0) authors[0][2]++;
  ids[i] = r.id; titles[i] = r.title || ''; aIdx[i] = ai; first[i] = lines[0] || '';
  const key = r.id >> SHARD_BITS;
  if (key !== shardKey) { flush(); shard = {}; shardKey = key; }
  shard[r.id] = [r.title || '', ai, types.get(r.type_id) || '其他', lines];
});
flush();
console.log(`诗文分片 ${shardCount} 个，共 ${(bytes / 1048576).toFixed(1)} MB`);

// ids 升序 → 差分编码（前端累加还原），体积从 0.8MB 降到 10KB
const idsDelta = ids.map((v, i) => (i ? v - ids[i - 1] : v));
const index = { total: N, dynasties: dynNames, authors, idsDelta, titles, authorIdx: aIdx };
const idxBuf = gz(index);
writeFileSync(path.join(OUT, 'index.json.gz'), idxBuf);
console.log(`索引 index.json.gz ${(idxBuf.length / 1048576).toFixed(1)} MB（${N} 首，${authors.length} 位作者）`);
// 首句单独一份（搜索结果 / 作者列表预览用），体积较大，前端按需加载
const firstBuf = gz(first);
writeFileSync(path.join(OUT, 'first.json.gz'), firstBuf);
console.log(`首句 first.json.gz ${(firstBuf.length / 1048576).toFixed(1)} MB`);

// ---- 每日一诗候选池（与 server/db.js 保持一致）----
const FAMOUS = ['李白', '杜甫', '白居易', '王维', '李商隐', '杜牧', '孟浩然', '王昌龄', '李贺', '刘禹锡', '柳宗元', '韩愈', '岑参', '高适', '王之涣', '贺知章', '张九龄', '王勃', '陈子昂', '崔颢', '张继', '韦应物', '元稹', '贾岛', '孟郊', '李益', '卢纶', '钱起', '温庭筠', '韦庄', '李煜', '冯延巳',
  '苏轼', '辛弃疾', '李清照', '陆游', '欧阳修', '王安石', '柳永', '晏殊', '晏几道', '秦观', '周邦彦', '姜夔', '黄庭坚', '范仲淹', '文天祥', '杨万里', '范成大', '贺铸', '张先', '朱熹', '叶绍翁', '林逋', '梅尧臣', '陈与义', '吴文英', '史达祖', '张孝祥', '岳飞', '朱淑真', '蒋捷', '刘过', '刘克庄',
  '关汉卿', '马致远', '白朴', '张养浩', '王实甫', '乔吉', '张可久', '纳兰性德', '屈原', '曹操', '曹植', '陶渊明', '谢灵运', '阮籍', '谢朓'];
const POOL_TYPES = [11, 12, 13, 14, 17, 20, 21, 30];
const pool = db.prepare(`select p.id, p.content from poems_zh_hans p join authors_zh_hans a on a.id = p.author_id
  where a.name in (${FAMOUS.map(() => '?').join(',')}) and p.type_id in (${POOL_TYPES.join(',')})`).all(...FAMOUS)
  .filter(r => { const n = parseContent(r.content).length; return n >= 2 && n <= 10; })
  .map(r => r.id).sort((a, b) => a - b);
writeFileSync(path.join(OUT, 'daily.json'), JSON.stringify({ pool, total: N }));
console.log(`每日一诗候选池 ${pool.length} 首`);
