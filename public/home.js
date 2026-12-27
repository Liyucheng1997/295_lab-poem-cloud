// 诗云 · 首页：从银河里飞出今天的诗 → 按题材 / 诗人再抽 → AI 赏析 → AI 朗读
import * as Data from './data.js';
import * as AI from './ai.js';
import { esc, md } from './text.js';
import { Cloud, REST } from './cloud.js';
import { Reader, VOICES, SPEEDS, verseUnits, proseChunks } from './tts.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('shiyun:' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('shiyun:' + k, JSON.stringify(v)); } catch { /* 存不下就算了 */ } },
};
const settings = { voice: VOICES[0][0], speed: 'normal', auto: false, ...store.get('prefs', {}) };
const saveSettings = () => store.set('prefs', settings);
const filter = { theme: '', author: '', famousOnly: true, ...store.get('filter', {}) };

let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600); }
const setBtn = (btn, icon, label) => { btn.querySelector('use').setAttribute('href', '#i-' + icon); if (label) btn.querySelector('span').textContent = label; };

// ---------- 一首诗的内容 ----------
let poem = null;

function render(p, eyebrow) {
  poem = p;
  const unknown = /^(不详|佚名|无名氏)$/.test(p.author);
  $('eyebrow').textContent = eyebrow;
  $('title').textContent = p.title;
  $('byline').textContent = [p.dynasty !== '其他' && p.dynasty, unknown ? '佚名' : p.author].filter(Boolean).join(' · ');
  // 每个分句不拆行：窄屏放不下时在逗号处换行
  const long = p.lines.length > 14 || p.lines.some((l) => l.length > 34);
  $('lines').className = 'lines' + (long ? ' long' : '');
  $('lines').innerHTML = p.lines.map((l) => `<p>${(l.match(/[^，、；：,]+[，、；：,]?/g) || [l]).map((s) => `<span>${esc(s)}</span>`).join('')}</p>`).join('');
  $('note').hidden = !p.incomplete;
  $('note').textContent = p.incomplete ? '资料库里的这首诗缺了几句。' : '';
  $('poem').classList.toggle('tall', p.lines.length > 8);
  $('explain').querySelector('span').textContent = AI.getCached(p.id) ? '看赏析' : 'AI 赏析';
  $('to-galaxy').href = `galaxy.html#poem/${p.id}`;
  document.title = `${p.title} · 诗云`;
}

// ---------- 从诗云里来，回诗云里去 ----------
const cloud = new Cloud($('cloud'));
const cloudReady = cloud.load().catch((err) => console.warn('诗云背景不可用：', err.message));
const page = document.body.classList;
let playing = [];   // 正在播放的 DOM 动画，跳过时一起快进
const animate = (el, frames, opts) => { const a = el.animate(frames, opts); playing.push(a); return a.finished.catch(() => {}); };
function skip() { cloud.skip(); for (const a of playing) try { a.finish(); } catch { /* 已结束 */ } }

/** 诗的字拆成一个个可以单独飞的元素；长诗按分句。返回 [元素们, 还原函数]。 */
function pieces() {
  const spans = [...$('lines').querySelectorAll('span')], all = [$('title'), ...spans];
  if (all.reduce((n, el) => n + el.textContent.length, 0) > 150) return [[$('title'), $('byline'), ...spans].filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }), () => {}];
  const saved = all.map((el) => [el, el.textContent]);
  for (const [el, text] of saved) el.innerHTML = [...text].map((c) => `<i class="c" style="font-style:normal">${c === ' ' ? '&nbsp;' : esc(c)}</i>`).join('');
  return [[...all.flatMap((el) => [...el.children]), $('byline')], () => saved.forEach(([el, text]) => { if (el.isConnected) el.textContent = text; })];
}
const center = () => ({ x: innerWidth / 2, y: innerHeight * .43 });

/** 星在 at 处绽开，字从星里飞出来落到各自的位置。 */
async function bloom(at) {
  page.remove('away');
  const quick = cloud.fast;
  if (!quick) {
    Object.assign($('flare').style, { left: at.x + 'px', top: at.y + 'px' });
    animate($('flare'), [{ opacity: 1, transform: 'scale(.3)' }, { opacity: 1, transform: 'scale(.95)', offset: .12 }, { opacity: 0, transform: 'scale(1.9)' }], { duration: 1300, easing: 'ease-out' });
  }
  const [els, restore] = pieces();
  const moves = els.map((el) => { const r = el.getBoundingClientRect(); return [el, at.x - r.left - r.width / 2, at.y - r.top - r.height / 2]; });
  const step = Math.min(16, 520 / els.length);
  await Promise.all(moves.map(([el, dx, dy], i) => (quick
    ? animate(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 300 })
    : animate(el, [
      { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(.1)`, textShadow: '0 0 30px #ffe2a8', color: '#fff6de' },
      { opacity: 1, offset: .3 },
      { opacity: 1, transform: 'none', textShadow: '0 0 22px rgba(255,214,140,.8)', color: '#fff1cf', offset: .75 },
      { opacity: 1, transform: 'none' },
    ], { duration: 1350, delay: i * step, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' }))));
  restore();
}
/** 字收拢成一点光。 */
async function gather(at) {
  if (cloud.fast) return;
  const [els, restore] = pieces();
  await Promise.all(els.map((el) => {
    const r = el.getBoundingClientRect(), dx = at.x - r.left - r.width / 2, dy = at.y - r.top - r.height / 2;
    return animate(el, [{ opacity: 1, transform: 'none' }, { opacity: 1, offset: .6, color: '#ffe9bd' }, { opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(.08)`, color: '#fff' }],
      { duration: 480, delay: Math.random() * 130, easing: 'cubic-bezier(.6,0,.85,.3)', fill: 'both' });
  }));
  page.add('away');
  restore(); $('byline').getAnimations().forEach((a) => a.cancel()); $('title').getAnimations().forEach((a) => a.cancel());
}

/** 诗对应的星；抽诗池以外的诗，按 id 固定分给一颗背景星。 */
const starOf = async (p) => (await Data.loadDraw()).at.get(p.id) ?? (cloud.ready ? cloud.pool + p.id % (cloud.n - cloud.pool) : 0);

let busy = false, queue = Promise.resolve();
/** 换一首诗。how: 'intro' 开场 | 'draw' 抽诗 | 'jump' 直接换；next() 给出 { poem, eyebrow, candidates }。 */
function present(how, next) {
  if (busy) skip();
  return queue = queue.then(async () => {
    busy = true; playing = [];
    const coming = next();
    coming.catch(() => {});
    try {
      if (how === 'intro') await Promise.race([cloudReady, new Promise((r) => setTimeout(r, 6000))]);
      cloud.begin();
      page.add('flying');
      reader.stop();
      if (how === 'intro') {
        page.add('away');
        const flight = cloud.intro();
        await cloud.pause(2050);
        document.querySelector('#intro').style.opacity = 0;
        await flight;
      } else {
        const old = poem && await starOf(poem), r = $('title').getBoundingClientRect();
        const at = { x: r.left + r.width / 2, y: Math.min(innerHeight * .7, Math.max(80, ($('poem').getBoundingClientRect().top + $('poem').getBoundingClientRect().bottom) / 2)) };
        await gather(at);
        closeAnalysis(false);
        scrollTo({ top: 0, behavior: 'instant' });
        const { candidates } = await coming;
        const back = old == null ? null : cloud.release(old, at.x, at.y);
        if (how === 'draw') { cloud.mark(candidates.length < 5000 ? candidates : null); await cloud.stir(candidates); }
        await back;
      }
      const got = await coming, at = center();
      await cloud.pull(await starOf(got.poem), at.x, at.y);
      render(got.poem, got.eyebrow);
      const open = bloom(at);
      page.remove('arriving');
      await cloud.pause(700);
      page.remove('flying');
      await open;
      if (settings.auto && how === 'draw') explain();
    } catch (err) {
      page.remove('arriving', 'flying', 'away');
      throw err;
    } finally { busy = false; cloud.end(); }
  }).catch((err) => { console.error(err); toast(err instanceof TypeError ? '网络不通，稍后再试' : err.message); });
}
// 动画途中点一下屏幕就跳过
document.addEventListener('pointerdown', (e) => { if (busy && !e.target.closest('.dock')) skip(); });

const today = () => new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).replace('日星期', '日 星期');
async function current() {
  const id = Number(location.hash.match(/^#poem\/(\d+)$/)?.[1]);
  if (id) {
    const p = await Data.getPoem(id);
    if (p) return { poem: p, eyebrow: history.state?.eyebrow || (p.type === '其他' ? '古诗词' : p.type) };
    toast('没有找到这首诗，先看今天的');
  }
  return { poem: (await Data.getDailyPoem()).poem, eyebrow: `今日一诗 · ${today()}` };
}
const guard = (fn) => (...a) => fn(...a).catch((err) => { console.error(err); toast(err instanceof TypeError ? '网络不通，稍后再试' : err.message); });
addEventListener('popstate', () => present('jump', current));
$('brand').addEventListener('click', (e) => { e.preventDefault(); if (!location.hash) return; history.pushState(null, '', location.pathname); present('jump', current); });

// ---------- 抽诗 ----------
const seen = store.get('seen', []);
function draw() {
  if (page.contains('flying')) return skip(); // 飞行途中再点是跳过；诗已经露面，再点就是要抽下一首
  closePops(true); page.remove('choosing'); // 镜头直接从选题材的远景接着飞
  const f = { ...filter };
  present('draw', async () => {
    const [d, matched, p] = await Promise.all([Data.loadDraw(), Data.matchPoems(f), Data.drawPoem(f, new Set([...seen, poem?.id]))]);
    if (!p) throw new Error('没有符合条件的诗，换个题材或诗人试试');
    seen.push(p.id); seen.splice(0, seen.length - 200); store.set('seen', seen);
    const what = `${f.author ? f.author + '的' : ''}${f.theme ? `「${f.theme}」诗` : f.author ? '诗' : f.famousOnly ? '名篇' : '名家诗作'}`;
    const eyebrow = `从 ${matched.length.toLocaleString('zh-CN')} 首${what}里抽中`;
    history.pushState({ eyebrow }, '', `#poem/${p.id}`);
    return { poem: p, eyebrow, candidates: matched.filter((i) => d.ids[i] !== p.id).length ? matched : [d.at.get(p.id)] };
  });
}
$('draw').addEventListener('click', draw);

/** 选题材 / 诗人时，把符合条件的星在诗云里点亮。 */
async function lightUp() {
  if (busy || !cloud.ready) return;
  const open = !$('pop-theme').hidden || !$('pop-author').hidden, on = open && (filter.theme || filter.author);
  if (on) cloud.mark(await Data.matchPoems(filter));
  page.toggle('choosing', !!on);
  cloud.to(on ? { hit: 1, gain: 1.5, dist: 104, el: .52 } : { hit: 0, ...REST }, 900);
}

async function updateFilter() {
  // 名篇里没有这个组合时，自动放宽到名家全集
  if (filter.famousOnly && (filter.theme || filter.author) && !(await Data.matchPoems(filter)).length) { filter.famousOnly = false; toast('名篇里没有这个组合，已改从名家全集里抽'); }
  store.set('filter', filter);
  for (const [id, v] of [['pick-theme', filter.theme], ['pick-author', filter.author]]) { $(id).classList.toggle('on', !!v); $(id).querySelector('span').textContent = v || '不限'; }
  $('scope').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.v === '1') === filter.famousOnly)));
  const n = (await Data.matchPoems(filter)).length;
  document.querySelectorAll('[data-count]').forEach((el) => { el.textContent = `${n.toLocaleString('zh-CN')} 首可抽`; });
  lightUp();
  await Promise.all([renderThemes(), renderAuthors()]);
}
async function renderThemes() {
  const d = await Data.loadDraw();
  const usable = await Promise.all(d.themes.map((t) => Data.matchPoems({ theme: t, author: filter.author, famousOnly: false }).then((a) => a.length > 0)));
  $('themes').innerHTML = `<button class="chip all" data-v="" aria-pressed="${!filter.theme}">不限题材</button>` + d.themes.map((t, i) => `<button class="chip" data-v="${t}" aria-pressed="${t === filter.theme}" ${usable[i] ? '' : 'disabled title="这位诗人没有这个题材"'}>${t}</button>`).join('');
}
async function renderAuthors() {
  const d = await Data.loadDraw(), q = $('author-q').value.trim();
  const tally = async (famousOnly) => { const m = new Map(); for (const i of await Data.matchPoems({ theme: filter.theme, famousOnly })) m.set(d.a[i], (m.get(d.a[i]) || 0) + 1); return m; };
  const [famous, all] = await Promise.all([tally(true), tally(false)]);
  const rows = [...all].filter(([a]) => d.authors[a][0].includes(q)).sort((x, y) => (famous.get(y[0]) || 0) - (famous.get(x[0]) || 0) || y[1] - x[1]);
  const shown = filter.famousOnly ? famous : all;
  $('authors').innerHTML = (q ? '' : `<button class="author" data-v="" aria-pressed="${!filter.author}">不限诗人</button>`)
    + rows.map(([a]) => { const [name, dyn] = d.authors[a]; return `<button class="author" data-v="${esc(name)}" aria-pressed="${name === filter.author}">${esc(name)}<small>${dyn === '其他' ? '' : esc(dyn)}</small><small>${shown.get(a) || all.get(a)}</small></button>`; }).join('')
    || (filter.theme ? `<p class="empty">「${filter.theme}」里没有这位诗人，换个题材试试。</p>` : '<p class="empty">抽诗池里没有这位诗人。<br><a href="galaxy.html">去星空里搜全部诗人</a></p>');
}
$('themes').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) { filter.theme = b.dataset.v; guard(updateFilter)(); } });
$('authors').addEventListener('click', (e) => { const b = e.target.closest('.author'); if (b) { filter.author = b.dataset.v; closePops(); guard(updateFilter)(); } });
$('scope').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { filter.famousOnly = b.dataset.v === '1'; guard(updateFilter)(); } });
$('author-q').addEventListener('input', guard(renderAuthors));
$('author-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('authors').querySelector('.author')?.click(); });

// 弹出层
const pops = [['pick-theme', 'pop-theme'], ['pick-author', 'pop-author']];
function closePops(keepView = false) { if (pops.every(([, p]) => $(p).hidden)) return; for (const [b, p] of pops) { $(p).hidden = true; $(b).setAttribute('aria-expanded', 'false'); } if (!keepView) lightUp(); }
for (const [b, p] of pops) $(b).addEventListener('click', () => {
  const open = $(p).hidden;
  closePops();
  if (!open) return;
  $(p).hidden = false; $(b).setAttribute('aria-expanded', 'true');
  lightUp();
  const r = $(b).getBoundingClientRect(), w = $(p).offsetWidth;
  $(p).style.left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2)) + 'px';
  $(p).style.bottom = innerHeight - $('dock').getBoundingClientRect().top + 10 + 'px';
  if (p === 'pop-author') { $('author-q').value = ''; guard(renderAuthors)(); if (matchMedia('(hover: hover)').matches) $('author-q').focus(); }
});
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.popover, .pick')) closePops(); });

// ---------- AI 赏析 ----------
let apprAbort = null;
/** 版面切换（居中 ↔ 左右两栏）时，让诗平滑移过去。 */
function glide(change) {
  const from = $('poem').getBoundingClientRect(); change();
  const to = $('poem').getBoundingClientRect(), dx = from.left + from.width / 2 - to.left - to.width / 2, dy = from.top - to.top;
  if (!cloud.still && Math.hypot(dx, dy) > 2) $('poem').animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 600, easing: 'cubic-bezier(.16,1,.3,1)' });
}
function closeAnalysis(smooth = true) {
  if ($('analysis').hidden) return;
  apprAbort?.abort(new DOMException('closed', 'AbortError')); apprAbort = null;
  if (readingWhat === 'analysis') reader.stop();
  const change = () => { $('analysis').hidden = true; $('stage').classList.remove('split'); };
  if (smooth) glide(change); else change();
  $('explain').disabled = false;
}
async function explain(force = false) {
  apprAbort?.abort(new DOMException('restarted', 'AbortError'));
  if (readingWhat === 'analysis') reader.stop();
  const ac = apprAbort = new AbortController();
  const box = $('md'), target = poem;
  if ($('analysis').hidden) glide(() => { $('analysis').hidden = false; $('stage').classList.add('split'); });
  $('explain').disabled = true;
  $('regen').hidden = $('read-analysis').hidden = true;
  $('model').textContent = AI.MODEL_LABEL;
  box.innerHTML = '<div class="thinking"><i class="spinner"></i>正在细读这首诗…</div>';
  let text = '', timer = 0;
  const paint = () => { timer ||= setTimeout(() => { timer = 0; if (!ac.signal.aborted) box.innerHTML = md(text); }, 80); };
  try {
    const r = await AI.appreciate(target, { force, signal: ac.signal, onDelta: (t) => { text += t; paint(); } });
    if (ac.signal.aborted) return;
    clearTimeout(timer);
    box.innerHTML = md(r.text);
    if (r.model !== AI.MODEL) $('model').textContent = r.model;
    $('regen').hidden = $('read-analysis').hidden = false;
    $('explain').querySelector('span').textContent = '看赏析';
  } catch (err) {
    if (ac.signal.aborted) return;
    clearTimeout(timer);
    const actions = err.needKey
      ? '<p>赏析由 Claude Opus 5.6 生成，需要你的 Claude API Key。</p><button class="btn btn-soft" data-act="key">填写 API Key</button>'
      : `<p>${esc(err.message)}</p><button class="btn" data-act="${err.badKey ? 'key">修改 API Key' : 'retry">重试'}</button>`;
    box.innerHTML = `<div class="problem">${actions}</div>`;
    if (!err.needKey) console.error(err);
  }
}
$('md').addEventListener('click', (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'retry') explain();
  if (act === 'key') openSettings(true);
});
$('explain').addEventListener('click', () => { explain(); if (innerWidth < 1080) $('analysis').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
$('regen').addEventListener('click', () => explain(true));
$('close-analysis').addEventListener('click', () => closeAnalysis());

// ---------- 朗读 ----------
const reader = new Reader();
let readingWhat = null; // 'poem' | 'analysis'
const idleLabel = { poem: ['read', '朗读'], analysis: ['read-analysis', '听赏析'] };
async function readAloud(what) {
  if (reader.state !== 'idle' && readingWhat === what) return reader.state === 'loading' ? reader.stop() : reader.toggle();
  reader.stop();
  const speed = SPEEDS[settings.speed];
  let units, els;
  if (what === 'poem') {
    units = verseUnits(poem);
    els = [null, ...$('lines').querySelectorAll('p')];
  } else {
    units = []; els = [];
    for (const el of $('md').querySelectorAll('h2,h3,h4,p,li,blockquote')) for (const text of proseChunks(el.textContent)) { units.push({ text, gap: 120 }); els.push(el); }
    if (units.length) units.at(-1).gap = 0;
  }
  readingWhat = what;
  const [btnId, label] = idleLabel[what], btn = $(btnId);
  let last = null;
  try {
    await reader.play(units, {
      voice: settings.voice, rate: what === 'poem' ? speed.verse : speed.prose,
      onFallback: (why) => toast(`${why}，先用系统语音朗读`),
      onUnit(i) {
        last?.classList.remove('now'); last = els[i] || null; last?.classList.add('now');
        if (what === 'poem') $('lines').classList.toggle('reading', i > 0);
        if (last) { const r = last.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 110) last.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      },
      onState(s) { setBtn(btn, { idle: 'play', loading: 'stop', playing: 'pause', paused: 'play' }[s], { idle: label, loading: '准备中', playing: '暂停', paused: '继续' }[s]); },
    });
  } catch (err) { toast(err.message); }
}
$('read').addEventListener('click', () => readAloud('poem'));
$('read-analysis').addEventListener('click', () => readAloud('analysis'));

$('copy').addEventListener('click', () => navigator.clipboard.writeText(`${poem.title}\n${$('byline').textContent}\n\n${poem.lines.join('\n')}`).then(() => toast('已复制全诗'), () => toast('复制失败')));

// ---------- 设置 ----------
const paintSeg = (id, v) => $(id).querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
$('speed').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; settings.speed = b.dataset.v; paintSeg('speed', b.dataset.v); saveSettings(); });
$('voice').innerHTML = VOICES.map(([v, label]) => `<option value="${v}">${label}</option>`).join('');
$('voice').addEventListener('change', () => { settings.voice = $('voice').value; saveSettings(); });
$('auto').addEventListener('change', () => { settings.auto = $('auto').checked; saveSettings(); });
$('key-clear').addEventListener('click', () => { $('key').value = ''; AI.setKey(''); toast('已清除 Key'); });

let explainAfterKey = false;
async function openSettings(forKey = false) {
  explainAfterKey = forKey;
  $('voice').value = settings.voice; $('auto').checked = settings.auto; $('key').value = AI.getKey();
  paintSeg('speed', settings.speed);
  $('settings').showModal();
  if (forKey) $('key').focus();
  const ready = (await AI.serverStatus()).ai.ready;
  $('key-server').hidden = !ready; $('key-form').hidden = ready;
}
$('open-settings').addEventListener('click', () => openSettings());
$('settings').addEventListener('click', (e) => { if (e.target === $('settings')) $('settings').close(); });
$('settings').addEventListener('close', () => {
  const key = $('key').value.trim();
  if (key !== AI.getKey()) { AI.setKey(key); if (key) toast('Key 已保存在这个浏览器'); }
  if (explainAfterKey && key) explain();
  explainAfterKey = false;
});

// ---------- 快捷键 ----------
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return closePops();
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || $('settings').open || e.target.closest('input, select, button, a')) return;
  if (e.key === ' ') { e.preventDefault(); draw(); }
  else if (busy) skip();
  else if (e.key === 'p') readAloud('poem');
  else if (e.key === 'a') $('explain').disabled || $('explain').click();
});

if (location.hash) document.querySelector('#intro span').textContent = '三十七万首诗里，这一首给你';
present('intro', current);
guard(updateFilter)();
AI.serverStatus();
