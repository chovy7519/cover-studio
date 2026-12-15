#!/usr/bin/env node
// 阶段 01 自动验收：作品集持久化 / 重启恢复 / 多稿管理 / 素材版本 / 写入失败回退 / 路径防护
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineFromPreset, registerAsset, registerBuiltinAssets } from '../src/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4300 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function assert(name, condition, detail = '') {
  record(name, !!condition, condition ? '' : detail || '条件不成立');
  return !!condition;
}

async function request(method, urlPath, { json, raw, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (raw) {
    init.body = raw;
  }
  const res = await fetch(`${BASE}${urlPath}`, init);
  const contentType = res.headers.get('content-type') || '';
  let body = null;
  if (contentType.includes('application/json')) body = await res.json();
  else body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, body, contentType };
}

async function startServer(dataDir) {
  const child = spawn(process.execPath, ['server.mjs', '--port', String(PORT), '--data-dir', dataDir], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return child;
    } catch {
      // 等待端口就绪
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('服务未能启动');
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 2000);
  });
}

async function main() {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-studio-stage01-'));
  registerBuiltinAssets({});
  let server = await startServer(dataDir);

  try {
    const health = await request('GET', '/api/health');
    assert('健康检查', health.status === 200 && health.body.formatVersion === 1, JSON.stringify(health.body));

    const index = await request('GET', '/');
    assert('静态首页仍可访问', index.status === 200 && String(index.body).includes('COVER STUDIO'));

    const brand = { name: '大千世界', badge: '3D', kicker: 'MYRIAD // WORLD', scanTag: 'MYRIAD_01_SCAN', watermark: 'MYRIAD' };
    const personal = { author: '风之', authorRole: 'INDIE DEV' };
    const projectRes = await request('POST', '/api/projects', { json: { name: '极北雪岛', brand, personal } });
    const project = projectRes.body.project;
    assert('新建项目', projectRes.status === 201 && project.projectId, JSON.stringify(projectRes.body));

    const releaseRes = await request('POST', `/api/projects/${project.projectId}/releases`, {
      json: { name: '首曝', presetKey: 'myriadArctic' },
    });
    assert('新增发布记录', releaseRes.status === 201 && releaseRes.body.release.releaseId);

    const engineBase = engineFromPreset('myriadArctic', {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: 'A稿',
      brand,
      personal,
    });
    const createdRes = await request('POST', `/api/projects/${project.projectId}/variants`, {
      json: { name: 'A稿', engine: engineBase },
    });
    const variantA = createdRes.body.engine;
    assert(
      '新建稿件（预设副本带入品牌与素材）',
      createdRes.status === 201 && variantA.variantId && variantA.assets.length >= 3,
      JSON.stringify(createdRes.body).slice(0, 300)
    );
    assert('工程格式版本落盘', variantA.format === 'cover-studio.engine' && variantA.formatVersion === 1);
    assert(
      '画幅、种子、节点 ID 已落盘',
      variantA.aspects['3:4'].width === 1200 &&
        variantA.aspects['3:4'].seed === undefined &&
        variantA.seed === 2026 &&
        variantA.aspects['3:4'].slots.every((slot) => /^node_/.test(slot.nodeId))
    );

    // 修改标题并保存 → revision +1
    const edited = JSON.parse(JSON.stringify(variantA));
    edited.aspects['3:4'].text.titleLine2 = '3D 极北雪岛（改稿）';
    const save1 = await request('PUT', `/api/projects/${project.projectId}/variants/${variantA.variantId}`, {
      json: { engine: edited, baseRevision: variantA.revision },
    });
    assert('保存稿件 revision 递增', save1.status === 200 && save1.body.revision === variantA.revision + 1, JSON.stringify(save1.body));

    const readBack = await request('GET', `/api/projects/${project.projectId}/variants/${variantA.variantId}`);
    assert(
      '重开读到修改后的文案',
      readBack.body.engine.aspects['3:4'].text.titleLine2 === '3D 极北雪岛（改稿）'
    );

    // 复制成 B 稿并上传素材
    const dupRes = await request('POST', `/api/projects/${project.projectId}/variants/${variantA.variantId}/duplicate`, {
      json: { name: 'B稿' },
    });
    const variantB = dupRes.body.engine;
    assert('复制稿件', dupRes.status === 201 && variantB.variantId !== variantA.variantId && variantB.name === 'B稿');

    const uploadRes = await request('POST', `/api/projects/${project.projectId}/assets?kind=upload&filename=shop-spin.png`, {
      raw: PNG_1X1,
      headers: { 'Content-Type': 'image/png' },
    });
    const asset = uploadRes.body.asset;
    assert(
      '上传图片按素材目录落盘并解析尺寸',
      uploadRes.status === 201 && asset.path.startsWith(`assets/${asset.assetId}/`) && asset.width === 1 && asset.height === 1,
      JSON.stringify(asset)
    );
    const assetFile = path.join(dataDir, 'projects', project.projectId, asset.path);
    const assetStat = await fs.stat(assetFile).catch(() => null);
    assert('素材文件真实存在于作品集目录', !!assetStat?.isFile());

    const media = await request('GET', `/media/${project.projectId}/${asset.path}`);
    assert('素材可通过 /media 读取', media.status === 200 && media.contentType === 'image/png' && media.body.length === PNG_1X1.length);

    const traversal = await request('GET', `/media/${project.projectId}/variants/${variantA.variantId}/draft.json`);
    assert('媒体通道拒绝读取工程 JSON', traversal.status === 404 || traversal.status === 403, `status=${traversal.status}`);
    const traversal2 = await request('GET', `/media/${project.projectId}/..%2F..%2F..%2Fpackage.json`);
    assert('媒体通道拒绝路径穿越', [400, 403, 404].includes(traversal2.status), `status=${traversal2.status}`);
    const staticData = await request('GET', `/portfolio/projects/${project.projectId}/project.json`);
    assert('静态托管不暴露作品集 JSON', staticData.status === 403 || staticData.status === 404, `status=${staticData.status}`);

    // B 稿替换首图与新头像 + 新标题
    const avatarUpload = await request('POST', `/api/projects/${project.projectId}/assets?kind=avatar&filename=fengzhi.png`, {
      raw: PNG_1X1,
      headers: { 'Content-Type': 'image/png' },
    });
    const avatarAsset = avatarUpload.body.asset;
    registerAsset(asset);
    registerAsset(avatarAsset);

    const engineB = JSON.parse(JSON.stringify(variantB));
    engineB.assets.push(
      { ...asset, kind: 'upload', createdAt: new Date().toISOString() },
      { ...avatarAsset, kind: 'avatar', createdAt: new Date().toISOString() }
    );
    const aspectB = engineB.aspects['3:4'];
    aspectB.slots[0] = { ...aspectB.slots[0], assetId: asset.assetId, version: asset.version, builtinId: null };
    aspectB.text.titleLine1 = 'B 稿：';
    aspectB.text.titleLine2 = '换个封面试试';
    engineB.avatar = { ...engineB.avatar, assetId: avatarAsset.assetId, version: avatarAsset.version };
    const save2 = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: engineB, baseRevision: variantB.revision },
    });
    assert('B 稿保存新图/新头像/新标题', save2.status === 200 && save2.body.revision === 2, JSON.stringify(save2.body));

    // 横竖双画幅：从 3:4 派生 16:9
    const withLandscape = JSON.parse(JSON.stringify(engineB));
    withLandscape.aspects['16:9'] = JSON.parse(JSON.stringify(withLandscape.aspects['3:4']));
    withLandscape.aspects['16:9'].width = 1920;
    withLandscape.aspects['16:9'].height = 1080;
    withLandscape.aspects['16:9'].slots[0].zoom = 1.32;
    withLandscape.activeAspect = '3:4';
    const save3 = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: withLandscape, baseRevision: 2 },
    });
    assert('同一稿派生横竖画幅', save3.status === 200 && save3.body.revision === 3);

    const aspectRead = await request('GET', `/api/projects/${project.projectId}/variants/${variantB.variantId}`);
    const savedAspects = aspectRead.body.engine.aspects;
    assert(
      '横竖画幅各自的裁切参数独立保存',
      savedAspects['3:4'].width === 1200 &&
        savedAspects['16:9'].width === 1920 &&
        savedAspects['16:9'].slots[0].zoom === 1.32 &&
        savedAspects['3:4'].slots[0].zoom !== 1.32
    );

    // 重启服务：工程、素材、缩略图都应恢复
    await stopServer(server);
    server = await startServer(dataDir);
    const afterRestart = await request('GET', `/api/projects/${project.projectId}/variants/${variantB.variantId}`);
    assert(
      '重启服务后重新打开稿件',
      afterRestart.status === 200 &&
        afterRestart.body.engine.revision === 3 &&
        afterRestart.body.engine.aspects['3:4'].text.titleLine1 === 'B 稿：'
    );
    const mediaAfterRestart = await request('GET', `/media/${project.projectId}/${asset.path}`);
    assert('重启后素材仍然可读', mediaAfterRestart.status === 200);
    const portfolio = await request('GET', '/api/portfolio');
    const projectSummary = portfolio.body.projects.find((p) => p.projectId === project.projectId);
    assert(
      '作品集列出项目与多稿',
      projectSummary?.variants.length === 2 &&
        projectSummary.variants.some((v) => v.name === 'A稿') &&
        projectSummary.variants.some((v) => v.name === 'B稿')
    );

    // 缺图：删除素材文件，媒体读取 404（客户端据此标记缺图并可重新指定）
    await fs.rm(assetFile, { force: true });
    const missingMedia = await request('GET', `/media/${project.projectId}/${asset.path}`);
    assert('素材缺失可被定位（404）', missingMedia.status === 404);

    // 写入失败：锁定 revisions 目录，保存失败但保留上一次成功版本
    const revisionDir = path.join(dataDir, 'projects', project.projectId, 'variants', variantB.variantId, 'revisions');
    await fs.chmod(revisionDir, 0o500);
    const failing = JSON.parse(JSON.stringify(afterRestart.body.engine));
    failing.aspects['3:4'].text.titleLine2 = '这次保存应当失败';
    const failRes = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: failing, baseRevision: 3 },
    });
    const afterFail = await request('GET', `/api/projects/${project.projectId}/variants/${variantB.variantId}`);
    assert('写入失败返回错误', failRes.status >= 500, `status=${failRes.status}`);
    assert(
      '写入失败保留上一次成功版本',
      afterFail.body.engine.revision === 3 && afterFail.body.engine.aspects['3:4'].text.titleLine2 !== '这次保存应当失败'
    );
    await fs.chmod(revisionDir, 0o700);
    const retry = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: failing, baseRevision: 3 },
    });
    assert('重试保存成功', retry.status === 200 && retry.body.revision === 4);

    // 非法引用会被拒绝，不写坏工程
    const invalid = JSON.parse(JSON.stringify(failing));
    invalid.aspects['3:4'].slots[0].assetId = 'ast_ghost0001';
    invalid.aspects['3:4'].slots[0].version = 99;
    const invalidRes = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: invalid, baseRevision: 4 },
    });
    assert('引用不存在的素材被拒绝', invalidRes.status === 422, `status=${invalidRes.status}`);

    // 素材版本：同一 assetId 追加新版本，旧稿仍固定引用保存时的版本
    const probeV1 = (
      await request('POST', `/api/projects/${project.projectId}/assets?kind=upload&filename=probe.png`, {
        raw: PNG_1X1,
        headers: { 'Content-Type': 'image/png' },
      })
    ).body.asset;
    const pinned = JSON.parse(JSON.stringify(failing));
    pinned.assets.push({ ...probeV1, kind: 'upload' });
    pinned.aspects['3:4'].slots[0] = {
      ...pinned.aspects['3:4'].slots[0],
      assetId: probeV1.assetId,
      version: probeV1.version,
      builtinId: null,
    };
    const pinSave = await request('PUT', `/api/projects/${project.projectId}/variants/${variantB.variantId}`, {
      json: { engine: pinned, baseRevision: 4 },
    });
    assert('写入固定素材版本的稿件', pinSave.status === 200, JSON.stringify(pinSave.body));
    const probeV2 = (
      await request('POST', `/api/projects/${project.projectId}/assets?kind=upload&assetId=${probeV1.assetId}`, {
        raw: PNG_1X1,
        headers: { 'Content-Type': 'image/png' },
      })
    ).body.asset;
    assert('同一素材追加新版本', probeV2.assetId === probeV1.assetId && probeV2.version === 2, JSON.stringify(probeV2));
    const pinnedRead = await request('GET', `/api/projects/${project.projectId}/variants/${variantB.variantId}`);
    const pinnedSlot = pinnedRead.body.engine.aspects['3:4'].slots[0];
    assert('旧稿仍固定引用保存时的素材版本', pinnedSlot.version === 1 && pinnedSlot.assetId === probeV1.assetId);
    const mediaV1 = await request('GET', `/media/${project.projectId}/${probeV1.path}`);
    const mediaV2 = await request('GET', `/media/${project.projectId}/${probeV2.path}`);
    assert('素材新旧版本都可回读', mediaV1.status === 200 && mediaV2.status === 200);
  } finally {
    await stopServer(server);
    await fs.rm(dataDir, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n阶段 01 自动验收：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    console.error('未通过：');
    failed.forEach((f) => console.error(` - ${f.name}: ${f.detail}`));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
