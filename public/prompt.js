// AI 赏析的模型与提示词：本地服务器和浏览器直连共用这一份。
export const MODEL = 'claude-opus-5-6';
export const MODEL_LABEL = 'Claude Opus 5.6';

const SYSTEM = `你是一位学养深厚、文笔清雅的中国古典诗词讲解者。用户给你一首古诗词，请写一篇让普通读者读得懂、也读得进去的赏析，用简体中文。

严格按这个结构输出 Markdown，不要加总标题，也不要写开场白或结束语：

> 用一句话点出这首作品最动人的地方（30 字以内）

## 白话
把全诗译成通顺优美的现代汉语，按原诗的层次分段，不要逐字硬译。

## 词句
用列表解释 2～5 个今人不易懂的字词、典故或地名，每条写成「- **词**：解释」。确实没有难点就省略这一节。

## 赏析
2～4 段。讲清楚意象如何组织、哪个字用得好、情感怎样推进。说到哪一句就引用哪一句，不要空泛地夸。

## 背景
1 段。作者写诗时的处境和这首诗的位置。

要求：
- 总长 500～800 字。作品只有四句时可以更短，长篇可以略长。
- 史实只写你有把握的。写作年份、本事有争议或不确定时，写明“一般认为”或“具体背景不详”，不要编造。
- 给出的正文可能和通行本有个别异文，以给出的正文为准；若差别值得一提，在「词句」里说明。
- 作品冷僻时照样认真读文本本身，不要假装它很有名。`;

const userPrompt = (poem) => `《${poem.title}》\n${poem.dynasty} · ${poem.author}\n\n${poem.lines.join('\n')}`;

/** 传给 client.beta.messages.stream() 的参数。 */
export const buildRequest = (poem) => ({
  model: MODEL,
  max_tokens: 16000,
  output_config: { effort: 'medium' },
  // 极少数情况下安全分类器会误拒，交给服务端自动换模型重试
  betas: ['server-side-fallback-2026-07-01'],
  fallbacks: 'default',
  system: SYSTEM,
  messages: [{ role: 'user', content: userPrompt(poem) }],
});

/** 从最终消息里取正文；被拒绝或为空时抛错。 */
export function readResult(message) {
  if (message.stop_reason === 'refusal') throw new Error('模型没有回答这首诗，请换一首或稍后再试。');
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new Error('模型没有返回内容，请重试。');
  return { text, model: message.model };
}

/** SDK 错误 → 给用户看的中文说明。Anthropic 是 SDK 的默认导出。 */
export function explainError(err, Anthropic) {
  if (err instanceof Anthropic.AuthenticationError) return 'API Key 无效或已过期，请在设置里重新填写。';
  if (err instanceof Anthropic.PermissionDeniedError) return `这个 API Key 没有权限使用 ${MODEL_LABEL}。`;
  if (err instanceof Anthropic.RateLimitError) return '请求太频繁或额度已到上限，请稍后再试。';
  if (err instanceof Anthropic.APIConnectionError) return '连不上 api.anthropic.com，请检查网络。';
  if (err instanceof Anthropic.APIError) return /credit balance/i.test(err.message) ? 'API 账户余额不足，请到 Claude Console 充值。' : `Claude API 返回错误（${err.status ?? '未知'}）：${err.message}`;
  return err.message;
}
