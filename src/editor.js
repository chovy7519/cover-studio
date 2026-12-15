// 阶段 02 编辑器核心：选择、画布拖拽/缩放/旋转、图层树面板、撤销重做、锁定保护
import {
  alignNodes,
  applyPlateOverflowFlags,
  cloneLayers,
  createGroup,
  deleteNodes,
  expandSelection,
  hitTest,
  isLocked,
  moveNodes,
  normalizeLayers,
  plateOverflowInfo,
  reorderNode,
  resizeNodeToPointer,
  rootSelection,
  rotateNodes,
  syncLinkedPlates,
  ungroupNodes,
  worldBounds,
} from '../shared/layers.mjs';
import { uploadAsset } from './persistence.js';
import {
  applyOverflowOption,
  finalizeEditedLayers,
  planOverflowOptions,
  refitTextNode,
} from './layers-build.js';
import { refreshTextMeasures } from './text-render.js';

const FONT_DISPLAY = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

let hooks = null;
let ui = {
  selected: [],
  editingGroupId: null,
  hoverId: null,
  handles: [],
  drag: null,
  lastUngroup: null,
  legacyCompare: false,
  panelRefresh: null,
  preview: null,
  previewNodeId: null,
  previewKey: null,
};

const history = { undo: [], redo: [] };
const MAX_HISTORY = 60;

export function initEditor(nextHooks) {
  hooks = nextHooks;
  bindCanvasEvents();
  bindPanelEvents();
  return editorApi;
}

export function resetEditor() {
  ui.selected = [];
  ui.editingGroupId = null;
  ui.hoverId = null;
  ui.handles = [];
  ui.drag = null;
  ui.lastUngroup = null;
  ui.legacyCompare = false;
  ui.preview = null;
  ui.previewNodeId = null;
  ui.previewKey = null;
  history.undo = [];
  history.redo = [];
}

const getFlat = () => hooks.getFlat();
const getLayers = () => getFlat().layers || [];
const getCtx = () => hooks.canvas.getContext('2d');

/* ── 历史记录 ─────────────────────────────────────────── */

function pushHistory(entry) {
  history.undo.push(entry);
  if (history.undo.length > MAX_HISTORY) history.undo.shift();
  history.redo = [];
  notifyState();
}

function commitLayers(label, before, after, { coalesceKey = null, coalesceMs = 700 } = {}) {
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  const last = history.undo[history.undo.length - 1];
  if (
    coalesceKey &&
    last?.coalesceKey === coalesceKey &&
    Date.now() - (last.at || 0) < coalesceMs
  ) {
    last.after = after;
    last.at = Date.now();
    history.redo = [];
    return true;
  }
  pushHistory({
    label,
    coalesceKey,
    at: Date.now(),
    before,
    after,
    undo: async () => applyLayersDirect(before),
    redo: async () => applyLayersDirect(after),
  });
  return true;
}

function applyLayersDirect(layers) {
  const flat = getFlat();
  let next = normalizeLayers(cloneLayers(layers));
  next = refreshTextMeasures(next, getCtx(), { globalSeed: flat.seed });
  next = applyPlateOverflowFlags(next);
  flat.layers = next;
  flat.renderMode = 'layers';
  clearPreviewState();
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.onLayersChanged?.();
  hooks.markDirty();
}

function clearPreviewState() {
  ui.preview = null;
  ui.previewNodeId = null;
  ui.previewKey = null;
}

/** 拖动/缩放/旋转等交互过程中：文字带动未锁定的关联底板，并刷新溢出标记。 */
function syncInteractiveLayers(before, after) {
  const synced = syncLinkedPlates(before, after);
  return applyPlateOverflowFlags(synced);
}

export async function undo() {
  const entry = history.undo.pop();
  if (!entry) return false;
  try {
    await entry.undo();
    history.redo.push(entry);
    notifyState();
    hooks.showNotice(`已撤销：${entry.label}`, 'info');
    return true;
  } catch (err) {
    history.undo.push(entry);
    hooks.showNotice(`撤销失败：${err.message}`, 'error');
    return false;
  }
}

export async function redo() {
  const entry = history.redo.pop();
  if (!entry) return false;
  try {
    await entry.redo();
    history.undo.push(entry);
    notifyState();
    hooks.showNotice(`已重做：${entry.label}`, 'info');
    return true;
  } catch (err) {
    history.redo.push(entry);
    hooks.showNotice(`重做失败：${err.message}`, 'error');
    return false;
  }
}

export function pushSyncHistory(entry) {
  pushHistory(entry);
}

function notifyState() {
  hooks?.onHistoryChange?.({ canUndo: history.undo.length > 0, canRedo: history.redo.length > 0 });
}

/** 对当前图层做一次可撤销修改。fn 接收当前图层副本并返回新图层。 */
export function mutateLayers(label, fn, options = {}) {
  const before = cloneLayers(getLayers());
  const rawAfter = fn(cloneLayers(before));
  if (!rawAfter) return false;
  const flat = getFlat();
  const after = options.skipFinalize
    ? rawAfter
    : finalizeEditedLayers(before, rawAfter, getCtx(), { globalSeed: flat.seed });
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  flat.layers = after;
  flat.renderMode = 'layers';
  clearPreviewState();
  commitLayers(label, before, after, options);
  hooks.renderNow();
  drawOverlay();
  if (!options.skipPanel) rebuildPanels({ keepSelectionPanel: !!options.coalesceKey });
  else renderLayerList();
  hooks.onLayersChanged?.();
  hooks.markDirty();
  return true;
}

/* ── 选择与锁定保护 ───────────────────────────────────── */

export function getSelection() {
  const ids = new Set(getLayers().map((n) => n.nodeId));
  ui.selected = ui.selected.filter((id) => ids.has(id));
  return [...ui.selected];
}

export function selectNodes(ids, { additive = false } = {}) {
  const layers = getLayers();
  const valid = new Set(layers.map((n) => n.nodeId));
  const next = additive ? [...ui.selected, ...ids] : [...ids];
  ui.selected = [...new Set(next)].filter((id) => valid.has(id));
  if (ui.selected.length > 1) ui.editingGroupId = null;
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.onSelectionChange?.(getSelection());
}

export function selectNode(id, opts) {
  selectNodes(id ? [id] : [], opts);
}

export function enterGroup(groupId) {
  const node = getLayers().find((n) => n.nodeId === groupId);
  if (!node || node.type !== 'group') return;
  ui.editingGroupId = groupId;
  const firstChild = getLayers().find((n) => n.parentId === groupId);
  ui.selected = firstChild ? [firstChild.nodeId] : [];
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.showNotice(`进入分组「${node.name}」，点击组内对象单独编辑`, 'info');
}

export function exitGroup() {
  if (!ui.editingGroupId) return;
  const gid = ui.editingGroupId;
  ui.editingGroupId = null;
  ui.selected = [gid];
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
}

export function getEditingGroupId() {
  return ui.editingGroupId;
}

export function getSelectedNodes() {
  const layers = getLayers();
  return getSelection().map((id) => layers.find((n) => n.nodeId === id)).filter(Boolean);
}

/** 检查选区（含分组内子项）是否可被修改；返回阻止原因或 null。 */
export function blockedReason(ids, actionLabel = '修改') {
  const layers = getLayers();
  const byId = new Map(layers.map((n) => [n.nodeId, n]));
  const roots = rootSelection(layers, ids);
  for (const rootId of roots) {
    const expanded = expandSelection(layers, [rootId]);
    for (const id of expanded) {
      const node = byId.get(id);
      if (node?.locked) {
        return `${actionLabel}被阻止：「${node.name || node.nodeId}」已锁定，整组保持原位`;
      }
    }
    if (isLocked(layers, rootId)) {
      return `${actionLabel}被阻止：所选对象位于锁定分组内`;
    }
  }
  return null;
}

/* ── 图层操作 ─────────────────────────────────────────── */

export function selectedSingle() {
  const sel = getSelection();
  if (sel.length !== 1) return null;
  return getLayers().find((n) => n.nodeId === sel[0]) || null;
}

export function nudgeSelection(dx, dy, label = '移动') {
  const sel = getSelection();
  if (!sel.length) return false;
  const reason = blockedReason(sel, '移动');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  return mutateLayers(label, (layers) => moveNodes(layers, sel, dx, dy));
}

export function rotateSelection(deltaDeg) {
  const sel = getSelection();
  if (!sel.length) return false;
  const reason = blockedReason(sel, '旋转');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  return mutateLayers('旋转', (layers) => rotateNodes(layers, sel, deltaDeg));
}

export function alignSelection(mode) {
  const sel = getSelection();
  if (!sel.length) return false;
  const reason = blockedReason(sel, '对齐');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  const roots = rootSelection(getLayers(), sel);
  if (roots.length === 1) {
    const flat = getFlat();
    const b = worldBounds(getLayers(), roots[0]);
    if (!b) return false;
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = -b.x;
    else if (mode === 'right') dx = flat.width - (b.x + b.width);
    else if (mode === 'hcenter') dx = flat.width / 2 - b.cx;
    else if (mode === 'top') dy = -b.y;
    else if (mode === 'bottom') dy = flat.height - (b.y + b.height);
    else if (mode === 'vcenter') dy = flat.height / 2 - b.cy;
    return mutateLayers('对齐画布', (layers) => moveNodes(layers, roots, dx, dy));
  }
  return mutateLayers('对齐选区', (layers) => alignNodes(layers, roots, mode));
}

export function reorderSelection(dir) {
  const node = selectedSingle();
  if (!node) {
    hooks.showNotice('请选中单个图层后再调整顺序', 'info');
    return false;
  }
  const reason = blockedReason([node.nodeId], '调整顺序');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  return mutateLayers(dir < 0 ? '下移一层' : '上移一层', (layers) => reorderNode(layers, node.nodeId, dir));
}

export function moveSelectedToExtreme(toFront) {
  const node = selectedSingle();
  if (!node) return false;
  const reason = blockedReason([node.nodeId], '调整顺序');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  return mutateLayers(toFront ? '置于顶层' : '置于底层', (layers) => {
    let next = layers;
    for (let i = 0; i < 40; i += 1) {
      const moved = reorderNode(next, node.nodeId, toFront ? 1 : -1);
      if (JSON.stringify(moved) === JSON.stringify(next)) break;
      next = moved;
    }
    return next;
  });
}

export function groupSelection() {
  const sel = getSelection();
  if (sel.length < 1) return false;
  const reason = blockedReason(sel, '成组');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  const groupId = `grp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const before = cloneLayers(getLayers());
  const { layers, groupId: created } = createGroup(before, sel, groupId, '新分组');
  if (!created) return false;
  const flat = getFlat();
  flat.layers = layers;
  commitLayers('成组', before, layers);
  ui.selected = [created];
  ui.editingGroupId = null;
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.markDirty();
  hooks.showNotice('已编组，可整组旋转或移动；双击或「进入组」可单独编辑', 'info');
  return true;
}

export function ungroupSelection() {
  const node = selectedSingle();
  if (!node || node.type !== 'group') {
    hooks.showNotice('请先选中一个分组', 'info');
    return false;
  }
  if (node.locked) {
    hooks.showNotice('拆组被阻止：该分组已锁定', 'error');
    return false;
  }
  const childIds = getLayers().filter((n) => n.parentId === node.nodeId).map((n) => n.nodeId);
  const before = cloneLayers(getLayers());
  const { layers, released } = ungroupNodes(before, node.nodeId);
  if (!released.length) return false;
  ui.lastUngroup = { name: node.name, childIds: released };
  ui.selected = released;
  ui.editingGroupId = null;
  const flat = getFlat();
  flat.layers = layers;
  commitLayers('拆组', before, layers);
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.markDirty();
  hooks.showNotice(`已拆组：${released.length} 个子项保留原画面坐标`, 'info');
  return true;
}

export function regroupLast() {
  const info = ui.lastUngroup;
  if (!info) {
    hooks.showNotice('没有可重组的拆分记录', 'info');
    return false;
  }
  const layers = getLayers();
  const existing = info.childIds.filter((id) => layers.some((n) => n.nodeId === id));
  if (!existing.length) {
    hooks.showNotice('上次拆分的子项已不存在，无法重组', 'error');
    return false;
  }
  const groupId = `grp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const before = cloneLayers(layers);
  const { layers: next, groupId: created } = createGroup(before, existing, groupId, info.name || '重组');
  if (!created) return false;
  const flat = getFlat();
  flat.layers = next;
  commitLayers('重组', before, next);
  ui.selected = [created];
  ui.lastUngroup = null;
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.markDirty();
  hooks.showNotice('已重组为分组', 'info');
  return true;
}

export function toggleLockSelection() {
  const sel = getSelection();
  if (!sel.length) return false;
  return mutateLayers('锁定切换', (layers) =>
    layers.map((node) => (sel.includes(node.nodeId) ? { ...node, locked: !node.locked } : node))
  );
}

export function toggleVisible(nodeId) {
  return mutateLayers('显示切换', (layers) =>
    layers.map((node) => (node.nodeId === nodeId ? { ...node, visible: node.visible === false } : node))
  );
}

export function deleteSelection() {
  const sel = getSelection();
  if (!sel.length) return false;
  const reason = blockedReason(sel, '删除');
  if (reason) {
    hooks.showNotice(reason, 'error');
    return false;
  }
  const ok = mutateLayers('删除', (layers) => deleteNodes(layers, sel));
  if (ok) {
    ui.selected = [];
    hooks.renderNow();
    drawOverlay();
    rebuildPanels();
    hooks.showNotice('已删除所选图层，可用撤销恢复', 'info');
  }
  return ok;
}

export function toggleLegacyCompare() {
  ui.legacyCompare = !ui.legacyCompare;
  getFlat()._compareLegacy = ui.legacyCompare;
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.showNotice(ui.legacyCompare ? '当前为旧版整版渲染对照（只读对照，导出仍走图层）' : '已回到图层渲染', 'info');
}

export function isLegacyCompare() {
  return ui.legacyCompare;
}

/* ── 素材：替换/新增图片图层 ──────────────────────────── */

export async function replaceImageAsset(asset) {
  const node = selectedSingle();
  const runKey = asset.builtinId ? asset.assetId : `asset:${asset.assetId}@${asset.version}`;
  if (node && node.type === 'image') {
    const ok = mutateLayers('替换图片素材', (layers) =>
      layers.map((item) =>
        item.nodeId === node.nodeId
          ? {
              ...item,
              assetId: asset.assetId,
              version: asset.version,
              builtinId: asset.builtinId ? asset.assetId : null,
              name: asset.label || item.name,
            }
          : item
      )
    );
    if (ok) hooks.showNotice(`已将「${node.name}」替换为 ${asset.label || runKey}，变换与层级保持不变`, 'info');
    return ok;
  }
  const flat = getFlat();
  const w = Math.min(520, Math.round(flat.width * 0.42));
  const h = Math.round(w * 0.66);
  const layer = {
    nodeId: `img_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    parentId: null,
    type: 'image',
    role: 'image',
    name: asset.label || '图片',
    visible: true,
    locked: false,
    assetId: asset.assetId,
    version: asset.version,
    builtinId: asset.builtinId ? asset.assetId : null,
    transform: {
      x: Math.round((flat.width - w) / 2),
      y: Math.round((flat.height - h) / 2),
      w,
      h,
      rotate: 0,
    },
    style: { zoom: 1, offsetY: 0.5, offsetX: 0.5, fit: 'cover', opacity: 1 },
  };
  const ok = mutateLayers('添加图片图层', (layers) => [...layers, layer]);
  if (ok) {
    ui.selected = [layer.nodeId];
    rebuildPanels();
  }
  return ok;
}

export async function uploadAndAddImage(file) {
  try {
    const asset = await uploadAsset(file, { kind: 'upload' });
    await hooks.loadAssetImage(asset);
    const selectedNode = selectedSingle();
    const applied = await replaceImageAsset({
      assetId: asset.assetId,
      version: asset.version,
      builtinId: null,
      label: `本稿上传 · ${file.name}`,
      url: asset.url,
      selectedNode,
    });
    if (applied) hooks.showNotice(`已上传并加入图层：${file.name}`, 'info');
  } catch (err) {
    hooks.showNotice(`上传图片失败：${err.message}`, 'error');
  }
}

/* ── 画布叠加层（选框、手柄、旋转手柄） ───────────────── */

function canvasScale() {
  const rect = hooks.canvas.getBoundingClientRect();
  const flat = getFlat();
  return {
    rect,
    sx: rect.width / Math.max(1, flat.width),
    sy: rect.height / Math.max(1, flat.height),
  };
}

export function drawOverlay() {
  const overlay = hooks.overlay;
  const flat = getFlat();
  if (!overlay) return;
  const rect = hooks.canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.max(1, Math.round(rect.width * dpr));
  const ch = Math.max(1, Math.round(rect.height * dpr));
  if (overlay.width !== cw || overlay.height !== ch) {
    overlay.width = cw;
    overlay.height = ch;
  }
  const octx = overlay.getContext('2d');
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, cw, ch);
  ui.handles = [];
  if (ui.legacyCompare || !Array.isArray(flat.layers) || !flat.layers.length) return;

  const scale = rect.width / Math.max(1, flat.width);
  octx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
  const strokeW = 2 / scale;
  const handleSize = 11 / scale;
  const accent = flat.accent || '#D8FF2B';
  const layers = ui.preview || flat.layers;
  const sel = getSelection();

  // 悬停提示
  if (ui.hoverId && !sel.includes(ui.hoverId)) {
    const hb = worldBounds(layers, ui.hoverId);
    if (hb) {
      octx.strokeStyle = 'rgba(216,255,43,0.45)';
      octx.lineWidth = strokeW;
      octx.setLineDash([8 / scale, 6 / scale]);
      octx.strokeRect(hb.x, hb.y, hb.width, hb.height);
      octx.setLineDash([]);
    }
  }

  // 正在进入的分组虚线框
  if (ui.editingGroupId) {
    const gb = worldBounds(layers, ui.editingGroupId);
    if (gb) {
      octx.strokeStyle = 'rgba(56,189,248,0.85)';
      octx.lineWidth = strokeW;
      octx.setLineDash([10 / scale, 6 / scale]);
      octx.strokeRect(gb.x - 6 / scale, gb.y - 6 / scale, gb.width + 12 / scale, gb.height + 12 / scale);
      octx.setLineDash([]);
      octx.fillStyle = 'rgba(56,189,248,0.9)';
      octx.font = `700 ${13 / scale}px ${FONT_MONO}`;
      octx.fillText('编辑组内', gb.x, gb.y - 12 / scale);
    }
  }

  if (!sel.length) return;

  // 选中分组时：子项细线框 + 整组粗框
  if (sel.length === 1) {
    const node = layers.find((n) => n.nodeId === sel[0]);
    if (node?.type === 'group') {
      for (const child of layers.filter((n) => n.parentId === node.nodeId)) {
        const cb = worldBounds(layers, child.nodeId);
        if (!cb) continue;
        octx.strokeStyle = 'rgba(216,255,43,0.35)';
        octx.lineWidth = strokeW;
        octx.strokeRect(cb.x, cb.y, cb.width, cb.height);
      }
    }
  }

  for (const id of rootSelection(layers, sel)) {
    const b = worldBounds(layers, id);
    if (!b) continue;
    const node = layers.find((n) => n.nodeId === id);
    const locked = isLocked(layers, id);
    octx.strokeStyle = locked ? '#ff9a92' : accent;
    octx.lineWidth = strokeW * 1.5;
    if (locked) octx.setLineDash([6 / scale, 5 / scale]);
    octx.strokeRect(b.x, b.y, b.width, b.height);
    octx.setLineDash([]);

    if (sel.length === 1 && node) {
      const hs = handleSize;
      if (node.type !== 'group') {
        const corners = [
          ['nw', b.x, b.y],
          ['ne', b.x + b.width, b.y],
          ['se', b.x + b.width, b.y + b.height],
          ['sw', b.x, b.y + b.height],
        ];
        octx.fillStyle = locked ? '#ff9a92' : '#0b1117';
        octx.strokeStyle = locked ? '#ff9a92' : accent;
        octx.lineWidth = strokeW;
        for (const [handle, hx, hy] of corners) {
          octx.beginPath();
          octx.rect(hx - hs / 2, hy - hs / 2, hs, hs);
          octx.fill();
          octx.stroke();
          ui.handles.push({ type: 'corner', handle, x: hx, y: hy, r: hs });
        }
      }
      // 旋转手柄（分组同样支持整组旋转）
      const rx = b.cx;
      const ry = b.y - 30 / scale;
      octx.beginPath();
      octx.moveTo(rx, b.y);
      octx.lineTo(rx, ry);
      octx.strokeStyle = locked ? '#ff9a92' : accent;
      octx.lineWidth = strokeW;
      octx.stroke();
      octx.beginPath();
      octx.arc(rx, ry, hs * 0.62, 0, Math.PI * 2);
      octx.fillStyle = locked ? '#ff9a92' : accent;
      octx.fill();
      ui.handles.push({ type: 'rotate', x: rx, y: ry, r: hs });
      if (locked) {
        octx.fillStyle = 'rgba(255,154,146,0.95)';
        octx.font = `700 ${14 / scale}px ${FONT_MONO}`;
        octx.fillText('已锁定', b.x, b.y - 10 / scale);
      }
    }
  }
}

/* ── 画布指针交互 ─────────────────────────────────────── */

function worldPoint(event) {
  const rect = hooks.canvas.getBoundingClientRect();
  const flat = getFlat();
  return {
    x: ((event.clientX - rect.left) / rect.width) * flat.width,
    y: ((event.clientY - rect.top) / rect.height) * flat.height,
    rect,
  };
}

function findHandle(pt) {
  const sb = canvasScale();
  const tx = 9 / sb.sx;
  for (let i = ui.handles.length - 1; i >= 0; i -= 1) {
    const h = ui.handles[i];
    if (Math.hypot(pt.x - h.x, pt.y - h.y) <= h.r + tx) return h;
  }
  return null;
}

function resolveTargetNode(nodeId) {
  const layers = getLayers();
  if (!nodeId) return null;
  if (ui.editingGroupId) {
    let cur = layers.find((n) => n.nodeId === nodeId);
    while (cur && cur.parentId && cur.parentId !== ui.editingGroupId) {
      cur = layers.find((n) => n.nodeId === cur.parentId);
    }
    if (cur && cur.parentId === ui.editingGroupId) return cur.nodeId;
    return null;
  }
  let cur = layers.find((n) => n.nodeId === nodeId);
  const guard = new Set();
  while (cur && cur.parentId && !guard.has(cur.nodeId)) {
    guard.add(cur.nodeId);
    const parent = layers.find((n) => n.nodeId === cur.parentId);
    if (!parent) break;
    cur = parent;
  }
  return cur?.nodeId || null;
}

function onPointerDown(event) {
  if (event.button !== 0) return;
  if (ui.legacyCompare) return;
  if (ui.preview) {
    clearPreviewState();
    hooks.onLayersChanged?.();
  }
  const pt = worldPoint(event);
  const flat = getFlat();
  if (!Array.isArray(flat.layers)) return;
  event.preventDefault();
  hooks.overlay.setPointerCapture?.(event.pointerId);

  const handle = findHandle(pt);
  if (handle) {
    const sel = getSelection();
    const node = selectedSingle();
    if (handle.type === 'rotate') {
      const reason = blockedReason(sel, '旋转');
      if (reason) {
        hooks.showNotice(reason, 'error');
        return;
      }
      const b = worldBounds(getLayers(), sel[0]);
      const center = { x: b.cx, y: b.cy };
      ui.drag = {
        mode: 'rotate',
        startLayers: cloneLayers(getLayers()),
        ids: [sel[0]],
        center,
        startAngle: Math.atan2(pt.y - center.y, pt.x - center.x),
      };
      return;
    }
    if (node && node.type !== 'group') {
      const reason = blockedReason(sel, '缩放');
      if (reason) {
        hooks.showNotice(reason, 'error');
        return;
      }
      ui.drag = {
        mode: 'resize',
        startLayers: cloneLayers(getLayers()),
        id: node.nodeId,
        handle: handle.handle,
      };
      return;
    }
  }

  const hitId = hitTest(getLayers(), pt.x, pt.y, 4);
  let target = resolveTargetNode(hitId);
  if (ui.editingGroupId && !target) {
    ui.editingGroupId = null;
    target = resolveTargetNode(hitId);
    rebuildPanels();
  }
  const additive = event.shiftKey;
  if (!target) {
    if (!additive) selectNodes([]);
    return;
  }
  if (additive) {
    const next = ui.selected.includes(target) ? ui.selected.filter((id) => id !== target) : [...ui.selected, target];
    selectNodes(next);
    return;
  }
  if (!ui.selected.includes(target) || ui.selected.length > 1) selectNodes([target]);
  else {
    hooks.renderNow();
    drawOverlay();
  }

  const sel = getSelection();
  ui.drag = {
    mode: 'move',
    startLayers: cloneLayers(getLayers()),
    ids: sel,
    startPt: { x: pt.x, y: pt.y },
    started: false,
    blockedShown: false,
  };
}

function onPointerMove(event) {
  if (!ui.drag) {
    if (ui.legacyCompare) return;
    const pt = worldPoint(event);
    const hitId = hitTest(getLayers(), pt.x, pt.y, 2);
    const resolved = resolveTargetNode(hitId);
    if (resolved !== ui.hoverId) {
      ui.hoverId = resolved;
      drawOverlay();
    }
    return;
  }
  const pt = worldPoint(event);
  const drag = ui.drag;
  const layers = getLayers();

  if (drag.mode === 'move') {
    const dx = pt.x - drag.startPt.x;
    const dy = pt.y - drag.startPt.y;
    if (!drag.started) {
      if (Math.hypot(dx, dy) * canvasScale().sx < 4) return;
      const reason = blockedReason(drag.ids, '移动');
      if (reason) {
        if (!drag.blockedShown) {
          drag.blockedShown = true;
          hooks.showNotice(reason, 'error');
        }
        ui.drag = null;
        return;
      }
      drag.started = true;
    }
    const moved = syncInteractiveLayers(drag.startLayers, moveNodes(drag.startLayers, drag.ids, dx, dy));
    getFlat().layers = moved;
    getFlat().renderMode = 'layers';
    hooks.renderNow();
    drawOverlay();
    return;
  }

  if (drag.mode === 'rotate') {
    const angle = Math.atan2(pt.y - drag.center.y, pt.x - drag.center.x);
    const deltaDeg = ((angle - drag.startAngle) * 180) / Math.PI;
    const rotated = syncInteractiveLayers(drag.startLayers, rotateNodes(drag.startLayers, drag.ids, deltaDeg, drag.center));
    getFlat().layers = rotated;
    hooks.renderNow();
    drawOverlay();
    return;
  }

  if (drag.mode === 'resize') {
    const resized = syncInteractiveLayers(
      drag.startLayers,
      resizeNodeToPointer(drag.startLayers, drag.id, drag.handle, { x: pt.x, y: pt.y }, event.shiftKey)
    );
    getFlat().layers = resized;
    hooks.renderNow();
    drawOverlay();
  }
}

function onPointerUp(event) {
  const drag = ui.drag;
  ui.drag = null;
  if (!drag) return;
  hooks.overlay.releasePointerCapture?.(event.pointerId);
  const layers = getLayers();
  if (!drag.startLayers || JSON.stringify(drag.startLayers) === JSON.stringify(layers)) {
    rebuildPanels();
    return;
  }
  if (drag.mode === 'move' || drag.mode === 'rotate' || drag.mode === 'resize') {
    const label = drag.mode === 'move' ? '拖动' : drag.mode === 'rotate' ? '旋转' : '缩放';
    const flat = getFlat();
    const finalLayers = finalizeEditedLayers(drag.startLayers, cloneLayers(layers), getCtx(), { globalSeed: flat.seed });
    flat.layers = finalLayers;
    commitLayers(label, drag.startLayers, finalLayers);
    hooks.markDirty();
    rebuildPanels();
    hooks.onLayersChanged?.();
  }
}

function onKeyDown(event) {
  const tag = (event.target?.tagName || '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || event.target?.isContentEditable) return;
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && event.key.toLowerCase() === 'y') {
    event.preventDefault();
    redo();
    return;
  }
  if (ui.legacyCompare) return;
  if (event.key === 'Escape') {
    if (ui.editingGroupId) exitGroup();
    else selectNodes([]);
    return;
  }
  if (event.key === 'Enter') {
    const node = selectedSingle();
    if (node?.type === 'group') enterGroup(node.nodeId);
    return;
  }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (getSelection().length) {
      event.preventDefault();
      deleteSelection();
    }
    return;
  }
  const step = event.shiftKey ? 10 : 1;
  const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
  if (arrows[event.key] && getSelection().length) {
    event.preventDefault();
    nudgeSelection(arrows[event.key][0], arrows[event.key][1], '键盘移动');
  }
}

/* ── 左侧图层面板 ─────────────────────────────────────── */

const TYPE_ICON = { group: '▸', image: '▣', text: 'T', shape: '◆' };
const escapeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function layerRows() {
  const layers = getLayers();
  const byId = new Map(layers.map((n) => [n.nodeId, n]));
  const childrenOf = new Map();
  for (const node of layers) {
    const pid = node.parentId && byId.has(node.parentId) ? node.parentId : null;
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid).push(node.nodeId);
  }
  const rows = [];
  const walk = (pid, depth) => {
    const ids = (childrenOf.get(pid) || []).slice().reverse();
    for (const id of ids) {
      const node = byId.get(id);
      if (!node) continue;
      rows.push({ node, depth });
      if (node.type === 'group') walk(id, depth + 1);
    }
  };
  walk(null, 0);
  return { rows, layers };
}

function renderLayerList() {
  const host = document.getElementById('layerList');
  if (!host) return;
  const { rows } = layerRows();
  const sel = getSelection();
  if (!rows.length) {
    host.innerHTML = '<div class="pf-empty">当前稿件没有图层对象</div>';
    return;
  }
  host.innerHTML = rows
    .map(({ node, depth }) => {
      const locked = isLocked(getLayers(), node.nodeId);
      const missingFont = node.type === 'text' && node.measure?.missingFont === true;
      const overflow = node.type === 'text' && (node.overflow === true || node.measure?.overflow === true);
      const flags = `${missingFont ? '<span class="lp-flag warn" data-flag="missing-font">缺字</span>' : ''}${overflow ? '<span class="lp-flag danger" data-flag="overflow">溢出</span>' : ''}`;
      return `
      <div class="lp-row ${sel.includes(node.nodeId) ? 'active' : ''} ${node.visible === false ? 'dim' : ''} ${locked ? 'locked' : ''}"
        data-node="${escapeHtml(node.nodeId)}" style="padding-left:${10 + depth * 14}px"
        title="${escapeHtml(node.type)} · ${escapeHtml(node.role)}">
        <span class="lp-icon">${TYPE_ICON[node.type] || '·'}</span>
        <span class="lp-name">${escapeHtml(node.name)}</span>
        ${flags}
        <span class="lp-role">${escapeHtml(node.role)}</span>
        <button class="lp-mini" data-action="toggle-visible" data-node="${escapeHtml(node.nodeId)}" title="显示/隐藏">${node.visible === false ? '◌' : '◉'}</button>
        <button class="lp-mini ${node.locked ? 'on' : ''}" data-action="toggle-lock" data-node="${escapeHtml(node.nodeId)}" title="锁定/解锁">${node.locked ? '🔒' : '🔓'}</button>
      </div>`;
    })
    .join('');
}

function renderAssetList() {
  const host = document.getElementById('assetList');
  if (!host) return;
  const flat = getFlat();
  const catalog = hooks.getAssetCatalog();
  const current = new Set();
  for (const slot of flat.slots || []) if (slot.assetId) current.add(`${slot.assetId}@${slot.version}`);
  for (const node of flat.layers || []) if (node.type === 'image' && node.assetId) current.add(`${node.assetId}@${node.version}`);
  const html = catalog
    .map(
      (asset) => `
      <div class="lp-asset ${current.has(`${asset.assetId}@${asset.version}`) ? 'in-use' : ''}">
        <span class="lp-asset-name">${escapeHtml(asset.label)}</span>
        <span class="lp-role">${escapeHtml(asset.group || '素材')}</span>
        <button class="lp-mini" data-action="use-asset" data-asset="${escapeHtml(asset.assetId)}" data-version="${asset.version}" data-builtin="${asset.builtinId ? '1' : '0'}" title="作为图片图层加入/替换所选图片">${current.has(`${asset.assetId}@${asset.version}`) ? '已用' : '加入'}</button>
      </div>`
    )
    .join('');
  host.innerHTML = html || '<div class="pf-empty">暂无素材</div>';
}

export function rebuildPanels({ keepSelectionPanel = false } = {}) {
  const flat = getFlat();
  ui.selected = getSelection();
  renderLayerList();
  renderAssetList();
  drawOverlay();
  const undoBtn = document.getElementById('lpUndo');
  const redoBtn = document.getElementById('lpRedo');
  if (undoBtn) undoBtn.disabled = history.undo.length === 0;
  if (redoBtn) redoBtn.disabled = history.redo.length === 0;
  const compareBtn = document.getElementById('lpCompare');
  if (compareBtn) compareBtn.classList.toggle('on', ui.legacyCompare);
  const groupBtn = document.getElementById('lpUngroup');
  const node = selectedSingle();
  if (groupBtn) groupBtn.disabled = !(node?.type === 'group');
  const enterBtn = document.getElementById('lpEnterGroup');
  if (enterBtn) enterBtn.disabled = !(node?.type === 'group' || ui.editingGroupId);
  if (hooks.onSelectionChange && !keepSelectionPanel) hooks.onSelectionChange(getSelection());
  positionFloatingBar();
}

function positionFloatingBar() {
  const bar = document.getElementById('floatBar');
  const shell = document.getElementById('canvasShell');
  if (!bar || !shell) return;
  const flat = getFlat();
  const sel = getSelection();
  if (ui.legacyCompare || !sel.length || !Array.isArray(flat.layers)) {
    bar.classList.add('hidden');
    return;
  }
  const bounds = worldBounds(flat.layers, sel[0]);
  if (!bounds) {
    bar.classList.add('hidden');
    return;
  }
  const shellRect = shell.getBoundingClientRect();
  const canvasRect = hooks.canvas.getBoundingClientRect();
  const scaleX = canvasRect.width / Math.max(1, flat.width);
  const scaleY = canvasRect.height / Math.max(1, flat.height);
  const px = canvasRect.left - shellRect.left + bounds.x * scaleX;
  const py = canvasRect.top - shellRect.top + bounds.y * scaleY;
  bar.classList.remove('hidden');
  bar.style.left = `${Math.max(6, Math.min(shellRect.width - bar.offsetWidth - 6, px))}px`;
  bar.style.top = `${Math.max(6, py - bar.offsetHeight - 42)}px`;
  const node = flat.layers.find((n) => n.nodeId === sel[0]);
  bar.querySelector('[data-fb="ungroup"]').classList.toggle('hidden', node?.type !== 'group');
  bar.querySelector('[data-fb="enter"]').classList.toggle('hidden', node?.type !== 'group');
  bar.querySelector('[data-fb="exit"]').classList.toggle('hidden', !ui.editingGroupId);
}

function bindCanvasEvents() {
  const overlay = hooks.overlay;
  overlay.addEventListener('pointerdown', onPointerDown);
  overlay.addEventListener('pointermove', onPointerMove);
  overlay.addEventListener('pointerup', onPointerUp);
  overlay.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', () => {
    drawOverlay();
    positionFloatingBar();
  });
}

function bindPanelEvents() {
  const panel = document.getElementById('layersPanel');
  if (panel) {
    panel.addEventListener('click', (event) => {
      const actionBtn = event.target.closest('[data-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === 'toggle-visible') toggleVisible(actionBtn.dataset.node);
        else if (action === 'toggle-lock') {
          const id = actionBtn.dataset.node;
          selectNodes([id]);
          mutateLayers('锁定切换', (layers) =>
            layers.map((node) => (node.nodeId === id ? { ...node, locked: !node.locked } : node))
          );
        } else if (action === 'use-asset') {
          const catalog = hooks.getAssetCatalog();
          const asset = catalog.find(
            (a) => a.assetId === actionBtn.dataset.asset && a.version === Number(actionBtn.dataset.version)
          );
          if (asset) replaceImageAsset(asset);
        }
        return;
      }
      const row = event.target.closest('.lp-row');
      if (row) {
        const id = row.dataset.node;
        selectNodes([id], { additive: event.shiftKey });
        const node = getLayers().find((n) => n.nodeId === id);
        if (node?.parentId) ui.editingGroupId = node.parentId;
        else ui.editingGroupId = null;
        drawOverlay();
        rebuildPanels();
      }
    });
    panel.addEventListener('dblclick', (event) => {
      const row = event.target.closest('.lp-row');
      if (!row) return;
      const node = getLayers().find((n) => n.nodeId === row.dataset.node);
      if (node?.type === 'group') enterGroup(node.nodeId);
    });
    panel.addEventListener('change', (event) => {
      if (event.target.id === 'layerUpload') {
        const file = event.target.files?.[0];
        if (file) uploadAndAddImage(file);
        event.target.value = '';
      }
    });
  }
  const wire = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.onclick = fn;
  };
  wire('lpUndo', () => undo());
  wire('lpRedo', () => redo());
  wire('lpGroup', () => groupSelection());
  wire('lpUngroup', () => ungroupSelection());
  wire('lpRegroup', () => regroupLast());
  wire('lpEnterGroup', () => {
    if (ui.editingGroupId) exitGroup();
    else {
      const node = selectedSingle();
      if (node?.type === 'group') enterGroup(node.nodeId);
    }
  });
  wire('lpLock', () => toggleLockSelection());
  wire('lpUp', () => reorderSelection(1));
  wire('lpDown', () => reorderSelection(-1));
  wire('lpFront', () => moveSelectedToExtreme(true));
  wire('lpBack', () => moveSelectedToExtreme(false));
  wire('lpCompare', () => toggleLegacyCompare());
  wire('lpDelete', () => deleteSelection());
  wire('lpConvert', () => {
    const flat = getFlat();
    if (Array.isArray(flat.layers) && flat.layers.length) {
      hooks.showNotice('当前稿件已经是可编辑图层模式', 'info');
      return;
    }
    hooks.convertToLayers?.();
    rebuildPanels();
  });
  const fb = document.getElementById('floatBar');
  if (fb) {
    fb.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-fb]');
      if (!btn) return;
      event.stopPropagation();
      const action = btn.dataset.fb;
      if (action === 'ungroup') ungroupSelection();
      else if (action === 'enter') {
        const node = selectedSingle();
        if (node?.type === 'group') enterGroup(node.nodeId);
      } else if (action === 'exit') exitGroup();
      else if (action === 'lock') toggleLockSelection();
      else if (action === 'up') reorderSelection(1);
      else if (action === 'down') reorderSelection(-1);
      else if (action === 'delete') deleteSelection();
    });
  }
}

/* ── 阶段 03：溢出预览 / 应用与字框重测 ─────────────── */

export function planOverflow(textId) {
  const flat = getFlat();
  return planOverflowOptions(getCtx(), getLayers(), textId, { globalSeed: flat.seed });
}

export function previewOverflow(textId, key) {
  const flat = getFlat();
  const before = cloneLayers(getLayers());
  const info = plateOverflowInfo(before, textId);
  if (!info.overflow) return false;
  const raw = applyOverflowOption(getCtx(), before, textId, key, { globalSeed: flat.seed });
  const candidate = finalizeEditedLayers(before, raw, getCtx(), { globalSeed: flat.seed });
  ui.preview = candidate;
  ui.previewNodeId = textId;
  ui.previewKey = key;
  hooks.renderNow();
  drawOverlay();
  return true;
}

export function clearPreview() {
  if (!ui.preview) return false;
  clearPreviewState();
  hooks.renderNow();
  drawOverlay();
  rebuildPanels();
  hooks.onLayersChanged?.();
  return true;
}

export function getPreviewLayers() {
  return ui.preview;
}

export function getPreviewInfo() {
  if (!ui.preview) return null;
  const layers = ui.preview;
  const node = layers.find((n) => n.nodeId === ui.previewNodeId);
  const info = plateOverflowInfo(layers, ui.previewNodeId);
  return {
    nodeId: ui.previewNodeId,
    key: ui.previewKey,
    overflow: info.overflow,
    textW: node?.transform?.w ?? null,
    textH: node?.transform?.h ?? null,
    lines: node?.measure?.lines ?? null,
    fontSize: node?.style?.size ?? null,
    maxWidth: node?.style?.maxWidth ?? 0,
    plateW: info.plateW ?? null,
    plateH: info.plateH ?? null,
  };
}

export function applyOverflow(textId, key) {
  const flat = getFlat();
  const ok = mutateLayers(
    `溢出方案：${key}`,
    (layers) => applyOverflowOption(getCtx(), layers, textId, key, { globalSeed: flat.seed }),
    { skipPanel: true }
  );
  if (ok) {
    const info = plateOverflowInfo(getLayers(), textId);
    const label = key === 'wrap' ? '换行' : key === 'shrink' ? '缩字' : '加宽底板';
    hooks.showNotice(
      info.overflow ? `已应用「${label}」，底板仍锁定且文字仍溢出，可继续调整` : `已应用「${label}」，文字已收进关联底板`,
      'info'
    );
  }
  return ok;
}

export function refitTextNodes(ids = null) {
  const flat = getFlat();
  const list = ids?.length ? ids : getSelection();
  const targets = list.filter((id) => getLayers().find((n) => n.nodeId === id)?.type === 'text');
  if (!targets.length) return false;
  return mutateLayers(
    '按实测字框重测',
    (layers) => {
      let next = layers;
      for (const id of targets) next = refitTextNode(getCtx(), next, id, { globalSeed: flat.seed });
      return next;
    },
    { skipPanel: true }
  );
}

export const editorApi = {
  reset: resetEditor,
  getSelection,
  getSelectedNodes,
  getLayersSnapshot: () => cloneLayers(getLayers()),
  selectNodes,
  selectNode,
  enterGroup,
  exitGroup,
  getEditingGroupId,
  selectedSingle,
  mutateLayers,
  commitLayers,
  pushSyncHistory,
  undo,
  redo,
  nudgeSelection,
  rotateSelection,
  alignSelection,
  reorderSelection,
  moveSelectedToExtreme,
  groupSelection,
  ungroupSelection,
  regroupLast,
  toggleLockSelection,
  toggleVisible,
  deleteSelection,
  toggleLegacyCompare,
  isLegacyCompare,
  replaceImageAsset,
  uploadAndAddImage,
  uploadReplaceSelected: uploadAndAddImage,
  rebuildPanels,
  drawOverlay,
  blockedReason,
  planOverflow,
  previewOverflow,
  clearPreview,
  getPreviewLayers,
  getPreviewInfo,
  applyOverflow,
  refitTextNodes,
  getChipText() {
    const sel = getSelection();
    if (!sel.length) return '未选中对象';
    const node = selectedSingle();
    if (node) return `已选中 · ${node.name}${node.type === 'group' ? '（整组）' : ''}`;
    return `已选中 ${sel.length} 个对象`;
  },
};
