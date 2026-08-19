// AI 赏析：通过本机 Claude Code CLI（`claude -p`）调用 Sonnet，走用户本地订阅额度，无需 API Key。
// 输出以 stream-json 方式逐字流回，前端用 SSE 接收。结果落盘缓存，避免同一首诗重复计费。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'data', 'cache', 'appreciation');
mkdirSync(CACHE_DIR, { recursive: true });

export const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
export const CLAUDE_MODEL = process.env.CLAUDE_MODEL || 'sonnet'; // 别名 → 当前 Sonnet（Sonnet 5）

const SYSTEM_PROMPT = `你是一位学养深厚、文笔优美的中国古典诗词鉴赏家。用户会给你一首古诗词，请用简体中文写一篇赏析，要求：
1. 先用一两句话点出这首作品的整体意境与基调；
2. 逐联/逐句解读：意象、用典、炼字、章法与情感脉络，必要时引用原句；
3. 说明写作背景（若不确定请明确说明“据传”“一般认为”，不要杜撰史料）；
4. 指出它在诗史或作者创作中的位置，以及值得今人品味之处；
5. 结尾一小段给出个人化的感悟。
使用 Markdown 小标题与段落，总长 500～900 字。不要输出与赏析无关的内容，不要使用工具。`;

function cachePath(id) { return path.join(CACHE_DIR, `${id}.md`); }

export function getCached(id) {
  const p = cachePath(id);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
}

function buildUserPrompt(poem) {
  return `请赏析下面这首作品：\n\n《${poem.title}》\n${poem.dynasty}·${poem.author}\n\n${poem.lines.join('\n')}`;
}

/**
 * 流式生成赏析。
 * @param {object} poem getPoem 的返回值
 * @param {(text:string)=>void} onDelta 收到增量文本
 * @returns {Promise<string>} 完整文本
 */
export function appreciate(poem, onDelta, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      '-p', buildUserPrompt(poem),
      '--model', CLAUDE_MODEL,
      '--system-prompt', SYSTEM_PROMPT,
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--tools', '',            // 纯文本生成，不给任何工具
      '--strict-mcp-config',    // 不加载用户的 MCP 服务器，启动更快
      '--setting-sources', '',  // 不读取 CLAUDE.md/settings，避免无关上下文
      '--max-turns', '1',
    ];
    const child = spawn(CLAUDE_BIN, args, {
      cwd: ROOT,
      env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      windowsHide: true,
    });
    let full = '';
    let resultText = null;
    let stderr = '';
    let buf = '';

    const handleLine = (line) => {
      if (!line.trim()) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === 'stream_event') {
        const e = ev.event;
        if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') {
          full += e.delta.text;
          onDelta?.(e.delta.text);
        }
      } else if (ev.type === 'result') {
        if (ev.is_error) {
          reject(new Error(ev.result || ev.error || 'claude 返回错误'));
        } else if (typeof ev.result === 'string') {
          resultText = ev.result;
        }
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { handleLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (err) => reject(new Error(`无法启动 claude CLI（${CLAUDE_BIN}）：${err.message}`)));
    child.on('close', (code) => {
      if (buf) handleLine(buf);
      const text = (full || resultText || '').trim();
      if (!text) return reject(new Error(`claude 退出码 ${code}，无输出。${stderr.slice(-500)}`));
      // 若流式没拿到增量（老版本 CLI），补发完整文本
      if (!full && resultText) onDelta?.(resultText);
      writeFileSync(cachePath(poem.id), text, 'utf8');
      resolve(text);
    });
    signal?.addEventListener('abort', () => { try { child.kill(); } catch { /* ignore */ } });
  });
}
