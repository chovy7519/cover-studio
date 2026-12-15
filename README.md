# Cover Studio · 独立游戏封面工坊

跨项目复用的终末地（Arknights: Endfield）风格封面制作工作台，零第三方依赖、纯原生 HTML5 Canvas + ES Modules，支持小红书 3:4、抖音 9:16、B 站 16:9 高清无损 PNG 导出。

## 启动方式

无需 `npm install`，直接用 Node（>= 18）启动即可：

```sh
cd /Users/chovy/Documents/02-创造/00-创作资产库/cover-studio
npm run dev                  # 默认启动在 http://127.0.0.1:4177/
node server.mjs --port 4180  # 或指定其他端口
npm run check                # 校验全部 JS 模块语法
```

打开浏览器访问 `http://127.0.0.1:4177/`，也可通过 `?preset=<key>` 直达某个预设（例如 `http://127.0.0.1:4177/?preset=myriadArctic`）。

## 核心能力

- **画幅与多版式**：支持 `3:4 (1080×1440 / 1200×1600)`、`9:16 (1080×1920)`、`16:9 (1920×1080)`；支持三联横图竖拼、终末地全景大画幅、主景+底部双切片、斜切三联动态拼图。
- **六大程序化特效**：像素排序（Pixel Sorting）、ASCII 字符栅格、地形等高线（Topographic）、LiDAR 边缘点云 + 雷达扫描环、Curl-Noise 光流、Endfield 目标识别 HUD（含独立目标方框开关、右侧 `01–04` 标尺与技术条码）。
- **全字段可编辑文字与角标**：
  - 顶部角标：支持自由开关及编辑 `左上标题`、`左上角标`、`左上副标`、`右上眉标`、`右上大字`、`顶部扫描标`。
  - 主标题区：支持深邃暗幕 / 终末地冰雾双主题、底部/中景/上景三位置、眉标、双行大字、竖排印章、副标题、背景水印大字。
- **可多选 AI Logo 徽章**：内置 `Gemini`、`TRAE`、`GPT`、`GLM`、`DeepSeek`、`Seed`、`Kimi` 7 款图标，支持自由组合；勾选 2 款时自动启用大号联名样式（如 `Gemini × TRAE`）。
- **独立开发者小人**：内置白边贴纸、底部点评栏、战术雷达圆框三种样式，支持本地换头像与缩放偏移微调。

## 目录结构

```text
cover-studio/
├── index.html          # 工作台界面与样式
├── server.mjs          # 零依赖本地静态开发服务器（默认 127.0.0.1:4177）
├── package.json        # npm run dev / start / check
├── AGENTS.md           # Agent 跨项目协作指引
├── src/
│   ├── app.js          # 状态管理、控件绑定、本地上传与 PNG 导出
│   ├── presets.js      # 内置素材目录、AI Logo 目录与一键预设
│   ├── renderer.js     # 主画布合成引擎（拼图、角标、排版、Logo 徽章、贴纸小人）
│   ├── fx.js           # 六大程序化视觉特效渲染器
│   └── noise.js        # 可复现随机数与 2D 噪声工具
├── assets/
│   ├── avatar/         # 默认开发者贴纸头像（fengzhi.png）
│   ├── logos/          # AI 工具 Logo（gemini.svg、trae.svg 等）
│   └── stills/         # 跨项目内置实机参考截图
└── exports/            # 历史导出封面归档
```

## 扩展新项目素材或预设

1. 将新项目的高清截图放入 `assets/stills/`，新 AI/平台图标（SVG 或透明 PNG）放入 `assets/logos/`。
2. 在 [src/presets.js](./src/presets.js) 中分别登记到 `BUILTIN_IMAGES`、`AI_BADGE_CATALOG` 与 `PRESETS`。
3. 浏览器刷新页面即可生效（`server.mjs` 默认关闭强缓存）。
