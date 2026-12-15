import { ACCENT_SWATCHES, AI_BADGE_CATALOG, BUILTIN_IMAGES, PRESETS } from './presets.js';
import { renderPoster } from './renderer.js';
import { aspectKeyFor, assetRuntimeKey } from '../shared/engine-format.mjs';
import { worldBounds, applyPlateOverflowFlags } from '../shared/layers.mjs';
import { layoutText, refreshTextMeasures } from './text-render.js';
import {
  assetRegistry,
  buildEngine,
  builtinCatalog,
  flatForEngine,
  getAsset,
  loadEngineAssets,
  presetDefaults,
  presetLabel,
  registerBuiltinAssets,
  thumbnailDataUrl,
  uploadedCatalog,
} from './engine.js';
import { editorApi, initEditor } from './editor.js';
import { initSelectionPanel } from './editor-panel.js';
import { initDesignWorkbench } from './design-workbench.js';
import { initHandoffPanel } from './collab.js';
import { initMaskEditor } from './mask-editor.js';
import {
  artTextToEditable,
  createImportedNode,
  guessImportRole,
  IMPORT_ROLE_LABELS,
  linkArtText,
  replaceAssetKeepTransform,
  restorePreviousAsset,
} from '../shared/imports.mjs';
import { ensureLayersForFlat, legacyFlatToLayers } from './layers-build.js';
import {
  boot,
  getActiveDraft,
  getPortfolioData,
  getStatus,
  hasDraft,
  initPersistence,
  markDirty,
  openScratch,
  openVariant,
  refreshPortfolio,
  saveNow,
  switchAspect,
  uploadAsset,
  uploadAssetFromDataUrl,
} from './persistence.js';
import { initPortfolioPanel } from './portfolio.js';

const canvas = document.getElementById('posterCanvas');
const stageMeta = document.getElementById('stageMeta');
const presetBar = document.getElementById('presetBar');
const slotControls = document.getElementById('slotControls');
const paneFx = document.getElementById('pane-fx');
const saveChip = document.getElementById('saveChip');
const draftChip = document.getElementById('draftChip');
const appRoot = document.querySelector('.app');
const portfolioPanel = document.getElementById('portfolioPanel');
const noticeBox = document.getElementById('notice');
const overlayCanvas = document.getElementById('overlayCanvas');
const canvasShell = document.getElementById('canvasShell');
const selectionPanelEl = document.getElementById('selectionPanel');
const syncModal = document.getElementById('syncModal');

const resources = {
  images: {},
  avatar: null,
  logos: {},
  masks: {},
};

let panel = null;
let selectionPanel = null;
let designWorkbench = null;
let handoffPanel = null;
let maskEditor = null;
let suppressDirty = true;
let editorReady = false;
let viewZoom = 1;

function applyViewZoom() {
  if (canvasShell) {
    canvasShell.style.transformOrigin = 'center center';
    canvasShell.style.transform = viewZoom === 1 ? '' : `scale(${viewZoom})`;
  }
  const out = document.getElementById('zoomVal');
  if (out) out.textContent = `${Math.round(viewZoom * 100)}%`;
  if (editorReady) editorApi.drawOverlay();
}

function setViewZoom(value) {
  viewZoom = Math.min(1.5, Math.max(0.4, Math.round(Number(value) * 100) / 100));
  applyViewZoom();
  return viewZoom;
}

let state = presetDefaults('myriadArctic');
state.showSafeZone = false;
state.aspectKey = aspectKeyFor(state.width, state.height);

let rafPending = false;
function scheduleRender() {
  if (!suppressDirty) markDirty();
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderNow();
  });
}

// 文字测量使用独立离屏上下文，避免主画布残留的变换/阴影影响测宽
const measureCanvas = document.createElement('canvas');
const measureCtx = () => measureCanvas.getContext('2d');

function annotateLayers(layers, seed) {
  if (!Array.isArray(layers) || !layers.length) return layers;
  let next = refreshTextMeasures(layers, measureCtx(), { globalSeed: seed });
  next = applyPlateOverflowFlags(next);
  return next;
}

function syncMaskResources(masks) {
  if (!Array.isArray(masks)) return;
  resources.masks = {};
  for (const mask of masks) {
    if (mask?.maskId) resources.masks[mask.maskId] = mask;
  }
}

// 艺术字：正文改了就把「需更新」标记同步到工程里（标记本身不算排版改动，不进撤销栈）
let artTextSyncing = false;
function syncArtTextFlags() {
  if (artTextSyncing) return;
  const layers = state.layers || [];
  if (!layers.some((node) => node.type === 'image' && node.artText?.sourceNodeId)) return;
  const byId = new Map(layers.map((node) => [node.nodeId, node]));
  let changed = false;
  const next = layers.map((node) => {
    if (node.type !== 'image' || !node.artText?.sourceNodeId) return node;
    const source = byId.get(node.artText.sourceNodeId);
    if (!source) return node;
    const stale = String(source.text ?? '') !== String(node.artText.sourceText ?? '');
    if (stale === node.artText.stale) return node;
    changed = true;
    return { ...node, artText: { ...node.artText, stale } };
  });
  if (!changed) return;
  artTextSyncing = true;
  state.layers = next;
  markDirty();
  selectionPanel?.refreshDynamic?.();
  artTextSyncing = false;
}

function renderNow() {
  const compare = state._compareLegacy === true;
  const previewLayers = !compare && editorReady ? editorApi.getPreviewLayers?.() : null;
  const renderState = previewLayers ? { ...state, layers: previewLayers } : state;
  renderPoster(canvas, renderState, resources, compare ? { mode: 'legacy' } : {});
  stageMeta.textContent = `${state.width} × ${state.height} · ${state.layout.toUpperCase()} · SEED ${state.seed}`;
  updateDraftChip();
  const avatarNote = document.getElementById('avatarMissing');
  if (avatarNote) avatarNote.classList.toggle('hidden', !state.avatar?.missing);
  if (editorReady) {
    editorApi.drawOverlay();
    const chip = document.getElementById('editorChip');
    if (chip) chip.textContent = compare ? '旧版对照中' : editorApi.getChipText();
  }
  syncArtTextFlags();
}

function updateDraftChip() {
  const info = getActiveDraft();
  if (info.hasDraft) {
    draftChip.textContent = `${info.projectName || '作品集'} / ${info.variantName} · R${info.revision} · ${info.aspectKey}`;
  } else {
    draftChip.textContent = `预设副本 · ${presetLabel(state.presetKey)} · 未入作品集`;
  }
}

let noticeTimer = null;
function showNotice(message, type = 'info') {
  if (!noticeBox) return;
  noticeBox.textContent = message;
  noticeBox.className = `notice ${type}`;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => noticeBox.classList.add('hidden'), 5000);
}

function updateSaveChip(status) {
  if (!saveChip) return;
  const labels = {
    scratch: `未入作品集`,
    dirty: '未保存',
    saving: '保存中…',
    saved: status.message || '已保存',
    error: status.message || '保存失败，点此重试',
  };
  saveChip.textContent = labels[status.state] || status.message;
  saveChip.dataset.state = status.state;
  saveChip.title = status.message || '';
}

function loadImage(url) {
  return new Promise((resolve) => {
    if (!url) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function preloadAll() {
  const imgEntries = await Promise.all(
    BUILTIN_IMAGES.map(async (item) => [item.id, await loadImage(item.url)])
  );
  imgEntries.forEach(([id, img]) => {
    if (img) resources.images[id] = img;
  });

  resources.avatar = await loadImage('./assets/avatar/fengzhi.png');

  const logoEntries = await Promise.all(
    AI_BADGE_CATALOG.map(async (item) => [item.id, await loadImage(item.url)])
  );
  logoEntries.forEach(([id, img]) => {
    if (img) resources.logos[id] = img;
  });
}

function buildPresetButtons() {
  presetBar.innerHTML = '';
  Object.entries(PRESETS).forEach(([key, preset]) => {
    const btn = document.createElement('button');
    btn.className = `preset-btn ${key === state.presetKey ? 'active' : ''}`;
    btn.textContent = preset.name;
    btn.onclick = async () => {
      if (getStatus().state === 'dirty') {
        const saved = await saveNow({ auto: true });
        if (!saved) {
          showNotice('当前稿件保存失败，已保留未保存状态；请重试保存后再切换预设。', 'error');
          return;
        }
      }
      openScratch(key);
    };
    presetBar.append(btn);
  });
}

function buildSwatches() {
  const box = document.getElementById('accentSwatches');
  box.innerHTML = '';
  ACCENT_SWATCHES.forEach((sw) => {
    const btn = document.createElement('button');
    btn.className = `swatch ${state.accent.toLowerCase() === sw.hex.toLowerCase() ? 'active' : ''}`;
    btn.style.background = sw.hex;
    btn.title = sw.name;
    btn.onclick = () => {
      state.accent = sw.hex;
      buildSwatches();
      scheduleRender();
    };
    box.append(btn);
  });
}

function slotImageOptions(slot) {
  const options = BUILTIN_IMAGES.map(
    (it) => `<option value="${it.id}" ${slot.imageId === it.id ? 'selected' : ''}>${it.label}</option>`
  );
  if (slot.kind !== 'builtin' && slot.assetId) {
    const asset = getAsset(slot.assetId, slot.version);
    const label = asset ? `本稿上传 · ${asset.filename}` : `本稿上传 · 素材 v${slot.version}`;
    options.push(`<option value="${slot.imageId}" selected>${label}</option>`);
  }
  return options.join('');
}

function buildSlotControls() {
  slotControls.innerHTML = '';
  const slotNames = ['主画面 / 顶层横图', '中层横图 / 左切片', '底层横图 / 右切片'];
  state.slots.forEach((slot, idx) => {
    const sec = document.createElement('div');
    sec.className = 'section';

    sec.innerHTML = `
      <div class="section-head">
        <span>画面槽 ${idx + 1} · ${slotNames[idx] || '附加画面'}</span>
        <label class="upload-label">${slot.missing ? '重新指定图片' : '上传本地图'}<input type="file" accept="image/*" data-upload="${idx}" /></label>
      </div>
      ${slot.missing ? '<div class="missing-note">缺图：该素材版本已不在磁盘，画面暂以占位色显示。请重新指定本地图片。</div>' : ''}
      <div class="row">
        <label>素材图</label>
        <select data-img="${idx}">${slotImageOptions(slot)}</select>
      </div>
      <div class="row">
        <label>缝线标注</label>
        <input type="text" data-lbl="${idx}" value="${slot.label || ''}" />
      </div>
      <div class="row">
        <label>缩放裁切</label>
        <input type="range" min="1.0" max="1.65" step="0.02" value="${slot.zoom}" data-zoom="${idx}" />
        <span class="val" data-zoom-val="${idx}">${Number(slot.zoom).toFixed(2)}×</span>
      </div>
      <div class="row">
        <label>上下焦点</label>
        <input type="range" min="0.0" max="1.0" step="0.02" value="${slot.offsetY}" data-oy="${idx}" />
        <span class="val" data-oy-val="${idx}">${Math.round(slot.offsetY * 100)}%</span>
      </div>
    `;

    sec.querySelector(`[data-img="${idx}"]`).onchange = (e) => {
      const value = e.target.value;
      const builtin = BUILTIN_IMAGES.find((it) => it.id === value);
      if (builtin) {
        Object.assign(state.slots[idx], {
          imageId: value,
          assetId: value,
          version: 1,
          kind: 'builtin',
          builtinId: value,
          missing: false,
        });
      } else {
        state.slots[idx].imageId = value;
      }
      scheduleRender();
    };
    sec.querySelector(`[data-lbl="${idx}"]`).oninput = (e) => {
      state.slots[idx].label = e.target.value;
      scheduleRender();
    };
    sec.querySelector(`[data-zoom="${idx}"]`).oninput = (e) => {
      const v = parseFloat(e.target.value);
      state.slots[idx].zoom = v;
      sec.querySelector(`[data-zoom-val="${idx}"]`).textContent = `${v.toFixed(2)}×`;
      scheduleRender();
    };
    sec.querySelector(`[data-oy="${idx}"]`).oninput = (e) => {
      const v = parseFloat(e.target.value);
      state.slots[idx].offsetY = v;
      sec.querySelector(`[data-oy-val="${idx}"]`).textContent = `${Math.round(v * 100)}%`;
      scheduleRender();
    };
    sec.querySelector(`[data-upload="${idx}"]`).onchange = async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const existing = state.slots[idx].kind === 'upload' ? state.slots[idx].assetId : undefined;
        const asset = await uploadAsset(file, { kind: 'upload', assetId: existing });
        const img = await loadImage(asset.url);
        if (!img) throw new Error('图片解码失败');
        const runKey = assetRuntimeKey(asset.assetId, asset.version);
        resources.images[runKey] = img;
        Object.assign(state.slots[idx], {
          imageId: runKey,
          assetId: asset.assetId,
          version: asset.version,
          kind: 'upload',
          builtinId: null,
          missing: false,
        });
        buildSlotControls();
        scheduleRender();
        showNotice(`已上传 ${file.name} 为素材 ${asset.assetId} v${asset.version}`, 'info');
      } catch (err) {
        showNotice(`上传失败：${err.message}`, 'error');
      }
    };

    slotControls.append(sec);
  });
}

function buildFxControls() {
  const fx = state.fx;
  paneFx.innerHTML = `
    <!-- 1. Pixel Sorting -->
    <div class="section">
      <div class="section-head">
        <span>1. 像素排序 / Pixel Sorting</span>
        <label class="toggle"><input type="checkbox" id="fxPsOn" ${fx.pixelSort.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>撕裂强度</label><input type="range" id="fxPsInt" min="0" max="1" step="0.02" value="${fx.pixelSort.intensity}" /><span class="val" id="fxPsIntV">${Math.round(fx.pixelSort.intensity * 100)}%</span></div>
      <div class="row"><label>亮度阈值</label><input type="range" id="fxPsThr" min="0.15" max="0.8" step="0.02" value="${fx.pixelSort.threshold}" /><span class="val" id="fxPsThrV">${fx.pixelSort.threshold.toFixed(2)}</span></div>
      <div class="row"><label>排序方向</label>
        <select id="fxPsDir">
          <option value="horizontal" ${fx.pixelSort.direction === 'horizontal' ? 'selected' : ''}>水平撕裂 (旧伤弥合风)</option>
          <option value="vertical" ${fx.pixelSort.direction === 'vertical' ? 'selected' : ''}>垂直流淌 (数字雨)</option>
        </select>
      </div>
    </div>

    <!-- 2. ASCII / Character Grid -->
    <div class="section">
      <div class="section-head">
        <span>2. ASCII / 字符栅格</span>
        <label class="toggle"><input type="checkbox" id="fxAscOn" ${fx.ascii.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>透明度</label><input type="range" id="fxAscOp" min="0" max="1" step="0.02" value="${fx.ascii.opacity}" /><span class="val" id="fxAscOpV">${Math.round(fx.ascii.opacity * 100)}%</span></div>
      <div class="row"><label>字符集</label>
        <select id="fxAscStyle">
          <option value="binary" ${fx.ascii.style === 'binary' ? 'selected' : ''}>二进制 01 矩阵</option>
          <option value="chevron" ${fx.ascii.style === 'chevron' ? 'selected' : ''}>方向箭头 >>>></option>
          <option value="classic" ${fx.ascii.style === 'classic' ? 'selected' : ''}>经典灰阶 .:-=+*#</option>
        </select>
      </div>
    </div>

    <!-- 3. Topographic Contours -->
    <div class="section">
      <div class="section-head">
        <span>3. 地形等高线 / Topographic</span>
        <label class="toggle"><input type="checkbox" id="fxTopoOn" ${fx.topo.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>透明度</label><input type="range" id="fxTopoOp" min="0" max="1" step="0.02" value="${fx.topo.opacity}" /><span class="val" id="fxTopoOpV">${Math.round(fx.topo.opacity * 100)}%</span></div>
      <div class="row"><label>等高线层数</label><input type="range" id="fxTopoLv" min="4" max="14" step="1" value="${fx.topo.levels}" /><span class="val" id="fxTopoLvV">${fx.topo.levels}</span></div>
    </div>

    <!-- 4. LiDAR Point Cloud -->
    <div class="section">
      <div class="section-head">
        <span>4. 点云 / LiDAR 边缘扫描</span>
        <label class="toggle"><input type="checkbox" id="fxLidOn" ${fx.lidar.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>透明度</label><input type="range" id="fxLidOp" min="0" max="1" step="0.02" value="${fx.lidar.opacity}" /><span class="val" id="fxLidOpV">${Math.round(fx.lidar.opacity * 100)}%</span></div>
      <div class="row"><label>点云密度</label><input type="range" id="fxLidDen" min="0.1" max="1" step="0.05" value="${fx.lidar.density}" /><span class="val" id="fxLidDenV">${Math.round(fx.lidar.density * 100)}%</span></div>
      <div class="row"><label>扫描环</label><label class="toggle"><input type="checkbox" id="fxLidRad" ${fx.lidar.radar ? 'checked' : ''} /> 叠加同心雷达扫描圆</label></div>
    </div>

    <!-- 5. Flow Field -->
    <div class="section">
      <div class="section-head">
        <span>5. 光流 / Flow Field</span>
        <label class="toggle"><input type="checkbox" id="fxFlOn" ${fx.flow.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>透明度</label><input type="range" id="fxFlOp" min="0" max="1" step="0.02" value="${fx.flow.opacity}" /><span class="val" id="fxFlOpV">${Math.round(fx.flow.opacity * 100)}%</span></div>
      <div class="row"><label>流线密度</label><input type="range" id="fxFlCnt" min="20" max="140" step="5" value="${fx.flow.count}" /><span class="val" id="fxFlCntV">${fx.flow.count}</span></div>
    </div>

    <!-- 6. Target Detection HUD -->
    <div class="section">
      <div class="section-head">
        <span>6. 目标识别框 / Endfield HUD</span>
        <label class="toggle"><input type="checkbox" id="fxHudOn" ${fx.hud.enabled ? 'checked' : ''} /> 启用</label>
      </div>
      <div class="row"><label>透明度</label><input type="range" id="fxHudOp" min="0" max="1" step="0.02" value="${fx.hud.opacity}" /><span class="val" id="fxHudOpV">${Math.round(fx.hud.opacity * 100)}%</span></div>
      <div class="row"><label>目标方框</label><label class="toggle"><input type="checkbox" id="fxHudBoxes" ${fx.hud.showBoxes !== false ? 'checked' : ''} /> 识别角框与标签</label></div>
      <div class="row"><label>侧边刻度</label><label class="toggle"><input type="checkbox" id="fxHudRuler" ${fx.hud.showRuler ? 'checked' : ''} /> 01–04 垂直标尺</label></div>
      <div class="row"><label>底部条码</label><label class="toggle"><input type="checkbox" id="fxHudBar" ${fx.hud.showBarcode ? 'checked' : ''} /> 技术条形码</label></div>
    </div>
  `;

  const bindCheck = (id, fn) => { document.getElementById(id).onchange = (e) => { fn(e.target.checked); scheduleRender(); }; };
  const bindRange = (id, valId, fmt, fn) => {
    document.getElementById(id).oninput = (e) => {
      const v = parseFloat(e.target.value);
      document.getElementById(valId).textContent = fmt(v);
      fn(v);
      scheduleRender();
    };
  };

  bindCheck('fxPsOn', (v) => (fx.pixelSort.enabled = v));
  bindRange('fxPsInt', 'fxPsIntV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.pixelSort.intensity = v));
  bindRange('fxPsThr', 'fxPsThrV', (v) => v.toFixed(2), (v) => (fx.pixelSort.threshold = v));
  document.getElementById('fxPsDir').onchange = (e) => { fx.pixelSort.direction = e.target.value; scheduleRender(); };

  bindCheck('fxAscOn', (v) => (fx.ascii.enabled = v));
  bindRange('fxAscOp', 'fxAscOpV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.ascii.opacity = v));
  document.getElementById('fxAscStyle').onchange = (e) => { fx.ascii.style = e.target.value; scheduleRender(); };

  bindCheck('fxTopoOn', (v) => (fx.topo.enabled = v));
  bindRange('fxTopoOp', 'fxTopoOpV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.topo.opacity = v));
  bindRange('fxTopoLv', 'fxTopoLvV', (v) => String(v), (v) => (fx.topo.levels = v));

  bindCheck('fxLidOn', (v) => (fx.lidar.enabled = v));
  bindRange('fxLidOp', 'fxLidOpV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.lidar.opacity = v));
  bindRange('fxLidDen', 'fxLidDenV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.lidar.density = v));
  bindCheck('fxLidRad', (v) => (fx.lidar.radar = v));

  bindCheck('fxFlOn', (v) => (fx.flow.enabled = v));
  bindRange('fxFlOp', 'fxFlOpV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.flow.opacity = v));
  bindRange('fxFlCnt', 'fxFlCntV', (v) => String(v), (v) => (fx.flow.count = v));

  bindCheck('fxHudOn', (v) => (fx.hud.enabled = v));
  bindRange('fxHudOp', 'fxHudOpV', (v) => `${Math.round(v * 100)}%`, (v) => (fx.hud.opacity = v));
  bindCheck('fxHudBoxes', (v) => (fx.hud.showBoxes = v));
  bindCheck('fxHudRuler', (v) => (fx.hud.showRuler = v));
  bindCheck('fxHudBar', (v) => (fx.hud.showBarcode = v));
}

function buildAiBadgePicker() {
  const box = document.getElementById('aiBadgePicker');
  if (!box) return;
  box.innerHTML = '';
  const selected = new Set(Array.isArray(state.aiBadges) ? state.aiBadges : []);
  AI_BADGE_CATALOG.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ai-chip ${selected.has(item.id) ? 'active' : ''} ${item.darkTile ? 'dark-tile' : ''}`;
    btn.innerHTML = `<img src="${item.url}" alt="${item.label}" /><span>${item.label}</span>`;
    btn.onclick = () => {
      if (!Array.isArray(state.aiBadges)) state.aiBadges = [];
      const idx = state.aiBadges.indexOf(item.id);
      if (idx >= 0) {
        state.aiBadges.splice(idx, 1);
      } else {
        state.aiBadges.push(item.id);
        state.showAiBadges = true;
        document.getElementById('showAiToggle').checked = true;
      }
      buildAiBadgePicker();
      scheduleRender();
    };
    box.append(btn);
  });
}

function syncTypoControls() {
  document.getElementById('aspectSelect').value = `${state.width}x${state.height}`;
  document.getElementById('layoutSelect').value = state.layout;
  document.getElementById('titleThemeSelect').value = state.titleTheme;
  document.getElementById('titlePosSelect').value = state.titlePos;
  document.getElementById('showTopChromeToggle').checked = state.showTopChrome !== false;
  document.getElementById('inTopLeftTitle').value = state.topLeftTitle ?? '';
  document.getElementById('inTopLeftBadge').value = state.topLeftBadge ?? '';
  document.getElementById('inAuthorRole').value = state.authorRole ?? '';
  document.getElementById('inTopRightKicker').value = state.topRightKicker ?? '';
  document.getElementById('inTopRightTitle').value = state.topRightTitle ?? '';
  document.getElementById('inScanTag').value = state.scanTag ?? '';
  document.getElementById('inKicker').value = state.kicker;
  document.getElementById('inTitle1').value = state.titleLine1;
  document.getElementById('inTitle2').value = state.titleLine2;
  document.getElementById('inSubtitle').value = state.subtitle;
  document.getElementById('inSeal').value = state.sealText;
  document.getElementById('inWatermark').value = state.watermark;
  document.getElementById('inAuthor').value = state.author;
  document.getElementById('showAiToggle').checked = !!state.showAiBadges;
  buildAiBadgePicker();

  document.getElementById('avatarStyleSelect').value = state.avatar.style;
  document.getElementById('inComment').value = state.commentText;
  document.getElementById('avScale').value = state.avatar.scale;
  document.getElementById('avScaleVal').textContent = `${Number(state.avatar.scale).toFixed(2)}×`;
  document.getElementById('avX').value = state.avatar.offsetX;
  document.getElementById('avXVal').textContent = `${state.avatar.offsetX}px`;
  document.getElementById('avY').value = state.avatar.offsetY;
  document.getElementById('avYVal').textContent = `${state.avatar.offsetY}px`;
  document.getElementById('avTicks').checked = state.avatar.showTicks;
}

function syncAllUI() {
  buildPresetButtons();
  buildSwatches();
  buildSlotControls();
  buildFxControls();
  syncTypoControls();
}

function wireStaticEvents() {
  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      btn.classList.add('active');
      const id = btn.dataset.tab;
      ['layout', 'fx', 'typo'].forEach((k) => {
        document.getElementById(`pane-${k}`).classList.toggle('hidden', k !== id);
      });
    };
  });

  document.getElementById('portfolioToggle').onclick = () => {
    appRoot.classList.toggle('pf-open');
  };
  document.getElementById('saveBtn').onclick = () => {
    saveNow();
  };
  saveChip.onclick = () => {
    if (getStatus().state === 'error') saveNow();
  };

  document.getElementById('aspectSelect').onchange = async (e) => {
    const [w, h] = e.target.value.split('x').map(Number);
    if (!hasDraft()) {
      state.width = w;
      state.height = h;
      state.aspectKey = aspectKeyFor(w, h);
      scheduleRender();
      return;
    }
    suppressDirty = true;
    await switchAspect(w, h);
    suppressDirty = false;
  };
  document.getElementById('layoutSelect').onchange = (e) => { state.layout = e.target.value; scheduleRender(); };
  document.getElementById('titleThemeSelect').onchange = (e) => { state.titleTheme = e.target.value; scheduleRender(); };
  document.getElementById('titlePosSelect').onchange = (e) => { state.titlePos = e.target.value; scheduleRender(); };

  const bindText = (id, key) => {
    document.getElementById(id).oninput = (e) => { state[key] = e.target.value; scheduleRender(); };
  };
  bindText('inTopLeftTitle', 'topLeftTitle');
  bindText('inTopLeftBadge', 'topLeftBadge');
  bindText('inAuthorRole', 'authorRole');
  bindText('inTopRightKicker', 'topRightKicker');
  bindText('inTopRightTitle', 'topRightTitle');
  bindText('inScanTag', 'scanTag');
  bindText('inKicker', 'kicker');
  bindText('inTitle1', 'titleLine1');
  bindText('inTitle2', 'titleLine2');
  bindText('inSubtitle', 'subtitle');
  bindText('inSeal', 'sealText');
  bindText('inWatermark', 'watermark');
  bindText('inAuthor', 'author');
  bindText('inComment', 'commentText');

  document.getElementById('showTopChromeToggle').onchange = (e) => { state.showTopChrome = e.target.checked; scheduleRender(); };
  document.getElementById('showAiToggle').onchange = (e) => { state.showAiBadges = e.target.checked; scheduleRender(); };
  document.getElementById('avatarStyleSelect').onchange = (e) => { state.avatar.style = e.target.value; scheduleRender(); };
  document.getElementById('avTicks').onchange = (e) => { state.avatar.showTicks = e.target.checked; scheduleRender(); };

  document.getElementById('avScale').oninput = (e) => {
    state.avatar.scale = parseFloat(e.target.value);
    document.getElementById('avScaleVal').textContent = `${state.avatar.scale.toFixed(2)}×`;
    scheduleRender();
  };
  document.getElementById('avX').oninput = (e) => {
    state.avatar.offsetX = parseInt(e.target.value, 10);
    document.getElementById('avXVal').textContent = `${state.avatar.offsetX}px`;
    scheduleRender();
  };
  document.getElementById('avY').oninput = (e) => {
    state.avatar.offsetY = parseInt(e.target.value, 10);
    document.getElementById('avYVal').textContent = `${state.avatar.offsetY}px`;
    scheduleRender();
  };
  document.getElementById('avatarUpload').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const asset = await uploadAsset(file, {
        kind: 'avatar',
        assetId: state.avatar.assetId || undefined,
      });
      const img = await loadImage(asset.url);
      if (!img) throw new Error('图片解码失败');
      resources.avatar = img;
      const runKey = assetRuntimeKey(asset.assetId, asset.version);
      resources.images[runKey] = img;
      Object.assign(state.avatar, {
        assetId: asset.assetId,
        version: asset.version,
        missing: false,
      });
      scheduleRender();
      showNotice(`已换头像：${file.name}（素材 ${asset.assetId} v${asset.version}）`, 'info');
    } catch (err) {
      showNotice(`头像上传失败：${err.message}`, 'error');
    }
  };

  document.getElementById('safeZoneToggle').onchange = (e) => { state.showSafeZone = e.target.checked; scheduleRender(); };
  document.getElementById('zoomOut').onclick = () => setViewZoom(viewZoom - 0.1);
  document.getElementById('zoomIn').onclick = () => setViewZoom(viewZoom + 0.1);
  document.getElementById('zoomReset').onclick = () => setViewZoom(1);
  document.getElementById('seedBtn').onclick = () => {
    state.seed = Math.floor(1000 + Math.random() * 8999);
    scheduleRender();
  };

  document.getElementById('exportBtn').onclick = () => {
    const prevSafe = state.showSafeZone;
    state.showSafeZone = false;
    renderPoster(canvas, state, resources);
    const info = getActiveDraft();
    const project = info.projectName || state.topLeftTitle || 'Cover';
    const variant = info.variantName || presetLabel(state.presetKey);
    const ratio = (state.aspectKey || aspectKeyFor(state.width, state.height)).replace(':', '-');
    const prefix = `${project}-${variant}-${ratio}-${state.width}x${state.height}`.replace(
      /[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g,
      '-'
    );
    const link = document.createElement('a');
    link.download = `${prefix || 'Cover'}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    state.showSafeZone = prevSafe;
    renderNow();
  };
}

// Programmatic API for preset switching, saving, editing layers & lossless dataURL export
window.coverStudio = {
  setPreset(key) {
    if (!PRESETS[key]) return false;
    openScratch(key);
    return true;
  },
  openVariant(projectId, variantId) {
    return openVariant(projectId, variantId);
  },
  autoDesign: {
    open: () => (designWorkbench ? designWorkbench.open() : null),
    close: () => (designWorkbench ? designWorkbench.close() : null),
    api: () => designWorkbench,
  },
  save() {
    return saveNow();
  },
  async setCanvasSize(width, height) {
    await switchAspect(Number(width), Number(height));
    await new Promise((resolve) => setTimeout(resolve, 80));
    return { width: state.width, height: state.height, aspectKey: getActiveDraft().aspectKey };
  },
  getDraftInfo() {
    return getActiveDraft();
  },
  getStatus() {
    return getStatus();
  },
  getPortfolio() {
    return getPortfolioData();
  },
  getState() {
    return JSON.parse(JSON.stringify(state));
  },
  exportDataUrl() {
    const prevSafe = state.showSafeZone;
    state.showSafeZone = false;
    renderPoster(canvas, state, resources);
    const dataUrl = canvas.toDataURL('image/png');
    state.showSafeZone = prevSafe;
    return dataUrl;
  },
  editor: editorApi,
  getLayers() {
    return JSON.parse(JSON.stringify(state.layers || []));
  },
  getNodeBounds(nodeId) {
    const b = worldBounds(state.layers || [], nodeId);
    return b ? JSON.parse(JSON.stringify(b)) : null;
  },
  getNode(nodeId) {
    const node = (state.layers || []).find((n) => n.nodeId === nodeId);
    return node ? JSON.parse(JSON.stringify(node)) : null;
  },
  getTextLayout(nodeId) {
    const node = (state.layers || []).find((n) => n.nodeId === nodeId);
    if (!node) return null;
    const layout = layoutText(measureCtx(), node, { globalSeed: state.seed });
    return {
      width: layout.width,
      height: layout.height,
      lines: layout.lines.map((line) => ({
        text: line.text,
        x: line.x,
        top: line.top,
        width: line.width,
        height: line.height,
        baseline: line.baseline,
        hard: line.hard,
        wrapped: line.wrapped,
        glyphs: line.glyphs.length,
      })),
      glyphCount: layout.glyphs.length,
      rotatedGlyphs: layout.glyphs.filter((glyph) => glyph.rotate).length,
      wrapped: layout.wrapped,
      wrappedLines: layout.wrappedLines,
      manualBreaks: layout.manualBreaks,
      emptyTrimmed: layout.emptyTrimmed,
      vertical: layout.vertical,
      missingFont: layout.missingFont,
      fontKey: layout.fontKey,
      fontLabel: layout.fontLabel,
      fallbackKey: layout.fallbackKey,
      fallbackLabel: layout.fallbackLabel,
      fxSeed: layout.fxSeed,
      hasFx: layout.hasFx,
      pad: layout.pad,
      text: node.text,
    };
  },
  refitTextNodes(ids) {
    return editorApi.refitTextNodes(ids || null);
  },
  planOverflow(textId) {
    return editorApi.planOverflow(textId);
  },
  previewOverflow(textId, key) {
    return editorApi.previewOverflow(textId, key);
  },
  applyOverflow(textId, key) {
    return editorApi.applyOverflow(textId, key);
  },
  clearPreview() {
    return editorApi.clearPreview();
  },
  getPreviewInfo() {
    return editorApi.getPreviewInfo();
  },
  selectByRole(role) {
    const node = (state.layers || []).find((n) => n.role === role);
    if (!node) return null;
    editorApi.selectNode(node.nodeId);
    return node.nodeId;
  },
  convertToLayers() {
    convertCurrentToLayers();
    return true;
  },
  importAsset(options) {
    return importExternalAsset(options || {});
  },
  setViewZoom(value) {
    return setViewZoom(value);
  },
  getViewZoom() {
    return viewZoom;
  },
};

function convertCurrentToLayers() {
  const flat = state;
  if (Array.isArray(flat.layers) && flat.layers.length && flat.renderMode === 'layers') {
    showNotice('当前已经是可编辑图层模式', 'info');
    return false;
  }
  suppressDirty = true;
  flat.layers = annotateLayers(legacyFlatToLayers(flat, measureCtx()), flat.seed);
  flat.renderMode = flat.layers.length ? 'layers' : 'legacy';
  suppressDirty = false;
  editorApi.reset();
  renderNow();
  editorApi.rebuildPanels();
  selectionPanel?.refresh(true);
  markDirty();
  showNotice(`已把当前预设副本转换为 ${flat.layers.length} 个可编辑图层对象`, 'info');
  return true;
}

/* ── 阶段 04：自动设计所需的浏览器环境适配 ───────────── */

function createDesignMeasure(seed) {
  return (text, style) => {
    const layout = layoutText(measureCtx(), { text, style }, { globalSeed: seed });
    return { width: layout.width, height: layout.height };
  };
}

function designImageCatalog() {
  const builtins = BUILTIN_IMAGES.map((item) => {
    const img = resources.images[item.id];
    return {
      assetId: item.id,
      version: 1,
      builtinId: item.id,
      width: img?.naturalWidth || 1600,
      height: img?.naturalHeight || 900,
      label: item.label,
      group: '内置截图',
      url: item.url,
    };
  });
  const draftInfo = getActiveDraft();
  const uploads = [];
  if (draftInfo.projectId) {
    for (const asset of assetRegistry().values()) {
      if (asset.kind === 'builtin') continue;
      uploads.push({
        assetId: asset.assetId,
        version: asset.version,
        builtinId: null,
        width: asset.width || resources.images[assetRuntimeKey(asset.assetId, asset.version)]?.naturalWidth || 0,
        height: asset.height || resources.images[assetRuntimeKey(asset.assetId, asset.version)]?.naturalHeight || 0,
        label: asset.filename || `本稿上传 · ${asset.assetId}`,
        group: '本稿上传',
        url: `/media/${draftInfo.projectId}/${asset.path}?v=${asset.version}`,
      });
    }
  }
  return [...builtins, ...uploads.filter((u) => u.width > 0 && u.height > 0)];
}

async function renderEngineCanvas(engine) {
  const tempResources = {
    images: { ...resources.images },
    avatar: resources.avatar,
    logos: { ...resources.logos },
    masks: { ...resources.masks },
  };
  for (const mask of engine.masks || []) {
    if (mask?.maskId) tempResources.masks[mask.maskId] = mask;
  }
  await loadEngineAssets(engine, {
    resources: tempResources,
    loadImage,
    defaultAvatar: resources.avatar,
  });
  const flat = flatForEngine(engine, engine.activeAspect);
  flat.showSafeZone = false;
  const canvasEl = document.createElement('canvas');
  renderPoster(canvasEl, flat, tempResources, { mode: flat.renderMode === 'layers' ? 'layers' : undefined });
  return canvasEl;
}

async function loadAssetImage(asset) {
  if (!asset) return null;
  const url = asset.url || `/media/${getActiveDraft().projectId}/${asset.path}?v=${asset.version}`;
  const img = await loadImage(url);
  if (img) resources.images[assetRuntimeKey(asset.assetId, asset.version)] = img;
  return img;
}

/** 阶段 05：导入外部独立素材（贴纸 / 印章 / 边框 / 纹理 / 艺术字）为可编辑图层。 */
async function importExternalAsset({ file = null, dataUrl = null, filename = '', role = 'sticker', artTextSource = null } = {}) {
  const flat = state;
  let asset = null;
  if (file) asset = await uploadAsset(file, { kind: 'upload' });
  else if (dataUrl) asset = await uploadAssetFromDataUrl(dataUrl, { filename: filename || 'import.png' });
  else throw new Error('缺少素材内容');
  await loadAssetImage(asset);
  const img = resources.images[assetRuntimeKey(asset.assetId, asset.version)];
  const naturalW = img?.naturalWidth || asset.width || 400;
  const naturalH = img?.naturalHeight || asset.height || 400;
  const maxW = Math.max(80, Math.round(flat.width * 0.5));
  const scale = Math.min(1, maxW / Math.max(1, naturalW));
  const w = Math.round(naturalW * scale);
  const h = Math.round(naturalH * scale);
  let sourceNodeId = artTextSource?.nodeId || null;
  let sourceText = artTextSource?.text || '';
  if (role === 'arttext' && !sourceNodeId) {
    const source =
      (flat.layers || []).find((node) => node.type === 'text' && node.role === 'title') ||
      (flat.layers || []).find((node) => node.type === 'text');
    sourceNodeId = source?.nodeId || null;
    sourceText = source?.text || '';
  }
  const node = createImportedNode({
    assetId: asset.assetId,
    version: asset.version,
    role,
    name: `${IMPORT_ROLE_LABELS[role] || '外部素材'} · ${filename || file?.name || asset.assetId}`,
    x: Math.round((flat.width - w) / 2),
    y: Math.round((flat.height - h) / 2),
    w,
    h,
    artText: role === 'arttext' ? { sourceNodeId, sourceText } : null,
  });
  if (!node) throw new Error('素材 ID 不合法');
  editorApi.mutateLayers(`导入${IMPORT_ROLE_LABELS[role] || '外部素材'}`, (layers) => [...layers, node]);
  editorApi.selectNode(node.nodeId);
  showNotice(`已导入${IMPORT_ROLE_LABELS[role] || '外部素材'}：${filename || file?.name || asset.assetId}`, 'info');
  return node;
}

function wireImportAsset() {
  const input = document.getElementById('importUpload');
  const roleSelect = document.getElementById('importRole');
  if (!input) return;
  input.onchange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const role = roleSelect?.value || guessImportRole(file.name, file.type);
      await importExternalAsset({ file, filename: file.name, role });
    } catch (err) {
      showNotice(`导入外部素材失败：${err.message}`, 'error');
    }
  };
}

function attachEditor() {
  initEditor({
    getFlat: () => state,
    canvas,
    overlay: overlayCanvas,
    renderNow,
    markDirty: () => {
      if (!suppressDirty) markDirty();
    },
    showNotice,
    getCtx: measureCtx,
    getAssetCatalog: () => [...builtinCatalog(), ...uploadedCatalog()],
    loadAssetImage,
    convertToLayers: convertCurrentToLayers,
    onSelectionChange: () => selectionPanel?.refresh(),
    onLayersChanged: () => selectionPanel?.refreshDynamic?.(),
    onHistoryChange: ({ canUndo, canRedo }) => {
      const undoBtn = document.getElementById('lpUndo');
      const redoBtn = document.getElementById('lpRedo');
      if (undoBtn) undoBtn.disabled = !canUndo;
      if (redoBtn) redoBtn.disabled = !canRedo;
    },
  });
  editorReady = true;
}

(async function init() {
  await preloadAll();
  registerBuiltinAssets(resources.images);

  const hooks = {
    getFlatState: () => state,
    applyFlatState(flat) {
      suppressDirty = true;
      const keepSafeZone = state.showSafeZone;
      state = flat;
      state.showSafeZone = keepSafeZone;
      if (Array.isArray(state.layers) && state.layers.length) {
        state.layers = annotateLayers(state.layers, state.seed);
      }
      syncMaskResources(state.masks);
      syncAllUI();
      if (editorReady) {
        editorApi.reset();
        state._compareLegacy = false;
        renderNow();
        editorApi.rebuildPanels();
        selectionPanel?.refresh(true);
      } else {
        renderPoster(canvas, state, resources, state.renderMode === 'layers' ? { mode: 'layers' } : {});
      }
      suppressDirty = false;
    },
    ensureLayers(flat) {
      const converted = ensureLayersForFlat(flat, measureCtx());
      return converted;
    },
    renderNow,
    canvas,
    resources,
    loadImage,
    defaultAvatar: resources.avatar,
    onStatus: updateSaveChip,
    onPortfolioChange: (data) => panel?.update(data),
    onDraftChange: () => updateDraftChip(),
  };
  initPersistence(hooks);

  wireStaticEvents();
  syncAllUI();

  panel = initPortfolioPanel({ root: portfolioPanel });
  attachEditor();
  maskEditor = initMaskEditor({
    getFlat: () => state,
    resources,
    showNotice,
    markDirty,
    modal: document.getElementById('maskModal'),
  });
  selectionPanel = initSelectionPanel({
    container: selectionPanelEl,
    modal: syncModal,
    getFlat: () => state,
    getCtx: measureCtx,
    getAssetCatalog: () => [...builtinCatalog(), ...uploadedCatalog()],
    showNotice,
    refreshPortfolio,
    onMaskAction(action, node) {
      if (action === 'open') {
        maskEditor.open(node.nodeId);
        return;
      }
      if (action === 'foreground') {
        const result = maskEditor.createForeground(node.nodeId);
        if (result.ok) {
          showNotice(`已生成蒙版前景「${node.name} · 蒙版前景」，主体会遮住其后面的文字`, 'info');
          editorApi.selectNode(result.nodeId);
        } else {
          showNotice(result.reason || '生成蒙版前景失败', 'error');
        }
        return;
      }
      if (action === 'remove') {
        const result = maskEditor.removeMask(node.nodeId);
        showNotice(result.maskId ? `已移除蒙版 ${result.maskId}` : '该图层没有蒙版', 'info');
      }
    },
    onMaskFile(node, file) {
      maskEditor.open(node.nodeId);
      maskEditor.importGrayFile(file).then((result) => {
        if (result.ok) showNotice(`已导入灰度蒙版（覆盖率 ${Math.round(result.mask.coverage * 100)}%），确认后点「应用到图层」`, 'info');
        else showNotice(`蒙版与原图不符：${result.issues.join('；')}，请重新选择`, 'error');
      });
    },
    onImageAction(action, node) {
      if (action === 'asset-restore') {
        editorApi.mutateLayers('回退素材版本', (layers) => restorePreviousAsset(layers, node.nodeId));
        showNotice('已回到上一个素材版本，变换与层级保持不变', 'info');
        return;
      }
      if (action === 'arttext-link') {
        const source = editorApi.getSelectedNodes().find((item) => item.type === 'text')
          || (state.layers || []).find((item) => item.type === 'text' && item.role === 'title')
          || (state.layers || []).find((item) => item.type === 'text');
        if (!source) {
          showNotice('没有可关联的文字图层', 'error');
          return;
        }
        editorApi.mutateLayers('关联艺术字原文', (layers) =>
          linkArtText(layers, node.nodeId, { sourceNodeId: source.nodeId, sourceText: source.text })
        );
        showNotice(`艺术字已关联「${source.name}」的原文，改字后会标记需更新`, 'info');
        return;
      }
      if (action === 'arttext-editable') {
        editorApi.mutateLayers('艺术字转可编辑文字', (layers) => artTextToEditable(layers, node.nodeId).layers);
        showNotice('已临时转为可编辑文字，位置与尺寸保持不变', 'info');
      }
    },
  });
  designWorkbench = initDesignWorkbench({
    getFlat: () => state,
    createMeasure: createDesignMeasure,
    prepareLayers: (layers, seed) => annotateLayers(layers, seed),
    buildEngine: (flat, options) => buildEngine(flat, options),
    renderEngineCanvas,
    thumbnailDataUrl: (sourceCanvas, width) => thumbnailDataUrl(sourceCanvas, width),
    presetDefaults,
    getImageCatalog: designImageCatalog,
    showNotice,
  });
  window.coverStudio.design = designWorkbench;
  document.getElementById('autoDesignBtn').onclick = () => designWorkbench.open();
  handoffPanel = initHandoffPanel({
    host: document.getElementById('handoffBody'),
    modal: document.getElementById('handoffModal'),
    getFlat: () => state,
    getCtx: () => measureCtx(),
    showNotice,
  });
  window.coverStudio.handoff = handoffPanel;
  window.coverStudio.mask = maskEditor;
  document.getElementById('handoffBtn').onclick = () => handoffPanel.open();
  wireImportAsset();
  appRoot.classList.add('pf-open');

  const params = new URLSearchParams(location.search);
  await boot({
    presetKey: params.get('preset') || 'myriadArctic',
    variant: params.get('variant'),
  });

  updateSaveChip(getStatus());
  editorApi.rebuildPanels();
  selectionPanel.refresh(true);
  window.__coverStudioReady = true;
})();
