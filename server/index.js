// 诗云 · 服务端入口
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPoem, getPoemsByAuthor, search, searchAuthors, getDailyPoem, getRandomPoem, stats, localDateString } from './db.js';
import { spawnSync } from 'node:child_process';
import { appreciate, getCached, CLAUDE_MODEL, CLAUDE_BIN } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3296);

const app = express();
app.disable('x-powered-by');

// 静态资源（银河数据、前端）
app.use(express.static(path.join(ROOT, 'public'), {
  etag: true,
  setHeaders(res, p) {
    // 大文件（银河数据、three.js）长缓存；页面与脚本每次校验
    if (p.endsWith('.bin') || p.includes(`${path.sep}vendor${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=86400');
    else res.setHeader('Cache-Control', 'no-cache');
  },
}));

app.get('/api/stats', (_req, res) => res.json(stats()));

app.get('/api/daily', (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : localDateString();
  res.json(getDailyPoem(date));
});

app.get('/api/random', (req, res) => {
  res.json(getRandomPoem(req.query.all !== '1'));
});

app.get('/api/poem/:id', (req, res) => {
  const id = Number(req.params.id);
  const poem = Number.isInteger(id) ? getPoem(id) : null;
  if (!poem) return res.status(404).json({ error: 'not found' });
  poem.appreciation_cached = !!getCached(id);
  res.json(poem);
});

app.get('/api/search', (req, res) => {
  const q = String(req.query.q || '').slice(0, 50);
  res.json({ poems: search(q, 30), authors: searchAuthors(q, 8) });
});

app.get('/api/author/:name', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const offset = Number(req.query.offset) || 0;
  res.json(getPoemsByAuthor(req.params.name, limit, offset));
});

// AI 赏析：Server-Sent Events 流
// event: delta  {text}   增量
// event: done   {text}   完整文本（含缓存命中）
// event: fail   {message}
app.get('/api/appreciate/:id', async (req, res) => {
  const id = Number(req.params.id);
  const poem = Number.isInteger(id) ? getPoem(id) : null;
  if (!poem) return res.status(404).json({ error: 'not found' });

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const force = req.query.force === '1';
  const cached = force ? null : getCached(id);
  if (cached) {
    send('done', { text: cached, cached: true, model: CLAUDE_MODEL });
    return res.end();
  }

  const ac = new AbortController();
  req.on('close', () => ac.abort());
  try {
    const text = await appreciate(poem, (t) => send('delta', { text: t }), { signal: ac.signal });
    send('done', { text, cached: false, model: CLAUDE_MODEL });
  } catch (err) {
    send('fail', { message: err.message });
  }
  res.end();
});

app.get('/api/appreciation/:id', (req, res) => {
  const text = getCached(Number(req.params.id));
  if (!text) return res.status(404).json({ error: 'not cached' });
  res.json({ text });
});

app.listen(PORT, () => {
  const s = stats();
  console.log(`诗云已启动  http://localhost:${PORT}`);
  console.log(`诗 ${s.poems} 首 · 作者 ${s.authors} · 每日一诗候选池 ${s.dailyPool} 首 · AI 模型 ${CLAUDE_MODEL}（本机 claude CLI）`);
  const v = spawnSync(CLAUDE_BIN, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (v.error || v.status !== 0) console.warn(`⚠ 未找到 claude CLI（${CLAUDE_BIN}），AI 赏析不可用。请安装并登录 Claude Code，或设置环境变量 CLAUDE_BIN。`);
  else console.log(`Claude Code CLI ${v.stdout.trim()}`);
});
