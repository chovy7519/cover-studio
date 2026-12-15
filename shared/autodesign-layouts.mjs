// 阶段 04：六种起稿版式 + 无主体时的纯标题纸条版式
// 每个版式返回可编辑的组与图层（绝对画布坐标；分组 rotate=0），并附带标题/图片/信息区域便于筛选。

import {
  PALETTE,
  clamp,
  r2,
  r0,
  makeShape,
  makeImage,
  makeText,
  makeGroup,
  makePlateText,
  chooseImageStyle,
  seededRandom,
} from './autodesign-kit.mjs';

const titleBase = (color) => ({
  font: 'display',
  weight: 900,
  color,
  letterSpacing: 0,
  lineHeight: 1.12,
  align: 'left',
});
const subBase = (color) => ({
  font: 'display',
  weight: 700,
  color,
  letterSpacing: 1,
  lineHeight: 1.25,
  align: 'left',
});
const monoBase = (color) => ({
  font: 'mono',
  weight: 800,
  color,
  letterSpacing: 2,
  lineHeight: 1.2,
  align: 'left',
});

function metaBits(ctx) {
  const { input } = ctx;
  const eyebrow = input.kicker || [input.brandName, input.brandKicker].filter(Boolean).join(' // ') || 'COVER STUDIO // AUTO';
  return {
    eyebrow,
    issue: input.issue || '',
    date: input.date || '',
    subtitle: input.subtitle || '',
    title: input.title || '未命名标题',
    brand: input.brandName || '',
    scanTag: input.scanTag || '',
  };
}

/** 把主标题适配进指定区域，返回文字与实测框信息。 */
function placeTitle(ctx, { textId, role = 'title', name = '主标题', text, x, y, w, h, startSize, minSize, color, letterSpacing = 0, lineHeight = 1.12, align = 'left', maxH = null, preferSingleLine = false }) {
  const { measure } = ctx;
  const styleBase = { ...titleBase(color), letterSpacing, lineHeight, align };
  let fitted = ctx.fitText(text, styleBase, {
    maxW: w,
    maxH: maxH || h,
    startSize,
    minSize,
    allowWrap: true,
  });
  if (preferSingleLine) {
    const single = ctx.fitText(text, styleBase, {
      maxW: w,
      maxH: maxH || h,
      startSize,
      minSize,
      allowWrap: false,
    });
    if (single.fit && single.style.size >= Math.max(minSize, Math.round(startSize * 0.5))) fitted = single;
  }
  const style = { ...fitted.style, textAlign: undefined };
  const node = makeText(measure, textId, { role, name, text, x, y, style, align: 'left' });
  return { node, fit: fitted.fit, box: fitted.box, size: fitted.style.size, maxWidth: fitted.maxWidth, maxH: maxH || h };
}

/** 在固定行（左/中/右）放一条小字。 */
function metaLine(ctx, { nodeId, role, name, text, x, y, style, align = 'left' }) {
  if (!text) return null;
  return makeText(ctx.measure, nodeId, { role, name, text, x, y, style, align });
}

/* ── 01 雾面大景：全幅图 + 底部纸条标题 ─────────────── */

function buildMistScene(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'mistScene');
  const img = primaryImg;
  const frame = { x: 0, y: 0, w: W, h: H };
  const pick = chooseImageStyle(frame, img, { regions, preferredZoom: 1.06, focusX: 0.5, focusY: 0.46 });
  const layers = [];
  const imgStyle = { ...pick.style, fit: 'cover', brightness: 1.02, contrast: 1.04, saturation: 1.06 };
  const imageNode = makeImage('img_main', { role: 'background', name: '主图 · 全幅雾面背景', asset: img, x: 0, y: 0, w: W, h: H, style: imgStyle });
  layers.push(imageNode);

  // 留白：底部渐暗幕布 + 顶部轻雾
  layers.push(
    makeShape('shp_veil', {
      role: 'veil',
      name: '底部留白雾幕',
      kind: 'veil',
      x: 0,
      y: Math.round(H * 0.42),
      w: W,
      h: Math.round(H * 0.58),
      style: { theme: 'darkScrim', opacity: 1 },
    })
  );
  const topBar = makeShape('shp_top_rule', {
    role: 'decor',
    name: '顶部留白线',
    kind: 'rect',
    x: M,
    y: M + 2,
    w: Math.round(W * 0.16),
    h: 6,
    style: { fill: input.accent || PALETTE.accent, radius: 3, opacity: 1 },
  });
  layers.push(topBar);

  // 顶部眉标
  const eyebrow = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: bits.eyebrow,
    x: M,
    y: M + 24,
    style: { ...monoBase('#ffffff'), opacity: 0.9 },
  });
  if (eyebrow) layers.push(eyebrow);

  // 底部标题组：纸条（关联底板）+ 主标题 + 副标
  const padX = Math.round(clamp(W * 0.036, 28, 52, 40));
  const padY = Math.round(clamp(H * 0.020, 22, 36, 30));
  const maxTitleW = W - M * 2 - padX * 2;
  const subSize = Math.round(clamp(W * 0.027, 24, 40, 32));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#f8fafc'), size: subSize, maxWidth: maxTitleW }) : { width: 0, height: 0 };
  const titleStart = Math.round(clamp(Math.min(W, H) * 0.12, 86, 172, 132));
  const titleMaxH = Math.round(H * 0.31);
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: 0,
    y: 0,
    w: maxTitleW,
    h: titleMaxH,
    startSize: titleStart,
    minSize: Math.round(clamp(W * 0.045, 30, 64, 44)),
    color: '#121a26',
    letterSpacing: 2,
    lineHeight: 1.14,
  });
  const plateW = placed.node.transform.w + padX * 2;
  const plateH = placed.node.transform.h + padY * 2;
  const jitter = Math.round((rand() - 0.5) * 10);
  const subGap = hasSub ? Math.round(16 + subBox.height) : 0;
  const plateX = M + jitter;
  const plateY = H - M - subGap - plateH;
  placed.node.transform.x = r2(plateX + padX);
  placed.node.transform.y = r2(plateY + padY);
  const [plate, titleNode] = makePlateText(measure, {
    textId: 'txt_title',
    plateId: 'shp_title_paper',
    role: 'title',
    name: '主标题',
    text: bits.title,
    x: plateX + padX,
    y: plateY + padY,
    style: { ...placed.node.style, maxWidth: placed.maxWidth },
    padX,
    padY,
    plateStyle: { fill: PALETTE.paper, radius: 5, opacity: 0.97 },
  });
  // makePlateText 重新测量一次；保持与 fitText 相同结果
  const titleGroupChildren = [plate, titleNode];
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: plateX + 4,
      y: plateY + plateH + 14,
      style: { ...subBase('#f8fafc'), size: subSize, maxWidth: maxTitleW, shadow: '#000000', shadowBlur: 10, shadowY: 2 },
    });
    titleGroupChildren.push(subNode);
  }
  layers.push(...makeGroup('grp_title', '标题组 · 纸条与留白', titleGroupChildren));

  // 右上角期号 / 日期小信息（分开节点，便于独立调整；无日期时不留空区）
  let dateRect = null;
  let metaCursor = M + 24;
  if (bits.issue) {
    const issueNode = makeText(measure, 'txt_issue', {
      role: 'issue',
      name: '期号',
      text: bits.issue,
      x: W - M,
      y: metaCursor,
      style: { ...monoBase('#ffffff'), size: Math.round(clamp(W * 0.02, 18, 30, 24)), opacity: 0.94 },
      align: 'right',
    });
    metaCursor += issueNode.transform.h + 8;
    layers.push(issueNode);
  }
  if (bits.date) {
    const dateNode = makeText(measure, 'txt_date', {
      role: 'date',
      name: '日期',
      text: bits.date,
      x: W - M,
      y: metaCursor,
      style: { ...monoBase(input.accent || PALETTE.accent), size: Math.round(clamp(W * 0.018, 18, 28, 22)), opacity: 0.96 },
      align: 'right',
    });
    dateRect = { ...dateNode.transform };
    layers.push(dateNode);
  }

  return {
    layers,
    titleBox: { ...titleNode.transform },
    titleSize: titleNode.style.size,
    zones: {
      title: { x: plateX, y: plateY, w: plateW, h: plateH },
      image: frame,
      info: { x: M, y: M, w: W - M * 2, h: 120 },
      date: dateRect,
    },
    imageNotes: pick.possible ? [] : [pick.reason],
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 02 顶部标题条：上浅色条 + 下整幅图 ───────────────── */

function buildTopBanner(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'topBanner');
  const img = primaryImg;
  const isWide = W / H >= 1.3;
  const bannerH = Math.round(H * (isWide ? 0.46 : 0.30));
  const layers = [];

  // 顶部浅色标题条
  layers.push(
    makeShape('shp_banner', {
      role: 'paper',
      name: '顶部标题条',
      kind: 'mist',
      x: 0,
      y: 0,
      w: W,
      h: bannerH,
      style: { fill: PALETTE.mist, radius: 0, opacity: 1 },
    })
  );
  layers.push(
    makeShape('shp_banner_rule', {
      role: 'decor',
      name: '标题条压线',
      kind: 'rect',
      x: 0,
      y: bannerH - 10,
      w: W,
      h: 10,
      style: { fill: input.accent || PALETTE.accent, opacity: 1 },
    })
  );

  // 图带：标题条以下
  const band = { x: 0, y: bannerH, w: W, h: H - bannerH };
  const pick = chooseImageStyle(band, img, { regions, preferredZoom: 1.04, focusX: 0.5, focusY: 0.5 });
  const imgStyle = { ...pick.style, fit: 'cover', brightness: 1.02, contrast: 1.03, saturation: 1.04 };
  const imageNode = makeImage('img_main', { role: 'background', name: '主图 · 标题条下图带', asset: img, x: band.x, y: band.y, w: band.w, h: band.h, style: imgStyle });
  layers.push(imageNode);

  // 标题组：眉标 + 期号 + 主标题 + 副标
  const padTop = Math.round(clamp(bannerH * 0.10, 24, 56, 36));
  const eyeSize = Math.round(clamp(W * 0.019, 18, 30, 22));
  const subSize = Math.round(clamp(W * 0.025, 22, 38, 30));
  const hasSub = !!bits.subtitle;
  const topMeta = [bits.eyebrow, bits.issue].filter(Boolean).join('  ·  ');
  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标 / 期号',
    text: topMeta,
    x: M + Math.round((rand() - 0.5) * 8),
    y: padTop,
    style: { ...monoBase('#334155'), size: eyeSize, letterSpacing: 2 },
  });
  const eyeBottom = eyeNode ? eyeNode.transform.y + eyeNode.transform.h + 14 : padTop;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#475569'), size: subSize, maxWidth: W - M * 2 }) : { width: 0, height: 0 };
  const subBlock = hasSub ? subBox.height + 16 : 0;
  const titleTop = eyeBottom;
  const titleMaxH = Math.max(80, bannerH - 10 - titleTop - subBlock - padTop * 0.6);
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: M,
    y: titleTop,
    w: W - M * 2,
    h: titleMaxH,
    startSize: Math.round(clamp(Math.min(W * 0.105, H * 0.10), 76, 168, 118)),
    minSize: Math.round(clamp(W * 0.04, 28, 58, 40)),
    color: '#0e1626',
    letterSpacing: 3,
    lineHeight: 1.04,
    maxH: titleMaxH,
  });
  placed.node.transform.x = r2(M + Math.round((rand() - 0.5) * 8));
  const groupChildren = [];
  if (eyeNode) groupChildren.push(eyeNode);
  groupChildren.push(placed.node);
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: M,
      y: titleTop + placed.node.transform.h + 14,
      style: { ...subBase('#475569'), size: subSize, maxWidth: W - M * 2 },
    });
    groupChildren.push(subNode);
  }
  // 右侧日期（若有）放在标题条右下角，避免侵入主标题
  let dateRect = null;
  if (bits.date) {
    const dateNode = makeText(measure, 'txt_date', {
      role: 'date',
      name: '日期',
      text: bits.date,
      x: W - M,
      y: bannerH - 10 - padTop * 0.5 - 28,
      style: { ...monoBase('#0f766e'), size: Math.round(clamp(W * 0.021, 20, 34, 26)) },
      align: 'right',
    });
    dateRect = { ...dateNode.transform };
    groupChildren.push(dateNode);
  }
  layers.push(...makeGroup('grp_title', '标题组 · 顶部标题条', groupChildren));

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: M, y: titleTop, w: W - M * 2, h: Math.max(placed.node.transform.h, bannerH - titleTop) },
      image: band,
      info: { x: M, y: padTop, w: W - M * 2, h: eyeBottom - padTop },
      date: dateRect,
    },
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 03 横向图窗：横图完整入窗 + 下方独立标题区 ────────── */

function buildLandscapeWindow(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'landscapeWindow');
  const img = primaryImg;
  const layers = [];

  // 深色底
  layers.push(
    makeShape('shp_bg', {
      role: 'background',
      name: '深色背景',
      kind: 'rect',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fill: '#0c1422', opacity: 1 },
    })
  );

  const winX = M;
  const winW = W - M * 2;
  // 有主体保护区：窗口比例与源图一致，完整保留宽幅主体；否则用约 0.50 高的横向窗口
  const winH = regions.length
    ? Math.min(Math.round(H * 0.56), Math.round(winW * (img.height / Math.max(1, img.width))))
    : Math.round(H * 0.50);
  const portrait = H > W;
  const winY = regions.length
    ? Math.round(H * (H / W >= 1.6 ? 0.16 : 0.10))
    : Math.round(H * 0.075);
  const winBox = { x: winX, y: winY, w: winW, h: winH };
  const pick = chooseImageStyle(winBox, img, { regions, preferredZoom: 1, focusX: 0.5, focusY: 0.5, padding: 0 });
  // 无保护区时也保持 1.0 缩放以保留横向取景
  const imgStyle = { ...pick.style, zoom: regions.length ? 1 : 1.04, fit: 'cover', radius: 18, borderColor: input.accent || PALETTE.accent, borderWidth: 4 };
  const imageNode = makeImage('img_main', { role: 'main', name: '主图 · 横向图窗', asset: img, x: winX, y: winY, w: winW, h: winH, style: imgStyle });
  layers.push(imageNode);

  // 图窗下方的强调线
  layers.push(
    makeShape('shp_rule', {
      role: 'decor',
      name: '图窗下划线',
      kind: 'rect',
      x: M,
      y: winY + winH + Math.round(Math.min(28, H * 0.018)),
      w: Math.round(W * 0.14 + rand() * 30),
      h: 8,
      style: { fill: input.accent || PALETTE.accent, radius: 4, opacity: 1 },
    })
  );

  const contentTop = winY + winH + Math.round(clamp(H * (H / W >= 1.6 ? 0.075 : 0.06), 42, portrait ? 144 : 84, 60));
  const eyeSize = Math.round(clamp(W * 0.02, 18, 30, 24));
  const topMeta = bits.eyebrow || [bits.issue, bits.brand].filter(Boolean).join(' // ') || 'AUTO DESIGN';
  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: topMeta,
    x: M + 2,
    y: contentTop,
    style: { ...monoBase(input.accent || PALETTE.accent), size: eyeSize },
  });
  const titleTop = contentTop + (eyeNode ? eyeNode.transform.h + 16 : 0);
  const subSize = Math.round(clamp(W * 0.027, 22, 40, 30));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#cbd5e1'), size: subSize, maxWidth: W - M * 2 }) : { width: 0, height: 0 };
  const subBlock = hasSub ? subBox.height + 18 : 0;

  // 竖版暗场底部用品牌水印与页脚线收住留白（横版高度有限，不加水印避免挤压标题）
  let footer = null;
  if (portrait) {
    const accent = input.accent || PALETTE.accent;
    const wmText = (bits.brand || bits.brandKicker || bits.eyebrow || 'COVER STUDIO').slice(0, 10);
    const wmFit = ctx.fitText(
      wmText,
      { ...titleBase(accent), letterSpacing: 5, lineHeight: 1.0 },
      { maxW: W - M * 2, maxH: Math.round(H * 0.22), startSize: Math.round(W * 0.26), minSize: 48, allowWrap: false }
    );
    const wmY = H - M - wmFit.box.height;
    const noteText = (bits.scanTag || [bits.brandKicker, bits.issue].filter(Boolean).join('  ·  ') || 'COVER STUDIO // AUTO').slice(0, 36);
    const noteStyle = { ...monoBase('#94a3b8'), size: Math.round(clamp(W * 0.014, 14, 20, 16)), letterSpacing: 2 };
    const noteBox = measure(noteText, noteStyle);
    const noteY = wmY - 10 - noteBox.height;
    const ruleY = noteY - 14;
    footer = { accent, wmText, wmFit, wmY, noteText, noteStyle, noteBox, noteY, ruleY, reservedTop: ruleY - 18 };
  }
  const titleMaxH = Math.max(80, (footer ? footer.reservedTop : H - M) - titleTop - subBlock);
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: M,
    y: titleTop,
    w: W - M * 2,
    h: titleMaxH,
    startSize: Math.round(clamp(Math.min(W * 0.115, H * 0.115), 80, 176, 128)),
    minSize: Math.round(clamp(W * 0.045, 30, 62, 42)),
    color: '#ffffff',
    letterSpacing: 3,
    lineHeight: 1.05,
    maxH: titleMaxH,
  });
  placed.node.transform.x = r2(M + Math.round((rand() - 0.5) * 8));
  const groupChildren = [placed.node];
  if (eyeNode) groupChildren.push(eyeNode);
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: M + 2,
      y: titleTop + placed.node.transform.h + 14,
      style: { ...subBase('#cbd5e1'), size: subSize, maxWidth: W - M * 2 },
    });
    groupChildren.push(subNode);
  }
  let dateRect = null;
  let metaCursor = contentTop + 2;
  const metaSize = Math.round(clamp(W * 0.018, 18, 28, 22));
  if (bits.issue) {
    const issueNode = makeText(measure, 'txt_issue', {
      role: 'issue',
      name: '期号',
      text: bits.issue,
      x: W - M,
      y: metaCursor,
      style: { ...monoBase('#94a3b8'), size: metaSize },
      align: 'right',
    });
    groupChildren.push(issueNode);
    metaCursor += issueNode.transform.h + 8;
  }
  if (bits.date) {
    const dateNode = makeText(measure, 'txt_date', {
      role: 'date',
      name: '日期',
      text: bits.date,
      x: W - M,
      y: metaCursor,
      style: { ...monoBase(input.accent || PALETTE.accent), size: metaSize },
      align: 'right',
    });
    dateRect = { ...dateNode.transform };
    groupChildren.push(dateNode);
  }
  // 标题块在可用区里垂直居中：避免底部留出一整块空白
  const availableBottom = footer ? footer.reservedTop : H - M;
  const blockBottomRaw = groupChildren.reduce((max, node) => Math.max(max, node.transform.y + node.transform.h), contentTop);
  const slack = availableBottom - blockBottomRaw;
  // 图窗下沿到眉标的空档压在 220px 以内，避免竖版出现大块悬浮留白
  const maxShift = Math.max(0, 220 - (contentTop - (winY + winH)));
  const shift = slack > 24 ? Math.min(Math.round(slack / 2), maxShift) : 0;
  if (shift) {
    for (const node of groupChildren) node.transform.y = r2(node.transform.y + shift);
    if (dateRect) dateRect.y = r2(dateRect.y + shift);
  }
  const blockBottom = blockBottomRaw + shift;
  // 标题块落位后按剩余高度重按页脚：把下段空白压到 260px 以内（水印吸掉多余留白）
  if (footer) {
    const remaining = H - M - blockBottom;
    const gapTarget = Math.round(clamp(remaining * 0.32, 96, 240, 240));
    const overhead = 2 + 14 + footer.noteBox.height + 10;
    const wmMaxH = Math.max(120, remaining - gapTarget - overhead);
    const wmBase = { ...titleBase(footer.accent), letterSpacing: 5, lineHeight: 1.0 };
    const chars = Array.from(footer.wmText);
    // 单行受画宽限制填不满竖版下段时按 2–3 行折行，让水印吃满可用高度
    let bestWm = null;
    for (const lineCount of [1, 2, 3]) {
      if (lineCount > chars.length) break;
      const per = Math.ceil(chars.length / lineCount);
      const text = lineCount === 1
        ? footer.wmText
        : Array.from({ length: Math.ceil(chars.length / per) }, (_, i) => chars.slice(i * per, (i + 1) * per).join('')).join('\n');
      const fit = ctx.fitText(text, wmBase, {
        maxW: W - M * 2,
        maxH: wmMaxH,
        startSize: Math.round(W * 0.26),
        minSize: 48,
        allowWrap: false,
      });
      if (!bestWm || fit.box.height > bestWm.fit.box.height) bestWm = { text, fit };
    }
    footer.wmText = bestWm.text;
    footer.wmFit = bestWm.fit;
    footer.wmY = H - M - bestWm.fit.box.height;
    footer.noteY = footer.wmY - 10 - footer.noteBox.height;
    footer.ruleY = footer.noteY - 14;
  }
  layers.push(...makeGroup('grp_title', '标题组 · 图窗下方独立标题区', groupChildren));

  if (footer) {
    const footerChildren = [
      makeShape('shp_footer_rule', {
        role: 'decor',
        name: '底部页脚线',
        kind: 'rect',
        x: M,
        y: footer.ruleY,
        w: W - M * 2,
        h: 2,
        style: { fill: '#ffffff', opacity: 0.22 },
      }),
      makeText(measure, 'txt_footer_note', {
        role: 'footer',
        name: '页脚说明',
        text: footer.noteText,
        x: M,
        y: footer.noteY,
        style: footer.noteStyle,
      }),
      makeText(measure, 'txt_brand_watermark', {
        role: 'seriesName',
        name: '底部品牌水印',
        text: footer.wmText,
        x: M,
        y: footer.wmY,
        style: { ...footer.wmFit.style, color: footer.accent, opacity: 0.12, letterSpacing: 5, lineHeight: 1.0 },
      }),
    ];
    layers.push(...makeGroup('grp_footer', '页脚组 · 品牌水印与说明', footerChildren));
  }

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: M, y: titleTop, w: W - M * 2, h: Math.max(placed.node.transform.h, 10) },
      image: winBox,
      info: { x: M, y: contentTop, w: W - M * 2, h: 60 },
      date: dateRect,
    },
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 04 活动信息分区：上图带 + 下方信息版块 ───────────── */

function buildInfoPartition(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed, images } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'infoPartition');
  const img = primaryImg;
  const isWide = W / H >= 1.3;
  const layers = [];

  // 先按实际信息量估算下方信息版块所需高度，再让图像带占满剩余空间
  const padX = M;
  const twoCol = W >= 900;
  const colGap = Math.round(clamp(W * 0.035, 24, 56, 40));
  const titleColW = Math.round(twoCol ? (W - padX * 2) * 0.63 : W - padX * 2);
  const metaColX = padX + titleColW + colGap;
  const metaColW = twoCol ? W - padX - metaColX : 0;

  const eyeSize = Math.round(clamp(W * 0.019, 18, 30, 22));
  const eyeText = bits.eyebrow || [bits.brand, bits.issue].filter(Boolean).join(' // ') || 'AUTO DESIGN';
  const eyeStyle = { ...monoBase('#0f766e'), size: eyeSize };
  const eyeBox = measure(eyeText, eyeStyle);

  const subSize = Math.round(clamp(W * 0.023, 20, 36, 28));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#334155'), size: subSize, maxWidth: titleColW }) : { width: 0, height: 0 };

  const titleStart = Math.round(clamp(Math.min(W * 0.105, H * 0.10), 76, 168, 116));
  const titleMin = Math.round(clamp(W * 0.042, 28, 60, 42));
  const titleProbe = ctx.fitText(
    bits.title,
    { ...titleBase('#121a26'), letterSpacing: 2, lineHeight: 1.06, align: 'left' },
    { maxW: titleColW, maxH: Math.round(H * 0.34), startSize: titleStart, minSize: titleMin, allowWrap: true }
  );
  const titleColH = eyeBox.height + 18 + titleProbe.box.height + (hasSub ? 16 + subBox.height : 0);

  const issueSize = Math.round(clamp(W * 0.028, 22, 44, 32));
  const dateSize = Math.round(clamp(W * 0.022, 20, 34, 26));
  const scanSize = Math.round(clamp(W * 0.016, 16, 24, 20));
  const metaRows = [];
  if (bits.issue) metaRows.push({ role: 'issue', name: '期号', text: bits.issue, color: '#121a26', size: issueSize, letterSpacing: 3 });
  if (bits.date) metaRows.push({ role: 'date', name: '日期', text: bits.date, color: '#b91c1c', size: dateSize, letterSpacing: 2 });
  if (bits.scanTag) metaRows.push({ role: 'seriesName', name: '扫描标', text: bits.scanTag, color: '#475569', size: scanSize, letterSpacing: 1 });
  const measuredMeta = metaRows.map((row) => ({ ...row, box: measure(row.text, { ...monoBase(row.color), size: row.size, letterSpacing: row.letterSpacing }) }));
  const metaH = measuredMeta.reduce((sum, row) => sum + row.box.height + 16, 0) - (measuredMeta.length ? 16 : 0);

  const padTop = Math.round(clamp(H * 0.032, 30, 70, 48));
  const padBottom = Math.round(clamp(H * 0.028, 26, 64, 42));
  const neededInfoH = padTop + Math.max(titleColH, metaH, 1) + padBottom;
  const infoH = Math.round(clamp(neededInfoH, Math.round(H * 0.235), Math.round(H * 0.42), neededInfoH));
  const bandH = H - infoH;
  const contentH = Math.max(titleColH, metaH);

  // 上方图像带
  const band = { x: 0, y: 0, w: W, h: bandH };
  const pick = chooseImageStyle(band, img, { regions, preferredZoom: isWide ? 1 : 1.04, focusX: 0.5, focusY: 0.5 });
  const imgStyle = { ...pick.style, fit: 'cover', brightness: 1.01, contrast: 1.03, saturation: 1.05 };
  const imageNode = makeImage('img_main', { role: 'background', name: '主图 · 上方图像带', asset: img, x: 0, y: 0, w: W, h: bandH, style: imgStyle });
  layers.push(imageNode);
  layers.push(
    makeShape('shp_band_rule', {
      role: 'decor',
      name: '信息分区压线',
      kind: 'rect',
      x: 0,
      y: bandH - 8,
      w: W,
      h: 8,
      style: { fill: input.accent || PALETTE.accent, opacity: 1 },
    })
  );

  // 下方浅色信息版块（高度随内容收缩）
  const infoY = bandH;
  layers.push(
    makeShape('shp_info_bg', {
      role: 'background',
      name: '信息版块底纸',
      kind: 'rect',
      x: 0,
      y: infoY,
      w: W,
      h: infoH,
      style: { fill: '#f1ebdf', opacity: 1 },
    })
  );

  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: eyeText,
    x: padX + 2,
    y: infoY + padTop,
    style: eyeStyle,
  });

  const titleTop = infoY + padTop + (eyeNode ? eyeNode.transform.h + 18 : 0);
  const bottomReserved = hasSub ? subBox.height + 16 : 0;
  const titleMaxH = Math.max(70, contentH - (eyeNode ? eyeNode.transform.h + 18 : 0) - bottomReserved);
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: padX,
    y: titleTop,
    w: titleColW,
    h: titleMaxH,
    startSize: titleStart,
    minSize: titleMin,
    color: '#121a26',
    letterSpacing: 2,
    lineHeight: 1.06,
    maxH: titleMaxH,
  });
  placed.node.transform.x = r2(padX + Math.round((rand() - 0.5) * 6));
  const titleChildren = [placed.node];
  if (eyeNode) titleChildren.push(eyeNode);
  if (hasSub) {
    titleChildren.push(
      makeText(measure, 'txt_subtitle', {
        role: 'subtitle',
        name: '副标题',
        text: bits.subtitle,
        x: padX + 2,
        y: titleTop + placed.node.transform.h + 16,
        style: { ...subBase('#334155'), size: subSize, maxWidth: titleColW },
      })
    );
  }
  layers.push(...makeGroup('grp_title', '标题组 · 信息分区主标题', titleChildren));

  // 右侧信息列：期号 / 日期 / 次要图（若有）/ 扫描标
  const infoChildren = [];
  let cursor = infoY + padTop;
  let dateRect = null;
  if (twoCol) {
    // 分隔线从内容顶端贯通到内容底部，不再按面板高度留半截
    layers.push(
      makeShape('shp_info_divider', {
        role: 'decor',
        name: '信息列竖线',
        kind: 'rect',
        x: padX + titleColW + Math.round(colGap / 2),
        y: infoY + padTop,
        w: 2,
        h: Math.max(24, infoH - padTop - padBottom),
        style: { fill: '#121a26', opacity: 0.18 },
      })
    );
  }
  for (const row of measuredMeta) {
    const node = makeText(measure, row.role === 'date' ? 'txt_date' : row.role === 'issue' ? 'txt_issue' : 'txt_scan', {
      role: row.role,
      name: row.name,
      text: row.text,
      x: twoCol ? metaColX : padX,
      y: cursor,
      style: { ...monoBase(row.color), size: row.size, letterSpacing: row.letterSpacing },
    });
    if (row.role === 'date') dateRect = { ...node.transform };
    infoChildren.push(node);
    cursor += node.transform.h + 16;
  }
  // 次要图（仅当输入含多张图）
  if (twoCol && images[1]) {
    const insetW = metaColW;
    const insetH = Math.min(Math.round(insetW * 0.52), Math.max(0, infoY + infoH - padBottom - cursor - 12));
    if (insetH >= 70) {
      infoChildren.push(
        makeImage('img_secondary', {
          role: 'secondary',
          name: '图二 · 信息列插图',
          asset: images[1],
          x: metaColX,
          y: cursor,
          w: insetW,
          h: insetH,
          style: { fit: 'cover', zoom: 1.04, offsetX: 0.5, offsetY: 0.5, radius: 12, borderColor: '#121a26', borderWidth: 2 },
        })
      );
      cursor += insetH + 16;
    }
  }
  if (infoChildren.length) {
    layers.push(...makeGroup('grp_info', '活动信息组 · 期号 / 日期 / 插图', infoChildren));
  }

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: padX, y: titleTop, w: titleColW, h: Math.max(placed.node.transform.h, 10) },
      image: band,
      info: { x: padX, y: infoY, w: W - padX * 2, h: infoH },
      date: dateRect,
    },
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 05 深色大字：暗场压图，标题成为第一视觉 ──────────── */

function buildDarkHeadline(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'darkHeadline');
  const img = primaryImg;
  const isWide = W / H >= 1.3;
  const layers = [];
  const frame = { x: 0, y: 0, w: W, h: H };
  const pick = chooseImageStyle(frame, img, { regions, preferredZoom: 1.08, focusX: 0.5, focusY: 0.42 });
  const imgStyle = { ...pick.style, fit: 'cover', brightness: 0.96, contrast: 1.08, saturation: 1.02 };
  layers.push(makeImage('img_main', { role: 'background', name: '主图 · 暗场背景', asset: img, x: 0, y: 0, w: W, h: H, style: imgStyle }));
  layers.push(
    makeShape('shp_scrim', {
      role: 'scrim',
      name: '深色压图蒙版',
      kind: 'rect',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fill: '#050a12', opacity: 0.62 },
    })
  );
  // 左侧强调色竖条
  layers.push(
    makeShape('shp_accent_bar', {
      role: 'decor',
      name: '左侧强调条',
      kind: 'rect',
      x: M,
      y: Math.round(H * 0.2),
      w: 10,
      h: Math.round(H * 0.48),
      style: { fill: input.accent || PALETTE.accent, radius: 5, opacity: 1 },
    })
  );

  const textX = M + 34;
  const textMaxW = Math.round(W * (isWide ? 0.6 : 0.86)) - 34;
  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: bits.eyebrow || 'DARK HEADLINE',
    x: textX,
    y: Math.round(H * 0.15),
    style: { ...monoBase(input.accent || PALETTE.accent), size: Math.round(clamp(W * 0.02, 18, 30, 24)) },
  });
  const titleTop = Math.round(H * (isWide ? 0.21 : 0.23));
  const subSize = Math.round(clamp(W * 0.026, 22, 40, 30));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#e2e8f0'), size: subSize, maxWidth: textMaxW }) : { width: 0, height: 0 };
  const footerSize = Math.round(clamp(W * 0.019, 18, 30, 22));
  const footerH = bits.issue || bits.date ? Math.round(footerSize * 1.5 + 20) : 0;
  const titleMaxH = Math.max(90, Math.round(H * 0.40) - (hasSub ? subBox.height + 24 : 0));
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: textX,
    y: titleTop,
    w: textMaxW,
    h: titleMaxH,
    startSize: Math.round(clamp(Math.min(W * 0.185, H * 0.16), 96, 250, 186)),
    minSize: Math.round(clamp(W * 0.055, 36, 84, 56)),
    color: '#ffffff',
    letterSpacing: 2,
    lineHeight: 1.0,
    maxH: titleMaxH,
  });
  placed.node.transform.x = r2(textX + Math.round((rand() - 0.5) * 8));
  const titleBottom = titleTop + placed.node.transform.h;
  const ruleY = titleBottom + 22;
  const ruleNode = makeShape('shp_headline_rule', {
    role: 'decor',
    name: '标题下划强调线',
    kind: 'rect',
    x: textX,
    y: ruleY,
    w: Math.round(Math.min(textMaxW, 240 + rand() * 80)),
    h: 7,
    style: { fill: input.accent || PALETTE.accent, radius: 3, opacity: 1 },
  });
  const groupChildren = [placed.node, ruleNode];
  if (eyeNode) groupChildren.push(eyeNode);
  let cursor = ruleY + 7 + 20;
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: textX,
      y: cursor,
      style: { ...subBase('#e2e8f0'), size: subSize, maxWidth: textMaxW },
    });
    groupChildren.push(subNode);
    cursor += subNode.transform.h + 18;
  }
  let dateRect = null;
  let footX = textX;
  const footY = Math.min(cursor, H - M - footerH);
  if (bits.issue) {
    const issueNode = makeText(measure, 'txt_issue', {
      role: 'issue',
      name: '期号',
      text: bits.issue,
      x: footX,
      y: footY,
      style: { ...monoBase('#f8fafc'), size: footerSize, opacity: 0.92 },
    });
    footX += issueNode.transform.w + 28;
    groupChildren.push(issueNode);
  }
  if (bits.date) {
    const dateNode = makeText(measure, 'txt_date', {
      role: 'date',
      name: '日期',
      text: bits.date,
      x: footX,
      y: footY,
      style: { ...monoBase(input.accent || PALETTE.accent), size: footerSize, opacity: 0.96 },
    });
    dateRect = { ...dateNode.transform };
    groupChildren.push(dateNode);
  }
  layers.push(...makeGroup('grp_title', '标题组 · 深色大字', groupChildren));

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: textX, y: titleTop, w: textMaxW, h: placed.node.transform.h + 80 },
      image: frame,
      info: { x: textX, y: H - M - 90, w: textMaxW, h: 80 },
      date: dateRect,
    },
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 06 横版信息构图：左侧信息栏 + 右侧横幅图窗（横向画幅专用） ── */

function buildLandscapeInfo(ctx) {
  const { W, H, M, input, primaryImg, regions, measure, seed, images } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'landscapeInfo');
  const img = primaryImg;
  const layers = [];
  const colW = Math.round(W * 0.42);
  const gap = Math.round(M * 0.7);

  layers.push(
    makeShape('shp_bg', {
      role: 'background',
      name: '信息栏深色底',
      kind: 'rect',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fill: '#0c1422', opacity: 1 },
    })
  );

  const imgX = colW + gap;
  const imgW = W - imgX - M;
  // 图窗比例贴合原图，避免 cover 裁切把边缘 HUD 控件切成残缺半圆
  const srcRatio = img.width / Math.max(1, img.height);
  const imgH = Math.round(clamp(imgW / Math.max(0.5, srcRatio), H * 0.36, H - M * 2, H * 0.68));
  const imgY = Math.round((H - imgH) / 2);
  const box = { x: imgX, y: imgY, w: imgW, h: imgH };
  const pick = chooseImageStyle(box, img, { regions, preferredZoom: 1, focusX: 0.5, focusY: 0.5 });
  const imgStyle = { ...pick.style, fit: 'cover', zoom: regions.length ? 1 : 1, radius: 20, borderColor: input.accent || PALETTE.accent, borderWidth: 4 };
  layers.push(makeImage('img_main', { role: 'main', name: '主图 · 右侧图窗', asset: img, x: imgX, y: imgY, w: imgW, h: imgH, style: imgStyle }));
  layers.push(
    makeShape('shp_img_rule', {
      role: 'decor',
      name: '图窗底部强调线',
      kind: 'rect',
      x: imgX,
      y: imgY + imgH + 18,
      w: Math.round(Math.min(imgW, 180 + rand() * 80)),
      h: 8,
      style: { fill: input.accent || PALETTE.accent, radius: 4, opacity: 1 },
    })
  );

  // 左侧信息栏
  const padX = M;
  const textW = colW - padX - Math.round(M * 0.6);
  const eyeSize = Math.round(clamp(W * 0.017, 18, 28, 22));
  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: bits.eyebrow || 'LANDSCAPE INFO',
    x: padX,
    y: Math.round(H * 0.12),
    style: { ...monoBase(input.accent || PALETTE.accent), size: eyeSize },
  });
  const titleTop = Math.round(H * 0.18);
  const subSize = Math.round(clamp(W * 0.019, 20, 32, 26));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#cbd5e1'), size: subSize, maxWidth: textW }) : { width: 0, height: 0 };
  const titleMaxH = Math.max(100, Math.round(H * 0.42) - (hasSub ? subBox.height + 20 : 0));
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: padX,
    y: titleTop,
    w: textW,
    h: titleMaxH,
    startSize: Math.round(clamp(colW * 0.27, 92, 220, 164)),
    minSize: Math.round(clamp(W * 0.04, 34, 70, 48)),
    color: '#ffffff',
    letterSpacing: 2,
    lineHeight: 1.04,
    maxH: titleMaxH,
    preferSingleLine: true,
  });
  placed.node.transform.x = r2(padX + Math.round((rand() - 0.5) * 6));
  const ruleY = titleTop + placed.node.transform.h + 22;
  const ruleNode = makeShape('shp_title_rule', {
    role: 'decor',
    name: '标题下划线',
    kind: 'rect',
    x: padX,
    y: ruleY,
    w: Math.round(Math.min(textW, 160 + rand() * 80)),
    h: 7,
    style: { fill: input.accent || PALETTE.accent, radius: 3, opacity: 1 },
  });
  const titleChildren = [placed.node, ruleNode];
  if (eyeNode) titleChildren.push(eyeNode);
  let cursor = ruleY + 7 + 20;
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: padX,
      y: cursor,
      style: { ...subBase('#cbd5e1'), size: subSize, maxWidth: textW },
    });
    titleChildren.push(subNode);
    cursor += subNode.transform.h + 18;
  }
  layers.push(...makeGroup('grp_title', '标题组 · 横版信息栏', titleChildren));

  // 左下信息行：期号 / 日期（无日期时不留空区），可选第二张图
  const infoChildren = [];
  let dateRect = null;
  const infoRows = [];
  if (bits.issue) infoRows.push({ value: bits.issue, color: '#f8fafc', size: Math.round(clamp(W * 0.022, 22, 38, 28)), role: 'issue', name: '期号' });
  if (bits.date) infoRows.push({ value: bits.date, color: input.accent || PALETTE.accent, size: Math.round(clamp(W * 0.026, 24, 44, 32)), role: 'date', name: '日期' });
  if (bits.scanTag) infoRows.push({ value: bits.scanTag, color: '#94a3b8', size: Math.round(clamp(W * 0.014, 16, 22, 18)), role: 'seriesName', name: '扫描标' });
  let infoY = Math.max(cursor, H - M - 150);
  const infoBottom = H - M;
  // 从下往上排，保证贴底且不侵入标题
  const measured = infoRows.map((row) => ({ ...row, box: measure(row.value, { ...monoBase(row.color), size: row.size }) }));
  const totalH = measured.reduce((s, r) => s + r.box.height + 12, 0) - (measured.length ? 12 : 0);
  infoY = Math.min(infoY, infoBottom - totalH);
  let y = infoY;
  measured.forEach((row, idx) => {
    const node = makeText(measure, idx === 0 ? (row.role === 'date' ? 'txt_date' : 'txt_issue') : `txt_meta_${idx}`, {
      role: row.role,
      name: row.name,
      text: row.value,
      x: padX,
      y,
      style: { ...monoBase(row.color), size: row.size },
    });
    if (row.role === 'date') dateRect = { ...node.transform };
    infoChildren.push(node);
    y += node.transform.h + 12;
  });
  if (images[1]) {
    const insetW = textW;
    const insetH = Math.min(130, Math.max(0, infoY - 16 - (Math.round(H * 0.3))));
    if (insetH >= 60) {
      infoChildren.push(
        makeImage('img_secondary', { role: 'secondary', name: '图二 · 信息栏插图', asset: images[1], x: padX, y: Math.round(H * 0.3), w: insetW, h: insetH, style: { fit: 'cover', zoom: 1.04, offsetX: 0.5, offsetY: 0.5, radius: 10, borderColor: '#334155', borderWidth: 2 } })
      );
    }
  }
  if (infoChildren.length) layers.push(...makeGroup('grp_info', '信息组 · 期号 / 日期', infoChildren));

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: padX, y: titleTop, w: textW, h: placed.node.transform.h + 70 },
      image: box,
      info: { x: padX, y: infoY, w: textW, h: Math.max(10, totalH) },
      date: dateRect,
    },
    framing: { ...imgStyle },
    coverClipReason: pick.possible ? null : pick.reason,
  };
}

/* ── 07 纯标题纸条：无人物 / 无截图时的保底版式 ────────── */

function buildTitlePaper(ctx) {
  const { W, H, M, input, measure, seed } = ctx;
  const bits = metaBits(ctx);
  const rand = seededRandom(seed, 'titlePaper');
  const layers = [];
  layers.push(
    makeShape('shp_bg', {
      role: 'background',
      name: '深色底',
      kind: 'rect',
      x: 0,
      y: 0,
      w: W,
      h: H,
      style: { fill: '#0c1422', opacity: 1 },
    })
  );
  const sheetX = Math.round(W * 0.10);
  const sheetY = Math.round(H * 0.13);
  const sheetW = W - sheetX * 2;
  const sheetH = Math.round(H * 0.68);
  layers.push(
    makeShape('shp_sheet', {
      role: 'paper',
      name: '标题纸条',
      kind: 'paper',
      x: sheetX,
      y: sheetY,
      w: sheetW,
      h: sheetH,
      style: { fill: PALETTE.paper, radius: 8, opacity: 0.98, shadow: '#000000', shadowBlur: 44, shadowY: 18 },
    })
  );
  layers.push(
    makeShape('shp_sheet_rule', {
      role: 'decor',
      name: '纸条顶部强调线',
      kind: 'rect',
      x: sheetX + Math.round(sheetW * 0.08),
      y: sheetY + Math.round(sheetH * 0.08),
      w: Math.round(sheetW * 0.18 + rand() * 24),
      h: 8,
      style: { fill: input.accent || PALETTE.accent, radius: 4, opacity: 1 },
    })
  );
  const padX = Math.round(sheetW * 0.085);
  const textX = sheetX + padX;
  const textW = sheetW - padX * 2;
  const eyeSize = Math.round(clamp(W * 0.021, 18, 30, 24));
  const eyeNode = metaLine(ctx, {
    nodeId: 'txt_kicker',
    role: 'kicker',
    name: '眉标',
    text: bits.eyebrow || 'TITLE PAPER',
    x: textX,
    y: sheetY + Math.round(sheetH * 0.16),
    style: { ...monoBase('#0f766e'), size: eyeSize },
  });
  const titleTop = sheetY + Math.round(sheetH * 0.26);
  const subSize = Math.round(clamp(W * 0.026, 22, 38, 30));
  const hasSub = !!bits.subtitle;
  const subBox = hasSub ? measure(bits.subtitle, { ...subBase('#334155'), size: subSize, maxWidth: textW }) : { width: 0, height: 0 };
  const bottomPad = Math.round(sheetH * 0.12);
  const footerParts = [bits.issue, bits.date].filter(Boolean).join('   ·   ');
  const footSize = Math.round(clamp(W * 0.021, 20, 32, 24));
  const footH = footerParts ? footSize * 1.5 + 24 : 0;
  const titleMaxH = Math.max(100, sheetY + sheetH - bottomPad - titleTop - (hasSub ? subBox.height + 20 : 0) - footH);
  const placed = placeTitle(ctx, {
    textId: 'txt_title',
    text: bits.title,
    x: textX,
    y: titleTop,
    w: textW,
    h: titleMaxH,
    startSize: Math.round(clamp(Math.min(W * 0.15, H * 0.12), 90, 220, 160)),
    minSize: Math.round(clamp(W * 0.05, 32, 72, 48)),
    color: '#121a26',
    letterSpacing: 3,
    lineHeight: 1.08,
    maxH: titleMaxH,
  });
  placed.node.transform.x = r2(textX + Math.round((rand() - 0.5) * 8));
  const titleChildren = [placed.node];
  if (eyeNode) titleChildren.push(eyeNode);
  let cursor = titleTop + placed.node.transform.h + 18;
  if (hasSub) {
    const subNode = makeText(measure, 'txt_subtitle', {
      role: 'subtitle',
      name: '副标题',
      text: bits.subtitle,
      x: textX,
      y: cursor,
      style: { ...subBase('#334155'), size: subSize, maxWidth: textW },
    });
    titleChildren.push(subNode);
    cursor += subNode.transform.h + 18;
  }
  let dateRect = null;
  let footX = textX;
  const footY = sheetY + sheetH - bottomPad - Math.round(footSize * 1.3);
  const footGap = Math.max(20, Math.round(footSize * 1.2));
  if (bits.issue) {
    const issueNode = makeText(measure, 'txt_issue', {
      role: 'issue',
      name: '期号',
      text: bits.issue,
      x: footX,
      y: footY,
      style: { ...monoBase('#121a26'), size: footSize, letterSpacing: 2 },
    });
    footX += issueNode.transform.w + footGap;
    titleChildren.push(issueNode);
  }
  if (bits.date) {
    const dateNode = makeText(measure, 'txt_date', {
      role: 'date',
      name: '日期',
      text: bits.date,
      x: footX,
      y: footY,
      style: { ...monoBase('#b91c1c'), size: footSize, letterSpacing: 2 },
    });
    dateRect = { ...dateNode.transform };
    titleChildren.push(dateNode);
  }
  layers.push(...makeGroup('grp_title', '标题组 · 纯标题纸条', titleChildren));

  return {
    layers,
    titleBox: { ...placed.node.transform },
    titleSize: placed.node.style.size,
    zones: {
      title: { x: textX, y: titleTop, w: textW, h: placed.node.transform.h },
      image: null,
      info: { x: textX, y: sheetY + Math.round(sheetH * 0.16), w: textW, h: sheetH - Math.round(sheetH * 0.16) },
      date: dateRect,
    },
    framing: {},
    coverClipReason: null,
  };
}

export const LAYOUT_DEFS = [
  {
    key: 'mistScene',
    label: '雾面大景',
    axes: { titleRegion: 'bottom', imageFraming: 'fullBleed', hierarchy: 'imageLed' },
    description: '全幅雾面大景铺底，底部纸条留白承载主标题。',
    tradeoff: '保留最多场景氛围；标题集中在底部纸条，缩小后先看到画面再读标题。',
    build: buildMistScene,
  },
  {
    key: 'topBanner',
    label: '顶部标题条',
    axes: { titleRegion: 'top', imageFraming: 'band', hierarchy: 'typeLed' },
    description: '顶部浅色标题条先读标题，下方整幅图带展开。',
    tradeoff: '标题优先、层级清楚；图带高度受标题条挤压，宽幅主体在窄竖画幅更易被裁切。',
    build: buildTopBanner,
  },
  {
    key: 'landscapeWindow',
    label: '横向图窗',
    axes: { titleRegion: 'bottom', imageFraming: 'window', hierarchy: 'typeLed' },
    description: '横向图窗完整收纳宽幅主体，标题独立置于下方暗场。',
    tradeoff: '不改动原图取景、最适合宽幅/带主体保护区的截图；画面占比小于全幅。',
    build: buildLandscapeWindow,
  },
  {
    key: 'infoPartition',
    label: '活动信息分区',
    axes: { titleRegion: 'bottom', imageFraming: 'band', hierarchy: 'infoLed' },
    description: '上方图像带 + 下方活动信息分区，期号与日期各占其位。',
    tradeoff: '信息最完整、适合活动与版本公告；缺日期时自动收起日期区，整体更偏海报。',
    build: buildInfoPartition,
    applyWhen: () => true,
  },
  {
    key: 'darkHeadline',
    label: '深色大字',
    axes: { titleRegion: 'left', imageFraming: 'fullBleed', hierarchy: 'typeLed' },
    description: '暗场大字压在图面左侧，主标题成为第一视觉。',
    tradeoff: '标题冲击力最强、缩略图辨识度高；压暗后会牺牲部分原图细节。',
    build: buildDarkHeadline,
  },
  {
    key: 'landscapeInfo',
    label: '横版信息构图',
    axes: { titleRegion: 'left', imageFraming: 'sideWindow', hierarchy: 'infoLed' },
    description: '左侧信息栏承载标题/期号/日期，右侧横幅图窗保留主体。',
    tradeoff: '横版专用，信息与画面左右分工；竖版画幅不适用。',
    build: buildLandscapeInfo,
    applyWhen: (W, H) => W / H >= 1.3,
    notApplicableReason: '横版信息构图仅用于横向画幅（宽高比 ≥ 1.3）',
  },
];

export const TITLE_PAPER_LAYOUT = {
  key: 'titlePaper',
  label: '纯标题纸条',
  axes: { titleRegion: 'center', imageFraming: 'none', hierarchy: 'typeLed' },
  description: '无人物/无截图时仅用标题纸条：大字标题与期号日期承载整版。',
  tradeoff: '没有截图也能起稿，留白充分；不展示任何图片。',
  build: buildTitlePaper,
};

export {
  buildMistScene,
  buildTopBanner,
  buildLandscapeWindow,
  buildInfoPartition,
  buildDarkHeadline,
  buildLandscapeInfo,
  buildTitlePaper,
  titleBase,
  subBase,
  monoBase,
  metaBits,
  placeTitle,
  metaLine,
};
