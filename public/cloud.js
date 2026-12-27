// 首页的诗云：十二万多颗星的银河（原生 WebGL2，不依赖 three.js），以及「从云里抽出一颗星」的镜头动作。
const VERT = /* glsl */`#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aCol;
layout(location=2) in float aHit;
uniform mat4 uVP; uniform float uMax, uTime, uScale, uGain, uHit, uHitSize, uTwist, uHaze, uFocus;
out vec4 vCol;
void main() {
  vec3 p = aPos * uMax;
  float a = uTwist * exp(-length(p.xy) / 38.0);            // 与 JS 里的 place() 保持一致
  p.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xy;
  gl_Position = uVP * vec4(p, 1.0);
  float depth = max(gl_Position.w, 0.1);
  float lum = dot(aCol.rgb, vec3(.299, .587, .114));
  vec3 c = max(vec3(0.0), mix(vec3(lum), aCol.rgb, 1.8));
  if (uHaze > 0.0) {                                        // 少量星放得极大极淡，连成星云的柔光
    gl_PointSize = min(uScale * 5200.0 / depth, 420.0);
    vCol = vec4(c, uHaze * smoothstep(4.0, 40.0, depth));
    return;
  }
  float ps = aCol.a * 2.55 * uScale * 230.0 / depth;
  // 亮度守恒：远星按面积变暗，贴脸的大星压暗，飞近时远景渐隐
  float flux = ps < 2.0 ? ps * ps / 4.0 : 1.0 / (1.0 + max(0.0, ps - 14.0) * .06);
  flux *= exp(-max(0.0, depth - uFocus * 2.0 - 20.0) / 40.0);
  float seed = fract(sin(dot(aPos.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float tw = .76 + .24 * sin(uTime * (.6 + seed * 1.6) + seed * 40.0);
  float hit = aHit * uHit;
  gl_PointSize = clamp(max(ps, hit * uHitSize), 2.0, 40.0);
  vCol = vec4(mix(c, vec3(1.0, .74, .26), min(hit * 1.4, 1.0)), mix(flux * tw * uGain * (1.0 - .45 * uHit), .95 * tw, hit));
}`;
const FRAG = /* glsl */`#version 300 es
precision highp float;
in vec4 vCol; uniform float uHaze; out vec4 o;
void main() {
  float d = length(gl_PointCoord - .5) * 2.0;
  if (d > 1.0) discard;
  float a = uHaze > 0.0 ? (1.0 - d) * (1.0 - d) : exp(-d * d * 14.0) + exp(-d * 2.6) * .35;
  o = vec4(vCol.rgb * a * vCol.a, 1.0);
}`;
// 叠加层：抽出来的那颗星、它的光尾、候选星的闪光（屏幕坐标）
const VERT2 = /* glsl */`#version 300 es
layout(location=0) in vec4 aP; layout(location=1) in float aKind;
out float vA; out float vKind;
void main() { gl_Position = vec4(aP.xy, 0.0, 1.0); gl_PointSize = aP.z; vA = aP.w; vKind = aKind; }`;
const FRAG2 = /* glsl */`#version 300 es
precision mediump float;
in float vA; in float vKind; out vec4 o;
void main() {
  vec2 q = gl_PointCoord - .5; float d = length(q) * 2.0;
  if (d > 1.0) discard;
  float core = exp(-d * d * 30.0), glow = exp(-d * 4.0) * (1.0 - d);
  float ray = max(0.0, 1.0 - abs(q.x) * 60.0) * max(0.0, 1.0 - abs(q.y) * 2.2) + max(0.0, 1.0 - abs(q.y) * 60.0) * max(0.0, 1.0 - abs(q.x) * 2.2);
  float ring = smoothstep(.1, 0.0, abs(d - .72));
  float a = vKind < .5 ? core + glow * .6 : vKind < 1.5 ? core + glow + ray * .55 : ring * .8 + core;
  o = vec4(mix(vec3(1.0, .82, .5), vec3(1.0), core) * a * vA, 1.0);
}`;

export const ease = {
  out: (k) => 1 - (1 - k) ** 3,
  in: (k) => k ** 2.6,
  inOut: (k) => (k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2),
};
const FOV = 52 * Math.PI / 180;
/** 读诗时的镜头：贴近银河、压暗一些。 */
export const REST = { dist: 58, el: .32, gain: .85 };
const OVER = 700; // 叠加层最多多少个点

export class Cloud {
  // 镜头：绕 target 的球坐标；gain 亮度，hit 符合条件的星的高亮程度，spin 转速
  cam = { az: -1.57, el: .5, dist: 126, tx: 0, ty: 0, tz: 0, gain: 0, twist: 0, hit: 0, spin: .012 };
  ready = false;
  #tweens = new Set(); #waits = new Set(); #fast = false; #pings = []; #hero = null; #burst = null; #hitSize = 3; #last = 0; #res = 1; #slow = 0;

  constructor(canvas) { this.canvas = canvas; this.still = matchMedia('(prefers-reduced-motion: reduce)').matches; }

  async load() {
    const gl = this.gl = this.canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('这个浏览器不支持 WebGL2');
    const res = await fetch('data/cloud.bin.gz');
    if (!res.ok) throw new Error('星图加载失败');
    const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const head = new DataView(buf);
    const n = this.n = head.getUint32(0, true); this.pool = head.getUint32(4, true); this.max = head.getFloat32(8, true);
    this.xyz = new Int16Array(buf, 12, n * 3);
    this.hits = new Uint8Array(n);

    const program = (vs, fs) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
      return p;
    };
    this.stars = program(VERT, FRAG); this.over = program(VERT2, FRAG2);
    this.u = Object.fromEntries(['uVP', 'uMax', 'uTime', 'uScale', 'uGain', 'uHit', 'uHitSize', 'uTwist', 'uHaze', 'uFocus'].map((k) => [k, gl.getUniformLocation(this.stars, k)]));
    const buffer = (data, usage) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage); return b; };
    const attr = (loc, size, type, norm, stride = 0, off = 0) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, stride, off); };
    this.vaoStars = gl.createVertexArray(); gl.bindVertexArray(this.vaoStars);
    buffer(this.xyz, gl.STATIC_DRAW); attr(0, 3, gl.SHORT, true);
    buffer(new Uint8Array(buf, 12 + n * 6, n * 4), gl.STATIC_DRAW); attr(1, 4, gl.UNSIGNED_BYTE, true);
    this.hitBuf = buffer(this.hits, gl.DYNAMIC_DRAW); attr(2, 1, gl.UNSIGNED_BYTE, false);
    // 远景星空：均匀撒在四面八方的一层小星
    const far = 1800, dir = new Int16Array(far * 3), tint = new Uint8Array(far * 4);
    for (let i = 0; i < far; i++) {
      const z = Math.random() * 2 - 1, a = Math.random() * 6.2832, r = Math.sqrt(1 - z * z);
      dir.set([r * Math.cos(a) * 32767, r * Math.sin(a) * 32767, z * 32767], i * 3);
      tint.set([225, 230, 255, 60 + 195 * Math.random() ** 6], i * 4);
    }
    this.far = far; this.vaoFar = gl.createVertexArray(); gl.bindVertexArray(this.vaoFar);
    buffer(dir, gl.STATIC_DRAW); attr(0, 3, gl.SHORT, true);
    buffer(tint, gl.STATIC_DRAW); attr(1, 4, gl.UNSIGNED_BYTE, true);
    this.overData = new Float32Array(OVER * 5);
    this.vaoOver = gl.createVertexArray(); gl.bindVertexArray(this.vaoOver);
    this.overBuf = buffer(this.overData, gl.DYNAMIC_DRAW); attr(0, 4, gl.FLOAT, false, 20, 0); attr(1, 1, gl.FLOAT, false, 20, 16);
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.clearColor(.010, .014, .034, 1);
    this.ready = true;
    this.canvas.addEventListener('webglcontextlost', () => { this.ready = false; this.skip(); });
    // 页面在后台时动画帧会停：直接快进，免得回来时还卡在半路
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.skip(); });
    if (document.hidden) this.skip();
    requestAnimationFrame((t) => { this.#last = t; this.#frame(t); });
  }

  // ---- 时间线 ----
  /** 把镜头参数在 ms 内过渡到目标值。 */
  to(target, ms, fn = ease.inOut) {
    if (!this.ready) return Promise.resolve();
    for (const t of this.#tweens) for (const k in target) if (k in t.to) { delete t.to[k]; }
    if (this.#fast || this.still || document.hidden) { Object.assign(this.cam, target); return Promise.resolve(); }
    return new Promise((resolve) => this.#tweens.add({ from: { ...this.cam }, to: { ...target }, t0: performance.now(), ms, fn, resolve }));
  }
  /** 快进：正在进行的和本次剩余的动作都立即完成。 */
  skip() { this.#fast = true; for (const done of [...this.#waits]) done(); for (const t of this.#tweens) this.#finish(t); this.#pings = []; const h = this.#hero; this.#hero = null; h?.resolve(); }
  begin() { this.#fast = document.hidden || !this.ready; }
  end() { this.#fast = false; }
  get fast() { return this.#fast || this.still; }
  /** 等一会儿；快进时立刻结束。 */
  pause(ms) { return this.fast ? Promise.resolve() : new Promise((r) => { const done = () => { this.#waits.delete(done); r(); }; this.#waits.add(done); setTimeout(done, ms); }); }
  #finish(t) { Object.assign(this.cam, t.to); this.#tweens.delete(t); t.resolve(); }

  // ---- 动作 ----
  /** 标出符合条件的星（池内下标数组；null 表示不标）。 */
  mark(list) {
    if (!this.ready) return;
    this.hits.fill(0);
    if (list) for (const i of list) this.hits[i] = 1;
    // 符合的越少，单颗越要醒目
    this.#hitSize = !list ? 0 : list.length < 60 ? 20 : list.length < 600 ? 11 : 4.5;
    const { gl } = this; gl.bindBuffer(gl.ARRAY_BUFFER, this.hitBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.hits);
  }

  /** 开场：从正上方俯看银河旋开成形，再落到斜侧面。 */
  async intro() {
    Object.assign(this.cam, { az: -2.7, el: 1.35, dist: 215, tx: 0, ty: 0, tz: 0, gain: 0, twist: this.still ? 0 : -5.5, hit: 0, spin: .02 });
    this.to({ gain: 1.7 }, 1100, ease.out);
    this.to({ twist: 0 }, 2700, ease.out);
    await this.to({ az: -1.75, el: .56, dist: 122 }, 2500);
  }

  /** 镜头退回能看全诗云的位置，云加速转动，候选星依次闪过。pick() 给出候选下标。 */
  async stir(candidates) {
    this.to({ spin: 1.5 }, 700, ease.inOut);
    this.to({ gain: 1.6, hit: candidates.length < 5000 ? 1 : 0 }, 600, ease.out);
    await this.to({ el: .62, dist: 118, tx: 0, ty: 0, tz: 0 }, 950);
    this.to({ spin: .25 }, 900, ease.out);
    for (let k = 0; k < 6 && !this.fast; k++) {
      this.#pings.push({ i: candidates[Math.floor(Math.random() * candidates.length)], t0: performance.now(), ms: 520 });
      await this.pause(75 + k * 22);
    }
  }

  /** 把第 i 颗星从云里拉到眼前（屏幕上的 cx, cy，CSS 像素）；到达时 resolve，镜头随后自己落定。 */
  async pull(i, cx, cy) {
    if (!this.ready) return;
    const s = this.place(i);
    if (!this.fast) {
      this.#pings.push({ i, t0: performance.now(), ms: 700, big: true });
      await this.pause(260);
    }
    // 落定后的视角：靠近这颗星所在的旋臂，压低镜头，让银河横在身后
    const rest = { tx: s[0] * .45, ty: s[1] * .45, tz: s[2] * .45, ...REST, hit: 0, spin: .012 };
    this.to(rest, 2300, (k) => (k < .4 ? 1.5 * k * k : 1 - (1 - k) ** 2 * .76 / .36)); // 起步快，像一头扎进云里
    if (this.fast) return;
    await new Promise((resolve) => { this.#hero = { i, cx, cy, t0: performance.now(), ms: 1050, bend: (Math.random() < .5 ? -1 : 1) * (.25 + Math.random() * .2), resolve }; });
    this.#burst = { cx, cy, t0: performance.now(), ms: 1500, bits: Array.from({ length: 220 }, () => [Math.random() * 6.2832, .15 + Math.random() ** 2 * 1.1, 3 + Math.random() * 11, .5 + Math.random() * .5]) };
  }

  /** 眼前的字收拢之后，星从 (cx, cy) 飞回第 i 颗的位置。 */
  async release(i, cx, cy) {
    if (!this.ready || this.fast) return;
    await new Promise((resolve) => { this.#hero = { i, cx, cy, t0: performance.now(), ms: 620, bend: .2, back: true, resolve }; });
  }

  // ---- 几何 ----
  place(i) {
    const k = this.max / 32767, x = this.xyz[i * 3] * k, y = this.xyz[i * 3 + 1] * k, z = this.xyz[i * 3 + 2] * k;
    const a = this.cam.twist * Math.exp(-Math.hypot(x, y) / 38), co = Math.cos(a), si = Math.sin(a);
    return [x * co - y * si, x * si + y * co, z];
  }
  /** 星在屏幕上的位置（NDC）；在镜头背后时返回 null。 */
  #project(i) {
    const [x, y, z] = this.place(i), m = this.vp;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return w > .1 ? [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w] : null;
  }
  #camera(aspect) {
    const { az, el, dist, tx, ty, tz } = this.cam;
    const f = [-Math.cos(el) * Math.cos(az), -Math.cos(el) * Math.sin(az), -Math.sin(el)]; // 视线方向
    const eye = [tx - f[0] * dist, ty - f[1] * dist, tz - f[2] * dist];
    const r = [-Math.sin(az), Math.cos(az), 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const dot = (a) => -(a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]);
    // 竖屏时拉开视角，让银河的宽度放得下
    const sy = 1 / Math.tan(FOV / 2) * Math.min(1, Math.max(.62, aspect / 1.25)), sx = sy / aspect, near = .1, far = 900;
    const A = (far + near) / (near - far), B = 2 * far * near / (near - far);
    return new Float32Array([
      sx * r[0], sy * u[0], -A * f[0], f[0], sx * r[1], sy * u[1], -A * f[1], f[1],
      sx * r[2], sy * u[2], -A * f[2], f[2], sx * dot(r), sy * dot(u), -A * dot(f) + B, dot(f)]);
  }

  // ---- 每帧 ----
  #frame = (now) => {
    if (!this.ready) return;
    requestAnimationFrame(this.#frame);
    const busy = this.#tweens.size || this.#hero || this.#burst || this.#pings.length;
    if (!busy && now - this.#last < 30) return; // 静止时约 30 帧，省电
    const dt = Math.min(.1, (now - this.#last) / 1000);
    // 机器跟不上就降低分辨率
    if (busy) { this.#slow = dt > .03 ? this.#slow + 1 : Math.max(0, this.#slow - 1); if (this.#slow > 24 && this.#res > .5) { this.#res *= .75; this.#slow = 0; } }
    this.#last = now;
    for (const t of [...this.#tweens]) {
      const k = Math.min(1, Math.max(0, (now - t.t0) / t.ms)), e = t.fn(k);
      for (const key in t.to) this.cam[key] = t.from[key] + (t.to[key] - t.from[key]) * e;
      if (k >= 1) this.#finish(t);
    }
    if (!this.still) this.cam.az += this.cam.spin * dt;

    const { gl, canvas, cam, u } = this, dpr = Math.min(devicePixelRatio, 2) * this.#res;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h); gl.clear(gl.COLOR_BUFFER_BIT);
    this.vp = this.#camera(w / h);
    gl.useProgram(this.stars); gl.bindVertexArray(this.vaoStars);
    gl.uniformMatrix4fv(u.uVP, false, this.vp);
    gl.uniform1f(u.uMax, this.max); gl.uniform1f(u.uTime, now / 1000); gl.uniform1f(u.uScale, h / 900);
    gl.uniform1f(u.uGain, cam.gain); gl.uniform1f(u.uHit, cam.hit); gl.uniform1f(u.uHitSize, this.#hitSize * dpr);
    gl.uniform1f(u.uTwist, cam.twist); gl.uniform1f(u.uFocus, cam.dist);
    gl.uniform1f(u.uHaze, .024 * cam.gain); gl.drawArrays(gl.POINTS, this.pool, 1100);
    gl.uniform1f(u.uHaze, 0); gl.drawArrays(gl.POINTS, 0, this.n);
    gl.bindVertexArray(this.vaoFar);
    gl.uniform1f(u.uMax, 420); gl.uniform1f(u.uFocus, 999); gl.uniform1f(u.uTwist, 0); gl.uniform1f(u.uHit, 0); gl.uniform1f(u.uGain, 4 * Math.min(1, cam.gain));
    gl.drawArrays(gl.POINTS, 0, this.far);
    this.#overlay(now, w, h, dpr);
  };

  #overlay(now, w, h, dpr) {
    const D = this.overData; let n = 0;
    const add = (x, y, size, a, kind) => { if (n < OVER) D.set([x, y, size * dpr, a, kind], n++ * 5); };
    this.#pings = this.#pings.filter((p) => {
      const k = (now - p.t0) / p.ms;
      if (k >= 1) return false;
      const q = k >= 0 && this.#project(p.i);
      if (q) add(q[0], q[1], (p.big ? 130 : 74) * (.5 + .5 * ease.out(k)), (1 - k) ** 1.2, p.big ? 1 : 2);
      return true;
    });
    const B = this.#burst;
    if (B) { // 绽开时四散的星屑
      const k = (now - B.t0) / B.ms, x = B.cx / this.canvas.clientWidth * 2 - 1, y = 1 - B.cy / this.canvas.clientHeight * 2;
      if (k >= 1) this.#burst = null;
      else for (const [a, r, size, life] of B.bits) { const e = 1 - (1 - k) ** 3, v = Math.max(0, 1 - k / life); add(x + Math.cos(a) * r * e * h / w, y + Math.sin(a) * r * e, size * (.4 + .6 * v), v * v * .9, 0); }
    }
    const H = this.#hero;
    if (H) {
      const k = Math.min(1, (now - H.t0) / H.ms);
      const star = this.#project(H.i) || [0, -1.2];
      const mid = [H.cx / this.canvas.clientWidth * 2 - 1, 1 - H.cy / this.canvas.clientHeight * 2];
      const [a, b] = H.back ? [mid, star] : [star, mid];
      const dx = b[0] - a[0], dy = b[1] - a[1], c = [a[0] + dx * .5 - dy * H.bend, a[1] + dy * .5 + dx * H.bend + .12]; // 弧线
      const point = (s) => { const v = 1 - s; return [v * v * a[0] + 2 * v * s * c[0] + s * s * b[0], v * v * a[1] + 2 * v * s * c[1] + s * s * b[1]]; };
      const fn = H.back ? ease.out : ease.inOut, near = H.back ? 1 - fn(k) : fn(k); // 离眼前越近越大
      const head = fn(k), tail = fn(Math.max(0, k - .34));
      for (let j = 0; j < 320; j++) {
        const f = j / 320, s = tail + (head - tail) * f, q = point(s), spread = (1 - f) * .02;
        add(q[0] + Math.sin(j * 12.9) * spread, q[1] + Math.cos(j * 7.3) * spread, (5 + 26 * near) * (.2 + .8 * f), f * f * .34, 0);
      }
      const q = point(head);
      add(q[0], q[1], 40 + 230 * near * near, 1, 1);
      if (k >= 1) { this.#hero = null; H.resolve(); }
    }
    if (!n) return;
    const { gl } = this;
    gl.useProgram(this.over); gl.bindVertexArray(this.vaoOver);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.overBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D, 0, n * 5);
    gl.drawArrays(gl.POINTS, 0, n);
  }
}
