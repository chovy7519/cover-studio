#!/usr/bin/env node
// 阶段 04 自动验收（纯 Node）：输入筛选、六种版式与主体保护、越界/重叠/去重筛选、
// 日期区增删、单图约束、横竖重排追加、工程与运行记录落盘及重启恢复。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  generateDesignCandidates,
  designRunSummary,
  candidateToFlat,
  normalizeDesignInput,
  inputFingerprint,
  validateDesignInput,
} from '../shared/autodesign.mjs';
import { visibleSourceRect } from '../shared/autodesign-kit.mjs';
import { normalizeEngine, flatFromEngine, engineFromFlatState } from '../shared/engine-format.mjs';
import { PortfolioStore } from '../server/store.mjs';
import { registerBuiltinAssets, presetDefaults, assetRegistry } from '../src/engine.js';

const results = [];
function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}
const approx = (a, b, eps = 0.75) => Math.abs(a - b) <= eps;

const AURORA = { assetId: 'myriadAurora', version: 1, builtinId: 'myriadAurora', width: 1920, height: 1080, label: '极光全景' };
const GLIDE = { assetId: 'myriadGlide', version: 1, builtinId: 'myriadGlide', width: 1588, height: 705, label: '滑翔' };
const BOWLING = { assetId: 'bowling', version: 1, builtinId: 'bowling', width: 1024, height: 460, label: '保龄' };
const GLIDE_PROTECT = [
  { id: 'wing', label: '伞翼', x: 512, y: 86, w: 588, h: 205 },
  { id: 'fox', label: '狐狸', x: 708, y: 205, w: 142, h: 242 },
];
const BRAND = {
  kicker: 'MYRIAD // WORLD',
  issue: 'VOL.09',
  brandName: '大千世界',
  brandKicker: 'MYRIAD // WORLD',
  scanTag: 'MYRIAD_SCAN',
  seed: 2026,
};

function diffAxes(a, b) {
  const keys = ['titleRegion', 'imageFraming', 'hierarchy'];
  return keys.filter((k) => a[k] !== b[k]).length;
}
function textNodes(layers) {
  return layers.filter((n) => n.type === 'text');
}
function mainImage(layers, assetId) {
  return layers.find((n) => n.type === 'image' && n.role !== 'secondary' && (!assetId || n.assetId === assetId));
}
function regionInside(layers, img, regions) {
  const node = mainImage(layers, img.assetId);
  if (!node) return false;
  const vis = visibleSourceRect({ x: node.transform.x, y: node.transform.y, w: node.transform.w, h: node.transform.h }, img, node.style);
  return regions.every((r) => r.x >= vis.x - 0.75 && r.y >= vis.y - 0.75 && r.x + r.w <= vis.x + vis.w + 0.75 && r.y + r.h <= vis.y + vis.h + 0.75);
}
function section(title) {
  console.log(`\n── ${title}`);
}

/* ── 1. 极光 3:4：多构图、去重、可编辑组与单图约束 ───── */
section('04.1/04.2 极光 3:4 多构图');
const auroraInput = {
  ...BRAND,
  title: '极北雪岛',
  subtitle: '滑翔 178 米 · 36 位毛绒岛民',
  date: '',
  accent: '#7fe7d9',
  seed: 4101,
  width: 1200,
  height: 1600,
  images: [AURORA],
};
const auroraRun = generateDesignCandidates(auroraInput, { seed: 4101, runId: 'dsg_check_aurora' });
assert('极光 3:4 至少产出三种合格构图', auroraRun.accepted.length >= 3, `accepted=${auroraRun.accepted.length}`);
const auroraKeys = auroraRun.accepted.map((c) => c.layoutKey);
for (const key of ['mistScene', 'topBanner', 'landscapeWindow']) {
  assert(`优先起稿版式「${key}」合格`, auroraKeys.includes(key), `keys=${auroraKeys.join(',')}`);
}
let pairOk = true;
let pairDetail = '';
for (let i = 0; i < auroraRun.accepted.length; i += 1) {
  for (let j = i + 1; j < auroraRun.accepted.length; j += 1) {
    const a = auroraRun.accepted[i];
    const b = auroraRun.accepted[j];
    const diff = diffAxes(a.axes, b.axes);
    if (diff < 2) {
      pairOk = false;
      pairDetail = `${a.familyLabel} vs ${b.familyLabel} 仅差 ${diff} 项`;
    }
  }
}
assert('极光任意两稿在标题区/取景/层次上至少两项不同', pairOk, pairDetail);
assert('极光版式按标题区+取景+层次去重', new Set(auroraRun.accepted.map((c) => JSON.stringify(c.axes))).size === auroraRun.accepted.length);
assert('同一输入生成三版式的标题原文一致', auroraRun.accepted.every((c) => textNodes(c.layers).some((n) => n.role === 'title' && n.text === '极北雪岛')));
assert('仅有 1 张输入图时所有候选只引用该图', auroraRun.accepted.every((c) => c.layers.filter((n) => n.type === 'image').every((n) => n.assetId === 'myriadAurora')));
assert('候选输出包含可编辑标题组与分组图层', auroraRun.accepted.every((c) => c.layers.some((n) => n.type === 'group' && c.layers.some((t) => t.parentId === n.nodeId && t.role === 'title'))));
assert('每个合格稿都附带通过检查项与版式说明', auroraRun.accepted.every((c) => c.checks.length >= 8 && c.checks.every((x) => x.ok) && c.description && c.tradeoff));
assert('每个合格稿都保存版式、输入版本与种子', auroraRun.accepted.every((c) => c.runId === 'dsg_check_aurora' && c.inputVersion === auroraRun.inputVersion && c.seed === 4101 && c.layoutKey));
assert('极光 3:4 无日期时不生成日期节点与日期区', auroraRun.accepted.every((c) => !textNodes(c.layers).some((n) => n.role === 'date') && !c.zones.date));
assert('所有文字与图片图层位于画幅内且标题可读', auroraRun.accepted.every((c) => c.layers.filter((n) => n.type === 'text').every((n) => n.transform.x >= 0 && n.transform.y >= 0 && n.transform.x + n.transform.w <= 1200.6 && n.transform.y + n.transform.h <= 1600.6) && c.titleSize >= 42));
assert('输入指纹在相同输入下稳定、忽略种子字段', inputFingerprint(normalizeDesignInput(auroraInput)) === inputFingerprint(normalizeDesignInput({ ...auroraInput, seed: 9999 })));
assert('只有一张图时给出明确提示', validateDesignInput(auroraInput).warnings.some((w) => w.includes('只有一张截图')));

/* ── 2. 滑翔主体保护：3:4 与 9:16 ─────────────────────── */
section('04.3 滑翔主体保护（3:4 / 9:16）');
const glideBase = {
  ...BRAND,
  title: '极北雪岛',
  subtitle: '滑翔 178 米 · 36 位毛绒岛民',
  date: '',
  accent: '#d8ff2b',
  images: [GLIDE],
  protectRegions: GLIDE_PROTECT,
};
const fullBleed34 = visibleSourceRect({ x: 0, y: 0, w: 1200, h: 1600 }, GLIDE, { zoom: 1, offsetX: 0.5, offsetY: 0.5 });
const fullBleed916 = visibleSourceRect({ x: 0, y: 0, w: 1080, h: 1920 }, GLIDE, { zoom: 1, offsetX: 0.5, offsetY: 0.5 });
assert('3:4 满幅 cover 横向最多保留约 529px（放不下 588px 伞翼）', approx(fullBleed34.w, 529.06, 1) && fullBleed34.w < 588, `visW=${fullBleed34.w}`);
assert('9:16 满幅 cover 横向最多保留约 397px（放不下 588px 伞翼）', approx(fullBleed916.w, 396.8, 1) && fullBleed916.w < 588, `visW=${fullBleed916.w}`);

for (const [label, width, height, seed] of [
  ['3:4', 1200, 1600, 4201],
  ['9:16', 1080, 1920, 4202],
]) {
  const run = generateDesignCandidates({ ...glideBase, seed, width, height }, { seed });
  const fitCandidates = run.accepted.filter((c) => regionInside(c.layers, GLIDE, GLIDE_PROTECT));
  assert(`滑翔 ${label} 存在完整容纳伞翼与狐狸的合格候选`, fitCandidates.length >= 1, `accepted=${run.accepted.map((c) => c.layoutKey).join(',')}`);
  assert(`滑翔 ${label} 合格候选全部完整保留保护区`, run.accepted.every((c) => regionInside(c.layers, GLIDE, GLIDE_PROTECT)));
  assert(`滑翔 ${label} 含横向图窗独立标题区版式`, fitCandidates.some((c) => c.layoutKey === 'landscapeWindow'), fitCandidates.map((c) => c.layoutKey).join(','));
  assert(`滑翔 ${label} 所有合格稿主体检查项通过`, run.accepted.every((c) => c.checks.find((x) => x.id === 'subjectVisible')?.ok && c.checks.find((x) => x.id === 'subjectOccluded')?.ok));
  const clipped = run.rejected.filter((r) => r.reasons.some((t) => /主体被裁切|超出取景|放不下主体/.test(t)));
  assert(`滑翔 ${label} 满幅版式被筛出并说明主体裁切原因`, clipped.length >= 1 && clipped.some((r) => /伞翼|狐狸/.test(r.reasons.join(''))), `rejected=${run.rejected.map((r) => r.layoutKey).join(',')}`);
  assert(`滑翔 ${label} 被剔除稿给出可调整项`, run.adjustable.some((t) => /横向图窗|保护区/.test(t)), run.adjustable.join(' | '));
  for (const c of run.accepted) {
    const title = textNodes(c.layers).find((n) => n.role === 'title');
    assert(`滑翔 ${label} · ${c.familyLabel} 主标题在画幅内`,
      title && title.transform.x >= 0 && title.transform.y >= 0 && title.transform.x + title.transform.w <= width + 0.6 && title.transform.y + title.transform.h <= height + 0.6);
  }
}
// 同一标题在 3:4 与 9:16 均保留完整文字（含手动换行也完整）
const glideMulti = generateDesignCandidates(
  { ...glideBase, title: '极北雪岛\n滑翔记', width: 1200, height: 1600, seed: 4205 },
  { seed: 4205 }
);
assert('滑翔手动双行标题完整保留在合格候选', glideMulti.accepted.length >= 1 && glideMulti.accepted.every((c) => textNodes(c.layers).find((n) => n.role === 'title')?.text === '极北雪岛\n滑翔记'));

/* ── 3. 保龄 16:9：含测试日期与去掉日期 ───────────────── */
section('04.2/04.3 保龄 16:9 含日期 / 无日期');
const bowlWith = generateDesignCandidates(
  { ...BRAND, title: '保龄粉碎', subtitle: '圣托里尼 · 一球全中', date: '2026.12.20', accent: '#ffb703', seed: 4301, width: 1920, height: 1080, images: [BOWLING] },
  { seed: 4301 }
);
// 去掉日期时沿用同一 seed（4301）：除日期外输入完全一致，两稿才能构成同一 run 的成对对照
const bowlWithout = generateDesignCandidates(
  { ...BRAND, title: '保龄粉碎', subtitle: '圣托里尼 · 一球全中', date: '', accent: '#ffb703', seed: 4301, width: 1920, height: 1080, images: [BOWLING] },
  { seed: 4301 }
);
assert('保龄 16:9 至少三种合格构图（含日期）', bowlWith.accepted.length >= 3, `accepted=${bowlWith.accepted.length}`);
assert('保龄 16:9 包含横版信息构图', bowlWith.accepted.some((c) => c.layoutKey === 'landscapeInfo'));
assert('含日期时所有合格稿生成独立日期文字', bowlWith.accepted.every((c) => textNodes(c.layers).some((n) => n.role === 'date' && n.text === '2026.12.20') && c.zones.date));
assert('去掉日期后所有合格稿无日期文字与日期区', bowlWithout.accepted.length >= 3 && bowlWithout.accepted.every((c) => !textNodes(c.layers).some((n) => n.role === 'date') && !c.zones.date && !textNodes(c.layers).some((n) => /2026\.12\.20/.test(n.text))));
assert('日期区检查项区分有/无日期输入', bowlWith.accepted.every((c) => c.checks.find((x) => x.id === 'datePolicy')?.ok) && bowlWithout.accepted.every((c) => c.checks.find((x) => x.id === 'datePolicy')?.ok));
const infoWith = bowlWith.accepted.find((c) => c.layoutKey === 'infoPartition');
const infoWithout = bowlWithout.accepted.find((c) => c.layoutKey === 'infoPartition');
assert('有无日期对比：同一版式仅少一个日期节点、不留空框', infoWith && infoWithout && textNodes(infoWith.layers).length === textNodes(infoWithout.layers).length + 1);
assert('日期增删两次生成使用同一种子与同一版式序列（仅日期不同）', bowlWith.seed === bowlWithout.seed && bowlWith.accepted.map((c) => c.layoutKey).join(',') === bowlWithout.accepted.map((c) => c.layoutKey).join(','), JSON.stringify({ with: bowlWith.accepted.map((c) => c.layoutKey), without: bowlWithout.accepted.map((c) => c.layoutKey) }));
assert('无日期稿所有文字仍互不重叠、在画幅内', bowlWithout.accepted.every((c) => {
  const ts = textNodes(c.layers);
  for (let i = 0; i < ts.length; i += 1) for (let j = i + 1; j < ts.length; j += 1) {
    const a = ts[i].transform; const b = ts[j].transform;
    if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 2 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 2) return false;
  }
  return true;
}));
const bowlTitles = bowlWith.accepted.map((c) => c.titleSize);
assert('16:9 主标题字号足够大（≥100px，缩至 240px 宽仍可读）', bowlTitles.every((s) => s >= 100), `sizes=${bowlTitles.join(',')}`);
assert('16:9 单图输入不出现无关截图', bowlWith.accepted.every((c) => c.layers.filter((n) => n.type === 'image').every((n) => n.assetId === 'bowling')));
assert('保龄候选均为可编辑标题组', bowlWith.accepted.every((c) => c.layers.some((n) => n.type === 'group' && c.layers.some((t) => t.parentId === n.nodeId && t.role === 'title'))));
assert('横竖版式适用性：竖版不含横版信息构图并给出原因', auroraRun.rejected.some((r) => r.layoutKey === 'landscapeInfo' && /仅用于横向画幅/.test(r.reasons.join(''))));

/* ── 4. 无人物 / 无截图：仅用标题纸条 ─────────────────── */
section('04.1 缺人物/缺截图 -> 标题纸条');
const paperRun = generateDesignCandidates(
  { ...BRAND, title: '极北雪岛', subtitle: '只有标题纸条', date: '2026.12.20', width: 1200, height: 1600, images: [], hasSubject: false },
  { seed: 4401 }
);
assert('无截图时仅产出纯标题纸条版式', paperRun.accepted.length === 1 && paperRun.accepted[0].layoutKey === 'titlePaper', paperRun.accepted.map((c) => c.layoutKey).join(','));
assert('标题纸条稿不含任何图片图层', paperRun.accepted[0].layers.every((n) => n.type !== 'image'));
assert('标题纸条稿保留标题与日期分区且通过检查', paperRun.accepted[0].checks.every((c) => c.ok) && textNodes(paperRun.accepted[0].layers).some((n) => n.role === 'title') && textNodes(paperRun.accepted[0].layers).some((n) => n.role === 'date'));
const noSubjectRun = generateDesignCandidates(
  { ...BRAND, title: '极北雪岛', width: 1200, height: 1600, images: [AURORA], hasSubject: false },
  { seed: 4402 }
);
assert('有图但标记无主体时额外提供标题纸条候选', noSubjectRun.accepted.some((c) => c.layoutKey === 'titlePaper') && noSubjectRun.accepted.length >= 4);

/* ── 5. 合格稿不足：说明原因与可调整项，保留可用稿/记录 ── */
section('04.3 合格稿不足与异常筛选');
const impossible = generateDesignCandidates(
  { ...BRAND, title: '极北雪岛', width: 1200, height: 1600, images: [GLIDE], protectRegions: [{ id: 'huge', label: '超大保护区', x: 0, y: 0, w: 2400, h: 900 }] },
  { seed: 4501 }
);
assert('保护区超出原图时没有合格稿但保留完整筛选记录', impossible.accepted.length === 0 && impossible.rejected.length >= 5);
assert('无合格稿时逐条说明原因并给可调整项', impossible.rejected.every((r) => r.reasons.length >= 1) && impossible.adjustable.length >= 1, `adjust=${impossible.adjustable.join(' | ')}`);
assert('输入校验提示保护区超出原图尺寸', validateDesignInput({ title: 'x', width: 1200, height: 1600, images: [GLIDE], protectRegions: [{ id: 'huge', label: '超大保护区', x: 0, y: 0, w: 2400, h: 900 }] }).warnings.some((w) => /超出原图/.test(w)));
const longRun = generateDesignCandidates(
  { ...BRAND, title: '极北雪岛滑翔记超越雪线直到世界尽头的漫长冬日飞行庆典特别版', width: 1200, height: 1600, images: [AURORA] },
  { seed: 4502 }
);
assert('超长标题时仍保留可用稿或给出标题溢出筛选原因', longRun.accepted.length >= 1 || longRun.rejected.some((r) => /标题|溢出|放不下/.test(r.reasons.join(''))), `acc=${longRun.accepted.length} rej=${longRun.rejected.map((r) => r.layoutKey).join(',')}`);

/* ── 6. 落盘、重启恢复与横竖改版追加 ─────────────────── */
section('04.4 落盘 / 重启恢复 / 横竖改版追加');
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-stage04-'));
try {
  registerBuiltinAssets({
    myriadAurora: { naturalWidth: 1920, naturalHeight: 1080 },
    myriadGlide: { naturalWidth: 1588, naturalHeight: 705 },
    bowling: { naturalWidth: 1024, naturalHeight: 460 },
  });
  const store = new PortfolioStore(tmp);
  await store.init();
  const project = await store.createProject({ name: '检查项目', brand: { name: '大千世界' } });
  const flatPreset = presetDefaults('myriadArctic');
  const saveRun = async (run, prefix) => {
    const ids = [];
    for (const c of run.accepted) {
      const flat = candidateToFlat(c, run.input, { presetFlat: flatPreset });
      const name = `${prefix} · ${c.familyLabel}`;
      const engine = engineFromFlatState(flat, { projectId: project.projectId, variantId: 'var_pending', name, revision: 1, assetRegistry: assetRegistry() });
      const saved = await store.createVariant(project.projectId, { engine, name });
      ids.push(saved.variantId);
    }
    await store.addDesignRun(project.projectId, designRunSummary(run, ids));
    return ids;
  };
  const ids34 = await saveRun(auroraRun, '3:4 极光');
  const before = await store.getProject(project.projectId);
  const origEngine = await store.getVariant(project.projectId, ids34[0]);
  const origLayers = JSON.stringify(origEngine.aspects['3:4'].layers);
  // 横竖改版：9:16 重新构图，同一项目追加新稿，原 3:4 稿保持不变
  const aurora916 = generateDesignCandidates({ ...auroraInput, width: 1080, height: 1920, seed: 4602 }, { seed: 4602 });
  const ids916 = await saveRun(aurora916, '9:16 极光');
  const after = await store.getProject(project.projectId);
  assert('3:4 候选稿全部落盘并带设计元数据', ids34.length === auroraRun.accepted.length && before.variants.every((v) => v.design?.layoutKey && v.design?.inputVersion === auroraRun.inputVersion));
  assert('9:16 重新构图作为新稿追加，不覆盖 3:4 稿件', after.variants.length === before.variants.length + ids916.length && ids916.every((id) => !ids34.includes(id)));
  const origAfter = await store.getVariant(project.projectId, ids34[0]);
  assert('横竖改版后原画幅稿件图层与 revision 保持不变', JSON.stringify(origAfter.aspects['3:4'].layers) === origLayers && origAfter.revision === 1 && origAfter.activeAspect === '3:4');
  const new916 = await store.getVariant(project.projectId, ids916[0]);
  assert('新稿只包含 9:16 画幅且尺寸为 1080×1920', new916.activeAspect === '9:16' && new916.aspects['9:16'].width === 1080 && new916.aspects['9:16'].height === 1920 && !new916.aspects['3:4']);
  assert('项目保存两轮运行记录与版式/输入版本/种子', after.designRuns.length === 2 && after.designRuns.every((r) => r.inputVersion && r.seed && r.accepted.length >= 3 && r.aspectKey));
  // 重启恢复：新实例重新读盘
  const store2 = new PortfolioStore(tmp);
  await store2.init();
  const reloaded = await store2.getProject(project.projectId);
  const reloadedEngine = await store2.getVariant(project.projectId, ids34[0]);
  assert('重启后设计运行、候选稿与筛选理由可恢复', reloaded.designRuns.length === 2 && reloaded.variants.length === after.variants.length && reloaded.designRuns[0].rejected.length === auroraRun.rejected.length);
  assert('重启后工程 design 元数据（版式、输入、种子、检查）完整恢复', reloadedEngine.aspects['3:4'].design?.layoutKey === auroraRun.accepted[0].layoutKey && reloadedEngine.aspects['3:4'].design?.seed === 4101 && reloadedEngine.aspects['3:4'].design?.input?.title === '极北雪岛' && reloadedEngine.aspects['3:4'].design?.checks.length >= 8);
  assert('重启后图层树仍可继续编辑（标题/分组/图片节点齐全）', reloadedEngine.aspects['3:4'].layers.some((n) => n.type === 'group') && reloadedEngine.aspects['3:4'].layers.some((n) => n.type === 'text' && n.role === 'title') && reloadedEngine.aspects['3:4'].layers.some((n) => n.type === 'image'));
  const flatBack = flatFromEngine(reloadedEngine, '3:4');
  assert('扁平状态保留 design 供画布与保存继续传递', flatBack.design?.layoutKey === auroraRun.accepted[0].layoutKey && flatBack.design?.inputVersion === auroraRun.inputVersion);
  const reEngine = engineFromFlatState(flatBack, { projectId: project.projectId, variantId: 'var_roundtrip', name: 'roundtrip', revision: 2, assetRegistry: assetRegistry() });
  assert('design 元数据经 normalizeEngine 往返不丢失', normalizeEngine(reEngine).aspects['3:4'].design?.layoutKey === auroraRun.accepted[0].layoutKey);
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n阶段 04 Node 验收：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('未通过项：');
  for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
  process.exitCode = 1;
}
