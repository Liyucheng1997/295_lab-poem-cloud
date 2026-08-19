// 诗词数据库访问层（只读）。数据来自 chinese-poetry-api v0.6.0 的 poetry.db（SQLite）。
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
export const DB_PATH = process.env.POETRY_DB || path.join(ROOT, 'data', 'poetry.db');

const db = new DatabaseSync(DB_PATH, { readOnly: true });

// 注意：poems 表的 dynasty_id 把全宋诗标成了"唐"，不可靠；以作者表的朝代为准。
const POEM_SELECT = `
  select p.id, p.title, p.content, p.type_id,
         a.id as author_id, a.name as author, a.description as author_desc,
         d.name as dynasty, t.name as type
  from poems_zh_hans p
  left join authors_zh_hans a on a.id = p.author_id
  left join dynasties_zh_hans d on d.id = a.dynasty_id
  left join poetry_types_zh_hans t on t.id = p.type_id`;

const stmtById = db.prepare(`${POEM_SELECT} where p.id = ?`);
const stmtByAuthor = db.prepare(`${POEM_SELECT} where a.name = ? order by p.id limit ? offset ?`);
const stmtCountByAuthor = db.prepare(`select count(*) c from poems_zh_hans p join authors_zh_hans a on a.id = p.author_id where a.name = ?`);
const stmtSearchFts = db.prepare(`
  select p.id, p.title, a.name as author, d.name as dynasty, p.content
  from poems_fts_zh_hans f
  join poems_zh_hans p on p.id = f.rowid
  left join authors_zh_hans a on a.id = p.author_id
  left join dynasties_zh_hans d on d.id = a.dynasty_id
  where poems_fts_zh_hans match ? order by rank limit ?`);
const stmtSearchLike = db.prepare(`
  select p.id, p.title, a.name as author, d.name as dynasty, p.content
  from poems_zh_hans p
  left join authors_zh_hans a on a.id = p.author_id
  left join dynasties_zh_hans d on d.id = a.dynasty_id
  where p.title like ? or a.name = ? or p.content like ? limit ?`);
const stmtAuthorSearch = db.prepare(`select a.name, d.name as dynasty, (select count(*) from poems_zh_hans p where p.author_id=a.id) n from authors_zh_hans a left join dynasties_zh_hans d on d.id=a.dynasty_id where a.name like ? order by n desc limit ?`);

function parseContent(raw) {
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr.map(s => String(s).trim()).filter(Boolean);
  } catch { /* 非 JSON */ }
  return String(raw).split(/\n+/).map(s => s.trim()).filter(Boolean);
}

function shape(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    author: row.author || '佚名',
    author_desc: row.author_desc || null,
    dynasty: row.dynasty || '其他',
    type: row.type || '其他',
    lines: parseContent(row.content),
  };
}

export function getPoem(id) {
  return shape(stmtById.get(id));
}

export function getPoemsByAuthor(name, limit = 50, offset = 0) {
  const total = stmtCountByAuthor.get(name)?.c ?? 0;
  const items = stmtByAuthor.all(name, limit, offset).map(shape);
  return { total, items };
}

export function search(q, limit = 30) {
  q = q.trim();
  if (!q) return [];
  let rows = [];
  // FTS5 trigram 需要至少 3 个字符；短词走 LIKE / 作者精确匹配
  if ([...q].length >= 3) {
    const safe = '"' + q.replace(/"/g, '""') + '"';
    try { rows = stmtSearchFts.all(safe, limit); } catch { rows = []; }
  }
  if (rows.length < limit) {
    const more = stmtSearchLike.all(`%${q}%`, q, `%${q}%`, limit - rows.length);
    const seen = new Set(rows.map(r => r.id));
    for (const r of more) if (!seen.has(r.id)) rows.push(r);
  }
  return rows.map(r => ({ id: r.id, title: r.title, author: r.author || '佚名', dynasty: r.dynasty || '其他', preview: parseContent(r.content).slice(0, 2).join(' ') }));
}

export function searchAuthors(q, limit = 10) {
  return stmtAuthorSearch.all(`%${q.trim()}%`, limit);
}

// ---------- 每日一诗 ----------
// 从 37 万首里纯随机会抽到很多生僻作品，这里先划定一个「名家名篇池」：
// 名家 × 绝句/律诗/词/曲 × 篇幅适中。同一天对所有人结果一致（由日期决定）。
const FAMOUS = ['李白', '杜甫', '白居易', '王维', '李商隐', '杜牧', '孟浩然', '王昌龄', '李贺', '刘禹锡', '柳宗元', '韩愈', '岑参', '高适', '王之涣', '贺知章', '张九龄', '王勃', '陈子昂', '崔颢', '张继', '韦应物', '元稹', '贾岛', '孟郊', '李益', '卢纶', '钱起', '温庭筠', '韦庄', '李煜', '冯延巳',
  '苏轼', '辛弃疾', '李清照', '陆游', '欧阳修', '王安石', '柳永', '晏殊', '晏几道', '秦观', '周邦彦', '姜夔', '黄庭坚', '范仲淹', '文天祥', '杨万里', '范成大', '贺铸', '张先', '朱熹', '叶绍翁', '林逋', '梅尧臣', '陈与义', '吴文英', '史达祖', '张孝祥', '岳飞', '朱淑真', '蒋捷', '刘过', '刘克庄',
  '关汉卿', '马致远', '白朴', '张养浩', '王实甫', '乔吉', '张可久', '纳兰性德', '屈原', '曹操', '曹植', '陶渊明', '谢灵运', '阮籍', '谢朓'];
const POOL_TYPES = [11, 12, 13, 14, 17, 20, 21, 30]; // 五绝 七绝 五律 七律 乐府 宋词 五代词 元曲

let dailyPool = null;
function buildDailyPool() {
  if (dailyPool) return dailyPool;
  const placeholders = FAMOUS.map(() => '?').join(',');
  const rows = db.prepare(`
    select p.id, p.content from poems_zh_hans p join authors_zh_hans a on a.id = p.author_id
    where a.name in (${placeholders}) and p.type_id in (${POOL_TYPES.join(',')})`).all(...FAMOUS);
  dailyPool = rows
    .filter(r => { const n = parseContent(r.content).length; return n >= 2 && n <= 10; })
    .map(r => r.id)
    .sort((a, b) => a - b);
  return dailyPool;
}

function hashStr(s) { // FNV-1a 32bit
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function localDateString(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getDailyPoem(dateStr = localDateString()) {
  const pool = buildDailyPool();
  const idx = hashStr('shiyun:' + dateStr) % pool.length;
  return { date: dateStr, poolSize: pool.length, poem: getPoem(pool[idx]) };
}

export function getRandomPoem(curated = true) {
  if (curated) {
    const pool = buildDailyPool();
    return getPoem(pool[Math.floor(Math.random() * pool.length)]);
  }
  const { c } = db.prepare('select count(*) c from poems_zh_hans').get();
  const row = db.prepare('select id from poems_zh_hans limit 1 offset ?').get(Math.floor(Math.random() * c));
  return getPoem(row.id);
}

export function stats() {
  const poems = db.prepare('select count(*) c from poems_zh_hans').get().c;
  const authors = db.prepare('select count(*) c from authors_zh_hans').get().c;
  const dyn = db.prepare(`select d.name, count(*) c from poems_zh_hans p join authors_zh_hans a on a.id=p.author_id join dynasties_zh_hans d on d.id=a.dynasty_id group by d.name order by c desc`).all();
  return { poems, authors, dynasties: dyn, dailyPool: buildDailyPool().length };
}
