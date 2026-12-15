// 阶段 04：自动设计工作台（输入 → 多候选起稿 → 比较页 → 大图 / 进入精修 / 追加 / 横竖重排）
import { newId } from '../shared/engine-format.mjs';
import {
  generateDesignCandidates,
  designRunSummary,
  candidateToFlat,
  normalizeDesignInput,
} from '../shared/autodesign.mjs';
import {
  createDesignVariant,
  createProjectForDesign,
  ensureDesignProject,
  fetchProject,
  getActiveDraft,
  recordDesignRun,
  refreshPortfolio,
  apiRequest,
  openVariant,
} from './persistence.js';

const ASPECT_OPTIONS = [
  { key: '3:4', label: '3:4 竖版 · 1200×1600', width: 1200, height: 1600 },
  { key: '9:16', label: '9:16 竖版 · 1080×1920', width: 1080, height: 1920 },
  { key: '16:9', label: '16:9 横版 · 1920×1080', width: 1920, height: 1080 },
];

let env = null;
let modal = null;
let formHost = null;
let resultsHost = null;
let lightbox = null;
const state = {
  input: null,
  projectId: null,
  project: null,
  displayRun: null,
  busy: false,
  lastGenerate: null,
  lastLarge: null,
};

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function aspectLabel(width, height) {
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 0.75) < 0.01) return '3:4';
  if (Math.abs(ratio - 0.5625) < 0.01) return '9:16';
  if (Math.abs(ratio - 16 / 9) < 0.02) return '16:9';
  return `${width}×${height}`;
}

function catalogMap() {
  const map = new Map();
  for (const item of env.getImageCatalog()) map.set(item.assetId, item);
  return map;
}

function resolveImageList(list) {
  const map = catalogMap();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item === 'string' ? item : item?.assetId;
    const record = map.get(id);
    if (!record || out.some((x) => x.assetId === record.assetId)) continue;
    out.push({ ...record });
  }
  return out;
}

function inputFromEditor() {
  const flat = env.getFlat();
  const catalog = env.getImageCatalog();
  const map = new Map(catalog.map((c) => [c.assetId, c]));
  let images = [];
  const firstSlot = (flat.slots || []).find((s) => map.has(s.assetId) || map.has(s.builtinId));
  if (firstSlot) {
    const rec = map.get(firstSlot.assetId) || map.get(firstSlot.builtinId);
    if (rec) images = [{ ...rec }];
  }
  if (!images.length && map.has('myriadAurora')) images = [{ ...map.get('myriadAurora') }];
  const title = [flat.titleLine1, flat.titleLine2].filter(Boolean).join('\n') || '极北雪岛';
  return {
    title,
    subtitle: flat.subtitle || '',
    kicker: flat.kicker || flat.topRightKicker || 'MYRIAD // WORLD',
    issue: flat.topRightTitle || 'VOL.09',
    date: '',
    brandName: flat.topLeftTitle || '大千世界',
    brandKicker: flat.topRightKicker || 'MYRIAD // WORLD',
    scanTag: flat.scanTag || 'MYRIAD_SCAN',
    accent: /^#[0-9a-fA-F]{6}$/.test(flat.accent || '') ? flat.accent : '#d8ff2b',
    seed: String(flat.seed || 2026),
    width: flat.width || 1200,
    height: flat.height || 1600,
    hasSubject: true,
    images,
    protectRegions: [],
  };
}

/** 把界面状态里的原始输入整理为规范化对象（保留 images 为完整记录供表单使用）。 */
function buildRunInput() {
  const raw = { ...state.input };
  const catalog = env.getImageCatalog();
  raw.images = resolveImageList(raw.images);
  raw.seed = Math.round(Number(raw.seed) || 2026);
  raw.width = Number(raw.width) || 1200;
  raw.height = Number(raw.height) || 1600;
  return normalizeDesignInput(raw, { imageCatalog: catalog });
}

/* ── 表单 ─────────────────────────────────────────────── */

function formHtml() {
  const inp = state.input;
  const catalog = env.getImageCatalog();
  const selectedIds = new Set((inp.images || []).map((i) => i.assetId));
  const aspectValue =
    ASPECT_OPTIONS.find((o) => o.width === Number(inp.width) && o.height === Number(inp.height))?.key ||
    `${inp.width}x${inp.height}`;
  const aspectOptions = ASPECT_OPTIONS.map(
    (o) => `<option value="${o.key}" ${o.key === aspectValue ? 'selected' : ''}>${esc(o.label)}</option>`
  ).join('');
  const imageChips = catalog
    .map(
      (item) => `
      <label class="design-img-chip ${selectedIds.has(item.assetId) ? 'on' : ''}" title="${esc(item.label)}">
        <input type="checkbox" data-design-image="${esc(item.assetId)}" ${selectedIds.has(item.assetId) ? 'checked' : ''} />
        ${item.url ? `<img src="${esc(item.url)}" alt="" />` : '<span class="design-img-ph">无预览</span>'}
        <span class="design-img-meta">
          <strong>${esc(item.label)}</strong>
          <small>${item.width}×${item.height}${item.group ? ` · ${esc(item.group)}` : ''}</small>
        </span>
      </label>`
    )
    .join('');
  const regions = (inp.protectRegions || [])
    .map(
      (r, idx) => `
      <div class="design-region" data-region-row="${idx}">
        <div class="design-region-head">
          <input type="text" data-region-index="${idx}" data-region-prop="label" value="${esc(r.label || '')}" placeholder="主体名，如伞翼 / 狐狸" />
          <button class="btn btn-sm" data-design-remove-region="${idx}" title="移除该保护区">移除</button>
        </div>
        <div class="sel-grid4">
          <label>X<input type="number" data-region-index="${idx}" data-region-prop="x" value="${Number(r.x) || 0}" /></label>
          <label>Y<input type="number" data-region-index="${idx}" data-region-prop="y" value="${Number(r.y) || 0}" /></label>
          <label>宽<input type="number" data-region-index="${idx}" data-region-prop="w" value="${Number(r.w) || 0}" /></label>
          <label>高<input type="number" data-region-index="${idx}" data-region-prop="h" value="${Number(r.h) || 0}" /></label>
        </div>
      </div>`
    )
    .join('');

  return `
    <div class="design-form-section">
      <div class="design-form-title">输入：标题与活动信息</div>
      <label class="design-field">主标题（可直接换行）
        <textarea rows="2" data-design-field="title">${esc(inp.title)}</textarea>
      </label>
      <label class="design-field">副标题
        <input type="text" data-design-field="subtitle" value="${esc(inp.subtitle)}" placeholder="留空则不生成副标题" />
      </label>
      <div class="sel-grid2">
        <label class="design-field">眉标 / Kicker
          <input type="text" data-design-field="kicker" value="${esc(inp.kicker)}" />
        </label>
        <label class="design-field">数字期号
          <input type="text" data-design-field="issue" value="${esc(inp.issue)}" placeholder="如 VOL.09" />
        </label>
        <label class="design-field">日期（留空 = 无日期区）
          <input type="text" data-design-field="date" value="${esc(inp.date)}" placeholder="如 2026.12.20" />
        </label>
        <label class="design-field">随机种子
          <input type="number" data-design-field="seed" value="${esc(inp.seed)}" min="1" max="999999" />
        </label>
      </div>
      <div class="sel-grid2">
        <label class="design-field">画幅
          <select id="designAspect" data-design-aspect>${aspectOptions}</select>
        </label>
        <label class="design-field">品牌名（可选）
          <input type="text" data-design-field="brandName" value="${esc(inp.brandName)}" />
        </label>
      </div>
      <label class="sel-check"><input type="checkbox" data-design-field="hasSubject" ${inp.hasSubject !== false ? 'checked' : ''} /> 画面含人物 / 主体（取消后可仅用标题纸条）</label>
    </div>

    <div class="design-form-section">
      <div class="design-form-title">输入：截图（只有一张时不会补无关图）</div>
      <div class="design-image-list">${imageChips || '<div class="pf-empty">没有可用内置截图</div>'}</div>
    </div>

    <div class="design-form-section">
      <div class="design-form-title">主体保护区（原图像素坐标，可多块）
        <button class="btn btn-sm" data-design-add-region>+ 添加保护区</button>
      </div>
      <div class="pf-hint">仅标记需要完整保留的区域，无需自动抠图；自动设计会避开裁切与遮挡，放不下时筛除并说明原因。</div>
      <div class="design-region-list">${regions || '<div class="pf-empty">未标记主体保护区</div>'}</div>
    </div>

    <div class="design-form-actions">
      <button class="btn btn-primary" data-design-generate id="designGenerateBtn" ${state.busy ? 'disabled' : ''}>${state.busy ? '正在生成…' : '生成候选稿（追加新稿）'}</button>
      <div class="pf-hint">每次生成都追加新稿，不覆盖旧稿；改画幅后重新生成会按新画幅重新构图，原画幅稿件保持不变。</div>
    </div>`;
}

function renderForm() {
  if (!formHost || !state.input) return;
  formHost.innerHTML = formHtml();
}

/* ── 比较页 ───────────────────────────────────────────── */

function variantMap() {
  const map = new Map();
  for (const v of state.project?.variants || []) map.set(v.variantId, v);
  return map;
}

function checksHtml(checks) {
  return (checks || [])
    .map((c) => `<span class="design-check ${c.ok ? 'ok' : 'fail'}" title="${esc(c.detail || '')}">${c.ok ? '✓' : '✗'} ${esc(c.label || c.id)}</span>`)
    .join('');
}

function resultsHtml() {
  const run = state.displayRun;
  const variants = variantMap();
  if (!run) {
    return `<div class="design-empty">
      <strong>比较页</strong>
      <p>在左侧投入标题、截图与画幅，点击「生成候选稿」。<br />自动设计会一次排出多种可继续编辑的版式，并列出被剔除的稿件与原因。</p>
    </div>`;
  }
  const aspect = run.aspectKey || aspectLabel(run.width, run.height);
  const cards = (run.accepted || [])
    .map((item) => {
      const variant = variants.get(item.variantId) || {};
      const thumb = variant.thumbUrl
        ? `<img src="${esc(variant.thumbUrl)}" alt="${esc(item.familyLabel)}" />`
        : '<span class="pf-thumb-empty">无缩略图</span>';
      const axes = item.axes || {};
      const layoutLine = item.tradeoff || '';
      const titleSize = item.titleSize || variant.design?.titleSize || '';
      return `
        <article class="design-card" data-design-card data-layout="${esc(item.layoutKey)}" data-variant="${esc(item.variantId || '')}" data-family="${esc(item.familyLabel)}">
          <div class="design-thumb" style="aspect-ratio:${run.width}/${run.height}">${thumb}</div>
          <div class="design-card-body">
            <div class="design-card-head">
              <strong>${esc(item.familyLabel)}</strong>
              <span class="design-chip">${esc(aspect)}</span>
            </div>
            <p class="design-desc">${esc(item.description || '')}</p>
            <p class="design-tradeoff"><span>取舍</span>${esc(layoutLine)}</p>
            <div class="design-axes">
              <span>标题区 ${esc(axes.titleRegion || '')}</span>
              <span>取景 ${esc(axes.imageFraming || '')}</span>
              <span>层次 ${esc(axes.hierarchy || '')}</span>
            </div>
            <div class="design-checks">${checksHtml(item.checks)}${titleSize ? `<span class="design-check">主标 ${esc(titleSize)}px</span>` : ''}</div>
            <div class="design-card-name">${esc(variant.name || item.variantName || '')}</div>
            <div class="design-btns">
              <button class="btn btn-sm" data-design-action="large" data-variant="${esc(item.variantId || '')}" ${item.variantId ? '' : 'disabled'}>查看大图</button>
              <button class="btn btn-sm btn-primary" data-design-action="edit" data-variant="${esc(item.variantId || '')}" ${item.variantId ? '' : 'disabled'}>进入精修</button>
            </div>
          </div>
        </article>`;
    })
    .join('');

  const rejected = run.rejected || [];
  const rejectedHtml = rejected.length
    ? `<div class="design-rejected" id="designRejected">
        <div class="design-subhead">筛选记录 · 剔除 ${rejected.length} 稿（保留可用稿，说明原因）</div>
        ${rejected
          .map(
            (r) => `<div class="design-reject" data-reject-layout="${esc(r.layoutKey)}">
              <strong>${esc(r.familyLabel)}</strong>
              <span>${esc((r.reasons || []).join('；'))}</span>
            </div>`
          )
          .join('')}
      </div>`
    : '';
  const adjustable = (run.adjustable || []).length
    ? `<div class="design-adjustable" id="designAdjustable">
        <div class="design-subhead">可调整项</div>
        <ul>${run.adjustable.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      </div>`
    : '';

  const allVariants = (state.project?.variants || [])
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const variantRows = allVariants.length
    ? allVariants
        .map(
          (v) => `<div class="design-saved-row ${v.design?.runId === run.runId ? 'current' : ''}" data-saved-variant="${esc(v.variantId)}">
            <div class="design-saved-thumb">${v.thumbUrl ? `<img src="${esc(v.thumbUrl)}" alt="" />` : ''}</div>
            <div class="design-saved-meta">
              <strong>${esc(v.name)}</strong>
              <small>${esc(v.activeAspect || '')} · ${v.width || '?'}×${v.height || '?'} · R${v.revision}${v.design?.familyLabel ? ` · ${esc(v.design.familyLabel)}` : ''}${v.design?.running ? '' : ''}</small>
            </div>
            <div class="design-saved-btns">
              <button class="btn btn-sm" data-design-action="large" data-variant="${esc(v.variantId)}">大图</button>
              <button class="btn btn-sm" data-design-action="edit" data-variant="${esc(v.variantId)}">打开</button>
            </div>
          </div>`
        )
        .join('')
    : '<div class="pf-empty">项目还没有稿件</div>';

  const warnings = (run.warnings || []).length
    ? `<div class="design-warnings">${run.warnings.map((w) => `<span>提示：${esc(w)}</span>`).join('')}</div>`
    : '';

  return `
    <div class="design-run-head">
      <div>
        <strong>比较页 · 本次候选 ${run.accepted.length} 稿</strong>
        <span class="design-run-meta" id="designRunMeta" data-run-id="${esc(run.runId || '')}" data-input-version="${esc(run.inputVersion || '')}" data-seed="${esc(run.seed)}">
          输入版本 ${esc(run.inputVersion || '')} · 种子 ${esc(run.seed)} · ${run.width}×${run.height}（${esc(aspect)}） · 剔除 ${rejected.length} 稿
        </span>
      </div>
      <span class="pf-hint">相同尺寸缩略图并排比较 · 点击「查看大图」或「进入精修」</span>
    </div>
    ${warnings}
    <div class="design-grid" id="designGrid">${cards || '<div class="pf-empty">本次输入没有合格候选稿，请查看下方筛选原因与可调整项。</div>'}</div>
    ${rejectedHtml}
    ${adjustable}
    <div class="design-subhead" style="margin-top:14px;">项目全部稿件（重开 / 切回旧稿时从已保存图层恢复）</div>
    <div class="design-saved-list" id="designSavedVariants">${variantRows}</div>`;
}

function renderResults() {
  if (!resultsHost) return;
  resultsHost.innerHTML = resultsHtml();
}

/* ── 打开 / 关闭 / 载入项目 ───────────────────────────── */

async function loadProject(projectId) {
  if (!projectId) {
    state.project = null;
    state.displayRun = null;
    return;
  }
  try {
    state.projectId = projectId;
    state.project = await fetchProject(projectId);
    const runs = state.project.designRuns || [];
    const latest = runs[runs.length - 1];
    state.displayRun = latest ? { ...latest, projectId } : null;
  } catch (err) {
    env.showNotice(`自动设计读取项目失败：${err.message}`, 'error');
    state.project = null;
    state.displayRun = null;
  }
}

async function open(input) {
  if (!state.input) state.input = inputFromEditor();
  if (input && typeof input === 'object') await setInput(input, { rerender: false });
  const draft = getActiveDraft();
  if (draft.projectId) await loadProject(draft.projectId);
  else if (state.projectId) await loadProject(state.projectId);
  renderForm();
  renderResults();
  modal.classList.remove('hidden');
  return true;
}

function close() {
  modal.classList.add('hidden');
  hideLightbox();
  return true;
}

async function setInput(partial = {}, { rerender = true } = {}) {
  if (!state.input) state.input = inputFromEditor();
  const next = { ...state.input };
  for (const [key, value] of Object.entries(partial)) {
    if (key === 'images') next.images = resolveImageList(value);
    else if (key === 'protectRegions') {
      next.protectRegions = (Array.isArray(value) ? value : []).map((r, idx) => ({
        id: /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/.test(String(r.id || '')) ? r.id : `region_${idx + 1}`,
        label: String(r.label || `主体保护区 ${idx + 1}`),
        x: Number(r.x) || 0,
        y: Number(r.y) || 0,
        w: Number(r.w) || 0,
        h: Number(r.h) || 0,
        assetId: r.assetId || null,
      }));
    } else if (key === 'aspectKey') {
      const opt = ASPECT_OPTIONS.find((o) => o.key === value);
      if (opt) {
        next.width = opt.width;
        next.height = opt.height;
        next.aspectKey = opt.key;
      }
    } else if (key === 'width' || key === 'height') {
      next[key] = Number(value) || next[key];
    } else {
      next[key] = value;
    }
  }
  state.input = next;
  if (rerender && modal && !modal.classList.contains('hidden')) renderForm();
  return true;
}

/* ── 生成并落盘 ───────────────────────────────────────── */

function summarize(run, created, projectId) {
  return {
    runId: run.runId,
    projectId,
    inputVersion: run.inputVersion,
    seed: run.seed,
    width: run.width,
    height: run.height,
    aspectKey: run.aspectKey,
    accepted: run.accepted.map((c, idx) => ({
      layoutKey: c.layoutKey,
      familyLabel: c.familyLabel,
      axes: c.axes,
      width: c.width,
      height: c.height,
      aspectKey: c.aspectKey,
      description: c.description,
      tradeoff: c.tradeoff,
      titleSize: c.titleSize,
      checks: c.checks,
      variantId: created[idx]?.engine?.variantId || null,
      name: created[idx]?.engine?.name || null,
    })),
    rejected: run.rejected.map((r) => ({
      layoutKey: r.layoutKey,
      familyLabel: r.familyLabel,
      axes: r.axes,
      reasons: r.reasons,
      checks: r.checks || [],
    })),
    adjustable: run.adjustable,
    warnings: run.warnings,
  };
}

async function generate(overrides = null, options = {}) {
  if (state.busy) throw new Error('正在生成候选稿，请稍候');
  if (!state.input) state.input = inputFromEditor();
  if (overrides && typeof overrides === 'object') await setInput(overrides, { rerender: false });
  state.busy = true;
  renderForm();
  try {
    const input = buildRunInput();
    const seed = Math.round(Number(input.seed) || 2026);
    const runId = newId('dsg');
    const measure = env.createMeasure(seed);
    const run = generateDesignCandidates(input, { seed, runId, measure });

    // 没有当前项目（或显式要求新项目）则创建项目；已有项目一律追加，不覆盖旧稿
    let projectId = options.newProject ? null : state.projectId || getActiveDraft().projectId;
    if (!projectId) {
      const flat = env.getFlat();
      const brand = {
        name: input.brandName || input.title.split('\n')[0].slice(0, 24),
        badge: flat.topLeftBadge || '',
        kicker: input.brandKicker || '',
        scanTag: input.scanTag || '',
        watermark: flat.watermark || '',
      };
      const personal = { author: flat.author || '', authorRole: flat.authorRole || '' };
      const payload = {
        name: options.projectName || `${brand.name || '未命名'} · 自动设计`,
        brand,
        personal,
      };
      const ensured = options.newProject
        ? await createProjectForDesign(payload)
        : await ensureDesignProject(payload);
      projectId = ensured.projectId;
    }
    state.projectId = projectId;

    const created = [];
    for (const candidate of run.accepted) {
      const presetFlat = env.presetDefaults('myriadArctic');
      const flat = candidateToFlat(candidate, run.input, { presetFlat });
      flat.layers = env.prepareLayers(flat.layers, candidate.seed);
      const name = `${aspectLabel(candidate.width, candidate.height)} · ${candidate.familyLabel} · ${candidate.inputVersion.slice(0, 4)} / ${candidate.seed}`;
      const engine = env.buildEngine(flat, {
        projectId,
        variantId: 'var_pending',
        name,
        revision: 1,
      });
      let thumbnail = null;
      try {
        const canvas = await env.renderEngineCanvas(engine);
        thumbnail = env.thumbnailDataUrl(canvas, 420);
      } catch {
        thumbnail = null;
      }
      const saved = await createDesignVariant({ projectId, engine, name, thumbnail });
      created.push({ candidate, engine: saved });
    }

    const summary = designRunSummary(run, created.map((c) => c.engine.variantId));
    await recordDesignRun(projectId, summary);
    await refreshPortfolio();
    state.project = await fetchProject(projectId);
    state.displayRun = {
      runId: run.runId,
      createdAt: run.createdAt,
      inputVersion: run.inputVersion,
      seed: run.seed,
      width: run.width,
      height: run.height,
      aspectKey: run.aspectKey,
      accepted: run.accepted.map((c, idx) => ({
        ...c,
        variantId: created[idx]?.engine.variantId || null,
        variantName: created[idx]?.engine?.name || '',
      })),
      rejected: run.rejected,
      adjustable: run.adjustable,
      warnings: run.warnings,
    };
    state.lastGenerate = summarize(run, created, projectId);
    renderResults();
    env.showNotice(
      run.accepted.length
        ? `自动设计完成：新增 ${run.accepted.length} 稿到作品集（剔除 ${run.rejected.length} 稿）；可进入精修或再次生成追加。`
        : `本次没有合格候选稿（剔除 ${run.rejected.length} 稿），请查看筛选原因与可调整项。`,
      run.accepted.length ? 'info' : 'error'
    );
    return state.lastGenerate;
  } finally {
    state.busy = false;
    if (modal && !modal.classList.contains('hidden')) renderForm();
  }
}

/* ── 大图预览与进入精修 ───────────────────────────────── */

async function renderLargePreview(variantId, projectIdOverride = null) {
  const projectId = projectIdOverride || state.projectId || getActiveDraft().projectId;
  if (!projectId || !variantId) throw new Error('缺少项目或稿件');
  const res = await apiRequest(`/api/projects/${projectId}/variants/${variantId}`);
  const engine = res.engine;
  const canvas = await env.renderEngineCanvas(engine);
  const dataUrl = canvas.toDataURL('image/png');
  state.lastLarge = { projectId, variantId, width: canvas.width, height: canvas.height, dataUrl };
  return state.lastLarge;
}

function hideLightbox() {
  if (lightbox) lightbox.classList.add('hidden');
}

async function showLarge(variantId, projectIdOverride = null) {
  try {
    const info = await renderLargePreview(variantId, projectIdOverride);
    const variant = projectIdOverride ? null : variantMap().get(variantId);
    lightbox.innerHTML = `
      <div class="design-lightbox-card" data-large-variant="${esc(variantId)}">
        <div class="design-lightbox-head">
          <strong>${esc(variant?.name || '大图预览')} · ${info.width}×${info.height}</strong>
          <button class="btn btn-sm" data-design-large-close>关闭大图</button>
        </div>
        <img src="${info.dataUrl}" alt="大图预览" data-large-image />
      </div>`;
    lightbox.classList.remove('hidden');
    return info;
  } catch (err) {
    env.showNotice(`大图预览失败：${err.message}`, 'error');
    return null;
  }
}

async function enterEdit(variantId) {
  const projectId = state.projectId || getActiveDraft().projectId;
  if (!projectId || !variantId) return false;
  const ok = await openVariant(projectId, variantId);
  if (ok) {
    close();
    env.showNotice('已打开候选稿，可继续在画布上精修；原稿与其余候选仍保留在作品集。', 'info');
  }
  return ok;
}

/* ── 事件绑定 ─────────────────────────────────────────── */

function bindEvents() {
  modal.addEventListener('input', (event) => {
    const t = event.target;
    if (t.matches?.('[data-design-field]')) {
      const key = t.dataset.designField;
      if (t.type === 'checkbox') return;
      state.input[key] = t.value;
      return;
    }
    if (t.matches?.('[data-region-index]')) {
      const idx = Number(t.dataset.regionIndex);
      const prop = t.dataset.regionProp;
      const region = state.input.protectRegions?.[idx];
      if (!region) return;
      region[prop] = prop === 'label' ? t.value : Number(t.value) || 0;
    }
  });
  modal.addEventListener('change', (event) => {
    const t = event.target;
    if (t.matches?.('[data-design-field]')) {
      const key = t.dataset.designField;
      if (t.type === 'checkbox') state.input[key] = t.checked;
      else state.input[key] = t.value;
      return;
    }
    if (t.matches?.('[data-design-aspect]')) {
      const opt = ASPECT_OPTIONS.find((o) => o.key === t.value);
      if (opt) {
        state.input.width = opt.width;
        state.input.height = opt.height;
        state.input.aspectKey = opt.key;
      }
      return;
    }
    if (t.matches?.('[data-design-image]')) {
      const checked = [...modal.querySelectorAll('[data-design-image]:checked')].map((el) => el.dataset.designImage);
      const catalog = env.getImageCatalog();
      const ordered = catalog.filter((item) => checked.includes(item.assetId)).map((item) => ({ ...item }));
      state.input.images = ordered;
      modal.querySelectorAll('.design-img-chip').forEach((chip) => {
        const box = chip.querySelector('input[data-design-image]');
        chip.classList.toggle('on', !!box?.checked);
      });
      return;
    }
  });
  modal.addEventListener('click', async (event) => {
    const target = event.target.closest('button, [data-design-add-region]');
    if (!target) return;
    if (target.matches('[data-design-close]')) {
      close();
      return;
    }
    if (target.matches('[data-design-add-region]')) {
      const idx = (state.input.protectRegions || []).length + 1;
      state.input.protectRegions = [
        ...(state.input.protectRegions || []),
        { id: `region_${idx}`, label: `主体保护区 ${idx}`, x: 0, y: 0, w: 300, h: 200, assetId: null },
      ];
      renderForm();
      return;
    }
    if (target.matches('[data-design-remove-region]')) {
      const idx = Number(target.dataset.designRemoveRegion);
      state.input.protectRegions = (state.input.protectRegions || []).filter((_, i) => i !== idx);
      renderForm();
      return;
    }
    if (target.matches('[data-design-generate]')) {
      if (state.busy) return;
      try {
        await generate();
      } catch (err) {
        env.showNotice(`自动设计失败：${err.message}`, 'error');
        state.busy = false;
        renderForm();
      }
      return;
    }
    if (target.matches('[data-design-large-close]')) {
      hideLightbox();
      return;
    }
    if (target.matches('[data-design-action]')) {
      const action = target.dataset.designAction;
      const variantId = target.dataset.variant;
      if (action === 'large') await showLarge(variantId);
      else if (action === 'edit') await enterEdit(variantId);
    }
  });
  lightbox.addEventListener('click', (event) => {
    if (event.target === lightbox) hideLightbox();
  });
}

export function initDesignWorkbench(nextEnv) {
  env = nextEnv;
  modal = document.getElementById('designModal');
  formHost = document.getElementById('designForm');
  resultsHost = document.getElementById('designResults');
  lightbox = document.getElementById('designLightbox');
  bindEvents();
  return api;
}

const api = {
  open,
  close,
  setInput,
  getInput: () => JSON.parse(JSON.stringify(state.input || {})),
  getDisplayRun: () => JSON.parse(JSON.stringify(state.displayRun || null)),
  getLastGenerate: () => JSON.parse(JSON.stringify(state.lastGenerate || null)),
  getProjectId: () => state.projectId || getActiveDraft().projectId || null,
  async loadProject(projectId) {
    await loadProject(projectId || state.projectId || getActiveDraft().projectId);
    renderResults();
    return !!state.project;
  },
  async refresh() {
    if (state.projectId) await loadProject(state.projectId);
    renderResults();
    return !!state.project;
  },
  generate,
  largePreview: renderLargePreview,
  showLarge,
  getProjects: () => (state.project ? JSON.parse(JSON.stringify(state.project)) : null),
  enterEdit,
  rerender() {
    renderForm();
    renderResults();
  },
};
