// 阶段 02/03：图层树渲染（与旧版整版渲染并行，供对照）
// 文字统一走 text-render.js 的测量与字效管线；阶段 03 新增浅色雾面 / 深色纸条等形状主题。
import { buildTree, worldMatrixOf } from '../shared/layers.mjs';
import { decodeMask } from '../shared/mask.mjs';
import { assetRuntimeKey } from '../shared/engine-format.mjs';
import {
  layoutText,
  measureTextIntrinsic as measureTextFromTextRender,
  drawTextNode,
} from './text-render.js';

export { layoutText };
export const measureTextIntrinsic = measureTextFromTextRender;

const FONT_DISPLAY = '"Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"Noto Sans Mono CJK SC", "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

const hexToRgb = (hex) => {
  const clean = String(hex || '').replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgba = (hex, a) => {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

function resolveImage(node, resources) {
  if (!node.assetId) return null;
  if (resources.images[node.assetId]) return resources.images[node.assetId];
  if (node.assetId.startsWith('logo_')) {
    const logo = resources.logos?.[node.assetId.slice(5)];
    if (logo) return logo;
  }
  return resources.images?.[assetRuntimeKey(node.assetId, node.version)] || null;
}

function resolveColor(value, ref, state) {
  if (ref === 'accent') return state.accent;
  if (ref === 'titleText') return state.titleTheme === 'iceVeil' ? '#0f172a' : '#ffffff';
  if (ref === 'paper') return '#f4ecd9';
  if (ref === 'ink') return '#0f172a';
  if (ref === 'red') return '#dc2626';
  return value || '#ffffff';
}

/** 阶段 02 兼容包装：文字节点固有尺寸已统一由 text-render.layoutText 测量。 */
function drawTextBox(ctx, node, state, metrics) {
  return drawTextNode(ctx, node, state, metrics);
}

function drawSeal(ctx, node, state) {
  const style = node.style || {};
  const w = node.transform.w;
  const h = node.transform.h;
  const isIce = state.titleTheme === 'iceVeil';
  const bg = resolveColor(style.bg || (isIce ? '#dc2626' : state.accent), style.bgRef, state);
  const fg = resolveColor(style.color || (isIce ? '#ffffff' : '#0b1220'), style.colorRef, state);
  const chars = [...String(node.text || '')].slice(0, 3);
  if (!chars.length) return;
  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, Math.min(4, w * 0.08));
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const step = h / Math.max(chars.length, 1);
  const size = Math.min(w * 0.52, step * 0.62);
  ctx.font = `900 ${size}px ${FONT_DISPLAY}`;
  chars.forEach((ch, idx) => {
    ctx.fillText(ch, w / 2, step * (idx + 0.5));
  });
  ctx.restore();
}

function drawWatermark(ctx, node, state) {
  const text = String(node.text || '');
  if (!text) return;
  const style = node.style || {};
  const W = node.transform.w;
  const H = node.transform.h;
  const isIce = state.titleTheme === 'iceVeil';
  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);
  ctx.font = `900 ${Math.round(W * 0.185)}px "Arial Black", "Impact", ${FONT_DISPLAY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.save();
  ctx.translate(W * 0.86, H * 0.42);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = isIce ? 'rgba(255,255,255,0.22)' : rgba(state.accent, 0.11);
  ctx.fillText(text.toUpperCase(), 0, 0);
  ctx.restore();
  ctx.fillStyle = isIce ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.065)';
  ctx.fillText(text.toUpperCase(), W * 0.5, H * 0.72);
  ctx.restore();
}

function paintImageNode(ctx, node, img, w, h, style, { applyAlpha = true, applyFilters = true } = {}) {
  if (applyAlpha) ctx.globalAlpha *= Number(style.opacity ?? 1);
  ctx.save();
  if (applyFilters) {
    const filters = [];
    if (Number(style.brightness) !== 1 && style.brightness !== undefined) filters.push(`brightness(${style.brightness})`);
    if (Number(style.contrast) !== 1 && style.contrast !== undefined) filters.push(`contrast(${style.contrast})`);
    if (Number(style.saturation) !== 1 && style.saturation !== undefined) filters.push(`saturate(${style.saturation})`);
    if (filters.length) ctx.filter = filters.join(' ');
  }
  const flipH = style.flipH ? -1 : 1;
  const flipV = style.flipV ? -1 : 1;

  if (style.fit === 'contain') {
    if (style.fill !== null) {
      ctx.fillStyle = '#0b1117';
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
      ctx.fill();
    }
    if (img && img.naturalWidth) {
      const s = Math.min(w / img.naturalWidth, h / img.naturalHeight) * (Number(style.zoom) || 1);
      const dw = img.naturalWidth * s;
      const dh = img.naturalHeight * s;
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.scale(flipH, flipV);
      ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  } else if (img && img.naturalWidth) {
    const zoom = Number(style.zoom) || 1;
    const base = Math.max(w / img.naturalWidth, h / img.naturalHeight) * zoom;
    const dw = img.naturalWidth * base;
    const dh = img.naturalHeight * base;
    const ox = Number(style.offsetX ?? 0.5);
    const oy = Number(style.offsetY ?? 0.5);
    const dx = (w - dw) * ox;
    const dy = (h - dh) * oy;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
    ctx.clip();
    ctx.translate(w / 2, h / 2);
    ctx.scale(flipH, flipV);
    ctx.drawImage(img, dx - w / 2, dy - h / 2, dw, dh);
    ctx.restore();
  } else {
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(248, 81, 73, 0.85)';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.strokeRect(1.5, 1.5, w - 3, h - 3);
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffb4ad';
    ctx.font = `700 ${Math.max(14, Math.min(28, w / 10))}px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('缺图', w / 2, h / 2);
  }
  ctx.restore();
}

/** 把蒙版按与图片完全相同的裁切变换铺到目标上下文（图片与蒙版共用裁切）。 */
function paintMaskInto(ctx, node, maskCanvas, w, h, style, imgW, imgH) {
  const srcW = Math.max(1, Number(imgW) || maskCanvas.width);
  const srcH = Math.max(1, Number(imgH) || maskCanvas.height);
  // 蒙版与图片使用同一套取景公式（尺寸取原图像素，而不是蒙版网格），保证边缘严丝合缝
  if (style.fit === 'contain') {
    const s = Math.min(w / srcW, h / srcH) * (Number(style.zoom) || 1);
    const dw = srcW * s;
    const dh = srcH * s;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.scale(style.flipH ? -1 : 1, style.flipV ? -1 : 1);
    ctx.drawImage(maskCanvas, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
    return;
  }
  const zoom = Number(style.zoom) || 1;
  const base = Math.max(w / srcW, h / srcH) * zoom;
  const dw = srcW * base;
  const dh = srcH * base;
  const dx = (w - dw) * Number(style.offsetX ?? 0.5);
  const dy = (h - dh) * Number(style.offsetY ?? 0.5);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(style.flipH ? -1 : 1, style.flipV ? -1 : 1);
  ctx.drawImage(maskCanvas, dx - w / 2, dy - h / 2, dw, dh);
  ctx.restore();
}

function maskCanvasFor(resources, mask) {
  if (!mask) return null;
  const key = `${mask.maskId}:${mask.gridWidth}x${mask.gridHeight}:${mask.runs?.length || 0}`;
  const cache = resources._maskCanvasCache || (resources._maskCanvasCache = new Map());
  if (cache.has(key)) return cache.get(key);
  const gw = Math.max(1, Math.round(Number(mask.gridWidth) || 1));
  const gh = Math.max(1, Math.round(Number(mask.gridHeight) || 1));
  const canvasEl = document.createElement('canvas');
  canvasEl.width = gw;
  canvasEl.height = gh;
  const mctx = canvasEl.getContext('2d');
  const imageData = mctx.createImageData(gw, gh);
  const cells = decodeMask(mask);
  for (let i = 0; i < cells.length; i += 1) {
    const value = cells[i] ? 255 : 0;
    imageData.data[i * 4] = 255;
    imageData.data[i * 4 + 1] = 255;
    imageData.data[i * 4 + 2] = 255;
    imageData.data[i * 4 + 3] = value;
  }
  mctx.putImageData(imageData, 0, 0);
  cache.set(key, canvasEl);
  return canvasEl;
}

function drawImageNode(ctx, node, resources) {
  const style = node.style || {};
  const w = node.transform.w;
  const h = node.transform.h;
  const img = resolveImage(node, resources);
  const mask = node.maskId ? resources.masks?.[node.maskId] : null;
  const maskCanvas = mask ? maskCanvasFor(resources, mask) : null;

  if (!maskCanvas || !img?.naturalWidth) {
    ctx.save();
    paintImageNode(ctx, node, img, w, h, style);
    ctx.restore();
  } else {
    // 蒙版前景：先把图片画进缓冲，再用蒙版做 destination-in，最后整块贴上画面，
    // 因此只有蒙版内的原图像素会盖住下层文字，蒙版外与字外区域完全不受影响。
    const bw = Math.max(1, Math.round(w));
    const bh = Math.max(1, Math.round(h));
    const buffer = document.createElement('canvas');
    buffer.width = bw;
    buffer.height = bh;
    const bctx = buffer.getContext('2d');
    paintImageNode(bctx, node, img, bw, bh, style, { applyAlpha: false, applyFilters: true });
    bctx.globalCompositeOperation = 'destination-in';
    paintMaskInto(bctx, node, maskCanvas, bw, bh, style, img.naturalWidth, img.naturalHeight);
    bctx.globalCompositeOperation = 'source-over';
    ctx.save();
    ctx.globalAlpha *= Number(style.opacity ?? 1);
    ctx.drawImage(buffer, 0, 0, w, h);
    ctx.restore();
  }

  if (style.borderWidth && style.borderWidth > 0) {
    ctx.save();
    ctx.strokeStyle = style.borderColor || '#ffffff';
    ctx.lineWidth = style.borderWidth;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
    ctx.stroke();
    ctx.restore();
  }
}

function drawShapeNode(ctx, node, state) {
  const style = node.style || {};
  const w = node.transform.w;
  const h = node.transform.h;
  const kind = style.kind || 'rect';
  const fill = resolveColor(style.fill, style.fillRef, state);
  const stroke = resolveColor(style.stroke, style.strokeRef, state);

  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);
  if (style.shadow) {
    ctx.shadowColor = style.shadow;
    ctx.shadowBlur = Number(style.shadowBlur) || 0;
    ctx.shadowOffsetY = Number(style.shadowY) || 0;
  }

  if (kind === 'postmark') {
    const r = Math.min(w, h) / 2;
    const cx = w / 2;
    const cy = h / 2;
    const lw = Number(style.strokeWidth) || 4;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(cx, cy, r - lw, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(cx, cy, r - lw / 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.setLineDash([lw * 2, lw * 1.6]);
    ctx.lineWidth = Math.max(1.5, lw * 0.5);
    ctx.beginPath();
    ctx.arc(cx, cy, r - lw * 2.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    const text = String(node.text || '');
    if (text) {
      const [top, bottom] = text.includes('·') ? text.split('·').map((s) => s.trim()) : [text, ''];
      ctx.fillStyle = resolveColor(style.textColor, null, state);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${Number(style.textSize) || 24}px ${FONT_MONO}`;
      if (top) ctx.fillText(top, cx, cy - (bottom ? r * 0.16 : 0));
      if (bottom) ctx.fillText(bottom, cx, cy + r * 0.2);
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Math.max(2, lw * 0.5);
      const waveY = cy + r * 0.52;
      for (let i = 0; i < 3; i += 1) {
        ctx.beginPath();
        ctx.moveTo(cx - r * 0.42, waveY + i * 6);
        ctx.quadraticCurveTo(cx - r * 0.2, waveY + i * 6 - 6, cx, waveY + i * 6);
        ctx.quadraticCurveTo(cx + r * 0.2, waveY + i * 6 + 6, cx + r * 0.42, waveY + i * 6);
        ctx.stroke();
      }
      ctx.restore();
    }
  } else if (kind === 'veil') {
    const ice = style.theme === 'iceVeil';
    ctx.shadowColor = 'transparent';
    const g = ctx.createLinearGradient(0, 0, 0, h);
    if (ice) {
      g.addColorStop(0, 'rgba(240, 248, 255, 0)');
      g.addColorStop(0.26, 'rgba(244, 250, 255, 0.78)');
      g.addColorStop(0.55, 'rgba(248, 252, 255, 0.94)');
      g.addColorStop(1, 'rgba(232, 247, 245, 0.98)');
    } else {
      g.addColorStop(0, 'rgba(8, 14, 24, 0)');
      g.addColorStop(0.32, 'rgba(8, 14, 24, 0.76)');
      g.addColorStop(0.70, 'rgba(8, 14, 24, 0.92)');
      g.addColorStop(1, 'rgba(8, 14, 24, 0.98)');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  } else if (kind === 'paper' || kind === 'mist') {
    // paper：纸条（浅色牛皮 / 深色炭纸均可，按填充亮度自适应纹理线色）；mist：浅色雾面哑光底板
    const isMist = kind === 'mist';
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || (isMist ? 18 : 4));
    ctx.fill();
    ctx.shadowColor = 'transparent';
    const [rr, gg, bb] = hexToRgb(fill);
    const isLight = rr * 0.299 + gg * 0.587 + bb * 0.114 > 150;
    ctx.save();
    if (isMist) {
      // 雾面质感：轻微高光 + 细噪点，不超出底板范围
      const sheen = ctx.createLinearGradient(0, 0, w, h);
      sheen.addColorStop(0, 'rgba(255,255,255,0.20)');
      sheen.addColorStop(0.55, 'rgba(255,255,255,0.02)');
      sheen.addColorStop(1, 'rgba(0,0,0,0.05)');
      ctx.fillStyle = sheen;
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, Number(style.radius) || 18);
      ctx.fill();
      ctx.globalAlpha *= 0.05;
      ctx.fillStyle = isLight ? '#334155' : '#ffffff';
      for (let y = 6; y < h; y += 9) {
        for (let x = (Math.round(y / 9) % 2) * 7 + 4; x < w; x += 14) {
          ctx.fillRect(x, y, 1.2, 1.2);
        }
      }
    } else {
      ctx.globalAlpha *= isLight ? 0.08 : 0.12;
      ctx.strokeStyle = isLight ? '#5b4a2f' : '#cfd8e6';
      ctx.lineWidth = 1;
      for (let y = 14; y < h; y += 14) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
    }
    ctx.restore();
    if (style.stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Number(style.strokeWidth) || 2;
      ctx.beginPath();
      ctx.roundRect(0.5, 0.5, w - 1, h - 1, Number(style.radius) || (isMist ? 18 : 4));
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    if (style.stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Number(style.strokeWidth) || 2;
      if (style.dashed) ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (node.text) {
      ctx.fillStyle = resolveColor(style.textColor, null, state);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${Number(style.textSize) || 24}px ${FONT_MONO}`;
      ctx.fillText(node.text, w / 2, h / 2);
    }
  }
  ctx.restore();
}

function drawNodeLocal(ctx, node, state, resources) {
  if (node.type === 'image') {
    drawImageNode(ctx, node, resources);
  } else if (node.type === 'shape') {
    drawShapeNode(ctx, node, state);
  } else if (node.type === 'text') {
    if (node.role === 'seal') drawSeal(ctx, node, state);
    else if (node.role === 'watermark') drawWatermark(ctx, node, state);
    else drawTextNode(ctx, node, state);
  }
}

export function renderLayerTree(ctx, W, H, layers, state, resources) {
  if (!Array.isArray(layers) || layers.length === 0) return;
  const tree = buildTree(layers);
  for (const node of layers) {
    if (!node || node.type === 'group' || node.visible === false) continue;
    const m = worldMatrixOf(tree, node.nodeId);
    ctx.save();
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    drawNodeLocal(ctx, node, state, resources);
    ctx.restore();
  }
}
