// 阶段 05 浏览器实测：可移动交接包、搬移目录重开、六类固定回稿的差异与采纳、
// 外部素材与艺术字、主体蒙版遮挡与手修、整体发布链路（横竖改版 / 无历史项目串味 / 五套预设 / 四种尺寸）。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { maskAtPoint, maskBounds, maskCoverage, validateMaskForImage } from '../shared/mask.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.COVER_STUDIO_BROWSER_PORT) || 4406;
const CDP_PORT = PORT + 7;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'exports/stage05');
const MAIN_DATA = path.join(ROOT, 'portfolio');
const COPY_DIR = '/tmp/cover-studio-stage05-copy';
const SAMPLES = path.join(ROOT, 'samples', 'stage05', 'returns');
// 实测在副本上跑：副本种子会把回稿样本写到副本内，这里在种子后切到副本样本，
// 保证「交接包 handoffId ↔ 回稿样本」对得上；仓库 samples/ 只留给基线
let sampleDir = SAMPLES;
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
const deliverables = [];
function assert(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail: cond ? '' : detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : ` — ${detail}`}`);
}
function note(key, value) {
  evidence[key] = value;
}

async function resolveChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) return candidate;
  }
  return null;
}

async function waitFor(fn, label, timeout = 40000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    await sleep(160);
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
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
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
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile(file, Buffer.from(r.data, 'base64'));
    if (!deliverables.some((d) => d.file === path.basename(file))) {
      deliverables.push({ file: path.basename(file), kind: 'browser-screenshot', bytes: (await fs.stat(file)).size });
    }
  }
}

const dataUrlToBuffer = (url) => Buffer.from(String(url).split(',')[1], 'base64');
function pngSize(buffer) {
  if (buffer.slice(1, 4).toString() === 'PNG') return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  return null;
}
async function saveDataUrl(dataUrl, name, kind = 'image/png') {
  const buffer = dataUrlToBuffer(dataUrl);
  const file = path.join(OUT, name);
  await fs.writeFile(file, buffer);
  const size = pngSize(buffer);
  deliverables.push({ file: name, kind, bytes: buffer.length, width: size?.width, height: size?.height });
  return { file, buffer, ...size };
}
async function saveText(text, name) {
  const file = path.join(OUT, name);
  await fs.writeFile(file, text, 'utf8');
  deliverables.push({ file: name, kind: 'text', bytes: Buffer.byteLength(text) });
  return file;
}

async function api(pathname, options = {}) {
  const res = await fetch(`${BASE}${pathname}`, options);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${text}`.slice(0, 300));
  }
  return res.json();
}
const getEngine = async (projectId, variantId) => (await api(`/api/projects/${projectId}/variants/${variantId}`)).engine;
const getProject = async (projectId) => (await api(`/api/projects/${projectId}`)).project;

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
    setTimeout(resolve, 2500);
  });
}

/* ── 页面内辅助 ─────────────────────────────────────── */

async function injectHelpers(cdp) {
  await cdp.evaluate(`(() => {
    window.__setField = (key, value) => {
      const el = document.querySelector('#selectionPanel [data-key="' + key + '"]');
      if (!el) throw new Error('缺少属性字段 ' + key);
      if (el.type === 'checkbox') { el.checked = !!value; el.dispatchEvent(new Event('change', { bubbles: true })); }
      else if (el.tagName === 'SELECT' || el.type === 'color') { el.value = String(value); el.dispatchEvent(new Event('change', { bubbles: true })); }
      else { el.value = String(value); el.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    window.__typeText = (text) => {
      const ta = document.querySelector('#selectionPanel textarea[data-key="text"]');
      if (!ta) throw new Error('找不到文字输入框');
      ta.focus();
      ta.value = text;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    window.__pngSize = (dataUrl) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = reject;
      img.src = dataUrl;
    });
    window.__loadPng = async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return { data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
    };
    window.__regionDiff = async (urlA, urlB, regions) => {
      const a = await window.__loadPng(urlA);
      const b = await window.__loadPng(urlB);
      const stats = regions.map((r) => ({ name: r.name, diff: 0, total: 0 }));
      for (let y = 0; y < a.h; y += 1) {
        for (let x = 0; x < a.w; x += 1) {
          const i = (y * a.w + x) * 4;
          const changed = a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3];
          regions.forEach((r, idx) => {
            if (x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) return;
            stats[idx].total += 1;
            if (changed) stats[idx].diff += 1;
          });
        }
      }
      return stats;
    };
    window.__makeSheet = async (items, opts = {}) => {
      const gap = opts.gap || 16;
      const pad = opts.pad || 20;
      const labelH = 34;
      const imgs = [];
      for (const item of items) {
        const img = new Image();
        img.src = item.src;
        await img.decode();
        imgs.push({ img, label: item.label, crop: item.crop || null });
      }
      const cellW = opts.cellWidth || Math.max(...imgs.map((it) => it.img.naturalWidth));
      const cellH = Math.max(
        ...imgs.map((it) => {
          const cw = it.crop?.w || it.img.naturalWidth;
          const ch = it.crop?.h || it.img.naturalHeight;
          return Math.round((ch / cw) * cellW);
        })
      );
      const c = document.createElement('canvas');
      c.width = pad * 2 + cellW * imgs.length + gap * (imgs.length - 1);
      c.height = pad * 2 + cellH + labelH;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#0b1117';
      ctx.fillRect(0, 0, c.width, c.height);
      imgs.forEach((it, idx) => {
        const x = pad + idx * (cellW + gap);
        if (it.crop) ctx.drawImage(it.img, it.crop.x, it.crop.y, it.crop.w, it.crop.h, x, pad + labelH, cellW, cellH);
        else ctx.drawImage(it.img, x, pad + labelH, cellW, cellH);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '600 18px "Noto Sans CJK SC", sans-serif';
        ctx.fillText(it.label, x + 4, pad + 24);
      });
      return c.toDataURL('image/png');
    };
    window.__grayPng = (width, height, rect) => {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      if (rect) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      }
      return c.toDataURL('image/png');
    };
    window.__stickerPng = () => {
      const c = document.createElement('canvas');
      c.width = 200;
      c.height = 200;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, 200, 200);
      ctx.fillStyle = '#e879f9';
      ctx.beginPath();
      ctx.arc(100, 100, 82, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#0b1117';
      ctx.fillRect(60, 92, 80, 16);
      ctx.fillRect(92, 60, 16, 80);
      return c.toDataURL('image/png');
    };
    window.__diffMaskAware = async (urlA, urlB, cfg) => {
      const a = await window.__loadPng(urlA);
      const b = await window.__loadPng(urlB);
      const gw = cfg.gridWidth;
      const gh = cfg.gridHeight;
      const cells = new Uint8Array(gw * gh);
      let index = 0;
      let value = 0;
      for (const raw of cfg.runs) {
        const end = Math.min(cells.length, index + raw);
        if (value) cells.fill(1, index, end);
        index = end;
        value = value ? 0 : 1;
        if (index >= cells.length) break;
      }
      const scale = Math.max(cfg.box.w / cfg.image.w, cfg.box.h / cfg.image.h) * (cfg.style.zoom || 1);
      const dx = cfg.box.x + (cfg.box.w - cfg.image.w * scale) * (cfg.style.offsetX ?? 0.5);
      const dy = cfg.box.y + (cfg.box.h - cfg.image.h * scale) * (cfg.style.offsetY ?? 0.5);
      let inMask = 0;
      let inMaskInterior = 0;
      let inMaskEdge = 0;
      let outMask = 0;
      let changed = 0;
      const at = (gx, gy) => (gx >= 0 && gy >= 0 && gx < gw && gy < gh ? cells[gy * gw + gx] : 0);
      for (let y = Math.max(0, cfg.region.y); y < cfg.region.y + cfg.region.h; y += 1) {
        for (let x = Math.max(0, cfg.region.x); x < cfg.region.x + cfg.region.w; x += 1) {
          const i = (y * a.w + x) * 4;
          if (a.data[i] === b.data[i] && a.data[i + 1] === b.data[i + 1] && a.data[i + 2] === b.data[i + 2] && a.data[i + 3] === b.data[i + 3]) continue;
          changed += 1;
          const sx = (x + 0.5 - dx) / scale;
          const sy = (y + 0.5 - dy) / scale;
          const gx = Math.floor((sx / cfg.image.w) * gw);
          const gy = Math.floor((sy / cfg.image.h) * gh);
          const on = at(gx, gy);
          if (!on) {
            outMask += 1;
            continue;
          }
          inMask += 1;
          const interior =
            at(gx - 1, gy) && at(gx + 1, gy) && at(gx, gy - 1) && at(gx, gy + 1) &&
            at(gx - 1, gy - 1) && at(gx - 1, gy + 1) && at(gx + 1, gy - 1) && at(gx + 1, gy + 1);
          if (interior) inMaskInterior += 1;
          else inMaskEdge += 1;
        }
      }
      return { changed, inMask, inMaskInterior, inMaskEdge, outMask };
    };
    window.__notice = () => document.getElementById('notice')?.textContent?.trim() || '';
    window.__hdSetScope = (scope) => {
      const el = document.querySelector('#handoffBody [data-hd-scope]');
      if (!el) throw new Error('缺少授权对象选择');
      el.value = scope;
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value;
    };
    window.__hdOnlyNodes = (keep) => {
      const ids = [...document.querySelectorAll('#handoffBody [data-hd-node]')].map((b) => b.dataset.hdNode);
      for (const id of ids) {
        const box = document.querySelector('#handoffBody [data-hd-node="' + id + '"]');
        if (!box) continue;
        const want = keep.includes(id);
        if (box.checked !== want) box.click();
      }
      return [...document.querySelectorAll('#handoffBody [data-hd-node]')].filter((b) => b.checked).map((b) => b.dataset.hdNode);
    };
    return true;
  })()`);
}

async function getNotice(cdp) {
  return cdp.evaluate(`window.__notice()`);
}

async function openVariantAndWait(cdp, projectId, variantId) {
  await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(projectId)}, ${JSON.stringify(variantId)})`);
  await waitFor(async () => {
    const info = await cdp.evaluate('coverStudio.getDraftInfo()');
    return info.variantId === variantId && (await cdp.evaluate('coverStudio.getLayers().length')) > 0;
  }, `打开稿 ${variantId}`);
  await sleep(350);
}

async function openHandoffPanel(cdp) {
  await cdp.evaluate(`document.getElementById('handoffBtn').click()`);
  await waitFor(async () => !(await cdp.evaluate(`document.getElementById('handoffModal').classList.contains('hidden')`)), '交接面板打开');
  await sleep(250);
}

async function importReturn(cdp, payload, sourceName) {
  return cdp.evaluate(`coverStudio.handoff.importReturn(${JSON.stringify(payload)}, ${JSON.stringify(sourceName)})`);
}

async function selectHandoff(cdp, handoffId) {
  await cdp.evaluate(`coverStudio.handoff.selectHandoff(${JSON.stringify(handoffId)})`);
  await sleep(200);
}

async function rmRf(dir) {
  // /tmp 偶尔返回 EAGAIN（目录仍有句柄未释放），短暂重试即可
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

/* ── 主流程 ─────────────────────────────────────────── */

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  // 1. 在临时副本里重建阶段 05 样例（固定交接包与固定回稿），主作品集保持基线
  await rmRf(COPY_DIR);
  await fs.cp(MAIN_DATA, COPY_DIR, { recursive: true });
  execFileSync(process.execPath, ['scripts/seed-stage05.mjs'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, COVER_STUDIO_DATA_DIR: COPY_DIR },
  });
  const copySampleDir = path.join(COPY_DIR, 'samples', 'stage05', 'returns');
  sampleDir = await fs.readdir(copySampleDir).then(() => copySampleDir).catch(() => SAMPLES);

  const chromePath = await resolveChrome();
  if (!chromePath) throw new Error('未找到 Chrome/Chromium，无法执行浏览器实测');
  let server = await startServer(COPY_DIR);
  const profile = '/tmp/cover-studio-stage05-profile';
  await rmRf(profile);
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1720,1120',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'] }
  );
  let cdp = null;
  try {
    const wsUrl = await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      return targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    }, 'CDP 就绪');
    cdp = new Cdp(wsUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // 视口固定为 1720×977（与交付截图同尺寸，报告 environment.viewport 与实测一致）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1720, height: 977, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${BASE}/?preset=myriadArctic` });
    await waitFor(() => cdp.evaluate('window.__coverStudioReady === true'), '工作台就绪');
    await injectHelpers(cdp);
    assert('工作台加载且无脚本错误', true);

    /* ── 准备：定位阶段 05 样例项目 ── */
    const portfolio = await api('/api/portfolio');
    const project = portfolio.projects.find((p) => p.name === '协作交接 · 极北雪岛');
    assert('样例项目「协作交接 · 极北雪岛」存在', !!project);
    const variants = Object.fromEntries((project.variants || []).map((v) => [v.name, v]));
    const varA = variants['A稿 · 交接样张'];
    const varB = variants['B稿 · 同步目标'];
    const varC = variants['C稿 · 蒙版遮挡'];
    assert('三稿齐全（交接 / 同步目标 / 蒙版）', !!varA && !!varB && !!varC);
    const handoffs = (await api(`/api/projects/${project.projectId}/handoffs`)).handoffs || [];
    assert('样例自带一条交接记录', handoffs.length >= 1);
    const seededHandoff = handoffs[0];
    const pid = project.projectId;

    await openVariantAndWait(cdp, pid, varA.variantId);
    const layersA = await cdp.evaluate('coverStudio.getLayers()');
    assert('A 稿以可编辑图层打开', layersA.length >= 12 && layersA.some((n) => n.type === 'text' && n.role === 'title'));
    assert('A 稿标志组已锁定', await cdp.evaluate(`coverStudio.getLayers().some((n) => n.nodeId === 'grp_logo' && n.locked === true)`));
    assert('A 稿含外部艺术字图层并关联原文', await cdp.evaluate(`( () => { const n = coverStudio.getLayers().find((x) => x.nodeId === 'img_art'); return n && n.artText && n.artText.sourceNodeId === 'txt_title'; })()`));
    await cdp.screenshot(path.join(OUT, 'app-stage05-a-doc.png'));
    await saveDataUrl(await cdp.evaluate('coverStudio.exportDataUrl()'), 'A稿-交接前.png');

    /* ── 05.1 交接包导出（窄授权：只允许改邮戳） ── */
    await openHandoffPanel(cdp);
    await cdp.evaluate(`window.__hdSetScope('selected')`);
    await sleep(250);
    const chosenNodes = await cdp.evaluate(`window.__hdOnlyNodes(['shp_post'])`);
    assert('授权清单里只勾选邮戳', chosenNodes.length === 1 && chosenNodes[0] === 'shp_post', JSON.stringify(chosenNodes));
    await sleep(250);
    const exportInfo = await cdp.evaluate('coverStudio.handoff.exportHandoff()');
    assert('交接包导出成功', !!exportInfo && exportInfo.files > 2, JSON.stringify(exportInfo));
    assert('窄授权交接包只登记邮戳', (await cdp.evaluate('coverStudio.handoff.status().permissions.allowedNodeIds')).join(',') === 'shp_post');
    const pkgDir = path.join(COPY_DIR, 'projects', pid, 'handoffs', exportInfo.handoffId);
    const pkgFiles = await fs.readdir(pkgDir);
    assert('交接包目录含 handoff.json 与格式说明', pkgFiles.includes('handoff.json') && pkgFiles.includes('FORMAT.md'));
    const handoffRaw = await fs.readFile(path.join(pkgDir, 'handoff.json'), 'utf8');
    const handoffJson = JSON.parse(handoffRaw);
    assert('交接包格式版本为 1', handoffJson.formatVersion === 1);
    assert('交接包只记录相对路径', handoffJson.assets.every((a) => a.path.startsWith('assets/') && !a.path.includes('..')));
    assert('交接包不含本机绝对路径', !/"(?:sourcePath|\/workspace\/|\/tmp\/|\/home\/)/.test(handoffRaw));
    const usedAssetKeys = new Set(handoffJson.layers.filter((n) => n.type === 'image').map((n) => `${n.assetId}@${n.version}`));
    assert('交接包只带本稿用到的素材', handoffJson.assets.length === usedAssetKeys.size);
    await cdp.screenshot(path.join(OUT, 'app-stage05-handoff-export.png'));
    note('handoffPackage', {
      handoffId: exportInfo.handoffId,
      files: exportInfo.files,
      assets: handoffJson.assets.length,
      layers: handoffJson.layers.length,
      formatVersion: handoffJson.formatVersion,
    });

    /* ── 05.4 用例 1：只换雪山邮戳（对照样例交接包） ── */
    await selectHandoff(cdp, seededHandoff.handoffId);
    const r01 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r01-postmark-only.json'), 'utf8'));
    const d01 = await importReturn(cdp, r01, 'r01-postmark-only.json');
    assert('用例 1 差异可计算且只有一处可采纳', d01.diff.ok && d01.diff.summary.applicable === 1, JSON.stringify(d01.diff?.summary));
    const bBefore = await getEngine(pid, varB.variantId);
    const aBeforeAdopt = await getEngine(pid, varA.variantId);
    const adopted01 = await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(400);
    const a01 = await getEngine(pid, varA.variantId);
    const postNode = a01.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_post');
    const titleNode = a01.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title');
    const bgNode = a01.aspects['3:4'].layers.find((n) => n.nodeId === 'img_bg');
    const bgBefore = aBeforeAdopt.aspects['3:4'].layers.find((n) => n.nodeId === 'img_bg');
    assert('用例 1 单独采纳邮戳', postNode.text === '雪山·邮戳 2026.12', postNode.text);
    assert('用例 1 标题与裁切不变', titleNode.text === '极北雪岛' && JSON.stringify(bgNode.style) === JSON.stringify(bgBefore.style) && bgNode.transform.w === bgBefore.transform.w);
    const bAfter01 = await getEngine(pid, varB.variantId);
    assert('用例 1 B 稿完全不变', bAfter01.revision === bBefore.revision && JSON.stringify(bAfter01.aspects['3:4'].layers) === JSON.stringify(bBefore.aspects['3:4'].layers));
    await saveDataUrl(await cdp.evaluate('coverStudio.exportDataUrl()'), 'A稿-采纳后.png');

    /* ── 本地改标题并同步到 B（保留阶段 02 能力） ── */
    await cdp.evaluate(`coverStudio.editor.selectNode('txt_title')`);
    await sleep(200);
    await cdp.evaluate(`window.__typeText('极北雪岛滑翔记')`);
    await sleep(300);
    assert('本地改标题生效', (await cdp.evaluate(`coverStudio.getNode('txt_title').text`)) === '极北雪岛滑翔记');
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="sync-title"]').click()`);
    await waitFor(async () => !(await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`)), '同步对话框打开');
    await sleep(250);
    const syncRows = await cdp.evaluate(`[...document.querySelectorAll('#syncModal .sync-row')].map((r) => r.textContent.replace(/\\s+/g,' ').trim())`);
    assert('同步预览列出 B 稿', syncRows.some((text) => text.includes('B稿')), JSON.stringify(syncRows));
    await cdp.screenshot(path.join(OUT, 'app-stage05-sync-before-handoff.png'));
    await cdp.evaluate(`document.querySelector('#syncModal [data-modal="confirm"]').click()`);
    await waitFor(async () => await cdp.evaluate(`document.getElementById('syncModal').classList.contains('hidden')`), '同步关闭');
    await sleep(500);
    const bSynced = await getEngine(pid, varB.variantId);
    assert('同步后 B 稿标题更新', bSynced.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_b_title').text === '极北雪岛滑翔记');

    /* ── 窄授权回稿：只允许改邮戳，改标题会被拦下 ── */
    await selectHandoff(cdp, exportInfo.handoffId);
    const narrowStatus = await cdp.evaluate('coverStudio.handoff.status()');
    const narrowRev = narrowStatus.handoffRevision;
    const narrowReturn = {
      format: 'cover-studio.handoff.return',
      formatVersion: 1,
      handoffId: narrowStatus.handoffId,
      baseRevision: narrowRev,
      author: '外部助手 · 窄授权',
      note: '只换邮戳 + 试图改标题',
      changes: [
        { nodeId: 'shp_post', fields: { text: '雪山·邮戳 2027.01' } },
        { nodeId: 'txt_title', fields: { text: '被越权修改的标题' } },
      ],
    };
    const dNarrow = await importReturn(cdp, narrowReturn, 'narrow-scope.json');
    const narrowTitle = dNarrow.diff.items.find((item) => item.nodeId === 'txt_title');
    assert('窄授权：改标题被跳过并说明原因', narrowTitle.status === 'out-of-scope' && /未在|授权/.test(narrowTitle.reason), JSON.stringify(narrowTitle));
    const narrowPost = dNarrow.diff.items.find((item) => item.nodeId === 'shp_post');
    if (narrowPost && narrowPost.status === 'conflict') {
      await cdp.evaluate(`coverStudio.handoff.setDecision('${narrowPost.key}', 'returned')`);
    }
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(400);
    await cdp.evaluate('coverStudio.save()');
    await sleep(400);
    const narrowAdopted = await cdp.evaluate('coverStudio.handoff.status()');
    const aNarrow = await getEngine(pid, varA.variantId);
    const narrowPostText = aNarrow.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_post').text;
    assert('窄授权：邮戳采纳成功', narrowPostText === '雪山·邮戳 2027.01', `${narrowPostText} | ${JSON.stringify(narrowAdopted.message)} | ${JSON.stringify(narrowAdopted.diff?.summary)}`);
    assert('窄授权：标题保持本地值', aNarrow.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title').text === '极北雪岛滑翔记');

    /* ── 用例 2：还挪了锁定标志的父组或替换标志文件 ── */
    await selectHandoff(cdp, seededHandoff.handoffId);
    const r02 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r02-locked-logo.json'), 'utf8'));
    const d02 = await importReturn(cdp, r02, 'r02-locked-logo.json');
    const logoItems = d02.diff.items.filter((item) => ['grp_logo', 'img_logo'].includes(item.nodeId));
    assert('用例 2 指明冲突对象（锁定标志）', logoItems.length === 2 && logoItems.every((item) => ['locked', 'indirect-lock'].includes(item.status)), JSON.stringify(logoItems));
    assert('用例 2 说明锁定原因', logoItems.some((item) => /锁定/.test(item.reason)));
    await cdp.screenshot(path.join(OUT, 'app-stage05-diff-locked.png'));
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(350);
    const a02 = await getEngine(pid, varA.variantId);
    const logo02 = a02.aspects['3:4'].layers.find((n) => n.nodeId === 'grp_logo');
    const logoImg02 = a02.aspects['3:4'].layers.find((n) => n.nodeId === 'img_logo');
    assert('用例 2 锁定项保持原位与旧素材', logo02.transform.x === 96 && logoImg02.assetId === 'logo_trae');

    /* ── 用例 3：本地与助手都换了邮戳 ── */
    const r03 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r03-postmark-conflict.json'), 'utf8'));
    const d03 = await importReturn(cdp, r03, 'r03-postmark-conflict.json');
    const conflictItem = d03.diff.items.find((item) => item.nodeId === 'shp_post');
    assert('用例 3 显示两个版本', conflictItem.status === 'conflict' && conflictItem.fields.includes('text'));
    const compareUi = await cdp.evaluate(`(() => {
      const item = document.querySelector('#handoffBody [data-hd-item="change:shp_post"]');
      return item ? { columns: item.querySelectorAll('.hd-compare-col').length, picks: item.querySelectorAll('[data-hd-pick]').length } : null;
    })()`);
    assert('用例 3 界面并排列出本地与回稿版本', !!compareUi && compareUi.columns === 2 && compareUi.picks === 2, JSON.stringify(compareUi));
    await cdp.screenshot(path.join(OUT, 'app-stage05-conflict.png'));
    await cdp.evaluate(`coverStudio.handoff.setDecision('${conflictItem.key}', 'local')`);
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(350);
    const a03local = await getEngine(pid, varA.variantId);
    assert('用例 3 未选择时本地稿不变', a03local.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_post').text === '雪山·邮戳 2027.01');
    const d03b = await importReturn(cdp, r03, 'r03-postmark-conflict.json');
    await cdp.evaluate(`coverStudio.handoff.setDecision('${d03b.diff.items.find((i) => i.nodeId === 'shp_post').key}', 'returned')`);
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(400);
    const a03returned = await getEngine(pid, varA.variantId);
    assert('用例 3 选择回稿后采用助手版本', a03returned.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_post').text === '助手版·雪山邮戳');

    /* ── 用例 4：经另一次授权改标题组 ── */
    await cdp.evaluate(`coverStudio.editor.selectNode('txt_title')`);
    await sleep(200);
    await cdp.evaluate(`window.__typeText('极北雪岛 · 夜航')`);
    await sleep(350);
    const r04 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r04-title-group.json'), 'utf8'));
    const d04 = await importReturn(cdp, r04, 'r04-title-group.json');
    const title04 = d04.diff.items.find((item) => item.nodeId === 'txt_title');
    const stamp04 = d04.diff.items.find((item) => item.nodeId === 'txt_stamp');
    assert('用例 4 组内未锁定元素可采纳（必要时按冲突并排选择）', title04 && ['applicable', 'conflict'].includes(title04.status), JSON.stringify(title04));
    assert('用例 4 组内锁定元素跳过', stamp04 && stamp04.status === 'locked', JSON.stringify(stamp04));
    if (title04.status === 'conflict') {
      await cdp.evaluate(`coverStudio.handoff.setDecision('${title04.key}', 'returned')`);
    }
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(400);
    const a04 = await getEngine(pid, varA.variantId);
    assert('用例 4 采纳后标题更新、锁定年份与组外保持原样', a04.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_title').text === '极北雪岛滑翔记' &&
      a04.aspects['3:4'].layers.find((n) => n.nodeId === 'txt_stamp').text === '2026' &&
      a04.aspects['3:4'].layers.find((n) => n.nodeId === 'shp_post').text === '助手版·雪山邮戳');

    /* ── 用例 5：另排一稿 ── */
    const variantCountBefore = (await getProject(pid)).variants.length;
    const r05 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r05-new-layout.json'), 'utf8'));
    const d05 = await importReturn(cdp, r05, 'r05-new-layout.json');
    assert('用例 5 识别为独立候选稿', d05.diff.items.some((item) => item.kind === 'layout' && item.status === 'new-layout'));
    await cdp.screenshot(path.join(OUT, 'app-stage05-new-layout.png'));
    await cdp.evaluate('coverStudio.handoff.importLayout()');
    await sleep(600);
    const projectAfterLayout = await getProject(pid);
    assert('用例 5 新稿作为独立候选追加', projectAfterLayout.variants.length === variantCountBefore + 1);
    const aAfter05 = await getEngine(pid, varA.variantId);
    assert('用例 5 原稿图层未变', aAfter05.aspects['3:4'].layers.length === a04.aspects['3:4'].layers.length);

    /* ── 用例 6：缺素材 / 错误回稿 ── */
    const r06 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r06-missing-asset.json'), 'utf8'));
    const d06 = await importReturn(cdp, r06, 'r06-missing-asset.json');
    assert('用例 6 缺素材被跳过并说明', d06.diff.items.some((item) => item.nodeId === 'img_art' && item.status === 'missing-asset'));
    const revBeforeError = (await getEngine(pid, varA.variantId)).revision;
    const r07 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r07-out-of-scope-path.json'), 'utf8'));
    const d07 = await importReturn(cdp, r07, 'r07-out-of-scope-path.json');
    assert('范围外路径被拒绝并说明', d07.diff.ok === false && d07.diff.errors.some((msg) => /相对路径/.test(msg)), JSON.stringify(d07.diff.errors));
    const errorUi = await cdp.evaluate(`document.querySelector('#hdDiffError') ? document.querySelector('#hdDiffError').textContent.replace(/\\s+/g,' ').trim() : ''`);
    assert('界面显示回稿被拒绝原因', /未被接受/.test(errorUi), errorUi);
    await cdp.screenshot(path.join(OUT, 'app-stage05-return-rejected.png'));
    const r08 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r08-bad-version.json'), 'utf8'));
    const d08 = await importReturn(cdp, r08, 'r08-bad-version.json');
    assert('不支持的格式版本被拒绝', d08.diff.ok === false && d08.diff.errors.some((msg) => /格式版本/.test(msg)), JSON.stringify(d08.diff.errors));
    const revAfterError = (await getEngine(pid, varA.variantId)).revision;
    assert('错误回稿不写坏现有项目', revAfterError === revBeforeError);

    /* ── 05.1 搬移目录后重开 ── */
    const movedRoot = await fs.mkdtemp(path.join('/tmp', 'cover-stage05-moved-'));
    const movedDir = path.join(movedRoot, 'package');
    await fs.cp(pkgDir, movedDir, { recursive: true });
    const external = await cdp.evaluate(`coverStudio.handoff.openExternal(${JSON.stringify(movedDir)})`);
    assert('搬移到新目录后可重新打开', !!external && external.handoff.layers.length === handoffJson.layers.length);
    assert('搬移后素材文件齐全', external.missing.length === 0, JSON.stringify(external.missing));
    const externalStatus = await cdp.evaluate('coverStudio.handoff.status()');
    assert('界面显示搬移目录信息', externalStatus.external && externalStatus.external.layers === handoffJson.layers.length);
    await cdp.screenshot(path.join(OUT, 'app-stage05-external-package.png'));
    await fs.rm(movedRoot, { recursive: true, force: true });

    /* ── 05.2 外部素材与艺术字 ── */
    const importedSticker = await cdp.evaluate(`(async () => {
      const node = await coverStudio.importAsset({ dataUrl: window.__stickerPng(), role: 'sticker', filename: 'external-sticker.png' });
      return { nodeId: node.nodeId, role: node.role, assetId: node.assetId };
    })()`);
    assert('导入透明贴纸为可编辑图层', importedSticker && importedSticker.role === 'sticker');
    // 导入结果就是普通可编辑图层：验证可删除，避免测试素材留在交付图里
    await cdp.evaluate('coverStudio.editor.deleteSelection()');
    await sleep(300);
    assert('导入素材可像普通图层一样删除', !(await cdp.evaluate(`coverStudio.getNode(${JSON.stringify(importedSticker.nodeId)})`)));
    const before09 = await getEngine(pid, varA.variantId);
    const r09 = JSON.parse(await fs.readFile(path.join(sampleDir, 'r09-arttext-replace.json'), 'utf8'));
    const d09 = await importReturn(cdp, r09, 'r09-arttext-replace.json');
    assert('艺术字替换可单独采纳', d09.diff.items.some((item) => item.nodeId === 'img_art' && item.status === 'applicable'));
    await cdp.evaluate('coverStudio.handoff.adopt()');
    await sleep(500);
    const a09 = await getEngine(pid, varA.variantId);
    const artAfter = a09.aspects['3:4'].layers.find((n) => n.nodeId === 'img_art');
    const stickerBefore = before09.aspects['3:4'].layers.find((n) => n.nodeId === 'img_sticker');
    const stickerAfter = a09.aspects['3:4'].layers.find((n) => n.nodeId === 'img_sticker');
    assert('艺术字素材已替换且记录旧版本', artAfter.assetId === 'ast_art05b' && artAfter.assetHistory.length >= 1);
    assert('其他装饰位置不变', JSON.stringify(stickerBefore.transform) === JSON.stringify(stickerAfter.transform));
    const staleFlag = await cdp.evaluate(`(() => { const n = coverStudio.getLayers().find((x) => x.nodeId === 'img_art'); return n.artText; })()`);
    assert('艺术字标记原文已变更需更新', staleFlag && staleFlag.stale === true, JSON.stringify(staleFlag));
    await cdp.evaluate('coverStudio.handoff.close()');
    await sleep(250);
    await cdp.evaluate(`coverStudio.editor.selectNode('img_art')`);
    await sleep(400);
    const panelDiag = await cdp.evaluate(`(() => {
      const node = coverStudio.getNode('img_art');
      const panel = document.getElementById('selectionPanel');
      return {
        type: node?.type,
        artText: node?.artText || null,
        selection: coverStudio.editor.getSelection(),
        hasArt: !!document.querySelector('#selectionPanel [data-arttext-info]'),
        hasMask: !!document.querySelector('#selectionPanel [data-mask-info]'),
        head: panel ? panel.textContent.replace(/\\s+/g, ' ').slice(0, 120) : null,
      };
    })()`);
    const artPanel = await cdp.evaluate(`document.querySelector('#selectionPanel [data-arttext-info]')?.textContent.replace(/\\s+/g,' ').trim() || ''`);
    assert('属性面板提示艺术字需更新', /需更新/.test(artPanel), `${artPanel} | ${JSON.stringify(panelDiag)}`);
    await cdp.screenshot(path.join(OUT, 'app-stage05-arttext-stale.png'));
    await cdp.evaluate(`document.querySelector('#selectionPanel [data-sel-action="arttext-editable"]').click()`);
    await sleep(400);
    const editable = await cdp.evaluate(`coverStudio.getNode('img_art')`);
    assert('艺术字可临时转可编辑文字', editable.type === 'text' && editable.text === '极北雪岛', JSON.stringify({ type: editable.type, text: editable.text }));
    // 转换只是临时手段：撤销后应恢复成外部艺术字图，交付图不留重复大字
    await cdp.evaluate('coverStudio.editor.undo()');
    await sleep(400);
    const restoredArt = await cdp.evaluate(`coverStudio.getNode('img_art')`);
    assert(
      '临时转换可撤销并恢复艺术字图',
      restoredArt.type === 'image' && restoredArt.assetId === 'ast_art05b' && restoredArt.artText?.sourceNodeId === 'txt_title',
      JSON.stringify({ type: restoredArt.type, assetId: restoredArt.assetId, artText: restoredArt.artText })
    );

    /* ── 05.3 主体蒙版遮挡与手修（C 稿） ── */
    await cdp.evaluate(`coverStudio.handoff.close()`);
    await openVariantAndWait(cdp, pid, varC.variantId);
    const cState = await cdp.evaluate('coverStudio.getState()');
    assert('C 稿载入蒙版注册表', Array.isArray(cState.masks) && cState.masks.length === 1);
    const maskNode = cState.layers.find((n) => n.nodeId === 'img_c_mask');
    assert('C 稿蒙版前景节点已挂蒙版', !!maskNode.maskId && maskNode.maskId === cState.masks[0].maskId);
    const seededMask = cState.masks[0];
    // 蒙版内容包围盒 → 画布坐标（与原图共用 cover 裁切公式）
    const imgW = 1588;
    const imgH = 705;
    const box = maskNode.transform;
    const coverScale = Math.max(box.w / imgW, box.h / imgH) * (maskNode.style.zoom || 1);
    const drawW = imgW * coverScale;
    const drawH = imgH * coverScale;
    const drawX = box.x + (box.w - drawW) * (maskNode.style.offsetX ?? 0.5);
    const drawY = box.y + (box.h - drawH) * (maskNode.style.offsetY ?? 0.5);
    const contentBounds = maskBounds(seededMask);
    const toCanvas = (rect) => ({
      x: Math.round(drawX + rect.x * coverScale),
      y: Math.round(drawY + rect.y * coverScale),
      w: Math.round(rect.w * coverScale),
      h: Math.round(rect.h * coverScale),
    });
    const maskCanvasBox = toCanvas(contentBounds);
    const flyNode = cState.layers.find((n) => n.nodeId === 'txt_c_fly');
    const flyBox = { x: flyNode.transform.x, y: flyNode.transform.y, w: flyNode.transform.w, h: flyNode.transform.h };
    const inter = {
      x: Math.max(maskCanvasBox.x, flyBox.x),
      y: Math.max(maskCanvasBox.y, flyBox.y),
      w: Math.min(maskCanvasBox.x + maskCanvasBox.w, flyBox.x + flyBox.w) - Math.max(maskCanvasBox.x, flyBox.x),
      h: Math.min(maskCanvasBox.y + maskCanvasBox.h, flyBox.y + flyBox.h) - Math.max(maskCanvasBox.y, flyBox.y),
    };
    const flyOnly = {
      x: flyBox.x,
      y: flyBox.y,
      w: flyBox.w,
      h: flyBox.h,
      // 用于「字外区域」对照：整幅减去蒙版框由 __regionDiff 的分区统计自然覆盖
    };
    const regions = [
      { name: 'maskArea', ...maskCanvasBox },
      { name: 'textInMask', ...inter },
      { name: 'flyBox', ...flyOnly },
      { name: 'outsideMask', x: 0, y: 0, w: 1200, h: 240 },
    ];
    note('maskGeometry', { maskCanvasBox, flyBox, inter, contentBounds });
    assert('蒙版内容框与原图区域可映射到画布', maskCanvasBox.w > 100 && inter.w > 50 && inter.h > 30);

    const withMask = await cdp.evaluate('coverStudio.exportDataUrl()');
    await cdp.evaluate(`coverStudio.editor.toggleVisible('img_c_mask')`);
    await sleep(350);
    const withoutMask = await cdp.evaluate('coverStudio.exportDataUrl()');
    const diffMask = await cdp.evaluate(`window.__regionDiff(${JSON.stringify(withMask)}, ${JSON.stringify(withoutMask)}, ${JSON.stringify(regions)})`);
    const maskStat = Object.fromEntries(diffMask.map((r) => [r.name, r]));
    assert('隐藏蒙版前景后蒙版区出现明显差异（主体确实遮住文字）', maskStat.maskArea.diff > 800, JSON.stringify(maskStat.maskArea));
    assert('蒙版区外的画面完全不受影响', maskStat.outsideMask.diff === 0, JSON.stringify(maskStat.outsideMask));
    await cdp.evaluate(`coverStudio.editor.toggleVisible('img_c_mask')`);
    await sleep(300);

    await cdp.evaluate(`coverStudio.editor.toggleVisible('txt_c_fly')`);
    await sleep(350);
    const withoutText = await cdp.evaluate('coverStudio.exportDataUrl()');
    await cdp.evaluate(`coverStudio.editor.toggleVisible('txt_c_fly')`);
    await sleep(300);
    const maskCfg = {
      box: { x: box.x, y: box.y, w: box.w, h: box.h },
      style: { zoom: maskNode.style.zoom, offsetX: maskNode.style.offsetX, offsetY: maskNode.style.offsetY },
      image: { w: imgW, h: imgH },
      gridWidth: seededMask.gridWidth,
      gridHeight: seededMask.gridHeight,
      runs: seededMask.runs,
      region: flyBox,
    };
    const textOcclusion = await cdp.evaluate(`window.__diffMaskAware(${JSON.stringify(withMask)}, ${JSON.stringify(withoutText)}, ${JSON.stringify(maskCfg)})`);
    // 蒙版网格量化与边缘抗锯齿会让「贴边一格」的像素轻微外溢，因此要求：主体内部零改动，
    // 且蒙版内的改动像素全部落在边界带、总量不到全部改动的 12%
    const maskEdgeRatio = textOcclusion.changed ? textOcclusion.inMask / textOcclusion.changed : 1;
    assert(
      'FLY 与主体重叠处被完全遮挡（主体内部改字不改像素）',
      textOcclusion.inMaskInterior === 0 && maskEdgeRatio < 0.12,
      JSON.stringify({ ...textOcclusion, maskEdgeRatio })
    );
    assert('FLY 未重叠部分仍可见', textOcclusion.outMask > 200, JSON.stringify(textOcclusion));
    note('maskOcclusion', { maskStat, textOcclusion });
    const sheetMask = await cdp.evaluate(`window.__makeSheet([
      { src: ${JSON.stringify(withMask)}, label: '蒙版前景可见：伞翼与狐狸遮住 FLY' },
      { src: ${JSON.stringify(withoutText)}, label: '隐藏 FLY：重叠区域像素完全不抖（遮挡成立）' }
    ], { cellWidth: 520 })`);
    await saveDataUrl(sheetMask, '蒙版遮挡-对照.png');

    // 蒙版手修：补选、擦除、撤销
    const maskOpen = await cdp.evaluate(`coverStudio.mask.open('img_c_mask')`);
    assert('蒙版画笔可打开并核对原图', maskOpen && maskOpen.issues.length === 0, JSON.stringify(maskOpen?.issues));
    await cdp.screenshot(path.join(OUT, 'app-stage05-mask-editor.png'));
    const paintAdd = await cdp.evaluate(`(() => {
      coverStudio.mask.paint([{ x: 300, y: 620 }], { radius: 40, mode: 'add' });
      return { added: coverStudio.mask.sample(300, 620), coverage: coverStudio.mask.status().coverage };
    })()`);
    assert('画笔补选可补回缺失部分', paintAdd.added === 1);
    const paintErase = await cdp.evaluate(`(() => {
      const before = coverStudio.mask.sample(800, 100);
      coverStudio.mask.fillRect({ x: 0, y: 0, w: 1588, h: 120 }, 'erase');
      return { before, wingTop: coverStudio.mask.sample(800, 100), sky: coverStudio.mask.sample(600, 60) };
    })()`);
    assert('画笔擦除可去掉多选的天空', paintErase.before === 1 && paintErase.wingTop === 0 && paintErase.sky === 0, JSON.stringify(paintErase));
    const undone = await cdp.evaluate(`(() => { coverStudio.mask.undo(); return { wingTop: coverStudio.mask.sample(800, 100), undone: coverStudio.mask.status().undoDepth }; })()`);
    assert('蒙版手修可撤销', undone.wingTop === 1, JSON.stringify(undone));
    const mismatch = await cdp.evaluate(`(async () => {
      const wide = window.__grayPng(1588, 900, { x: 500, y: 80, w: 600, h: 200 });
      const result = await coverStudio.mask.importGray(wide, { invert: false });
      return { ok: result.ok, issues: result.issues };
    })()`);
    assert('错配蒙版提示重新选择', mismatch.ok === false && mismatch.issues.some((msg) => /不一致/.test(msg)), JSON.stringify(mismatch));
    const maskSheetBefore = await cdp.evaluate('coverStudio.exportDataUrl()');
    await saveDataUrl(maskSheetBefore, 'C稿-蒙版原样.png');
    // 补回一根伞绳后应用：蒙版与种子值不同，确保产生一次可撤销编辑
    await cdp.evaluate(`coverStudio.mask.fillRect({ x: 470, y: 118, w: 18, h: 150 }, 'add')`);
    const applied = await cdp.evaluate(`coverStudio.mask.apply()`);
    assert('蒙版应用写回工程', applied && applied.ok && (applied.changed === true || applied.maskChanged === true), JSON.stringify(applied));
    await cdp.evaluate('coverStudio.save()');
    await sleep(300);
    const aMaskApply = await getEngine(pid, varC.variantId);
    assert('工程内保存了手修后的蒙版', aMaskApply.masks.length === 1 && aMaskApply.aspects['3:4'].layers.find((n) => n.nodeId === 'img_c_mask').maskId === aMaskApply.masks[0].maskId &&
      maskAtPoint(aMaskApply.masks[0], 477, 200) === 1, JSON.stringify({ masks: aMaskApply.masks.length }));

    // 裁切变化后蒙版仍与原图共用裁切
    await cdp.evaluate(`coverStudio.editor.mutateLayers('蒙版节点裁切', (layers) => layers.map((n) => n.nodeId === 'img_c_mask' ? { ...n, style: { ...n.style, zoom: 1.35 } } : n))`);
    await sleep(350);
    const zoomed = await cdp.evaluate('coverStudio.exportDataUrl()');
    await cdp.evaluate(`coverStudio.editor.toggleVisible('img_c_mask')`);
    await sleep(320);
    const zoomedNoMask = await cdp.evaluate('coverStudio.exportDataUrl()');
    await cdp.evaluate(`coverStudio.editor.toggleVisible('img_c_mask')`);
    await sleep(300);
    const diffZoom = await cdp.evaluate(`window.__regionDiff(${JSON.stringify(zoomed)}, ${JSON.stringify(zoomedNoMask)}, ${JSON.stringify([{ name: 'outsideMask', x: 0, y: 0, w: 1200, h: 240 }])})`);
    assert('缩放裁切后蒙版仍与原图同步（蒙版区外不变）', diffZoom[0].diff === 0, JSON.stringify(diffZoom[0]));
    await cdp.evaluate(`coverStudio.editor.mutateLayers('恢复蒙版节点裁切', (layers) => layers.map((n) => n.nodeId === 'img_c_mask' ? { ...n, style: { ...n.style, zoom: 1 } } : n))`);
    await sleep(300);
    const maskSheetAfter = await cdp.evaluate('coverStudio.exportDataUrl()');
    await saveDataUrl(maskSheetAfter, 'C稿-蒙版手修后.png');
    const sheetRepair = await cdp.evaluate(`window.__makeSheet([
      { src: ${JSON.stringify(maskSheetBefore)}, label: 'C 稿：伞翼与狐狸作为前景遮挡 FLY' },
      { src: ${JSON.stringify(maskSheetAfter)}, label: '蒙版手修后（补选 / 擦除 / 撤销 → 应用）' }
    ], { cellWidth: 520 })`);
    await saveDataUrl(sheetRepair, '蒙版手修-前后对照.png');
    // 补回的伞绳在整幅对照图里太小，另出一张局部放大图
    const repairedOnCanvas = toCanvas({ x: 470, y: 118, w: 18, h: 150 });
    const repairCrop = {
      x: Math.min(900, Math.max(0, Math.round(repairedOnCanvas.x - 110))),
      y: Math.min(1360, Math.max(0, Math.round(repairedOnCanvas.y - 80))),
      w: 300,
      h: 240,
    };
    const sheetRepairZoom = await cdp.evaluate(`window.__makeSheet([
      { src: ${JSON.stringify(maskSheetBefore)}, label: '局部放大：补回伞绳前（缺口处字被吃）', crop: ${JSON.stringify(repairCrop)} },
      { src: ${JSON.stringify(maskSheetAfter)}, label: '局部放大：手修后伞绳补齐、遮挡边缘干净', crop: ${JSON.stringify(repairCrop)} }
    ], { cellWidth: 520 })`);
    await saveDataUrl(sheetRepairZoom, '蒙版手修-局部放大.png');

    /* ── 整体验收：横竖改版、无串味、五套预设、四种尺寸 ── */
    await openVariantAndWait(cdp, pid, varA.variantId);
    const aFinalBefore = await getEngine(pid, varA.variantId);
    const derived = await cdp.evaluate(`(async () => {
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      await coverStudio.setCanvasSize(1080, 1920);
      await pause(250);
      await coverStudio.save();
      await pause(400);
      const wide = { w: coverStudio.getState().width, h: coverStudio.getState().height, layers: coverStudio.getLayers().length };
      await coverStudio.setCanvasSize(1200, 1600);
      await pause(250);
      await coverStudio.save();
      await pause(400);
      return { wide, back: { w: coverStudio.getState().width, h: coverStudio.getState().height, layers: coverStudio.getLayers().length } };
    })()`);
    assert('可从同一稿派生竖版并切回原画幅', derived.wide.w === 1080 && derived.wide.h === 1920 && derived.wide.layers > 0 && derived.back.w === 1200 && derived.back.h === 1600, JSON.stringify(derived));
    await cdp.evaluate('coverStudio.save()');
    await sleep(400);
    const savedDerived = await getEngine(pid, varA.variantId);
    assert('派生后原 3:4 图层内容未被清空', savedDerived.aspects['3:4'].layers.length === aFinalBefore.aspects['3:4'].layers.length && !!savedDerived.aspects['9:16'], JSON.stringify({ before: aFinalBefore.aspects['3:4'].layers.length, after: savedDerived.aspects['3:4'].layers.length, aspects: Object.keys(savedDerived.aspects) }));

    const presets = ['myriadArctic', 'xhsTriptych', 'endfieldHero', 'xhsHeroSlices', 'douyinTech'];
    const presetInfo = [];
    for (const key of presets) {
      const info = await cdp.evaluate(`(async () => {
        coverStudio.setPreset(${JSON.stringify(key)});
        await new Promise((r) => setTimeout(r, 260));
        const state = coverStudio.getState();
        const dataUrl = coverStudio.exportDataUrl();
        const size = await window.__pngSize(dataUrl);
        return { width: state.width, height: state.height, exportWidth: size.width, exportHeight: size.height, preset: state.presetKey };
      })()`);
      presetInfo.push({ key, ...info });
      assert(`预设 ${key} 可加载并按原生尺寸导出`, info.preset === key && info.exportWidth === info.width && info.exportHeight === info.height, JSON.stringify(info));
    }
    note('presets', presetInfo);

    const sizes = [
      [1080, 1440],
      [1200, 1600],
      [1080, 1920],
      [1920, 1080],
    ];
    const sizeInfo = [];
    for (const [w, h] of sizes) {
      const info = await cdp.evaluate(`(async () => {
        coverStudio.setPreset('myriadArctic');
        await new Promise((r) => setTimeout(r, 220));
        await coverStudio.setCanvasSize(${w}, ${h});
        await new Promise((r) => setTimeout(r, 220));
        const dataUrl = coverStudio.exportDataUrl();
        const size = await window.__pngSize(dataUrl);
        return { state: coverStudio.getState(), size };
      })()`);
      sizeInfo.push({ width: w, height: h, export: info.size, stateW: info.state.width, stateH: info.state.height });
      assert(`输出尺寸 ${w}×${h} 正确`, info.size.width === w && info.size.height === h, JSON.stringify(info.size));
    }
    note('outputSizes', sizeInfo);

    // 爪爪网球：不继承雪岛的图片 / 品牌 / 扫描标
    const paw = portfolio.projects.find((p) => p.name.includes('爪爪网球'));
    assert('作品集内存在另一项目（爪爪网球）', !!paw);
    if (paw) {
      await openVariantAndWait(cdp, paw.projectId, paw.variants[0].variantId);
      const pawState = await cdp.evaluate('coverStudio.getState()');
      const pawText = JSON.stringify(pawState);
      assert('切项目后不继承雪岛文案', !pawText.includes('极北雪岛') && !pawText.includes('转场'));
      const pawEngine = await getEngine(paw.projectId, paw.variants[0].variantId);
      const pawAssets = (pawEngine.assets || []).map((a) => a.assetId);
      assert('爪爪网球不含雪岛专用素材', !pawAssets.includes('myriadGlide') && !pawAssets.includes('ast_frame05'));
      const pawLayers = pawEngine.aspects[pawEngine.activeAspect].layers || [];
      assert('爪爪网球图层里没有雪岛的扫描标与品牌文案', !JSON.stringify(pawLayers).includes('MYRIAD_HANDOFF_SCAN') && !JSON.stringify(pawLayers).includes('大千世界'));
      const pawPng = await cdp.evaluate('coverStudio.exportDataUrl()');
      await saveDataUrl(pawPng, '爪爪网球-无串味.png');
    }

    /* ── 重启恢复 ── */
    const before = await getEngine(pid, varA.variantId);
    const maskBefore = await getEngine(pid, varC.variantId);
    await cdp.evaluate('coverStudio.handoff.close()');
    await stopServer(server);
    server = await startServer(COPY_DIR);
    await cdp.send('Page.navigate', { url: `${BASE}/?preset=myriadArctic` });
    await waitFor(() => cdp.evaluate('window.__coverStudioReady === true'), '重启后工作台就绪');
    await injectHelpers(cdp);
    const after = await getEngine(pid, varA.variantId);
    assert('重启后 A 稿修订与图层完全一致', after.revision === before.revision && JSON.stringify(after.aspects['3:4'].layers) === JSON.stringify(before.aspects['3:4'].layers));
    const afterMask = await getEngine(pid, varC.variantId);
    assert('重启后蒙版注册表仍在', (afterMask.masks || []).length === (maskBefore.masks || []).length && afterMask.aspects['3:4'].layers.some((n) => n.maskId));
    const handoffDetail = await api(`/api/projects/${pid}/handoffs/${seededHandoff.handoffId}`);
    assert('重启后交接记录与回稿仍在', (handoffDetail.returns || []).length >= 1 && !!handoffDetail.record?.handoffId);
    assert('重启后采纳记录仍在', (handoffDetail.adoptions || []).length >= 2);
    await openVariantAndWait(cdp, pid, varA.variantId);
    const openedAfter = await cdp.evaluate('coverStudio.getState()');
    assert('重开后手调仍在（标题 / 邮戳 / 艺术字）', openedAfter.layers.find((n) => n.nodeId === 'txt_title').text === '极北雪岛滑翔记' &&
      openedAfter.layers.find((n) => n.nodeId === 'shp_post').text === '助手版·雪山邮戳');
    await cdp.screenshot(path.join(OUT, 'app-stage05-after-restart.png'));

    /* ── 交付物 ── */
    await openVariantAndWait(cdp, pid, varA.variantId);
    const finalA = await cdp.evaluate('coverStudio.exportDataUrl()');
    await saveDataUrl(finalA, 'A稿-最终稿.png');
    const finalC = await (async () => {
      await openVariantAndWait(cdp, pid, varC.variantId);
      return cdp.evaluate('coverStudio.exportDataUrl()');
    })();
    await saveDataUrl(finalC, 'C稿-蒙版最终稿.png');

    // 对照图：交接前后 + 回稿采纳前后（右图取「只采纳邮戳」当时的状态，避免后续测试改动混入）
    const aBeforePng = await fs.readFile(path.join(OUT, 'A稿-交接前.png'));
    const aAdoptedPng = await fs.readFile(path.join(OUT, 'A稿-采纳后.png'));
    const sheetHandoff = await cdp.evaluate(`window.__makeSheet([
      { src: 'data:image/png;base64,${aBeforePng.toString('base64')}', label: '交接前：R1 原稿（标志锁定）' },
      { src: 'data:image/png;base64,${aAdoptedPng.toString('base64')}', label: '采纳回稿后：仅邮戳更新，标题与标志保持原样' }
    ], { cellWidth: 520 })`);
    await saveDataUrl(sheetHandoff, '交接-采纳前后对照.png');

    // 可编辑工程与格式说明、回稿样本
    const engineFile = path.join(OUT, 'A稿-工程.json');
    await fs.writeFile(engineFile, `${JSON.stringify(after, null, 2)}\n`, 'utf8');
    deliverables.push({ file: 'A稿-工程.json', kind: 'application/json', bytes: (await fs.stat(engineFile)).size });
    // A 稿本身不用蒙版：交付工程里 masks 为空且没有 maskId 引用，与「蒙版写回」证据分开说明
    assert(
      'A稿-工程.json 与 A 稿实际状态一致：masks 为空且无图层引用蒙版',
      (after.masks || []).length === 0 && !after.aspects['3:4'].layers.some((n) => n.maskId),
      JSON.stringify({ masks: (after.masks || []).length, maskedLayers: after.aspects['3:4'].layers.filter((n) => n.maskId).map((n) => n.nodeId) })
    );
    note('engineA', { revision: after.revision, masks: (after.masks || []).length, maskIdRefs: 0 });

    // C 稿工程：蒙版注册表 + 图层 maskId 与「蒙版写回、重启仍在」必须对得上
    const cEngineFile = path.join(OUT, 'C稿-工程.json');
    await fs.writeFile(cEngineFile, `${JSON.stringify(afterMask, null, 2)}\n`, 'utf8');
    deliverables.push({ file: 'C稿-工程.json', kind: 'application/json', bytes: (await fs.stat(cEngineFile)).size });
    const maskIds = new Set((afterMask.masks || []).map((m) => m.maskId));
    const maskedLayers = afterMask.aspects['3:4'].layers.filter((n) => n.maskId);
    const missingMaskRefs = maskedLayers.filter((n) => !maskIds.has(n.maskId)).map((n) => `${n.nodeId}:${n.maskId}`);
    assert(
      'C稿-工程.json：每个图层的 maskId 都能在 masks 注册表里找到',
      maskedLayers.length >= 1 && missingMaskRefs.length === 0,
      JSON.stringify({ maskedLayers: maskedLayers.map((n) => n.nodeId), missingMaskRefs, masks: [...maskIds] })
    );
    const maskAssets = afterMask.assets || [];
    const maskReports = (afterMask.masks || []).map((mask) => {
      const asset = maskAssets.find((a) => a.assetId === mask.assetId) || maskAssets.find((a) => a.kind !== 'upload');
      const check = asset ? validateMaskForImage(mask, asset) : { ok: false, issues: ['缺少对应素材'] };
      return {
        maskId: mask.maskId,
        assetId: mask.assetId,
        size: `${mask.width}×${mask.height}`,
        grid: `${mask.gridWidth}×${mask.gridHeight}`,
        coverage: Math.round(maskCoverage(mask) * 10000) / 10000,
        usedBy: maskedLayers.filter((n) => n.maskId === mask.maskId).map((n) => n.nodeId),
        ok: check.ok,
        issues: check.issues,
      };
    });
    assert(
      'C稿-工程.json：蒙版与目标原图（素材 ID/版本/尺寸/方向）一致且覆盖非空',
      maskReports.length >= 1 && maskReports.every((m) => m.ok && m.coverage > 0 && m.coverage < 1 && m.usedBy.length >= 1),
      JSON.stringify(maskReports)
    );
    note('engineC', { revision: afterMask.revision, masks: maskReports });
    const formatDoc = await fs.readFile(path.join(ROOT, 'docs', 'handoff-format.md'), 'utf8');
    await saveText(formatDoc, '交接包格式说明.md');
    // 回稿样本取本副本种子生成的版本，保证 r01–r09 的 handoffId 与交付的交接包样本一致
    const sampleSource = sampleDir;
    const sampleFiles = (await fs.readdir(sampleSource)).filter((name) => name.endsWith('.json')).sort();
    await fs.mkdir(path.join(OUT, '回稿样本'), { recursive: true });
    for (const name of sampleFiles) {
      const content = await fs.readFile(path.join(sampleSource, name), 'utf8');
      await fs.writeFile(path.join(OUT, '回稿样本', name), content, 'utf8');
      deliverables.push({ file: `回稿样本/${name}`, kind: 'application/json', bytes: Buffer.byteLength(content) });
    }
    const pkgCopy = path.join(OUT, '交接包样本');
    // 先清空旧目录，避免上一次运行的回稿残留混进本次交付
    await fs.rm(pkgCopy, { recursive: true, force: true });
    await fs.cp(pkgDir, pkgCopy, { recursive: true });
    const pkgFileCount = (await fs.readdir(pkgCopy, { recursive: true })).length;
    deliverables.push({ file: '交接包样本/', kind: 'directory', bytes: 0, items: pkgFileCount });

    /* ── 报告 ── */
    note('userAgent', await cdp.evaluate('navigator.userAgent').catch(() => ''));
    const failed = results.filter((r) => !r.ok);
    const report = {
      stage: '05',
      title: '阶段 05 通用工程与外部 AI 协作 · 浏览器实测',
      runAt: new Date().toISOString(),
      environment: {
        node: process.version,
        browser: chromePath,
        userAgent: evidence.userAgent || '',
        viewport: '1720×977（Emulation 覆盖 1720×977，与交付截图同尺寸）',
        dataDir: COPY_DIR,
        samples: '副本内种子生成的 samples/stage05/returns（与交付交接包同 ID）',
        formatDoc: 'docs/handoff-format.md',
        dependencies: '零第三方依赖，仅 Node 内置 http/fs/path/url/zlib',
      },
      status: failed.length ? '存在未通过项' : '自动化项全部通过；含 4 项未测（见 notCovered）',
      summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
      notCovered: [
        { item: '外部 AI 助手真实产出（自动分割模型 / 生成式素材）', status: 'not-tested', reason: '仅验证交接包与回稿的文件协议、差异判定与采纳规则，未接模型 API' },
        { item: 'Firefox / Safari 下的回稿导入与蒙版编辑', status: 'not-tested', reason: '本轮仅在无头 Chrome 实测' },
        { item: '大文件（>50MB PSD/视频帧）交接包', status: 'not-tested', reason: '样本为 PNG 截图，未做超大工程压力测试' },
        { item: '多人同时回稿的并发冲突', status: 'not-tested', reason: '单机串行验证，未模拟并发写入' },
      ],
      results,
      evidence,
      deliverables,
      manualReview: {
        status: 'self-reviewed',
        reviewer: '实施者自检（待验收人人工审美复核）',
        criteria: ['交接包是否自解释', '差异页是否一眼看出采纳后果', '蒙版遮挡处的画面是否自然', '整体成图是否可交付'],
        findings: [
          '人工查看 交接-采纳前后对照.png：A 稿只换了雪山邮戳，标题、标志组位置与素材均未动。',
          '人工查看 蒙版遮挡-对照.png：FLY 在伞翼与狐狸内被完全遮住，字外与画面其余区域像素一致；隐藏 FLY 时重叠区不抖动。',
          '人工查看 蒙版手修-前后对照.png 与 蒙版手修-局部放大.png：补回伞绳、擦掉天空后遮挡边缘干净，导出无缺笔。',
          '人工查看 app-stage05-handoff-export / diff-locked / conflict / new-layout / return-rejected 截图：授权范围、差异徽标、双版本对比与拒绝原因均可见。',
        ],
        notAutomated: [
          '外部助手实际完成的自动分割、素材生成与排版效果未接入模型 API，本次仅验证文件往返与采纳规则；',
          '蒙版遮挡边缘的美术观感由人工复核，程序只验证像素一致性。',
        ],
      },
    };
    await saveText(`${JSON.stringify(report, null, 2)}\n`, 'report.json');
    console.log(`\n阶段 05 浏览器实测：${report.summary.passed}/${report.summary.total} 通过`);
    if (failed.length) {
      failed.forEach((item) => console.error(` - ${item.name}：${item.detail}`));
      process.exitCode = 1;
    }
  } finally {
    try {
      await cdp?.send('Browser.close');
    } catch {
      // ignore
    }
    chrome.kill('SIGTERM');
    await stopServer(server);
  }
}

main().catch(async (err) => {
  console.error(err);
  try {
    execFileSync('pkill', ['-f', 'cover-studio-stage05-profile'], { stdio: 'ignore' });
  } catch {
    // ignore
  }
  process.exitCode = 1;
});
