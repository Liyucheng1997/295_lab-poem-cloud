// 把 three.js 从 node_modules 拷贝到 public/vendor（npm install 后自动执行），前端不依赖 CDN。
import { mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  ['node_modules/three/build/three.module.js', 'public/vendor/three.module.js'],
  ['node_modules/three/build/three.core.js', 'public/vendor/three.core.js'],
  ['node_modules/three/examples/jsm/controls/OrbitControls.js', 'public/vendor/addons/controls/OrbitControls.js'],
];
for (const [src, dst] of files) {
  mkdirSync(path.dirname(path.join(ROOT, dst)), { recursive: true });
  copyFileSync(path.join(ROOT, src), path.join(ROOT, dst));
}
console.log('vendor: three.js 已复制到 public/vendor');
