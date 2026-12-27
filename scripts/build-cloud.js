// 首页背景用的轻量星图 public/data/cloud.bin.gz：从 galaxy.bin 取出抽诗池里的每一首，再补一些其他诗当背景星。
// 前 pool 颗与 draw.json.gz 的 poems 顺序一致，所以「抽中的诗」就是它在银河里真实的那颗星。
// 格式：[uint32 总数][uint32 池大小][float32 坐标缩放][int16 xyz × N][uint8 rgb+size × N]
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import path from 'node:path';

const PUBLIC = path.resolve(import.meta.dirname, '..', 'public');
const FILLER = 80000;

const bin = readFileSync(path.join(PUBLIC, 'galaxy.bin'));
const N = bin.readUInt32LE(0);
const at = (off, len) => bin.buffer.slice(bin.byteOffset + off, bin.byteOffset + off + len);
const pos = new Float32Array(at(4, N * 12));
const ids = new Int32Array(at(4 + N * 12, N * 4));
const rgba = new Uint8Array(at(4 + N * 16, N * 4));
const index = new Map(Array.from(ids, (id, i) => [id, i]));

const draw = JSON.parse(gunzipSync(readFileSync(path.join(PUBLIC, 'data', 'draw.json.gz'))));
let acc = 0;
const picked = draw.poems.d.map((d) => { const i = index.get(acc += d); if (i == null) throw new Error(`galaxy.bin 里没有诗 ${acc}，请先运行 build:galaxy`); return i; });
const pool = picked.length, used = new Set(picked);

let seed = 296;
const rand = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
while (picked.length < pool + FILLER) { const i = Math.floor(rand() * N); if (!used.has(i)) { used.add(i); picked.push(i); } }

let max = 0;
for (const i of picked) for (let k = 0; k < 3; k++) max = Math.max(max, Math.abs(pos[i * 3 + k]));
const M = picked.length, xyz = new Int16Array(M * 3), col = new Uint8Array(M * 4);
picked.forEach((i, j) => {
  for (let k = 0; k < 3; k++) xyz[j * 3 + k] = Math.round(pos[i * 3 + k] / max * 32767);
  col.set(rgba.subarray(i * 4, i * 4 + 4), j * 4);
});
const head = Buffer.alloc(12);
head.writeUInt32LE(M, 0); head.writeUInt32LE(pool, 4); head.writeFloatLE(max, 8);
const out = gzipSync(Buffer.concat([head, Buffer.from(xyz.buffer), Buffer.from(col.buffer)]), { level: 9 });
writeFileSync(path.join(PUBLIC, 'data', 'cloud.bin.gz'), out);

const r = picked.map((i) => Math.hypot(pos[i * 3], pos[i * 3 + 1])).sort((a, b) => a - b);
console.log(`首页星图 cloud.bin.gz ${(out.length / 1024).toFixed(0)} KB：${M} 颗（抽诗池 ${pool}），坐标范围 ±${max.toFixed(1)}，半径中位数 ${r[M >> 1].toFixed(1)} / 95% ${r[Math.floor(M * .95)].toFixed(1)}`);
