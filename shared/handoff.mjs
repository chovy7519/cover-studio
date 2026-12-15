// 阶段 05：交接包（可移动目录）与回稿格式的纯函数工具（浏览器与服务端共用）
//
// 交接包目录（handoffs/<handoffId>/）：
//   handoff.json   本文件描述的格式（格式版本、来源稿与修订号、画幅、图层、权限范围、素材清单）
//   FORMAT.md      给创作者与外部助手读的格式说明
//   assets/<assetId>/v<version>.<ext>   只含本稿实际引用的素材
//   masks/<maskId>.json                 本稿引用的主体蒙版
//   returns/<returnId>.json             外部回稿（服务端收到后落盘，用于追溯）
//
// 所有路径均为包内相对 POSIX 路径，不含本机绝对路径，整包可任意搬移。

import { isSafeId, isSafeRelPath } from './engine-format.mjs';
import { normalizeLayers, validateLayers } from './layers.mjs';
import { normalizeMask, MASK_FORMAT, MASK_FORMAT_VERSION } from './mask.mjs';

export const HANDOFF_FORMAT = 'cover-studio.handoff';
export const HANDOFF_FORMAT_VERSION = 1;
export const RETURN_FORMAT = 'cover-studio.handoff.return';
export const RETURN_FORMAT_VERSION = 1;

/** 允许外部修改的字段类别。 */
export const HANDOFF_FIELDS = ['text', 'font', 'style', 'transform', 'asset', 'mask', 'addNode', 'newLayout'];
export const HANDOFF_FIELD_LABELS = {
  text: '文案',
  font: '字体',
  style: '排印样式',
  transform: '位置与尺寸',
  asset: '替换素材',
  mask: '蒙版',
  addNode: '新增节点',
  newLayout: '另排一稿',
};

const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/gif': 'gif',
};

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));
const str = (value, max = 400) => (typeof value === 'string' ? value.slice(0, max) : '');

export function assetPackagePath(asset) {
  const ext = MIME_EXT[asset?.mime] || 'png';
  return `assets/${asset.assetId}/v${Math.round(num(asset.version, 1))}.${ext}`;
}

/** 简化签名：用于判断回稿是否基于同一份交接快照（不追求密码学强度）。 */
export function hashString(text) {
  let hash = 0x811c9dc5;
  const value = String(text ?? '');
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function normalizePermissions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fields = Array.isArray(src.fields)
    ? [...new Set(src.fields.filter((f) => HANDOFF_FIELDS.includes(f)))]
    : ['text'];
  const allowed = Array.isArray(src.allowedNodeIds)
    ? [...new Set(src.allowedNodeIds.filter((id) => isSafeId(id)))].slice(0, 200)
    : [];
  return {
    fields: fields.length ? fields : ['text'],
    allowedNodeIds: allowed,
    allowAllNodes: allowed.length === 0,
    allowNewNodes: src.allowNewNodes === true,
    allowNewLayout: src.allowNewLayout === true,
    note: str(src.note, 200),
  };
}

export function permissionsAllowNode(permissions, nodeId) {
  if (!permissions) return false;
  if (permissions.allowAllNodes) return true;
  return permissions.allowedNodeIds.includes(nodeId);
}

/** 由当前工程构建交接包（纯函数：不落盘，素材清单只记录相对路径）。 */
export function buildHandoffPackage({
  engine,
  aspectKey = null,
  permissions = null,
  packageId = null,
  createdAt = null,
  projectName = '',
} = {}) {
  const key = engine?.aspects?.[aspectKey] ? aspectKey : engine?.activeAspect;
  const aspect = engine?.aspects?.[key];
  if (!aspect) return null;
  const assets = [];
  const usedKeys = new Set();
  const pushAsset = (assetId, version) => {
    if (!assetId) return;
    const record = (engine.assets || []).find((a) => a.assetId === assetId && a.version === version);
    if (!record) return;
    const assetKey = `${record.assetId}@${record.version}`;
    if (usedKeys.has(assetKey)) return;
    usedKeys.add(assetKey);
    assets.push({
      assetId: record.assetId,
      version: record.version,
      path: assetPackagePath(record),
      mime: record.mime,
      width: record.width,
      height: record.height,
      builtin: record.kind === 'builtin',
      // 打包源：内置素材相对仓库根，上传素材相对项目目录；两者都由服务端复制进包内
      sourcePath: record.path,
    });
  };
  for (const node of aspect.layers || []) {
    if (node.type === 'image') pushAsset(node.assetId, node.version);
  }
  // 只有旧版整版渲染（没有图层树）时才需要三槽背景素材；图层稿只带真正用到的素材
  if (!(aspect.layers || []).length) {
    for (const slot of aspect.slots || []) pushAsset(slot.assetId, slot.version);
  }
  if (engine.avatar?.assetId) pushAsset(engine.avatar.assetId, engine.avatar.version);

  const masks = [];
  const usedMasks = new Set();
  for (const node of aspect.layers || []) {
    if (!node.maskId || usedMasks.has(node.maskId)) continue;
    const mask = (engine.masks || []).find((m) => m.maskId === node.maskId);
    if (!mask) continue;
    usedMasks.add(node.maskId);
    masks.push(mask);
  }

  const layers = JSON.parse(JSON.stringify(aspect.layers || []));
  const layerSummary = layers.map((node) => ({
    nodeId: node.nodeId,
    parentId: node.parentId || null,
    type: node.type,
    role: node.role,
    name: node.name,
    locked: node.locked === true,
    visible: node.visible !== false,
    text: node.type === 'text' ? node.text || '' : undefined,
    font: node.type === 'text' ? node.style?.font || 'display' : undefined,
    size: node.type === 'text' ? node.style?.size ?? null : undefined,
    assetId: node.type === 'image' ? node.assetId || null : undefined,
    version: node.type === 'image' ? node.version ?? null : undefined,
    maskId: node.maskId || undefined,
  }));
  const groups = layers
    .filter((node) => node.type === 'group')
    .map((node) => ({ nodeId: node.nodeId, name: node.name, parentId: node.parentId || null, locked: node.locked === true }));
  const lockedNodeIds = layers.filter((node) => node.locked).map((node) => node.nodeId);

  const handoff = {
    format: HANDOFF_FORMAT,
    formatVersion: HANDOFF_FORMAT_VERSION,
    packageId: isSafeId(packageId) ? packageId : `hdo_${hashString(`${engine.variantId}:${engine.revision}:${key}`)}`,
    createdAt: createdAt || new Date().toISOString(),
    source: {
      projectId: engine.projectId || null,
      projectName: str(projectName, 80),
      variantId: engine.variantId || null,
      variantName: str(engine.name, 80),
      revision: Math.round(num(engine.revision, 1)),
      aspectKey: key,
      width: aspect.width,
      height: aspect.height,
      seed: engine.seed ?? null,
      presetKey: engine.presetKey || null,
    },
    permissions: normalizePermissions(permissions),
    aspect: { key, width: aspect.width, height: aspect.height },
    checksum: hashString(JSON.stringify(layers)),
    structure: { order: layers.map((node) => node.nodeId), groups, lockedNodeIds },
    layers,
    layerSummary,
    assets,
    masks,
    avatar: engine.avatar?.assetId
      ? { assetId: engine.avatar.assetId, version: engine.avatar.version, style: engine.avatar.style }
      : null,
  };
  return { handoff, assets, masks };
}

/** 校验交接包（回稿导入与「打开交接目录」都会先跑一遍）。 */
export function validateHandoffPackage(handoff) {
  const errors = [];
  if (!handoff || typeof handoff !== 'object') return ['交接包不是对象'];
  if (handoff.format !== HANDOFF_FORMAT) errors.push(`format 必须是 ${HANDOFF_FORMAT}`);
  if (Number(handoff.formatVersion) !== HANDOFF_FORMAT_VERSION) {
    errors.push(
      `不支持的交接格式版本 ${handoff.formatVersion ?? '缺失'}（当前支持 ${HANDOFF_FORMAT_VERSION}），请用更新版的工坊或按格式说明降级`
    );
  }
  if (!isSafeId(handoff.packageId)) errors.push('packageId 缺失或格式不合法');
  const source = handoff.source;
  if (!source || typeof source !== 'object') errors.push('缺少 source（来源稿与修订号）');
  else {
    if (!isSafeId(source.variantId)) errors.push('source.variantId 缺失或格式不合法');
    if (!Number.isFinite(Number(source.revision))) errors.push('source.revision 缺失');
    if (!handoff.aspect?.key) errors.push('缺少画幅（aspect.key）');
  }
  const assetIndex = new Map();
  for (const asset of handoff.assets || []) {
    if (!isSafeId(asset?.assetId)) {
      errors.push('素材清单里存在非法 assetId');
      continue;
    }
    if (!isSafeRelPath(asset.path)) errors.push(`素材 ${asset.assetId} 的路径必须是包内相对路径（收到 ${asset.path}）`);
    else if (!asset.path.startsWith('assets/')) errors.push(`素材 ${asset.assetId} 必须位于 assets/ 下`);
    assetIndex.set(`${asset.assetId}@${asset.version}`, asset);
  }
  const masks = new Map();
  for (const mask of handoff.masks || []) {
    const normalized = normalizeMask(mask);
    if (!normalized) {
      errors.push(`蒙版 ${mask?.maskId || '未知'} 无法解析`);
      continue;
    }
    masks.set(normalized.maskId, normalized);
  }
  const layers = Array.isArray(handoff.layers) ? handoff.layers : [];
  if (!layers.length) errors.push('交接包里没有图层');
  if (layers.length) {
    const normalized = normalizeLayers(layers);
    for (const message of validateLayers(normalized, assetIndex, masks)) errors.push(message);
    for (const node of normalized) {
      if (node.type === 'image' && node.maskId && !masks.has(node.maskId)) {
        errors.push(`图层 ${node.nodeId} 引用的蒙版 ${node.maskId} 不在交接包中`);
      }
    }
    const ids = new Set(layers.map((node) => node.nodeId));
    for (const summary of handoff.structure?.groups || []) {
      if (!ids.has(summary.nodeId)) errors.push(`structure.groups 里的 ${summary.nodeId} 不在图层中`);
    }
  }
  return errors;
}

/* ── 回稿 ─────────────────────────────────────────────── */

/**
 * 由一份工程生成「模拟回稿」：给样例、人工往返与测试使用。
 * changes 形如 { [nodeId]: { text?: string, transform?: {...}, asset?: {assetId,version} } }
 */
export function buildHandoffReturn({
  handoff,
  changes = {},
  newNodes = [],
  layout = null,
  assets = [],
  note = '',
  author = '外部助手（模拟）',
  createdAt = null,
} = {}) {
  const list = Array.isArray(changes)
    ? changes
        .filter((item) => item && item.fields && typeof item.fields === 'object')
        .map((item) => ({ nodeId: item.nodeId, fields: JSON.parse(JSON.stringify(item.fields)) }))
    : Object.entries(changes)
        .filter(([, fields]) => fields && typeof fields === 'object')
        .map(([nodeId, fields]) => ({ nodeId, fields: JSON.parse(JSON.stringify(fields)) }));
  return {
    format: RETURN_FORMAT,
    formatVersion: RETURN_FORMAT_VERSION,
    handoffId: handoff?.packageId || null,
    baseRevision: Math.round(num(handoff?.source?.revision, 0)),
    baseChecksum: handoff?.checksum || null,
    source: handoff?.source ? { ...handoff.source } : null,
    createdAt: createdAt || new Date().toISOString(),
    author: str(author, 60),
    note: str(note, 300),
    changes: list,
    nodes: Array.isArray(newNodes) ? JSON.parse(JSON.stringify(newNodes)) : [],
    layout: layout ? JSON.parse(JSON.stringify(layout)) : null,
    assets: Array.isArray(assets) ? assets.map((asset) => ({ ...asset })) : [],
  };
}

/** 回稿规范化：保留未知字段给差异检查用错误说明，但统一结构。 */
export function normalizeReturn(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const changes = [];
  for (const item of Array.isArray(raw.changes) ? raw.changes.slice(0, 200) : []) {
    if (!item || !isSafeId(item.nodeId)) continue;
    const fields = item.fields && typeof item.fields === 'object' ? item.fields : {};
    if (!Object.keys(fields).length) continue;
    changes.push({ nodeId: item.nodeId, fields: JSON.parse(JSON.stringify(fields)) });
  }
  return {
    format: str(raw.format, 60),
    formatVersion: Number(raw.formatVersion),
    handoffId: isSafeId(raw.handoffId) ? raw.handoffId : null,
    baseRevision: Math.round(clamp(raw.baseRevision, 0, 1e9, 0)),
    baseChecksum: str(raw.baseChecksum, 40) || null,
    source: raw.source && typeof raw.source === 'object' ? JSON.parse(JSON.stringify(raw.source)) : null,
    createdAt: str(raw.createdAt) || null,
    author: str(raw.author, 60),
    note: str(raw.note, 300),
    changes,
    nodes: Array.isArray(raw.nodes) ? raw.nodes.slice(0, 60) : [],
    layout: raw.layout && typeof raw.layout === 'object' ? raw.layout : null,
    assets: Array.isArray(raw.assets) ? raw.assets.slice(0, 32) : [],
    masks: Array.isArray(raw.masks) ? raw.masks.slice(0, 24) : [],
  };
}

/** 回稿基础校验：格式版本、交接 ID、素材路径。 */
export function validateReturn(rawReturn, handoff = null) {
  const errors = [];
  const returned = normalizeReturn(rawReturn);
  if (!returned) return { errors: ['回稿不是对象'], returned: null };
  if (returned.format !== RETURN_FORMAT) {
    errors.push(`回稿 format 必须是 ${RETURN_FORMAT}（收到 ${returned.format || '缺失'}）`);
  }
  if (returned.formatVersion !== RETURN_FORMAT_VERSION) {
    errors.push(
      `不支持的回稿格式版本 ${Number.isFinite(returned.formatVersion) ? returned.formatVersion : '缺失'}（当前支持 ${RETURN_FORMAT_VERSION}）`
    );
  }
  if (handoff) {
    if (returned.handoffId && returned.handoffId !== handoff.packageId) {
      errors.push(`回稿基于交接包 ${returned.handoffId}，与本次选中的 ${handoff.packageId} 不一致`);
    }
    if (Number.isFinite(returned.baseRevision) && returned.baseRevision > Number(handoff.source?.revision || 0)) {
      errors.push(`回稿声明的基础修订 R${returned.baseRevision} 比交接时的 R${handoff.source?.revision} 还新`);
    }
  }
  for (const asset of returned.assets) {
    if (!isSafeId(asset?.assetId)) {
      errors.push('回稿素材缺少合法 assetId');
      continue;
    }
    if (!isSafeRelPath(asset.path)) {
      errors.push(`回稿素材 ${asset.assetId} 使用了不是包内相对路径的位置 ${asset.path ?? '（缺失）'}`);
    }
  }
  for (const node of returned.nodes) {
    if (!isSafeId(node?.nodeId)) errors.push('回稿新增节点缺少合法 nodeId');
  }
  return { errors, returned };
}
