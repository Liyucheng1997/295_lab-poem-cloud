// 诗云 · 前端：Three.js 银河 + 每日一诗 + AI 赏析
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import * as Data from './data.js';
import * as AI from './ai.js';

const $ = (s) => document.querySelector(s);
const fmt = (n) => n.toLocaleString('zh-CN');

// ------------------------------------------------------------
// 1. 加载银河数据
// ------------------------------------------------------------
async function loadGalaxy(onProgress) {
  const res = await fetch('galaxy.bin');
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress?.(total ? got / total : 0);
  }
  const buf = new Uint8Array(got); let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  const dv = new DataView(buf.buffer);
  const N = dv.getUint32(0, true);
  let off = 4;
  const pos = new Float32Array(buf.buffer.slice(off, off + N * 12)); off += N * 12;
  const ids = new Int32Array(buf.buffer.slice(off, off + N * 4)); off += N * 4;
  const rgba = new Uint8Array(buf.buffer.slice(off, off + N * 4)); off += N * 4;
  const dyn = new Uint8Array(buf.buffer.slice(off, off + N)); off += N;
  return { N, pos, ids, rgba, dyn };
}

// ids 按升序写入，二分查找 id → index
function indexOfId(ids, id) {
  let lo = 0, hi = ids.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}

// ------------------------------------------------------------
// 2. 场景
// ------------------------------------------------------------
const canvas = $('#galaxy');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x03040a, 1);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 2000);
camera.position.set(0, -110, 62);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.06;
controls.rotateSpeed = 0.5; controls.zoomSpeed = 0.9;
controls.minDistance = 1.5; controls.maxDistance = 320;
controls.autoRotate = true; controls.autoRotateSpeed = 0.12;
let idleTimer;
controls.addEventListener('start', () => { controls.autoRotate = false; clearTimeout(idleTimer); idleTimer = setTimeout(() => { controls.autoRotate = true; }, 25000); });

const STAR_VERT = /* glsl */`
  attribute float size;
  attribute float dyn;
  varying vec3 vColor;
  varying float vTw;
  varying float vDim;
  uniform float uTime;
  uniform float uScale;
  uniform float uDynMask[12];
  void main() {
    vColor = color;
    float phase = fract(sin(dot(position.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
    float speed = 0.6 + fract(sin(dot(position.yz, vec2(39.3468, 11.135))) * 24634.6345) * 1.4;
    vTw = 0.78 + 0.22 * sin(uTime * speed + phase);
    vDim = uDynMask[int(dyn + 0.5)];
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float ps = size * uScale * (220.0 / -mv.z);
    gl_PointSize = clamp(ps, 1.0, 64.0) * (0.55 + 0.45 * vDim);
    gl_Position = projectionMatrix * mv;
  }`;
const STAR_FRAG = /* glsl */`
  varying vec3 vColor;
  varying float vTw;
  varying float vDim;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = length(p) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 14.0);
    float glow = exp(-d * 2.6) * 0.35;
    float a = (core + glow) * vTw * mix(0.12, 1.0, vDim);
    gl_FragColor = vec4(vColor * (0.85 + 0.35 * core), a);
  }`;

const PICK_VERT = /* glsl */`
  attribute float size;
  attribute vec3 pickColor;
  varying vec3 vPick;
  uniform float uScale;
  void main() {
    vPick = pickColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float ps = size * uScale * (220.0 / -mv.z);
    gl_PointSize = clamp(ps * 1.1 + 3.0, 5.0, 40.0);
    gl_Position = projectionMatrix * mv;
  }`;
const PICK_FRAG = /* glsl */`
  varying vec3 vPick;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    if (length(p) > 0.5) discard;
    gl_FragColor = vec4(vPick, 1.0);
  }`;

const uniforms = { uTime: { value: 0 }, uScale: { value: 1 }, uDynMask: { value: new Array(12).fill(1) } };
let stars, pickPoints, G, META;
const pickScene = new THREE.Scene();
let pickTarget;

function buildStars(g) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
  // 颜色与大小从 rgba 拆出（color 归一化 uint8）
  const colorBuf = new THREE.InterleavedBuffer(g.rgba, 4);
  geo.setAttribute('color', new THREE.InterleavedBufferAttribute(colorBuf, 3, 0, true));
  const sizeArr = new Float32Array(g.N);
  for (let i = 0; i < g.N; i++) sizeArr[i] = g.rgba[i * 4 + 3] / 100;
  geo.setAttribute('size', new THREE.BufferAttribute(sizeArr, 1));
  geo.setAttribute('dyn', new THREE.BufferAttribute(new Float32Array(g.dyn), 1));
  const pick = new Float32Array(g.N * 3);
  for (let i = 0; i < g.N; i++) {
    const v = i + 1;
    pick[i * 3] = ((v >> 16) & 255) / 255; pick[i * 3 + 1] = ((v >> 8) & 255) / 255; pick[i * 3 + 2] = (v & 255) / 255;
  }
  geo.setAttribute('pickColor', new THREE.BufferAttribute(pick, 3));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    uniforms, vertexShader: STAR_VERT, fragmentShader: STAR_FRAG,
    vertexColors: true, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  stars = new THREE.Points(geo, mat);
  stars.frustumCulled = false;
  scene.add(stars);

  const pmat = new THREE.ShaderMaterial({ uniforms: { uScale: uniforms.uScale }, vertexShader: PICK_VERT, fragmentShader: PICK_FRAG });
  pickPoints = new THREE.Points(geo, pmat);
  pickPoints.frustumCulled = false;
  pickScene.add(pickPoints);
}

// 远景星尘与银心辉光
function buildAmbience() {
  const n = 5000, arr = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = 500 + Math.random() * 400, th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    arr[i * 3] = r * Math.sin(ph) * Math.cos(th); arr[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th); arr[i * 3 + 2] = r * Math.cos(ph);
    const b = 0.35 + Math.random() * 0.5; col[i * 3] = b; col[i * 3 + 1] = b; col[i * 3 + 2] = b * (0.9 + Math.random() * 0.2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false })));

  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const grd = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0, 'rgba(255,230,190,0.55)'); grd.addColorStop(0.25, 'rgba(255,210,150,0.18)'); grd.addColorStop(1, 'rgba(255,200,140,0)');
  ctx.fillStyle = grd; ctx.fillRect(0, 0, 256, 256);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true }));
  sp.scale.set(28, 28, 1);
  scene.add(sp);
}

// 高亮星（悬停/选中）
function makeMarker(colorHex, sizePx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(colorHex) }, uTime: uniforms.uTime, uSize: { value: sizePx } },
    vertexShader: `uniform float uSize; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = uSize; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uTime; void main(){ vec2 p = gl_PointCoord-0.5; float d = length(p)*2.0; if(d>1.0) discard;
      float ring = smoothstep(0.08,0.0,abs(d-(0.62+0.08*sin(uTime*3.0)))); float core = exp(-d*d*30.0);
      gl_FragColor = vec4(uColor, (ring*0.9 + core*0.8)); }`,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
  const p = new THREE.Points(g, m); p.visible = false; p.frustumCulled = false; p.renderOrder = 10;
  scene.add(p);
  return p;
}
const hoverMarker = makeMarker(0xffffff, 46);
const selectMarker = makeMarker(0xf3d9a0, 64);
function placeMarker(marker, index) {
  if (index < 0) { marker.visible = false; return; }
  const a = marker.geometry.attributes.position;
  a.setXYZ(0, G.pos[index * 3], G.pos[index * 3 + 1], G.pos[index * 3 + 2]); a.needsUpdate = true;
  marker.visible = true;
}

// ------------------------------------------------------------
// 3. 拾取（GPU picking）
// ------------------------------------------------------------
const mouse = { x: -1, y: -1, moved: false, down: { x: 0, y: 0 } };
let hoverIndex = -1, selectedIndex = -1;
const pixel = new Uint8Array(4);
const PICK_WIN = 32; // 只渲染鼠标周围 32×32 像素窗口（点的中心落在窗口外会被整体裁掉，所以不能只渲 1 像素）
function pickAt(cx, cy) {
  if (!pickTarget) return -1;
  const half = PICK_WIN / 2;
  camera.setViewOffset(innerWidth, innerHeight, cx - half, cy - half, PICK_WIN, PICK_WIN);
  renderer.setRenderTarget(pickTarget);
  renderer.setClearColor(0x000000, 1);
  renderer.clear();
  renderer.render(pickScene, camera);
  camera.clearViewOffset();
  // 读中心像素（readRenderTargetPixels 的 y 轴自下而上，中心对称无需翻转）
  renderer.readRenderTargetPixels(pickTarget, half, half, 1, 1, pixel);
  renderer.setRenderTarget(null);
  renderer.setClearColor(0x03040a, 1);
  const v = (pixel[0] << 16) | (pixel[1] << 8) | pixel[2];
  return v === 0 ? -1 : v - 1;
}

const tip = $('#tip');
const tipCache = new Map();
let tipReq = 0;
async function showTip(index, cx, cy) {
  tip.style.left = cx + 'px'; tip.style.top = cy + 'px';
  const id = G.ids[index];
  let info = tipCache.get(id);
  if (!info) {
    const my = ++tipReq;
    tip.style.display = 'block'; tip.innerHTML = '<span style="color:var(--muted)">…</span>';
    const r = await Data.getBrief(id).catch(() => null);
    if (!r) return;
    info = r; tipCache.set(id, r);
    if (my !== tipReq) return;
  }
  tip.style.display = 'block';
  tip.innerHTML = `《${esc(info.title)}》<small>${esc(info.dynasty)} · ${esc(info.author)}</small>`;
}
function hideTip() { tip.style.display = 'none'; }

canvas.addEventListener('pointermove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.moved = true; });
canvas.addEventListener('pointerdown', (e) => { mouse.down.x = e.clientX; mouse.down.y = e.clientY; });
canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - mouse.down.x, e.clientY - mouse.down.y) > 5) return;
  const idx = pickAt(e.clientX, e.clientY);
  if (idx >= 0) openPoem(G.ids[idx], { fly: true });
});
canvas.addEventListener('pointerleave', () => { hoverIndex = -1; placeMarker(hoverMarker, -1); hideTip(); });

// ------------------------------------------------------------
// 4. 相机飞行
// ------------------------------------------------------------
let flight = null;
function flyTo(target, distance = 5.5, duration = 1800) {
  const from = { p: camera.position.clone(), t: controls.target.clone() };
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.lengthSq() < 0.01) dir.set(0, -0.6, 0.8).normalize();
  const toP = target.clone().add(dir.multiplyScalar(distance));
  flight = { from, to: { p: toP, t: target.clone() }, start: performance.now(), duration };
  controls.autoRotate = false;
}
function stepFlight(now) {
  if (!flight) return;
  let k = Math.min(1, (now - flight.start) / flight.duration);
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  camera.position.lerpVectors(flight.from.p, flight.to.p, e);
  controls.target.lerpVectors(flight.from.t, flight.to.t, e);
  if (k >= 1) flight = null;
}
function starVec(index) { return new THREE.Vector3(G.pos[index * 3], G.pos[index * 3 + 1], G.pos[index * 3 + 2]); }

// ------------------------------------------------------------
// 5. 作者标签
// ------------------------------------------------------------
const labelLayer = $('#labels');
let labelEls = [];
function buildLabels() {
  labelLayer.innerHTML = '';
  labelEls = META.labels.map((l) => {
    const el = document.createElement('div');
    el.className = 'label';
    el.innerHTML = `${esc(l.name)}<small>${esc(l.dynasty || '')} · ${fmt(l.n)} 首</small>`;
    el.addEventListener('click', () => openAuthor(l.name));
    labelLayer.appendChild(el);
    return { el, v: new THREE.Vector3(l.x, l.y, l.z), n: l.n };
  });
}
const _v = new THREE.Vector3();
function updateLabels() {
  const camDist = camera.position.distanceTo(controls.target);
  const cells = new Set();
  const sorted = labelEls; // 已按 n 降序
  for (const L of sorted) {
    _v.copy(L.v).project(camera);
    const behind = _v.z > 1 || _v.z < -1;
    const sx = (_v.x * 0.5 + 0.5) * innerWidth, sy = (-_v.y * 0.5 + 0.5) * innerHeight;
    const d = camera.position.distanceTo(L.v);
    // 远处只显示大家；靠近后全部显示
    const show = !behind && sx > -60 && sx < innerWidth + 60 && sy > 0 && sy < innerHeight &&
      (L.n >= 2000 || camDist < 70 || d < 40);
    if (!show) { L.el.style.opacity = 0; L.el.style.pointerEvents = 'none'; continue; }
    const key = `${Math.round(sx / 110)}:${Math.round(sy / 30)}`;
    if (cells.has(key)) { L.el.style.opacity = 0; L.el.style.pointerEvents = 'none'; continue; }
    cells.add(key);
    const op = THREE.MathUtils.clamp(1.2 - d / 160, 0.25, 1);
    L.el.style.opacity = op; L.el.style.pointerEvents = 'auto';
    L.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px) translate(-50%,-50%)`;
  }
}

// ------------------------------------------------------------
// 6. 渲染循环
// ------------------------------------------------------------
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  uniforms.uScale.value = renderer.getPixelRatio() * (h / 900);
  if (!pickTarget) pickTarget = new THREE.WebGLRenderTarget(PICK_WIN, PICK_WIN, { depthBuffer: false, stencilBuffer: false });
}
addEventListener('resize', resize);

let lastPick = 0;
function animate(now) {
  requestAnimationFrame(animate);
  uniforms.uTime.value = now / 1000;
  stepFlight(now);
  controls.update();
  if (G && mouse.moved && now - lastPick > 40) {
    mouse.moved = false; lastPick = now;
    const idx = pickAt(mouse.x, mouse.y);
    if (idx !== hoverIndex) {
      hoverIndex = idx;
      placeMarker(hoverMarker, idx);
      if (idx >= 0) showTip(idx, mouse.x, mouse.y); else hideTip();
    } else if (idx >= 0) { tip.style.left = mouse.x + 'px'; tip.style.top = mouse.y + 'px'; }
    canvas.style.cursor = idx >= 0 ? 'pointer' : 'grab';
  }
  renderer.render(scene, camera);
  if (META) updateLabels();
}

// ------------------------------------------------------------
// 7. UI：诗面板 / 每日一诗 / 搜索 / AI 赏析
// ------------------------------------------------------------
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// 极简 Markdown → HTML（标题/段落/列表/引用/粗体/行内代码）
function md(src) {
  const lines = src.replace(/\r/g, '').split('\n');
  let html = '', list = null, para = [];
  const inline = (t) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(?<![*\w])\*(?!\s)([^*]+?)\*(?![*\w])/g, '<em>$1</em>');
  const flushP = () => { if (para.length) { html += `<p>${inline(para.join(''))}</p>`; para = []; } };
  const flushL = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if (!l.trim()) { flushP(); flushL(); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flushP(); flushL(); const lv = Math.min(4, m[1].length + 1); html += `<h${lv}>${inline(m[2])}</h${lv}>`; continue; }
    if ((m = l.match(/^>\s?(.*)$/))) { flushP(); flushL(); html += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
    if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) { flushP(); if (list !== 'ul') { flushL(); list = 'ul'; html += '<ul>'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = l.match(/^\s*\d+[.、]\s*(.*)$/))) { flushP(); if (list !== 'ol') { flushL(); list = 'ol'; html += '<ol>'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if (/^(-{3,}|\*{3,})$/.test(l.trim())) { flushP(); flushL(); html += '<hr/>'; continue; }
    flushL(); para.push(l.trim());
  }
  flushP(); flushL();
  return html;
}

const panel = $('#panel'), panelBody = $('#panel-body'), panelBack = $('#panel-back'), panelFly = $('#panel-fly');
let current = null;          // 当前诗
let panelStack = [];         // 返回栈（作者列表 → 诗）
let apprAbort = null;        // 当前赏析请求

function openPanel() { panel.classList.add('open'); }
function closePanel() { panel.classList.remove('open'); stopAppreciation(); history.replaceState(null, '', location.pathname + location.search); }
$('#panel-close').addEventListener('click', closePanel);
panelFly.addEventListener('click', () => { if (selectedIndex >= 0) flyTo(starVec(selectedIndex)); });
panelBack.addEventListener('click', () => { const prev = panelStack.pop(); if (prev) prev(); panelBack.style.display = panelStack.length ? '' : 'none'; });

async function openPoem(id, { fly = false, pushBack = false } = {}) {
  stopAppreciation();
  const poem = await Data.getPoem(id).catch(() => null);
  if (!poem) return;
  poem.appreciation_cached = !!AI.getCached(id);
  current = poem;
  const idx = indexOfId(G.ids, id);
  selectedIndex = idx; placeMarker(selectMarker, idx);
  if (fly && idx >= 0) flyTo(starVec(idx));
  if (!pushBack) { panelStack = []; }
  panelBack.style.display = panelStack.length ? '' : 'none';
  panelFly.style.display = idx >= 0 ? '' : 'none';
  history.replaceState(null, '', `#poem/${id}`);
  renderPoem(poem);
  openPanel();
}

function renderPoem(poem) {
  const long = poem.lines.length > 12 || poem.lines.some(l => l.length > 24);
  panelBody.innerHTML = `
    <article class="poem">
      <div class="dyn">${esc(poem.dynasty)}</div>
      <h2>${esc(poem.title)}</h2>
      <div class="auth" title="查看此人全部作品" data-author="${esc(poem.author)}">${esc(poem.author)}<span class="type">${esc(poem.type)}</span></div>
      <div class="lines ${long ? 'long' : ''}">${poem.lines.map(l => `<p>${esc(l)}</p>`).join('')}</div>
      ${poem.author_desc ? `<p style="font-family:var(--sans);font-size:12px;color:var(--muted);line-height:1.7">${esc(poem.author_desc)}</p>` : ''}
      <div class="actions">
        <button class="btn primary" id="btn-appr">✦ AI 赏析${poem.appreciation_cached ? '（已生成）' : ''}</button>
        <button class="btn" id="btn-copy">复制全诗</button>
        <button class="btn" id="btn-share">复制链接</button>
      </div>
      <div class="appr" id="appr" style="display:none">
        <div class="head"><span class="dot" id="appr-dot"></span><span id="appr-title">CLAUDE SONNET · 赏析</span><span class="sp" style="flex:1"></span><button class="btn" id="btn-aikey" style="padding:3px 9px" title="AI 设置">⚙</button><button class="btn" id="btn-regen" style="display:none;padding:3px 9px">重新生成</button></div>
        <div class="md" id="appr-md"></div>
      </div>
    </article>`;
  panelBody.scrollTop = 0;
  panelBody.querySelector('.auth').addEventListener('click', (e) => openAuthor(e.currentTarget.dataset.author, { pushBack: true }));
  $('#btn-appr').addEventListener('click', () => startAppreciation(poem.id, false));
  $('#btn-aikey').addEventListener('click', () => openKeyDialog());
  $('#btn-copy').addEventListener('click', () => copyText(`${poem.title}\n${poem.dynasty}·${poem.author}\n\n${poem.lines.join('\n')}`, '已复制全诗'));
  $('#btn-share').addEventListener('click', () => copyText(location.href, '已复制链接'));
  if (poem.appreciation_cached) startAppreciation(poem.id, false);
}

function copyText(t, msg) { navigator.clipboard?.writeText(t).then(() => toast(msg)).catch(() => toast('复制失败')); }
let toastTimer;
function toast(msg) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; Object.assign(el.style, { position: 'fixed', left: '50%', top: '80px', transform: 'translateX(-50%)', background: 'rgba(8,10,20,.9)', border: '1px solid var(--line)', padding: '8px 16px', borderRadius: '999px', fontFamily: 'var(--sans)', fontSize: '12px', zIndex: 30, transition: 'opacity .3s' }); document.body.appendChild(el); }
  el.textContent = msg; el.style.opacity = 1; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.style.opacity = 0; }, 1600);
}

function stopAppreciation() { if (apprAbort) { apprAbort.abort(); apprAbort = null; } }
function startAppreciation(id, force) {
  stopAppreciation();
  const box = $('#appr'), mdEl = $('#appr-md'), dot = $('#appr-dot'), regen = $('#btn-regen'), btn = $('#btn-appr');
  if (!box || !current || current.id !== id) return;
  box.style.display = ''; dot.style.display = ''; regen.style.display = 'none';
  btn.disabled = true; btn.textContent = '✦ 正在赏析…';
  let text = '';
  mdEl.innerHTML = '<span class="cursor"></span>';
  const ac = new AbortController(); apprAbort = ac;
  let paintTimer = 0;
  const paint = (done) => { // 节流重绘（不用 rAF：后台标签页会冻结）
    clearTimeout(paintTimer);
    paintTimer = setTimeout(() => { mdEl.innerHTML = md(text) + (done ? '' : '<span class="cursor"></span>'); }, done ? 0 : 60);
  };
  const finish = () => { dot.style.display = 'none'; regen.style.display = ''; regen.onclick = () => startAppreciation(id, true); btn.disabled = false; if (apprAbort === ac) apprAbort = null; };
  AI.appreciate(current, { force, signal: ac.signal, onDelta: (t) => { text += t; paint(false); } })
    .then((d) => {
      if (ac.signal.aborted) return;
      text = d.text; paint(true);
      $('#appr-title').textContent = `CLAUDE ${d.model.replace('claude-', '').toUpperCase()} · 赏析${d.cached ? '（缓存）' : ''}`;
      finish(); btn.textContent = '✦ AI 赏析（已生成）';
    })
    .catch((err) => {
      if (ac.signal.aborted) return;
      if (err.needKey) {
        mdEl.innerHTML = `<div style="font-family:var(--sans);font-size:13px;color:var(--muted);line-height:1.7">AI 赏析由 Claude 生成，需要你自己的 Anthropic API Key。Key 只保存在本机浏览器，请求直接发给 api.anthropic.com，不经过任何第三方服务器。</div>`;
        finish(); btn.textContent = '✦ AI 赏析';
        openKeyDialog(() => startAppreciation(id, force));
        return;
      }
      const hint = AI.isServerMode() ? '请确认本机已安装并登录 Claude Code（终端运行 claude 可用），再点「重新生成」。' : '请检查 API Key 与网络后点「重新生成」。';
      mdEl.innerHTML = `<div class="err">赏析失败：${esc(err.message)}\n\n${hint}</div>`;
      finish(); btn.textContent = '✦ AI 赏析';
    });
}

// AI 设置（API Key）对话框
function openKeyDialog(onSaved) {
  let dlg = $('#keydlg');
  if (!dlg) {
    dlg = document.createElement('div'); dlg.id = 'keydlg';
    dlg.innerHTML = `
      <div class="box">
        <h3>AI 赏析设置</h3>
        <p class="d">${AI.isServerMode()
          ? '当前由本机服务器调用 Claude Code CLI 生成，无需 API Key。'
          : '赏析由 <b>Claude</b>（' + esc(AI.MODEL) + '）生成，需要你自己的 <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener">Anthropic API Key</a>。'}</p>
        <p class="d">Key 只保存在你这台电脑的浏览器 localStorage 里，请求直接发给 api.anthropic.com，<b>本站没有服务器，不会经手你的 Key</b>。每首诗的赏析生成后会缓存在本机，不重复计费。</p>
        <input id="keydlg-input" type="password" placeholder="sk-ant-…" autocomplete="off" spellcheck="false" />
        <div class="row">
          <button class="btn" id="keydlg-clear">清除 Key</button>
          <span style="flex:1"></span>
          <button class="btn" id="keydlg-cancel">取消</button>
          <button class="btn primary" id="keydlg-save">保存</button>
        </div>
      </div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.classList.remove('open'); });
  }
  const input = $('#keydlg-input');
  input.value = AI.getKey();
  dlg.classList.add('open');
  setTimeout(() => input.focus(), 50);
  $('#keydlg-cancel').onclick = () => dlg.classList.remove('open');
  $('#keydlg-clear').onclick = () => { AI.setKey(''); input.value = ''; toast('已清除 Key'); };
  const save = () => { AI.setKey(input.value); dlg.classList.remove('open'); toast(AI.getKey() ? '已保存到本机' : '未填写 Key'); if (AI.getKey()) onSaved?.(); };
  $('#keydlg-save').onclick = save;
  input.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') dlg.classList.remove('open'); };
}

async function openAuthor(name, { pushBack = false } = {}) {
  stopAppreciation();
  const data = await Data.getPoemsByAuthor(name, 120);
  if (pushBack && current) { const prevId = current.id; panelStack.push(() => openPoem(prevId)); }
  else panelStack = [];
  panelBack.style.display = panelStack.length ? '' : 'none';
  panelFly.style.display = 'none';
  const label = META.labels.find(l => l.name === name);
  let center = label ? new THREE.Vector3(label.x, label.y, label.z) : null;
  if (!center && data.items.length) { const i = indexOfId(G.ids, data.items[0].id); if (i >= 0) center = starVec(i); }
  if (center) flyTo(center, 6 + Math.sqrt(data.total) * 0.35);
  const dyn = data.items[0]?.dynasty || '';
  panelBody.innerHTML = `
    <div class="poem"><div class="dyn">${esc(dyn)}</div><h2>${esc(name)}</h2>
    <div class="auth" style="cursor:default">共 ${fmt(data.total)} 首${data.total > data.items.length ? `，显示前 ${data.items.length} 首` : ''}</div></div>
    <div class="list">${data.items.map(p => `<div class="row" data-id="${p.id}"><div class="t">${esc(p.title)}</div><div class="s">${esc(p.preview || '')}</div></div>`).join('')}</div>`;
  panelBody.scrollTop = 0;
  panelBody.querySelectorAll('.row').forEach(r => r.addEventListener('click', () => {
    panelStack.push(() => openAuthor(name));
    openPoem(Number(r.dataset.id), { fly: true, pushBack: true });
  }));
  openPanel();
}

// 每日一诗
const dailyEl = $('#daily');
let dailyPoem = null;
async function loadDaily() {
  const d = await Data.getDailyPoem();
  dailyPoem = d.poem;
  $('#daily-date').textContent = d.date;
  $('#daily-title').textContent = dailyPoem.title;
  $('#daily-author').textContent = `${dailyPoem.dynasty} · ${dailyPoem.author}`;
  const show = dailyPoem.lines.slice(0, 4);
  const L = $('#daily-lines');
  L.innerHTML = show.map(l => `<p>${esc(l)}</p>`).join('');
  L.classList.toggle('more', dailyPoem.lines.length > 4);
  dailyEl.classList.remove('hidden');
}
$('#daily-open').addEventListener('click', () => dailyPoem && openPoem(dailyPoem.id, { fly: true }));
$('#daily-fly').addEventListener('click', () => { if (!dailyPoem) return; const i = indexOfId(G.ids, dailyPoem.id); if (i >= 0) { selectedIndex = i; placeMarker(selectMarker, i); flyTo(starVec(i)); } });
$('#daily-close').addEventListener('click', () => dailyEl.classList.add('hidden'));
$('#btn-daily').addEventListener('click', () => { dailyEl.classList.toggle('hidden'); });
$('#btn-random').addEventListener('click', async () => {
  const p = await Data.getRandomPoem();
  openPoem(p.id, { fly: true });
});

// 搜索
const qInput = $('#q'), results = $('#results');
let qTimer, searchSeq = 0;
qInput.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(doSearch, 220); });
qInput.addEventListener('focus', () => { if (results.innerHTML) results.classList.add('open'); });
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) results.classList.remove('open'); });
qInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { results.classList.remove('open'); qInput.blur(); } });
async function doSearch() {
  const q = qInput.value.trim();
  if (!q) { results.classList.remove('open'); results.innerHTML = ''; return; }
  if (!Data.indexReady()) { results.innerHTML = '<div class="group">正在加载索引…</div>'; results.classList.add('open'); }
  const my = ++searchSeq;
  const r = await Data.search(q, 30);
  if (my !== searchSeq) return;
  let html = '';
  if (r.authors.length) {
    html += '<div class="group">诗人</div>' + r.authors.map(a => `<div class="item" data-author="${esc(a.name)}"><div class="t">${esc(a.name)}</div><div class="s">${esc(a.dynasty || '')} · ${fmt(a.n)} 首</div></div>`).join('');
  }
  if (r.poems.length) {
    html += '<div class="group">诗</div>' + r.poems.map(p => `<div class="item" data-id="${p.id}"><div class="t">${esc(p.title)}</div><div class="s"><em>${esc(p.dynasty)} · ${esc(p.author)}</em>　${esc(p.preview)}</div></div>`).join('');
  }
  if (!html) html = '<div class="group">没有找到相关的诗</div>';
  results.innerHTML = html; results.classList.add('open');
  results.querySelectorAll('.item[data-id]').forEach(el => el.addEventListener('click', () => { results.classList.remove('open'); openPoem(Number(el.dataset.id), { fly: true }); }));
  results.querySelectorAll('.item[data-author]').forEach(el => el.addEventListener('click', () => { results.classList.remove('open'); openAuthor(el.dataset.author); }));
}

// 图例：点击朝代高亮
let activeDyn = -1;
function buildLegend() {
  const el = $('#legend');
  el.innerHTML = META.dynasties.filter(d => d.count > 0).map((d, i) => `<span><i style="color:rgb(${d.color.join(',')});background:rgb(${d.color.join(',')})"></i><b data-i="${META.dynasties.indexOf(d)}" title="${fmt(d.count)} 首，点击高亮">${esc(d.name)}</b></span>`).join('');
  el.querySelectorAll('b').forEach(b => b.addEventListener('click', () => {
    const i = Number(b.dataset.i);
    activeDyn = activeDyn === i ? -1 : i;
    const mask = uniforms.uDynMask.value;
    for (let k = 0; k < mask.length; k++) mask[k] = activeDyn < 0 || k === activeDyn ? 1 : 0;
    el.querySelectorAll('b').forEach(x => { x.style.color = activeDyn < 0 || Number(x.dataset.i) === activeDyn ? '' : 'var(--muted)'; });
  }));
}

// 键盘
addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'Escape') closePanel();
  if (e.key === '/') { e.preventDefault(); qInput.focus(); }
  if (e.key === 'r') $('#btn-random').click();
});

// ------------------------------------------------------------
// 8. 启动
// ------------------------------------------------------------
(async function main() {
  resize();
  buildAmbience();
  const bar = $('#loading-bar'), lt = $('#loading-text');
  const [g, meta] = await Promise.all([
    loadGalaxy((p) => { bar.style.width = (p * 100).toFixed(0) + '%'; }),
    fetch('galaxy-meta.json').then(r => r.json()),
  ]);
  G = g; META = meta;
  lt.textContent = `${fmt(g.N)} 颗星已就位`;
  buildStars(g);
  buildLabels();
  buildLegend();
  $('#status').textContent = `${fmt(meta.total)} 首诗 · ${fmt(meta.authors)} 位诗人 · 数据 chinese-poetry-api v0.6.0`;
  requestAnimationFrame(animate);
  window.__shiyun = { renderer, scene, camera, controls, flyTo, openPoem, openAuthor, pickAt, starVec, get G() { return G; } }; // 调试用
  setTimeout(() => $('#loading').classList.add('done'), 400);
  setTimeout(() => { $('#hint').style.opacity = 0; }, 9000);
  AI.detectServer();
  Data.loadIndex().catch(console.error);   // 后台加载题目/作者索引（悬停、搜索用）
  loadDaily();
  const m = location.hash.match(/^#poem\/(\d+)$/);
  if (m) openPoem(Number(m[1]), { fly: true });
})().catch((err) => {
  $('#loading-text').textContent = '加载失败：' + err.message;
  console.error(err);
});
