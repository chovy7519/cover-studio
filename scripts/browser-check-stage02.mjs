#!/usr/bin/env node
// 阶段 02 浏览器实测：图层联动、整组旋转/拆组不跳动、拖拽/缩放/画布缩放一致性、
// 锁定保护（父组/键盘/删除）、跨稿标题同步（锁定跳过、按角色匹配）、撤销重做与重开恢复、三稿交付对照
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.COVER_STUDIO_BROWSER_PORT) || 4402;
const CDP_PORT = PORT + 7;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'exports/stage02');
const COPY_DIR = '/tmp/cover-studio-stage02-copy';
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/opt/google/chrome/chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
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
  async mouse(type, x, y, extra = {}) {
    await this.send('Input.dispatchMouseEvent', {
      type,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left',
      buttons: type === 'mousePressed' || type === 'mouseMoved' ? 1 : 0,
      clickCount: 1,
      ...extra,
    });
  }
  async clickAt(pt) {
    await this.mouse('mouseMoved', pt.x, pt.y);
    await this.mouse('mousePressed', pt.x, pt.y);
    await this.mouse('mouseReleased', pt.x, pt.y);
    await sleep(120);
  }
  async drag(from, to, steps = 8) {
    await this.mouse('mouseMoved', from.x, from.y);
    await this.mouse('mousePressed', from.x, from.y);
    for (let i = 1; i <= steps; i += 1) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await this.mouse('mouseMoved', x, y);
      await sleep(25);
    }
    await this.mouse('mouseReleased', to.x, to.y);
    await sleep(150);
  }
  async key(key, extra = {}) {
    const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Escape: 27 };
    const code = codes[key] || 0;
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...extra });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, ...extra });
    await sleep(120);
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

async function main() {
  const chromeBin = await resolveChrome();
  if (!chromeBin) {
    console.log('SKIP 未找到 Chrome/Chromium，可用 CHROME_PATH 指定后重跑 npm run test:browser:stage02');
    return;
  }
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  // 每次实测前在临时副本里重建阶段 02 三稿样例，保证从「A/B/C 原文、C 锁定」的干净基线开始，
  // 且不改动仓库内 portfolio/ 的样例修订号
  await fs.rm(COPY_DIR, { recursive: true, force: true });
  await fs.cp(path.join(ROOT, 'portfolio'), COPY_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/seed-stage02.mjs')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, COVER_STUDIO_DATA_DIR: COPY_DIR },
  });

  let server = await startServer(COPY_DIR);
  const profile = '/tmp/cover-studio-stage02-profile';
  await fs.rm(profile, { recursive: true, force: true });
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

    evidence.userAgent = await cdp.evaluate('navigator.userAgent').catch(() => '');
    const portfolio = await api('/api/portfolio');
    const project = portfolio.projects.find((p) => p.name.includes('自由编辑'));
    assert('作品集中存在阶段 02 三稿样例项目', !!project, JSON.stringify(portfolio.projects.map((p) => p.name)));
    const varA = project.variants.find((v) => v.name.startsWith('A稿'));
    const varB = project.variants.find((v) => v.name.startsWith('B稿'));
    const varC = project.variants.find((v) => v.name.startsWith('C稿'));
    assert('样例包含 A/B/C 三稿', !!varA && !!varB && !!varC);
    const pid = project.projectId;
    evidence.projectId = pid;

    const ready = async () => waitFor(() => cdp.evaluate('window.__coverStudioReady === true'), '工作台初始化');
    const open = async (variantId) => {
      await cdp.evaluate(`coverStudio.openVariant('${pid}', '${variantId}')`);
      await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === variantId, '稿件打开');
      await sleep(250);
    };
    const clientPoint = async (wx, wy) =>
      cdp.evaluate(`(() => { const r = document.getElementById('posterCanvas').getBoundingClientRect(); const s = coverStudio.getState(); return { x: r.left + (${wx} / s.width) * r.width, y: r.top + (${wy} / s.height) * r.height }; })()`);
    const nodePoint = async (nodeId, fx = 0.5, fy = 0.5) => {
      const b = await cdp.evaluate(`coverStudio.getNodeBounds('${nodeId}')`);
      return clientPoint(b.x + b.width * fx, b.y + b.height * fy);
    };
    const clickLayerRow = async (nodeId) => {
      await cdp.evaluate(`document.querySelector('#layerList .lp-row[data-node="${nodeId}"]').click()`);
      await sleep(180);
    };
    const getNotice = () => cdp.evaluate(`document.getElementById('notice').textContent`);

    await cdp.send('Page.navigate', { url: BASE });
    await ready();

    // ── 1. 打开 A 稿：样例结构 ─────────────────────────────
    await open(varA.variantId);
    const aInit = await cdp.evaluate(`({ state: coverStudio.getState(), draft: coverStudio.getDraftInfo() })`);
    assert('A 稿进入图层渲染模式', aInit.state.renderMode === 'layers' && aInit.state.layers.length === 8 && aInit.draft.hasDraft);
    assert('A 稿主标题字号 124，标题组含 3 个子项', aInit.state.layers.find((n) => n.nodeId === 'node_title').style.size === 124 &&
      aInit.state.layers.filter((n) => n.parentId === 'grp_titles').length === 3);
    const listText = await cdp.evaluate(`[...document.querySelectorAll('#layerList .lp-row')].map((el) => el.dataset.node)`);
    assert('左侧图层列表列出全部图层（上层在前）', listText.length === 8 && listText[0] === 'node_postmark', JSON.stringify(listText));

    // 画布点选整组标题
    const titlePt = await nodePoint('node_title');
    await cdp.clickAt(titlePt);
    let sel = await cdp.evaluate('coverStudio.editor.getSelection()');
    assert('画布点中标题即选中整组', JSON.stringify(sel) === JSON.stringify(['grp_titles']), JSON.stringify(sel));
    const panelInfo = await cdp.evaluate(`({ text: document.getElementById('selectionPanel').textContent, name: document.getElementById('selName')?.value })`);
    assert('右侧属性面板显示选中的分组对象', panelInfo.text.includes('分组') && panelInfo.name === '标题组', JSON.stringify(panelInfo));

    // 点中重叠处：画布选上层纸条，再经图层列表选下层原图
    const paperPt = await clientPoint(780, 1100);
    await cdp.clickAt(paperPt);
    const hitPaper = await cdp.evaluate('coverStudio.editor.getSelection()');
    assert('画布点中重叠区域选中上层纸条', JSON.stringify(hitPaper) === JSON.stringify(['node_paper']), JSON.stringify(hitPaper));
    await cdp.evaluate('document.querySelector("#layerList .lp-row[data-node=\\"node_bg\\"] .lp-name").click()');
    await sleep(200);
    assert('可从图层列表选择下层原图（重叠时）', JSON.stringify(await cdp.evaluate('coverStudio.editor.getSelection()')) === JSON.stringify(['node_bg']));
    await cdp.screenshot(path.join(OUT, 'app-A-layers.png'));

    // ── 2. 整组旋转 → 拆组：画面不跳动 ─────────────────────
    await clickLayerRow('grp_titles');
    const handleInfo = await cdp.evaluate(`(() => {
      const r = document.getElementById('posterCanvas').getBoundingClientRect();
      const s = coverStudio.getState();
      const b = coverStudio.getNodeBounds('grp_titles');
      const scale = r.width / s.width;
      return { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, b, scale, W: s.width, H: s.height };
    })()`);
    const toClient = (wx, wy) => ({ x: handleInfo.rect.left + (wx / handleInfo.W) * handleInfo.rect.width, y: handleInfo.rect.top + (wy / handleInfo.H) * handleInfo.rect.height });
    const rotateFrom = toClient(handleInfo.b.cx, handleInfo.b.y - 30 / handleInfo.scale);
    const pivot = toClient(handleInfo.b.cx, handleInfo.b.cy);
    const angle = (20 * Math.PI) / 180;
    const radius = Math.hypot(rotateFrom.x - pivot.x, rotateFrom.y - pivot.y);
    const startAngle = Math.atan2(rotateFrom.y - pivot.y, rotateFrom.x - pivot.x);
    const rotateTo = { x: pivot.x + Math.cos(startAngle + angle) * radius, y: pivot.y + Math.sin(startAngle + angle) * radius };
    await cdp.drag(rotateFrom, rotateTo, 10);
    const groupRotated = await cdp.evaluate('coverStudio.getNode("grp_titles")');
    assert('拖拽旋转手柄整组旋转约 20°', groupRotated && approx(groupRotated.transform.rotate, 20, 2.5), JSON.stringify(groupRotated?.transform));
    const titleRot = await cdp.evaluate('({ t: coverStudio.getNode("node_title"), s: coverStudio.getNode("node_series"), sub: coverStudio.getNode("node_subtitle") })');
    assert('组内子项跟随整组旋转（子项自身 rotate 仍为 0，由父组矩阵带动）', titleRot.t.transform.rotate === 0 && Math.abs(groupRotated.transform.rotate) > 10);

    const beforeSplit = await cdp.evaluate(`coverStudio.exportDataUrl()`);
    await fs.writeFile(path.join(OUT, '拆组前.png'), dataUrlToBuffer(beforeSplit));
    const boundsBefore = await cdp.evaluate(`(() => { const out = {}; for (const id of ['node_title','node_series','node_subtitle']) out[id] = coverStudio.getNodeBounds(id); return out; })()`);
    await cdp.evaluate(`document.querySelector('#floatBar [data-fb="ungroup"]').click()`);
    await sleep(300);
    const afterSplitLayers = await cdp.evaluate('coverStudio.getLayers()');
    assert('拆组后分组移除，三个标题子项回到根层级且保留旋转', !afterSplitLayers.some((n) => n.nodeId === 'grp_titles') && afterSplitLayers.filter((n) => ['node_title', 'node_series', 'node_subtitle'].includes(n.nodeId)).every((n) => n.parentId === null && Math.abs(n.transform.rotate) > 10));
    const boundsAfter = await cdp.evaluate(`(() => { const out = {}; for (const id of ['node_title','node_series','node_subtitle']) out[id] = coverStudio.getNodeBounds(id); return out; })()`);
    let maxShift = 0;
    for (const id of ['node_title', 'node_series', 'node_subtitle']) {
      maxShift = Math.max(maxShift, Math.abs(boundsAfter[id].x - boundsBefore[id].x), Math.abs(boundsAfter[id].y - boundsBefore[id].y));
    }
    assert('拆组后子项画面坐标不变（包围盒最大偏移 < 0.1px）', maxShift < 0.1, `maxShift=${maxShift.toFixed(4)}`);
    // 像素级对照：先把拆组前图存入页面，再比较当前导出
    await cdp.evaluate(`window.__splitBefore = ${JSON.stringify(beforeSplit)}`);
    const splitDiff = await cdp.evaluate(`(async () => {
      const load = async (u) => { const img = new Image(); img.src = u; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
      const a = await load(window.__splitBefore);
      const afterUrl = coverStudio.exportDataUrl();
      const b = await load(afterUrl);
      let diff = 0;
      for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i+1] !== b[i+1] || a[i+2] !== b[i+2] || a[i+3] !== b[i+3]) diff += 1;
      return { diff, total: a.length / 4, afterUrl };
    })()`);
    await fs.writeFile(path.join(OUT, '拆组后.png'), dataUrlToBuffer(splitDiff.afterUrl));
    assert('拆组前后导出画面差异 < 0.2%（仅抗锯齿级别，无位移跳动）', splitDiff.diff / splitDiff.total < 0.002, `diff=${splitDiff.diff}/${splitDiff.total}（${((splitDiff.diff / splitDiff.total) * 100).toFixed(3)}%）`);
    evidence.splitPixelDiff = splitDiff.diff;

    // ── 2.5 重组与可见性 ──────────────────────────────────
    await cdp.evaluate(`coverStudio.editor.selectNodes(['node_title','node_series','node_subtitle'])`);
    await sleep(160);
    await cdp.evaluate('coverStudio.editor.groupSelection()');
    await sleep(260);
    const regrouped = await cdp.evaluate(`({ layers: coverStudio.getLayers(), sel: coverStudio.editor.getSelection(), bounds: { title: coverStudio.getNodeBounds('node_title'), series: coverStudio.getNodeBounds('node_series'), subtitle: coverStudio.getNodeBounds('node_subtitle') } })`);
    const regroupGroup = regrouped.layers.find((n) => n.type === 'group');
    const regroupChildren = ['node_title', 'node_series', 'node_subtitle'].map((id) => regrouped.layers.find((n) => n.nodeId === id));
    assert(
      '重组：三个标题合并进同一分组，子项画面坐标不变',
      !!regroupGroup &&
        regroupChildren.every((n) => n.parentId === regroupGroup.nodeId) &&
        approx(regrouped.bounds.title.x, boundsAfter.node_title.x, 0.2) &&
        approx(regrouped.bounds.title.y, boundsAfter.node_title.y, 0.2) &&
        approx(regrouped.bounds.subtitle.y, boundsAfter.node_subtitle.y, 0.2),
      JSON.stringify({ group: regroupGroup?.nodeId, bounds: regrouped.bounds })
    );
    evidence.regroup = { groupId: regroupGroup?.nodeId, children: regroupChildren.map((n) => n.nodeId), bounds: regrouped.bounds };

    const visBaseUrl = await cdp.evaluate('coverStudio.exportDataUrl()');
    const visBaseHash = sha(dataUrlToBuffer(visBaseUrl));
    const titleBeforeHide = await cdp.evaluate(`coverStudio.getNode('node_title').transform`);
    await cdp.evaluate(`coverStudio.editor.toggleVisible('node_subtitle')`);
    await sleep(240);
    const hidden = await cdp.evaluate(`({ node: coverStudio.getNode('node_subtitle'), url: coverStudio.exportDataUrl(), title: coverStudio.getNode('node_title') })`);
    assert(
      '隐藏副标题：该图层 visible=false、画面变化且其他标题不动',
      hidden.node.visible === false && sha(dataUrlToBuffer(hidden.url)) !== visBaseHash && JSON.stringify(hidden.title.transform) === JSON.stringify(titleBeforeHide),
      JSON.stringify({ visible: hidden.node.visible })
    );
    await fs.writeFile(path.join(OUT, '隐藏副标题.png'), dataUrlToBuffer(hidden.url));
    await cdp.evaluate(`coverStudio.editor.toggleVisible('node_subtitle')`);
    await sleep(240);
    const shown = await cdp.evaluate(`({ node: coverStudio.getNode('node_subtitle'), url: coverStudio.exportDataUrl() })`);
    assert(
      '恢复显示后导图与隐藏前逐像素一致',
      shown.node.visible === true && sha(dataUrlToBuffer(shown.url)) === visBaseHash,
      JSON.stringify({ visible: shown.node.visible })
    );
    evidence.visibility = { hidden: hidden.node.visible, restored: shown.node.visible, hiddenDiffers: sha(dataUrlToBuffer(hidden.url)) !== visBaseHash };

    // 重新拆回根层级，后续用例仍以「拆组后」为基线
    await cdp.evaluate(`coverStudio.editor.selectNodes([${JSON.stringify(regroupGroup.nodeId)}])`);
    await sleep(150);
    await cdp.evaluate('coverStudio.editor.ungroupSelection()');
    await sleep(240);
    const backToRoot = await cdp.evaluate(`coverStudio.getLayers()`);
    assert(
      '取消重组后三个标题回到根层级（后续基线不变）',
      ['node_title', 'node_series', 'node_subtitle'].every((id) => backToRoot.find((n) => n.nodeId === id)?.parentId === null),
      JSON.stringify(backToRoot.filter((n) => ['node_title', 'node_series', 'node_subtitle'].includes(n.nodeId)).map((n) => `${n.nodeId}:${n.parentId}`))
    );

    // ── 3. 拆组后只移动主标题 + 画布缩放查看一致性 ─────────
    await clickLayerRow('node_title');
    const beforeMove = await cdp.evaluate(`({ t: coverStudio.getNode('node_title'), s: coverStudio.getNode('node_subtitle') })`);
    const titleNow = await cdp.evaluate('coverStudio.getNodeBounds("node_title")');
    const scaleInfo = await cdp.evaluate(`(() => { const r = document.getElementById('posterCanvas').getBoundingClientRect(); const s = coverStudio.getState(); return { left: r.left, top: r.top, width: r.width, height: r.height, W: s.width, H: s.height }; })()`);
    const dragWorld = { x: 45, y: -28 };
    const dragFrom = { x: scaleInfo.left + ((titleNow.x + titleNow.width / 2) / scaleInfo.W) * scaleInfo.width, y: scaleInfo.top + ((titleNow.y + titleNow.height / 2) / scaleInfo.H) * scaleInfo.height };
    const dragTo = { x: dragFrom.x + (dragWorld.x / scaleInfo.W) * scaleInfo.width, y: dragFrom.y + (dragWorld.y / scaleInfo.H) * scaleInfo.height };
    await cdp.drag(dragFrom, dragTo, 8);
    const afterMove = await cdp.evaluate(`({ t: coverStudio.getNode('node_title'), s: coverStudio.getNode('node_subtitle') })`);
    assert('拖动只移动选中的主标题', approx(afterMove.t.transform.x - beforeMove.t.transform.x, dragWorld.x, 2.5) && approx(afterMove.t.transform.y - beforeMove.t.transform.y, dragWorld.y, 2.5),
      JSON.stringify({ dx: afterMove.t.transform.x - beforeMove.t.transform.x, dy: afterMove.t.transform.y - beforeMove.t.transform.y }));
    assert('同层级其他标题未被带动', JSON.stringify(afterMove.s.transform) === JSON.stringify(beforeMove.s.transform));

    // 画布查看缩放：只改查看比例，不改数据与导出
    const exportBeforeZoom = await cdp.evaluate('coverStudio.exportDataUrl()');
    await cdp.evaluate('coverStudio.setViewZoom(0.6)');
    await sleep(200);
    const zoomInfo = await cdp.evaluate(`(() => { const r = document.getElementById('posterCanvas').getBoundingClientRect(); const s = coverStudio.getState(); return { left: r.left, top: r.top, width: r.width, height: r.height, W: s.width, H: s.height, zoom: coverStudio.getViewZoom() }; })()`);
    const exportAtZoom = await cdp.evaluate('coverStudio.exportDataUrl()');
    assert('缩小查看比例后导出图完全一致', sha(dataUrlToBuffer(exportBeforeZoom)) === sha(dataUrlToBuffer(exportAtZoom)));
    assert('查看比例缩小后画布显示尺寸按比例缩小', zoomInfo.zoom === 0.6 && zoomInfo.width < scaleInfo.width * 0.75);
    const titleZoom = await cdp.evaluate('coverStudio.getNodeBounds("node_title")');
    const zoomFrom = { x: zoomInfo.left + ((titleZoom.x + titleZoom.width / 2) / zoomInfo.W) * zoomInfo.width, y: zoomInfo.top + ((titleZoom.y + titleZoom.height / 2) / zoomInfo.H) * zoomInfo.height };
    const screenDelta = { x: 36, y: 18 };
    const expectWorld = { x: (screenDelta.x / zoomInfo.width) * zoomInfo.W, y: (screenDelta.y / zoomInfo.height) * zoomInfo.H };
    await cdp.drag(zoomFrom, { x: zoomFrom.x + screenDelta.x, y: zoomFrom.y + screenDelta.y }, 8);
    const titleAfterZoomDrag = await cdp.evaluate('coverStudio.getNode("node_title")');
    const zoomDx = titleAfterZoomDrag.transform.x - afterMove.t.transform.x;
    const zoomDy = titleAfterZoomDrag.transform.y - afterMove.t.transform.y;
    assert('缩小预览后拖动：世界坐标位移与选框/导出坐标一致', approx(zoomDx, expectWorld.x, 2) && approx(zoomDy, expectWorld.y, 2), JSON.stringify({ zoomDx, zoomDy, expectWorld }));
    await cdp.evaluate('coverStudio.setViewZoom(1)');
    await sleep(150);

    // ── 3.5 编辑操作证据：缩放 / 对齐 / 调色 / 裁切 / 层序 ──
    await open(varA.variantId);
    const applyField = async (scope, key, value, selector = 'input') => {
      await cdp.evaluate(`(() => {
        const el = document.querySelector('#selectionPanel ${selector}[data-scope="${scope}"][data-key="${key}"]');
        if (!el) return false;
        el.focus();
        el.value = ${JSON.stringify(String(value))};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await sleep(220);
    };
    const exportNow = async () => cdp.evaluate('coverStudio.exportDataUrl()');

    // 缩放：纸条宽度 480 → 560，导出画面变化，撤销恢复
    await clickLayerRow('node_paper');
    const paperBefore = await cdp.evaluate('coverStudio.getNode("node_paper")');
    const pngBeforeScale = await exportNow();
    await applyField('transform', 'w', 560);
    const paperScaled = await cdp.evaluate('coverStudio.getNode("node_paper")');
    const pngScaled = await exportNow();
    assert('缩放：属性面板改宽后图层包围盒与画面同步变化', approx(paperScaled.transform.w, 560, 0.6) && sha(dataUrlToBuffer(pngBeforeScale)) !== sha(dataUrlToBuffer(pngScaled)),
      JSON.stringify({ before: paperBefore.transform.w, after: paperScaled.transform.w }));
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(200);
    assert('缩放：撤销恢复原宽度与画面', approx((await cdp.evaluate('coverStudio.getNode("node_paper").transform.w')), paperBefore.transform.w, 0.6));

    // 对齐：系列名 + 副标选中后左对齐
    await cdp.evaluate(`coverStudio.editor.selectNodes(['node_series','node_subtitle'])`);
    await sleep(150);
    const alignBefore = await cdp.evaluate(`(() => ({ s: coverStudio.getNode('node_series').transform.x, t: coverStudio.getNode('node_subtitle').transform.x }))()`);
    await cdp.evaluate(`coverStudio.editor.alignSelection('left')`);
    await sleep(220);
    const alignAfter = await cdp.evaluate(`(() => { const bs = coverStudio.getNodeBounds('node_series'); const bt = coverStudio.getNodeBounds('node_subtitle'); return { s: bs.x, t: bt.x }; })()`);
    assert('对齐：多选后左对齐使两对象左边缘一致', approx(alignAfter.s, alignAfter.t, 1) && Math.abs(alignBefore.s - alignBefore.t) > 1, JSON.stringify({ alignBefore, alignAfter }));
    await cdp.screenshot(path.join(OUT, 'app-op-align.png'));
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(200);

    // 调色：主图亮度 1 → 1.3，导出变化，撤销恢复
    await clickLayerRow('node_bg');
    const pngBeforeTone = await exportNow();
    await applyField('style', 'brightness', 1.3);
    const bgToned = await cdp.evaluate('coverStudio.getNode("node_bg")');
    const pngToned = await exportNow();
    assert('调色：亮度参数写入图层且导出画面变化', approx(bgToned.style.brightness, 1.3, 0.01) && sha(dataUrlToBuffer(pngBeforeTone)) !== sha(dataUrlToBuffer(pngToned)),
      JSON.stringify({ brightness: bgToned.style.brightness }));
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(200);
    assert('调色：撤销恢复亮度 1 且画面还原', approx((await cdp.evaluate('coverStudio.getNode("node_bg").style.brightness')), 1, 0.01) && sha(dataUrlToBuffer(await exportNow())) === sha(dataUrlToBuffer(pngBeforeTone)));

    // 裁切：主图取景缩放 1 → 1.25（cover 裁切变化）
    const pngBeforeCrop = await exportNow();
    const bgOriginalZoom = await cdp.evaluate('coverStudio.getNode("node_bg").style.zoom');
    await applyField('style', 'zoom', 1.25);
    const bgCropped = await cdp.evaluate('coverStudio.getNode("node_bg")');
    const pngCropped = await exportNow();
    assert('裁切：取景缩放写入图层且画面裁切变化', approx(bgCropped.style.zoom, 1.25, 0.03) && sha(dataUrlToBuffer(pngBeforeCrop)) !== sha(dataUrlToBuffer(pngCropped)),
      JSON.stringify({ zoom: bgCropped.style.zoom }));
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(200);
    const cropUndoZoom = await cdp.evaluate('coverStudio.getNode("node_bg").style.zoom');
    const cropUndoHash = sha(dataUrlToBuffer(await exportNow()));
    assert('裁切：撤销恢复原取景与画面', approx(cropUndoZoom, bgOriginalZoom, 0.01) && cropUndoHash === sha(dataUrlToBuffer(pngBeforeCrop)), JSON.stringify({ cropUndoZoom, bgOriginalZoom, same: cropUndoHash === sha(dataUrlToBuffer(pngBeforeCrop)) }));

    // 层序：纸条上移一层 → 顺序变化；撤销还原
    const orderBeforeMove = await cdp.evaluate('coverStudio.getLayers().map((n) => n.nodeId)');
    const pngBeforeOrder = await exportNow();
    await clickLayerRow('node_paper');
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="up"]').click()`);
    await sleep(220);
    const orderAfterMove = await cdp.evaluate('coverStudio.getLayers().map((n) => n.nodeId)');
    assert('层序：上移一层改变同级顺序且重绘画面', orderAfterMove.indexOf('node_paper') === orderBeforeMove.indexOf('node_paper') + 1 && sha(dataUrlToBuffer(pngBeforeOrder)) !== sha(dataUrlToBuffer(await exportNow())),
      JSON.stringify({ before: orderBeforeMove.indexOf('node_paper'), after: orderAfterMove.indexOf('node_paper') }));
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(200);
    assert('层序：撤销恢复原顺序', JSON.stringify(await cdp.evaluate('coverStudio.getLayers().map((n) => n.nodeId)')) === JSON.stringify(orderBeforeMove));
    evidence.editOps = { scale: { before: paperBefore.transform.w, after: paperScaled.transform.w }, align: { before: alignBefore, after: alignAfter }, tone: bgToned.style.brightness, crop: bgCropped.style.zoom, order: { before: orderBeforeMove.indexOf('node_paper'), after: orderAfterMove.indexOf('node_paper') } };

    // ── 4. 锁定保护：标志 + 父组/键盘/删除统一规则 ─────────
    await clickLayerRow('node_logo');
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="lock"]').click()`);
    await sleep(180);
    const logoLocked = await cdp.evaluate('coverStudio.getNode("node_logo")');
    assert('在属性面板锁定标志图层', logoLocked.locked === true);
    const logoBefore = JSON.parse(JSON.stringify(logoLocked.transform));
    const logoPt = await nodePoint('node_logo');
    await cdp.drag(logoPt, { x: logoPt.x + 40, y: logoPt.y + 30 }, 6);
    const logoAfterDrag = await cdp.evaluate('coverStudio.getNode("node_logo").transform');
    const dragNotice = await getNotice();
    assert('拖动锁定标志被阻止并提示原因', JSON.stringify(logoAfterDrag) === JSON.stringify(logoBefore) && /锁定/.test(dragNotice) && /整组保持原位/.test(dragNotice), dragNotice);
    await cdp.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
    await cdp.key('ArrowRight');
    await cdp.key('ArrowDown');
    assert('键盘移动锁定标志无效', JSON.stringify(await cdp.evaluate('coverStudio.getNode("node_logo").transform')) === JSON.stringify(logoBefore));
    await cdp.key('Delete');
    assert('删除锁定标志被阻止且对象仍在', !!(await cdp.evaluate('coverStudio.getNode("node_logo")')) && /锁定/.test(await getNotice()));
    // 文字编辑被禁用
    await clickLayerRow('node_title');
    await clickLayerRow('node_logo');
    assert('锁定图层的属性输入被禁用', await cdp.evaluate(`document.querySelector('#selectionPanel input[data-key="x"]').disabled === true`));

    // 保存 A 稿当前结构（拆组后状态、标志锁定、标题移动）
    const savedA = await cdp.evaluate(`(async () => { await coverStudio.save(); return { draft: coverStudio.getDraftInfo(), layers: coverStudio.getLayers() }; })()`);
    assert('保存 A 稿结构修改', savedA.draft.revision >= 2, JSON.stringify(savedA.draft));
    const orderA = savedA.layers.map((n) => n.nodeId);
    evidence.orderA = orderA;

    // ── 5. C 稿：锁定标题的父组/键盘/删除保护 ───────────────
    await open(varC.variantId);
    const cInit = await cdp.evaluate('coverStudio.getState()');
    assert('C 稿主标题本身锁定且字号 112', cInit.layers.find((n) => n.nodeId === 'node_title').locked === true && cInit.layers.find((n) => n.nodeId === 'node_title').style.size === 112);
    await clickLayerRow('grp_titles');
    const cGroupBefore = await cdp.evaluate(`(() => { const ids = ['grp_titles','node_title','node_series','node_subtitle']; const out = {}; for (const id of ids) out[id] = coverStudio.getNode(id); return out; })()`);
    const cGroupPt = await nodePoint('node_title');
    await cdp.drag(cGroupPt, { x: cGroupPt.x + 50, y: cGroupPt.y + 20 }, 6);
    const cGroupNotice = await getNotice();
    const cGroupAfter = await cdp.evaluate(`(() => { const ids = ['grp_titles','node_title','node_series','node_subtitle']; const out = {}; for (const id of ids) out[id] = coverStudio.getNode(id); return out; })()`);
    assert('移动含锁定标题的父组被阻止，整组保持原位并提示', JSON.stringify(cGroupAfter) === JSON.stringify(cGroupBefore) && /锁定/.test(cGroupNotice) && /整组保持原位/.test(cGroupNotice), cGroupNotice);
    await cdp.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
    await cdp.key('ArrowRight');
    await cdp.key('Delete');
    const cGroupAfterKeys = await cdp.evaluate(`(() => { const ids = ['grp_titles','node_title','node_series','node_subtitle']; const out = {}; for (const id of ids) out[id] = coverStudio.getNode(id); return out; })()`);
    assert('键盘移动/删除锁定标题的父组同样被阻止', JSON.stringify(cGroupAfterKeys) === JSON.stringify(cGroupBefore) && /锁定/.test(await getNotice()));
    await cdp.evaluate(`document.querySelector('#floatBar [data-fb="enter"]').click()`);
    await sleep(200);
    const enteredSel = await cdp.evaluate('coverStudio.editor.getSelection()');
    const enteredChild = await cdp.evaluate(`coverStudio.getNode(coverStudio.editor.getSelection()[0])`);
    assert('进入组内后选中的是组内子项', enteredSel.length === 1 && enteredChild.parentId === 'grp_titles', JSON.stringify(enteredSel));
    await clickLayerRow('node_title');
    assert('进入组内后可直接选中锁定主标题', JSON.stringify(await cdp.evaluate('coverStudio.editor.getSelection()')) === JSON.stringify(['node_title']));
    assert('C 稿锁定主标题文案输入被禁用', await cdp.evaluate(`document.querySelector('#selectionPanel textarea[data-key="text"]').disabled === true`));
    await cdp.evaluate('coverStudio.editor.exitGroup()');
    await sleep(180);
    await cdp.screenshot(path.join(OUT, 'app-C-locked.png'));

    // ── 6. 回到 A：改主标题 → 同步 B/C ──────────────────────
    await open(varA.variantId);
    await clickLayerRow('node_title');
    const typeTitle = async (text) => {
      await cdp.evaluate(`(() => {
        const ta = document.querySelector('#selectionPanel textarea[data-key="text"]');
        ta.focus();
        ta.value = ${JSON.stringify(text)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await sleep(200);
    };
    await typeTitle('极北雪岛滑翔记');
    const aEdited = await cdp.evaluate('coverStudio.getNode("node_title")');
    assert('A 稿主标题改为「极北雪岛滑翔记」并自动贴合包围盒', aEdited.text === '极北雪岛滑翔记' && aEdited.transform.w > 400, JSON.stringify({ w: aEdited.transform.w }));

    const bBefore = await getEngine(pid, varB.variantId);
    const cBefore = await getEngine(pid, varC.variantId);
    const bLayersBefore = bBefore.aspects['3:4'].layers;
    assert('同步前 B 稿仍为原文、字号 100', bLayersBefore.find((n) => n.role === 'title').text === '极北雪岛' && bLayersBefore.find((n) => n.role === 'title').style.size === 100);
    assert('同步前 C 稿为原文、字号 112 且锁定', cBefore.aspects['3:4'].layers.find((n) => n.role === 'title').text === '极北雪岛' && cBefore.aspects['3:4'].layers.find((n) => n.role === 'title').style.size === 112 && cBefore.aspects['3:4'].layers.find((n) => n.role === 'title').locked === true);

    // 打开同步对话框
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="sync-title"]').click()`);
    await waitFor(async () => !(await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`)) && (await cdp.evaluate(`document.querySelectorAll('#syncModal .sync-row').length`)) >= 2, '同步对话框打开');
    await sleep(250);
    const modalInfo = await cdp.evaluate(`(() => {
      const rows = [...document.querySelectorAll('#syncModal .sync-row')];
      return rows.map((row) => ({ text: row.textContent.replace(/\\s+/g, ' ').trim(), hasCheckbox: !!row.querySelector('input[type="checkbox"]'), skipped: row.classList.contains('skip') }));
    })()`);
    const bRow = modalInfo.find((r) => r.text.includes('B稿'));
    const cRow = modalInfo.find((r) => r.text.includes('C稿'));
    assert('同步预览：B 稿匹配成功且显示改前/改后文本', !!bRow && bRow.hasCheckbox && bRow.text.includes('极北雪岛') && bRow.text.includes('极北雪岛滑翔记') && !bRow.skipped, JSON.stringify(bRow));
    assert('同步预览：C 稿被跳过并说明锁定原因', !!cRow && cRow.skipped && !cRow.hasCheckbox && /跳过/.test(cRow.text) && /锁定/.test(cRow.text), JSON.stringify(cRow));
    await cdp.screenshot(path.join(OUT, 'app-sync-modal.png'));
    const bBeforePng = await cdp.evaluate('coverStudio.exportDataUrl()');

    await cdp.evaluate(`document.querySelector('#syncModal [data-modal="confirm"]').click()`);
    await waitFor(async () => await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`), '同步完成关闭对话框');
    await sleep(400);
    const syncNotice = await getNotice();
    assert('同步完成提示包含 B 与 C 跳过原因', /B稿/.test(syncNotice) && /跳过/.test(syncNotice) && /锁定/.test(syncNotice), syncNotice);
    const aAfterSync = await cdp.evaluate('coverStudio.exportDataUrl()');
    assert('同步不改动源稿 A（导出 MD5 与同步前一致）', sha(dataUrlToBuffer(bBeforePng)) === sha(dataUrlToBuffer(aAfterSync)));
    await fs.writeFile(path.join(OUT, '同步后-A稿（源稿未变）.png'), dataUrlToBuffer(aAfterSync));
    const bAfter = await getEngine(pid, varB.variantId);
    const cAfter = await getEngine(pid, varC.variantId);
    const bTitleAfter = bAfter.aspects['3:4'].layers.find((n) => n.role === 'title');
    const cTitleAfter = cAfter.aspects['3:4'].layers.find((n) => n.role === 'title');
    assert('只有 B 更新为「极北雪岛滑翔记」', bTitleAfter.text === '极北雪岛滑翔记');
    assert('C 保持原文「极北雪岛」', cTitleAfter.text === '极北雪岛' && cTitleAfter.locked === true && cTitleAfter.style.size === 112);
    const bTitleBefore = bLayersBefore.find((n) => n.role === 'title');
    assert('B 稿保留自己的样式（字号 100、字体、颜色）', bTitleAfter.style.size === 100 && bTitleAfter.style.font === bTitleBefore.style.font && bTitleAfter.style.color === bTitleBefore.style.color && bTitleAfter.style.weight === bTitleBefore.style.weight);
    assert('B 稿保留裁切（slots 完全一致）', JSON.stringify(bAfter.aspects['3:4'].slots) === JSON.stringify(bBefore.aspects['3:4'].slots));
    assert('B 稿保留图层顺序与父子关系', JSON.stringify(bAfter.aspects['3:4'].layers.map((n) => `${n.nodeId}:${n.parentId}`)) === JSON.stringify(bLayersBefore.map((n) => `${n.nodeId}:${n.parentId}`)));
    assert('B 稿标题包围盒按自身字号放大（不与 A 混用尺寸）', bTitleAfter.transform.w > bTitleBefore.transform.w && Math.abs(bTitleAfter.style.size - 100) < 0.01, JSON.stringify({ wb: bTitleBefore.transform.w, wa: bTitleAfter.transform.w }));
    evidence.bSync = { before: bTitleBefore.text, after: bTitleAfter.text, size: bTitleAfter.style.size };

    // 同步后保存 A（画面应与同步前一致，对照图已在前面按「源稿未变」存档）
    await cdp.evaluate('(async () => { await coverStudio.save(); return true; })()');

    // ── 7. 再改 A：B 不跟随；撤销改字 → 撤销同步 → 重做 ────
    await typeTitle('极北雪岛滑翔记 改2');
    const aSecond = await cdp.evaluate('coverStudio.getNode("node_title")');
    assert('再次编辑 A 稿主标题', aSecond.text === '极北雪岛滑翔记 改2');
    const bStill = await getEngine(pid, varB.variantId);
    assert('再次改 A 后 B 不自动跟随（仍为滑翔记）', bStill.aspects['3:4'].layers.find((n) => n.role === 'title').text === '极北雪岛滑翔记');

    await cdp.evaluate('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
    // 撤销最后一次改字（改2）
    await cdp.evaluate(`document.getElementById('lpUndo').click()`);
    await sleep(250);
    assert('撤销最后一次改字：A 回到「极北雪岛滑翔记」', (await cdp.evaluate('coverStudio.getNode("node_title")')).text === '极北雪岛滑翔记');
    // 再撤销同步：B 恢复原文（A 的第一次改字仍保留）
    await cdp.evaluate(`document.getElementById('lpUndo').click()`);
    await sleep(500);
    const bUndone = await getEngine(pid, varB.variantId);
    const bUndoneTitle = bUndone.aspects['3:4'].layers.find((n) => n.role === 'title');
    assert('再撤销同步：B 恢复原文「极北雪岛」并保留样式/顺序', bUndoneTitle.text === '极北雪岛' && bUndoneTitle.style.size === 100 && JSON.stringify(bUndone.aspects['3:4'].layers.map((n) => n.nodeId)) === JSON.stringify(bLayersBefore.map((n) => n.nodeId)), bUndoneTitle.text);
    assert('撤销同步后 A 保持第一次改字结果', (await cdp.evaluate('coverStudio.getNode("node_title")')).text === '极北雪岛滑翔记');
    // 继续撤销 A 的第一次改字，再重做两次（改字 → 同步）
    await cdp.evaluate(`document.getElementById('lpUndo').click()`);
    await sleep(250);
    assert('继续撤销改字：A 回到原文「极北雪岛」', (await cdp.evaluate('coverStudio.getNode("node_title")')).text === '极北雪岛');
    await cdp.evaluate(`document.getElementById('lpRedo').click()`);
    await sleep(300);
    await cdp.evaluate(`document.getElementById('lpRedo').click()`);
    await sleep(500);
    const bRedone = await getEngine(pid, varB.variantId);
    const aRedone = await cdp.evaluate('coverStudio.getNode("node_title")');
    assert('重做改字与同步：A/B 均恢复为「极北雪岛滑翔记」', bRedone.aspects['3:4'].layers.find((n) => n.role === 'title').text === '极北雪岛滑翔记' && aRedone.text === '极北雪岛滑翔记', JSON.stringify({ a: aRedone.text, b: bRedone.aspects['3:4'].layers.find((n) => n.role === 'title').text }));

    // ── 8. 保存、重开（模拟重启恢复）检查标题/图层顺序/锁定 ─
    const finalSave = await cdp.evaluate(`(async () => { await coverStudio.save(); return { draft: coverStudio.getDraftInfo(), layers: coverStudio.getLayers() }; })()`);
    evidence.finalRevision = finalSave.draft.revision;
    await stopServer(server);
    server = await startServer(COPY_DIR);
    await cdp.send('Page.navigate', { url: `${BASE}/?variant=${pid}:${varA.variantId}` });
    await ready();
    await waitFor(async () => (await cdp.evaluate('coverStudio.getDraftInfo().variantId')) === varA.variantId, '重启后重开 A 稿');
    const reloadedA = await cdp.evaluate('({ state: coverStudio.getState(), title: coverStudio.getNode("node_title"), logo: coverStudio.getNode("node_logo") })');
    assert('重开 A 稿：标题文案保持', reloadedA.title.text === '极北雪岛滑翔记');
    assert('重开 A 稿：图层顺序保持', JSON.stringify(reloadedA.state.layers.map((n) => n.nodeId)) === JSON.stringify(orderA), JSON.stringify(reloadedA.state.layers.map((n) => n.nodeId)));
    assert('重开 A 稿：锁定状态与拆组后旋转保持', reloadedA.logo.locked === true && reloadedA.title.parentId === null && Math.abs(reloadedA.title.transform.rotate) > 10);
    const reloadedC = await getEngine(pid, varC.variantId);
    assert('重开作品集：C 稿标题锁定与原文保持', reloadedC.aspects['3:4'].layers.find((n) => n.role === 'title').locked === true && reloadedC.aspects['3:4'].layers.find((n) => n.role === 'title').text === '极北雪岛');
    await cdp.screenshot(path.join(OUT, 'app-reloaded-A.png'));

    // 旧版渲染路径对照仍可用（只读切换，不改数据）
    await cdp.evaluate(`document.getElementById('lpCompare').click()`);
    await sleep(250);
    const compareOn = await cdp.evaluate('coverStudio.editor.isLegacyCompare()');
    await cdp.evaluate(`document.getElementById('lpCompare').click()`);
    await sleep(200);
    assert('旧版整版渲染对照可切换且回到图层渲染', compareOn === true && (await cdp.evaluate('coverStudio.editor.isLegacyCompare()')) === false);

    // 同步后 B 稿对照图（B 已同步为滑翔记，保持小字号）
    await open(varB.variantId);
    const bSyncedState = await cdp.evaluate('({ title: coverStudio.getNode("node_title"), url: coverStudio.exportDataUrl() })');
    await fs.writeFile(path.join(OUT, '同步后-B稿.png'), dataUrlToBuffer(bSyncedState.url));
    assert('同步后 B 稿画面可独立打开且保留小字号', bSyncedState.title.text === '极北雪岛滑翔记' && bSyncedState.title.style.size === 100);

    // ── 8. 同步边界：缺标题 / 匹配不唯一 ─────────────────────
    const putEngine = (variantId, engine) =>
      api(`/api/projects/${pid}/variants/${variantId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ engine, baseRevision: engine.revision }) });
    const bRestore = JSON.parse(JSON.stringify(await getEngine(pid, varB.variantId)));
    const readSyncRows = async () => {
      await cdp.evaluate('coverStudio.editor.selectNode("node_title")');
      await sleep(180);
      await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="sync-title"]').click()`);
      await waitFor(async () => !(await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`)), '同步对话框打开');
      await sleep(250);
      const rows = await cdp.evaluate(`(() => [...document.querySelectorAll('#syncModal .sync-row')].map((row) => ({ text: row.textContent.replace(/\\s+/g, ' ').trim(), hasCheckbox: !!row.querySelector('input[type="checkbox"]'), skipped: row.classList.contains('skip') })))()`);
      await cdp.evaluate(`document.querySelector('#syncModal [data-modal="cancel"]')?.click()`);
      await sleep(200);
      return rows;
    };
    await open(varA.variantId);
    // 8.1 匹配不唯一：B 稿克隆一个 title 角色图层
    const bAmbiguous = JSON.parse(JSON.stringify(bRestore));
    const bTitleNode = bAmbiguous.aspects['3:4'].layers.find((n) => n.role === 'title');
    bAmbiguous.aspects['3:4'].layers.push({ ...JSON.parse(JSON.stringify(bTitleNode)), nodeId: 'node_title_dup', name: '标题副本', parentId: null });
    await putEngine(varB.variantId, bAmbiguous);
    const ambRows = await readSyncRows();
    const ambRow = ambRows.find((r) => r.text.includes('B稿'));
    assert('同步边界：目标稿匹配到多个标题时跳过并说明不唯一', !!ambRow && ambRow.skipped && !ambRow.hasCheckbox && /匹配到 2 个标题/.test(ambRow.text), JSON.stringify(ambRow));
    await putEngine(varB.variantId, bRestore);
    // 8.2 缺标题：B 稿标题角色改为 title-2
    const bMissing = JSON.parse(JSON.stringify(bRestore));
    bMissing.aspects['3:4'].layers.find((n) => n.role === 'title').role = 'title-2';
    await putEngine(varB.variantId, bMissing);
    const missRows = await readSyncRows();
    const missRow = missRows.find((r) => r.text.includes('B稿'));
    assert('同步边界：目标稿缺少对应角色标题时跳过并说明原因', !!missRow && missRow.skipped && !missRow.hasCheckbox && /缺少角色/.test(missRow.text), JSON.stringify(missRow));
    await putEngine(varB.variantId, bRestore);
    const bRestored = await getEngine(pid, varB.variantId);
    assert('同步边界测试后 B 稿恢复原状态', JSON.stringify(bRestored.aspects['3:4'].layers.map((n) => `${n.nodeId}:${n.role}:${n.text}`)) === JSON.stringify(bRestore.aspects['3:4'].layers.map((n) => `${n.nodeId}:${n.role}:${n.text}`)));
    evidence.syncEdge = { ambiguous: ambRow?.text || '', missing: missRow?.text || '' };

  } finally {
    try {
      cdp?.ws.close();
    } catch {}
    chrome.kill('SIGTERM');
    await stopServer(server);
    await fs.rm(COPY_DIR, { recursive: true, force: true });
  }

  // 交付状态也在副本里生成（A 稿改为「极北雪岛滑翔记」并保存，B/C 保持原文并刷新缩略图），
  // 仓库内 portfolio/ 保持基线不被改写
  const CURATE_DIR = '/tmp/cover-studio-stage02-curate';
  await fs.rm(CURATE_DIR, { recursive: true, force: true });
  await fs.cp(path.join(ROOT, 'portfolio'), CURATE_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/seed-stage02.mjs')], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, COVER_STUDIO_DATA_DIR: CURATE_DIR },
  });
  server = await startServer(CURATE_DIR);
  const chrome2 = spawn(
    chromeBin,
    ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--force-device-scale-factor=1', '--window-size=1720,1120', `--remote-debugging-port=${CDP_PORT + 1}`, `--user-data-dir=${profile}-curate`, 'about:blank'],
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
    await cdp2.send('Page.navigate', { url: BASE });
    await waitFor(() => cdp2.evaluate('window.__coverStudioReady === true'), '工作台初始化 (curate)');
    const portfolio = await api('/api/portfolio');
    const project = portfolio.projects.find((p) => p.name.includes('自由编辑'));
    const [a, b, c] = ['A稿', 'B稿', 'C稿'].map((prefix) => project.variants.find((v) => v.name.startsWith(prefix)));
    // B 稿同步前对照（主 portfolio 的 B 保持原文）
    await cdp2.evaluate(`coverStudio.openVariant('${project.projectId}', '${b.variantId}')`);
    await waitFor(async () => (await cdp2.evaluate('coverStudio.getDraftInfo().variantId')) === b.variantId, '打开 B 稿');
    await sleep(300);
    const bOriginalUrl = await cdp2.evaluate('coverStudio.exportDataUrl()');
    await fs.writeFile(path.join(OUT, '同步前-B稿.png'), dataUrlToBuffer(bOriginalUrl));
    await cdp2.evaluate('coverStudio.save()');
    await sleep(500);

    await cdp2.evaluate(`coverStudio.openVariant('${project.projectId}', '${c.variantId}')`);
    await waitFor(async () => (await cdp2.evaluate('coverStudio.getDraftInfo().variantId')) === c.variantId, '打开 C 稿');
    await sleep(250);
    await cdp2.evaluate('coverStudio.save()');
    await sleep(500);

    await cdp2.evaluate(`coverStudio.openVariant('${project.projectId}', '${a.variantId}')`);
    await waitFor(async () => (await cdp2.evaluate('coverStudio.getDraftInfo().variantId')) === a.variantId, '打开 A 稿');
    await sleep(300);
    await cdp2.evaluate(`document.querySelector('#layerList .lp-row[data-node="node_title"]').click()`);
    await sleep(200);
    await cdp2.evaluate(`(() => { const ta = document.querySelector('#selectionPanel textarea[data-key="text"]'); ta.focus(); ta.value = '极北雪岛滑翔记'; ta.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(250);
    await cdp2.evaluate('coverStudio.save()');
    await sleep(700);
    await cdp2.send('Page.captureScreenshot', { format: 'png' }).then(async (shot) => {
      await fs.writeFile(path.join(OUT, 'app-deliverable-A.png'), Buffer.from(shot.data, 'base64'));
    });

    // 交付三稿可编辑工程：A 稿（改标题后）、B 稿（原文）、C 稿（锁定标题）
    const deliverableEngines = [];
    for (const [label, variant] of [['A稿', a], ['B稿', b], ['C稿', c]]) {
      const src = path.join(CURATE_DIR, 'projects', project.projectId, 'variants', variant.variantId, 'draft.json');
      const dest = path.join(OUT, `${label}-工程.json`);
      await fs.copyFile(src, dest);
      const engine = JSON.parse(await fs.readFile(dest, 'utf8'));
      deliverableEngines.push({
        file: `${label}-工程.json`,
        variantId: engine.variantId,
        revision: engine.revision,
        name: engine.name,
        aspect: engine.activeAspect,
        layers: engine.aspects[engine.activeAspect].layers.length,
      });
    }
    assert(
      '交付 A/B/C 三份可编辑工程 JSON（含 revision、图层与画幅）',
      deliverableEngines.length === 3 && deliverableEngines.every((e) => e.revision >= 1 && e.layers >= 3 && e.aspect === '3:4'),
      JSON.stringify(deliverableEngines)
    );
    evidence.deliverableEngines = deliverableEngines;
  } finally {
    try {
      cdp2?.ws.close();
    } catch {}
    chrome2.kill('SIGTERM');
    await stopServer(server);
    await fs.rm(CURATE_DIR, { recursive: true, force: true });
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
        stage: '02 自由编辑与图层',
        ranAt: new Date().toISOString(),
        environment: {
          node: process.version,
          browser: evidence.userAgent || 'Chrome（无头）',
          chromePath: chromeBin,
          viewport: '1720×1120（Emulation 覆盖 1720×1120）',
          dataDir: '临时副本（/tmp/cover-studio-stage02-copy 与 -curate），仓库 portfolio/ 保持基线 R1',
          seeds: [2026],
          seedNote: '阶段 02 样例工程 seed=2026（用于字效种子推导），三稿共用同一种子',
          dependencies: '零第三方依赖，仅 Node 内置模块',
        },
        status: failed.length ? '存在未通过项' : '自动化项全部通过；含 3 项未测（见 notCovered）',
        summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
        notCovered: [
          { item: 'Firefox / Safari 图层命中测试', status: 'not-tested', reason: '仅无头 Chrome 实测' },
          { item: '触控板/触摸屏多点手势', status: 'not-tested', reason: '仅鼠标拖拽与滚轮模拟' },
          { item: '超大图层树（>500 图层）性能', status: 'not-tested', reason: '样例为 12 图层量级' },
        ],
        deliverables,
        results,
        evidence,
      },
      null,
      2
    )}\n`
  );
  console.log(`\n阶段 02 浏览器验收：${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
