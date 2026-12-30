// 诗文清理与小工具：构建脚本（Node）和网页共用，不依赖 DOM。

const clauses = (s) => s.split(/[，、；。！？,;!?]/).filter(Boolean).length;

/** 是否缺句：某行停在逗号上，后面又不是它的下半句（数据库里约 1 万首全唐诗有这个问题）。 */
export function isBroken(lines) {
  return lines.some((l, i) => /[，、,]$/.test(l) && (i === lines.length - 1 || clauses(lines[i + 1]) > 1));
}

/** 正文规整：去掉「(某 一作：某)」校记和缺字补字的方括号，拼回被拆开的上下半句，补上行末句号。 */
export function cleanLines(lines) {
  const out = [];
  for (const raw of lines) {
    // 王勃《杜少府之任蜀州》里「海内」与「存」被误连成了计算机词语。
    const l = raw.replace('海记忆体知己，天涯若比邻', '海内存知己，天涯若比邻')
      .replace(/[[\]〔〕]/g, '').replace(/[（(][^（）()]*(一作|通|同)[：:]?[^（）()]*[）)]/g, '').trim();
    if (!l) continue;
    if (out.length && /[，、,]$/.test(out.at(-1)) && clauses(l) === 1) out[out.length - 1] += l;
    else out.push(l);
  }
  return out.map((l) => (/[\u3400-\u9fff]$/.test(l) ? l + '。' : l));
}

/** 标题规整：「虞美人·虞美人·春花秋月何时了」→「虞美人·春花秋月何时了」，去掉乐府总集前缀。 */
export function cleanTitle(title) {
  const t = String(title || '').replace(/^(相和歌辞|杂曲歌辞|横吹曲辞|近代曲辞|琴曲歌辞|舞曲歌辞|清商曲辞|杂歌谣辞|郊庙歌辞|鼓吹曲辞|乐府杂曲：鼓吹曲辞|新乐府辞)[：\s]+/, '').replace(/[《》]/g, '').replace(/\s+/g, ' ').trim();
  const parts = t.split('·');
  return parts.filter((p, i) => p !== parts[i - 1]).join('·') || '无题';
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 极简 Markdown → HTML（标题 / 段落 / 列表 / 引用 / 粗体 / 行内代码），先转义再套标签。 */
export function md(src) {
  const lines = src.replace(/\r/g, '').split('\n');
  let html = '', list = null, para = [];
  const inline = (t) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(?<![*\w])\*(?!\s)([^*]+?)\*(?![*\w])/g, '<em>$1</em>');
  const flushP = () => { if (para.length) { html += `<p>${inline(para.join(''))}</p>`; para = []; } };
  const flushL = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of lines) {
    const l = raw.trimEnd();
    let m;
    if (!l.trim()) { flushP(); flushL(); continue; }
    if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flushP(); flushL(); const lv = Math.min(4, m[1].length + 1); html += `<h${lv}>${inline(m[2])}</h${lv}>`; continue; }
    if ((m = l.match(/^>\s?(.*)$/))) { flushP(); flushL(); html += `<blockquote>${inline(m[1])}</blockquote>`; continue; }
    if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) { flushP(); if (list !== 'ul') { flushL(); list = 'ul'; html += '<ul>'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if ((m = l.match(/^\s*\d+[.、]\s*(.*)$/))) { flushP(); if (list !== 'ol') { flushL(); list = 'ol'; html += '<ol>'; } html += `<li>${inline(m[1])}</li>`; continue; }
    if (/^(-{3,}|\*{3,})$/.test(l.trim())) { flushP(); flushL(); html += '<hr/>'; continue; }
    flushL(); para.push(l.trim());
  }
  flushP(); flushL();
  return html;
}
