# 诗云

每天一首古诗，随手再抽一首。按题材或诗人抽诗，**Claude Opus 5.6** 写赏析，微软神经网络语音朗读。另有一座由 371,313 首古诗组成的银河，每一颗星都是一首诗。

**在线版（GitHub Pages，纯静态）：<https://liyucheng1997.github.io/295_lab-poem-cloud/>**

## 两个页面

- **首页** `index.html`：人在诗云之中。打开时银河旋开，一颗星飞出来，绽开成今天的诗；点「抽一首」，眼前的诗收回云里，符合条件的星亮起，再抽出下一颗。每颗星都是那首诗在银河里的真实位置。动画途中点一下屏幕或按任意键可以跳过；系统开了「减少动态效果」时只做淡入。底部选题材（思乡、送别、边塞等 12 种）和诗人，点「抽一首」。每首诗都能朗读、看 AI 赏析、听赏析。
- **星空** `galaxy.html`：37 万首诗的三维银河，可以搜索全部诗题、首句和诗人。首页右上角的「星空」会直接飞到当前这首诗的位置。

快捷键（首页）：空格 抽一首 · `p` 朗读 · `a` 赏析。（星空）：`/` 搜索 · `r` 随缘一首 · `Esc` 关闭面板。

## 运行

```
npm install      # 会自动准备 three.js 和 Anthropic SDK 的浏览器版本
npm start        # http://localhost:3296
```

需要 Node.js ≥ 22.5。诗文数据已随仓库提交，不用下载数据库就能运行。

### 配置 AI 赏析（Claude API）

任选一种：

- **本地版**：把 `.env.example` 复制成 `.env`，填入 `ANTHROPIC_API_KEY`，重启。Key 只在服务器端使用，不进浏览器。已用 `ant auth login` 登录过的也可以直接用（[ant CLI](https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart)）。
- **在线版**，或本地没配 `.env`：在网页「设置」里填 Key。Key 只存在这个浏览器的 localStorage，直接发给 Anthropic。

生成过的赏析会缓存，同一首诗不重复计费。

### 朗读

5 种微软神经网络声音，默认晓依，另有云扬、晓晓、云希、云健，在「设置」里切换。两个版本声音相同，来源不同：

| | 来源 | 说明 |
|---|---|---|
| 本地版 | Edge TTS | 免费、无需 Key。非官方接口，将来可能失效 |
| 在线版 | Azure 语音服务（免费 F0 档，每月 50 万字符） | 经 `https://shiyun.liyucheng.me/tts` 转发，任何浏览器都能用 |

连不上或额度用完时，会提示并退回浏览器自带的语音。

转发服务在 `worker/`（Cloudflare Worker，只接受本网站的请求，读过的句子会缓存）。Azure 密钥存在 Worker 的加密变量里，不在仓库中。自己部署时改掉 `worker/wrangler.toml` 里的域名和网址，以及 `public/tts.js` 里的 `CLOUD`，然后：

```
cd worker
npx wrangler secret put AZURE_SPEECH_KEY
npx wrangler deploy
```

## 数据来源

[palemoky/chinese-poetry-api v0.6.0](https://github.com/palemoky/chinese-poetry-api/releases/tag/v0.6.0) 的 `poetry.db.gz`（SQLite，压缩 639 MB，解压 1.1 GB），放在 `data/poetry.db`。

下载并解压（任选其一）：

```bash
curl -L -o data/poetry.db.gz https://github.com/palemoky/chinese-poetry-api/releases/download/v0.6.0/poetry.db.gz
gunzip -k data/poetry.db.gz
```

数据库概况（简体表 `*_zh_hans`，另有一套繁体 `*_zh_hant`）：

| 表 | 行数 | 说明 |
|---|---:|---|
| `poems_zh_hans` | 371,313 | `id, title, content(JSON 句子数组), type_id, author_id, dynasty_id` |
| `authors_zh_hans` | 13,577 | `name, dynasty_id, description` |
| `dynasties_zh_hans` | 11 | 先秦 / 两汉 / 魏晋 / 南北朝 / 隋 / 唐 / 五代 / 宋 / 元 / 清 / 其他 |
| `poetry_types_zh_hans` | 17 | 五绝 / 七绝 / 五律 / 七律 / 乐府 / 宋词 / 元曲 / 诗经 / 楚辞 / 论语 … |
| `poems_fts_zh_hans` | — | FTS5 全文索引（trigram 分词，≥3 字可全文搜） |

按作者朝代统计：唐 ≈ 20.0 万、宋 ≈ 16.1 万、元 ≈ 0.9 万，其余为先秦—清零散作品。

> ⚠ 数据坑：诗表的 `dynasty_id` 把全宋诗标成了"唐"（苏轼、陆游的诗全是 6=唐）。作者表的朝代是对的，本项目所有朝代展示/着色均以**作者表**为准。
>
> ⚠ 另一个坑：低编号的全唐诗版本里有 10,063 首缺句（如《蜀相》只剩五句）。抽诗池只用完整版；其余地方遇到缺句的诗，会按 `fix.json.gz` 自动换成库里的完整版（覆盖 8,511 首），换不到的会注明缺句。

## 抽诗与每日一诗

- **名篇**（默认）：466 首，题材逐首标注（由 Claude 整理），清单在 `scripts/famous.js`，可以自己增删，改完运行 `npm run build:draw`。
- **名家全集**：约 4.7 万首名家作品，题材按标题和正文的关键词归类，只标有把握的，所以会有漏标和少量误标。
- **每日一诗**：从 444 首篇幅适中的名篇里按日期轮换，同一天人人相同，一轮之内不重复。

## 项目结构

```
public/index.html, home.css, home.js   首页（抽诗的编排在 home.js 的 present）
public/cloud.js     首页的银河与镜头动作（原生 WebGL2，约 12.7 万颗星，星图 1.1 MB）
public/galaxy.html, app.js             星空页（Three.js）
public/data.js      数据层：诗文、搜索、抽诗、每日一诗（本地服务器也复用它）
public/text.js      诗文清理、缺句判断、Markdown 渲染
public/prompt.js    模型、提示词、请求参数、错误说明（浏览器和服务器共用）
public/ai.js        赏析：自动选择本地服务器或浏览器直连
public/tts.js       朗读：自动选择本地 Edge TTS、在线 Azure 语音或浏览器语音
worker/             在线版的朗读转发（Cloudflare Worker）
server/index.js     本地服务器；server/ai.js 调 Claude API，server/tts.js 调 Edge TTS，server/db.js 可选的原始数据库查询
scripts/build-galaxy.js   星体坐标 → galaxy.bin
scripts/build-static.js   诗文分片与搜索索引 → public/data/
scripts/build-draw.js     抽诗池、题材、每日顺序、缺句对照 → draw.json.gz、fix.json.gz
scripts/build-cloud.js    首页用的轻量星图 → cloud.bin.gz（依赖前面几步的结果）
.github/workflows/        push main → 自动发布 public/ 到 GitHub Pages
```

从原始数据库重新生成全部数据：下载 `poetry.db` 后运行 `npm run build`。

### 银河布局

- 三条阿基米德旋臂；**时间自银心向外流**：先秦/两汉在核心，唐金白色主体，宋天蓝环带，元紫色外缘，清青色最外。
- 以作者为单位落位，作者的全部诗聚成一个**星团**（半径 ∝ √诗数），陆游（9,413 首）、白居易、苏轼等形成肉眼可见的亮团，并带有姓名标签（靠近后显示更多诗人）。
- 二进制格式：`[uint32 N][float32 xyz×N][int32 id×N][uint8 rgb+size×N][uint8 朝代序号×N]`。

## 本地 API

默认只监听 `127.0.0.1`。要让局域网设备访问，设置 `HOST=0.0.0.0`，注意别人也能用你的 API 额度。

| 路径 | 说明 |
|---|---|
| `GET /api/status` | AI 与朗读是否可用 |
| `GET /api/daily?date=YYYY-MM-DD` | 每日一诗 |
| `GET /api/random?theme=&author=&all=1` | 抽一首（默认名篇，`all=1` 为名家全集） |
| `GET /api/poem/:id` | 一首诗 |
| `GET /api/appreciate/:id?force=1` | 赏析（SSE）：`delta {text}` / `done {text, model, cached}` / `fail {message}` |
| `GET /api/tts?text=&voice=Xiaoyi&rate=-25` | 朗读一段文字，返回 mp3 |
| `GET /api/search?q=`、`/api/author/:name`、`/api/stats` | 需要 `data/poetry.db` |
