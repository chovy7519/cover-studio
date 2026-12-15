#!/usr/bin/env node
// 阶段 03 样例：一页可编辑标题样张 + 缺字体样张 + 锁定短底板溢出样张
// 在现有作品集上追加/重建同名项目，不覆盖阶段 01、02 的样例项目。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PortfolioStore, readImageSize } from '../server/store.mjs';
import { BUILTIN_IMAGES } from '../src/presets.js';
import { assetRegistry, presetDefaults, registerBuiltinAssets } from '../src/engine.js';
import { normalizeLayers } from '../shared/layers.mjs';
import { engineFromFlatState } from '../shared/engine-format.mjs';
import { normalizeTextFx } from '../shared/typography.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 可用 COVER_STUDIO_DATA_DIR 指定作品集目录（测试在副本上重建样例，避免污染仓库里的 portfolio/）
const DATA_DIR = process.env.COVER_STUDIO_DATA_DIR ? path.resolve(process.env.COVER_STUDIO_DATA_DIR) : path.join(ROOT, 'portfolio');
const PROJECT_NAME = '标题样张 · 极北雪岛';
const W = 1200;
const H = 1600;

/* ── Node 端近似字宽（用于样例初始字框；浏览器打开后可用「按实测字框重贴合」精确校正） ── */
function charWidth(ch, size, font) {
  if (ch === ' ') return size * (font === 'mono' ? 0.34 : 0.28);
  const code = ch.codePointAt(0);
  if (code >= 0x2e80 || ch === '·' || ch === '—') return size;
  if (font === 'mono') return size * 0.6;
  if (/[A-Z]/.test(ch)) return size * 0.66;
  if (/[0-9]/.test(ch)) return size * 0.57;
  if (/[a-z]/.test(ch)) return size * 0.52;
  if (/[.,:;'!|]/.test(ch)) return size * 0.28;
  if (/[/\\-]/.test(ch)) return size * 0.36;
  return size * 0.55;
}

function measureApprox(text, style) {
  const size = Number(style.size) || 48;
  const spacing = Number(style.letterSpacing) || 0;
  const lineHeight = Number(style.lineHeight) || 1.15;
  const font = style.font || 'display';
  const scaleX = Number(style.scaleX) || 1;
  const scaleY = Number(style.scaleY) || 1;
  const fx = normalizeTextFx(style.fx);
  let strokePad = 0;
  if (fx.stroke.on) strokePad = fx.stroke.mode === 'center' ? fx.stroke.width / 2 : fx.stroke.width;
  const pad = 2 + strokePad + Math.abs(Math.tan(((Number(style.skew) || 0) * Math.PI) / 180)) * size * 0.9;

  const rawLines = String(text ?? '').split('\n');
  while (rawLines.length && rawLines[0].trim() === '') rawLines.shift();
  while (rawLines.length && rawLines[rawLines.length - 1].trim() === '') rawLines.pop();
  if (!rawLines.length) return { width: pad * 2 * scaleX, height: pad * 2 * scaleY };

  if (!style.vertical) {
    const lines = [];
    const maxWidth = Number(style.maxWidth) || 0;
    for (const raw of rawLines) {
      const chars = [...raw];
      if (!(maxWidth > 0)) {
        const w = chars.reduce((s, ch) => s + charWidth(ch, size, font), 0) + Math.max(0, chars.length - 1) * spacing;
        lines.push(w);
        continue;
      }
      let cur = [];
      let curW = 0;
      for (const ch of chars) {
        const cw = charWidth(ch, size, font);
        const add = cur.length ? spacing + cw : cw;
        if (cur.length && curW + add > maxWidth + 0.01) {
          lines.push(curW);
          cur = [ch];
          curW = cw;
        } else {
          cur.push(ch);
          curW += add;
        }
      }
      if (cur.length) lines.push(curW);
    }
    const contentW = Math.max(...lines);
    const contentH = lines.length * size * lineHeight;
    return { width: (contentW + pad * 2) * scaleX, height: (contentH + pad * 2) * scaleY };
  }
  const cellH = size * 1.04;
  const colStep = size * lineHeight;
  const cols = [];
  const maxHeight = Number(style.maxHeight) || 0;
  for (const raw of rawLines) {
    const chars = [...raw];
    if (!chars.length) continue;
    if (!(maxHeight > 0)) {
      cols.push(chars.length * cellH + Math.max(0, chars.length - 1) * spacing);
      continue;
    }
    let n = 0;
    let h = 0;
    for (const ch of chars) {
      const add = n ? cellH + spacing : cellH;
      if (n && h + add > maxHeight + 0.01) {
        cols.push(h);
        n = 1;
        h = cellH;
      } else {
        h += add;
        n += 1;
      }
    }
    if (n) cols.push(h);
  }
  const contentW = cols.length ? (cols.length - 1) * colStep + size : 0;
  const contentH = Math.max(0, ...cols);
  return { width: (contentW + pad * 2) * scaleX, height: (contentH + pad * 2) * scaleY };
}

function r2(v) {
  return Math.round(v * 100) / 100;
}

/** 创建文字节点：按对齐锚点定位，并把近似字框写入 transform。 */
function textNode({ nodeId, role, name, text, x, y, style, locked = false, centerX = null }) {
  const box = measureApprox(text, style);
  let px = x;
  if (centerX !== null) px = centerX - box.width / 2;
  return {
    nodeId,
    parentId: null,
    type: 'text',
    role,
    name,
    visible: true,
    locked,
    text,
    transform: { x: r2(px), y: r2(y), w: r2(box.width), h: r2(box.height), rotate: 0 },
    style: { font: 'display', size: 48, weight: 800, color: '#ffffff', ...style },
  };
}

function centeredTextInPlate({ nodeId, role, name, text, plate, style }) {
  const box = measureApprox(text, style);
  const padX = Math.min(240, Math.max(0, (plate.w - box.width) / 2));
  const padY = Math.min(240, Math.max(0, (plate.h - box.height) / 2));
  const st = { ...style, plateId: plate.nodeId, platePadX: r2(padX), platePadY: r2(padY) };
  const node = textNode({
    nodeId,
    role,
    name,
    text,
    x: plate.x + padX,
    y: plate.y + padY,
    style: st,
  });
  // 以底板为目标校准（考虑压痕/圆整误差）
  const dx = (plate.w - (node.transform.w + padX * 2)) / 2;
  const dy = (plate.h - (node.transform.h + padY * 2)) / 2;
  node.transform.x = r2(node.transform.x + dx);
  node.transform.y = r2(node.transform.y + dy);
  return { node, plate };
}

/* ── A 稿：一页可编辑标题样张 ─────────────────────────── */
function buildSpecimenALayers() {
  const layers = [];
  // 纸张背景
  layers.push({
    nodeId: 'bg_specimen',
    parentId: null,
    type: 'shape',
    role: 'background',
    name: '样张底纸',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
    style: { kind: 'rect', fill: '#f3efe6', opacity: 1, radius: 0, stroke: '#d6cfc0', strokeWidth: 2 },
  });
  // 页眉
  layers.push(
    textNode({
      nodeId: 'txt_header',
      role: 'header',
      name: '页眉标题',
      text: 'TITLE SPECIMEN / STAGE 03',
      x: 84,
      y: 66,
      style: { font: 'mono', size: 24, weight: 800, color: '#334155', letterSpacing: 4 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_header_right',
      role: 'issue',
      name: '页眉期号',
      text: 'VOL.09',
      x: 1010,
      y: 60,
      style: { font: 'mono', size: 28, weight: 900, color: '#b91c1c', letterSpacing: 2 },
    })
  );
  layers.push({
    nodeId: 'shp_rule_top',
    parentId: null,
    type: 'shape',
    role: 'decor',
    name: '页眉分隔线',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 84, y: 132, w: 1032, h: 3, rotate: 0 },
    style: { kind: 'rect', fill: '#1f2937', opacity: 0.85, radius: 1 },
  });

  // A. 浅色雾面：疏朗双行（自然换行），关联底板
  const mistTitleStyle = {
    font: 'display',
    size: 108,
    weight: 900,
    color: '#0f172a',
    letterSpacing: 8,
    lineHeight: 1.22,
    align: 'left',
    maxWidth: 470,
    platePadX: 92,
    platePadY: 74,
    plateId: 'shp_mist',
  };
  const mistBox = measureApprox('极北雪岛滑翔记', mistTitleStyle);
  const mistPlate = { nodeId: 'shp_mist', x: 84, y: 236, w: r2(mistBox.width + 184), h: r2(mistBox.height + 148) };
  layers.push({
    nodeId: 'shp_mist',
    parentId: null,
    type: 'shape',
    role: 'paper',
    name: '浅色雾面底板',
    visible: true,
    locked: false,
    text: '',
    transform: { x: mistPlate.x, y: mistPlate.y, w: mistPlate.w, h: mistPlate.h, rotate: 0 },
    style: {
      kind: 'mist',
      fill: '#f8fafc',
      radius: 26,
      opacity: 1,
      stroke: '#dbe3ee',
      strokeWidth: 1.5,
      shadow: '#94a3b8',
      shadowBlur: 30,
      shadowY: 12,
    },
  });
  layers.push(
    textNode({
      nodeId: 'txt_title',
      role: 'title',
      name: '主标题 · 雾面双行',
      text: '极北雪岛滑翔记',
      x: mistPlate.x + 92,
      y: mistPlate.y + 74,
      style: mistTitleStyle,
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_eyebrow',
      role: 'eyebrow',
      name: '英文眉标',
      text: 'MYRIAD // GLIDE',
      x: 800,
      y: 286,
      style: { font: 'mono', size: 24, weight: 800, color: '#475569', letterSpacing: 4 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_issue',
      role: 'issueNo',
      name: '数字期号',
      text: 'VOL.09',
      x: 798,
      y: 334,
      style: { font: 'display', size: 76, weight: 900, color: '#c2410c', letterSpacing: 2 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_cap_a',
      role: 'caption',
      name: 'A 区说明',
      text: 'A / 浅色雾面\n疏朗双行 · 自然换行',
      x: 800,
      y: 468,
      style: { font: 'display', size: 26, weight: 700, color: '#475569', lineHeight: 1.5, letterSpacing: 1 },
    })
  );

  // B. 深色纸条：紧凑黑体单行，关联底板
  const compactStyle = {
    font: 'compact',
    size: 88,
    weight: 800,
    color: '#f8fafc',
    letterSpacing: 3,
    lineHeight: 1.12,
    align: 'center',
    platePadX: 86,
    platePadY: 60,
    plateId: 'shp_dark',
  };
  const compactBox = measureApprox('极北雪岛滑翔记', compactStyle);
  const darkPlate = { nodeId: 'shp_dark', x: 96, y: 730, w: r2(compactBox.width + 172), h: r2(compactBox.height + 120) };
  layers.push({
    nodeId: 'shp_dark',
    parentId: null,
    type: 'shape',
    role: 'paper',
    name: '深色纸条底板',
    visible: true,
    locked: false,
    text: '',
    transform: { x: darkPlate.x, y: darkPlate.y, w: darkPlate.w, h: darkPlate.h, rotate: 0 },
    style: {
      kind: 'paper',
      fill: '#111827',
      radius: 10,
      opacity: 1,
      stroke: '#334155',
      strokeWidth: 1,
      shadow: '#000000',
      shadowBlur: 26,
      shadowY: 10,
    },
  });
  layers.push(
    textNode({
      nodeId: 'txt_compact',
      role: 'titleCompact',
      name: '紧凑黑体标题',
      text: '极北雪岛滑翔记',
      x: darkPlate.x + 86,
      y: darkPlate.y + 60,
      style: compactStyle,
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_cap_b',
      role: 'caption',
      name: 'B 区说明',
      text: 'B / 深色纸条\n紧凑黑体 · 单行',
      x: 950,
      y: 800,
      style: { font: 'display', size: 24, weight: 700, color: '#475569', lineHeight: 1.5 },
    })
  );

  // C. 竖排印章：VOL.09 极北雪岛（竖排全文保留），关联红印底板
  const sealStyle = {
    font: 'serif',
    size: 34,
    weight: 900,
    color: '#fff7ed',
    letterSpacing: 2,
    lineHeight: 1.12,
    vertical: true,
    align: 'center',
    platePadX: 26,
    platePadY: 32,
    plateId: 'shp_seal',
  };
  const sealBox = measureApprox('VOL.09 极北雪岛', sealStyle);
  const sealPlate = { nodeId: 'shp_seal', x: 118, y: 994, w: r2(sealBox.width + 52), h: r2(sealBox.height + 64) };
  layers.push({
    nodeId: 'shp_seal',
    parentId: null,
    type: 'shape',
    role: 'sealPlate',
    name: '竖排印章底板',
    visible: true,
    locked: false,
    text: '',
    transform: { x: sealPlate.x, y: sealPlate.y, w: sealPlate.w, h: sealPlate.h, rotate: 0 },
    style: { kind: 'paper', fill: '#b91c1c', radius: 10, opacity: 1, stroke: '#7f1d1d', strokeWidth: 2 },
  });
  layers.push(
    textNode({
      nodeId: 'txt_seal_vertical',
      role: 'sealVertical',
      name: '竖排印章文字',
      text: 'VOL.09 极北雪岛',
      x: sealPlate.x + 26,
      y: sealPlate.y + 32,
      style: sealStyle,
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_cap_c',
      role: 'caption',
      name: 'C 区说明',
      text: 'C / 竖排印章\nVOL.09 极北雪岛',
      x: 118,
      y: sealPlate.y + sealPlate.h + 22,
      style: { font: 'display', size: 24, weight: 700, color: '#475569', lineHeight: 1.5 },
    })
  );

  // D. 活动海报字：渐变 + 网点 + 独立描边（未关联底板，独立文字直接压在卡片上）
  layers.push({
    nodeId: 'shp_poster',
    parentId: null,
    type: 'shape',
    role: 'posterCard',
    name: '海报卡片',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 330, y: 994, w: 790, h: 498, rotate: 0 },
    style: {
      kind: 'rect',
      fill: '#0b1220',
      radius: 20,
      opacity: 1,
      stroke: '#1e293b',
      strokeWidth: 1,
      shadow: '#000000',
      shadowBlur: 24,
      shadowY: 10,
    },
  });
  layers.push(
    textNode({
      nodeId: 'txt_poster_eye',
      role: 'caption',
      name: '海报眉标',
      text: 'POSTER / 渐变网点字',
      x: 382,
      y: 1034,
      style: { font: 'mono', size: 22, weight: 800, color: '#7dd3fc', letterSpacing: 3 },
    })
  );
  const posterStyle = {
    font: 'display',
    size: 148,
    weight: 900,
    color: '#fef9c3',
    letterSpacing: 6,
    lineHeight: 1.12,
    align: 'center',
    fxSeed: 31009,
    fx: {
      gradient: { on: true, from: '#fde047', to: '#fb7185', angle: 35 },
      halftone: { on: true, color: '#0b1220', size: 10, angle: 30 },
      scan: { on: false, color: '#38bdf8', gap: 9, thickness: 2.5, angle: 0 },
      ink: { on: false, strength: 0.45 },
      knockout: { on: false, shape: 'band', size: 8, pos: 50, angle: 32 },
      stroke: { on: true, color: '#e11d48', width: 6, mode: 'outside' },
    },
  };
  const posterBox = measureApprox('极北雪岛', posterStyle);
  layers.push(
    textNode({
      nodeId: 'txt_poster',
      role: 'posterTitle',
      name: '海报渐变网点字',
      text: '极北雪岛',
      x: 330 + (790 - posterBox.width) / 2,
      y: 1184,
      style: posterStyle,
    })
  );

  layers.push(
    textNode({
      nodeId: 'txt_footer',
      role: 'caption',
      name: '页脚说明',
      text: 'STAGE 03 · 可编辑标题样张 · 所有文字与底板均可直接选中修改',
      x: 330,
      y: 1516,
      style: { font: 'mono', size: 19, weight: 700, color: '#64748b', letterSpacing: 1.5 },
    })
  );
  return normalizeLayers(layers);
}

/* ── B 稿：指定字体缺失（ruizi），明确替代预览 ─────────── */
function buildMissingFontLayers() {
  const layers = [];
  layers.push({
    nodeId: 'bg_missing',
    parentId: null,
    type: 'shape',
    role: 'background',
    name: '缺字体样张底纸',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
    style: { kind: 'rect', fill: '#f3efe6', opacity: 1, radius: 0, stroke: '#d6cfc0', strokeWidth: 2 },
  });
  layers.push(
    textNode({
      nodeId: 'txt_missing_header',
      role: 'header',
      name: '样本说明',
      text: 'SPECIMEN B / 缺字体回退预览',
      x: 84,
      y: 72,
      style: { font: 'mono', size: 24, weight: 800, color: '#334155', letterSpacing: 3 },
    })
  );

  const titleStyle = {
    font: 'ruizi',
    size: 150,
    weight: 900,
    color: '#0f172a',
    letterSpacing: 8,
    lineHeight: 1.18,
    align: 'center',
    plateId: 'shp_missing_card',
  };
  const box = measureApprox('极北雪岛', titleStyle);
  const padX = Math.min(240, (960 - box.width) / 2);
  const padY = Math.min(240, (620 - box.height) / 2);
  titleStyle.platePadX = r2(padX);
  titleStyle.platePadY = r2(padY);
  layers.push({
    nodeId: 'shp_missing_card',
    parentId: null,
    type: 'shape',
    role: 'paper',
    name: '缺字体样张卡片',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 120, y: 360, w: 960, h: 620, rotate: 0 },
    style: {
      kind: 'mist',
      fill: '#ffffff',
      radius: 26,
      opacity: 1,
      stroke: '#e2e8f0',
      strokeWidth: 1.5,
      shadow: '#94a3b8',
      shadowBlur: 26,
      shadowY: 10,
    },
  });
  layers.push(
    textNode({
      nodeId: 'txt_missing_title',
      role: 'title',
      name: '缺字体主标题',
      text: '极北雪岛',
      x: 120 + padX,
      y: 360 + padY,
      style: titleStyle,
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_missing_note',
      role: 'caption',
      name: '缺字体说明',
      text: '指定字体：锐字真言体（RuiZiZhenYan）未安装\n替代预览：展示黑体（默认）',
      x: 120,
      y: 1042,
      style: { font: 'display', size: 32, weight: 800, color: '#b91c1c', lineHeight: 1.5, letterSpacing: 1 },
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_missing_sub',
      role: 'subtitle',
      name: '缺字体样张说明',
      text: '文字内容与排印参数保持原样保存，缺字体只影响预览字体，不会改写原文。',
      x: 120,
      y: 1190,
      style: { font: 'display', size: 26, weight: 600, color: '#475569', lineHeight: 1.5 },
    })
  );
  return normalizeLayers(layers);
}

/* ── C 稿：锁定的短底板 + 初始短标题（输入长标题时提示溢出且底板不动） ── */
function buildLockedPlateLayers() {
  const layers = [];
  layers.push({
    nodeId: 'bg_locked',
    parentId: null,
    type: 'shape',
    role: 'background',
    name: '锁定底板样张底纸',
    visible: true,
    locked: false,
    text: '',
    transform: { x: 0, y: 0, w: W, h: H, rotate: 0 },
    style: { kind: 'rect', fill: '#f3efe6', opacity: 1, radius: 0, stroke: '#d6cfc0', strokeWidth: 2 },
  });
  layers.push(
    textNode({
      nodeId: 'txt_locked_header',
      role: 'header',
      name: '样本说明',
      text: 'SPECIMEN C / 锁定短底板与标题溢出',
      x: 84,
      y: 72,
      style: { font: 'mono', size: 24, weight: 800, color: '#334155', letterSpacing: 3 },
    })
  );
  const plate = { nodeId: 'shp_locked', x: 190, y: 640, w: 420, h: 230 };
  layers.push({
    nodeId: 'shp_locked',
    parentId: null,
    type: 'shape',
    role: 'paper',
    name: '锁定短底板',
    visible: true,
    locked: true,
    text: '',
    transform: { x: plate.x, y: plate.y, w: plate.w, h: plate.h, rotate: 0 },
    style: {
      kind: 'paper',
      fill: '#111827',
      radius: 10,
      opacity: 1,
      stroke: '#334155',
      strokeWidth: 1,
      shadow: '#000000',
      shadowBlur: 24,
      shadowY: 10,
    },
  });
  const titleStyle = {
    font: 'display',
    size: 72,
    weight: 900,
    color: '#f8fafc',
    letterSpacing: 6,
    lineHeight: 1.15,
    align: 'left',
    plateId: 'shp_locked',
    platePadX: 45,
    platePadY: 68,
  };
  const box = measureApprox('极北雪岛', titleStyle);
  layers.push(
    textNode({
      nodeId: 'txt_locked_title',
      role: 'title',
      name: '锁定底板上的主标题',
      text: '极北雪岛',
      x: plate.x + 45 + (plate.w - 90 - box.width) / 2,
      y: plate.y + 68 + (plate.h - 136 - box.height) / 2,
      style: titleStyle,
    })
  );
  layers.push(
    textNode({
      nodeId: 'txt_locked_note',
      role: 'caption',
      name: '溢出测试说明',
      text: '底板已锁定：把主标题改成「极北雪岛滑翔记」，工坊将提示溢出并提供换行 / 缩字 / 加宽底板三种预览，由创作者选择。',
      x: 190,
      y: 930,
      style: { font: 'display', size: 28, weight: 600, color: '#475569', lineHeight: 1.6 },
    })
  );
  return normalizeLayers(layers);
}

function sampleFlat(layers, name) {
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
  flat.renderMode = 'layers';
  flat.variantName = name;
  return flat;
}

export const STAGE03_VARIANTS = [
  { name: 'A稿 · 标题样张', build: buildSpecimenALayers, note: '浅色雾面 / 深色纸条 / 竖排印章 / 渐变网点海报字' },
  { name: 'B稿 · 缺字体样张', build: buildMissingFontLayers, note: '锐字真言体缺失 → 展示黑体替代预览' },
  { name: 'C稿 · 锁定短底板', build: buildLockedPlateLayers, note: '锁定短底板，输入长标题提示溢出' },
];

async function collectBuiltinDims() {
  const dims = {};
  for (const item of BUILTIN_IMAGES) {
    const buffer = await fs.readFile(path.join(ROOT, item.url.replace(/^\.\//, '')));
    const size = readImageSize(buffer);
    if (size) dims[item.id] = { naturalWidth: size.width, naturalHeight: size.height };
  }
  return dims;
}

export async function seedStage03(dataDir = DATA_DIR) {
  registerBuiltinAssets(await collectBuiltinDims());
  const store = new PortfolioStore(dataDir);
  await store.init();
  const existing = await store.listProjects();
  const old = existing.find((p) => p.name === PROJECT_NAME);
  if (old) await fs.rm(store.projectDir(old.projectId), { recursive: true, force: true });

  const brand = {
    name: '大千世界',
    badge: '3D',
    kicker: 'MYRIAD // WORLD',
    scanTag: 'MYRIAD_STAGE03_SCAN',
    watermark: 'MYRIAD',
  };
  const personal = { author: '风之', authorRole: 'INDIE DEV' };
  const project = await store.createProject({ name: PROJECT_NAME, brand, personal });
  await store.addRelease(project.projectId, {
    name: '03 专业排印样张',
    presetKey: 'myriadArctic',
    note: 'A 标题样张 / B 缺字体 / C 锁定短底板',
  });
  const created = [];
  for (const spec of STAGE03_VARIANTS) {
    const flat = sampleFlat(spec.build(), spec.name);
    const engine = engineFromFlatState(flat, {
      projectId: project.projectId,
      variantId: 'var_pending',
      name: spec.name,
      revision: 1,
      assetRegistry: assetRegistry(),
    });
    const variant = await store.createVariant(project.projectId, { engine, name: spec.name });
    created.push(variant);
    console.log(`- ${spec.name} → ${variant.variantId}（${spec.note}）`);
  }
  console.log(`阶段 03 标题样张样例已写入 ${path.relative(ROOT, dataDir)}/projects/${project.projectId}`);
  return { project, variants: created };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedStage03().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
