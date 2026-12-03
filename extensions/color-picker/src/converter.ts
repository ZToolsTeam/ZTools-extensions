import { LocalStorage, getDeclarativeBridge, getLocale } from "@ztools/declarative-ui";

const CONVERTER_MESSAGES: Record<string, {
  paletteCorrupted: string;
  historyCorrupted: string;
  upgradeZtoolsPalette: string;
  paletteLimitExceeded: string;
  previewLargeText: string;
  previewBodyText: string;
  errScreenRecordingPerm: string;
  errScreenPickerUnavailable: string;
  errColorPickerFailed: string;
}> = {
  "zh-CN": {
    paletteCorrupted: "调色板数据损坏，原数据已保留，请先恢复数据后重试",
    historyCorrupted: "取色历史数据损坏，原数据已保留",
    upgradeZtoolsPalette: "请升级 ZTools 以安全保存调色板",
    paletteLimitExceeded: "调色板最多保存 100 个颜色，请先删除一些",
    previewLargeText: "大字 Aa 24px",
    previewBodyText: "正文示例 The quick brown fox 0123",
    errScreenRecordingPerm: "需要开启屏幕录制权限才能使用屏幕吸管取色",
    errScreenPickerUnavailable: "当前平台或环境暂不支持屏幕吸管取色",
    errColorPickerFailed: "无法从宿主获取屏幕像素颜色"
  },
  "en-US": {
    paletteCorrupted: "Palette data is corrupted; original data was preserved. Please restore it before retrying.",
    historyCorrupted: "Pick history data is corrupted; original data was preserved.",
    upgradeZtoolsPalette: "Please upgrade ZTools to safely save palettes",
    paletteLimitExceeded: "Palette can store up to 100 colors; please remove some first",
    previewLargeText: "Large Aa 24px",
    previewBodyText: "Body sample The quick brown fox 0123",
    errScreenRecordingPerm: "Screen Recording permission is required to pick screen colors",
    errScreenPickerUnavailable: "Screen eyedropper is not available in this environment",
    errColorPickerFailed: "Failed to read screen pixel color from host"
  }
};

function converterStrings() {
  const locale = getLocale();
  return CONVERTER_MESSAGES[locale] ?? CONVERTER_MESSAGES["en-US"];
}

export interface RGB {
  r: number;
  g: number;
  b: number;
  a?: number; // 0..1
}

export interface HSL {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export interface HSV {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

export interface CMYK {
  c: number;
  m: number;
  y: number;
  k: number;
}

export interface WcagRating {
  contrastOnWhite: number; // e.g. 3.45:1
  contrastOnBlack: number; // e.g. 6.12:1
  whiteRating: "AAA" | "AA" | "AA Large" | "Fail";
  blackRating: "AAA" | "AA" | "AA Large" | "Fail";
  recommendedText: "white" | "black";
}

export interface ColorHarmonies {
  complementary: string; // +180°
  analogous: [string, string]; // -30°, +30°
  triadic: [string, string]; // +120°, +240°
  splitComplementary: [string, string]; // +150°, +210°
  tetradic: [string, string, string]; // +90°, +180°, +270°
  monochromatic: string[]; // 亮度阶梯渐变
}

export interface ColorConversionResult {
  hex: string;
  hex8: string;
  /** 透明度 0..1 */
  alpha: number;
  /** 透明度不足 FF（8 位）时为 true，各写法改用带透明度的形式 */
  hasAlpha: boolean;
  /** 由 OKLCH 换算时超出 sRGB 色域、已逐通道裁剪 */
  outOfGamut: boolean;
  rgb: RGB;
  hsl: HSL;
  hsv: HSV;
  cmyk: CMYK;
  cssRgb: string;
  cssRgba: string;
  cssHsl: string;
  cssHsla: string;
  cssHsv: string;
  cssCmyk: string;
  cssVar: string;
  wcag: WcagRating;
  harmonies: ColorHarmonies;
  isValid: boolean;
}

export interface SavedColorItem {
  id: string;
  name: string;
  hex: string;
  savedAt: string;
}

const PALETTE_STORAGE_KEY = "color_picker_palette";

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#FFFFFF",
  red: "#FF0000",
  green: "#00FF00",
  blue: "#0000FF",
  yellow: "#FFFF00",
  cyan: "#00FFFF",
  magenta: "#FF00FF",
  gray: "#808080",
  grey: "#808080",
  orange: "#FFA500",
  purple: "#800080",
  pink: "#FFC0CB",
  indigo: "#4B0082",
  gold: "#FFD700"
};

/**
 * 规范化 Hex 字符串 (支持 3 位、4 位、6 位、8 位)
 */
export function normalizeHex(hex: string): string {
  let clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    clean = clean.split("").map((c) => c + c).join("");
  } else if (clean.length === 4) {
    clean = clean.split("").map((c) => c + c).join("");
  }

  if (clean.length === 8 && /^[0-9a-fA-F]{8}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }

  if (!/^[0-9a-fA-F]{6}$/.test(clean.slice(0, 6))) {
    return "#000000";
  }
  return `#${clean.slice(0, 6).toUpperCase()}`;
}

export function hexToRgb(hex: string): RGB {
  const norm = normalizeHex(hex).slice(1);
  const r = parseInt(norm.substring(0, 2), 16) || 0;
  const g = parseInt(norm.substring(2, 4), 16) || 0;
  const b = parseInt(norm.substring(4, 6), 16) || 0;
  if (norm.length === 8) {
    const a = parseInt(norm.substring(6, 8), 16) / 255;
    return { r, g, b, a };
  }
  return { r, g, b };
}

export function rgbToHex(rgb: RGB): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clamp(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

export function rgbToHsl(rgb: RGB): HSL {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100)
  };
}

export function hslToRgb(hsl: HSL): RGB {
  const h = hsl.h / 360;
  const s = hsl.s / 100;
  const l = hsl.l / 100;

  let r = l;
  let g = l;
  let b = l;

  if (s !== 0) {
    const hue2rgb = (p: number, q: number, t: number) => {
      let v = t;
      if (v < 0) v += 1;
      if (v > 1) v -= 1;
      if (v < 1 / 6) return p + (q - p) * 6 * v;
      if (v < 1 / 2) return q;
      if (v < 2 / 3) return p + (q - p) * (2 / 3 - v) * 6;
      return p;
    };

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;

    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }

  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255)
  };
}

export function rgbToHsv(rgb: RGB): HSV {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const v = max;
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;

  if (max !== min) {
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    v: Math.round(v * 100)
  };
}

export function hsvToRgb(hsv: HSV): RGB {
  const h = (hsv.h % 360) / 60;
  const s = hsv.s / 100;
  const v = hsv.v / 100;

  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;

  let r = 0, g = 0, b = 0;
  if (h >= 0 && h < 1) { r = c; g = x; b = 0; }
  else if (h >= 1 && h < 2) { r = x; g = c; b = 0; }
  else if (h >= 2 && h < 3) { r = 0; g = c; b = x; }
  else if (h >= 3 && h < 4) { r = 0; g = x; b = c; }
  else if (h >= 4 && h < 5) { r = x; g = 0; b = c; }
  else if (h >= 5 && h < 6) { r = c; g = 0; b = x; }

  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255)
  };
}

export function rgbToCmyk(rgb: RGB): CMYK {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;

  const k = 1 - Math.max(r, g, b);
  if (k === 1) {
    return { c: 0, m: 0, y: 0, k: 100 };
  }

  const c = (1 - r - k) / (1 - k);
  const m = (1 - g - k) / (1 - k);
  const y = (1 - b - k) / (1 - k);

  return {
    c: Math.round(c * 100),
    m: Math.round(m * 100),
    y: Math.round(y * 100),
    k: Math.round(k * 100)
  };
}

export function cmykToRgb(cmyk: CMYK): RGB {
  const c = cmyk.c / 100;
  const m = cmyk.m / 100;
  const y = cmyk.y / 100;
  const k = cmyk.k / 100;

  const r = Math.round(255 * (1 - c) * (1 - k));
  const g = Math.round(255 * (1 - m) * (1 - k));
  const b = Math.round(255 * (1 - y) * (1 - k));

  return { r, g, b };
}

// WCAG 2.1 对比度与相对亮度计算
function getLuminance(rgb: RGB): number {
  const sRgb = [rgb.r, rgb.g, rgb.b].map((val) => {
    const s = Math.max(0, Math.min(255, val)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * sRgb[0] + 0.7152 * sRgb[1] + 0.0722 * sRgb[2];
}

export function calculateContrast(rgb1: RGB, rgb2: RGB): number {
  const l1 = getLuminance(rgb1);
  const l2 = getLuminance(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

export function evaluateRating(ratio: number): "AAA" | "AA" | "AA Large" | "Fail" {
  if (ratio >= 7.0) return "AAA";
  if (ratio >= 4.5) return "AA";
  if (ratio >= 3.0) return "AA Large";
  return "Fail";
}

export function calculateWcag(rgb: RGB): WcagRating {
  const white = { r: 255, g: 255, b: 255 };
  const black = { r: 0, g: 0, b: 0 };

  const contrastOnWhite = calculateContrast(rgb, white);
  const contrastOnBlack = calculateContrast(rgb, black);

  return {
    contrastOnWhite,
    contrastOnBlack,
    whiteRating: evaluateRating(contrastOnWhite),
    blackRating: evaluateRating(contrastOnBlack),
    recommendedText: contrastOnBlack >= contrastOnWhite ? "black" : "white"
  };
}

/**
 * 产生专业配色方案 (互补色、类似色、三色、分裂互补色、单色阶梯)
 */
export function generateHarmonies(rgb: RGB): ColorHarmonies {
  const hsl = rgbToHsl(rgb);
  const wrap = (deg: number) => (deg + 360) % 360;

  const toHexFromHue = (hue: number, s = hsl.s, l = hsl.l) =>
    rgbToHex(hslToRgb({ h: wrap(hue), s, l }));

  return {
    complementary: toHexFromHue(hsl.h + 180),
    analogous: [toHexFromHue(hsl.h - 30), toHexFromHue(hsl.h + 30)],
    triadic: [toHexFromHue(hsl.h + 120), toHexFromHue(hsl.h + 240)],
    splitComplementary: [toHexFromHue(hsl.h + 150), toHexFromHue(hsl.h + 210)],
    tetradic: [toHexFromHue(hsl.h + 90), toHexFromHue(hsl.h + 180), toHexFromHue(hsl.h + 270)],
    monochromatic: [
      toHexFromHue(hsl.h, hsl.s, Math.max(10, hsl.l - 25)),
      toHexFromHue(hsl.h, hsl.s, Math.max(15, hsl.l - 12)),
      toHexFromHue(hsl.h, hsl.s, Math.min(85, hsl.l + 12)),
      toHexFromHue(hsl.h, hsl.s, Math.min(95, hsl.l + 25))
    ]
  };
}

/** 外部输入的透明度：非有限数按不透明处理，其余裁剪到 0..1 */
function clampAlpha(a: number | undefined): number {
  return typeof a === "number" && Number.isFinite(a) ? Math.max(0, Math.min(1, a)) : 1;
}

/** 透明度 → 8 位字节（00..FF） */
function alphaToByte(a: number | undefined): number {
  return Math.round(clampAlpha(a) * 255);
}

/** 8 位透明度字节 → 0..1，取能还原同一字节的最短小数（0x80 → 0.5，0x81 → 0.506） */
function alphaFromByte(byte: number): number {
  for (const digits of [2, 3]) {
    const v = Number((byte / 255).toFixed(digits));
    if (Math.round(v * 255) === byte) return v;
  }
  return byte / 255;
}

/** CSS 写法里的透明度数值，最多 3 位小数 */
function formatAlpha(a: number | undefined): string {
  return String(Number(clampAlpha(a).toFixed(3)));
}

/**
 * 由 sRGB（含透明度）统一生成全部写法。
 * hsl / hsv 传入时沿用用户输入的值（避免取整后再反算出偏差），否则从 rgb 计算。
 */
function buildResult(rgbIn: RGB, opts: { hsl?: HSL; hsv?: HSV; outOfGamut?: boolean; isValid?: boolean } = {}): ColorConversionResult {
  const rgb: RGB = { r: rgbIn.r, g: rgbIn.g, b: rgbIn.b, a: clampAlpha(rgbIn.a) };
  const alphaByte = alphaToByte(rgb.a);
  const hasAlpha = alphaByte < 255;
  const hex = rgbToHex(rgb);
  const hex8 = `${hex}${alphaByte.toString(16).padStart(2, "0").toUpperCase()}`;
  const hsl = opts.hsl ?? rgbToHsl(rgb);
  const hsv = opts.hsv ?? rgbToHsv(rgb);
  const cmyk = rgbToCmyk(rgb);
  const a = formatAlpha(rgb.a);
  return {
    hex,
    hex8,
    alpha: rgb.a as number,
    hasAlpha,
    outOfGamut: Boolean(opts.outOfGamut),
    rgb,
    hsl,
    hsv,
    cmyk,
    cssRgb: `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`,
    cssRgba: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a})`,
    cssHsl: `hsl(${hsl.h}, ${hsl.s}%, ${hsl.l}%)`,
    cssHsla: `hsla(${hsl.h}, ${hsl.s}%, ${hsl.l}%, ${a})`,
    cssHsv: `hsv(${hsv.h}, ${hsv.s}%, ${hsv.v}%)`,
    cssCmyk: `cmyk(${cmyk.c}%, ${cmyk.m}%, ${cmyk.y}%, ${cmyk.k}%)`,
    cssVar: `--color-primary: ${hasAlpha ? hex8 : hex};`,
    wcag: calculateWcag(rgb),
    harmonies: generateHarmonies(rgb),
    isValid: opts.isValid !== false
  };
}

/**
 * OKLCH → sRGB（Björn Ottosson 的 OKLab 逆变换，与 rgbToOklch 互逆）
 * l: 0..1，c: ≥0，h: 角度。超出 sRGB 色域时逐通道裁剪，并以 outOfGamut 标出（误差超过半个 8 位色阶才算超出）。
 */
export function oklchToRgb(l: number, c: number, h: number): { rgb: RGB; outOfGamut: boolean } {
  const hr = (h * Math.PI) / 180;
  const A = c * Math.cos(hr);
  const B = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * A + 0.2158037573 * B;
  const m_ = l - 0.1055613458 * A - 0.0638541728 * B;
  const s_ = l - 0.0894841775 * A - 1.291485548 * B;
  const L3 = l_ * l_ * l_, M3 = m_ * m_ * m_, S3 = s_ * s_ * s_;
  const linear = [
    4.0767416621 * L3 - 3.3077115913 * M3 + 0.2309699292 * S3,
    -1.2684380046 * L3 + 2.6097574011 * M3 - 0.3413193965 * S3,
    -0.0041960863 * L3 - 0.7034186147 * M3 + 1.707614701 * S3
  ];
  let outOfGamut = false;
  const [r, g, b] = linear.map((x) => {
    const enc = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
    const v = enc * 255;
    if (!Number.isFinite(v) || v < -0.5 || v > 255.5) outOfGamut = true;
    return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
  });
  return { rgb: { r, g, b }, outOfGamut };
}

const NUM = "[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)";
const SEP = "(?:\\s*,\\s*|\\s+)";
const OKLCH_RE = new RegExp(
  `^oklch\\(\\s*(${NUM})(%?)${SEP}(${NUM})(%?)${SEP}(?:(${NUM})(?:deg)?|none)(?:\\s*\\/\\s*(${NUM})(%?))?\\s*\\)$`,
  "i"
);
const CMYK_RE = new RegExp(`^cmyk\\(\\s*(${NUM})%?${SEP}(${NUM})%?${SEP}(${NUM})%?${SEP}(${NUM})%?\\s*\\)$`, "i");

/**
 * 智能色彩解析器 (支持 HEX, RGB, RGBA, HSL, HSLA, HSV, OKLCH, CMYK 以及常用命名色彩)
 */
export function parseColor(input: string): ColorConversionResult {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();

  // 0. 命名颜色支持
  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, lower)) {
    return parseColor(NAMED_COLORS[lower]);
  }

  // 1. HEX 匹配 (#RGB, #RGBA, #RRGGBB, #RRGGBBAA)
  if (/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) {
    const hex = normalizeHex(trimmed);
    const rgb = hexToRgb(hex);
    if (hex.length === 9) rgb.a = alphaFromByte(parseInt(hex.slice(7, 9), 16));
    return buildResult(rgb);
  }

  // 2. RGB 匹配 (rgb(r, g, b) 或 rgba(r, g, b, a))
  const rgbMatch = trimmed.match(/^rgba?\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    return buildResult({
      r: Math.max(0, Math.min(255, parseInt(rgbMatch[1], 10))),
      g: Math.max(0, Math.min(255, parseInt(rgbMatch[2], 10))),
      b: Math.max(0, Math.min(255, parseInt(rgbMatch[3], 10))),
      a: rgbMatch[4] !== undefined ? parseFloat(rgbMatch[4]) : 1
    });
  }

  // 3. HSL 匹配 (hsl(h, s%, l%) 或 hsla(h, s%, l%, a))
  const hslMatch = trimmed.match(/^hsla?\(\s*(-?\d+)\s*,\s*(-?\d+)%?\s*,\s*(-?\d+)%?(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (hslMatch) {
    const hsl: HSL = {
      h: ((parseInt(hslMatch[1], 10) % 360) + 360) % 360,
      s: Math.max(0, Math.min(100, parseInt(hslMatch[2], 10))),
      l: Math.max(0, Math.min(100, parseInt(hslMatch[3], 10)))
    };
    const rgb = hslToRgb(hsl);
    rgb.a = hslMatch[4] !== undefined ? parseFloat(hslMatch[4]) : 1;
    return buildResult(rgb, { hsl });
  }

  // 4. HSV 匹配 (hsv(h, s%, v%))
  const hsvMatch = trimmed.match(/^hsv\(?\s*(-?\d+)\s*,\s*(-?\d+)%?\s*,\s*(-?\d+)%?\)?/i);
  if (hsvMatch) {
    const hsv: HSV = {
      h: ((parseInt(hsvMatch[1], 10) % 360) + 360) % 360,
      s: Math.max(0, Math.min(100, parseInt(hsvMatch[2], 10))),
      v: Math.max(0, Math.min(100, parseInt(hsvMatch[3], 10)))
    };
    return buildResult(hsvToRgb(hsv));
  }

  // 5. OKLCH 匹配（CSS Color 4：oklch(L C H [/ A])，L 为 0..1 或百分比，C 的 100% = 0.4，H 可为 none）
  const oklchMatch = trimmed.match(OKLCH_RE);
  if (oklchMatch) {
    const lRaw = parseFloat(oklchMatch[1]);
    const cRaw = parseFloat(oklchMatch[3]);
    const l = Math.max(0, Math.min(1, oklchMatch[2] ? lRaw / 100 : lRaw));
    const c = Math.max(0, oklchMatch[4] ? (cRaw / 100) * 0.4 : cRaw);
    const h = oklchMatch[5] !== undefined ? ((parseFloat(oklchMatch[5]) % 360) + 360) % 360 : 0;
    const { rgb, outOfGamut } = oklchToRgb(l, c, h);
    if (oklchMatch[6] !== undefined) {
      const aRaw = parseFloat(oklchMatch[6]);
      rgb.a = oklchMatch[7] ? aRaw / 100 : aRaw;
    }
    return buildResult(rgb, { outOfGamut });
  }

  // 6. CMYK 匹配（cmyk(c%, m%, y%, k%)，数值按 0..100 计）
  const cmykMatch = trimmed.match(CMYK_RE);
  if (cmykMatch) {
    const pct = (v: string) => Math.max(0, Math.min(100, parseFloat(v)));
    return buildResult(cmykToRgb({ c: pct(cmykMatch[1]), m: pct(cmykMatch[2]), y: pct(cmykMatch[3]), k: pct(cmykMatch[4]) }));
  }

  // 默认 Fallback
  return buildResult(hexToRgb("#0A84FF"), { isValid: false });
}

/**
 * 产生一个包含色块的 SVG Data URL 用于在虚拟 Detail Markdown 中渲染
 */
export function generateColorSwatchSvg(hex: string, width = 360, height = 120): string {
  const norm = normalizeHex(hex);
  const solid = norm.slice(0, 7);
  const alphaByte = norm.length === 9 ? parseInt(norm.slice(7, 9), 16) : 255;
  const alpha = alphaByte / 255;
  const label = alphaByte < 255 ? norm : solid;
  const rgb = hexToRgb(solid);
  // 半透明色按叠在浅色棋盘格上的效果选文字颜色
  const shown: RGB = {
    r: rgb.r * alpha + 238 * (1 - alpha),
    g: rgb.g * alpha + 238 * (1 - alpha),
    b: rgb.b * alpha + 238 * (1 - alpha)
  };
  const textColor = calculateWcag(shown).recommendedText === "white" ? "#FFFFFF" : "#000000";
  // 半透明时在色块下面垫一层灰白棋盘格，透明度一眼可见
  const checker = alphaByte < 255
    ? `<defs><pattern id="checker" width="16" height="16" patternUnits="userSpaceOnUse"><rect width="16" height="16" fill="#FFFFFF"/><rect width="8" height="8" fill="#DDDDDD"/><rect x="8" y="8" width="8" height="8" fill="#DDDDDD"/></pattern></defs>
    <rect width="${width}" height="${height}" rx="12" fill="url(#checker)"/>`
    : "";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    ${checker}<rect width="${width}" height="${height}" rx="12" fill="${solid}" fill-opacity="${Number(alpha.toFixed(3))}"/>
    <text x="${width / 2}" y="${height / 2 + 7}" fill="${textColor}" font-size="22" font-family="monospace" text-anchor="middle" font-weight="bold">${label}</text>
  </svg>`;
  // 括号也要编码：url(#checker) 里的「)」会提前结束 Markdown 图片链接
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg).replace(/\(/g, "%28").replace(/\)/g, "%29")}`;
}

/**
 * sRGB → OKLCH（Björn Ottosson 的 OKLab 定义，CSS Color 4 同款）
 * 返回 CSS 写法，例如 oklch(62.8% 0.2577 29.23)
 */
export function rgbToOklch(rgb: RGB): { l: number; c: number; h: number; css: string } {
  const lin = (v: number) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  const r = lin(rgb.r), g = lin(rgb.g), b = lin(rgb.b);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const c = Math.sqrt(A * A + B * B);
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  const lp = Math.round(L * 10000) / 100;
  const cr = Math.round(c * 10000) / 10000;
  // 无彩色（灰阶）时色相没有意义，按 CSS 规范写 none
  const hr = cr < 0.0002 ? "none" : String(Math.round(h * 100) / 100);
  // 半透明时按 CSS Color 4 写法追加「/ 透明度」
  const alpha = alphaToByte(rgb.a) < 255 ? ` / ${formatAlpha(rgb.a)}` : "";
  return { l: lp, c: cr, h: cr < 0.0002 ? 0 : Math.round(h * 100) / 100, css: `oklch(${lp}% ${cr} ${hr}${alpha})` };
}

/**
 * 调色板 LocalStorage 持久化操作
 */
function sanitizePalette(list: unknown): SavedColorItem[] {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.some(c => !c || typeof c.id !== "string" || !c.id || typeof c.name !== "string" ||
      typeof c.savedAt !== "string" || typeof c.hex !== "string" || !/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test(c.hex)) ||
      new Set(list.map(c => c.id)).size !== list.length) throw new Error(converterStrings().paletteCorrupted);
  return list;
}

async function changePalette(update: (current: SavedColorItem[]) => SavedColorItem[]): Promise<SavedColorItem[]> {
  if (typeof LocalStorage.updateItem !== "function") throw new Error(converterStrings().upgradeZtoolsPalette);
  return LocalStorage.updateItem(PALETTE_STORAGE_KEY, raw => update(sanitizePalette(raw)));
}

/** 读取调色板；存储读失败时抛错（写入前必须用这个，避免读失败后把空列表覆盖回去） */
async function loadPaletteStrict(): Promise<SavedColorItem[]> {
  return sanitizePalette(await LocalStorage.getItem<SavedColorItem[]>(PALETTE_STORAGE_KEY));
}

export async function getSavedPalette(): Promise<SavedColorItem[]> {
  return loadPaletteStrict();
}

/** 调色板里的颜色：不透明存 6 位 HEX，半透明存 8 位 HEX（保留透明度） */
function paletteHex(hex: string): string {
  const norm = normalizeHex(hex);
  return norm.length === 9 && !norm.endsWith("FF") ? norm : norm.slice(0, 7);
}

export async function saveColorToPalette(name: string, hex: string): Promise<SavedColorItem[]> {
  const newItem: SavedColorItem = {
    id: `color_${globalThis.crypto.randomUUID()}`,
    name: name || hex,
    hex: paletteHex(hex),
    savedAt: new Date().toLocaleString(getLocale())
  };

  return changePalette(current => {
    const rest = current.filter(c => c.hex !== newItem.hex);
    if (rest.length >= 100) throw new Error(converterStrings().paletteLimitExceeded);
    return [newItem, ...rest];
  });
}

export async function clearPalette(): Promise<void> {
  await changePalette(() => []);
}

export async function removeFromPalette(id: string): Promise<SavedColorItem[]> {
  return changePalette(current => current.filter(c => c.id !== id));
}

export const convertColor = parseColor;


/**
 * 把「前景色 背景色」拆成两段颜色写法。
 * 括号内的空格与逗号不拆（rgb(10, 132, 255)），括号外的空白、逗号、斜杠、竖线以及 on / vs / 和 / 与 / 对 都视为分隔。
 */
export function splitColorInputs(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of String(input || "")) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s,，/|;；]/.test(ch)) {
      if (current) parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current) parts.push(current);
  return parts.filter((part) => !/^(on|vs|和|与|对)$/i.test(part));
}

/** 对比度预览图：背景色上用前景色写一行正文与一行大字（均按不透明颜色绘制） */
export function generateContrastPreviewSvg(foregroundHex: string, backgroundHex: string, width = 360, height = 120): string {
  const s = converterStrings();
  const fg = normalizeHex(foregroundHex).slice(0, 7);
  const bg = normalizeHex(backgroundHex).slice(0, 7);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" rx="12" fill="${bg}" stroke="#888888" stroke-opacity="0.35"/>
    <text x="20" y="50" fill="${fg}" font-size="28" font-weight="bold" font-family="sans-serif">${s.previewLargeText}</text>
    <text x="20" y="88" fill="${fg}" font-size="15" font-family="sans-serif">${s.previewBodyText}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg).replace(/\(/g, "%28").replace(/\)/g, "%29")}`;
}

export interface ColorScaleStep {
  step: 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950;
  hex: string;
}

const SCALE_STOPS: ReadonlyArray<{ step: ColorScaleStep["step"]; targetL: number; chromaFactor: number }> = [
  { step: 50, targetL: 0.97, chromaFactor: 0.16 },
  { step: 100, targetL: 0.93, chromaFactor: 0.30 },
  { step: 200, targetL: 0.86, chromaFactor: 0.50 },
  { step: 300, targetL: 0.77, chromaFactor: 0.72 },
  { step: 400, targetL: 0.68, chromaFactor: 0.90 },
  { step: 500, targetL: 0.60, chromaFactor: 1.0 },
  { step: 600, targetL: 0.52, chromaFactor: 0.96 },
  { step: 700, targetL: 0.44, chromaFactor: 0.86 },
  { step: 800, targetL: 0.36, chromaFactor: 0.72 },
  { step: 900, targetL: 0.28, chromaFactor: 0.58 },
  { step: 950, targetL: 0.20, chromaFactor: 0.44 }
];

/**
 * 基于 OKLCH 亮度曲线生成 50–950 11 级色阶（500 精确保留原色 HEX）
 */
export function generateColorScale(rgb: RGB): ColorScaleStep[] {
  const baseHex = rgbToHex(rgb);
  const oklch = rgbToOklch(rgb);
  const baseC = oklch.c;
  const baseH = oklch.h;

  return SCALE_STOPS.map(({ step, targetL, chromaFactor }) => {
    if (step === 500) {
      return { step, hex: baseHex };
    }
    const { rgb: stepRgb } = oklchToRgb(targetL, baseC * chromaFactor, baseH);
    return { step, hex: rgbToHex(stepRgb) };
  });
}

/**
 * 生成完整 50–950 CSS 变量代码块
 */
export function generateCssScaleVariables(color: ColorConversionResult, scale?: ColorScaleStep[]): string {
  const steps = scale ?? generateColorScale(color.rgb);
  const baseValue = color.hasAlpha ? color.hex8 : color.hex;
  const lines = [
    ":root {",
    `  --color-primary: ${baseValue};`,
    ...steps.map((s) => `  --color-primary-${s.step}: ${s.hex};`),
    "}"
  ];
  return lines.join("\n");
}

/**
 * 当对比度未达目标标准（默认 WCAG AA 4.5:1）时，沿亮度方向寻找最接近的合规色
 */
export function suggestAccessibleColor(
  fg: RGB,
  bg: RGB,
  targetRatio = 4.5
): { hex: string; ratio: number } | null {
  if (calculateContrast(fg, bg) >= targetRatio) return null;
  const bgLum = getLuminance(bg);
  const hsl = rgbToHsl(fg);
  // 背景偏亮则往暗处找，背景偏暗则往亮处找
  const step = bgLum > 0.5 ? -1 : 1;
  for (let l = hsl.l; l >= 0 && l <= 100; l += step) {
    const candidate = hslToRgb({ h: hsl.h, s: hsl.s, l });
    const ratio = calculateContrast(candidate, bg);
    if (ratio >= targetRatio) {
      return { hex: rgbToHex(candidate), ratio };
    }
  }
  const fallback: RGB = bgLum > 0.5 ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
  return { hex: rgbToHex(fallback), ratio: calculateContrast(fallback, bg) };
}

export interface PickedColorResult {
  hex: string;
  rgb: RGB;
  hsl: HSL;
  hsv: HSV;
  x: number;
  y: number;
  source: "native";
  pickedAt: number;
}

interface RawColorPayload {
  permissionDenied?: boolean;
  cancelled?: boolean;
  canceled?: boolean;
  error?: string;
  ok?: boolean;
  hex?: unknown;
  color?: unknown;
  r?: unknown;
  g?: unknown;
  b?: unknown;
  rgb?: { r?: unknown; g?: unknown; b?: unknown };
  x?: unknown;
  y?: unknown;
}

interface TransportResponse {
  ok: boolean;
  data?: RawColorPayload;
  error?: string;
  errorCode?: string;
}

type TransportMethodFn = (payload: unknown) => Promise<unknown>;

interface HostTransportOverride {
  transport?: {
    call?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
    methods?: Record<string, TransportMethodFn>;
  };
  [method: string]: unknown;
}

let hostIpcSeq = 1;

function nextIpcMessageId(method: string): string {
  hostIpcSeq = (hostIpcSeq + 1) % 1_000_000;
  return `${method.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 24)}_${Date.now()}_${hostIpcSeq}`;
}

function asColorPayload(value: unknown): RawColorPayload | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as RawColorPayload)
    : undefined;
}

function unwrapTransportPayload(raw: unknown): TransportResponse {
  if (raw === null || raw === undefined) {
    return { ok: false, error: "EMPTY_IPC_RESPONSE", errorCode: "EMPTY_IPC_RESPONSE" };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: true, data: { hex: raw } };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.success === false) {
    const errObj = rec.error as { message?: unknown; code?: unknown } | string | undefined;
    const errMsg =
      typeof errObj === "object" && errObj !== null
        ? String(errObj.message || errObj.code || "IPC_CALL_FAILED")
        : String(errObj || "IPC_CALL_FAILED");
    const errorCode =
      typeof rec.errorCode === "string"
        ? rec.errorCode
        : typeof errObj === "object" && errObj !== null && typeof errObj.code === "string"
          ? errObj.code
          : undefined;
    return { ok: false, error: errMsg, ...(errorCode ? { errorCode } : {}) };
  }
  const firstLayer = "data" in rec && rec.data !== undefined ? rec.data : rec;
  if (firstLayer && typeof firstLayer === "object" && !Array.isArray(firstLayer)) {
    const inner = firstLayer as Record<string, unknown>;
    if (inner.success === false) {
      const errObj = inner.error as { message?: unknown; code?: unknown } | string | undefined;
      const errMsg =
        typeof errObj === "object" && errObj !== null
          ? String(errObj.message || errObj.code || "IPC_INNER_FAILED")
          : String(errObj || "IPC_INNER_FAILED");
      return { ok: false, error: errMsg };
    }
    if ("data" in inner && inner.data !== undefined) {
      return { ok: true, data: asColorPayload(inner.data) };
    }
    return { ok: true, data: asColorPayload(inner) };
  }
  return { ok: true, data: asColorPayload(firstLayer) };
}

function getWindowTransport(): {
  methods?: Record<string, TransportMethodFn>;
  call?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
} | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __ztoolsElectron?: { transport?: { methods?: Record<string, TransportMethodFn> } };
    ztools?: {
      transport?: {
        methods?: Record<string, TransportMethodFn>;
        call?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
      };
    };
  };
  const methods = w.__ztoolsElectron?.transport?.methods || w.ztools?.transport?.methods;
  const call = w.ztools?.transport?.call;
  if (!methods && typeof call !== "function") return null;
  return { methods, call };
}

async function callScreenTransport(
  method: string,
  params: Record<string, unknown>,
  hostOverride?: HostTransportOverride
): Promise<TransportResponse> {
  if (hostOverride) {
    const directFn = hostOverride[method];
    if (typeof directFn === "function") {
      try {
        const res = await (directFn as TransportMethodFn)(params);
        return unwrapTransportPayload(res);
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (typeof hostOverride.transport?.call === "function") {
      try {
        const res = await hostOverride.transport.call(method, params);
        return unwrapTransportPayload(res);
      } catch (err: unknown) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: "METHOD_NOT_AVAILABLE" };
  }

  const transport = getWindowTransport();
  if (!transport) {
    return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: "METHOD_NOT_AVAILABLE" };
  }
  const fn = transport.methods?.[method];
  if (typeof fn === "function") {
    try {
      const res = await fn({ messageId: nextIpcMessageId(method), params });
      return unwrapTransportPayload(res);
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (typeof transport.call === "function") {
    try {
      const res = await transport.call(method, params);
      return unwrapTransportPayload(res);
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: "METHOD_NOT_AVAILABLE" };
}

export function isScreenRecordingPermissionError(err: unknown, data?: RawColorPayload): boolean {
  if (data?.permissionDenied) return true;
  const rec =
    err && typeof err === "object"
      ? (err as { code?: unknown; errorCode?: unknown; details?: { hostCode?: unknown } })
      : null;
  const code = typeof rec?.errorCode === "string" ? rec.errorCode : typeof rec?.code === "string" ? rec.code : "";
  const hostCode = typeof rec?.details?.hostCode === "string" ? rec.details.hostCode : "";
  if (
    code === "SCREEN_RECORDING_PERMISSION_DENIED" ||
    hostCode === "SCREEN_RECORDING_PERMISSION_DENIED" ||
    code === "PERMISSION_DENIED"
  ) {
    return true;
  }
  const errText = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (
    errText.includes("SCREEN_RECORDING") ||
    errText.includes("TCC") ||
    errText.includes("Screen Recording")
  ) {
    return true;
  }
  if (!code && !hostCode) {
    // i18n-allow: legacy host fallback
    return errText.includes("屏幕录制");
  }
  return false;
}

function throwIfPermissionError(errText: string, data?: RawColorPayload): void {
  if (isScreenRecordingPermissionError(errText, data)) {
    const permErr = new Error(converterStrings().errScreenRecordingPerm) as Error & { code?: string };
    permErr.code = "SCREEN_RECORDING_PERMISSION_DENIED";
    throw permErr;
  }
}

function createAbortError(): Error {
  const err = new Error("Screen color pick cancelled");
  err.name = "AbortError";
  return err;
}

function buildPickedColorResultFromRaw(
  raw: unknown,
  fallbackX = 0,
  fallbackY = 0
): PickedColorResult | null {
  if (!raw) return null;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = parseColor(raw.trim());
    if (parsed.isValid) {
      return {
        hex: parsed.hex,
        rgb: { r: parsed.rgb.r, g: parsed.rgb.g, b: parsed.rgb.b },
        hsl: parsed.hsl,
        hsv: parsed.hsv,
        x: fallbackX,
        y: fallbackY,
        source: "native",
        pickedAt: Date.now()
      };
    }
  }
  const obj = asColorPayload(raw);
  if (!obj) return null;
  let hexStr = typeof obj.hex === "string" ? obj.hex : typeof obj.color === "string" ? obj.color : "";
  if (!hexStr && typeof obj.r === "number" && typeof obj.g === "number" && typeof obj.b === "number") {
    hexStr = rgbToHex({ r: obj.r, g: obj.g, b: obj.b });
  } else if (
    !hexStr &&
    obj.rgb &&
    typeof obj.rgb.r === "number" &&
    typeof obj.rgb.g === "number" &&
    typeof obj.rgb.b === "number"
  ) {
    hexStr = rgbToHex({ r: obj.rgb.r, g: obj.rgb.g, b: obj.rgb.b });
  }
  if (!hexStr) return null;
  const parsed = parseColor(hexStr);
  if (!parsed.isValid) return null;
  return {
    hex: parsed.hex,
    rgb: { r: parsed.rgb.r, g: parsed.rgb.g, b: parsed.rgb.b },
    hsl: parsed.hsl,
    hsv: parsed.hsv,
    x: typeof obj.x === "number" ? obj.x : fallbackX,
    y: typeof obj.y === "number" ? obj.y : fallbackY,
    source: "native",
    pickedAt: Date.now()
  };
}

/**
 * 真实屏幕吸管取色（Win/macOS 双端统一，彻底移除 simulated 假色值）：
 * 1. 优先调用宿主 Declarative Bridge 的 pickScreenColor（原生像素放大镜吸管）
 * 2. 其次走真实 Electron Transport：screen_get_cursor_pos + ColorPickerPlugin.pickScreenPixel / screen_pick_color / screen_capture
 * 3. 当前环境不支持时诚实抛出 SCREEN_PICKER_UNAVAILABLE，绝不造假色值
 */
export async function pickScreenColor(hostOverride?: unknown): Promise<PickedColorResult> {
  const override = hostOverride && typeof hostOverride === "object" ? (hostOverride as HostTransportOverride) : undefined;
  const bridge = getDeclarativeBridge() as { pickScreenColor?: () => Promise<unknown> } | undefined;

  if (!override && bridge && typeof bridge.pickScreenColor === "function") {
    const res = await bridge.pickScreenColor();
    const resObj = asColorPayload(res);
    if (resObj?.cancelled || resObj?.canceled) {
      throw createAbortError();
    }
    throwIfPermissionError(String(resObj?.error || ""), resObj);
    const picked = buildPickedColorResultFromRaw(res);
    if (picked) return picked;
    throw new Error(String(resObj?.error || converterStrings().errColorPickerFailed));
  }

  const hasTransport = Boolean(override || getWindowTransport());
  if (!hasTransport) {
    const unavailable = new Error(converterStrings().errScreenPickerUnavailable) as Error & { code?: string };
    unavailable.code = "SCREEN_PICKER_UNAVAILABLE";
    throw unavailable;
  }

  const cursorRes = await callScreenTransport("screen_get_cursor_pos", {}, override);
  const cursorX = typeof cursorRes.data?.x === "number" ? cursorRes.data.x : 0;
  const cursorY = typeof cursorRes.data?.y === "number" ? cursorRes.data.y : 0;

  const dllRes = await callScreenTransport(
    "dllplugin_call",
    { plugin: "ColorPickerPlugin", func: "pickScreenPixel", params: { x: cursorX, y: cursorY } },
    override
  );
  throwIfPermissionError(String(dllRes.error || dllRes.data?.error || ""), dllRes.data);
  if (dllRes.ok && dllRes.data?.ok !== false) {
    const picked = buildPickedColorResultFromRaw(dllRes.data, cursorX, cursorY);
    if (picked) return picked;
  }

  const pickRes = await callScreenTransport("screen_pick_color", { x: cursorX, y: cursorY }, override);
  throwIfPermissionError(String(pickRes.error || pickRes.data?.error || ""), pickRes.data);
  if (pickRes.ok && pickRes.data?.ok !== false) {
    const picked = buildPickedColorResultFromRaw(pickRes.data, cursorX, cursorY);
    if (picked) return picked;
  }

  const capRes = await callScreenTransport(
    "screen_capture",
    { mode: "color", x: cursorX, y: cursorY },
    override
  );
  throwIfPermissionError(String(capRes.error || capRes.data?.error || ""), capRes.data);
  if (capRes.ok && capRes.data?.ok !== false) {
    const picked = buildPickedColorResultFromRaw(capRes.data, cursorX, cursorY);
    if (picked) return picked;
  }

  const allUnavailable =
    dllRes.errorCode === "METHOD_NOT_AVAILABLE" &&
    pickRes.errorCode === "METHOD_NOT_AVAILABLE" &&
    capRes.errorCode === "METHOD_NOT_AVAILABLE";

  if (allUnavailable) {
    const unavailable = new Error(converterStrings().errScreenPickerUnavailable) as Error & { code?: string };
    unavailable.code = "SCREEN_PICKER_UNAVAILABLE";
    throw unavailable;
  }

  const errMsg = dllRes.error || pickRes.error || capRes.error || converterStrings().errColorPickerFailed;
  throw new Error(errMsg);
}

const HISTORY_STORAGE_KEY = "color_picker_history";

function sanitizeHistory(list: unknown): PickedColorResult[] {
  if (list === undefined || list === null) return [];
  if (
    !Array.isArray(list) ||
    list.some(
      (item) =>
        !item ||
        typeof item !== "object" ||
        typeof (item as PickedColorResult).hex !== "string" ||
        !/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test((item as PickedColorResult).hex)
    )
  ) {
    throw new Error(converterStrings().historyCorrupted);
  }
  return list as PickedColorResult[];
}

export async function getColorHistory(): Promise<PickedColorResult[]> {
  return sanitizeHistory(await LocalStorage.getItem<PickedColorResult[]>(HISTORY_STORAGE_KEY));
}

export async function saveColorHistory(item: PickedColorResult): Promise<PickedColorResult[]> {
  const normalizedHex = paletteHex(item.hex);
  const entry: PickedColorResult = { ...item, hex: normalizedHex, source: "native" };
  if (typeof LocalStorage.updateItem === "function") {
    return LocalStorage.updateItem<PickedColorResult[]>(HISTORY_STORAGE_KEY, (raw) => {
      const current = sanitizeHistory(raw);
      return [entry, ...current.filter((c) => c.hex !== normalizedHex)].slice(0, 30);
    });
  }
  const current = await getColorHistory();
  const updated = [entry, ...current.filter((c) => c.hex !== normalizedHex)].slice(0, 30);
  await LocalStorage.setItem(HISTORY_STORAGE_KEY, updated);
  return updated;
}

export async function clearColorHistory(): Promise<void> {
  if (typeof LocalStorage.updateItem === "function") {
    await LocalStorage.updateItem<PickedColorResult[]>(HISTORY_STORAGE_KEY, () => []);
    return;
  }
  await LocalStorage.removeItem(HISTORY_STORAGE_KEY);
}
