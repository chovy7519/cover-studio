// 阶段 04：自动设计的共用工具（字体近似测量、版式图元、取景与主体保护区映射）
// 浏览器端会传入基于 text-render 的精确测量函数；Node 端使用与实际排版接近的近似测量。

export const PALETTE = {
  ink: '#0b1220',
  inkSoft: '#111b2c',
  paper: '#f4ecd9',
  mist: '#eef4f7',
  white: '#ffffff',
  muted: '#cbd5e1',
  accent: '#d8ff2b',
  cyan: '#7fe7d9',
  red: '#dc2626',
};

const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
export const clamp = (v, min, max, fb) => Math.min(max, Math.max(min, num(v, fb)));
export const r2 = (v) => Math.round(Number(v) * 100) / 100;
export const r0 = (v) => Math.round(Number(v));

/* ── 近似测量（Node 端与浏览器端一致的回退） ─────────── */

function charWidth(ch, size, font, weight) {
  if (ch === ' ') return size * (font === 'mono' ? 0.34 : 0.28);
  const code = ch.codePointAt(0);
  if (code >= 0x2e80 || ch === '·' || ch === '—' || ch === '“' || ch === '”') return size;
  if (font === 'mono') return size * 0.6;
  const bold = weight >= 800 ? 1.02 : 1;
  if (/[A-Z]/.test(ch)) return size * 0.68 * bold;
  if (/[0-9]/.test(ch)) return size * 0.58 * bold;
  if (/[a-z]/.test(ch)) return size * 0.54 * bold;
  if (/[.,:;'!|]/.test(ch)) return size * 0.28;
  if (/[/\\-]/.test(ch)) return size * 0.36;
  if (/[%&@#]/.test(ch)) return size * 0.82;
  return size * 0.56 * bold;
}

/** 与 text-render 的 layoutText 对齐的近似字框：返回包含 2px 安全边距的宽高。 */
export function defaultMeasure(text, style = {}) {
  const size = Number(style.size) || 48;
  const weight = Number(style.weight) || 800;
  const font = style.font || 'display';
  const spacing = Number(style.letterSpacing) || 0;
  const lineHeight = Number(style.lineHeight) || 1.15;
  const sx = clamp(style.scaleX, 0.5, 2.5, 1);
  const sy = clamp(style.scaleY, 0.5, 2.5, 1);
  const skew = clamp(style.skew, -30, 30, 0);
  const pad = 2 + Math.abs(Math.tan((skew * Math.PI) / 180)) * size * 0.9;
  const rawLines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  while (rawLines.length && rawLines[0].trim() === '') rawLines.shift();
  while (rawLines.length && rawLines[rawLines.length - 1].trim() === '') rawLines.pop();
  if (!rawLines.length) return { width: Math.max(1, pad * 2 * sx), height: Math.max(1, pad * 2 * sy) };

  if (style.vertical) {
    const cellH = size * 1.04;
    const colStep = size * lineHeight;
    const maxHeight = Number(style.maxHeight) || 0;
    const cols = [];
    for (const raw of rawLines) {
      const chars = [...raw];
      if (!(maxHeight > 0)) {
        cols.push(chars.length ? chars.length * cellH + (chars.length - 1) * spacing : 0);
        continue;
      }
      let n = 0;
      let h = 0;
      for (const ch of chars) {
        const add = n ? cellH + spacing : cellH;
        if (n && h + add > maxHeight + 0.01) {
          cols.push(h);
          n = 1;
          h = cellH;
        } else {
          h += add;
          n += 1;
        }
      }
      if (n) cols.push(h);
    }
    const contentW = cols.length ? (cols.length - 1) * colStep + size : 0;
    const contentH = Math.max(0, ...cols);
    return { width: Math.max(1, r2((contentW + pad * 2) * sx)), height: Math.max(1, r2((contentH + pad * 2) * sy)) };
  }

  const maxWidth = Number(style.maxWidth) || 0;
  const widths = [];
  for (const raw of rawLines) {
    const chars = [...raw];
    if (!(maxWidth > 0)) {
      const w = chars.reduce((s, ch) => s + charWidth(ch, size, font, weight), 0) + Math.max(0, chars.length - 1) * spacing;
      widths.push(w);
      continue;
    }
    let n = 0;
    let curW = 0;
    for (const ch of chars) {
      const cw = charWidth(ch, size, font, weight);
      const add = n ? spacing + cw : cw;
      if (n && curW + add > maxWidth + 0.01) {
        widths.push(curW);
        n = 1;
        curW = cw;
      } else {
        n += 1;
        curW += add;
      }
    }
    if (n) widths.push(curW);
  }
  const contentW = widths.length ? Math.max(...widths) : 0;
  const contentH = widths.length * size * lineHeight;
  return { width: Math.max(1, r2((contentW + pad * 2) * sx)), height: Math.max(1, r2((contentH + pad * 2) * sy)) };
}

/** 以字体实际尺寸适配标题：在 maxW / maxH 内求可容纳的最大字号（自然换行）。 */
export function fitText(measure, text, baseStyle, { maxW, maxH, startSize, minSize = 24, allowWrap = true }) {
  const hiStart = Math.max(minSize, Math.round(startSize));
  const min = Math.max(8, Math.round(minSize));
  const trySize = (size) => {
    const style = { ...baseStyle, size, maxWidth: allowWrap ? Math.round(maxW) : 0 };
    const box = measure(text, style);
    const ok = box.width <= maxW + 0.6 && box.height <= maxH + 0.6;
    return { style, box, ok };
  };
  let top = trySize(hiStart);
  if (top.ok) return { ...top, fit: true, maxWidth: allowWrap ? Math.round(maxW) : 0 };
  let lo = min;
  let hi = hiStart;
  let best = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const res = trySize(mid);
    if (res.ok) {
      best = res;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best) return { ...best, fit: true, maxWidth: allowWrap ? Math.round(maxW) : 0 };
  const lowest = trySize(min);
  return { ...lowest, fit: false, maxWidth: allowWrap ? Math.round(maxW) : 0 };
}

/* ── 图元构造（未规范化，交给 normalizeLayers） ───────── */

export function makeShape(nodeId, { role = 'shape', name = '形状', kind = 'rect', x, y, w, h, rotate = 0, style = {}, locked = false, text = '' }) {
  return {
    nodeId,
    parentId: null,
    type: 'shape',
    role,
    name,
    visible: true,
    locked,
    text,
    transform: { x: r2(x), y: r2(y), w: r2(Math.max(1, w)), h: r2(Math.max(1, h)), rotate },
    style: { kind, ...style },
  };
}

export function makeImage(nodeId, { role = 'image', name = '图片', asset, x, y, w, h, style = {}, locked = false }) {
  return {
    nodeId,
    parentId: null,
    type: 'image',
    role,
    name,
    visible: true,
    locked,
    assetId: asset.assetId,
    version: asset.version || 1,
    builtinId: asset.builtinId && asset.builtinId === asset.assetId ? asset.builtinId : null,
    transform: { x: r2(x), y: r2(y), w: r2(Math.max(1, w)), h: r2(Math.max(1, h)), rotate: 0 },
    style: { fit: 'cover', zoom: 1, offsetX: 0.5, offsetY: 0.5, ...style },
  };
}

/** 构造文字节点：measure 为 (text, style) => {width,height}，返回实测字框。 */
export function makeText(measure, nodeId, { role = 'text', name = '文字', text, x, y, style = {}, locked = false, align = 'left', rotate = 0 }) {
  const box = measure(text, style);
  let px = x;
  if (align === 'center') px = x - box.width / 2;
  else if (align === 'right') px = x - box.width;
  return {
    nodeId,
    parentId: null,
    type: 'text',
    role,
    name,
    visible: true,
    locked,
    text: String(text ?? ''),
    transform: { x: r2(px), y: r2(y), w: Math.max(1, r2(box.width)), h: Math.max(1, r2(box.height)), rotate },
    style: { font: 'display', weight: 900, color: '#ffffff', align: 'left', lineHeight: 1.12, ...style },
  };
}

const unionOf = (nodes) => {
  const xs1 = nodes.map((n) => n.transform.x);
  const ys1 = nodes.map((n) => n.transform.y);
  const xs2 = nodes.map((n) => n.transform.x + n.transform.w);
  const ys2 = nodes.map((n) => n.transform.y + n.transform.h);
  const x = Math.min(...xs1);
  const y = Math.min(...ys1);
  return { x: r2(x), y: r2(y), w: r2(Math.max(1, Math.max(...xs2) - x)), h: r2(Math.max(1, Math.max(...ys2) - y)) };
};

/** 生成一个分组及子节点（子节点坐标沿用根坐标系；分组 rotate 固定为 0）。 */
export function makeGroup(nodeId, name, children) {
  const box = unionOf(children);
  const group = {
    nodeId,
    parentId: null,
    type: 'group',
    role: 'group',
    name,
    visible: true,
    locked: false,
    transform: { ...box, rotate: 0 },
    style: {},
  };
  return [group, ...children.map((c) => ({ ...c, parentId: nodeId }))];
}

/** 文字 + 关联纸条底板（复用阶段 03 的 plateId / platePad 约定）。 */
export function makePlateText(measure, { textId, plateId, role, name, text, x, y, style, padX = 40, padY = 30, align = 'left', plateStyle = {} }) {
  const textNode = makeText(measure, textId, {
    role,
    name,
    text,
    x,
    y,
    style: { ...style, plateId, platePadX: padX, platePadY: padY },
    align,
  });
  // 居中/右对齐时先按无对齐计算，再平移 textNode 到正确锚点
  if (align !== 'left') {
    const dx = align === 'center' ? x - (textNode.transform.x + textNode.transform.w / 2) : x - (textNode.transform.x + textNode.transform.w);
    textNode.transform.x = r2(textNode.transform.x + dx);
  }
  const plateNode = makeShape(plateId, {
    role: 'paper',
    name: '标题纸条',
    kind: 'paper',
    x: textNode.transform.x - padX,
    y: textNode.transform.y - padY,
    w: textNode.transform.w + padX * 2,
    h: textNode.transform.h + padY * 2,
    style: { fill: PALETTE.paper, radius: 6, opacity: 0.98, shadow: '#000000', shadowBlur: 30, shadowY: 12, ...plateStyle },
  });
  return [plateNode, textNode];
}

/* ── 取景、主体保护区域与遮挡判定 ─────────────────────── */

/** 图片节点在画布上的可见源图矩形（仅 cover 模式；与 layer-renderer 的公式一致）。 */
export function visibleSourceRect(box, img, style = {}) {
  const zoom = Number(style.zoom) || 1;
  const base = Math.max(box.w / img.width, box.h / img.height) * zoom;
  const visW = Math.min(img.width, box.w / base);
  const visH = Math.min(img.height, box.h / base);
  const sx = Math.max(0, (img.width - visW) * clamp(style.offsetX, 0, 1, 0.5));
  const sy = Math.max(0, (img.height - visH) * clamp(style.offsetY, 0, 1, 0.5));
  return { x: sx, y: sy, w: visW, h: visH, base };
}

/** 把源图区域映射到画布坐标。 */
export function sourceToCanvas(box, img, style = {}, src) {
  const { x: sx, y: sy, base } = visibleSourceRect(box, img, style);
  return {
    x: box.x + (src.x - sx) * base,
    y: box.y + (src.y - sy) * base,
    w: src.w * base,
    h: src.h * base,
  };
}

export function regionsBounds(regions, img, pad = 0) {
  if (!regions?.length) return null;
  const x1 = Math.min(...regions.map((r) => r.x));
  const y1 = Math.min(...regions.map((r) => r.y));
  const x2 = Math.max(...regions.map((r) => r.x + r.w));
  const y2 = Math.max(...regions.map((r) => r.y + r.h));
  return {
    x: Math.max(0, x1 - pad),
    y: Math.max(0, y1 - pad),
    w: Math.min(img.width, x2 + pad) - Math.max(0, x1 - pad),
    h: Math.min(img.height, y2 + pad) - Math.max(0, y1 - pad),
  };
}

/**
 * 为给定图片框选择 cover 取景参数：
 * - 有保护区时保证全部区域完整入镜（必要时从 preferredZoom 退到 1）；
 * - 无法容纳时返回 possible:false，并给出原因供筛选。
 */
export function chooseImageStyle(box, img, { regions = [], preferredZoom = 1, focusX = 0.5, focusY = 0.5, padding = 0 } = {}) {
  if (!img || !(img.width > 0)) return { style: { zoom: preferredZoom, offsetX: focusX, offsetY: focusY }, possible: true };
  if (!regions.length) return { style: { zoom: preferredZoom, offsetX: focusX, offsetY: focusY }, possible: true };
  const req = regionsBounds(regions, img, padding);
  const tries = [preferredZoom, 1].filter((z, i, arr) => z >= 1 && arr.indexOf(z) === i);
  let lastVis = null;
  for (const zoom of tries) {
    const base = Math.max(box.w / img.width, box.h / img.height) * zoom;
    const visW = Math.min(img.width, box.w / base);
    const visH = Math.min(img.height, box.h / base);
    lastVis = { w: visW, h: visH };
    if (visW + 0.6 < req.w || visH + 0.6 < req.h) continue;
    const cx = req.x + req.w / 2;
    const cy = req.y + req.h / 2;
    const sx = clamp(cx - visW / 2, 0, Math.max(0, img.width - visW));
    const sy = clamp(cy - visH / 2, 0, Math.max(0, img.height - visH));
    const offsetX = img.width > visW ? sx / (img.width - visW) : 0.5;
    const offsetY = img.height > visH ? sy / (img.height - visH) : 0.5;
    const style = { zoom, offsetX: r2(clamp(offsetX, 0, 1, 0.5)), offsetY: r2(clamp(offsetY, 0, 1, 0.5)) };
    const vis = visibleSourceRect(box, img, style);
    const allIn = regions.every((r) => r.x >= vis.x - 0.75 && r.y >= vis.y - 0.75 && r.x + r.w <= vis.x + vis.w + 0.75 && r.y + r.h <= vis.y + vis.h + 0.75);
    if (allIn) return { style, possible: true, visible: vis };
  }
  const vis = visibleSourceRect(box, img, { zoom: 1, offsetX: focusX, offsetY: focusY });
  return {
    style: { zoom: 1, offsetX: clamp(focusX, 0, 1, 0.5), offsetY: clamp(focusY, 0, 1, 0.5) },
    possible: false,
    visible: vis,
    reason: `取景可见源图仅 ${Math.round(lastVis?.w || vis.w)}×${Math.round(lastVis?.h || vis.h)}px，放不下主体保护区 ${Math.round(req.w)}×${Math.round(req.h)}px`,
  };
}

export function rectIntersect(a, b, tol = 1) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 - x1 > tol && y2 - y1 > tol;
}

/** 简单确定性伪随机（按种子派生），用于小幅版式变化，保证重复生成可复现。 */
export function seededRandom(seed, salt = '') {
  let h = 2166136261 >>> 0;
  const str = `${seed}:${salt}`;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    h >>>= 0;
    return h / 4294967296;
  };
}
