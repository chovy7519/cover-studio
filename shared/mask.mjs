// 阶段 05：主体蒙版（灰度蒙版 → 二值 RLE）与画笔手修的纯函数工具
//
// 蒙版约定（engine.masks[]）：
// {
//   maskId, format: 'cover-studio.mask', formatVersion: 1,
//   assetId, assetVersion,            // 对应原图素材（换图即失配）
//   width, height, orientation,       // 原图像素尺寸与方向，用于核对回传蒙版
//   gridWidth, gridHeight, cellSize,  // 网格分辨率（格宽 = 原图像素 / gridWidth）
//   runs: [n0, n1, n2, ...],          // 从「空」开始的交替游程，总和 = gridWidth * gridHeight
//   coverage,                         // 选中格数 / 总格数
//   source: 'external' | 'brush' | 'seed',
//   createdAt
// }
// 图层通过 node.maskId 引用蒙版；渲染时蒙版与原图共用同一裁切变换。

export const MASK_FORMAT = 'cover-studio.mask';
export const MASK_FORMAT_VERSION = 1;
export const MASK_GRID_MAX = 320;
export const MASK_GRID_MIN = 8;

const SAFE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/;

export const isMaskId = (value) => typeof value === 'string' && SAFE_ID_PATTERN.test(value);

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));

export function orientationOf(width, height) {
  const w = num(width, 0);
  const h = num(height, 0);
  if (!(w > 0 && h > 0)) return 'unknown';
  if (Math.abs(w - h) <= Math.max(w, h) * 0.02) return 'square';
  return w > h ? 'landscape' : 'portrait';
}

export function newMaskId(prefix = 'msk') {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`.slice(0, 40);
}

/** 游程 → 0/1 单元数组。非法游程直接返回空蒙版，避免渲染被坏数据拖死。 */
export function decodeMask(mask) {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  const cells = new Uint8Array(gw * gh);
  const runs = Array.isArray(mask?.runs) ? mask.runs : [];
  let index = 0;
  let value = 0;
  for (const raw of runs) {
    const length = Math.max(0, Math.round(num(raw, 0)));
    const end = Math.min(cells.length, index + length);
    if (value && end > index) cells.fill(1, index, end);
    index = end;
    // 游程始终交替：即使长度为 0 也要翻转，否则后续游程会整体错位
    value = value ? 0 : 1;
    if (index >= cells.length) break;
  }
  return cells;
}

/** 0/1 单元数组 → 游程（以「空」起头；首格为选中时先补一个 0 游程）。 */
export function encodeMask(cells) {
  const list = Array.from(cells || []);
  if (!list.length) return [0];
  const runs = [];
  let value = list[0] ? 1 : 0;
  if (value) runs.push(0);
  let count = 0;
  for (const cell of list) {
    const bit = cell ? 1 : 0;
    if (bit === value) {
      count += 1;
      continue;
    }
    runs.push(count);
    value = bit;
    count = 1;
  }
  runs.push(count);
  return runs;
}

export function maskCoverage(mask) {
  const cells = decodeMask(mask);
  if (!cells.length) return 0;
  let on = 0;
  for (const cell of cells) if (cell) on += 1;
  return Math.round((on / cells.length) * 10000) / 10000;
}

/** 选中区域在原图像素坐标中的包围盒（无选中时返回 null）。 */
export function maskBounds(mask) {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  const cells = decodeMask(mask);
  const width = num(mask?.width, gw);
  const height = num(mask?.height, gh);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let gy = 0; gy < gh; gy += 1) {
    for (let gx = 0; gx < gw; gx += 1) {
      if (!cells[gy * gw + gx]) continue;
      if (gx < minX) minX = gx;
      if (gy < minY) minY = gy;
      if (gx > maxX) maxX = gx;
      if (gy > maxY) maxY = gy;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const cellW = width / gw;
  const cellH = height / gh;
  return {
    x: Math.round(minX * cellW),
    y: Math.round(minY * cellH),
    w: Math.round((maxX - minX + 1) * cellW),
    h: Math.round((maxY - minY + 1) * cellH),
  };
}

/** 原图像素坐标 → 蒙版取值（用于验收比对：某点是否被前景遮挡）。 */
export function maskAtPoint(mask, px, py) {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  const width = Math.max(1, num(mask?.width, gw));
  const height = Math.max(1, num(mask?.height, gh));
  const gx = Math.floor((num(px, 0) / width) * gw);
  const gy = Math.floor((num(py, 0) / height) * gh);
  if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) return 0;
  return decodeMask(mask)[gy * gw + gx] ? 1 : 0;
}

function cellAt(mask, gx, gy) {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) return 0;
  return decodeMask(mask)[gy * gw + gx] ? 1 : 0;
}

/** 画圆刷：points/radius 使用「原图像素」坐标，返回新的游程蒙版。 */
export function brushMask(mask, { points = [], radius = 24, mode = 'add' } = {}) {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  const width = Math.max(1, num(mask?.width, gw));
  const height = Math.max(1, num(mask?.height, gh));
  const cells = decodeMask(mask);
  const cellW = width / gw;
  const cellH = height / gh;
  const r = Math.max(0, num(radius, 24));
  const paint = mode === 'erase' ? 0 : 1;
  for (const point of points || []) {
    const px = num(point?.x, NaN);
    const py = num(point?.y, NaN);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    const gx = px / cellW;
    const gy = py / cellH;
    const rgx = Math.max(0.6, r / cellW);
    const rgy = Math.max(0.6, r / cellH);
    const x0 = Math.max(0, Math.floor(gx - rgx));
    const x1 = Math.min(gw - 1, Math.ceil(gx + rgx));
    const y0 = Math.max(0, Math.floor(gy - rgy));
    const y1 = Math.min(gh - 1, Math.ceil(gy + rgy));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const cx = (x + 0.5 - gx) / rgx;
        const cy = (y + 0.5 - gy) / rgy;
        if (cx * cx + cy * cy > 1) continue;
        cells[y * gw + x] = paint;
      }
    }
  }
  return finalizeMask({ ...mask, runs: encodeMask(cells) });
}

/** 用矩形区域（原图像素）填充/清空，用于样例与「补回一根伞绳」这类手修。 */
export function fillMaskRect(mask, rect, mode = 'add') {
  const gw = Math.max(1, Math.round(num(mask?.gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(mask?.gridHeight, 1)));
  const width = Math.max(1, num(mask?.width, gw));
  const height = Math.max(1, num(mask?.height, gh));
  const cells = decodeMask(mask);
  const cellW = width / gw;
  const cellH = height / gh;
  const x0 = Math.max(0, Math.floor(num(rect?.x, 0) / cellW));
  const y0 = Math.max(0, Math.floor(num(rect?.y, 0) / cellH));
  const x1 = Math.min(gw - 1, Math.ceil((num(rect?.x, 0) + num(rect?.w, 0)) / cellW) - 1);
  const y1 = Math.min(gh - 1, Math.ceil((num(rect?.y, 0) + num(rect?.h, 0)) / cellH) - 1);
  const paint = mode === 'erase' ? 0 : 1;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) cells[y * gw + x] = paint;
  }
  return finalizeMask({ ...mask, runs: encodeMask(cells) });
}

/**
 * 外部灰度蒙版 → 二值蒙版：gray 为 0–255 的亮度数组（长度 = gw * gh），
 * 低于阈值的像素视为前景（外部分割工具通常输出「白=主体」或「黑=主体」，
 * 由 invert 显式指定，避免凭猜）。
 */
export function maskFromGrayGrid({ gray, gridWidth, gridHeight, threshold = 128, invert = false, meta = {} } = {}) {
  const gw = Math.max(1, Math.round(num(gridWidth, 1)));
  const gh = Math.max(1, Math.round(num(gridHeight, 1)));
  const cells = new Uint8Array(gw * gh);
  const src = gray || [];
  for (let i = 0; i < cells.length; i += 1) {
    const value = clamp(src[i], 0, 255, 0);
    const on = invert ? value >= threshold : value < threshold;
    cells[i] = on ? 1 : 0;
  }
  return finalizeMask({
    ...meta,
    gridWidth: gw,
    gridHeight: gh,
    runs: encodeMask(cells),
    source: meta.source || 'external',
  });
}

export function finalizeMask(raw) {
  const gridWidth = Math.round(clamp(raw?.gridWidth, MASK_GRID_MIN, MASK_GRID_MAX, 96));
  const gridHeight = Math.round(clamp(raw?.gridHeight, MASK_GRID_MIN, MASK_GRID_MAX, 96));
  const width = Math.round(clamp(raw?.width, 1, 8192, gridWidth));
  const height = Math.round(clamp(raw?.height, 1, 8192, gridHeight));
  const source = Array.isArray(raw?.runs) ? raw.runs : [];
  const total0 = gridWidth * gridHeight;
  const runs = [];
  let total = 0;
  for (const value of source) {
    const length = Math.max(0, Math.round(num(value, 0)));
    if (length === 0) {
      // 零长游程也要保留，否则交替关系整体错位（选中区会被读成未选中）
      runs.push(0);
      continue;
    }
    const take = Math.min(length, total0 - total);
    if (!take) break;
    runs.push(take);
    total += take;
    if (total >= total0) break;
  }
  if (total < total0) {
    if (runs.length % 2 === 1) runs.push(0);
    runs.push(total0 - total);
  }
  if (!runs.length) runs.push(total0);
  const mask = {
    format: MASK_FORMAT,
    formatVersion: MASK_FORMAT_VERSION,
    maskId: isMaskId(raw?.maskId) ? raw.maskId : newMaskId(),
    assetId: isMaskId(raw?.assetId) ? raw.assetId : null,
    assetVersion: Math.round(clamp(raw?.assetVersion, 1, 1e6, 1)),
    width,
    height,
    orientation: ['landscape', 'portrait', 'square'].includes(raw?.orientation)
      ? raw.orientation
      : orientationOf(width, height),
    gridWidth,
    gridHeight,
    cellSize: Math.round((width / gridWidth) * 100) / 100,
    runs,
    source: ['external', 'brush', 'seed'].includes(raw?.source) ? raw.source : 'external',
    createdAt: typeof raw?.createdAt === 'string' ? raw.createdAt : null,
  };
  mask.coverage = maskCoverage(mask);
  return mask;
}

export function normalizeMask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isMaskId(raw.maskId)) return null;
  if (raw.format && raw.format !== MASK_FORMAT) return null;
  if (raw.formatVersion !== undefined && Number(raw.formatVersion) !== MASK_FORMAT_VERSION) return null;
  const mask = finalizeMask(raw);
  mask.maskId = raw.maskId;
  return mask;
}

export function normalizeMasks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw.slice(0, 24)) {
    const mask = normalizeMask(item);
    if (!mask || seen.has(mask.maskId)) continue;
    seen.add(mask.maskId);
    out.push(mask);
  }
  return out;
}

/** 空蒙版（全透明）：新接线时作为画笔起点。 */
export function emptyMask({ assetId, assetVersion = 1, width, height, gridWidth = 96 } = {}) {
  const gw = Math.round(clamp(gridWidth, MASK_GRID_MIN, MASK_GRID_MAX, 96));
  const gh = Math.max(MASK_GRID_MIN, Math.round((gw * num(height, 1)) / Math.max(1, num(width, 1))));
  return finalizeMask({
    assetId,
    assetVersion,
    width,
    height,
    gridWidth: gw,
    gridHeight: gh,
    runs: [gw * gh],
    source: 'brush',
  });
}

/** 用若干矩形（原图像素）直接生成蒙版，供样例与验收固定用例使用。 */
export function maskFromRegions({ assetId, assetVersion = 1, width, height, gridWidth = 96, regions = [] } = {}) {
  const gw = Math.round(clamp(gridWidth, MASK_GRID_MIN, MASK_GRID_MAX, 96));
  const gh = Math.max(MASK_GRID_MIN, Math.round((gw * num(height, 1)) / Math.max(1, num(width, 1))));
  const base = finalizeMask({
    assetId,
    assetVersion,
    width,
    height,
    gridWidth: gw,
    gridHeight: gh,
    runs: [gw * gh],
    source: 'seed',
  });
  let mask = base;
  for (const region of regions) mask = fillMaskRect(mask, region, 'add');
  return { ...mask, source: 'seed' };
}

/** 蒙版与目标原图核对：素材 ID、版本、尺寸、方向任一不符都要让创作者重选。 */
export function validateMaskForImage(mask, image) {
  const issues = [];
  if (!mask || typeof mask !== 'object') {
    return { ok: false, issues: ['蒙版数据无法解析'], reason: '蒙版数据无法解析' };
  }
  if (!image || !image.assetId) {
    return { ok: false, issues: ['缺少目标原图'], reason: '缺少目标原图' };
  }
  if (mask.assetId && mask.assetId !== image.assetId) {
    issues.push(`蒙版标记的原图为 ${mask.assetId}，当前图层引用 ${image.assetId}`);
  }
  if (Number(mask.assetVersion) && Number(image.version) && Number(mask.assetVersion) !== Number(image.version)) {
    issues.push(`蒙版基于素材 v${mask.assetVersion}，当前图层为 v${image.version}`);
  }
  const mw = Number(mask.width);
  const mh = Number(mask.height);
  const iw = Number(image.width);
  const ih = Number(image.height);
  if (mw > 0 && mw !== iw) issues.push(`蒙版宽 ${mw}px 与原图 ${iw}px 不一致`);
  if (mh > 0 && mh !== ih) issues.push(`蒙版高 ${mh}px 与原图 ${ih}px 不一致`);
  if (mask.orientation && image.width && image.height) {
    const expected = orientationOf(iw, ih);
    if (mask.orientation !== expected) issues.push(`蒙版方向 ${mask.orientation} 与原图 ${expected} 不一致`);
  }
  return {
    ok: issues.length === 0,
    issues,
    reason: issues.length ? issues.join('；') : '',
  };
}
