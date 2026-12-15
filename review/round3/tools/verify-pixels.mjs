// 第三轮复核：不依赖仓库代码，直接对共享目录里的证据 PNG 复算报告中的像素断言。
// 用法：node review/round3/tools/verify-pixels.mjs [共享目录]
import { decode, diff } from './png.mjs';

const D = process.argv[2] || '/trae/shared/agv2_82757ae1476fcf906605402a65177280b96859c0/cover-studio-review';
const img = (p) => decode(`${D}/${p}`);
const line = (s) => console.log(s);

line('== 阶段 02：拆组前后像素差异（报告 401 / 0.0209%）==');
line(JSON.stringify(diff(img('stage02/拆组前.png'), img('stage02/拆组后.png'))));
line('== 阶段 02：同步前后 B 稿（仅作前后对照，无断言数值）==');
line(JSON.stringify(diff(img('stage02/同步前-B稿.png'), img('stage02/同步后-B稿.png'))));

line('== 阶段 03：六种字效相对「全部关闭」的像素差异（报告 fx.*.diff）==');
const base = img('stage03/字效-全部关闭.png');
for (const [f, claim] of Object.entries({
  '字效-渐变.png': 41322, '字效-网点.png': 23535, '字效-扫描纹.png': 22111,
  '字效-破墨.png': 7443, '字效-局部镂空.png': 7567, '字效-独立描边.png': 39104,
})) {
  const d = diff(base, img(`stage03/${f}`));
  line(`${f.padEnd(20)} 实测 ${String(d.n).padStart(6)}  报告 ${String(claim).padStart(6)}  ${d.n === claim ? '一致' : '不一致'}`);
}
line('== 阶段 03：保存前 / 重开 A 稿 ==');
line(JSON.stringify(diff(img('stage03/保存前-A稿.png'), img('stage03/重开-A稿.png'))));

line('== 阶段 04：保龄 16:9 含日期 / 无日期（报告分别来自 run 4301 / 4302）==');
const wd = img('stage04/保龄16x9-含日期.png'), nd = img('stage04/保龄16x9-无日期.png');
const dd = diff(wd, nd);
line(`全尺寸 diff=${dd.n} (${dd.pct}%) bbox=${JSON.stringify(dd.bbox)} 画幅=${wd.w}x${wd.h}`);
line(JSON.stringify(diff(img('stage04/保龄240px-含日期.png'), img('stage04/保龄240px-无日期.png'))));
line('== 阶段 04：极光「雾面大景」与「选中稿-原尺寸」==');
line(JSON.stringify(diff(img('stage04/极光3x4-雾面大景.png'), img('stage04/极光3x4-选中稿-原尺寸.png'))));

line('== 阶段 04：保护区绿色框实测包围盒（报告 3:4 x396–808；9:16 见正文）==');
for (const p of ['stage04/滑翔3x4-保护区校验.png', 'stage04/滑翔9x16-保护区校验.png']) {
  const im = img(p); let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, g = 0;
  for (let y = 0; y < im.h; y++) for (let x = 0; x < im.w; x++) {
    const o = (y * im.w + x) * im.bpp, r = im.data[o], gg = im.data[o + 1], b = im.data[o + 2];
    if (gg > 150 && gg > r + 60 && gg > b + 60) { g++; if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  }
  line(`${p} ${im.w}x${im.h} 绿像素 ${g} 包围盒 [${x0},${y0},${x1},${y1}] 左/右留白占比 ${(x0 / im.w * 100).toFixed(1)}% / ${((im.w - 1 - x1) / im.w * 100).toFixed(1)}%`);
}

line('== 阶段 04：240px 缩略图主标题字高（报告 titlePxAt240 = 21.9）==');
for (const p of ['stage04/保龄240px-无日期.png', 'stage04/保龄240px-含日期.png']) {
  const im = img(p), { w, h, bpp, data } = im;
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
  line(`${p} ${w}x${h} 亮块 ${comps.length} 个，前 6：` + comps.slice(0, 6).map((c) => `n${c.n}@[${c.box.join(',')}]`).join(' '));
}
