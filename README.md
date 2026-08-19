# 诗云 · 三十七万首诗的银河

把 371,313 首古诗词铺成一座旋涡星系：**每一颗星都是一首诗**。拖动、缩放、悬停、点击即可读诗；每天自动推荐一首名家名篇；一键调用 Claude（Sonnet）写赏析。

**在线版（GitHub Pages，纯静态、无服务器）：<https://liyucheng1997.github.io/295_lab-poem-cloud/>**

## 两种运行方式

| | 在线版（GitHub Pages） | 本地版（`npm start`） |
|---|---|---|
| 诗文数据 | 预导出的静态分片（`public/data/`，≈58 MB，按需加载） | 同左（不再直接查 sqlite） |
| 搜索 | 诗题 / 首句 / 诗人（前端索引，首次搜索加载 ≈12 MB） | 同左 |
| AI 赏析 | 浏览器**直连** Anthropic API，需自填 API Key（只存本机 localStorage，不经过任何服务器） | 走本机 Claude Code CLI 订阅额度，无需 Key |

在线版填 Key：打开任意一首诗 → 点「✦ AI 赏析」或右上 ⚙ → 粘贴 `sk-ant-…` → 保存。Key 只保存在你的浏览器里，请求直接发往 `api.anthropic.com`；每首诗的赏析会缓存在本机，不重复计费。公用电脑请用 ⚙ 里的「清除 Key」。

## 本地运行 / 重新生成数据

```
npm install              # 会自动把 three.js 复制到 public/vendor
npm start                # http://localhost:3296（银河数据与诗文分片已随仓库提交，直接可用）
```

如需从原始数据库重新生成（改布局 / 换数据版本）：

```
# 下载数据库到 data/poetry.db（见下节，≈640 MB）
npm run build            # = build:galaxy（星体坐标 ≈10 秒）+ build:static（诗文分片 / 索引 / 每日一诗池 ≈10 秒）
```

> 需要 Node.js ≥ 22.5（使用内置 `node:sqlite`）。本地版 AI 赏析需要本机已安装并登录 [Claude Code](https://claude.com/claude-code)。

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

## 项目结构

```
scripts/build-galaxy.js   预计算：诗 → 星体 (x,y,z,颜色,大小,朝代) → public/galaxy.bin (7.4 MB) + galaxy-meta.json
scripts/build-static.js   导出静态数据 → public/data/：index.json.gz（id/题目/作者索引）、first.json.gz（首句）、daily.json（每日一诗池）、p/<id>>10>.json.gz（诗文分片，每片 1024 个 id）
server/index.js           （本地版可选）Express：静态文件 + REST API + SSE 赏析流
server/db.js              node:sqlite 只读访问层
server/ai.js              spawn `claude -p --model sonnet` 流式生成赏析，落盘缓存 data/cache/appreciation/<id>.md
public/index.html         界面
public/app.js             Three.js 银河：37 万点 GPU 渲染、GPU 拾取、镜头飞行、作者星团标签、朝代高亮
public/data.js            静态数据层：读分片 / 索引 / 搜索 / 作者 / 每日一诗（无需服务器）
public/ai.js              AI 赏析：自动探测本地服务器（走 CLI）或浏览器直连 Anthropic（用户 Key），结果缓存 localStorage
public/data/              由 build-static 生成的静态数据（已提交，在线版直接读取）
public/vendor/            three.js（npm install 时自动从 node_modules 复制，不依赖 CDN）
.github/workflows/        push main → 自动发布 public/ 到 GitHub Pages
```

### 银河布局

- 三条阿基米德旋臂；**时间自银心向外流**：先秦/两汉在核心，唐金白色主体，宋天蓝环带，元紫色外缘，清青色最外。
- 以作者为单位落位，作者的全部诗聚成一个**星团**（半径 ∝ √诗数），陆游（9,413 首）、白居易、苏轼等形成肉眼可见的亮团，并带有姓名标签（靠近后显示更多诗人）。
- 二进制格式：`[uint32 N][float32 xyz×N][int32 id×N][uint8 rgb+size×N][uint8 朝代序号×N]`。

## API（仅本地版 Express 提供；在线版前端不依赖这些接口）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/daily?date=YYYY-MM-DD` | 每日一诗（按日期哈希确定，从 ~4.8 万首名家名篇池中选） |
| GET | `/api/random?all=1` | 随缘一首（默认名篇池，`all=1` 全库） |
| GET | `/api/poem/:id` | 诗详情 `{title, author, dynasty, type, lines[], appreciation_cached}` |
| GET | `/api/search?q=` | 搜索诗题/诗句/诗人（≥3 字走 FTS5，短词走 LIKE） |
| GET | `/api/author/:name?limit=&offset=` | 某诗人作品列表 |
| GET | `/api/appreciate/:id?force=1` | **SSE** 赏析流：`event: delta {text}` / `done {text,cached,model}` / `fail {message}` |
| GET | `/api/appreciation/:id` | 已缓存的赏析全文 |
| GET | `/api/stats` | 统计 |

## AI 赏析如何走本地订阅

`server/ai.js` 不调 Anthropic API，而是直接启动本机 **Claude Code CLI**：

```
claude -p "<诗>" --model sonnet --system-prompt "<鉴赏家提示词>" \
  --output-format stream-json --include-partial-messages --tools "" --strict-mcp-config --max-turns 1
```

- 使用你登录 Claude Code 的账号与订阅额度；`--model sonnet` 解析为当前的 Sonnet（Sonnet 5）。
- 逐字增量通过 SSE 推到前端实时渲染；完成后写入 `data/cache/appreciation/<id>.md`，同一首诗不会重复计费（面板里可「重新生成」）。
- 环境变量：`CLAUDE_BIN`（CLI 路径，默认 `claude`）、`CLAUDE_MODEL`（默认 `sonnet`，可设 `opus` 等）、`PORT`（默认 3296）、`POETRY_DB`。

## 快捷键

`/` 聚焦搜索 · `r` 随缘一首 · `Esc` 关闭面板 · 页脚朝代名可点击高亮该朝代的星。分享链接形如 `http://localhost:3296/#poem/396`。
