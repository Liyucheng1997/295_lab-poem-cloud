// 从静态诗库走到朗读输入，不访问网络，也不消耗语音服务额度。
// 在仓库根目录运行 node scripts/check-recitation.js，再按下表人工试听。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { getPoem, setLoader } from '../public/data.js';
import { verseUnits } from '../public/tts.js';

setLoader(async (path) => {
  const file = new URL('../public/' + path, import.meta.url);
  return JSON.parse(gunzipSync(await readFile(file)).toString('utf8'));
});

// 读音是人工核对的目标，程序仅检查原句是否完整传到朗读端。
const samples = [
  [396, '朝辞白帝彩云间', '朝 zhāo（清晨）'],
  [396, '千里江陵一日还', '还 huán（返回）'],
  [396, '轻舟已过万重山', '重 chóng（层）'],
  [26999, '都护在燕然', '燕 yān（燕然山）'],
  [24669, '海内存知己，天涯若比邻', '核对五言节奏，前半句应为五个字'],
];

const rows = [];
for (const [id, line, note] of samples) {
  const poem = await getPoem(id);
  assert.ok(poem, '诗库中未找到 ' + id);
  const units = verseUnits(poem);
  assert.ok(units.slice(1).some(({ text }) => text.includes(line)), poem.title + ' 缺少「' + line + '」');
  rows.push({ 篇目: poem.author + '《' + poem.title + '》', 原句: line, 试听要点: note });
}
console.table(rows);
