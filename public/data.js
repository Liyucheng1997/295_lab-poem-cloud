// 诗云 · 静态数据层（无需服务器）。
// 数据由 scripts/build-static.js 从 poetry.db 导出到 public/data/：
//   index.json.gz  全部诗的 id / 题目 / 作者序号 + 作者表 + 朝代表（启动后台加载，约 3.5MB）
//   first.json.gz  每首诗的首句（搜索结果 / 作者列表预览用，首次需要时加载，约 8MB）
//   daily.json     每日一诗候选池
//   p/<id>>10>.json.gz  诗文分片，每片 1024 个 id，按需加载并缓存
const SHARD_BITS = 10;

async function fetchGz(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const ds = new DecompressionStream('gzip');
  const text = await new Response(res.body.pipeThrough(ds)).text();
  return JSON.parse(text);
}

let index = null, indexPromise = null;
let first = null, firstPromise = null;
let daily = null;
const shards = new Map();      // key -> Promise<obj>
const poemCache = new Map();   // id -> poem

export function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetchGz('data/index.json.gz').then((raw) => {
      const ids = new Int32Array(raw.idsDelta.length);
      let acc = 0;
      for (let i = 0; i < ids.length; i++) { acc += raw.idsDelta[i]; ids[i] = acc; }
      index = { total: raw.total, dynasties: raw.dynasties, authors: raw.authors, ids, titles: raw.titles, authorIdx: raw.authorIdx };
      // 作者名 → 作者序号（同名取诗最多的）
      index.authorByName = new Map();
      raw.authors.forEach((a, i) => { const prev = index.authorByName.get(a[0]); if (prev == null || raw.authors[prev][2] < a[2]) index.authorByName.set(a[0], i); });
      return index;
    });
  }
  return indexPromise;
}
export const indexReady = () => !!index;

export function loadFirst() {
  if (!firstPromise) firstPromise = fetchGz('data/first.json.gz').then((arr) => (first = arr));
  return firstPromise;
}

function bsearch(ids, id) {
  let lo = 0, hi = ids.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; const v = ids[mid]; if (v === id) return mid; if (v < id) lo = mid + 1; else hi = mid - 1; }
  return -1;
}

function shardOf(id) {
  const key = id >> SHARD_BITS;
  if (!shards.has(key)) shards.set(key, fetchGz(`data/p/${key}.json.gz`).catch((e) => { shards.delete(key); throw e; }));
  return shards.get(key);
}

function shape(id, rec, idx) {
  const [title, ai, type, lines] = rec;
  const a = idx.authors[ai] || idx.authors[0];
  return { id, title, author: a[0], dynasty: idx.dynasties[a[1]] || '其他', type: type || '其他', lines, author_desc: null };
}

/** 完整一首诗（含正文）。 */
export async function getPoem(id) {
  if (poemCache.has(id)) return poemCache.get(id);
  const [idx, shard] = await Promise.all([loadIndex(), shardOf(id)]);
  const rec = shard[id];
  if (!rec) return null;
  const p = shape(id, rec, idx);
  poemCache.set(id, p);
  return p;
}

/** 仅题目/作者/朝代（悬停提示用）；索引未就绪时回退到完整读取。 */
export async function getBrief(id) {
  if (index) {
    const i = bsearch(index.ids, id);
    if (i >= 0) { const a = index.authors[index.authorIdx[i]]; return { id, title: index.titles[i], author: a[0], dynasty: index.dynasties[a[1]] || '其他' }; }
  }
  return getPoem(id);
}

function briefAt(i) {
  const a = index.authors[index.authorIdx[i]];
  return { id: index.ids[i], title: index.titles[i], author: a[0], dynasty: index.dynasties[a[1]] || '其他', preview: first ? first[i] : '' };
}

/** 某位作者的作品列表（题目 + 首句）。 */
export async function getPoemsByAuthor(name, limit = 120) {
  const [idx] = await Promise.all([loadIndex(), loadFirst()]);
  const ai = idx.authorByName.get(name);
  if (ai == null) return { total: 0, items: [] };
  const items = [];
  let total = 0;
  for (let i = 0; i < idx.ids.length; i++) {
    if (idx.authorIdx[i] !== ai) continue;
    total++;
    if (items.length < limit) { const b = briefAt(i); items.push({ ...b, lines: [b.preview] }); }
  }
  return { total, items };
}

/** 搜索：诗人名（模糊）、诗题 / 首句（子串）。 */
export async function search(q, limit = 30) {
  q = q.trim();
  if (!q) return { poems: [], authors: [] };
  const [idx] = await Promise.all([loadIndex(), loadFirst()]);
  const authors = [];
  idx.authors.forEach((a, i) => { if (i && a[2] > 0 && a[0].includes(q)) authors.push({ name: a[0], dynasty: idx.dynasties[a[1]] || '', n: a[2], _i: i }); });
  authors.sort((x, y) => y.n - x.n);
  const exactAuthor = idx.authorByName.get(q);
  const poems = [];
  // 1) 标题精确 2) 标题包含 3) 首句包含 4) 作者精确匹配的作品
  const buckets = [[], [], [], []];
  for (let i = 0; i < idx.ids.length && (buckets[0].length + buckets[1].length) < limit; i++) {
    const t = idx.titles[i];
    if (t === q) buckets[0].push(i);
    else if (t.includes(q)) buckets[1].push(i);
  }
  if (buckets[0].length + buckets[1].length < limit) {
    for (let i = 0; i < idx.ids.length && buckets[2].length < limit; i++) if (first[i].includes(q)) buckets[2].push(i);
  }
  if (exactAuthor != null && buckets.flat().length < limit) {
    for (let i = 0; i < idx.ids.length && buckets[3].length < limit; i++) if (idx.authorIdx[i] === exactAuthor) buckets[3].push(i);
  }
  const seen = new Set();
  for (const b of buckets) for (const i of b) { if (poems.length >= limit) break; if (!seen.has(i)) { seen.add(i); poems.push(briefAt(i)); } }
  return { poems, authors: authors.slice(0, 8).map(({ _i, ...a }) => a) };
}

// ---------- 每日一诗 / 随缘一首 ----------
async function loadDaily() {
  if (!daily) daily = await fetch('data/daily.json').then(r => r.json());
  return daily;
}
function hashStr(s) { // FNV-1a 32bit（与 server/db.js 一致）
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function localDateString(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export async function getDailyPoem(dateStr = localDateString()) {
  const { pool } = await loadDaily();
  const id = pool[hashStr('shiyun:' + dateStr) % pool.length];
  return { date: dateStr, poolSize: pool.length, poem: await getPoem(id) };
}
export async function getRandomPoem() {
  const { pool } = await loadDaily();
  return getPoem(pool[Math.floor(Math.random() * pool.length)]);
}
