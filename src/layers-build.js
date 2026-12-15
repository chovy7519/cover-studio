// 阶段 02/03：旧稿 → 可编辑图层对象；新建图层节点；文字框重贴合与溢出方案
import { newId } from '../shared/engine-format.mjs';
import {
  normalizeLayers,
  normalizeNode,
  plateOverflowInfo,
  plateRectForText,
  syncLinkedPlates,
  applyPlateOverflowFlags,
} from '../shared/layers.mjs';
import { measureTextIntrinsic, layoutText, refreshTextMeasures } from './text-render.js';

const FONT_DISPLAY = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function measureBox(ctx, text, style) {
  const metrics = measureTextIntrinsic(ctx, { text, style });
  return { width: Math.max(1, Math.ceil(metrics.width)), height: Math.max(1, Math.ceil(metrics.height)) };
}

function textNode(ctx, config) {
  const { nodeId, role, name, text, x, y, style, locked = false, parentId = null, rotate = 0 } = config;
  const box = measureBox(ctx, text, style);
  return normalizeNode({
    nodeId: nodeId || newId('txt'),
    parentId,
    type: 'text',
    role,
    name: name || text || role,
    visible: true,
    locked,
    text,
    transform: { x: Math.round(x), y: Math.round(y), w: box.width, h: box.height, rotate },
    style,
  });
}

/**
 * 把旧版整版扁平状态转换为图层树（不改变画面构成：底图/特效仍由旧背景路径绘制）。
 * 仅转换文字、角标、标题底幕与背景大字；图片槽保持由背景 + slots 表达。
 */
export function legacyFlatToLayers(flat, ctx) {
  const W = Number(flat.width);
  const H = Number(flat.height);
  const isIce = flat.titleTheme === 'iceVeil';
  const hasCommentBar = flat.avatar?.style === 'commentBar';
  const barH = hasCommentBar ? 156 : 0;
  const activeBadgeIds = flat.showAiBadges ? (Array.isArray(flat.aiBadges) ? flat.aiBadges : []) : [];
  const hasBadges = activeBadgeIds.length > 0;
  const isHero = hasBadges && activeBadgeIds.length <= 3;
  const bottomLift = hasBadges ? (isHero ? 296 : 284) : 255;
  const titleBaseY =
    flat.titlePos === 'middle'
      ? Math.round(H * 0.56)
      : flat.titlePos === 'top'
      ? Math.round(H * 0.29)
      : Math.round(H - barH - bottomLift);
  const hasLeftSticker =
    (flat.avatar?.style === 'sticker' || flat.avatar?.style === 'hudCircle') && flat.titlePos === 'bottom';
  const tx = hasLeftSticker ? 344 : 64;
  const maxTitleW = W - tx - 56;
  const layers = [];

  // 1. 标题底幕（旧版渐变幕布转为可移动的底层形状）
  const veilY0 = flat.titlePos === 'middle' ? titleBaseY - 170 : titleBaseY - 230;
  const veilY1 = flat.titlePos === 'middle' ? titleBaseY + 235 : H;
  layers.push(
    normalizeNode({
      nodeId: 'node_veil',
      type: 'shape',
      role: 'veil',
      name: '标题底幕',
      transform: { x: 0, y: veilY0, w: W, h: Math.max(1, veilY1 - veilY0), rotate: 0 },
      style: { kind: 'veil', theme: flat.titleTheme, opacity: 1 },
    })
  );

  // 2. 背景大字水印
  if (flat.watermark) {
    layers.push(
      normalizeNode({
        nodeId: 'node_watermark',
        type: 'text',
        role: 'watermark',
        name: '背景大字',
        text: flat.watermark,
        transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
        style: { opacity: 1 },
      })
    );
  }

  // 3. 顶部角标
  if (flat.showTopChrome !== false) {
    const lx = 48;
    const ly = 56;
    const eyebrow = [flat.author, flat.authorRole].filter(Boolean).join(' // ');
    if (eyebrow) {
      const style = { font: 'mono', size: 16, weight: 800, color: flat.accent, colorRef: null, lineHeight: 1.15 };
      layers.push(textNode(ctx, { nodeId: 'node_eyebrow', role: 'authorRole', name: '作者身份', text: eyebrow, x: lx + 18, y: ly + 2, style }));
    }
    if (flat.topLeftTitle) {
      const style = { font: 'display', size: 38, weight: 900, color: '#ffffff', lineHeight: 1.15 };
      const title = textNode(ctx, { nodeId: 'node_series_name', role: 'seriesName', name: '左上标题', text: flat.topLeftTitle, x: lx + 16, y: ly + 24, style });
      layers.push(title);
      if (flat.topLeftBadge) {
        const bw = Math.max(30, Math.ceil(ctx.measureText(flat.topLeftBadge).width * 0) + 0);
        ctx.save();
        ctx.font = `900 11px ${FONT_MONO}`;
        const measured = Math.ceil(ctx.measureText(flat.topLeftBadge).width) + 14;
        ctx.restore();
        const badgeW = Math.max(30, measured || bw);
        const bx = lx + 24 + title.transform.w;
        layers.push(
          normalizeNode({
            nodeId: 'node_series_badge',
            type: 'text',
            role: 'badge',
            name: '左上角标',
            text: flat.topLeftBadge,
            transform: { x: Math.round(bx + 11), y: ly + 31, w: Math.max(8, badgeW - 22), h: 30, rotate: 0 },
            style: {
              font: 'mono',
              size: 11,
              weight: 900,
              color: '#0d1522',
              align: 'center',
              valign: 'middle',
              lineHeight: 30 / 11,
              bg: '#ffffff',
              bgPadX: 11,
            },
          })
        );
      }
    }
    if (flat.topRightKicker) {
      const style = { font: 'mono', size: 14, weight: 800, color: 'rgba(255,255,255,0.75)', lineHeight: 1.15 };
      const box = measureBox(ctx, flat.topRightKicker, { ...style, color: '#ffffff' });
      layers.push(
        normalizeNode({
          nodeId: 'node_top_kicker',
          type: 'text',
          role: 'topRightKicker',
          name: '右上眉标',
          text: flat.topRightKicker,
          transform: { x: W - 48 - box.width, y: ly + 4, w: box.width, h: box.height, rotate: 0 },
          style: { ...style, color: '#e2e8f0', opacity: 0.8 },
        })
      );
    }
    if (flat.topRightTitle) {
      const style = { font: 'mono', size: 36, weight: 900, color: '#ffffff', lineHeight: 1.15 };
      const box = measureBox(ctx, flat.topRightTitle, style);
      layers.push(
        normalizeNode({
          nodeId: 'node_top_title',
          type: 'text',
          role: 'topRightTitle',
          name: '右上大字',
          text: flat.topRightTitle,
          transform: { x: W - 48 - box.width, y: ly + 24, w: box.width, h: box.height, rotate: 0 },
          style,
        })
      );
    }
  }

  // 4. 主标题区（与旧版排版公式对齐）
  const fitSize = (text, ideal) => {
    let sz = ideal;
    ctx.save();
    ctx.font = `900 ${sz}px ${FONT_DISPLAY}`;
    while (ctx.measureText(text).width > maxTitleW && sz > 44) {
      sz -= 4;
      ctx.font = `900 ${sz}px ${FONT_DISPLAY}`;
    }
    ctx.restore();
    return sz;
  };
  const sz1 = fitSize(flat.titleLine1, hasLeftSticker ? 72 : 84);
  const sz2 = fitSize(flat.titleLine2, hasLeftSticker ? 104 : 124);

  if (flat.kicker) {
    ctx.save();
    ctx.font = `800 22px ${FONT_MONO}`;
    const kw = ctx.measureText(flat.kicker).width;
    ctx.restore();
    layers.push(
      normalizeNode({
        nodeId: 'node_kicker',
        type: 'text',
        role: 'kicker',
        name: '眉标',
        text: flat.kicker,
        transform: { x: tx + 13, y: titleBaseY - 78, w: Math.max(1, Math.ceil(kw)), h: 34, rotate: 0 },
        style: {
          font: 'mono',
          size: 22,
          weight: 800,
          color: isIce ? '#0c1320' : flat.accent,
          colorRef: isIce ? null : 'accent',
          valign: 'middle',
          lineHeight: 34 / 22,
          bg: isIce ? flat.accent : null,
          bgRef: isIce ? 'accent' : null,
          bgPadX: 13,
        },
      })
    );
  }
  if (flat.titleLine1) {
    const style = {
      font: 'display',
      size: sz1,
      weight: 900,
      color: isIce ? '#1c2638' : '#ffffff',
      lineHeight: 1.15,
      shadow: isIce ? null : '#000000',
      shadowBlur: isIce ? 0 : 18,
      shadowY: isIce ? 0 : 6,
    };
    const line1 = textNode(ctx, { nodeId: 'node_title_1', role: 'title-1', name: '主标题一行', text: flat.titleLine1, x: tx, y: titleBaseY - 26, style });
    layers.push(line1);
    if (flat.sealText) {
      layers.push(
        normalizeNode({
          nodeId: 'node_seal',
          type: 'text',
          role: 'seal',
          name: '竖排印章',
          text: flat.sealText,
          transform: { x: Math.round(tx + line1.transform.w + 18), y: titleBaseY - 18, w: 34, h: 62, rotate: 0 },
          style: {
            bg: isIce ? '#dc2626' : null,
            bgRef: isIce ? null : 'accent',
            color: isIce ? '#ffffff' : '#0b1220',
          },
        })
      );
    }
  }
  if (flat.titleLine2) {
    const y2 = titleBaseY + sz1 - 14;
    const style = {
      font: 'display',
      size: sz2,
      weight: 900,
      color: isIce ? '#0f172a' : null,
      colorRef: isIce ? null : 'accent',
      lineHeight: 1.15,
      bgStripe: 'accent',
      shadow: isIce ? null : '#000000',
      shadowBlur: isIce ? 0 : 18,
      shadowY: isIce ? 0 : 6,
    };
    layers.push(textNode(ctx, { nodeId: 'node_title_2', role: 'title-2', name: '主标题二行', text: flat.titleLine2, x: tx, y: y2, style }));
    if (flat.subtitle) {
      const subY = y2 + sz2 + 18;
      layers.push(
        textNode(ctx, {
          nodeId: 'node_subtitle',
          role: 'subtitle',
          name: '副标题',
          text: flat.subtitle,
          x: tx,
          y: subY,
          style: {
            font: 'display',
            size: 24,
            weight: 700,
            color: isIce ? '#334155' : '#f1f5f9',
            opacity: isIce ? 1 : 0.9,
            lineHeight: 1.15,
          },
        })
      );
    }
  }

  return normalizeLayers(layers);
}

/** 确保扁平状态带有图层：旧稿在此转换为可编辑文本/装饰对象。 */
export function ensureLayersForFlat(flat, ctx) {
  if (Array.isArray(flat.layers) && flat.layers.length) {
    if (!flat.renderMode) flat.renderMode = 'layers';
    return false;
  }
  flat.layers = legacyFlatToLayers(flat, ctx);
  flat.renderMode = flat.layers.length ? 'layers' : 'legacy';
  return true;
}

export function createShapeNode({ role = 'shape', name = '形状', kind = 'rect', x, y, w, h, style = {}, text = '', rotate = 0, parentId = null }) {
  return normalizeNode({
    nodeId: newId('shp'),
    parentId,
    type: 'shape',
    role,
    name,
    text,
    visible: true,
    locked: false,
    transform: { x, y, w, h, rotate },
    style: { kind, ...style },
  });
}

export function createImageNode({ assetId, version = 1, builtinId = null, role = 'image', name = '图片', x, y, w, h, style = {}, rotate = 0 }) {
  return normalizeNode({
    nodeId: newId('img'),
    parentId: null,
    type: 'image',
    role,
    name,
    visible: true,
    locked: false,
    assetId,
    version,
    builtinId: builtinId && builtinId === assetId ? builtinId : null,
    transform: { x, y, w, h, rotate },
    style: { fit: 'cover', ...style },
  });
}

export function createTextNode(ctx, { role = 'text', name = '文字', text = '新文字', x, y, style = {} }) {
  return textNode(ctx, { role, name, text, x, y, style: { font: 'display', size: 56, weight: 900, color: '#ffffff', lineHeight: 1.15, ...style } });
}

/**
 * 修改文字节点的文案或排印样式，并按原有缩放比例重新贴合包围盒（保持左/中/右锚点）。
 * 样式（字号、字重、字距等）保持为节点自身样式，不随其他稿件变化。
 */
export function patchTextNode(ctx, node, patch = {}, options = {}) {
  const oldNode = node;
  const merged = {
    ...oldNode,
    text: patch.text !== undefined ? String(patch.text) : oldNode.text,
    style: { ...oldNode.style, ...(patch.style || {}) },
  };
  const oldMetrics = measureTextIntrinsic(ctx, oldNode, { globalSeed: options.globalSeed });
  const newMetrics = measureTextIntrinsic(ctx, merged, { globalSeed: options.globalSeed });
  const sx = oldNode.transform.w / Math.max(1, oldMetrics.width);
  const sy = oldNode.transform.h / Math.max(1, oldMetrics.height);
  const w = Math.max(1, Math.round(newMetrics.width * sx * 100) / 100);
  const h = Math.max(1, Math.round(newMetrics.height * sy * 100) / 100);
  let x = oldNode.transform.x;
  const align = merged.style.align || 'left';
  if (align === 'center') x -= (w - oldNode.transform.w) / 2;
  else if (align === 'right') x -= w - oldNode.transform.w;
  const measure = {
    width: newMetrics.width,
    height: newMetrics.height,
    lines: newMetrics.lines.length,
    manualBreaks: newMetrics.manualBreaks,
    wrapped: newMetrics.wrapped,
    emptyTrimmed: newMetrics.emptyTrimmed,
    vertical: newMetrics.vertical,
    missingFont: newMetrics.missingFont,
    fontKey: newMetrics.fontKey,
    fallbackKey: newMetrics.fallbackKey,
    fxSeed: newMetrics.fxSeed,
    overflow: oldNode.measure?.overflow === true,
  };
  return {
    ...merged,
    measure,
    transform: {
      ...oldNode.transform,
      x: Math.round(x * 100) / 100,
      w,
      h,
    },
  };
}

/** 编辑管线收尾：规范化 → 刷新实测字框 → 同步关联底板 → 写入溢出标记。 */
export function finalizeEditedLayers(beforeLayers, afterLayers, ctx, options = {}) {
  let layers = normalizeLayers(afterLayers);
  layers = refreshTextMeasures(layers, ctx, { globalSeed: options.globalSeed });
  layers = syncLinkedPlates(beforeLayers, layers);
  layers = applyPlateOverflowFlags(layers);
  return layers;
}

/** 按真实字框重新贴合文字包围盒（1:1 实测尺寸，保持对齐锚点），并同步关联底板。 */
export function refitTextNode(ctx, layers, nodeId, options = {}) {
  const list = normalizeLayers(layers);
  const target = list.find((n) => n.nodeId === nodeId);
  if (!target || target.type !== 'text') return list;
  const layout = layoutText(ctx, target, { globalSeed: options.globalSeed });
  const oldW = target.transform.w;
  const oldH = target.transform.h;
  const w = Math.max(1, Math.round(layout.width * 100) / 100);
  const h = Math.max(1, Math.round(layout.height * 100) / 100);
  let x = target.transform.x;
  let y = target.transform.y;
  const align = target.style.align || 'left';
  if (align === 'center') x -= (w - oldW) / 2;
  else if (align === 'right') x -= w - oldW;
  y -= (h - oldH) / 2;
  const next = list.map((n) =>
    n.nodeId === nodeId
      ? { ...n, transform: { ...n.transform, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, w, h } }
      : n
  );
  return syncLinkedPlates(list, next);
}

/** 计算锁定底板溢出时可选的三种方案（换行 / 缩字 / 加宽底板）及预览说明。 */
export function planOverflowOptions(ctx, layers, textId, options = {}) {
  const list = layers || [];
  const info = plateOverflowInfo(list, textId);
  if (!info.overflow) return { info, options: [] };
  const node = list.find((n) => n.nodeId === textId);
  if (!node) return { info, options: [] };
  const globalSeed = options.globalSeed;
  const oldLayout = layoutText(ctx, node, { globalSeed });
  const sx = node.transform.w / Math.max(1, oldLayout.width);
  const out = [];

  // 1) 换行：把最大宽度限制到底板内宽，自然换行
  const innerWIntrinsic = Math.floor(Math.max(20, info.innerW / Math.max(0.05, sx)));
  const wrapNode = patchTextNode(ctx, node, { style: { maxWidth: innerWIntrinsic } }, { globalSeed });
  const wrapLayout = layoutText(ctx, wrapNode, { globalSeed });
  const wrapFit =
    wrapNode.transform.w <= info.innerW + 0.75 && wrapNode.transform.h <= info.innerH + 0.75;
  out.push({
    key: 'wrap',
    label: '换行',
    summary: `行宽限制 ${innerWIntrinsic}px → ${wrapLayout.lines.length} 行${wrapFit ? '，已收进底板' : '，仍超出底板高度'}`,
    fit: wrapFit,
    allowed: true,
    reason: wrapFit ? null : '换行后高度仍超出锁定底板',
  });

  // 2) 缩字：在不换行的前提下缩小字号直到放进底板
  let shrinkSize = node.style.size;
  let shrinkNode = node;
  for (let s = Math.floor(node.style.size); s >= 8; s -= 2) {
    const cand = patchTextNode(ctx, node, { style: { size: s } }, { globalSeed });
    if (cand.transform.w <= info.innerW + 0.75 && cand.transform.h <= info.innerH + 0.75) {
      shrinkSize = s;
      shrinkNode = cand;
      break;
    }
  }
  const shrinkFit =
    shrinkNode.transform.w <= info.innerW + 0.75 && shrinkNode.transform.h <= info.innerH + 0.75;
  out.push({
    key: 'shrink',
    label: '缩字',
    summary: `字号 ${node.style.size}px → ${shrinkSize}px${shrinkFit ? '，已收进底板' : '，最小字号仍放不下'}`,
    fit: shrinkFit,
    allowed: true,
    reason: shrinkFit ? null : '已缩到最小字号仍放不下，请改换行或调整底板',
  });

  // 3) 加宽底板：这是用户在溢出面板里的显式选择，锁定的底板也可以按确认放大，
  //    只改动这一块底板的尺寸/位置，不触发其它锁定项的自动同步
  const targetW = Math.max(info.plateW, Math.round((info.neededW + 0.5) * 100) / 100);
  const targetH = Math.max(info.plateH, Math.round((info.neededH + 0.5) * 100) / 100);
  out.push({
    key: 'widen',
    label: '加宽底板',
    summary: info.locked
      ? `底板「${info.plateName}」已锁定，确认后按文字放大到 ${targetW}×${targetH}（仅改这一块底板）`
      : `底板 ${info.plateW}×${info.plateH} → ${targetW}×${targetH}`,
    fit: true,
    allowed: true,
    reason: info.locked ? '底板已锁定：加宽属于用户显式确认，只改这一块底板，不做其它同步' : null,
  });
  return { info, options: out };
}

/** 应用指定溢出方案（纯函数，返回新图层数组；预览与确认共用）。 */
export function applyOverflowOption(ctx, layers, textId, key, options = {}) {
  const list = layers || [];
  const info = plateOverflowInfo(list, textId);
  const node = list.find((n) => n.nodeId === textId);
  if (!node || !info.overflow) return list;
  const globalSeed = options.globalSeed;
  if (key === 'wrap') {
    const oldLayout = layoutText(ctx, node, { globalSeed });
    const sx = node.transform.w / Math.max(1, oldLayout.width);
    const innerWIntrinsic = Math.floor(Math.max(20, info.innerW / Math.max(0.05, sx)));
    const patched = patchTextNode(ctx, node, { style: { maxWidth: innerWIntrinsic } }, { globalSeed });
    return syncLinkedPlates(list, list.map((n) => (n.nodeId === textId ? patched : n)));
  }
  if (key === 'shrink') {
    let shrinkNode = node;
    for (let s = Math.floor(node.style.size); s >= 8; s -= 2) {
      const cand = patchTextNode(ctx, node, { style: { size: s } }, { globalSeed });
      if (cand.transform.w <= info.innerW + 0.75 && cand.transform.h <= info.innerH + 0.75) {
        shrinkNode = cand;
        break;
      }
      shrinkNode = cand;
    }
    return syncLinkedPlates(list, list.map((n) => (n.nodeId === textId ? shrinkNode : n)));
  }
  if (key === 'widen') {
    // 锁定的底板也允许按用户确认加宽；后续 syncLinkedPlates 会因尺寸正好等于
    // 文字 + 边距而保留关联，不会把底板判成「被单独拖动」而解除关联
    const plate = list.find((n) => n.nodeId === info.plateId);
    if (!plate) return list;
    const rect = plateRectForText(node, plate);
    return list.map((n) =>
      n.nodeId === plate.nodeId ? { ...n, transform: { ...n.transform, ...rect } } : n
    );
  }
  return list;
}
