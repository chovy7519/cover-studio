// 浏览器端工程装配：预设副本 → 工程 JSON，工程素材 → Canvas 资源
import { AI_BADGE_CATALOG, BUILTIN_IMAGES, PRESETS } from './presets.js';
import {
  assetRuntimeKey,
  engineFromFlatState,
  flatFromEngine,
  normalizeEngine,
} from '../shared/engine-format.mjs';

const registry = new Map();
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', gif: 'image/gif' };

export function registerAsset(record) {
  if (!record?.assetId) return;
  registry.set(`${record.assetId}@${record.version}`, record);
}

export function registerAssets(list) {
  (list || []).forEach(registerAsset);
}

export function getAsset(assetId, version) {
  return registry.get(`${assetId}@${version}`) || null;
}

export function assetRegistry() {
  return registry;
}

export function registerBuiltinAssets(images = {}) {
  for (const item of BUILTIN_IMAGES) {
    const relPath = item.url.replace(/^\.\//, '');
    const img = images[item.id];
    registerAsset({
      assetId: item.id,
      kind: 'builtin',
      version: 1,
      path: relPath,
      mime: MIME_BY_EXT[relPath.split('.').pop()] || 'image/png',
      width: img?.naturalWidth || 0,
      height: img?.naturalHeight || 0,
      filename: relPath.split('/').pop(),
      createdAt: null,
    });
  }
  for (const item of AI_BADGE_CATALOG) {
    const relPath = item.url.replace(/^\.\//, '');
    registerAsset({
      assetId: `logo_${item.id}`,
      kind: 'builtin',
      version: 1,
      path: relPath,
      mime: MIME_BY_EXT[relPath.split('.').pop()] || 'image/png',
      width: 0,
      height: 0,
      filename: relPath.split('/').pop(),
      createdAt: null,
    });
  }
}

export function builtinCatalog() {
  return [
    ...BUILTIN_IMAGES.map((item) => ({ assetId: item.id, version: 1, builtinId: true, label: item.label, group: '实机截图' })),
    ...AI_BADGE_CATALOG.map((item) => ({ assetId: `logo_${item.id}`, version: 1, builtinId: true, label: `Logo · ${item.label}`, group: '品牌标志' })),
  ];
}

export function uploadedCatalog() {
  return [...registry.values()]
    .filter((asset) => asset.kind !== 'builtin')
    .map((asset) => ({
      assetId: asset.assetId,
      version: asset.version,
      builtinId: null,
      label: `本稿上传 · ${asset.filename || asset.assetId}`,
      group: asset.kind === 'avatar' ? '头像' : '本稿上传',
    }));
}

export function presetDefaults(presetKey) {
  const preset = PRESETS[presetKey] || PRESETS[Object.keys(PRESETS)[0]];
  return JSON.parse(JSON.stringify(preset));
}

export function presetLabel(presetKey) {
  return PRESETS[presetKey]?.name || presetKey;
}

/** 以预设副本为起点创建工程，项目品牌字段覆盖预设文案（留空即为空白品牌）。 */
export function engineFromPreset(presetKey, options = {}) {
  const { projectId, variantId, name, revision = 1, brand, personal } = options;
  const flat = presetDefaults(presetKey);
  flat.presetKey = PRESETS[presetKey] ? presetKey : 'myriadArctic';
  if (brand) {
    flat.topLeftTitle = brand.name ?? '';
    flat.topLeftBadge = brand.badge ?? '';
    flat.topRightKicker = brand.kicker ?? '';
    flat.topRightTitle = brand.volume ?? flat.topRightTitle;
    flat.scanTag = brand.scanTag ?? '';
    flat.watermark = brand.watermark ?? '';
  }
  if (personal) {
    if (personal.author) flat.author = personal.author;
    if (personal.authorRole) flat.authorRole = personal.authorRole;
  }
  return engineFromFlatState(flat, {
    projectId,
    variantId,
    name,
    revision,
    assetRegistry: registry,
  });
}

export function buildEngine(flat, options = {}) {
  const { projectId, variantId, name, revision = 1, previous } = options;
  return engineFromFlatState(flat, {
    projectId,
    variantId,
    name,
    revision,
    previous,
    assetRegistry: registry,
  });
}

export function flatForEngine(engine, aspectKey) {
  const normalized = normalizeEngine(engine) || engine;
  const flat = flatFromEngine(normalized, aspectKey || normalized.activeAspect, {
    presetDefaults: presetDefaults(normalized.presetKey),
  });
  return flat;
}

export function assetUrl(projectId, asset) {
  if (!asset) return '';
  if (asset.kind === 'builtin') return `./${asset.path}`;
  return `/media/${projectId}/${asset.path}?v=${asset.version}`;
}

/**
 * 把工程引用的上传素材/头像载入 Canvas 资源表，返回缺失素材的运行时键集合。
 */
export async function loadEngineAssets(engine, { resources, loadImage, defaultAvatar }) {
  const missing = new Set();
  for (const asset of engine.assets || []) {
    if (asset.kind === 'builtin') continue;
    const key = assetRuntimeKey(asset.assetId, asset.version);
    if (resources.images[key]?.naturalWidth) continue;
    const img = await loadImage(assetUrl(engine.projectId, asset));
    if (img) resources.images[key] = img;
    else missing.add(key);
  }
  resources.avatar = defaultAvatar || null;
  if (engine.avatar?.assetId) {
    const key = assetRuntimeKey(engine.avatar.assetId, engine.avatar.version);
    const img = resources.images[key];
    if (img) resources.avatar = img;
    else {
      missing.add(key);
      resources.avatar = null;
    }
  }
  return missing;
}

export function markMissing(flat, missing) {
  if (!flat) return flat;
  for (const slot of flat.slots || []) {
    slot.missing = slot.kind !== 'builtin' && missing.has(assetRuntimeKey(slot.assetId, slot.version));
  }
  if (flat.avatar?.assetId) {
    flat.avatar.missing = missing.has(assetRuntimeKey(flat.avatar.assetId, flat.avatar.version));
  } else {
    flat.avatar.missing = false;
  }
  return flat;
}

export function thumbnailDataUrl(canvas, targetWidth = 360) {
  const width = Math.min(targetWidth, canvas.width);
  const scale = width / canvas.width;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = Math.max(1, Math.round(canvas.height * scale));
  out.getContext('2d').drawImage(canvas, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.72);
}
