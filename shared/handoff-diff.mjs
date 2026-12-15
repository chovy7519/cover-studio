// 阶段 05：交接快照 / 本地当前稿 / 外部回稿 三方比对与采纳（纯函数）
//
// 采纳规则（与开发计划 05.4 对齐）：
// - 修改权限以「本地保存的交接记录」+「当前锁定状态」为准；
// - 只采纳授权范围内且未锁定的改动；
// - 父组变换会带动锁定子项时整项跳过并说明；
// - 双方改同一项时并排列出两个版本，未选择（默认本地）时本地稿不变；
// - 整套新排版不写进当前稿，作为独立候选稿交给 04/02 的流程。

import { isLocked, lockedDescendants, normalizeLayers } from './layers.mjs';
import { normalizeMask } from './mask.mjs';
import { normalizeReturn, validateReturn } from './handoff.mjs';

export const DIFF_STATUS_LABELS = {
  applicable: '可采纳',
  conflict: '冲突 · 两份改动',
  locked: '跳过 · 已锁定',
  'out-of-scope': '跳过 · 超出授权范围',
  'missing-local': '跳过 · 本地已无该图层',
  'missing-asset': '跳过 · 缺少素材文件',
  'indirect-lock': '跳过 · 会带动锁定项',
  'new-node': '新增图层',
  'new-layout': '整套新排版候选',
  unchanged: '与本地一致',
  info: '提醒',
};

const j = (value) => JSON.stringify(value ?? null);

function fieldsOfChange(fields) {
  const out = [];
  if ('text' in fields) out.push('text');
  if ('transform' in fields) out.push('transform');
  if ('style' in fields) {
    out.push('style');
    if (fields.style && typeof fields.style === 'object' && 'font' in fields.style) out.push('font');
  }
  if ('asset' in fields) out.push('asset');
  if ('maskId' in fields || 'mask' in fields) out.push('mask');
  const known = new Set(['text', 'transform', 'style', 'asset', 'maskId', 'mask']);
  for (const key of Object.keys(fields)) if (!known.has(key)) out.push(`?${key}`);
  return out;
}

function fieldAllowed(permissions, field) {
  if (!permissions) return false;
  const fields = permissions.fields || [];
  if (fields.includes(field)) return true;
  if (field === 'font') return fields.includes('style');
  return false;
}

function scopeAllows(permissions, nodeId, fields) {
  if (!permissions) return { ok: false, reason: '交接记录缺少授权范围' };
  const allowedNode = permissions.allowAllNodes || (permissions.allowedNodeIds || []).includes(nodeId);
  if (!allowedNode) return { ok: false, reason: `图层 ${nodeId} 不在交接记录的授权清单内` };
  for (const field of fields) {
    if (field.startsWith('?')) return { ok: false, reason: `回稿修改了未约定的字段 ${field.slice(1)}` };
    if (!fieldAllowed(permissions, field)) {
      return { ok: false, reason: `回稿修改了未授权的「${labelOfField(field)}」` };
    }
  }
  return { ok: true, reason: '' };
}

function labelOfField(field) {
  return (
    {
      text: '文案',
      transform: '位置与尺寸',
      style: '排印样式',
      font: '字体',
      asset: '替换素材',
      mask: '蒙版',
    }[field] || field
  );
}

function fieldValueOf(node, field) {
  if (!node) return null;
  if (field === 'text') return node.text ?? '';
  if (field === 'transform') return j(node.transform);
  if (field === 'style') return j(node.style);
  if (field === 'font') return node.style?.font ?? 'display';
  if (field === 'asset') return node.assetId ? `${node.assetId}@${node.version}` : null;
  if (field === 'mask') return node.maskId ?? null;
  return null;
}

function returnedValueOf(node, change, field) {
  const fields = change?.fields || {};
  if (field === 'text') return fields.text ?? null;
  if (field === 'transform') return fields.transform ?? null;
  if (field === 'style') return fields.style ?? null;
  if (field === 'font') return fields.style?.font ?? null;
  if (field === 'asset') return fields.asset ? `${fields.asset.assetId}@${fields.asset.version}` : null;
  if (field === 'mask') return fields.maskId ?? (fields.mask ? fields.mask.maskId : null);
  return null;
}

function localChanged(baseNode, localNode, field) {
  return fieldValueOf(baseNode, field) !== fieldValueOf(localNode, field);
}

/**
 * 三方比对。
 * @param {object} options
 * @param {object} options.handoff  本地保存的交接包（handoff.json）
 * @param {object} options.local    { layers, masks, revision }
 * @param {object} options.returned 回稿 JSON
 */
export function diffHandoff({ handoff, local, returned } = {}) {
  const { errors, returned: ret } = validateReturn(returned, handoff);
  if (!handoff) errors.unshift('缺少可对照的交接记录');
  if (!local || !Array.isArray(local.layers)) errors.unshift('当前稿没有可对照的图层');
  if (errors.length) return { ok: false, errors, items: [], summary: { total: 0, applicable: 0, conflicts: 0, skipped: 0 } };

  const baseLayers = normalizeLayers(handoff.layers || []);
  const localLayers = normalizeLayers(local.layers || []);
  const baseMap = new Map(baseLayers.map((node) => [node.nodeId, node]));
  const localMap = new Map(localLayers.map((node) => [node.nodeId, node]));
  const permissions = handoff.permissions || { fields: [], allowedNodeIds: [], allowAllNodes: false };
  const items = [];

  if (Number(local.revision || 0) > Number(handoff.source?.revision || 0)) {
    items.push({
      key: 'info:revision-drift',
      kind: 'info',
      status: 'info',
      label: '本地已继续编辑',
      detail: `交接时为 R${handoff.source?.revision}，本地当前 R${local.revision}；改动按字段逐一比对，双方都改过的项会单列为冲突。`,
    });
  }

  const assetKeys = new Set((handoff.assets || []).map((asset) => `${asset.assetId}@${asset.version}`));
  for (const asset of ret.assets) assetKeys.add(`${asset.assetId}@${asset.version}`);

  for (const change of ret.changes) {
    const nodeId = change.nodeId;
    const baseNode = baseMap.get(nodeId);
    const localNode = localMap.get(nodeId);
    const fields = fieldsOfChange(change.fields || {});
    const item = {
      key: `change:${nodeId}`,
      kind: 'change',
      nodeId,
      nodeType: baseNode?.type || localNode?.type || 'unknown',
      nodeName: baseNode?.name || localNode?.name || nodeId,
      fields,
      fieldLabels: fields.map((field) => (field.startsWith('?') ? field.slice(1) : labelOfField(field))),
      returned: JSON.parse(JSON.stringify(change.fields || {})),
      base: null,
      local: null,
      versions: [],
    };
    if (!baseNode && !localNode) {
      item.status = 'out-of-scope';
      item.reason = `图层 ${nodeId} 不在交接快照中，也没有在本地找到同名图层`;
      items.push(item);
      continue;
    }
    if (!localNode) {
      item.status = 'missing-local';
      item.reason = `图层「${item.nodeName}」在本地已被删除，无法采纳`;
      items.push(item);
      continue;
    }
    item.base = pickValues(baseNode, fields);
    item.local = pickValues(localNode, fields);

    const scope = scopeAllows(permissions, nodeId, fields);
    if (!scope.ok) {
      item.status = 'out-of-scope';
      item.reason = scope.reason;
      items.push(item);
      continue;
    }
    if (localNode.type !== (baseNode?.type || localNode.type) && baseNode) {
      item.status = 'out-of-scope';
      item.reason = `图层「${item.nodeName}」的类型在本地已变更（${baseNode.type} → ${localNode.type}）`;
      items.push(item);
      continue;
    }
    if (localNode.locked || isLocked(localLayers, nodeId)) {
      item.status = 'locked';
      item.reason = `「${item.nodeName}」已锁定，回稿改动不写入`;
      items.push(item);
      continue;
    }
    const lockedInside = lockedDescendants(localLayers, nodeId);
    if (lockedInside.length) {
      item.status = 'indirect-lock';
      item.reason = `「${item.nodeName}」会带动锁定子项（${lockedInside.join('、')}），整项保持原位`;
      items.push(item);
      continue;
    }
    // 素材引用必须能在交接包或回稿自带素材中找到
    if (fields.includes('asset')) {
      const nextAsset = returnedValueOf(localNode, change, 'asset');
      if (!nextAsset) {
        item.status = 'missing-asset';
        item.reason = '回稿没有说明替换后的素材 ID 与版本';
        items.push(item);
        continue;
      }
      if (!assetKeys.has(nextAsset)) {
        item.status = 'missing-asset';
        item.reason = `回稿引用的素材 ${nextAsset} 既不在交接包内，也没有随回稿提交文件`;
        items.push(item);
        continue;
      }
    }
    if (fields.includes('mask')) {
      const maskId = returnedValueOf(localNode, change, 'mask');
      const maskPool = [...(handoff.masks || []), ...(ret.layout?.masks || []), ...(ret.masks || [])];
      if (maskId && !maskPool.some((mask) => mask?.maskId === maskId)) {
        item.status = 'missing-asset';
        item.reason = `回稿引用的蒙版 ${maskId} 不在交接包或回稿中`;
        items.push(item);
        continue;
      }
    }

    // 逐字段比对：本地也改过且结果不同 → 冲突
    const conflicts = [];
    let sameAsLocal = true;
    for (const field of fields) {
      if (field.startsWith('?')) continue;
      const next = returnedValueOf(localNode, change, field);
      if (next === null) continue;
      const nextJson = j(next);
      if (nextJson !== j(fieldValueOf(localNode, field))) sameAsLocal = false;
      if (localChanged(baseNode, localNode, field) && nextJson !== j(fieldValueOf(localNode, field))) {
        conflicts.push({
          field,
          label: labelOfField(field),
          base: fieldValueOf(baseNode, field),
          local: fieldValueOf(localNode, field),
          returned: nextJson,
        });
      }
    }
    if (sameAsLocal) {
      item.status = 'unchanged';
      item.reason = '回稿结果与本地当前值一致，无需重复写入';
    } else if (conflicts.length) {
      item.status = 'conflict';
      item.reason = `本地与回稿都改过「${conflicts.map((c) => c.label).join('、')}」，需要选择保留哪一份`;
    } else {
      item.status = 'applicable';
    }
    item.conflicts = conflicts;
    item.versions = [
      { key: 'base', label: '交接时', values: item.base },
      { key: 'local', label: '本地当前', values: item.local },
      { key: 'returned', label: '回稿', values: pickReturned(change, fields) },
    ];
    items.push(item);
  }

  for (const node of ret.nodes) {
    const item = {
      key: `node:${node.nodeId}`,
      kind: 'node',
      nodeId: node.nodeId,
      nodeType: node.type,
      nodeName: node.name || node.nodeId,
      fields: ['addNode'],
      fieldLabels: ['新增图层'],
      returned: { node },
      versions: [],
    };
    if (!permissions.allowNewNodes) {
      item.status = 'out-of-scope';
      item.reason = '交接记录未授权新增图层';
    } else if (node.parentId && !localMap.has(node.parentId) && !ret.nodes.some((n) => n.nodeId === node.parentId)) {
      item.status = 'out-of-scope';
      item.reason = `新增图层的父级 ${node.parentId} 不存在`;
    } else {
      item.status = 'new-node';
      item.reason = '回稿新增的独立图层，可单独采纳';
    }
    items.push(item);
  }

  if (ret.layout) {
    const layoutLayers = normalizeLayers(ret.layout.layers || []);
    const item = {
      key: 'layout:new',
      kind: 'layout',
      nodeId: null,
      nodeType: 'layout',
      nodeName: ret.layout.name || '另排一稿',
      fields: ['newLayout'],
      fieldLabels: ['整套新排版'],
      returned: { layerCount: layoutLayers.length, name: ret.layout.name || '' },
      versions: [],
    };
    if (!layoutLayers.length) {
      item.status = 'missing-asset';
      item.reason = '回稿的新排版没有图层内容';
    } else if (!permissions.allowNewLayout) {
      item.status = 'out-of-scope';
      item.reason = '交接记录未授权另排新稿';
    } else {
      item.status = 'new-layout';
      item.reason = `作为独立候选稿导入（${layoutLayers.length} 个图层），不改动当前稿`;
    }
    items.push(item);
  }

  const summary = {
    total: items.length,
    applicable: items.filter((item) => item.status === 'applicable' || item.status === 'new-node').length,
    conflicts: items.filter((item) => item.status === 'conflict').length,
    skipped: items.filter((item) => ['locked', 'out-of-scope', 'missing-local', 'missing-asset', 'indirect-lock'].includes(item.status))
      .length,
    unchanged: items.filter((item) => item.status === 'unchanged').length,
    candidates: items.filter((item) => item.status === 'new-layout').length,
  };
  return {
    ok: true,
    errors: [],
    items,
    summary,
    handoffId: handoff.packageId,
    handoffRevision: handoff.source?.revision ?? null,
    localRevision: local.revision ?? null,
    returnRevision: ret.baseRevision ?? null,
    drift: Number(local.revision || 0) !== Number(handoff.source?.revision || 0),
  };
}

function pickValues(node, fields) {
  const out = {};
  for (const field of fields) {
    if (field.startsWith('?')) continue;
    out[field] = fieldValueOf(node, field);
  }
  return out;
}

function pickReturned(change, fields) {
  const out = {};
  for (const field of fields) {
    if (field.startsWith('?')) continue;
    const value = returnedValueOf(null, change, field);
    out[field] = value === null ? undefined : value;
  }
  return out;
}

/**
 * 采纳：按 decisions（key → 'returned' | 'local'）生成新的图层与蒙版。
 * 默认：可采纳项取回稿、冲突项取本地（本地稿不变），跳过项忽略。
 */
export function applyHandoffDecisions({ handoff, local, returned, diff = null, decisions = {}, assetIndex = null } = {}) {
  const result = diff || diffHandoff({ handoff, local, returned });
  if (!result.ok) return { ok: false, errors: result.errors, layers: local?.layers || [], masks: local?.masks || [] };
  const ret = normalizeReturn(returned);
  const layers = JSON.parse(JSON.stringify(local?.layers || []));
  const masks = JSON.parse(JSON.stringify(local?.masks || []));
  const byId = new Map(layers.map((node, index) => [node.nodeId, index]));
  const returnedChanges = new Map(ret.changes.map((change) => [change.nodeId, change]));
  const applied = [];
  const skipped = [];

  for (const item of result.items) {
    if (item.kind === 'info') continue;
    const decision = decisions[item.key] || (item.status === 'conflict' ? 'local' : 'returned');
    if (item.status !== 'applicable' && item.status !== 'conflict' && item.status !== 'new-node') {
      skipped.push({ key: item.key, status: item.status, reason: item.reason || DIFF_STATUS_LABELS[item.status] });
      continue;
    }
    if (decision === 'local') {
      skipped.push({ key: item.key, status: 'local-kept', reason: '按选择保留本地版本' });
      continue;
    }
    if (item.kind === 'node') {
      const node = ret.nodes.find((n) => n.nodeId === item.nodeId);
      if (!node) {
        skipped.push({ key: item.key, status: 'missing-local', reason: '回稿节点已丢失' });
        continue;
      }
      layers.push(JSON.parse(JSON.stringify(node)));
      applied.push({ key: item.key, nodeId: item.nodeId, fields: ['addNode'] });
      continue;
    }
    const index = byId.get(item.nodeId);
    if (index === undefined) {
      skipped.push({ key: item.key, status: 'missing-local', reason: '本地已无该图层' });
      continue;
    }
    const node = layers[index];
    if (node.locked || isLocked(layers, node.nodeId)) {
      skipped.push({ key: item.key, status: 'locked', reason: '图层已锁定' });
      continue;
    }
    const change = returnedChanges.get(item.nodeId);
    const fields = change?.fields || {};
    const appliedFields = [];
    if (typeof fields.text === 'string') {
      node.text = fields.text;
      appliedFields.push('text');
    }
    if (fields.transform && typeof fields.transform === 'object') {
      node.transform = { ...node.transform, ...clone(fields.transform) };
      appliedFields.push('transform');
    }
    if (fields.style && typeof fields.style === 'object') {
      node.style = { ...node.style, ...clone(fields.style) };
      appliedFields.push('style');
    }
    if (fields.asset && fields.asset.assetId) {
      const key = `${fields.asset.assetId}@${fields.asset.version ?? 1}`;
      const record = assetIndex?.get?.(key) || null;
      const history = Array.isArray(node.assetHistory) ? node.assetHistory.slice(-5) : [];
      if (node.assetId) history.push({ assetId: node.assetId, version: node.version });
      node.assetHistory = history;
      node.assetId = fields.asset.assetId;
      node.version = Number(fields.asset.version ?? 1);
      node.builtinId = record?.kind === 'builtin' ? fields.asset.assetId : null;
      appliedFields.push('asset');
    }
    if (fields.maskId !== undefined || fields.mask) {
      const mask = fields.mask ? normalizeMask(fields.mask) : null;
      const maskId = mask?.maskId || fields.maskId || null;
      if (mask && !masks.some((m) => m.maskId === mask.maskId)) masks.push(mask);
      node.maskId = maskId;
      appliedFields.push('mask');
    }
    applied.push({ key: item.key, nodeId: item.nodeId, fields: appliedFields });
  }

  const layoutItem = result.items.find((item) => item.kind === 'layout');
  const layoutDecision = decisions[layoutItem?.key] || 'returned';
  const newLayout =
    layoutItem && layoutItem.status === 'new-layout' && layoutDecision === 'returned'
      ? {
          name: layoutItem.nodeName,
          layers: normalizeLayers(ret.layout?.layers || []),
          masks: Array.isArray(ret.layout?.masks) ? ret.layout.masks.map(normalizeMask).filter(Boolean) : [],
          aspect: ret.layout?.aspect || null,
          assets: ret.assets || [],
        }
      : null;

  return {
    ok: true,
    errors: [],
    layers: normalizeLayers(layers),
    masks,
    applied,
    skipped,
    newLayout,
    summary: result.summary,
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
