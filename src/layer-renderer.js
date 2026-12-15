// 阶段 02：图层树渲染（与旧版整版渲染并行，供对照）
import { buildTree, worldMatrixOf } from '../shared/layers.mjs';
import { assetRuntimeKey } from '../shared/engine-format.mjs';

const FONT_DISPLAY = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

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

/** 文字节点的固有尺寸（按样式测量；图层包围盒通过缩放映射到该固有尺寸）。 */
export function measureTextIntrinsic(ctx, node) {
  const style = node.style || {};
  const size = Number(style.size) || 48;
  const weight = Number(style.weight) || 800;
  const family = style.font === 'mono' ? FONT_MONO : FONT_DISPLAY;
  const lines = String(node.text ?? '').split('\n');
  ctx.save();
  ctx.font = `${weight} ${size}px ${family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${Number(style.letterSpacing) || 0}px`;
  else ctx.letterSpacing = '0px';
  const widths = lines.map((line) => ctx.measureText(line || ' ').width);
  ctx.restore();
  const spacing = Number(style.letterSpacing) || 0;
  const width = Math.max(1, ...widths.map((w, i) => w + Math.max(0, lines[i].length - 1) * spacing));
  const lineHeight = Number(style.lineHeight) || 1.15;
  const height = Math.max(1, size * lineHeight * lines.length);
  return { width, height, lines, size, weight, family, lineHeight };
}

function drawTextBox(ctx, node, state, metrics) {
  const style = node.style || {};
  const color = resolveColor(style.color, style.colorRef, state);
  const w = node.transform.w;
  const h = node.transform.h;

  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);

  // 底框（色块 / 纸条标签）
  if (style.bg || style.bgRef) {
    const bg = resolveColor(style.bg, style.bgRef, state);
    const padX = Number(style.bgPadX) || 0;
    const padY = Number(style.bgPadY) || 0;
    ctx.save();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(-padX, -padY, w + padX * 2, h + padY * 2, Number(style.bgRadius) || 0);
    ctx.fill();
    ctx.restore();
  }
  if (style.bgStripe) {
    ctx.save();
    ctx.fillStyle = rgba(state.accent, 0.24);
    ctx.fillRect(w * 0.04, h * 0.76, w * 0.92, h * 0.28);
    ctx.restore();
  }

  if (style.shadow && (style.shadowBlur || style.shadowY)) {
    ctx.shadowColor = style.shadow;
    ctx.shadowBlur = Number(style.shadowBlur) || 0;
    ctx.shadowOffsetY = Number(style.shadowY) || 0;
  }

  // 外层矩阵已包含节点旋转；这里把文字固有尺寸映射到图层包围盒
  const sx = w / metrics.width;
  const sy = h / metrics.height;
  ctx.translate(w / 2, h / 2);
  ctx.scale(sx, sy);
  ctx.translate(-metrics.width / 2, -metrics.height / 2);

  ctx.font = `${metrics.weight} ${metrics.size}px ${metrics.family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${Number(style.letterSpacing) || 0}px`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'top';
  const align = style.align || 'left';
  ctx.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
  const ax = align === 'center' ? metrics.width / 2 : align === 'right' ? metrics.width : 0;
  const midOffset =
    style.valign === 'middle' ? Math.max(0, (metrics.size * metrics.lineHeight - metrics.size) / 2) : 0;
  metrics.lines.forEach((line, idx) => {
    ctx.fillText(line, ax, midOffset + idx * metrics.size * metrics.lineHeight);
  });
  ctx.restore();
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

function drawImageNode(ctx, node, resources) {
  const style = node.style || {};
  const w = node.transform.w;
  const h = node.transform.h;
  const img = resolveImage(node, resources);
  ctx.save();
  ctx.globalAlpha *= Number(style.opacity ?? 1);
  const filters = [];
  if (Number(style.brightness) !== 1 && style.brightness !== undefined) filters.push(`brightness(${style.brightness})`);
  if (Number(style.contrast) !== 1 && style.contrast !== undefined) filters.push(`contrast(${style.contrast})`);
  if (Number(style.saturation) !== 1 && style.saturation !== undefined) filters.push(`saturate(${style.saturation})`);
  if (filters.length) ctx.filter = filters.join(' ');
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
  if (style.borderWidth && style.borderWidth > 0) {
    ctx.save();
    ctx.strokeStyle = style.borderColor || '#ffffff';
    ctx.lineWidth = style.borderWidth;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || 0);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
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
  } else if (kind === 'paper') {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, Number(style.radius) || 4);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.save();
    ctx.globalAlpha *= 0.08;
    ctx.strokeStyle = '#5b4a2f';
    ctx.lineWidth = 1;
    for (let y = 14; y < h; y += 14) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
    if (style.stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = Number(style.strokeWidth) || 2;
      ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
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
    else drawTextBox(ctx, node, state, measureTextIntrinsic(ctx, node));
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
