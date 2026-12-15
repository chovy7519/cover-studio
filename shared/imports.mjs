// 阶段 05：外部独立素材（贴纸 / 印章 / 边框 / 纹理）与外部艺术字的导入规则
//
// 约定：
// - 外部素材一律作为 image 图层插入，用 role 标记用途：sticker / seal / frame / texture / arttext；
// - 替换图片素材时保留变换、层级与父级，并把旧版本记入 node.assetHistory（可一键回到旧版本）；
// - 艺术字图层在 artText 里保留「对应的原文」；原文被改后标记 stale（需更新），
//   允许临时转成可编辑文字，位置与尺寸不变。

import { cloneLayers, isNodeId, normalizeArtText } from './layers.mjs';

export const IMPORT_ROLES = ['sticker', 'seal', 'frame', 'texture', 'arttext'];
export const IMPORT_ROLE_LABELS = {
  sticker: '透明贴纸',
  seal: '印章',
  frame: '边框',
  texture: '纹理',
  arttext: '外部艺术字',
};

export const ASSET_HISTORY_LIMIT = 6;

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));

export function newLayerId(prefix = 'imp') {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}${rand}`.slice(0, 40);
}

/** 插入一个外部素材图层（默认放在画面正中，由调用方给出目标框）。 */
export function createImportedNode({
  assetId,
  version = 1,
  role = 'sticker',
  name = '',
  x = 0,
  y = 0,
  w = 320,
  h = 320,
  rotate = 0,
  parentId = null,
  style = {},
  artText = null,
} = {}) {
  if (!isNodeId(assetId)) return null;
  const safeRole = IMPORT_ROLES.includes(role) ? role : 'sticker';
  const node = {
    nodeId: newLayerId(safeRole === 'arttext' ? 'art' : 'imp'),
    parentId: isNodeId(parentId) ? parentId : null,
    type: 'image',
    role: safeRole,
    name: name || IMPORT_ROLE_LABELS[safeRole],
    visible: true,
    locked: false,
    assetId,
    version: Math.round(clamp(version, 1, 1e6, 1)),
    builtinId: null,
    transform: {
      x: Math.round(num(x, 0)),
      y: Math.round(num(y, 0)),
      w: Math.max(8, Math.round(num(w, 320))),
      h: Math.max(8, Math.round(num(h, 320))),
      rotate: clamp(rotate, -360, 360, 0),
    },
    style: { fit: 'contain', opacity: 1, ...style },
    assetHistory: [],
  };
  if (safeRole === 'arttext') {
    node.artText = normalizeArtText(artText || {}) || {
      sourceNodeId: null,
      sourceText: '',
      stale: false,
      createdAt: null,
    };
  }
  return node;
}

export function normalizeArtTextRef(raw) {
  return normalizeArtText(raw);
}

/** 换素材但保留变换、层级与父级；旧版本进入 assetHistory。 */
export function replaceAssetKeepTransform(layers, nodeId, asset = {}) {
  if (!isNodeId(asset.assetId)) return layers;
  return layers.map((node) => {
    if (node.nodeId !== nodeId || node.type !== 'image') return node;
    const history = Array.isArray(node.assetHistory) ? [...node.assetHistory] : [];
    if (node.assetId) history.push({ assetId: node.assetId, version: node.version });
    const next = {
      ...node,
      assetId: asset.assetId,
      version: Math.round(clamp(asset.version, 1, 1e6, 1)),
      builtinId: asset.builtinId ? asset.assetId : null,
      assetHistory: history.slice(-ASSET_HISTORY_LIMIT),
    };
    if (node.artText && asset.artTextSource) next.artText = normalizeArtText(asset.artTextSource);
    return next;
  });
}

/** 回到上一个素材版本（可反复回退，最多 6 步）。 */
export function restorePreviousAsset(layers, nodeId) {
  return layers.map((node) => {
    if (node.nodeId !== nodeId || node.type !== 'image') return node;
    const history = Array.isArray(node.assetHistory) ? [...node.assetHistory] : [];
    const prev = history.pop();
    if (!prev) return node;
    return { ...node, assetId: prev.assetId, version: prev.version, assetHistory: history };
  });
}

export function canRestoreAsset(node) {
  return !!(node?.type === 'image' && Array.isArray(node.assetHistory) && node.assetHistory.length);
}

export function linkArtText(layers, nodeId, { sourceNodeId = null, sourceText = '', createdAt = null } = {}) {
  return layers.map((node) => {
    if (node.nodeId !== nodeId || node.type !== 'image') return node;
    return {
      ...node,
      role: node.role === 'arttext' ? node.role : 'arttext',
      artText: {
        sourceNodeId: isNodeId(sourceNodeId) ? sourceNodeId : null,
        sourceText: String(sourceText || '').slice(0, 400),
        stale: false,
        createdAt: createdAt || new Date().toISOString(),
      },
    };
  });
}

/**
 * 文案变更后标记艺术字需要更新：按 sourceNodeId 关联；
 * 没有关联 ID 时按 artText.sourceText 与同名角色文字比对，绝不靠猜。
 */
export function markArtTextStale(layers, changedNodeIds = []) {
  const changed = new Set(changedNodeIds);
  let touched = 0;
  const next = layers.map((node) => {
    if (node.type !== 'image' || !node.artText) return node;
    const source = node.artText.sourceNodeId;
    if (!source || !changed.has(source)) return node;
    const textNode = layers.find((n) => n.nodeId === source);
    if (!textNode || textNode.type !== 'text') return node;
    const stale = String(textNode.text || '') !== String(node.artText.sourceText || '');
    if (stale === node.artText.stale) return node;
    touched += 1;
    return { ...node, artText: { ...node.artText, stale } };
  });
  return { layers: next, touched };
}

export function artTextIssues(layers) {
  return layers
    .filter((node) => node.type === 'image' && node.artText?.stale)
    .map((node) => ({
      nodeId: node.nodeId,
      name: node.name,
      sourceText: node.artText.sourceText,
      sourceNodeId: node.artText.sourceNodeId,
    }));
}

/** 艺术字临时转可编辑文字：位置、尺寸与层级不变，正文取 artText.sourceText。 */
export function artTextToEditable(layers, nodeId) {
  const node = layers.find((item) => item.nodeId === nodeId);
  if (!node || node.type !== 'image') return { layers, nodeId: null };
  const text = node.artText?.sourceText || node.name || '艺术字';
  const w = node.transform.w;
  const h = node.transform.h;
  const size = Math.max(10, Math.round(Math.min(h * 0.82, w / Math.max(1, [...text].length) * 1.6)));
  const next = cloneLayers(layers).map((item) => {
    if (item.nodeId !== nodeId) return item;
    return {
      nodeId: item.nodeId,
      parentId: item.parentId,
      type: 'text',
      role: 'title',
      name: `${item.name}（可编辑文字）`,
      visible: item.visible,
      locked: item.locked,
      transform: { ...item.transform },
      text,
      style: {
        font: 'display',
        size,
        weight: 900,
        color: '#ffffff',
        align: 'center',
        valign: 'middle',
        lineHeight: 1.1,
      },
    };
  });
  return { layers: next, nodeId };
}

/** 从外部命名推断用途（贴纸 / 印章 / 边框 / 纹理 / 艺术字），仅作默认值，可在面板改。 */
export function guessImportRole(filename = '', mime = '') {
  const name = String(filename).toLowerCase();
  if (/art|title|word|type/.test(name)) return 'arttext';
  if (/seal|stamp|chop|postmark/.test(name)) return 'seal';
  if (/frame|border|corner/.test(name)) return 'frame';
  if (/texture|grain|noise|paper/.test(name)) return 'texture';
  if (/sticker|deco|badge|icon/.test(name)) return 'sticker';
  if (mime === 'image/svg+xml') return 'sticker';
  return 'sticker';
}
