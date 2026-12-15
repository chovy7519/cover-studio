#!/usr/bin/env node
// 阶段 04 样例：自动设计三组对照（极光多构图 / 滑翔主体保护 3:4 与 9:16 / 保龄 16:9 含日期与去掉日期）
// 只在作品集中追加/重建同名项目，不覆盖阶段 01–03 样例；每个候选稿都是可继续编辑的图层工程。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PortfolioStore, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import { assetRegistry, presetDefaults, registerBuiltinAssets } from '../src/engine.js';
import { engineFromFlatState } from '../shared/engine-format.mjs';
import {
  generateDesignCandidates,
  designRunSummary,
  candidateToFlat,
} from '../shared/autodesign.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 可用 COVER_STUDIO_DATA_DIR 指定作品集目录（测试在副本上重建样例，避免污染仓库里的 portfolio/）
const DATA_DIR = process.env.COVER_STUDIO_DATA_DIR ? path.resolve(process.env.COVER_STUDIO_DATA_DIR) : path.join(ROOT, 'portfolio');

async function collectBuiltinDims() {
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  return dims;
}

function imageOf(id, catalog) {
  const item = BUILTIN_IMAGES.find((i) => i.id === id);
  const rec = catalog.find((a) => a.assetId === id);
  return {
    assetId: id,
    version: 1,
    builtinId: id,
    width: rec?.naturalWidth || 0,
    height: rec?.naturalHeight || 0,
    label: item?.label || id,
  };
}

// 保护区按原图 1588×705 实测主体像素包围盒标注：
// 伞翼含左右翼尖与下沿（496,138 → 1100,310），狐狸含头、身体、脚掌与雪球（700,300 → 920,620）
const GLIDE_PROTECT = [
  { id: 'wing', label: '伞翼', x: 496, y: 138, w: 604, h: 172 },
  { id: 'fox', label: '狐狸', x: 700, y: 300, w: 220, h: 320 },
];

async function main() {
  const dims = await collectBuiltinDims();
  registerBuiltinAssets(dims);
  const catalog = Object.entries(dims).map(([id, d]) => ({ assetId: id, ...d }));
  const store = new PortfolioStore(DATA_DIR);
  await store.init();
  const existing = await store.listProjects();
  const oldNames = ['自动设计 · 极北雪岛', '自动设计 · 保龄横版'];
  for (const p of existing) {
    if (oldNames.includes(p.name)) await fs.rm(store.projectDir(p.projectId), { recursive: true, force: true });
  }

  const personal = { author: '风之', authorRole: 'INDIE DEV' };
  const runsSpec = [
    {
      project: '自动设计 · 极北雪岛',
      brand: { name: '大千世界', badge: '3D', kicker: 'MYRIAD // WORLD', scanTag: 'MYRIAD_SCAN', watermark: 'MYRIAD' },
      runs: [
        {
          label: '极光 3:4',
          input: {
            title: '极北雪岛',
            subtitle: '滑翔 178 米 · 36 位毛绒岛民',
            kicker: 'MYRIAD // WORLD',
            issue: 'VOL.09',
            date: '',
            brandName: '大千世界',
            brandKicker: 'MYRIAD // WORLD',
            scanTag: 'MYRIAD_SCAN',
            accent: '#7fe7d9',
            seed: 4101,
            width: 1200,
            height: 1600,
            images: [imageOf('myriadAurora', catalog)],
            protectRegions: [],
          },
        },
        {
          label: '滑翔 3:4 主体保护',
          input: {
            title: '极北雪岛',
            subtitle: '滑翔 178 米 · 36 位毛绒岛民',
            kicker: 'MYRIAD // WORLD',
            issue: 'VOL.09',
            date: '',
            brandName: '大千世界',
            brandKicker: 'MYRIAD // WORLD',
            scanTag: 'MYRIAD_SCAN',
            accent: '#d8ff2b',
            seed: 4201,
            width: 1200,
            height: 1600,
            images: [imageOf('myriadGlide', catalog)],
            protectRegions: GLIDE_PROTECT,
          },
        },
        {
          label: '滑翔 9:16 主体保护',
          input: {
            title: '极北雪岛',
            subtitle: '滑翔 178 米 · 36 位毛绒岛民',
            kicker: 'MYRIAD // WORLD',
            issue: 'VOL.09',
            date: '',
            brandName: '大千世界',
            brandKicker: 'MYRIAD // WORLD',
            scanTag: 'MYRIAD_SCAN',
            accent: '#d8ff2b',
            seed: 4202,
            width: 1080,
            height: 1920,
            images: [imageOf('myriadGlide', catalog)],
            protectRegions: GLIDE_PROTECT,
          },
        },
      ],
    },
    {
      project: '自动设计 · 保龄横版',
      brand: { name: '爪爪网球', badge: '3D', kicker: 'BOWLING // SANTORINI', scanTag: 'BOWL_2026', watermark: 'BOWLING' },
      runs: [
        {
          label: '保龄 16:9 含测试日期',
          input: {
            title: '保龄粉碎',
            subtitle: '圣托里尼 · 一球全中',
            kicker: 'BOWLING // SANTORINI',
            issue: 'VOL.09',
            date: '2026.12.20',
            brandName: '爪爪网球',
            brandKicker: 'BOWLING // SANTORINI',
            scanTag: 'BOWL_2026',
            accent: '#ffb703',
            seed: 4301,
            width: 1920,
            height: 1080,
            images: [imageOf('bowling', catalog)],
            protectRegions: [],
          },
        },
        {
          label: '保龄 16:9 去掉日期',
          input: {
            title: '保龄粉碎',
            subtitle: '圣托里尼 · 一球全中',
            kicker: 'BOWLING // SANTORINI',
            issue: 'VOL.09',
            date: '',
            brandName: '爪爪网球',
            brandKicker: 'BOWLING // SANTORINI',
            scanTag: 'BOWL_2026',
            accent: '#ffb703',
            seed: 4302,
            width: 1920,
            height: 1080,
            images: [imageOf('bowling', catalog)],
            protectRegions: [],
          },
        },
      ],
    },
  ];

  for (const spec of runsSpec) {
    const project = await store.createProject({ name: spec.project, brand: spec.brand, personal });
    await store.addRelease(project.projectId, {
      name: '04 自动设计候选稿',
      presetKey: 'myriadArctic',
      note: '自动排出多份可编辑初稿，保留筛选记录与输入版本',
    });
    for (const runSpec of spec.runs) {
      const run = generateDesignCandidates(runSpec.input, {
        runId: `dsg_seed_${runSpec.input.seed}`,
        seed: runSpec.input.seed,
      });
      const createdIds = [];
      for (const candidate of run.accepted) {
        const flat = candidateToFlat(candidate, run.input, { presetFlat: presetDefaults('myriadArctic') });
        const name = `${candidate.width}×${candidate.height} ${runSpec.label} · ${candidate.familyLabel}`;
        const engine = engineFromFlatState(flat, {
          projectId: project.projectId,
          variantId: 'var_pending',
          name,
          revision: 1,
          assetRegistry: assetRegistry(),
        });
        const created = await store.createVariant(project.projectId, { engine, name });
        createdIds.push(created.variantId);
      }
      await store.addDesignRun(project.projectId, designRunSummary(run, createdIds));
      console.log(
        `- ${spec.project} / ${runSpec.label}：合格 ${run.accepted.length} 稿（${run.accepted.map((c) => c.familyLabel).join('、')}），剔除 ${run.rejected.length} 稿`
      );
    }
  }
  console.log(`阶段 04 自动设计样例已写入 ${path.relative(ROOT, DATA_DIR)}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
