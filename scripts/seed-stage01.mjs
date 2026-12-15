#!/usr/bin/env node
// 生成阶段 01 的样例作品集（极北雪岛 / 爪爪网球），可重复执行：会重建 portfolio/ 目录
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PortfolioStore, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import { engineFromPreset, registerBuiltinAssets } from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 可用 COVER_STUDIO_DATA_DIR 指定作品集目录（测试在副本上重建样例，避免污染仓库里的 portfolio/）
const DATA_DIR = process.env.COVER_STUDIO_DATA_DIR ? path.resolve(process.env.COVER_STUDIO_DATA_DIR) : path.join(ROOT, 'portfolio');

const nowIso = () => new Date().toISOString();

async function collectBuiltinDims() {
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  return dims;
}

const projectArctic = {
  name: '极北雪岛',
  brand: { name: '大千世界', badge: '3D', kicker: 'MYRIAD // WORLD', scanTag: 'MYRIAD_01_SCAN', watermark: 'MYRIAD' },
  personal: { author: '风之', authorRole: 'INDIE DEV' },
};

const projectPawcourt = {
  name: '爪爪网球',
  brand: { name: '爪爪网球', badge: '3D', kicker: 'STATION // DEVLOG', scanTag: 'PAWCOURT_SCAN', watermark: 'PAWCOURT' },
  personal: { author: '风之', authorRole: 'INDIE DEV' },
};

async function main() {
  registerBuiltinAssets(await collectBuiltinDims());

  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const store = new PortfolioStore(DATA_DIR);
  await store.init();

  // ── 项目一：极北雪岛（myriadArctic）────────────────────────────
  const arctic = await store.createProject(projectArctic);
  await store.addRelease(arctic.projectId, { name: '首曝 · 极光雪岛', presetKey: 'myriadArctic', note: '预设原样，作为基准稿' });
  await store.addRelease(arctic.projectId, { name: '圣诞广场更新', presetKey: 'myriadArctic', note: '更换第三屏素材' });

  const presetA = engineFromPreset('myriadArctic', {
    projectId: arctic.projectId,
    variantId: 'var_pending',
    name: 'A稿 · 预设基准',
    brand: projectArctic.brand,
    personal: projectArctic.personal,
  });
  const a = await store.createVariant(arctic.projectId, { engine: presetA, name: 'A稿 · 预设基准' });

  const shopBuffer = await fs.readFile(path.join(ROOT, 'assets/stills/shop-spin.png'));
  const shopAsset = await store.addAsset(arctic.projectId, {
    kind: 'upload',
    filename: 'shop-spin.png',
    buffer: shopBuffer,
    mime: 'image/png',
  });
  const avatarBuffer = await fs.readFile(path.join(ROOT, 'assets/avatar/fengzhi.png'));
  const avatarAsset = await store.addAsset(arctic.projectId, {
    kind: 'avatar',
    filename: 'fengzhi-snow.png',
    buffer: avatarBuffer,
    mime: 'image/png',
  });

  const b = await store.duplicateVariant(arctic.projectId, a.variantId, { name: 'B稿 · 换图改字' });
  b.assets.push(
    { ...shopAsset, kind: 'upload', createdAt: nowIso() },
    { ...avatarAsset, kind: 'avatar', createdAt: nowIso() }
  );
  const aspectB = b.aspects['3:4'];
  aspectB.width = 1200;
  aspectB.height = 1600;
  aspectB.slots[0] = {
    ...aspectB.slots[0],
    assetId: shopAsset.assetId,
    version: shopAsset.version,
    builtinId: null,
    label: '01 // SHOP_SPIN · 本地换图',
  };
  aspectB.text.titleLine1 = 'B 稿：一个人 + AI 做的';
  aspectB.text.titleLine2 = '极北雪岛滑翔记';
  aspectB.text.subtitle = '换过首屏素材与头像 · 标题单独改过';
  const landscape = JSON.parse(JSON.stringify(aspectB));
  landscape.width = 1920;
  landscape.height = 1080;
  landscape.layout = 'heroSlices';
  landscape.titlePos = 'bottom';
  landscape.slots[0].zoom = 1.28;
  landscape.slots[1].zoom = 1.12;
  landscape.text.titleLine1 = '横版：';
  landscape.text.titleLine2 = '极北雪岛滑翔记';
  b.aspects['16:9'] = landscape;
  b.activeAspect = '3:4';
  b.avatar = { ...b.avatar, assetId: avatarAsset.assetId, version: avatarAsset.version };
  await store.saveVariant(arctic.projectId, b.variantId, { engine: b, baseRevision: b.revision });

  // ── 项目二：爪爪网球（xhsTriptych）────────────────────────────
  const paw = await store.createProject(projectPawcourt);
  await store.addRelease(paw.projectId, { name: '开发日志 01', presetKey: 'xhsTriptych', note: '三座球场实机截图' });
  const presetPaw = engineFromPreset('xhsTriptych', {
    projectId: paw.projectId,
    variantId: 'var_pending',
    name: 'A稿 · 开发日志',
    brand: projectPawcourt.brand,
    personal: projectPawcourt.personal,
  });
  await store.createVariant(paw.projectId, { engine: presetPaw, name: 'A稿 · 开发日志' });

  const projects = await store.listProjects();
  console.log('样例作品集已生成：');
  for (const project of projects) {
    console.log(`- ${project.name}（${project.variants.length} 稿）`);
    project.variants.forEach((variant) => console.log(`    · ${variant.name} R${variant.revision} ${variant.aspects.join(' / ')}`));
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
