// 阶段 03 浏览器实测：统一测量与横竖排/混排控制、六种字形轮廓字效逐项开关与方向/种子、
// 关联底板跟随/拆开/锁定、锁定短底板溢出预览与应用、缺字体标记与替代预览、保存重启恢复、
// 同步文案前的受影响稿件与各稿排版保留提示，以及主作品集的可编辑标题样张交付物。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.COVER_STUDIO_BROWSER_PORT) || 4404;
const CDP_PORT = PORT + 7;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'exports/stage03');
const COPY_DIR = '/tmp/cover-studio-stage03-copy';
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function rmRf(dir) {
  // /tmp 偶发 EAGAIN（目录句柄未释放），短暂重试即可
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt >= 4) throw err;
      await sleep(400);
    }
  }
}

const results = [];
const evidence = {};
function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}
const approx = (a, b, eps = 1) => Math.abs(a - b) <= eps;

async function resolveChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) return candidate;
  }
  return null;
}

async function waitFor(fn, label, timeout = 25000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await sleep(150);
  }
  throw new Error(`等待超时：${label}${last ? `（${last.message}）` : ''}`);
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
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
  async evaluate(expression, retry = true) {
    try {
      const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result.value;
    } catch (err) {
      if (retry && /context|destroyed|Cannot find/i.test(err.message)) {
        await sleep(250);
        return this.evaluate(expression, false);
      }
      throw err;
    }
  }
  async screenshot(file) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(file, Buffer.from(res.data, 'base64'));
  }
}

function dataUrlToBuffer(url) {
  return Buffer.from(url.split(',')[1], 'base64');
}

function pngSize(buffer) {
  if (buffer.slice(1, 4).toString() !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function api(pathname, options = {}) {
  const res = await fetch(`${BASE}${pathname}`, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
async function getEngine(projectId, variantId) {
  return (await api(`/api/projects/${projectId}/variants/${variantId}`)).engine;
}

async function startServer(dataDir) {
  const args = ['server.mjs', '--port', String(PORT)];
  if (dataDir) args.push('--data-dir', dataDir);
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (c) => process.stderr.write(`[server] ${c}`));
  await waitFor(async () => (await fetch(`${BASE}/api/health`)).ok, '本地服务就绪');
  return child;
}
async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.once('exit', resolve);
    setTimeout(resolve, 2000);
  });
}

async function injectHelpers(cdp) {
  await cdp.evaluate(`(() => {
    window.__setField = (scope, key, value) => {
      const el = document.querySelector('#selectionPanel [data-scope="' + scope + '"][data-key="' + key + '"]');
      if (!el) throw new Error('找不到控件 ' + scope + '/' + key);
      if (el.type === 'checkbox') {
        el.checked = !!value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.tagName === 'SELECT' || el.type === 'color') {
        el.value = String(value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    window.__typeText = (text) => {
      const ta = document.querySelector('#selectionPanel textarea[data-key="text"]');
      if (!ta) throw new Error('找不到文字输入框');
      ta.focus();
      ta.value = text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    window.__loadPng = async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0);
      return { data: x.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
    };
    window.__diffPng = async (urlA, urlB, bounds, inflate = 2) => {
      const a = await window.__loadPng(urlA);
      const b = await window.__loadPng(urlB);
      let diff = 0, out = 0, minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
      const bx1 = bounds ? bounds.x - inflate : -1e9;
      const by1 = bounds ? bounds.y - inflate : -1e9;
      const bx2 = bounds ? bounds.x + bounds.width + inflate : 1e9;
      const by2 = bounds ? bounds.y + bounds.height + inflate : 1e9;
      for (let y = 0; y < a.h; y += 1) {
        for (let x = 0; x < a.w; x += 1) {
          const i = (y * a.w + x) * 4;
          if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) {
            diff += 1;
            if (x < bx1 || x > bx2 || y < by1 || y > by2) out += 1;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      return { diff, out, minX, minY, maxX, maxY, w: a.w, h: a.h };
    };
  })()`);
}

async function main() {
  const chromeBin = await resolveChrome();
  if (!chromeBin) {
    console.log('SKIP 未找到 Chrome/Chromium，可用 CHROME_PATH 指定后重跑 npm run test:browser:stage03');
    return;
  }
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  // 每次实测前在临时副本里重建阶段 03 三稿样例（保留阶段 01/02 项目），主作品集保持基线修订号
  await rmRf(COPY_DIR);
  await fs.cp(path.join(ROOT, 'portfolio'), COPY_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/seed-stage03.mjs')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, COVER_STUDIO_DATA_DIR: COPY_DIR },
  });

  let server = await startServer(COPY_DIR);
  const profile = '/tmp/cover-studio-stage03-profile';
  await rmRf(profile);
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars',
      '--force-device-scale-factor=1', '--window-size=1720,1120',
      `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, 'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] }
  );

  let cdp;
  try {
    const wsUrl = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      return list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    }, 'Chrome DevTools');
    cdp = new Cdp(wsUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1720, height: 1120, deviceScaleFactor: 1, mobile: false });
    const errors = [];
    cdp.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
    });

    evidence.userAgent = await cdp.evaluate('navigator.userAgent').catch(() => '');
    const portfolio = await api('/api/portfolio');
    const project = portfolio.projects.find((p) => p.name.includes('标题样张'));
    assert('作品集中存在阶段 03 标题样张样例项目', !!project, JSON.stringify(portfolio.projects.map((p) => p.name)));
    const varA = project.variants.find((v) => v.name.startsWith('A稿'));
    const varB = project.variants.find((v) => v.name.startsWith('B稿'));
    const varC = project.variants.find((v) => v.name.startsWith('C稿'));
    assert('样例包含标题样张 / 缺字体 / 锁定短底板三稿', !!varA && !!varB && !!varC);
    const pid = project.projectId;
    evidence.projectId = pid;
    evidence.variants = { A: varA.variantId, B: varB.variantId, C: varC.variantId };

    const ready = async () => waitFor(() => cdp.evaluate('window.__coverStudioReady === true'), '工作台初始化');
    const open = async (variantId) => {
      await cdp.evaluate(`coverStudio.openVariant('${pid}', '${variantId}')`);
      await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantId, '稿件打开');
      await sleep(280);
    };
    const clickLayerRow = async (nodeId) => {
      await cdp.evaluate(`document.querySelector('#layerList .lp-row[data-node="${nodeId}"]').click()`);
      await sleep(220);
    };
    const setField = async (scope, key, value, wait = 260) => {
      await cdp.evaluate(`window.__setField(${JSON.stringify(scope)}, ${JSON.stringify(key)}, ${JSON.stringify(value)})`);
      await sleep(wait);
    };
    const typeText = async (text, wait = 280) => {
      await cdp.evaluate(`window.__typeText(${JSON.stringify(text)})`);
      await sleep(wait);
    };
    const getNotice = () => cdp.evaluate(`document.getElementById('notice').textContent`);
    const exportUrl = () => cdp.evaluate('coverStudio.exportDataUrl()');
    const exportHash = async () => sha(dataUrlToBuffer(await exportUrl()));
    const saveDraft = async () => {
      const res = await cdp.evaluate(`(async () => { const ok = await coverStudio.save(); return { ok, draft: coverStudio.getDraftInfo(), layers: coverStudio.getLayers() }; })()`);
      await sleep(450);
      return res;
    };

    await cdp.send('Page.navigate', { url: BASE });
    await ready();
    await injectHelpers(cdp);

    // ── 1. A 稿：统一测量与一页样张结构 ─────────────────────
    await open(varA.variantId);
    const aInit = await cdp.evaluate('({ state: coverStudio.getState(), draft: coverStudio.getDraftInfo() })');
    assert('A 稿进入图层渲染模式且包含样张图层', aInit.state.renderMode === 'layers' && aInit.state.layers.length >= 18, `layers=${aInit.state.layers.length}`);
    const contentLayers = ['bg_specimen', 'shp_mist', 'txt_title', 'txt_eyebrow', 'txt_issue', 'shp_dark', 'txt_compact', 'shp_seal', 'txt_seal_vertical', 'shp_poster', 'txt_poster'];
    assert('样张包含浅色雾面 / 深色纸条 / 竖排印章 / 海报字节点', contentLayers.every((id) => aInit.state.layers.some((n) => n.nodeId === id)));
    // 按真实字体实测字框贴合（同步未锁定的关联底板）
    const textIds = await cdp.evaluate(`coverStudio.getLayers().filter((n) => n.type === 'text').map((n) => n.nodeId)`);
    await cdp.evaluate(`coverStudio.refitTextNodes(${JSON.stringify(textIds)})`);
    await sleep(350);
    const aFit = await cdp.evaluate(`({
      title: coverStudio.getNode('txt_title'),
      titleLayout: coverStudio.getTextLayout('txt_title'),
      mist: coverStudio.getNode('shp_mist'),
      compact: coverStudio.getNode('txt_compact'),
      compactLayout: coverStudio.getTextLayout('txt_compact'),
      dark: coverStudio.getNode('shp_dark'),
      seal: coverStudio.getNode('txt_seal_vertical'),
      sealLayout: coverStudio.getTextLayout('txt_seal_vertical'),
      sealPlate: coverStudio.getNode('shp_seal'),
      posterLayout: coverStudio.getTextLayout('txt_poster')
    })`);
    assert('自然换行：极北雪岛滑翔记按最大行宽断成 2 行', aFit.titleLayout.lines.length === 2 && aFit.titleLayout.lines[0].text === '极北雪岛' && aFit.titleLayout.lines[1].text === '滑翔记' && aFit.titleLayout.wrapped === true && aFit.titleLayout.manualBreaks === 0,
      JSON.stringify(aFit.titleLayout.lines));
    assert('自然断行与手动断行标记区分', aFit.titleLayout.lines[0].hard === true && aFit.titleLayout.lines[1].wrapped === true && aFit.titleLayout.lines[1].hard === false);
    assert('实测字框与 measure 元数据一致且写入文档', approx(aFit.title.measure.width, aFit.titleLayout.width, 0.2) && approx(aFit.title.measure.height, aFit.titleLayout.height, 0.2) && aFit.title.measure.lines === 2);
    assert('浅色雾面底板随文字留出左右/上下边距', approx(aFit.mist.transform.x, aFit.title.transform.x - 92, 0.1) && approx(aFit.mist.transform.y, aFit.title.transform.y - 74, 0.1) && approx(aFit.mist.transform.w, aFit.title.transform.w + 184, 0.1) && approx(aFit.mist.transform.h, aFit.title.transform.h + 148, 0.1), JSON.stringify({ mist: aFit.mist.transform, title: aFit.title.transform }));
    assert('紧凑黑体单行标题保留 compact 字体并贴合深色纸条', aFit.compact.style.font === 'compact' && aFit.compactLayout.lines.length === 1 && approx(aFit.dark.transform.w, aFit.compact.transform.w + 172, 0.1));
    assert('竖排印章保留全文 VOL.09 极北雪岛（11 字 1 列）', aFit.sealLayout.vertical === true && aFit.sealLayout.glyphCount === 11 && aFit.sealLayout.lines.length === 1 && aFit.sealLayout.lines[0].text === 'VOL.09 极北雪岛' && aFit.seal.transform.h > aFit.seal.transform.w * 5,
      JSON.stringify({ l: aFit.sealLayout.lines, t: aFit.seal.transform }));
    assert('竖排印章底板随字框留出边距', approx(aFit.sealPlate.transform.x, aFit.seal.transform.x - 26, 0.1) && approx(aFit.sealPlate.transform.y, aFit.seal.transform.y - 32, 0.1));
    assert('竖排里的拉丁字母/数字整字旋转 90°（CJK 保持正立）', aFit.sealLayout.rotatedGlyphs === 6 && aFit.titleLayout.rotatedGlyphs === 0,
      JSON.stringify({ seal: aFit.sealLayout.rotatedGlyphs, title: aFit.titleLayout.rotatedGlyphs }));
    assert('海报字渐变+网点+描边初始开启且独立种子 31009', aFit.posterLayout.hasFx === true && aFit.posterLayout.fxSeed === 31009);

    // 中英文眉标 / 数字期号可分开调整
    await clickLayerRow('txt_eyebrow');
    const eyebrowPanel = await cdp.evaluate(`({ font: document.querySelector('#selectionPanel select[data-key="font"]')?.value, size: document.querySelector('#selectionPanel input[data-key="size"]')?.value, ls: document.querySelector('#selectionPanel input[data-key="letterSpacing"]')?.value })`);
    assert('英文眉标面板显示自己的字体/字号/字距', eyebrowPanel.font === 'mono' && Number(eyebrowPanel.size) === 24 && Number(eyebrowPanel.ls) === 4, JSON.stringify(eyebrowPanel));
    await setField('style', 'letterSpacing', 6);
    const indep1 = await cdp.evaluate(`({ eyebrow: coverStudio.getNode('txt_eyebrow'), issue: coverStudio.getNode('txt_issue'), title: coverStudio.getNode('txt_title') })`);
    assert('调整英文眉标字距只影响眉标自身', indep1.eyebrow.style.letterSpacing === 6 && indep1.issue.style.letterSpacing === 2 && indep1.title.style.letterSpacing === 8);
    await setField('style', 'letterSpacing', 4);
    await clickLayerRow('txt_issue');
    const issuePanel = await cdp.evaluate(`({ font: document.querySelector('#selectionPanel select[data-key="font"]')?.value, size: document.querySelector('#selectionPanel input[data-key="size"]')?.value, color: document.querySelector('#selectionPanel input[data-key="color"]')?.value })`);
    assert('数字期号面板保留独立字体/字号/颜色', issuePanel.font === 'display' && Number(issuePanel.size) === 76 && issuePanel.color === '#c2410c', JSON.stringify(issuePanel));

    // ── 2. 中文与混排控制 + 横竖排切换 ──────────────────────
    await clickLayerRow('txt_title');
    const baseTitle = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('文字面板提供完整排印与六种字效开关', await cdp.evaluate(`(() => {
      const p = document.getElementById('selectionPanel');
      const has = (s) => !!p.querySelector(s);
      const fxKeys = ['gradient','halftone','scan','ink','knockout','stroke'];
      return has('select[data-key="font"]') && has('input[data-key="weight"]') && has('input[data-key="size"]') &&
        has('input[data-key="letterSpacing"]') && has('input[data-key="lineHeight"]') &&
        has('input[data-key="scaleX"]') && has('input[data-key="scaleY"]') && has('input[data-key="skew"]') &&
        has('select[data-key="align"]') && has('input[data-key="vertical"]') && has('input[data-key="stagger"]') &&
        has('select[data-key="plateId"]') && has('input[data-key="platePadX"]') && has('input[data-key="platePadY"]') &&
        fxKeys.every((k) => has('input[data-scope="fx"][data-key="' + k + '.on"]'));
    })()`));

    await setField('style', 'letterSpacing', 10);
    let t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('调整字距 8→10：文字与关联底板同步放大', t.node.style.letterSpacing === 10 && t.node.transform.w > baseTitle.node.transform.w && approx(t.plate.transform.w, t.node.transform.w + 184, 0.2), JSON.stringify({ w: t.node.transform.w, pw: t.plate.transform.w }));
    const afterLsWidth = t.node.transform.w;

    // 字重：800 → 300 实际用于排版并改变画面，恢复后画面一致
    const weightPngBase = await cdp.evaluate('coverStudio.exportDataUrl()');
    await setField('style', 'weight', 300);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    const weightPngThin = await cdp.evaluate('coverStudio.exportDataUrl()');
    assert(
      '字重 800→300 写入图层并实际改变排版与画面',
      t.node.style.weight === 300 && sha(dataUrlToBuffer(weightPngThin)) !== sha(dataUrlToBuffer(weightPngBase)),
      JSON.stringify({ weight: t.node.style.weight, layoutWeight: t.layout?.weight ?? null })
    );
    await setField('style', 'weight', 800);
    const weightPngBack = await cdp.evaluate('coverStudio.exportDataUrl()');
    assert(
      '字重恢复 800 后画面与改动前逐像素一致',
      sha(dataUrlToBuffer(weightPngBack)) === sha(dataUrlToBuffer(weightPngBase)),
      `back=${sha(dataUrlToBuffer(weightPngBack)).slice(0, 10)} base=${sha(dataUrlToBuffer(weightPngBase)).slice(0, 10)}`
    );
    evidence.weight = { base: 800, tried: 300, restored: 800 };

    await setField('style', 'lineHeight', 1.3);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    const baselineGap = t.layout.lines[1].baseline - t.layout.lines[0].baseline;
    assert('调整行距 1.22→1.3：基线间距与字框高度同步变化', t.node.style.lineHeight === 1.3 && approx(t.node.transform.h, t.layout.height, 0.2) && approx(t.layout.lines[1].normal ? 0 : t.layout.lines[1].height, 108 * 1.3, 0.2), JSON.stringify({ gap: baselineGap, h: t.node.transform.h }));
    const afterLineHeight = t.node.transform.h;

    await setField('style', 'scaleX', 1.16);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    assert('字面宽 scaleX 1.16 拉伸字框宽度', Math.abs(t.node.style.scaleX - 1.16) < 0.001 && t.node.transform.w > afterLsWidth * 1.08, JSON.stringify({ w: t.node.transform.w, base: afterLsWidth, sx: t.node.style.scaleX }));
    await setField('style', 'scaleX', 1);

    await setField('style', 'scaleY', 1.16);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title') })`);
    assert('字面高 scaleY 1.16 拉伸字框高度', Math.abs(t.node.style.scaleY - 1.16) < 0.001 && t.node.transform.h > afterLineHeight * 1.08, JSON.stringify({ h: t.node.transform.h, base: afterLineHeight, sy: t.node.style.scaleY }));
    await setField('style', 'scaleY', 1);

    await setField('style', 'skew', 10);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    assert('倾斜后字框增加倾斜安全边距', t.node.style.skew === 10 && t.layout.pad > baseTitle.layout.pad + 8, JSON.stringify({ pad: t.layout.pad, base: baseTitle.layout.pad }));
    await setField('style', 'skew', 0);

    await setField('style', 'stagger', 18);
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    const staggerDelta = t.layout.lines[1].x - t.layout.lines[0].x;
    assert('分段错位使第二行相对第一行错开 18px', t.node.style.stagger === 18 && staggerDelta > 12, JSON.stringify({ staggerDelta }));
    await setField('style', 'stagger', 0);

    await setField('style', 'align', 'center');
    t = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    assert('对齐切换为居中后短行右移居中', t.node.style.align === 'center' && t.layout.lines[1].x > baseTitle.layout.lines[1].x + 40, JSON.stringify(t.layout.lines.map((l) => l.x)));
    await setField('style', 'align', 'left');

    // 横竖排切换：全文保留，字框与选区随新布局变化
    const boundsBeforeV = await cdp.evaluate(`coverStudio.getNodeBounds('txt_title')`);
    await setField('style', 'vertical', true, 350);
    const vState = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), plate: coverStudio.getNode('shp_mist'), bounds: coverStudio.getNodeBounds('txt_title') })`);
    assert('切换竖排后文字内容完整保留（7 字 1 列）', vState.node.text === '极北雪岛滑翔记' && vState.layout.vertical === true && vState.layout.glyphCount === 7 && vState.layout.lines[0].text === '极北雪岛滑翔记', JSON.stringify(vState.layout.lines));
    assert('竖排后字框变为窄高，选区与关联底板随新位置变化', vState.node.transform.h > vState.node.transform.w && vState.bounds.height > boundsBeforeV.height && approx(vState.plate.transform.w, vState.node.transform.w + 184, 0.2) && approx(vState.plate.transform.h, vState.node.transform.h + 148, 0.2), JSON.stringify({ t: vState.node.transform, b: vState.bounds, before: boundsBeforeV }));
    await setField('style', 'vertical', false, 350);
    const hvBack = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), bounds: coverStudio.getNodeBounds('txt_title') })`);
    assert('切回横排后恢复双行且字框/选区回到横向', hvBack.layout.vertical === false && hvBack.layout.lines.length === 2 && hvBack.node.transform.w > hvBack.node.transform.h && approx(hvBack.bounds.width, boundsBeforeV.width, 1.5), JSON.stringify({ t: hvBack.node.transform, b: hvBack.bounds }));

    // 清空第一行不留空行高度；手动断行与自然换行区分
    await typeText('\n极北雪岛\n滑翔记');
    const cleared = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title') })`);
    assert('清空第一行不留下空行高度', cleared.layout.emptyTrimmed === true && cleared.layout.lines.length === 2 && cleared.layout.lines[0].text === '极北雪岛' && cleared.layout.lines[0].glyphs > 0 && approx(cleared.node.transform.h, afterLineHeight, 1.2), JSON.stringify({ lines: cleared.layout.lines, h: cleared.node.transform.h, expect: afterLineHeight }));
    await typeText('极北雪岛\n滑翔记');
    const manual = await cdp.evaluate(`coverStudio.getTextLayout('txt_title')`);
    assert('手动换行被标记为 hard，不计入自然换行', manual.manualBreaks === 1 && manual.wrapped === false && manual.lines.length === 2 && manual.lines.every((l) => l.hard === true));
    await typeText('极北雪岛滑翔记');
    const restored = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('恢复单句原文后按行宽自然换行，底板随动', restored.layout.wrapped === true && restored.layout.manualBreaks === 0 && restored.layout.lines.length === 2 && approx(restored.plate.transform.w, restored.node.transform.w + 184, 0.2));

    // ── 3. 关联底板：跟随 / 拆开保持原位 / 重新关联 ─────────
    await clickLayerRow('txt_title');
    const moveBase = await cdp.evaluate(`({ title: coverStudio.getNode('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    const newX = Math.round((moveBase.title.transform.x + 24) * 100) / 100;
    await setField('transform', 'x', newX);
    const moveAfter = await cdp.evaluate(`({ title: coverStudio.getNode('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('移动关联文字后底板同步位移并保持边距', approx(moveAfter.title.transform.x - moveBase.title.transform.x, 24, 0.2) && approx(moveAfter.plate.transform.x - moveBase.plate.transform.x, 24, 0.2), JSON.stringify({ t: moveAfter.title.transform, p: moveAfter.plate.transform }));
    await setField('transform', 'x', moveBase.title.transform.x);
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="detach-plate"]').click()`);
    await sleep(300);
    const detached = await cdp.evaluate(`({ title: coverStudio.getNode('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('拆开底板后关联解除且底板保持原位', detached.title.style.plateId === null && approx(detached.plate.transform.x, moveBase.plate.transform.x, 0.2) && approx(detached.plate.transform.w, moveBase.plate.transform.w, 0.2), JSON.stringify(detached.plate.transform));
    await setField('style', 'letterSpacing', 12);
    const afterDetachEdit = await cdp.evaluate(`({ title: coverStudio.getNode('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('拆开底板后改字，底板保持原位不再跟随', afterDetachEdit.title.transform.w > detached.title.transform.w && JSON.stringify(afterDetachEdit.plate.transform) === JSON.stringify(detached.plate.transform), JSON.stringify({ tw: afterDetachEdit.title.transform.w, pw: afterDetachEdit.plate.transform.w }));
    await setField('style', 'plateId', 'shp_mist', 350);
    const relinked = await cdp.evaluate(`({ title: coverStudio.getNode('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('重新关联底板后按当前字框与边距重新贴合', relinked.title.style.plateId === 'shp_mist' && approx(relinked.plate.transform.w, relinked.title.transform.w + 184, 0.3) && approx(relinked.plate.transform.x, relinked.title.transform.x - 92, 0.3), JSON.stringify({ t: relinked.title.transform, p: relinked.plate.transform }));
    await setField('style', 'letterSpacing', 10);

    // ── 4. 六种字形轮廓字效逐项开关 + 方向 + 种子 ───────────
    await clickLayerRow('txt_poster');
    const fxLabels = { gradient: '渐变', halftone: '网点', scan: '扫描纹', ink: '破墨', knockout: '局部镂空', stroke: '独立描边' };
    const posterInit = await cdp.evaluate(`coverStudio.getNode('txt_poster')`);
    assert('海报字初始开启渐变 / 网点 / 描边，其余关闭', posterInit.style.fx.gradient.on && posterInit.style.fx.halftone.on && posterInit.style.fx.stroke.on && !posterInit.style.fx.scan.on && !posterInit.style.fx.ink.on && !posterInit.style.fx.knockout.on);
    // 先全部关闭，建立干净基线
    await setField('fx', 'gradient.on', false);
    await setField('fx', 'halftone.on', false);
    await setField('fx', 'stroke.on', false);
    const allOff = await cdp.evaluate(`({ node: coverStudio.getNode('txt_poster'), url: coverStudio.exportDataUrl(), bounds: coverStudio.getNodeBounds('txt_poster') })`);
    await fs.writeFile(path.join(OUT, '字效-全部关闭.png'), dataUrlToBuffer(allOff.url));
    const allOffHash = sha(dataUrlToBuffer(allOff.url));
    evidence.fx = {};
    for (const key of Object.keys(fxLabels)) {
      await setField('fx', `${key}.on`, true, 320);
      const on = await cdp.evaluate(`({ node: coverStudio.getNode('txt_poster'), url: coverStudio.exportDataUrl(), bounds: coverStudio.getNodeBounds('txt_poster') })`);
      await fs.writeFile(path.join(OUT, `字效-${fxLabels[key]}.png`), dataUrlToBuffer(on.url));
      const diff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(allOff.url)}, ${JSON.stringify(on.url)}, ${JSON.stringify(on.bounds)}, 2)`);
      assert(`字效「${fxLabels[key]}」开启后只在字形/描边范围改变画面（无字外污染）`,
        on.node.style.fx[key].on === true && diff.diff > 80 && diff.out === 0,
        JSON.stringify({ diff: diff.diff, out: diff.out, bounds: on.bounds, bbox: [diff.minX, diff.minY, diff.maxX, diff.maxY] }));
      evidence.fx[key] = { diff: diff.diff, out: diff.out };
      await setField('fx', `${key}.on`, false, 320);
      const offUrl = await exportUrl();
      assert(`字效「${fxLabels[key]}」关闭后完全恢复基线（无残字/残余像素）`, sha(dataUrlToBuffer(offUrl)) === allOffHash);
    }

    // 纹理方向：网点角度、扫描纹方向改变会改变画面
    await setField('fx', 'halftone.on', true, 280);
    await setField('fx', 'halftone.angle', 20, 280);
    const halfA = await exportUrl();
    await setField('fx', 'halftone.angle', 80, 280);
    const halfB = await exportUrl();
    const halfNode = await cdp.evaluate(`coverStudio.getNode('txt_poster')`);
    const halfDiff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(halfA)}, ${JSON.stringify(halfB)}, ${JSON.stringify(allOff.bounds)}, 2)`);
    assert('网点纹理方向 20°→80° 画面发生变化且不越出字形范围', halfNode.style.fx.halftone.angle === 80 && halfDiff.diff > 80 && halfDiff.out === 0, JSON.stringify(halfDiff));
    await setField('fx', 'halftone.on', false, 280);
    await setField('fx', 'scan.on', true, 280);
    await setField('fx', 'scan.angle', 0, 280);
    const scanA = await exportUrl();
    await setField('fx', 'scan.angle', 60, 280);
    const scanB = await exportUrl();
    const scanNode = await cdp.evaluate(`coverStudio.getNode('txt_poster')`);
    const scanDiff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(scanA)}, ${JSON.stringify(scanB)}, ${JSON.stringify(allOff.bounds)}, 2)`);
    assert('扫描纹纹理方向 0°→60° 画面发生变化且不越出字形范围', scanNode.style.fx.scan.angle === 60 && scanDiff.diff > 80 && scanDiff.out === 0, JSON.stringify(scanDiff));
    await setField('fx', 'scan.on', false, 280);
    assert('方向测试后关闭字效，画面恢复基线', (await exportHash()) === allOffHash);

    // 字效种子：随机按钮与手填，破墨输出随种子变化，改回后恢复
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="random-fx-seed"]').click()`);
    await sleep(320);
    const randomSeedNode = await cdp.evaluate(`coverStudio.getNode('txt_poster')`);
    assert('随机字效种子按钮写入新的显式种子', Number.isFinite(randomSeedNode.style.fxSeed) && randomSeedNode.style.fxSeed !== 31009 && randomSeedNode.measure.fxSeed === randomSeedNode.style.fxSeed, JSON.stringify({ seed: randomSeedNode.style.fxSeed }));
    await setField('fx', 'ink.on', true, 280);
    await setField('style', 'fxSeed', 31009, 300);
    const inkSeedA = await exportUrl();
    await setField('style', 'fxSeed', 88888, 300);
    const inkSeedB = await exportUrl();
    const inkDiff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(inkSeedA)}, ${JSON.stringify(inkSeedB)}, ${JSON.stringify(allOff.bounds)}, 2)`);
    assert('破墨效果随字效种子确定性变化', inkDiff.diff > 80 && inkDiff.out === 0, JSON.stringify(inkDiff));
    await setField('style', 'fxSeed', 31009, 300);
    const inkSeedARestored = await exportUrl();
    assert('改回原种子后破墨画面逐像素恢复', sha(dataUrlToBuffer(inkSeedARestored)) === sha(dataUrlToBuffer(inkSeedA)));
    await setField('fx', 'ink.on', false, 300);

    // 保存最终海报字参数：渐变+网点(角度60)+描边开启；扫描/破墨/镂空关闭但保留参数与方向
    await setField('fx', 'gradient.on', true);
    await setField('fx', 'gradient.angle', 35);
    await setField('fx', 'halftone.on', true);
    await setField('fx', 'halftone.angle', 60);
    await setField('fx', 'halftone.size', 9);
    await setField('fx', 'scan.color', '#38bdf8');
    await setField('fx', 'scan.gap', 9);
    await setField('fx', 'scan.thickness', 2.5);
    await setField('fx', 'scan.angle', 35);
    await setField('fx', 'ink.strength', 0.45);
    await setField('fx', 'knockout.shape', 'band');
    await setField('fx', 'knockout.size', 8);
    await setField('fx', 'knockout.pos', 50);
    await setField('fx', 'knockout.angle', 32);
    await setField('fx', 'stroke.on', true);
    await setField('fx', 'stroke.color', '#0b1420');
    await setField('fx', 'stroke.width', 6);
    await setField('fx', 'stroke.mode', 'outside');
    const posterFinal = await cdp.evaluate(`coverStudio.getNode('txt_poster')`);
    assert('六种字效参数、方向与种子完整写入样式', posterFinal.style.fx.gradient.on && posterFinal.style.fx.halftone.on && posterFinal.style.fx.halftone.angle === 60 && !posterFinal.style.fx.scan.on && posterFinal.style.fx.scan.angle === 35 && !posterFinal.style.fx.ink.on && posterFinal.style.fx.ink.strength === 0.45 && !posterFinal.style.fx.knockout.on && posterFinal.style.fx.knockout.shape === 'band' && posterFinal.style.fx.knockout.angle === 32 && posterFinal.style.fx.stroke.on && posterFinal.style.fx.stroke.width === 6 && posterFinal.style.fxSeed === 31009, JSON.stringify(posterFinal.style.fx));
    // 镂空默认带宽占字号 6%–10%、带 28°–40° 斜切；描边深墨且宽度占字号 3%–5%、与填充明度差 ≥30%
    const fxReadability = await cdp.evaluate(`(() => {
      const n = coverStudio.getNode('txt_poster');
      const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
      const lum = (hex) => {
        const s = String(hex).replace('#', '');
        const [r, g, b] = [0, 2, 4].map((i) => toLinear(parseInt(s.slice(i, i + 2), 16) / 255));
        return r * 0.2126 + g * 0.7152 + b * 0.0722;
      };
      const toL = (y) => (y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y);
      const fillL = toL(lum(n.style.color));
      const strokeL = toL(lum(n.style.fx.stroke.color));
      return {
        bandPct: n.style.fx.knockout.size,
        angle: n.style.fx.knockout.angle,
        strokePct: Math.round((n.style.fx.stroke.width / n.style.size) * 1000) / 10,
        lDiff: Math.round(Math.abs(fillL - strokeL) * 10) / 10,
        fillL: Math.round(fillL),
        strokeL: Math.round(strokeL),
      };
    })()`);
    assert(
      '镂空带宽 6%–10% 且带 28°–40° 斜切（不切断主横画）',
      fxReadability.bandPct >= 6 && fxReadability.bandPct <= 10 && fxReadability.angle >= 28 && fxReadability.angle <= 40,
      JSON.stringify(fxReadability)
    );
    assert(
      '独立描边为深墨、宽度占字号 3%–5%、与填充明度差 ≥30%',
      fxReadability.strokePct >= 3 && fxReadability.strokePct <= 5 && fxReadability.lDiff >= 30,
      JSON.stringify(fxReadability)
    );
    evidence.fxReadability = fxReadability;

    // 记录重开前切换扫描/破墨/镂空后的期望画面，用于重启后验证方向/镂空/种子一致
    const preRestartFx = {};
    for (const key of ['knockout', 'scan', 'ink']) {
      await setField('fx', `${key}.on`, true, 320);
      const url = await exportUrl();
      preRestartFx[key] = sha(dataUrlToBuffer(url));
      await setField('fx', `${key}.on`, false, 320);
    }
    await clickLayerRow('txt_title');
    const aBeforeSave = await cdp.evaluate(`({ node: coverStudio.getNode('txt_title'), layout: coverStudio.getTextLayout('txt_title'), plate: coverStudio.getNode('shp_mist') })`);
    assert('A 稿保存前：字距 10、行距 1.3、双行、底板联动且无溢出', aBeforeSave.node.style.letterSpacing === 10 && aBeforeSave.node.style.lineHeight === 1.3 && aBeforeSave.layout.lines.length === 2 && aBeforeSave.node.style.plateId === 'shp_mist' && aBeforeSave.node.overflow === false);
    const aPreRestartUrl = await exportUrl();
    const aPreRestartHash = sha(dataUrlToBuffer(aPreRestartUrl));
    await fs.writeFile(path.join(OUT, '保存前-A稿.png'), dataUrlToBuffer(aPreRestartUrl));
    await cdp.screenshot(path.join(OUT, 'app-stage03-A.png'));
    const saveA = await saveDraft();
    assert('保存 A 稿（修订号递增）', saveA.ok && saveA.draft.revision >= 2, JSON.stringify(saveA.draft));

    // ── 5. B 稿：缺字体标记 + 替代预览 ─────────────────────
    await open(varB.variantId);
    const bInit = await cdp.evaluate(`({ node: coverStudio.getNode('txt_missing_title'), layout: coverStudio.getTextLayout('txt_missing_title'), flag: document.querySelector('#layerList .lp-row[data-node="txt_missing_title"] [data-flag="missing-font"]')?.textContent || '' })`);
    assert('B 稿指定字体锐字真言体缺失并被明确标记', bInit.node.style.font === 'ruizi' && bInit.layout.missingFont === true && bInit.layout.fallbackKey === 'display' && bInit.layout.fallbackLabel.includes('展示黑体'), JSON.stringify(bInit.layout));
    assert('图层列表标出受缺字体影响的图层', bInit.flag.includes('缺字'), bInit.flag);
    await clickLayerRow('txt_missing_title');
    const bWarn = await cdp.evaluate(`document.getElementById('selFontWarn')?.textContent || ''`);
    assert('选中缺字体图层时明确写出替代字体名称', /缺字体/.test(bWarn) && /锐字真言体/.test(bWarn) && /替代字体/.test(bWarn) && /展示黑体（默认）/.test(bWarn), bWarn);
    const fontOptions = await cdp.evaluate(`document.querySelector('#selectionPanel select[data-key="font"]')?.textContent || ''`);
    assert('字体下拉标注缺字体与回退预览字体', /锐字真言体/.test(fontOptions) && /缺字体/.test(fontOptions) && /展示黑体（默认）/.test(fontOptions));
    await cdp.screenshot(path.join(OUT, 'app-stage03-B-missing.png'));
    const bMissingUrl = await exportUrl();
    await setField('style', 'font', 'display', 350);
    const bFallbackUrl = await exportUrl();
    const bSame = await cdp.evaluate(`window.__diffPng(${JSON.stringify(bMissingUrl)}, ${JSON.stringify(bFallbackUrl)}, null, 0)`);
    assert('缺字体预览画面与替代字体（展示黑体）逐像素一致', bSame.diff === 0, JSON.stringify(bSame));
    await setField('style', 'font', 'ruizi', 350);
    const bRestored = await cdp.evaluate(`({ node: coverStudio.getNode('txt_missing_title'), layout: coverStudio.getTextLayout('txt_missing_title'), warn: !!document.getElementById('selFontWarn'), flag: !!document.querySelector('#layerList .lp-row[data-node="txt_missing_title"] [data-flag="missing-font"]') })`);
    assert('切回缺失字体后标记与警告恢复，原文与参数未改', bRestored.node.style.font === 'ruizi' && bRestored.layout.missingFont === true && bRestored.layout.glyphCount === 4 && bRestored.warn && bRestored.flag);
    const bPreUrl = await exportUrl();
    await saveDraft();

    // ── 6. C 稿：锁定短底板 + 长标题溢出提示与三种方案 ─────
    await open(varC.variantId);
    await cdp.evaluate(`coverStudio.refitTextNodes(['txt_locked_title', 'txt_locked_header', 'txt_locked_note'])`);
    await sleep(300);
    const cInit = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), plate: coverStudio.getNode('shp_locked') })`);
    assert('C 稿短底板已锁定且初始短标题未溢出', cInit.plate.locked === true && cInit.plate.nodeId === 'shp_locked' && cInit.title.overflow === false && cInit.title.style.plateId === 'shp_locked');
    const lockedPlateBefore = JSON.parse(JSON.stringify(cInit.plate.transform));
    await clickLayerRow('txt_locked_title');
    await typeText('极北雪岛滑翔记', 400);
    const cOverflow = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), plate: coverStudio.getNode('shp_locked'), plan: coverStudio.planOverflow('txt_locked_title'), prompt: document.getElementById('selOverflow')?.textContent || '', flag: document.querySelector('#layerList .lp-row[data-node="txt_locked_title"] [data-flag="overflow"]')?.textContent || '' })`);
    assert('输入长标题后文字标记溢出，锁定底板保持原位', cOverflow.title.overflow === true && cOverflow.title.measure.overflow === true && JSON.stringify(cOverflow.plate.transform) === JSON.stringify(lockedPlateBefore), JSON.stringify({ t: cOverflow.title.transform, p: cOverflow.plate.transform }));
    assert('属性面板显示溢出提示与原因，图层列表显示溢出标记', /文字溢出关联底板/.test(cOverflow.prompt) && /已锁定，保持原位/.test(cOverflow.prompt) && cOverflow.flag.includes('溢出'), JSON.stringify({ prompt: cOverflow.prompt.slice(0, 160), flag: cOverflow.flag }));
    assert('溢出时给出换行 / 缩字 / 加宽底板三种方案（锁定底板也允许显式加宽）', cOverflow.plan.options.length === 3 && cOverflow.plan.options.map((o) => o.key).join(',') === 'wrap,shrink,widen' && cOverflow.plan.options.find((o) => o.key === 'widen').allowed === true && /锁定/.test(cOverflow.plan.options.find((o) => o.key === 'widen').reason), JSON.stringify(cOverflow.plan.options));
    const domOptions = await cdp.evaluate(`({
      previewWrap: !!document.querySelector('[data-overflow-preview="wrap"]') && !document.querySelector('[data-overflow-preview="wrap"]').disabled,
      previewShrink: !!document.querySelector('[data-overflow-preview="shrink"]') && !document.querySelector('[data-overflow-preview="shrink"]').disabled,
      applyWiden: !!document.querySelector('[data-overflow-apply="widen"]') && !document.querySelector('[data-overflow-apply="widen"]').disabled,
      text: document.querySelector('#selOverflow')?.textContent || ''
    })`);
    assert('三种方案的预览/应用按钮均可用（加宽底板为显式确认）', domOptions.previewWrap && domOptions.previewShrink && domOptions.applyWiden && /换行/.test(domOptions.text) && /缩字/.test(domOptions.text) && /加宽底板/.test(domOptions.text), JSON.stringify(domOptions));

    // 加宽底板实际应用：锁定短底板溢出时点「应用加宽底板」，底板按文字放大并能撤销
    await cdp.evaluate(`coverStudio.editor.selectNodes(['txt_locked_title'])`);
    await sleep(200);
    const widenPlan = await cdp.evaluate(`coverStudio.planOverflow('txt_locked_title')`);
    const widenBefore = await cdp.evaluate(`coverStudio.getNode('shp_locked').transform`);
    const widenBtnState = await cdp.evaluate(`(() => { const el = document.querySelector('[data-overflow-apply="widen"]'); return el ? { exists: true, disabled: el.disabled } : { exists: false, disabled: true }; })()`);
    await cdp.evaluate(`coverStudio.applyOverflow('txt_locked_title', 'widen')`);
    await sleep(380);
    const widenAfter = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), plate: coverStudio.getNode('shp_locked') })`);
    assert(
      '「加宽底板」实际生效：底板按文字放大、文字收进底板且底板仍保持锁定',
      widenPlan.options.find((o) => o.key === 'widen').allowed === true &&
        widenBtnState.exists && widenBtnState.disabled === false &&
        widenAfter.plate.transform.w > widenBefore.w + 4 &&
        widenAfter.title.overflow === false &&
        widenAfter.plate.locked === true &&
        widenAfter.title.style.plateId === 'shp_locked',
      JSON.stringify({ plan: widenPlan.options.find((o) => o.key === 'widen'), before: widenBefore, after: widenAfter.plate.transform, ov: widenAfter.title.overflow })
    );
    evidence.widen = { before: widenBefore, after: widenAfter.plate.transform, overflowAfter: widenAfter.title.overflow };
    // 撤销刚才的加宽（只撤一步，避免把更早的「输入长标题」也撤掉）
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(320);
    await cdp.evaluate(`coverStudio.editor.selectNodes(['txt_locked_title'])`);
    await sleep(200);
    const widenUndone = await cdp.evaluate(`({ plate: coverStudio.getNode('shp_locked'), title: coverStudio.getNode('txt_locked_title') })`);
    assert(
      '撤销加宽后回到锁定短底板与溢出提示（后续用例基线不变）',
      widenUndone.plate.locked === true &&
        JSON.stringify(widenUndone.plate.transform) === JSON.stringify(lockedPlateBefore) &&
        widenUndone.title.overflow === true,
      JSON.stringify({ plate: widenUndone.plate.transform, locked: widenUndone.plate.locked, ov: widenUndone.title.overflow })
    );
    const cBaselineUrl = await exportUrl();
    await cdp.evaluate(`document.querySelector('[data-overflow-preview="wrap"]').click()`);
    await sleep(320);
    const wrapPreview = await cdp.evaluate(`({ info: coverStudio.getPreviewInfo(), canvasUrl: document.getElementById('posterCanvas').toDataURL('image/png'), cardActive: document.querySelector('[data-overflow-card="wrap"]')?.classList.contains('active'), plate: coverStudio.getNode('shp_locked'), cancel: !!document.querySelector('.ov-cancel') })`);
    const wrapPreviewDiff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(cBaselineUrl)}, ${JSON.stringify(wrapPreview.canvasUrl)}, null, 0)`);
    assert('换行预览在画布上生效但不改已保存图层/底板', wrapPreview.info?.key === 'wrap' && wrapPreview.info.lines >= 2 && wrapPreviewDiff.diff > 1000 && wrapPreview.cardActive && wrapPreview.cancel && JSON.stringify(wrapPreview.plate.transform) === JSON.stringify(lockedPlateBefore), JSON.stringify(wrapPreview.info));
    await cdp.screenshot(path.join(OUT, 'app-stage03-C-overflow.png'));

    await cdp.evaluate(`document.querySelector('[data-overflow-apply="wrap"]').click()`);
    await sleep(400);
    const afterWrap = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), layout: coverStudio.getTextLayout('txt_locked_title'), plate: coverStudio.getNode('shp_locked'), overflow: !!document.querySelector('[data-overflow-prompt]') })`);
    assert('应用换行后按内宽换行、底板仍未移动且继续提示溢出', afterWrap.title.style.maxWidth > 0 && afterWrap.layout.lines.length >= 2 && afterWrap.layout.glyphCount === 7 && JSON.stringify(afterWrap.plate.transform) === JSON.stringify(lockedPlateBefore) && afterWrap.title.overflow === true && afterWrap.overflow === true && afterWrap.title.style.plateId === 'shp_locked', JSON.stringify({ lines: afterWrap.layout.lines, mw: afterWrap.title.style.maxWidth, ov: afterWrap.title.overflow }));

    const wrapAppliedUrl = await exportUrl();
    await cdp.evaluate(`document.querySelector('[data-overflow-preview="shrink"]').click()`);
    await sleep(320);
    const shrinkPreview = await cdp.evaluate(`({ info: coverStudio.getPreviewInfo(), cardActive: document.querySelector('[data-overflow-card="shrink"]')?.classList.contains('active'), plate: coverStudio.getNode('shp_locked') })`);
    const shrinkPreviewDiff = await cdp.evaluate(`window.__diffPng(${JSON.stringify(wrapAppliedUrl)}, ${JSON.stringify(await cdp.evaluate("document.getElementById('posterCanvas').toDataURL('image/png')"))}, null, 0)`);
    assert('缩字预览显示更小字号并在画布上生效', shrinkPreview.info?.key === 'shrink' && shrinkPreview.info.fontSize < afterWrap.title.style.size && shrinkPreview.cardActive && shrinkPreviewDiff.diff > 500 && JSON.stringify(shrinkPreview.plate.transform) === JSON.stringify(lockedPlateBefore), JSON.stringify(shrinkPreview.info));
    await cdp.evaluate(`document.querySelector('.ov-cancel').click()`);
    await sleep(320);
    const cancelled = await cdp.evaluate(`({ info: coverStudio.getPreviewInfo(), size: coverStudio.getNode('txt_locked_title').style.size })`);
    assert('退出预览后恢复到当前已应用状态', cancelled.info === null && cancelled.size === afterWrap.title.style.size, JSON.stringify(cancelled));

    await cdp.evaluate(`document.querySelector('[data-overflow-apply="shrink"]').click()`);
    await sleep(400);
    const afterShrink = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), layout: coverStudio.getTextLayout('txt_locked_title'), plate: coverStudio.getNode('shp_locked'), prompt: !!document.querySelector('[data-overflow-prompt]'), flag: !!document.querySelector('#layerList .lp-row[data-node="txt_locked_title"] [data-flag="overflow"]') })`);
    assert('应用缩字后文字收进锁定底板，不再溢出且底板未移动', afterShrink.title.style.size < 72 && afterShrink.title.overflow === false && afterShrink.layout.glyphCount === 7 && JSON.stringify(afterShrink.plate.transform) === JSON.stringify(lockedPlateBefore) && afterShrink.prompt === false && afterShrink.flag === false && afterShrink.title.style.plateId === 'shp_locked', JSON.stringify({ size: afterShrink.title.style.size, plate: afterShrink.plate.transform, lines: afterShrink.layout.lines.length }));
    evidence.lockedOverflow = { sizeBefore: 72, sizeAfter: afterShrink.title.style.size, plate: lockedPlateBefore };
    await saveDraft();

    // ── 7. 同步预览：列出受影响稿件并保留各稿排版 ─────────
    await open(varA.variantId);
    await clickLayerRow('txt_title');
    // 临时使用更长的标题触发 C 稿锁定底板的溢出预告；预览后恢复原文
    await typeText('极北雪岛滑翔记 特别加长版', 320);
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="sync-title"]').click()`);
    await waitFor(async () => !(await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`)) && (await cdp.evaluate(`document.querySelectorAll('#syncModal .sync-row').length`)) >= 2, '同步对话框打开');
    await sleep(320);
    const syncInfo = await cdp.evaluate(`(() => {
      const rows = [...document.querySelectorAll('#syncModal .sync-row')];
      return rows.map((row) => ({
        text: row.textContent.replace(/\\s+/g, ' ').trim(),
        style: row.querySelector('[data-sync-style]')?.textContent || '',
        plate: row.querySelector('[data-sync-plate]')?.textContent || '',
        warn: row.classList.contains('warn'),
        skipped: row.classList.contains('skip')
      }));
    })()`);
    const bRow = syncInfo.find((r) => r.text.includes('B稿'));
    const cRow = syncInfo.find((r) => r.text.includes('C稿'));
    assert('同步预览列出受影响稿件 B/C（不含当前 A 稿）', !!bRow && !!cRow && syncInfo.length === 2, JSON.stringify(syncInfo.map((r) => r.text.slice(0, 40))));
    assert('同步预览保留 B 稿自己的字体与字号（缺字体也标明）', /保留该稿自己的排版/.test(bRow.style) && /锐字真言体/.test(bRow.style) && /字号 150px/.test(bRow.style) && /缺字体/.test(bRow.style), bRow.style);
    assert('同步预览保留 C 稿自己的字号并提示锁定底板将溢出', /保留该稿自己的排版/.test(cRow.style) && /字号 \d+px/.test(cRow.style) && cRow.warn && /溢出提示/.test(cRow.text) && /已锁定/.test(cRow.plate) && /溢出/.test(cRow.plate) && /关联底板「锁定短底板」/.test(cRow.plate), JSON.stringify(cRow));
    await cdp.screenshot(path.join(OUT, 'app-stage03-sync-preview.png'));
    // 不写入其他稿件，仅关闭预览并恢复 A 稿标题原文
    await cdp.evaluate(`document.querySelector('#syncModal .modal-card [data-modal="close"]').click()`);
    await sleep(250);
    await typeText('极北雪岛滑翔记', 320);
    const bBeforeSync = await getEngine(pid, varB.variantId);
    const cBeforeSync = await getEngine(pid, varC.variantId);
    assert('关闭同步预览不改动其他稿件', bBeforeSync.aspects['3:4'].layers.find((n) => n.role === 'title').style.font === 'ruizi' && cBeforeSync.aspects['3:4'].layers.find((n) => n.role === 'title').style.size < 72);
    await saveDraft();

    // ── 8. 保存后重启服务，逐项重开核对 ───────────────────
    const preA = await cdp.evaluate(`({ state: coverStudio.getState(), title: coverStudio.getNode('txt_title'), poster: coverStudio.getNode('txt_poster'), plate: coverStudio.getNode('shp_mist'), layout: coverStudio.getTextLayout('txt_title') })`);
    const preAUrl = await exportUrl();
    await fs.writeFile(path.join(OUT, '重开前-A稿.png'), dataUrlToBuffer(preAUrl));
    evidence.seeds = {
      engineSeed: preA.state.seed,
      posterFxSeed: preA.poster.style.fxSeed,
      note: '字效种子：显式 fxSeed=31009 优先，其余文字节点由 engine.seed + nodeId 稳定推导',
      textSeeds: (preA.state.layers || []).filter((n) => n.type === 'text').map((n) => ({ nodeId: n.nodeId, fxSeed: n.style?.fxSeed ?? null })),
    };
    evidence.aRevision = (await api(`/api/projects/${pid}/variants/${varA.variantId}`)).engine.revision;
    await stopServer(server);
    server = await startServer(COPY_DIR);
    await cdp.send('Page.navigate', { url: `${BASE}/?variant=${pid}:${varA.variantId}` });
    await ready();
    await injectHelpers(cdp);
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === varA.variantId, '重启后重开 A 稿');
    await sleep(350);
    const reA = await cdp.evaluate(`({ state: coverStudio.getState(), title: coverStudio.getNode('txt_title'), poster: coverStudio.getNode('txt_poster'), plate: coverStudio.getNode('shp_mist'), layout: coverStudio.getTextLayout('txt_title'), plateLink: !!document.querySelector('#layerList .lp-row[data-node="shp_mist"]') })`);
    const reAUrl = await exportUrl();
    assert('重启后 A 稿字距/行距/双行字框与关联底板恢复', reA.title.style.letterSpacing === 10 && reA.title.style.lineHeight === 1.3 && reA.layout.lines.length === 2 && reA.title.style.plateId === 'shp_mist' && approx(reA.plate.transform.w, reA.title.transform.w + 184, 0.2) && JSON.stringify(reA.plate.transform) === JSON.stringify(preA.plate.transform), JSON.stringify({ t: reA.title.transform, p: reA.plate.transform }));
    assert('重启后 A 稿导出画面与重启前逐像素一致', sha(dataUrlToBuffer(reAUrl)) === sha(dataUrlToBuffer(preAUrl)));
    assert('重启后 A 稿描边/镂空/网点/扫描/破墨/种子参数全部恢复',
      reA.poster.style.fx.gradient.on && reA.poster.style.fx.gradient.angle === 35 &&
      reA.poster.style.fx.halftone.on && reA.poster.style.fx.halftone.angle === 60 && reA.poster.style.fx.halftone.size === 9 &&
      reA.poster.style.fx.scan.on === false && reA.poster.style.fx.scan.angle === 35 && reA.poster.style.fx.scan.gap === 9 && reA.poster.style.fx.scan.thickness === 2.5 &&
      reA.poster.style.fx.ink.on === false && reA.poster.style.fx.ink.strength === 0.45 &&
      reA.poster.style.fx.knockout.on === false && reA.poster.style.fx.knockout.shape === 'band' && reA.poster.style.fx.knockout.size === 8 && reA.poster.style.fx.knockout.pos === 50 && reA.poster.style.fx.knockout.angle === 32 &&
      reA.poster.style.fx.stroke.on && reA.poster.style.fx.stroke.width === 6 && reA.poster.style.fx.stroke.mode === 'outside' &&
      reA.poster.style.fxSeed === 31009 && reA.poster.measure.fxSeed === 31009 && reA.poster.measure.missingFont === false,
      JSON.stringify({ fx: reA.poster.style.fx, seed: reA.poster.style.fxSeed }));
    // 重开后切换此前关闭的镂空/扫描/破墨，画面与重启前同一开关状态一致
    await clickLayerRow('txt_poster');
    for (const key of ['knockout', 'scan', 'ink']) {
      await setField('fx', `${key}.on`, true, 320);
      const url = await exportUrl();
      assert(`重启后开启「${fxLabels[key]}」与重启前同一参数画面一致（方向/种子/镂空保持）`, sha(dataUrlToBuffer(url)) === preRestartFx[key]);
      await setField('fx', `${key}.on`, false, 320);
    }
    assert('重启后关闭字效再次恢复保存画面', (await exportHash()) === sha(dataUrlToBuffer(preAUrl)));
    await fs.writeFile(path.join(OUT, '重开-A稿.png'), dataUrlToBuffer(reAUrl));

    // 重开 B 稿
    await open(varB.variantId);
    const reB = await cdp.evaluate(`({ node: coverStudio.getNode('txt_missing_title'), layout: coverStudio.getTextLayout('txt_missing_title'), flag: !!document.querySelector('#layerList .lp-row[data-node="txt_missing_title"] [data-flag="missing-font"]'), warn: (() => { document.querySelector('#layerList .lp-row[data-node="txt_missing_title"]').click(); return document.getElementById('selFontWarn')?.textContent || ''; })() })`);
    await sleep(220);
    const reBUrl = await exportUrl();
    assert('重启后 B 稿缺字体标记、替代字体说明与预览画面恢复', reB.node.style.font === 'ruizi' && reB.layout.missingFont === true && reB.layout.fallbackKey === 'display' && reB.flag && /展示黑体（默认）/.test(reB.warn) && sha(dataUrlToBuffer(reBUrl)) === sha(dataUrlToBuffer(bPreUrl)), JSON.stringify({ miss: reB.layout.missingFont, warn: reB.warn.slice(0, 60) }));

    // 重开 C 稿
    await open(varC.variantId);
    const reC = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), layout: coverStudio.getTextLayout('txt_locked_title'), plate: coverStudio.getNode('shp_locked'), prompt: !!document.querySelector('[data-overflow-prompt]') })`);
    assert('重启后 C 稿保留长标题/缩字结果与锁定底板原位', reC.title.text === '极北雪岛滑翔记' && reC.title.style.size < 72 && reC.layout.glyphCount === 7 && reC.title.overflow === false && reC.title.style.plateId === 'shp_locked' && reC.plate.locked === true && JSON.stringify(reC.plate.transform) === JSON.stringify(lockedPlateBefore) && reC.prompt === false, JSON.stringify({ size: reC.title.style.size, plate: reC.plate.transform, ov: reC.title.overflow }));
    await cdp.evaluate(`document.querySelector('#layerList .lp-row[data-node="txt_locked_title"]').click()`);
    await sleep(220);
    await typeText('极北雪岛滑翔记 更长标题测试', 400);
    const reCOver = await cdp.evaluate(`({ title: coverStudio.getNode('txt_locked_title'), plate: coverStudio.getNode('shp_locked'), prompt: document.getElementById('selOverflow')?.textContent || '' })`);
    assert('重启后继续输入更长标题仍提示溢出且锁定底板未移动', reCOver.title.overflow === true && /文字溢出关联底板/.test(reCOver.prompt) && JSON.stringify(reCOver.plate.transform) === JSON.stringify(lockedPlateBefore), JSON.stringify({ ov: reCOver.title.overflow, plate: reCOver.plate.transform }));

    const runtimeErrors = errors.filter((e) => !/favicon|Failed to load resource/i.test(String(e)));
    assert('浏览器运行期间无脚本异常', runtimeErrors.length === 0, runtimeErrors.join(' | ').slice(0, 400));
  } finally {
    try {
      cdp?.ws.close();
    } catch {}
    chrome.kill('SIGTERM');
    await stopServer(server);
    // /tmp 偶发 EAGAIN，交给带重试的 rmRf，避免清理失败盖掉真正的断言错误
    await rmRf(COPY_DIR);
  }

  // ── 9. 整理交付：在副本里贴合实测字框、保存缩略图并生成交付物（仓库 portfolio/ 保持基线） ──
  const CURATE_DIR = '/tmp/cover-studio-stage03-curate';
  await rmRf(CURATE_DIR);
  await fs.cp(path.join(ROOT, 'portfolio'), CURATE_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/seed-stage03.mjs')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, COVER_STUDIO_DATA_DIR: CURATE_DIR },
  });
  server = await startServer(CURATE_DIR);
  const chrome2 = spawn(
    chromeBin,
    [
      '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars',
      '--force-device-scale-factor=1', '--window-size=1720,1120',
      `--remote-debugging-port=${CDP_PORT + 1}`, `--user-data-dir=${profile}-curate`, 'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] }
  );
  let cdp2;
  try {
    const wsUrl = await waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT + 1}/json/list`)).json();
      return list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    }, 'Chrome DevTools (curate)');
    cdp2 = new Cdp(wsUrl);
    await cdp2.ready;
    await cdp2.send('Runtime.enable');
    await cdp2.send('Page.enable');
    await cdp2.send('Emulation.setDeviceMetricsOverride', { width: 1720, height: 1120, deviceScaleFactor: 1, mobile: false });
    await cdp2.send('Page.navigate', { url: BASE });
    await waitFor(() => cdp2.evaluate('window.__coverStudioReady === true'), '工作台初始化 (curate)');
    const portfolio = await api('/api/portfolio');
    const project = portfolio.projects.find((p) => p.name.includes('标题样张'));
    const [a, b, c] = ['A稿', 'B稿', 'C稿'].map((prefix) => project.variants.find((v) => v.name.startsWith(prefix)));
    const openCur = async (variantId) => {
      await cdp2.evaluate(`coverStudio.openVariant('${project.projectId}', '${variantId}')`);
      await waitFor(async () => (await cdp2.evaluate('coverStudio.getDraftInfo().variantId')) === variantId, '打开稿件 (curate)');
      await sleep(320);
    };
    const fitAndSave = async (variantId) => {
      const ids = await cdp2.evaluate(`coverStudio.getLayers().filter((n) => n.type === 'text').map((n) => n.nodeId)`);
      await cdp2.evaluate(`coverStudio.refitTextNodes(${JSON.stringify(ids)})`);
      await sleep(350);
      await cdp2.evaluate('coverStudio.save()');
      await sleep(600);
    };

    await openCur(b.variantId);
    await fitAndSave(b.variantId);
    await openCur(c.variantId);
    await fitAndSave(c.variantId);

    await openCur(a.variantId);
    await fitAndSave(a.variantId);
    await cdp2.evaluate(`document.querySelector('#layerList .lp-row[data-node="txt_title"]').click()`);
    await sleep(280);
    // 交付：原尺寸 PNG、缩略图 PNG、工程 JSON、工作台截图
    const exportA = await cdp2.evaluate('coverStudio.exportDataUrl()');
    const exportBuf = dataUrlToBuffer(exportA);
    await fs.writeFile(path.join(OUT, '标题样张.png'), exportBuf);
    const thumbUrl = await cdp2.evaluate(`(async () => {
      const img = new Image();
      img.src = coverStudio.exportDataUrl();
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 360;
      c.height = 480;
      const x = c.getContext('2d');
      x.imageSmoothingQuality = 'high';
      x.drawImage(img, 0, 0, 360, 480);
      return c.toDataURL('image/png');
    })()`);
    await fs.writeFile(path.join(OUT, '标题样张-缩略图.png'), dataUrlToBuffer(thumbUrl));
    await cdp2.screenshot(path.join(OUT, 'app-stage03-specimen.png'));
    await fs.copyFile(
      path.join(CURATE_DIR, 'projects', project.projectId, 'variants', a.variantId, 'draft.json'),
      path.join(OUT, '标题样张-工程.json')
    );
    // 另存缺字体与锁定底板两稿的截图证据
    await openCur(b.variantId);
    await cdp2.evaluate(`document.querySelector('#layerList .lp-row[data-node="txt_missing_title"]').click()`);
    await sleep(300);
    await cdp2.screenshot(path.join(OUT, 'app-stage03-B-missing.png'));
    await openCur(c.variantId);
    await cdp2.evaluate(`document.querySelector('#layerList .lp-row[data-node="txt_locked_title"]').click()`);
    await sleep(300);
    await cdp2.screenshot(path.join(OUT, 'app-stage03-C-locked.png'));
    evidence.deliverables = {
      png: 'exports/stage03/标题样张.png',
      thumbnail: 'exports/stage03/标题样张-缩略图.png',
      screenshot: 'exports/stage03/app-stage03-specimen.png',
      width: 1200,
      height: 1600,
      pngBytes: exportBuf.length,
    };
  } finally {
    try {
      cdp2?.ws.close();
    } catch {}
    chrome2.kill('SIGTERM');
    await stopServer(server);
    await rmRf(CURATE_DIR);
  }

  const failed = results.filter((r) => !r.ok);
  const deliverables = [];
  for (const entry of (await fs.readdir(OUT, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name === 'report.json') continue;
    const buf = await fs.readFile(path.join(OUT, entry.name));
    const size = entry.name.endsWith('.png') ? pngSize(buf) : null;
    deliverables.push({ file: entry.name, kind: entry.name.endsWith('.png') ? 'image/png' : 'application/json', bytes: buf.length, width: size?.width, height: size?.height });
  }
  await fs.writeFile(
    path.join(OUT, 'report.json'),
    `${JSON.stringify(
      {
        stage: '03 专业排印与标题特效',
        ranAt: new Date().toISOString(),
        environment: {
          node: process.version,
          browser: evidence.userAgent || 'Chrome headless',
          chromePath: chromeBin,
          viewport: '1720×1120（Emulation 覆盖 1720×1120）',
          fontEnv: 'Noto Sans/Serif/Mono CJK SC；锐字真言体缺失用于验证回退',
          dataDir: '临时副本（/tmp/cover-studio-stage03-copy），仓库 portfolio/ 保持基线',
          seeds: evidence.seeds || null,
          dependencies: '零第三方依赖，仅 Node 内置模块',
        },
        status: failed.length ? '存在未通过项' : '自动化项全部通过；含 3 项未测（见 notCovered）',
        summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
        notCovered: [
          { item: '真实商用字体文件（锐字真言体等）内的字形渲染', status: 'not-tested', reason: '仓库不含商用字体，缺字体回退路径已测' },
          { item: 'Firefox / Safari 字体回退与 Canvas 字距差异', status: 'not-tested', reason: '仅无头 Chrome 实测' },
          { item: 'RTL / 阿拉伯文等双向排版', status: 'not-tested', reason: '当前范围为中英混排与横竖排' },
        ],
        deliverables,
        results,
        evidence,
      },
      null,
      2
    )}\n`
  );
  console.log(`\n阶段 03 浏览器验收：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
