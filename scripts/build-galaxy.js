// 预计算银河：把 poems_zh_hans 中的每一首诗映射为三维空间中的一颗星。
// 输出 public/galaxy.bin（二进制，前端一次性加载）与 public/galaxy-meta.json（朝代颜色、著名作者星团坐标等）。
//
// 布局思路：
//   - 以作者为单位，把作者按「作者所属朝代的时间顺序」排列，时间从银心向外流动（先秦在核心，清在外缘）。
//   - 三条旋臂（阿基米德螺线），作者依次落到各臂上，半径由累计诗数决定 → 星体面密度大致均匀。
//   - 同一作者的诗聚成一个星团，星团半径 ∝ sqrt(诗数)，大家（陆游、白居易、苏轼）形成肉眼可见的亮团。
//   - 颜色按朝代；亮度/大小带少量随机。注意：诗表里的 dynasty_id 不可靠（全宋诗被标成唐），统一用作者表的朝代。
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DB_PATH = process.env.POETRY_DB || path.join(ROOT, 'data', 'poetry.db');
const OUT_DIR = path.join(ROOT, 'public');

// 可复现的伪随机数（mulberry32）
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20260819);
const gauss = () => { // Box-Muller
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

// 朝代 → 颜色（RGB 0-255），按作者朝代上色
const DYNASTY_COLORS = {
  '先秦': [255, 120, 80],
  '两汉': [255, 160, 100],
  '魏晋': [255, 185, 120],
  '南北朝': [255, 200, 150],
  '隋': [255, 220, 170],
  '唐': [255, 236, 205],   // 暖白金：唐诗主体
  '五代': [190, 255, 200],
  '宋': [150, 205, 255],   // 天蓝：宋
  '元': [205, 160, 255],   // 紫：元
  '清': [120, 240, 255],   // 青：清
  '其他': [200, 200, 210],
};

console.log('打开数据库', DB_PATH);
const db = new DatabaseSync(DB_PATH, { readOnly: true });

const dynasties = db.prepare('select id, name, name_en, start_year, end_year from dynasties_zh_hans').all();
const dynById = new Map(dynasties.map(d => [d.id, d]));
// 时间排序（其他放最后）
const dynOrder = new Map(
  [...dynasties].sort((a, b) => (a.name === '其他' ? 1 : b.name === '其他' ? -1 : a.start_year - b.start_year))
    .map((d, i) => [d.id, i])
);

console.log('读取作者…');
const authors = db.prepare(`
  select a.id, a.name, a.dynasty_id, count(p.id) as n
  from authors_zh_hans a join poems_zh_hans p on p.author_id = a.id
  group by a.id`).all();

// 作者排序：朝代时间序 → 同朝代内打乱（让大家分散在各臂上）
for (const a of authors) a._r = rand();
authors.sort((a, b) => (dynOrder.get(a.dynasty_id) - dynOrder.get(b.dynasty_id)) || (a._r - b._r));

const totalPoems = authors.reduce((s, a) => s + a.n, 0);
console.log(`作者 ${authors.length}，诗 ${totalPoems}`);

// 几何参数
const ARMS = 3;
const R_CORE = 3;      // 银心半径
const R_MAX = 60;      // 外缘半径
const WIND = 0.11;     // 螺旋缠绕系数（弧度 / 单位半径）：约 1 圈，更像旋涡星系而非同心环
const authorCenter = new Map(); // id -> {x,y,z,rho}

let cum = 0, idx = 0;
for (const a of authors) {
  const t = (cum + a.n / 2) / totalPoems;         // 0..1，按累计诗数
  cum += a.n;
  const r = R_CORE + (R_MAX - R_CORE) * Math.sqrt(t);
  const arm = idx % ARMS;
  const armWidth = 2.4 + r * 0.085;                // 越外越宽
  const theta = arm * (2 * Math.PI / ARMS) + r * WIND + gauss() * (armWidth / r) * 1.1;
  // 沿法向偏移一点，避免全贴在螺线上；少量作者散到臂间形成弥漫背景
  const off = gauss() * armWidth * (rand() < 0.12 ? 1.6 : 0.55);
  const x = Math.cos(theta) * r - Math.sin(theta) * off;
  const y = Math.sin(theta) * r + Math.cos(theta) * off;
  const zSigma = 0.9 + 2.5 * Math.exp(-r / 8);     // 核球更厚
  const z = gauss() * zSigma;
  const rho = 0.35 + 0.28 * Math.sqrt(a.n);        // 星团半径
  authorCenter.set(a.id, { x, y, z, rho, r, name: a.name, n: a.n, dynasty_id: a.dynasty_id });
  idx++;
}

console.log('读取诗…');
const poems = db.prepare('select id, author_id, type_id from poems_zh_hans order by id').all();
const N = poems.length;
const pos = new Float32Array(N * 3);
const ids = new Int32Array(N);
const rgba = new Uint8Array(N * 4);
const dyn = new Uint8Array(N); // 朝代序号（与 meta.dynasties 顺序一致），供前端按朝代高亮

for (let i = 0; i < N; i++) {
  const p = poems[i];
  const c = authorCenter.get(p.author_id);
  dyn[i] = dynOrder.get(c.dynasty_id) ?? 0;
  // 星团内的高斯分布（平面内略扁）
  const dx = gauss() * c.rho * 0.6, dy = gauss() * c.rho * 0.6, dz = gauss() * c.rho * 0.25;
  pos[i * 3] = c.x + dx; pos[i * 3 + 1] = c.y + dy; pos[i * 3 + 2] = c.z + dz;
  ids[i] = p.id;
  const dname = dynById.get(c.dynasty_id)?.name ?? '其他';
  const col = DYNASTY_COLORS[dname] ?? DYNASTY_COLORS['其他'];
  // 颜色微扰 + 随机亮度
  const jit = () => 1 + (rand() - 0.5) * 0.16;
  rgba[i * 4] = Math.min(255, col[0] * jit());
  rgba[i * 4 + 1] = Math.min(255, col[1] * jit());
  rgba[i * 4 + 2] = Math.min(255, col[2] * jit());
  // 大小：大多数小，少数亮星（长尾）
  const u = rand();
  const size = u < 0.92 ? 70 + rand() * 70 : u < 0.995 ? 140 + rand() * 70 : 210 + rand() * 45;
  rgba[i * 4 + 3] = size; // 0..255 → 前端映射为点大小
}

// 写二进制：[uint32 N][float32 x,y,z ×N][int32 id ×N][uint8 r,g,b,size ×N][uint8 dynastyIndex ×N]
mkdirSync(OUT_DIR, { recursive: true });
const header = new Uint32Array([N]);
const buf = Buffer.concat([
  Buffer.from(header.buffer),
  Buffer.from(pos.buffer),
  Buffer.from(ids.buffer),
  Buffer.from(rgba.buffer),
  Buffer.from(dyn.buffer),
]);
writeFileSync(path.join(OUT_DIR, 'galaxy.bin'), buf);
console.log(`写出 galaxy.bin：${N} 颗星，${(buf.length / 1024 / 1024).toFixed(1)} MB`);

// 元数据：朝代图例、著名作者星团（供前端画星座标签）
const labelAuthors = [...authorCenter.values()]
  .sort((a, b) => b.n - a.n)
  .filter(a => a.name !== '无名氏' && !a.name.includes('歌辞') && !a.name.includes('乐章'))
  .slice(0, 80)
  .map(a => ({ name: a.name, n: a.n, x: +a.x.toFixed(2), y: +a.y.toFixed(2), z: +a.z.toFixed(2), dynasty: dynById.get(a.dynasty_id)?.name }));

// 额外保证一些家喻户晓但诗数不多的诗人也有标签
const MUST = ['李白', '杜甫', '白居易', '王维', '李商隐', '杜牧', '孟浩然', '王昌龄', '李贺', '刘禹锡', '柳宗元', '韩愈', '岑参', '高适', '王之涣',
  '苏轼', '辛弃疾', '李清照', '陆游', '欧阳修', '王安石', '柳永', '晏殊', '晏几道', '秦观', '周邦彦', '姜夔', '黄庭坚', '范仲淹', '文天祥', '杨万里', '范成大',
  '李煜', '温庭筠', '韦庄', '冯延巳', '关汉卿', '马致远', '白朴', '张养浩', '纳兰性德', '屈原', '曹操', '曹植', '陶渊明', '谢灵运', '阮籍', '嵇康', '谢朓', '庾信'];
const have = new Set(labelAuthors.map(a => a.name));
for (const a of authorCenter.values()) {
  if (MUST.includes(a.name) && !have.has(a.name)) {
    labelAuthors.push({ name: a.name, n: a.n, x: +a.x.toFixed(2), y: +a.y.toFixed(2), z: +a.z.toFixed(2), dynasty: dynById.get(a.dynasty_id)?.name });
    have.add(a.name);
  }
}

const dynastyCounts = {};
for (const a of authors) {
  const n = dynById.get(a.dynasty_id)?.name ?? '其他';
  dynastyCounts[n] = (dynastyCounts[n] || 0) + a.n;
}
const meta = {
  total: N,
  authors: authors.length,
  dynasties: [...dynasties]
    .sort((a, b) => dynOrder.get(a.id) - dynOrder.get(b.id))
    .map(d => ({ id: d.id, name: d.name, name_en: d.name_en, color: DYNASTY_COLORS[d.name] ?? DYNASTY_COLORS['其他'], count: dynastyCounts[d.name] || 0 })),
  labels: labelAuthors,
  radius: R_MAX,
};
writeFileSync(path.join(OUT_DIR, 'galaxy-meta.json'), JSON.stringify(meta));
console.log('写出 galaxy-meta.json，标签作者', labelAuthors.length);
