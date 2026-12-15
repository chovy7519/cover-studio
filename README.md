# Cover Studio · 独立游戏封面工坊

跨项目复用的终末地（Arknights: Endfield）风格封面制作工作台，零第三方依赖、纯原生 HTML5 Canvas + ES Modules，支持小红书 3:4、抖音 9:16、B 站 16:9 高清无损 PNG 导出。

## 启动方式

无需 `npm install`，直接用 Node（>= 18）启动即可：

```sh
cd /Users/chovy/Documents/02-创造/00-创作资产库/cover-studio
npm run dev                    # 默认启动在 http://127.0.0.1:4177/
node server.mjs --port 4180    # 或指定其他端口
node server.mjs --data-dir /path/to/portfolio   # 指定作品集数据目录（默认 ./portfolio）
npm run check                  # 语法检查 + 阶段 01/02/03/04/05 Node 自动验收
npm run test:browser           # 阶段 01 无头 Chrome 实测：作品集、保存重开、重启恢复、缺图重试
npm run test:browser:stage02   # 阶段 02 无头 Chrome 实测：图层编辑、拆组、锁定、跨稿同步
npm run test:browser:stage03   # 阶段 03 无头 Chrome 实测：排印、六种字效、底板与溢出、缺字体、重开恢复与交付
npm run test:browser:stage04   # 阶段 04 无头 Chrome 实测：自动设计比较页、保护主体、日期增删、240px、重排追加与交付
npm run test:browser:stage05   # 阶段 05 无头 Chrome 实测：交接包往返、六类回稿、蒙版手修、整体发布链路与交付
npm run test:stage03           # 阶段 03 纯 Node 验收：字体解析、参数规范化、底板联动、溢出、落盘
npm run test:stage04           # 阶段 04 纯 Node 验收：输入筛选、版式去重、保护区数学、日期策略、落盘恢复
npm run test:stage05           # 阶段 05 纯 Node 验收：交接包格式、差异判定、蒙版编解码、外部素材与回稿校验
npm run seed:stage01           # 重建阶段 01 样例作品集（极北雪岛 / 爪爪网球）
npm run seed:stage02           # 重建阶段 02 三稿样例（A 标准标题 / B 小字号 / C 锁定标题）
npm run seed:stage03           # 重建阶段 03 标题样张三稿（A 标题样张 / B 缺字体 / C 锁定短底板）
npm run seed:stage04           # 重建阶段 04 自动设计样例（极北雪岛多构图 / 保龄横版日期增删）
npm run seed:stage05           # 重建阶段 05 协作交接样例（三稿 + 固定交接包 + 九份回稿样本）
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
├── handoffs/<handoffId>/         # 阶段 05 交接包：handoff.json、assets/、masks/、returns/、FORMAT.md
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
| POST | `/api/projects/:pid/variants` | 新建稿件（可带 `fromVariantId` 复制；自动设计候选可附 `thumbnail` 缩略图） |
| POST | `/api/projects/:pid/design-runs` | 追加阶段 04 自动设计运行记录（版式输入、接受/剔除原因、对应稿件） |
| GET / PUT / PATCH | `/api/projects/:pid/variants/:vid` | 读取 / 保存（revision 递增）/ 重命名稿件 |
| POST | `/api/projects/:pid/assets?kind=upload\|avatar` | 上传图片或头像副本，追加素材版本 |
| GET | `/media/:pid/...` | 读取素材与缩略图（拒绝工程 JSON 与越界路径） |
| POST / GET | `/api/projects/:pid/handoffs` | 阶段 05：导出交接包（写 `handoffs/<hid>/`）/ 列出交接记录 |
| GET | `/api/projects/:pid/handoffs/:hid` | 读取交接记录、包内回稿与采纳记录 |
| POST / GET | `/api/projects/:pid/handoffs/:hid/returns` | 存档回稿（校验失败返回 422）/ 列出回稿 |
| POST / GET | `/api/projects/:pid/handoffs/:hid/adoptions` | 记录 / 列出采纳结果 |
| POST | `/api/handoffs/open-external` | 打开搬移到任意目录的交接包，返回一次性令牌与缺失素材清单 |
| GET | `/media-package/:token/...` | 经令牌读取包内素材（仅白名单扩展名、拒绝越界路径） |

保存采用「临时文件 + 原子改名」，写入失败时保留上一次成功版本；服务端只做文件落盘与头部尺寸解析，不做图片编码。

## 自由编辑与图层（阶段 02）

- **三栏工作台**：左侧「素材与图层」树（上层在前，支持展开分组、显隐、锁定、加入/替换素材），中间画布（保留原画布 `#posterCanvas`，叠加透明交互层 `#overlayCanvas` 绘制选框、八向手柄与旋转手柄），右侧「选中对象」属性面板（位置/尺寸/旋转、对齐、层级、文字排印、图片裁切与调色、形状样式），选中对象上方另有浮动工具条（拆组/进入组/锁定/上移/下移/删除）。
- **直接编辑**：画布拖动、四角缩放（Shift 等比）、旋转手柄、方向键微调（1px / Shift 10px）、删除；图片支持拖动与 `offsetX/offsetY/zoom` 裁切、翻转与亮度/对比度/饱和度调色。画布「查看比例」只缩放预览（CSS transform），不改数据也不影响导出；导出 PNG 不含选框与辅助线。
- **分组与保护**：默认整组选中，双击或「进入组」编辑子项，支持拆组（把父组矩阵烘焙到子项，画面坐标与像素不变）、重组、锁定与撤销重做（`Ctrl/Cmd+Z`、`Shift+Ctrl/Cmd+Z`，拖动/改字/批量同步均为一步）。锁定项或含锁定子项的父组在拖动、键盘、删除、旋转、缩放、对齐、改序时统一被拦截并提示原因，整组保持原位。
- **旧稿与预设**：打开阶段 01 旧稿时自动把扁平排版转换为可编辑文本/装饰图层；预设副本可点「转为图层」转换；「旧版对照」可只读切回旧版整版渲染路径。
- **跨稿标题同步**：选中按角色标记的标题（如 `title`）后点「同步到其他稿…」，按角色匹配项目内其他稿件并预览改前/改后；锁定、缺少对应标题或匹配不唯一会跳过并说明原因，绝不靠文字相同猜测。确认后只改目标稿文案并按目标稿自身字号重新贴合包围盒，保留其样式、裁切与图层顺序；整次同步可一步撤销/重做。
- **交付样例**：`portfolio/` 中《极北雪岛 · 自由编辑》项目为可操作三稿（A 标准标题 124px 已改为「极北雪岛滑翔记」、B 小字号 100px 保持原文、C 112px 标题锁定保持原文），`exports/stage02/` 含拆组前后、同步前后 B 稿对照图与操作截图。

### 图层数据约定（阶段 02 扩展）

阶段 02 在 `aspects[画幅].layers` 中新增图层树（`renderMode: 'layers' | 'legacy'`），与阶段 01 的 `slots` / `text` 并存（旧版渲染路径仍可读取它们）：

```json
{
  "nodeId": "grp_titles",
  "parentId": null,
  "type": "group | image | text | shape",
  "role": "group | background | logo | paper | postmark | seriesName | title | subtitle | seal | watermark | kicker | ...",
  "name": "标题组",
  "visible": true,
  "locked": false,
  "transform": { "x": 118, "y": 992, "w": 730, "h": 256, "rotate": 0 },
  "text": "可选：文字或邮戳文案",
  "assetId": "可选：image 节点引用素材 ID",
  "version": 1,
  "style": { "font": "display", "size": 124, "weight": 900, "color": "#131a26", "zoom": 1, "offsetY": 0.5, "kind": "paper" }
}
```

- `layers` 数组顺序即绘制叠放顺序（自底向上），`parentId` 指向 `group` 节点构成父子关系，`nodeId` 全局稳定且与画面槽 ID 不重复；节点可嵌套旋转，世界矩阵 = 祖先分组矩阵 × 当前节点局部矩阵。
- `image` 节点复用阶段 01 的 `assetId + version` 素材引用（内置素材含 `logo_*` 品牌标志），上传素材随工程一起落盘并在重启后恢复；`text` / `shape` 的 `transform` 是包围盒，文字通过固有尺寸映射到包围盒，反向缩放/旋转不会丢失画面位置。
- 服务端继续用同一份 `shared/engine-format.mjs` 校验：循环父子、重复 `nodeId`、非法 `parentId`、缺失素材引用都会在规范化或保存时被拒绝（422）。

## 专业排印与标题特效（阶段 03）

- **统一文字测量与绘制**（`src/text-render.js`）：字体就绪后逐字测量中文/西文混排的步进、行宽与基线；支持手动 `\n` 断行与 `maxWidth` / `maxHeight` 自然换行（布局结果区分 `hard` 手动行与 `wrapped` 自然换行行），清空首/尾空行会自动修剪不留空行高度。选中文字后仍可直接改字，字框会重新实测并写回 `measure`。
- **中文与混排控制**：字体（展示黑体 / 宋体衬线 / 等宽工业 / 紧凑黑体 / 缺字体演示锐字真言体）、字号、字重、字距、行距、字面宽 `scaleX`、字面高 `scaleY`、倾斜 `skew`、对齐、竖排 `vertical`（全文保留、字框与选区随新布局变化）、分段错位 `stagger`；中文主标题、英文眉标、数字期号等各自是独立文字图层，互不影响。竖排支持 `maxHeight` 自动分列。
- **六种字形轮廓受限字效**：渐变 `gradient`、网点 `halftone`、扫描纹 `scan`、破墨 `ink`、局部镂空 `knockout`、独立描边 `stroke` 均可独立开关并保存参数与随机种子 `fxSeed`（留空则按稿件 `seed + nodeId` 确定性推导）。所有字效在离屏缓冲内以字形为蒙版合成，原图与字外区域像素不被写入；改字或改参数后会按新字框重算，并缓存离屏结果。默认值开箱可见：网点 `size 10`（半透明点阵叠加在字面上，240px 缩略图仍成颗粒而不糊成噪点）、局部镂空 `band / size 8 / 32°`（带宽约字高 6%–10%，边缘 1–2px 羽化，不切断主横画，100% 与 240px 缩略均可读）、独立描边 `#0b1420 / 6px`（深墨描边约字高 4%，与浅色填充明度差 ≥30%，叠加渐变/网点/破墨不糊字）。
- **竖排混排**：竖排时 CJK 保持正立，拉丁字母、数字与 ASCII 标点整字旋转 90°（等同整段旋转的效果，`getTextLayout()` 用 `rotatedGlyphs` 暴露数量），字框、选区与底板联动保持与竖排前一致。
- **缺字体处理**：字体目录 `FONT_CATALOG` 中标记 `strict` 的字体（如 `ruizi` / 锐字真言体）在浏览器端用画布宽度探针检测；缺失时在图层列表标「缺字」、属性面板与下拉明确写出替代字体（默认「展示黑体（默认）」），预览使用替代字体渲染但保存原文与字体选择。
- **关联底板与溢出**：文字可通过 `plateId` 关联形状底板，底板会随文字位置/字框与 `platePadX / platePadY` 留出边距；底板被直接拖动会解除关联保持新位置，点「拆开底板」则保持原位不再跟随；锁定底板保持原位。文字放不下时给出**换行 / 缩字 / 加宽底板**三种方案，可逐项在画布上预览（不写入图层）并由创作者确认应用；锁定底板时「加宽底板」禁用并说明原因。溢出提示与图层「溢出」标记会随文字实时刷新。
- **同步保留各稿排版**：跨稿标题同步预览会显示受影响稿件，并列出目标稿自己的字体、字号、字距、行距（缺字体标注替代预览）以及关联底板是否锁定/溢出；确认同步只改文案，仍按目标稿自己的排版贴合。
- **交付样例**：`portfolio/` 中《标题样张 · 极北雪岛》含三稿：A 标题样张（浅色雾面双行 / 深色纸条紧凑黑体 / 竖排印章 `VOL.09 极北雪岛` / 渐变网点海报字）、B 缺字体样张（`ruizi` → 展示黑体替代预览）、C 锁定短底板样张（输入长标题提示溢出并提供三种方案，底板原位不动）。`exports/stage03/` 含 `标题样张.png`（1200×1600 原尺寸 PNG）、`标题样张-缩略图.png`、`标题样张-工程.json`、六种字效对照图、切换前后截图、缺字体与溢出/同步预览截图、`report.json`。

### 文字与字效数据约定（阶段 03 扩展）

`shared/typography.mjs` 提供字体目录与规范化；文字节点的 `style` 在阶段 02 字段基础上新增：

```json
{
  "font": "display | serif | mono | compact | ruizi",
  "scaleX": 1, "scaleY": 1, "skew": 0, "vertical": false, "stagger": 0,
  "maxWidth": 0, "maxHeight": 0, "fxSeed": 31009,
  "plateId": "shp_mist | null", "platePadX": 32, "platePadY": 24,
  "fx": {
    "gradient": { "on": true, "from": "#fde047", "to": "#fb7185", "angle": 35 },
    "halftone": { "on": true, "color": "#ffffff", "size": 9, "angle": 60 },
    "scan": { "on": false, "color": "#38bdf8", "gap": 9, "thickness": 2.5, "angle": 35 },
    "ink": { "on": false, "strength": 0.45 },
    "knockout": { "on": false, "shape": "band | circle | slash", "size": 20, "pos": 55, "angle": 28 },
    "stroke": { "on": true, "color": "#f8fafc", "width": 4, "mode": "outside | center" }
  }
}
```

文字节点另有只读实测元数据 `measure: { width, height, lines, manualBreaks, wrapped, emptyTrimmed, vertical, missingFont, fontKey, fallbackKey, fxSeed, overflow }`（由浏览器测量后落盘），服务端校验 `plateId` 必须指向存在的 `shape` 图层，非法引用在规范化时会被清空。形状样式新增 `kind: "mist"` 浅色雾面底板；`paper` 可按填充亮度自适应纸纹线色。

## 自动设计与候选稿比较（阶段 04）

- **入口与输入**：顶部「✦ 自动设计」打开全屏工作台。左侧填写主标题（支持手动换行）、副标题、眉标、期号、日期、画幅（`3:4 1200×1600` / `9:16 1080×1920` / `16:9 1920×1080`）、种子，勾选内置截图或本稿上传图，并可按原图像素坐标标记多个「主体保护区」（滑翔样张为 `伞翼 496,138,604,172` 与 `狐狸 700,300,220,320`，按原图实测主体像素包围盒标注，含左右翼尖、脚掌与雪球；无需自动抠图）。主标题、副标题、期号、日期与截图全部来自输入，不补无关素材。
- **按输入筛选构图**（`shared/autodesign.mjs`）：读取画幅、图片数量与比例、主标题实测宽度、期号/日期是否存在、保护区范围；只有一张图时全部候选只引用该图；未填日期时任何版式都不生成日期文字或空框；无截图或取消「画面含人物/主体」时提供仅用标题纸条的 `titlePaper` 版式。
- **六种起稿版式**（`shared/autodesign-layouts.mjs`）：优先「雾面大景」`mistScene`（全幅图 + 底部纸条）、「顶部标题条」`topBanner`、「横向图窗」`landscapeWindow`（宽幅图完整入窗 + 下方独立标题区），另加「活动信息分区」`infoPartition`、「深色大字」`darkHeadline` 与 16:9 专用的「横版信息构图」`landscapeInfo`。每稿输出可编辑的组与图层（标题组、信息组、页脚组、关联底板、独立文字与图片节点），并保存版式键、输入版本指纹、种子、检查项与取舍说明。
- **自动筛选与去重**：逐稿检查文字越界、必要信息互相重叠、主标题适配/字号可读性、日期区增删策略、单图/多图素材约束、主体保护区是否完整入镜且**距取景窗边缘留边 ≥画宽 2%**（视觉余量约 2%–4%，避免翼尖/脚掌被切）、主体像素是否真的落在保护框内（实测暖色主体像素零外溢，伞翼与狐狸连通域包围盒均在框内）、标题组是否可编辑；不通过稿被剔除并逐条列出原因（例如「主体被裁切：伞翼、狐狸超出取景」「主体贴边：伞翼距取景窗边缘不足画宽 2%」）。通过稿再按「标题区域 / 图片取景 / 图文层次」三元组去重。
- **版式细节**：`infoPartition` 先按实际信息量（眉标 + 主标题 + 副标 / 期号 + 日期 + 扫描标）估算所需高度，信息面板收缩到约 23.5% 画高、图像带占满剩余空间，信息列竖线从内容顶端贯通到底部内边距，不再出现大面积空白或半截分隔线；`landscapeWindow` 把标题块在「图窗下沿—页脚线」之间垂直分布，图窗下划线到眉标空档 ≤220px（9:16 实测 184px）；标题块落位后页脚按剩余高度重排、品牌水印单行受画宽限制时自动折行吃满高度，下段空白 ≤260px（9:16 实测 218px，改前 387px）；`landscapeInfo` 图窗比例贴合原图，避免 cover 裁切把边缘 HUD 圆形控件切成半圆。没有合格稿时保留完整筛选记录并给出可调整项（`adjustable`），不写坏旧稿。
- **比较、精修与追加**：比较页用相同尺寸缩略图并排展示当前轮候选稿，附版式说明、取舍、三元组标签与通过项；支持「查看大图」原尺寸预览与「进入精修」打开为可编辑图层稿。再次生成总是向当前项目追加新稿，不覆盖旧稿；横竖改版会按新画幅重新构图并生成新稿，原画幅稿件图层、revision 与元数据保持不变。切回旧稿或重启服务后均从已保存图层恢复。
- **交付样例与验收**：主作品集含《自动设计 · 极北雪岛》（极光 3:4 多构图 / 滑翔 3:4 与 9:16 主体保护）与《自动设计 · 保龄横版》（16:9 含日期 `2026.12.20` 与去掉日期）。`exports/stage04/` 含三组对照图与说明、原尺寸 PNG、240px 宽缩略图、主体保护区校验图、浏览器实测截图、可编辑工程 JSON 与 `report.json`（81/81 浏览器实测 + 64/64 Node 验收；含极光 3:4、滑翔 3:4、滑翔 9:16、保龄 16:9 四份可编辑工程 JSON；完整清单见该目录）。

### 自动设计数据约定（阶段 04 扩展）

候选稿仍是一份标准工程 JSON，只在 `aspects[画幅].design` 追加自动设计元数据；项目 `project.json` 追加 `designRuns[]` 保存每轮输入与筛选记录（服务端校验并从 `listVariants` 返回摘要）：

```json
{
  "stage": "04",
  "runId": "dsg_...",
  "inputVersion": "8 位十六进制输入指纹（忽略 seed）",
  "seed": 4101,
  "layoutKey": "mistScene | topBanner | landscapeWindow | infoPartition | darkHeadline | landscapeInfo | titlePaper",
  "familyLabel": "雾面大景",
  "description": "版式一句话",
  "tradeoff": "取舍说明",
  "axes": { "titleRegion": "bottom | top | left | center", "imageFraming": "fullBleed | band | window | sideWindow | none", "hierarchy": "imageLed | typeLed | infoLed" },
  "checks": [{ "id": "textBounds", "label": "文字未越界", "ok": true, "detail": "…" }],
  "zones": { "title": { "x": 0, "y": 0, "w": 0, "h": 0 }, "image": {}, "info": {}, "date": null },
  "sourceImages": [{ "assetId": "myriadAurora", "version": 1, "width": 1920, "height": 1080 }],
  "input": {
    "title": "极北雪岛", "subtitle": "…", "kicker": "…", "issue": "VOL.09", "date": "",
    "accent": "#7fe7d9", "seed": 4101, "width": 1200, "height": 1600, "hasSubject": true,
    "images": [{ "assetId": "myriadAurora", "version": 1, "width": 1920, "height": 1080 }],
    "protectRegions": [{ "id": "wing", "label": "伞翼", "x": 512, "y": 86, "w": 588, "h": 205 }]
  }
}
```

`aspect.design.stage === '04'` 的候选稿自带完整背景图层（图像/底色/蒙版），图层渲染路径不会再叠加旧版三槽背景与程序化特效；`project.designRuns[]` 每轮记录 `accepted[]`（含 `variantId`、三元组、检查项）、`rejected[]`（版式与原因）、`adjustable[]` 与输入摘要。主体保护区坐标为原图像素，图片取景按封面 `cover` 公式映射；`shared/autodesign-kit.mjs` 导出 `visibleSourceRect` / `sourceToCanvas` / `chooseImageStyle` 供前后端共用。

## 通用工程与外部 AI 协作（阶段 05）

- **交接单份设计（05.1）**：顶部「⇄ 协作交接」按当前稿件导出**可移动目录** `handoffs/<handoffId>/`（`handoff.json` + `assets/<assetId>/v<版本>.<ext>` + `masks/<maskId>.json` + `returns/` + `FORMAT.md` 格式说明）。交接记录写明格式版本、来源稿与修订号、画幅与尺寸、图层 ID/父子关系/文字/字体/素材版本/锁定状态，以及授权字段（文案/排印样式/位置与尺寸/替换素材/蒙版）、可按图层勾选的授权清单与是否允许新增图层/整稿另排。包内路径全是 `assets/...` 相对路径、只带本稿实际引用的素材，换目录后可用「打开交接包」重开并核对待办素材（缺失项逐条列出），包内素材经一次性令牌读取且拒绝越界路径。
- **导入独立素材与艺术字（05.2）**：图层面板「导入外部素材」支持贴纸 / 印章 / 边框 / 纹理 / 艺术字五种角色，落盘为本稿素材并成为普通可编辑图层（可再拖动、裁剪、删除）。替换图片素材保留位置、尺寸、层级与裁切，旧素材写入 `assetHistory` 可一键还原；艺术字图层记录来源文字（`artText.sourceNodeId / sourceText`），原文变更后自动标「需更新」，可重新生成或临时转为可编辑文字。
- **主体分离与手修（05.3）**：图片图层可挂外部灰度蒙版（`maskFromGrayGrid` 按阈值/反相转成网格蒙版，`validateMaskForImage` 核对素材 ID、版本、尺寸与横竖方向，不一致时提示重选）。蒙版编辑器支持画笔补选 / 擦除、矩形选区、撤销、清空与全选，并可「以前景生成遮挡层」：复制原图节点挂蒙版后置于文字之上，与图片**共用同一 cover 裁切**（缩放、偏移、画幅变化同步），原图像素不被改写。
- **检查差异并采纳（05.4）**：导入回稿后按「交接版本 / 本地当前 / 回稿」三方比对，逐项给出 `applicable / conflict / locked / indirect-lock / out-of-scope / missing-local / missing-asset / new-node / new-layout / unchanged` 及中文原因。权限以本地交接记录 + 当前锁定为准：锁定项与其祖先、父组变换波及的锁定子项一律跳过；授权范围外字段只提示不采纳；双方都改且结果不同时并排展示本地与回稿版本，未选择前不改本地稿；缺少素材文件的项跳过且不写坏工程；整篇新排版作为独立候选稿追加，保留来源与原稿。采纳后按实测字框重新贴合文字包围盒，并记录 `handoffAdoptions[]`。
- **交付样例与验收**：《协作交接 · 极北雪岛》含 A 交接样张（外部艺术字 / 锁定标志组 / 雪山邮戳）、B 同步目标与 C 蒙版遮挡三稿，`samples/stage05/returns/` 固定九份回稿（只换邮戳 / 动锁定父组换标志 / 双方改邮戳冲突 / 改标题组 / 另排一稿 / 缺素材 / 范围外路径 / 不支持版本 / 换艺术字）。`exports/stage05/` 含 `交接-采纳前后对照.png`、`蒙版遮挡-对照.png`、`蒙版手修-前后对照.png`、`蒙版手修-局部放大.png`、原尺寸成图与工程 JSON、`交接包格式说明.md`、`回稿样本/`、`交接包样本/`、浏览器实测截图与 `report.json`（浏览器 93/93、Node 98/98，另回归阶段 01–04 浏览器 52/74/93/81、Node 31/39/46/64 全绿；样例作品集在副本上重跑，仓库内 `portfolio/` 保持基线修订号不被测试改写）。

### 交接与蒙版数据约定（阶段 05 扩展）

交接包 `handoff.json`（`format: cover-studio.handoff`，`formatVersion: 1`）与回稿（`cover-studio.handoff.return`）由 [shared/handoff.mjs](./shared/handoff.mjs) 生成与校验，字段说明见 [docs/handoff-format.md](./docs/handoff-format.md)：

```json
{
  "format": "cover-studio.handoff",
  "formatVersion": 1,
  "handoffId": "hdo_...",
  "packageId": "pkg_...",
  "source": { "projectId": "prj_...", "variantId": "var_...", "revision": 4, "name": "A稿" },
  "aspect": { "key": "3:4", "width": 1200, "height": 1600 },
  "layers": [{ "nodeId": "shp_post", "parentId": null, "type": "shape", "role": "postmark", "text": "雪山·邮戳", "locked": false, "transform": {}, "style": {}, "asset": { "assetId": "…", "version": 1 } }],
  "masks": [{ "maskId": "msk_...", "assetId": "…", "assetVersion": 1, "width": 1588, "height": 705, "gridWidth": 160, "gridHeight": 71, "runs": [0, 12, 5, 8] }],
  "permissions": { "fields": ["text", "style", "transform", "asset", "mask"], "allowedNodeIds": ["shp_post"], "allowNewNodes": true, "allowNewLayout": true },
  "package": { "files": ["assets/…", "masks/…"], "maskCount": 1 }
}
```

回稿只提交 `changes[{ nodeId, fields }]`、`newNodes[]`、可选 `layout` 与新增素材 `assets[{ assetId, version, path, dataUrl }]`；服务端 `validateReturn` 校验版本上限、`baseRevision`、素材相对路径与 `nodeId`，非法回稿整份拒收并说明文件名与原因。蒙版在工程中登记于 `engine.masks[]`，图片图层用 `maskId` 引用；`runs` 是**按行优先、从「空」开始交替、允许零长游程**的 RLE 游程长度数组（`shared/mask.mjs` 负责编解码与画笔/矩形/灰度转换），前后端共用同一套约定。

## 目录结构

```text
cover-studio/
├── index.html          # 工作台界面与样式（含作品集侧栏）
├── server.mjs          # 零依赖本地服务：静态托管 + 作品集 API（默认 127.0.0.1:4177）
├── server/store.mjs    # 作品集仓储：项目 / 稿件 / 素材版本 / 修订快照
├── shared/             # 前后端共用约定：engine-format.mjs（工程 JSON）、layers.mjs（图层树与几何操作）、typography.mjs（字体目录、排印与字效规范化）、autodesign*.mjs（阶段 04 自动设计核心与版式）、mask.mjs（蒙版编解码与画笔）、handoff*.mjs（交接包/回稿格式与三方差异）、imports.mjs（外部素材与艺术字）
├── docs/               # docs/handoff-format.md：交接包与回稿格式说明（会随包复制为 FORMAT.md）
├── scripts/            # 阶段 01–05 自动验收、浏览器实测与样例作品集生成
├── samples/stage05/    # 阶段 05 固定回稿样本（九份回稿 JSON）
├── package.json        # npm run dev / check / test:* / seed:*
├── AGENTS.md           # Agent 跨项目协作指引
├── src/
│   ├── app.js          # 状态管理、控件绑定、本地上传、查看缩放与 PNG 导出
│   ├── persistence.js  # 作品集读写、自动保存、缺图检测、画幅版本切换
│   ├── portfolio.js    # 作品集侧栏：项目 / 发布记录 / 稿件缩略图
│   ├── editor.js       # 阶段 02 编辑器核心：选择、拖拽/缩放/旋转、图层面板、撤销重做、锁定保护
│   ├── editor-panel.js # 选中对象属性面板与跨稿标题同步对话框
│   ├── layers-build.js # 旧稿转可编辑图层、文字节点贴合包围盒、溢出方案计算与应用
│   ├── layer-renderer.js # 图层树渲染（文字/图片/形状/背景底幕），与旧版渲染路径并行
│   ├── text-render.js  # 阶段 03 统一文字测量/绘制、竖排混排与六种字形轮廓字效
│   ├── design-workbench.js # 阶段 04 自动设计工作台：输入表单、比较页、大图预览、进入精修、追加/横竖重排
│   ├── collab.js       # 阶段 05 协作交接面板：授权导出、搬移目录重开、回稿差异与采纳、另排导入
│   ├── mask-editor.js  # 阶段 05 蒙版编辑器：灰度导入、画笔补选/擦除、撤销、前景遮挡层
│   ├── engine.js       # 预设副本 → 工程 JSON、工程素材 → Canvas 资源、素材目录
│   ├── presets.js      # 内置素材目录、AI Logo 目录与一键预设
│   ├── renderer.js     # 主画布合成引擎（拼图、角标、排版、Logo 徽章、贴纸小人、图层模式入口）
│   ├── fx.js           # 六大程序化视觉特效渲染器
│   └── noise.js        # 可复现随机数与 2D 噪声工具
├── assets/
│   ├── avatar/         # 默认开发者贴纸头像（fengzhi.png）
│   ├── logos/          # AI 工具 Logo（gemini.svg、trae.svg 等）
│   └── stills/         # 跨项目内置实机参考截图
├── portfolio/          # 作品集数据（样例：极北雪岛 / 爪爪网球 / 协作交接 · 极北雪岛）
├── baseline/           # 五套预设的默认参数基准
└── exports/            # 历史导出封面、预设基准图与阶段验收对照图
```

## 扩展新项目素材或预设

1. 将新项目的高清截图放入 `assets/stills/`，新 AI/平台图标（SVG 或透明 PNG）放入 `assets/logos/`。
2. 在 [src/presets.js](./src/presets.js) 中分别登记到 `BUILTIN_IMAGES`、`AI_BADGE_CATALOG` 与 `PRESETS`。
3. 浏览器刷新页面即可生效（`server.mjs` 默认关闭强缓存）。
