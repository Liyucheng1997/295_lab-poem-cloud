// https://shiyun.liyucheng.me（Cloudflare Worker）
//   /tts   在线版的朗读：浏览器 → 这里 → Azure 语音服务 → mp3
//   其他   跳转到诗云网站
// Azure 密钥只存在 Worker 的加密变量 AZURE_SPEECH_KEY 里，不会出现在网页或仓库中。
const VOICES = new Set(['Xiaoyi', 'Yunyang', 'Xiaoxiao', 'Yunxi', 'Yunjian']);
const MAX_TEXT = 300;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== '/tts') return Response.redirect(env.SITE, 302);
    const origin = request.headers.get('Origin') || '';
    // 只给自己的网站用，免得别人消耗免费额度
    if (!env.ALLOWED_ORIGINS.split(',').includes(origin)) return new Response('forbidden', { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    const fail = (status, error) => Response.json({ error }, { status, headers });
    if (request.method !== 'GET') return fail(405, '只支持 GET');

    const q = url.searchParams;
    const text = (q.get('text') || '').trim(), voice = q.get('voice'), rate = Math.round(Number(q.get('rate') ?? 0));
    if (!text || text.length > MAX_TEXT || !VOICES.has(voice) || !(rate >= -50 && rate <= 50)) return fail(400, '参数不正确');
    // 同一句同一声音只向 Azure 要一次，之后由 Cloudflare 缓存提供，不再消耗额度
    const cacheKey = `${url.origin}/tts?${new URLSearchParams({ text, voice, rate })}`;
    const hit = await caches.default.match(cacheKey);
    if (hit) return new Response(hit.body, { headers: { ...headers, 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=2592000, immutable', 'X-Cache': 'HIT' } });
    const { success } = await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'local' });
    if (!success) return fail(429, '请求太频繁，请稍后再试');

    const safe = text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    const res = await fetch(`https://${env.AZURE_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
        'User-Agent': 'shiyun-tts',
      },
      body: `<speak version="1.0" xml:lang="zh-CN"><voice name="zh-CN-${voice}Neural"><prosody rate="${rate >= 0 ? '+' : ''}${rate}%">${safe}</prosody></voice></speak>`,
    });
    if (!res.ok) {
      console.error('Azure', res.status, (await res.text()).slice(0, 200));
      return fail(res.status === 429 ? 429 : 502, res.status === 429 ? '语音服务繁忙或本月免费额度已用完' : '语音服务暂时不可用');
    }
    const mp3 = await res.arrayBuffer(), audio = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=2592000, immutable' };
    ctx.waitUntil(caches.default.put(cacheKey, new Response(mp3, { headers: audio })));
    return new Response(mp3, { headers: { ...headers, ...audio, 'X-Cache': 'MISS' } });
  },
};
