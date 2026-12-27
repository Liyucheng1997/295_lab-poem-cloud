// 朗读：Edge TTS（微软 Edge“大声朗读”用的在线语音，免费、无需 Key）。合成结果落盘缓存。
// 注意这是非官方接口，微软改动后可能失效；失效时前端会自动退回浏览器自带语音。
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const CACHE_DIR = path.resolve(import.meta.dirname, '..', 'data', 'cache', 'tts');
mkdirSync(CACHE_DIR, { recursive: true });
const VOICES = new Set(['Xiaoxiao', 'Xiaoyi', 'Yunxi', 'Yunjian', 'Yunyang']);
const MAX_TEXT = 300;

/** @returns {Promise<Buffer>} mp3 */
export async function speak({ text, voice, rate }) {
  text = String(text || '').trim();
  rate = Math.round(Number(rate));
  if (!text || text.length > MAX_TEXT || !VOICES.has(voice) || !(rate >= -50 && rate <= 50)) throw new RangeError('参数不正确');
  const file = path.join(CACHE_DIR, createHash('sha1').update(`${voice}|${rate}|${text}`).digest('hex') + '.mp3');
  if (existsSync(file)) return readFile(file);

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 8000, synthesisTimeoutMs: 15000 });
  try {
    await tts.setMetadata(`zh-CN-${voice}Neural`, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const ssmlSafe = text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const { audioStream } = tts.toStream(ssmlSafe, { rate: `${rate >= 0 ? '+' : ''}${rate}%` });
    const mp3 = Buffer.concat(await audioStream.toArray());
    if (!mp3.length) throw new Error('Edge TTS 没有返回音频');
    await writeFile(file, mp3);
    return mp3;
  } finally { tts.close(); }
}
