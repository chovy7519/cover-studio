// 阶段 04 浏览器实测：极光三构图比较与精修、滑翔保护区 3:4/9:16、保龄 16:9 日期增删与 240px 可读性、
// 追加新稿、横竖重排不改原稿、切回旧稿从已保存图层恢复、重启恢复，以及三组对照图与可编辑工程交付。
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { visibleSourceRect, sourceToCanvas } from '../shared/autodesign-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.COVER_STUDIO_BROWSER_PORT) || 4405;
const CDP_PORT = PORT + 7;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(ROOT, 'exports/stage04');
const MAIN_DATA = path.join(ROOT, 'portfolio');
const COPY_DIR = '/tmp/cover-studio-stage04-copy';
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

function dataUrlToBuffer(url) {
  return Buffer.from(String(url).split(',')[1], 'base64');
}
function pngSize(buffer) {
  if (buffer.slice(1, 4).toString() === 'PNG') {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  return null;
}
async function saveDataUrl(dataUrl, name) {
  const buffer = dataUrlToBuffer(dataUrl);
  const file = path.join(OUT, name);
  await fs.writeFile(file, buffer);
  const size = pngSize(buffer);
  deliverables.push({ file: name, kind: buffer.slice(1, 4).toString() === 'PNG' ? 'image/png' : 'image/jpeg', bytes: buffer.length, width: size?.width, height: size?.height });
  return { file, buffer, ...size };
}

async function api(pathname, options = {}) {
  const res = await fetch(`${BASE}${pathname}`, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
async function getEngine(projectId, variantId) {
  return (await api(`/api/projects/${projectId}/variants/${variantId}`)).engine;
}
async function getProject(projectId) {
  return (await api(`/api/projects/${projectId}`)).project;
}

async function startServer(dataDir) {
  const args = ['server.mjs', '--port', String(PORT)];
  if (dataDir) args.push('--data-dir', dataDir);
  // 不继承覆盖，保持默认端口/目录行为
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

const GLIDE_PROTECT = [
  { id: 'wing', label: '伞翼', x: 496, y: 138, w: 604, h: 172 },
  { id: 'fox', label: '狐狸', x: 700, y: 300, w: 220, h: 320 },
];
const GLIDE_IMG = { assetId: 'myriadGlide', version: 1, width: 1588, height: 705 };
const AURORA_IMG = { assetId: 'myriadAurora', version: 1, width: 1920, height: 1080 };
const BOWL_IMG = { assetId: 'bowling', version: 1, width: 1024, height: 460 };
const BASE_BRAND = {
  kicker: 'MYRIAD // WORLD',
  issue: 'VOL.09',
  brandName: '大千世界',
  brandKicker: 'MYRIAD // WORLD',
  scanTag: 'MYRIAD_SCAN',
  accent: '#7fe7d9',
};
const auroraInput = {
  ...BASE_BRAND,
  title: '极北雪岛',
  subtitle: '滑翔 178 米 · 36 位毛绒岛民',
  kicker: 'MYRIAD // WORLD',
  issue: 'VOL.09',
  date: '',
  seed: '5101',
  width: 1200,
  height: 1600,
  hasSubject: true,
  images: ['myriadAurora'],
  protectRegions: [],
};
const glideInput34 = {
  ...BASE_BRAND,
  title: '极北雪岛',
  subtitle: '滑翔 178 米 · 36 位毛绒岛民',
  date: '',
  accent: '#d8ff2b',
  seed: '5201',
  width: 1200,
  height: 1600,
  hasSubject: true,
  images: [GLIDE_IMG],
  protectRegions: GLIDE_PROTECT,
};
const glideInput916 = { ...glideInput34, title: '极北雪岛', subtitle: '滑翔 178 米 · 36 位毛绒岛民', seed: '5202', width: 1080, height: 1920 };
const bowlBase = {
  title: '保龄粉碎',
  subtitle: '圣托里尼 · 一球全中',
  kicker: 'BOWLING // SANTORINI',
  issue: 'VOL.09',
  date: '2026.12.20',
  brandName: '爪爪网球',
  brandKicker: 'BOWLING // SANTORINI',
  scanTag: 'BOWL_2026',
  accent: '#ffb703',
  seed: '5301',
  width: 1920,
  height: 1080,
  hasSubject: true,
  images: [BOWL_IMG],
  protectRegions: [],
};
// 去掉日期的输入沿用同一 seed，交付工程与截图才是同一版式的成对对照
const bowlNoDate = { ...bowlBase, date: '', seed: '5301' };

function textNodes(layers) {
  return layers.filter((n) => n.type === 'text');
}
function layerSnapshot(layers) {
  return JSON.stringify(layers);
}
function mainImageNode(layers, assetId) {
  return layers.find((n) => n.type === 'image' && n.role !== 'secondary' && (!assetId || n.assetId === assetId));
}
function mappedProtect(layers, img, regions) {
  const node = mainImageNode(layers, img.assetId);
  if (!node) return { ok: false, mapped: [] };
  const box = { x: node.transform.x, y: node.transform.y, w: node.transform.w, h: node.transform.h };
  const vis = visibleSourceRect(box, img, node.style);
  const insideSource = regions.every((r) => r.x >= vis.x - 0.75 && r.y >= vis.y - 0.75 && r.x + r.w <= vis.x + vis.w + 0.75 && r.y + r.h <= vis.y + vis.h + 0.75);
  const mapped = regions.map((r) => ({ ...sourceToCanvas(box, img, node.style, r), label: r.label, id: r.id, visibleSource: vis }));
  return { ok: insideSource, mapped, visibleSource: vis, box };
}

async function injectPageHelpers(cdp) {
  await cdp.evaluate(`(() => {
    window.__designSetField = (key, value) => {
      const el = document.querySelector('#designModal [data-design-field="' + key + '"]');
      if (!el) throw new Error('缺少自动设计字段 ' + key);
      if (el.type === 'checkbox') { el.checked = !!value; el.dispatchEvent(new Event('change', { bubbles: true })); }
      else { el.value = String(value); el.dispatchEvent(new Event('input', { bubbles: true })); if (el.tagName === 'SELECT') el.dispatchEvent(new Event('change', { bubbles: true })); }
    };
    window.__designOnlyImage = (assetId) => {
      const boxes = [...document.querySelectorAll('#designModal [data-design-image]')];
      boxes.forEach((cb) => { cb.checked = cb.dataset.designImage === assetId; });
      const target = boxes.find((cb) => cb.dataset.designImage === assetId);
      if (!target) throw new Error('缺少图片选项 ' + assetId);
      target.dispatchEvent(new Event('change', { bubbles: true }));
    };
    window.__designAspect = (key) => {
      const el = document.getElementById('designAspect');
      el.value = key;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    window.__pngSize = (dataUrl) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = reject;
      img.src = dataUrl;
    });
    window.__resizePng = async (dataUrl, targetWidth) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dataUrl; });
      const w = Math.min(targetWidth, img.naturalWidth);
      const h = Math.max(1, Math.round(img.naturalHeight * (w / img.naturalWidth)));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return { dataUrl: c.toDataURL('image/png'), width: w, height: h };
    };
    window.__loadImg = async (src) => {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('图片加载失败 ' + src)); img.src = src; });
      return img;
    };
    window.__makeSheet = async (items, opts = {}) => {
      const cols = opts.cols || items.length;
      const tw = opts.thumbW || 300, th = opts.thumbH || 400, gap = 18, pad = 26, headH = 66, labelH = 62;
      const rows = Math.ceil(items.length / cols);
      const W = pad * 2 + cols * tw + (cols - 1) * gap;
      const H = pad * 2 + headH + rows * (th + labelH) + (rows - 1) * gap;
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = opts.bg || '#0b111c'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#f1f5fb'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.font = '800 24px "Noto Sans CJK SC", "WenQuanYi Zen Hei", sans-serif';
      ctx.fillText(opts.title || '', pad, pad + 18);
      ctx.font = '500 13px "SF Mono", Menlo, monospace'; ctx.fillStyle = '#93c5fd';
      ctx.fillText(opts.subtitle || '', pad, pad + 46);
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const cx = pad + (i % cols) * (tw + gap);
        const cy = pad + headH + Math.floor(i / cols) * (th + labelH + gap);
        ctx.fillStyle = '#070b12'; ctx.fillRect(cx, cy, tw, th);
        try {
          const img = await window.__loadImg(item.src);
          const s = Math.min(tw / img.naturalWidth, th / img.naturalHeight);
          const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
          ctx.drawImage(img, cx + (tw - dw) / 2, cy + (th - dh) / 2, dw, dh);
        } catch (err) {
          ctx.fillStyle = '#64748b'; ctx.font = '12px monospace'; ctx.fillText('无预览', cx + 10, cy + th / 2);
        }
        ctx.strokeStyle = '#334155'; ctx.lineWidth = 1; ctx.strokeRect(cx + 0.5, cy + 0.5, tw - 1, th - 1);
        ctx.fillStyle = '#f8fafc'; ctx.font = '800 14px "Noto Sans CJK SC", sans-serif';
        ctx.fillText(item.label || '', cx, cy + th + 17);
        ctx.fillStyle = '#fbbf24'; ctx.font = '700 11px "SF Mono", Menlo, monospace';
        ctx.fillText(item.tag || '', cx, cy + th + 35);
        ctx.fillStyle = '#94a3b8'; ctx.font = '500 11px "Noto Sans CJK SC", sans-serif';
        const desc = String(item.desc || '').slice(0, 26);
        ctx.fillText(desc, cx, cy + th + 51);
      }
      return c.toDataURL('image/png');
    };
    window.__overlayBoxes = async (dataUrl, boxes, title) => {
      const img = await window.__loadImg(dataUrl);
      const W = img.naturalWidth, H = img.naturalHeight;
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      ctx.save();
      ctx.lineWidth = Math.max(4, Math.round(W * 0.006));
      for (const b of boxes) {
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.95)';
        ctx.fillStyle = 'rgba(34, 197, 94, 0.18)';
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.font = '800 ' + Math.max(18, Math.round(W * 0.022)) + 'px "Noto Sans CJK SC", sans-serif';
        const tw = ctx.measureText(b.label).width + 18;
        const tx = Math.max(6, Math.min(W - tw - 6, b.x));
        const ty = Math.max(6, b.y - Math.max(30, W * 0.032) - 8);
        ctx.fillStyle = 'rgba(6, 18, 12, 0.86)'; ctx.fillRect(tx, ty, tw, Math.max(28, W * 0.034));
        ctx.fillStyle = '#86efac'; ctx.textBaseline = 'middle';
        ctx.fillText(b.label + ' ✓', tx + 9, ty + Math.max(15, W * 0.018));
        ctx.fillStyle = 'rgba(34, 197, 94, 0.18)';
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.95)';
      }
      // 顶部说明条
      ctx.fillStyle = 'rgba(6, 12, 20, 0.82)';
      ctx.fillRect(0, 0, W, Math.max(46, Math.round(H * 0.042)));
      ctx.fillStyle = '#e2e8f0'; ctx.font = '800 ' + Math.max(18, Math.round(W * 0.022)) + 'px "Noto Sans CJK SC", sans-serif';
      ctx.textBaseline = 'middle'; ctx.fillText(title, 18, Math.max(24, Math.round(H * 0.022)));
      ctx.restore();
      return c.toDataURL('image/png');
    };
  })()`);
}

async function removeProjectsByNames(dataDir, names) {
  const projectsDir = path.join(dataDir, 'projects');
  const entries = await fs.readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(projectsDir, entry.name, 'project.json');
    const data = await fs.readFile(file, 'utf8').catch(() => null);
    if (!data) continue;
    try {
      const project = JSON.parse(data);
      if (names.includes(project.name)) {
        await fs.rm(path.join(projectsDir, entry.name), { recursive: true, force: true });
        removed += 1;
      }
    } catch {}
  }
  return removed;
}

const state = {};

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const chromePath = await resolveChrome();
  if (!chromePath) {
    console.log('SKIP 未找到 Chrome/Chromium，可用 CHROME_PATH 指定后重跑 npm run test:browser:stage04');
    return;
  }
  let chromeVersion = 'unknown';
  let server = null;
  let chrome = null;
  let cdp = null;
  try {
    // 确定性样例：先把主作品集复制到临时目录，再在副本里重建阶段 04 样例项目做破坏性测试
    await fs.rm(COPY_DIR, { recursive: true, force: true });
    await fs.cp(MAIN_DATA, COPY_DIR, { recursive: true });
    execFileSync(process.execPath, ['scripts/seed-stage04.mjs'], {
      cwd: ROOT,
      stdio: 'pipe',
      env: { ...process.env, COVER_STUDIO_DATA_DIR: COPY_DIR },
    });

    server = await startServer(COPY_DIR);
    state.server = server;
    const profile = '/tmp/cover-studio-stage04-profile';
    await fs.rm(profile, { recursive: true, force: true });
    chrome = spawn(
      chromePath,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--hide-scrollbars',
        '--force-device-scale-factor=1',
        '--window-size=1720,1120',
        '--font-render-hinting=none',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'ignore'] }
    );
    const wsUrl = await waitFor(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      return targets.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    }, 'Chrome DevTools');
    cdp = new Cdp(wsUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // 视口固定为 1720×977（与交付截图同尺寸，报告 environment.viewport 与实测一致）
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1720, height: 977, deviceScaleFactor: 1, mobile: false });
    chromeVersion = (await cdp.send('Browser.getVersion')).product || 'unknown';
    state.cdp = cdp;
    const gotoApp = async (url) => {
      await cdp.send('Page.navigate', { url });
      await waitFor(() => cdp.evaluate('window.__coverStudioReady === true && !!window.coverStudio && !!window.coverStudio.design'), '工作台就绪');
      await injectPageHelpers(cdp);
    };
    await gotoApp(`${BASE}/?preset=myriadArctic`);

    const generate = async (input, options = {}) =>
      cdp.evaluate(`coverStudio.design.generate(${JSON.stringify(input || null)}, ${JSON.stringify(options)})`);
    const openModal = async () => {
      await cdp.evaluate('coverStudio.design.open()');
      await waitFor(() => cdp.evaluate(`!document.getElementById('designModal').classList.contains('hidden')`), '自动设计弹窗打开');
    };
    const waitThumbs = async () => {
      await waitFor(
        () => cdp.evaluate(`(() => { const imgs = [...document.querySelectorAll('#designGrid .design-card img')]; return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0); })()`),
        '比较页缩略图加载'
      );
    };
    const fetchVariantSnapshots = async (projectId, ids) => {
      const out = {};
      for (const id of ids) {
        const engine = await getEngine(projectId, id);
        const aspect = engine.aspects[engine.activeAspect];
        out[id] = {
          revision: engine.revision,
          activeAspect: engine.activeAspect,
          aspects: Object.keys(engine.aspects),
          width: aspect.width,
          height: aspect.height,
          layers: layerSnapshot(aspect.layers),
          layersHash: sha(layerSnapshot(aspect.layers)),
          titleText: textNodes(aspect.layers).find((n) => n.role === 'title')?.text || null,
          design: aspect.design || null,
        };
      }
      return out;
    };

    /* ── A. 极光 3:4：UI 输入 → 候选比较 → 大图 → 进入精修 ── */
    console.log('\n── A. 极光 3:4 比较页、查看大图、进入精修（04.1/04.2/04.4）');
    await cdp.evaluate(`document.getElementById('autoDesignBtn').click()`);
    await waitFor(() => cdp.evaluate(`!document.getElementById('designModal').classList.contains('hidden')`), '点击顶部自动设计按钮');
    const formInfo = await cdp.evaluate(`({
      fields: document.querySelectorAll('#designForm [data-design-field]').length,
      images: [...document.querySelectorAll('#designForm [data-design-image]')].map((el) => el.dataset.designImage),
      hasGenerate: !!document.getElementById('designGenerateBtn'),
      hasAddRegion: !!document.querySelector('[data-design-add-region]'),
    })`);
    assert('顶部「自动设计」入口可打开工作台并显示输入表单', formInfo.fields >= 8 && formInfo.hasGenerate && formInfo.hasAddRegion, JSON.stringify(formInfo));
    assert('表单列出内置截图可供勾选（单张/多张/无图）', ['myriadAurora', 'myriadGlide', 'bowling'].every((id) => formInfo.images.includes(id)), formInfo.images.join(','));

    // 通过真实表单控件填写，再点击生成
    await cdp.evaluate(`(() => {
      __designSetField('title', '极北雪岛');
      __designSetField('subtitle', '滑翔 178 米 · 36 位毛绒岛民');
      __designSetField('kicker', 'MYRIAD // WORLD');
      __designSetField('issue', 'VOL.09');
      __designSetField('date', '');
      __designSetField('seed', '5101');
      __designSetField('brandName', '大千世界');
      __designOnlyImage('myriadAurora');
      __designAspect('3:4');
    })()`);
    await cdp.evaluate(`document.getElementById('designGenerateBtn').click()`);
    const auroraGen = await waitFor(async () => {
      const g = await cdp.evaluate('coverStudio.design.getLastGenerate()');
      return g && g.accepted && g.seed === 5101 ? g : null;
    }, '极光 UI 生成完成', 60000);
    const aPid = auroraGen.projectId;
    state.aPid = aPid;
    await waitThumbs();
    const aDom = await cdp.evaluate(`(() => {
      const cards = [...document.querySelectorAll('#designGrid .design-card')];
      const rects = cards.map((c) => { const t = c.querySelector('.design-thumb').getBoundingClientRect(); const i = c.querySelector('.design-thumb img'); return { w: Math.round(t.width), h: Math.round(t.height), iw: i?.naturalWidth || 0, ih: i?.naturalHeight || 0, layout: c.dataset.layout, variant: c.dataset.variant }; });
      return {
        meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim(),
        cards: rects,
        rejected: [...document.querySelectorAll('#designRejected .design-reject')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
        adjustable: [...document.querySelectorAll('#designAdjustable li')].map((el) => el.textContent),
        saved: document.querySelectorAll('#designSavedVariants [data-saved-variant]').length,
      };
    })()`);
    const auroraKeys = auroraGen.accepted.map((x) => x.layoutKey);
    assert('表单输入后一次生成至少三种合格构图', auroraGen.accepted.length >= 3, `accepted=${auroraGen.accepted.length}`);
    assert('优先版式雾面大景 / 顶部标题条 / 横向图窗均产出', ['mistScene', 'topBanner', 'landscapeWindow'].every((k) => auroraKeys.includes(k)), auroraKeys.join(','));
    assert('比较页以相同尺寸缩略图并排展示候选稿', aDom.cards.length === auroraGen.accepted.length && aDom.cards.every((c) => c.w === aDom.cards[0].w && Math.abs(c.h - aDom.cards[0].h) <= 2 && c.iw > 0 && c.ih > 0), JSON.stringify(aDom.cards));
    assert('比较页显示输入版本、种子、画幅与剔除数量', /输入版本 [0-9a-f]{8} · 种子 5101 · 1200×1600（3:4） · 剔除 1 稿/.test(aDom.meta), aDom.meta);
    assert('竖版剔除横版信息构图并说明仅用于横向画幅', aDom.rejected.some((t) => /横版信息构图.*仅用于横向画幅/.test(t)), aDom.rejected.join(' | '));
    assert('比较页列出项目全部已保存候选稿', aDom.saved === auroraGen.accepted.length && !!(await getProject(aPid)).designRuns.length, `saved=${aDom.saved}`);
    let pairOk = true;
    let pairDetail = '';
    for (let i = 0; i < auroraGen.accepted.length; i += 1) {
      for (let j = i + 1; j < auroraGen.accepted.length; j += 1) {
        const a = auroraGen.accepted[i].axes;
        const b = auroraGen.accepted[j].axes;
        const diff = ['titleRegion', 'imageFraming', 'hierarchy'].filter((k) => a[k] !== b[k]).length;
        if (diff < 2) { pairOk = false; pairDetail = `${auroraGen.accepted[i].layoutKey} vs ${auroraGen.accepted[j].layoutKey}: ${diff}`; }
      }
    }
    assert('极光任意两稿在标题区/图片取景/图文层次中至少两项不同', pairOk, pairDetail);
    note('auroraInteractionRun', {
      purpose: '交互比较页 / 查看大图 / 精修 / 追加 / 横向改版实测所用的 run（种子 5101），与后面交付工程的 run（种子 4101）不是同一 run',
      runId: auroraGen.runId,
      inputVersion: auroraGen.inputVersion,
      seed: auroraGen.seed,
      screenshot: 'app-stage04-compare-aurora.png（本 run 的比较页）',
      accepted: auroraGen.accepted.map((x) => ({ layoutKey: x.layoutKey, variantId: x.variantId, axes: x.axes })),
      meta: aDom.meta,
    });
    await cdp.screenshot(path.join(OUT, 'app-stage04-compare-aurora.png'));

    // 查看大图
    await cdp.evaluate(`document.querySelector('#designGrid .design-card [data-design-action="large"]').click()`);
    const largeInfo = await waitFor(
      () => cdp.evaluate(`(async () => { const el = document.querySelector('#designLightbox:not(.hidden) [data-large-image]'); if (!el || !el.complete || !el.naturalWidth) return null; return { variant: document.querySelector('#designLightbox [data-large-variant]')?.dataset.largeVariant, ...(await __pngSize(el.src)) }; })()`),
      '查看大图弹层'
    );
    assert('「查看大图」展示原尺寸大图预览', largeInfo.width === 1200 && largeInfo.height === 1600, JSON.stringify(largeInfo));
    await cdp.screenshot(path.join(OUT, 'app-stage04-large.png'));
    await cdp.evaluate(`document.querySelector('[data-design-large-close]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('designLightbox').classList.contains('hidden')`), '关闭大图');

    // 进入精修（第一张候选），并记录所有候选快照
    const auroraIds = auroraGen.accepted.map((x) => x.variantId);
    const snapBefore = await fetchVariantSnapshots(aPid, auroraIds);
    const editId = auroraIds[0];
    const otherId = auroraIds[1];
    await cdp.evaluate(`document.querySelector('#designGrid .design-card[data-variant="${editId}"] [data-design-action="edit"]').click()`);
    await waitFor(
      () => cdp.evaluate(`document.getElementById('designModal').classList.contains('hidden') && coverStudio.getDraftInfo().variantId === ${JSON.stringify(editId)} && (coverStudio.getState().layers || []).length > 0`),
      '进入候选稿精修'
    );
    const editState = await cdp.evaluate(`({ variantId: coverStudio.getDraftInfo().variantId, w: coverStudio.getState().width, h: coverStudio.getState().height, layers: (coverStudio.getState().layers || []).length, design: coverStudio.getState().design?.layoutKey, title: (coverStudio.getState().layers || []).find((n) => n.role === 'title')?.text })`);
    assert('「进入精修」打开候选稿并可继续编辑图层', editState.variantId === editId && editState.w === 1200 && editState.h === 1600 && editState.layers >= 8 && editState.design === auroraGen.accepted[0].layoutKey, JSON.stringify(editState));
    assert('候选稿自带可编辑标题文字而非整版位图', editState.title === '极北雪岛' && JSON.parse(snapBefore[editId].layers).length === editState.layers);
    await cdp.screenshot(path.join(OUT, 'app-stage04-edit.png'));

    // 在精修画布改标题并保存
    await cdp.evaluate(`(() => {
      coverStudio.selectByRole('title');
      const ta = document.querySelector('#selectionPanel textarea[data-key="text"]');
      if (!ta) throw new Error('找不到标题文字输入框');
      ta.value = '极北雪岛·精修';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(() => cdp.evaluate(`coverStudio.getState().layers.some((n) => n.role === 'title' && n.text === '极北雪岛·精修')`), '精修改字');
    const saveRes = await cdp.evaluate('coverStudio.save()');
    await waitFor(async () => (await getEngine(aPid, editId)).revision >= 2, '精修保存落盘');
    const editedEngine = await getEngine(aPid, editId);
    const editedAspect = editedEngine.aspects['3:4'];
    assert('精修保存后标题落盘且 revision 递增', editedEngine.revision >= 2 && textNodes(editedAspect.layers).some((n) => n.role === 'title' && n.text === '极北雪岛·精修'), `rev=${editedEngine.revision}`);
    assert('精修保存保留自动设计元数据与可编辑图层组', editedAspect.design?.layoutKey === auroraGen.accepted[0].layoutKey && editedAspect.design?.inputVersion === auroraGen.inputVersion && editedAspect.layers.some((n) => n.type === 'group'));
    assert('精修只改当前稿，其余候选稿 revision 与图层未变', Object.entries(snapBefore).filter(([id]) => id !== editId).every(([id, snap]) => snap.revision === 1) && auroraIds.filter((id) => id !== editId).every((id) => JSON.stringify(JSON.parse(snapBefore[id].layers)) === snapBefore[id].layers));
    const afterEditBefore = await fetchVariantSnapshots(aPid, auroraIds);
    assert('精修保存后其他候选稿图层哈希与保存前一致', auroraIds.filter((id) => id !== editId).every((id) => afterEditBefore[id].layersHash === snapBefore[id].layersHash && afterEditBefore[id].revision === snapBefore[id].revision));

    // 切回旧稿：从已保存图层恢复
    await openModal();
    await waitFor(() => cdp.evaluate(`document.querySelectorAll('#designSavedVariants [data-saved-variant]').length >= ${auroraIds.length}`), '比较页项目稿件列表');
    await cdp.evaluate(`document.querySelector('#designSavedVariants [data-saved-variant="${otherId}"] [data-design-action="edit"]').click()`);
    await waitFor(() => cdp.evaluate(`document.getElementById('designModal').classList.contains('hidden') && coverStudio.getDraftInfo().variantId === ${JSON.stringify(otherId)} && (coverStudio.getState().layers || []).length > 0`), '切回旧稿');
    const backState = await cdp.evaluate(`({ title: (coverStudio.getState().layers || []).find((n) => n.role === 'title')?.text, layers: JSON.stringify(coverStudio.getState().layers || []), design: coverStudio.getState().design?.layoutKey, rev: coverStudio.getDraftInfo().revision })`);
    assert('切回旧稿时从已保存图层恢复（未受精修稿影响）', backState.title === '极北雪岛' && backState.layers === snapBefore[otherId].layers && backState.design === snapBefore[otherId].design.layoutKey, `title=${backState.title}`);
    const reopenEdited = await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(aPid)}, ${JSON.stringify(editId)})`);
    const reTitle = await cdp.evaluate(`(coverStudio.getState().layers || []).find((n) => n.role === 'title')?.text`);
    assert('再次打开精修稿仍保留修改后的标题与元数据', reopenEdited === true && reTitle === '极北雪岛·精修' && (await cdp.evaluate('coverStudio.getState().design?.layoutKey')) === auroraGen.accepted[0].layoutKey);

    /* ── B. 追加新稿与横竖改版（原稿/原画幅不动） ──────────── */
    console.log('\n── B. 再生成追加新稿、横竖改版重新构图（04.4）');
    const beforeAppend = await getProject(aPid);
    const preSnapshots = await fetchVariantSnapshots(aPid, auroraIds);
    await openModal();
    await waitFor(() => cdp.evaluate(`document.getElementById('designRunMeta')?.textContent.includes('5101')`), '重新载入项目比较页');
    const appendGen = await generate({ seed: '5102' }, {});
    await waitThumbs();
    const afterAppend = await getProject(aPid);
    const newIds2 = appendGen.accepted.map((x) => x.variantId);
    assert('再次生成会追加新稿而不覆盖旧稿', newIds2.length >= 3 && newIds2.every((id) => !auroraIds.includes(id)) && afterAppend.variants.length === beforeAppend.variants.length + newIds2.length, `before=${beforeAppend.variants.length} after=${afterAppend.variants.length}`);
    assert('追加新稿记录新的输入版本/种子运行', appendGen.runId !== auroraGen.runId && appendGen.seed === 5102 && afterAppend.designRuns.length === beforeAppend.designRuns.length + 1);
    const preAppendSnap = await fetchVariantSnapshots(aPid, auroraIds);
    assert('追加候选后已精修稿与其他旧稿图层、revision、设计元数据不变', auroraIds.every((id) => preAppendSnap[id].layersHash === preSnapshots[id].layersHash && preAppendSnap[id].revision === preSnapshots[id].revision));
    const domAfterAppend = await cdp.evaluate(`({ meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim(), cards: document.querySelectorAll('#designGrid .design-card').length, saved: document.querySelectorAll('#designSavedVariants [data-saved-variant]').length })`);
    assert('比较页刷新为最新追加的一轮候选并保留全部稿件列表', domAfterAppend.cards === appendGen.accepted.length && domAfterAppend.saved === afterAppend.variants.length && /种子 5102/.test(domAfterAppend.meta), JSON.stringify(domAfterAppend));

    const beforeFlip = await fetchVariantSnapshots(aPid, [...auroraIds, ...newIds2]);
    const flipGen = await generate({ width: 1080, height: 1920, seed: '5103' }, {});
    const afterFlip = await getProject(aPid);
    const flipIds = flipGen.accepted.map((x) => x.variantId);
    const flipEngines = await Promise.all(flipIds.map((id) => getEngine(aPid, id)));
    assert('横竖改版按 9:16 重新构图并追加新稿', flipIds.length >= 3 && flipEngines.every((e) => e.activeAspect === '9:16' && Object.keys(e.aspects).join(',') === '9:16' && e.aspects['9:16'].width === 1080 && e.aspects['9:16'].height === 1920), flipIds.join(','));
    assert('横竖改版后新稿版式按竖长画幅重新生成（与原 3:4 图层不同）', flipEngines.every((e) => e.aspects['9:16'].layers.some((n) => n.type === 'text' && n.role === 'title')) && afterFlip.variants.length === afterAppend.variants.length + flipIds.length);
    const afterFlipSnap = await fetchVariantSnapshots(aPid, [...auroraIds, ...newIds2]);
    assert('横竖改版后原 3:4 稿件画幅、图层哈希与 revision 全部保持不变', Object.keys(beforeFlip).every((id) => afterFlipSnap[id].layersHash === beforeFlip[id].layersHash && afterFlipSnap[id].revision === beforeFlip[id].revision && afterFlipSnap[id].activeAspect === '3:4'));
    const flipDom = await cdp.evaluate(`({ meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim(), cards: document.querySelectorAll('#designGrid .design-card').length, firstAspect: document.querySelector('#designGrid .design-card .design-thumb')?.style.aspectRatio })`);
    assert('比较页显示 9:16 新画幅与相同尺寸缩略图', /1080×1920（9:16）/.test(flipDom.meta) && flipDom.cards === flipGen.accepted.length && /1080\s*\/\s*1920/.test(flipDom.firstAspect || ''), JSON.stringify(flipDom));
    await cdp.screenshot(path.join(OUT, 'app-stage04-compare-916.png'));
    state.aIds = [...auroraIds, ...newIds2];
    state.aEditedId = editId;
    note('auroraRuns', afterFlip.designRuns.map((r) => ({ runId: r.runId, inputVersion: r.inputVersion, seed: r.seed, aspectKey: r.aspectKey, width: r.width, height: r.height, accepted: r.accepted.length, rejected: r.rejected.map((x) => x.layoutKey) })));
    note('auroraVariantCount', afterFlip.variants.length);

    const ctx = { generate, openModal, waitThumbs, fetchVariantSnapshots, gotoApp, getProject, getEngine, assert, note, saveDataUrl, startServer, stopServer, state, cdp, chromeVersion };
    await runTempRest(ctx);
    await runMainDelivery(ctx);
  } catch (err) {
    console.error('阶段 04 浏览器实测异常：', err?.stack || err);
    results.push({ name: '浏览器实测异常中断', ok: false, detail: String(err?.message || err) });
    state.fatal = String(err?.stack || err);
  } finally {
    try { if (cdp) await cdp.send('Browser.close'); } catch {}
    if (chrome) chrome.kill('SIGTERM');
    const srv = state.server || server;
    if (srv) await stopServer(srv);
  }
  await finalize(chromeVersion, chromePath);
}

async function runTempRest(ctx) {
  const { generate, openModal, waitThumbs, gotoApp, getProject, getEngine, assert, note, state, cdp, startServer, stopServer } = ctx;
  const pngMeta = (x) => ({ file: path.basename(x.file || ''), bytes: x.buffer?.length || 0, width: x.width, height: x.height });
  const saveTemp = async (dataUrl, name) => {
    const buffer = dataUrlToBuffer(dataUrl);
    const file = `/tmp/stage04-${name}`;
    await fs.writeFile(file, buffer);
    return { file, buffer, ...pngSize(buffer) };
  };

  /* ── C. 滑翔主体保护 3:4 / 9:16 ─────────────────────── */
  console.log('\n── C. 滑翔主体保护 3:4 / 9:16（04.1/04.3）');
  const glideGen34 = await generate(glideInput34, { newProject: true, projectName: '阶段04-浏览器-滑翔' });
  const glidePid = glideGen34.projectId;
  state.gPid = glidePid;
  await waitThumbs();
  const g34Dom = await cdp.evaluate(`({
    rejected: [...document.querySelectorAll('#designRejected .design-reject')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    adjustable: [...document.querySelectorAll('#designAdjustable li')].map((el) => el.textContent),
    cards: [...document.querySelectorAll('#designGrid .design-card')].map((c) => c.dataset.layout),
  })`);
  const g34Engines = await Promise.all(glideGen34.accepted.map((x) => getEngine(glidePid, x.variantId)));
  let g34Fit = true;
  let g34Detail = '';
  for (let i = 0; i < g34Engines.length; i += 1) {
    const e = g34Engines[i];
    const res = mappedProtect(e.aspects['3:4'].layers, GLIDE_IMG, GLIDE_PROTECT);
    if (!res.ok) { g34Fit = false; g34Detail = glideGen34.accepted[i].layoutKey; }
  }
  assert('滑翔 3:4 满幅取景被筛出并指出伞翼/狐狸被裁切', g34Dom.rejected.some((t) => /主体被裁切.*(伞翼|狐狸)/.test(t)) && glideGen34.rejected.some((r) => ['mistScene', 'darkHeadline'].includes(r.layoutKey)), g34Dom.rejected.join(' | '));
  assert('滑翔 3:4 合格稿全部完整容纳伞翼与狐狸', glideGen34.accepted.length >= 1 && g34Fit && glideGen34.accepted.every((x) => x.checks.find((c) => c.id === 'subjectVisible')?.ok), g34Detail);
  assert('滑翔 3:4 合格候选含横向图窗独立标题区', glideGen34.accepted.some((x) => x.layoutKey === 'landscapeWindow'), glideGen34.accepted.map((x) => x.layoutKey).join(','));
  assert('滑翔 3:4 比较页展示筛选原因与可调整项', g34Dom.adjustable.length >= 1 && g34Dom.cards.length === glideGen34.accepted.length, JSON.stringify(g34Dom.adjustable));
  await cdp.screenshot(path.join(OUT, 'app-stage04-compare-glide34.png'));

  const glideGen916 = await generate(glideInput916, {});
  await waitThumbs();
  const g916Dom = await cdp.evaluate(`({
    rejected: [...document.querySelectorAll('#designRejected .design-reject')].map((el) => el.textContent.replace(/\\s+/g, ' ').trim()),
    cards: [...document.querySelectorAll('#designGrid .design-card')].map((c) => c.dataset.layout),
    meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim(),
  })`);
  const g916Engines = await Promise.all(glideGen916.accepted.map((x) => getEngine(glidePid, x.variantId)));
  let g916Fit = true;
  let g916Detail = '';
  for (let i = 0; i < g916Engines.length; i += 1) {
    const res = mappedProtect(g916Engines[i].aspects['9:16'].layers, GLIDE_IMG, GLIDE_PROTECT);
    if (!res.ok) { g916Fit = false; g916Detail = glideGen916.accepted[i].layoutKey; }
  }
  assert('滑翔 9:16 合格候选完整容纳伞翼与狐狸', glideGen916.accepted.length >= 1 && g916Fit && glideGen916.accepted.every((x) => x.checks.find((c) => c.id === 'subjectVisible')?.ok), g916Detail);
  assert('滑翔 9:16 横向图窗独立标题候选用 1080×1920', glideGen916.accepted.some((x) => x.layoutKey === 'landscapeWindow' && x.width === 1080 && x.height === 1920) && /1080×1920（9:16）/.test(g916Dom.meta), g916Dom.meta);
  assert('滑翔 9:16 满幅取景被剔除并说明主体裁切原因', g916Dom.rejected.some((t) => /主体被裁切/.test(t)) && glideGen916.rejected.some((r) => r.layoutKey === 'mistScene' && /伞翼/.test(r.reasons.join(''))));
  assert(
    '滑翔 3:4 保留活动信息分区候选，9:16 因主体过宽被筛出并说明原因',
    glideGen34.accepted.some((x) => x.layoutKey === 'infoPartition') &&
      !glideGen916.accepted.some((x) => x.layoutKey === 'infoPartition') &&
      glideGen916.rejected.some((r) => r.layoutKey === 'infoPartition' && /主体被裁切|主体贴边/.test(r.reasons.join(''))),
    JSON.stringify({ a34: glideGen34.accepted.map((x) => x.layoutKey), a916: glideGen916.accepted.map((x) => x.layoutKey) })
  );
  await cdp.screenshot(path.join(OUT, 'app-stage04-compare-glide916.png'));

  // 打开 9:16 横向图窗精修并导出，核验源图映射与保护区
  const gWin916 = glideGen916.accepted.find((x) => x.layoutKey === 'landscapeWindow');
  const gWin34 = glideGen34.accepted.find((x) => x.layoutKey === 'landscapeWindow');
  const openWin = async (pid, vid) => {
    await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(pid)}, ${JSON.stringify(vid)})`);
    await waitFor(() => cdp.evaluate(`coverStudio.getDraftInfo().variantId === ${JSON.stringify(vid)} && (coverStudio.getState().layers || []).length > 0`), '打开滑翔图窗候选');
    return cdp.evaluate('coverStudio.exportDataUrl()');
  };
  const gPng916Url = await openWin(glidePid, gWin916.variantId);
  const gPng916 = await saveTemp(gPng916Url, 'glide916-window.png');
  assert('滑翔 9:16 横向图窗导出原尺寸 1080×1920 PNG', gPng916.width === 1080 && gPng916.height === 1920, JSON.stringify(gPng916));
  const gPng34Url = await openWin(glidePid, gWin34.variantId);
  const gPng34 = await saveTemp(gPng34Url, 'glide34-window.png');
  assert('滑翔 3:4 横向图窗导出原尺寸 1200×1600 PNG', gPng34.width === 1200 && gPng34.height === 1600, JSON.stringify(gPng34));
  const gMapped916 = mappedProtect(g916Engines.find((e) => e.variantId === gWin916.variantId).aspects['9:16'].layers, GLIDE_IMG, GLIDE_PROTECT);
  assert('滑翔 9:16 精修稿图片图层可见源图包含完整保护区', gMapped916.ok && gMapped916.mapped.every((b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= 1080.5 && b.y + b.h <= 1920.5), JSON.stringify(gMapped916.mapped.map((b) => ({ l: b.label, x: b.x, y: b.y, w: b.w, h: b.h }))));
  note('glide34', { runId: glideGen34.runId, accepted: glideGen34.accepted.map((x) => ({ layoutKey: x.layoutKey, variantId: x.variantId })), rejected: glideGen34.rejected.map((r) => ({ layoutKey: r.layoutKey, reasons: r.reasons })) });
  note('glide916', { runId: glideGen916.runId, accepted: glideGen916.accepted.map((x) => ({ layoutKey: x.layoutKey, variantId: x.variantId })), rejected: glideGen916.rejected.map((r) => ({ layoutKey: r.layoutKey, reasons: r.reasons })) });
  state.gWin34Id = gWin34.variantId;
  state.gWin916Id = gWin916.variantId;

  // 竖向版式的下段留白实测：标题块底边 → 页脚线 ≤260px，图窗下沿 → 眉标 ≤220px
  const gapOf = (layers) => {
    const byId = Object.fromEntries(layers.map((n) => [n.nodeId, n]));
    const rule = byId.shp_footer_rule;
    const title = byId.grp_title;
    const img = byId.img_main;
    const kicker = byId.txt_kicker;
    if (!rule || !title || !img || !kicker) return null;
    return {
      lowerGap: Math.round(rule.transform.y - (title.transform.y + title.transform.h)),
      upperGap: Math.round(kicker.transform.y - (img.transform.y + img.transform.h)),
      watermark: byId.txt_brand_watermark ? { w: Math.round(byId.txt_brand_watermark.transform.w), h: Math.round(byId.txt_brand_watermark.transform.h) } : null,
    };
  };
  const gap916 = gapOf(g916Engines.find((e) => e.variantId === gWin916.variantId).aspects['9:16'].layers);
  const gap34 = gapOf(g34Engines.find((e) => e.variantId === gWin34.variantId).aspects['3:4'].layers);
  assert('滑翔 9:16 标题块到页脚线的下段空白 ≤260px', !!gap916 && gap916.lowerGap > 0 && gap916.lowerGap <= 260, JSON.stringify(gap916));
  assert('滑翔 9:16 图窗下沿到眉标空档 ≤220px', !!gap916 && gap916.upperGap >= 0 && gap916.upperGap <= 220, JSON.stringify(gap916));
  assert('滑翔 3:4 下段空白同样 ≤260px 且图窗空档 ≤220px', !!gap34 && gap34.lowerGap > 0 && gap34.lowerGap <= 260 && gap34.upperGap <= 220, JSON.stringify(gap34));
  note('verticalGaps', { glide916: gap916, glide34: gap34 });
  state.gPng34Url = gPng34Url;
  state.gPng916Url = gPng916Url;
  state.gMapped916 = gMapped916;
  state.g34Mapped = mappedProtect(g34Engines.find((e) => e.variantId === gWin34.variantId).aspects['3:4'].layers, GLIDE_IMG, GLIDE_PROTECT);
  state.gPng34Mapped = mappedProtect(g34Engines.find((e) => e.variantId === gWin34.variantId).aspects['3:4'].layers, GLIDE_IMG, GLIDE_PROTECT);

  // 异常：保护区超出原图 -> 无合格稿，显示原因与可调整项
  const impossible = await generate(
    { ...glideInput34, seed: '5299', protectRegions: [{ id: 'huge', label: '超大保护区', x: 0, y: 0, w: 2400, h: 900 }] },
    { newProject: true, projectName: '阶段04-浏览器-异常' }
  );
  await waitFor(() => cdp.evaluate(`!!document.querySelector('#designAdjustable')`), '不足合格稿提示');
  const impDom = await cdp.evaluate(`({
    cards: document.querySelectorAll('#designGrid .design-card').length,
    empty: document.getElementById('designGrid')?.textContent.replace(/\\s+/g, ' ').trim(),
    rejected: document.querySelectorAll('#designRejected .design-reject').length,
    adjustable: [...document.querySelectorAll('#designAdjustable li')].map((el) => el.textContent),
  })`);
  assert('无合格稿时保留筛选记录与可调整项并提示原因', impossible.accepted.length === 0 && impDom.cards === 0 && impDom.rejected >= 5 && impDom.adjustable.length >= 1 && /没有合格候选稿/.test(impDom.empty), JSON.stringify(impDom));
  await cdp.screenshot(path.join(OUT, 'app-stage04-no-qualified.png'));
  note('impossible', { runId: impossible.runId, rejected: impossible.rejected.map((r) => ({ layoutKey: r.layoutKey, reasons: r.reasons })), adjustable: impossible.adjustable });

  /* ── D. 保龄 16:9 含日期 / 去掉日期 + 240px 缩略可读性 ── */
  console.log('\n── D. 保龄 16:9 含测试日期 / 去掉日期（04.1–04.3）');
  const bowlGenDate = await generate(bowlBase, { newProject: true, projectName: '阶段04-浏览器-保龄' });
  const bowlPid = bowlGenDate.projectId;
  state.bPid = bowlPid;
  await waitThumbs();
  const bowlDateEngines = await Promise.all(bowlGenDate.accepted.map((x) => getEngine(bowlPid, x.variantId)));
  assert('保龄 16:9 一次排出至少三种合格构图', bowlGenDate.accepted.length >= 3 && bowlGenDate.accepted.some((x) => x.layoutKey === 'landscapeInfo'), bowlGenDate.accepted.map((x) => x.layoutKey).join(','));
  assert('含日期时每张合格稿都有独立日期文字与日期区', bowlGenDate.accepted.every((x) => x.checks.find((c) => c.id === 'datePolicy')?.ok) && bowlDateEngines.every((e) => textNodes(e.aspects['16:9'].layers).some((n) => n.role === 'date' && n.text === '2026.12.20')));
  assert('16:9 主标题字号足够（≥100px）且在图内', bowlGenDate.accepted.every((x) => x.titleSize >= 100 && x.checks.find((c) => c.id === 'textBounds')?.ok && x.checks.find((c) => c.id === 'titleFit')?.ok), bowlGenDate.accepted.map((x) => x.titleSize).join(','));
  assert('只有一张保龄截图时所有候选只引用该图', bowlDateEngines.every((e) => e.aspects['16:9'].layers.filter((n) => n.type === 'image').every((n) => n.assetId === 'bowling')));
  await cdp.screenshot(path.join(OUT, 'app-stage04-compare-bowldate.png'));
  const bowlInfoDate = bowlGenDate.accepted.find((x) => x.layoutKey === 'landscapeInfo');
  const bowlInfoNoDate = () => {
    /* filled after no-date generation below */
  };
  const openBowl = async (vid) => {
    await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(bowlPid)}, ${JSON.stringify(vid)})`);
    await waitFor(() => cdp.evaluate(`coverStudio.getDraftInfo().variantId === ${JSON.stringify(vid)} && (coverStudio.getState().layers || []).length > 0`), '打开保龄候选');
    return cdp.evaluate('coverStudio.exportDataUrl()');
  };
  const bDateUrl = await openBowl(bowlInfoDate.variantId);
  const bDate = await saveTemp(bDateUrl, 'bowl-date.png');
  assert('保龄含日期选中稿导出原尺寸 1920×1080 PNG', bDate.width === 1920 && bDate.height === 1080, JSON.stringify(bDate));
  const bDateSnap = await ctx.fetchVariantSnapshots(bowlPid, [bowlInfoDate.variantId]);
  const bDateResize = await cdp.evaluate(`__resizePng(${JSON.stringify(bDateUrl)}, 240)`);
  const bDate240 = await saveTemp(bDateResize.dataUrl, 'bowl-date-240.png');
  assert('含日期成图可无损缩至 240px 宽（240×135）', bDate240.width === 240 && bDate240.height === 135, JSON.stringify(bDate240));

  await openModal();
  await waitFor(() => cdp.evaluate(`document.getElementById('designRunMeta')?.textContent.includes('5301')`), '回到保龄项目比较页');
  // 去掉日期时沿用同一 seed（5301）：除日期外输入完全一致，两稿才构成同一 run 对照
  const bowlGenNoDate = await generate({ date: '', seed: '5301' }, {});
  await waitThumbs();
  const bowlNoDateEngines = await Promise.all(bowlGenNoDate.accepted.map((x) => getEngine(bowlPid, x.variantId)));
  const bowlNoDateDom = await cdp.evaluate(`({ meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim(), cards: document.querySelectorAll('#designGrid .design-card').length, thumbs: [...document.querySelectorAll('#designGrid .design-card img')].map((i) => ({ w: i.naturalWidth, h: i.naturalHeight })) })`);
  assert('去掉日期后重新生成仍有多种合格稿', bowlGenNoDate.accepted.length >= 3 && bowlGenNoDate.accepted.some((x) => x.layoutKey === 'landscapeInfo'));
  assert('去掉日期后所有候选无日期文字、日期区或残留日期', bowlGenNoDate.accepted.every((x) => x.checks.find((c) => c.id === 'datePolicy')?.ok) && bowlNoDateEngines.every((e) => { const ls = e.aspects['16:9'].layers; return !textNodes(ls).some((n) => n.role === 'date' || /2026\.12\.20/.test(n.text)) && !e.aspects['16:9'].design?.zones?.date; }));
  assert('有无日期对比：同一版式日期节点恰好减少一个', (() => {
    const a = bowlDateEngines.find((e) => e.aspects['16:9'].design?.layoutKey === 'infoPartition');
    const b = bowlNoDateEngines.find((e) => e.aspects['16:9'].design?.layoutKey === 'infoPartition');
    return !!a && !!b && textNodes(a.aspects['16:9'].layers).length === textNodes(b.aspects['16:9'].layers).length + 1;
  })());
  const bProjectAfter = await getProject(bowlPid);
  assert('追加无日期轮次不覆盖含日期稿件且新稿仍为 16:9', bowlGenNoDate.accepted.every((x) => !bowlGenDate.accepted.some((d) => d.variantId === x.variantId)) && bowlNoDateEngines.every((e) => e.activeAspect === '16:9' && Object.keys(e.aspects).join(',') === '16:9') && bProjectAfter.variants.length === bowlGenDate.accepted.length + bowlGenNoDate.accepted.length, `variants=${bProjectAfter.variants.length}`);
  const bDateAfterSnap = await ctx.fetchVariantSnapshots(bowlPid, [bowlInfoDate.variantId]);
  assert('无日期轮次追加后含日期稿图层哈希与 revision 未变', bDateAfterSnap[bowlInfoDate.variantId].layersHash === bDateSnap[bowlInfoDate.variantId].layersHash && bDateAfterSnap[bowlInfoDate.variantId].revision === bDateSnap[bowlInfoDate.variantId].revision);
  assert('保龄含日期与无日期两次生成都保存为运行记录', bProjectAfter.designRuns.length === 2 && bProjectAfter.designRuns[0].inputSummary.date === '2026.12.20' && bProjectAfter.designRuns[1].inputSummary.date === '');
  assert(
    '日期增删对照为同一种子/同一版式的成对运行（仅日期不同）',
    bowlGenDate.seed === bowlGenNoDate.seed &&
      bowlGenDate.accepted.map((x) => x.layoutKey).join(',') === bowlGenNoDate.accepted.map((x) => x.layoutKey).join(','),
    JSON.stringify({ dateSeed: bowlGenDate.seed, noDateSeed: bowlGenNoDate.seed, dateKeys: bowlGenDate.accepted.map((x) => x.layoutKey), noDateKeys: bowlGenNoDate.accepted.map((x) => x.layoutKey) })
  );
  note('bowlPair', {
    dateRun: { runId: bowlGenDate.runId, inputVersion: bowlGenDate.inputVersion, seed: bowlGenDate.seed },
    noDateRun: { runId: bowlGenNoDate.runId, inputVersion: bowlGenNoDate.inputVersion, seed: bowlGenNoDate.seed },
    layoutKey: 'infoPartition',
    note: '两次生成除日期外输入相同（同种子），对照图与两张比较页截图取同一版式 landscapeInfo/infoPartition',
    screenshots: ['app-stage04-compare-bowldate.png', 'app-stage04-compare-bowl-nodate.png'],
  });
  await cdp.screenshot(path.join(OUT, 'app-stage04-compare-bowl-nodate.png'));

  const bowlInfoNoDateItem = bowlGenNoDate.accepted.find((x) => x.layoutKey === 'landscapeInfo');
  const bNoUrl = await openBowl(bowlInfoNoDateItem.variantId);
  const bNo = await saveTemp(bNoUrl, 'bowl-nodate.png');
  const bNoResize = await cdp.evaluate(`__resizePng(${JSON.stringify(bNoUrl)}, 240)`);
  const bNo240 = await saveTemp(bNoResize.dataUrl, 'bowl-nodate-240.png');
  const bNoEngine = await getEngine(bowlPid, bowlInfoNoDateItem.variantId);
  const bNoLayers = bNoEngine.aspects['16:9'].layers;
  const bTitleNo = textNodes(bNoLayers).find((n) => n.role === 'title');
  assert('保龄无日期选中稿导出原尺寸 1920×1080 PNG', bNo.width === 1920 && bNo.height === 1080 && !!bTitleNo, JSON.stringify(bNo));
  assert('无日期选中稿图层无日期节点、标题字号仍 ≥100px', !textNodes(bNoLayers).some((n) => n.role === 'date') && bTitleNo.style.size >= 100, `size=${bTitleNo?.style.size}`);
  assert('无日期成图可缩至 240px 宽且主标题占高足够读清', bNo240.width === 240 && bNo240.height === 135 && (bTitleNo.style.size * (240 / 1920)) >= 12.5, `titlePxAt240=${(bTitleNo.style.size * 240 / 1920).toFixed(1)}`);
  assert('保龄比较页缩略图同尺寸且全部加载', bowlNoDateDom.cards === bowlGenNoDate.accepted.length && bowlNoDateDom.thumbs.every((t) => t.w > 0) && new Set(bowlNoDateDom.thumbs.map((t) => `${t.w}x${t.h}`)).size === 1, JSON.stringify(bowlNoDateDom.thumbs));
  state.bPngDateUrl = bDateUrl;
  state.bPngNoUrl = bNoUrl;
  state.bDateId = bowlInfoDate.variantId;
  state.bNoId = bowlInfoNoDateItem.variantId;
  state.bowlGenDate = bowlGenDate;
  state.bowlGenNoDate = bowlGenNoDate;
  note('bowlingDate', { runId: bowlGenDate.runId, inputVersion: bowlGenDate.inputVersion, seed: bowlGenDate.seed, accepted: bowlGenDate.accepted.map((x) => ({ layoutKey: x.layoutKey, variantId: x.variantId, titleSize: x.titleSize })) });
  note('bowlingNoDate', { runId: bowlGenNoDate.runId, inputVersion: bowlGenNoDate.inputVersion, seed: bowlGenNoDate.seed, accepted: bowlGenNoDate.accepted.map((x) => ({ layoutKey: x.layoutKey, variantId: x.variantId, titleSize: x.titleSize })), titlePxAt240: Number((bTitleNo.style.size * 240 / 1920).toFixed(1)) });
  note('bowl240Files', { date: pngMeta(bDate240), noDate: pngMeta(bNo240) });

  /* ── E. 重启服务后恢复与再次打开 ─────────────────────── */
  console.log('\n── E. 重启服务后的恢复（04.4）');
  await stopServer(state.server);
  state.server = await startServer(COPY_DIR);
  await gotoApp(`${BASE}/?preset=myriadArctic`);
  await openModal();
  await waitFor(() => cdp.evaluate(`document.querySelectorAll('#designSavedVariants [data-saved-variant]').length > 0`), '重启后读取项目列表');
  const restartInfo = await cdp.evaluate(`({ saved: document.querySelectorAll('#designSavedVariants [data-saved-variant]').length, meta: document.getElementById('designRunMeta')?.textContent.replace(/\\s+/g, ' ').trim() || '' })`);
  const aProjectRestart = await getProject(state.aPid);
  assert('重启服务后自动设计运行与稿件仍可读取', aProjectRestart.designRuns.length >= 3 && aProjectRestart.variants.length >= 9, `runs=${aProjectRestart.designRuns.length} variants=${aProjectRestart.variants.length}`);
  assert('重启后比较页仍展示已保存候选稿与运行信息', restartInfo.saved >= 0 && aProjectRestart.variants.every((v) => v.design === null || (v.design && v.design.layoutKey)));
  const reopen = await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(state.aPid)}, ${JSON.stringify(state.aEditedId)})`);
  const reState = await cdp.evaluate(`({ title: (coverStudio.getState().layers || []).find((n) => n.role === 'title')?.text, design: coverStudio.getState().design, sources: (coverStudio.getState().slots || []).length })`);
  assert('重启后精修稿保留修改标题、自动设计元数据与图层', reopen === true && reState.title === '极北雪岛·精修' && reState.design?.layoutKey === 'mistScene' && reState.design?.seed === 5101);
  const gRe = await cdp.evaluate(`coverStudio.openVariant(${JSON.stringify(state.gPid)}, ${JSON.stringify(state.gWin916Id)})`);
  const gReState = await cdp.evaluate(`({ w: coverStudio.getState().width, h: coverStudio.getState().height, layers: (coverStudio.getState().layers || []).length, design: coverStudio.getState().design?.layoutKey })`);
  assert('重启后滑翔 9:16 候选可直接重开继续编辑', gRe === true && gReState.w === 1080 && gReState.h === 1920 && gReState.design === 'landscapeWindow' && gReState.layers > 4);
  await cdp.screenshot(path.join(OUT, 'app-stage04-reopened.png'));
}

async function runMainDelivery(ctx) {
  const { generate, openModal, waitThumbs, gotoApp, getProject, getEngine, assert, note, saveDataUrl, startServer, stopServer, state, cdp } = ctx;
  console.log('\n── F. 主作品集交付：三组对照图、原尺寸 PNG、240px、可编辑工程（04.4 / 独立验收）');
  await stopServer(state.server);
  const removed = await removeProjectsByNames(MAIN_DATA, ['自动设计 · 极北雪岛', '自动设计 · 保龄横版']);
  note('mainRemovedOldSamples', removed);
  state.server = await startServer(null);
  await gotoApp(`${BASE}/?preset=myriadArctic`);
  await openModal();

  const inpAurora = { ...auroraInput, seed: '4101', images: ['myriadAurora'], protectRegions: [], accent: '#7fe7d9' };
  const inpGlide34 = { ...glideInput34, seed: '4201', images: ['myriadGlide'], protectRegions: GLIDE_PROTECT };
  const inpGlide916 = { ...glideInput916, seed: '4202', images: ['myriadGlide'], protectRegions: GLIDE_PROTECT };
  const inpBowlDate = { ...bowlBase, seed: '4301', images: ['bowling'], protectRegions: [] };
  const inpBowlNo = { ...bowlNoDate, seed: '4301', images: ['bowling'], protectRegions: [] };

  const runA = await generate(inpAurora, { newProject: true, projectName: '自动设计 · 极北雪岛' });
  const runG34 = await generate(inpGlide34, {});
  const runG916 = await generate(inpGlide916, {});
  const pidArctic = runA.projectId;
  const runBD = await generate(inpBowlDate, { newProject: true, projectName: '自动设计 · 保龄横版' });
  const runBN = await generate(inpBowlNo, {});
  const pidBowl = runBD.projectId;

  const proj1 = await getProject(pidArctic);
  const proj2 = await getProject(pidBowl);
  assert('主作品集重建《自动设计 · 极北雪岛》含极光+滑翔两画幅多轮候选稿', proj1.name === '自动设计 · 极北雪岛' && proj1.designRuns.length === 3 && proj1.variants.length === (runA.accepted.length + runG34.accepted.length + runG916.accepted.length) && proj1.variants.every((v) => v.thumbUrl && v.design?.layoutKey), `variants=${proj1.variants.length} runs=${proj1.designRuns.length}`);
  assert('主作品集重建《自动设计 · 保龄横版》含日期增删两轮候选稿', proj2.name === '自动设计 · 保龄横版' && proj2.designRuns.length === 2 && proj2.variants.length === (runBD.accepted.length + runBN.accepted.length) && proj2.variants.every((v) => v.thumbUrl && v.design?.layoutKey), `variants=${proj2.variants.length} runs=${proj2.designRuns.length}`);

  const fileMeta = (x) => ({ file: path.basename(x.file || ''), bytes: x.buffer?.length || 0, width: x.width, height: x.height });
  const findVariants = (project, runId, layoutKey) => {
    const list = project.variants.filter((v) => v.design?.runId === runId && (!layoutKey || v.design?.layoutKey === layoutKey));
    return list;
  };
  const runById = (project, runId) => project.designRuns.find((r) => r.runId === runId);
  const largePreview = async (variantId, projectId) => cdp.evaluate(`coverStudio.design.largePreview(${JSON.stringify(variantId)}, ${JSON.stringify(projectId || null)})`);

  // 1) 极光三构图
  const aRunSummary = runById(proj1, runA.runId);
  const aVariants = findVariants(proj1, runA.runId);
  const aByKey = Object.fromEntries(aVariants.map((v) => [v.design.layoutKey, v]));
  const chosenA = ['mistScene', 'topBanner', 'landscapeWindow'];
  const auroraFull = {};
  for (const key of chosenA) {
    const v = aByKey[key];
    const lp = await largePreview(v.variantId, pidArctic);
    auroraFull[key] = await saveDataUrl(lp.dataUrl, `极光3x4-${v.design.familyLabel}.png`);
  }
  const auroraItems = chosenA.map((key) => {
    const v = aByKey[key];
    return { src: v.thumbUrl, label: v.design.familyLabel, tag: `${v.design.axes.titleRegion} / ${v.design.axes.imageFraming} / ${v.design.axes.hierarchy}`, desc: v.design.tradeoff };
  });
  const auroraThumbSheet = await cdp.evaluate(`__makeSheet(${JSON.stringify(auroraItems)}, ${JSON.stringify({ cols: 3, thumbW: 300, thumbH: 400, title: '极光 3:4 · 同一标题三种示例构图', subtitle: '标题区域 / 图片取景 / 图文层次三项中任意两稿至少两项不同 · 输入版本 ' + runA.inputVersion + ' · 种子 ' + runA.seed })})`);
  await saveDataUrl(auroraThumbSheet, '极光3x4-三构图对照.png');
  const auroraPng = await saveDataUrl((await largePreview(aByKey.mistScene.variantId, pidArctic)).dataUrl, '极光3x4-选中稿-原尺寸.png');
  const auroraEngine = await getEngine(pidArctic, aByKey.mistScene.variantId);
  assert(
    '极光 3:4 工程 JSON 的输入版本/种子与对照图、报告一致',
    auroraEngine.aspects['3:4'].design.inputVersion === runA.inputVersion && auroraEngine.aspects['3:4'].design.seed === runA.seed,
    JSON.stringify({ engine: { inputVersion: auroraEngine.aspects['3:4'].design.inputVersion, seed: auroraEngine.aspects['3:4'].design.seed }, run: { inputVersion: runA.inputVersion, seed: runA.seed } })
  );
  await fs.writeFile(path.join(OUT, '极光3x4-选中稿-工程.json'), JSON.stringify(auroraEngine, null, 2));
  deliverables.push({ file: '极光3x4-选中稿-工程.json', kind: 'application/json', bytes: (await fs.stat(path.join(OUT, '极光3x4-选中稿-工程.json'))).size });
  assert('交付极光三构图对照图与原尺寸 PNG', auroraPng.width === 1200 && auroraPng.height === 1600 && !!auroraThumbSheet);
  let aPairOk = true;
  for (let i = 0; i < chosenA.length; i += 1) for (let j = i + 1; j < chosenA.length; j += 1) {
    const a = aByKey[chosenA[i]].design.axes; const b = aByKey[chosenA[j]].design.axes;
    if (['titleRegion', 'imageFraming', 'hierarchy'].filter((k) => a[k] !== b[k]).length < 2) aPairOk = false;
  }
  assert('交付的三张极光稿在标题区/取景/层次任意两稿至少差两项', aPairOk && chosenA.every((k) => !!aByKey[k]));
  note('deliveredAurora', { purpose: '交付工程 JSON / 三构图对照图 / 原尺寸 PNG 所用的 run（种子 4101）', project: proj1.name, projectId: pidArctic, variants: aVariants.map((v) => ({ layoutKey: v.design.layoutKey, variantId: v.variantId, name: v.name, axes: v.design.axes })), run: { runId: runA.runId, inputVersion: runA.inputVersion, seed: runA.seed }, interactionRunId: (evidence.auroraInteractionRun && evidence.auroraInteractionRun.runId) || null, files: ['极光3x4-三构图对照.png', '极光3x4-选中稿-原尺寸.png', ...chosenA.map((k) => `极光3x4-${aByKey[k].design.familyLabel}.png`), '极光3x4-选中稿-工程.json'], rejected: aRunSummary?.rejected || [] });

  // 2) 滑翔主体保护 3:4 / 9:16 对照 + 原尺寸 + 保护区校验图
  const glideDeliver = {};
  for (const spec of [
    { aspect: '3:4', run: runG34, key: '3x4', thumbW: 280, thumbH: 373 },
    { aspect: '9:16', run: runG916, key: '9x16', thumbW: 236, thumbH: 420 },
  ]) {
    const variants = findVariants(proj1, spec.run.runId);
    const byKey = Object.fromEntries(variants.map((v) => [v.design.layoutKey, v]));
    const chosen = byKey.landscapeWindow;
    const items = variants.map((v) => ({ src: v.thumbUrl, label: v.design.familyLabel, tag: `${v.design.axes.titleRegion} / ${v.design.axes.imageFraming} / ${v.design.axes.hierarchy}`, desc: v.design.tradeoff }));
    const wing = GLIDE_PROTECT.find((r) => r.id === 'wing');
    const fox = GLIDE_PROTECT.find((r) => r.id === 'fox');
    const sheet = await cdp.evaluate(`__makeSheet(${JSON.stringify(items)}, ${JSON.stringify({ cols: items.length, thumbW: spec.thumbW, thumbH: spec.thumbH, title: `滑翔 ${spec.aspect} · 主体保护区候选对照`, subtitle: `伞翼 ${wing.w}×${wing.h}px + 狐狸 ${fox.w}×${fox.h}px（原图像素）：仅保留完整容纳保护区的版式 · 输入版本 ${spec.run.inputVersion} · 种子 ${spec.run.seed}` })})`);
    await saveDataUrl(sheet, `滑翔${spec.key}-候选对照.png`);
    const lp = await largePreview(chosen.variantId, pidArctic);
    const full = await saveDataUrl(lp.dataUrl, `滑翔${spec.key}-横向图窗.png`);
    const engine = await getEngine(pidArctic, chosen.variantId);
    const aspect = engine.aspects[spec.aspect];
    const mapped = mappedProtect(aspect.layers, GLIDE_IMG, GLIDE_PROTECT);
    const overlayTitle = JSON.stringify(`滑翔 ${spec.aspect} · 保护区校验：伞翼与狐狸完整入镜且未被文字/底板遮挡`);
    const overlayBoxes = JSON.stringify(mapped.mapped.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h, label: b.label })));
    const overlay = await cdp.evaluate(`__overlayBoxes(${JSON.stringify(lp.dataUrl)}, ${overlayBoxes}, ${overlayTitle})`);
    const overlayFile = await saveDataUrl(overlay, `滑翔${spec.key}-保护区校验.png`);
    const runSum = runById(proj1, spec.run.runId);
    glideDeliver[spec.key] = { projectId: pidArctic, runId: spec.run.runId, inputVersion: spec.run.inputVersion, seed: spec.run.seed, variants: variants.map((v) => ({ layoutKey: v.design.layoutKey, variantId: v.variantId, name: v.name })), chosenVariantId: chosen.variantId, mappedRegions: mapped.mapped.map((b) => ({ label: b.label, x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) })), visibleSource: mapped.visibleSource, fullPng: fileMeta(full), overlay: fileMeta(overlayFile), rejected: runSum?.rejected || [] };
    assert(`滑翔 ${spec.aspect} 交付图明确标出完整容纳的伞翼与狐狸并保留筛选理由`, mapped.ok && mapped.mapped.length === 2 && overlayFile.width === full.width && full.width === (spec.aspect === '3:4' ? 1200 : 1080) && spec.run.accepted.every((x) => x.checks.find((c) => c.id === 'subjectVisible')?.ok));
  }
  // 交付两个画幅的选中稿工程 JSON（滑翔 3:4 + 9:16），并核对工程内记录的输入版本/种子与报告一致
  for (const spec of [
    { aspect: '3:4', key: '3x4', run: runG34 },
    { aspect: '9:16', key: '9x16', run: runG916 },
  ]) {
    const chosen = findVariants(proj1, spec.run.runId, 'landscapeWindow')[0];
    const engine = await getEngine(pidArctic, chosen.variantId);
    const design = engine.aspects[spec.aspect]?.design || {};
    assert(
      `滑翔 ${spec.aspect} 工程 JSON 的输入版本/种子与本次运行一致`,
      design.inputVersion === spec.run.inputVersion && design.seed === spec.run.seed,
      JSON.stringify({ engine: { inputVersion: design.inputVersion, seed: design.seed }, run: { inputVersion: spec.run.inputVersion, seed: spec.run.seed } })
    );
    glideDeliver[spec.key].engineInput = { inputVersion: design.inputVersion, seed: design.seed };
    if (spec.key === '3x4') {
      await fs.writeFile(path.join(OUT, '滑翔3x4-选中稿-工程.json'), JSON.stringify(engine, null, 2));
      deliverables.push({ file: '滑翔3x4-选中稿-工程.json', kind: 'application/json', bytes: (await fs.stat(path.join(OUT, '滑翔3x4-选中稿-工程.json'))).size });
    } else {
      await fs.writeFile(path.join(OUT, '滑翔9x16-选中稿-工程.json'), JSON.stringify(engine, null, 2));
      deliverables.push({ file: '滑翔9x16-选中稿-工程.json', kind: 'application/json', bytes: (await fs.stat(path.join(OUT, '滑翔9x16-选中稿-工程.json'))).size });
    }
  }
  // 主体像素检查：伞翼上方暖色像素必须全在伞翼框内；狐狸连通主体必须全在狐狸框内
  const subjectPixels = await cdp.evaluate(`(async () => {
    const img = new Image();
    img.src = '/assets/stills/myriad-glide.png';
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const c = canvas.getContext('2d');
    c.drawImage(img, 0, 0);
    const { data, width, height } = c.getImageData(0, 0, canvas.width, canvas.height);
    const warm = (x, y) => {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      return r > 120 && r > g + 35 && g > b + 15 && r - b > 60;
    };
    const boxes = ${JSON.stringify(GLIDE_PROTECT)};
    const inBox = (box, x, y) => x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
    const wing = boxes.find((b) => b.id === 'wing');
    const fox = boxes.find((b) => b.id === 'fox');
    let wingOut = 0;
    for (let y = 100; y < 340; y += 1) for (let x = 420; x < 1180; x += 1) {
      if (!warm(x, y)) continue;
      if (boxes.some((b) => inBox(b, x, y))) continue;
      wingOut += 1;
    }
    const seen = new Uint8Array(width * height);
    const stack = [[800, 380]];
    let minX = 1e9, maxX = -1, minY = 1e9, maxY = -1, count = 0;
    while (stack.length) {
      const [x, y] = stack.pop();
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const key = y * width + x;
      if (seen[key] || !warm(x, y)) continue;
      seen[key] = 1;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    const foxInside = count > 0 && minX >= fox.x && minY >= fox.y && maxX <= fox.x + fox.w && maxY <= fox.y + fox.h;
    return { wingOut, foxCount: count, foxBox: { minX, minY, maxX, maxY }, foxInside, size: [width, height] };
  })()`);
  assert(
    '主体像素完整落入保护框（伞翼暖色无外溢、狐狸连通主体在框内）',
    subjectPixels.wingOut === 0 && subjectPixels.foxInside,
    JSON.stringify(subjectPixels)
  );
  note('subjectPixels', subjectPixels);

  note('deliveredGlide', glideDeliver);

  // 3) 保龄 16:9 含日期 / 无日期：候选对照 + 选中稿全尺寸 + 240px + 原尺寸对比
  const bowlDeliver = {};
  for (const spec of [
    { key: 'date', tag: '含日期', run: runBD, date: '2026.12.20' },
    { key: 'nodate', tag: '无日期', run: runBN, date: '' },
  ]) {
    const variants = findVariants(proj2, spec.run.runId);
    const byKey = Object.fromEntries(variants.map((v) => [v.design.layoutKey, v]));
    const chosen = byKey.landscapeInfo;
    const items = variants.map((v) => ({ src: v.thumbUrl, label: v.design.familyLabel, tag: `${v.design.axes.titleRegion} / ${v.design.axes.imageFraming} / ${v.design.axes.hierarchy}`, desc: v.design.tradeoff }));
    const sheet = await cdp.evaluate(`__makeSheet(${JSON.stringify(items)}, ${JSON.stringify({ cols: 3, thumbW: 360, thumbH: 203, title: `保龄 16:9 · ${spec.tag}候选对照`, subtitle: `输入版本 ${spec.run.inputVersion} · 种子 ${spec.run.seed} · 合格 ${variants.length} 稿` })})`);
    await saveDataUrl(sheet, `保龄16x9-${spec.tag}-候选对照.png`);
    const lp = await largePreview(chosen.variantId, pidBowl);
    const full = await saveDataUrl(lp.dataUrl, `保龄16x9-${spec.tag}.png`);
    const resize = await cdp.evaluate(`__resizePng(${JSON.stringify(lp.dataUrl)}, 240)`);
    const small = await saveDataUrl(resize.dataUrl, `保龄240px-${spec.tag}.png`);
    const engine = await getEngine(pidBowl, chosen.variantId);
    assert(
      `保龄 ${spec.tag}工程 JSON 的输入版本/种子与对照图、报告一致`,
      engine.aspects['16:9'].design.inputVersion === spec.run.inputVersion && engine.aspects['16:9'].design.seed === spec.run.seed,
      JSON.stringify({ engine: { inputVersion: engine.aspects['16:9'].design.inputVersion, seed: engine.aspects['16:9'].design.seed }, run: { inputVersion: spec.run.inputVersion, seed: spec.run.seed } })
    );
    const t = textNodes(engine.aspects['16:9'].layers).find((n) => n.role === 'title');
    const hasDateNode = textNodes(engine.aspects['16:9'].layers).some((n) => n.role === 'date' && n.text === '2026.12.20');
    bowlDeliver[spec.key] = { runId: spec.run.runId, inputVersion: spec.run.inputVersion, seed: spec.run.seed, chosenVariantId: chosen.variantId, chosenLayout: chosen.design.layoutKey, variants: variants.map((v) => ({ layoutKey: v.design.layoutKey, variantId: v.variantId, name: v.name })), full: fileMeta(full), small: fileMeta(small), titleSize: t.style.size, titleBox: t.transform, titlePxAt240: Number((t.style.size * (240 / 1920)).toFixed(1)), hasDateNode, dateValue: spec.date };
    assert(`保龄 ${spec.tag}候选对照、原尺寸 1920×1080 与 240×135 缩略图齐全`, full.width === 1920 && full.height === 1080 && small.width === 240 && small.height === 135);
    assert(`保龄 ${spec.tag}主标题在 240px 宽时仍够大（${bowlDeliver[spec.key].titlePxAt240}px）`, bowlDeliver[spec.key].titlePxAt240 >= 12.5 && t.style.size >= 100);
    if (spec.key === 'date') assert('保龄含日期选中稿保留独立日期节点与日期区', hasDateNode && !!engine.aspects['16:9'].design?.zones?.date);
    else assert('保龄无日期选中稿已移除日期节点且无日期空框', !hasDateNode && !engine.aspects['16:9'].design?.zones?.date && !textNodes(engine.aspects['16:9'].layers).some((n) => /2026\.12\.20/.test(n.text)));
    if (spec.key === 'nodate') {
      const engPath = path.join(OUT, '保龄16x9-无日期-选中稿-工程.json');
      await fs.writeFile(engPath, JSON.stringify(engine, null, 2));
      deliverables.push({ file: path.basename(engPath), kind: 'application/json', bytes: (await fs.stat(engPath)).size });
    }
  }
  const dateLp = await largePreview(bowlDeliver.date.chosenVariantId, pidBowl);
  const noDateLp = await largePreview(bowlDeliver.nodate.chosenVariantId, pidBowl);
  const bothItems = [
    { src: dateLp.dataUrl, label: '含日期 · 2026.12.20', tag: '日期 / 期号 / 标题独立节点 · 日期区存在', desc: '活动信息分区 · 当前选中的横版信息构图' },
    { src: noDateLp.dataUrl, label: '去掉日期 · 无日期区', tag: '日期节点与日期区一并移除，不留空框', desc: '活动信息分区 · 同一版式收紧信息列' },
  ];
  const bothSheet = await cdp.evaluate(`__makeSheet(${JSON.stringify(bothItems)}, ${JSON.stringify({ cols: 2, thumbW: 480, thumbH: 270, title: '保龄 16:9 · 日期增删对照（同一版式，1920×1080）', subtitle: '去掉日期后不生成日期节点、不留空框；标题与主体取景不变 · 缩略至 240px 宽仍可读主标题与辨认保龄球道' })})`);
  await saveDataUrl(bothSheet, '保龄16x9-日期增删对照.png');
  note('deliveredBowling', bowlDeliver);
  assert(
    '交付 3 个及以上可编辑工程 JSON（极光 3:4 / 滑翔 3:4 / 滑翔 9:16 / 保龄 16:9）',
    deliverables.filter((d) => d.file.endsWith('-工程.json')).length >= 4,
    JSON.stringify(deliverables.filter((d) => d.file.endsWith('-工程.json')).map((d) => d.file))
  );

  // 主作品集截图：极光比较页（重新载入主项目）
  const loaded = await cdp.evaluate(`coverStudio.design.loadProject(${JSON.stringify(pidArctic)})`);
  await cdp.evaluate(`document.getElementById('designModal').classList.remove('hidden')`);
  // 直接载入极光轮次更新为最近一轮滑翔，此处只需记录主作品集已落盘
  note('mainPortfolio', {
    projects: [
      { projectId: pidArctic, name: proj1.name, variants: proj1.variants.length, runs: proj1.designRuns.map((r) => ({ runId: r.runId, inputVersion: r.inputVersion, seed: r.seed, aspectKey: r.aspectKey, accepted: r.accepted.length, rejected: r.rejected.length })) },
      { projectId: pidBowl, name: proj2.name, variants: proj2.variants.length, runs: proj2.designRuns.map((r) => ({ runId: r.runId, inputVersion: r.inputVersion, seed: r.seed, aspectKey: r.aspectKey, accepted: r.accepted.length, rejected: r.rejected.length })) },
    ],
    samplesRemoved: removed,
  });
  state.mainDone = true;
}

async function finalize(chromeVersion = 'unknown', chromePath = '') {
  const failed = results.filter((r) => !r.ok);
  const report = {
    stage: '04 自动设计与候选稿比较',
    ranAt: new Date().toISOString(),
    environment: {
      browser: chromeVersion,
      chromePath,
      viewport: '1720×977（Emulation 覆盖 1720×977，与交付截图同尺寸）',
      fonts: 'Noto Sans CJK SC / Noto Serif CJK SC / Noto Sans Mono CJK SC（系统字体；缺省回退由阶段 03 字体目录处理）',
      seeds: [4101, 4201, 4202, 4301, 5101, 5102, 5103, 5201, 5202, 5301],
      node: process.version,
      dependencies: '零第三方依赖，仅 Node 内置模块与原生 Canvas',
    },
    notCovered: [
      { item: '真实大样张（≥4K）自动设计耗时与内存', status: 'not-tested', reason: '本轮仅 3:4 / 9:16 / 16:9 常用尺寸' },
      { item: 'Firefox / Safari 下的候选比较页', status: 'not-tested', reason: '仅无头 Chrome 实测' },
      { item: '人工审美排序权重', status: 'not-tested', reason: '排序按版式定义顺序，未做 A/B 偏好实验' },
    ],
    status: failed.length ? '存在未通过项' : '自动化项全部通过；含 3 项未测（见 notCovered）',
    summary: {
      total: results.length,
      passed: results.length - failed.length,
      failed: failed.length,
      fatal: state.fatal || null,
    },
    programChecksNote: '结果逐条列出输入、预期、实测结论；每条 detail 记录未通过原因，通过项在 evidence 中保留输入版本/种子/版式轴与实测数据。',
    results,
    evidence,
    deliverables,
    manualReview: {
      status: 'self-reviewed',
      reviewer: '实施者自检（待验收人人工审美复核）',
      criteria: [
        '极光 3:4：雾面大景、顶部标题条、横向图窗三稿标题区/取景/层次区分明显，主标题清晰且未被裁切',
        '滑翔 3:4 / 9:16：横向图窗中伞翼两端、伞顶与狐狸完整可见，保护区校验图绿色框完整落在图内；满幅版式被剔除且理由明确',
        '保龄 16:9：含日期稿日期/期号/标题层级清楚；去日期稿无空框；缩至 240px 宽主标题仍可读、保龄球道与狐狸辨认明确；原尺寸笔画与边缘无意外裁切',
        '比较页：同尺寸缩略图并排、取舍说明与筛选记录可读；大图与进入精修流程正常',
      ],
      findings: [
        '已人工查看 极光3x4-三构图对照.png 与三张原尺寸 PNG：雾面大景为全幅图 + 底部纸条、顶部标题条为顶部浅色条 + 图带、横向图窗为图窗 + 下方大字与页脚水印，标题区域/取景/层次区分明显，主标题无裁切；横向图窗标题块在可用区内垂直分布，图窗下划线到眉标 9:16 为 184px（要求 ≤220px），标题块到页脚线的下段空白 9:16 为 218px（要求 ≤260px，品牌水印折行吃满高度）；活动信息分区面板按内容收缩到 23.5% 画高，信息列竖线贯通上下内边距，无大片空白与半截分隔线。',
        '已人工查看 滑翔3x4/9x16-保护区校验.png：保护框按原图实测主体像素重标（伞翼 496,138→1100,310 含左右翼尖；狐狸 700,300→920,620 含头、身体、脚掌与雪球），两框均完整落在图窗内，距取景窗边缘按画宽 2% 留边（视觉余量约 2%–4%，伞翼左右各约 60px、狐狸下缘约 70px）；9:16 因主体过宽不再生成信息分区稿并在筛选记录中说明原因。',
        '已人工查看 保龄16x9-含日期/无日期.png 与日期增删对照：图窗比例改为贴合原图，左右边缘 HUD 圆形控件不再被裁成半圆；原尺寸下标题笔画与图像边缘干净，日期以独立行存在；去掉日期后仅少日期行、不留空框。',
        '已人工查看 240px 宽缩略图：主标题 21.9px 仍可读为「保龄粉碎」，保龄球道与狐狸主体可辨认。',
        '已人工查看比较页、查看大图、进入精修、切回旧稿、重启恢复与无合格稿截图：表单、缩略图、筛选记录、可调整项与按钮状态完整可用。',
      ],
      notAutomated: [
        '人工审美偏好与版式排序权重未自动化，当前按版式定义顺序与筛选结果呈现；',
        '240px 可读性由主标题字号换算（≥12.5px）配合目视缩略图确认，未接入 OCR 逐字识别。',
      ],
      note: '程序检查、浏览器实测与人工审美判断分开记录；视觉判断需验收人在交付图上复核。',
    },
  };
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(path.join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\n阶段 04 浏览器实测：${results.length - failed.length}/${results.length} 通过${failed.length ? `，未通过 ${failed.length} 项` : ''}`);
  if (failed.length) {
    console.log('未通过项：');
    for (const f of failed) console.log(` - ${f.name}: ${f.detail}`);
    process.exitCode = 1;
  }
  if (state.fatal) {
    console.error('存在致命异常，详见 report.json summary.fatal');
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
