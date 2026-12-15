# 交接包格式说明（格式版本 1）

Cover Studio 的「交接包」是一个**可移动目录**：创作者把它交给任何能读写 JSON 与图片文件的外部助手（人或工具），
助手改完后交回一份「回稿 JSON」，工坊再逐项比对、由创作者决定采纳哪些改动。首版不接模型 API，也不要求安装指定助手。

## 1. 目录结构

```text
handoffs/<handoffId>/
├── handoff.json                 交接快照（本文件描述的全部字段，含 package.files 文件清单）
├── FORMAT.md                    本格式说明
├── assets/<assetId>/v<version>.<ext>   仅本稿实际引用的素材副本
├── masks/<maskId>.json          本稿引用的主体蒙版（二值游程）
└── returns/<returnId>.json      工坊收到的回稿存档（由工坊写入）
```

- 包内所有引用都是**相对 POSIX 路径**，不含本机绝对路径；整包可拷贝到任意目录后重新打开。
- 只携带本稿用到的素材（含内置截图副本），不会带上项目里其他稿件或未引用素材。
- 搬移后可在工坊「协作交接 → 搬移后的交接目录」里填目录路径打开：工坊只登记目录并在内存里提供 `/media-package/<token>/...` 读取，不把绝对路径写进任何文件。

## 2. handoff.json

```json
{
  "format": "cover-studio.handoff",
  "formatVersion": 1,
  "packageId": "hdo_xxx",
  "createdAt": "2026-12-15T12:00:00.000Z",
  "source": {
    "projectId": "prj_xxx", "projectName": "项目名",
    "variantId": "var_xxx", "variantName": "A稿 · 交接样张",
    "revision": 3, "aspectKey": "3:4", "width": 1200, "height": 1600,
    "seed": 2026, "presetKey": "myriadArctic"
  },
  "permissions": {
    "fields": ["text", "style", "transform", "asset", "mask"],
    "allowedNodeIds": ["shp_post", "txt_title"],
    "allowAllNodes": false,
    "allowNewNodes": false,
    "allowNewLayout": false,
    "note": "外部助手请在授权范围内修改"
  },
  "aspect": { "key": "3:4", "width": 1200, "height": 1600 },
  "checksum": "8 位十六进制（图层快照签名，用于判断回稿是否基于同一快照）",
  "structure": {
    "order": ["由底到顶的 nodeId 顺序"],
    "groups": [{ "nodeId": "grp_titles", "name": "标题组", "parentId": null, "locked": false }],
    "lockedNodeIds": ["grp_logo", "txt_stamp"]
  },
  "layers": [ /* 完整图层数组，字段与工程 JSON 一致 */ ],
  "layerSummary": [ /* 便于助手快速巡览的图层摘要 */ ],
  "assets": [
    { "assetId": "myriadGlide", "version": 1, "path": "assets/myriadGlide/v1.png",
      "mime": "image/png", "width": 1588, "height": 705, "builtin": true, "missing": false }
  ],
  "masks": [ /* 与本稿图层相关的主体蒙版，见第 5 节 */ ],
  "avatar": { "assetId": "ast_xxx", "version": 1, "style": "sticker" },
  "package": { "files": ["assets/...", "masks/...", "handoff.json"], "formatDoc": "FORMAT.md", "createdAt": "..." }
}
```

### 图层字段（与工程 JSON 相同）

| 字段 | 说明 |
| --- | --- |
| `nodeId` / `parentId` | 稳定图层 ID 与父分组（仅 `group` 可作父级） |
| `type` | `group` / `image` / `text` / `shape` |
| `role` | 角色标记（`title`、`kicker`、`postmark`、`logo`、`frame`、`arttext` …） |
| `transform` | `{ x, y, w, h, rotate }`，`text/shape` 为包围盒，`image` 为图片框 |
| `text` | 文字内容（文字图层）或邮戳文案（形状） |
| `style` | 字体、字号、字重、字距、行距、字效 `fx`、图片裁切与调色等 |
| `locked` / `visible` | 锁定与显隐；锁定项（含锁定分组内的子项）在采纳时一律跳过 |
| `assetId` + `version` | 图片图层引用的素材与版本，对应 `assets[]` |
| `maskId` | 图片图层挂的主体蒙版，对应 `masks[]` |
| `artText` | 外部艺术字的关联信息：`{ sourceNodeId, sourceText, stale }` |

## 3. permissions（授权范围）

| 字段 | 含义 |
| --- | --- |
| `fields` | 允许修改的类别：`text` 文案、`font` 字体、`style` 排印样式、`transform` 位置尺寸、`asset` 替换素材、`mask` 蒙版 |
| `allowedNodeIds` | 允许修改的图层白名单；为空数组表示本稿全部图层 |
| `allowNewNodes` | 是否允许回稿新增独立图层（贴纸、印章、新装饰） |
| `allowNewLayout` | 是否允许回稿另排一整套版式（作为独立候选稿导入，不覆盖当前稿） |

采纳时以「**本地保存的交接记录 + 当前锁定状态**」为准：超范围、锁定、父组会带动锁定子项、缺失素材的改动都会被拦下并写明原因。

## 4. 回稿格式

```json
{
  "format": "cover-studio.handoff.return",
  "formatVersion": 1,
  "handoffId": "hdo_xxx",
  "baseRevision": 3,
  "baseChecksum": "8 位十六进制（建议带上，便于核对是否基于同一快照）",
  "createdAt": "2026-12-15T12:30:00.000Z",
  "author": "外部助手名称",
  "note": "只换了雪山邮戳",
  "changes": [
    { "nodeId": "shp_post", "fields": { "text": "雪山·邮戳 2026.12" } },
    { "nodeId": "txt_title", "fields": { "transform": { "x": 96, "y": 1120, "w": 780, "h": 180 } } }
  ],
  "nodes": [ /* 可选：允许新增时提交完整新图层对象 */ ],
  "layout": { /* 可选：整套新排版 { name, aspect, layers[], masks[] } */ },
  "assets": [
    { "assetId": "ast_new05", "version": 1, "path": "assets/ast_new05/v1.png",
      "mime": "image/png", "dataUrl": "data:image/png;base64,..." }
  ],
  "masks": [ /* 可选：回稿新增的蒙版 */ ]
}
```

规则：

- `fields` 里只写要改的部分，未写的字段一律不动。
- 只改文案时给 `text`；换素材给 `asset: { assetId, version }`，并把文件放进 `assets[]`（`dataUrl` 或包内相对路径）。
- `handoffId` 必须与选中的交接包一致；`baseRevision` 不能比交接时的修订号更新。
- 回稿引用的素材必须出现在交接包 `assets[]` 或回稿自带 `assets[]` 中，否则按「缺少素材文件」跳过。
- 回稿文件里出现绝对路径（`/...`、`C:\...`）会被拒绝，且不会写坏现有项目。

## 5. 蒙版格式（engine.masks / masks/<maskId>.json）

```json
{
  "format": "cover-studio.mask",
  "formatVersion": 1,
  "maskId": "msk_xxx",
  "assetId": "myriadGlide",
  "assetVersion": 1,
  "width": 1588,
  "height": 705,
  "orientation": "landscape",
  "gridWidth": 96,
  "gridHeight": 43,
  "cellSize": 16.54,
  "runs": [10, 4, 18, 3],
  "coverage": 0.117,
  "source": "external | brush | seed",
  "createdAt": "2026-12-15T12:00:00.000Z"
}
```

- `runs` 是**从「空」开始的交替游程**（长度 = 网格单元数），总和必须等于 `gridWidth × gridHeight`。
- 蒙版单位是 **原图像素**：`width/height` 必须与目标原图（`assetId@assetVersion`）一致，方向（`landscape/portrait/square`）也要一致，否则工坊提示重新选择。
- 渲染时蒙版与原图共用同一裁切变换（`fit / zoom / offsetX / offsetY / flip`），原图像素不被修改。
- 外部工具只需给出「主体/背景」二值判断；工坊也接受灰度 PNG，在导入时按阈值与反相选项降采样成网格，并允许画笔补选、擦除、撤销。

## 6. 往返步骤

1. 工坊内保存当前稿 → 「⇄ 协作交接」选授权范围 → 导出交接包，得到 `handoffs/<handoffId>/` 目录。
2. 把目录拷到任意位置，用文本编辑器或独立脚本修改 `handoff.json` 的 `layers`，或直接写一份回稿 JSON。
3. 回到工坊：「协作交接」选同一条交接记录 → 导入回稿 JSON。
4. 逐项查看差异：可采纳项默认采纳、冲突项并排列出「本地 / 回稿」两个版本需手动选择、锁定与超范围项直接跳过并写明原因。
5. 点「采纳选中项」写入当前稿（一次可撤销的编辑，并生成新修订）；「另排一稿」则作为独立候选稿导入，不改动当前稿。

## 7. 版本与兼容

- 当前只支持 `formatVersion = 1`；遇到不支持的版本时工坊会说明「不支持的回稿/交接格式版本」，且不修改现有工程。
- 字段新增时保持向后兼容：未知字段被忽略，必需字段缺失会得到明确错误提示。
