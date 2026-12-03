/**
 * ZTools Base64 图片编解码核心业务逻辑 (纯函数)
 */

import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";

export const MAXIMUM_BASE64_BYTES = 16 * 1024 * 1024; // 16 MiB

export type Base64ImageFormat = "png" | "jpg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "avif";

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ParsedImageResult {
  valid: boolean;
  error?: string;
  format?: Base64ImageFormat;
  mimeType?: string;
  width?: number;
  height?: number;
  dimensionsText?: string;
  byteLength?: number;
  formattedSize?: string;
  base64Length?: number;
  formattedBase64Size?: string;
  expansionRatio?: number;
  expansionPercent?: string;
  encoded?: string;
  urlSafeBase64?: string;
  dataUri?: string;
  svgUtf8DataUri?: string;
  formattedSvgUtf8Size?: string;
  markdown?: string;
  html?: string;
  cssBackground?: string;
  previewSnippet?: string;
}

const MIME_TYPES: Record<Base64ImageFormat, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif"
};

const DATA_URI_REGEX = /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml|bmp|x-icon|vnd\.microsoft\.icon|avif);base64,/i;

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return bytesToBase64(bytes);
}

/** 将标准 Base64 转换为 RFC 4648 URL-Safe Base64（无尾部 '=' 填充） */
export function toUrlSafeBase64(standardBase64: string): string {
  return standardBase64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 将标准或 URL-Safe Base64 归一化为标准 Base64（补齐 '=' 填充）；非法字符返回 null */
export function normalizeBase64Input(raw: string): string | null {
  const clean = raw.replace(/[ \t\r\n]/g, "");
  if (!clean) return null;
  const hasStd = /[+/]/.test(clean);
  const hasUrlSafe = /[-_]/.test(clean);
  if (hasStd && hasUrlSafe) return null;
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) return null;
  const converted = hasUrlSafe ? clean.replace(/-/g, "+").replace(/_/g, "/") : clean;
  const rem = converted.length % 4;
  if (rem === 1) return null;
  if (rem === 0) return converted;
  if (converted.includes("=")) return null;
  return converted + "=".repeat(4 - rem);
}

/** 将 SVG 源码编码为可读且更紧凑的 UTF-8 Data URI */
export function encodeSvgToUtf8DataUri(svgText: string): string {
  const compact = svgText.trim().replace(/\r\n/g, "\n");
  const encoded = encodeURIComponent(compact)
    .replace(/%20/g, " ")
    .replace(/%3D/g, "=")
    .replace(/%3A/g, ":")
    .replace(/%2F/g, "/");
  return `data:image/svg+xml;utf8,${encoded}`;
}

/** 计算 Base64 编码相对原始二进制字节的体积膨胀比 */
export function calculateExpansionMetrics(rawBytes: number, base64Length: number): {
  expansionRatio: number;
  expansionPercent: string;
} {
  if (rawBytes <= 0) {
    return { expansionRatio: 0, expansionPercent: "0.0%" };
  }
  const ratio = base64Length / rawBytes;
  const delta = ((base64Length - rawBytes) / rawBytes) * 100;
  const sign = delta >= 0 ? "+" : "";
  return {
    expansionRatio: Number(ratio.toFixed(2)),
    expansionPercent: `${sign}${delta.toFixed(1)}%`
  };
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readInt32LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
}

function parseSvgDimensions(svgText: string): ImageDimensions | undefined {
  const rootMatch = svgText.match(/<svg\b([^>]*)>/i);
  if (!rootMatch) return undefined;
  const attrs = rootMatch[1];
  const widthMatch = attrs.match(/\bwidth\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*["']\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*["']/i);
  if (widthMatch && heightMatch) {
    const width = Math.round(Number(widthMatch[1]));
    const height = Math.round(Number(heightMatch[1]));
    if (width > 0 && height > 0) return { width, height };
  }
  const viewBoxMatch = attrs.match(/\bviewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)\s*["']/i);
  if (viewBoxMatch) {
    const width = Math.round(Number(viewBoxMatch[1]));
    const height = Math.round(Number(viewBoxMatch[2]));
    if (width > 0 && height > 0) return { width, height };
  }
  return undefined;
}

/** 从图片原始字节头解析真实像素宽高（纯函数，无外部依赖） */
export function parseImageDimensions(bytes: Uint8Array, format: Base64ImageFormat): ImageDimensions | undefined {
  if (format === "png" && bytes.length >= 24) {
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  if (format === "gif" && bytes.length >= 10) {
    const width = readUint16LE(bytes, 6);
    const height = readUint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  if (format === "bmp" && bytes.length >= 26) {
    const width = Math.abs(readInt32LE(bytes, 18));
    const height = Math.abs(readInt32LE(bytes, 22));
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  if (format === "ico" && bytes.length >= 8) {
    const width = bytes[6] === 0 ? 256 : bytes[6];
    const height = bytes[7] === 0 ? 256 : bytes[7];
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  if (format === "jpg" && bytes.length >= 4) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      // 跳过无载荷标记 (SOI, EOI, RST0-RST7, TEM)
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (offset + 1 >= bytes.length) break;
      const segmentLength = readUint16BE(bytes, offset);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;
      // SOF0 / SOF1 / SOF2 / SOF3 / SOF5-SOF7 / SOF9-SOF11 / SOF13-SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 6 < bytes.length) {
        const height = readUint16BE(bytes, offset + 3);
        const width = readUint16BE(bytes, offset + 5);
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      offset += segmentLength;
    }
    return undefined;
  }

  if (format === "webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(...bytes.subarray(12, 16));
    if (chunk === "VP8 " && bytes.length >= 30) {
      const width = readUint16LE(bytes, 26) & 0x3fff;
      const height = readUint16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    if (chunk === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    return undefined;
  }

  if (format === "svg") {
    try {
      const svgText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return parseSvgDimensions(svgText);
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function detectImageFormat(bytes: Uint8Array): Base64ImageFormat | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10
  ) {
    return "png";
  }

  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return "jpg";
  }

  if (bytes.length >= 6) {
    const sig = String.fromCharCode(...bytes.subarray(0, 6));
    if (sig === "GIF87a" || sig === "GIF89a") return "gif";
  }

  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP"
  ) {
    return "webp";
  }

  if (bytes.length >= 6 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return "bmp";
  }

  if (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    (bytes[2] === 0x01 || bytes[2] === 0x02) &&
    bytes[3] === 0x00
  ) {
    return "ico";
  }

  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp" &&
    (String.fromCharCode(...bytes.subarray(8, 12)) === "avif" ||
      String.fromCharCode(...bytes.subarray(8, 12)) === "avis")
  ) {
    return "avif";
  }

  // 检测 SVG 文本标签
  try {
    if (isSvgSource(new TextDecoder("utf-8", { fatal: true }).decode(bytes))) {
      return "svg";
    }
  } catch {
    // 非 UTF-8 字节不能是 SVG
  }

  return undefined;
}

/** SVG 根元素前允许出现的前导：XML 声明 / 处理指令、注释、DOCTYPE（可带内部子集 [...]） */
const SVG_PROLOG_PART = /(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\b[^>[]*(?:\[[\s\S]*?\])?[^>]*>)\s*/iy;
const SVG_ROOT = /<svg[\s/>]/iy;

/**
 * 判断文本是否是 SVG 文档：跳过 BOM、空白、XML 声明、注释与 DOCTYPE 后，以 <svg 根元素开头（忽略大小写）。
 * 选择文件的格式识别与输入框里的 SVG 源码判断共用这一个函数。
 */
export function isSvgSource(text: string): boolean {
  if (!text) return false;
  let pos = 0;
  while (pos < text.length && (text.charCodeAt(pos) === 0xfeff || /\s/.test(text[pos]))) pos++;
  // 前导部分数量有限，防止异常输入导致长时间循环
  for (let i = 0; i < 64; i++) {
    SVG_PROLOG_PART.lastIndex = pos;
    if (!SVG_PROLOG_PART.test(text)) break;
    pos = SVG_PROLOG_PART.lastIndex;
  }
  SVG_ROOT.lastIndex = pos;
  return SVG_ROOT.test(text);
}

/**
 * 解析用户输入的 Base64 或 Data URL
 */
export function parseBase64Image(rawInput: string): ParsedImageResult {
  const text = (rawInput || "").trim();
  if (!text) {
    return { valid: false, error: t("errEmptyBase64") };
  }

  if (text.length > MAXIMUM_BASE64_BYTES) {
    return { valid: false, error: t("errBase64TooLarge", { size: formatFileSize(text.length) }) };
  }

  // 检查是否包含非 ASCII 字符 (SVG 原始源码输入走专门编码分支)
  if (/[^\u0000-\u007f]/.test(text)) {
    return { valid: false, error: t("errNonAsciiBase64") };
  }

  const prefixMatch = text.match(DATA_URI_REGEX);
  if (/^data:/i.test(text) && !prefixMatch) {
    return { valid: false, error: t("errInvalidDataUriHeader") };
  }

  const rawBase64 = prefixMatch ? text.slice(prefixMatch[0].length) : text;
  const cleanBase64 = normalizeBase64Input(rawBase64);

  if (!cleanBase64) {
    return { valid: false, error: t("errInvalidBase64Chars") };
  }

  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(cleanBase64);
  } catch (err: unknown) {
    const detail = resolveErrorMessage(err, t("errDataCorrupted"));
    return { valid: false, error: t("errDecodeFailed", { detail }) };
  }

  const format = detectImageFormat(bytes);
  if (!format) {
    return {
      valid: false,
      error: t("errUnrecognizedImageFormat")
    };
  }

  const mimeType = MIME_TYPES[format];
  const dimensions = parseImageDimensions(bytes, format);
  const dimensionsText = dimensions ? `${dimensions.width} × ${dimensions.height} px` : undefined;
  const { expansionRatio, expansionPercent } = calculateExpansionMetrics(bytes.length, cleanBase64.length);
  const urlSafeBase64 = toUrlSafeBase64(cleanBase64);
  const dataUri = `data:${mimeType};base64,${cleanBase64}`;
  const markdown = `![image](${dataUri})`;
  const html = `<img src="${dataUri}" alt="image" />`;
  const cssBackground = `background-image: url('${dataUri}');`;
  const previewSnippet = cleanBase64.slice(0, 80) + (cleanBase64.length > 80 ? "..." : "");
  let svgUtf8DataUri: string | undefined;
  let formattedSvgUtf8Size: string | undefined;
  if (format === "svg") {
    try {
      const svgText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      svgUtf8DataUri = encodeSvgToUtf8DataUri(svgText);
      formattedSvgUtf8Size = formatFileSize(new TextEncoder().encode(svgUtf8DataUri).byteLength);
    } catch {
      // ignore non-utf8 fallback
    }
  }

  return {
    valid: true,
    format,
    mimeType,
    width: dimensions?.width,
    height: dimensions?.height,
    dimensionsText,
    byteLength: bytes.length,
    formattedSize: formatFileSize(bytes.length),
    base64Length: cleanBase64.length,
    formattedBase64Size: formatFileSize(cleanBase64.length),
    expansionRatio,
    expansionPercent,
    encoded: cleanBase64,
    urlSafeBase64,
    dataUri,
    svgUtf8DataUri,
    formattedSvgUtf8Size,
    markdown,
    html,
    cssBackground,
    previewSnippet
  };
}

/**
 * 将 SVG 源码或普通文本转换为 Base64 及 Data URL
 */
export function encodeSvgOrTextToBase64(sourceText: string): ParsedImageResult {
  const text = (sourceText || "").trim();
  if (!text) {
    return { valid: false, error: t("errEmptyInput") };
  }

  const isSvg = /<svg[\s/>]/i.test(text);
  const base64 = textToBase64(text);
  const bytes = new TextEncoder().encode(text);
  const mimeType = isSvg ? "image/svg+xml" : "text/plain";
  const dataUri = `data:${mimeType};base64,${base64}`;
  const urlSafeBase64 = toUrlSafeBase64(base64);
  const dimensions = isSvg ? parseSvgDimensions(text) : undefined;
  const dimensionsText = dimensions ? `${dimensions.width} × ${dimensions.height} px` : undefined;
  const { expansionRatio, expansionPercent } = calculateExpansionMetrics(bytes.length, base64.length);
  const svgUtf8DataUri = isSvg ? encodeSvgToUtf8DataUri(text) : undefined;
  const formattedSvgUtf8Size = svgUtf8DataUri
    ? formatFileSize(new TextEncoder().encode(svgUtf8DataUri).byteLength)
    : undefined;

  return {
    valid: true,
    format: isSvg ? "svg" : undefined,
    mimeType,
    width: dimensions?.width,
    height: dimensions?.height,
    dimensionsText,
    byteLength: bytes.length,
    formattedSize: formatFileSize(bytes.length),
    base64Length: base64.length,
    formattedBase64Size: formatFileSize(base64.length),
    expansionRatio,
    expansionPercent,
    encoded: base64,
    urlSafeBase64,
    dataUri,
    svgUtf8DataUri,
    formattedSvgUtf8Size,
    markdown: isSvg ? `![svg](${dataUri})` : `[data](${dataUri})`,
    html: isSvg ? `<img src="${dataUri}" alt="svg" />` : `<a href="${dataUri}">Download</a>`,
    cssBackground: isSvg ? `background-image: url('${dataUri}');` : undefined,
    previewSnippet: base64.slice(0, 80) + (base64.length > 80 ? "..." : "")
  };
}

/** 1x1 绿色透明最小合法 PNG */
export const SAMPLE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** 示例 SVG 矢量图标 */
export const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><circle cx="50" cy="50" r="40" fill="#3b82f6"/><path d="M35 50 L45 60 L65 40" stroke="#ffffff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';
