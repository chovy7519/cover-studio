#!/usr/bin/env node
// 阶段 01 浏览器实测：作品集打开/保存/重开、重启恢复、缺图提示、预设基准导出
// 需要本机可用的 Chrome/Chromium（可通过 CHROME_PATH 指定），默认无头模式运行。
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.COVER_STUDIO_BROWSER_PORT) || 4390;
const CDP_PORT = PORT + 7;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'exports/stage01');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

async function resolveChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) return candidate;
  }
  return null;
}
const BASE_DIR = path.join(ROOT, 'exports/baseline');
const DATA_COPY = '/tmp/cover-studio-stage01-copy';
// 主实测在副本上跑：仓库内 portfolio/ 只作为基线，不被测试改写修订号
const DATA_RUN = '/tmp/cover-studio-stage01-run';
// 越界写入测试用的目录外落点（在数据根之外，检查服务端没有把文件写出来）
const COPY_ESCAPE_DIR = '/tmp/cover-studio-stage01-escape';

const results = [];
const evidence = {};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeout = 20000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await sleep(200);
  }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ''}`);
}

function startServer(dataDir = null, port = PORT) {
  const args = ['server.mjs', '--port', String(port)];
  if (dataDir) args.push('--data-dir', dataDir);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  return child;
}

async function stop(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 2500);
  });
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { retry = true } = {}) {
    try {
      const res = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (res.exceptionDetails) {
        const text = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
        throw new Error(text);
      }
      return res.result.value;
    } catch (err) {
      if (retry && /context|destroyed|Cannot find/i.test(err.message)) {
        await sleep(300);
        return this.evaluate(expression, { retry: false });
      }
      throw err;
    }
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
  }

  async screenshot(file) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(file, Buffer.from(res.data, 'base64'));
  }
}

async function waitReady(cdp) {
  await waitFor(() => cdp.evaluate('window.__coverStudioReady === true'), '工作台初始化');
}

async function getPortfolio() {
  const res = await fetch(`${BASE}/api/portfolio`);
  return res.json();
}

function dataUrlToBuffer(dataUrl) {
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

function pngSize(buffer) {
  if (buffer.slice(1, 4).toString() !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function main() {
  const chromeBin = await resolveChrome();
  if (!chromeBin) {
    console.log('SKIP 未找到 Chrome/Chromium，可用 CHROME_PATH 指定后重跑 npm run test:browser');
    return;
  }
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  await fs.mkdir(BASE_DIR, { recursive: true });
  await fs.mkdir(path.join(ROOT, 'baseline'), { recursive: true });
  await fs.rm(DATA_COPY, { recursive: true, force: true });
  await fs.rm(DATA_RUN, { recursive: true, force: true });
  await fs.cp(path.join(ROOT, 'portfolio'), DATA_RUN, { recursive: true });

  let server = startServer(DATA_RUN);
  await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '本地服务就绪');

  const profileDir = '/tmp/cover-studio-chrome-profile';
  await fs.rm(profileDir, { recursive: true, force: true });
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1680,1100',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  chrome.stderr.on('data', () => {});

  let cdp;
  try {
    const wsUrl = await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await res.json();
      return list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    }, 'Chrome DevTools 就绪');
    cdp = new Cdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1680, height: 1100, deviceScaleFactor: 1, mobile: false });

    // ── 1. 预设副本仍可直达 ─────────────────────────────────────
    await cdp.navigate(`${BASE}/?preset=myriadArctic`);
    await waitReady(cdp);
    const boot = await cdp.evaluate('coverStudio.getDraftInfo()');
    assert('?preset= 直达仍为未入作品集的预设副本', boot.hasDraft === false, JSON.stringify(boot));
    const projectNames = await cdp.evaluate(
      `[...document.querySelectorAll('#portfolioPanel .pf-project-name')].map((el) => el.textContent)`
    );
    assert(
      '作品集侧栏列出阶段 01 样例项目',
      projectNames.includes('极北雪岛') && projectNames.includes('爪爪网球'),
      JSON.stringify(projectNames)
    );
    evidence.projects = projectNames;

    // ── 2. 五套预设基准（参数 + 导出图）──────────────────────────
    const baseline = {};
    const keys = ['myriadArctic', 'xhsTriptych', 'endfieldHero', 'xhsHeroSlices', 'douyinTech'];
    for (const key of keys) {
      const dataUrl = await cdp.evaluate(
        `(async () => { coverStudio.setPreset('${key}'); await new Promise((r) => setTimeout(r, 350)); return coverStudio.exportDataUrl(); })()`
      );
      const state = await cdp.evaluate('coverStudio.getState()');
      const buffer = dataUrlToBuffer(dataUrl);
      await fs.writeFile(path.join(BASE_DIR, `${key}.png`), buffer);
      baseline[key] = { width: state.width, height: state.height, layout: state.layout, seed: state.seed, state };
      assert(`预设 ${key} 导出基准图`, buffer.length > 20000 && state.width > 0, `bytes=${buffer.length}`);
    }
    await fs.writeFile(
      path.join(ROOT, 'baseline/presets.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), presets: baseline }, null, 2)}\n`
    );
    evidence.presetBaseline = Object.fromEntries(
      Object.entries(baseline).map(([k, v]) => [k, { size: `${v.width}x${v.height}`, layout: v.layout, seed: v.seed }])
    );
    evidence.baselineBytes = Object.fromEntries(
      Object.entries(baseline).map(([k, v]) => [k, v.width + 'x' + v.height])
    );
    assert(
      '预设基准表包含五套预设的原尺寸与参数',
      Object.keys(baseline).length === 5 && Object.values(baseline).every((v) => v.state.width === v.width && v.state.height === v.height && v.state.layout === v.layout),
      JSON.stringify(evidence.presetBaseline)
    );

    // 导出命名 + 辅助线：导出文件带项目/稿件/画幅/像素名，画面有辅助线时导出仍不带辅助线
    const cleanHash = sha(dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()')));
    // 辅助线前后对比：先存关闭态画布，再开启辅助线截图，最后在页面内拼成对照图
    const guidesOffUrl = await cdp.evaluate(`(() => {
      const c = document.getElementById('posterCanvas');
      const o = document.createElement('canvas');
      o.width = c.width; o.height = c.height;
      o.getContext('2d').drawImage(c, 0, 0);
      window.__guidesOff = o;
      return o.toDataURL('image/png');
    })()`);
    await fs.writeFile(path.join(OUT, '辅助线-关闭.png'), dataUrlToBuffer(guidesOffUrl));
    await cdp.evaluate(`(() => { const el = document.getElementById('safeZoneToggle'); el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(300);
    await cdp.screenshot(path.join(OUT, 'app-safezone-on.png'));
    const guidesOnUrl = await cdp.evaluate(`(() => { const c = document.getElementById('posterCanvas'); const o = document.createElement('canvas'); o.width = c.width; o.height = c.height; o.getContext('2d').drawImage(c, 0, 0); return o.toDataURL('image/png'); })()`);
    await fs.writeFile(path.join(OUT, '辅助线-开启.png'), dataUrlToBuffer(guidesOnUrl));
    const guideCompareUrl = await cdp.evaluate(`(() => {
      const off = window.__guidesOff;
      const on = new Image();
      return new Promise((resolve) => {
        on.onload = () => {
          const cellW = 560;
          const scale = cellW / off.width;
          const cellH = Math.round(off.height * scale);
          const pad = 24, labelH = 38;
          const out = document.createElement('canvas');
          out.width = pad * 2 + cellW * 2 + pad;
          out.height = pad * 2 + cellH + labelH;
          const ctx = out.getContext('2d');
          ctx.fillStyle = '#0b1117';
          ctx.fillRect(0, 0, out.width, out.height);
          ctx.drawImage(off, pad, pad + labelH, cellW, cellH);
          ctx.drawImage(on, pad * 2 + cellW, pad + labelH, cellW, cellH);
          ctx.fillStyle = '#cbd5e1';
          ctx.font = '600 20px "Noto Sans CJK SC", sans-serif';
          ctx.fillText('辅助线关闭（导出基准）', pad + 4, pad + 26);
          ctx.fillText('辅助线开启（导出仍无辅助线）', pad * 2 + cellW + 4, pad + 26);
          resolve(out.toDataURL('image/png'));
        };
        on.src = '${guidesOnUrl}';
      });
    })()`);
    await fs.writeFile(path.join(OUT, '辅助线-前后对比.png'), dataUrlToBuffer(guideCompareUrl));
    const guideScreenshotDiff = sha(dataUrlToBuffer(guidesOffUrl)) !== sha(dataUrlToBuffer(guidesOnUrl)) ? 1 : 0;
    const withGuideHash = sha(dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()')));
    await cdp.evaluate(`(() => { const el = document.getElementById('safeZoneToggle'); el.checked = false; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(200);
    assert(
      '画面显示辅助线时导出图仍无辅助线（与关闭辅助线时逐像素一致）',
      cleanHash === withGuideHash && guideScreenshotDiff === 1,
      `clean=${cleanHash.slice(0, 10)} guide=${withGuideHash.slice(0, 10)} screenDiff=${guideScreenshotDiff}`
    );

    const reopenUrl = await cdp.evaluate(
      `(async () => { coverStudio.setPreset('myriadArctic'); await new Promise((r) => setTimeout(r, 350)); return coverStudio.exportDataUrl(); })()`
    );
    const reopenState = await cdp.evaluate('coverStudio.getState()');
    const baselineBuf = await fs.readFile(path.join(BASE_DIR, 'myriadArctic.png'));
    assert(
      '再次打开同一预设与基准一致',
      sha(dataUrlToBuffer(reopenUrl)) === sha(baselineBuf) &&
        JSON.stringify(reopenState) === JSON.stringify(baseline.myriadArctic.state),
      '重新打开 myriadArctic 后参数或导出图与基准不一致'
    );

    // ── 3. 打开 B 稿（换图/换头像/改标题）──────────────────────
    const portfolio = await getPortfolio();
    const arctic = portfolio.projects.find((p) => p.name === '极北雪岛');
    const paw = portfolio.projects.find((p) => p.name === '爪爪网球');
    const variantB = arctic.variants.find((v) => v.name.includes('B稿'));
    const variantA = arctic.variants.find((v) => v.name.includes('A稿'));
    const variantPaw = paw.variants[0];
    evidence.ids = { arctic: arctic.projectId, paw: paw.projectId, A: variantA.variantId, B: variantB.variantId, pawV: variantPaw.variantId };

    await cdp.evaluate(`coverStudio.openVariant('${arctic.projectId}', '${variantB.variantId}')`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantB.variantId, 'B 稿打开');
    const bState = await cdp.evaluate('coverStudio.getState()');
    assert('B 稿带入上传的新首图', bState.slots[0].kind === 'upload' && !!bState.slots[0].assetId, JSON.stringify(bState.slots[0]));
    assert('B 稿带入新头像素材', !!bState.avatar.assetId && !bState.avatar.missing, JSON.stringify(bState.avatar));
    assert('B 稿标题为改稿文案', bState.titleLine2.includes('滑翔记'), bState.titleLine2);
    const downloadName = await cdp.evaluate(`(() => {
      const original = HTMLAnchorElement.prototype.click;
      let name = '';
      HTMLAnchorElement.prototype.click = function () { name = this.getAttribute('download') || ''; };
      document.getElementById('exportBtn').click();
      HTMLAnchorElement.prototype.click = original;
      return name;
    })()`);
    assert(
      '导出文件命名含项目/稿件/画幅/像素尺寸且为 PNG',
      /\.png$/.test(downloadName) && downloadName.includes('极北雪岛') && downloadName.includes('B稿') && downloadName.includes(`${bState.width}x${bState.height}`),
      downloadName
    );
    evidence.exportName = downloadName;
    const missingNotes = await cdp.evaluate('document.querySelectorAll(".missing-note:not(.hidden)").length');
    assert('B 稿打开后没有缺图提示', missingNotes === 0, `count=${missingNotes}`);

    // 画幅切换：16:9 使用独立构图，切回 3:4 恢复原构图
    await cdp.evaluate(`(() => { const el = document.getElementById('aspectSelect'); el.value = '1920x1080'; el.onchange({ target: el }); })()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().width')) === 1920, '切换到 16:9');
    const landscapeState = await cdp.evaluate('coverStudio.getState()');
    assert(
      '16:9 使用保存过的横版构图与文案',
      landscapeState.layout === 'heroSlices' && landscapeState.titleLine1 === '横版：' && landscapeState.slots[0].zoom === 1.28,
      JSON.stringify({ layout: landscapeState.layout, l1: landscapeState.titleLine1, zoom: landscapeState.slots[0].zoom })
    );
    const dirtyAfterSwitch = await cdp.evaluate('coverStudio.getStatus().state');
    assert('切换画幅后显示未保存', dirtyAfterSwitch === 'dirty', dirtyAfterSwitch);
    await cdp.evaluate(`(() => { const el = document.getElementById('aspectSelect'); el.value = '1200x1600'; el.onchange({ target: el }); })()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().width')) === 1200, '切回 3:4');
    const backState = await cdp.evaluate('coverStudio.getState()');
    assert(
      '切回 3:4 回到上次的竖版构图',
      backState.titleLine1 === bState.titleLine1 && backState.slots[0].zoom === bState.slots[0].zoom,
      JSON.stringify({ l1: backState.titleLine1, zoom: backState.slots[0].zoom })
    );
    await cdp.screenshot(path.join(OUT, 'app-open-B.png'));

    // 9:16 画幅：切换后导出 1080×1920，并在 B 稿保留独立 9:16 构图
    await cdp.evaluate(`(() => { const el = document.getElementById('aspectSelect'); el.value = '1080x1920'; el.onchange({ target: el }); })()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().width')) === 1080, '切换到 9:16');
    const portraitState = await cdp.evaluate('coverStudio.getState()');
    const portraitBuf = dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()'));
    const portraitSize = pngSize(portraitBuf);
    await fs.writeFile(path.join(OUT, 'B-9x16.png'), portraitBuf);
    await cdp.screenshot(path.join(OUT, 'app-9x16.png'));
    assert(
      '9:16 画幅导出为 1080×1920 的非空白 PNG',
      portraitSize?.width === 1080 && portraitSize?.height === 1920 && portraitBuf.length > 50000,
      JSON.stringify({ size: portraitSize, bytes: portraitBuf.length })
    );
    evidence.portrait916 = { size: portraitSize, bytes: portraitBuf.length, layout: portraitState.layout };
    await cdp.evaluate(`(() => { const el = document.getElementById('aspectSelect'); el.value = '1200x1600'; el.onchange({ target: el }); })()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().width')) === 1200, '切回 3:4');

    const beforeUrl = await cdp.evaluate('coverStudio.exportDataUrl()');
    const beforeBuf = dataUrlToBuffer(beforeUrl);
    await fs.writeFile(path.join(OUT, 'B-before-restart.png'), beforeBuf);
    assert('B 稿导出图非空白', beforeBuf.length > 50000, `bytes=${beforeBuf.length}`);

    // ── 4. 保存并生成缩略图 ────────────────────────────────────
    const saved = await cdp.evaluate('(async () => { await coverStudio.save(); return coverStudio.getDraftInfo(); })()');
    assert('保存后 revision 递增', saved.revision >= 3, JSON.stringify(saved));
    await sleep(600);
    const withThumb = await getPortfolio();
    const bCard = withThumb.projects.find((p) => p.projectId === arctic.projectId).variants.find((v) => v.variantId === variantB.variantId);
    assert('稿件缩略图已生成', !!bCard.thumbUrl, JSON.stringify(bCard));
    evidence.thumbUrl = bCard.thumbUrl;

    // ── 5. 刷新页面自动恢复上次打开的稿 ─────────────────────────
    await cdp.navigate(BASE);
    await waitReady(cdp);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantB.variantId, '刷新后恢复 B 稿');
    assert('刷新页面自动回到上次打开的稿', true);

    // ── 6. 重启服务后依次重开三稿 ──────────────────────────────
    await stop(server);
    server = startServer(DATA_RUN);
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '重启后的本地服务');
    await cdp.navigate(`${BASE}/?variant=${arctic.projectId}:${variantB.variantId}`);
    await waitReady(cdp);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantB.variantId, '重启后重开 B 稿');
    const afterState = await cdp.evaluate('coverStudio.getState()');
    assert('重启后 B 稿标题/素材/头像仍在', afterState.titleLine2 === bState.titleLine2 && afterState.slots[0].assetId === bState.slots[0].assetId && afterState.avatar.assetId === bState.avatar.assetId);
    const afterUrl = await cdp.evaluate('coverStudio.exportDataUrl()');
    const afterBuf = dataUrlToBuffer(afterUrl);
    await fs.writeFile(path.join(OUT, 'B-after-restart.png'), afterBuf);
    assert('重启前后导出图一致', sha(beforeBuf) === sha(afterBuf), `before=${sha(beforeBuf).slice(0, 12)} after=${sha(afterBuf).slice(0, 12)}`);

    await cdp.evaluate(`coverStudio.openVariant('${arctic.projectId}', '${variantA.variantId}')`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantA.variantId, '重开 A 稿');
    const aState = await cdp.evaluate('coverStudio.getState()');
    assert(
      'A 稿仍是预设基准（未被 B 稿改动）',
      aState.titleLine2 === '3D 极北雪岛' && aState.slots[0].kind === 'builtin' && aState.titleLine1 === '一个人 + AI 做的',
      JSON.stringify({ l1: aState.titleLine1, l2: aState.titleLine2, kind: aState.slots[0].kind })
    );
    await fs.writeFile(path.join(OUT, 'A-draft.png'), dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()')));

    await cdp.evaluate(`coverStudio.openVariant('${paw.projectId}', '${variantPaw.variantId}')`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantPaw.variantId, '重开爪爪网球稿');
    const pawState = await cdp.evaluate('coverStudio.getState()');
    assert(
      '换项目后没有继承雪岛的图与品牌',
      pawState.topLeftTitle === '爪爪网球' && pawState.watermark === 'PAWCOURT' && pawState.slots.every((s) => s.kind === 'builtin'),
      JSON.stringify({ brand: pawState.topLeftTitle, slotKinds: pawState.slots.map((s) => s.kind) })
    );
    await fs.writeFile(path.join(OUT, 'pawcourt-draft.png'), dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()')));

    // ── 6.1 xhsTriptych 三屏稿重开：预设、三屏槽位与导出保持 ──────
    const pawPng = dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()'));
    await cdp.navigate(`${BASE}/?variant=${paw.projectId}:${variantPaw.variantId}`);
    await waitReady(cdp);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantPaw.variantId, '重新加载 xhsTriptych 稿');
    const xhsReopen = await cdp.evaluate('({ state: coverStudio.getState(), draft: coverStudio.getDraftInfo() })');
    const xhsReopenPng = dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()'));
    assert(
      'xhsTriptych 三屏稿重开：预设/三屏槽位/导出与重开前一致',
      xhsReopen.state.presetKey === 'xhsTriptych' && xhsReopen.state.slots.length >= 3 && sha(xhsReopenPng) === sha(pawPng),
      JSON.stringify({ preset: xhsReopen.state.presetKey, slots: xhsReopen.state.slots.length })
    );
    evidence.xhsTriptych = { preset: xhsReopen.state.presetKey, slots: xhsReopen.state.slots.length, size: `${xhsReopen.state.width}x${xhsReopen.state.height}`, exportHash: sha(xhsReopenPng).slice(0, 12) };
    await fs.writeFile(path.join(OUT, 'xhsTriptych-重开.png'), xhsReopenPng);

    // ── 7. 依次打开并保存所有稿件，补齐缩略图 ────────────────
    const freshPortfolio = await getPortfolio();
    for (const project of freshPortfolio.projects) {
      for (const variant of project.variants) {
        await cdp.evaluate(
          `(async () => { await coverStudio.openVariant('${project.projectId}', '${variant.variantId}'); await coverStudio.save(); })()`
        );
        await sleep(250);
      }
    }
    const thumbPortfolio = await getPortfolio();
    const thumbs = thumbPortfolio.projects.flatMap((p) => p.variants.map((v) => v.thumbUrl));
    assert('所有样例稿都有缩略图入口', thumbs.length >= 3 && thumbs.every(Boolean), JSON.stringify(thumbs));

    await cdp.evaluate(`coverStudio.openVariant('${paw.projectId}', '${variantPaw.variantId}')`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantPaw.variantId, '回到爪爪网球稿');
    await cdp.screenshot(path.join(OUT, 'app-portfolio.png'));

    // ── 7. 画幅切换后回到上次构图（B 稿 3:4 → 16:9 → 3:4）──────
    const aspectBack = await cdp.evaluate(`(async () => {
      const engine = await (await fetch('/api/projects/${arctic.projectId}/variants/${variantB.variantId}')).json();
      return Object.keys(engine.engine.aspects);
    })()`);
    assert('B 稿保存了横竖两个画幅版本', aspectBack.includes('3:4') && aspectBack.includes('16:9'), JSON.stringify(aspectBack));

    // ── 8. 测试副本：缺图与空白品牌 ────────────────────────────
    await stop(server);
    await fs.rm(DATA_COPY, { recursive: true, force: true });
    await fs.cp(path.join(ROOT, 'portfolio'), DATA_COPY, { recursive: true });
    const bEngineRaw = JSON.parse(await fs.readFile(path.join(DATA_COPY, 'projects', arctic.projectId, 'variants', variantB.variantId, 'draft.json'), 'utf8'));
    const uploadRef = bEngineRaw.assets.find((asset) => asset.kind === 'upload');
    await fs.rm(path.join(DATA_COPY, 'projects', arctic.projectId, uploadRef.path), { force: true });
    server = startServer(DATA_COPY);
    await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '测试副本服务');

    await cdp.navigate(`${BASE}/?variant=${arctic.projectId}:${variantB.variantId}`);
    await waitReady(cdp);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantB.variantId, '测试副本打开 B 稿');
    const missingState = await cdp.evaluate('({ info: coverStudio.getDraftInfo(), slot: coverStudio.getState().slots[0] })');
    assert(
      '测试副本缺图：标记缺失并定位到具体画面槽',
      missingState.info.missing.length > 0 && missingState.slot.missing === true,
      JSON.stringify(missingState)
    );
    const missingNoteVisible = await cdp.evaluate('document.querySelectorAll("#slotControls .missing-note").length');
    assert('缺图提示显示在画面槽内并可重新指定', missingNoteVisible > 0, `count=${missingNoteVisible}`);
    await cdp.screenshot(path.join(OUT, 'app-missing-asset.png'));

    // 重新指定本地文件（CDP 设置 file input），缺图标记应消失
    await cdp.send('DOM.enable');
    const doc = await cdp.send('DOM.getDocument', { depth: 1 });
    const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#slotControls [data-upload="0"]' });
    await cdp.send('DOM.setFileInputFiles', {
      nodeId: node.nodeId,
      files: [path.join(ROOT, 'assets/stills/myriad-xmas.png')],
    });
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().slots[0].missing')) === false, '缺图重新指定');
    const replaced = await cdp.evaluate('coverStudio.getState().slots[0]');
    assert('重新指定文件后缺图标记消失并指向新素材', replaced.kind === 'upload' && replaced.missing === false, JSON.stringify(replaced));
    const notesAfter = await cdp.evaluate('document.querySelectorAll("#slotControls .missing-note").length');
    assert('重新指定后缺图提示消失', notesAfter === 0, `count=${notesAfter}`);

    // ── 8.1 素材版本回溯：重新指定追加新版本，旧版本文件仍在 ─────
    const assetMetaPath = path.join(DATA_COPY, 'projects', arctic.projectId, 'assets', uploadRef.assetId, 'meta.json');
    const assetMeta = JSON.parse(await fs.readFile(assetMetaPath, 'utf8'));
    assert(
      '重新指定同一素材追加 v2 并保留版本清单',
      replaced.assetId === uploadRef.assetId && assetMeta.versions.length === 2 && assetMeta.versions[1].version === 2,
      JSON.stringify({ assetId: uploadRef.assetId, replaced: replaced.assetId, versions: assetMeta.versions.map((v) => v.version) })
    );
    const mainMeta = JSON.parse(await fs.readFile(path.join(ROOT, 'portfolio/projects', arctic.projectId, 'assets', uploadRef.assetId, 'meta.json'), 'utf8'));
    const firstVersion = mainMeta.versions[0];
    const firstVersionBuf = await fs.readFile(path.join(ROOT, 'portfolio/projects', arctic.projectId, firstVersion.path));
    const secondVersion = assetMeta.versions[1];
    const secondVersionRes = await fetch(`${BASE}/media/${arctic.projectId}/${secondVersion.path}?v=${secondVersion.version}`);
    assert(
      '素材版本可回溯：v1 原始文件仍在且可读，v2 可经 /media 取回',
      mainMeta.versions.length >= 1 && firstVersionBuf.length > 1000 && secondVersionRes.ok,
      JSON.stringify({ v1: firstVersion.path, v1Bytes: firstVersionBuf.length, v2: secondVersion.path, v2Ok: secondVersionRes.ok })
    );
    evidence.assetVersions = { assetId: uploadRef.assetId, versions: mainMeta.versions.map((v) => ({ version: v.version, path: v.path, bytes: v.width + 'x' + v.height })), copyVersions: assetMeta.versions.map((v) => v.version) };


    // 保存失败与重试（测试副本锁定修订目录）
    const copyRevisionDir = path.join(DATA_COPY, 'projects', arctic.projectId, 'variants', variantB.variantId, 'revisions');
    const draftPath = path.join(DATA_COPY, 'projects', arctic.projectId, 'variants', variantB.variantId, 'draft.json');
    const draftBefore = await fs.readFile(draftPath, 'utf8');
    const revisionsBefore = (await fs.readdir(copyRevisionDir)).sort().join(',');
    await fs.chmod(copyRevisionDir, 0o500);
    const failedSave = await cdp.evaluate('(async () => { await coverStudio.save(); return coverStudio.getStatus(); })()');
    assert('保存失败时界面状态为失败', failedSave.state === 'error', JSON.stringify(failedSave));
    const chip = await cdp.evaluate('({ text: document.getElementById("saveChip").textContent, state: document.getElementById("saveChip").dataset.state })');
    assert('保存失败在界面显示并可点击重试', chip.state === 'error' && chip.text.includes('保存失败'), JSON.stringify(chip));
    await cdp.screenshot(path.join(OUT, 'app-save-failed.png'));
    const draftAfter = await fs.readFile(draftPath, 'utf8');
    const revisionsAfter = (await fs.readdir(copyRevisionDir)).sort().join(',');
    assert(
      '保存失败时磁盘上保留上一版工程（草稿与修订目录不变）',
      draftBefore === draftAfter && revisionsBefore === revisionsAfter,
      JSON.stringify({ revisionsBefore, revisionsAfter, sameDraft: draftBefore === draftAfter })
    );
    evidence.saveFailure = { revisionsBefore, revisionsAfter, status: failedSave, chip };
    await fs.chmod(copyRevisionDir, 0o700);
    await cdp.evaluate('document.getElementById("saveChip").click()');
    await waitFor(async () => (await cdp.evaluate('coverStudio.getStatus().state')) === 'saved', '重试保存成功');
    assert('点击状态条重试后保存成功', true);

    // 越界写入/读取：非法 id 与 .. 路径必须被服务端拒绝，且不产生落盘文件
    const escapeMarker = path.join(COPY_ESCAPE_DIR, 'escape.json');
    await fs.rm(COPY_ESCAPE_DIR, { recursive: true, force: true });
    await fs.mkdir(COPY_ESCAPE_DIR, { recursive: true });
    const traversalSave = await fetch(`${BASE}/api/projects/${encodeURIComponent('../' + path.basename(COPY_ESCAPE_DIR))}/variants/var_escape`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ engine: { name: '越界' }, baseRevision: 0 }),
    });
    const traversalCreate = await fetch(`${BASE}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '../../..' + path.basename(COPY_ESCAPE_DIR), presetKey: 'myriadArctic' }),
    });
    const traversalMedia = await fetch(`${BASE}/media/${arctic.projectId}/${encodeURIComponent('../project.json')}`);
    const escapeExists = await fs.stat(escapeMarker).then(() => true).catch(() => false);
    const createdBody = await traversalCreate.json().catch(() => ({}));
    const createdDirName = createdBody.project?.projectId || '';
    assert(
      '越界写入被拒绝：非法 projectId 保存返回 400，且不会有文件落到数据目录外',
      traversalSave.status === 400 && !escapeExists,
      JSON.stringify({ save: traversalSave.status, escapeExists })
    );
    assert(
      '新建项目名里的 ../ 不会逃出数据目录（目录名用安全 ID，仅显示名保留原文）',
      traversalCreate.status === 201 && !escapeExists && /^prj_[a-z0-9]+$/.test(createdDirName),
      JSON.stringify({ create: traversalCreate.status, createdDirName, escapeExists })
    );
    assert('越界读取被拒绝：/media 中的 .. 路径返回 4xx', traversalMedia.status >= 400 && traversalMedia.status < 500, `status=${traversalMedia.status}`);
    evidence.traversal = { save: traversalSave.status, create: traversalCreate.status, media: traversalMedia.status, escapeExists };

    // 侧栏交互：复制、重命名、新增发布记录、换项目再回来（测试副本内执行）
    await cdp.evaluate(`window.prompt = (msg, def) => (window.__promptAnswer || def)`);
    await cdp.evaluate(`document.querySelector('#portfolioPanel .pf-project[data-project="${arctic.projectId}"]').click()`);
    await sleep(250);
    const variantCountBefore = await cdp.evaluate('document.querySelectorAll("#portfolioPanel .pf-variant").length');
    await cdp.evaluate(`(() => {
      const card = [...document.querySelectorAll('#portfolioPanel .pf-variant')].find((el) => el.textContent.includes('B稿'));
      card.querySelector('[data-action="duplicate-variant"]').click();
    })()`);
    await waitFor(
      async () => (await cdp.evaluate('document.querySelectorAll("#portfolioPanel .pf-variant").length')) === variantCountBefore + 1,
      '侧栏复制稿件'
    );
    assert('侧栏复制稿件', true);

    await cdp.evaluate(`window.__promptAnswer = 'B稿 副本（侧栏验收）'`);
    await cdp.evaluate(`(() => {
      const card = [...document.querySelectorAll('#portfolioPanel .pf-variant')].find((el) => el.textContent.includes('副本'));
      card.querySelector('[data-action="rename-variant"]').click();
    })()`);
    await waitFor(
      async () => (await cdp.evaluate(`[...document.querySelectorAll('#portfolioPanel .pf-variant-name')].some((el) => el.textContent === 'B稿 副本（侧栏验收）')`)),
      '侧栏重命名稿件'
    );
    assert('侧栏重命名稿件', true);

    await cdp.evaluate(`window.__promptAnswer = '极北雪岛（侧栏验收改名）'`);
    await cdp.evaluate(`document.querySelector('#portfolioPanel [data-action="rename-project"]').click()`);
    await waitFor(
      async () => (await cdp.evaluate(`[...document.querySelectorAll('#portfolioPanel .pf-project-name')].some((el) => el.textContent === '极北雪岛（侧栏验收改名）')`)),
      '侧栏重命名项目'
    );
    assert('侧栏重命名项目', true);

    await cdp.evaluate(`(() => {
      document.querySelector('#releaseName').value = '侧栏验收发布记录';
      document.querySelector('[data-action="add-release"]').click();
    })()`);
    await waitFor(
      async () => (await cdp.evaluate(`[...document.querySelectorAll('#portfolioPanel .pf-release-name')].some((el) => el.textContent === '侧栏验收发布记录')`)),
      '侧栏新增发布记录'
    );
    assert('侧栏新增发布记录', true);

    const releaseCount = await cdp.evaluate('document.querySelectorAll("#portfolioPanel [data-action=\\"variant-from-release\\"]").length');
    await cdp.evaluate(`document.querySelectorAll('#portfolioPanel [data-action="variant-from-release"]')[${releaseCount - 1}].click()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().hasDraft')) === true, '从发布记录新建稿件');
    const releaseDraft = await cdp.evaluate('coverStudio.getDraftInfo()');
    assert('从发布记录新建并打开稿件', !!releaseDraft.variantName, JSON.stringify(releaseDraft));

    await cdp.evaluate(`document.querySelector('#portfolioPanel .pf-project[data-project="${paw.projectId}"]').click()`);
    await sleep(250);
    const pawCardCount = await cdp.evaluate('document.querySelectorAll("#portfolioPanel .pf-variant").length');
    await cdp.evaluate(`document.querySelector('#portfolioPanel .pf-project[data-project="${arctic.projectId}"]').click()`);
    await sleep(250);
    const arcticCardCount = await cdp.evaluate('document.querySelectorAll("#portfolioPanel .pf-variant").length');
    assert('换项目再回来仍能看到刚才的稿', pawCardCount === 1 && arcticCardCount === variantCountBefore + 2, `paw=${pawCardCount} arctic=${arcticCardCount}`);

    // 空白品牌：新建项目（品牌留空）→ 从发布记录新建稿件
    const blankProject = await (
      await fetch(`${BASE}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '空白品牌测试', brand: {}, personal: { author: '', authorRole: '' } }),
      })
    ).json();
    await fetch(`${BASE}/api/projects/${blankProject.project.projectId}/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '首版', presetKey: 'myriadArctic' }),
    });
    await cdp.navigate(BASE);
    await waitReady(cdp);
    await waitFor(
      async () => (await cdp.evaluate(`[...document.querySelectorAll('#portfolioPanel .pf-project-name')].some((el) => el.textContent === '空白品牌测试')`)),
      '侧栏出现空白品牌项目'
    );
    await cdp.evaluate(`[...document.querySelectorAll('#portfolioPanel .pf-project')].find((el) => el.textContent.includes('空白品牌测试')).click()`);
    await sleep(300);
    await cdp.evaluate(`document.querySelector('#portfolioPanel [data-action="variant-from-release"]').click()`);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().hasDraft')) === true, '空白品牌稿件创建');
    await waitFor(async () => (await cdp.evaluate('coverStudio.getState().topLeftTitle')) === '', '空白品牌生效');
    const blankState = await cdp.evaluate('coverStudio.getState()');
    assert(
      '空白品牌项目的新稿不出现历史项目文字',
      blankState.topLeftTitle === '' && blankState.watermark === '' && blankState.scanTag === '' && blankState.topRightKicker === '',
      JSON.stringify({ title: blankState.topLeftTitle, wm: blankState.watermark, scan: blankState.scanTag, kicker: blankState.topRightKicker })
    );
    await fs.writeFile(path.join(OUT, 'blank-brand-draft.png'), dataUrlToBuffer(await cdp.evaluate('coverStudio.exportDataUrl()')));

    // ── 10. 作品集数据快照：项目 / 发布记录 / 稿件 / 素材版本 ─────
    // 快照读实测副本（含本轮的素材 v2 追加），同时记录仓库基线修订号用于对照
    const dataProjectsRoot = path.join(DATA_COPY, 'projects');
    const projectDirs = (await fs.readdir(dataProjectsRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory());
    const portfolioDump = [];
    for (const dirEntry of projectDirs) {
      const dir = path.join(dataProjectsRoot, dirEntry.name);
      const project = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
      const variants = [];
      const variantRoot = path.join(dir, 'variants');
      for (const variantEntry of (await fs.readdir(variantRoot, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory())) {
        const draft = JSON.parse(await fs.readFile(path.join(variantRoot, variantEntry.name, 'draft.json'), 'utf8'));
        variants.push({
          variantId: draft.variantId || variantEntry.name,
          name: draft.name,
          revision: draft.revision,
          activeAspect: draft.activeAspect,
          aspects: Object.keys(draft.aspects || {}),
          layers: (draft.aspects?.[draft.activeAspect]?.layers || []).length,
        });
      }
      const assets = [];
      const assetRoot = path.join(dir, 'assets');
      for (const assetEntry of await fs.readdir(assetRoot, { withFileTypes: true }).catch(() => [])) {
        if (!assetEntry.isDirectory()) continue;
        const meta = JSON.parse(await fs.readFile(path.join(assetRoot, assetEntry.name, 'meta.json'), 'utf8'));
        assets.push({ assetId: meta.assetId, kind: meta.kind, versions: meta.versions.map((v) => ({ version: v.version, path: v.path, width: v.width, height: v.height })) });
      }
      portfolioDump.push({ projectId: project.projectId, name: project.name, releases: (project.releases || []).map((r) => r.name), variants, assets });
    }
    // 仓库基线（只读）：样例修订号不应被测试改写
    const baselineRoot = path.join(ROOT, 'portfolio/projects');
    const baselineRevisions = [];
    for (const dirEntry of (await fs.readdir(baselineRoot, { withFileTypes: true })).filter((e) => e.isDirectory())) {
      const project = JSON.parse(await fs.readFile(path.join(baselineRoot, dirEntry.name, 'project.json'), 'utf8'));
      for (const variantEntry of (await fs.readdir(path.join(baselineRoot, dirEntry.name, 'variants'), { withFileTypes: true })).filter((e) => e.isDirectory())) {
        const draft = JSON.parse(await fs.readFile(path.join(baselineRoot, dirEntry.name, 'variants', variantEntry.name, 'draft.json'), 'utf8'));
        baselineRevisions.push({ project: project.name, variant: draft.name, revision: draft.revision });
      }
    }
    await fs.writeFile(
      path.join(OUT, '作品集-数据.json'),
      `${JSON.stringify({ generatedAt: new Date().toISOString(), source: '实测副本（含素材 v2）', projects: portfolioDump, baselineRevisions }, null, 2)}\n`
    );
    assert(
      '作品集数据快照包含项目/发布记录/稿件修订/素材版本（含 v2）',
      portfolioDump.filter((p) => p.variants.length >= 1).length >= 2 &&
        portfolioDump.filter((p) => p.variants.length >= 1).every((p) => p.variants.every((v) => v.revision >= 1 && v.aspects.length >= 1)) &&
        portfolioDump.some((p) => p.assets.some((a) => a.versions.length >= 2)),
      JSON.stringify(portfolioDump.map((p) => ({ name: p.name, variants: p.variants.length, assets: p.assets.length, versions: p.assets.map((a) => a.versions.length) })))
    );
    assert(
      '仓库基线样例修订号未被测试改写（全部 R1/R2）',
      baselineRevisions.length >= 3 && baselineRevisions.every((v) => v.revision <= 2),
      JSON.stringify(baselineRevisions)
    );
    evidence.portfolioData = portfolioDump.map((p) => ({ name: p.name, variants: p.variants.map((v) => `${v.name} R${v.revision}`), assets: p.assets.length, releases: p.releases }));
    evidence.baselineRevisions = baselineRevisions;

    evidence.userAgent = await cdp.evaluate('navigator.userAgent');
  } finally {
    try {
      if (cdp?.ws.readyState === 1) cdp.ws.close();
    } catch {
      // 忽略
    }
    chrome.kill('SIGTERM');
    await stop(server);
    await fs.rm(DATA_COPY, { recursive: true, force: true });
    await fs.rm(DATA_RUN, { recursive: true, force: true });
    await fs.rm(COPY_ESCAPE_DIR, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok);
  const deliverables = [];
  for (const entry of (await fs.readdir(OUT, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name === 'report.json') continue;
    const buf = await fs.readFile(path.join(OUT, entry.name));
    const size = entry.name.endsWith('.png') ? pngSize(buf) : null;
    deliverables.push({ file: entry.name, kind: entry.name.endsWith('.png') ? 'image/png' : 'data', bytes: buf.length, width: size?.width, height: size?.height });
  }
  await fs.writeFile(
    path.join(OUT, 'report.json'),
    `${JSON.stringify(
      {
        stage: '01 工作台与工程管理',
        ranAt: new Date().toISOString(),
        environment: {
          node: process.version,
          browser: evidence.userAgent,
          chromePath: chromeBin,
          viewport: '1680×1100',
          port: PORT,
          dataDir: '临时副本（/tmp/cover-studio-stage01-run），仓库 portfolio/ 保持基线',
          dependencies: '零第三方依赖，仅 Node 内置模块',
        },
        status: failed.length ? '存在未通过项' : '自动化项全部通过；含 4 项未测（见 notCovered）',
        summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
        notCovered: [
          { item: 'Firefox / Safari 渲染与 IndexedDB 差异', status: 'not-tested', reason: '本轮仅在无头 Chrome 实测' },
          { item: '真实移动端触控与手势', status: 'not-tested', reason: '无真机，仅桌面视口模拟' },
          { item: '4K 导出性能与显存占用', status: 'not-tested', reason: '仅验证 1080×1920 / 1200×1600 / 1920×1080 导出' },
          { item: '断网/离线缓存行为', status: 'not-tested', reason: '本地服务场景，未模拟离线' },
        ],
        deliverables,
        results,
        evidence,
      },
      null,
      2
    )}\n`
  );
  console.log(`\n浏览器实测：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
