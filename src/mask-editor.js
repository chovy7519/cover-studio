// 阶段 05：主体蒙版手修（灰度蒙版接收 → 画笔补选/擦除 → 撤销 → 前景遮挡节点）
import {
  brushMask,
  decodeMask,
  emptyMask,
  fillMaskRect,
  finalizeMask,
  maskAtPoint,
  maskBounds,
  maskCoverage,
  maskFromGrayGrid,
  orientationOf,
  validateMaskForImage,
} from '../shared/mask.mjs';
import { assetRuntimeKey } from '../shared/engine-format.mjs';
import { editorApi } from './editor.js';

const AC = '#d8ff2b';

let env = null;
let modal = null;
let canvasEl = null;
let metaEl = null;
let sideEl = null;

const state = {
  nodeId: null,
  node: null,
  mask: null,
  image: null,
  undo: [],
  mode: 'add',
  brush: 36,
  threshold: 128,
  invert: false,
  issues: [],
  dirty: false,
  painting: false,
  box: null,
};

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function flat() {
  return env.getFlat();
}

function findNode(nodeId) {
  return (flat().layers || []).find((node) => node.nodeId === nodeId) || null;
}

function maskPool() {
  const list = flat().masks;
  return Array.isArray(list) ? list : [];
}

function upsertMask(mask) {
  const pool = maskPool().filter((item) => item.maskId !== mask.maskId);
  pool.push(mask);
  flat().masks = pool;
  if (env.resources?.masks) env.resources.masks[mask.maskId] = mask;
}

function removeMaskFromPool(maskId) {
  flat().masks = maskPool().filter((item) => item.maskId !== maskId);
}

function imageOf(node) {
  const resources = env.resources;
  if (!node?.assetId) return null;
  return resources.images[assetRuntimeKey(node.assetId, node.version)] || resources.images[node.assetId] || null;
}

function imageMeta(node, img) {
  return {
    assetId: node.assetId,
    version: node.version,
    width: img?.naturalWidth || 0,
    height: img?.naturalHeight || 0,
  };
}

function ensureMask(node) {
  const existing = node.maskId ? maskPool().find((mask) => mask.maskId === node.maskId) : null;
  if (existing) return JSON.parse(JSON.stringify(existing));
  const img = imageOf(node);
  return emptyMask({
    assetId: node.assetId,
    assetVersion: node.version,
    width: img?.naturalWidth || Math.round(node.transform.w),
    height: img?.naturalHeight || Math.round(node.transform.h),
    gridWidth: 96,
  });
}

function maskOverlayCanvas(mask) {
  const gw = mask.gridWidth;
  const gh = mask.gridHeight;
  const c = document.createElement('canvas');
  c.width = gw;
  c.height = gh;
  const ctx = c.getContext('2d');
  const data = ctx.createImageData(gw, gh);
  const cells = decodeMask(mask);
  for (let i = 0; i < cells.length; i += 1) {
    if (!cells[i]) continue;
    data.data[i * 4] = 216;
    data.data[i * 4 + 1] = 255;
    data.data[i * 4 + 2] = 43;
    data.data[i * 4 + 3] = 150;
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

function draw() {
  if (!canvasEl) return;
  const node = state.node;
  const img = state.image;
  const maxW = 560;
  const maxH = 520;
  const srcW = img?.naturalWidth || node?.transform.w || 1;
  const srcH = img?.naturalHeight || node?.transform.h || 1;
  const scale = Math.min(maxW / srcW, maxH / srcH, 1);
  const w = Math.max(80, Math.round(srcW * scale));
  const h = Math.max(60, Math.round(srcH * scale));
  canvasEl.width = w;
  canvasEl.height = h;
  state.box = { w, h, scale };
  const ctx = canvasEl.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0b1117';
  ctx.fillRect(0, 0, w, h);
  if (img) ctx.drawImage(img, 0, 0, w, h);
  if (state.mask) {
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(maskOverlayCanvas(state.mask), 0, 0, w, h);
    ctx.restore();
  }
  ctx.strokeStyle = 'rgba(216,255,43,0.5)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
}

function renderSide() {
  if (!sideEl) return;
  const mask = state.mask;
  const coverage = mask ? Math.round(maskCoverage(mask) * 1000) / 10 : 0;
  const bounds = mask ? maskBounds(mask) : null;
  sideEl.innerHTML = `
    <div class="mask-group">
      <div class="mask-label">画笔</div>
      <div class="mask-modes">
        <button class="btn btn-sm ${state.mode === 'add' ? 'btn-primary' : ''}" data-mask-mode="add">补选</button>
        <button class="btn btn-sm ${state.mode === 'erase' ? 'btn-primary' : ''}" data-mask-mode="erase">擦除</button>
      </div>
      <div class="hd-row"><label>笔刷半径</label><input type="range" min="2" max="180" step="2" value="${state.brush}" data-mask-brush /><span class="val">${state.brush}px</span></div>
      <div class="mask-actions">
        <button class="btn btn-sm" data-mask-undo ${state.undo.length ? '' : 'disabled'}>↶ 撤销</button>
        <button class="btn btn-sm" data-mask-clear>清空</button>
      </div>
    </div>
    <div class="mask-group">
      <div class="mask-label">接收外部灰度蒙版</div>
      <label class="upload-label">导入灰度蒙版 PNG<input type="file" accept="image/*" data-mask-file /></label>
      <div class="hd-row"><label>阈值</label><input type="range" min="1" max="254" step="1" value="${state.threshold}" data-mask-threshold /><span class="val">${state.threshold}</span></div>
      <label class="sel-check"><input type="checkbox" data-mask-invert ${state.invert ? 'checked' : ''} /> 反相（默认把暗部当主体）</label>
      <div class="pf-hint">导入后会核对原图标识、尺寸与方向；不符时提示重新选择。</div>
    </div>
    <div class="mask-group">
      <div class="mask-label">状态</div>
      <div class="mask-stat" id="maskStat">覆盖率 ${coverage}% · 网格 ${mask?.gridWidth || 0}×${mask?.gridHeight || 0} · 原图 ${mask?.width || 0}×${mask?.height || 0}（${esc(mask?.orientation || '')}）</div>
      ${bounds ? `<div class="pf-hint">选中包围盒 x ${bounds.x} y ${bounds.y} · ${bounds.w}×${bounds.h}px</div>` : ''}
      ${state.issues.length ? `<div class="missing-note" id="maskIssues">${state.issues.map(esc).join('；')}，请重新选择蒙版文件。</div>` : ''}
    </div>
    <div class="mask-actions">
      <button class="btn btn-sm btn-primary" data-mask-apply>✓ 应用到图层</button>
      <button class="btn btn-sm" data-mask-cancel>取消</button>
    </div>`;
}

function renderAll() {
  if (!modal) return;
  const node = state.node;
  if (metaEl) {
    metaEl.textContent = node
      ? `${node.name || node.nodeId} · ${node.assetId}@v${node.version} · ${state.dirty ? '未应用' : state.mask ? '已应用' : '新蒙版'}`
      : '';
  }
  draw();
  renderSide();
}

function pushUndo() {
  state.undo.push(JSON.parse(JSON.stringify(state.mask)));
  if (state.undo.length > 40) state.undo.shift();
}

function paint(points, { mode = state.mode, radius = state.brush } = {}) {
  if (!state.mask || !points?.length) return null;
  pushUndo();
  state.mask = brushMask(state.mask, { points, radius, mode });
  state.dirty = true;
  renderAll();
  return state.mask;
}

function undo() {
  const prev = state.undo.pop();
  if (!prev) return null;
  state.mask = prev;
  state.dirty = true;
  renderAll();
  return state.mask;
}

function clearMask() {
  if (!state.mask) return null;
  pushUndo();
  state.mask = finalizeMask({ ...state.mask, runs: [state.mask.gridWidth * state.mask.gridHeight] });
  state.dirty = true;
  renderAll();
  return state.mask;
}

function selectAll() {
  if (!state.mask) return null;
  const total = state.mask.gridWidth * state.mask.gridHeight;
  pushUndo();
  state.mask = finalizeMask({ ...state.mask, runs: [0, total] });
  state.dirty = true;
  renderAll();
  return state.mask;
}

/** 外部灰度蒙版：先核对原图，再降采样成网格。 */
function importGray(dataUrl, { invert = state.invert, threshold = state.threshold } = {}) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const meta = imageMeta(state.node, state.image);
      const gw = 96;
      const gh = Math.max(8, Math.round((gw * (img.naturalHeight || 1)) / Math.max(1, img.naturalWidth || 1)));
      const probe = document.createElement('canvas');
      probe.width = gw;
      probe.height = gh;
      const pctx = probe.getContext('2d');
      pctx.drawImage(img, 0, 0, gw, gh);
      const { data } = pctx.getImageData(0, 0, gw, gh);
      const gray = new Array(gw * gh);
      for (let i = 0; i < gray.length; i += 1) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        gray[i] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
      }
      const candidate = maskFromGrayGrid({
        gray,
        gridWidth: gw,
        gridHeight: gh,
        threshold,
        invert,
        meta: {
          maskId: state.mask?.maskId,
          assetId: state.node.assetId,
          assetVersion: state.node.version,
          width: img.naturalWidth,
          height: img.naturalHeight,
          createdAt: new Date().toISOString(),
        },
      });
      const check = validateMaskForImage(candidate, meta);
      state.issues = check.issues;
      if (check.ok) {
        pushUndo();
        state.mask = candidate;
        state.dirty = true;
      }
      renderAll();
      resolve({ ok: check.ok, issues: check.issues, mask: state.mask });
    };
    img.onerror = () => {
      state.issues = ['蒙版图片无法解码'];
      renderAll();
      resolve({ ok: false, issues: state.issues, mask: state.mask });
    };
    img.src = dataUrl;
  });
}

async function importGrayFile(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  return importGray(dataUrl);
}

function bindCanvas() {
  if (!canvasEl) return;
  const toPoint = (event) => {
    const rect = canvasEl.getBoundingClientRect();
    const scaleX = canvasEl.width / Math.max(1, rect.width);
    const scaleY = canvasEl.height / Math.max(1, rect.height);
    const x = (event.clientX - rect.left) * scaleX;
    const y = (event.clientY - rect.top) * scaleY;
    const mask = state.mask;
    if (!mask) return null;
    return { x: (x / canvasEl.width) * mask.width, y: (y / canvasEl.height) * mask.height };
  };
  canvasEl.addEventListener('pointerdown', (event) => {
    if (!state.mask) return;
    canvasEl.setPointerCapture?.(event.pointerId);
    state.painting = true;
    const p = toPoint(event);
    if (p) paint([p]);
  });
  canvasEl.addEventListener('pointermove', (event) => {
    if (!state.painting) return;
    const p = toPoint(event);
    if (p) paint([p]);
  });
  const end = () => {
    state.painting = false;
  };
  canvasEl.addEventListener('pointerup', end);
  canvasEl.addEventListener('pointercancel', end);
  canvasEl.addEventListener('pointerleave', end);
}

function bindSide() {
  if (!sideEl) return;
  sideEl.addEventListener('click', (event) => {
    const btn = event.target instanceof HTMLElement ? event.target.closest('[data-mask-mode],[data-mask-undo],[data-mask-clear],[data-mask-apply],[data-mask-cancel]') : null;
    if (!btn) return;
    if (btn.dataset.maskMode) {
      state.mode = btn.dataset.maskMode === 'erase' ? 'erase' : 'add';
      renderSide();
      return;
    }
    if (btn.dataset.maskUndo !== undefined) {
      undo();
      return;
    }
    if (btn.dataset.maskClear !== undefined) {
      clearMask();
      return;
    }
    if (btn.dataset.maskApply !== undefined) {
      apply();
      return;
    }
    if (btn.dataset.maskCancel !== undefined) {
      close();
    }
  });
  sideEl.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.dataset.maskBrush !== undefined) {
      state.brush = Number(target.value) || 36;
      renderSide();
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.maskThreshold !== undefined) {
      state.threshold = Number(target.value) || 128;
      renderSide();
    }
  });
  sideEl.addEventListener('change', async (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.dataset.maskInvert !== undefined) {
      state.invert = target.checked;
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.maskFile && target.files?.[0]) {
      await importGrayFile(target.files[0]);
    }
  });
}

function open(nodeId) {
  const node = findNode(nodeId);
  if (!node || node.type !== 'image') {
    env.showNotice?.('请先选中一个图片图层', 'error');
    return null;
  }
  state.nodeId = nodeId;
  state.node = node;
  state.image = imageOf(node);
  state.mask = ensureMask(node);
  state.undo = [];
  state.dirty = false;
  state.issues = [];
  state.mode = 'add';
  const check = validateMaskForImage(state.mask, imageMeta(node, state.image));
  state.issues = check.ok ? [] : check.issues;
  modal?.classList.remove('hidden');
  renderAll();
  return api.status();
}

function close() {
  modal?.classList.add('hidden');
  state.nodeId = null;
  state.node = null;
  state.mask = null;
  state.undo = [];
  state.dirty = false;
}

/** 应用：写入工程 masks 并挂到图层（一次可撤销编辑）。 */
function apply() {
  const node = findNode(state.nodeId);
  if (!node || !state.mask) return { ok: false, reason: '图层不存在' };
  const meta = imageMeta(node, state.image || imageOf(node));
  const check = validateMaskForImage(state.mask, meta);
  if (!check.ok) {
    state.issues = check.issues;
    renderAll();
    return { ok: false, reason: check.reason };
  }
  const mask = finalizeMask({ ...state.mask, assetId: node.assetId, assetVersion: node.version });
  const previous = maskPool().find((item) => item.maskId === mask.maskId);
  const maskChanged = !previous || JSON.stringify(previous.runs) !== JSON.stringify(mask.runs);
  upsertMask(mask);
  const changed = editorApi.mutateLayers('应用主体蒙版', (layers) =>
    layers.map((item) => (item.nodeId === node.nodeId ? { ...item, maskId: mask.maskId } : item))
  );
  if (maskChanged && !changed) env.markDirty?.();
  state.dirty = false;
  env.showNotice?.(`已应用蒙版 ${mask.maskId}（覆盖率 ${Math.round(mask.coverage * 100)}%）`, 'info');
  close();
  return { ok: true, maskId: mask.maskId, changed, maskChanged };
}

function removeMask(nodeId) {
  let maskId = null;
  const changed = editorApi.mutateLayers('移除主体蒙版', (layers) =>
    layers.map((item) => {
      if (item.nodeId !== nodeId) return item;
      maskId = item.maskId || null;
      return { ...item, maskId: null };
    })
  );
  if (maskId) {
    const stillUsed = (flat().layers || []).some((item) => item.maskId === maskId);
    if (!stillUsed) removeMaskFromPool(maskId);
  }
  return { changed, maskId };
}

/**
 * 生成「蒙版前景」图层：复制原图节点的变换与裁切，挂上蒙版，
 * 并放到最上层文字之上，让主体遮住文字（其他区域保持原样）。
 */
function createForeground(nodeId, { maskId = null } = {}) {
  const node = findNode(nodeId);
  if (!node || node.type !== 'image') return { ok: false, reason: '请先选中原图图层' };
  let mask = maskId ? maskPool().find((item) => item.maskId === maskId) : null;
  if (!mask && node.maskId) mask = maskPool().find((item) => item.maskId === node.maskId) || null;
  if (!mask) {
    const img = imageOf(node);
    mask = emptyMask({
      assetId: node.assetId,
      assetVersion: node.version,
      width: img?.naturalWidth || Math.round(node.transform.w),
      height: img?.naturalHeight || Math.round(node.transform.h),
      gridWidth: 96,
    });
    upsertMask(mask);
  }
  const foregroundId = `img_mask_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const changed = editorApi.mutateLayers('生成蒙版前景', (layers) => {
    const source = layers.find((item) => item.nodeId === node.nodeId);
    if (!source) return layers;
    const clone = JSON.parse(JSON.stringify(source));
    clone.nodeId = foregroundId;
    clone.name = `${source.name || '原图'} · 蒙版前景`;
    clone.role = 'mask';
    clone.maskId = mask.maskId;
    clone.assetHistory = [];
    delete clone.artText;
    const textIndexes = layers.map((item, index) => (item.type === 'text' ? index : -1)).filter((index) => index >= 0);
    const insertAt = textIndexes.length ? Math.max(...textIndexes) + 1 : layers.length;
    const next = layers.filter((item) => item.nodeId !== foregroundId);
    next.splice(Math.min(insertAt, next.length), 0, clone);
    return next;
  });
  return { ok: changed, nodeId: foregroundId, maskId: mask.maskId };
}

const api = {
  open,
  close,
  paint,
  undo,
  clear: clearMask,
  selectAll,
  importGray,
  importGrayFile,
  apply,
  cancel: close,
  removeMask,
  createForeground,
  status() {
    return {
      open: !!state.nodeId,
      nodeId: state.nodeId,
      maskId: state.mask?.maskId || null,
      coverage: state.mask ? maskCoverage(state.mask) : 0,
      gridWidth: state.mask?.gridWidth || 0,
      gridHeight: state.mask?.gridHeight || 0,
      width: state.mask?.width || 0,
      height: state.mask?.height || 0,
      orientation: state.mask?.orientation || null,
      issues: [...state.issues],
      dirty: state.dirty,
      undoDepth: state.undo.length,
      mode: state.mode,
      brush: state.brush,
      at: (x, y) => (state.mask ? maskAtPoint(state.mask, x, y) : 0),
    };
  },
  /** 验收用：直接断言某个原图像素是否在蒙版内。 */
  sample(x, y) {
    return state.mask ? maskAtPoint(state.mask, x, y) : 0;
  },
};

export function initMaskEditor(nextEnv) {
  env = nextEnv;
  modal = nextEnv.modal;
  canvasEl = document.getElementById('maskCanvas');
  metaEl = document.getElementById('maskMeta');
  sideEl = document.getElementById('maskSide');
  bindCanvas();
  bindSide();
  nextEnv.modal?.addEventListener('click', (event) => {
    if (event.target instanceof HTMLElement && event.target.closest('[data-mask-close]')) close();
  });
  // 供「补回一根伞绳」这类精确手修直接调用
  api.fillRect = (rect, mode = 'add') => {
    if (!state.mask) return null;
    pushUndo();
    state.mask = fillMaskRect(state.mask, rect, mode);
    state.dirty = true;
    renderAll();
    return state.mask;
  };
  api.setMask = (mask) => {
    state.mask = finalizeMask(mask);
    state.dirty = true;
    renderAll();
    return state.mask;
  };
  api.orientationOf = orientationOf;
  void AC;
  return api;
}
