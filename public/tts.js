// AI 朗读。声音都是微软神经网络语音，按运行环境选来源：
//   1) 本地服务器（npm start）：/api/tts，调用 Edge TTS，无需 Key。
//   2) 在线版：shiyun.liyucheng.me/tts（见 worker/），转到 Azure 语音服务。
//   以上连不上或免费额度用完时，退回浏览器自带的 speechSynthesis。
import { serverStatus } from './ai.js';

const CLOUD = 'https://shiyun.liyucheng.me/tts';

/** 第一个是默认声音。 */
export const VOICES = [
  ['Xiaoyi', '晓依 · 灵动女声'],
  ['Yunyang', '云扬 · 沉稳男声'],
  ['Xiaoxiao', '晓晓 · 温暖女声'],
  ['Yunxi', '云希 · 清朗男声'],
  ['Yunjian', '云健 · 浑厚男声'],
];
// 诗要读得慢，赏析用接近正常的语速
export const SPEEDS = { slow: { verse: -40, prose: -15 }, normal: { verse: -25, prose: 0 }, fast: { verse: -10, prose: 20 } };

const pause = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true });
});

function browserVoices() {
  return new Promise((ok) => {
    if (!globalThis.speechSynthesis) return ok([]);
    const now = speechSynthesis.getVoices();
    if (now.length) return ok(now);
    const t = setTimeout(() => ok(speechSynthesis.getVoices()), 1500);
    speechSynthesis.addEventListener('voiceschanged', () => { clearTimeout(t); ok(speechSynthesis.getVoices()); }, { once: true });
  });
}
async function pickBrowserVoice(want) {
  const zh = (await browserVoices()).filter((v) => /^zh([-_](CN|Hans))?/i.test(v.lang) && !/HK|TW/i.test(v.lang));
  const rank = (v) => (v.name.includes(want) ? 8 : 0) + (/Natural|Neural/i.test(v.name) ? 4 : 0) + (/Google|Premium|Enhanced/i.test(v.name) ? 2 : 0) + (/Xiaoxiao|Yunxi/i.test(v.name) ? 1 : 0);
  return zh.sort((a, b) => rank(b) - rank(a))[0] || null;
}

/** 逐段朗读。units: [{ text, gap }]；回调 onUnit(下标)、onState('idle'|'loading'|'playing'|'paused')、onFallback(原因)。 */
export class Reader {
  state = 'idle';
  #audio = new Audio();
  #run = null;      // 当前一次朗读的 AbortController
  #engine = null;
  #handlers = {};

  #set(state) { this.state = state; this.#handlers.onState?.(state); }

  stop() {
    this.#run?.abort(new DOMException('stopped', 'AbortError'));
    this.#run = null;
    this.#audio.pause();
    globalThis.speechSynthesis?.cancel();
    if (this.state !== 'idle') { this.#set('idle'); this.#handlers.onUnit?.(-1); }
  }
  toggle() {
    if (this.state === 'playing') {
      if (this.#engine === 'server') this.#audio.pause(); else speechSynthesis.pause();
      this.#set('paused');
    } else if (this.state === 'paused') {
      if (this.#engine === 'server') { if (this.#audio.src && !this.#audio.ended) this.#audio.play(); } else speechSynthesis.resume();
      this.#set('playing');
    }
  }

  /** 读完返回 true，被打断返回 false；没有可用声音时抛错。 */
  async play(units, { voice = VOICES[0][0], rate = -25, ...handlers } = {}) {
    this.stop();
    this.#handlers = handlers;
    const run = this.#run = new AbortController();
    const { signal } = run;
    this.#set('loading');
    try {
      this.#engine = 'server';
      const base = (await serverStatus()).tts.ready ? 'api/tts' : CLOUD;
      signal.throwIfAborted();
      const clips = new Map();
      const clip = (i) => {
        if (!clips.has(i) && units[i]) {
          const q = new URLSearchParams({ text: units[i].text, voice, rate });
          const get = async (tries) => {
            const r = await fetch(`${base}?${q}`, { signal });
            if (r.status !== 429 || !tries) return r;
            await pause(4000, signal); // 免费档有频率限制，稍等再试
            return get(tries - 1);
          };
          const p = get(2).then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || '语音服务没有响应'); return r.blob(); });
          p.catch(() => {});
          clips.set(i, p);
        }
        return clips.get(i);
      };
      let local = null;
      for (let i = 0; i < units.length; i++) {
        if (this.#engine === 'server') {
          try {
            const pending = clip(i); clip(i + 1); clip(i + 2); // 提前合成后两段，句间不断档
            const blob = await pending;
            await this.#resumed(signal);
            this.#handlers.onUnit?.(i); this.#set('playing');
            await this.#playBlob(blob, signal);
          } catch (err) {
            if (signal.aborted) throw err;
            this.#engine = 'browser'; // 云端声音连不上：剩下的改用浏览器声音
            console.warn('改用系统语音：', err.message);
            this.#handlers.onFallback?.(err instanceof TypeError ? '连不上语音服务' : err.message);
          }
        }
        if (this.#engine === 'browser') {
          local ??= await pickBrowserVoice(voice);
          signal.throwIfAborted();
          if (!local) throw new Error('连不上语音服务，这个浏览器也没有中文语音，暂时无法朗读。');
          this.#handlers.onUnit?.(i); this.#set('playing');
          await this.#speak(units[i].text, local, rate, signal);
        }
        // 云端音频结尾自带约 0.8 秒静音，不用再停；浏览器语音没有
        if (this.#engine === 'browser') await pause(units[i].gap ?? 350, signal);
        await this.#resumed(signal);
      }
      this.#run = null;
      this.#set('idle'); this.#handlers.onUnit?.(-1);
      return true;
    } catch (err) {
      if (signal.aborted) return false;
      this.stop();
      throw err;
    }
  }

  async #resumed(signal) { while (this.state === 'paused') await pause(120, signal); }

  #playBlob(blob, signal) {
    return new Promise((ok, no) => {
      const url = URL.createObjectURL(blob), a = this.#audio;
      const done = (fn, v) => { a.onended = a.onerror = null; URL.revokeObjectURL(url); fn(v); };
      a.onended = () => done(ok); a.onerror = () => done(no, new Error('音频无法播放'));
      signal.addEventListener('abort', () => done(no, signal.reason), { once: true });
      a.src = url; a.play().catch((e) => { if (!signal.aborted && this.state !== 'paused') done(no, e); });
    });
  }
  #speak(text, voice, rate, signal) {
    return new Promise((ok, no) => {
      const u = this.utterance = new SpeechSynthesisUtterance(text); // 挂在实例上，避免 Chrome 提前回收导致 onend 不触发
      u.voice = voice; u.lang = voice.lang; u.rate = 1 + rate / 100;
      u.onend = () => ok();
      u.onerror = (e) => (signal.aborted ? no(signal.reason) : no(new Error(`朗读失败（${e.error}）`)));
      signal.addEventListener('abort', () => no(signal.reason), { once: true });
      speechSynthesis.speak(u);
    });
  }
}

/** 一首诗 → 朗读单元：0 是标题和作者，其后每行一段。 */
export const verseUnits = (poem) => [
  { text: `${poem.title.replace(/[・·：:（(].*$/, '')}。${/^(其他|)$/.test(poem.dynasty) ? '' : poem.dynasty + '，'}${/^(不详|佚名|无名氏)$/.test(poem.author) ? '佚名' : poem.author}。`, gap: 700 },
  ...poem.lines.map((text) => ({ text, gap: 450 })),
];

/** 一段长文字按句子切成 ≤90 字的小段。 */
export function proseChunks(text) {
  const out = [];
  for (const s of text.replace(/\s+/g, ' ').trim().match(/[^。！？；]+[。！？；]?[”』」）]*/g) || []) {
    if (out.length && out.at(-1).length + s.length <= 90) out[out.length - 1] += s; else out.push(s);
  }
  return out;
}
