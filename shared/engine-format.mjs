// Cover Studio 工程 JSON 格式约定（阶段 01 落定，供浏览器端与本地服务共用）
//
// 结构总览（formatVersion = 1）：
// {
//   format, formatVersion, projectId, variantId, revision, name, presetKey,
//   seed, activeAspect, createdAt, updatedAt, assets[], avatar{}, aspects{}
// }
// aspects 以画幅比例（3:4 / 9:16 / 16:9）为键，各自保存像素宽高、版式、裁切、文字与角标。
// 素材统一用 assetId + version 引用，路径为相对作品集项目目录的 POSIX 路径。

import { normalizeLayers, validateLayers } from './layers.mjs';
import { normalizeMasks } from './mask.mjs';

export const ENGINE_FORMAT = 'cover-studio.engine';
export const ENGINE_FORMAT_VERSION = 1;

export const ASPECT_KEYS = ['3:4', '9:16', '16:9'];
export const ASPECT_RATIOS = { '3:4': 3 / 4, '9:16': 9 / 16, '16:9': 16 / 9 };

export const TEXT_FIELDS = [
  'topLeftTitle',
  'topLeftBadge',
  'authorRole',
  'topRightKicker',
  'topRightTitle',
  'scanTag',
  'kicker',
  'titleLine1',
  'titleLine2',
  'subtitle',
  'sealText',
  'watermark',
  'author',
  'commentText',
];

export const ASSET_KINDS = ['upload', 'avatar', 'builtin'];

export const MAX_IMAGE_SIDE = 8192;
export const MAX_SLOTS = 4;

const SAFE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/;
const MAX_TEXT = 400;

export function isSafeId(value) {
  return typeof value === 'string' && SAFE_ID_PATTERN.test(value);
}

export function isSafeRelPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240) return false;
  if (value.startsWith('/') || value.includes('\\') || value.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  return value.split('/').every((seg) => seg && seg !== '.' && seg !== '..');
}

export function aspectKeyFor(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0 && h > 0)) return ASPECT_KEYS[0];
  const ratio = w / h;
  let best = ASPECT_KEYS[0];
  let bestDiff = Infinity;
  for (const key of ASPECT_KEYS) {
    const diff = Math.abs(Math.log(ratio / ASPECT_RATIOS[key]));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = key;
    }
  }
  return best;
}

export function newId(prefix) {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`.slice(0, 40);
}

const clampNumber = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const asText = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');

const asBool = (value, fallback = false) =>
  typeof value === 'boolean' ? value : fallback;

function normalizeSlot(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const assetId = isSafeId(raw.assetId) ? raw.assetId : isSafeId(raw.builtinId) ? raw.builtinId : null;
  if (!assetId) return null;
  const builtinId = isSafeId(raw.builtinId) ? raw.builtinId : null;
  return {
    nodeId: isSafeId(raw.nodeId) ? raw.nodeId : `node_slot_${index + 1}`,
    parentId: null,
    role: 'slot',
    assetId,
    version: Math.round(clampNumber(raw.version, 1, 1e6, 1)),
    builtinId: builtinId && builtinId === assetId ? builtinId : null,
    zoom: clampNumber(raw.zoom, 0.2, 4, 1),
    offsetY: clampNumber(raw.offsetY, 0, 1, 0.5),
    label: asText(raw.label),
  };
}

const DESIGN_AXIS_KEYS = new Set(['titleRegion', 'imageFraming', 'hierarchy']);
const DESIGN_IMAGE_REGION_IDS = /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/;

/** 阶段 04：自动设计元数据规范化（版式、输入版本与种子、筛选记录）。 */
export function normalizeDesign(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inputRaw = raw.input && typeof raw.input === 'object' ? raw.input : {};
  const images = [];
  for (const item of Array.isArray(inputRaw.images) ? inputRaw.images.slice(0, 4) : []) {
    if (!item || !isSafeId(item.assetId)) continue;
    images.push({
      assetId: item.assetId,
      version: Math.round(clampNumber(item.version, 1, 1e6, 1)),
      builtinId: item.builtinId === item.assetId ? item.builtinId : null,
      width: Math.round(clampNumber(item.width, 0, MAX_IMAGE_SIDE, 0)),
      height: Math.round(clampNumber(item.height, 0, MAX_IMAGE_SIDE, 0)),
      label: asText(item.label),
    });
  }
  const regions = [];
  for (const item of Array.isArray(inputRaw.protectRegions) ? inputRaw.protectRegions.slice(0, 12) : []) {
    if (!item || typeof item !== 'object') continue;
    regions.push({
      id: DESIGN_IMAGE_REGION_IDS.test(String(item.id || '')) ? String(item.id) : `region_${regions.length + 1}`,
      label: asText(item.label),
      x: clampNumber(item.x, 0, MAX_IMAGE_SIDE, 0),
      y: clampNumber(item.y, 0, MAX_IMAGE_SIDE, 0),
      w: clampNumber(item.w, 0, MAX_IMAGE_SIDE, 0),
      h: clampNumber(item.h, 0, MAX_IMAGE_SIDE, 0),
      assetId: isSafeId(item.assetId) ? item.assetId : null,
    });
  }
  const input = {
    title: asText(inputRaw.title),
    subtitle: asText(inputRaw.subtitle),
    kicker: asText(inputRaw.kicker),
    issue: asText(inputRaw.issue),
    date: asText(inputRaw.date),
    brandName: asText(inputRaw.brandName),
    brandKicker: asText(inputRaw.brandKicker),
    scanTag: asText(inputRaw.scanTag),
    accent: /^#[0-9a-fA-F]{6}$/.test(inputRaw.accent || '') ? inputRaw.accent : '#d8ff2b',
    seed: Math.round(clampNumber(inputRaw.seed, 1, 999999, 2026)),
    width: Math.round(clampNumber(inputRaw.width, 64, MAX_IMAGE_SIDE, 1200)),
    height: Math.round(clampNumber(inputRaw.height, 64, MAX_IMAGE_SIDE, 1600)),
    aspectKey: ASPECT_KEYS.includes(inputRaw.aspectKey) ? inputRaw.aspectKey : null,
    hasSubject: inputRaw.hasSubject !== false,
    images,
    protectRegions: regions,
  };
  const checks = [];
  for (const item of Array.isArray(raw.checks) ? raw.checks.slice(0, 16) : []) {
    if (!item || typeof item !== 'object') continue;
    checks.push({ id: asText(item.id) || 'check', label: asText(item.label), ok: item.ok === true, detail: asText(item.detail) });
  }
  const axes = {};
  for (const key of DESIGN_AXIS_KEYS) axes[key] = asText(raw.axes?.[key]) || 'unknown';
  const boxOf = (value) => {
    if (!value || typeof value !== 'object') return null;
    return {
      x: Math.round(clampNumber(value.x, -1e5, 1e5, 0) * 100) / 100,
      y: Math.round(clampNumber(value.y, -1e5, 1e5, 0) * 100) / 100,
      w: Math.round(clampNumber(value.w, 0, 1e5, 0) * 100) / 100,
      h: Math.round(clampNumber(value.h, 0, 1e5, 0) * 100) / 100,
    };
  };
  const zonesSrc = raw.zones && typeof raw.zones === 'object' ? raw.zones : {};
  const sourceImages = [];
  for (const item of Array.isArray(raw.sourceImages) ? raw.sourceImages.slice(0, 4) : []) {
    if (!item || !isSafeId(item.assetId)) continue;
    sourceImages.push({
      assetId: item.assetId,
      version: Math.round(clampNumber(item.version, 1, 1e6, 1)),
      width: Math.round(clampNumber(item.width, 0, MAX_IMAGE_SIDE, 0)),
      height: Math.round(clampNumber(item.height, 0, MAX_IMAGE_SIDE, 0)),
    });
  }
  return {
    stage: '04',
    runId: isSafeId(raw.runId) ? raw.runId : null,
    inputVersion: asText(raw.inputVersion) || 'unknown',
    seed: Math.round(clampNumber(raw.seed, 1, 1e9, 2026)),
    layoutKey: /^[a-zA-Z][a-zA-Z0-9_]{2,40}$/.test(String(raw.layoutKey || '')) ? String(raw.layoutKey) : null,
    familyLabel: asText(raw.familyLabel),
    description: asText(raw.description),
    tradeoff: asText(raw.tradeoff),
    axes,
    checks,
    zones: {
      title: boxOf(zonesSrc.title),
      image: boxOf(zonesSrc.image),
      info: boxOf(zonesSrc.info),
      date: boxOf(zonesSrc.date),
    },
    titleSize: clampNumber(raw.titleSize, 0, 2000, 0),
    titleBox: boxOf(raw.titleBox),
    dateNodeId: isSafeId(raw.dateNodeId) ? raw.dateNodeId : null,
    sourceImages,
    input,
  };
}

function normalizeAspect(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const width = Math.round(clampNumber(raw.width, 64, MAX_IMAGE_SIDE, 0));
  const height = Math.round(clampNumber(raw.height, 64, MAX_IMAGE_SIDE, 0));
  if (!width || !height) return null;
  const slots = Array.isArray(raw.slots)
    ? raw.slots.slice(0, MAX_SLOTS).map(normalizeSlot).filter(Boolean)
    : [];
  const text = {};
  const rawText = raw.text && typeof raw.text === 'object' ? raw.text : {};
  for (const field of TEXT_FIELDS) text[field] = asText(rawText[field]);
  const rawBadges = raw.badges && typeof raw.badges === 'object' ? raw.badges : {};
  const aiBadges = Array.isArray(rawBadges.aiBadges)
    ? rawBadges.aiBadges.filter((id) => isSafeId(id)).slice(0, 12)
    : [];
  const layers = normalizeLayers(raw.layers);
  const renderMode = raw.renderMode === 'legacy' ? 'legacy' : layers.length ? 'layers' : 'legacy';
  const design = normalizeDesign(raw.design);
  const aspect = {
    width,
    height,
    layout: asText(raw.layout) || 'triptych',
    accent: /^#[0-9a-fA-F]{6}$/.test(raw.accent || '') ? raw.accent : '#D8FF2B',
    titleTheme: raw.titleTheme === 'iceVeil' ? 'iceVeil' : 'darkScrim',
    titlePos: ['bottom', 'middle', 'top'].includes(raw.titlePos) ? raw.titlePos : 'bottom',
    showTopChrome: asBool(raw.showTopChrome, true),
    text,
    badges: { showAiBadges: asBool(rawBadges.showAiBadges, false), aiBadges },
    slots,
    layers,
    renderMode,
    fx: raw.fx && typeof raw.fx === 'object' ? JSON.parse(JSON.stringify(raw.fx)) : {},
  };
  if (design) aspect.design = design;
  return aspect;
}

function normalizeAsset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isSafeId(raw.assetId)) return null;
  if (!ASSET_KINDS.includes(raw.kind)) return null;
  if (!isSafeRelPath(raw.path)) return null;
  return {
    assetId: raw.assetId,
    kind: raw.kind,
    version: Math.round(clampNumber(raw.version, 1, 1e6, 1)),
    path: raw.path,
    mime: asText(raw.mime) || 'application/octet-stream',
    width: Math.round(clampNumber(raw.width, 0, MAX_IMAGE_SIDE, 0)),
    height: Math.round(clampNumber(raw.height, 0, MAX_IMAGE_SIDE, 0)),
    filename: asText(raw.filename),
    createdAt: asText(raw.createdAt) || null,
  };
}

function normalizeAvatar(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const assetId = isSafeId(src.assetId) ? src.assetId : null;
  return {
    nodeId: isSafeId(src.nodeId) ? src.nodeId : 'node_avatar',
    assetId,
    version: assetId ? Math.round(clampNumber(src.version, 1, 1e6, 1)) : null,
    style: ['sticker', 'commentBar', 'hudCircle', 'none'].includes(src.style) ? src.style : 'sticker',
    scale: clampNumber(src.scale, 0.2, 3, 0.9),
    offsetX: clampNumber(src.offsetX, -2000, 2000, 0),
    offsetY: clampNumber(src.offsetY, -2000, 2000, 0),
    showTicks: asBool(src.showTicks, true),
  };
}

export function normalizeEngine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const aspectsIn = raw.aspects && typeof raw.aspects === 'object' ? raw.aspects : {};
  const aspects = {};
  for (const key of ASPECT_KEYS) {
    const aspect = normalizeAspect(aspectsIn[key]);
    if (aspect) aspects[key] = aspect;
  }
  const assets = Array.isArray(raw.assets) ? raw.assets.map(normalizeAsset).filter(Boolean) : [];
  const seen = new Set();
  const deduped = assets.filter((asset) => {
    const key = `${asset.assetId}@${asset.version}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    format: ENGINE_FORMAT,
    formatVersion: ENGINE_FORMAT_VERSION,
    projectId: isSafeId(raw.projectId) ? raw.projectId : null,
    variantId: isSafeId(raw.variantId) ? raw.variantId : null,
    revision: Math.round(clampNumber(raw.revision, 1, 1e9, 1)),
    name: asText(raw.name) || '未命名稿件',
    presetKey:
      typeof raw.presetKey === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(raw.presetKey) ? raw.presetKey : null,
    seed: Math.round(clampNumber(raw.seed, 1, 1e9, 2026)),
    activeAspect: ASPECT_KEYS.includes(raw.activeAspect) ? raw.activeAspect : Object.keys(aspects)[0] || null,
    createdAt: asText(raw.createdAt) || null,
    updatedAt: asText(raw.updatedAt) || null,
    assets: deduped,
    avatar: normalizeAvatar(raw.avatar),
    masks: normalizeMasks(raw.masks),
    aspects,
  };
}

/**
 * 校验工程是否满足阶段 01 的落盘约定，返回可读的错误列表（空数组即通过）。
 */
export function validateEngine(engine) {
  const errors = [];
  if (!engine || typeof engine !== 'object') return ['工程内容不是对象'];
  if (engine.format !== ENGINE_FORMAT) errors.push(`format 必须是 ${ENGINE_FORMAT}`);
  if (engine.formatVersion !== ENGINE_FORMAT_VERSION) {
    errors.push(`formatVersion 必须是 ${ENGINE_FORMAT_VERSION}（收到 ${engine.formatVersion}）`);
  }
  if (!isSafeId(engine.projectId)) errors.push('projectId 缺失或格式不合法');
  if (!isSafeId(engine.variantId)) errors.push('variantId 缺失或格式不合法');

  const aspectKeys = Object.keys(engine.aspects || {});
  if (aspectKeys.length === 0) errors.push('至少需要一个画幅版本（aspects）');
  if (engine.activeAspect && !engine.aspects?.[engine.activeAspect]) {
    errors.push(`activeAspect ${engine.activeAspect} 不在 aspects 中`);
  }
  if (!ASPECT_KEYS.includes(engine.activeAspect)) errors.push('activeAspect 不是受支持的画幅比例');

  const assetIndex = new Map((engine.assets || []).map((a) => [`${a.assetId}@${a.version}`, a]));
  const maskIndex = new Map((engine.masks || []).map((m) => [m.maskId, m]));
  for (const [key, aspect] of Object.entries(engine.aspects || {})) {
    if (!ASPECT_KEYS.includes(key)) {
      errors.push(`aspects.${key} 不是受支持的画幅比例`);
      continue;
    }
    if (aspect.slots.length === 0) errors.push(`aspects.${key}.slots 不能为空`);
    if (aspect.slots.length > MAX_SLOTS) errors.push(`aspects.${key}.slots 超过 ${MAX_SLOTS} 个`);
    const nodeIds = new Set();
    aspect.slots.forEach((slot, idx) => {
      if (nodeIds.has(slot.nodeId)) errors.push(`aspects.${key}.slots[${idx}].nodeId 重复`);
      nodeIds.add(slot.nodeId);
      const ref = assetIndex.get(`${slot.assetId}@${slot.version}`);
      if (!ref) {
        errors.push(`aspects.${key}.slots[${idx}] 引用的素材 ${slot.assetId}@${slot.version} 不在 assets 中`);
      } else if (ref.kind !== 'builtin' && !ref.path.startsWith(`assets/${slot.assetId}/`)) {
        errors.push(`aspects.${key}.slots[${idx}] 的素材路径不在该素材目录内`);
      }
    });
    if (aspect.layers.length) {
      const layerErrors = validateLayers(aspect.layers, assetIndex, maskIndex);
      for (const msg of layerErrors) errors.push(`aspects.${key}.${msg}`);
      for (const node of aspect.layers) {
        if (node.type !== 'image' || !isSafeId(node.assetId)) continue;
        const ref = assetIndex.get(`${node.assetId}@${node.version}`);
        if (ref && ref.kind !== 'builtin' && !ref.path.startsWith(`assets/${node.assetId}/`)) {
          errors.push(`aspects.${key}.图层 ${node.nodeId} 的素材路径不在该素材目录内`);
        }
      }
      // 图层 ID 与画面槽 nodeId 共用命名空间，避免后续阶段混淆
      const slotIds = new Set(aspect.slots.map((slot) => slot.nodeId));
      for (const node of aspect.layers) {
        if (slotIds.has(node.nodeId)) errors.push(`aspects.${key}.图层 nodeId 与画面槽重复：${node.nodeId}`);
      }
    }
  }

  const avatar = engine.avatar;
  if (avatar?.assetId) {
    const ref = assetIndex.get(`${avatar.assetId}@${avatar.version}`);
    if (!ref) errors.push(`avatar 引用的素材 ${avatar.assetId}@${avatar.version} 不在 assets 中`);
    else if (ref.kind !== 'builtin' && !ref.path.startsWith(`assets/${avatar.assetId}/`)) {
      errors.push('avatar 的素材路径不在该素材目录内');
    }
  }

  for (const asset of engine.assets || []) {
    if (asset.kind !== 'builtin' && !asset.path.startsWith(`assets/${asset.assetId}/`)) {
      errors.push(`素材 ${asset.assetId}@${asset.version} 的路径必须位于 assets/${asset.assetId}/ 下`);
    }
  }
  for (const mask of engine.masks || []) {
    if (!mask.assetId) continue;
    if (!assetIndex.has(`${mask.assetId}@${mask.assetVersion}`)) {
      errors.push(`蒙版 ${mask.maskId} 关联的原图素材 ${mask.assetId}@${mask.assetVersion} 不在 assets 中`);
    }
  }
  return errors;
}

/**
 * 运行时扁平状态 → 工程 JSON（保留未变画幅的历史版本）。
 * flat 兼容 renderer：slots 可只有 imageId（内置素材 id）。
 */
export function engineFromFlatState(flat, options = {}) {
  const { projectId, variantId, name, revision = 1, assetRegistry, previous } = options;
  const now = new Date().toISOString();
  const aspectKey = aspectKeyFor(flat.width, flat.height);
  const aspect = {
    width: Math.round(Number(flat.width)),
    height: Math.round(Number(flat.height)),
    layout: flat.layout,
    accent: flat.accent,
    titleTheme: flat.titleTheme,
    titlePos: flat.titlePos,
    showTopChrome: flat.showTopChrome !== false,
    text: {},
    badges: {
      showAiBadges: !!flat.showAiBadges,
      aiBadges: Array.isArray(flat.aiBadges) ? [...flat.aiBadges] : [],
    },
    slots: (flat.slots || []).map((slot, idx) => {
      const assetId = isSafeId(slot.assetId) ? slot.assetId : isSafeId(slot.imageId) ? slot.imageId : null;
      return {
        nodeId: isSafeId(slot.nodeId) ? slot.nodeId : `node_slot_${idx + 1}`,
        parentId: null,
        role: 'slot',
        assetId,
        version: Math.round(clampNumber(slot.version, 1, 1e6, 1)),
        builtinId: assetId && assetId === (slot.builtinId || slot.imageId) ? assetId : null,
        zoom: clampNumber(slot.zoom, 0.2, 4, 1),
        offsetY: clampNumber(slot.offsetY, 0, 1, 0.5),
        label: asText(slot.label),
      };
    }),
    fx: JSON.parse(JSON.stringify(flat.fx || {})),
  };
  aspect.layers = Array.isArray(flat.layers) ? normalizeLayers(flat.layers) : [];
  aspect.renderMode = flat.renderMode === 'legacy' ? 'legacy' : aspect.layers.length ? 'layers' : 'legacy';
  if (flat.design && typeof flat.design === 'object') {
    const design = normalizeDesign(flat.design);
    if (design) aspect.design = design;
  }
  for (const field of TEXT_FIELDS) aspect.text[field] = asText(flat[field]);

  const aspects = previous?.aspects ? JSON.parse(JSON.stringify(previous.aspects)) : {};
  aspects[aspectKey] = aspect;

  const avatar = {
    nodeId: isSafeId(flat.avatar?.nodeId) ? flat.avatar.nodeId : 'node_avatar',
    assetId: isSafeId(flat.avatar?.assetId) ? flat.avatar.assetId : null,
    version: flat.avatar?.assetId ? Math.round(clampNumber(flat.avatar.version, 1, 1e6, 1)) : null,
    style: flat.avatar?.style || 'sticker',
    scale: clampNumber(flat.avatar?.scale, 0.2, 3, 0.9),
    offsetX: clampNumber(flat.avatar?.offsetX, -2000, 2000, 0),
    offsetY: clampNumber(flat.avatar?.offsetY, -2000, 2000, 0),
    showTicks: flat.avatar?.showTicks !== false,
  };

  const collected = collectReferencedAssets(aspects, avatar, assetRegistry);
  const merged = new Map();
  for (const asset of previous?.assets || []) merged.set(`${asset.assetId}@${asset.version}`, asset);
  for (const asset of collected) merged.set(`${asset.assetId}@${asset.version}`, asset);

  const maskPool = new Map();
  for (const mask of previous?.masks || []) if (mask?.maskId) maskPool.set(mask.maskId, mask);
  for (const mask of flat.masks || []) if (mask?.maskId) maskPool.set(mask.maskId, mask);

  return normalizeEngine({
    format: ENGINE_FORMAT,
    formatVersion: ENGINE_FORMAT_VERSION,
    projectId,
    variantId,
    revision,
    name,
    presetKey: flat.presetKey || previous?.presetKey || null,
    seed: flat.seed,
    activeAspect: aspectKey,
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    assets: [...merged.values()],
    masks: [...maskPool.values()],
    avatar,
    aspects,
  });
}

function collectReferencedAssets(aspects, avatar, registry) {
  const out = [];
  const push = (assetId, version) => {
    if (!assetId) return;
    const record = registry?.get(`${assetId}@${version}`);
    if (record) out.push(record);
  };
  for (const aspect of Object.values(aspects)) {
    for (const slot of aspect.slots) push(slot.assetId, slot.version);
    for (const node of aspect.layers || []) {
      if (node.type === 'image') push(node.assetId, node.version);
    }
  }
  if (avatar.assetId) push(avatar.assetId, avatar.version);
  return out;
}

/**
 * 工程 JSON → 运行时扁平状态（renderer / app.js 使用）。
 * assetKinds 用于判断素材是内置图还是上传副本，从而生成运行时 imageId。
 */
export function flatFromEngine(engine, aspectKey, options = {}) {
  const { presetDefaults } = options;
  const key = engine.aspects?.[aspectKey] ? aspectKey : engine.activeAspect;
  const aspect = engine.aspects?.[key];
  if (!aspect) return null;
  const kindOf = (assetId, version) =>
    engine.assets?.find((a) => a.assetId === assetId && a.version === version)?.kind || 'builtin';

  const flat = presetDefaults ? JSON.parse(JSON.stringify(presetDefaults)) : {};
  flat.width = aspect.width;
  flat.height = aspect.height;
  flat.aspect = key;
  flat.layout = aspect.layout;
  flat.accent = aspect.accent;
  flat.titleTheme = aspect.titleTheme;
  flat.titlePos = aspect.titlePos;
  flat.showTopChrome = aspect.showTopChrome;
  for (const field of TEXT_FIELDS) flat[field] = aspect.text?.[field] ?? '';
  flat.showAiBadges = !!aspect.badges?.showAiBadges;
  flat.aiBadges = Array.isArray(aspect.badges?.aiBadges) ? [...aspect.badges.aiBadges] : [];
  flat.slots = aspect.slots.map((slot) => {
    const kind = kindOf(slot.assetId, slot.version);
    return {
      nodeId: slot.nodeId,
      assetId: slot.assetId,
      version: slot.version,
      builtinId: kind === 'builtin' ? slot.assetId : null,
      imageId: kind === 'builtin' ? slot.assetId : assetRuntimeKey(slot.assetId, slot.version),
      zoom: slot.zoom,
      offsetY: slot.offsetY,
      label: slot.label,
      kind,
      missing: false,
    };
  });
  flat.avatar = {
    nodeId: engine.avatar?.nodeId || 'node_avatar',
    assetId: engine.avatar?.assetId || null,
    version: engine.avatar?.version || null,
    style: engine.avatar?.style || 'sticker',
    scale: engine.avatar?.scale ?? 0.9,
    offsetX: engine.avatar?.offsetX ?? 0,
    offsetY: engine.avatar?.offsetY ?? 0,
    showTicks: engine.avatar?.showTicks !== false,
    missing: false,
  };
  flat.fx = JSON.parse(JSON.stringify(aspect.fx || flat.fx || {}));
  flat.layers = JSON.parse(JSON.stringify(aspect.layers || []));
  flat.masks = JSON.parse(JSON.stringify(engine.masks || []));
  flat.renderMode = aspect.renderMode || (flat.layers.length ? 'layers' : 'legacy');
  if (aspect.design) flat.design = JSON.parse(JSON.stringify(aspect.design));
  flat.seed = engine.seed;
  flat.presetKey = engine.presetKey;
  flat.projectId = engine.projectId;
  flat.variantId = engine.variantId;
  flat.variantName = engine.name;
  flat.revision = engine.revision;
  flat.aspectKey = key;
  flat.showSafeZone = false;
  return flat;
}

export function assetRuntimeKey(assetId, version) {
  return `asset:${assetId}@${version}`;
}
