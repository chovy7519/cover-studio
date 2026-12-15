// 阶段 02：图层树、几何变换与标题同步的纯函数工具（浏览器与服务端共用）
//
// 节点约定（aspect.layers 自底向上绘制）：
// { nodeId, parentId, type: 'group'|'image'|'text'|'shape', role, name,
//   visible, locked, transform: { x, y, w, rotate }, style: {}, text: {}, ... }
// - text/shape 的 transform 语义为「围绕中心缩放后定位包围盒左上角」；
// - image 的 transform 语义为「中心落在 (x+w/2, y+h/2) 的图片框」；
// - group 不参与绘制，变换作用于子节点局部坐标。

import {
  normalizeTypographyFields,
  normalizeTextMeasure,
} from './typography.mjs';

const SAFE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/;

export const NODE_TYPES = ['group', 'image', 'text', 'shape'];
export const TITLE_ROLES = ['kicker', 'title-1', 'title-2', 'subtitle', 'seal', 'watermark', 'seriesName', 'mainTitle'];

export const isNodeId = (value) => typeof value === 'string' && SAFE_ID_PATTERN.test(value);
const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));
const str = (value, max = 400) => (typeof value === 'string' ? value.slice(0, max) : '');
const hexColor = (value, fallback = '#ffffff') =>
  /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? String(value) : fallback;

/* ── 几何 ─────────────────────────────────────────────── */

export function identity() {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

export function multiply(m, n) {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

export function invert(m) {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return identity();
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

export function applyPoint(m, x, y) {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

export function applyVector(m, x, y) {
  return { x: m.a * x + m.c * y, y: m.b * x + m.d * y };
}

export function nodeLocalMatrix(node) {
  const t = node.transform || {};
  const x = num(t.x, 0);
  const y = num(t.y, 0);
  const w = Math.max(1, num(t.w, 1));
  const h = Math.max(1, num(t.h, 1));
  const r = (num(t.rotate, 0) * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (node.type === 'group') {
    // 分组的局部矩阵在旋转为 0 时为单位阵：子节点局部坐标与父坐标一致
    return {
      a: cos,
      b: sin,
      c: -sin,
      d: cos,
      e: cx - cos * cx + sin * cy,
      f: cy - sin * cx - cos * cy,
    };
  }
  return {
    a: cos,
    b: sin,
    c: -sin,
    d: cos,
    e: cx - cos * (w / 2) + sin * (h / 2),
    f: cy - sin * (w / 2) - cos * (h / 2),
  };
}

export function buildTree(layers) {
  const byId = new Map();
  const childrenOf = new Map();
  for (const node of layers || []) byId.set(node.nodeId, node);
  for (const node of layers || []) {
    const pid = node.parentId && byId.has(node.parentId) && node.parentId !== node.nodeId ? node.parentId : null;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(node.nodeId);
  }
  return { byId, childrenOf };
}

function ancestorsOf(tree, nodeId) {
  const list = [];
  let cur = tree.byId.get(nodeId);
  const guard = new Set();
  while (cur && cur.parentId && tree.byId.has(cur.parentId) && !guard.has(cur.parentId)) {
    guard.add(cur.parentId);
    list.push(cur.parentId);
    cur = tree.byId.get(cur.parentId);
  }
  return list;
}

export function worldMatrixOf(tree, nodeId) {
  let m = identity();
  if (!tree.byId.has(nodeId)) return m;
  const chain = ancestorsOf(tree, nodeId).reverse();
  for (const id of chain) m = multiply(m, nodeLocalMatrix(tree.byId.get(id)));
  return multiply(m, nodeLocalMatrix(tree.byId.get(nodeId)));
}

/** 节点是否被锁定（自身锁定或任一级祖先分组锁定）。 */
export function isLocked(layers, nodeId) {
  const tree = buildTree(layers);
  const node = tree.byId.get(nodeId);
  if (!node) return false;
  if (node.locked) return true;
  return ancestorsOf(tree, nodeId).some((id) => tree.byId.get(id)?.locked);
}

/** 拆分父组是否会带动锁定的子项，返回被锁定的子项 ID 列表。 */
export function lockedDescendants(layers, nodeId) {
  const tree = buildTree(layers);
  const out = [];
  const walk = (id) => {
    for (const childId of tree.childrenOf.get(id) || []) {
      const child = tree.byId.get(childId);
      if (!child) continue;
      if (child.locked) out.push(childId);
      walk(childId);
    }
  };
  walk(nodeId);
  return out;
}

export function expandSelection(layers, selection) {
  const tree = buildTree(layers);
  const out = [];
  const seen = new Set();
  const add = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  const walk = (id) => {
    add(id);
    for (const childId of tree.childrenOf.get(id) || []) walk(childId);
  };
  for (const id of selection || []) if (tree.byId.has(id)) walk(id);
  return out;
}

/** 在给定世界矩阵链下计算节点的世界包围盒（四角取极值）。 */
export function boundsOf(node, worldM) {
  const m = worldM || identity();
  return boundsWithMatrix(node, m);
}

function boundsWithMatrix(node, matrixToWorld) {
  const local = nodeLocalMatrix(node);
  const m = multiply(matrixToWorld, local);
  const w = num(node.transform?.w, 100);
  const h = num(node.transform?.h, 40);
  const pts = [
    applyPoint(m, 0, 0),
    applyPoint(m, w, 0),
    applyPoint(m, w, h),
    applyPoint(m, 0, h),
  ];
  return boundsFromPoints(pts);
}

export function boundsFromPoints(pts) {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const width = Math.max(1, Math.max(...xs) - x);
  const height = Math.max(1, Math.max(...ys) - y);
  return { x, y, width, height, cx: x + width / 2, cy: y + height / 2 };
}

/** 节点在画布世界坐标中的包围盒；分组取全部子节点并集。 */
export function worldBounds(layers, nodeId) {
  const tree = buildTree(layers);
  const node = tree.byId.get(nodeId);
  if (!node) return null;
  const entries = [];
  const walk = (id, parentMatrix) => {
    const current = tree.byId.get(id);
    if (!current) return;
    const m = multiply(parentMatrix, nodeLocalMatrix(current));
    if (current.type === 'group') {
      const kids = tree.childrenOf.get(id) || [];
      if (kids.length) {
        kids.forEach((cid) => walk(cid, m));
        return;
      }
      entries.push({ node: current, bounds: boundsWithMatrix(current, parentMatrix) });
      return;
    }
    entries.push({ node: current, bounds: boundsWithMatrix(current, parentMatrix) });
  };
  walk(nodeId, identity());
  const pts = [];
  for (const e of entries) {
    if (e.node.type === 'group') continue;
    const m = worldMatrixOf(tree, e.node.nodeId);
    const w = num(e.node.transform?.w, 1);
    const h = num(e.node.transform?.h, 1);
    pts.push(applyPoint(m, 0, 0), applyPoint(m, w, 0), applyPoint(m, w, h), applyPoint(m, 0, h));
  }
  if (!pts.length) {
    const m = worldMatrixOf(tree, nodeId);
    return boundsWithMatrix(node, identity());
  }
  return boundsFromPoints(pts);
}

/** 命中测试：返回世界坐标下最上层（数组末尾优先）包含该点的节点 ID。 */
export function hitTest(layers, px, py, tolerance = 0) {
  const tree = buildTree(layers);
  for (let i = layers.length - 1; i >= 0; i -= 1) {
    const node = layers[i];
    if (!node || node.type === 'group' || node.visible === false) continue;
    const m = invert(worldMatrixOf(tree, node.nodeId));
    const p = applyPoint(m, px, py);
    const w = num(node.transform?.w, 0);
    const h = num(node.transform?.h, 0);
    if (p.x >= -tolerance && p.y >= -tolerance && p.x <= w + tolerance && p.y <= h + tolerance) {
      return node.nodeId;
    }
  }
  return null;
}

/* ── 规范化 ───────────────────────────────────────────── */

const BG_REFS = ['accent', 'ink', 'paper', 'red', null];

export function normalizeTransform(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    x: clamp(src.x, -20000, 20000, 0),
    y: clamp(src.y, -20000, 20000, 0),
    w: clamp(src.w, 1, 20000, 100),
    h: clamp(src.h, 1, 20000, 40),
    rotate: clamp(src.rotate, -360, 360, 0),
  };
}

function normalizeTextStyle(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ext = normalizeTypographyFields(src);
  return {
    ...ext,
    font: ext.font,
    size: clamp(src.size, 8, 600, 48),
    weight: Math.round(clamp(src.weight, 100, 900, 800)),
    color: hexColor(src.color, '#ffffff'),
    colorRef: ['accent', 'titleText'].includes(src.colorRef) ? src.colorRef : null,
    align: ['left', 'center', 'right'].includes(src.align) ? src.align : 'left',
    valign: src.valign === 'middle' ? 'middle' : 'top',
    letterSpacing: clamp(src.letterSpacing, -20, 80, 0),
    lineHeight: clamp(src.lineHeight, 0.6, 3, 1.15),
    bg: src.bg ? hexColor(src.bg) : null,
    bgRef: src.bgRef === 'accent' ? 'accent' : null,
    bgRadius: clamp(src.bgRadius, 0, 80, 0),
    bgPadX: clamp(src.bgPadX, 0, 120, 0),
    bgPadY: clamp(src.bgPadY, 0, 120, 0),
    bgStripe: ['accent'].includes(src.bgStripe) || src.bgStripe === true ? 'accent' : null,
    shadow: src.shadow ? hexColor(src.shadow, '#000000') : null,
    shadowBlur: clamp(src.shadowBlur, 0, 120, 0),
    shadowY: clamp(src.shadowY, -60, 60, 0),
    opacity: clamp(src.opacity, 0, 1, 1),
  };
}

function normalizeShapeStyle(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    kind: ['rect', 'paper', 'mist', 'postmark', 'badge', 'veil'].includes(src.kind) ? src.kind : 'rect',
    theme: src.theme === 'iceVeil' ? 'iceVeil' : 'darkScrim',
    fill: src.fill ? hexColor(src.fill) : '#1a2233',
    fillRef: ['accent', 'paper', 'ink'].includes(src.fillRef) ? src.fillRef : null,
    opacity: clamp(src.opacity, 0, 1, 1),
    radius: clamp(src.radius, 0, 400, 0),
    stroke: src.stroke ? hexColor(src.stroke) : null,
    strokeRef: src.strokeRef === 'accent' ? 'accent' : null,
    strokeWidth: clamp(src.strokeWidth, 0, 40, 0),
    dashed: asBoolCheck(src.dashed, false),
    lineHeight: clamp(src.lineHeight, 0.55, 1.4, 0.72),
    shadow: src.shadow ? hexColor(src.shadow, '#000000') : null,
    shadowBlur: clamp(src.shadowBlur, 0, 120, 24),
    shadowY: clamp(src.shadowY, -60, 60, 10),
    textColor: hexColor(src.textColor, '#1f2937'),
    textSize: clamp(src.textSize, 8, 300, 22),
    rotate: clamp(src.rotate, -180, 180, 0),
  };
}

function normalizeImageStyle(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    zoom: clamp(src.zoom, 0.2, 4, 1),
    offsetY: clamp(src.offsetY, 0, 1, 0.5),
    offsetX: clamp(src.offsetX, 0, 1, 0.5),
    fit: src.fit === 'contain' ? 'contain' : 'cover',
    flipH: asBoolCheck(src.flipH, false),
    flipV: asBoolCheck(src.flipV, false),
    brightness: clamp(src.brightness, 0.2, 2, 1),
    contrast: clamp(src.contrast, 0.2, 2, 1),
    saturation: clamp(src.saturation, 0, 2, 1),
    opacity: clamp(src.opacity, 0, 1, 1),
    radius: clamp(src.radius, 0, 400, 0),
    borderColor: src.borderColor ? hexColor(src.borderColor, '#ffffff') : null,
    borderWidth: clamp(src.borderWidth, 0, 40, 0),
    outline: asBoolCheck(src.outline, false),
  };
}

function asBoolCheck(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** 阶段 05：外部艺术字关联信息（保留对应原文，文案变更后标记 stale）。 */
export function normalizeArtText(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    sourceNodeId: isNodeId(raw.sourceNodeId) ? raw.sourceNodeId : null,
    sourceText: str(raw.sourceText, 400),
    stale: raw.stale === true,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : null,
  };
}

function normalizeAssetHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(-6)) {
    if (!item || !isNodeId(item.assetId)) continue;
    out.push({ assetId: item.assetId, version: Math.round(clamp(item.version, 1, 1e6, 1)) });
  }
  return out;
}

export function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isNodeId(raw.nodeId)) return null;
  if (!NODE_TYPES.includes(raw.type)) return null;
  const type = raw.type;
  const node = {
    nodeId: raw.nodeId,
    parentId: isNodeId(raw.parentId) && raw.parentId !== raw.nodeId ? raw.parentId : null,
    type,
    role: str(raw.role, 40) || type,
    name: str(raw.name, 80) || type,
    visible: raw.visible !== false,
    locked: raw.locked === true,
    transform: normalizeTransform(raw.transform),
  };
  if (type === 'image') {
    node.assetId = isNodeId(raw.assetId) ? raw.assetId : null;
    node.version = raw.assetId ? Math.round(clamp(raw.version, 1, 1e6, 1)) : null;
    node.builtinId = raw.builtinId && raw.builtinId === raw.assetId ? raw.builtinId : null;
    node.style = normalizeImageStyle(raw.style);
    node.maskId = isNodeId(raw.maskId) ? raw.maskId : null;
    node.assetHistory = normalizeAssetHistory(raw.assetHistory);
    const artText = normalizeArtText(raw.artText);
    if (artText) node.artText = artText;
  } else if (type === 'text') {
    node.text = str(raw.text, 2000);
    node.style = normalizeTextStyle(raw.style);
    const measure = normalizeTextMeasure(raw.measure);
    node.measure = measure;
    node.overflow = measure ? measure.overflow : raw.overflow === true;
  } else if (type === 'shape') {
    node.text = str(raw.text, 200);
    node.style = normalizeShapeStyle(raw.style);
  } else {
    node.style = {};
  }
  return node;
}

const MAX_LAYERS = 200;

export function normalizeLayers(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw.slice(0, MAX_LAYERS)) {
    const node = normalizeNode(item);
    if (!node || seen.has(node.nodeId)) continue;
    seen.add(node.nodeId);
    out.push(node);
  }
  const ids = new Set(out.map((n) => n.nodeId));
  for (const node of out) {
    if (!node.parentId || !ids.has(node.parentId)) node.parentId = null;
  }
  // 打断环：遇到自身为祖先的节点，将其提升为根节点
  for (const node of out) {
    const visited = new Set([node.nodeId]);
    let cur = node;
    while (cur.parentId) {
      if (visited.has(cur.parentId)) {
        node.parentId = null;
        break;
      }
      visited.add(cur.parentId);
      cur = out.find((n) => n.nodeId === cur.parentId);
      if (!cur) break;
    }
  }
  // 仅允许 group 作为父节点
  const groupIds = new Set(out.filter((n) => n.type === 'group').map((n) => n.nodeId));
  for (const node of out) {
    if (node.parentId && !groupIds.has(node.parentId)) node.parentId = null;
  }
  // 关联底板必须指向存在的 shape 节点（不能指向自身或文字）
  const shapes = new Map(out.filter((n) => n.type === 'shape').map((n) => [n.nodeId, n]));
  for (const node of out) {
    if (node.type !== 'text' || !node.style?.plateId) continue;
    const pid = node.style.plateId;
    if (pid === node.nodeId || !shapes.has(pid)) {
      node.style.plateId = null;
    }
  }
  return out;
}

export function validateLayers(layers, assetIndex, maskIndex) {
  const errors = [];
  if (!Array.isArray(layers)) return ['layers 必须是数组'];
  if (layers.length > MAX_LAYERS) errors.push(`layers 超过 ${MAX_LAYERS} 个节点`);
  const ids = new Set();
  for (const node of layers) {
    if (!isNodeId(node?.nodeId)) errors.push('图层 nodeId 不合法');
    else if (ids.has(node.nodeId)) errors.push(`图层 nodeId 重复：${node.nodeId}`);
    else ids.add(node.nodeId);
  }
  for (const node of layers) {
    if (node.parentId) {
      if (!ids.has(node.parentId)) errors.push(`图层 ${node.nodeId} 的 parentId 不存在`);
      else if (node.parentId === node.nodeId) errors.push(`图层 ${node.nodeId} 不能以自身为父级`);
    }
    if (node.type === 'image') {
      if (!isNodeId(node.assetId)) {
        errors.push(`图片图层 ${node.nodeId} 缺少 assetId`);
      } else if (assetIndex && !assetIndex.has(`${node.assetId}@${node.version}`)) {
        errors.push(`图片图层 ${node.nodeId} 引用的素材 ${node.assetId}@${node.version} 不在 assets 中`);
      }
      if (node.maskId && maskIndex && !maskIndex.has(node.maskId)) {
        errors.push(`图片图层 ${node.nodeId} 引用的蒙版 ${node.maskId} 不在 masks 中`);
      }
    }
    if (node.type === 'text' && node.style?.plateId) {
      if (!ids.has(node.style.plateId)) {
        errors.push(`文字图层 ${node.nodeId} 的关联底板 ${node.style.plateId} 不存在`);
      } else {
        const plate = layers.find((n) => n.nodeId === node.style.plateId);
        if (plate && plate.type !== 'shape') {
          errors.push(`文字图层 ${node.nodeId} 的关联底板 ${node.style.plateId} 不是形状图层`);
        }
      }
    }
  }
  return errors;
}

/* ── 变换与编辑操作（均返回新 layers 数组，不修改入参） ───────── */

const round2 = (value) => Math.round(Number(value) * 100) / 100;
const normDeg = (deg) => {
  let d = ((Number(deg) + 180) % 360 + 360) % 360 - 180;
  if (Math.abs(d + 180) < 1e-6) d = 180;
  return round2(d);
};

export function cloneLayers(layers) {
  return JSON.parse(JSON.stringify(layers || []));
}

function parentWorldMatrix(tree, node) {
  return node.parentId && tree.byId.has(node.parentId) ? worldMatrixOf(tree, node.parentId) : identity();
}

/** 去掉已包含祖先的选中项，只操作最外层节点，避免父子被重复变换。 */
export function rootSelection(layers, ids) {
  const tree = buildTree(layers);
  const set = new Set((ids || []).filter((id) => tree.byId.has(id)));
  const out = [];
  for (const id of set) {
    let cur = tree.byId.get(id);
    let hasSelectedAncestor = false;
    const guard = new Set();
    while (cur?.parentId && !guard.has(cur.parentId)) {
      guard.add(cur.parentId);
      if (set.has(cur.parentId)) {
        hasSelectedAncestor = true;
        break;
      }
      cur = tree.byId.get(cur.parentId);
    }
    if (!hasSelectedAncestor) out.push(id);
  }
  return out;
}

function transformFromLocalMatrix(node, local) {
  const { a, b, c, d, e, f } = local;
  const w = node.transform.w;
  const h = node.transform.h;
  const rotate = normDeg((Math.atan2(b, a) * 180) / Math.PI);
  if (node.type === 'group') {
    let cx = node.transform.x + w / 2;
    let cy = node.transform.y + h / 2;
    const det = (1 - a) * (1 - d) - b * c;
    if (Math.abs(det) > 1e-6) {
      cx = ((1 - d) * e + c * f) / det;
      cy = (b * e + (1 - a) * f) / det;
    } else {
      cx += e;
      cy += f;
    }
    return { ...node.transform, x: round2(cx - w / 2), y: round2(cy - h / 2), rotate };
  }
  const cx = e + a * (w / 2) + c * (h / 2);
  const cy = f + b * (w / 2) + d * (h / 2);
  return { ...node.transform, x: round2(cx - w / 2), y: round2(cy - h / 2), rotate };
}

export function moveNodes(layers, ids, dx, dy) {
  const tree = buildTree(layers);
  const targets = new Set(rootSelection(layers, ids));
  return layers.map((node) => {
    if (!targets.has(node.nodeId)) return node;
    const inv = invert(parentWorldMatrix(tree, node));
    const d = applyVector(inv, dx, dy);
    return {
      ...node,
      transform: {
        ...node.transform,
        x: round2(node.transform.x + d.x),
        y: round2(node.transform.y + d.y),
      },
    };
  });
}

export function rotateNodes(layers, ids, deltaDeg, pivot = null) {
  const tree = buildTree(layers);
  const roots = rootSelection(layers, ids);
  if (!roots.length) return layers;
  let center = pivot;
  if (!center) {
    const pts = [];
    for (const id of roots) {
      const b = worldBounds(layers, id);
      if (b) pts.push({ x: b.cx, y: b.cy });
    }
    if (!pts.length) return layers;
    center = {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
  }
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rot = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  const toOrigin = { a: 1, b: 0, c: 0, d: 1, e: -center.x, f: -center.y };
  const back = { a: 1, b: 0, c: 0, d: 1, e: center.x, f: center.y };
  const delta = multiply(multiply(back, rot), toOrigin);
  const set = new Set(roots);
  return layers.map((node) => {
    if (!set.has(node.nodeId)) return node;
    const parent = parentWorldMatrix(tree, node);
    const world = multiply(parent, nodeLocalMatrix(node));
    const nextWorld = multiply(delta, world);
    const local = multiply(invert(parent), nextWorld);
    return { ...node, transform: transformFromLocalMatrix(node, local) };
  });
}

/**
 * 拖拽缩放手柄：handle 为 nw / ne / se / sw，point 为画布世界坐标。
 */
export function resizeNodeToPointer(layers, id, handle, point, keepAspect = false) {
  const tree = buildTree(layers);
  const node = tree.byId.get(id);
  if (!node || node.type === 'group') return layers;
  const parent = parentWorldMatrix(tree, node);
  const local = nodeLocalMatrix(node);
  const world = multiply(parent, local);
  const box = node.transform;
  const p = applyPoint(invert(world), point.x, point.y);
  const xs = { nw: 0, sw: 0, ne: 1, se: 1 };
  const ys = { nw: 0, ne: 0, sw: 1, se: 1 };
  const sx = xs[handle] ?? 1;
  const sy = ys[handle] ?? 1;
  const minSize = 12;
  let w = sx ? Math.max(minSize, p.x) : Math.max(minSize, box.w - p.x);
  let h = sy ? Math.max(minSize, p.y) : Math.max(minSize, box.h - p.y);
  if (keepAspect) {
    const ratio = box.w / box.h;
    if (w / h > ratio) h = w / ratio;
    else w = h * ratio;
  }
  const fixedOld = { x: sx ? 0 : box.w, y: sy ? 0 : box.h };
  const fixedNew = { x: sx ? 0 : w, y: sy ? 0 : h };
  const anchorWorld = applyPoint(world, fixedOld.x, fixedOld.y);
  const anchorParent = applyPoint(invert(parent), anchorWorld.x, anchorWorld.y);
  const r = { a: local.a, b: local.b, c: local.c, d: local.d };
  const offset = applyVector(r, fixedNew.x - w / 2, fixedNew.y - h / 2);
  const center = { x: anchorParent.x - offset.x, y: anchorParent.y - offset.y };
  return layers.map((item) =>
    item.nodeId === id
      ? {
          ...item,
          transform: {
            ...item.transform,
            x: round2(center.x - w / 2),
            y: round2(center.y - h / 2),
            w: round2(w),
            h: round2(h),
          },
        }
      : item
  );
}

export function alignNodes(layers, ids, mode) {
  const roots = rootSelection(layers, ids);
  if (!roots.length) return layers;
  const boundsList = roots.map((id) => ({ id, b: worldBounds(layers, id) })).filter((x) => x.b);
  if (!boundsList.length) return layers;
  const union = boundsFromPoints(
    boundsList.flatMap(({ b }) => [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x + b.width, y: b.y + b.height },
      { x: b.x, y: b.y + b.height },
    ])
  );
  let next = layers;
  for (const { id, b } of boundsList) {
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = union.x - b.x;
    else if (mode === 'right') dx = union.x + union.width - (b.x + b.width);
    else if (mode === 'hcenter') dx = union.cx - b.cx;
    else if (mode === 'top') dy = union.y - b.y;
    else if (mode === 'bottom') dy = union.y + union.height - (b.y + b.height);
    else if (mode === 'vcenter') dy = union.cy - b.cy;
    if (dx || dy) next = moveNodes(next, [id], dx, dy);
  }
  return next;
}

export function reorderNode(layers, id, dir) {
  const tree = buildTree(layers);
  const node = tree.byId.get(id);
  if (!node) return layers;
  const siblings = layers.filter((n) => (n.parentId || null) === (node.parentId || null));
  const order = siblings.map((n) => n.nodeId);
  const pos = order.indexOf(id);
  const swapPos = pos + (dir < 0 ? -1 : 1);
  if (swapPos < 0 || swapPos >= order.length) return layers;
  const swapId = order[swapPos];
  const next = layers.slice();
  const i = next.findIndex((n) => n.nodeId === id);
  const j = next.findIndex((n) => n.nodeId === swapId);
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function patchNode(layers, id, patch) {
  return layers.map((node) => (node.nodeId === id ? { ...node, ...patch } : node));
}

export function patchNodeStyle(layers, id, patch) {
  return layers.map((node) =>
    node.nodeId === id ? { ...node, style: { ...(node.style || {}), ...patch } } : node
  );
}

export function patchNodeTransform(layers, id, patch) {
  return layers.map((node) =>
    node.nodeId === id ? { ...node, transform: { ...node.transform, ...patch } } : node
  );
}

export function createGroup(layers, ids, groupId, name = '分组') {
  const roots = rootSelection(layers, ids);
  if (roots.length < 1) return { layers, groupId: null };
  const bounds = roots.map((id) => worldBounds(layers, id)).filter(Boolean);
  if (!bounds.length) return { layers, groupId: null };
  const union = boundsFromPoints(
    bounds.flatMap((b) => [
      { x: b.x, y: b.y },
      { x: b.x + b.width, y: b.y },
      { x: b.x + b.width, y: b.y + b.height },
      { x: b.x, y: b.y + b.height },
    ])
  );
  const tree = buildTree(layers);
  const topIndex = Math.max(...roots.map((id) => layers.findIndex((n) => n.nodeId === id)));
  const group = {
    nodeId: groupId,
    parentId: null,
    type: 'group',
    role: 'group',
    name,
    visible: true,
    locked: false,
    transform: { x: round2(union.x), y: round2(union.y), w: round2(union.width), h: round2(union.height), rotate: 0 },
    style: {},
  };
  const set = new Set(roots);
  const next = layers.map((node) => {
    if (!set.has(node.nodeId)) return node;
    // 若直接父级也包含在选区里，则保持原父级，仅顶层节点挂到新组
    const directParentInSet = node.parentId && set.has(node.parentId) && tree.byId.has(node.parentId);
    return directParentInSet ? node : { ...node, parentId: groupId };
  });
  const insertAt = Math.min(next.length, topIndex + 1);
  next.splice(insertAt, 0, group);
  return { layers: next, groupId };
}

/** 拆组：把分组的直接子节点烘焙到分组的父坐标系，画面坐标保持不变。 */
export function ungroupNodes(layers, groupId) {
  const tree = buildTree(layers);
  const group = tree.byId.get(groupId);
  if (!group || group.type !== 'group') return { layers, released: [] };
  const parent = parentWorldMatrix(tree, group);
  const gMatrix = multiply(parent, nodeLocalMatrix(group));
  const released = tree.childrenOf.get(groupId) || [];
  const set = new Set(released);
  const next = [];
  for (const node of layers) {
    if (node.nodeId === groupId) continue;
    if (!set.has(node.nodeId)) {
      next.push(node);
      continue;
    }
    const newLocal = multiply(invert(parent), multiply(gMatrix, nodeLocalMatrix(node)));
    next.push({
      ...node,
      parentId: group.parentId || null,
      transform: transformFromLocalMatrix(node, newLocal),
    });
  }
  return { layers: next, released };
}

export function deleteNodes(layers, ids) {
  const set = new Set(expandSelection(layers, ids));
  return layers.filter((node) => !set.has(node.nodeId));
}

/** 同步标题时的目标收集：按 role 匹配，锁定 / 缺失 / 不唯一都跳过并给出原因。 */
export function planTitleSync(targetLayers, role, newText) {
  const matches = (targetLayers || []).filter((n) => n.type === 'text' && n.role === role);
  if (matches.length === 0) return { status: 'missing', reason: `缺少角色为「${role}」的标题` };
  if (matches.length > 1) {
    return { status: 'ambiguous', reason: `角色「${role}」匹配到 ${matches.length} 个标题，无法确定同步对象` };
  }
  const node = matches[0];
  if (isLocked(targetLayers, node.nodeId)) {
    return { status: 'locked', reason: `标题「${node.name || node.nodeId}」已锁定`, nodeId: node.nodeId };
  }
  return {
    status: 'matched',
    nodeId: node.nodeId,
    name: node.name || node.nodeId,
    before: node.text,
    after: newText,
  };
}

export function applyTitleSync(targetLayers, nodeId, newText) {
  return patchNode(targetLayers, nodeId, { text: newText });
}

/* ── 阶段 03：关联底板联动与溢出标记 ─────────────────── */

/** 按文字的当前包围盒 + 边距计算底板应有的位置与尺寸（保留底板自身旋转角度）。 */
export function plateRectForText(textNode, plateNode) {
  const t = textNode.transform || {};
  const p = plateNode?.transform || {};
  const padX = Number(textNode.style?.platePadX) || 0;
  const padY = Number(textNode.style?.platePadY) || 0;
  const w = round2(Math.max(1, num(t.w, 1) + padX * 2));
  const h = round2(Math.max(1, num(t.h, 1) + padY * 2));
  if (Math.abs(num(p.rotate, 0)) < 0.001) {
    return { x: round2(num(t.x, 0) - padX), y: round2(num(t.y, 0) - padY), w, h };
  }
  const cx = num(t.x, 0) + num(t.w, 1) / 2;
  const cy = num(t.y, 0) + num(t.h, 1) / 2;
  return { x: round2(cx - w / 2), y: round2(cy - h / 2), w, h };
}

/**
 * 文字改动后同步关联底板：
 * - 关联底板随文字位置与字框留出边距；
 * - 底板自身被直接拖动/缩放时视为「拆开」，解除关联并保持原位；
 * - 已锁定（或位于锁定分组内）的底板保持原位，不跟随；
 * - 底板与文字需在同一父坐标系下才联动。
 */
export function syncLinkedPlates(beforeLayers, afterLayers) {
  const before = new Map((beforeLayers || []).map((n) => [n.nodeId, n]));
  const next = (afterLayers || []).map((n) => ({ ...n, style: n.style ? { ...n.style } : n.style }));
  const indexOf = new Map(next.map((n, i) => [n.nodeId, i]));

  // 1. 底板被直接修改（文字未变）→ 解除关联
  for (const node of next) {
    if (node.type !== 'text' || !node.style?.plateId) continue;
    const b = before.get(node.nodeId);
    const plate = next[indexOf.get(node.style.plateId)];
    const bp = before.get(node.style.plateId);
    if (!b || !plate || !bp || b.style?.plateId !== node.style.plateId) continue;
    const sameText =
      b.text === node.text &&
      JSON.stringify(b.style) === JSON.stringify(node.style) &&
      JSON.stringify(b.transform) === JSON.stringify(node.transform);
    const plateMoved = JSON.stringify(bp.transform) !== JSON.stringify(plate.transform);
    if (sameText && plateMoved) {
      // 若底板正好处于文字 + 边距应有的位置（例如显式加宽方案），仍保持关联
      const desired = plateRectForText(node, plate);
      const matchesDesired =
        Math.abs(desired.x - plate.transform.x) < 0.02 &&
        Math.abs(desired.y - plate.transform.y) < 0.02 &&
        Math.abs(desired.w - plate.transform.w) < 0.02 &&
        Math.abs(desired.h - plate.transform.h) < 0.02;
      if (!matchesDesired) node.style = { ...node.style, plateId: null };
    }
  }

  // 2. 未锁定的关联底板跟随文字（位置 + 边距）
  for (const node of next) {
    if (node.type !== 'text' || !node.style?.plateId) continue;
    const plateIdx = indexOf.get(node.style.plateId);
    if (plateIdx === undefined) continue;
    const plate = next[plateIdx];
    if (!plate || plate.type !== 'shape') continue;
    if ((plate.parentId || null) !== (node.parentId || null)) continue;
    if (isLocked(next, plate.nodeId)) continue;
    const rect = plateRectForText(node, plate);
    next[plateIdx] = { ...plate, transform: { ...plate.transform, ...rect } };
  }
  return next;
}

/** 判定文字是否超出关联底板的内边距区域。 */
export function plateOverflowInfo(layers, textId) {
  const list = layers || [];
  const text = list.find((n) => n.nodeId === textId);
  if (!text || text.type !== 'text') return { overflow: false, plateId: null };
  const plateId = text.style?.plateId || null;
  if (!plateId) return { overflow: false, plateId: null };
  const plate = list.find((n) => n.nodeId === plateId);
  if (!plate || plate.type !== 'shape') return { overflow: false, plateId: null };
  const padX = Number(text.style?.platePadX) || 0;
  const padY = Number(text.style?.platePadY) || 0;
  const innerW = round2(plate.transform.w - padX * 2);
  const innerH = round2(plate.transform.h - padY * 2);
  const neededW = round2(text.transform.w + padX * 2);
  const neededH = round2(text.transform.h + padY * 2);
  const overflow = text.transform.w > innerW + 0.75 || text.transform.h > innerH + 0.75;
  const locked = isLocked(list, plate.nodeId);
  return {
    overflow,
    textId: text.nodeId,
    plateId: plate.nodeId,
    plateName: plate.name || plate.nodeId,
    plateLocked: locked,
    locked,
    padX,
    padY,
    innerW,
    innerH,
    neededW,
    neededH,
    plateW: round2(plate.transform.w),
    plateH: round2(plate.transform.h),
    textW: round2(text.transform.w),
    textH: round2(text.transform.h),
  };
}

/** 将溢出标记写入文字节点的 measure 与顶层 overflow 字段。 */
export function applyPlateOverflowFlags(layers) {
  const list = layers || [];
  const byId = new Map(list.map((n) => [n.nodeId, n]));
  return list.map((node) => {
    if (node.type !== 'text') return node;
    const pid = node.style?.plateId;
    let overflow = false;
    if (pid) {
      const plate = byId.get(pid);
      if (plate && plate.type === 'shape') {
        const padX = Number(node.style.platePadX) || 0;
        const padY = Number(node.style.platePadY) || 0;
        const innerW = plate.transform.w - padX * 2;
        const innerH = plate.transform.h - padY * 2;
        overflow = node.transform.w > innerW + 0.75 || node.transform.h > innerH + 0.75;
      }
    }
    const baseMeasure = node.measure || {
      width: round2(node.transform.w),
      height: round2(node.transform.h),
      lines: 0,
      manualBreaks: 0,
      wrapped: false,
      emptyTrimmed: false,
      vertical: node.style?.vertical === true,
      missingFont: false,
      fontKey: node.style?.font || 'display',
      fallbackKey: null,
      fxSeed: null,
    };
    return {
      ...node,
      overflow,
      measure: { ...baseMeasure, overflow },
    };
  });
}

/** 被某条文字关联的底板节点 ID 列表（用于面板提示与保护）。 */
export function plateLinkedTextIds(layers, plateId) {
  return (layers || [])
    .filter((n) => n.type === 'text' && n.style?.plateId === plateId)
    .map((n) => n.nodeId);
}

/* ── 阶段 02 三稿样例：原图 + 标志 + 纸条 + 标题组（系列名/主标题/副标题） + 邮戳 ── */

export function buildFreeEditSampleLayers({ titleSize = 112, titleLocked = false, titleText = '极北雪岛' } = {}) {
  return normalizeLayers([
    {
      nodeId: 'node_bg',
      parentId: null,
      type: 'image',
      role: 'background',
      name: '原图 · 高空滑翔',
      visible: true,
      locked: false,
      assetId: 'myriadGlide',
      version: 1,
      builtinId: 'myriadGlide',
      transform: { x: 0, y: 0, w: 1200, h: 1600, rotate: 0 },
      style: { zoom: 1.06, offsetY: 0.5, fit: 'cover' },
    },
    {
      nodeId: 'node_logo',
      parentId: null,
      type: 'image',
      role: 'logo',
      name: '标志 · TRAE',
      visible: true,
      locked: false,
      assetId: 'logo_trae',
      version: 1,
      builtinId: 'logo_trae',
      transform: { x: 92, y: 96, w: 104, h: 104, rotate: 0 },
      style: { zoom: 1, offsetY: 0.5, fit: 'contain', radius: 18, borderColor: '#D8FF2B', borderWidth: 3 },
    },
    {
      nodeId: 'node_paper',
      parentId: null,
      type: 'shape',
      role: 'paper',
      name: '纸条',
      visible: true,
      locked: false,
      text: '',
      transform: { x: 64, y: 948, w: 820, h: 342, rotate: -2 },
      style: {
        kind: 'paper',
        fill: '#f4ecd9',
        radius: 6,
        opacity: 0.98,
        shadow: '#000000',
        shadowBlur: 34,
        shadowY: 14,
      },
    },
    {
      nodeId: 'grp_titles',
      parentId: null,
      type: 'group',
      role: 'group',
      name: '标题组',
      visible: true,
      locked: false,
      transform: { x: 118, y: 992, w: 730, h: 256, rotate: 0 },
      style: {},
    },
    {
      nodeId: 'node_series',
      parentId: 'grp_titles',
      type: 'text',
      role: 'seriesName',
      name: '系列名',
      visible: true,
      locked: false,
      text: '极北雪岛 · 01',
      transform: { x: 132, y: 1000, w: 336, h: 46, rotate: 0 },
      style: { font: 'mono', size: 32, weight: 800, color: '#3d4658', letterSpacing: 2, lineHeight: 1.15 },
    },
    {
      nodeId: 'node_title',
      parentId: 'grp_titles',
      type: 'text',
      role: 'title',
      name: '主标题',
      visible: true,
      locked: !!titleLocked,
      text: titleText,
      transform: { x: 124, y: 1052, w: round2(titleSize * 4.08), h: round2(titleSize * 1.2), rotate: 0 },
      style: { font: 'display', size: titleSize, weight: 900, color: '#131a26', lineHeight: 1.12 },
    },
    {
      nodeId: 'node_subtitle',
      parentId: 'grp_titles',
      type: 'text',
      role: 'subtitle',
      name: '副标题',
      visible: true,
      locked: false,
      text: '滑翔 178 米 · 36 位毛绒岛民',
      transform: { x: 132, y: 1204, w: 548, h: 42, rotate: 0 },
      style: { font: 'display', size: 28, weight: 700, color: '#475569', lineHeight: 1.15 },
    },
    {
      nodeId: 'node_postmark',
      parentId: null,
      type: 'shape',
      role: 'postmark',
      name: '邮戳',
      visible: true,
      locked: false,
      text: 'MYRIAD · 01',
      transform: { x: 916, y: 976, w: 208, h: 208, rotate: 9 },
      style: {
        kind: 'postmark',
        fill: '#f8f1e3',
        opacity: 0.94,
        stroke: '#c2410c',
        strokeWidth: 5,
        textColor: '#c2410c',
        textSize: 26,
        radius: 60,
      },
    },
  ]);
}
