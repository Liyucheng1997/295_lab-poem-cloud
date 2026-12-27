// 诗云 · 本地服务器：托管 public/，并提供 AI 赏析（Claude API）和朗读（Edge TTS）。
import express from 'express';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import * as Data from '../public/data.js';
import { aiStatus, appreciate, getCached } from './ai.js';
import { speak } from './tts.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3296);
const HOST = process.env.HOST || '127.0.0.1'; // 默认只允许本机访问，免得局域网里别人用掉你的 API 额度

// 诗文直接读网页用的静态分片，没有下载 1.1GB 的 poetry.db 也能运行
Data.setLoader(async (p) => {
  const file = path.join(PUBLIC, p);
  if (!existsSync(file)) throw new Error(`${p} 404`);
  return JSON.parse(gunzipSync(await readFile(file)));
});

const app = express();
app.disable('x-powered-by');

app.use(express.static(PUBLIC, {
  etag: true,
  setHeaders(res, p) {
    // 大文件（银河数据、第三方库）长缓存；页面与脚本每次校验
    if (p.endsWith('.bin') || p.includes(`${path.sep}vendor${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=86400');
    else res.setHeader('Cache-Control', 'no-cache');
  },
}));

// 别的网站不能借用户的浏览器来调用本机接口（会花 API 额度）
app.use('/api', (req, res, next) => (['cross-site', 'same-site'].includes(req.get('sec-fetch-site')) ? res.status(403).json({ error: 'forbidden' }) : next()));

app.get('/api/status', async (_req, res) => res.set('Cache-Control', 'no-store').json({ server: true, ai: await aiStatus(), tts: { ready: true } }));

const poemOf = (req) => { const id = Number(req.params.id); return Number.isInteger(id) && id > 0 ? Data.getPoem(id) : null; };

app.get('/api/daily', async (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') && !Number.isNaN(Date.parse(req.query.date)) ? req.query.date : Data.localDateString();
  res.json(await Data.getDailyPoem(date));
});

app.get('/api/random', async (req, res) => {
  const poem = await Data.drawPoem({ theme: String(req.query.theme || ''), author: String(req.query.author || ''), famousOnly: req.query.all !== '1' });
  if (!poem) return res.status(404).json({ error: 'not found' });
  res.json(poem);
});

app.get('/api/poem/:id', async (req, res) => {
  const poem = await poemOf(req);
  if (!poem) return res.status(404).json({ error: 'not found' });
  res.json({ ...poem, appreciation_cached: !!getCached(poem.id) });
});

// AI 赏析（SSE）：event: delta {text} / done {text, model, cached} / fail {message}
app.get('/api/appreciate/:id', async (req, res) => {
  const poem = await poemOf(req);
  if (!poem) return res.status(404).json({ error: 'not found' });
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const cached = req.query.force === '1' ? null : getCached(poem.id);
  if (cached) { send('done', { ...cached, cached: true }); return res.end(); }

  const ac = new AbortController();
  res.on('close', () => ac.abort());
  try {
    send('done', { ...await appreciate(poem, (text) => send('delta', { text }), ac.signal), cached: false });
  } catch (err) {
    if (!ac.signal.aborted) send('fail', { message: err.message });
  }
  res.end();
});

// 朗读一段文字 → mp3
app.get('/api/tts', async (req, res) => {
  try {
    const mp3 = await speak(req.query);
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=604800' }).send(mp3);
  } catch (err) {
    res.status(err instanceof RangeError ? 400 : 502).json({ error: err.message });
  }
});

// 需要原始数据库的接口：全文搜索、作者作品、统计
const hasDb = existsSync(process.env.POETRY_DB || path.join(ROOT, 'data', 'poetry.db'));
if (hasDb) {
  const db = await import('./db.js');
  app.get('/api/stats', (_req, res) => res.json(db.stats()));
  app.get('/api/search', (req, res) => {
    const q = String(req.query.q || '').slice(0, 50);
    res.json({ poems: db.search(q, 30), authors: db.searchAuthors(q, 8) });
  });
  app.get('/api/author/:name', (req, res) => res.json(db.getPoemsByAuthor(req.params.name, Math.min(Number(req.query.limit) || 50, 200), Number(req.query.offset) || 0)));
}

app.listen(PORT, HOST, async (err) => {
  if (err) { console.error(err.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用，诗云可能已经在运行。` : err.message); process.exit(1); }
  console.log(`诗云已启动  http://localhost:${PORT}`);
  const ai = await aiStatus();
  console.log(ai.ready ? `AI 赏析：${ai.model}` : `AI 赏析：${ai.message}。在 .env 里填 ANTHROPIC_API_KEY 后重启，或在网页设置里填 Key。`);
  console.log('朗读：Edge TTS');
});
