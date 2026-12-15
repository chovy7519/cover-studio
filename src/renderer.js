// Arknights: Endfield inspired Full-Bleed Indie Game Poster Compositor
import { AI_BADGE_CATALOG } from './presets.js';
import { renderLayerTree } from './layer-renderer.js';
import {
  applyPixelSorting,
  renderAsciiMatrix,
  renderFlowField,
  renderLidarPointCloud,
  renderTargetHud,
  renderTopographicContours,
} from './fx.js';

const FONT_DISPLAY = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';
const FONT_MONO = '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/**
 * Draw an image covering (x, y, w, h) with zoom & vertical focus control (0=top, 1=bottom).
 */
function drawCoverImage(ctx, img, x, y, w, h, zoom = 1.0, offsetY = 0.55) {
  if (!img || !img.naturalWidth) {
    ctx.fillStyle = '#111827';
    ctx.fillRect(x, y, w, h);
    return;
  }
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const baseScale = Math.max(w / iw, h / ih) * zoom;
  const dw = iw * baseScale;
  const dh = ih * baseScale;
  const dx = x + (w - dw) * 0.5;
  const dy = y + (h - dh) * offsetY;
  ctx.drawImage(img, dx, dy, dw, dh);
}

/**
 * Render multi-panel full-bleed base artwork (triptych / fullHero / heroSlices / diagonal).
 */
function renderBaseArtwork(ctx, W, H, state, imageMap) {
  const s0 = state.slots[0] || {};
  const s1 = state.slots[1] || {};
  const s2 = state.slots[2] || {};
  const img0 = imageMap[s0.imageId];
  const img1 = imageMap[s1.imageId];
  const img2 = imageMap[s2.imageId];

  ctx.fillStyle = '#0b111c';
  ctx.fillRect(0, 0, W, H);

  if (state.layout === 'fullHero') {
    ctx.save();
    drawCoverImage(ctx, img0, 0, 0, W, H, s0.zoom, s0.offsetY);
    ctx.restore();
    return [];
  }

  if (state.layout === 'triptych') {
    // 3 edge-to-edge full-bleed horizontal bands stacked vertically (3 × 480 = 1440!)
    const h1 = Math.round(H * 0.34);
    const h2 = Math.round(H * 0.33);
    const h3 = H - h1 - h2;
    const panels = [
      { img: img0, slot: s0, y: 0, h: h1 },
      { img: img1, slot: s1, y: h1, h: h2 },
      { img: img2, slot: s2, y: h1 + h2, h: h3 },
    ];
    for (const p of panels) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, p.y, W, p.h);
      ctx.clip();
      drawCoverImage(ctx, p.img, 0, p.y, W, p.h, p.slot.zoom, p.slot.offsetY);
      // Subtle top/bottom vignette inside each band so transitions feel cinematic
      const g = ctx.createLinearGradient(0, p.y, 0, p.y + p.h);
      g.addColorStop(0, 'rgba(9,14,24,0.22)');
      g.addColorStop(0.18, 'rgba(9,14,24,0)');
      g.addColorStop(0.82, 'rgba(9,14,24,0)');
      g.addColorStop(1, 'rgba(9,14,24,0.34)');
      ctx.fillStyle = g;
      ctx.fillRect(0, p.y, W, p.h);
      ctx.restore();
    }
    return [
      { y: h1, label: s1.label },
      { y: h1 + h2, label: s2.label },
    ];
  }

  if (state.layout === 'heroSlices') {
    // Giant 58% top hero + two crisp side-by-side / panoramic horizontal slices below
    const heroH = Math.round(H * 0.56);
    const sliceH = Math.round(H * 0.23);
    const gap = 4;

    // Top Hero
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, heroH);
    ctx.clip();
    drawCoverImage(ctx, img0, 0, 0, W, heroH, s0.zoom, s0.offsetY);
    ctx.restore();

    // Middle-bottom Dual Wide Slices
    const halfW = Math.round((W - gap) / 2);
    const sliceY = heroH + gap;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, sliceY, halfW, sliceH);
    ctx.clip();
    drawCoverImage(ctx, img1, 0, sliceY, halfW, sliceH, s1.zoom, s1.offsetY);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(halfW + gap, sliceY, W - halfW - gap, sliceH);
    ctx.clip();
    drawCoverImage(ctx, img2, halfW + gap, sliceY, W - halfW - gap, sliceH, s2.zoom, s2.offsetY);
    ctx.restore();

    // Bottom dark editorial atmospheric anchor zone (blended from 3rd/1st court)
    const botY = sliceY + sliceH + gap;
    const botH = H - botY;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, botY, W, botH);
    ctx.clip();
    drawCoverImage(ctx, img0, 0, botY, W, botH, 1.35, 0.85);
    ctx.fillStyle = 'rgba(10, 16, 28, 0.78)';
    ctx.fillRect(0, botY, W, botH);
    ctx.restore();

    return [
      { y: heroH, label: s1.label },
      { y: botY, label: s2.label },
    ];
  }

  // 'diagonal' — Energetic Arknights diagonal 3-world slash collage
  const slant = Math.round(H * 0.06);
  const yA = Math.round(H * 0.34);
  const yB = Math.round(H * 0.67);

  const polys = [
    { img: img0, slot: s0, pts: [[0, 0], [W, 0], [W, yA - slant], [0, yA + slant]], y: 0, h: yA + slant },
    { img: img1, slot: s1, pts: [[0, yA + slant], [W, yA - slant], [W, yB - slant], [0, yB + slant]], y: yA - slant, h: yB - yA + slant * 2 },
    { img: img2, slot: s2, pts: [[0, yB + slant], [W, yB - slant], [W, H], [0, H]], y: yB - slant, h: H - yB + slant },
  ];
  for (const p of polys) {
    ctx.save();
    ctx.beginPath();
    p.pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.closePath();
    ctx.clip();
    drawCoverImage(ctx, p.img, 0, p.y, W, p.h, p.slot.zoom, p.slot.offsetY);
    ctx.restore();
  }
  return [
    { diagonal: [0, yA + slant, W, yA - slant], label: s1.label },
    { diagonal: [0, yB + slant, W, yB - slant], label: s2.label },
  ];
}

/**
 * Draw crisp Endfield technical seams between stacked panels.
 */
function renderPanelSeams(ctx, W, seams, accentHex) {
  ctx.save();
  for (const s of seams) {
    if (s.diagonal) {
      const [x1, y1, x2, y2] = s.diagonal;
      ctx.strokeStyle = '#090e18';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = accentHex;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 + (x2 - x1) * 0.34, y1 + (y2 - y1) * 0.34);
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(8, 13, 22, 0.92)';
      ctx.fillRect(0, s.y - 2, W, 4);
      // Glowing accent segment on left & right edge
      ctx.fillStyle = accentHex;
      ctx.fillRect(0, s.y - 2, 118, 4);
      ctx.fillRect(W - 44, s.y - 2, 44, 4);

      // Tiny sharp Endfield technical tag sitting cleanly on the seam
      if (s.label) {
        ctx.font = `800 13px ${FONT_MONO}`;
        const tw = ctx.measureText(s.label).width;
        ctx.fillStyle = 'rgba(10, 16, 28, 0.88)';
        ctx.fillRect(34, s.y - 11, tw + 24, 22);
        ctx.fillStyle = accentHex;
        ctx.fillRect(34, s.y - 11, 5, 22);
        ctx.fillStyle = '#f8fafc';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.label, 48, s.y);
      }
    }
  }
  ctx.restore();
}

/**
 * Giant translucent Endfield background display typography watermark.
 */
function renderWatermark(ctx, W, H, text, accentHex, titleTheme) {
  if (!text) return;
  ctx.save();
  ctx.font = `900 ${Math.round(W * 0.185)}px "Arial Black", "Impact", ${FONT_DISPLAY}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';

  // Vertical giant edge word on right side (classic Endfield Ref 2 & Ref 8!)
  ctx.save();
  ctx.translate(W * 0.86, H * 0.42);
  ctx.rotate(Math.PI / 2);
  ctx.fillStyle = titleTheme === 'iceVeil' ? 'rgba(255,255,255,0.22)' : rgba(accentHex, 0.11);
  ctx.fillText(text.toUpperCase(), 0, 0);
  ctx.restore();

  // Horizontal ghost word behind the title anchor
  ctx.fillStyle = titleTheme === 'iceVeil' ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.065)';
  ctx.fillText(text.toUpperCase(), W * 0.5, H * 0.72);
  ctx.restore();
}

/**
 * Top Corner Hypergryph/Endfield-style Brand Lockup & Series Stamp.
 */
function renderTopChrome(ctx, W, H, state) {
  if (state.showTopChrome === false) return;
  const accent = state.accent;
  const topLeftTitle = state.topLeftTitle ?? '';
  const topLeftBadge = state.topLeftBadge ?? '';
  const topRightKicker = state.topRightKicker ?? '';
  const topRightTitle = state.topRightTitle ?? '';
  const leftEyebrow = [state.author, state.authorRole].filter(Boolean).join(' // ');

  ctx.save();

  // Top atmospheric soft shadow strip so top lockup is always crisp
  const topGrad = ctx.createLinearGradient(0, 0, 0, 170);
  topGrad.addColorStop(0, 'rgba(8, 14, 24, 0.68)');
  topGrad.addColorStop(1, 'rgba(8, 14, 24, 0)');
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, 170);

  // Left Lockup: Endfield-inspired geometric game/creator emblem
  const lx = 48;
  const ly = 56;
  if (leftEyebrow || topLeftTitle) {
    ctx.fillStyle = accent;
    ctx.fillRect(lx, ly, 6, 62);

    if (leftEyebrow) {
      ctx.font = `800 16px ${FONT_MONO}`;
      ctx.fillStyle = accent;
      ctx.textBaseline = 'top';
      ctx.fillText(leftEyebrow, lx + 18, ly + 2);
    }

    if (topLeftTitle) {
      ctx.font = `900 38px ${FONT_DISPLAY}`;
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'top';
      ctx.fillText(topLeftTitle, lx + 16, ly + 24);

      // Signature Endfield solid geometric square next to title
      if (topLeftBadge) {
        const tw = ctx.measureText(topLeftTitle).width;
        ctx.font = `900 11px ${FONT_MONO}`;
        const bw = Math.max(30, Math.ceil(ctx.measureText(topLeftBadge).width) + 14);
        const bx = lx + 24 + tw;
        const by = ly + 31;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(bx, by, bw, 30);
        ctx.fillStyle = '#0d1522';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(topLeftBadge, bx + bw / 2, by + 15.5);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
      }
    }
  }

  // Right Lockup: Series tag & vertical mini barcode
  if (topRightKicker || topRightTitle) {
    const rx = W - 48;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    if (topRightKicker) {
      ctx.font = `800 14px ${FONT_MONO}`;
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText(topRightKicker, rx, ly + 4);
    }
    if (topRightTitle) {
      ctx.font = `900 36px ${FONT_MONO}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(topRightTitle, rx, ly + 24);
    }

    // Diagonal hatch stripe under right stamp
    ctx.fillStyle = accent;
    ctx.fillRect(rx - 132, ly + 66, 86, 4);
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(rx - 42, ly + 66, 42, 4);
  }

  ctx.restore();
}

/**
 * Draw crisp white die-cut sticker outline around a transparent PNG avatar (Endfield Chibi Sticker look!).
 */
function drawDieCutSticker(ctx, img, x, y, w, h, outlinePx = 9) {
  if (!img || !img.naturalWidth) return;
  const pad = outlinePx + 6;
  const cw = Math.ceil(w + pad * 2);
  const ch = Math.ceil(h + pad * 2);

  // Build crisp white silhouette mask on offscreen canvas
  const sil = document.createElement('canvas');
  sil.width = cw;
  sil.height = ch;
  const sctx = sil.getContext('2d');
  sctx.drawImage(img, pad, pad, w, h);
  sctx.globalCompositeOperation = 'source-in';
  sctx.fillStyle = '#ffffff';
  sctx.fillRect(0, 0, cw, ch);

  const out = document.createElement('canvas');
  out.width = cw;
  out.height = ch;
  const octx = out.getContext('2d');

  // 16-angle circular dilation for razor-sharp die-cut vinyl sticker rim
  const angles = 16;
  for (let i = 0; i < angles; i++) {
    const a = (i / angles) * Math.PI * 2;
    octx.drawImage(sil, Math.cos(a) * outlinePx, Math.sin(a) * outlinePx);
  }
  octx.drawImage(img, pad, pad, w, h);

  ctx.save();
  ctx.shadowColor = 'rgba(8, 14, 24, 0.48)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  ctx.drawImage(out, x - pad, y - pad);
  ctx.restore();
}

/**
 * Render Endfield Title Block + Atmospheric Veil + Optional AI Micro-Badges + Bottom-Left Chibi Avatar.
 */
function renderTypographyAndAvatar(ctx, W, H, state, avatarImg, logoMap) {
  const accent = state.accent;
  const isIce = state.titleTheme === 'iceVeil';
  const hasCommentBar = state.avatar.style === 'commentBar';
  const barH = hasCommentBar ? 156 : 0;
  const activeBadgeIds = state.showAiBadges
    ? Array.isArray(state.aiBadges)
      ? state.aiBadges
      : ['openai', 'glm', 'deepseek', 'seed', 'kimi']
    : [];
  const hasBadges = activeBadgeIds.length > 0;
  const isHeroBadges = hasBadges && activeBadgeIds.length <= 3;

  // Title anchor Y depending on layout, titlePos & active AI badge strip
  const bottomLift = hasBadges ? (isHeroBadges ? 296 : 284) : 255;
  const titleBaseY =
    state.titlePos === 'middle'
      ? Math.round(H * 0.56)
      : state.titlePos === 'top'
      ? Math.round(H * 0.29)
      : Math.round(H - barH - bottomLift);

  ctx.save();

  // 1. Atmospheric Backdrop Veil behind the Hero Title (Ice Veil like Ref 1/9 vs Dark Obsidian Scrim like Ref 2/8)
  if (isIce) {
    const veilY0 = titleBaseY - 190;
    const veilH = H - veilY0;
    const g = ctx.createLinearGradient(0, veilY0, 0, H);
    g.addColorStop(0, 'rgba(240, 248, 255, 0)');
    g.addColorStop(0.26, 'rgba(244, 250, 255, 0.78)');
    g.addColorStop(0.55, 'rgba(248, 252, 255, 0.94)');
    g.addColorStop(1, 'rgba(232, 247, 245, 0.98)');
    ctx.fillStyle = g;
    ctx.fillRect(0, veilY0, W, veilH);

    // Subtle Endfield cyan/accent diagonal prism beam behind title (Ref 1 signature!)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(W * 0.44, titleBaseY - 140);
    ctx.lineTo(W * 0.78, titleBaseY - 210);
    ctx.lineTo(W * 0.78, titleBaseY + 190);
    ctx.lineTo(W * 0.24, titleBaseY + 140);
    ctx.closePath();
    const beam = ctx.createLinearGradient(W * 0.3, titleBaseY - 160, W * 0.78, titleBaseY + 160);
    beam.addColorStop(0, rgba(accent, 0.02));
    beam.addColorStop(0.5, rgba(accent, 0.26));
    beam.addColorStop(1, rgba(accent, 0.06));
    ctx.fillStyle = beam;
    ctx.fill();
    ctx.restore();

    // Subtle halftone dots inside lower ice veil
    ctx.fillStyle = rgba(accent, 0.22);
    for (let y = titleBaseY + 115; y < H - barH - 12; y += 16) {
      for (let x = 36; x < W - 36; x += 16) {
        const r = Math.max(0.8, ((y - (titleBaseY + 115)) / 120) * 2.5);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    // Rich dark obsidian veil so bright typography & neon accents POP off any court!
    const veilY0 = state.titlePos === 'middle' ? titleBaseY - 170 : titleBaseY - 230;
    const veilY1 = state.titlePos === 'middle' ? titleBaseY + 235 : H;
    const g = ctx.createLinearGradient(0, veilY0, 0, veilY1);
    if (state.titlePos === 'middle') {
      g.addColorStop(0, 'rgba(8, 14, 24, 0)');
      g.addColorStop(0.28, 'rgba(8, 14, 24, 0.80)');
      g.addColorStop(0.72, 'rgba(8, 14, 24, 0.84)');
      g.addColorStop(1, 'rgba(8, 14, 24, 0)');
    } else {
      g.addColorStop(0, 'rgba(8, 14, 24, 0)');
      g.addColorStop(0.32, 'rgba(8, 14, 24, 0.76)');
      g.addColorStop(0.70, 'rgba(8, 14, 24, 0.92)');
      g.addColorStop(1, 'rgba(8, 14, 24, 0.98)');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, veilY0, W, veilY1 - veilY0);
  }

  // 2. Align Title Left Margin (shifted neatly right if bottom-left sticker avatar occupies lower-left!)
  const hasLeftSticker =
    (state.avatar.style === 'sticker' || state.avatar.style === 'hudCircle') && state.titlePos === 'bottom';
  const tx = hasLeftSticker ? 344 : 64;
  const maxTitleW = W - tx - 56;

  // Kicker Tag
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `800 22px ${FONT_MONO}`;
  const kw = ctx.measureText(state.kicker).width;
  ctx.fillStyle = isIce ? '#111827' : accent;
  ctx.fillRect(tx, titleBaseY - 78, kw + 26, 34);
  ctx.fillStyle = isIce ? accent : '#0c1320';
  ctx.fillText(state.kicker, tx + 13, titleBaseY - 60);

  // Main Display Title Line 1 + Line 2 (Auto-fit font size so it NEVER overflows!)
  const fitSize = (text, ideal) => {
    let sz = ideal;
    ctx.font = `900 ${sz}px ${FONT_DISPLAY}`;
    while (ctx.measureText(text).width > maxTitleW && sz > 44) {
      sz -= 4;
      ctx.font = `900 ${sz}px ${FONT_DISPLAY}`;
    }
    return sz;
  };

  const sz1 = fitSize(state.titleLine1, hasLeftSticker ? 72 : 84);
  const sz2 = fitSize(state.titleLine2, hasLeftSticker ? 104 : 124);

  // Line 1
  ctx.font = `900 ${sz1}px ${FONT_DISPLAY}`;
  ctx.textBaseline = 'top';
  if (!isIce) {
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
  }
  ctx.fillStyle = isIce ? '#1c2638' : '#ffffff';
  ctx.fillText(state.titleLine1, tx, titleBaseY - 26);

  // Vertical Red/Accent Editorial Seal Stamp next to Line 1 (just like Ref 1 第十期!)
  if (state.sealText) {
    const l1w = ctx.measureText(state.titleLine1).width;
    const sx = tx + l1w + 18;
    const sy = titleBaseY - 18;
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = isIce ? '#dc2626' : accent;
    ctx.fillRect(sx, sy, 34, 62);
    ctx.fillStyle = isIce ? '#ffffff' : '#0b1220';
    ctx.font = `900 18px ${FONT_DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chars = [...state.sealText].slice(0, 3);
    chars.forEach((ch, idx) => {
      ctx.fillText(ch, sx + 17, sy + 14 + idx * (chars.length === 2 ? 28 : 19));
    });
    ctx.restore();
  }

  // Line 2 (HERO IMPACT LINE)
  const y2 = titleBaseY + sz1 - 14;
  ctx.font = `900 ${sz2}px ${FONT_DISPLAY}`;
  // Subtle geometric accent bar behind Line 2
  const l2w = ctx.measureText(state.titleLine2).width;
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = isIce ? rgba(accent, 0.72) : rgba(accent, 0.22);
  ctx.fillRect(tx - 6, y2 + sz2 * 0.68, Math.min(maxTitleW + 12, l2w + 20), sz2 * 0.28);
  ctx.restore();

  ctx.fillStyle = isIce ? '#0f172a' : accent;
  ctx.fillText(state.titleLine2, tx, y2);

  // Crisp Subtitle Line
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  const subY = y2 + sz2 + 18;
  ctx.font = `700 24px ${FONT_DISPLAY}`;
  ctx.fillStyle = isIce ? '#334155' : 'rgba(241, 245, 249, 0.90)';
  ctx.fillText(state.subtitle, tx, subY);

  // Configurable AI Logo Badge Strip (Hero co-brand style for 1-3 logos, compact strip for 4+)
  if (hasBadges) {
    const catalogById = Object.fromEntries(AI_BADGE_CATALOG.map((item) => [item.id, item]));
    const items = activeBadgeIds.map((id) => catalogById[id]).filter(Boolean);
    const pillH = isHeroBadges ? 46 : 36;
    const radius = isHeroBadges ? 11 : 8;
    const iconBox = isHeroBadges ? 30 : 22;
    const padL = isHeroBadges ? 11 : 8;
    const padR = isHeroBadges ? 18 : 14;
    const gapText = isHeroBadges ? 10 : 7;
    const by = subY + (isHeroBadges ? 40 : 38);
    let bx = tx;

    ctx.save();
    ctx.font = isHeroBadges ? `800 20px ${FONT_MONO}` : `800 15px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';

    items.forEach((item, idx) => {
      const tw = ctx.measureText(item.label).width;
      const chipW = Math.ceil(padL + iconBox + gapText + tw + padR);

      // Pill container
      ctx.save();
      ctx.shadowColor = isIce ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.44)';
      ctx.shadowBlur = isHeroBadges ? 14 : 8;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
      ctx.beginPath();
      ctx.roundRect(bx, by, chipW, pillH, radius);
      ctx.fill();
      ctx.restore();

      if (isIce) {
        ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(bx, by, chipW, pillH, radius);
        ctx.stroke();
      }

      // Logo icon (with crisp dark rounded tile when darkTile is enabled, e.g. neon-green TRAE mark)
      const ix = bx + padL;
      const iy = by + Math.round((pillH - iconBox) / 2);
      const lImg = logoMap[item.id];
      if (item.darkTile) {
        ctx.fillStyle = '#0b1117';
        ctx.beginPath();
        ctx.roundRect(ix, iy, iconBox, iconBox, isHeroBadges ? 7 : 5);
        ctx.fill();
        if (lImg && lImg.naturalWidth) {
          const innerPad = isHeroBadges ? 4 : 3;
          const sz = iconBox - innerPad * 2;
          ctx.drawImage(lImg, ix + innerPad, iy + innerPad, sz, sz);
        }
      } else if (lImg && lImg.naturalWidth) {
        ctx.drawImage(lImg, ix, iy, iconBox, iconBox);
      }

      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'left';
      ctx.fillText(item.label, ix + iconBox + gapText, by + pillH / 2 + 0.5);

      bx += chipW;
      // Add crisp Endfield accent "×" connector when showcasing 2 co-branded hero logos (e.g. Gemini × TRAE)
      if (items.length === 2 && idx === 0) {
        ctx.save();
        ctx.font = `900 22px ${FONT_MONO}`;
        ctx.fillStyle = isIce ? '#0f172a' : accent;
        ctx.textAlign = 'center';
        ctx.fillText('×', bx + 16, by + pillH / 2 + 0.5);
        ctx.restore();
        bx += 32;
      } else {
        bx += isHeroBadges ? 14 : 10;
      }
    });
    ctx.restore();
  }

  // 3. Cartoon Avatar Rendering (Bottom-Left Sticker / HUD Circle / Endfield Comment Bar)
  if (state.avatar.style === 'commentBar') {
    // Endfield "武陵旅社" crisp bottom developer commentary strip (Ref 1 & Ref 3!)
    const cy = H - barH;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, cy, W, barH);
    ctx.fillStyle = accent;
    ctx.fillRect(0, cy, W, 6);

    // Subtle paper frame inside strip
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(28, cy + 20, W - 56, barH - 38);

    // Chibi sticker overlapping left side of comment bar
    if (avatarImg && avatarImg.naturalWidth) {
      const aw = 166 * state.avatar.scale;
      const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
      drawDieCutSticker(
        ctx,
        avatarImg,
        46 + state.avatar.offsetX,
        cy + barH - ah + 28 + state.avatar.offsetY,
        aw,
        ah,
        7
      );
    }

    // Creator seal + commentary text
    const cx = 236;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(cx, cy + 36, 94, 26);
    ctx.fillStyle = accent;
    ctx.font = `900 15px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(`${state.author} DEV`, cx + 10, cy + 49);

    ctx.fillStyle = '#64748b';
    ctx.font = `700 15px ${FONT_MONO}`;
    const studioTag = `${(state.watermark || state.topLeftTitle || 'INDIE').toUpperCase()} INDEPENDENT STUDIO // ${state.topRightTitle || 'LOG_01'}`;
    ctx.fillText(studioTag, cx + 110, cy + 49);

    ctx.fillStyle = '#0f172a';
    ctx.font = `700 24px ${FONT_DISPLAY}`;
    ctx.fillText(state.commentText, cx, cy + 98);
  } else if (state.avatar.style === 'sticker' && avatarImg && avatarImg.naturalWidth) {
    // Endfield Ref 2 crisp white die-cut sticker popping out cleanly at bottom-left!
    const aw = 315 * state.avatar.scale;
    const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
    const ax = 12 + state.avatar.offsetX;
    const ay = H - ah * 0.84 + state.avatar.offsetY;
    drawDieCutSticker(ctx, avatarImg, ax, ay, aw, ah, 10);

    // 3 playful comic accent rays popping off avatar's top-right (Endfield Ref 2 yellow ticks!)
    if (state.avatar.showTicks) {
      const rx = ax + aw * 0.86;
      const ry = ay + ah * 0.22;
      ctx.save();
      ctx.fillStyle = accent;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      const ticks = [
        [0, 0, 34, 12, -0.58],
        [14, 30, 40, 12, -0.14],
        [6, 60, 30, 11, 0.34],
      ];
      for (const [ox, oy, rw, rh, rot] of ticks) {
        ctx.save();
        ctx.translate(rx + ox, ry + oy);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.roundRect(0, 0, rw, rh, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }

    // Crisp micro name badge at avatar's bottom-left chest
    const bx = ax + 24;
    const by = H - 56;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(bx, by, 174, 34, 8);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.font = `900 16px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    ctx.fillText([state.author, state.authorRole].filter(Boolean).join(' · '), bx + 16, by + 17);
  } else if (state.avatar.style === 'hudCircle' && avatarImg && avatarImg.naturalWidth) {
    // Tactical Radar Circular HUD Badge
    const r = Math.round(108 * state.avatar.scale);
    const cx = 152 + state.avatar.offsetX;
    const cy = H - 152 + state.avatar.offsetY;

    // Outer dashed tactical ring
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([12, 8]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Circle fill + clipped avatar
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const aw = r * 2.02;
    const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
    ctx.drawImage(avatarImg, cx - aw / 2, cy - r * 0.88, aw, ah);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

/**
 * Master poster render entry point.
 * options.mode: 'layers' 走图层树（阶段 02 编辑器），'legacy' 走旧版整版渲染（对照基准）。
 */
export function renderPoster(canvas, state, resources, options = {}) {
  const W = state.width;
  const H = state.height;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);

  const mode = options.mode || state.renderMode || (state.layers?.length ? 'layers' : 'legacy');
  if (mode === 'layers') {
    renderLayeredPoster(ctx, W, H, state, resources);
    return;
  }

  // 1. Full-bleed multi-panel game artwork
  const seams = renderBaseArtwork(ctx, W, H, state, resources.images);

  // 2. Pixel Sorting (operates directly on the freshly composited game artwork pixels!)
  applyPixelSorting(ctx, W, H, state.fx.pixelSort, state.accent, state.seed);

  // 3. Panel Technical Seams (sharp over sorted artwork)
  renderPanelSeams(ctx, W, seams, state.accent);

  // 4. Giant Translucent Endfield Background Typography Watermark
  renderWatermark(ctx, W, H, state.watermark, state.accent, state.titleTheme);

  // 5. Topographic Contour Lines
  renderTopographicContours(ctx, W, H, state.fx.topo, state.accent, state.seed);

  // 6. LiDAR / Edge-Guided Point Cloud
  renderLidarPointCloud(ctx, W, H, state.fx.lidar, state.accent, state.seed);

  // 7. Curl-Noise Flow Field Streamlines
  renderFlowField(ctx, W, H, state.fx.flow, state.accent, state.seed);

  // 8. ASCII / Character Raster Grid
  const scanTag = state.scanTag !== undefined ? state.scanTag : `${(state.watermark || '').toUpperCase()}_SCAN`;
  renderAsciiMatrix(ctx, W, H, state.fx.ascii, state.accent, state.seed, scanTag);

  // 9. CV Target Detection HUD + Rulers + Barcodes
  renderTargetHud(ctx, W, H, state.fx.hud, state.accent, state.layout, state.seed);

  // 10. Top Corner Creator/Game Brand Lockup
  renderTopChrome(ctx, W, H, state);

  // 11. Hero Title + Atmospheric Veil + Bottom-Left Chibi Avatar
  renderTypographyAndAvatar(ctx, W, H, state, resources.avatar, resources.logos);

  // 12. Optional Safe-Zone Preview Overlay (never included in exported PNG!)
  if (state.showSafeZone) drawSafeZoneOverlay(ctx, W, H);
}

function drawSafeZoneOverlay(ctx, W, H) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 59, 48, 0.75)';
  ctx.lineWidth = 2;
  ctx.setLineDash([10, 8]);
  ctx.strokeRect(48, 48, W - 96, H - 96);
  ctx.fillStyle = 'rgba(255, 59, 48, 0.85)';
  ctx.font = `700 14px ${FONT_MONO}`;
  ctx.fillText('SAFE_ZONE // 48PX MARGIN', 60, 72);
  ctx.restore();
}

function renderLayerBackground(ctx, W, H, state, resources) {
  const seams = renderBaseArtwork(ctx, W, H, state, resources.images);
  applyPixelSorting(ctx, W, H, state.fx.pixelSort, state.accent, state.seed);
  renderPanelSeams(ctx, W, seams, state.accent);
  renderTopographicContours(ctx, W, H, state.fx.topo, state.accent, state.seed);
  renderLidarPointCloud(ctx, W, H, state.fx.lidar, state.accent, state.seed);
  renderFlowField(ctx, W, H, state.fx.flow, state.accent, state.seed);
  const scanTag = state.scanTag !== undefined ? state.scanTag : `${(state.watermark || '').toUpperCase()}_SCAN`;
  renderAsciiMatrix(ctx, W, H, state.fx.ascii, state.accent, state.seed, scanTag);
  renderTargetHud(ctx, W, H, state.fx.hud, state.accent, state.layout, state.seed);
}

function renderLayeredPoster(ctx, W, H, state, resources) {
  // 阶段 04 自动设计候选稿自带完整背景图层（图像 / 底色 / 蒙版），不再叠加旧版三槽背景与程序化特效
  const ownBackground = state.design?.stage === '04';
  if (!ownBackground) renderLayerBackground(ctx, W, H, state, resources);
  renderLayerTree(ctx, W, H, state.layers, state, resources);
  renderLayerOverlays(ctx, W, H, state, resources);
  if (state.showSafeZone) drawSafeZoneOverlay(ctx, W, H);
}

/** 图层模式下的 AI 徽章条与小人（沿用旧版视觉，位置按旧锚点计算）。 */
function renderLayerOverlays(ctx, W, H, state, resources) {
  const accent = state.accent;
  const isIce = state.titleTheme === 'iceVeil';
  const barH = state.avatar?.style === 'commentBar' ? 156 : 0;
  const activeBadgeIds = state.showAiBadges
    ? Array.isArray(state.aiBadges)
      ? state.aiBadges
      : ['openai', 'glm', 'deepseek', 'seed', 'kimi']
    : [];
  const hasBadges = activeBadgeIds.length > 0;
  const isHeroBadges = hasBadges && activeBadgeIds.length <= 3;
  const bottomLift = hasBadges ? (isHeroBadges ? 296 : 284) : 255;
  const titleBaseY =
    state.titlePos === 'middle'
      ? Math.round(H * 0.56)
      : state.titlePos === 'top'
      ? Math.round(H * 0.29)
      : Math.round(H - barH - bottomLift);
  const hasLeftSticker =
    (state.avatar?.style === 'sticker' || state.avatar?.style === 'hudCircle') && state.titlePos === 'bottom';

  if (hasBadges) {
    const catalogById = Object.fromEntries(AI_BADGE_CATALOG.map((item) => [item.id, item]));
    const items = activeBadgeIds.map((id) => catalogById[id]).filter(Boolean);
    const pillH = isHeroBadges ? 46 : 36;
    const radius = isHeroBadges ? 11 : 8;
    const iconBox = isHeroBadges ? 30 : 22;
    const padL = isHeroBadges ? 11 : 8;
    const padR = isHeroBadges ? 18 : 14;
    const gapText = isHeroBadges ? 10 : 7;
    const by = titleBaseY + 246;
    let bx = hasLeftSticker ? 344 : 64;
    ctx.save();
    ctx.font = isHeroBadges ? `800 20px ${FONT_MONO}` : `800 15px ${FONT_MONO}`;
    ctx.textBaseline = 'middle';
    items.forEach((item, idx) => {
      const tw = ctx.measureText(item.label).width;
      const chipW = Math.ceil(padL + iconBox + gapText + tw + padR);
      ctx.save();
      ctx.shadowColor = isIce ? 'rgba(15, 23, 42, 0.16)' : 'rgba(0, 0, 0, 0.44)';
      ctx.shadowBlur = isHeroBadges ? 14 : 8;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.97)';
      ctx.beginPath();
      ctx.roundRect(bx, by, chipW, pillH, radius);
      ctx.fill();
      ctx.restore();
      const ix = bx + padL;
      const iy = by + Math.round((pillH - iconBox) / 2);
      const lImg = resources.logos?.[item.id];
      if (item.darkTile) {
        ctx.fillStyle = '#0b1117';
        ctx.beginPath();
        ctx.roundRect(ix, iy, iconBox, iconBox, isHeroBadges ? 7 : 5);
        ctx.fill();
        if (lImg?.naturalWidth) {
          const innerPad = isHeroBadges ? 4 : 3;
          const sz = iconBox - innerPad * 2;
          ctx.drawImage(lImg, ix + innerPad, iy + innerPad, sz, sz);
        }
      } else if (lImg?.naturalWidth) {
        ctx.drawImage(lImg, ix, iy, iconBox, iconBox);
      }
      ctx.fillStyle = '#0f172a';
      ctx.textAlign = 'left';
      ctx.fillText(item.label, ix + iconBox + gapText, by + pillH / 2 + 0.5);
      bx += chipW;
      if (items.length === 2 && idx === 0) {
        ctx.save();
        ctx.font = `900 22px ${FONT_MONO}`;
        ctx.fillStyle = isIce ? '#0f172a' : accent;
        ctx.textAlign = 'center';
        ctx.fillText('×', bx + 16, by + pillH / 2 + 0.5);
        ctx.restore();
        bx += 32;
      } else {
        bx += isHeroBadges ? 14 : 10;
      }
    });
    ctx.restore();
  }

  const avatar = state.avatar || {};
  const avatarImg = resources.avatar;
  if (avatar.style === 'commentBar') {
    const cy = H - barH;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, cy, W, barH);
    ctx.fillStyle = accent;
    ctx.fillRect(0, cy, W, 6);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(28, cy + 20, W - 56, barH - 38);
    if (avatarImg?.naturalWidth) {
      const aw = 166 * avatar.scale;
      const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
      drawDieCutSticker(ctx, avatarImg, 46 + avatar.offsetX, cy + barH - ah + 28 + avatar.offsetY, aw, ah, 7);
    }
    const cx = 236;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(cx, cy + 36, 94, 26);
    ctx.fillStyle = accent;
    ctx.font = `900 15px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${state.author} DEV`, cx + 10, cy + 49);
    ctx.fillStyle = '#64748b';
    ctx.font = `700 15px ${FONT_MONO}`;
    const studioTag = `${(state.watermark || state.topLeftTitle || 'INDIE').toUpperCase()} INDEPENDENT STUDIO // ${state.topRightTitle || 'LOG_01'}`;
    ctx.fillText(studioTag, cx + 110, cy + 49);
    ctx.fillStyle = '#0f172a';
    ctx.font = `700 24px ${FONT_DISPLAY}`;
    ctx.fillText(state.commentText, cx, cy + 98);
  } else if (avatar.style === 'sticker' && avatarImg?.naturalWidth) {
    const aw = 315 * avatar.scale;
    const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
    const ax = 12 + avatar.offsetX;
    const ay = H - ah * 0.84 + avatar.offsetY;
    drawDieCutSticker(ctx, avatarImg, ax, ay, aw, ah, 10);
    if (avatar.showTicks) {
      const rx = ax + aw * 0.86;
      const ry = ay + ah * 0.22;
      ctx.save();
      ctx.fillStyle = accent;
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      const ticks = [
        [0, 0, 34, 12, -0.58],
        [14, 30, 40, 12, -0.14],
        [6, 60, 30, 11, 0.34],
      ];
      for (const [ox, oy, rw, rh, rot] of ticks) {
        ctx.save();
        ctx.translate(rx + ox, ry + oy);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.roundRect(0, 0, rw, rh, 6);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
    }
    const bx = ax + 24;
    const by = H - 56;
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.roundRect(bx, by, 174, 34, 8);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.font = `900 16px ${FONT_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText([state.author, state.authorRole].filter(Boolean).join(' · '), bx + 16, by + 17);
  } else if (avatar.style === 'hudCircle' && avatarImg?.naturalWidth) {
    const r = Math.round(108 * avatar.scale);
    const cx = 152 + avatar.offsetX;
    const cy = H - 152 + avatar.offsetY;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([12, 8]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const aw = r * 2.02;
    const ah = aw * (avatarImg.naturalHeight / avatarImg.naturalWidth);
    ctx.drawImage(avatarImg, cx - aw / 2, cy - r * 0.88, aw, ah);
    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.restore();
  }
}
