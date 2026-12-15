#!/usr/bin/env node
// 阶段 02 样例：可操作的三稿工程（A 标准字号 / B 小字号 / C 标题锁定）
// 在现有 portfolio 上追加项目，不覆盖阶段 01 的样例项目。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PortfolioStore, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import { assetRegistry, presetDefaults, registerBuiltinAssets } from '../src/engine.js';
import { buildFreeEditSampleLayers } from '../shared/layers.mjs';
import { engineFromFlatState } from '../shared/engine-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 可用 COVER_STUDIO_DATA_DIR 指定作品集目录（测试在副本上重建样例，避免污染仓库里的 portfolio/）
const DATA_DIR = process.env.COVER_STUDIO_DATA_DIR ? path.resolve(process.env.COVER_STUDIO_DATA_DIR) : path.join(ROOT, 'portfolio');
const PROJECT_NAME = '极北雪岛 · 自由编辑';

async function collectBuiltinDims() {
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  return dims;
}

function sampleFlat(titleSize, titleLocked) {
  const flat = presetDefaults('myriadArctic');
  flat.presetKey = 'myriadArctic';
  flat.titleTheme = 'darkScrim';
  flat.titlePos = 'bottom';
  flat.topLeftTitle = '大千世界';
  flat.topLeftBadge = '3D';
  flat.authorRole = 'INDIE DEV';
  flat.topRightKicker = 'MYRIAD // WORLD';
  flat.topRightTitle = 'VOL.02';
  flat.scanTag = 'MYRIAD_FREE_SCAN';
  flat.kicker = 'FREE EDIT';
  flat.titleLine1 = '极北雪岛';
  flat.titleLine2 = '自由编辑';
  flat.subtitle = '';
  flat.watermark = 'MYRIAD';
  flat.author = '风之';
  flat.showAiBadges = false;
  flat.aiBadges = [];
  flat.showTopChrome = true;
  flat.avatar = {
    nodeId: 'node_avatar',
    assetId: null,
    version: null,
    style: 'none',
    scale: 0.9,
    offsetX: 0,
    offsetY: 0,
    showTicks: true,
  };
  flat.layers = buildFreeEditSampleLayers({ titleSize, titleLocked });
  flat.renderMode = 'layers';
  return flat;
}

async function main() {
  registerBuiltinAssets(await collectBuiltinDims());
  const store = new PortfolioStore(DATA_DIR);
  await store.init();

  // 幂等：先移除同名的旧样例项目
  const existing = await store.listProjects();
  const old = existing.find((p) => p.name === PROJECT_NAME);
  if (old) await fs.rm(store.projectDir(old.projectId), { recursive: true, force: true });

  const brand = {
    name: '大千世界',
    badge: '3D',
    kicker: 'MYRIAD // WORLD',
    scanTag: 'MYRIAD_FREE_SCAN',
    watermark: 'MYRIAD',
  };
  const personal = { author: '风之', authorRole: 'INDIE DEV' };
  const project = await store.createProject({ name: PROJECT_NAME, brand, personal });
  await store.addRelease(project.projectId, {
    name: '02 自由编辑三稿',
    presetKey: 'myriadArctic',
    note: 'A 标准字号 / B 小字号 / C 标题锁定',
  });

  const specs = [
    { name: 'A稿 · 标准标题', titleSize: 124, titleLocked: false },
    { name: 'B稿 · 小字号', titleSize: 100, titleLocked: false },
    { name: 'C稿 · 锁定标题', titleSize: 112, titleLocked: true },
  ];
  for (const spec of specs) {
    const flat = sampleFlat(spec.titleSize, spec.titleLocked);
    const engine = engineFromFlatState(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: spec.name,
      revision: 1,
      assetRegistry: assetRegistry(),
    });
    const created = await store.createVariant(project.projectId, { engine, name: spec.name });
    console.log(`- ${spec.name} → ${created.variantId}（标题字号 ${spec.titleSize}px${spec.titleLocked ? '，已锁定' : ''}）`);
  }
  console.log(`阶段 02 三稿样例已写入 ${path.relative(ROOT, DATA_DIR)}/projects/${project.projectId}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
