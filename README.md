# Cover Studio · 独立游戏封面工坊

跨项目复用的终末地（Arknights: Endfield）风格封面制作工作台，零第三方依赖、纯原生 HTML5 Canvas + ES Modules，支持小红书 3:4、抖音 9:16、B 站 16:9 高清无损 PNG 导出。

## 启动方式

无需 `npm install`，直接用 Node（>= 18）启动即可：

```sh
cd /Users/chovy/Documents/02-创造/00-创作资产库/cover-studio
npm run dev                    # 默认启动在 http://127.0.0.1:4177/
node server.mjs --port 4180    # 或指定其他端口
node server.mjs --data-dir /path/to/portfolio   # 指定作品集数据目录（默认 ./portfolio）
npm run check                  # 语法检查 + 阶段 01 保存/重开自动验收
npm run test:browser           # 无头 Chrome 实测：作品集、保存重开、重启恢复、缺图重试
npm run seed:stage01           # 重建样例作品集（极北雪岛 / 爪爪网球）
```

打开浏览器访问 `http://127.0.0.1:4177/`，也可通过 `?preset=<key>` 直达某个预设副本（例如 `http://127.0.0.1:4177/?preset=myriadArctic`），或用 `?variant=<projectId>:<variantId>` 直达某份已保存稿件。

## 核心能力

- **作品集与多稿**：项目、发布记录、稿件缩略图三级入口，支持新建、重命名、复制、返回与继续编辑；稿件按修订号保存，服务重启后仍可重开，上传图与头像按素材 ID + 版本落盘。
- **画幅与多版式**：支持 `3:4 (1080×1440 / 1200×1600)`、`9:16 (1080×1920)`、`16:9 (1920×1080)`；同一稿可为每个画幅保存各自的裁切、文字与角标，切换画幅回到上次的构图。
- **六大程序化特效**：像素排序（Pixel Sorting）、ASCII 字符栅格、地形等高线（Topographic）、LiDAR 边缘点云 + 雷达扫描环、Curl-Noise 光流、Endfield 目标识别 HUD（含独立目标方框开关、右侧 `01–04` 标尺与技术条码）。
- **全字段可编辑文字与角标**：
  - 顶部角标：支持自由开关及编辑 `左上标题`、`左上角标`、`左上副标`、`右上眉标`、`右上大字`、`顶部扫描标`。
  - 主标题区：支持深邃暗幕 / 终末地冰雾双主题、底部/中景/上景三位置、眉标、双行大字、竖排印章、副标题、背景水印大字。
- **可多选 AI Logo 徽章**：内置 `Gemini`、`TRAE`、`GPT`、`GLM`、`DeepSeek`、`Seed`、`Kimi` 7 款图标，支持自由组合；勾选 2 款时自动启用大号联名样式（如 `Gemini × TRAE`）。
- **独立开发者小人**：内置白边贴纸、底部点评栏、战术雷达圆框三种样式，支持本地换头像与缩放偏移微调。

## 作品集数据与工程格式

保存数据默认写入仓库内的 `portfolio/`（可用 `--data-dir` 或 `COVER_STUDIO_DATA` 改到作品集目录）：

```text
portfolio/projects/<projectId>/
├── project.json                  # 项目名称、项目品牌、个人标志、发布记录
├── assets/<assetId>/meta.json    # 素材版本清单（assetId + version + 相对路径 + 尺寸）
├── assets/<assetId>/v1.png       # 上传图 / 头像副本，按版本递增
└── variants/<variantId>/
    ├── draft.json                # 最近一次成功保存的工程 JSON
    ├── revisions/r0001.json      # 历史修订（保留最近 20 份）
    └── thumb.jpg                 # 稿件缩略图（浏览器端生成）
```

工程 JSON（`format: cover-studio.engine`，`formatVersion: 1`）字段约定，浏览器端与服务端共用 [shared/engine-format.mjs](./shared/engine-format.mjs)：

- 稿件级：`projectId`、`variantId`、`revision`、`name`、`presetKey`、`seed`、`createdAt`、`updatedAt`、`assets[]`。
- 图层级（当前阶段的画面槽）：`nodeId`、`parentId`、`role`、`assetId`、`version`、`zoom`、`offsetY`、`label`。
- 素材级：`assetId`、`kind`（`builtin` / `upload` / `avatar`）、`version`、`path`（项目内相对路径）、`mime`、`width`、`height`、`filename`。
- 画幅级：`aspects["3:4" | "9:16" | "16:9"]` 各自保存 `width`、`height`、`layout`、`slots[]` 裁切、`text{}` 文案与 `badges{}` 徽章。

服务端 API（只在本机静态服务内提供）：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/portfolio` | 作品集项目与稿件列表（含缩略图地址） |
| POST / PATCH | `/api/projects`、`/api/projects/:pid` | 新建项目 / 重命名与品牌、个人标志 |
| POST | `/api/projects/:pid/releases` | 新增发布记录 |
| POST | `/api/projects/:pid/variants` | 新建稿件（可带 `fromVariantId` 复制） |
| GET / PUT / PATCH | `/api/projects/:pid/variants/:vid` | 读取 / 保存（revision 递增）/ 重命名稿件 |
| POST | `/api/projects/:pid/assets?kind=upload\|avatar` | 上传图片或头像副本，追加素材版本 |
| GET | `/media/:pid/...` | 读取素材与缩略图（拒绝工程 JSON 与越界路径） |

保存采用「临时文件 + 原子改名」，写入失败时保留上一次成功版本；服务端只做文件落盘与头部尺寸解析，不做图片编码。

## 目录结构

```text
cover-studio/
├── index.html          # 工作台界面与样式（含作品集侧栏）
├── server.mjs          # 零依赖本地服务：静态托管 + 作品集 API（默认 127.0.0.1:4177）
├── server/store.mjs    # 作品集仓储：项目 / 稿件 / 素材版本 / 修订快照
├── shared/             # 前后端共用的工程 JSON 格式约定
├── scripts/            # 阶段 01 自动验收与样例作品集生成
├── package.json        # npm run dev / start / check / seed:stage01
├── AGENTS.md           # Agent 跨项目协作指引
├── src/
│   ├── app.js          # 状态管理、控件绑定、本地上传与 PNG 导出
│   ├── persistence.js  # 作品集读写、自动保存、缺图检测、画幅版本切换
│   ├── portfolio.js    # 作品集侧栏：项目 / 发布记录 / 稿件缩略图
│   ├── engine.js       # 预设副本 → 工程 JSON、工程素材 → Canvas 资源
│   ├── presets.js      # 内置素材目录、AI Logo 目录与一键预设
│   ├── renderer.js     # 主画布合成引擎（拼图、角标、排版、Logo 徽章、贴纸小人）
│   ├── fx.js           # 六大程序化视觉特效渲染器
│   └── noise.js        # 可复现随机数与 2D 噪声工具
├── assets/
│   ├── avatar/         # 默认开发者贴纸头像（fengzhi.png）
│   ├── logos/          # AI 工具 Logo（gemini.svg、trae.svg 等）
│   └── stills/         # 跨项目内置实机参考截图
├── portfolio/          # 作品集数据（样例：极北雪岛 / 爪爪网球）
├── baseline/           # 五套预设的默认参数基准
└── exports/            # 历史导出封面、预设基准图与阶段验收对照图
```

## 扩展新项目素材或预设

1. 将新项目的高清截图放入 `assets/stills/`，新 AI/平台图标（SVG 或透明 PNG）放入 `assets/logos/`。
2. 在 [src/presets.js](./src/presets.js) 中分别登记到 `BUILTIN_IMAGES`、`AI_BADGE_CATALOG` 与 `PRESETS`。
3. 浏览器刷新页面即可生效（`server.mjs` 默认关闭强缓存）。
