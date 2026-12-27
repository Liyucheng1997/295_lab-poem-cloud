// AI 赏析（本地服务器）：用官方 SDK 调 Claude API，流式返回，结果落盘缓存，避免同一首诗重复计费。
// 凭据由 SDK 自动解析：环境变量 / .env 里的 ANTHROPIC_API_KEY，或 `ant auth login` 的登录。
import Anthropic from '@anthropic-ai/sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MODEL, buildRequest, readResult, explainError } from '../public/prompt.js';

const CACHE_DIR = path.resolve(import.meta.dirname, '..', 'data', 'cache', MODEL);
mkdirSync(CACHE_DIR, { recursive: true });
const cachePath = (id) => path.join(CACHE_DIR, `${id}.json`);

let client = null;
const getClient = () => (client ??= new Anthropic());

export function getCached(id) {
  const p = cachePath(id);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** 凭据能不能用这个模型：查一次模型信息（免费）。成功后不再重复检查。 */
let ready = null;
export async function aiStatus() {
  if (ready) return ready;
  try {
    await getClient().models.retrieve(MODEL, {}, { maxRetries: 0, timeout: 6000 });
    return (ready = { ready: true, model: MODEL });
  } catch (err) {
    return { ready: false, model: MODEL, message: err instanceof Anthropic.APIError ? explainError(err, Anthropic) : '服务器没有配置 API 凭据' };
  }
}

export async function appreciate(poem, onDelta, signal) {
  try {
    const stream = getClient().beta.messages.stream(buildRequest(poem), { signal }).on('text', onDelta);
    const result = readResult(await stream.finalMessage());
    writeFileSync(cachePath(poem.id), JSON.stringify(result), 'utf8');
    return result;
  } catch (err) {
    throw new Error(explainError(err, Anthropic));
  }
}
