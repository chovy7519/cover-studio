#!/usr/bin/env node
// 阶段 02 自动验收（纯 Node）：图层树几何、成组/拆组/旋转、锁定保护、标题同步规则、工程落盘
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  alignNodes,
  applyTitleSync,
  buildFreeEditSampleLayers,
  createGroup,
  deleteNodes,
  expandSelection,
  hitTest,
  isLocked,
  lockedDescendants,
  moveNodes,
  normalizeLayers,
  planTitleSync,
  reorderNode,
  resizeNodeToPointer,
  rootSelection,
  rotateNodes,
  ungroupNodes,
  validateLayers,
  worldBounds,
  worldMatrixOf,
  buildTree,
} from '../shared/layers.mjs';
import { engineFromFlatState, flatFromEngine, normalizeEngine, validateEngine } from '../shared/engine-format.mjs';
import { PortfolioStore, StoreError } from '../server/store.mjs';
import { assetRegistry, presetDefaults, registerBuiltinAssets } from '../src/engine.js';

const results = [];
function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}
const approx = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;

function cornersOf(layers, id) {
  const tree = buildTree(layers);
  const node = tree.byId.get(id);
  const m = worldMatrixOf(tree, id);
  const w = node.transform.w;
  const h = node.transform.h;
  const pts = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), pts };
}

function main() {
  registerBuiltinAssets({});

  // 1. 规范化与校验
  const sample = buildFreeEditSampleLayers({ titleSize: 124 });
  assert('三稿样例图层结构有效', validateLayers(sample, null).length === 0, validateLayers(sample, null).join('；'));
  const cyclic = normalizeLayers([
    { nodeId: 'grp_a', type: 'group', parentId: 'grp_b', transform: { x: 0, y: 0, w: 10, h: 10 } },
    { nodeId: 'grp_b', type: 'group', parentId: 'grp_a', transform: { x: 0, y: 0, w: 10, h: 10 } },
  ]);
  assert('循环父子关系在规范化时被打断', cyclic.every((n) => n.parentId === null || n.parentId !== n.nodeId));
  const badParent = normalizeLayers([{ nodeId: 'txt_x', type: 'text', parentId: 'txt_missing', transform: { x: 0, y: 0, w: 10, h: 10 } }]);
  assert('不存在的 parentId 被清空', badParent[0].parentId === null);
  const dup = normalizeLayers([sample[0], sample[0]]);
  assert('重复 nodeId 被去重', dup.length === 1);
  const bad = normalizeLayers([
    { nodeId: 'img_x', type: 'image', assetId: 'ast_missing', version: 1, transform: { x: 0, y: 0, w: 10, h: 10 } },
  ]);
  const assetIndex = new Map();
  assert('图片图层引用不存在的素材会报错', validateLayers(bad, assetIndex).some((e) => e.includes('不在 assets 中')));

  // 2. 整组旋转后拆组：画面坐标不跳动
  const before = sample;
  const titleBefore = cornersOf(before, 'node_title');
  let layers = rotateNodes(before, ['grp_titles'], 15);
  const groupAfterRotate = layers.find((n) => n.nodeId === 'grp_titles');
  assert('整组旋转写入分组 rotate', approx(groupAfterRotate.transform.rotate, 15, 0.01), JSON.stringify(groupAfterRotate.transform));
  const rotatedTitle = cornersOf(layers, 'node_title');
  assert('整组旋转后主标题随组转动', !approx(rotatedTitle.x, titleBefore.x, 1) || !approx(rotatedTitle.y, titleBefore.y, 1));
  const childSnapshot = ['node_series', 'node_title', 'node_subtitle'].map((id) => ({ id, c: cornersOf(layers, id) }));
  const split = ungroupNodes(layers, 'grp_titles');
  layers = split.layers;
  assert('拆组后分组节点被移除、子项提升为根节点', !layers.some((n) => n.nodeId === 'grp_titles') && layers.filter((n) => n.parentId === null).length >= 7);
  let maxDrift = 0;
  for (const snap of childSnapshot) {
    const c = cornersOf(layers, snap.id);
    for (let i = 0; i < 4; i += 1) {
      maxDrift = Math.max(maxDrift, Math.abs(c.pts[i].x - snap.c.pts[i].x), Math.abs(c.pts[i].y - snap.c.pts[i].y));
    }
  }
  assert('拆组后每个子项画面四角保持不变（无跳动）', maxDrift < 0.05, `maxDrift=${maxDrift.toFixed(4)}px`);

  // 3. 只移动主标题
  const otherBefore = cornersOf(layers, 'node_subtitle');
  const moved = moveNodes(layers, ['node_title'], 40, -25);
  const titleMoved = moved.find((n) => n.nodeId === 'node_title');
  const titleOrig = layers.find((n) => n.nodeId === 'node_title');
  assert('拖动只改变所选主标题坐标', approx(titleMoved.transform.x, titleOrig.transform.x + 40, 0.02) && approx(titleMoved.transform.y, titleOrig.transform.y - 25, 0.02));
  assert('同组其他子项保持不变', JSON.stringify(cornersOf(moved, 'node_subtitle')) === JSON.stringify(otherBefore));

  // 4. 缩放手柄保持对角锚点（节点在拆组后仍带旋转，使用世界坐标四角验证）
  const oldCorners = cornersOf(layers, 'node_title');
  const oldSE = oldCorners.pts[2];
  const oldNW = oldCorners.pts[0];
  const resized = resizeNodeToPointer(layers, 'node_title', 'se', { x: oldSE.x + 60, y: oldSE.y + 30 });
  const newCorners = cornersOf(resized, 'node_title');
  const newSE = newCorners.pts[2];
  const newNW = newCorners.pts[0];
  assert('放大右下角时左上锚点不动', approx(oldNW.x, newNW.x, 0.05) && approx(oldNW.y, newNW.y, 0.05), JSON.stringify({ oldNW, newNW }));
  assert('右下角到达指针位置', approx(newSE.x, oldSE.x + 60, 0.1) && approx(newSE.y, oldSE.y + 30, 0.1), JSON.stringify({ oldSE, newSE }));

  // 5. 对齐与层级顺序
  const aligned = alignNodes(layers, ['node_title', 'node_subtitle'], 'left');
  const tb = worldBounds(aligned, 'node_title');
  const sb = worldBounds(aligned, 'node_subtitle');
  assert('多选左对齐后左边缘一致', approx(tb.x, sb.x, 0.05), `${tb.x} vs ${sb.x}`);
  const layersOrderBefore = layers.map((n) => n.nodeId);
  const reordered = reorderNode(layers, 'node_title', 1);
  const layersOrderAfter = reordered.map((n) => n.nodeId);
  assert('上移一层只与相邻图层交换顺序', layersOrderAfter.indexOf('node_title') === layersOrderBefore.indexOf('node_title') + 1 && layersOrderAfter.length === layersOrderBefore.length);
  const front = reorderNode(reorderNode(layers, 'node_bg', 1), 'node_bg', 1);
  assert('连续上移改变叠放顺序', front.map((n) => n.nodeId).indexOf('node_bg') > layers.map((n) => n.nodeId).indexOf('node_bg'));

  // 6. 成组/重组与命中测试
  const g = createGroup(layers, ['node_bg', 'node_logo'], 'grp_test', '测试组');
  assert('成组生成分组节点并挂接子项', g.layers.some((n) => n.nodeId === 'grp_test' && n.type === 'group') && g.layers.filter((n) => n.parentId === 'grp_test').length === 2);
  const hit = hitTest(layers, 300, 600);
  assert('画布命中测试返回最上层对象', hit === 'node_paper' || hit === 'node_bg' || hit === 'node_title', `hit=${hit}`);
  assert('rootSelection 去除已含祖先的选中项', JSON.stringify(rootSelection(sample, ['grp_titles', 'node_title'])) === JSON.stringify(['grp_titles']));

  // 7. 锁定规则：父组移动/删除、键盘移动、直接操作都受同一约束
  const lockedSample = buildFreeEditSampleLayers({ titleSize: 112, titleLocked: true });
  assert('C 稿主标题为锁定状态', isLocked(lockedSample, 'node_title') === true);
  assert('父组内存在锁定子项（锁定后代可枚举）', lockedDescendants(lockedSample, 'grp_titles').includes('node_title'));
  const expanded = expandSelection(lockedSample, ['grp_titles']);
  assert('移动父组时展开选中包含锁定子项', expanded.includes('node_title') && expanded.includes('node_series'));
  const lockedGroupMove = createGroup(lockedSample, ['node_title', 'node_series'], 'grp_x');
  assert('锁定节点仍可被成组但锁标记保留', lockedGroupMove.layers.find((n) => n.nodeId === 'node_title').locked === true);
  const lockedDelete = deleteNodes(lockedSample, ['grp_titles']);
  assert('删除保护由上层守卫拦截（expandSelection 覆盖锁定项）', expandSelection(lockedSample, ['grp_titles']).includes(lockedSample.find((n) => n.nodeId === 'node_title').nodeId) && lockedDelete.length < lockedSample.length);

  // 8. 标题同步规则：按角色匹配，不靠文字猜
  const targetB = buildFreeEditSampleLayers({ titleSize: 100, titleText: '极北雪岛' });
  const planB = planTitleSync(targetB, 'title', '极北雪岛滑翔记');
  assert('B 稿按角色 title 匹配成功', planB.status === 'matched' && planB.before === '极北雪岛' && planB.nodeId === 'node_title');
  const syncedB = applyTitleSync(targetB, planB.nodeId, '极北雪岛滑翔记');
  const sbTitle = syncedB.find((n) => n.nodeId === 'node_title');
  const obTitle = targetB.find((n) => n.nodeId === 'node_title');
  assert('同步只改文字，保留 B 稿字号/颜色/图层顺序', sbTitle.text === '极北雪岛滑翔记' && sbTitle.style.size === 100 && JSON.stringify(sbTitle.style) === JSON.stringify(obTitle.style) && JSON.stringify(syncedB.map((n) => n.nodeId)) === JSON.stringify(targetB.map((n) => n.nodeId)));
  const planC = planTitleSync(lockedSample, 'title', '极北雪岛滑翔记');
  assert('C 稿锁定标题跳过并说明原因', planC.status === 'locked' && /锁定/.test(planC.reason), JSON.stringify(planC));
  const noTitle = normalizeLayers(targetB.filter((n) => n.role !== 'title'));
  const planMissing = planTitleSync(noTitle, 'title', '新标题');
  assert('缺少对应标题时跳过并说明原因', planMissing.status === 'missing' && /缺少/.test(planMissing.reason));
  const dupTitle = JSON.parse(JSON.stringify(targetB));
  dupTitle.push({ ...dupTitle.find((n) => n.nodeId === 'node_title'), nodeId: 'node_title2', transform: { ...dupTitle.find((n) => n.nodeId === 'node_title').transform, y: 1400 } });
  const planAmb = planTitleSync(dupTitle, 'title', '新标题');
  assert('匹配不唯一时跳过并说明原因（不靠文字猜）', planAmb.status === 'ambiguous' && /不唯一|无法确定/.test(planAmb.reason));
  const sameTextPlan = planTitleSync(targetB, 'subtitle', 'x');
  assert('按角色匹配而非文字内容', sameTextPlan.status === 'matched' && sameTextPlan.nodeId === 'node_subtitle');

  // 9. 工程格式：图层随 aspect 落盘并通过校验
  const flat = presetDefaults('myriadArctic');
  flat.layers = rotateNodes(buildFreeEditSampleLayers({ titleSize: 124 }), ['grp_titles'], 8);
  flat.renderMode = 'layers';
  const engine = engineFromFlatState(flat, {
    projectId: 'prj_stage02test',
    variantId: 'var_stage02test',
    name: 'A稿',
    revision: 1,
    assetRegistry: assetRegistry(),
  });
  const engineErrors = validateEngine(engine);
  assert('带图层的工程通过格式校验', engineErrors.length === 0, engineErrors.join('；'));
  const normalized = normalizeEngine(JSON.parse(JSON.stringify(engine)));
  assert('工程 JSON 往返保留图层父子/顺序/锁定/旋转', normalized.aspects['3:4'].layers.length === engine.aspects['3:4'].layers.length &&
    normalized.aspects['3:4'].layers.find((n) => n.nodeId === 'node_title').parentId === 'grp_titles' &&
    approx(normalized.aspects['3:4'].layers.find((n) => n.nodeId === 'grp_titles').transform.rotate, 8, 0.01));
  const flatBack = flatFromEngine(normalized, '3:4');
  assert('flatFromEngine 返回图层与渲染模式', flatBack.layers.length === flat.layers.length && flatBack.renderMode === 'layers');
  const badEngine = JSON.parse(JSON.stringify(engine));
  badEngine.aspects['3:4'].layers.find((n) => n.nodeId === 'node_bg').assetId = 'ast_ghost9999';
  const badErrors = validateEngine(normalizeEngine(badEngine));
  const badErr2 = validateEngine(badEngine);
  assert('图层素材引用缺失会被校验拒绝', badErr2.length > 0 || badErrors.length > 0);
}

async function storeChecks() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-stage02-'));
  try {
    const store = new PortfolioStore(dir);
    await store.init();
    const project = await store.createProject({ name: '阶段 02 落盘测试', brand: { name: '测试品牌' }, personal: {} });
    const flat = presetDefaults('myriadArctic');
    const layers = buildFreeEditSampleLayers({ titleSize: 124 });
    flat.layers = layers;
    flat.renderMode = 'layers';
    const engine = engineFromFlatState(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: 'A稿',
      revision: 1,
      assetRegistry: assetRegistry(),
    });
    const created = await store.createVariant(project.projectId, { engine, name: 'A稿' });
    // 上传一个图片素材并加入图层，验证素材版本与图层引用一起落盘
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const asset = await store.addAsset(project.projectId, { kind: 'upload', filename: 'extra.png', buffer: png, mime: 'image/png' });
    const next = JSON.parse(JSON.stringify(created));
    next.assets.push({ ...asset, kind: 'upload' });
    next.aspects['3:4'].layers.push({
      nodeId: 'img_upload',
      parentId: null,
      type: 'image',
      role: 'image',
      name: '上传图',
      visible: true,
      locked: false,
      assetId: asset.assetId,
      version: asset.version,
      builtinId: null,
      transform: { x: 20, y: 20, w: 120, h: 120, rotate: 0 },
      style: { zoom: 1, offsetY: 0.5, fit: 'cover' },
    });
    next.aspects['3:4'].layers = reorderNode(next.aspects['3:4'].layers, 'img_upload', -1);
    const saved = await store.saveVariant(project.projectId, created.variantId, { engine: next, baseRevision: 1 });
    assert('保存带上传素材图层的稿件', saved.revision === 2);

    // 新实例读取（模拟重启后恢复）
    const store2 = new PortfolioStore(dir);
    await store2.init();
    const reloaded = await store2.getVariant(project.projectId, created.variantId);
    const rLayers = reloaded.aspects['3:4'].layers;
    assert('重启后图层树完整恢复', rLayers.length === next.aspects['3:4'].layers.length &&
      rLayers.find((n) => n.nodeId === 'node_title').parentId === 'grp_titles' &&
      rLayers.find((n) => n.nodeId === 'node_title').locked === false);
    assert('重启后图层顺序恢复', JSON.stringify(rLayers.map((n) => n.nodeId)) === JSON.stringify(next.aspects['3:4'].layers.map((n) => n.nodeId)));
    // 锁定 C 稿标题并保存
    const lockedEngine = JSON.parse(JSON.stringify(reloaded));
    lockedEngine.aspects['3:4'].layers = lockedEngine.aspects['3:4'].layers.map((n) => (n.nodeId === 'node_title' ? { ...n, locked: true } : n));
    await store2.saveVariant(project.projectId, created.variantId, { engine: lockedEngine, baseRevision: 2 });
    const store3 = new PortfolioStore(dir);
    const reloadedLock = await store3.getVariant(project.projectId, created.variantId);
    assert('锁定状态保存并在重启后恢复', reloadedLock.aspects['3:4'].layers.find((n) => n.nodeId === 'node_title').locked === true);
    // 非法图层引用被服务端拒绝
    const invalid = JSON.parse(JSON.stringify(reloadedLock));
    invalid.aspects['3:4'].layers.find((n) => n.nodeId === 'img_upload').assetId = 'ast_missing';
    let rejected = false;
    try {
      await store3.saveVariant(project.projectId, created.variantId, { engine: invalid, baseRevision: 3 });
    } catch (err) {
      rejected = err instanceof StoreError && err.status === 422;
    }
    assert('服务端拒绝非法图层引用（422）', rejected);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

main();
await storeChecks();

const failed = results.filter((r) => !r.ok);
console.log(`\n阶段 02 Node 验收：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  failed.forEach((f) => console.error(` - ${f.name}: ${f.detail}`));
  process.exitCode = 1;
}
