// 准备前端用的第三方库到 public/vendor（npm install 后自动执行），前端不依赖 CDN：
//   three.js 直接复制；Anthropic SDK 打包成单个浏览器模块（只有用自己的 Key 直连时才会加载）。
import { mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const files = [
  ['node_modules/three/build/three.module.js', 'public/vendor/three.module.js'],
  ['node_modules/three/build/three.core.js', 'public/vendor/three.core.js'],
  ['node_modules/three/examples/jsm/controls/OrbitControls.js', 'public/vendor/addons/controls/OrbitControls.js'],
];
for (const [src, dst] of files) {
  mkdirSync(path.dirname(path.join(ROOT, dst)), { recursive: true });
  copyFileSync(path.join(ROOT, src), path.join(ROOT, dst));
}
await build({
  stdin: { contents: "export { default } from '@anthropic-ai/sdk';", resolveDir: ROOT },
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'none',
  outfile: path.join(ROOT, 'public/vendor/anthropic.js'), logLevel: 'warning',
});
console.log('vendor: three.js 与 Anthropic SDK 已就绪');
