// 阶段 02/03 右侧「选中对象」属性面板（文字排印 / 六种字效 / 底板与溢出）+ 跨稿标题同步
import { editorApi } from './editor.js';
import { patchTextNode, finalizeEditedLayers } from './layers-build.js';
import {
  isLocked,
  planTitleSync,
  patchNode,
  patchNodeStyle,
  patchNodeTransform,
  plateOverflowInfo,
  plateLinkedTextIds,
} from '../shared/layers.mjs';
import {
  FONT_CATALOG,
  FONT_KEYS,
  FX_LABELS,
  normalizeTextFx,
  resolveFont,
  detectFontMissing,
} from '../shared/typography.mjs';
import { apiRequest, getActiveDraft, refreshPortfolio } from './persistence.js';

const SYNC_ROLES = ['title', 'title-1', 'title-2', 'subtitle', 'seriesName', 'kicker', 'seal', 'eyebrow', 'issue', 'sealVertical'];
const TYPE_LABEL = { text: '文字', image: '图片', shape: '形状', group: '分组' };
const TEXT_REFIT_KEYS = new Set([
  'text',
  'font',
  'size',
  'weight',
  'letterSpacing',
  'lineHeight',
  'align',
  'scaleX',
  'scaleY',
  'skew',
  'vertical',
  'stagger',
  'maxWidth',
  'maxHeight',
  'fxSeed',
  'platePadX',
  'platePadY',
]);

let env = null;
let syncState = null;

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export function initSelectionPanel(nextEnv) {
  env = nextEnv;
  env.container.addEventListener('click', onPanelClick);
  env.container.addEventListener('input', onPanelInput);
  env.container.addEventListener('change', onPanelChange);
  if (env.modal) {
    env.modal.addEventListener('click', (event) => {
      if (event.target === env.modal) closeSyncModal();
    });
  }
  return { refresh, refreshDynamic, openSyncModal };
}

const ctx = () => env.getCtx();

/* ── 阶段 03：文字排印 / 字效 / 底板溢出面板片段 ─────── */

function fontWarningHtml(node) {
  const font = resolveFont(node.style?.font, detectFontMissing);
  if (!font.missing) return '';
  return `<div class="missing-note" id="selFontWarn" data-missing-font="${esc(font.key)}">缺字体：未安装「${esc(font.label)}」，当前以替代字体「${esc(font.fallbackLabel)}」预览；导出前可替换字体或继续使用替代预览。</div>`;
}

function measureHtml(node) {
  const m = node.measure;
  if (!m) return '';
  const parts = [`实测字框 ${m.width}×${m.height}px`, `${m.lines} 行`];
  if (m.manualBreaks) parts.push(`手动断行 ${m.manualBreaks}`);
  if (m.wrapped) parts.push('自然换行');
  if (m.emptyTrimmed) parts.push('已修剪空行');
  if (m.vertical) parts.push('竖排');
  parts.push(`种子 ${m.fxSeed ?? '—'}`);
  return `<div class="sel-measure" id="measureText">${parts.map(esc).join(' · ')}</div>`;
}

function overflowHtml(node) {
  if (!node.style?.plateId) return '';
  const plan = editorApi.planOverflow(node.nodeId);
  if (!plan.info?.overflow) return '';
  const preview = editorApi.getPreviewInfo();
  const locked = isLocked(editorApi.getLayersSnapshot(), node.nodeId);
  const dis = locked ? 'disabled' : '';
  const options = plan.options
    .map((o) => {
      const previewDisabled = locked || (o.key === 'widen' && !o.allowed) ? 'disabled' : '';
      const applyDisabled = locked || !o.allowed ? 'disabled' : '';
      const active = preview?.key === o.key ? 'active' : '';
      return `
        <div class="ov-opt ${active}" data-overflow-card="${esc(o.key)}">
          <div class="ov-opt-head"><strong>${esc(o.label)}</strong><span>${esc(o.summary)}</span></div>
          ${o.reason ? `<div class="ov-reason">${esc(o.reason)}</div>` : ''}
          <div class="ov-actions">
            <button data-overflow-preview="${esc(o.key)}" ${previewDisabled}>预览${esc(o.label)}</button>
            <button data-overflow-apply="${esc(o.key)}" ${applyDisabled}>应用${esc(o.label)}</button>
          </div>
        </div>`;
    })
    .join('');
  const cancelBtn = preview
    ? `<button class="ov-cancel" data-overflow-preview="cancel" ${dis}>退出预览（当前：${esc(preview.key)}）</button>`
    : '';
  return `<div class="missing-note overflow-note" data-overflow-prompt>
      <strong>文字溢出关联底板</strong>：文字 ${plan.info.textW}×${plan.info.textH}px，底板「${esc(plan.info.plateName)}」内区 ${plan.info.innerW}×${plan.info.innerH}px${plan.info.locked ? '（底板已锁定，保持原位）' : ''}
    </div>
    <div class="ov-list">${options}</div>${cancelBtn}`;
}

function fxCheck(key, label, on, disabled) {
  return `<label class="sel-check fx-head"><input type="checkbox" data-scope="fx" data-key="${key}" ${on ? 'checked' : ''} ${disabled} /> <strong>${label}</strong></label>`;
}

function fxRange(key, label, min, max, step, value, disabled) {
  return `<div class="sel-row"><label>${label}</label><input type="range" min="${min}" max="${max}" step="${step}" data-scope="fx" data-key="${key}" data-val="${key}" value="${value}" ${disabled} /><span class="val" data-val="${key}">${formatReadout(key, Number(value))}</span></div>`;
}

function fxColor(key, label, value, disabled) {
  return `<label class="sel-color">${label}<input type="color" data-scope="fx" data-key="${key}" value="${value}" ${disabled} /></label>`;
}

function fxSelect(key, label, value, options, disabled) {
  return `<label class="sel-color">${label}<select data-scope="fx" data-key="${key}" ${disabled}>${options
    .map(([v, t]) => `<option value="${v}" ${value === v ? 'selected' : ''}>${t}</option>`)
    .join('')}</select></label>`;
}

function fxSectionHtml(style, disabled) {
  const fx = style.fx;
  return `
    <div class="fx-block ${fx.gradient.on ? 'on' : ''}">
      ${fxCheck('gradient.on', '渐变 Gradient', fx.gradient.on, disabled)}
      <div class="sel-grid2">
        ${fxColor('gradient.from', '起始色', fx.gradient.from, disabled)}
        ${fxColor('gradient.to', '结束色', fx.gradient.to, disabled)}
      </div>
      ${fxRange('gradient.angle', '渐变角度', 0, 360, 1, fx.gradient.angle, disabled)}
    </div>
    <div class="fx-block ${fx.halftone.on ? 'on' : ''}">
      ${fxCheck('halftone.on', '网点 Halftone', fx.halftone.on, disabled)}
      <div class="sel-grid2">
        ${fxColor('halftone.color', '网点颜色', fx.halftone.color, disabled)}
        ${fxRange('halftone.size', '网点大小', 3, 40, 1, fx.halftone.size, disabled)}
      </div>
      ${fxRange('halftone.angle', '网点角度', 0, 180, 1, fx.halftone.angle, disabled)}
    </div>
    <div class="fx-block ${fx.scan.on ? 'on' : ''}">
      ${fxCheck('scan.on', '扫描纹 Scanlines', fx.scan.on, disabled)}
      <div class="sel-grid2">
        ${fxColor('scan.color', '纹理颜色', fx.scan.color, disabled)}
        ${fxRange('scan.gap', '间隔', 2, 40, 1, fx.scan.gap, disabled)}
        ${fxRange('scan.thickness', '线宽', 0.5, 20, 0.5, fx.scan.thickness, disabled)}
        ${fxRange('scan.angle', '纹理方向', 0, 180, 1, fx.scan.angle, disabled)}
      </div>
    </div>
    <div class="fx-block ${fx.ink.on ? 'on' : ''}">
      ${fxCheck('ink.on', '破墨 Ink Bleed', fx.ink.on, disabled)}
      ${fxRange('ink.strength', '破墨强度', 0, 1, 0.05, fx.ink.strength, disabled)}
      <div class="pf-hint">按字效种子在字形边缘与内部做确定性侵蚀，只影响字形像素。</div>
    </div>
    <div class="fx-block ${fx.knockout.on ? 'on' : ''}">
      ${fxCheck('knockout.on', '局部镂空 Knockout', fx.knockout.on, disabled)}
      <div class="sel-grid2">
        ${fxSelect('knockout.shape', '镂空形状', fx.knockout.shape, [['band', '横带'], ['circle', '圆孔'], ['slash', '斜切']], disabled)}
        ${fxRange('knockout.size', '镂空尺寸', 3, 100, 1, fx.knockout.size, disabled)}
        ${fxRange('knockout.pos', '镂空位置', 0, 100, 1, fx.knockout.pos, disabled)}
        ${fxRange('knockout.angle', '镂空方向', -90, 90, 1, fx.knockout.angle, disabled)}
      </div>
    </div>
    <div class="fx-block ${fx.stroke.on ? 'on' : ''}">
      ${fxCheck('stroke.on', '独立描边 Stroke', fx.stroke.on, disabled)}
      <div class="sel-grid2">
        ${fxColor('stroke.color', '描边色', fx.stroke.color, disabled)}
        ${fxSelect('stroke.mode', '描边位置', fx.stroke.mode, [['outside', '字形外侧'], ['center', '居中叠加']], disabled)}
        ${fxRange('stroke.width', '描边宽度', 0, 40, 0.5, fx.stroke.width, disabled)}
      </div>
    </div>`;
}

function formatReadout(key, v) {
  if (!Number.isFinite(v)) return String(v);
  if (key.endsWith('angle')) return `${Math.round(v)}°`;
  if (key === 'ink.strength' || key === 'lineHeight' || key === 'zoom' || key === 'brightness' || key === 'contrast' || key === 'saturation') return v.toFixed(2);
  if (key === 'scaleX' || key === 'scaleY') return `${v.toFixed(2)}×`;
  if (key === 'opacity') return `${Math.round(v * 100)}%`;
  if (key === 'offsetX' || key === 'offsetY') return `${Math.round(v * 100)}%`;
  if (key === 'scan.thickness' || key === 'stroke.width') return String(Math.round(v * 10) / 10);
  return `${Math.round(v * 100) / 100}`;
}

/* ── 渲染面板 ─────────────────────────────────────────── */

let lastRenderKey = null;

export function refresh(force = false) {
  const host = env.container;
  if (!host) return;
  const node = editorApi.selectedSingle();
  const sel = editorApi.getSelection();
  const renderKey = `${node?.nodeId || ''}|${sel.join(',')}`;
  // 焦点在面板里时跳过无谓重绘，避免打断正在输入的字段；但选中对象变了必须重绘
  if (!force && renderKey === lastRenderKey && host.contains(document.activeElement) && document.activeElement !== host) return;
  lastRenderKey = renderKey;
  if (!node && !sel.length) {
    host.innerHTML = `<div class="sel-empty">未选中对象 · 在画布或左侧图层列表点选<br /><span>点选分组后可整组移动/旋转；双击或「进入组」单独编辑子项</span></div>`;
    host.classList.remove('has-selection');
    return;
  }
  if (!node) {
    host.innerHTML = `<div class="sel-empty">已选中 ${sel.length} 个对象 · 可整体移动、对齐、成组或删除</div>`;
    host.classList.add('has-selection');
    return;
  }
  host.classList.add('has-selection');
  const allLayers = editorApi.getLayersSnapshot();
  const locked = isLocked(allLayers, node.nodeId);
  const disabled = locked ? 'disabled' : '';
  const t = node.transform;

  const geometry = `
    <div class="sel-section">
      <div class="sel-title">位置与变换 ${locked ? '<span class="sel-lock-tag">已锁定</span>' : ''}</div>
      <div class="sel-grid4">
        <label>X<input type="number" step="1" data-scope="transform" data-key="x" value="${Math.round(t.x)}" ${disabled} /></label>
        <label>Y<input type="number" step="1" data-scope="transform" data-key="y" value="${Math.round(t.y)}" ${disabled} /></label>
        <label>宽<input type="number" step="1" min="8" data-scope="transform" data-key="w" value="${Math.round(t.w)}" ${disabled} /></label>
        <label>高<input type="number" step="1" min="8" data-scope="transform" data-key="h" value="${Math.round(t.h)}" ${disabled} /></label>
      </div>
      <div class="sel-row">
        <label>旋转</label>
        <input type="range" min="-180" max="180" step="1" data-scope="transform" data-key="rotate" value="${Math.round(t.rotate)}" ${disabled} />
        <span class="val" data-val="rotate">${Math.round(t.rotate)}°</span>
      </div>
      <div class="sel-btns">
        <button data-sel-action="rotate--5" ${disabled}>⟲ 5°</button>
        <button data-sel-action="rotate-5" ${disabled}>⟳ 5°</button>
        <button data-sel-action="align-left" ${disabled} title="以画布/选区左边缘对齐">左对齐</button>
        <button data-sel-action="align-hcenter" ${disabled}>水平居中</button>
        <button data-sel-action="align-right" ${disabled}>右对齐</button>
        <button data-sel-action="align-top" ${disabled}>顶对齐</button>
        <button data-sel-action="align-vcenter" ${disabled}>垂直居中</button>
        <button data-sel-action="align-bottom" ${disabled}>底对齐</button>
      </div>
      <div class="sel-btns">
        <button data-sel-action="up" ${disabled}>上移一层</button>
        <button data-sel-action="down" ${disabled}>下移一层</button>
        <button data-sel-action="front" ${disabled}>置顶</button>
        <button data-sel-action="back" ${disabled}>置底</button>
        <button data-sel-action="lock" ${disabled}>${node.locked ? '解锁' : '锁定'}</button>
        <button data-sel-action="delete" class="danger" ${disabled}>删除</button>
      </div>
    </div>`;

  let specific = '';
  if (node.type === 'text') {
    const s = node.style;
    const syncable = SYNC_ROLES.includes(node.role);
    const fontOptions = FONT_KEYS.map((k) => {
      const f = FONT_CATALOG[k];
      const res = resolveFont(k, detectFontMissing);
      return `<option value="${k}" ${s.font === k ? 'selected' : ''}>${esc(f.label)}${res.missing ? '（缺字体 → 用 ' + esc(res.fallbackLabel) + ' 预览）' : ''}</option>`;
    }).join('');
    const plateOptions = [
      `<option value="" ${!s.plateId ? 'selected' : ''}>无（独立文字）</option>`,
      ...allLayers
        .filter((n) => n.type === 'shape')
        .map(
          (n) =>
            `<option value="${esc(n.nodeId)}" ${s.plateId === n.nodeId ? 'selected' : ''}>${esc(n.name)} · ${esc(n.style.kind)}${isLocked(allLayers, n.nodeId) ? '（已锁定）' : ''}</option>`
        ),
    ].join('');
    specific = `
      <div class="sel-section">
        <div class="sel-title">文字内容与排印</div>
        ${fontWarningHtml(node)}
        <textarea rows="2" data-scope="text" data-key="text" ${disabled}>${esc(node.text)}</textarea>
        <div class="sel-grid2">
          <label>字体
            <select data-scope="style" data-key="font" ${disabled}>${fontOptions}</select>
          </label>
          <label>字重<input type="number" min="100" max="900" step="100" data-scope="style" data-key="weight" value="${s.weight}" ${disabled} /></label>
          <label>字号<input type="number" min="8" max="600" data-scope="style" data-key="size" value="${s.size}" ${disabled} /></label>
          <label>对齐
            <select data-scope="style" data-key="align" ${disabled}>
              ${['left', 'center', 'right'].map((a) => `<option value="${a}" ${s.align === a ? 'selected' : ''}>${{ left: '左对齐', center: '居中', right: '右对齐' }[a]}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="sel-row"><label>字距</label><input type="range" min="-10" max="40" step="0.5" data-scope="style" data-key="letterSpacing" value="${s.letterSpacing}" ${disabled} /><span class="val" data-val="letterSpacing">${s.letterSpacing}</span></div>
        <div class="sel-row"><label>行距</label><input type="range" min="0.7" max="2.4" step="0.02" data-scope="style" data-key="lineHeight" value="${s.lineHeight}" ${disabled} /><span class="val" data-val="lineHeight">${Number(s.lineHeight).toFixed(2)}</span></div>
        <div class="sel-row"><label>字面宽</label><input type="range" min="0.5" max="2.5" step="0.02" data-scope="style" data-key="scaleX" value="${s.scaleX}" ${disabled} /><span class="val" data-val="scaleX">${Number(s.scaleX).toFixed(2)}×</span></div>
        <div class="sel-row"><label>字面高</label><input type="range" min="0.5" max="2.5" step="0.02" data-scope="style" data-key="scaleY" value="${s.scaleY}" ${disabled} /><span class="val" data-val="scaleY">${Number(s.scaleY).toFixed(2)}×</span></div>
        <div class="sel-row"><label>倾斜</label><input type="range" min="-30" max="30" step="1" data-scope="style" data-key="skew" value="${s.skew}" ${disabled} /><span class="val" data-val="skew">${Math.round(s.skew)}°</span></div>
        <div class="sel-row"><label>分段错位</label><input type="range" min="0" max="200" step="1" data-scope="style" data-key="stagger" value="${s.stagger}" ${disabled} /><span class="val" data-val="stagger">${s.stagger}</span></div>
        <label class="sel-check"><input type="checkbox" data-scope="style" data-key="vertical" ${s.vertical ? 'checked' : ''} ${disabled} /> 竖排文字（全文保留，选区随字框变化）</label>
        <div class="sel-grid2">
          <label>自然换行宽 (0=关)<input type="number" min="0" max="3000" step="10" data-scope="style" data-key="maxWidth" value="${s.maxWidth}" ${disabled} /></label>
          <label>竖排换行高 (0=关)<input type="number" min="0" max="3000" step="10" data-scope="style" data-key="maxHeight" value="${s.maxHeight}" ${disabled} /></label>
        </div>
        <div class="sel-row">
          <label>字效种子</label>
          <input type="number" min="0" max="999999" step="1" data-scope="style" data-key="fxSeed" value="${s.fxSeed ?? ''}" placeholder="自动(随稿件)" ${disabled} />
          <button data-sel-action="random-fx-seed" ${disabled}>随机</button>
        </div>
        <div id="selMeasure">${measureHtml(node)}</div>
        <div class="sel-btns">
          <button data-sel-action="refit-text" ${disabled}>按实测字框重贴合</button>
        </div>
        <div class="sel-grid2">
          <label>颜色<input type="color" data-scope="style" data-key="color" value="${s.color}" ${disabled} /></label>
          <label>颜色引用
            <select data-scope="style" data-key="colorRef" ${disabled}>
              <option value="" ${!s.colorRef ? 'selected' : ''}>固定颜色</option>
              <option value="accent" ${s.colorRef === 'accent' ? 'selected' : ''}>主题色 accent</option>
              <option value="titleText" ${s.colorRef === 'titleText' ? 'selected' : ''}>底幕反色</option>
            </select>
          </label>
          <label>底框色<input type="color" data-scope="style" data-key="bg" value="${s.bg || '#111827'}" ${disabled} /></label>
          <label>底框引用
            <select data-scope="style" data-key="bgRef" ${disabled}>
              <option value="" ${!s.bgRef ? 'selected' : ''}>固定/无</option>
              <option value="accent" ${s.bgRef === 'accent' ? 'selected' : ''}>主题色 accent</option>
            </select>
          </label>
        </div>
        <div class="sel-row"><label>底框圆角</label><input type="range" min="0" max="60" step="1" data-scope="style" data-key="bgRadius" value="${s.bgRadius}" ${disabled} /><span class="val" data-val="bgRadius">${s.bgRadius}</span></div>
        <div class="sel-row"><label>不透明度</label><input type="range" min="0.1" max="1" step="0.02" data-scope="style" data-key="opacity" value="${s.opacity}" ${disabled} /><span class="val" data-val="opacity">${Math.round(s.opacity * 100)}%</span></div>
        <div class="sel-row"><label>字效投影</label><input type="range" min="0" max="40" step="1" data-scope="style" data-key="shadowBlur" value="${s.shadowBlur}" ${disabled} /><span class="val" data-val="shadowBlur">${s.shadowBlur}</span></div>
        ${syncable ? `<button class="btn btn-sm btn-sync" data-sel-action="sync-title">同步「${esc(node.role)}」到其他稿…</button>` : ''}
      </div>
      <div class="sel-section">
        <div class="sel-title">关联底板与溢出</div>
        <div class="sel-row"><label>关联底板</label><select data-scope="style" data-key="plateId" ${disabled}>${plateOptions}</select></div>
        <div class="sel-row"><label>左右边距</label><input type="range" min="0" max="160" step="1" data-scope="style" data-key="platePadX" value="${s.platePadX}" ${disabled} /><span class="val" data-val="platePadX">${s.platePadX}</span></div>
        <div class="sel-row"><label>上下边距</label><input type="range" min="0" max="160" step="1" data-scope="style" data-key="platePadY" value="${s.platePadY}" ${disabled} /><span class="val" data-val="platePadY">${s.platePadY}</span></div>
        ${s.plateId ? `<div class="sel-btns"><button data-sel-action="detach-plate" ${disabled}>拆开底板（保持原位）</button></div>` : ''}
        <div id="selOverflow">${overflowHtml(node)}</div>
      </div>
      <div class="sel-section" id="selFxSection">
        <div class="sel-title">字形轮廓字效（六种，可独立开关）</div>
        ${fxSectionHtml(s, disabled)}
      </div>`;
  } else if (node.type === 'image') {
    const s = node.style;
    const options = env.getAssetCatalog()
      .map(
        (a) =>
          `<option value="${esc(a.assetId)}@${esc(a.version)}@${a.builtinId ? 1 : 0}" ${
            a.assetId === node.assetId && a.version === node.version ? 'selected' : ''
          }>${esc(a.label)}</option>`
      )
      .join('');
    const masks = env.getFlat().masks || [];
    const mask = node.maskId ? masks.find((item) => item.maskId === node.maskId) : null;
    const prevAsset = Array.isArray(node.assetHistory) && node.assetHistory.length
      ? node.assetHistory[node.assetHistory.length - 1]
      : null;
    const artText = node.artText;
    specific = `
      <div class="sel-section">
        <div class="sel-title">图片与裁切</div>
        <div class="sel-row"><label>素材</label><select data-scope="asset" data-key="asset" ${disabled}>${options}</select></div>
        <label class="upload-label sel-upload">上传替换<input type="file" accept="image/*" data-sel-upload ${disabled} /></label>
        <div class="sel-row"><label>缩放裁切</label><input type="range" min="0.6" max="2.4" step="0.02" data-scope="style" data-key="zoom" value="${s.zoom}" ${disabled} /><span class="val" data-val="zoom">${Number(s.zoom).toFixed(2)}×</span></div>
        <div class="sel-row"><label>上下移动</label><input type="range" min="0" max="1" step="0.01" data-scope="style" data-key="offsetY" value="${s.offsetY}" ${disabled} /><span class="val" data-val="offsetY">${Math.round(s.offsetY * 100)}%</span></div>
        <div class="sel-row"><label>左右移动</label><input type="range" min="0" max="1" step="0.01" data-scope="style" data-key="offsetX" value="${s.offsetX}" ${disabled} /><span class="val" data-val="offsetX">${Math.round(s.offsetX * 100)}%</span></div>
        <div class="sel-grid2">
          <label>适配
            <select data-scope="style" data-key="fit" ${disabled}>
              <option value="cover" ${s.fit === 'cover' ? 'selected' : ''}>铺满裁切</option>
              <option value="contain" ${s.fit === 'contain' ? 'selected' : ''}>完整适应</option>
            </select>
          </label>
          <label>圆角<input type="number" min="0" max="400" step="1" data-scope="style" data-key="radius" value="${s.radius}" ${disabled} /></label>
        </div>
        <div class="sel-btns">
          <button data-sel-action="flip-h" ${disabled}>水平翻转</button>
          <button data-sel-action="flip-v" ${disabled}>垂直翻转</button>
        </div>
      </div>
      <div class="sel-section">
        <div class="sel-title">主体蒙版 / 外部素材</div>
        <div class="pf-hint" data-mask-info>${
          mask
            ? `已挂蒙版 <code>${esc(mask.maskId)}</code> · 覆盖率 ${Math.round(mask.coverage * 100)}% · 网格 ${mask.gridWidth}×${mask.gridHeight}`
            : '未挂蒙版：导入灰度蒙版或直接画笔手修，可让主体遮住后面的文字'
        }</div>
        ${
          prevAsset
            ? `<div class="pf-hint" data-asset-history>旧素材可回退：${esc(prevAsset.assetId)} v${esc(prevAsset.version)}（共 ${node.assetHistory.length} 个历史版本）</div>`
            : ''
        }
        <div class="sel-btns">
          <button data-sel-action="mask-open" ${disabled}>${mask ? '编辑蒙版画笔' : '新建蒙版画笔'}</button>
          <button data-sel-action="mask-foreground" ${disabled}>生成前景遮挡</button>
          ${mask ? `<button data-sel-action="mask-remove" ${disabled}>移除蒙版</button>` : ''}
          ${prevAsset ? `<button data-sel-action="asset-restore" ${disabled}>回退到 v${esc(prevAsset.version)}</button>` : ''}
        </div>
        <label class="upload-label sel-upload">导入灰度蒙版<input type="file" accept="image/*" data-sel-mask ${disabled} /></label>
        ${
          artText
            ? `<div class="pf-hint" data-arttext-info>外部艺术字 · 原文「${esc(artText.sourceText)}」${
                artText.stale ? ' · <strong style="color:#ff9a92">原文已变更，需更新</strong>' : ' · 与原文一致'
              }</div>
              <div class="sel-btns">
                <button data-sel-action="arttext-link" ${disabled}>关联当前标题原文</button>
                <button data-sel-action="arttext-editable" ${disabled}>临时转为可编辑文字</button>
              </div>`
            : ''
        }
      </div>
      <div class="sel-section">
        <div class="sel-title">调色</div>
        <div class="sel-row"><label>亮度</label><input type="range" min="0.3" max="1.8" step="0.02" data-scope="style" data-key="brightness" value="${s.brightness}" ${disabled} /><span class="val" data-val="brightness">${Number(s.brightness).toFixed(2)}</span></div>
        <div class="sel-row"><label>对比度</label><input type="range" min="0.3" max="1.8" step="0.02" data-scope="style" data-key="contrast" value="${s.contrast}" ${disabled} /><span class="val" data-val="contrast">${Number(s.contrast).toFixed(2)}</span></div>
        <div class="sel-row"><label>饱和度</label><input type="range" min="0" max="2" step="0.02" data-scope="style" data-key="saturation" value="${s.saturation}" ${disabled} /><span class="val" data-val="saturation">${Number(s.saturation).toFixed(2)}</span></div>
        <div class="sel-row"><label>不透明度</label><input type="range" min="0.1" max="1" step="0.02" data-scope="style" data-key="opacity" value="${s.opacity}" ${disabled} /><span class="val" data-val="opacity">${Math.round(s.opacity * 100)}%</span></div>
      </div>`;
  } else if (node.type === 'shape') {
    const s = node.style;
    const linkedTexts = plateLinkedTextIds(allLayers, node.nodeId);
    const linkedHint = linkedTexts.length
      ? `<div class="pf-hint" data-plate-link>关联文字：${linkedTexts
          .map((id) => allLayers.find((n) => n.nodeId === id)?.name || id)
          .map(esc)
          .join('、')}；未锁定时随文字留出边距，锁定后保持原位。</div>`
      : '';
    specific = `
      <div class="sel-section">
        <div class="sel-title">形状样式</div>
        ${linkedHint}
        <div class="sel-grid2">
          <label>填充色<input type="color" data-scope="style" data-key="fill" value="${s.fill}" ${disabled} /></label>
          <label>填充引用
            <select data-scope="style" data-key="fillRef" ${disabled}>
              <option value="" ${!s.fillRef ? 'selected' : ''}>固定颜色</option>
              <option value="accent" ${s.fillRef === 'accent' ? 'selected' : ''}>主题色 accent</option>
            </select>
          </label>
          <label>描边色<input type="color" data-scope="style" data-key="stroke" value="${s.stroke || '#000000'}" ${disabled} /></label>
          <label>描边宽度<input type="number" min="0" max="40" step="1" data-scope="style" data-key="strokeWidth" value="${s.strokeWidth}" ${disabled} /></label>
        </div>
        <div class="sel-row"><label>圆角</label><input type="range" min="0" max="200" step="1" data-scope="style" data-key="radius" value="${s.radius}" ${disabled} /><span class="val" data-val="radius">${s.radius}</span></div>
        <div class="sel-row"><label>不透明度</label><input type="range" min="0.05" max="1" step="0.02" data-scope="style" data-key="opacity" value="${s.opacity}" ${disabled} /><span class="val" data-val="opacity">${Math.round(s.opacity * 100)}%</span></div>
        ${node.role === 'postmark' ? `<div class="sel-row"><label>邮戳文案</label><input type="text" data-scope="text" data-key="text" value="${esc(node.text)}" ${disabled} /></div>
        <div class="sel-row"><label>邮戳字号</label><input type="range" min="12" max="60" step="1" data-scope="style" data-key="textSize" value="${s.textSize}" ${disabled} /><span class="val" data-val="textSize">${s.textSize}</span></div>` : ''}
      </div>`;
  } else if (node.type === 'group') {
    const children = env.getFlat().layers.filter((n) => n.parentId === node.nodeId);
    specific = `
      <div class="sel-section">
        <div class="sel-title">分组（${children.length} 个子项）</div>
        <div class="sel-btns">
          <button data-sel-action="enter-group" ${disabled}>进入组内</button>
          <button data-sel-action="ungroup" ${disabled}>拆组</button>
        </div>
        <div class="pf-hint">整组旋转/移动后拆组，子项保留当前画面坐标；组内锁定子项会阻止整组移动。</div>
      </div>`;
  }

  const editing = editorApi.getEditingGroupId();
  host.innerHTML = `
    <div class="sel-head">
      <span class="sel-kind">${TYPE_LABEL[node.type] || node.type}</span>
      <input type="text" id="selName" data-scope="meta" data-key="name" value="${esc(node.name)}" ${disabled} />
      <span class="lp-role">${esc(node.role)}</span>
      ${editing ? '<button class="btn btn-sm" data-sel-action="exit-group">退出组</button>' : ''}
    </div>
    ${geometry}
    ${specific}
  `;
}

/* ── 字段修改 ─────────────────────────────────────────── */

function currentTargetNode() {
  const node = editorApi.selectedSingle();
  if (!node) return null;
  const reason = editorApi.blockedReason([node.nodeId], '编辑');
  if (reason) {
    env.showNotice(reason, 'error');
    refresh(true);
    return null;
  }
  return node;
}

function updateNumericReadouts(container) {
  container.querySelectorAll('.sel-row input[type="range"]').forEach((input) => {
    const out = input.parentElement.querySelector(`[data-val="${input.dataset.key}"]`);
    if (!out) return;
    const key = input.dataset.key;
    const v = parseFloat(input.value);
    if (key === 'rotate') out.textContent = `${Math.round(v)}°`;
    else out.textContent = formatReadout(key, v);
  });
}

function handleField(input, eventType) {
  const scope = input.dataset.scope;
  const key = input.dataset.key;
  const node = currentTargetNode();
  if (!node) return;
  const id = node.nodeId;
  const isNumber = input.type === 'number' || input.type === 'range';
  const value = input.type === 'checkbox' ? input.checked : isNumber ? parseFloat(input.value) : input.value;
  if (isNumber && !Number.isFinite(value) && !(scope === 'style' && key === 'fxSeed')) return;
  const globalSeed = env.getFlat().seed;

  if (scope === 'meta') {
    if (key === 'name') {
      editorApi.mutateLayers('重命名图层', (layers) => patchNode(layers, id, { name: String(value) }), {
        coalesceKey: `${id}:name`,
        skipPanel: true,
      });
    }
    return;
  }
  if (scope === 'transform') {
    const patch = { [key]: key === 'w' || key === 'h' ? Math.max(8, value) : value };
    editorApi.mutateLayers(`调整 ${key}`, (layers) => patchNodeTransform(layers, id, patch), {
      coalesceKey: `${id}:t:${key}`,
      skipPanel: true,
    });
    return;
  }
  if (scope === 'text') {
    if (node.type === 'text') {
      editorApi.mutateLayers(
        '改字',
        (layers) => layers.map((n) => (n.nodeId === id ? patchTextNode(ctx(), n, { text: String(value) }, { globalSeed }) : n)),
        { coalesceKey: `${id}:text`, skipPanel: true }
      );
    } else {
      editorApi.mutateLayers('修改文案', (layers) => patchNode(layers, id, { text: String(value) }), {
        coalesceKey: `${id}:text`,
        skipPanel: true,
      });
    }
    return;
  }
  if (scope === 'fx') {
    if (node.type !== 'text') return;
    const [group, prop] = String(key).split('.');
    const current = JSON.parse(JSON.stringify(node.style.fx || {}));
    if (!current[group]) return;
    current[group][prop] = value;
    const fx = normalizeTextFx(current);
    const rebuild = input.type === 'checkbox' || input.tagName === 'SELECT';
    const ok = editorApi.mutateLayers(
      `调整字效 ${FX_LABELS[group] || group}`,
      (layers) =>
        layers.map((n) =>
          n.nodeId === id ? patchTextNode(ctx(), n, { style: { fx } }, { globalSeed }) : n
        ),
      { coalesceKey: `${id}:fx:${key}`, skipPanel: !rebuild }
    );
    if (ok && rebuild) refresh(true);
    return;
  }
  if (scope === 'style') {
    if (node.type === 'text' && key === 'fxSeed') {
      const raw = String(input.value).trim();
      if (raw !== '' && !Number.isFinite(Number(raw))) return;
      const seedVal = raw === '' ? null : Math.max(0, Math.min(999999, Math.round(Number(raw))));
      editorApi.mutateLayers(
        '调整字效种子',
        (layers) =>
          layers.map((n) =>
            n.nodeId === id ? patchTextNode(ctx(), n, { style: { fxSeed: seedVal } }, { globalSeed }) : n
          ),
        { coalesceKey: `${id}:s:fxSeed`, skipPanel: true }
      );
      return;
    }
    if (node.type === 'text' && (TEXT_REFIT_KEYS.has(key) || key === 'color' || key === 'colorRef' || key === 'bg' || key === 'bgRef' || key === 'bgRadius' || key === 'bgPadX' || key === 'bgPadY')) {
      const stylePatch = { [key]: value };
      if ((key === 'colorRef' || key === 'bgRef' || key === 'plateId') && value === '') stylePatch[key] = null;
      if (key === 'bg' && input.value === '#111827' && !node.style.bgRef) stylePatch.bg = null;
      const rebuild = input.tagName === 'SELECT' || input.type === 'checkbox';
      const ok = editorApi.mutateLayers(
        `调整文字样式 ${key}`,
        (layers) =>
          layers.map((n) =>
            n.nodeId === id ? patchTextNode(ctx(), n, { style: stylePatch }, { globalSeed }) : n
          ),
        { coalesceKey: `${id}:s:${key}`, skipPanel: !rebuild }
      );
      if (ok && rebuild) refresh(true);
    } else {
      const stylePatch = key === 'bg' && input.value === '#111827' && !node.style.bgRef ? { bg: null } : { [key]: value };
      const rebuild = input.tagName === 'SELECT' || input.type === 'checkbox';
      const ok = editorApi.mutateLayers(`调整样式 ${key}`, (layers) => patchNodeStyle(layers, id, stylePatch), {
        coalesceKey: eventType === 'change' ? null : `${id}:s:${key}`,
        skipPanel: !rebuild,
      });
      if (ok && rebuild) refresh(true);
    }
    return;
  }
  if (scope === 'asset') {
    const [assetId, version, builtin] = String(value).split('@');
    editorApi.mutateLayers('替换图片素材', (layers) =>
      layers.map((n) =>
        n.nodeId === id
          ? { ...n, assetId, version: Number(version), builtinId: builtin === '1' ? assetId : null }
          : n
      )
    );
  }
}

/** 输入过程中只局部刷新动态区域（缺字体提示 / 实测字框 / 溢出提示），不打断输入焦点。 */
export function refreshDynamic() {
  if (!env?.container) return;
  const node = editorApi.selectedSingle();
  if (!node || node.type !== 'text') return;
  const warn = document.getElementById('selFontWarn');
  const needWarn = resolveFont(node.style?.font, detectFontMissing).missing;
  if (!!warn !== needWarn) {
    refresh(true);
    return;
  }
  if (warn) warn.outerHTML = fontWarningHtml(node);
  const measureEl = document.getElementById('selMeasure');
  if (measureEl) measureEl.innerHTML = measureHtml(node);
  const overflowEl = document.getElementById('selOverflow');
  if (overflowEl) overflowEl.innerHTML = overflowHtml(node);
}

function onPanelInput(event) {
  const input = event.target.closest('[data-scope]');
  if (!input) return;
  updateNumericReadouts(env.container);
  if (input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'file' || input.type === 'color') return;
  handleField(input, 'input');
}

function onPanelChange(event) {
  if (event.target.matches?.('[data-sel-upload]')) {
    const file = event.target.files?.[0];
    if (file) {
      editorApi.uploadReplaceSelected(file);
      event.target.value = '';
    }
    return;
  }
  if (event.target.matches?.('[data-sel-mask]')) {
    const file = event.target.files?.[0];
    const node = editorApi.selectedSingle();
    if (file && node) {
      env.onMaskFile?.(node, file);
      event.target.value = '';
    }
    return;
  }
  const input = event.target.closest('[data-scope]');
  if (!input) return;
  if (input.type === 'color' && handleField(input, 'change') === undefined) return;
  if (input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'color') handleField(input, 'change');
}

function onPanelClick(event) {
  const overflowBtn = event.target.closest('[data-overflow-preview],[data-overflow-apply]');
  if (overflowBtn) {
    const node = editorApi.selectedSingle();
    if (!node) return;
    const previewKey = overflowBtn.dataset.overflowPreview;
    const applyKey = overflowBtn.dataset.overflowApply;
    if (previewKey) {
      if (previewKey === 'cancel') editorApi.clearPreview();
      else editorApi.previewOverflow(node.nodeId, previewKey);
      refresh(true);
      return;
    }
    if (applyKey) {
      editorApi.applyOverflow(node.nodeId, applyKey);
      refresh(true);
      return;
    }
  }
  const btn = event.target.closest('[data-sel-action]');
  if (!btn) return;
  const action = btn.dataset.selAction;
  const node = editorApi.selectedSingle();
  if (action === 'rotate--5') editorApi.rotateSelection(-5);
  else if (action === 'rotate-5') editorApi.rotateSelection(5);
  else if (action.startsWith('align-')) editorApi.alignSelection(action.slice(6));
  else if (action === 'up') editorApi.reorderSelection(1);
  else if (action === 'down') editorApi.reorderSelection(-1);
  else if (action === 'front') editorApi.moveSelectedToExtreme(true);
  else if (action === 'back') editorApi.moveSelectedToExtreme(false);
  else if (action === 'lock') editorApi.toggleLockSelection();
  else if (action === 'delete') editorApi.deleteSelection();
  else if (action === 'enter-group' && node) editorApi.enterGroup(node.nodeId);
  else if (action === 'exit-group') editorApi.exitGroup();
  else if (action === 'ungroup') editorApi.ungroupSelection();
  else if (action === 'sync-title' && node) openSyncModal(node.role, node.text);
  else if (action === 'flip-h' && node) editorApi.mutateLayers('水平翻转', (layers) => patchNodeStyle(layers, node.nodeId, { flipH: !node.style.flipH }));
  else if (action === 'flip-v' && node) editorApi.mutateLayers('垂直翻转', (layers) => patchNodeStyle(layers, node.nodeId, { flipV: !node.style.flipV }));
  else if (action === 'detach-plate' && node) {
    editorApi.mutateLayers('拆开底板', (layers) => patchNodeStyle(layers, node.nodeId, { plateId: null }));
    env.showNotice('已拆开底板：底板保持原位，后续文字改动不再带动它', 'info');
  } else if (action === 'random-fx-seed' && node) {
    const seed = 1000 + Math.floor(Math.random() * 898000);
    editorApi.mutateLayers(
      '随机字效种子',
      (layers) =>
        layers.map((n) =>
          n.nodeId === node.nodeId
            ? patchTextNode(ctx(), n, { style: { fxSeed: seed } }, { globalSeed: env.getFlat().seed })
            : n
        ),
      { skipPanel: true }
    );
    env.showNotice(`字效种子已设为 ${seed}`, 'info');
  } else if (action === 'refit-text' && node) {
    const ok = editorApi.refitTextNodes([node.nodeId]);
    if (ok) env.showNotice('已按实测字框重贴合，并同步未锁定的关联底板', 'info');
  } else if (action === 'mask-open' && node) {
    env.onMaskAction?.('open', node);
  } else if (action === 'mask-foreground' && node) {
    env.onMaskAction?.('foreground', node);
  } else if (action === 'mask-remove' && node) {
    env.onMaskAction?.('remove', node);
  } else if (action === 'asset-restore' && node) {
    env.onImageAction?.('asset-restore', node);
  } else if (action === 'arttext-link' && node) {
    env.onImageAction?.('arttext-link', node);
  } else if (action === 'arttext-editable' && node) {
    env.onImageAction?.('arttext-editable', node);
  }
  refresh(true);
}

/* ── 跨稿标题同步 ─────────────────────────────────────── */

function closeSyncModal() {
  if (env.modal) env.modal.classList.add('hidden');
  syncState = null;
}

export async function openSyncModal(role, newText) {
  const draft = getActiveDraft();
  if (!draft.projectId) {
    env.showNotice('当前是未入作品集的预设副本，保存或打开作品集稿件后才能同步到其他稿', 'info');
    return;
  }
  if (!env.modal) return;
  env.modal.classList.remove('hidden');
  const card = env.modal.querySelector('.modal-card');
  card.innerHTML = '<div class="modal-title">同步标题</div><div class="pf-empty">正在读取其他稿件…</div>';
  try {
    const { project } = await apiRequest(`/api/projects/${draft.projectId}`);
    const targets = (project.variants || []).filter((v) => v.variantId !== draft.variantId);
    if (!targets.length) {
      card.innerHTML = `<div class="modal-title">同步「${esc(role)}」</div><div class="pf-empty">项目内没有其他稿件可同步。</div>
        <div class="modal-actions"><button class="btn btn-sm" data-modal="close">关闭</button></div>`;
      bindModalActions(card);
      return;
    }
    const rows = [];
    for (const variant of targets) {
      const { engine } = await apiRequest(`/api/projects/${draft.projectId}/variants/${variant.variantId}`);
      const aspectKey = engine.activeAspect;
      const aspect = engine.aspects?.[aspectKey];
      const plan = planTitleSync(aspect?.layers || [], role, newText);
      let previewInfo = null;
      if (plan.status === 'matched' && aspect?.layers) {
        const beforeLayers = aspect.layers;
        const target = beforeLayers.find((n) => n.nodeId === plan.nodeId);
        if (target?.type === 'text') {
          let candidate = beforeLayers.map((n) =>
            n.nodeId === plan.nodeId
              ? patchTextNode(ctx(), n, { text: newText }, { globalSeed: engine.seed })
              : n
          );
          candidate = finalizeEditedLayers(beforeLayers, candidate, ctx(), { globalSeed: engine.seed });
          const afterNode = candidate.find((n) => n.nodeId === plan.nodeId) || target;
          const overlay = plateOverflowInfo(candidate, plan.nodeId);
          const font = resolveFont(afterNode.style?.font, detectFontMissing);
          previewInfo = {
            style: afterNode.style,
            font,
            overflow: overlay.overflow,
            plateId: overlay.plateId,
            plateName: overlay.plateName,
            plateLocked: overlay.locked,
            plateW: overlay.plateW,
            plateH: overlay.plateH,
            textW: overlay.textW,
            textH: overlay.textH,
            width: afterNode.transform.w,
            height: afterNode.transform.h,
          };
        }
      }
      rows.push({ variant, engine, aspectKey, plan, previewInfo });
    }
    syncState = { role, newText, projectId: draft.projectId, rows };
    const body = rows
      .map((row, idx) => {
        const p = row.plan;
        if (p.status === 'matched') {
          const pi = row.previewInfo;
          const typo = pi
            ? `${pi.font.label}${pi.font.missing ? `（缺字体，替代预览：${pi.font.fallbackLabel}）` : ''} · 字号 ${pi.style.size}px · 字重 ${pi.style.weight} · 字距 ${pi.style.letterSpacing}px · 行距 ${Number(pi.style.lineHeight).toFixed(2)}${pi.style.vertical ? ' · 竖排' : ''}`
            : '';
          let plateNote = '未关联底板（独立文字）';
          if (pi?.plateId) {
            plateNote = pi.overflow
              ? `关联底板「${pi.plateName}」${pi.plateLocked ? '已锁定：同步后文字将溢出并标记提示，底板保持原位' : '未锁定：将按文字重新预留边距'}`
              : `关联底板「${pi.plateName}」${pi.plateLocked ? '已锁定' : '将随文字留出边距'}`;
          }
          return `
          <label class="sync-row ok ${pi?.overflow ? 'warn' : ''}">
            <input type="checkbox" data-sync-idx="${idx}" checked />
            <div class="sync-main">
              <div class="sync-name">${esc(row.variant.name)} <span class="sync-tag ok">可同步</span>${pi?.overflow ? '<span class="sync-tag warn">溢出提示</span>' : ''}</div>
              <div class="sync-diff"><span>${esc(p.before)}</span> → <strong>${esc(p.after)}</strong></div>
              <div class="pf-hint" data-sync-style>保留该稿自己的排版：${esc(typo)}</div>
              <div class="pf-hint" data-sync-plate>${esc(plateNote)}</div>
            </div>
          </label>`;
        }
        const label = p.status === 'locked' ? '已跳过 · 锁定' : p.status === 'missing' ? '已跳过 · 缺少标题' : '已跳过 · 匹配不唯一';
        return `
          <div class="sync-row skip">
            <span class="sync-x">×</span>
            <div class="sync-main">
              <div class="sync-name">${esc(row.variant.name)} <span class="sync-tag skip">${label}</span></div>
              <div class="sync-reason">${esc(p.reason)}</div>
            </div>
          </div>`;
      })
      .join('');
    const syncableCount = rows.filter((r) => r.plan.status === 'matched').length;
    card.innerHTML = `
      <div class="modal-title">同步「${esc(role)}」到选定稿件</div>
      <div class="sync-current">当前稿文案：<strong>${esc(newText)}</strong></div>
      <div class="sync-list">${body}</div>
      <div class="pf-hint">只向勾选的稿件一次性写入；锁定、缺少对应标题或匹配不唯一时会跳过并说明原因。</div>
      <div class="modal-actions">
        <button class="btn btn-sm btn-primary" data-modal="confirm" ${syncableCount ? '' : 'disabled'}>确认同步（1 步可撤销）</button>
        <button class="btn btn-sm" data-modal="close">取消</button>
      </div>`;
    bindModalActions(card);
  } catch (err) {
    card.innerHTML = `<div class="modal-title">同步标题</div><div class="missing-note">读取失败：${esc(err.message)}</div>
      <div class="modal-actions"><button class="btn btn-sm" data-modal="close">关闭</button></div>`;
    bindModalActions(card);
  }
}

function bindModalActions(card) {
  card.querySelectorAll('[data-modal]').forEach((btn) => {
    btn.onclick = async () => {
      const action = btn.dataset.modal;
      if (action === 'close') closeSyncModal();
      if (action === 'confirm') await confirmSync(card);
    };
  });
}

async function putVariantText(projectId, variantId, role, nodeId, text) {
  const { engine } = await apiRequest(`/api/projects/${projectId}/variants/${variantId}`);
  const aspect = engine.aspects?.[engine.activeAspect];
  if (!aspect?.layers) throw new Error('目标稿件缺少图层结构');
  const beforeLayers = aspect.layers;
  let next = beforeLayers.map((n) => {
    if (n.nodeId !== nodeId) return n;
    const target = n.type === 'text' ? patchTextNode(ctx(), n, { text }, { globalSeed: engine.seed }) : { ...n, text };
    return { ...target, role };
  });
  next = finalizeEditedLayers(beforeLayers, next, ctx(), { globalSeed: engine.seed });
  aspect.layers = next;
  await apiRequest(`/api/projects/${projectId}/variants/${variantId}`, {
    method: 'PUT',
    body: { engine, baseRevision: engine.revision },
  });
}

async function confirmSync(card) {
  if (!syncState) return;
  const selected = [...card.querySelectorAll('[data-sync-idx]:checked')].map((el) => Number(el.dataset.syncIdx));
  if (!selected.length) {
    env.showNotice('请先勾选要同步的稿件', 'info');
    return;
  }
  const { projectId, role, newText, rows } = syncState;
  const confirmBtn = card.querySelector('[data-modal="confirm"]');
  if (confirmBtn) confirmBtn.disabled = true;
  const changes = [];
  const skipped = rows.filter((r) => r.plan.status !== 'matched').map((r) => `${r.variant.name}：${r.plan.reason}`);
  for (const idx of selected) {
    const row = rows[idx];
    if (!row || row.plan.status !== 'matched') continue;
    try {
      const aspect = row.engine.aspects[row.aspectKey];
      // 只改文案并按目标稿自己的字号/样式/底板规则重新贴合标题框，保留裁切与图层顺序
      const beforeLayers = aspect.layers;
      let nextLayers = beforeLayers.map((n) =>
        n.nodeId === row.plan.nodeId
          ? patchTextNode(ctx(), n, { text: newText }, { globalSeed: row.engine.seed })
          : n
      );
      nextLayers = finalizeEditedLayers(beforeLayers, nextLayers, ctx(), { globalSeed: row.engine.seed });
      aspect.layers = nextLayers;
      await apiRequest(`/api/projects/${projectId}/variants/${row.variant.variantId}`, {
        method: 'PUT',
        body: { engine: row.engine, baseRevision: row.engine.revision },
      });
      changes.push({ variantId: row.variant.variantId, name: row.variant.name, nodeId: row.plan.nodeId, before: row.plan.before, after: newText });
    } catch (err) {
      skipped.push(`${row.variant.name}：写入失败 ${err.message}`);
    }
  }
  if (changes.length) {
    editorApi.pushSyncHistory({
      label: `同步标题到 ${changes.map((c) => c.name).join('、')}`,
      at: Date.now(),
      undo: async () => {
        for (const change of changes) await putVariantText(projectId, change.variantId, role, change.nodeId, change.before);
        await refreshPortfolio();
        env.showNotice(`已撤销同步：${changes.map((c) => c.name).join('、')} 恢复原文`, 'info');
      },
      redo: async () => {
        for (const change of changes) await putVariantText(projectId, change.variantId, role, change.nodeId, change.after);
        await refreshPortfolio();
        env.showNotice(`已重做同步：${changes.map((c) => c.name).join('、')} 更新为新文案`, 'info');
      },
    });
  }
  await refreshPortfolio();
  closeSyncModal();
  const msg = [`已同步 ${changes.length} 份稿件：${changes.map((c) => c.name).join('、') || '无'}`];
  if (skipped.length) msg.push(`跳过：${skipped.join('；')}`);
  env.showNotice(msg.join(' · '), changes.length ? 'info' : 'error');
}
