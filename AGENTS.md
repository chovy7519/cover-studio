# 封面工坊协作指引

先读 README.md 了解目录结构与启动命令。以下为跨项目使用约定，具体实现以 `src/` 源码为准。

- 启动方式统一走本地零依赖服务：`npm run dev`（默认 `http://127.0.0.1:4177/`，如端口占用可用 `node server.mjs --port <port>`）。
- 工程、上传图与头像落盘在 `portfolio/`（可用 `--data-dir` 指定作品集目录），字段约定集中在 `shared/engine-format.mjs`；浏览器只通过 `/api` 与 `/media` 读写，改数据格式需前后端同步并跑 `npm run check`。
- 阶段的图层树在 `aspects[画幅].layers`（`shared/layers.mjs` 负责规范化与几何操作）：改动图层、锁定、分组或标题同步规则时，先跑 `npm run test:stage02`，再用 `npm run test:browser:stage02` 实测；阶段 01 旧稿打开时会自动转成可编辑图层，旧版整版渲染路径保留用于对照。
- 文字测量、排印与字效约定集中在 `shared/typography.mjs` 与 `src/text-render.js`：改字体目录、缺字体回退、横竖排、六种字效参数或关联底板/溢出规则时，先跑 `npm run test:stage03`，再用 `npm run test:browser:stage03` 实测；渲染代码不得写死替代字体提示或单一样张文案，缺字体与溢出标记由节点 `measure` 驱动。
- 自动设计核心在 `shared/autodesign*.mjs`，界面在 `src/design-workbench.js`，元数据落在 `aspects[画幅].design` 与项目 `designRuns[]`：改版式、筛选、保护区或去重规则时，先跑 `npm run test:stage04`，再用 `npm run test:browser:stage04` 实测；候选稿始终保存为可编辑组与图层，不得以整版位图替代，且再次生成只能向项目追加、不得覆盖旧稿或原画幅。
- 协作交接约定集中在 `shared/handoff.mjs`、`shared/handoff-diff.mjs`、`shared/mask.mjs` 与 `shared/imports.mjs`，界面在 `src/collab.js`、`src/mask-editor.js`，格式说明见 `docs/handoff-format.md`：改交接包/回稿字段、差异判定顺序、授权与锁定规则或蒙版 RLE 时，先跑 `npm run test:stage05`，再用 `npm run test:browser:stage05` 实测；交接包只能带本稿实际引用的素材与 `assets/...` 相对路径，回稿不得整份覆盖本地稿，锁定项与其父组波及项必须跳过。
- 为新项目做封面时，优先通过界面上传本地截图或新增一条独立 `PRESETS` 预设，不要破坏已有预设（如 `myriadArctic`、`xhsTriptych` 等）的默认配置。
- 新增 AI 或品牌 Logo 时，将干净矢量 SVG 或高分辨率透明 PNG 放入 `assets/logos/` 并在 `src/presets.js` 的 `AI_BADGE_CATALOG` 中登记；浅色/荧光色图标可设 `darkTile: true` 自动加暗底圆角块确保高对比。
- 顶部角标（左上标题/角标/副标、右上眉标/大字、顶部扫描标）与底部 AI 徽章均支持原生配置，禁止再在 `renderer.js` 或 `fx.js` 中写死单一项目名称。
- 封面工坊独立维护。跨项目使用时，原始作品素材留在各自项目仓库内，这里仅保留用于封面预设的精选静态帧与通用 Logo 资产。
