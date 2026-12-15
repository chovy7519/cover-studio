// 阶段 05：协作交接面板
// 交接包导出（可移动目录） → 外部助手改稿 → 导入回稿 → 三方差异比对 → 逐项采纳 / 另存候选稿
import { applyHandoffDecisions, diffHandoff, DIFF_STATUS_LABELS } from '../shared/handoff-diff.mjs';
import { HANDOFF_FIELDS, HANDOFF_FIELD_LABELS } from '../shared/handoff.mjs';
import { normalizeLayers } from '../shared/layers.mjs';
import { assetRegistry, buildEngine } from './engine.js';
import { editorApi } from './editor.js';
import { refitTextNode } from './layers-build.js';
import {
  createDesignVariant,
  createHandoff,
  fetchHandoff,
  fetchHandoffs,
  getActiveDraft,
  openExternalHandoff,
  recordHandoffAdoption,
  refreshPortfolio,
  saveNow,
  uploadAssetFromDataUrl,
  uploadHandoffReturn,
} from './persistence.js';

let env = null;
let modal = null;
let host = null;

const state = {
  handoffs: [],
  selectedHandoffId: null,
  detail: null,
  handoff: null,
  handoffOrigin: 'saved',
  returned: null,
  returnedSource: '',
  returnId: null,
  diff: null,
  decisions: {},
  external: null,
  message: null,
  busy: false,
  lastExport: null,
  form: null,
};

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const fieldLabel = (field) => HANDOFF_FIELD_LABELS[field] || field;

function draftInfo() {
  return getActiveDraft();
}

function ensureForm() {
  if (state.form) return state.form;
  const flat = env.getFlat();
  const layers = (flat.layers || []).filter((node) => node.type !== 'group');
  state.form = {
    scope: 'all',
    fields: ['text', 'style', 'transform', 'asset', 'mask'],
    allowNewNodes: false,
    allowNewLayout: false,
    note: '外部助手请在授权范围内修改；锁定项与范围外的改动会在工坊里被拦下。',
    allowedNodeIds: layers.map((node) => node.nodeId),
    role: '',
  };
  return state.form;
}

function permissionsFromForm() {
  const form = ensureForm();
  return {
    fields: form.fields,
    allowedNodeIds: form.scope === 'selected' ? form.allowedNodeIds : [],
    allowNewNodes: form.allowNewNodes,
    allowNewLayout: form.allowNewLayout,
    note: form.note,
  };
}

function formatValue(field, value) {
  if (value === null || value === undefined || value === '') return '（空）';
  if (field === 'text') return `「${value}」`;
  if (field === 'transform') {
    try {
      const t = typeof value === 'string' ? JSON.parse(value) : value;
      return `x ${Math.round(t.x)} · y ${Math.round(t.y)} · ${Math.round(t.w)}×${Math.round(t.h)} · ${Math.round(t.rotate || 0)}°`;
    } catch {
      return String(value);
    }
  }
  if (field === 'asset') return String(value);
  if (field === 'font') return String(value);
  if (field === 'mask') return value ? String(value) : '无蒙版';
  if (field === 'style') {
    try {
      const style = typeof value === 'string' ? JSON.parse(value) : value;
      const parts = [];
      if (style.font) parts.push(`字体 ${style.font}`);
      if (style.size) parts.push(`字号 ${style.size}`);
      if (style.weight) parts.push(`字重 ${style.weight}`);
      if (style.color) parts.push(style.color);
      if (style.kind) parts.push(`形状 ${style.kind}`);
      return parts.join(' · ') || '（样式）';
    } catch {
      return String(value);
    }
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function statusClass(status) {
  if (status === 'applicable' || status === 'new-node' || status === 'new-layout') return 'ok';
  if (status === 'conflict') return 'warn';
  if (status === 'unchanged') return 'muted';
  return 'danger';
}

function renderFormHtml() {
  const form = ensureForm();
  const flat = env.getFlat();
  const layers = (flat.layers || []).filter((node) => node.type !== 'group');
  const fields = HANDOFF_FIELDS.filter((field) => field !== 'newLayout' && field !== 'addNode');
  return `
    <div class="hd-block">
      <div class="hd-block-head"><strong>1 · 授权范围</strong><span class="pf-hint">交接记录会成为回稿采纳的唯一依据</span></div>
      <div class="hd-field-grid">
        ${fields
          .map(
            (field) => `<label class="sel-check"><input type="checkbox" data-hd-field="${field}" ${
              form.fields.includes(field) ? 'checked' : ''
            } /> ${esc(fieldLabel(field))}</label>`
          )
          .join('')}
        <label class="sel-check"><input type="checkbox" data-hd-flag="allowNewNodes" ${form.allowNewNodes ? 'checked' : ''} /> 允许新增图层</label>
        <label class="sel-check"><input type="checkbox" data-hd-flag="allowNewLayout" ${form.allowNewLayout ? 'checked' : ''} /> 允许另排一稿</label>
      </div>
      <div class="hd-row">
        <label>授权对象</label>
        <select data-hd-scope>
          <option value="all" ${form.scope === 'all' ? 'selected' : ''}>全部图层</option>
          <option value="selected" ${form.scope === 'selected' ? 'selected' : ''}>仅指定图层</option>
        </select>
      </div>
      ${
        form.scope === 'selected'
          ? `<div class="hd-node-list">${layers
              .map(
                (node) => `<label class="sel-check"><input type="checkbox" data-hd-node="${esc(node.nodeId)}" ${
                  form.allowedNodeIds.includes(node.nodeId) ? 'checked' : ''
                } /> ${esc(node.name)} <code>${esc(node.role)}</code>${node.locked ? ' <span class="lp-flag danger">锁定</span>' : ''}</label>`
              )
              .join('')}</div>`
          : `<div class="pf-hint">当前授权范围：本稿全部 ${layers.length} 个非分组图层（锁定项仍会被拦下）。</div>`
      }
      <div class="hd-row"><label>交接备注</label><input type="text" data-hd-note value="${esc(form.note)}" /></div>
      <div class="hd-actions">
        <button class="btn btn-sm btn-primary" data-hd-export ${state.busy ? 'disabled' : ''}>⇪ 导出交接包</button>
        <span class="pf-hint">写出 handoffs/&lt;id&gt;/（handoff.json · FORMAT.md · 本稿素材 · 蒙版），整目录可搬移</span>
      </div>
      ${state.lastExport ? renderExportHtml() : ''}
    </div>`;
}

function renderExportHtml() {
  const info = state.lastExport;
  return `<div class="hd-note ok" id="hdExportResult">
      <strong>交接包已写入</strong>：<code>${esc(info.path)}</code>
      <div>格式版本 v${esc(info.formatVersion)} · 修订 R${esc(info.revision)} · 素材 ${esc(info.assetCount)} 个 · 蒙版 ${esc(info.maskCount)} 个 · 文件 ${esc(info.files)} 个${
        info.missingAssets?.length ? ` · <span style="color:#ff9a92">缺文件：${esc(info.missingAssets.join('、'))}</span>` : ''
      }</div>
      <div class="pf-hint">外部助手可直接编辑该目录内的 handoff.json 与 assets/ 下的文件；下次用「打开搬移后的交接目录」即可读回。</div>
    </div>`;
}

function renderHandoffListHtml() {
  if (!state.handoffs.length) {
    return `<div class="hd-block"><div class="hd-block-head"><strong>2 · 交接记录</strong></div><div class="pf-hint">本项目还没有交接记录，先在上方导出一份。</div></div>`;
  }
  return `<div class="hd-block">
    <div class="hd-block-head"><strong>2 · 交接记录</strong><span class="pf-hint">选一条作为回稿对照基准</span></div>
    <div class="hd-list">
      ${state.handoffs
        .slice()
        .reverse()
        .map((record) => {
          const active = record.handoffId === state.selectedHandoffId ? 'active' : '';
          return `<button class="hd-list-row ${active}" data-hd-select="${esc(record.handoffId)}">
            <span class="hd-list-main">R${esc(record.revision)} · ${esc(record.aspectKey)} · 素材 ${esc(record.assetCount)}${record.maskCount ? ` · 蒙版 ${esc(record.maskCount)}` : ''}</span>
            <span class="hd-list-sub">${esc(record.createdAt || '')} · 授权 ${esc((record.permissions?.fields || []).map(fieldLabel).join('/'))}${
              record.permissions?.allowedNodeIds?.length ? ` · 仅 ${record.permissions.allowedNodeIds.length} 个图层` : ' · 全部图层'
            }</span>
          </button>`;
        })
        .join('')}
    </div>
  </div>`;
}

function renderExternalHtml() {
  const external = state.external;
  return `<div class="hd-block">
    <div class="hd-block-head"><strong>3 · 搬移后的交接目录</strong><span class="pf-hint">目录可放在任意位置，包内只有相对路径</span></div>
    <div class="hd-row">
      <input type="text" data-hd-dir placeholder="/path/to/moved-package" value="${esc(external?.dir || '')}" />
      <button class="btn btn-sm" data-hd-open-dir>打开</button>
    </div>
    ${
      external
        ? `<div class="hd-note ok">已打开 <code>${esc(external.dir)}</code>：${esc(external.handoff.source?.variantName || '')} R${esc(
            external.handoff.source?.revision ?? ''
          )} · 图层 ${external.handoff.layers.length} 个 · 素材 ${external.handoff.assets.length} 个${
            external.missing.length ? ` · <span style="color:#ff9a92">缺文件 ${esc(external.missing.join('、'))}</span>` : ''
          }
            <div class="hd-actions"><button class="btn btn-sm" data-hd-use-external>用这个包做对照</button></div>
          </div>`
        : ''
    }
  </div>`;
}

function renderDiffHtml() {
  if (!state.handoff) {
    return `<div class="hd-empty">左侧选择交接记录后，即可导入外部回稿做三方比对。</div>`;
  }
  if (!state.diff) {
    return `<div class="hd-empty">还没有导入回稿。可上传回稿 JSON，或从已保存的回稿记录里选一份。</div>`;
  }
  if (!state.diff.ok) {
    return `<div class="hd-note danger" id="hdDiffError"><strong>回稿未被接受</strong>
      <ul>${state.diff.errors.map((error) => `<li>${esc(error)}</li>`).join('')}</ul>
      <div class="pf-hint">工程与现有稿件均未被修改；修正文件后可重新导入。</div>
    </div>`;
  }
  const s = state.diff.summary;
  const items = state.diff.items
    .filter((item) => item.kind !== 'info')
    .map((item) => {
      const status = item.status;
      const decision = state.decisions[item.key] || (status === 'conflict' ? 'local' : 'returned');
      const selectable = status === 'applicable' || status === 'new-node';
      const compare =
        status === 'conflict'
          ? `<div class="hd-compare">
              <div class="hd-compare-col">
                <div class="hd-compare-head">本地当前</div>
                ${item.conflicts
                  .map((c) => `<div class="hd-compare-line"><span>${esc(c.label)}</span><strong>${esc(formatValue(c.field, c.local))}</strong></div>`)
                  .join('')}
              </div>
              <div class="hd-compare-col">
                <div class="hd-compare-head">回稿</div>
                ${item.conflicts
                  .map((c) => `<div class="hd-compare-line"><span>${esc(c.label)}</span><strong>${esc(formatValue(c.field, c.returned))}</strong></div>`)
                  .join('')}
              </div>
              <div class="hd-compare-pick">
                <label class="sel-check"><input type="radio" name="pick-${esc(item.key)}" data-hd-pick="${esc(item.key)}" value="local" ${
                  decision === 'local' ? 'checked' : ''
                } /> 保留本地</label>
                <label class="sel-check"><input type="radio" name="pick-${esc(item.key)}" data-hd-pick="${esc(item.key)}" value="returned" ${
                  decision === 'returned' ? 'checked' : ''
                } /> 采用回稿</label>
              </div>
            </div>`
          : '';
      const values =
        status === 'applicable' || status === 'new-node'
          ? `<div class="hd-values">${item.fields
              .filter((f) => !f.startsWith('?'))
              .map((field) => `<span>${esc(fieldLabel(field))} → <strong>${esc(formatValue(field, item.returned?.[field]))}</strong></span>`)
              .join('')}</div>`
          : '';
      return `<div class="hd-item st-${statusClass(status)}" data-hd-item="${esc(item.key)}">
        <div class="hd-item-head">
          <span class="hd-badge ${statusClass(status)}">${esc(DIFF_STATUS_LABELS[status] || status)}</span>
          <strong>${esc(item.nodeName || item.nodeId || item.kind)}</strong>
          <code>${esc(item.nodeId || '')}</code>
          <span class="hd-item-fields">${esc((item.fieldLabels || []).join(' / '))}</span>
          ${
            selectable
              ? `<label class="sel-check hd-item-check"><input type="checkbox" data-hd-decide="${esc(item.key)}" ${
                  decision === 'returned' ? 'checked' : ''
                } /> 采纳</label>`
              : ''
          }
        </div>
        ${item.reason ? `<div class="hd-item-reason">${esc(item.reason)}</div>` : ''}
        ${values}
        ${compare}
      </div>`;
    })
    .join('');
  const layoutItem = state.diff.items.find((item) => item.kind === 'layout');
  return `<div class="hd-summary" id="hdSummary">
      可采纳 ${s.applicable} · 冲突 ${s.conflicts} · 跳过 ${s.skipped}${s.candidates ? ` · 新稿候选 ${s.candidates}` : ''}${
        s.unchanged ? ` · 一致 ${s.unchanged}` : ''
      }
    </div>
    ${items}
    <div class="hd-actions">
      <button class="btn btn-sm btn-primary" data-hd-adopt ${state.busy ? 'disabled' : ''}>✓ 采纳选中项</button>
      ${
        layoutItem
          ? `<button class="btn btn-sm" data-hd-import-layout ${state.busy ? 'disabled' : ''}>⧉ 另排一稿导入为新稿</button>`
          : ''
      }
      <button class="btn btn-sm" data-hd-clear>清空对照</button>
    </div>
    <div class="pf-hint">采纳会写入当前稿并生成一次可撤销的编辑；回稿的锁定项、范围外改动与缺失素材一律跳过，本地原稿始终保留。</div>`;
}

function renderReturnsHtml() {
  const returns = state.detail?.returns || [];
  if (!state.handoff) return '';
  return `<div class="hd-block">
    <div class="hd-block-head"><strong>回稿</strong><span class="pf-hint">${returns.length ? `已收 ${returns.length} 份` : '还没有导入过回稿'}</span></div>
    <div class="hd-actions">
      <label class="upload-label">导入回稿 JSON<input type="file" accept="application/json,.json" data-hd-return-file /></label>
      ${state.returnedSource ? `<span class="pf-hint">当前对照：${esc(state.returnedSource)}</span>` : ''}
    </div>
    ${
      returns.length
        ? `<div class="hd-list">${returns
            .slice()
            .reverse()
            .slice(0, 6)
            .map(
              (entry) => `<button class="hd-list-row" data-hd-return="${esc(entry.record.returnId)}">
                <span class="hd-list-main">${esc(entry.record.author || '外部助手')} · 改 ${esc(entry.record.changes)} 项${
                  entry.record.layout ? ` · 另有新排版` : ''
                }</span>
                <span class="hd-list-sub">${esc(entry.record.receivedAt || '')}${entry.record.note ? ` · ${esc(entry.record.note)}` : ''}</span>
              </button>`
            )
            .join('')}</div>`
        : ''
    }
  </div>`;
}

function render() {
  if (!modal || !host) return;
  const info = draftInfo();
  const head = `<div class="hd-current">
      <span class="hd-current-chip">${esc(info.projectName || '未入作品集')} / ${esc(info.variantName || '未命名稿件')}</span>
      <span class="hd-current-chip">R${esc(info.revision || 0)}</span>
      <span class="hd-current-chip">${esc(info.aspectKey || '')}</span>
      <span class="hd-current-chip">${esc(CURRENT_LAYER_COUNT())} 个图层</span>
      ${state.message ? `<span class="hd-current-chip ${state.message.type}">${esc(state.message.text)}</span>` : ''}
    </div>`;
  host.innerHTML = `
    ${head}
    <div class="hd-wrap">
      <aside class="hd-left">
        ${renderFormHtml()}
        ${renderHandoffListHtml()}
        ${renderExternalHtml()}
      </aside>
      <section class="hd-right">
        ${renderReturnsHtml()}
        <div class="hd-block hd-diff-block">
          <div class="hd-block-head"><strong>差异比对与采纳</strong>
            <span class="pf-hint">${
              state.handoff
                ? `对照交接包 ${esc(state.handoff.packageId)} · R${esc(state.handoff.source?.revision ?? '')}`
                : '尚未选择交接记录'
            }</span>
          </div>
          ${renderDiffHtml()}
        </div>
      </section>
    </div>`;
}

function CURRENT_LAYER_COUNT() {
  return (env.getFlat().layers || []).filter((node) => node.type !== 'group').length;
}

function setMessage(text, type = 'info') {
  state.message = text ? { text, type } : null;
}

async function refreshHandoffs() {
  const info = draftInfo();
  if (!info.projectId) {
    state.handoffs = [];
    return;
  }
  try {
    state.handoffs = await fetchHandoffs(info.projectId);
  } catch (err) {
    state.handoffs = [];
    setMessage(`交接记录读取失败：${err.message}`, 'error');
  }
}

async function selectHandoff(handoffId) {
  const info = draftInfo();
  state.selectedHandoffId = handoffId;
  state.diff = null;
  state.returned = null;
  state.returnedSource = '';
  state.decisions = {};
  try {
    const detail = await fetchHandoff(info.projectId, handoffId);
    state.detail = detail;
    state.handoff = detail.handoff;
    state.handoffOrigin = 'saved';
    state.external = null;
  } catch (err) {
    setMessage(`读取交接包失败：${err.message}`, 'error');
  }
  render();
}

async function exportHandoff() {
  const info = draftInfo();
  if (!info.projectId) {
    setMessage('当前稿还没进作品集，先保存再交接', 'error');
    render();
    return;
  }
  state.busy = true;
  render();
  try {
    await saveNow();
    const res = await createHandoff({
      variantId: info.variantId,
      aspectKey: env.getFlat().aspectKey || info.aspectKey,
      permissions: permissionsFromForm(),
    });
    state.lastExport = {
      path: res.record.path,
      handoffId: res.record.handoffId,
      formatVersion: res.record.formatVersion,
      revision: res.record.revision,
      assetCount: res.record.assetCount,
      maskCount: res.record.maskCount,
      files: res.files.length,
      missingAssets: res.missingAssets || [],
    };
    setMessage(`交接包已导出：${res.record.path}`, 'ok');
    await refreshHandoffs();
    await selectHandoff(res.record.handoffId);
  } catch (err) {
    setMessage(`导出交接包失败：${err.message}`, 'error');
  } finally {
    state.busy = false;
    render();
  }
}

async function openExternal(dir) {
  state.busy = true;
  render();
  try {
    const res = await openExternalHandoff(dir);
    state.external = { dir: res.dir, handoff: res.handoff, missing: res.missing || [], token: res.token };
    setMessage(`已打开搬移后的交接目录：图层 ${res.handoff.layers.length} 个`, 'ok');
  } catch (err) {
    setMessage(`打开交接目录失败：${err.message}`, 'error');
  } finally {
    state.busy = false;
    render();
  }
}

function useExternal() {
  if (!state.external) return;
  state.handoff = state.external.handoff;
  state.handoffOrigin = 'external';
  state.selectedHandoffId = null;
  state.diff = null;
  state.returned = null;
  setMessage('已改用搬移目录里的 handoff.json 作为对照基准', 'ok');
  render();
}

async function importReturnFile(file) {
  const info = draftInfo();
  if (!state.handoff) {
    setMessage('先选择一条交接记录或打开交接目录', 'error');
    render();
    return;
  }
  if (!info.projectId) {
    setMessage('当前稿不在作品集中，无法存档回稿', 'error');
    render();
    return;
  }
  try {
    const text = await file.text();
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error('文件不是合法 JSON');
    }
    await acceptReturn(payload, file.name || 'returned.json');
  } catch (err) {
    state.diff = { ok: false, errors: [err.message], items: [], summary: { total: 0, applicable: 0, conflicts: 0, skipped: 0 } };
    setMessage(`回稿导入失败：${err.message}`, 'error');
    render();
  }
}

async function acceptReturn(payload, sourceName, { store = true } = {}) {
  const info = draftInfo();
  // 先按格式校验并存档（格式版本、绝对路径、素材清单都在服务端复核）
  let stored = null;
  let storeError = null;
  if (store && state.selectedHandoffId && info.projectId) {
    try {
      stored = await uploadHandoffReturn(info.projectId, state.selectedHandoffId, {
        returned: payload,
        sourceName,
      });
    } catch (err) {
      storeError = err.message;
    }
  }
  if (stored?.record?.returnId) state.returnId = stored.record.returnId;
  const flat = env.getFlat();
  const local = {
    layers: editorApi.getLayersSnapshot(),
    masks: flat.masks || [],
    revision: info.revision || 0,
  };
  const diff = diffHandoff({ handoff: state.handoff, local, returned: payload });
  if (!diff.ok && storeError) diff.errors = [...diff.errors, `存档失败：${storeError}`];
  state.returned = payload;
  state.returnedSource = sourceName || stored?.record?.returnId || '回稿';
  state.diff = diff;
  state.decisions = {};
  if (diff.ok) {
    setMessage(
      `回稿已导入：可采纳 ${diff.summary.applicable} 项 · 冲突 ${diff.summary.conflicts} 项 · 跳过 ${diff.summary.skipped} 项`,
      'ok'
    );
    if (stored && state.selectedHandoffId) state.detail = await fetchHandoff(info.projectId, state.selectedHandoffId);
  } else {
    setMessage('回稿被拒绝：工程与现有稿件均未改动', 'error');
  }
  render();
}

async function selectStoredReturn(returnId) {
  const entry = (state.detail?.returns || []).find((item) => item.record.returnId === returnId);
  if (!entry?.returned) {
    setMessage('这份回稿记录缺少内容', 'error');
    render();
    return;
  }
  await acceptReturn(entry.returned, `${entry.record.author || '外部助手'} · ${entry.record.returnId}`, { store: false });
  state.returnId = returnId;
}

async function uploadReturnedAssets(returned) {
  const uploaded = [];
  for (const asset of returned?.assets || []) {
    if (!asset?.dataUrl || !asset.assetId) continue;
    try {
      const record = await uploadAssetFromDataUrl(asset.dataUrl, {
        filename: asset.filename || `${asset.assetId}.png`,
        assetId: asset.assetId,
      });
      uploaded.push(record);
    } catch (err) {
      setMessage(`回稿素材上传失败：${err.message}`, 'error');
    }
  }
  return uploaded;
}

async function adopt() {
  if (!state.diff?.ok || !state.handoff || !state.returned) return;
  const info = draftInfo();
  state.busy = true;
  render();
  try {
    await uploadReturnedAssets(state.returned);
    const flat = env.getFlat();
    const local = {
      layers: editorApi.getLayersSnapshot(),
      masks: flat.masks || [],
      revision: info.revision || 0,
    };
    const result = applyHandoffDecisions({
      handoff: state.handoff,
      local,
      returned: state.returned,
      diff: state.diff,
      decisions: state.decisions,
      assetIndex: assetRegistry(),
    });
    if (!result.ok) {
      setMessage(`采纳失败：${result.errors.join('；')}`, 'error');
      return;
    }
    if (Array.isArray(result.masks)) flat.masks = result.masks.map((mask) => JSON.parse(JSON.stringify(mask)));
    // 采纳的文案/排印改动要按实测字框重新贴合，否则字会按旧框宽被横向拉伸
    let nextLayers = result.layers;
    if (env.getCtx) {
      for (const item of result.applied) {
        if (!item.fields.includes('text') && !item.fields.includes('style')) continue;
        if (nextLayers.find((node) => node.nodeId === item.nodeId)?.type !== 'text') continue;
        nextLayers = refitTextNode(env.getCtx(), nextLayers, item.nodeId);
      }
    }
    const applied = result.applied.length
      ? editorApi.mutateLayers('采纳回稿改动', () => nextLayers)
      : false;
    if (!applied && result.applied.length) {
      setMessage('采纳结果与当前画面一致，未产生新修订', 'info');
    }
    const saved = await saveNow();
    if (state.selectedHandoffId) {
      await recordHandoffAdoption(info.projectId, state.selectedHandoffId, {
        returnId: state.returnId,
        variantId: info.variantId,
        revision: getActiveDraft().revision,
        accepted: result.applied,
        skipped: result.skipped,
        note: `采纳 ${result.applied.length} 项，跳过 ${result.skipped.length} 项`,
      });
    }
    state.decisions = {};
    setMessage(
      `已采纳 ${result.applied.length} 项，跳过 ${result.skipped.length} 项${saved ? ' · 已保存' : ''}`,
      'ok'
    );
    await refreshHandoffs();
    if (state.selectedHandoffId) state.detail = await fetchHandoff(info.projectId, state.selectedHandoffId);
    const nextLocal = {
      layers: editorApi.getLayersSnapshot(),
      masks: env.getFlat().masks || [],
      revision: getActiveDraft().revision,
    };
    state.diff = diffHandoff({ handoff: state.handoff, local: nextLocal, returned: state.returned });
  } catch (err) {
    setMessage(`采纳失败：${err.message}`, 'error');
  } finally {
    state.busy = false;
    render();
  }
}

async function importLayoutAsVariant() {
  if (!state.diff?.ok || !state.returned) return;
  const info = draftInfo();
  const layoutItem = state.diff.items.find((item) => item.kind === 'layout');
  if (!layoutItem || layoutItem.status !== 'new-layout') {
    setMessage('这份回稿没有可导入的新排版（或未授权）', 'error');
    render();
    return;
  }
  state.busy = true;
  render();
  try {
    await uploadReturnedAssets(state.returned);
    const flat = env.getFlat();
    const local = { layers: editorApi.getLayersSnapshot(), masks: flat.masks || [], revision: info.revision || 0 };
    const result = applyHandoffDecisions({
      handoff: state.handoff,
      local,
      returned: state.returned,
      diff: state.diff,
      decisions: state.decisions,
      assetIndex: assetRegistry(),
    });
    if (!result.ok || !result.newLayout) {
      setMessage('新排版无法导入', 'error');
      return;
    }
    const engine = buildEngine(flat, {
      projectId: info.projectId,
      variantId: info.variantId,
      name: `${info.variantName || '稿件'} · 回稿候选`,
      revision: info.revision,
    });
    const aspectKey = engine.activeAspect;
    engine.aspects[aspectKey].layers = normalizeLayers(result.newLayout.layers);
    const maskPool = new Map((engine.masks || []).map((mask) => [mask.maskId, mask]));
    for (const mask of result.newLayout.masks) maskPool.set(mask.maskId, mask);
    engine.masks = [...maskPool.values()];
    const created = await createDesignVariant({
      projectId: info.projectId,
      engine,
      name: `${info.variantName || '稿件'} · 回稿候选`,
    });
    if (state.selectedHandoffId) {
      await recordHandoffAdoption(info.projectId, state.selectedHandoffId, {
        variantId: info.variantId,
        revision: getActiveDraft().revision,
        newVariantId: created.variantId,
        accepted: [],
        skipped: [],
        note: `另排一稿导入为新稿 ${created.variantId}`,
      });
    }
    await refreshPortfolio();
    setMessage(`已把回稿的新排版作为独立候选稿导入：${created.name || created.variantId}`, 'ok');
  } catch (err) {
    setMessage(`导入新稿失败：${err.message}`, 'error');
  } finally {
    state.busy = false;
    render();
  }
}

function bindEvents() {
  modal.addEventListener('change', async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.dataset.hdField) {
      const field = target.dataset.hdField;
      const form = ensureForm();
      form.fields = target.checked ? [...new Set([...form.fields, field])] : form.fields.filter((item) => item !== field);
      render();
      return;
    }
    if (target.dataset.hdFlag) {
      ensureForm()[target.dataset.hdFlag] = target.checked;
      render();
      return;
    }
    if (target instanceof HTMLSelectElement && target.hasAttribute('data-hd-scope')) {
      ensureForm().scope = target.value;
      render();
      return;
    }
    if (target.dataset.hdNode) {
      const form = ensureForm();
      const id = target.dataset.hdNode;
      form.allowedNodeIds = target.checked ? [...new Set([...form.allowedNodeIds, id])] : form.allowedNodeIds.filter((item) => item !== id);
      render();
      return;
    }
    if (target.dataset.hdDecide) {
      state.decisions[target.dataset.hdDecide] = target.checked ? 'returned' : 'local';
      render();
      return;
    }
    if (target.dataset.hdPick) {
      state.decisions[target.dataset.hdPick] = target.value;
      render();
      return;
    }
    if (target instanceof HTMLInputElement && target.hasAttribute('data-hd-return-file') && target.files?.[0]) {
      await importReturnFile(target.files[0]);
    }
  });

  modal.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.dataset.hdNote !== undefined) {
      ensureForm().note = target.value;
    }
  });

  modal.addEventListener('click', async (event) => {
    const btn = event.target instanceof HTMLElement ? event.target.closest('[data-hd-export],[data-hd-select],[data-hd-open-dir],[data-hd-use-external],[data-hd-adopt],[data-hd-import-layout],[data-hd-clear],[data-hd-return],[data-hd-close]') : null;
    if (!btn) return;
    if (btn.dataset.hdClose !== undefined) {
      close();
      return;
    }
    if (btn.dataset.hdExport !== undefined) {
      await exportHandoff();
      return;
    }
    if (btn.dataset.hdSelect) {
      await selectHandoff(btn.dataset.hdSelect);
      return;
    }
    if (btn.dataset.hdOpenDir !== undefined) {
      const input = host.querySelector('[data-hd-dir]');
      await openExternal(input?.value || '');
      return;
    }
    if (btn.dataset.hdUseExternal !== undefined) {
      useExternal();
      return;
    }
    if (btn.dataset.hdAdopt !== undefined) {
      await adopt();
      return;
    }
    if (btn.dataset.hdImportLayout !== undefined) {
      await importLayoutAsVariant();
      return;
    }
    if (btn.dataset.hdClear !== undefined) {
      state.diff = null;
      state.returned = null;
      state.returnedSource = '';
      state.decisions = {};
      setMessage(null);
      render();
      return;
    }
    if (btn.dataset.hdReturn) {
      await selectStoredReturn(btn.dataset.hdReturn);
    }
  });
}

export function initHandoffPanel(nextEnv) {
  env = nextEnv;
  modal = nextEnv.modal;
  host = nextEnv.host;
  bindEvents();
  return api;
}

async function open() {
  if (!modal) return null;
  state.form = null;
  setMessage(null);
  modal.classList.remove('hidden');
  render();
  await refreshHandoffs();
  render();
  return api.status();
}

function close() {
  if (!modal) return;
  modal.classList.add('hidden');
  state.diff = null;
  state.returned = null;
  state.decisions = {};
}

const api = {
  open,
  close,
  status() {
    return {
      handoffs: state.handoffs.length,
      selectedHandoffId: state.selectedHandoffId,
      handoffOrigin: state.handoffOrigin,
      handoffId: state.handoff?.packageId || null,
      handoffRevision: state.handoff?.source?.revision ?? null,
      lockedNodeIds: state.handoff?.structure?.lockedNodeIds || [],
      permissions: state.handoff?.permissions || null,
      lastExport: state.lastExport,
      external: state.external ? { dir: state.external.dir, layers: state.external.handoff.layers.length, missing: state.external.missing } : null,
      diff: state.diff
        ? {
            ok: state.diff.ok,
            errors: state.diff.errors || [],
            summary: state.diff.summary || null,
            items: (state.diff.items || []).map((item) => ({
              key: item.key,
              kind: item.kind,
              status: item.status,
              nodeId: item.nodeId,
              nodeName: item.nodeName,
              fields: item.fields,
              reason: item.reason || '',
            })),
          }
        : null,
      returnedSource: state.returnedSource,
      message: state.message,
      decisions: { ...state.decisions },
    };
  },
  async exportHandoff() {
    await exportHandoff();
    return state.lastExport;
  },
  async listHandoffs() {
    await refreshHandoffs();
    render();
    return state.handoffs;
  },
  async selectHandoff(id) {
    await selectHandoff(id);
    return api.status();
  },
  async openExternal(dir) {
    await openExternal(dir);
    return state.external;
  },
  useExternal,
  async importReturn(payload, sourceName = 'api-return.json') {
    if (!state.handoff) {
      await refreshHandoffs();
      const first = state.handoffs[state.handoffs.length - 1];
      if (first) await selectHandoff(first.handoffId);
    }
    await acceptReturn(payload, sourceName);
    return api.status();
  },
  async selectStoredReturn(returnId) {
    await selectStoredReturn(returnId);
    return api.status();
  },
  setDecision(key, value) {
    state.decisions[key] = value === 'returned' ? 'returned' : 'local';
    render();
    return api.status();
  },
  async adopt() {
    await adopt();
    return api.status();
  },
  async importLayout() {
    await importLayoutAsVariant();
    return api.status();
  },
  getHandoff() {
    return state.handoff ? JSON.parse(JSON.stringify(state.handoff)) : null;
  },
  getReturned() {
    return state.returned ? JSON.parse(JSON.stringify(state.returned)) : null;
  },
};
