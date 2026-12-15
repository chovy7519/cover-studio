#!/usr/bin/env node
// 阶段 03 自动验收（纯 Node）：字体目录与缺字体解析、排印/字效参数规范化、
// 关联底板联动与锁定保护、溢出标记、工程字段落盘与重启恢复。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  applyPlateOverflowFlags,
  normalizeLayers,
  plateOverflowInfo,
  plateRectForText,
  syncLinkedPlates,
  validateLayers,
} from '../shared/layers.mjs';
import {
  FONT_CATALOG,
  FONT_KEYS,
  effectiveFxSeed,
  hashSeed32,
  normalizeTextFx,
  normalizeTextMeasure,
  normalizeTypographyFields,
  resolveFont,
} from '../shared/typography.mjs';
import { normalizeEngine, validateEngine, engineFromFlatState } from '../shared/engine-format.mjs';
import { PortfolioStore, StoreError } from '../server/store.mjs';
import { registerBuiltinAssets, presetDefaults, assetRegistry } from '../src/engine.js';

const results = [];
function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}
const approx = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;

function textNode(overrides = {}) {
  const { style, transform, ...rest } = overrides;
  return {
    nodeId: 'txt_title',
    parentId: null,
    type: 'text',
    role: 'title',
    name: '主标题',
    visible: true,
    locked: false,
    text: '极北雪岛',
    ...rest,
    transform: { x: 100, y: 100, w: 200, h: 80, rotate: 0, ...(transform || {}) },
    style: { size: 100, plateId: 'shp_plate', platePadX: 30, platePadY: 20, ...(style || {}) },
  };
}

function plateNode(overrides = {}) {
  const { style, transform, ...rest } = overrides;
  return {
    nodeId: 'shp_plate',
    parentId: null,
    type: 'shape',
    role: 'paper',
    name: '底板',
    visible: true,
    locked: false,
    text: '',
    ...rest,
    transform: { x: 0, y: 0, w: 10, h: 10, rotate: 0, ...(transform || {}) },
    style: { kind: 'paper', fill: '#111827', ...(style || {}) },
  };
}

function checks() {
  registerBuiltinAssets({});

  // 1. 字体目录与缺字体解析
  assert('字体目录包含中英混排常用字体与缺字体样例', FONT_KEYS.includes('display') && FONT_KEYS.includes('serif') && FONT_KEYS.includes('mono') && FONT_KEYS.includes('compact') && FONT_KEYS.includes('ruizi'));
  const ruiziNode = resolveFont('ruizi');
  assert('Node 环境下缺失的锐字真言体被标记为 missing', ruiziNode.missing === true && ruiziNode.key === 'ruizi', JSON.stringify(ruiziNode));
  assert('缺字体时明确给出替代字体（展示黑体）', ruiziNode.fallbackKey === 'display' && ruiziNode.fallbackLabel.includes('展示黑体'), JSON.stringify(ruiziNode));
  const installed = resolveFont('ruizi', new Set());
  assert('字体可用时不做替代', installed.missing === false && installed.family === FONT_CATALOG.ruizi.stack);
  assert('普通字体不会被误判为缺失', resolveFont('display').missing === false && resolveFont('serif').missing === false);
  assert('未知字体键回退到 display', resolveFont('unknown-font').key === 'display');
  assert('严格字体标记正确', resolveFont('ruizi').requiredFamily === 'RuiZiZhenYan' && FONT_CATALOG.display.strict === false);

  // 2. 排印与字效参数规范化
  const defaults = normalizeTypographyFields({});
  assert('排印默认值完整', defaults.scaleX === 1 && defaults.scaleY === 1 && defaults.skew === 0 && defaults.vertical === false && defaults.stagger === 0 && defaults.maxWidth === 0 && defaults.platePadX === 32 && defaults.platePadY === 24 && defaults.fxSeed === null);
  const clamped = normalizeTypographyFields({
    font: 'mono',
    scaleX: 9,
    scaleY: 0.1,
    skew: -80,
    vertical: true,
    stagger: 999,
    maxWidth: -5,
    fxSeed: 12.6,
    plateId: 'bad id!',
  });
  assert('排印字段范围收敛', clamped.scaleX === 2.5 && clamped.scaleY === 0.5 && clamped.skew === -30 && clamped.stagger === 200 && clamped.maxWidth === 0 && clamped.fxSeed === 13 && clamped.vertical === true);
  assert('非法 plateId 被清空', clamped.plateId === null);
  const fxDefaults = normalizeTextFx(null);
  assert('六种字效默认关闭但参数完整', ['gradient', 'halftone', 'scan', 'ink', 'knockout', 'stroke'].every((k) => fxDefaults[k] && fxDefaults[k].on === false));
  assert(
    '字效默认值开箱可见（网点颗粒/镂空细带/深墨描边）',
    fxDefaults.halftone.size >= 10 &&
      fxDefaults.knockout.size >= 6 &&
      fxDefaults.knockout.size <= 10 &&
      fxDefaults.knockout.angle >= 28 &&
      fxDefaults.stroke.width === 6 &&
      fxDefaults.stroke.color === '#0b1420',
    JSON.stringify({ halftone: fxDefaults.halftone.size, knockout: fxDefaults.knockout, stroke: fxDefaults.stroke })
  );
  const fx = normalizeTextFx({
    gradient: { on: true, from: '#112233', to: 'bad', angle: 999 },
    halftone: { on: true, size: 999, angle: -20 },
    scan: { on: true, gap: 0, thickness: 99, angle: 300 },
    ink: { on: true, strength: 3 },
    knockout: { on: true, shape: 'weird', size: 0, pos: 999, angle: -300 },
    stroke: { on: true, width: 999, mode: 'center' },
  });
  assert('字效颜色与范围规范化', fx.gradient.from === '#112233' && fx.gradient.to === '#ff4d6d' && fx.gradient.angle === 360);
  assert('网点/扫描/破墨参数规范化', fx.halftone.size === 60 && fx.halftone.angle === 0 && fx.scan.gap === 2 && fx.scan.thickness === 30 && fx.scan.angle === 180 && fx.ink.strength === 1);
  assert('镂空形状与方向规范化', fx.knockout.shape === 'band' && fx.knockout.size === 3 && fx.knockout.pos === 100 && fx.knockout.angle === -90);
  assert('描边宽度与位置规范化', fx.stroke.width === 40 && fx.stroke.mode === 'center');
  const measure = normalizeTextMeasure({ width: 123.456, height: 88.9, lines: 2, manualBreaks: 1, wrapped: true, missingFont: true, fontKey: 'ruizi', fallbackKey: 'display', fxSeed: 77, overflow: true });
  assert('实测字框与溢出标记可落盘', measure.width === 123.46 && measure.lines === 2 && measure.missingFont === true && measure.fallbackKey === 'display' && measure.overflow === true);
  assert('空 measure 归一为 null', normalizeTextMeasure(null) === null);

  // 3. 字效种子确定性
  const styleNoSeed = { fxSeed: null };
  const seedA = effectiveFxSeed(styleNoSeed, 2026, 'txt_a');
  const seedA2 = effectiveFxSeed(styleNoSeed, 2026, 'txt_a');
  const seedB = effectiveFxSeed(styleNoSeed, 2026, 'txt_b');
  assert('字效种子按稿件种子 + 节点稳定推导', seedA === seedA2 && seedA !== seedB && seedA >= 1000 && seedA < 1000000);
  assert('显式 fxSeed 覆盖自动种子', effectiveFxSeed({ fxSeed: 31009 }, 2026, 'txt_a') === 31009);
  assert('哈希函数确定且非负', hashSeed32('a') === hashSeed32('a') && hashSeed32('a') >= 0 && hashSeed32('b') !== hashSeed32('a'));

  // 4. 图层规范化与校验
  const normalized = normalizeLayers([
    textNode({ style: { font: 'ruizi', vertical: true, fx: { gradient: { on: true } }, plateId: 'shp_missing' } }),
    plateNode(),
  ]);
  const nText = normalized.find((n) => n.nodeId === 'txt_title');
  assert('文字节点保留新排印与字效字段', nText.style.font === 'ruizi' && nText.style.vertical === true && nText.style.fx.gradient.on === true);
  assert('不存在的 plateId 在规范化时被清空', nText.style.plateId === null);
  const wLight = normalizeLayers([textNode({ style: { weight: 50 } })])[0];
  const wHeavy = normalizeLayers([textNode({ style: { weight: 1200 } })])[0];
  const wDefault = normalizeLayers([textNode({ style: { weight: undefined } })])[0];
  assert('字重按 100–900 归一，缺省 800', wLight.style.weight === 100 && wHeavy.style.weight === 900 && wDefault.style.weight === 800, JSON.stringify({ light: wLight.style.weight, heavy: wHeavy.style.weight, def: wDefault.style.weight }));
  const valid = normalizeLayers([textNode(), plateNode()]);
  assert('合法关联底板通过校验', validateLayers(valid, null).length === 0, validateLayers(valid, null).join('；'));
  const badRef = [textNode({ style: { plateId: 'shp_none' } })];
  assert('校验能指出不存在的关联底板', validateLayers(badRef, null).some((e) => e.includes('关联底板')));
  const badType = [textNode({ style: { plateId: 'txt_other' } }), { ...textNode({ nodeId: 'txt_other' }) }];
  assert('校验能指出底板不是形状图层', validateLayers(badType, null).some((e) => e.includes('不是形状图层')));

  // 5. 关联底板联动
  const before = normalizeLayers([textNode(), plateNode()]);
  const afterMove = normalizeLayers([textNode({ transform: { x: 140, y: 120, w: 240, h: 100 } }), plateNode()]);
  const synced = syncLinkedPlates(before, afterMove);
  const syncedPlate = synced.find((n) => n.nodeId === 'shp_plate');
  assert('关联底板随文字位移并留出边距', syncedPlate.transform.x === 110 && syncedPlate.transform.y === 100, JSON.stringify(syncedPlate.transform));
  assert('关联底板随字框缩放并留出边距', syncedPlate.transform.w === 300 && syncedPlate.transform.h === 140, JSON.stringify(syncedPlate.transform));
  const rect = plateRectForText(afterMove[0], plateNode({ transform: { rotate: 8 } }));
  assert('旋转底板按中心对齐保持角度', approx(rect.w, 300) && approx(rect.h, 140));

  const lockedAfter = normalizeLayers([textNode({ transform: { x: 140, y: 120, w: 240, h: 100 } }), plateNode({ locked: true })]);
  const lockedSynced = syncLinkedPlates(before, lockedAfter);
  const lockedPlate = lockedSynced.find((n) => n.nodeId === 'shp_plate');
  assert('锁定底板保持原位不跟随文字', lockedPlate.transform.x === 0 && lockedPlate.transform.y === 0 && lockedPlate.transform.w === 10 && lockedPlate.transform.h === 10, JSON.stringify(lockedPlate.transform));
  assert('锁定底板的关联关系仍保留', lockedSynced[0].style.plateId === 'shp_plate');

  const detachedBefore = normalizeLayers([textNode({ style: { plateId: null } }), plateNode({ transform: { x: 50, y: 60, w: 400, h: 160 } })]);
  const detachedAfter = normalizeLayers([detachedBefore[0], plateNode({ transform: { x: 50, y: 60, w: 400, h: 160 } })]);
  const detachedSynced = syncLinkedPlates(detachedBefore, detachedAfter);
  assert('拆开后的底板保持原位', detachedSynced.find((n) => n.nodeId === 'shp_plate').transform.x === 50 && detachedSynced[0].style.plateId === null);

  // 直接拖动底板 → 解除关联并保留新位置
  const manualPlate = normalizeLayers([textNode(), plateNode({ transform: { x: 320, y: 330, w: 260, h: 120 } })]);
  const manualSynced = syncLinkedPlates(before, manualPlate);
  assert('直接修改底板会拆开联动且底板留在新位置', manualSynced[0].style.plateId === null && manualSynced.find((n) => n.nodeId === 'shp_plate').transform.x === 320);

  // 修改边距后底板跟着扩大
  const padBefore = normalizeLayers([textNode({ style: { platePadX: 30, platePadY: 20 } }), plateNode({ transform: { x: 70, y: 80, w: 260, h: 120 } })]);
  const padChanged = normalizeLayers([textNode({ style: { platePadX: 60, platePadY: 40 } }), plateNode({ transform: { x: 70, y: 80, w: 260, h: 120 } })]);
  const padSynced = syncLinkedPlates(padBefore, padChanged);
  const padPlate = padSynced.find((n) => n.nodeId === 'shp_plate');
  assert('调整边距后底板重算尺寸与位置', padPlate.transform.x === 40 && padPlate.transform.y === 60 && padPlate.transform.w === 320 && padPlate.transform.h === 160, JSON.stringify(padPlate.transform));

  // 6. 溢出标记
  const overflowLayers = normalizeLayers([
    textNode({ transform: { x: 100, y: 100, w: 380, h: 90 }, style: { platePadX: 20, platePadY: 20 } }),
    plateNode({ locked: true, transform: { x: 80, y: 80, w: 360, h: 130 } }),
  ]);
  const flagged = applyPlateOverflowFlags(overflowLayers);
  const fText = flagged.find((n) => n.nodeId === 'txt_title');
  assert('文字超出锁定底板时写入溢出标记', fText.overflow === true && fText.measure.overflow === true, JSON.stringify(fText.measure));
  assert('溢出信息包含内区尺寸与锁定状态', plateOverflowInfo(flagged, 'txt_title').innerW === 320 && plateOverflowInfo(flagged, 'txt_title').locked === true && plateOverflowInfo(flagged, 'txt_title').neededW === 420);
  const fits = applyPlateOverflowFlags(overflowLayers.map((n) => (n.nodeId === 'txt_title' ? { ...n, transform: { ...n.transform, w: 300, h: 80 } } : n)));
  assert('放得下时清除溢出标记', fits.find((n) => n.nodeId === 'txt_title').overflow === false);
  const noPlate = applyPlateOverflowFlags(normalizeLayers([textNode({ style: { plateId: null } })]));
  assert('独立文字不会误报溢出', noPlate[0].overflow === false);
}

async function storeChecks() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-studio-stage03-'));
  try {
    const store = new PortfolioStore(dir);
    await store.init();
    const project = await store.createProject({ name: '阶段03落盘检查', brand: { name: 'TEST' }, personal: { author: '风之' } });
    await store.addRelease(project.projectId, { name: '标题样张', presetKey: 'myriadArctic' });
    const flat = presetDefaults('myriadArctic');
    flat.width = 1200;
    flat.height = 1600;
    flat.showAiBadges = false;
    flat.aiBadges = [];
    flat.layers = normalizeLayers([
      plateNode({ nodeId: 'shp_plate', transform: { x: 60, y: 50, w: 340, h: 180 } }),
      textNode({
        transform: { x: 90, y: 80, w: 280, h: 120 },
        text: '极北雪岛',
        style: {
          font: 'ruizi',
          size: 88,
          letterSpacing: 12,
          lineHeight: 1.3,
          vertical: true,
          scaleX: 1.2,
          skew: 6,
          plateId: 'shp_plate',
          platePadX: 30,
          platePadY: 30,
          fxSeed: 424242,
          fx: {
            gradient: { on: true, from: '#fde047', to: '#fb7185', angle: 35 },
            halftone: { on: true, color: '#ffffff', size: 9, angle: 30 },
            scan: { on: true, color: '#38bdf8', gap: 8, thickness: 2, angle: 60 },
            ink: { on: true, strength: 0.45 },
            knockout: { on: true, shape: 'slash', size: 22, pos: 52, angle: 24 },
            stroke: { on: true, color: '#f8fafc', width: 4, mode: 'outside' },
          },
        },
        measure: {
          width: 120,
          height: 480,
          lines: 1,
          manualBreaks: 0,
          wrapped: false,
          missingFont: true,
          fontKey: 'ruizi',
          fallbackKey: 'display',
          fxSeed: 424242,
          overflow: true,
        },
      }),
    ]);
    const engine = engineFromFlatState(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: '标题样张',
      revision: 1,
      assetRegistry: assetRegistry(),
    });
    assert('含阶段 03 字段的工程通过校验', validateEngine(engine).length === 0, validateEngine(engine).join('；'));
    const created = await store.createVariant(project.projectId, { engine, name: '标题样张' });

    // 新实例读取，模拟重启服务
    const store2 = new PortfolioStore(dir);
    await store2.init();
    const reloaded = await store2.getVariant(project.projectId, created.variantId);
    const node = reloaded.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title');
    assert('重启后字距/行距/竖排/字面参数恢复', node.style.letterSpacing === 12 && node.style.lineHeight === 1.3 && node.style.vertical === true && node.style.scaleX === 1.2 && node.style.skew === 6);
    assert('重启后缺字体与替代字体信息保留', node.style.font === 'ruizi' && node.measure.missingFont === true && node.measure.fallbackKey === 'display');
    assert('重启后六种字效参数与方向/种子恢复',
      node.style.fx.gradient.on && node.style.fx.gradient.angle === 35 &&
      node.style.fx.halftone.angle === 30 &&
      node.style.fx.scan.angle === 60 &&
      node.style.fx.ink.strength === 0.45 &&
      node.style.fx.knockout.shape === 'slash' && node.style.fx.knockout.angle === 24 &&
      node.style.fx.stroke.width === 4 && node.style.fx.stroke.mode === 'outside' &&
      node.style.fxSeed === 424242 && node.measure.fxSeed === 424242);
    assert('重启后关联底板与溢出标记恢复', node.style.plateId === 'shp_plate' && node.overflow === true && node.measure.overflow === true);
    const plate = reloaded.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_plate');
    assert('重启后底板尺寸与位置不变', plate.transform.x === 60 && plate.transform.y === 50 && plate.transform.w === 340 && plate.transform.h === 180);

    // 服务端拒绝引用不存在底板的文字图层
    const invalid = JSON.parse(JSON.stringify(reloaded));
    invalid.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title').style.plateId = 'shp_missing';
    invalid.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title').measure = null;
    invalid.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title').overflow = false;
    // normalizeEngine 会清空非法 plateId；直接构造 raw 校验路径检查服务端 422 需保持原始结构
    let rejected = false;
    try {
      const rawInvalid = JSON.parse(JSON.stringify(reloaded));
      rawInvalid.aspects['3:4'].layers[1].style.plateId = 'shp_ghost';
      await store2.saveVariant(project.projectId, created.variantId, { engine: rawInvalid, baseRevision: 1 });
      // 若服务端规范化后清空则不应写入非法引用，故仅检查落盘结果
      const afterSave = await store2.getVariant(project.projectId, created.variantId);
      const savedNode = afterSave.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title');
      rejected = savedNode.style.plateId !== 'shp_ghost';
    } catch (err) {
      rejected = err instanceof StoreError && (err.status === 422 || err.status === 400);
    }
    assert('服务端不会保存指向不存在底板的引用', rejected);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

checks();
await storeChecks();

const failed = results.filter((r) => !r.ok);
console.log(`\n阶段 03 Node 验收：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  failed.forEach((f) => console.error(` - ${f.name}: ${f.detail}`));
  process.exitCode = 1;
}
