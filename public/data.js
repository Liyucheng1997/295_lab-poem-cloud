// 诗云 · 数据层（网页用；本地服务器也通过 setLoader 复用它）。
// 数据由 scripts/build-static.js 和 build-draw.js 从 poetry.db 导出到 public/data/：
//   draw.json.gz   抽诗：名家作品池、题材、名篇、每日一诗顺序（首页只需要它，约 30KB）
//   p/<id>>10>.json.gz  诗文分片，每片 1024 个 id，按需加载并缓存
//   fix.json.gz    残诗 id → 完整版 id（遇到缺句的诗才加载）
//   index.json.gz  全部诗的 id / 题目 / 作者序号 + 作者表 + 朝代表（星空页用，约 3.5MB）
//   first.json.gz  每首诗的首句（搜索结果 / 作者列表预览用，首次需要时加载，约 8MB）
import { cleanLines, cleanTitle, isBroken } from './text.js';

const SHARD_BITS = 10;

let loader = null;
/** Node 里没有相对路径的 fetch，由服务器提供读文件的实现：(path) => Promise<object>。 */
export const setLoader = (fn) => { loader = fn; };

async function fetchGz(url) {
  if (loader) return loader(url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  const ds = new DecompressionStream('gzip');
  const text = await new Response(res.body.pipeThrough(ds)).text();
  return JSON.parse(text);
}

let index = null, indexPromise = null;
let first = null, firstPromise = null;
let drawPromise = null, fixPromise = null;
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

/** 完整一首诗（含正文）：标题与正文已规整，缺句的自动换成完整版正文。不存在返回 null。 */
export async function getPoem(id) {
  if (poemCache.has(id)) return poemCache.get(id);
  const [draw, shard] = await Promise.all([loadDraw(), shardOf(id).catch((e) => { if (/ 404$/.test(e.message)) return {}; throw e; })]);
  const rec = shard[id];
  if (!rec) return null;
  let [title, ai, type, lines] = rec;
  // 抽诗池里的诗自带作者，不必为了一个名字加载 3.5MB 的索引
  const at = draw.at.get(id);
  let author, dynasty;
  if (at != null) [author, dynasty] = draw.authors[draw.a[at]];
  else { const idx = await loadIndex(); const a = idx.authors[ai] || idx.authors[0]; author = a[0]; dynasty = idx.dynasties[a[1]] || '其他'; }
  let incomplete = isBroken(lines);
  if (incomplete) {
    const twin = (await (fixPromise ??= fetchGz('data/fix.json.gz')))[id];
    if (twin) { const r = (await shardOf(twin))[twin]; lines = r[3]; if (type === '其他') type = r[2]; incomplete = false; }
  }
  const p = { id, title: cleanTitle(title), author, dynasty, type: type || '其他', lines: cleanLines(lines), incomplete, author_desc: null };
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

// ---------- 每日一诗 / 抽诗 ----------
export function loadDraw() {
  return drawPromise ??= fetchGz('data/draw.json.gz').then((raw) => {
    let acc = 0;
    const ids = Int32Array.from(raw.poems.d, (d) => (acc += d));
    return { themes: raw.themes, authors: raw.authors, daily: raw.daily, ids, a: raw.poems.a, t: raw.poems.t, famous: new Set(raw.famous), at: new Map(Array.from(ids, (id, i) => [id, i])) };
  });
}

export function localDateString(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** 当天的诗：按日期在洗好的名篇顺序里轮换，同一天人人相同，一轮之内不重复。 */
export async function getDailyPoem(dateStr = localDateString()) {
  const { daily } = await loadDraw();
  const day = Math.floor(Date.parse(dateStr + 'T00:00:00Z') / 86400000);
  return { date: dateStr, poem: await getPoem(daily[((day % daily.length) + daily.length) % daily.length]) };
}

/** 符合条件的诗（返回池内下标）。theme / author 为空表示不限。 */
export async function matchPoems({ theme = '', author = '', famousOnly = true } = {}) {
  const d = await loadDraw();
  const bit = theme ? 1 << d.themes.indexOf(theme) : 0;
  const ai = author ? d.authors.findIndex((x) => x[0] === author) : -1;
  const hit = (i) => (!bit || d.t[i] & bit) && (!author || d.a[i] === ai);
  return (famousOnly ? [...d.famous] : [...d.ids.keys()]).filter(hit);
}
/** 随机抽一首；skip 里的 id 尽量避开。没有符合条件的返回 null。 */
export async function drawPoem(filter = {}, skip = new Set()) {
  const [d, all] = await Promise.all([loadDraw(), matchPoems(filter)]);
  if (!all.length) return null;
  const fresh = all.filter((i) => !skip.has(d.ids[i]));
  const from = fresh.length ? fresh : all;
  return getPoem(d.ids[from[Math.floor(Math.random() * from.length)]]);
}
