// 作品集与稿件持久化：本地服务读写、自动保存、缺图检测、画幅版本切换
import { aspectKeyFor } from '../shared/engine-format.mjs';
import {
  buildEngine,
  engineFromPreset,
  flatForEngine,
  loadEngineAssets,
  markMissing,
  presetDefaults,
  registerAsset,
  registerAssets,
  thumbnailDataUrl,
} from './engine.js';
import { PRESETS } from './presets.js';

const LAST_DRAFT_KEY = 'coverStudio.lastDraft';
const AUTOSAVE_DELAY = 1500;

let hooks = null;
let projects = [];
let autosaveTimer = null;
let saving = false;
let saveAgain = false;
let status = { state: 'scratch', message: '未入作品集 · 预设副本' };

const draft = {
  projectId: null,
  variantId: null,
  projectName: '',
  variantName: '',
  engine: null,
  aspectKey: null,
  missing: new Set(),
};

export function initPersistence(nextHooks) {
  hooks = nextHooks;
}

export function hasDraft() {
  return !!draft.engine;
}

export function getStatus() {
  return { ...status };
}

export function getActiveDraft() {
  return {
    projectId: draft.projectId,
    variantId: draft.variantId,
    projectName: draft.projectName,
    variantName: draft.variantName,
    revision: draft.engine?.revision || 0,
    aspectKey: draft.aspectKey,
    missing: [...draft.missing],
    hasDraft: !!draft.engine,
  };
}

export function getPortfolioData() {
  return {
    projects,
    activeProjectId: draft.projectId,
    activeVariantId: draft.variantId,
  };
}

function setStatus(state, message) {
  status = { state, message };
  hooks?.onStatus?.(status);
}

async function api(path, options = {}) {
  const init = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const payload = await res.json();
      if (payload?.error) message = payload.error;
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new Error(message);
  }
  return res.json();
}

export async function refreshPortfolio() {
  const res = await api('/api/portfolio');
  projects = res.projects || [];
  hooks?.onPortfolioChange?.(getPortfolioData());
}

export async function apiRequest(path, options = {}) {
  return api(path, options);
}

async function reloadPortfolio() {
  try {
    await refreshPortfolio();
  } catch (err) {
    setStatus('error', `作品集读取失败：${err.message}`);
  }
}

function brandFromFlat(flat) {
  return {
    name: flat.topLeftTitle || '',
    badge: flat.topLeftBadge || '',
    kicker: flat.topRightKicker || '',
    scanTag: flat.scanTag || '',
    watermark: flat.watermark || '',
  };
}

function personalFromFlat(flat) {
  return { author: flat.author || '', authorRole: flat.authorRole || '' };
}

function projectNameOf(projectId) {
  return projects.find((p) => p.projectId === projectId)?.name || '';
}

function assignDraft(projectId, variantId, engine, missing, flat) {
  draft.projectId = projectId;
  draft.variantId = variantId;
  draft.projectName = projectNameOf(projectId);
  draft.variantName = engine.name;
  draft.engine = engine;
  draft.aspectKey = engine.activeAspect || aspectKeyFor(flat.width, flat.height);
  draft.missing = missing instanceof Set ? missing : new Set(missing || []);
  if (flat) markMissing(flat, draft.missing);
  hooks?.onDraftChange?.(getActiveDraft());
}

export function openScratch(presetKey) {
  const key = PRESETS[presetKey] ? presetKey : Object.keys(PRESETS)[0];
  const flat = presetDefaults(key);
  flat.presetKey = key;
  draft.projectId = null;
  draft.variantId = null;
  draft.projectName = '';
  draft.variantName = '';
  draft.engine = null;
  draft.aspectKey = aspectKeyFor(flat.width, flat.height);
  draft.missing = new Set();
  try {
    localStorage.removeItem(LAST_DRAFT_KEY);
  } catch {
    // 隐私模式下忽略
  }
  hooks?.applyFlatState?.(flat);
  setStatus('scratch', '未入作品集 · 预设副本');
  hooks?.onDraftChange?.(getActiveDraft());
}

export async function boot({ presetKey = 'myriadArctic', variant = null } = {}) {
  await reloadPortfolio();
  const target = variant || (() => {
    try {
      return localStorage.getItem(LAST_DRAFT_KEY);
    } catch {
      return null;
    }
  })();
  if (target) {
    const [projectId, variantId] = String(target).split(':');
    if (projectId && variantId) {
      try {
        await openVariant(projectId, variantId, { skipSave: true });
        return;
      } catch {
        // 稿件已被删除或数据目录不同，回落到预设副本
      }
    }
  }
  openScratch(presetKey);
}

export async function openVariant(projectId, variantId, options = {}) {
  if (
    !options.skipSave &&
    draft.engine &&
    status.state === 'dirty' &&
    (draft.projectId !== projectId || draft.variantId !== variantId)
  ) {
    const ok = await saveNow({ auto: true });
    if (!ok) return false;
  }
  try {
    const { engine } = await api(`/api/projects/${projectId}/variants/${variantId}`);
    registerAssets(engine.assets);
    const missing = await loadEngineAssets(engine, {
      resources: hooks.resources,
      loadImage: hooks.loadImage,
      defaultAvatar: hooks.defaultAvatar,
    });
    const flat = flatForEngine(engine, engine.activeAspect);
    hooks?.ensureLayers?.(flat);
    assignDraft(projectId, variantId, engine, missing, flat);
    hooks.applyFlatState(flat);
    try {
      localStorage.setItem(LAST_DRAFT_KEY, `${projectId}:${variantId}`);
    } catch {
      // 忽略
    }
    setStatus('saved', `已保存 · R${engine.revision}`);
    await refreshPortfolio().catch(() => {});
    return true;
  } catch (err) {
    setStatus('error', `打开稿件失败：${err.message}`);
    return false;
  }
}

export async function createProject({ name, presetKey }) {
  const preset = presetDefaults(presetKey);
  const project = (
    await api('/api/projects', {
      method: 'POST',
      body: {
        name,
        brand: brandFromFlat(preset),
        personal: personalFromFlat(hooks.getFlatState()),
      },
    })
  ).project;
  const release = (
    await api(`/api/projects/${project.projectId}/releases`, {
      method: 'POST',
      body: { name: '首版', presetKey },
    })
  ).release;
  await refreshPortfolio();
  const engine = await createVariantFromRelease(project.projectId, release, { open: true });
  return engine ? project : null;
}

export async function renameProject(projectId, name) {
  await api(`/api/projects/${projectId}`, { method: 'PATCH', body: { name } });
  await refreshPortfolio();
  if (draft.projectId === projectId) {
    draft.projectName = name;
    hooks?.onDraftChange?.(getActiveDraft());
  }
}

export async function updateProjectBrand(projectId, brand) {
  await api(`/api/projects/${projectId}`, { method: 'PATCH', body: { brand } });
  await refreshPortfolio();
}

export async function updateProjectPersonal(projectId, personal) {
  await api(`/api/projects/${projectId}`, { method: 'PATCH', body: { personal } });
  await refreshPortfolio();
}

export async function addRelease(projectId, { name, presetKey, note = '' }) {
  await api(`/api/projects/${projectId}/releases`, { method: 'POST', body: { name, presetKey, note } });
  await refreshPortfolio();
}

function nextVariantName(project) {
  const count = project?.variants?.length || 0;
  return `${String.fromCharCode(65 + (count % 26))}稿`;
}

export async function createVariantFromRelease(projectId, release, options = {}) {
  const project = projects.find((p) => p.projectId === projectId) || {
    projectId,
    brand: {},
    personal: {},
    variants: [],
  };
  const presetKey = PRESETS[release.presetKey] ? release.presetKey : 'myriadArctic';
  const engine = engineFromPreset(presetKey, {
    projectId,
    variantId: 'var_pending',
    name: nextVariantName(project),
    brand: project.brand,
    personal: project.personal,
  });
  if (!engine) {
    setStatus('error', '创建稿件失败：预设副本无效');
    return null;
  }
  try {
    const created = (
      await api(`/api/projects/${projectId}/variants`, { method: 'POST', body: { name: engine.name, engine } })
    ).engine;
    await refreshPortfolio();
    if (options.open !== false) await openVariant(projectId, created.variantId, { skipSave: true });
    return created;
  } catch (err) {
    setStatus('error', `创建稿件失败：${err.message}`);
    return null;
  }
}

export async function duplicateVariant(projectId, variantId) {
  try {
    const { engine } = await api(`/api/projects/${projectId}/variants/${variantId}/duplicate`, {
      method: 'POST',
      body: {},
    });
    await refreshPortfolio();
    return engine;
  } catch (err) {
    setStatus('error', `复制稿件失败：${err.message}`);
    return null;
  }
}

export async function renameVariant(projectId, variantId, name) {
  try {
    await api(`/api/projects/${projectId}/variants/${variantId}`, { method: 'PATCH', body: { name } });
    if (draft.projectId === projectId && draft.variantId === variantId) {
      draft.variantName = name;
      if (draft.engine) draft.engine.name = name;
      hooks?.onDraftChange?.(getActiveDraft());
    }
    await refreshPortfolio();
  } catch (err) {
    setStatus('error', `重命名失败：${err.message}`);
  }
}

async function ensureDraft() {
  if (draft.engine) return true;
  const flat = hooks.getFlatState();
  const projectName = (flat.topLeftTitle || flat.watermark || '未命名项目').slice(0, 40);
  try {
    setStatus('saving', '正在创建作品集稿件…');
    const project = (
      await api('/api/projects', {
        method: 'POST',
        body: { name: projectName, brand: brandFromFlat(flat), personal: personalFromFlat(flat) },
      })
    ).project;
    await api(`/api/projects/${project.projectId}/releases`, {
      method: 'POST',
      body: { name: '首版', presetKey: flat.presetKey || '' },
    });
    const engine = buildEngine(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: 'A稿',
      revision: 1,
    });
    const created = (
      await api(`/api/projects/${project.projectId}/variants`, {
        method: 'POST',
        body: { name: engine.name, engine },
      })
    ).engine;
    assignDraft(project.projectId, created.variantId, created, draft.missing, null);
    try {
      localStorage.setItem(LAST_DRAFT_KEY, `${project.projectId}:${created.variantId}`);
    } catch {
      // 忽略
    }
    await refreshPortfolio();
    return true;
  } catch (err) {
    setStatus('error', `创建稿件失败：${err.message}`);
    return false;
  }
}

export function markDirty() {
  if (!hooks || !draft.engine) {
    if (!draft.engine) setStatus('scratch', '未入作品集 · 预设副本');
    return;
  }
  if (saving) return;
  setStatus('dirty', '未保存');
  scheduleAutosave();
}

function scheduleAutosave() {
  if (!draft.engine) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => saveNow({ auto: true }), AUTOSAVE_DELAY);
}

export async function saveNow({ auto = false } = {}) {
  clearTimeout(autosaveTimer);
  if (saving) {
    saveAgain = true;
    return false;
  }
  if (!draft.engine && auto) return false;
  if (!draft.engine) {
    const created = await ensureDraft();
    if (!created) return false;
  }
  saving = true;
  setStatus('saving', '正在保存…');
  try {
    const flat = hooks.getFlatState();
    const keepSafeZone = flat.showSafeZone;
    flat.showSafeZone = false;
    hooks.renderNow();
    const thumb = thumbnailDataUrl(hooks.canvas);
    flat.showSafeZone = keepSafeZone;
    hooks.renderNow();
    const next = buildEngine(flat, {
      projectId: draft.projectId,
      variantId: draft.variantId,
      name: draft.variantName || flat.variantName || '未命名稿件',
      revision: draft.engine.revision,
      previous: draft.engine,
    });
    const result = await api(`/api/projects/${draft.projectId}/variants/${draft.variantId}`, {
      method: 'PUT',
      body: { engine: next, baseRevision: draft.engine.revision, thumbnail: thumb },
    });
    next.revision = result.revision;
    next.updatedAt = result.updatedAt;
    draft.engine = next;
    draft.variantName = next.name;
    draft.aspectKey = next.activeAspect;
    setStatus('saved', `已保存 · R${result.revision}`);
    hooks?.onDraftChange?.(getActiveDraft());
    await refreshPortfolio().catch(() => {});
    return true;
  } catch (err) {
    setStatus('error', `保存失败：${err.message}（上次成功版本仍保留）`);
    return false;
  } finally {
    saving = false;
    if (saveAgain) {
      saveAgain = false;
      scheduleAutosave();
    }
  }
}

export async function switchAspect(width, height) {
  const flat = hooks.getFlatState();
  if (!draft.engine) {
    flat.width = width;
    flat.height = height;
    flat.aspectKey = aspectKeyFor(width, height);
    hooks.applyFlatState(flat);
    return;
  }
  const fromKey = flat.aspectKey || aspectKeyFor(flat.width, flat.height);
  const toKey = aspectKeyFor(width, height);
  const engine = buildEngine(flat, {
    projectId: draft.projectId,
    variantId: draft.variantId,
    name: draft.variantName,
    revision: draft.engine.revision,
    previous: draft.engine,
  });
  if (fromKey === toKey) {
    engine.aspects[toKey].width = width;
    engine.aspects[toKey].height = height;
  } else if (!engine.aspects[toKey]) {
    engine.aspects[toKey] = JSON.parse(JSON.stringify(engine.aspects[fromKey]));
    engine.aspects[toKey].width = width;
    engine.aspects[toKey].height = height;
  }
  engine.activeAspect = toKey;
  const nextFlat = flatForEngine(engine, toKey);
  draft.engine = engine;
  draft.aspectKey = toKey;
  hooks.applyFlatState(nextFlat);
  markDirty();
}

/** 阶段 04：自动设计只为项目追加候选稿，不改写当前正在编辑的稿件（除非用户进入精修）。 */
export async function ensureDesignProject({ name, brand, personal } = {}) {
  if (draft.projectId) {
    return { projectId: draft.projectId, created: false };
  }
  const project = (
    await api('/api/projects', {
      method: 'POST',
      body: { name: name || '自动设计项目', brand: brand || {}, personal: personal || {} },
    })
  ).project;
  await api(`/api/projects/${project.projectId}/releases`, {
    method: 'POST',
    body: { name: '自动设计起稿', presetKey: '' },
  });
  await refreshPortfolio();
  return { projectId: project.projectId, created: true, project };
}

export async function createProjectForDesign({ name, brand, personal } = {}) {
  const project = (
    await api('/api/projects', {
      method: 'POST',
      body: { name: name || '自动设计项目', brand: brand || {}, personal: personal || {} },
    })
  ).project;
  await api(`/api/projects/${project.projectId}/releases`, {
    method: 'POST',
    body: { name: '自动设计起稿', presetKey: '' },
  });
  await refreshPortfolio();
  return { projectId: project.projectId, created: true, project };
}

export async function fetchProject(projectId) {
  const res = await api(`/api/projects/${projectId}`);
  return res?.project || res;
}

export async function createDesignVariant({ projectId, engine, name, thumbnail }) {
  const res = await api(`/api/projects/${projectId}/variants`, {
    method: 'POST',
    body: { engine, name, thumbnail },
  });
  return res.engine;
}

export async function recordDesignRun(projectId, run) {
  const res = await api(`/api/projects/${projectId}/design-runs`, {
    method: 'POST',
    body: run,
  });
  return res.run;
}

export async function uploadAsset(file, { kind = 'upload', assetId } = {}) {  if (!draft.engine) {
    const created = await ensureDraft();
    if (!created) throw new Error('尚未创建作品集稿件');
  }
  const qs = new URLSearchParams({ kind, filename: file.name || 'upload' });
  if (assetId) qs.set('assetId', assetId);
  const res = await fetch(`/api/projects/${draft.projectId}/assets?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const payload = await res.json();
      if (payload?.error) message = payload.error;
    } catch {
      // 忽略
    }
    throw new Error(message);
  }
  const { asset } = await res.json();
  registerAsset(asset);
  return asset;
}

/* ── 阶段 05：交接包 / 回稿 / 采纳 ─────────────────────── */

export async function createHandoff({ variantId, aspectKey, permissions }) {
  const info = getActiveDraft();
  if (!info.projectId || !info.variantId) throw new Error('当前稿尚未保存到作品集，无法交接');
  return api(`/api/projects/${info.projectId}/handoffs`, {
    method: 'POST',
    body: { variantId: variantId || info.variantId, aspectKey, permissions },
  });
}

export async function fetchHandoffs(projectId) {
  const info = getActiveDraft();
  const pid = projectId || info.projectId;
  if (!pid) return [];
  const res = await api(`/api/projects/${pid}/handoffs`);
  return res.handoffs || [];
}

export async function fetchHandoff(projectId, handoffId) {
  return api(`/api/projects/${projectId}/handoffs/${handoffId}`);
}

export async function uploadHandoffReturn(projectId, handoffId, { returned, sourceName = '' }) {
  return api(`/api/projects/${projectId}/handoffs/${handoffId}/returns`, {
    method: 'POST',
    body: { returned, sourceName },
  });
}

export async function recordHandoffAdoption(projectId, handoffId, payload) {
  return api(`/api/projects/${projectId}/handoffs/${handoffId}/adoptions`, { method: 'POST', body: payload });
}

export async function openExternalHandoff(dir) {
  return api('/api/handoffs/open-external', { method: 'POST', body: { dir } });
}

/** 回稿自带的新素材（data URL）→ 作品集素材版本。 */
export async function uploadAssetFromDataUrl(dataUrl, { filename = 'returned.png', assetId, kind = 'upload' } = {}) {
  const info = getActiveDraft();
  if (!info.projectId) throw new Error('尚未创建作品集稿件');
  const blob = await (await fetch(dataUrl)).blob();
  const qs = new URLSearchParams({ kind, filename });
  if (assetId) qs.set('assetId', assetId);
  const res = await fetch(`/api/projects/${info.projectId}/assets?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'image/png' },
    body: blob,
  });
  if (!res.ok) throw new Error(`素材上传失败（HTTP ${res.status}）`);
  const { asset } = await res.json();
  registerAsset(asset);
  return asset;
}
