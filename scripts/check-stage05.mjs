#!/usr/bin/env node
// 阶段 05 纯 Node 验收：交接包格式、搬移目录重开、回稿校验、三方差异与采纳、蒙版手修、外部素材与艺术字
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PortfolioStore, StoreError, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import {
  HANDOFF_FORMAT,
  HANDOFF_FORMAT_VERSION,
  RETURN_FORMAT,
  RETURN_FORMAT_VERSION,
  buildHandoffPackage,
  buildHandoffReturn,
  normalizePermissions,
  normalizeReturn,
  validateHandoffPackage,
  validateReturn,
  hashString,
} from '../shared/handoff.mjs';
import { applyHandoffDecisions, diffHandoff } from '../shared/handoff-diff.mjs';
import {
  brushMask,
  decodeMask,
  encodeMask,
  fillMaskRect,
  maskAtPoint,
  maskBounds,
  maskCoverage,
  maskFromGrayGrid,
  maskFromRegions,
  normalizeMask,
  orientationOf,
  validateMaskForImage,
} from '../shared/mask.mjs';
import {
  artTextIssues,
  artTextToEditable,
  createImportedNode,
  markArtTextStale,
  replaceAssetKeepTransform,
  restorePreviousAsset,
} from '../shared/imports.mjs';
import { engineFromFlatState, flatFromEngine, normalizeEngine, validateEngine } from '../shared/engine-format.mjs';
import { normalizeLayers } from '../shared/layers.mjs';
import { assetRegistry, presetDefaults, registerBuiltinAssets } from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLES = path.join(ROOT, 'samples', 'stage05', 'returns');
const results = [];

function assert(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: ok ? '' : detail });
  if (!ok) console.error(`✗ ${name}${detail ? `：${detail}` : ''}`);
}

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

/* ── 1. 格式说明与交接包 ─────────────────────────────── */

async function formatDocChecks() {
  const doc = await fs.readFile(path.join(ROOT, 'docs', 'handoff-format.md'), 'utf8');
  assert('格式说明存在并含格式版本', /formatVersion/.test(doc) && /cover-studio\.handoff/.test(doc));
  const required = ['permissions', 'allowedNodeIds', 'allowNewNodes', 'allowNewLayout', 'baseRevision', 'runs', 'assetId', 'artText'];
  assert('格式说明覆盖交接包与回稿关键字段', required.every((key) => doc.includes(key)), required.filter((k) => !doc.includes(k)).join('、'));
  assert('格式说明写明相对路径与搬移要求', /相对/.test(doc) && /搬/.test(doc));
}

/* ── 2. 样例工程与固定回稿 ───────────────────────────── */

// 验收只读仓库：main() 会把 portfolio/ 复制到临时目录，所有写操作落在副本上
let DATA_DIR = path.join(ROOT, 'portfolio');

async function loadSeed() {
  const store = new PortfolioStore(DATA_DIR, { rootDir: ROOT });
  await store.init();
  const projects = await store.listProjects();
  const project = projects.find((item) => item.name === '协作交接 · 极北雪岛');
  if (!project) return null;
  const variants = {};
  for (const variant of project.variants) variants[variant.name] = variant;
  const handoffRecord = (project.handoffs || [])[0];
  const detail = handoffRecord ? await store.getHandoff(project.projectId, handoffRecord.handoffId) : null;
  return { store, project, variants, detail };
}

function baseEngine(seed, layers, masks = []) {
  return engineFromFlatState(
    {
      width: 1200,
      height: 1600,
      layers,
      masks,
      seed: 2026,
      assets: [],
      aiBadges: [],
      avatar: null,
    },
    { projectId: 'prj_test05', variantId: 'var_test05', name: '测试稿', revision: 1, assetRegistry: null }
  );
}

async function packageChecks(seed) {
  const { store, project, variants, detail } = seed;
  assert('样例工程与稿件齐全', !!project && !!variants['A稿 · 交接样张'] && !!variants['B稿 · 同步目标'] && !!variants['C稿 · 蒙版遮挡']);
  assert('A 稿导出过交接记录', !!detail?.record?.handoffId);

  const handoff = detail.handoff;
  assert('交接包格式版本为 1', handoff.format === HANDOFF_FORMAT && handoff.formatVersion === HANDOFF_FORMAT_VERSION);
  assert('交接包记录来源稿与修订号', handoff.source.variantId === variants['A稿 · 交接样张'].variantId && handoff.source.revision >= 1);
  assert('交接包记录画幅', handoff.aspect.key === '3:4' && handoff.aspect.width === 1200 && handoff.aspect.height === 1600);
  assert('交接包记录锁定项', handoff.structure.lockedNodeIds.includes('grp_logo') && handoff.structure.lockedNodeIds.includes('txt_stamp'));
  assert('交接包记录分组', handoff.structure.groups.some((g) => g.nodeId === 'grp_titles' && !g.locked));

  const assetPaths = handoff.assets.map((asset) => asset.path);
  assert('素材路径全部为包内相对路径', assetPaths.every((p) => p.startsWith('assets/') && !p.startsWith('/') && !p.includes('..')));
  const usedAssets = new Set(
    handoff.layers.filter((node) => node.type === 'image').map((node) => `${node.assetId}@${node.version}`)
  );
  const packaged = new Set(handoff.assets.map((asset) => `${asset.assetId}@${asset.version}`));
  assert(
    '只带本稿实际引用的素材（不含三槽遗留素材）',
    [...usedAssets].every((key) => packaged.has(key)) && packaged.size === usedAssets.size,
    `用到 ${usedAssets.size}，打包 ${packaged.size}`
  );
  assert('素材副本已落盘', (await fs.readdir(path.join(store.handoffsDir(project.projectId), detail.record.handoffId, 'assets'))).length === handoff.assets.length);

  const packageDir = path.join(store.handoffsDir(project.projectId), detail.record.handoffId);
  const formatDoc = await fs.readFile(path.join(packageDir, 'FORMAT.md'), 'utf8');
  assert('包内附带格式说明 FORMAT.md', /cover-studio\.handoff/.test(formatDoc));
  const raw = await fs.readFile(path.join(packageDir, 'handoff.json'), 'utf8');
  assert('handoff.json 不含本机绝对路径', !/"(?:sourcePath|\/home\/|\/workspace\/|\/tmp\/)/.test(raw));
  assert('handoff.json 不含打包用 sourcePath 字段', !raw.includes('sourcePath'));

  // 搬移目录后重开
  const movedDir = await fs.mkdtemp(path.join('/tmp', 'cover-handoff-moved-'));
  const moved = path.join(movedDir, 'package');
  await fs.cp(packageDir, moved, { recursive: true });
  const reopened = await store.openExternalPackage(moved);
  assert('搬移到新目录后可重新打开交接包', reopened.handoff.packageId === handoff.packageId);
  assert('搬移后图层与素材清单一致', reopened.handoff.layers.length === handoff.layers.length && reopened.missing.length === 0);
  const media = await store.readPackageMedia(reopened.token, reopened.handoff.assets[0].path);
  assert('搬移目录素材可通过会话令牌读取', media.size > 0 && /^image\//.test(media.mime));
  let traversalBlocked = false;
  try {
    await store.readPackageMedia(reopened.token, '../../etc/passwd');
  } catch (err) {
    traversalBlocked = true;
  }
  assert('交接目录读取拒绝路径穿越', traversalBlocked);
  await fs.rm(movedDir, { recursive: true, force: true });

  // 格式校验
  assert('合法交接包通过校验', validateHandoffPackage(handoff).length === 0);
  const badVersion = { ...handoff, formatVersion: 9 };
  assert('拒绝不支持的交接格式版本', validateHandoffPackage(badVersion).some((m) => /格式版本/.test(m)));
  const absAsset = JSON.parse(JSON.stringify(handoff));
  absAsset.assets[0].path = '/etc/passwd';
  assert('拒绝绝对路径素材', validateHandoffPackage(absAsset).some((m) => /相对路径/.test(m)));
  const outAsset = JSON.parse(JSON.stringify(handoff));
  outAsset.assets[0].path = 'assets/../../x.png';
  assert('拒绝越界素材路径', validateHandoffPackage(outAsset).length > 0);
  const missingMask = JSON.parse(JSON.stringify(handoff));
  missingMask.layers.find((n) => n.type === 'image').maskId = 'msk_ghost';
  missingMask.masks = [];
  assert('拒绝引用包内不存在的蒙版', validateHandoffPackage(missingMask).some((m) => /蒙版/.test(m)));
  assert('权限规范化补全默认字段', normalizePermissions({}).fields.length >= 1 && normalizePermissions({ allowedNodeIds: ['shp_post'] }).allowAllNodes === false);
}

/* ── 3. 蒙版 ─────────────────────────────────────────── */

function maskChecks() {
  const mask = maskFromRegions({
    assetId: 'myriadGlide',
    width: 1588,
    height: 705,
    gridWidth: 96,
    regions: [
      { x: 512, y: 86, w: 588, h: 205 },
      { x: 708, y: 205, w: 142, h: 242 },
    ],
  });
  assert('蒙版按原图像素生成并记录方向', mask.orientation === orientationOf(1588, 705) && mask.orientation === 'landscape');
  assert('蒙版网格游程总和等于网格单元数', mask.runs.reduce((a, b) => a + b, 0) === mask.gridWidth * mask.gridHeight);
  assert('伞翼中心在蒙版内、天空在蒙版外', maskAtPoint(mask, 800, 150) === 1 && maskAtPoint(mask, 60, 40) === 0);
  assert('蒙版覆盖率记录在 0–1 之间', maskCoverage(mask) > 0.05 && maskCoverage(mask) < 0.6);
  const bounds = maskBounds(mask);
  assert('蒙版包围盒覆盖伞翼与狐狸', bounds.x <= 520 && bounds.y <= 90 && bounds.x + bounds.w >= 1090 && bounds.y + bounds.h >= 440);

  const cells = decodeMask(mask);
  const roundTrip = encodeMask(cells);
  assert('游程编解码可逆', JSON.stringify(encodeMask(decodeMask({ ...mask, runs: roundTrip }))) === JSON.stringify(roundTrip));

  // 画笔补选与擦除
  const painted = brushMask(mask, { points: [{ x: 200, y: 600 }], radius: 60, mode: 'add' });
  assert('画笔补选新增覆盖', maskAtPoint(painted, 200, 600) === 1 && maskAtPoint(mask, 200, 600) === 0);
  const erased = brushMask(painted, { points: [{ x: 200, y: 600 }], radius: 60, mode: 'erase' });
  assert('画笔擦除移除覆盖', maskAtPoint(erased, 200, 600) === 0);
  const line = fillMaskRect(mask, { x: 480, y: 120, w: 16, h: 160 }, 'add');
  assert('矩形补选可补回一根伞绳', maskAtPoint(line, 488, 200) === 1 && maskAtPoint(mask, 488, 200) === 0);
  const cleared = fillMaskRect(line, { x: 0, y: 0, w: 1588, h: 120 }, 'erase');
  assert('矩形擦除可去掉多选的天空', maskAtPoint(cleared, 600, 60) === 0 && maskAtPoint(cleared, 800, 150) === 1);

  // 灰度蒙版接收
  const gray = new Array(96 * 43).fill(255);
  for (let y = 2; y < 12; y += 1) for (let x = 4; x < 20; x += 1) gray[y * 96 + x] = 0;
  const fromGray = maskFromGrayGrid({ gray, gridWidth: 96, gridHeight: 43, threshold: 128, meta: { assetId: 'myriadGlide', assetVersion: 1, width: 1588, height: 705 } });
  assert('灰度蒙版按阈值转成二值蒙版', fromGray.coverage > 0 && fromGray.source === 'external');
  const inverted = maskFromGrayGrid({ gray, gridWidth: 96, gridHeight: 43, threshold: 128, invert: true, meta: { assetId: 'myriadGlide', assetVersion: 1, width: 1588, height: 705 } });
  assert('反相选项生效', inverted.coverage > 0.9);

  // 原图核对
  assert('蒙版与原图匹配', validateMaskForImage(mask, { assetId: 'myriadGlide', version: 1, width: 1588, height: 705 }).ok);
  const wrongAsset = validateMaskForImage(mask, { assetId: 'myriadAurora', version: 1, width: 1920, height: 1080 });
  assert('错配原图给出重选提示', !wrongAsset.ok && /myriadAurora/.test(wrongAsset.reason));
  const wrongSize = validateMaskForImage(mask, { assetId: 'myriadGlide', version: 1, width: 1588, height: 900 });
  assert('尺寸不一致给出重选提示', !wrongSize.ok && /不一致/.test(wrongSize.reason));
  const wrongOrientation = validateMaskForImage({ ...mask, orientation: 'portrait' }, { assetId: 'myriadGlide', version: 1, width: 1588, height: 705 });
  assert('方向不一致给出重选提示', !wrongOrientation.ok && /方向/.test(wrongOrientation.reason));

  const normalized = normalizeMask({ ...mask, runs: [5, 4] });
  assert('坏游程被补齐为完整网格', normalized.runs.reduce((a, b) => a + b, 0) === normalized.gridWidth * normalized.gridHeight);
  assert('非本格式的蒙版被拒绝', normalizeMask({ format: 'other', maskId: 'msk_x1' }) === null);
}

/* ── 4. 外部素材与艺术字 ─────────────────────────────── */

function importChecks() {
  const node = createImportedNode({
    assetId: 'ast_sticker05',
    version: 1,
    role: 'sticker',
    name: '贴纸',
    x: 100,
    y: 200,
    w: 160,
    h: 160,
  });
  assert('外部素材插入为图片图层', node.type === 'image' && node.role === 'sticker' && node.transform.w === 160);
  const art = createImportedNode({
    assetId: 'ast_art05',
    version: 1,
    role: 'arttext',
    name: '艺术字',
    x: 10,
    y: 10,
    w: 400,
    h: 120,
    artText: { sourceNodeId: 'txt_title', sourceText: '极北雪岛' },
  });
  assert('艺术字图层保留原文关联', art.artText.sourceNodeId === 'txt_title' && art.artText.sourceText === '极北雪岛');

  const layers = normalizeLayers([
    {
      nodeId: 'img_art',
      type: 'image',
      role: 'arttext',
      name: '艺术字',
      assetId: 'ast_art05',
      version: 1,
      transform: { x: 10, y: 10, w: 400, h: 120, rotate: 6 },
      style: { fit: 'contain' },
      artText: { sourceNodeId: 'txt_title', sourceText: '极北雪岛', stale: false },
    },
    {
      nodeId: 'txt_title',
      type: 'text',
      role: 'title',
      name: '主标题',
      text: '极北雪岛',
      transform: { x: 0, y: 300, w: 500, h: 120, rotate: 0 },
      style: { size: 120 },
    },
  ]);

  const replaced = replaceAssetKeepTransform(layers, 'img_art', { assetId: 'ast_art05b', version: 1 });
  const target = replaced.find((item) => item.nodeId === 'img_art');
  assert('替换素材保留变换与层级', target.transform.rotate === 6 && target.transform.w === 400 && target.parentId === null);
  assert('替换前的素材版本被记录', target.assetHistory.length === 1 && target.assetHistory[0].assetId === 'ast_art05');
  const restored = restorePreviousAsset(replaced, 'img_art').find((item) => item.nodeId === 'img_art');
  assert('可回到上一个素材版本', restored.assetId === 'ast_art05' && restored.assetHistory.length === 0);

  const stale = markArtTextStale(
    layers.map((item) => (item.nodeId === 'txt_title' ? { ...item, text: '极北雪岛滑翔记' } : item)),
    ['txt_title']
  );
  assert('改文案后艺术字标记需更新', stale.touched === 1 && artTextIssues(stale.layers).length === 1);
  assert('文案与原文一致时不标记', markArtTextStale(layers, []).touched === 0);

  const converted = artTextToEditable(layers, 'img_art');
  const textNode = converted.layers.find((item) => item.nodeId === 'img_art');
  assert('艺术字可临时转可编辑文字', textNode.type === 'text' && textNode.text === '极北雪岛');
  assert('转换后位置尺寸不变', textNode.transform.x === 10 && textNode.transform.w === 400 && textNode.transform.rotate === 6);
}

/* ── 5. 工程格式携带蒙版 ─────────────────────────────── */

function engineChecks() {
  const mask = maskFromRegions({ assetId: 'myriadGlide', width: 1588, height: 705, gridWidth: 96, regions: [{ x: 512, y: 86, w: 588, h: 205 }] });
  const layers = normalizeLayers([
    {
      nodeId: 'img_bg',
      type: 'image',
      role: 'background',
      name: '原图',
      assetId: 'myriadGlide',
      version: 1,
      transform: { x: 0, y: 0, w: 1200, h: 533, rotate: 0 },
      style: { fit: 'cover' },
    },
    {
      nodeId: 'img_mask',
      type: 'image',
      role: 'mask',
      name: '蒙版前景',
      assetId: 'myriadGlide',
      version: 1,
      maskId: mask.maskId,
      transform: { x: 0, y: 0, w: 1200, h: 533, rotate: 0 },
      style: { fit: 'cover' },
    },
  ]);
  const registry = assetRegistry();
  const flat = presetDefaults('myriadArctic');
  const engine = engineFromFlatState(
    {
      ...flat,
      width: 1200,
      height: 1600,
      layers,
      masks: [mask],
      seed: 1,
      aiBadges: [],
      avatar: null,
    },
    { projectId: 'prj_test05', variantId: 'var_test05', name: '蒙版稿', revision: 1, assetRegistry: registry }
  );
  assert('工程 JSON 保存蒙版注册表', engine.masks.length === 1 && engine.masks[0].maskId === mask.maskId);
  assert('图层 maskId 落盘', engine.aspects['3:4'].layers.find((n) => n.nodeId === 'img_mask').maskId === mask.maskId);
  assert('含蒙版的工程通过校验', validateEngine(engine).length === 0);

  const reloaded = flatFromEngine(engine);
  assert('重新载入扁平状态时带回蒙版', reloaded.masks.length === 1 && reloaded.masks[0].maskId === mask.maskId);

  const broken = JSON.parse(JSON.stringify(engine));
  broken.masks = [];
  assert('蒙版丢失时校验报错', validateEngine(broken).some((m) => /蒙版/.test(m)));

  const ghost = JSON.parse(JSON.stringify(engine));
  ghost.masks[0].assetId = 'myriadGhost';
  ghost.masks[0].assetVersion = 3;
  assert('蒙版关联的原图必须存在', validateEngine(ghost).some((m) => /原图素材/.test(m)));
}

/* ── 6. 三方差异与采纳 ───────────────────────────────── */

async function diffChecks(seed) {
  const { store, project, variants, detail } = seed;
  const handoff = detail.handoff;
  const engineA = await store.getVariant(project.projectId, variants['A稿 · 交接样张'].variantId);
  const localLayers = normalizeLayers(engineA.aspects['3:4'].layers);
  const localBase = { layers: localLayers, masks: engineA.masks || [], revision: engineA.revision };

  const load = async (name) => readJson(path.join(SAMPLES, name));

  // r01：只换邮戳
  const r01 = await load('r01-postmark-only.json');
  const d01 = diffHandoff({ handoff, local: localBase, returned: r01 });
  assert('r01 差异可计算', d01.ok && d01.items.some((item) => item.nodeId === 'shp_post' && item.status === 'applicable'));
  const a01 = applyHandoffDecisions({ handoff, local: localBase, returned: r01, diff: d01 });
  const post01 = a01.layers.find((n) => n.nodeId === 'shp_post');
  const title01 = a01.layers.find((n) => n.nodeId === 'txt_title');
  assert('r01 只采纳邮戳文案', post01.text === '雪山·邮戳 2026.12');
  assert('r01 标题与裁切不变', title01.text === '极北雪岛' && title01.transform.x === localLayers.find((n) => n.nodeId === 'txt_title').transform.x);
  assert('r01 未授权外的图层不变', JSON.stringify(a01.layers.filter((n) => n.nodeId === 'img_bg')) === JSON.stringify(localLayers.filter((n) => n.nodeId === 'img_bg')));

  // r02：动锁定标志
  const r02 = await load('r02-locked-logo.json');
  const d02 = diffHandoff({ handoff, local: localBase, returned: r02 });
  const logoStatuses = d02.items.filter((item) => ['grp_logo', 'img_logo'].includes(item.nodeId)).map((item) => item.status);
  assert('r02 锁定标志的改动被拦下', logoStatuses.length === 2 && logoStatuses.every((s) => s === 'locked' || s === 'indirect-lock'));
  assert('r02 原因里指明锁定对象', d02.items.some((item) => /锁定/.test(item.reason)));
  const a02 = applyHandoffDecisions({ handoff, local: localBase, returned: r02, diff: d02 });
  const group02 = a02.layers.find((n) => n.nodeId === 'grp_logo');
  const logo02 = a02.layers.find((n) => n.nodeId === 'img_logo');
  assert('r02 锁定项保持原位与旧素材', group02.transform.x === 96 && logo02.assetId === 'logo_trae' && logo02.locked === true);
  assert('r02 没有任何改动被采纳', a02.applied.length === 0);

  // r03：双方都改邮戳 → 冲突
  const localChanged = normalizeLayers(
    localBase.layers.map((node) => (node.nodeId === 'shp_post' ? { ...node, text: '本地版·雪山邮戳' } : node))
  );
  const local03 = { ...localBase, layers: localChanged, revision: 3 };
  const r03 = await load('r03-postmark-conflict.json');
  const d03 = diffHandoff({ handoff, local: local03, returned: r03 });
  const conflict = d03.items.find((item) => item.nodeId === 'shp_post');
  assert('r03 识别为冲突并给出两个版本', conflict.status === 'conflict' && conflict.conflicts.length === 1);
  assert('r03 冲突里带回稿与本地两个值', conflict.conflicts[0].local.includes('本地版') && conflict.conflicts[0].returned.includes('助手版'));
  const keepLocal = applyHandoffDecisions({ handoff, local: local03, returned: r03, diff: d03 });
  assert('r03 未选择时本地稿不变', keepLocal.layers.find((n) => n.nodeId === 'shp_post').text === '本地版·雪山邮戳');
  const useReturned = applyHandoffDecisions({
    handoff,
    local: local03,
    returned: r03,
    diff: d03,
    decisions: { [conflict.key]: 'returned' },
  });
  assert('r03 选择回稿后采用助手版本', useReturned.layers.find((n) => n.nodeId === 'shp_post').text === '助手版·雪山邮戳');

  // r04：标题组
  const r04 = await load('r04-title-group.json');
  const d04 = diffHandoff({ handoff, local: localBase, returned: r04 });
  const title04 = d04.items.find((item) => item.nodeId === 'txt_title');
  const stamp04 = d04.items.find((item) => item.nodeId === 'txt_stamp');
  assert('r04 组内未锁定标题可采纳', title04.status === 'applicable');
  assert('r04 组内锁定年份标跳过', stamp04.status === 'locked');
  const a04 = applyHandoffDecisions({ handoff, local: localBase, returned: r04, diff: d04 });
  assert('r04 只改标题，锁定项与组外保持原样', a04.layers.find((n) => n.nodeId === 'txt_title').text === '极北雪岛滑翔记' &&
    a04.layers.find((n) => n.nodeId === 'txt_stamp').text === '2026' &&
    a04.layers.find((n) => n.nodeId === 'shp_post').text === '雪山·邮戳');

  // 父组变换会带动锁定子项
  const parentMove = buildHandoffReturn({
    handoff,
    changes: [{ nodeId: 'grp_titles', fields: { transform: { x: 200, y: 1100, w: 780, h: 260, rotate: 0 } } }],
  });
  const dParent = diffHandoff({ handoff, local: localBase, returned: parentMove });
  assert('父组变换带动锁定子项时整项跳过', dParent.items.find((item) => item.nodeId === 'grp_titles').status === 'indirect-lock');

  // r05：另排一稿
  const r05 = await load('r05-new-layout.json');
  const d05 = diffHandoff({ handoff, local: localBase, returned: r05 });
  const layoutItem = d05.items.find((item) => item.kind === 'layout');
  assert('r05 识别为独立候选稿', layoutItem.status === 'new-layout');
  const a05 = applyHandoffDecisions({ handoff, local: localBase, returned: r05, diff: d05 });
  assert('r05 生成新排版图层且不动当前稿', a05.newLayout?.layers.length === 3 && a05.layers.length === localBase.layers.length);
  assert('r05 新排版保留来源图层 ID', a05.newLayout.layers.some((node) => node.nodeId === 'txt_layout_title'));

  // r06：缺素材
  const r06 = await load('r06-missing-asset.json');
  const d06 = diffHandoff({ handoff, local: localBase, returned: r06 });
  assert('r06 缺少素材文件被跳过', d06.items.find((item) => item.nodeId === 'img_art').status === 'missing-asset');
  assert('r06 采纳后不写坏图层', applyHandoffDecisions({ handoff, local: localBase, returned: r06, diff: d06 }).layers.find((n) => n.nodeId === 'img_art').assetId === 'ast_art05');

  // r07 / r08：错误回稿
  const r07 = await load('r07-out-of-scope-path.json');
  const d07 = diffHandoff({ handoff, local: localBase, returned: r07 });
  assert('r07 范围外路径被拒绝并说明', !d07.ok && d07.errors.some((msg) => /相对路径/.test(msg)));
  const r08 = await load('r08-bad-version.json');
  const d08 = diffHandoff({ handoff, local: localBase, returned: r08 });
  assert('r08 不支持的格式版本被拒绝', !d08.ok && d08.errors.some((msg) => /格式版本/.test(msg)));
  assert('错误回稿不会产出图层改动', applyHandoffDecisions({ handoff, local: localBase, returned: r08, diff: d08 }).layers.length === localBase.layers.length);

  // r09：艺术字替换（带素材索引）
  const r09 = await load('r09-arttext-replace.json');
  const assetIndex = new Map([['ast_art05b@1', { assetId: 'ast_art05b', version: 1, kind: 'upload' }]]);
  const d09 = diffHandoff({ handoff, local: localBase, returned: r09 });
  assert('r09 替换艺术字素材可采纳', d09.items.find((item) => item.nodeId === 'img_art').status === 'applicable');
  const a09 = applyHandoffDecisions({ handoff, local: localBase, returned: r09, diff: d09, assetIndex });
  const art09 = a09.layers.find((n) => n.nodeId === 'img_art');
  assert('r09 只替换艺术字素材并保留旧版本', art09.assetId === 'ast_art05b' && art09.assetHistory.length === 1);
  assert('r09 其他装饰位置不变', JSON.stringify(a09.layers.find((n) => n.nodeId === 'img_sticker').transform) === JSON.stringify(localLayers.find((n) => n.nodeId === 'img_sticker').transform));

  // 窄授权：只允许改邮戳
  const narrow = { ...handoff, permissions: normalizePermissions({ fields: ['text'], allowedNodeIds: ['shp_post'] }) };
  const dNarrow = diffHandoff({ handoff: narrow, local: localBase, returned: r04 });
  assert('超出授权清单的改动被跳过', dNarrow.items.find((item) => item.nodeId === 'txt_title').status === 'out-of-scope');
  assert('未授权的字段类别被跳过', dNarrow.items.every((item) => item.nodeId !== 'txt_title' || /未授权|授权/.test(item.reason)));

  // 存档与采纳记录、重启恢复
  const saved = await store.addHandoffReturn(project.projectId, detail.record.handoffId, { returned: r01, sourceName: 'r01-postmark-only.json' });
  assert('回稿存档成功', !!saved.record.returnId && saved.record.changes === 1);
  const adoption = await store.addHandoffAdoption(project.projectId, detail.record.handoffId, {
    returnId: saved.record.returnId,
    variantId: variants['A稿 · 交接样张'].variantId,
    revision: engineA.revision,
    accepted: a01.applied,
    skipped: a01.skipped,
  });
  assert('采纳记录落盘', !!adoption.adoptionId && adoption.accepted.length === 1);
  const restart = new PortfolioStore(DATA_DIR, { rootDir: ROOT });
  await restart.init();
  const afterRestart = await restart.getHandoff(project.projectId, detail.record.handoffId);
  assert('重启后交接记录与回稿仍在', afterRestart.record.handoffId === detail.record.handoffId && afterRestart.returns.length >= 1);
  assert('重启后采纳记录仍在', afterRestart.adoptions.length >= 1 && afterRestart.adoptions[0].accepted.length === 1);

  // 服务端拒绝坏回稿
  let rejected = false;
  try {
    await store.addHandoffReturn(project.projectId, detail.record.handoffId, { returned: r08 });
  } catch (err) {
    rejected = err instanceof StoreError && err.status === 422;
  }
  assert('服务端拒绝不支持的格式版本', rejected);

  // 校验函数本身
  const normalizedReturn = normalizeReturn({ ...r01, formatVersion: '1' });
  assert('回稿规范化保留基础修订号', normalizedReturn.baseRevision === 1 && normalizedReturn.changes.length === 1);
  assert('回稿格式回归校验通过', validateReturn(r01, handoff).errors.length === 0);
  assert('交接包校验签名稳定', hashString('abc') === hashString('abc') && hashString('abc') !== hashString('abd'));
  assert('回稿格式常量导出', RETURN_FORMAT === 'cover-studio.handoff.return' && RETURN_FORMAT_VERSION === 1);
}

async function main() {
  await formatDocChecks();
  // 内置素材尺寸写入注册表，保证工程校验能解析素材引用
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  registerBuiltinAssets(dims);
  maskChecks();
  importChecks();
  engineChecks();
  DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-studio-check05-'));
  await fs.cp(path.join(ROOT, 'portfolio'), DATA_DIR, { recursive: true });
  try {
    const seed = await loadSeed();
    assert('样例项目存在（先运行 npm run seed:stage05）', !!seed);
    if (seed) {
      await packageChecks(seed);
      await diffChecks(seed);
    }
  } finally {
    await fs.rm(DATA_DIR, { recursive: true, force: true }).catch(() => {});
  }
  const failed = results.filter((item) => !item.ok);
  console.log(`\n阶段 05 Node 验收：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    failed.forEach((item) => console.error(` - ${item.name}：${item.detail}`));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
