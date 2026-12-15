// 阶段 02 右侧「选中对象」属性面板 + 跨稿标题同步
import { editorApi } from './editor.js';
import { patchTextNode } from './layers-build.js';
import {
  isLocked,
  planTitleSync,
  patchNode,
  patchNodeStyle,
  patchNodeTransform,
} from '../shared/layers.mjs';
import { apiRequest, getActiveDraft, refreshPortfolio } from './persistence.js';

const SYNC_ROLES = ['title', 'title-1', 'title-2', 'subtitle', 'seriesName', 'kicker', 'seal'];
const TYPE_LABEL = { text: '文字', image: '图片', shape: '形状', group: '分组' };
const TEXT_REFIT_KEYS = new Set(['text', 'font', 'size', 'weight', 'letterSpacing', 'lineHeight', 'align']);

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
  return { refresh, openSyncModal };
}

const ctx = () => env.getCtx();

/* ── 渲染面板 ─────────────────────────────────────────── */

export function refresh(force = false) {
  const host = env.container;
  if (!host) return;
  if (!force && host.contains(document.activeElement) && document.activeElement !== host) return;
  const node = editorApi.selectedSingle();
  const sel = editorApi.getSelection();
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
  const locked = isLocked(editorApi.getLayersSnapshot(), node.nodeId);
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
    specific = `
      <div class="sel-section">
        <div class="sel-title">文字内容</div>
        <textarea rows="2" data-scope="text" data-key="text" ${disabled}>${esc(node.text)}</textarea>
        <div class="sel-grid2">
          <label>字体
            <select data-scope="style" data-key="font" ${disabled}>
              <option value="display" ${s.font === 'display' ? 'selected' : ''}>黑体 / 展示体</option>
              <option value="mono" ${s.font === 'mono' ? 'selected' : ''}>等宽 / 工业体</option>
            </select>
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
      </div>`;
  } else if (node.type === 'image') {
    const s = node.style;
    const options = env.getAssetCatalog()
      .map(
        (a) =>
          `<option value="${esc(a.assetId)}@${a.version}@${a.builtinId ? 1 : 0}" ${
            a.assetId === node.assetId && a.version === node.version ? 'selected' : ''
          }>${esc(a.label)}</option>`
      )
      .join('');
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
        <div class="sel-title">调色</div>
        <div class="sel-row"><label>亮度</label><input type="range" min="0.3" max="1.8" step="0.02" data-scope="style" data-key="brightness" value="${s.brightness}" ${disabled} /><span class="val" data-val="brightness">${Number(s.brightness).toFixed(2)}</span></div>
        <div class="sel-row"><label>对比度</label><input type="range" min="0.3" max="1.8" step="0.02" data-scope="style" data-key="contrast" value="${s.contrast}" ${disabled} /><span class="val" data-val="contrast">${Number(s.contrast).toFixed(2)}</span></div>
        <div class="sel-row"><label>饱和度</label><input type="range" min="0" max="2" step="0.02" data-scope="style" data-key="saturation" value="${s.saturation}" ${disabled} /><span class="val" data-val="saturation">${Number(s.saturation).toFixed(2)}</span></div>
        <div class="sel-row"><label>不透明度</label><input type="range" min="0.1" max="1" step="0.02" data-scope="style" data-key="opacity" value="${s.opacity}" ${disabled} /><span class="val" data-val="opacity">${Math.round(s.opacity * 100)}%</span></div>
      </div>`;
  } else if (node.type === 'shape') {
    const s = node.style;
    specific = `
      <div class="sel-section">
        <div class="sel-title">形状样式</div>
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
    if (key === 'opacity') out.textContent = `${Math.round(v * 100)}%`;
    else if (key === 'zoom' || key === 'lineHeight' || key === 'brightness' || key === 'contrast' || key === 'saturation') out.textContent = `${v.toFixed(2)}${key === 'zoom' ? '×' : ''}`;
    else if (key === 'rotate') out.textContent = `${Math.round(v)}°`;
    else if (key === 'offsetX' || key === 'offsetY') out.textContent = `${Math.round(v * 100)}%`;
    else out.textContent = `${Math.round(v * 100) / 100}`;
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
  if (isNumber && !Number.isFinite(value)) return;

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
      editorApi.mutateLayers('改字', (layers) => layers.map((n) => (n.nodeId === id ? patchTextNode(ctx(), n, { text: String(value) }) : n)), {
        coalesceKey: `${id}:text`,
        skipPanel: true,
      });
    } else {
      editorApi.mutateLayers('修改文案', (layers) => patchNode(layers, id, { text: String(value) }), {
        coalesceKey: `${id}:text`,
        skipPanel: true,
      });
    }
    return;
  }
  if (scope === 'style') {
    if (node.type === 'text' && TEXT_REFIT_KEYS.has(key)) {
      editorApi.mutateLayers(`调整文字样式 ${key}`, (layers) => layers.map((n) => (n.nodeId === id ? patchTextNode(ctx(), n, { style: { [key]: value } }) : n)), {
        coalesceKey: `${id}:s:${key}`,
        skipPanel: true,
      });
    } else {
      const stylePatch = key === 'bg' && input.value === '#111827' && !node.style.bgRef ? { bg: null } : { [key]: value };
      editorApi.mutateLayers(`调整样式 ${key}`, (layers) => patchNodeStyle(layers, id, stylePatch), {
        coalesceKey: eventType === 'change' ? null : `${id}:s:${key}`,
        skipPanel: true,
      });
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
  const input = event.target.closest('[data-scope]');
  if (!input) return;
  if (input.type === 'color' && handleField(input, 'change') === undefined) return;
  if (input.tagName === 'SELECT' || input.type === 'checkbox' || input.type === 'color') handleField(input, 'change');
}

function onPanelClick(event) {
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
      rows.push({ variant, engine, aspectKey, plan });
    }
    syncState = { role, newText, projectId: draft.projectId, rows };
    const body = rows
      .map((row, idx) => {
        const p = row.plan;
        if (p.status === 'matched') {
          return `
          <label class="sync-row ok">
            <input type="checkbox" data-sync-idx="${idx}" checked />
            <div class="sync-main">
              <div class="sync-name">${esc(row.variant.name)} <span class="sync-tag ok">可同步</span></div>
              <div class="sync-diff"><span>${esc(p.before)}</span> → <strong>${esc(p.after)}</strong></div>
              <div class="pf-hint">仅修改「${esc(p.name)}」文案，保留该稿字号、字重、裁切与图层顺序</div>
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
  aspect.layers = aspect.layers.map((n) => {
    if (n.nodeId !== nodeId) return n;
    const target = n.type === 'text' ? patchTextNode(ctx(), n, { text }) : { ...n, text };
    return { ...target, role };
  });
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
      // 只改文案并按目标稿自己的字号/样式重新贴合标题框，保留裁切与图层顺序
      aspect.layers = aspect.layers.map((n) => (n.nodeId === row.plan.nodeId ? patchTextNode(ctx(), n, { text: newText }) : n));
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
