// AI 赏析（前端）。都调用 Claude API，凭据来自两处，自动选择：
//   1) 本地服务器（npm start）配置了 API 凭据：走 /api/appreciate，Key 不进浏览器。
//   2) 否则（在线版，或本地没配）：浏览器用官方 SDK 直连 api.anthropic.com，Key 由用户填写、只存本机 localStorage。
// 生成结果缓存在 localStorage，同一首诗不重复计费。
import { MODEL, MODEL_LABEL, buildRequest, readResult, explainError } from './prompt.js';
export { MODEL, MODEL_LABEL };

const KEY_STORE = 'shiyun:anthropic-key';
const CACHE_PREFIX = 'shiyun:appr2:'; // 旧前缀 shiyun:appr: 是 Sonnet 生成的，不再读取

// ---- 本地服务器状态 ----
let statusPromise = null;
/** { ai: {ready, message}, tts: {ready} }；没有本地服务器时都是 false。 */
export function serverStatus(refresh = false) {
  if (!statusPromise || refresh) {
    statusPromise = fetch('api/status', { cache: 'no-store' })
      .then((r) => (r.ok && r.headers.get('content-type')?.includes('json') ? r.json() : null))
      .catch(() => null)
      .then((s) => s || { ai: { ready: false }, tts: { ready: false }, server: false });
  }
  return statusPromise;
}

export const getKey = () => localStorage.getItem(KEY_STORE) || '';
export const setKey = (k) => { k = (k || '').trim(); if (k) localStorage.setItem(KEY_STORE, k); else localStorage.removeItem(KEY_STORE); };

export function getCached(id) {
  try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + id)); } catch { return null; }
}
function setCached(id, value) {
  const save = () => localStorage.setItem(CACHE_PREFIX + id, JSON.stringify(value));
  try { save(); } catch { // 空间不足：清掉一半缓存再试
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('shiyun:appr'));
    keys.slice(0, Math.ceil(keys.length / 2)).forEach((k) => localStorage.removeItem(k));
    try { save(); } catch { /* 放弃缓存 */ }
  }
}

export class NeedKeyError extends Error { constructor() { super('需要 Anthropic API Key'); this.needKey = true; } }

/** 流式生成赏析 → { text, model, cached }。 */
export async function appreciate(poem, { force = false, onDelta, signal } = {}) {
  const hit = !force && getCached(poem.id);
  if (hit) return { ...hit, cached: true };
  const status = await serverStatus();
  signal?.throwIfAborted();
  const result = status.ai.ready ? await viaServer(poem.id, force, onDelta, signal) : await viaBrowser(poem, onDelta, signal);
  setCached(poem.id, result);
  return { ...result, cached: false };
}

function viaServer(id, force, onDelta, signal) {
  return new Promise((resolve, reject) => {
    const es = new EventSource(`api/appreciate/${id}${force ? '?force=1' : ''}`);
    const end = (fn, v) => { es.close(); fn(v); };
    es.addEventListener('delta', (e) => onDelta?.(JSON.parse(e.data).text));
    es.addEventListener('done', (e) => { const { text, model } = JSON.parse(e.data); end(resolve, { text, model }); });
    es.addEventListener('fail', (e) => end(reject, new Error(JSON.parse(e.data).message)));
    // 不让 EventSource 自动重连：重连会重新生成、重复计费
    es.addEventListener('error', () => end(reject, new Error('与本地服务器的连接中断。')));
    signal?.addEventListener('abort', () => end(reject, signal.reason));
  });
}

async function viaBrowser(poem, onDelta, signal) {
  const apiKey = getKey();
  if (!apiKey) throw new NeedKeyError();
  const { default: Anthropic } = await import('./vendor/anthropic.js');
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  try {
    const stream = client.beta.messages.stream(buildRequest(poem), { signal }).on('text', (t) => onDelta?.(t));
    return readResult(await stream.finalMessage());
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    throw Object.assign(new Error(explainError(err, Anthropic)), { badKey: err instanceof Anthropic.AuthenticationError });
  }
}
