// 阶段 04：自动设计核心（纯函数，Node 与浏览器共用）
// 读取画幅、图片数量与比例、标题实际宽度、可选期号/日期、主体保护区域，
// 生成多种可编辑版式，检查越界/重叠/主体裁切遮挡，再按标题区域、图片取景与图文层次去重。

import { newId, aspectKeyFor } from './engine-format.mjs';
import { normalizeLayers } from './layers.mjs';
import { hashSeed32 } from './typography.mjs';
import { LAYOUT_DEFS, TITLE_PAPER_LAYOUT } from './autodesign-layouts.mjs';
import {
  defaultMeasure,
  fitText as fitTextKit,
  visibleSourceRect,
  sourceToCanvas,
  rectIntersect,
  clamp,
  r2,
  r0,
} from './autodesign-kit.mjs';

const SAFE_ID = /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/;
const str = (v, max = 400) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const roundSize = (v) => Math.max(320, Math.round(Number(v) || 1200));

/** 规范化自动设计输入（同时用于输入指纹与落盘）。 */
export function normalizeDesignInput(raw, options = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const width = roundSize(options.width ?? src.width ?? 1200);
  const height = roundSize(options.height ?? src.height ?? 1600);
  const catalog = options.imageCatalog || null;
  const imageList = [];
  for (const item of Array.isArray(src.images) ? src.images.slice(0, 4) : []) {
    const record = typeof item === 'string' && catalog ? catalog.find((a) => a.assetId === item) : item;
    if (!record || !SAFE_ID.test(String(record.assetId || ''))) continue;
    const w = Math.round(num(record.width, 0));
    const h = Math.round(num(record.height, 0));
    if (!(w > 0 && h > 0)) continue;
    if (imageList.some((x) => x.assetId === record.assetId)) continue;
    imageList.push({
      assetId: record.assetId,
      version: Math.max(1, Math.round(num(record.version, 1))),
      builtinId: record.builtinId === record.assetId ? record.assetId : null,
      width: w,
      height: h,
      label: str(record.label, 80) || record.assetId,
    });
  }
  const regions = [];
  for (const item of Array.isArray(src.protectRegions) ? src.protectRegions.slice(0, 12) : []) {
    if (!item || typeof item !== 'object') continue;
    const x = num(item.x, NaN);
    const y = num(item.y, NaN);
    const w = num(item.w, NaN);
    const h = num(item.h, NaN);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    regions.push({
      id: SAFE_ID.test(String(item.id || '')) ? String(item.id) : `region_${regions.length + 1}`,
      label: str(item.label, 40) || `保护区 ${regions.length + 1}`,
      x: r2(Math.max(0, x)),
      y: r2(Math.max(0, y)),
      w: r2(w),
      h: r2(h),
      assetId: SAFE_ID.test(String(item.assetId || '')) ? String(item.assetId) : null,
    });
  }
  return {
    title: str(src.title, 200) || '未命名标题',
    subtitle: str(src.subtitle, 240),
    kicker: str(src.kicker, 160),
    issue: str(src.issue, 60),
    date: str(src.date, 60),
    brandName: str(src.brandName, 80),
    brandKicker: str(src.brandKicker, 80),
    scanTag: str(src.scanTag, 80),
    accent: /^#[0-9a-fA-F]{6}$/.test(String(src.accent || '')) ? String(src.accent) : '#d8ff2b',
    seed: Math.round(clamp(src.seed, 1, 999999, 2026)),
    width,
    height,
    aspectKey: aspectKeyFor(width, height),
    hasSubject: src.hasSubject !== false,
    images: imageList,
    protectRegions: regions,
  };
}

/** 输入指纹：版式与种子之外，用于判断两次自动设计是否来自同一份输入。 */
export function inputFingerprint(input) {
  const canonical = JSON.stringify({
    title: input.title,
    subtitle: input.subtitle,
    kicker: input.kicker,
    issue: input.issue,
    date: input.date,
    brandName: input.brandName,
    brandKicker: input.brandKicker,
    scanTag: input.scanTag,
    accent: input.accent,
    width: input.width,
    height: input.height,
    hasSubject: input.hasSubject,
    images: input.images.map((i) => `${i.assetId}@${i.version}:${i.width}x${i.height}`),
    protectRegions: input.protectRegions.map((r) => `${r.id}:${r.x},${r.y},${r.w},${r.h}:${r.assetId || ''}`),
  });
  return (hashSeed32(canonical) >>> 0).toString(16).padStart(8, '0');
}

/** 校验输入并给出可读的提示（不阻止生成，只提示缺项）。 */
export function validateDesignInput(raw, options = {}) {
  const input = normalizeDesignInput(raw, options);
  const warnings = [];
  if (!input.title || input.title === '未命名标题') warnings.push('未填写主标题，将使用占位标题');
  if (!input.images.length) warnings.push('没有可用截图：将仅生成标题纸条版式');
  else if (input.images.length === 1) warnings.push('只有一张截图：所有版式只使用这一张，不补无关截图');
  if (input.date === '') warnings.push('未填写日期：所有版式都不会生成日期区或留空框');
  if (!input.hasSubject) warnings.push('已标记无主体：会额外提供仅用标题纸条的版式');
  for (const region of input.protectRegions) {
    const img = input.images.find((i) => i.assetId === (region.assetId || input.images[0]?.assetId));
    if (img && (region.x + region.w > img.width + 0.5 || region.y + region.h > img.height + 0.5)) {
      warnings.push(`保护区「${region.label}」超出原图 ${img.width}×${img.height}，请检查坐标`);
    }
  }
  return { input, warnings };
}

/* ── 版式筛选：越界 / 重叠 / 主体 / 可读性 ───────────── */

function mainImageNode(layers, primaryAssetId) {
  return (layers || []).find((n) => n.type === 'image' && n.role !== 'secondary' && n.assetId === primaryAssetId)
    || (layers || []).find((n) => n.type === 'image' && n.role !== 'secondary')
    || null;
}

function runChecks(ctx, built) {
  const { W, H, input, primaryImg, regions, measure } = ctx;
  const layers = built.layers;
  const textNodes = layers.filter((n) => n.type === 'text');
  const checks = [];
  const push = (id, label, ok, detail = '') => checks.push({ id, label, ok: !!ok, detail: ok ? detail : detail });

  // 1) 文字越界：全部文字包围盒必须位于画幅内
  const outTexts = textNodes.filter((n) => {
    const t = n.transform;
    return t.x < -0.6 || t.y < -0.6 || t.x + t.w > W + 0.6 || t.y + t.h > H + 0.6;
  });
  push(
    'textBounds',
    '文字未越界',
    outTexts.length === 0,
    outTexts.length
      ? `越界文字：${outTexts.map((n) => `${n.name}(${Math.round(n.transform.x)},${Math.round(n.transform.y)})`).join('、')}`
      : `全部 ${textNodes.length} 个文字节点均在 ${W}×${H} 画幅内`
  );

  // 2) 必要信息互相覆盖：文字节点两两不相交
  const overlaps = [];
  for (let i = 0; i < textNodes.length; i += 1) {
    for (let j = i + 1; j < textNodes.length; j += 1) {
      const a = textNodes[i];
      const b = textNodes[j];
      if (rectIntersect(a.transform, b.transform, 2)) overlaps.push(`${a.name} × ${b.name}`);
    }
  }
  push('infoOverlap', '必要信息不互相覆盖', overlaps.length === 0, overlaps.length ? `文字重叠：${overlaps.join('、')}` : '标题/副标/眉标/期号/日期互不重叠');

  // 3) 标题适配与可读性
  const titleNode = textNodes.find((n) => n.role === 'title');
  let titleOk = true;
  let titleDetail = '未找到主标题节点';
  if (titleNode) {
    const zone = built.zones?.title || { w: W, h: H };
    const fits = titleNode.transform.w <= zone.w + 1 && titleNode.transform.h <= zone.h + 1;
    const readable = Number(titleNode.style.size) >= Math.max(20, W * 0.03);
    titleOk = fits && readable;
    titleDetail = titleOk
      ? `主标题 ${titleNode.style.size}px，字框 ${r0(titleNode.transform.w)}×${r0(titleNode.transform.h)}px 位于标题区 ${r0(zone.w)}×${r0(zone.h)}px 内`
      : !fits
      ? `主标题放不下标题区：字框 ${r0(titleNode.transform.w)}×${r0(titleNode.transform.h)}px > 标题区 ${r0(zone.w)}×${r0(zone.h)}px，请缩短标题或减少信息`
      : `主标题字号 ${titleNode.style.size}px 过小，缩略图不可读`;
  }
  push('titleFit', '主标题可读且不溢出', titleOk, titleDetail);

  // 4) 日期区策略：有日期必须有日期节点；无日期时不得出现日期区/空框
  const dateNodes = textNodes.filter((n) => n.role === 'date');
  const hasDateLayer = dateNodes.length > 0;
  const datePolicyOk = input.date ? hasDateLayer : !hasDateLayer && !built.zones?.date;
  const datePolicyDetail = input.date
    ? hasDateLayer
      ? `已为日期「${input.date}」生成独立可编辑日期文字`
      : `输入填写了日期「${input.date}」，但版式没有生成独立日期文字节点`
    : hasDateLayer || built.zones?.date
    ? '输入没有日期，却生成了日期文字或日期区空框'
    : '输入无日期：未生成日期文字与日期区，不留空框';
  push('datePolicy', '日期区随输入增删', datePolicyOk, datePolicyDetail);

  // 5) 图片数量：只有一张原图时不得出现无关截图
  const inputIds = new Set(input.images.map((i) => i.assetId));
  const imageNodes = layers.filter((n) => n.type === 'image');
  const unrelated = imageNodes.filter((n) => !inputIds.has(n.assetId));
  const imgCountOk = unrelated.length === 0;
  push(
    'imagePolicy',
    '只使用输入图片',
    imgCountOk,
    imgCountOk
      ? `使用 ${imageNodes.length} 个图片图层，全部来自输入（${imageNodes.map((n) => n.assetId).join('、') || '无'}）`
      : `出现无关截图：${unrelated.map((n) => n.assetId).join('、')}`
  );

  // 6) 主体保护区：完整入镜 + 不被信息或底板遮挡
  let subjectOk = true;
  let subjectDetail = input.protectRegions.length ? '未使用主图' : '未标记主体保护区';
  let occludeOk = true;
  let occludeDetail = '未标记主体保护区';
  if (regions.length && primaryImg) {
    const main = mainImageNode(layers, primaryImg.assetId);
    if (!main) {
      subjectOk = false;
      subjectDetail = '版式未包含主图';
      occludeOk = false;
      occludeDetail = '版式未包含主图';
    } else {
      const box = { x: main.transform.x, y: main.transform.y, w: main.transform.w, h: main.transform.h };
      const vis = visibleSourceRect(box, primaryImg, main.style);
      const clipped = regions.filter((r) => !(r.x >= vis.x - 0.75 && r.y >= vis.y - 0.75 && r.x + r.w <= vis.x + vis.w + 0.75 && r.y + r.h <= vis.y + vis.h + 0.75));
      subjectOk = clipped.length === 0 && built.coverClipReason == null;
      subjectDetail = subjectOk
        ? `${regions.map((r) => r.label).join('、')} 完整位于可见源图 ${r0(vis.x)},${r0(vis.y)} ${r0(vis.w)}×${r0(vis.h)}px 内`
        : `主体被裁切：${(clipped.length ? clipped : regions).map((r) => r.label).join('、')} 超出取景（可见源图 ${r0(vis.w)}×${r0(vis.h)}px）${built.coverClipReason ? `；${built.coverClipReason}` : ''}`;
      // 遮挡：映射到画布后的保护区不得与文字或实色底板/纸条重叠
      const occluders = [
        ...textNodes.map((n) => ({ name: n.name, rect: n.transform })),
        ...layers
          .filter((n) => n.type === 'shape' && ['paper', 'mist', 'banner', 'plate'].includes(n.role === 'decor' ? '' : n.role) && Number(n.style?.opacity ?? 1) > 0.35)
          .map((n) => ({ name: n.name, rect: n.transform })),
      ];
      const hits = [];
      for (const region of regions) {
        const mapped = sourceToCanvas(box, primaryImg, main.style, region);
        for (const oc of occluders) {
          if (rectIntersect(mapped, oc.rect, 3)) hits.push(`${region.label} × ${oc.name}`);
        }
      }
      occludeOk = hits.length === 0;
      occludeDetail = occludeOk ? '信息与底板均未覆盖主体保护区' : `主体被遮挡：${hits.join('、')}`;
    }
  }
  push('subjectVisible', '主体保护区完整入镜', subjectOk, subjectDetail);

  // 6.1) 主体留边：取景窗被裁切时，保护区不得贴边，避免翼尖 / 脚掌被切掉半个像素
  let marginOk = true;
  let marginDetail = '未标记主体保护区';
  if (regions.length && primaryImg) {
    const main = mainImageNode(layers, primaryImg.assetId);
    if (!main) {
      marginOk = false;
      marginDetail = '版式未包含主图';
    } else {
      const box = { x: main.transform.x, y: main.transform.y, w: main.transform.w, h: main.transform.h };
      const vis = visibleSourceRect(box, primaryImg, main.style);
      const fullSource = vis.x <= 0.5 && vis.y <= 0.5 && vis.w >= primaryImg.width - 0.5 && vis.h >= primaryImg.height - 0.5;
      // 留边按画宽 2% 计：先换算成源图像素，保证画布上的视觉留边真正 ≥2%
      const scale = box.w / Math.max(1, vis.w);
      const pad = Math.max(8, Math.round((W * 0.02) / (scale || 1)));
      const tight = fullSource
        ? []
        : regions.filter(
            (r) =>
              r.x < vis.x + pad - 0.75 ||
              r.y < vis.y + pad - 0.75 ||
              r.x + r.w > vis.x + vis.w - pad + 0.75 ||
              r.y + r.h > vis.y + vis.h - pad + 0.75
          );
      marginOk = tight.length === 0;
      marginDetail = marginOk
        ? fullSource
          ? '取景包含整张原图，主体四周自然留边'
          : `${regions.map((r) => r.label).join('、')} 距取景窗边缘至少画宽 2%（约 ${pad} 源图 px）`
        : `主体贴边：${tight.map((r) => r.label).join('、')} 距取景窗边缘不足画宽 2%（约 ${pad} 源图 px），翼尖/脚掌可能被切`;
    }
  }
  push('subjectMargin', '主体与取景窗留边', marginOk, marginDetail);

  push('subjectOccluded', '主体不被信息/底板遮挡', occludeOk, occludeDetail);

  // 7) 组与图层：主标题在可编辑组内，且分组引用的子项均存在
  const group = layers.find((n) => n.type === 'group' && (n.nodeId === 'grp_title' || layers.some((c) => c.parentId === n.nodeId && c.role === 'title')));
  const groupOk = !!group && layers.some((n) => n.type === 'text' && n.role === 'title' && n.parentId === group.nodeId);
  push(
    'editableGroup',
    '可编辑标题组',
    groupOk,
    groupOk ? `标题属于分组「${group.name}」（${group.nodeId}），全稿共 ${layers.length} 个可编辑节点` : '主标题不在可编辑分组内'
  );

  return checks;
}

/* ── 主入口 ───────────────────────────────────────────── */

export function generateDesignCandidates(rawInput, options = {}) {
  const { input, warnings } = validateDesignInput(rawInput, options);
  const W = input.width;
  const H = input.height;
  const inputVersion = inputFingerprint(input);
  const seed = options.seed !== undefined && Number.isFinite(Number(options.seed)) ? Math.round(Number(options.seed)) : input.seed;
  const runId = options.runId || newId('dsg');
  const measure = typeof options.measure === 'function' ? options.measure : defaultMeasure;
  const primaryImg = input.images[0] || null;
  const regions = primaryImg
    ? input.protectRegions.filter((r) => !r.assetId || r.assetId === primaryImg.assetId)
    : [];
  const M = Math.round(clamp(Math.min(W, H) * 0.055, 36, 96, 72));
  const ctx = {
    input,
    W,
    H,
    M,
    measure,
    seed,
    primaryImg,
    images: input.images,
    regions,
    inputVersion,
  };
  ctx.fitText = (text, styleBase, opts) => fitTextKit(measure, text, styleBase, opts);

  const defs = [];
  if (!primaryImg) {
    defs.push(TITLE_PAPER_LAYOUT);
  } else {
    defs.push(...LAYOUT_DEFS);
    if (!input.hasSubject) defs.push(TITLE_PAPER_LAYOUT);
  }

  const accepted = [];
  const rejected = [];
  const seenAxisKeys = new Map();

  for (const def of defs) {
    const baseInfo = {
      layoutKey: def.key,
      familyLabel: def.label,
      axes: { ...def.axes },
      description: def.description,
      tradeoff: def.tradeoff,
    };
    if (typeof def.applyWhen === 'function' && !def.applyWhen(W, H, input)) {
      rejected.push({
        ...baseInfo,
        checks: [],
        reasons: [def.notApplicableReason || '当前画幅或输入不适用此版式'],
      });
      continue;
    }
    let built = null;
    try {
      built = def.build(ctx);
    } catch (err) {
      rejected.push({ ...baseInfo, checks: [], reasons: [`版式生成失败：${err.message}`] });
      continue;
    }
    const layers = normalizeLayers(built.layers);
    const checks = runChecks(ctx, { ...built, layers });
    const failing = checks.filter((c) => !c.ok);
    if (failing.length) {
      rejected.push({
        ...baseInfo,
        checks,
        reasons: failing.map((c) => c.detail || c.label),
      });
      continue;
    }
    const dedupeKey = `${def.axes.titleRegion}|${def.axes.imageFraming}|${def.axes.hierarchy}`;
    if (seenAxisKeys.has(dedupeKey)) {
      rejected.push({
        ...baseInfo,
        checks,
        reasons: [`与已保留稿「${seenAxisKeys.get(dedupeKey)}」构图去重：标题区域 / 图片取景 / 图文层次相同`],
      });
      continue;
    }
    seenAxisKeys.set(dedupeKey, def.label);
    const titleNode = layers.find((n) => n.type === 'text' && n.role === 'title');
    const dateNode = layers.find((n) => n.type === 'text' && n.role === 'date');
    accepted.push({
      ...baseInfo,
      runId,
      inputVersion,
      seed,
      width: W,
      height: H,
      aspectKey: input.aspectKey,
      layers,
      checks,
      zones: built.zones,
      framing: built.framing || {},
      titleSize: titleNode?.style?.size ?? null,
      titleBox: titleNode?.transform ? { ...titleNode.transform } : null,
      dateNodeId: dateNode?.nodeId || null,
      sourceImages: input.images.map((i) => ({ assetId: i.assetId, version: i.version, width: i.width, height: i.height })),
      stats: { nodes: layers.length, groups: layers.filter((n) => n.type === 'group').length, texts: layers.filter((n) => n.type === 'text').length, images: layers.filter((n) => n.type === 'image').length },
    });
  }

  // 可调整项：汇总拒绝原因给出下一轮调整建议
  const adjustable = [];
  const addAdjust = (text) => {
    if (!adjustable.includes(text)) adjustable.push(text);
  };
  for (const r of rejected) {
    for (const reason of r.reasons) {
      if (/主体被裁切|超出取景|放不下主体/.test(reason)) {
        addAdjust('改用「横向图窗」或「活动信息分区」保留完整主体，或缩小主体保护区范围');
      } else if (/放不下标题区|字号.*过小/.test(reason)) {
        addAdjust('缩短主标题、减少副标/期号信息，或改用「深色大字」版式');
      } else if (/重叠/.test(reason)) {
        addAdjust('减少标题行数或去除副标题/日期后重新生成');
      } else if (/日期区/.test(reason)) {
        addAdjust('检查日期输入（留空时将不生成日期区）');
      } else if (/无关截图/.test(reason)) {
        addAdjust('移除输入中多余的图片');
      } else if (/仅用于横向画幅/.test(reason)) {
        addAdjust('切换到 16:9 横版画幅可使用「横版信息构图」');
      }
    }
  }
  if (warnings.length) for (const w of warnings) addAdjust(w);
  if (!accepted.length) addAdjust('当前输入没有合格稿：请调整画幅、保护区或标题后重新生成；下方保留了可用的筛选记录');

  const run = {
    stage: '04',
    runId,
    createdAt: new Date().toISOString(),
    inputVersion,
    seed,
    width: W,
    height: H,
    aspectKey: input.aspectKey,
    input,
    accepted,
    rejected,
    adjustable,
    warnings,
  };
  return run;
}

/** 自动设计运行摘要（写入项目 designRuns，便于重启后比较与追溯）。 */
export function designRunSummary(run, variantIds = []) {
  return {
    runId: run.runId,
    createdAt: run.createdAt,
    inputVersion: run.inputVersion,
    seed: run.seed,
    aspectKey: run.aspectKey,
    width: run.width,
    height: run.height,
    inputSummary: {
      title: run.input.title,
      subtitle: run.input.subtitle,
      issue: run.input.issue,
      date: run.input.date,
      imageCount: run.input.images.length,
      imageIds: run.input.images.map((i) => i.assetId),
      protectRegions: run.input.protectRegions.map((r) => ({ id: r.id, label: r.label, x: r.x, y: r.y, w: r.w, h: r.h, assetId: r.assetId })),
    },
    accepted: run.accepted.map((c, idx) => ({
      layoutKey: c.layoutKey,
      familyLabel: c.familyLabel,
      axes: c.axes,
      description: c.description,
      tradeoff: c.tradeoff,
      variantId: variantIds[idx] || null,
      titleSize: c.titleSize,
      checks: c.checks,
    })),
    rejected: run.rejected.map((r) => ({
      layoutKey: r.layoutKey,
      familyLabel: r.familyLabel,
      axes: r.axes,
      reasons: r.reasons,
      checks: r.checks || [],
    })),
    adjustable: run.adjustable,
  };
}

/** 把候选稿转换为可保存工程的扁平状态（供 app.js / seed 脚本使用）。 */
export function candidateToFlat(candidate, input, options = {}) {
  const flat = JSON.parse(JSON.stringify(options.presetFlat || {}));
  flat.width = candidate.width;
  flat.height = candidate.height;
  flat.aspect = candidate.aspectKey;
  flat.layout = 'templates';
  flat.accent = input.accent;
  flat.titleTheme = 'darkScrim';
  flat.titlePos = 'bottom';
  flat.showTopChrome = false;
  flat.kicker = input.kicker || '';
  flat.titleLine1 = input.title || '';
  flat.titleLine2 = '';
  flat.subtitle = input.subtitle || '';
  flat.sealText = '';
  flat.watermark = input.brandName || '';
  flat.topLeftTitle = input.brandName || '';
  flat.topRightKicker = input.brandKicker || '';
  flat.topRightTitle = input.issue || '';
  flat.scanTag = input.scanTag || '';
  flat.showAiBadges = false;
  flat.aiBadges = [];
  flat.avatar = { nodeId: 'node_avatar', assetId: null, version: null, style: 'none', scale: 0.9, offsetX: 0, offsetY: 0, showTicks: false };
  flat.slots = input.images.length
    ? input.images.map((img, idx) => ({
        nodeId: `node_slot_${idx + 1}`,
        imageId: img.assetId,
        assetId: img.assetId,
        version: img.version || 1,
        builtinId: img.builtinId === img.assetId ? img.assetId : null,
        zoom: 1,
        offsetY: 0.5,
        label: img.label || '',
      }))
    : Array.isArray(flat.slots)
    ? flat.slots.slice(0, 1)
    : [];
  flat.seed = candidate.seed;
  flat.layers = JSON.parse(JSON.stringify(candidate.layers));
  flat.renderMode = 'layers';
  flat.design = {
    stage: '04',
    runId: candidate.runId,
    inputVersion: candidate.inputVersion,
    seed: candidate.seed,
    layoutKey: candidate.layoutKey,
    familyLabel: candidate.familyLabel,
    description: candidate.description,
    tradeoff: candidate.tradeoff,
    axes: candidate.axes,
    checks: candidate.checks,
    zones: candidate.zones,
    titleSize: candidate.titleSize,
    titleBox: candidate.titleBox,
    dateNodeId: candidate.dateNodeId,
    sourceImages: candidate.sourceImages,
    inputVersionLabel: `输入 ${candidate.inputVersion} · 种子 ${candidate.seed}`,
    input,
  };
  return flat;
}
