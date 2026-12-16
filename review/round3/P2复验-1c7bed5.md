# P2 快速复验：提交 `1c7bed5`（阶段 05 Node 验收改只读）

- 时间：2026-12-16
- 被测提交：`1c7bed50f4decec833e2b97886c50358c8447944`（`fix: 阶段 05 Node 验收改为只读——portfolio 复制到临时目录后再校验`），父提交 `dfc4883`
- 执行位置：**临时副本** `/tmp/cs-p2`（从提交树独立克隆，`git checkout -b verify-1c7bed5 1c7bed5`）；仓库工作区未改动、未提交
- 目的：验证上一轮 P2（`npm run check` 写入仓库 `portfolio/`）是否闭合，并确认无回归

---

## 1. 变更范围核对

```sh
git diff dfc4883..1c7bed5 --stat
#  scripts/check-stage05.mjs | 24 +++++++++++++++++-------
#  1 file changed, 17 insertions(+), 7 deletions(-)

git diff dfc4883..1c7bed5 --name-only -- server shared src index.html assets portfolio exports docs samples baseline
# （空）
```

**结论：只改了 `scripts/check-stage05.mjs`，业务代码、渲染、共享模块、预设、素材、作品集数据、既有交付物均零改动。**

代码审阅（`scripts/check-stage05.mjs`）：

- 新增 `DATA_DIR`，`main()` 里 `fs.mkdtemp(os.tmpdir()/cover-studio-check05-)` + `fs.cp(ROOT/portfolio, DATA_DIR, {recursive:true})`；
- `loadSeed()` 与"重启后交接记录仍在"所用的 `PortfolioStore` 都从 `<ROOT>/portfolio` 改为 `DATA_DIR`；
- `try/finally` 里 `fs.rm(DATA_DIR, {recursive:true, force:true})` 清理；
- **断言未删减**：仍为 98 项，检查内容与上一轮完全一致（只换数据目录）。

## 2. `npm run check` 连跑两次（只读性验证）

| 检查 | 第 1 次 | 第 2 次 |
| --- | --- | --- |
| 阶段 01 自动验收 | 31/31 | 31/31 |
| 阶段 02 Node 验收 | 39/39 | 39/39 |
| 阶段 03 Node 验收 | 46/46 | 46/46 |
| 阶段 04 Node 验收 | 64/64 | 64/64 |
| 阶段 05 Node 验收 | 98/98 | 98/98 |
| **合计** | **278/278** | **278/278** |
| `portfolio/` 全量 md5（125 个文件） | 与运行前**逐字节一致** | 与运行前**逐字节一致** |
| `git status` | 空 | 空 |
| 临时目录残留 `/tmp/cover-studio-check05-*` | 0 个 | 0 个 |

对比上一轮同一测试的结果（`dfc4883` 上每次 `npm run check` 会改写 1 个跟踪文件 + 新增 1 个未跟踪回稿记录），**P2 已闭合**。

## 3. `npm run test:browser:stage05` 回归

- 结果：**93/93 通过**，`report.json` 为 93 项 / 0 失败 / 35 项交付物 / 4 项 `notCovered`，`status` 正确；
- 与提交版报告逐项比对：item 名称集合**完全相同**，失败数同为 0，`maskOcclusion.maskStat.outsideMask.diff` 同为 **0**，`outputSizes` 同为 `1080×1440 / 1200×1600 / 1080×1920 / 1920×1080`；
- 跑完后 `portfolio/` 仍与运行前**逐字节一致**（浏览器脚本本来就用 `/tmp` 副本，本轮再次确认）；
- `git status` 出现 27 处变化，**全部位于 `exports/stage05/`**（24 改 + 2 删 + 1 新增），这是浏览器测试按设计重生成交付物与回稿记录所致，与本提交无关。

## 4. 结论

> **P2 闭合。`1c7bed5` 可签收。**
>
> 依据：变更仅限 `scripts/check-stage05.mjs`（17+/7-），语义为"把 `portfolio/` 复制到临时目录后再校验，`finally` 清理"，断言未削弱；连跑两次 `npm run check` 全绿且 `portfolio/` 125 个文件 md5 前后一致、`git status` 干净、无临时目录残留；`test:browser:stage05` 93/93 无回归，报告与提交版逐项一致。五阶段"通过"的签收结论在 `1c7bed5` 上继续成立。

### 遗留提示（不影响签收）

1. **交付物仍会被测试重写**：`exports/stage05/` 每次跑浏览器测试都会变动，其中 `交接包样本/returns/` 的 return 记录每次不同（提交版有 2 条，单次复跑只剩 1 条并新增 1 条）。建议提交交付物前先跑一次干净生成，减少 diff 噪声。
2. 上一轮列出的 P3 项（9:16 `upperGap=220` 零余量、`manualReview` 仍写 184px、`辅助线-开启.png` 命名、01/05 缺顶层 `seeds`、01 素材快照只列 v1、02 拆组 401px 分布无说明）本次未涉及，状态不变。
3. 环境性未测项仍是 17 项（Firefox/Safari、真机、4K/大文件、外部 AI 真实产出、并发回稿等），发布说明请如实保留。
