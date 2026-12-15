import { ACCENT_SWATCHES, AI_BADGE_CATALOG, BUILTIN_IMAGES, PRESETS } from './presets.js';
import { renderPoster } from './renderer.js';

const clone = (obj) => JSON.parse(JSON.stringify(obj));

const canvas = document.getElementById('posterCanvas');
const stageMeta = document.getElementById('stageMeta');
const presetBar = document.getElementById('presetBar');
const slotControls = document.getElementById('slotControls');
const paneFx = document.getElementById('pane-fx');

const resources = {
  images: {},
  avatar: null,
  logos: {},
};

let activePresetKey = 'myriadArctic';
let state = clone(PRESETS[activePresetKey]);
state.showSafeZone = false;

let rafPending = false;
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    renderPoster(canvas, state, resources);
    stageMeta.textContent = `${state.width} × ${state.height} · ${state.layout.toUpperCase()} · SEED ${state.seed}`;
  });
}

function loadImage(url) {
  return new Promise((resolve) => {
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
    btn.className = `preset-btn ${key === activePresetKey ? 'active' : ''}`;
    btn.textContent = preset.name;
    btn.onclick = () => {
      activePresetKey = key;
      const keepSafe = state.showSafeZone;
      state = clone(PRESETS[key]);
      state.showSafeZone = keepSafe;
      syncAllUI();
      scheduleRender();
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

function buildSlotControls() {
  slotControls.innerHTML = '';
  const slotNames = ['主画面 / 顶层横图', '中层横图 / 左切片', '底层横图 / 右切片'];
  state.slots.forEach((slot, idx) => {
    const sec = document.createElement('div');
    sec.className = 'section';

    const optsHtml = BUILTIN_IMAGES.map(
      (it) => `<option value="${it.id}" ${slot.imageId === it.id ? 'selected' : ''}>${it.label}</option>`
    ).join('');

    sec.innerHTML = `
      <div class="section-head">
        <span>画面槽 ${idx + 1} · ${slotNames[idx]}</span>
        <label class="upload-label">上传本地图<input type="file" accept="image/*" data-upload="${idx}" /></label>
      </div>
      <div class="row">
        <label>素材图</label>
        <select data-img="${idx}">${optsHtml}</select>
      </div>
      <div class="row">
        <label>缝线标注</label>
        <input type="text" data-lbl="${idx}" value="${slot.label || ''}" />
      </div>
      <div class="row">
        <label>缩放裁切</label>
        <input type="range" min="1.0" max="1.65" step="0.02" value="${slot.zoom}" data-zoom="${idx}" />
        <span class="val" data-zoom-val="${idx}">${slot.zoom.toFixed(2)}×</span>
      </div>
      <div class="row">
        <label>上下焦点</label>
        <input type="range" min="0.0" max="1.0" step="0.02" value="${slot.offsetY}" data-oy="${idx}" />
        <span class="val" data-oy-val="${idx}">${Math.round(slot.offsetY * 100)}%</span>
      </div>
    `;

    sec.querySelector(`[data-img="${idx}"]`).onchange = (e) => {
      state.slots[idx].imageId = e.target.value;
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
    sec.querySelector(`[data-upload="${idx}"]`).onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const customId = `custom_${idx}_${Date.now()}`;
      const url = URL.createObjectURL(file);
      loadImage(url).then((img) => {
        if (!img) return;
        resources.images[customId] = img;
        BUILTIN_IMAGES.push({ id: customId, label: `本地: ${file.name}`, url });
        state.slots[idx].imageId = customId;
        buildSlotControls();
        scheduleRender();
      });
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
  document.getElementById('avScaleVal').textContent = `${state.avatar.scale.toFixed(2)}×`;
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

  document.getElementById('aspectSelect').onchange = (e) => {
    const [w, h] = e.target.value.split('x').map(Number);
    state.width = w;
    state.height = h;
    scheduleRender();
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
  document.getElementById('avatarUpload').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    loadImage(URL.createObjectURL(file)).then((img) => {
      if (!img) return;
      resources.avatar = img;
      scheduleRender();
    });
  };

  document.getElementById('safeZoneToggle').onchange = (e) => { state.showSafeZone = e.target.checked; scheduleRender(); };
  document.getElementById('seedBtn').onclick = () => {
    state.seed = Math.floor(1000 + Math.random() * 8999);
    scheduleRender();
  };

  document.getElementById('exportBtn').onclick = () => {
    const prevSafe = state.showSafeZone;
    state.showSafeZone = false;
    renderPoster(canvas, state, resources);
    const link = document.createElement('a');
    const prefix = (state.watermark || state.topLeftTitle || 'Cover').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '');
    link.download = `${prefix || 'Cover'}-${activePresetKey}-${state.width}x${state.height}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    state.showSafeZone = prevSafe;
    scheduleRender();
  };
}

// Programmatic API for instant preset switching & lossless dataURL export
window.coverStudio = {
  setPreset(key) {
    if (!PRESETS[key]) return false;
    activePresetKey = key;
    state = clone(PRESETS[key]);
    state.showSafeZone = false;
    syncAllUI();
    renderPoster(canvas, state, resources);
    return true;
  },
  exportDataUrl() {
    state.showSafeZone = false;
    renderPoster(canvas, state, resources);
    return canvas.toDataURL('image/png');
  },
};

(async function init() {
  const params = new URLSearchParams(location.search);
  const p = params.get('preset');
  if (p && PRESETS[p]) {
    activePresetKey = p;
    state = clone(PRESETS[p]);
    state.showSafeZone = false;
  }
  await preloadAll();
  wireStaticEvents();
  syncAllUI();
  renderPoster(canvas, state, resources);
  window.__coverStudioReady = true;
})();
