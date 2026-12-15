#!/usr/bin/env node
// 阶段 05 样例：可交接的 A 稿（锁定标志 + 外部素材 + 艺术字）、同步目标 B 稿、蒙版遮挡 C 稿，
// 以及六类固定回稿样本（只换邮戳 / 动锁定标志 / 双方冲突 / 改标题组 / 另排一稿 / 错误文件）。
// 只在作品集里追加同名项目，不覆盖阶段 01–04 的样例。
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PortfolioStore, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import { assetRegistry, presetDefaults, registerAsset, registerBuiltinAssets } from '../src/engine.js';
import { normalizeLayers } from '../shared/layers.mjs';
import { engineFromFlatState } from '../shared/engine-format.mjs';
import { maskFromRegions } from '../shared/mask.mjs';
import {
  buildHandoffReturn,
  HANDOFF_FIELD_LABELS,
  RETURN_FORMAT,
  RETURN_FORMAT_VERSION,
} from '../shared/handoff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 可用 COVER_STUDIO_DATA_DIR 指定作品集目录（测试在副本上重建样例，避免污染仓库里的 portfolio/）
const DATA_DIR = process.env.COVER_STUDIO_DATA_DIR ? path.resolve(process.env.COVER_STUDIO_DATA_DIR) : path.join(ROOT, 'portfolio');
const PROJECT_NAME = '协作交接 · 极北雪岛';
// 回稿样本跟着数据目录走：仓库基线写 samples/（与提交的样例工程 ID 一致），
// 测试副本写到副本内，避免副本随机 ID 覆盖仓库里的固定样本
const SAMPLES_DIR = path.resolve(DATA_DIR) === path.join(ROOT, 'portfolio')
  ? path.join(ROOT, 'samples', 'stage05', 'returns')
  : path.join(path.resolve(DATA_DIR), 'samples', 'stage05', 'returns');
const W = 1200;
const H = 1600;

/* ── 零依赖 PNG 编码（生成透明贴纸 / 印章 / 边框 / 纹理 / 艺术字样本） ── */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function canvasBuffer(width, height) {
  const data = Buffer.alloc(width * height * 4);
  return {
    width,
    height,
    data,
    set(x, y, [r, g, b, a = 255]) {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    },
    rect(x0, y0, w, h, color) {
      for (let y = y0; y < y0 + h; y += 1) for (let x = x0; x < x0 + w; x += 1) this.set(x, y, color);
    },
    strokeRect(x0, y0, w, h, thickness, color) {
      this.rect(x0, y0, w, thickness, color);
      this.rect(x0, y0 + h - thickness, w, thickness, color);
      this.rect(x0, y0, thickness, h, color);
      this.rect(x0 + w - thickness, y0, thickness, h, color);
    },
    ring(cx, cy, radius, thickness, color) {
      for (let y = cy - radius - thickness; y <= cy + radius + thickness; y += 1) {
        for (let x = cx - radius - thickness; x <= cx + radius + thickness; x += 1) {
          const d = Math.hypot(x - cx, y - cy);
          if (Math.abs(d - radius) <= thickness / 2) this.set(x, y, color);
        }
      }
    },
    toPng() {
      return encodePng(width, height, data);
    },
  };
}

const ACCENT = [127, 231, 217];
const INK = [12, 20, 32];
const WHITE = [248, 250, 252];
const ROSE = [244, 114, 182];

function buildFrameAsset() {
  const c = canvasBuffer(1080, 1440);
  c.strokeRect(24, 24, 1032, 1392, 10, [...ACCENT, 220]);
  c.strokeRect(52, 52, 976, 1336, 3, [...ACCENT, 140]);
  for (const [x, y] of [
    [24, 24],
    [1032, 24],
    [24, 1368],
    [1032, 1368],
  ]) {
    c.rect(x - 6, y - 6, 52, 12, [...ACCENT, 235]);
    c.rect(x - 6, y - 6, 12, 52, [...ACCENT, 235]);
  }
  return c.toPng();
}

function buildSealAsset() {
  const c = canvasBuffer(240, 240);
  c.ring(120, 120, 84, 10, [...ROSE, 235]);
  c.ring(120, 120, 62, 3, [...ROSE, 170]);
  c.rect(112, 70, 16, 100, [...ROSE, 235]);
  c.rect(78, 112, 84, 16, [...ROSE, 235]);
  return c.toPng();
}

function buildStickerAsset() {
  const c = canvasBuffer(240, 240);
  for (let y = 20; y < 220; y += 1) {
    for (let x = 20; x < 220; x += 1) {
      const dx = Math.max(0, Math.abs(x - 120) - 74);
      const dy = Math.max(0, Math.abs(y - 120) - 74);
      const d = Math.hypot(dx, dy);
      if (d <= 22) c.set(x, y, [...ACCENT, 240]);
      else if (d <= 26) c.set(x, y, [...WHITE, 245]);
    }
  }
  c.rect(70, 112, 100, 16, [...INK, 235]);
  c.rect(112, 70, 16, 100, [...INK, 235]);
  return c.toPng();
}

function buildTextureAsset() {
  const c = canvasBuffer(600, 800);
  for (let y = 0; y < 800; y += 1) {
    for (let x = 0; x < 600; x += 1) {
      if ((x + y) % 22 < 2) c.set(x, y, [255, 255, 255, 46]);
    }
  }
  return c.toPng();
}

function buildArtTextAsset(colors = [ACCENT, WHITE]) {
  // 外部艺术字样本：用块状笔画示意「外部生成的文字图」，不是真实字形
  const c = canvasBuffer(640, 200);
  const bars = [
    [24, 40, 26, 120],
    [24, 40, 120, 26],
    [24, 134, 120, 26],
    [150, 40, 26, 120],
    [210, 40, 26, 120],
    [210, 40, 96, 26],
    [210, 90, 76, 24],
    [210, 134, 96, 26],
    [340, 40, 26, 120],
    [340, 40, 110, 26],
    [340, 134, 110, 26],
    [484, 40, 26, 120],
    [484, 154, 110, 26],
  ];
  bars.forEach(([x, y, w, h], idx) => {
    const color = colors[idx % colors.length];
    c.rect(x, y, w, h, [...color, 240]);
  });
  return c.toPng();
}

/* ── 近似字宽（样例初始字框；浏览器打开后可精确重测） ── */

function charWidth(ch, size, font) {
  if (ch === ' ') return size * 0.3;
  const code = ch.codePointAt(0);
  if (code >= 0x2e80 || ch === '·' || ch === '—') return size;
  if (font === 'mono') return size * 0.6;
  if (/[A-Z]/.test(ch)) return size * 0.66;
  if (/[0-9]/.test(ch)) return size * 0.57;
  if (/[a-z]/.test(ch)) return size * 0.52;
  if (/[.,:;'!|/\\-]/.test(ch)) return size * 0.32;
  return size * 0.55;
}

function measureApprox(text, style = {}) {
  const size = Number(style.size) || 48;
  const spacing = Number(style.letterSpacing) || 0;
  const lineHeight = Number(style.lineHeight) || 1.15;
  const font = style.font || 'display';
  const rawLines = String(text ?? '').split('\n');
  const widths = rawLines.map((line) => {
    const chars = [...line];
    return chars.reduce((sum, ch) => sum + charWidth(ch, size, font), 0) + Math.max(0, chars.length - 1) * spacing;
  });
  const pad = 4;
  return {
    width: Math.max(1, Math.max(...widths) + pad * 2),
    height: Math.max(1, rawLines.length * size * lineHeight + pad * 2),
  };
}

function textNode({ nodeId, role, name, text, x, y, style = {}, parentId = null, locked = false }) {
  const box = measureApprox(text, style);
  return {
    nodeId,
    parentId,
    type: 'text',
    role,
    name,
    visible: true,
    locked,
    text,
    transform: { x: Math.round(x), y: Math.round(y), w: Math.round(box.width), h: Math.round(box.height), rotate: 0 },
    style: {
      font: 'display',
      size: 96,
      weight: 900,
      color: '#f8fafc',
      align: 'left',
      valign: 'top',
      letterSpacing: 0,
      lineHeight: 1.15,
      ...style,
    },
  };
}

function imageNode({ nodeId, role, name, assetId, version = 1, x, y, w, h, style = {}, parentId = null, locked = false, maskId = null, artText = null }) {
  const node = {
    nodeId,
    parentId,
    type: 'image',
    role,
    name,
    visible: true,
    locked,
    assetId,
    version,
    builtinId: null,
    transform: { x, y, w, h, rotate: 0 },
    style: { fit: 'cover', zoom: 1, offsetX: 0.5, offsetY: 0.5, opacity: 1, ...style },
  };
  if (maskId) node.maskId = maskId;
  if (artText) node.artText = artText;
  return node;
}

function groupNode({ nodeId, name, box, locked = false }) {
  return {
    nodeId,
    parentId: null,
    type: 'group',
    role: 'group',
    name,
    visible: true,
    locked,
    transform: { x: box.x, y: box.y, w: box.w, h: box.h, rotate: 0 },
    style: {},
  };
}

/* ── A 稿：交接样张（锁定标志 + 外部素材 + 艺术字） ── */

function buildHandoffLayers() {
  const layers = [];
  layers.push(
    imageNode({
      nodeId: 'img_bg',
      role: 'background',
      name: '原图 · 高空滑翔',
      assetId: 'myriadGlide',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fit: 'cover', zoom: 1.04, offsetY: 0.42 },
    })
  );
  layers.push(
    imageNode({
      nodeId: 'img_texture',
      role: 'texture',
      name: '纹理 · 斜线噪点',
      assetId: 'ast_texture05',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fit: 'cover', opacity: 0.22 },
    })
  );
  layers.push({
    nodeId: 'shp_scrim',
    parentId: null,
    type: 'shape',
    role: 'scrim',
    name: '底部暗幕',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 0, y: 880, w: W, h: 720, rotate: 0 },
    style: { kind: 'veil', theme: 'darkScrim', fill: '#0b1220', opacity: 1, radius: 0, strokeWidth: 0 },
  });
  layers.push(
    imageNode({
      nodeId: 'img_frame',
      role: 'frame',
      name: '外部边框 · 双线角标',
      assetId: 'ast_frame05',
      x: 40,
      y: 40,
      w: W - 80,
      h: H - 80,
      style: { fit: 'contain', opacity: 0.95 },
    })
  );
  layers.push(
    imageNode({
      nodeId: 'img_art',
      role: 'arttext',
      name: '外部艺术字 · 极北雪岛',
      assetId: 'ast_art05',
      x: 96,
      y: 936,
      w: 300,
      h: 94,
      style: { fit: 'contain' },
      artText: { sourceNodeId: 'txt_title', sourceText: '极北雪岛', stale: false, createdAt: '2026-12-15T10:00:00.000Z' },
    })
  );
  layers.push(groupNode({ nodeId: 'grp_titles', name: '标题组', box: { x: 96, y: 1150, w: 780, h: 260 } }));
  layers.push(
    textNode({
      nodeId: 'txt_kicker',
      role: 'kicker',
      name: '眉标',
      text: 'MYRIAD // GLIDE',
      x: 104,
      y: 1152,
      parentId: 'grp_titles',
      style: { font: 'mono', size: 30, weight: 800, color: '#7fe7d9', letterSpacing: 4 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_title',
      role: 'title',
      name: '主标题',
      text: '极北雪岛',
      x: 96,
      y: 1206,
      parentId: 'grp_titles',
      style: { size: 132, weight: 900, color: '#f8fafc', letterSpacing: 4, lineHeight: 1.1 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_stamp',
      role: 'stamp',
      name: '年份标（锁定）',
      text: '2026',
      x: 104,
      y: 1382,
      parentId: 'grp_titles',
      locked: true,
      style: { font: 'mono', size: 30, weight: 800, color: '#cbd5e1', letterSpacing: 6 },
    })
  );
  layers.push({
    nodeId: 'shp_post',
    parentId: null,
    type: 'shape',
    role: 'postmark',
    name: '雪山邮戳',
    visible: true,
    locked: false,
    text: '雪山·邮戳',
    transform: { x: 880, y: 140, w: 200, h: 200, rotate: -8 },
    style: {
      kind: 'postmark',
      fill: '#0b1220',
      fillRef: null,
      opacity: 1,
      radius: 0,
      stroke: '#dc2626',
      strokeWidth: 5,
      textColor: '#f8fafc',
      textSize: 26,
    },
  });
  layers.push(
    imageNode({
      nodeId: 'img_sticker',
      role: 'sticker',
      name: '外部贴纸 · 加号',
      assetId: 'ast_sticker05',
      x: 992,
      y: 1032,
      w: 148,
      h: 148,
      style: { fit: 'contain' },
    })
  );
  layers.push(groupNode({ nodeId: 'grp_logo', name: '标志组（锁定）', box: { x: 96, y: 1452, w: 420, h: 120 }, locked: true }));
  layers.push(
    imageNode({
      nodeId: 'img_logo',
      role: 'logo',
      name: '品牌标志',
      assetId: 'logo_trae',
      x: 96,
      y: 1452,
      w: 110,
      h: 110,
      parentId: 'grp_logo',
      locked: true,
      style: { fit: 'contain' },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_logo',
      role: 'logo-text',
      name: '品牌名（锁定）',
      text: '大千世界',
      x: 224,
      y: 1478,
      parentId: 'grp_logo',
      locked: true,
      style: { size: 40, weight: 900, color: '#f8fafc', letterSpacing: 4 },
    })
  );
  return normalizeLayers(layers);
}

/* ── B 稿：跨稿同步目标（字号更小，作为「本地改标题后同步到 B」的目标） ── */

function buildSyncTargetLayers() {
  const layers = [];
  layers.push(
    imageNode({
      nodeId: 'img_b_bg',
      role: 'background',
      name: '原图 · 极光全景',
      assetId: 'myriadAurora',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fit: 'cover', zoom: 1.02 },
    })
  );
  layers.push(groupNode({ nodeId: 'grp_b_titles', name: '标题组', box: { x: 96, y: 1080, w: 820, h: 380 } }));
  layers.push(
    textNode({
      nodeId: 'txt_b_title',
      role: 'title',
      name: '主标题（小字号）',
      text: '极北雪岛',
      x: 96,
      y: 1084,
      parentId: 'grp_b_titles',
      style: { size: 96, weight: 900, color: '#f8fafc', letterSpacing: 4 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_b_sub',
      role: 'subtitle',
      name: '副标题',
      text: '滑翔 178 米 · 36 位毛绒岛民',
      x: 96,
      y: 1226,
      parentId: 'grp_b_titles',
      style: { size: 40, weight: 600, color: '#cfe3ff' },
    })
  );
  return normalizeLayers(layers);
}

/* ── C 稿：蒙版遮挡（FLY 只在伞翼与狐狸重叠处被遮住） ── */

const GLIDE_WING = { x: 512, y: 86, w: 588, h: 205 };
const GLIDE_FOX = { x: 708, y: 205, w: 142, h: 242 };

function buildMaskLayers(maskId) {
  const band = { x: 0, y: 300, w: 1200, h: 533 };
  const layers = [];
  layers.push({
    nodeId: 'shp_c_bg',
    parentId: null,
    type: 'shape',
    role: 'background',
    name: '底纸',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
    style: { kind: 'rect', fill: '#101826', opacity: 1, radius: 0, stroke: null, strokeWidth: 0 },
  });
  layers.push({
    nodeId: 'img_c_glide',
    parentId: null,
    type: 'image',
    role: 'background',
    name: '原图 · 高空滑翔',
    visible: true,
    locked: false,
    assetId: 'myriadGlide',
    version: 1,
    builtinId: null,
    transform: { ...band, rotate: 0 },
    style: { fit: 'cover', zoom: 1, offsetX: 0.5, offsetY: 0.5, opacity: 1 },
  });
  layers.push(
    textNode({
      nodeId: 'txt_c_fly',
      role: 'wordmark',
      name: 'FLY 字样（遮挡测试）',
      text: 'FLY',
      x: 420,
      y: 470,
      style: { size: 190, weight: 900, color: '#ffe066', letterSpacing: 10, lineHeight: 1.05 },
    })
  );
  layers.push({
    nodeId: 'img_c_mask',
    parentId: null,
    type: 'image',
    role: 'mask',
    name: '蒙版前景 · 伞翼与狐狸',
    visible: true,
    locked: false,
    assetId: 'myriadGlide',
    version: 1,
    builtinId: null,
    maskId,
    transform: { ...band, rotate: 0 },
    style: { fit: 'cover', zoom: 1, offsetX: 0.5, offsetY: 0.5, opacity: 1 },
  });
  layers.push(
    textNode({
      nodeId: 'txt_c_note',
      role: 'caption',
      name: '说明',
      text: '蒙版前景让伞翼与狐狸遮住 FLY 字样；蒙版外的文字与画面保持原样。',
      x: 72,
      y: 900,
      style: { size: 32, weight: 600, color: '#cbd5e1', lineHeight: 1.6 },
    })
  );
  return normalizeLayers(layers);
}

function sampleFlat(layers, name, masks = []) {
  const flat = presetDefaults('myriadArctic');
  flat.presetKey = 'myriadArctic';
  flat.width = W;
  flat.height = H;
  flat.titleTheme = 'darkScrim';
  flat.titlePos = 'bottom';
  flat.showAiBadges = false;
  flat.aiBadges = [];
  flat.avatar = { nodeId: 'node_avatar', assetId: null, version: null, style: 'none', scale: 1, offsetX: 0, offsetY: 0, showTicks: false };
  flat.layers = layers;
  flat.masks = masks;
  flat.renderMode = 'layers';
  flat.variantName = name;
  return flat;
}

async function collectBuiltinDims() {
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  return dims;
}

function dataUrlOf(buffer) {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

/** 固定回稿样本：六类验收用例 + 两个格式错误样本。 */
function buildReturnSamples({ handoff, assets }) {
  const stamp = '2026-12-15T11:00:00.000Z';
  const samples = [];
  const push = (fileName, note, payload) => {
    samples.push({ fileName, note, payload });
  };

  push(
    'r01-postmark-only.json',
    '只换雪山邮戳：应能单独采纳，标题与 B 稿不动',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 邮戳委托',
      note: '只换了雪山邮戳',
      changes: [{ nodeId: 'shp_post', fields: { text: '雪山·邮戳 2026.12' } }],
    })
  );

  push(
    'r02-locked-logo.json',
    '挪动锁定标志的父组并替换标志文件：应指明冲突对象，锁定项保持原样',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 越权尝试',
      note: '顺手挪了标志并换了标志文件',
      changes: [
        { nodeId: 'grp_logo', fields: { transform: { x: 640, y: 120, w: 420, h: 120, rotate: 0 } } },
        { nodeId: 'img_logo', fields: { asset: { assetId: 'ast_swapped05', version: 1 } } },
      ],
      assets: [
        {
          assetId: 'ast_swapped05',
          version: 1,
          path: 'assets/ast_swapped05/v1.png',
          mime: 'image/png',
          filename: 'swapped-logo.png',
          dataUrl: dataUrlOf(assets.swapped),
        },
      ],
    })
  );

  push(
    'r03-postmark-conflict.json',
    '本地与助手都换了邮戳：显示两个版本，未选择时本地稿不变',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 邮戳委托',
      note: '换成了助手版邮戳',
      changes: [{ nodeId: 'shp_post', fields: { text: '助手版·雪山邮戳' } }],
    })
  );

  push(
    'r04-title-group.json',
    '改标题组：只采纳组内未锁定元素（年份标锁定跳过），组外保持原样',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 标题委托',
      note: '改了组内主标题与年份标',
      changes: [
        { nodeId: 'txt_title', fields: { text: '极北雪岛滑翔记' } },
        { nodeId: 'txt_stamp', fields: { text: '2027' } },
      ],
    })
  );

  push(
    'r05-new-layout.json',
    '另排一稿：作为独立候选稿导入，保留来源与原稿',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 整稿委托',
      note: '按海报思路另排一稿',
      changes: [],
      layout: {
        name: '外部另排 · 极北雪岛海报',
        aspect: { key: '3:4', width: W, height: H },
        layers: [
          {
            nodeId: 'img_layout_bg',
            parentId: null,
            type: 'image',
            role: 'background',
            name: '原图 · 高空滑翔',
            visible: true,
            locked: false,
            assetId: 'myriadGlide',
            version: 1,
            builtinId: null,
            transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
            style: { fit: 'cover', zoom: 1.1, offsetX: 0.5, offsetY: 0.3, opacity: 1 },
          },
          {
            nodeId: 'shp_layout_band',
            parentId: null,
            type: 'shape',
            role: 'scrim',
            name: '标题纸条',
            visible: true,
            locked: false,
            text: '',
            transform: { x: 72, y: 1160, w: 1056, h: 300, rotate: 0 },
            style: { kind: 'paper', fill: '#f4ecd9', opacity: 0.97, radius: 6, strokeWidth: 0 },
          },
          textNode({
            nodeId: 'txt_layout_title',
            role: 'title',
            name: '英文大字',
            text: 'GLIDE / NORTH ISLE',
            x: 104,
            y: 1200,
            style: { font: 'mono', size: 76, weight: 900, color: '#0f172a', letterSpacing: 2 },
          }),
        ],
      },
    })
  );

  push(
    'r06-missing-asset.json',
    '回稿引用了包里没有的素材：按「缺少素材文件」跳过，不写坏工程',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 素材缺失',
      note: '换了艺术字素材但忘记附文件',
      changes: [{ nodeId: 'img_art', fields: { asset: { assetId: 'ast_missing05', version: 9 } } }],
    })
  );

  push(
    'r07-out-of-scope-path.json',
    '回稿素材使用范围外路径：整份回稿被拒绝并说明文件名',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 路径错误',
      note: '素材路径写到了包外',
      changes: [{ nodeId: 'txt_title', fields: { text: '路径测试' } }],
      assets: [{ assetId: 'ast_bad05', version: 1, path: '../../etc/passwd', mime: 'image/png', filename: 'bad.png' }],
    })
  );

  const unsupported = buildHandoffReturn({
    handoff,
    createdAt: stamp,
    author: '外部助手 · 未来版本',
    note: '使用了尚不支持的格式版本',
    changes: [{ nodeId: 'shp_post', fields: { text: '未来版邮戳' } }],
  });
  unsupported.formatVersion = 99;
  push('r08-bad-version.json', '不支持的格式版本：说明版本问题，不写坏现有项目', unsupported);

  push(
    'r09-arttext-replace.json',
    '单独替换一张艺术字图：只改该图层，其他装饰位置不变',
    buildHandoffReturn({
      handoff,
      createdAt: stamp,
      author: '外部助手 · 艺术字委托',
      note: '换了一张新的艺术字图',
      changes: [{ nodeId: 'img_art', fields: { asset: { assetId: 'ast_art05b', version: 1 } } }],
      assets: [
        {
          assetId: 'ast_art05b',
          version: 1,
          path: 'assets/ast_art05b/v1.png',
          mime: 'image/png',
          filename: 'arttext-v2.png',
          dataUrl: dataUrlOf(assets.artTextB),
        },
      ],
    })
  );

  return samples;
}

export async function seedStage05(dataDir = DATA_DIR) {
  registerBuiltinAssets(await collectBuiltinDims());
  const store = new PortfolioStore(dataDir, { rootDir: ROOT });
  await store.init();
  const existing = await store.listProjects();
  const old = existing.find((p) => p.name === PROJECT_NAME);
  if (old) await fs.rm(store.projectDir(old.projectId), { recursive: true, force: true });

  const project = await store.createProject({
    name: PROJECT_NAME,
    brand: { name: '大千世界', badge: '3D', kicker: 'MYRIAD // WORLD', scanTag: 'MYRIAD_HANDOFF_SCAN', watermark: 'MYRIAD' },
    personal: { author: '风之', authorRole: 'INDIE DEV' },
  });
  await store.addRelease(project.projectId, {
    name: '05 协作交接样张',
    presetKey: 'myriadArctic',
    note: 'A 交接样张 / B 同步目标 / C 蒙版遮挡',
  });

  const generated = {
    frame: buildFrameAsset(),
    seal: buildSealAsset(),
    sticker: buildStickerAsset(),
    texture: buildTextureAsset(),
    artText: buildArtTextAsset(),
    artTextB: buildArtTextAsset([ROSE, WHITE]),
    swapped: buildArtTextAsset([[244, 63, 94], [250, 250, 250]]),
  };
  const specs = [
    ['ast_frame05', 'frame05.png', generated.frame],
    ['ast_seal05', 'seal05.png', generated.seal],
    ['ast_sticker05', 'sticker05.png', generated.sticker],
    ['ast_texture05', 'texture05.png', generated.texture],
    ['ast_art05', 'arttext05.png', generated.artText],
  ];
  for (const [assetId, filename, buffer] of specs) {
    const asset = await store.addAsset(project.projectId, {
      kind: 'upload',
      buffer,
      mime: 'image/png',
      filename,
      assetId,
    });
    registerAsset(asset);
  }

  const mask = maskFromRegions({
    assetId: 'myriadGlide',
    assetVersion: 1,
    width: 1588,
    height: 705,
    gridWidth: 96,
    regions: [GLIDE_WING, GLIDE_FOX],
  });

  const variants = [
    { name: 'A稿 · 交接样张', build: () => buildHandoffLayers(), masks: [] },
    { name: 'B稿 · 同步目标', build: () => buildSyncTargetLayers(), masks: [] },
    { name: 'C稿 · 蒙版遮挡', build: () => buildMaskLayers(mask.maskId), masks: [mask] },
  ];
  const created = [];
  for (const spec of variants) {
    const flat = sampleFlat(spec.build(), spec.name, spec.masks);
    const engine = engineFromFlatState(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: spec.name,
      revision: 1,
      assetRegistry: assetRegistry(),
    });
    const variant = await store.createVariant(project.projectId, { engine, name: spec.name });
    created.push(variant);
    console.log(`- ${spec.name} → ${variant.variantId}`);
  }
  const variantA = created[0];

  const permissions = {
    fields: ['text', 'style', 'transform', 'asset', 'mask'],
    allowedNodeIds: ['shp_post', 'txt_title', 'txt_kicker', 'grp_titles', 'txt_stamp', 'grp_logo', 'img_logo', 'img_art'],
    allowNewNodes: true,
    allowNewLayout: true,
    note: '只允许改邮戳与标题文案；标志已锁定，另排一稿会作为独立候选导入。',
  };
  const handoffResult = await store.createHandoff(project.projectId, {
    variantId: variantA.variantId,
    aspectKey: '3:4',
    permissions,
  });
  console.log(
    `- 交接包 ${handoffResult.record.path}（素材 ${handoffResult.record.assetCount} 个 · 权限字段 ${permissions.fields
      .map((f) => HANDOFF_FIELD_LABELS[f] || f)
      .join('/')}）`
  );

  const samples = buildReturnSamples({ handoff: handoffResult.handoff, assets: generated });
  await fs.mkdir(SAMPLES_DIR, { recursive: true });
  for (const sample of samples) {
    const payload = { ...sample.payload, format: RETURN_FORMAT, formatVersion: sample.payload.formatVersion ?? RETURN_FORMAT_VERSION };
    await fs.writeFile(path.join(SAMPLES_DIR, sample.fileName), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`  · ${sample.fileName} — ${sample.note}`);
  }

  console.log(`阶段 05 协作交接样例已写入 ${path.relative(ROOT, dataDir)}/projects/${project.projectId}`);
  return { project, variants: created, handoff: handoffResult.record, samples: samples.map((s) => s.fileName) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedStage05().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
