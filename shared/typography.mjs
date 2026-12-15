// 阶段 03：专业排印与标题字效的共享约定（浏览器端与服务端共用）
//
// - 字体目录 FONT_CATALOG：font 字段存字体 key；缺字体时按 fallback 预览并在图层上标记。
// - 文字样式扩展：scaleX / scaleY / skew / vertical / stagger / maxWidth / maxHeight / fxSeed /
//   plateId / platePadX / platePadY / fx（六种字形轮廓受限字效）。
// - 六种字效：gradient（渐变）、halftone（网点）、scan（扫描纹）、ink（破墨）、
//   knockout（局部镂空）、stroke（独立描边），全部参数与种子随节点保存。

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clamp = (value, min, max, fallback) => Math.min(max, Math.max(min, num(value, fallback)));
const hexColor = (value, fallback) =>
  /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? String(value) : fallback;

export const DEFAULT_DISPLAY_STACK =
  '"Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
export const DEFAULT_MONO_STACK =
  '"Noto Sans Mono CJK SC", "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';
export const DEFAULT_SERIF_STACK =
  '"Noto Serif CJK SC", "Songti SC", "Source Han Serif SC", Georgia, serif';
export const DEFAULT_COMPACT_STACK =
  '"Nimbus Sans Narrow", "Arial Narrow", "Noto Sans CJK SC", "PingFang SC", sans-serif';

export const FONT_CATALOG = {
  display: {
    key: 'display',
    label: '展示黑体（默认）',
    shortLabel: '展示黑体',
    stack: DEFAULT_DISPLAY_STACK,
    strict: false,
    fallback: 'display',
  },
  serif: {
    key: 'serif',
    label: '宋体 / 衬线（思源宋体）',
    shortLabel: '宋体衬线',
    stack: DEFAULT_SERIF_STACK,
    strict: false,
    fallback: 'display',
  },
  mono: {
    key: 'mono',
    label: '等宽 / 工业体',
    shortLabel: '等宽工业',
    stack: DEFAULT_MONO_STACK,
    strict: false,
    fallback: 'display',
  },
  compact: {
    key: 'compact',
    label: '紧凑黑体（窄体西文 + 黑体中文）',
    shortLabel: '紧凑黑体',
    stack: DEFAULT_COMPACT_STACK,
    strict: false,
    fallback: 'display',
  },
  ruizi: {
    key: 'ruizi',
    label: '锐字真言体（缺字体演示）',
    shortLabel: '锐字真言体',
    requiredFamily: 'RuiZiZhenYan',
    stack: '"RuiZiZhenYan", "锐字真言体", sans-serif',
    strict: true,
    fallback: 'display',
  },
};

export const FONT_KEYS = Object.keys(FONT_CATALOG);

/** 需要真实检测是否安装的字体（其余字体走系统回退栈，始终视为可用）。 */
export function isStrictFont(key) {
  return !!FONT_CATALOG[key]?.strict;
}

export function normalizeFontKey(value) {
  return typeof value === 'string' && FONT_CATALOG[value] ? value : 'display';
}

/** 给定缺失字体集合（或检测函数），解析实际绘制用的字体与替代字体说明。 */
export function resolveFont(fontKey, isMissing = null) {
  const key = normalizeFontKey(fontKey);
  const entry = FONT_CATALOG[key];
  let missing = false;
  if (entry.strict) {
    if (typeof isMissing === 'function') missing = !!isMissing(key);
    else if (isMissing instanceof Set) missing = isMissing.has(key);
    else missing = true; // 非浏览器环境默认把 strict 字体视为缺失，便于纯 Node 验收
  }
  if (!missing) {
    return {
      key,
      label: entry.label,
      family: entry.stack,
      missing: false,
      fallbackKey: null,
      fallbackLabel: null,
      requiredFamily: entry.requiredFamily || null,
    };
  }
  const fb = FONT_CATALOG[entry.fallback] || FONT_CATALOG.display;
  return {
    key,
    label: entry.label,
    family: fb.stack,
    missing: true,
    fallbackKey: fb.key,
    fallbackLabel: fb.label,
    requiredFamily: entry.requiredFamily || null,
  };
}

/** 浏览器端字体可用性探测（缓存）；非浏览器环境默认 strict 字体缺失。 */
const availabilityCache = new Map();
export function detectFontMissing(key) {
  const entry = FONT_CATALOG[key];
  if (!entry || !entry.strict) return false;
  if (availabilityCache.has(key)) return availabilityCache.get(key);
  let missing = true;
  try {
    const doc = globalThis.document;
    if (typeof doc !== 'undefined' && doc.createElement) {
      // 与等宽回退字体做宽度对比：宽度一致说明系统里没有该字体
      const c = doc.createElement('canvas');
      const cctx = c.getContext('2d');
      if (cctx) {
        const sample = '极北雪岛 VOL.09';
        cctx.font = '48px monospace';
        const base = cctx.measureText(sample).width;
        cctx.font = `48px "${entry.requiredFamily}", monospace`;
        const probe = cctx.measureText(sample).width;
        missing = Math.abs(probe - base) < 0.5;
      }
    }
  } catch {
    missing = true;
  }
  availabilityCache.set(key, missing);
  return missing;
}

export function clearFontAvailabilityCache() {
  availabilityCache.clear();
}

/* ── 文字样式扩展字段规范化 ───────────────────────────── */

export function normalizeTextFx(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const g = src.gradient && typeof src.gradient === 'object' ? src.gradient : {};
  const h = src.halftone && typeof src.halftone === 'object' ? src.halftone : {};
  const s = src.scan && typeof src.scan === 'object' ? src.scan : {};
  const i = src.ink && typeof src.ink === 'object' ? src.ink : {};
  const k = src.knockout && typeof src.knockout === 'object' ? src.knockout : {};
  const st = src.stroke && typeof src.stroke === 'object' ? src.stroke : {};
  return {
    gradient: {
      on: g.on === true,
      from: hexColor(g.from, '#ffd166'),
      to: hexColor(g.to, '#ff4d6d'),
      angle: clamp(g.angle, 0, 360, 0),
    },
    halftone: {
      on: h.on === true,
      color: hexColor(h.color, '#ffffff'),
      // 默认网点在 240px 缩略图下仍能看出颗粒，而不是糊成噪点
      size: clamp(h.size, 3, 60, 10),
      angle: clamp(h.angle, 0, 180, 45),
    },
    scan: {
      on: s.on === true,
      color: hexColor(s.color, '#0b1220'),
      gap: clamp(s.gap, 2, 40, 8),
      thickness: clamp(s.thickness, 0.5, 30, 3),
      angle: clamp(s.angle, 0, 180, 0),
    },
    ink: {
      on: i.on === true,
      strength: clamp(i.strength, 0, 1, 0.55),
    },
    knockout: {
      on: k.on === true,
      shape: ['band', 'circle', 'slash'].includes(k.shape) ? k.shape : 'band',
      // 默认镂空带取字高 6%–10%，只切一条细缝，不切断主横画仍可读
      size: clamp(k.size, 3, 100, 8),
      pos: clamp(k.pos, 0, 100, 50),
      angle: clamp(k.angle, -90, 90, 32),
    },
    stroke: {
      on: st.on === true,
      // 默认用深墨描边（约为字高 4% 宽），与浅色填充明度差 ≥30%
      color: hexColor(st.color, '#0b1420'),
      width: clamp(st.width, 0, 40, 6),
      mode: st.mode === 'center' ? 'center' : 'outside',
    },
  };
}

/** 文字节点相对阶段 02 新增的排印 / 字效 / 底板字段。 */
export function normalizeTypographyFields(src) {
  const raw = src && typeof src === 'object' ? src : {};
  const fxSeedNum = Number(raw.fxSeed);
  const hasSeed = raw.fxSeed !== null && raw.fxSeed !== undefined && raw.fxSeed !== '' && Number.isFinite(fxSeedNum);
  return {
    font: normalizeFontKey(raw.font),
    scaleX: clamp(raw.scaleX, 0.5, 2.5, 1),
    scaleY: clamp(raw.scaleY, 0.5, 2.5, 1),
    skew: clamp(raw.skew, -30, 30, 0),
    vertical: raw.vertical === true,
    stagger: clamp(raw.stagger, 0, 200, 0),
    maxWidth: clamp(raw.maxWidth, 0, 4000, 0),
    maxHeight: clamp(raw.maxHeight, 0, 4000, 0),
    fxSeed: hasSeed ? Math.round(clamp(fxSeedNum, 0, 999999, 0)) : null,
    plateId: typeof raw.plateId === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{2,63}$/.test(raw.plateId) ? raw.plateId : null,
    platePadX: clamp(raw.platePadX, 0, 240, 32),
    platePadY: clamp(raw.platePadY, 0, 240, 24),
    fx: normalizeTextFx(raw.fx),
  };
}

/** 落盘的实测字框与溢出标记（由浏览器测量后写回，服务端仅校验范围）。 */
export function normalizeTextMeasure(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const width = Math.round(clamp(raw.width, 0, 20000, 0) * 100) / 100;
  const height = Math.round(clamp(raw.height, 0, 20000, 0) * 100) / 100;
  return {
    width,
    height,
    lines: Math.round(clamp(raw.lines, 0, 500, 0)),
    manualBreaks: Math.round(clamp(raw.manualBreaks, 0, 500, 0)),
    wrapped: raw.wrapped === true,
    emptyTrimmed: raw.emptyTrimmed === true,
    vertical: raw.vertical === true,
    missingFont: raw.missingFont === true,
    fontKey: normalizeFontKey(raw.fontKey || raw.font),
    fallbackKey: raw.fallbackKey ? normalizeFontKey(raw.fallbackKey) : null,
    fxSeed: Number.isFinite(Number(raw.fxSeed)) ? Math.round(clamp(raw.fxSeed, 0, 999999, 0)) : null,
    overflow: raw.overflow === true,
  };
}

/* ── 字效随机种子与纯函数哈希 ─────────────────────────── */

export function hashSeed32(input) {
  const str = String(input ?? '');
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}

/** 字效种子：优先节点 fxSeed，否则由稿件 seed + nodeId 确定性推导。 */
export function effectiveFxSeed(style, globalSeed, nodeId) {
  const own = Number(style?.fxSeed);
  if (style?.fxSeed !== null && style?.fxSeed !== undefined && Number.isFinite(own)) {
    return Math.abs(Math.round(own)) % 1000000;
  }
  return (hashSeed32(`${globalSeed ?? 2026}:${nodeId || 'node'}`) % 900000) + 1000;
}

export const FX_LABELS = {
  gradient: '渐变',
  halftone: '网点',
  scan: '扫描纹',
  ink: '破墨',
  knockout: '局部镂空',
  stroke: '独立描边',
};

export const FX_KEYS = Object.keys(FX_LABELS);
