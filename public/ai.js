// 诗云 · AI 赏析（前端）。两种后端，自动选择：
//   1) 本地服务器模式：`npm start` 起的 Express 提供 /api/appreciate（走本机 Claude Code CLI 订阅额度，SSE 流）。
//   2) 静态模式（GitHub Pages）：浏览器直连 Anthropic Messages API，API Key 由用户填写、只存本机 localStorage，
//      请求直接发往 api.anthropic.com，不经过任何第三方服务器。
// 两种模式下生成结果都缓存到 localStorage（同一首诗不重复计费）。

export const MODEL = 'claude-sonnet-5';
const KEY_STORE = 'shiyun:anthropic-key';
const CACHE_PREFIX = 'shiyun:appr:';

const SYSTEM_PROMPT = `你是一位学养深厚、文笔优美的中国古典诗词鉴赏家。用户会给你一首古诗词，请用简体中文写一篇赏析，要求：
1. 先用一两句话点出这首作品的整体意境与基调；
2. 逐联/逐句解读：意象、用典、炼字、章法与情感脉络，必要时引用原句；
3. 说明写作背景（若不确定请明确说明“据传”“一般认为”，不要杜撰史料）；
4. 指出它在诗史或作者创作中的位置，以及值得今人品味之处；
5. 结尾一小段给出个人化的感悟。
使用 Markdown 小标题与段落，总长 500～900 字。不要输出与赏析无关的内容，不要使用工具。`;

let serverMode = null; // null = 未探测
export async function detectServer() {
  if (serverMode !== null) return serverMode;
  try {
    const r = await fetch('api/stats', { method: 'HEAD', cache: 'no-store' });
    serverMode = r.ok;
  } catch { serverMode = false; }
  return serverMode;
}
export const isServerMode = () => serverMode === true;

export const getKey = () => localStorage.getItem(KEY_STORE) || '';
export const setKey = (k) => { k = (k || '').trim(); if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); };

export const getCached = (id) => localStorage.getItem(CACHE_PREFIX + id);
function setCached(id, text) {
  try { localStorage.setItem(CACHE_PREFIX + id, text); }
  catch { // 空间不足：清掉最旧的一半缓存再试
    const keys = Object.keys(localStorage).filter(k => k.startsWith(CACHE_PREFIX));
    keys.slice(0, Math.ceil(keys.length / 2)).forEach(k => localStorage.removeItem(k));
    try { localStorage.setItem(CACHE_PREFIX + id, text); } catch { /* 放弃缓存 */ }
  }
}

function userPrompt(poem) {
  return `请赏析下面这首作品：\n\n《${poem.title}》\n${poem.dynasty}·${poem.author}\n\n${poem.lines.join('\n')}`;
}

export class NeedKeyError extends Error { constructor() { super('需要 Anthropic API Key'); this.needKey = true; } }

/**
 * 流式生成赏析。
 * @returns {Promise<{text:string, cached:boolean, model:string}>}
 */
export async function appreciate(poem, { force = false, onDelta, signal } = {}) {
  if (!force) { const c = getCached(poem.id); if (c) return { text: c, cached: true, model: MODEL }; }
  const text = (await detectServer())
    ? await viaServer(poem.id, force, onDelta, signal)
    : await viaAnthropic(poem, onDelta, signal);
  setCached(poem.id, text);
  return { text, cached: false, model: MODEL };
}

function viaServer(id, force, onDelta, signal) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`api/appreciate/${id}${force ? '?force=1' : ''}`);
    let retries = 0;
    const done = (fn) => { es.close(); fn(); };
    es.addEventListener('delta', (e) => onDelta?.(JSON.parse(e.data).text));
    es.addEventListener('done', (e) => done(() => resolve(JSON.parse(e.data).text)));
    es.addEventListener('fail', (e) => { let m = '未知错误'; try { m = JSON.parse(e.data).message; } catch { /* ignore */ } done(() => reject(new Error(m))); });
    es.addEventListener('error', () => { if (++retries >= 3) done(() => reject(new Error('与服务器的连接中断'))); });
    signal?.addEventListener('abort', () => done(() => reject(new DOMException('aborted', 'AbortError'))));
  });
}

async function viaAnthropic(poem, onDelta, signal) {
  const key = getKey();
  if (!key) throw new NeedKeyError();
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: MODEL, max_tokens: 2048, stream: true,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userPrompt(poem) }],
    }),
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const j = await res.json(); msg = j.error?.message || msg; } catch { /* ignore */ }
    if (res.status === 401) msg = 'API Key 无效或已过期（401）。请在「AI 设置」里重新填写。';
    throw new Error(msg);
  }
  // 解析 SSE 流
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const dataLine = block.split('\n').find(l => l.startsWith('data:'));
      if (!dataLine) continue;
      let ev; try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { full += ev.delta.text; onDelta?.(ev.delta.text); }
      else if (ev.type === 'error') throw new Error(ev.error?.message || 'API 返回错误');
    }
  }
  if (!full.trim()) throw new Error('模型没有返回内容');
  return full.trim();
}
