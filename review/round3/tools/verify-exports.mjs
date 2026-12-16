// 复核用：对提交树 exports/ 里的交付图做独立像素复算（绿色保护框留边、日期增删差异、240px 字高）。
// 用法：node review/round3/tools/verify-exports.mjs <仓库根>
import fs from 'fs';
import path from 'path';
import { decode, diff } from './png.mjs';

const R = process.argv[2] || '/workspace/cover-studio-0ue2m29z';
const E = (p) => path.join(R, 'exports', p);

const greenBox = (p) => {
  const im = decode(p);
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, g = 0;
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) {
    const o = (y * im.w + x) * im.bpp, r = im.data[o], gg = im.data[o + 1], b = im.data[o + 2];
    if (gg > 150 && gg > r + 60 && gg > b + 60) { g++; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  }
  return { w: im.w, h: im.h, g, box: [x0, y0, x1, y1], left: +(x0 / im.w * 100).toFixed(1), right: +((im.w - 1 - x1) / im.w * 100).toFixed(1) };
};

console.log('== 阶段04 保护区绿框（要求距取景窗 ≥ 画宽 2%）==');
for (const f of ['stage04/滑翔3x4-保护区校验.png', 'stage04/滑翔9x16-保护区校验.png']) {
  const r = greenBox(E(f));
  console.log(`${f} ${r.w}x${r.h} 绿像素 ${r.g} 包围盒 [${r.box.join(',')}] 左留白 ${r.left}% 右留白 ${r.right}%`);
}

console.log('\n== 阶段04 保龄 16:9 含日期 / 无日期（同种子同版式，仅日期不同）==');
const d = diff(decode(E('stage04/保龄16x9-含日期.png')), decode(E('stage04/保龄16x9-无日期.png')));
console.log(`全尺寸 1920×1080 diff=${d.n} (${d.pct}%) bbox=${JSON.stringify(d.bbox)}`);
const d240 = diff(decode(E('stage04/保龄240px-含日期.png')), decode(E('stage04/保龄240px-无日期.png')));
console.log(`240px diff=${d240.n} (${d240.pct}%) bbox=${JSON.stringify(d240.bbox)}`);

console.log('\n== 阶段04 240px 主标题字高（报告 21.9px）==');
for (const f of ['stage04/保龄240px-含日期.png', 'stage04/保龄240px-无日期.png']) {
  const im = decode(E(f)), { w, h, bpp, data } = im;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) { const o = i * bpp; lum[i] = data[o] * 0.299 + data[o + 1] * 0.587 + data[o + 2] * 0.114; }
  const hist = new Array(256).fill(0); for (const v of lum) hist[Math.round(v)]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, max = 0, thr = 0;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = w * h - wB; if (!wF) break;
    sumB += t * hist[t]; const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > max) { max = v; thr = t; }
  }
  const ink = (v) => v > thr * 1.15;
  const seen = new Uint8Array(w * h), comps = [];
  for (let i = 0; i < w * h; i++) {
    if (!ink(lum[i]) || seen[i]) continue;
    const st = [[i % w, (i / w) | 0]]; seen[i] = 1; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0;
    while (st.length) {
      const [x, y] = st.pop(); n++;
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const k = ny * w + nx;
        if (!seen[k] && ink(lum[k])) { seen[k] = 1; st.push([nx, ny]); }
      }
    }
    if (n > 12) comps.push({ n, box: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] });
  }
  comps.sort((a, b) => b.n - a.n);
  console.log(`${f} 前5亮块：` + comps.slice(0, 5).map((c) => `n${c.n}@[${c.box.join(',')}]`).join(' '));
}

console.log('\n== 阶段03 六种字效 diff（基准=全部关闭）==');
const base = decode(E('stage03/字效-全部关闭.png'));
for (const f of ['字效-渐变.png', '字效-网点.png', '字效-扫描纹.png', '字效-破墨.png', '字效-局部镂空.png', '字效-独立描边.png']) {
  const dd = diff(base, decode(E('stage03/' + f)));
  console.log(`${f} diff=${dd.n}`);
}

console.log('\n== 阶段01 交付图尺寸 ==');
for (const f of ['stage01/辅助线-关闭.png', 'stage01/辅助线-开启.png', 'stage01/B-9x16.png', 'stage01/xhsTriptych-重开.png']) {
  const im = decode(E(f));
  console.log(`${f} ${im.w}x${im.h}`);
}
