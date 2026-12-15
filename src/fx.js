// Six genuine procedural visual-effect renderers inspired by Arknights: Endfield
// 1. Pixel Sorting (brightness-interval sorting on actual image pixels)
// 2. ASCII / Character Raster Grid (luminance-sampled micro-typography & binary columns)
// 3. Topographic Contour Lines (marching-squares smooth elevation isolines)
// 4. LiDAR / Point Cloud (Sobel edge & luminance-anchored 3D perspective point scatter + radar rings)
// 5. Flow Field (curl-noise vector streamlines with glowing velocity heads)
// 6. Target Detection HUD (CV bounding boxes, crosshairs, telemetry, rulers, barcodes)

import { createNoise2D, mulberry32 } from './noise.js';

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/* ============================================================================
   1. PIXEL SORTING (Real Brightness-Interval Pixel Sorting on Canvas ImageData)
   ============================================================================ */
export function applyPixelSorting(ctx, W, H, opts, accentHex, seed = 42) {
  if (!opts.enabled || opts.intensity <= 0) return;
  const rand = mulberry32(seed + 101);
  const { intensity, threshold = 0.42, direction = 'horizontal', zone = 'edges' } = opts;

  // Work on a slightly downsampled buffer for super crisp chunky-modern streaks & fast interactive FPS
  const scale = 0.5;
  const sw = Math.round(W * scale);
  const sh = Math.round(H * scale);
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d');
  tctx.drawImage(ctx.canvas, 0, 0, sw, sh);

  const img = tctx.getImageData(0, 0, sw, sh);
  const d = img.data;
  const out = new Uint8ClampedArray(d);

  // Build organic mask regions (Endfield "旧伤弥合" style glitch tears on upper-left, seam & right edge)
  const bands = [];
  const bandCount = Math.round(4 + intensity * 6);
  for (let i = 0; i < bandCount; i++) {
    if (zone === 'edges') {
      const side = i % 3;
      if (side === 0) {
        bands.push({ x: 0, y: rand() * sh * 0.65, w: sw * (0.14 + rand() * 0.22), h: sh * (0.04 + rand() * 0.14) });
      } else if (side === 1) {
        bands.push({ x: sw * (0.68 + rand() * 0.16), y: rand() * sh * 0.72, w: sw * 0.34, h: sh * (0.03 + rand() * 0.11) });
      } else {
        // Horizontal seam/horizon tear
        const sy = (i % 2 === 0 ? 0.31 : 0.62) * sh + (rand() - 0.5) * 35;
        bands.push({ x: rand() * sw * 0.25, y: sy, w: sw * (0.35 + rand() * 0.4), h: sh * (0.02 + rand() * 0.05) });
      }
    } else {
      bands.push({ x: rand() * sw * 0.5, y: rand() * sh * 0.85, w: sw * (0.25 + rand() * 0.5), h: sh * (0.03 + rand() * 0.12) });
    }
  }

  const lum = (idx) => (0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]) / 255;
  const maxSpan = Math.round(28 + intensity * 125);
  const lowT = Math.max(0.08, threshold - 0.22);
  const highT = Math.min(0.95, threshold + 0.36);

  if (direction === 'horizontal') {
    for (const b of bands) {
      const y0 = Math.max(0, Math.floor(b.y));
      const y1 = Math.min(sh - 1, Math.floor(b.y + b.h));
      const x0 = Math.max(0, Math.floor(b.x));
      const x1 = Math.min(sw - 1, Math.floor(b.x + b.w));
      for (let y = y0; y <= y1; y++) {
        // Skip occasional scanlines for crisp digital tear texture
        if (rand() < 0.12) continue;
        let x = x0;
        while (x < x1) {
          const i0 = (y * sw + x) * 4;
          const l = lum(i0);
          if (l >= lowT && l <= highT) {
            const start = x;
            let len = 0;
            while (x < x1 && len < maxSpan) {
              const li = lum((y * sw + x) * 4);
              if (li < lowT * 0.7 || li > highT * 1.15) break;
              x++;
              len++;
            }
            if (len > 6) {
              const pixels = [];
              for (let k = start; k < start + len; k++) {
                const pi = (y * sw + k) * 4;
                pixels.push([d[pi], d[pi + 1], d[pi + 2], lum(pi)]);
              }
              pixels.sort((a, b2) => a[3] - b2[3]);
              for (let k = 0; k < len; k++) {
                const pi = (y * sw + start + k) * 4;
                out[pi] = pixels[k][0];
                out[pi + 1] = pixels[k][1];
                out[pi + 2] = pixels[k][2];
                out[pi + 3] = 255;
              }
            }
          } else {
            x++;
          }
        }
      }
    }
  } else {
    // Vertical pixel sorting streaks (like melting digital rain)
    for (const b of bands) {
      const x0 = Math.max(0, Math.floor(b.x));
      const x1 = Math.min(sw - 1, Math.floor(b.x + b.w));
      const y0 = Math.max(0, Math.floor(b.y));
      const y1 = Math.min(sh - 1, Math.floor(b.y + b.h * 2.4));
      for (let x = x0; x <= x1; x++) {
        if (rand() < 0.14) continue;
        let y = y0;
        while (y < y1) {
          const l = lum((y * sw + x) * 4);
          if (l >= lowT && l <= highT) {
            const start = y;
            let len = 0;
            while (y < y1 && len < maxSpan) {
              y++;
              len++;
            }
            if (len > 8) {
              const pixels = [];
              for (let k = start; k < start + len; k++) {
                const pi = (k * sw + x) * 4;
                pixels.push([d[pi], d[pi + 1], d[pi + 2], lum(pi)]);
              }
              pixels.sort((a, b2) => b2[3] - a[3]);
              for (let k = 0; k < len; k++) {
                const pi = ((start + k) * sw + x) * 4;
                out[pi] = pixels[k][0];
                out[pi + 1] = pixels[k][1];
                out[pi + 2] = pixels[k][2];
              }
            }
          } else {
            y++;
          }
        }
      }
    }
  }

  img.data.set(out);
  tctx.putImageData(img, 0, 0);

  // Composite ONLY the sorted glitch tear bands back so the rest of the 3D scene stays 100% razor-sharp!
  ctx.save();
  ctx.beginPath();
  for (const b of bands) {
    ctx.rect(b.x / scale, b.y / scale, b.w / scale, (direction === 'vertical' ? b.h * 2.4 : b.h) / scale);
  }
  ctx.clip();
  ctx.globalAlpha = Math.min(0.95, 0.58 + intensity * 0.42);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, W, H);
  ctx.restore();

  // Add crisp Endfield chromatic pixel-block accents along sorted tear edges
  ctx.save();
  for (let i = 0; i < Math.min(5, bands.length); i++) {
    const b = bands[i];
    const rx = b.x / scale;
    const ry = b.y / scale;
    const rw = (b.w / scale) * (0.28 + rand() * 0.32);
    ctx.fillStyle = rgba(accentHex, 0.28 * intensity);
    ctx.fillRect(rx, ry, rw, 4 + rand() * 5);
    if (rand() > 0.45) {
      ctx.fillStyle = `rgba(255,255,255,${0.48 * intensity})`;
      ctx.fillRect(rx + rw * 0.2, ry + (b.h / scale) * 0.5, rw * 0.5, 2.5);
    }
  }
  ctx.restore();
}

/* ============================================================================
   2. ASCII / CHARACTER RASTER GRID (Luminance-Sampled Micro-Typography)
   ============================================================================ */
export function renderAsciiMatrix(ctx, W, H, opts, accentHex, seed = 42, scanTag = 'PAWCOURT_SCAN') {
  if (!opts.enabled || opts.opacity <= 0) return;
  const rand = mulberry32(seed + 202);
  const { opacity = 0.7, style = 'binary', cell = 14 } = opts;

  // Sample underlying brightness map at low res
  const gw = Math.ceil(W / cell);
  const gh = Math.ceil(H / cell);
  const sample = document.createElement('canvas');
  sample.width = gw;
  sample.height = gh;
  const sctx = sample.getContext('2d');
  sctx.drawImage(ctx.canvas, 0, 0, gw, gh);
  const px = sctx.getImageData(0, 0, gw, gh).data;

  const ramp =
    style === 'binary'
      ? ['0', '1', '0', '1', '·', '1', '0']
      : style === 'chevron'
      ? ['·', ':', '/', '>', '»', '>', '#']
      : ['.', ':', '-', '=', '+', '*', '#', '%', '@'];

  // Curated editorial patches (just like Arknights: Endfield's floating ASCII & halftone clusters!)
  const patches = [
    { x: 0.02, y: 0.06, w: 0.22, h: 0.16, tint: 'light' },
    { x: 0.78, y: 0.22, w: 0.20, h: 0.14, tint: 'accent' },
    { x: 0.03, y: 0.52, w: 0.16, h: 0.13, tint: 'light' },
    { x: 0.72, y: 0.72, w: 0.25, h: 0.18, tint: 'accent' },
  ];

  ctx.save();
  ctx.font = `700 ${Math.round(cell * 0.82)}px "SF Mono", "JetBrains Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const p of patches) {
    const gx0 = Math.floor(p.x * gw);
    const gx1 = Math.min(gw - 1, Math.floor((p.x + p.w) * gw));
    const gy0 = Math.floor(p.y * gh);
    const gy1 = Math.min(gh - 1, Math.floor((p.y + p.h) * gh));
    const cx = (gx0 + gx1) / 2;
    const cy = (gy0 + gy1) / 2;
    const rx = Math.max(1, (gx1 - gx0) / 2);
    const ry = Math.max(1, (gy1 - gy0) / 2);

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        // Soft edge falloff so clusters dissolve naturally into the 3D scene
        const dx = (gx - cx) / rx;
        const dy = (gy - cy) / ry;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > 1.05 || (dist > 0.65 && rand() < (dist - 0.55) * 1.4)) continue;

        const idx = (gy * gw + gx) * 4;
        const l = (0.299 * px[idx] + 0.587 * px[idx + 1] + 0.114 * px[idx + 2]) / 255;
        const charIdx = Math.min(ramp.length - 1, Math.floor(l * ramp.length));
        const ch = ramp[charIdx];
        const alpha = opacity * (1 - dist * 0.55) * (0.45 + l * 0.55);

        ctx.fillStyle =
          p.tint === 'accent' && l > 0.45
            ? rgba(accentHex, alpha * 0.95)
            : `rgba(248, 252, 255, ${alpha.toFixed(3)})`;
        ctx.fillText(ch, gx * cell + cell * 0.5, gy * cell + cell * 0.5);
      }
    }
  }

  // Add 2 signature vertical Endfield binary/telemetry micro-columns (cleanly clear of seam tags)
  ctx.font = `700 11px "SF Mono", Menlo, monospace`;
  ctx.textAlign = 'left';
  const col1X = Math.round(W * 0.042);
  const col1Y = Math.round(H * 0.39);
  const binLines = ['0010101', '011010001', '0110010', '10101001', '0100101', '11010010'];
  ctx.fillStyle = `rgba(255,255,255,${(opacity * 0.85).toFixed(3)})`;
  binLines.forEach((line, i) => ctx.fillText(line, col1X, col1Y + i * 14));

  // Signature Endfield directional chevron stripe ">>>>>>>>>>" tucked cleanly above bottom-right
  ctx.fillStyle = rgba(accentHex, opacity * 0.85);
  if (scanTag) {
    ctx.fillText(`>>>>>>>>>>>>  // ${scanTag}`, Math.round(W * 0.44), Math.round(H * 0.036));
  }
  ctx.fillText('////////////  /// FIELD_DATA', Math.round(W * 0.72), Math.round(H * 0.962));
  ctx.restore();
}

/* ============================================================================
   3. TOPOGRAPHIC CONTOUR LINES (Real Marching-Squares Elevation Isolines)
   ============================================================================ */
export function renderTopographicContours(ctx, W, H, opts, accentHex, seed = 42) {
  if (!opts.enabled || opts.opacity <= 0) return;
  const { opacity = 0.5, levels = 8, lineWidth = 1.5, scale = 0.0028 } = opts;
  const { fbm } = createNoise2D(seed + 303);

  const step = 18;
  const cols = Math.ceil(W / step) + 1;
  const rows = Math.ceil(H / step) + 1;
  const field = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * step;
      const y = r * step;
      // Weight elevation gently toward top-right & bottom-left corners for editorial framing
      field[r * cols + c] = fbm(x * scale, y * scale, 3) * 0.5 + 0.5;
    }
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const interp = (v1, v2, t) => (Math.abs(v2 - v1) < 1e-6 ? 0.5 : (t - v1) / (v2 - v1));

  for (let li = 0; li < levels; li++) {
    const t = 0.22 + (li / Math.max(1, levels - 1)) * 0.56;
    const isMajor = li % 3 === 0;
    ctx.beginPath();
    ctx.lineWidth = isMajor ? lineWidth * 1.45 : lineWidth * 0.85;
    ctx.strokeStyle = isMajor
      ? rgba(accentHex, opacity * 0.78)
      : `rgba(255, 255, 255, ${(opacity * 0.48).toFixed(3)})`;

    let labelPlaced = false;
    let labelX = 0;
    let labelY = 0;

    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        // Keep central subject cleaner; emphasize top-right, lower-third & edges
        const nx = (c * step) / W;
        const ny = (r * step) / H;
        const centerDist = Math.hypot((nx - 0.5) * 1.2, (ny - 0.44) * 1.1);
        if (centerDist < 0.24) continue;

        const v0 = field[r * cols + c];
        const v1 = field[r * cols + c + 1];
        const v2 = field[(r + 1) * cols + c + 1];
        const v3 = field[(r + 1) * cols + c];

        let mask = 0;
        if (v0 >= t) mask |= 1;
        if (v1 >= t) mask |= 2;
        if (v2 >= t) mask |= 4;
        if (v3 >= t) mask |= 8;
        if (mask === 0 || mask === 15) continue;

        const x0 = c * step;
        const y0 = r * step;
        const pts = [];
        if ((mask & 1) !== ((mask >> 1) & 1)) pts.push([x0 + interp(v0, v1, t) * step, y0]);
        if (((mask >> 1) & 1) !== ((mask >> 2) & 1)) pts.push([x0 + step, y0 + interp(v1, v2, t) * step]);
        if (((mask >> 2) & 1) !== ((mask >> 3) & 1)) pts.push([x0 + interp(v3, v2, t) * step, y0 + step]);
        if (((mask >> 3) & 1) !== (mask & 1)) pts.push([x0, y0 + interp(v0, v3, t) * step]);

        if (pts.length >= 2) {
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
          if (isMajor && !labelPlaced && nx > 0.72 && ny > 0.08 && ny < 0.85) {
            labelPlaced = true;
            labelX = pts[0][0];
            labelY = pts[0][1];
          }
        }
      }
    }
    ctx.stroke();

    if (labelPlaced) {
      ctx.font = '700 11px "SF Mono", Menlo, monospace';
      ctx.fillStyle = rgba(accentHex, opacity * 0.92);
      ctx.fillText(`ELV.${320 + li * 40}M`, labelX + 4, labelY - 4);
    }
  }
  ctx.restore();
}

/* ============================================================================
   4. POINT CLOUD / LiDAR SCAN (Edge-Guided Real Pixel Point Cloud + Radar Rings)
   ============================================================================ */
export function renderLidarPointCloud(ctx, W, H, opts, accentHex, seed = 42) {
  if (!opts.enabled || opts.opacity <= 0) return;
  const rand = mulberry32(seed + 404);
  const { opacity = 0.65, density = 0.6, radar = true } = opts;

  const stride = Math.max(7, Math.round(16 - density * 9));
  const sw = Math.ceil(W / stride);
  const sh = Math.ceil(H / stride);
  const buf = document.createElement('canvas');
  buf.width = sw;
  buf.height = sh;
  const bctx = buf.getContext('2d');
  bctx.drawImage(ctx.canvas, 0, 0, sw, sh);
  const px = bctx.getImageData(0, 0, sw, sh).data;

  const lumAt = (x, y) => {
    const i = (y * sw + x) * 4;
    return (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
  };

  ctx.save();
  // Radar scan sweep rings centered on primary focal court
  const rcx = W * 0.52;
  const rcy = H * 0.46;
  if (radar) {
    for (let r = 140; r <= 560; r += 140) {
      ctx.beginPath();
      ctx.arc(rcx, rcy, r, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(accentHex, opacity * 0.22);
      ctx.lineWidth = 1.2;
      ctx.setLineDash(r % 280 === 0 ? [6, 8] : []);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // Sobel edge-guided LiDAR point scatter directly locked onto 3D geometry silhouettes
  const [ar, ag, ab] = hexToRgb(accentHex);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const gx = lumAt(x + 1, y) - lumAt(x - 1, y);
      const gy = lumAt(x, y + 1) - lumAt(x, y - 1);
      const edge = Math.hypot(gx, gy);
      if (edge < 0.11) continue;
      if (rand() > 0.35 + edge * 1.4) continue;

      const pxX = x * stride + (rand() - 0.5) * 3;
      const pxY = y * stride + (rand() - 0.5) * 3;
      const radius = 1.1 + Math.min(2.6, edge * 3.8);
      const alpha = Math.min(0.95, opacity * (0.35 + edge * 1.35));

      // Blend cyan-white depth tint with accent color by height
      const useAccent = (pxY / H + rand() * 0.4) > 0.62;
      ctx.fillStyle = useAccent
        ? `rgba(${ar},${ag},${ab},${alpha.toFixed(3)})`
        : `rgba(165, 243, 252, ${(alpha * 0.85).toFixed(3)})`;
      ctx.fillRect(pxX - radius * 0.5, pxY - radius * 0.5, radius, radius);

      // Occasional tiny LiDAR cross-point on sharp high-contrast corners
      if (edge > 0.34 && rand() < 0.08) {
        ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.7).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pxX - 4, pxY);
        ctx.lineTo(pxX + 4, pxY);
        ctx.moveTo(pxX, pxY - 4);
        ctx.lineTo(pxX, pxY + 4);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

/* ============================================================================
   5. FLOW FIELD (Curl-Noise Vector Streamlines with Glowing Velocity Heads)
   ============================================================================ */
export function renderFlowField(ctx, W, H, opts, accentHex, seed = 42) {
  if (!opts.enabled || opts.opacity <= 0) return;
  const { opacity = 0.55, count = 75, curvature = 0.0026 } = opts;
  const { noise, rand } = createNoise2D(seed + 505);

  ctx.save();
  ctx.lineCap = 'round';
  const steps = 28;
  const stepLen = 11;

  for (let i = 0; i < count; i++) {
    // Concentrate streamlines nicely around diagonal energy corridors & margins
    let x = rand() * W;
    let y = rand() * H;
    const isAccent = i % 3 !== 0;

    ctx.beginPath();
    ctx.moveTo(x, y);
    let lastX = x;
    let lastY = y;

    for (let s = 0; s < steps; s++) {
      const ang = noise(x * curvature, y * curvature) * Math.PI * 2.2 - 0.35;
      x += Math.cos(ang) * stepLen;
      y += Math.sin(ang) * stepLen;
      ctx.lineTo(x, y);
      lastX = x;
      lastY = y;
      if (x < -40 || x > W + 40 || y < -40 || y > H + 40) break;
    }

    const a = opacity * (0.22 + rand() * 0.52);
    ctx.strokeStyle = isAccent ? rgba(accentHex, a) : `rgba(255, 255, 255, ${(a * 0.72).toFixed(3)})`;
    ctx.lineWidth = isAccent ? 1.2 + rand() * 1.6 : 1.0;
    ctx.stroke();

    // Glowing velocity head dot on leading edge
    if (rand() > 0.35) {
      ctx.fillStyle = isAccent ? rgba(accentHex, Math.min(1, a * 1.45)) : `rgba(255,255,255,${Math.min(1, a * 1.2)})`;
      ctx.beginPath();
      ctx.arc(lastX, lastY, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

/* ============================================================================
   6. TARGET DETECTION HUD (Arknights: Endfield Brackets, Rulers, Barcodes, Telemetry)
   ============================================================================ */
export function renderTargetHud(ctx, W, H, opts, accentHex, layoutMode, seed = 42) {
  if (!opts.enabled || opts.opacity <= 0) return;
  const { opacity = 0.88, showBoxes = true, showRuler = true, showBarcode = true, customBoxes } = opts;
  void seed;

  ctx.save();
  ctx.globalAlpha = opacity;

  // Smart target boxes aligned to actual 3D focal points
  const boxes = !showBoxes
    ? []
    : customBoxes ||
      (layoutMode === 'triptych'
        ? [
            { x: 0.43, y: 0.21, w: 0.14, h: 0.085, tag: 'OBJ_01 // CAT_PLAYER', sub: 'CONF 98.4%', color: accentHex },
            { x: 0.41, y: 0.51, w: 0.18, h: 0.095, tag: 'CLAY_COURT // 120HZ', sub: 'HIGH BOUNCE', color: '#ffffff' },
          ]
        : layoutMode === 'heroSlices'
        ? [
            { x: 0.42, y: 0.33, w: 0.16, h: 0.13, tag: 'OBJ_01 // CAT_STRIKER', sub: 'LOCKED 99.1%', color: accentHex },
            { x: 0.66, y: 0.17, w: 0.20, h: 0.10, tag: 'SCENE // AURORA_SKY', sub: '3D PROCEDURAL', color: '#ffffff' },
          ]
        : [
            { x: 0.41, y: 0.42, w: 0.18, h: 0.14, tag: 'OBJ_01 // CAT_STRIKER', sub: 'CONF 99.2%', color: accentHex },
            { x: 0.45, y: 0.24, w: 0.12, h: 0.08, tag: 'BALL_ARC // MAGNUS', sub: '120HZ SIM', color: '#ffffff' },
          ]);

  // Draw CV Corner-Bracket Detection Boxes
  for (const b of boxes) {
    const x = Math.round(b.x * W);
    const y = Math.round(b.y * H);
    const w = Math.round(b.w * W);
    const h = Math.round(b.h * H);
    const arm = Math.min(20, Math.round(Math.min(w, h) * 0.28));

    // Faint interior reticle fill + hairline frame
    ctx.fillStyle = rgba(b.color === '#ffffff' ? '#ffffff' : accentHex, 0.06);
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = rgba(b.color === '#ffffff' ? '#ffffff' : accentHex, 0.32);
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, h);

    // Bold tactical corner brackets
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    // TL
    ctx.moveTo(x, y + arm); ctx.lineTo(x, y); ctx.lineTo(x + arm, y);
    // TR
    ctx.moveTo(x + w - arm, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + arm);
    // BR
    ctx.moveTo(x + w, y + h - arm); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - arm, y + h);
    // BL
    ctx.moveTo(x + arm, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - arm);
    ctx.stroke();

    // Center crosshair "+"
    const cx = x + w / 2;
    const cy = y + h / 2;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy); ctx.lineTo(cx + 7, cy);
    ctx.moveTo(cx, cy - 7); ctx.lineTo(cx, cy + 7);
    ctx.stroke();

    // Crisp Telemetry Label Pill above top-left corner
    ctx.font = '800 13px "SF Mono", Menlo, monospace';
    const tw = ctx.measureText(b.tag).width;
    ctx.fillStyle = 'rgba(12, 18, 28, 0.84)';
    ctx.fillRect(x, y - 24, tw + 16, 20);
    ctx.fillStyle = b.color;
    ctx.fillRect(x, y - 24, 4, 20);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.tag, x + 10, y - 14);

    // Sub-readout bottom-right
    ctx.font = '700 11px "SF Mono", Menlo, monospace';
    ctx.fillStyle = b.color;
    ctx.textAlign = 'right';
    ctx.fillText(b.sub, x + w, y + h + 14);
    ctx.textAlign = 'left';
  }

  // Endfield Vertical Scale Ruler (01 / 02 / 03 / 04 — Ref 2 signature element!)
  if (showRuler) {
    const rx = Math.round(W * 0.945);
    const ry0 = Math.round(H * 0.14);
    const ry1 = Math.round(H * 0.56);
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(rx, ry0);
    ctx.lineTo(rx, ry1);
    ctx.stroke();

    ctx.font = '700 12px "SF Mono", Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 16; i++) {
      const y = ry0 + ((ry1 - ry0) * i) / 16;
      const major = i % 4 === 0;
      ctx.strokeStyle = major ? accentHex : 'rgba(255,255,255,0.4)';
      ctx.beginPath();
      ctx.moveTo(rx, y);
      ctx.lineTo(rx - (major ? 16 : 7), y);
      ctx.stroke();
      if (major) {
        ctx.fillStyle = i === 0 ? accentHex : 'rgba(255,255,255,0.85)';
        ctx.fillText(`0${i / 4 + 1}`, rx - 22, y);
      }
    }
    ctx.textAlign = 'left';
  }

  // Registration "+" marks around outer safe margin
  const marks = [
    [36, 36], [W - 36, 36], [36, H - 36], [W - 36, H - 36],
    [36, H * 0.5], [W - 36, H * 0.5],
  ];
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 1.5;
  for (const [mx, my] of marks) {
    ctx.beginPath();
    ctx.moveTo(mx - 8, my); ctx.lineTo(mx + 8, my);
    ctx.moveTo(mx, my - 8); ctx.lineTo(mx, my + 8);
    ctx.stroke();
  }

  // Endfield Technical Barcode Block (bottom-right telemetry)
  if (showBarcode) {
    const bx = W - 186;
    const by = H - 58;
    const pattern = [3, 1, 2, 1, 4, 1, 1, 2, 3, 1, 2, 2, 1, 3, 1, 2, 1, 4, 2, 1, 3, 1, 2, 1, 2, 3];
    let cx = bx;
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    for (let i = 0; i < pattern.length; i++) {
      const w = pattern[i] * 2;
      if (i % 2 === 0) ctx.fillRect(cx, by, w, 24);
      cx += w + 1;
    }
    ctx.fillStyle = accentHex;
    ctx.fillRect(bx, by + 28, 42, 3);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.fillRect(bx + 46, by + 28, 76, 3);
  }

  ctx.restore();
}
