// 阶段 03：统一文字测量与绘制 + 六种字形轮廓受限字效
//
// - layoutText：字体就绪后测量字形、行宽与基线；区分自然断行与手动换行；竖排 / 混排 / 缩放 / 倾斜 / 分段错位。
// - 缺字体：resolveFont 给出替代字体，并在 layout.missingFont / measure 中标记。
// - 清空首行或尾行：修剪空行，不留下空行高度。
// - drawTextNode：所有文字统一走同一套字形位置；六种字效在离屏缓冲内以字形为蒙版合成，
//   字外与原图区域不写入；改字后按新字框重算。
import {
  normalizeTypographyFields,
  resolveFont,
  detectFontMissing,
  effectiveFxSeed,
} from '../shared/typography.mjs';

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));

const hexToRgb = (hex) => {
  const clean = String(hex || '').replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgba = (hex, a) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

export function resolveTextColor(value, ref, state) {
  if (ref === 'accent') return state?.accent || '#d8ff2b';
  if (ref === 'titleText') return state?.titleTheme === 'iceVeil' ? '#0f172a' : '#ffffff';
  if (ref === 'paper') return '#f4ecd9';
  if (ref === 'ink') return '#0f172a';
  if (ref === 'red') return '#dc2626';
  return value || '#ffffff';
}

function normalizeStyle(rawStyle) {
  const src = rawStyle && typeof rawStyle === 'object' ? rawStyle : {};
  const ext = normalizeTypographyFields(src);
  const style = {
    ...src,
    ...ext,
    size: clamp(src.size, 8, 600, 48),
    weight: Math.round(clamp(src.weight, 100, 900, 800)),
    letterSpacing: clamp(src.letterSpacing, -20, 80, 0),
    lineHeight: clamp(src.lineHeight, 0.6, 3, 1.15),
    align: ['left', 'center', 'right'].includes(src.align) ? src.align : 'left',
    valign: src.valign === 'middle' ? 'middle' : 'top',
    color: /^#[0-9a-fA-F]{6}$/.test(String(src.color || '')) ? String(src.color) : '#ffffff',
    colorRef: ['accent', 'titleText'].includes(src.colorRef) ? src.colorRef : null,
    opacity: clamp(src.opacity, 0, 1, 1),
    bg: src.bg ? String(src.bg) : null,
    bgRef: src.bgRef === 'accent' ? 'accent' : null,
    bgRadius: clamp(src.bgRadius, 0, 80, 0),
    bgPadX: clamp(src.bgPadX, 0, 120, 0),
    bgPadY: clamp(src.bgPadY, 0, 120, 0),
    bgStripe: src.bgStripe === 'accent' || src.bgStripe === true ? 'accent' : null,
    shadow: src.shadow ? String(src.shadow) : null,
    shadowBlur: clamp(src.shadowBlur, 0, 120, 0),
    shadowY: clamp(src.shadowY, -60, 60, 0),
  };
  return style;
}

const isEffectOn = (fx) =>
  fx.gradient.on || fx.halftone.on || fx.scan.on || fx.ink.on || fx.knockout.on || fx.stroke.on;

/** 字形测量：以「逐字步进 + 字距」统一测量中文、西文与混排，避免不同浏览器的 letterSpacing 差异。 */
function measureChar(ctx, ch, size) {
  const w = ctx.measureText(ch).width;
  if (Number.isFinite(w)) return w;
  return ch === ' ' ? size * 0.32 : size;
}

function measureGlyphs(ctx, text, spacing, size) {
  const glyphs = [];
  for (const ch of [...text]) {
    const w = measureChar(ctx, ch, size);
    glyphs.push({ ch, w });
  }
  let width = 0;
  for (let i = 0; i < glyphs.length; i += 1) {
    glyphs[i].x = width;
    width += glyphs[i].w + spacing;
  }
  if (glyphs.length) width -= spacing;
  return { glyphs, width: Math.max(0, width) };
}

function tokenizeRanges(chars) {
  const ranges = [];
  let start = -1;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i].ch;
    const word = /[A-Za-z0-9_'’\-.]/.test(ch);
    if (word) {
      if (start < 0) start = i;
    } else {
      if (start >= 0) {
        ranges.push([start, i]);
        start = -1;
      }
      ranges.push([i, i + 1]);
    }
  }
  if (start >= 0) ranges.push([start, chars.length]);
  return ranges;
}

function rangeWidth(chars, start, end, spacing) {
  let w = 0;
  for (let i = start; i < end; i += 1) w += chars[i].w + spacing;
  if (end > start) w -= spacing;
  return Math.max(0, w);
}

function trimEmptyManualLines(rawLines) {
  const lines = rawLines.slice();
  let leading = 0;
  let trailing = 0;
  while (lines.length && lines[0].trim() === '') {
    lines.shift();
    leading += 1;
  }
  while (lines.length && lines[lines.length - 1].trim() === '') {
    lines.pop();
    trailing += 1;
  }
  return { lines, emptyTrimmed: leading + trailing > 0, removed: leading + trailing };
}

function wrapHorizontalSegment(ctx, text, maxWidth, spacing, size) {
  const chars = [...text].map((ch) => ({ ch, w: measureChar(ctx, ch, size) }));
  if (!chars.length) return [{ chars: [], width: 0 }];
  if (!(maxWidth > 0)) {
    const { glyphs, width } = measureGlyphs(ctx, text, spacing, size);
    return [{ chars: glyphs.map((g) => ({ ch: g.ch, w: g.w })), width }];
  }
  const ranges = tokenizeRanges(chars);
  const segments = [];
  let cur = [];
  let curW = 0;
  const pushLine = () => {
    segments.push({ chars: cur, width: curW });
    cur = [];
    curW = 0;
  };
  const pushChar = (item) => {
    const add = cur.length ? spacing + item.w : item.w;
    if (maxWidth > 0 && cur.length && curW + add > maxWidth + 0.01) pushLine();
    const add2 = cur.length ? spacing + item.w : item.w;
    cur.push(item);
    curW += add2;
  };
  for (const [start, end] of ranges) {
    const token = chars.slice(start, end);
    const tokenW = rangeWidth(chars, start, end, spacing);
    if (token.length === 1 && token[0].ch === ' ' && !cur.length) continue;
    if (!cur.length && tokenW > maxWidth + 0.01 && token.length > 1) {
      for (const item of token) pushChar(item);
      continue;
    }
    const add = cur.length ? spacing + tokenW : tokenW;
    if (cur.length && curW + add > maxWidth + 0.01) {
      pushLine();
      if (token.length === 1 && token[0].ch === ' ') continue;
      cur = token.slice();
      curW = tokenW;
    } else {
      for (const item of token) cur.push(item);
      curW += add;
    }
  }
  if (cur.length || !segments.length) segments.push({ chars: cur, width: curW });
  return segments;
}

/**
 * 统一测量入口：返回排版布局（字形位置、行宽、基线、字框、缺字体与换行标记）。
 * 返回的 width / height 即节点固有字框（含描边与倾斜安全边距，已应用 scaleX / scaleY）。
 */
export function layoutText(ctx, node, options = {}) {
  const style = normalizeStyle(node?.style);
  const missingCheck = options.isMissing || detectFontMissing;
  const fontInfo = resolveFont(style.font, missingCheck);
  const size = style.size;
  const weight = style.weight;
  const spacing = style.letterSpacing;
  const lineHeight = style.lineHeight;
  const scaleX = style.scaleX;
  const scaleY = style.scaleY;
  const skewTan = Math.tan((style.skew * Math.PI) / 180);
  const fx = style.fx;
  const hasFx = isEffectOn(fx);
  const seed = effectiveFxSeed(style, options.globalSeed, node?.nodeId);

  ctx.save();
  ctx.font = `${weight} ${size}px ${fontInfo.family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // 字体度量：尽量取真实 glyph 上下界，再归一到约 1.12em 的视觉字面。
  const probe = ctx.measureText('Hg国永');
  let rawAsc = Number(probe.fontBoundingBoxAscent);
  let rawDesc = Number(probe.fontBoundingBoxDescent);
  if (!(rawAsc > 0)) rawAsc = size * 0.86;
  if (!(rawDesc > 0)) rawDesc = size * 0.24;
  const natural = rawAsc + rawDesc || size;
  const targetEm = 1.12 * size;
  const ascent = (rawAsc / natural) * targetEm;
  const descent = (rawDesc / natural) * targetEm;

  const strokePad =
    fx.stroke.on && fx.stroke.width > 0
      ? fx.stroke.mode === 'center'
        ? fx.stroke.width / 2
        : fx.stroke.width
      : 0;
  const skewPad = Math.abs(skewTan) * ascent;
  const pad = 2 + strokePad + skewPad;

  const rawLines = String(node?.text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const trimmed = trimEmptyManualLines(rawLines);
  const manualLines = trimmed.lines;
  const emptyTrimmed = trimmed.emptyTrimmed;

  const lineBoxH = size * lineHeight;
  const placeGlyphs = (rawGlyphs, lineStartRawX, topRawY, baseRawY) =>
    rawGlyphs.map((g) => ({
      ch: g.ch,
      x: (pad + lineStartRawX + g.x) * scaleX,
      baseline: (pad + baseRawY) * scaleY,
      width: g.w * scaleX,
    }));

  const layoutLines = [];
  let contentWidth = 0;
  let contentHeight = 0;
  let wrappedLines = 0;
  const vertical = style.vertical;

  if (!manualLines.length || (manualLines.length === 1 && manualLines[0] === '')) {
    // 空文案（或清空首行后为空）：不留空行高度
    ctx.restore();
    return {
      width: Math.max(1, Math.round((pad * 2) * scaleX * 100) / 100),
      height: Math.max(1, Math.round((pad * 2) * scaleY * 100) / 100),
      lines: [],
      glyphs: [],
      size,
      weight,
      family: fontInfo.family,
      fontStack: fontInfo.family,
      fontKey: fontInfo.key,
      fontLabel: fontInfo.label,
      missingFont: fontInfo.missing,
      fallbackKey: fontInfo.fallbackKey,
      fallbackLabel: fontInfo.fallbackLabel,
      scaleX,
      scaleY,
      skewTan,
      vertical,
      lineHeight,
      letterSpacing: spacing,
      align: style.align,
      valign: style.valign,
      fx,
      fxSeed: seed,
      hasFx,
      manualBreaks: 0,
      manualLines: 0,
      wrappedLines: 0,
      wrapped: false,
      emptyTrimmed,
      pad,
      ascent: ascent * scaleY,
      descent: descent * scaleY,
      lineBoxH: lineBoxH * scaleY,
    };
  }

  if (!vertical) {
    let top = 0;
    for (let li = 0; li < manualLines.length; li += 1) {
      const manual = manualLines[li];
      const segments = wrapHorizontalSegment(ctx, manual, style.maxWidth, spacing, size);
      for (let si = 0; si < segments.length; si += 1) {
        const seg = segments[si];
        // 构建该段逐字位置
        const glyphs = [];
        let x = 0;
        for (const item of seg.chars) {
          glyphs.push({ ch: item.ch, x, w: item.w });
          x += item.w + spacing;
        }
        const baseRawY = top + (lineBoxH - (ascent + descent)) / 2 + ascent;
        layoutLines.push({
          text: seg.chars.map((c) => c.ch).join(''),
          width: seg.width,
          height: lineBoxH,
          rawX: 0,
          topRawY: top,
          baseRawY,
          hard: si === 0,
          wrapped: si > 0,
          glyphs,
        });
        if (si > 0) wrappedLines += 1;
        top += lineBoxH;
      }
    }
    contentHeight = top;
    let maxSegW = 0;
    for (const line of layoutLines) maxSegW = Math.max(maxSegW, line.width);
    const stagger = style.stagger;
    for (let i = 0; i < layoutLines.length; i += 1) {
      const line = layoutLines[i];
      let alignX = 0;
      if (style.align === 'center') alignX = (maxSegW - line.width) / 2;
      else if (style.align === 'right') alignX = maxSegW - line.width;
      line.rawX = alignX + i * stagger;
      line.x = (pad + line.rawX) * scaleX;
      line.top = (pad + line.topRawY) * scaleY;
      line.width = line.width * scaleX;
      line.height = line.height * scaleY;
      line.baseline = (pad + line.baseRawY) * scaleY;
      line.glyphs = placeGlyphs(line.glyphs, line.rawX, line.topRawY, line.baseRawY);
      contentWidth = Math.max(contentWidth, line.rawX + line.width / scaleX);
    }
  } else {
    // 竖排：逐字向下排，manual \n 或 maxHeight 自动分成新列；列间距由 lineHeight 控制。
    const cellH = size * 1.04;
    const colStep = size * lineHeight;
    const charAdvance = cellH + spacing;
    const columns = [];
    for (let li = 0; li < manualLines.length; li += 1) {
      const chars = [...manualLines[li]];
      if (!chars.length) {
        columns.push({ chars: [], hard: true, wrapped: false });
        continue;
      }
      if (!(style.maxHeight > 0)) {
        columns.push({ chars: chars.map((ch) => ({ ch, w: measureChar(ctx, ch, size) })), hard: true, wrapped: false });
        continue;
      }
      let col = [];
      let colH = 0;
      let colIdx = 0;
      const flush = () => {
        columns.push({ chars: col, hard: colIdx === 0, wrapped: colIdx > 0 });
        if (colIdx > 0) wrappedLines += 1;
        colIdx += 1;
        col = [];
        colH = 0;
      };
      for (const ch of chars) {
        const item = { ch, w: measureChar(ctx, ch, size) };
        const add = col.length ? charAdvance : cellH;
        if (col.length && colH + add > style.maxHeight + 0.01) flush();
        col.push(item);
        colH += col.length === 1 ? cellH : charAdvance;
      }
      if (col.length || !colIdx) flush();
    }
    let maxColH = 0;
    for (const col of columns) {
      const n = col.chars.length;
      col.height = n ? n * cellH + (n - 1) * spacing : 0;
      maxColH = Math.max(maxColH, col.height);
    }
    const stagger = style.stagger;
    let maxX = 0;
    for (let ci = 0; ci < columns.length; ci += 1) {
      const col = columns[ci];
      const colX = ci * colStep;
      let rawY = 0;
      if (style.valign === 'middle' && maxColH > col.height) rawY = (maxColH - col.height) / 2;
      rawY += ci * stagger;
      const glyphs = [];
      col.chars.forEach((item, idx) => {
        const cellTop = rawY + idx * charAdvance;
        const baselineRaw = cellTop + (cellH - (ascent + descent)) / 2 + ascent;
        // 竖排里的拉丁字母/数字整字旋转 90°（等同整段旋转），CJK 保持正立
        const rotatable = /^[\x21-\x7E]$/.test(item.ch);
        glyphs.push({
          ch: item.ch,
          x: (pad + colX + (size - item.w) / 2) * scaleX,
          baseline: (pad + baselineRaw) * scaleY,
          width: item.w * scaleX,
          ...(rotatable
            ? {
                rotate: Math.PI / 2,
                cx: (pad + colX + size / 2) * scaleX,
                cy: (pad + cellTop + cellH / 2) * scaleY,
              }
            : {}),
        });
      });
      const colWidth = size * scaleX;
      layoutLines.push({
        text: col.chars.map((c) => c.ch).join(''),
        width: colWidth,
        height: (col.chars.length ? col.height : cellH) * scaleY,
        rawX: colX,
        x: (pad + colX) * scaleX,
        top: (pad + rawY) * scaleY,
        baseline: (pad + rawY + (col.chars.length ? (cellH - (ascent + descent)) / 2 + ascent : 0)) * scaleY,
        hard: col.hard,
        wrapped: col.wrapped,
        glyphs,
      });
      contentWidth = Math.max(contentWidth, colX + size);
      contentHeight = Math.max(contentHeight, col.height + (col.chars.length ? 0 : cellH) + ci * stagger);
      maxX = Math.max(maxX, colX + size);
    }
    contentWidth = columns.length ? (columns.length - 1) * colStep + size : 0;
    contentHeight = 0;
    for (let ci = 0; ci < columns.length; ci += 1) {
      const col = columns[ci];
      const h = col.height + (col.chars.length ? 0 : cellH) + ci * stagger;
      contentHeight = Math.max(contentHeight, h);
    }
    if (maxX > contentWidth) contentWidth = maxX;
  }
  ctx.restore();

  const baseW = contentWidth + pad * 2;
  const baseH = contentHeight + pad * 2;
  const width = Math.max(1, Math.round(baseW * scaleX * 100) / 100);
  const height = Math.max(1, Math.round(baseH * scaleY * 100) / 100);
  const allGlyphs = layoutLines.flatMap((line) => line.glyphs);

  return {
    width,
    height,
    lines: layoutLines,
    glyphs: allGlyphs,
    size,
    weight,
    family: fontInfo.family,
    fontStack: fontInfo.family,
    fontKey: fontInfo.key,
    fontLabel: fontInfo.label,
    missingFont: fontInfo.missing,
    fallbackKey: fontInfo.fallbackKey,
    fallbackLabel: fontInfo.fallbackLabel,
    scaleX,
    scaleY,
    skewTan,
    vertical,
    lineHeight,
    letterSpacing: spacing,
    align: style.align,
    valign: style.valign,
    fx,
    fxSeed: seed,
    hasFx,
    manualBreaks: Math.max(0, manualLines.length - 1),
    manualLines: manualLines.length,
    wrappedLines,
    wrapped: wrappedLines > 0,
    emptyTrimmed,
    pad,
    ascent: ascent * scaleY,
    descent: descent * scaleY,
    lineBoxH: lineBoxH * scaleY,
  };
}

/** 兼容阶段 02 的测量入口：返回含 width/height/lines 的布局。 */
export function measureTextIntrinsic(ctx, node, options = {}) {
  return layoutText(ctx, node, options);
}

/** 把实测字框 / 缺字体 / 字效种子写回文字节点的 measure 字段（供落盘与验收）。 */
export function measureNodeSummary(ctx, node, options = {}) {
  const layout = layoutText(ctx, node, options);
  return {
    width: layout.width,
    height: layout.height,
    lines: layout.lines.length,
    manualBreaks: layout.manualBreaks,
    wrapped: layout.wrapped,
    emptyTrimmed: layout.emptyTrimmed,
    vertical: layout.vertical,
    missingFont: layout.missingFont,
    fontKey: layout.fontKey,
    fallbackKey: layout.fallbackKey,
    fxSeed: layout.fxSeed,
    overflow: false,
  };
}

/** 为图层数组内所有文字节点刷新 measure（不修改入参，返回新数组）。 */
export function refreshTextMeasures(layers, ctx, options = {}) {
  return (layers || []).map((node) => {
    if (!node || node.type !== 'text') return node;
    const measure = measureNodeSummary(ctx, node, options);
    return { ...node, measure };
  });
}

/* ── 绘制 ─────────────────────────────────────────────── */

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function paintGlyphs(target, layout, style, { res = 1, mode = 'fill', color = '#ffffff', lineWidth = 1 }) {
  target.save();
  target.font = `${style.weight} ${style.size * res}px ${layout.fontStack}`;
  target.textBaseline = 'alphabetic';
  target.textAlign = 'left';
  const matrix = [layout.scaleX, 0, layout.skewTan * layout.scaleX, layout.scaleY, 0, 0];
  for (const line of layout.lines) {
    for (const glyph of line.glyphs) {
      target.save();
      if (glyph.rotate) {
        // 竖排拉丁：以字格中心旋转 90°，旋转后宽高互换，故按 scaleY/scaleX 还原拉伸
        target.translate(glyph.cx * res, glyph.cy * res);
        target.rotate(glyph.rotate);
        target.scale(layout.scaleY, layout.scaleX);
        target.textAlign = 'center';
        target.textBaseline = 'middle';
      } else {
        target.translate(glyph.x * res, glyph.baseline * res);
        target.transform(...matrix);
      }
      if (mode === 'fill') {
        target.fillStyle = color;
        target.fillText(glyph.ch, 0, 0);
      } else {
        target.strokeStyle = color;
        target.lineWidth = lineWidth * res;
        target.lineJoin = 'round';
        target.lineCap = 'round';
        target.strokeText(glyph.ch, 0, 0);
      }
      target.restore();
    }
  }
  target.restore();
}

function hash2(ix, iy, seed) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ (seed | 0);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x, y, seed) {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2(x0, y0, seed);
  const n10 = hash2(x0 + 1, y0, seed);
  const n01 = hash2(x0, y0 + 1, seed);
  const n11 = hash2(x0 + 1, y0 + 1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function applyInkBleed(bctx, W, H, res, size, strength, seed) {
  const image = bctx.getImageData(0, 0, W, H);
  const data = image.data;
  const alpha0 = new Uint8ClampedArray(W * H);
  for (let i = 0; i < W * H; i += 1) alpha0[i] = data[i * 4 + 3];
  const edgeR = Math.max(1, Math.round(res * 1.4));
  const coarse = Math.max(2, size * res * 0.085);
  const fine = Math.max(1.2, size * res * 0.03);
  const thrEdge = strength * 0.88;
  const thrInk = strength * 0.2;
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : alpha0[y * W + x]);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const idx = y * W + x;
      if (!alpha0[idx]) continue;
      const edge =
        at(x - edgeR, y) < 72 ||
        at(x + edgeR, y) < 72 ||
        at(x, y - edgeR) < 72 ||
        at(x, y + edgeR) < 72;
      const n1 = valueNoise(x / coarse, y / coarse, seed);
      const n2 = valueNoise(x / fine, y / fine, seed + 101);
      const n = n1 * 0.68 + n2 * 0.32;
      if (edge ? n < thrEdge : n < thrInk) {
        data[idx * 4 + 3] = 0;
      }
    }
  }
  bctx.putImageData(image, 0, 0);
}

function buildDotPattern(ctx, tile, radius, color = '#ffffff') {
  const canvas = makeCanvas(tile, tile);
  const pctx = canvas.getContext('2d');
  pctx.fillStyle = color;
  pctx.beginPath();
  pctx.arc(tile / 2, tile / 2, radius, 0, Math.PI * 2);
  pctx.fill();
  return ctx.createPattern(canvas, 'repeat');
}

const fxCache = new Map();
const FX_CACHE_LIMIT = 24;

function cachedEffectsCanvas(key, build) {
  if (fxCache.has(key)) {
    const hit = fxCache.get(key);
    fxCache.delete(key);
    fxCache.set(key, hit);
    return hit;
  }
  const canvas = build();
  fxCache.set(key, canvas);
  if (fxCache.size > FX_CACHE_LIMIT) {
    const first = fxCache.keys().next().value;
    fxCache.delete(first);
  }
  return canvas;
}

function renderEffectsCanvas(layout, style, color, res) {
  const W = Math.max(1, Math.ceil(layout.width * res));
  const H = Math.max(1, Math.ceil(layout.height * res));
  const fx = style.fx;
  const glyphCanvas = makeCanvas(W, H);
  const gctx = glyphCanvas.getContext('2d');
  paintGlyphs(gctx, layout, style, { res, mode: 'fill', color: '#ffffff' });

  // 1. 渐变 / 底色（source-in 保留字形 alpha）
  gctx.save();
  gctx.globalCompositeOperation = 'source-in';
  if (fx.gradient.on) {
    const rad = (fx.gradient.angle * Math.PI) / 180;
    const cx = W / 2;
    const cy = H / 2;
    const len = (Math.abs(Math.cos(rad)) * W + Math.abs(Math.sin(rad)) * H) / 2;
    const dx = Math.cos(rad) * len;
    const dy = Math.sin(rad) * len;
    const grad = gctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
    grad.addColorStop(0, fx.gradient.from);
    grad.addColorStop(1, fx.gradient.to);
    gctx.fillStyle = grad;
  } else {
    gctx.fillStyle = color;
  }
  gctx.fillRect(0, 0, W, H);
  gctx.restore();

  // 2. 网点：点阵以半透明叠加在字形上（保留字形可读性，240px 缩略下仍成颗粒而不是噪点）
  if (fx.halftone.on) {
    const tile = Math.max(4, Math.round(fx.halftone.size * 1.6 * res));
    const radius = Math.max(1, fx.halftone.size * 0.52 * res);
    const pattern = buildDotPattern(gctx, tile, radius, fx.halftone.color);
    gctx.save();
    gctx.globalCompositeOperation = 'source-atop';
    gctx.globalAlpha = 0.62;
    gctx.translate(W / 2, H / 2);
    gctx.rotate((fx.halftone.angle * Math.PI) / 180);
    gctx.fillStyle = pattern;
    gctx.fillRect(-W * 2, -H * 2, W * 4, H * 4);
    gctx.restore();
  }

  // 3. 扫描纹：彩色细纹叠加在字形内部（source-atop），方向由 angle 控制
  if (fx.scan.on) {
    const gap = Math.max(2, fx.scan.gap) * res;
    const thick = Math.max(0.6, fx.scan.thickness) * res;
    gctx.save();
    gctx.globalCompositeOperation = 'source-atop';
    gctx.globalAlpha = 0.85;
    gctx.fillStyle = fx.scan.color;
    gctx.translate(W / 2, H / 2);
    gctx.rotate((fx.scan.angle * Math.PI) / 180);
    const span = Math.hypot(W, H) + gap * 2;
    for (let y = -span; y <= span; y += gap) {
      gctx.fillRect(-span, y, span * 2, thick);
    }
    gctx.restore();
  }

  // 4. 破墨：按种子在字形边缘与内部做确定性侵蚀，只删除字形像素
  if (fx.ink.on) {
    applyInkBleed(gctx, W, H, res, style.size, fx.ink.strength, layout.fxSeed);
  }

  // 5. 局部镂空：destination-out 在字形上挖空，露出下方原图 / 底色
  if (fx.knockout.on) {
    const k = fx.knockout;
    gctx.save();
    gctx.globalCompositeOperation = 'destination-out';
    gctx.fillStyle = '#000000';
    const cx = W / 2;
    const cy = (H * k.pos) / 100;
    gctx.translate(cx, cy);
    if (k.shape === 'circle') {
      gctx.beginPath();
      gctx.arc(0, 0, (Math.min(W, H) * k.size) / 200, 0, Math.PI * 2);
      gctx.fill();
    } else if (k.shape === 'slash') {
      gctx.rotate(((k.angle + 35) * Math.PI) / 180);
      const lw = Math.max(2, (Math.min(W, H) * k.size) / 100);
      const len = Math.hypot(W, H) * 2;
      gctx.fillRect(-len, -lw / 2, len * 2, lw);
    } else {
      gctx.rotate((k.angle * Math.PI) / 180);
      // 带宽按字号百分比（默认 8% ≈ 字高 6%–10%），边缘 1–2px 羽化，避免硬边切断字腹
      const lw = Math.max(1, ((style.size || H) * res * k.size) / 100);
      const len = Math.hypot(W, H) * 2;
      const feather = Math.min(2 * res, lw / 3);
      const grad = gctx.createLinearGradient(0, -lw / 2, 0, lw / 2);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(feather / lw, 'rgba(0,0,0,1)');
      grad.addColorStop(1 - feather / lw, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      gctx.fillStyle = grad;
      gctx.fillRect(-len, -lw / 2, len * 2, lw);
    }
    gctx.restore();
  }

  // 6. 独立描边：outside = 只保留字形外侧半环；center = 居中描边叠在字面上
  let finalCanvas = glyphCanvas;
  if (fx.stroke.on && fx.stroke.width > 0) {
    const strokeCanvas = makeCanvas(W, H);
    const sctx = strokeCanvas.getContext('2d');
    if (fx.stroke.mode === 'center') {
      paintGlyphs(sctx, layout, style, { res, mode: 'stroke', color: fx.stroke.color, lineWidth: fx.stroke.width });
    } else {
      paintGlyphs(sctx, layout, style, {
        res,
        mode: 'stroke',
        color: fx.stroke.color,
        lineWidth: fx.stroke.width * 2,
      });
      // 抹去内侧一半，只留下轮廓外侧
      sctx.globalCompositeOperation = 'destination-out';
      paintGlyphs(sctx, layout, style, { res, mode: 'fill', color: '#000000' });
    }
    finalCanvas = makeCanvas(W, H);
    const fctx = finalCanvas.getContext('2d');
    if (fx.stroke.mode === 'outside') {
      fctx.drawImage(strokeCanvas, 0, 0);
      fctx.drawImage(glyphCanvas, 0, 0);
    } else {
      fctx.drawImage(glyphCanvas, 0, 0);
      fctx.drawImage(strokeCanvas, 0, 0);
    }
  }
  return finalCanvas;
}

/**
 * 绘制文字节点：调用方已把坐标变换到节点包围盒（左上为 0,0，宽高 = transform.w/h）。
 * 兼容阶段 02 的底框 / 纸条底纹 / 阴影；文字本体统一走 layoutText 的字形位置。
 */
export function drawTextNode(ctx, node, state, layoutInput = null) {
  const style = normalizeStyle(node.style);
  const layout = layoutInput || layoutText(ctx, node, { globalSeed: state?.seed });
  const color = resolveTextColor(style.color, style.colorRef, state);
  const w = node.transform.w;
  const h = node.transform.h;

  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);

  if (style.bg || style.bgRef) {
    const bg = resolveTextColor(style.bg, style.bgRef, state);
    const padX = Number(style.bgPadX) || 0;
    const padY = Number(style.bgPadY) || 0;
    ctx.save();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(-padX, -padY, w + padX * 2, h + padY * 2, Number(style.bgRadius) || 0);
    ctx.fill();
    ctx.restore();
  }
  if (style.bgStripe) {
    ctx.save();
    ctx.fillStyle = rgba(state?.accent || '#d8ff2b', 0.24);
    ctx.fillRect(w * 0.04, h * 0.76, w * 0.92, h * 0.28);
    ctx.restore();
  }

  if (style.shadow && (style.shadowBlur || style.shadowY)) {
    ctx.shadowColor = style.shadow;
    ctx.shadowBlur = Number(style.shadowBlur) || 0;
    ctx.shadowOffsetY = Number(style.shadowY) || 0;
  }

  if (!layout.lines.length) {
    ctx.restore();
    return layout;
  }

  // 把固有字框映射到图层包围盒（外层矩阵已包含节点旋转与祖先分组变换）
  const sx = w / Math.max(1, layout.width);
  const sy = h / Math.max(1, layout.height);
  ctx.translate(w / 2, h / 2);
  ctx.scale(sx, sy);
  ctx.translate(-layout.width / 2, -layout.height / 2);

  const transform = ctx.getTransform();
  const worldScale = Math.hypot(transform.a, transform.b) || 1;
  let res = clamp(worldScale * sx, 1.5, 2.5);
  if (layout.width * layout.height * res * res > 5e6) res = 1;

  if (!layout.hasFx && !style.fx.stroke.on) {
    // 纯文字快速路径：逐字定位，无离屏开销
    ctx.save();
    ctx.font = `${style.weight} ${style.size}px ${layout.fontStack}`;
    ctx.fillStyle = color;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const matrix = [layout.scaleX, 0, layout.skewTan * layout.scaleX, layout.scaleY, 0, 0];
    for (const glyph of layout.glyphs) {
      ctx.save();
      if (glyph.rotate) {
        ctx.translate(glyph.cx, glyph.cy);
        ctx.rotate(glyph.rotate);
        ctx.scale(layout.scaleY, layout.scaleX);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      } else {
        ctx.translate(glyph.x, glyph.baseline);
        ctx.transform(...matrix);
      }
      ctx.fillText(glyph.ch, 0, 0);
      ctx.restore();
    }
    ctx.restore();
  } else {
    const cacheKey = JSON.stringify([
      node.text,
      color,
      layout.width,
      layout.height,
      layout.fxSeed,
      Math.round(res * 100) / 100,
      style.font,
      style.size,
      style.weight,
      style.letterSpacing,
      style.lineHeight,
      style.scaleX,
      style.scaleY,
      style.skew,
      style.vertical,
      style.stagger,
      style.maxWidth,
      style.maxHeight,
      style.align,
      style.valign,
      style.fx,
    ]);
    const canvas = cachedEffectsCanvas(cacheKey, () => renderEffectsCanvas(layout, style, color, res));
    ctx.drawImage(canvas, 0, 0, layout.width, layout.height);
  }
  ctx.restore();
  return layout;
}

/** 清空离线字效缓存（字体或种子环境变化时调用）。 */
export function clearTextRenderCache() {
  fxCache.clear();
}
