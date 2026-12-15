// 作品集持久化仓储：项目 / 发布记录 / 稿件 / 素材版本 / 修订快照
// 仅使用 Node 内置模块，所有读写限定在作品集数据目录内。

import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeEngine, validateEngine, isSafeId, newId } from '../shared/engine-format.mjs';
import {
  RETURN_FORMAT,
  buildHandoffPackage,
  normalizePermissions,
  normalizeReturn,
  validateHandoffPackage,
  validateReturn,
} from '../shared/handoff.mjs';

const REVISION_KEEP = 20;
const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/gif': '.gif',
};
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
};

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const nowIso = () => new Date().toISOString();
const text = (value, fallback = '') =>
  typeof value === 'string' ? value.trim().slice(0, 200) : fallback;

async function writeFileAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, data);
  try {
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

async function writeJsonAtomic(file, value) {
  await writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJson(file) {
  try {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** 从图片文件头解析像素尺寸（PNG / JPEG / WebP / GIF），无法识别时返回 null。 */
export function readImageSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
  // PNG
  if (buffer.readUInt32BE(0) === 0x89504e47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  // GIF
  if (buffer.toString('ascii', 0, 3) === 'GIF') {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = buffer[offset + 1];
      const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isSof) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) return null;
      offset += 2 + length;
    }
    return null;
  }
  // WebP
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buffer.length >= 30) {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      return { width, height };
    }
    if (chunk === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ' && buffer.length >= 30) {
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    }
  }
  return null;
}

/**
 * 解析参考路径，确保结果仍位于 base 目录内部；不合法时抛 400。
 */
function resolveInside(base, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\0') || relPath.includes('\\')) {
    throw new StoreError(400, '路径不合法');
  }
  const segments = relPath.split('/').filter((seg) => seg !== '');
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.includes(':'))) {
    throw new StoreError(400, '路径不合法');
  }
  const target = path.resolve(base, ...segments);
  const prefix = path.resolve(base) + path.sep;
  if (!target.startsWith(prefix)) throw new StoreError(403, '越界路径被拒绝');
  return target;
}

const sanitizeBrand = (brand) => {
  const src = brand && typeof brand === 'object' ? brand : {};
  return {
    name: text(src.name),
    badge: text(src.badge),
    kicker: text(src.kicker),
    scanTag: text(src.scanTag),
    watermark: text(src.watermark),
  };
};

const sanitizePersonal = (personal) => {
  const src = personal && typeof personal === 'object' ? personal : {};
  return { author: text(src.author), authorRole: text(src.authorRole) };
};

const sanitizeRelease = (release) => ({
  releaseId: isSafeId(release?.releaseId) ? release.releaseId : newId('rel'),
  name: text(release?.name) || '未命名发布记录',
  presetKey: text(release?.presetKey),
  note: text(release?.note),
  createdAt: release?.createdAt || nowIso(),
});

const DESIGN_ASPECTS = new Set(['3:4', '9:16', '16:9']);
const safeNum = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const safeBox = (box) => {
  if (!box || typeof box !== 'object') return null;
  return {
    x: safeNum(box.x, -1e5, 1e5, 0),
    y: safeNum(box.y, -1e5, 1e5, 0),
    w: safeNum(box.w, 0, 1e5, 0),
    h: safeNum(box.h, 0, 1e5, 0),
  };
};
const safeChecks = (list) =>
  (Array.isArray(list) ? list : []).slice(0, 16).map((c) => ({
    id: text(c?.id, 'check'),
    label: text(c?.label),
    ok: c?.ok === true,
    detail: text(c?.detail).slice(0, 240),
  }));
const safeAxes = (axes = {}) => ({
  titleRegion: text(axes?.titleRegion) || 'unknown',
  imageFraming: text(axes?.imageFraming) || 'unknown',
  hierarchy: text(axes?.hierarchy) || 'unknown',
});

/** 阶段 04：自动设计运行记录（版式输入、筛选与去重理由、对应稿件）。 */
function sanitizeDesignRun(run) {
  const src = run && typeof run === 'object' ? run : {};
  const input = src.inputSummary && typeof src.inputSummary === 'object' ? src.inputSummary : {};
  const inputImages = (Array.isArray(input.imageIds) ? input.imageIds : []).filter((id) => isSafeId(id)).slice(0, 4);
  const regions = (Array.isArray(input.protectRegions) ? input.protectRegions : []).slice(0, 12).map((r, i) => ({
    id: isSafeId(r?.id) ? r.id : `region_${i + 1}`,
    label: text(r?.label),
    x: safeNum(r?.x, 0, 8192, 0),
    y: safeNum(r?.y, 0, 8192, 0),
    w: safeNum(r?.w, 0, 8192, 0),
    h: safeNum(r?.h, 0, 8192, 0),
    assetId: isSafeId(r?.assetId) ? r.assetId : null,
  }));
  const accepted = (Array.isArray(src.accepted) ? src.accepted : []).slice(0, 12).map((c) => ({
    layoutKey: text(c?.layoutKey),
    familyLabel: text(c?.familyLabel),
    axes: safeAxes(c?.axes),
    description: text(c?.description),
    tradeoff: text(c?.tradeoff).slice(0, 300),
    variantId: isSafeId(c?.variantId) ? c.variantId : null,
    titleSize: safeNum(c?.titleSize, 0, 2000, 0),
    checks: safeChecks(c?.checks),
  }));
  const rejected = (Array.isArray(src.rejected) ? src.rejected : []).slice(0, 12).map((r) => ({
    layoutKey: text(r?.layoutKey),
    familyLabel: text(r?.familyLabel),
    axes: safeAxes(r?.axes),
    reasons: (Array.isArray(r?.reasons) ? r.reasons : []).slice(0, 8).map((t) => text(t).slice(0, 300)),
    checks: safeChecks(r?.checks),
  }));
  return {
    runId: isSafeId(src.runId) ? src.runId : newId('dsg'),
    createdAt: src.createdAt || nowIso(),
    inputVersion: text(src.inputVersion) || 'unknown',
    seed: Math.round(safeNum(src.seed, 1, 1e9, 2026)),
    aspectKey: DESIGN_ASPECTS.has(src.aspectKey) ? src.aspectKey : '3:4',
    width: Math.round(safeNum(src.width, 64, 8192, 1200)),
    height: Math.round(safeNum(src.height, 64, 8192, 1600)),
    inputSummary: {
      title: text(input.title),
      subtitle: text(input.subtitle),
      issue: text(input.issue),
      date: text(input.date),
      imageCount: inputImages.length,
      imageIds: inputImages,
      protectRegions: regions,
    },
    accepted,
    rejected,
    adjustable: (Array.isArray(src.adjustable) ? src.adjustable : []).slice(0, 12).map((t) => text(t).slice(0, 240)),
  };
}

export class PortfolioStore {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir);
    this.projectsDir = path.join(this.dataDir, 'projects');
    this.rootDir = path.resolve(options.rootDir || process.cwd());
    // 外部交接目录：只在内存里登记，进程重启即失效（不写入本机绝对路径）
    this.packageTokens = new Map();
  }

  async init() {
    await fs.mkdir(this.projectsDir, { recursive: true });
  }

  projectDir(projectId) {
    if (!isSafeId(projectId)) throw new StoreError(400, 'projectId 不合法');
    return path.join(this.projectsDir, projectId);
  }

  variantDir(projectId, variantId) {
    if (!isSafeId(variantId)) throw new StoreError(400, 'variantId 不合法');
    return path.join(this.projectDir(projectId), 'variants', variantId);
  }

  async requireProject(projectId) {
    const dir = this.projectDir(projectId);
    const project = await readJson(path.join(dir, 'project.json'));
    if (!project) throw new StoreError(404, '项目不存在');
    project.projectId = projectId;
    project.releases = Array.isArray(project.releases) ? project.releases : [];
    project.designRuns = Array.isArray(project.designRuns) ? project.designRuns : [];
    project.handoffs = Array.isArray(project.handoffs) ? project.handoffs : [];
    project.handoffReturns = Array.isArray(project.handoffReturns) ? project.handoffReturns : [];
    project.handoffAdoptions = Array.isArray(project.handoffAdoptions) ? project.handoffAdoptions : [];
    return project;
  }

  async getProject(projectId) {
    const project = await this.requireProject(projectId);
    return { ...project, variants: await this.listVariants(projectId) };
  }

  async listProjects() {
    let entries = [];
    try {
      entries = await fs.readdir(this.projectsDir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const projects = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSafeId(entry.name)) continue;
      try {
        projects.push(await this.getProject(entry.name));
      } catch {
        // 损坏的项目目录跳过，不影响其余作品集的浏览
      }
    }
    projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return projects;
  }

  async createProject({ name, brand, personal } = {}) {
    const projectId = newId('prj');
    const now = nowIso();
    const project = {
      projectId,
      name: text(name) || '未命名项目',
      brand: sanitizeBrand(brand),
      personal: sanitizePersonal(personal),
      releases: [],
      designRuns: [],
      createdAt: now,
      updatedAt: now,
    };
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { ...project, variants: [] };
  }

  async updateProject(projectId, patch = {}) {
    const project = await this.requireProject(projectId);
    if (patch.name !== undefined) project.name = text(patch.name) || project.name;
    if (patch.brand !== undefined) project.brand = sanitizeBrand(patch.brand);
    if (patch.personal !== undefined) project.personal = sanitizePersonal(patch.personal);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { ...project, variants: await this.listVariants(projectId) };
  }

  async addDesignRun(projectId, run = {}) {
    const project = await this.requireProject(projectId);
    const record = sanitizeDesignRun(run);
    project.designRuns = [...(project.designRuns || []), record].slice(-30);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { run: record, project: { ...project, variants: await this.listVariants(projectId) } };
  }

  async addRelease(projectId, release = {}) {
    const project = await this.requireProject(projectId);
    const record = sanitizeRelease(release);
    project.releases.push(record);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { release: record, project: { ...project, variants: await this.listVariants(projectId) } };
  }

  async listVariants(projectId) {
    const dir = path.join(this.projectDir(projectId), 'variants');
    let entries = [];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const variants = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSafeId(entry.name)) continue;
      const engine = await readJson(path.join(dir, entry.name, 'draft.json')).catch(() => null);
      if (!engine) continue;
      const thumb = await this.findThumb(projectId, entry.name);
      const design = engine.aspects?.[engine.activeAspect]?.design || null;
      variants.push({
        variantId: entry.name,
        name: engine.name || '未命名稿件',
        revision: engine.revision || 1,
        activeAspect: engine.activeAspect || null,
        presetKey: engine.presetKey || null,
        seed: engine.seed ?? null,
        aspects: Object.keys(engine.aspects || {}),
        width: engine.aspects?.[engine.activeAspect]?.width ?? null,
        height: engine.aspects?.[engine.activeAspect]?.height ?? null,
        updatedAt: engine.updatedAt || null,
        createdAt: engine.createdAt || null,
        thumbUrl: thumb ? `/media/${projectId}/variants/${entry.name}/${thumb.name}?t=${thumb.mtime}` : null,
        design: design
          ? {
              runId: design.runId || null,
              inputVersion: design.inputVersion || null,
              seed: design.seed ?? null,
              layoutKey: design.layoutKey || null,
              familyLabel: design.familyLabel || null,
              description: design.description || '',
              tradeoff: design.tradeoff || '',
              axes: design.axes || null,
              titleSize: design.titleSize ?? null,
              zones: design.zones || null,
              checks: design.checks || [],
            }
          : null,
      });
    }
    variants.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    return variants;
  }

  async findThumb(projectId, variantId) {
    const dir = this.variantDir(projectId, variantId);
    for (const name of ['thumb.png', 'thumb.jpg', 'thumb.webp']) {
      try {
        const stat = await fs.stat(path.join(dir, name));
        if (stat.isFile()) return { name, mtime: stat.mtimeMs };
      } catch {
        // 继续尝试下一个扩展名
      }
    }
    return null;
  }

  async getVariant(projectId, variantId) {
    const file = path.join(this.variantDir(projectId, variantId), 'draft.json');
    const engine = await readJson(file);
    if (!engine) throw new StoreError(404, '稿件不存在');
    engine.projectId = projectId;
    engine.variantId = variantId;
    return engine;
  }

  async createVariant(projectId, { engine, name, thumbnail } = {}) {
    const project = await this.requireProject(projectId);
    const variantId = newId('var');
    const now = nowIso();
    const normalized = normalizeEngine({
      ...engine,
      projectId,
      variantId,
      revision: 1,
      name: text(name) || engine?.name || '未命名稿件',
      createdAt: now,
      updatedAt: now,
    });
    if (!normalized) throw new StoreError(400, '工程内容无法解析');
    normalized.projectId = projectId;
    normalized.variantId = variantId;
    const errors = validateEngine(normalized);
    if (errors.length) throw new StoreError(422, errors.join('；'));
    const dir = this.variantDir(projectId, variantId);
    await fs.mkdir(path.join(dir, 'revisions'), { recursive: true });
    if (thumbnail) {
      try {
        await this.writeThumbnail(projectId, variantId, thumbnail);
      } catch (err) {
        // 缩略图非法不应阻止候选稿落盘；后续保存会补写缩略图
        if (!(err instanceof StoreError) || err.status >= 500) throw err;
      }
    }
    await writeJsonAtomic(path.join(dir, 'revisions', 'r0001.json'), normalized);
    await writeJsonAtomic(path.join(dir, 'draft.json'), normalized);
    await this.touchProject(project);
    return normalized;
  }

  async duplicateVariant(projectId, variantId, { name } = {}) {
    const source = await this.getVariant(projectId, variantId);
    return this.createVariant(projectId, {
      engine: source,
      name: text(name) || `${source.name || '未命名稿件'} 副本`,
    });
  }

  async renameVariant(projectId, variantId, name) {
    const engine = await this.getVariant(projectId, variantId);
    engine.name = text(name) || engine.name;
    engine.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.variantDir(projectId, variantId), 'draft.json'), engine);
    await this.touchProject(await this.requireProject(projectId));
    return engine;
  }

  async saveVariant(projectId, variantId, { engine, baseRevision, thumbnail } = {}) {
    const current = await this.getVariant(projectId, variantId);
    const normalized = normalizeEngine({
      ...engine,
      projectId,
      variantId,
      revision: current.revision + 1,
      createdAt: current.createdAt || engine?.createdAt,
      updatedAt: nowIso(),
    });
    if (!normalized) throw new StoreError(400, '工程内容无法解析');
    const errors = validateEngine(normalized);
    if (errors.length) throw new StoreError(422, errors.join('；'));

    const dir = this.variantDir(projectId, variantId);

    // 先写修订快照与缩略图，再原子替换 draft.json：替换失败时旧的 draft.json 仍然可用。
    const revisionFile = path.join(dir, 'revisions', `r${String(normalized.revision).padStart(4, '0')}.json`);
    await writeJsonAtomic(revisionFile, normalized);
    if (thumbnail) await this.writeThumbnail(projectId, variantId, thumbnail);
    await writeJsonAtomic(path.join(dir, 'draft.json'), normalized);
    await this.pruneRevisions(dir);
    await this.touchProject(await this.requireProject(projectId));

    const thumb = await this.findThumb(projectId, variantId);
    return {
      revision: normalized.revision,
      updatedAt: normalized.updatedAt,
      baseRevision: Number(baseRevision) || null,
      thumbUrl: thumb ? `/media/${projectId}/variants/${variantId}/${thumb.name}?t=${thumb.mtime}` : null,
    };
  }

  async pruneRevisions(dir) {
    const revisionDir = path.join(dir, 'revisions');
    let names = [];
    try {
      names = (await fs.readdir(revisionDir)).filter((n) => /^r\d{4,}\.json$/.test(n)).sort();
    } catch {
      return;
    }
    const overflow = names.slice(0, Math.max(0, names.length - REVISION_KEEP));
    for (const name of overflow) {
      await fs.rm(path.join(revisionDir, name), { force: true });
    }
  }

  async writeThumbnail(projectId, variantId, dataUrl) {
    const match = /^data:(image\/(png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
    if (!match) throw new StoreError(400, '缩略图必须是 PNG/JPEG/WebP 的 data URL');
    const buffer = Buffer.from(match[3], 'base64');
    if (buffer.length > 4 * 1024 * 1024) throw new StoreError(413, '缩略图过大');
    const ext = EXT_BY_MIME[`image/${match[2]}`];
    const dir = this.variantDir(projectId, variantId);
    for (const old of ['thumb.png', 'thumb.jpg', 'thumb.webp']) {
      if (`thumb${ext}` !== old) await fs.rm(path.join(dir, old), { force: true });
    }
    await writeFileAtomic(path.join(dir, `thumb${ext}`), buffer);
  }

  async addAsset(projectId, { kind = 'upload', filename = '', buffer, mime = '', assetId, width, height }) {
    await this.requireProject(projectId);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new StoreError(400, '上传内容为空');
    const ext = EXT_BY_MIME[mime];
    if (!ext) throw new StoreError(415, `不支持的图片类型：${mime || '未知'}`);
    const safeKind = kind === 'avatar' ? 'avatar' : 'upload';
    const id = isSafeId(assetId) ? assetId : newId('ast');
    const dir = path.join(this.projectDir(projectId), 'assets', id);
    const metaFile = path.join(dir, 'meta.json');
    const meta = (await readJson(metaFile)) || { assetId: id, kind: safeKind, versions: [] };
    if (!Array.isArray(meta.versions)) meta.versions = [];
    const version = meta.versions.length + 1;
    const file = `v${version}${ext}`;
    const measured = readImageSize(buffer);
    const record = {
      assetId: id,
      kind: meta.kind || safeKind,
      version,
      path: `assets/${id}/${file}`,
      mime,
      width: measured?.width || Math.round(Number(width) || 0),
      height: measured?.height || Math.round(Number(height) || 0),
      filename: text(filename) || file,
      createdAt: nowIso(),
    };
    await writeFileAtomic(path.join(dir, file), buffer);
    meta.kind = record.kind;
    meta.versions.push(record);
    try {
      await writeJsonAtomic(metaFile, meta);
    } catch (err) {
      await fs.rm(path.join(dir, file), { force: true });
      throw err;
    }
    return { ...record, url: `/media/${projectId}/${record.path}?v=${version}` };
  }

  /** /media 读取：只允许素材文件与稿件缩略图，杜绝读取工程 JSON。 */
  async readMedia(projectId, relPath) {
    const projectDir = this.projectDir(projectId);
    await this.requireProject(projectId);
    const segments = relPath.split('/').filter(Boolean);
    let allowed = false;
    if (segments.length === 3 && segments[0] === 'assets' && isSafeId(segments[1])) {
      allowed = true;
    } else if (
      segments.length === 3 &&
      segments[0] === 'variants' &&
      isSafeId(segments[1]) &&
      /^thumb\.(png|jpg|webp)$/.test(segments[2])
    ) {
      allowed = true;
    }
    if (!allowed) throw new StoreError(404, '媒体文件不存在');
    const target = resolveInside(projectDir, segments.join('/'));
    const mime = MIME_BY_EXT[path.extname(target).toLowerCase()];
    if (!mime) throw new StoreError(404, '媒体文件不存在');
    const stat = await fs.stat(target).catch(() => null);
    if (!stat?.isFile()) throw new StoreError(404, '媒体文件不存在');
    return { file: target, mime, size: stat.size };
  }

  async touchProject(project) {
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(project.projectId), 'project.json'), project);
  }

  /* ── 阶段 05：交接包 / 回稿 / 采纳记录 ───────────────── */

  handoffsDir(projectId) {
    return path.join(this.projectDir(projectId), 'handoffs');
  }

  /** 把一份稿导出成可移动交接目录（handoff.json + FORMAT.md + 仅本稿素材 + 蒙版）。 */
  async createHandoff(projectId, { variantId, aspectKey = null, permissions = null } = {}) {
    const project = await this.requireProject(projectId);
    if (!isSafeId(variantId)) throw new StoreError(400, 'variantId 不合法');
    const engine = await this.getVariant(projectId, variantId);
    const handoffId = newId('hdo');
    const built = buildHandoffPackage({
      engine,
      aspectKey: aspectKey || engine.activeAspect,
      permissions,
      packageId: handoffId,
      projectName: project.name,
    });
    if (!built) throw new StoreError(400, '该稿件没有可交接的画幅');
    const errors = validateHandoffPackage(built.handoff);
    if (errors.length) throw new StoreError(422, errors.join('；'));
    const dir = path.join(this.handoffsDir(projectId), handoffId);
    const missingAssets = [];
    const files = [];
    for (const asset of built.handoff.assets) {
      const target = path.join(dir, ...asset.path.split('/'));
      const sourceBase = asset.builtin ? this.rootDir : this.projectDir(projectId);
      const source = path.resolve(sourceBase, ...String(asset.sourcePath || '').split('/').filter(Boolean));
      let copied = false;
      try {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(source, target);
        copied = true;
        files.push(asset.path);
      } catch {
        missingAssets.push(asset.assetId);
      }
      if (!copied) asset.missing = true;
    }
    for (const mask of built.handoff.masks) {
      const rel = `masks/${mask.maskId}.json`;
      await writeJsonAtomic(path.join(dir, ...rel.split('/')), mask);
      files.push(rel);
    }
    // 包内只留相对引用，去掉服务端打包用的 sourcePath，保证整包可搬移
    const handoff = JSON.parse(JSON.stringify(built.handoff));
    handoff.assets = handoff.assets.map((asset) => ({
      assetId: asset.assetId,
      version: asset.version,
      path: asset.path,
      mime: asset.mime,
      width: asset.width,
      height: asset.height,
      builtin: asset.builtin,
      missing: asset.missing === true,
    }));
    handoff.package = { files: [...files], formatDoc: 'FORMAT.md', createdAt: handoff.createdAt };
    await writeJsonAtomic(path.join(dir, 'handoff.json'), handoff);
    files.push('handoff.json');
    try {
      const doc = await fs.readFile(path.join(this.rootDir, 'docs', 'handoff-format.md'), 'utf8');
      await writeFileAtomic(path.join(dir, 'FORMAT.md'), doc);
      files.push('FORMAT.md');
    } catch {
      // 格式说明缺失不应阻断交接：handoff.json 自身仍完整
    }
    await fs.mkdir(path.join(dir, 'returns'), { recursive: true });
    const record = {
      handoffId,
      variantId,
      variantName: engine.name || '',
      revision: engine.revision || 1,
      aspectKey: handoff.aspect.key,
      packageId: handoff.packageId,
      compatible: 'cover-studio.handoff',
      formatVersion: handoff.formatVersion,
      checksum: handoff.checksum,
      createdAt: handoff.createdAt,
      path: `handoffs/${handoffId}/`,
      permissions: handoff.permissions,
      assetCount: handoff.assets.length,
      maskCount: handoff.masks.length,
      missingAssets,
      lockedNodeIds: handoff.structure?.lockedNodeIds || [],
    };
    project.handoffs = [...(project.handoffs || []), record].slice(-30);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { handoff, record, files, missingAssets };
  }

  async listHandoffs(projectId) {
    const project = await this.requireProject(projectId);
    return project.handoffs || [];
  }

  async getHandoff(projectId, handoffId) {
    if (!isSafeId(handoffId)) throw new StoreError(400, 'handoffId 不合法');
    const project = await this.requireProject(projectId);
    const record = (project.handoffs || []).find((item) => item.handoffId === handoffId);
    const handoff = await readJson(path.join(this.handoffsDir(projectId), handoffId, 'handoff.json'));
    if (!record || !handoff) throw new StoreError(404, '交接记录不存在');
    const returns = [];
    for (const item of (project.handoffReturns || []).filter((entry) => entry.handoffId === handoffId)) {
      const payload = await readJson(path.join(this.projectDir(projectId), ...item.file.split('/'))).catch(() => null);
      returns.push({ record: item, returned: payload });
    }
    const adoptions = (project.handoffAdoptions || []).filter((item) => item.handoffId === handoffId);
    return { record, handoff, returns, adoptions };
  }

  /** 收下外部回稿：先按格式校验，再把文件与摘要写进项目（不触发任何采纳）。 */
  async addHandoffReturn(projectId, handoffId, { returned, sourceName = '', receivedFrom = '' } = {}) {
    const { handoff } = await this.getHandoff(projectId, handoffId);
    const { errors, returned: normalized } = validateReturn(returned, handoff);
    if (normalized && normalized.format !== RETURN_FORMAT) {
      errors.push(`回稿必须是 ${RETURN_FORMAT}，当前文件是 ${normalized.format || '未知格式'}`);
    }
    if (errors.length) throw new StoreError(422, errors.join('；'));
    const project = await this.requireProject(projectId);
    const returnId = newId('ret');
    const dir = path.join(this.handoffsDir(projectId), handoffId, 'returns');
    await fs.mkdir(dir, { recursive: true });
    await writeJsonAtomic(path.join(dir, `${returnId}.json`), normalized);
    const record = {
      returnId,
      handoffId,
      receivedAt: nowIso(),
      author: normalized.author || '外部助手',
      note: normalized.note || '',
      sourceName: text(sourceName, ''),
      receivedFrom: text(receivedFrom, ''),
      baseRevision: normalized.baseRevision,
      changes: normalized.changes.length,
      nodes: normalized.nodes.length,
      layout: normalized.layout ? (normalized.layout.name || '另排一稿') : null,
      file: `handoffs/${handoffId}/returns/${returnId}.json`,
    };
    project.handoffReturns = [...(project.handoffReturns || []), record].slice(-40);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return { record, returned: normalized };
  }

  async listHandoffReturns(projectId, handoffId = null) {
    const project = await this.requireProject(projectId);
    const list = project.handoffReturns || [];
    return handoffId ? list.filter((item) => item.handoffId === handoffId) : list;
  }

  /** 采纳记录：记下采纳了哪些项、跳过了什么原因、采纳后稿件修订号。 */
  async addHandoffAdoption(projectId, handoffId, payload = {}) {
    await this.getHandoff(projectId, handoffId);
    const project = await this.requireProject(projectId);
    const record = {
      adoptionId: newId('adp'),
      handoffId,
      returnId: isSafeId(payload.returnId) ? payload.returnId : null,
      variantId: isSafeId(payload.variantId) ? payload.variantId : null,
      revision: Math.round(safeNum(payload.revision, 1, 1e9, 1)),
      adoptedAt: nowIso(),
      accepted: (Array.isArray(payload.accepted) ? payload.accepted : []).slice(0, 60).map((item) => ({
        key: text(item?.key, ''),
        nodeId: isSafeId(item?.nodeId) ? item.nodeId : null,
        fields: (Array.isArray(item?.fields) ? item.fields : []).slice(0, 8).map((f) => text(f, 24)),
      })),
      skipped: (Array.isArray(payload.skipped) ? payload.skipped : []).slice(0, 60).map((item) => ({
        key: text(item?.key, ''),
        status: text(item?.status, ''),
        reason: text(item?.reason).slice(0, 240),
      })),
      newVariantId: isSafeId(payload.newVariantId) ? payload.newVariantId : null,
      note: text(payload.note).slice(0, 240),
    };
    project.handoffAdoptions = [...(project.handoffAdoptions || []), record].slice(-60);
    project.updatedAt = nowIso();
    await writeJsonAtomic(path.join(this.projectDir(projectId), 'project.json'), project);
    return record;
  }

  async listHandoffAdoptions(projectId) {
    const project = await this.requireProject(projectId);
    return project.handoffAdoptions || [];
  }

  /**
   * 打开搬到任意位置的外部交接目录（不依赖本机绝对路径的包内引用）。
   * 只登记目录并返回解析后的 handoff.json；素材通过 /media-package/<token>/... 读取。
   */
  async openExternalPackage(dir) {
    if (typeof dir !== 'string' || !dir.trim()) throw new StoreError(400, '请提供交接目录');
    const root = path.resolve(dir.trim());
    const handoff = await readJson(path.join(root, 'handoff.json'));
    if (!handoff) throw new StoreError(404, `目录里没有 handoff.json：${root}`);
    const errors = validateHandoffPackage(handoff);
    if (errors.length) throw new StoreError(422, errors.join('；'));
    const missing = [];
    for (const asset of handoff.assets || []) {
      const target = path.join(root, ...String(asset.path || '').split('/').filter(Boolean));
      try {
        const stat = await fs.stat(target);
        if (!stat.isFile()) missing.push(asset.path);
      } catch {
        missing.push(asset.path);
      }
    }
    const token = newId('pkg');
    this.packageTokens.set(token, { dir: root, packageId: handoff.packageId, at: Date.now() });
    if (this.packageTokens.size > 12) {
      const oldest = [...this.packageTokens.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) this.packageTokens.delete(oldest[0]);
    }
    return { token, dir: root, handoff, missing };
  }

  async readPackageMedia(token, relPath) {
    const entry = this.packageTokens.get(String(token || ''));
    if (!entry) throw new StoreError(404, '交接目录会话已失效，请重新打开');
    const target = resolveInside(entry.dir, relPath);
    const mime = MIME_BY_EXT[path.extname(target).toLowerCase()];
    if (!mime) throw new StoreError(404, '媒体文件不存在');
    const stat = await fs.stat(target).catch(() => null);
    if (!stat?.isFile()) throw new StoreError(404, '媒体文件不存在');
    return { file: target, mime, size: stat.size };
  }
}
