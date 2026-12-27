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

export function stats() {
  const poems = db.prepare('select count(*) c from poems_zh_hans').get().c;
  const authors = db.prepare('select count(*) c from authors_zh_hans').get().c;
  const dyn = db.prepare(`select d.name, count(*) c from poems_zh_hans p join authors_zh_hans a on a.id=p.author_id join dynasties_zh_hans d on d.id=a.dynasty_id group by d.name order by c desc`).all();
  return { poems, authors, dynasties: dyn };
}
