import { Icon, LocalStorage, Screen, getDeclarativeBridge, getLocale } from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import {
  ScreenshotItem,
  ScreenshotCategory,
  ScreenshotActionResult,
  ScreenshotScanFailure
} from "./types.js";
import {
  callHostTransport,
  invokePluginService,
  isRealElectronHost,
  writeRealClipboardText
} from "./native-ipc.js";
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'

const PINNED_STORAGE_KEY = "@ztools/screenshots/pinned";
export const CAPTURE_PREFS_STORAGE_KEY = "screenshot_capture_prefs_v1";
/** 旧版宿主的截图 id 只编码了路径前 12 字节，同目录所有截图 id 相同；读到这种置顶记录直接丢弃 */
const LEGACY_COLLIDING_ID_RE = /^screenshot-[A-Za-z0-9_-]{16}$/;

export type ScreenshotToolbarMode = "toolbar" | "quick";
export type ScreenshotCopyAfterCapture = "copy" | "none";

export interface ScreenshotCapturePrefs {
  toolbarMode: ScreenshotToolbarMode;
  copyAfterCapture: ScreenshotCopyAfterCapture;
}

export const DEFAULT_SCREENSHOT_CAPTURE_PREFS: Readonly<ScreenshotCapturePrefs> = {
  toolbarMode: "toolbar",
  copyAfterCapture: "copy"
};

export interface CaptureRegionScreenOptions {
  copyToClipboard?: boolean;
  restoreWindow?: boolean;
  showToolbar?: boolean;
  autoFinishOnSelect?: boolean;
  allowResize?: boolean;
  allowAnnotate?: boolean;
  allowPin?: boolean;
  allowOcr?: boolean;
}

function normalizeScreenshotCapturePrefs(raw: unknown): ScreenshotCapturePrefs {
  let candidate = raw;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return { ...DEFAULT_SCREENSHOT_CAPTURE_PREFS };
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ...DEFAULT_SCREENSHOT_CAPTURE_PREFS };
  }
  const rec = candidate as Record<string, unknown>;
  const toolbarMode: ScreenshotToolbarMode = rec.toolbarMode === "quick" ? "quick" : "toolbar";
  const copyAfterCapture: ScreenshotCopyAfterCapture = rec.copyAfterCapture === "none" ? "none" : "copy";
  return { toolbarMode, copyAfterCapture };
}

/** 读取持久化的区域截图偏好；读取失败或内容异常时安全回退默认值 */
export async function loadScreenshotCapturePrefs(): Promise<ScreenshotCapturePrefs> {
  try {
    const stored = await LocalStorage.getItem<unknown>(CAPTURE_PREFS_STORAGE_KEY);
    return normalizeScreenshotCapturePrefs(stored);
  } catch {
    return { ...DEFAULT_SCREENSHOT_CAPTURE_PREFS };
  }
}

/** 持久化区域截图偏好（支持局部更新），写入失败时容错返回规范化后的偏好对象 */
export async function saveScreenshotCapturePrefs(
  patch: Partial<ScreenshotCapturePrefs>
): Promise<ScreenshotCapturePrefs> {
  const current =
    patch.toolbarMode !== undefined && patch.copyAfterCapture !== undefined
      ? DEFAULT_SCREENSHOT_CAPTURE_PREFS
      : await loadScreenshotCapturePrefs();
  const next = normalizeScreenshotCapturePrefs({
    ...current,
    ...patch
  });
  try {
    await LocalStorage.setItem(CAPTURE_PREFS_STORAGE_KEY, next);
  } catch {
    // 本地存储暂不可用时不阻断交互
  }
  return next;
}

/** 取异常对象上的 message（没有或为空时返回 undefined），catch 参数是 unknown，不能直接读 .message */
function errorMessageOf(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const message = (err as { message?: unknown }).message;
  return message ? String(message) : undefined;
}

/** 宿主全屏/区域截图返回的原始载荷（兼容新老宿主字段） */
interface RawCapturedScreenshotPayload {
  canceled?: unknown;
  cancelled?: unknown;
  tempFile?: unknown;
  path?: unknown;
  filePath?: unknown;
  savedAsPath?: unknown;
  fileSize?: unknown;
  width?: unknown;
  height?: unknown;
  rect?: { width?: unknown; height?: unknown };
  copied?: unknown;
  clipboardError?: unknown;
  annotated?: unknown;
  action?: unknown;
  pinned?: unknown;
  pinId?: unknown;
  ocrText?: unknown;
  ocrEmpty?: unknown;
  ocrError?: unknown;
}

/** 宿主或本地扫描得到的单条截图原始记录（字段由宿主决定，逐个按需转换） */
interface RawScreenshot {
  id?: unknown;
  filename?: unknown;
  name?: unknown;
  path?: unknown;
  width?: unknown;
  height?: unknown;
  sizeBytes?: unknown;
  size?: unknown;
  modifiedAt?: unknown;
  mtimeMs?: unknown;
  createdAt?: unknown;
  birthtimeMs?: unknown;
  dimensions?: unknown;
  formattedDate?: unknown;
  pinned?: unknown;
  ocrText?: unknown;
  ocrStatus?: unknown;
  source?: unknown;
}

export function formatScreenshotSize(bytes: number | null): string {
  if (bytes === null) return t("unknownSize");
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))));
  const value = bytes / Math.pow(1024, index);
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[index]}`;
}

function isStrictRealHost(hostOverride?: unknown): boolean {
  if (isRealElectronHost(hostOverride)) return true;
  if (hostOverride !== undefined && hostOverride !== null) return true;
  return false;
}

/**
 * 从真实图片头部字节流解析真实像素宽高 (支持 PNG / GIF / BMP / JPEG / WebP)
 */
export function parseImageDimensionsFromBytes(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytes || bytes.length < 16) return null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR (offset 16..23)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
    const height = ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
    if (width > 0 && height > 0) return { width, height };
  }

  // 2. GIF: "GIF87a" or "GIF89a"
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    if (width > 0 && height > 0) return { width, height };
  }

  // 3. BMP: "BM"
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width =
      (bytes[18] | (bytes[19] << 8) | (bytes[20] << 16) | (bytes[21] << 24)) >>> 0;
    const rawHeight =
      bytes[22] | (bytes[23] << 8) | (bytes[24] << 16) | (bytes[25] << 24);
    const height = Math.abs(rawHeight);
    if (width > 0 && height > 0) return { width, height };
  }

  // 4. WebP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunkHeader = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunkHeader === "VP8 " && bytes.length >= 30) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunkHeader === "VP8L" && bytes.length >= 25) {
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunkHeader === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    }
  }

  // 5. JPEG: FF D8 ... SOF0..SOF3 (FF C0 .. FF C3)
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xff) {
        offset += 1;
        continue;
      }
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 8 < bytes.length) {
          const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
          const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
          if (width > 0 && height > 0) return { width, height };
        }
        break;
      }
      const segLen = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
  }

  return null;
}

/** 读取图片头部用于解析尺寸的字节数（PNG/GIF/BMP/WebP 只需几十字节，JPEG 的 SOF 段通常在前 64KB 内） */
const IMAGE_HEADER_PROBE_BYTES = 65536;

function base64ToBytes(base64: string): Uint8Array | null {
  try {
    if (typeof atob === "function") {
      const bin = atob(base64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(base64, "base64"));
  } catch {
    // 非法 base64：按读不到处理
  }
  return null;
}

function parentDirOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : filePath;
}

/** 宿主按窗口授权路径：优先检查 PERMISSION_DENIED / EACCES / EPERM 错误码，再兼容老宿主文案 */
function isPermissionError(error: unknown): boolean {
  const code = extractErrorCode(error).toUpperCase();
  const hostCode = extractHostCode(error).toUpperCase();
  if (code === "PERMISSION_DENIED" || code === "EACCES" || code === "EPERM" || hostCode === "PERMISSION_DENIED" || hostCode === "EACCES" || hostCode === "EPERM") {
    return true;
  }
  const raw = typeof error === "string" ? error : error instanceof Error ? error.message : String((error as { error?: unknown } | null)?.error ?? "");
  // i18n-allow: legacy host fallback
  return /\b(?:PERMISSION_DENIED|EACCES|EPERM)\b|permission denied|access denied/i.test(raw) || /未由当前窗口授权|拒绝访问/.test(raw);
}

function hostPlatform(): "mac" | "windows" | "other" {
  const nav = (globalThis as unknown as { navigator?: { platform?: unknown; userAgent?: unknown } }).navigator;
  const p = String(nav?.platform || nav?.userAgent || "");
  if (/mac|darwin/i.test(p)) return "mac";
  if (/win/i.test(p)) return "windows";
  return "other";
}

/** Windows & macOS 宿主均已接入统一 image_ocr 能力，双端开放截图文字识别 */
export function isOcrSupported(): boolean {
  return true;
}

/** 系统回收位置名称：Windows 为回收站，其余（macOS）为废纸篓 */
export function trashName(): string {
  return hostPlatform() === "windows" ? t("trashWin") : t("trashMac");
}

/** 按修改时间取最新一张（列表排序是置顶优先，不能直接取第一项当“最新”） */
export function newestScreenshot(items: readonly ScreenshotItem[]): ScreenshotItem | undefined {
  let newest: ScreenshotItem | undefined;
  for (const item of items) if (!newest || item.modifiedAt > newest.modifiedAt) newest = item;
  return newest;
}

function modKey(): string {
  return hostPlatform() === "mac" ? "⌘" : "Ctrl+";
}

export const getAuthorizeFolderActionTitle = (): string => t("authorizeFolderTitle");

/** 把宿主错误整理成给用户看的原因；未授权时提示用户先授权截图目录 */
export function describeHostError(error: string | undefined, fallback: string): string {
  const msg = String(error || fallback);
  if (isPermissionError(msg)) {
    return t("permErrorHint", { msg, mod: modKey() });
  }
  return msg;
}

type DimsProbe = { width: number; height: number } | null;

/**
 * 读取图片头部解析真实像素尺寸；读不到（未授权、文件损坏、非图片）返回 null，由界面显示「未知尺寸」
 * deniedDirs：同一次扫描里已确认未授权的目录，避免对同目录每个文件重复请求
 */
async function probeImageDimensions(
  filePath: string,
  hostOverride?: unknown,
  deniedDirs?: Set<string>
): Promise<DimsProbe> {
  if (!filePath) return null;
  const dir = parentDirOf(filePath);
  if (deniedDirs?.has(dir)) return null;

  const ipcRes = await callHostTransport<Uint8Array | string | { content?: unknown }>(
    "filesystem_read_file_chunk",
    { path: filePath, offset: 0, length: IMAGE_HEADER_PROBE_BYTES },
    hostOverride
  );
  if (ipcRes.ok && ipcRes.data !== undefined && ipcRes.data !== null) {
    const raw = ipcRes.data;
    let bytes: Uint8Array | null = null;
    if (raw instanceof Uint8Array) {
      bytes = raw;
    } else if (typeof raw === "string") {
      bytes = base64ToBytes(raw);
    } else if (typeof raw === "object" && typeof raw.content === "string") {
      bytes = base64ToBytes(raw.content);
    }
    return bytes ? parseImageDimensionsFromBytes(bytes) : null;
  }
  if (isPermissionError(ipcRes.error)) deniedDirs?.add(dir);
  return null;
}

/** 详情页预览图的大小上限：图片以 data URL 写进视图描述，过大的文件不内联，只显示真实元数据 */
export const SCREENSHOT_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** 列表缩略图长边像素上限（兼顾 2x 屏幕清晰度与低内存占用） */
export const SCREENSHOT_THUMBNAIL_MAX_SIZE = 128;
/** 单次向宿主批量请求缩略图的条数上限 */
export const SCREENSHOT_THUMBNAIL_BATCH_SIZE = 16;
const MAX_THUMBNAIL_CACHE_ENTRIES = 300;
const VALID_THUMBNAIL_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|bmp);base64,[A-Za-z0-9+/=\s]+$/i;

/** 校验宿主返回的缩略图 DataURL 是否为真实位图，拒绝 SVG 或异常内容 */
export function normalizeThumbnailDataUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !VALID_THUMBNAIL_DATA_URL_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * 构造截图列表项图标描述符：
 * - 有效缩略图：显示缩略图并配置 fallback 为默认图片图标（<img> 解码失败时渲染层自动兜底）
 * - 截图不存在 / 缩略图失败 / 尚未加载：直接显示默认图标，并保持相同缩略图容器尺寸避免行跳动
 */
export function resolveScreenshotRowIcon(thumbnailDataUrl: string | null | undefined): {
  source: string;
  fallback?: Icon;
  variant: "thumbnail";
} {
  const valid = normalizeThumbnailDataUrl(thumbnailDataUrl);
  if (valid) {
    return {
      source: valid,
      fallback: Icon.Image,
      variant: "thumbnail"
    };
  }
  return {
    source: Icon.Image,
    variant: "thumbnail"
  };
}

/** 按文件头魔数识别真实图片类型（不信任扩展名）；不是可识别的图片返回 null */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

/** 系统文件管理器名称：按截图路径判断（Windows 路径为资源管理器，其余为访达） */
export function fileManagerName(samplePath: string): string {
  return /^[a-zA-Z]:[\\/]|^\\\\/.test(String(samplePath || "")) ? t("fileMgrExplorer") : t("fileMgrFinder");
}

export type ScreenshotPreviewResult =
  | { readonly ok: true; readonly dataUrl: string; readonly mime: string }
  | { readonly ok: false; readonly reason: string };

export type ScreenshotPreviewState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly dataUrl: string }
  | { readonly status: "unavailable"; readonly reason: string };

/** Markdown 图片 alt 里去掉会打断语法的方括号与换行 */
function markdownAlt(text: string): string {
  return String(text || "").replace(/[\[\]\r\n]/g, " ");
}

/** 行内代码里的反引号替换掉，避免路径中的反引号打断 Markdown */
function inlineCode(text: string): string {
  return "`" + String(text || "").replace(/`/g, "'") + "`";
}

/**
 * 截图详情页 Markdown：预览只用真实图片内容；读不到时写明原因，元数据只列真实值（尺寸未知就写未知）
 */
export function buildScreenshotDetailMarkdown(
  item: ScreenshotItem,
  preview: ScreenshotPreviewState,
  ocrEnabled: boolean
): string {
  const previewBlock =
    preview.status === "ready"
      ? `![${markdownAlt(item.filename)}](${preview.dataUrl})`
      : preview.status === "loading"
      ? t("previewLoading")
      : t("previewUnavailable", { reason: preview.reason.replace(/\r?\n/g, " ") });
  const ocrBlock =
    ocrEnabled && item.ocrText
      ? t("detailOcrSection", { text: item.ocrText })
      : "";
  return ocrBlock ? `${previewBlock}\n\n---\n${ocrBlock}` : previewBlock;
}

/**
 * 示例截图数据（仅在脱离客户端的离线预览与测试中使用）
 */
export const INITIAL_SCREENSHOTS: ScreenshotItem[] = [
  {
    id: "ss-ide-01",
    filename: "Screenshot_2026-10-13_142010.png",
    path: "C:\\Users\\User\\Pictures\\Screenshots\\Screenshot_2026-10-13_142010.png",
    width: 2560,
    height: 1440,
    dimensions: "2560 x 1440",
    sizeBytes: 1945600,
    formattedSize: "1.85 MB",
    createdAt: Date.now() - 1000 * 60 * 12,
    modifiedAt: Date.now() - 1000 * 60 * 12,
    formattedDate: "12m ago",
    pinned: true,
    ocrText: `// Example: load and parse configuration file
export async function loadConfig(path: string) {
  const text = await readFile(path, "utf8");
  return JSON.parse(text);
}`,
    ocrStatus: "ready",
  },
  {
    id: "ss-err-02",
    filename: "Screenshot_2026-10-13_135022.png",
    path: "C:\\Users\\User\\Pictures\\Screenshots\\Screenshot_2026-10-13_135022.png",
    width: 1920,
    height: 1080,
    dimensions: "1920 x 1080",
    sizeBytes: 1124000,
    formattedSize: "1.07 MB",
    createdAt: Date.now() - 1000 * 60 * 42,
    modifiedAt: Date.now() - 1000 * 60 * 42,
    formattedDate: "42m ago",
    pinned: false,
    ocrText: `Error 0x80070005: Access is denied.
Please run the installer as administrator and try again.`,
    ocrStatus: "ready",
  },
  {
    id: "ss-dash-03",
    filename: "Screenshot_2026-10-13_123000.png",
    path: "C:\\Users\\User\\Pictures\\Screenshots\\Screenshot_2026-10-13_123000.png",
    width: 3840,
    height: 2160,
    dimensions: "3840 x 2160 (4K)",
    sizeBytes: 4210000,
    formattedSize: "4.02 MB",
    createdAt: Date.now() - 1000 * 60 * 122,
    modifiedAt: Date.now() - 1000 * 60 * 122,
    formattedDate: "2h ago",
    pinned: true,
    ocrText: `Active Users: 1,284
Average Response Time: 120 ms
Cache Hit Ratio: 96.4%
Memory Usage: 2.1 GB`,
    ocrStatus: "ready",
  },
  {
    id: "ss-db-04",
    filename: "Screenshot_2026-10-13_111530.png",
    path: "C:\\Users\\User\\Pictures\\Screenshots\\Screenshot_2026-10-13_111530.png",
    width: 2560,
    height: 1440,
    dimensions: "2560 x 1440",
    sizeBytes: 2048000,
    formattedSize: "1.95 MB",
    createdAt: Date.now() - 1000 * 60 * 195,
    modifiedAt: Date.now() - 1000 * 60 * 195,
    formattedDate: "3h ago",
    pinned: false,
    ocrText: `SELECT id, title, created_at
FROM notes
ORDER BY created_at DESC LIMIT 10;
-- 10 rows returned`,
    ocrStatus: "ready",
  },
  {
    id: "ss-pr-05",
    filename: "Screenshot_2026-10-13_094510.png",
    path: "C:\\Users\\User\\Pictures\\Screenshots\\Screenshot_2026-10-13_094510.png",
    width: 1920,
    height: 1080,
    dimensions: "1920 x 1080",
    sizeBytes: 1540000,
    formattedSize: "1.47 MB",
    createdAt: Date.now() - 1000 * 60 * 285,
    modifiedAt: Date.now() - 1000 * 60 * 285,
    formattedDate: "4h ago",
    pinned: false,
    ocrText: `Pull Request #42: Fix install command in README
Changes:
- Corrected the npm install command
All checks passed. Ready to merge.`,
    ocrStatus: "ready",
  }
];


const getUnknownDimensions = () => t("unknownDimensions");

function sortScreenshots(items: ScreenshotItem[]): ScreenshotItem[] {
  return items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.modifiedAt - a.modifiedAt;
  });
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function readLocalImageHeader(fs: typeof import("node:fs"), filePath: string): DimsProbe {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(IMAGE_HEADER_PROBE_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, IMAGE_HEADER_PROBE_BYTES, 0);
      return bytesRead > 0 ? parseImageDimensionsFromBytes(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead)) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export class ScreenshotsManager {
  private items: ScreenshotItem[] = isRealElectronHost() ? [] : [...INITIAL_SCREENSHOTS];
  private pinnedSet = new Set<string>(["ss-ide-01", "ss-dash-03"]);
  /** 本次运行中「立即截取」得到的截图（保存在 ZTools 缓存目录，宿主扫描不到，单独保留在列表里） */
  private captures: ScreenshotItem[] = [];
  private scanned = false;
  private scanFailures: ScreenshotScanFailure[] = [];
  private thumbnailCache = new Map<string, string | null>();

  private thumbnailCacheKey(item: Pick<ScreenshotItem, "path" | "modifiedAt" | "sizeBytes">): string {
    return `${item.path}|${item.modifiedAt}|${item.sizeBytes ?? "unknown"}`;
  }

  public clearThumbnailCache(): void {
    this.thumbnailCache.clear();
  }

  public getCachedThumbnail(item: Pick<ScreenshotItem, "path" | "modifiedAt" | "sizeBytes">): string | null | undefined {
    const key = this.thumbnailCacheKey(item);
    return this.thumbnailCache.has(key) ? this.thumbnailCache.get(key) : undefined;
  }

  private setCachedThumbnail(item: Pick<ScreenshotItem, "path" | "modifiedAt" | "sizeBytes">, value: string | null): void {
    const key = this.thumbnailCacheKey(item);
    if (this.thumbnailCache.has(key)) {
      this.thumbnailCache.delete(key);
    } else if (this.thumbnailCache.size >= MAX_THUMBNAIL_CACHE_ENTRIES) {
      const oldest = this.thumbnailCache.keys().next().value;
      if (oldest !== undefined) this.thumbnailCache.delete(oldest);
    }
    this.thumbnailCache.set(key, value);
  }

  /**
   * 批量向宿主请求截图列表缩略图（screenshots_thumbnail）：
   * - 文件不存在、无权限、损坏或宿主不支持该通道时，对应条目静默返回 null，由列表回退默认图标
   * - 按批次请求并做内存缓存，避免筛选/勾选时重复 IPC 与大图内存占用
   */
  public async loadThumbnails(
    items: readonly ScreenshotItem[],
    options: { maxSize?: number; forceRefresh?: boolean } = {},
    hostOverride?: unknown
  ): Promise<Record<string, string | null>> {
    const result: Record<string, string | null> = {};
    if (!Array.isArray(items) || items.length === 0) return result;

    const maxSize = Math.min(256, Math.max(32, Math.round(Number(options.maxSize) || SCREENSHOT_THUMBNAIL_MAX_SIZE)));
    const forceRefresh = options.forceRefresh === true;
    const pending: ScreenshotItem[] = [];

    for (const item of items) {
      if (!item || !item.id || !item.path) {
        if (item?.id) result[item.id] = null;
        continue;
      }
      if (!forceRefresh) {
        const cached = this.getCachedThumbnail(item);
        if (cached !== undefined) {
          result[item.id] = cached;
          continue;
        }
      }
      pending.push(item);
    }

    if (pending.length === 0) return result;

    if (!isStrictRealHost(hostOverride)) {
      for (const item of pending) {
        result[item.id] = null;
        this.setCachedThumbnail(item, null);
      }
      return result;
    }

    let channelUnavailable = false;
    for (let i = 0; i < pending.length; i += SCREENSHOT_THUMBNAIL_BATCH_SIZE) {
      const batch = pending.slice(i, i + SCREENSHOT_THUMBNAIL_BATCH_SIZE);
      if (channelUnavailable) {
        for (const item of batch) {
          result[item.id] = null;
          this.setCachedThumbnail(item, null);
        }
        continue;
      }

      const filePaths = Array.from(new Set(batch.map((item) => item.path)));
      const res = await callHostTransport<
        { thumbnails?: Record<string, unknown> } | Record<string, unknown> | null
      >("screenshots_thumbnail", { filePaths, maxSize }, hostOverride);

      if (!res.ok || !res.data || typeof res.data !== "object") {
        const code = extractErrorCode(res).toUpperCase();
        const hostCode = extractHostCode(res).toUpperCase();
        if (
          code === "METHOD_NOT_AVAILABLE" ||
          code === "METHOD_NOT_FOUND" ||
          hostCode === "METHOD_NOT_AVAILABLE" ||
          hostCode === "METHOD_NOT_FOUND"
        ) {
          channelUnavailable = true;
        }
        for (const item of batch) {
          result[item.id] = null;
          this.setCachedThumbnail(item, null);
        }
        continue;
      }

      const rawMap = (
        "thumbnails" in res.data && res.data.thumbnails && typeof res.data.thumbnails === "object"
          ? res.data.thumbnails
          : res.data
      ) as Record<string, unknown>;

      for (const item of batch) {
        const thumb = normalizeThumbnailDataUrl(rawMap[item.path]);
        result[item.id] = thumb;
        this.setCachedThumbnail(item, thumb);
      }
    }

    return result;
  }

  public getScanFailures(): ScreenshotScanFailure[] {
    return this.scanFailures.map((failure) => ({ ...failure }));
  }

  private mapHostScreenshot(input: unknown, parsedDims?: DimsProbe): ScreenshotItem {
    // 宿主记录缺失（null / undefined）时按空记录处理，各字段走默认值
    const raw = (input ?? {}) as RawScreenshot;
    const filename = String(raw.filename || raw.name || "Screenshot.png");
    const fullPath = String(raw.path || filename);
    // 读不到真实尺寸时记为 0 并显示「未知尺寸」，不再伪造 1920 x 1080
    const width = Number(raw.width) > 0 ? Number(raw.width) : parsedDims && parsedDims.width > 0 ? parsedDims.width : 0;
    const height = Number(raw.height) > 0 ? Number(raw.height) : parsedDims && parsedDims.height > 0 ? parsedDims.height : 0;
    const known = width > 0 && height > 0;
    const rawSize = raw.sizeBytes ?? raw.size;
    const sizeBytes = typeof rawSize === "number" && Number.isSafeInteger(rawSize) && rawSize >= 0 ? rawSize : null;
    const modifiedAt = Number(raw.modifiedAt ?? raw.mtimeMs) > 0 ? Number(raw.modifiedAt ?? raw.mtimeMs) : Date.now();
    const createdAt = Number(raw.createdAt ?? raw.birthtimeMs) > 0 ? Number(raw.createdAt ?? raw.birthtimeMs) : modifiedAt;
    // 没有宿主 id 时用完整路径作 id，保证同目录不同文件不会撞 id
    const id = String(raw.id || (raw.path ? `ss-path:${fullPath}` : `ss-${filename.replace(/[^a-zA-Z0-9_-]/g, "")}`));
    const hasRealOcr = typeof raw.ocrText === "string" && raw.ocrText.trim().length > 0;

    return {
      id,
      filename,
      path: fullPath,
      width,
      height,
      dimensions: String(raw.dimensions || (known ? `${width} x ${height}` : getUnknownDimensions())),
      sizeBytes,
      formattedSize: formatScreenshotSize(sizeBytes),
      createdAt,
      modifiedAt,
      formattedDate: String(raw.formattedDate || new Date(modifiedAt).toLocaleTimeString(getLocale())),
      pinned: Boolean(raw.pinned) || this.pinnedSet.has(id),
      // 严禁拼接 `系统自动提取文件文本 [${filename}]` 假 OCR 文本
      ocrText: hasRealOcr ? String(raw.ocrText).trim() : "",
      ocrStatus: raw.ocrStatus ? raw.ocrStatus as ScreenshotItem["ocrStatus"] : hasRealOcr ? "ready" : "pending",
      ...(raw.source === "capture" ? { source: "capture" as const } : {})
    };
  }

  /** 读取图片文件的 base64 内容（宿主 filesystem_read_file，需路径已授权；ZTools 缓存目录始终可读） */
  private async readImageBase64(
    filePath: string,
    hostOverride?: unknown
  ): Promise<{ ok: boolean; base64?: string; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }> {
    const res = await callHostTransport<string | { content?: unknown } | null>("filesystem_read_file", { path: filePath, encoding: "base64" }, hostOverride);
    if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode, errorDetails: res.errorDetails };
    const data = res.data;
    const content = typeof data === "string" ? data : typeof data?.content === "string" ? data.content : "";
    if (!content) return { ok: false, error: t("readImageEmpty") };
    return { ok: true, base64: content };
  }

  /**
   * 读取图片内容并在遇到 30 分钟只读结果授权过期（PERMISSION_DENIED）时，
   * 尝试静默触发一次 screenshots_scan 续签后再重试读取一次。
   */
  private async readImageBase64WithRenew(
    filePath: string,
    hostOverride?: unknown
  ): Promise<{ ok: boolean; base64?: string; error?: string; errorCode?: string; errorDetails?: Record<string, unknown>; permissionDenied?: boolean }> {
    const first = await this.readImageBase64(filePath, hostOverride);
    if (first.ok) return first;
    if (!isPermissionError(first)) return first;

    if (isStrictRealHost(hostOverride)) {
      const renewRes = await callHostTransport<unknown>("screenshots_scan", { forceRefresh: false }, hostOverride);
      if (renewRes.ok) {
        const retry = await this.readImageBase64(filePath, hostOverride);
        if (retry.ok) return retry;
        return { ...retry, permissionDenied: isPermissionError(retry) };
      }
    }
    return { ...first, permissionDenied: true };
  }

  /**
   * 读取截图真实内容生成预览 data URL（声明式 Markdown 只接受 data:image / https / ztools:// 图片）
   * 读不到、不是图片或文件过大时返回原因，由界面显示「预览不可用」与真实元数据，绝不画示意图代替
   */
  public async loadPreviewDataUrl(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotPreviewResult> {
    if (!item || !item.path) return { ok: false, reason: t("invalidFilePath") };
    if (item.sizeBytes !== null && item.sizeBytes > SCREENSHOT_PREVIEW_MAX_BYTES) {
      return { ok: false, reason: t("fileTooLargePreview", { size: formatScreenshotSize(item.sizeBytes), limit: formatScreenshotSize(SCREENSHOT_PREVIEW_MAX_BYTES) }) };
    }
    const read = await this.readImageBase64WithRenew(item.path, hostOverride);
    if (!read.ok || !read.base64) {
      if (read.permissionDenied || isPermissionError(read)) {
        return { ok: false, reason: t("readImageFailed", { reason: t("permExpiredOrDeniedHint", { mod: modKey() }) }) };
      }
      return { ok: false, reason: t("readImageFailed", { reason: describeHostError(read.error, t("hostNoResponse")) }) };
    }
    const base64 = read.base64.replace(/\s+/g, "");
    const approxBytes = Math.floor((base64.length * 3) / 4);
    if (approxBytes > SCREENSHOT_PREVIEW_MAX_BYTES) {
      return { ok: false, reason: t("fileTooLargePreview", { size: formatScreenshotSize(approxBytes), limit: formatScreenshotSize(SCREENSHOT_PREVIEW_MAX_BYTES) }) };
    }
    const head = base64ToBytes(base64.slice(0, 64));
    const mime = head ? sniffImageMime(head) : null;
    if (!mime) return { ok: false, reason: t("unrecognizedImageFormat") };
    return { ok: true, mime, dataUrl: `data:${mime};base64,${base64}` };
  }

  /**
   * 把图片本身写入剪贴板：优先以图片格式写入（可直接粘贴进聊天/文档），宿主不支持该图片格式时退回复制文件引用
   */
  private async copyImageFile(filePath: string, hostOverride?: unknown): Promise<{ ok: boolean; error?: string; permissionDenied?: boolean }> {
    const read = await this.readImageBase64WithRenew(filePath, hostOverride);
    let imageError = "";
    if (read.ok && read.base64) {
      const img = await callHostTransport<unknown>("clipboard_copy_image", { image: read.base64 }, hostOverride);
      if (img.ok) return { ok: true };
      imageError = String(img.error || "");
    } else if (read.permissionDenied || isPermissionError(read)) {
      return { ok: false, error: read.error, permissionDenied: true };
    }
    const file = await callHostTransport<unknown>("clipboard_copy_file", { filePath }, hostOverride);
    if (file.ok) return { ok: true };
    // 两条路都失败时优先报告图片本身的问题（如文件损坏、格式不受支持）
    return { ok: false, error: imageError || file.error || read.error };
  }

  /** Phase 2 工具栏「贴图到屏幕」结束动作的结果封装（不额外二次复制剪贴板） */
  private finalizePinCaptureResult(
    raw: RawCapturedScreenshotPayload,
    item: ScreenshotItem,
    annotatedNote: string,
    sizeNotice: string
  ): ScreenshotActionResult {
    if (raw.pinned === true) {
      return {
        ok: true,
        success: true,
        message: t("captureRegionPinned", {
          dims: item.dimensions,
          annotated: annotatedNote,
          notice: sizeNotice
        }),
        screenshot: item
      };
    }
    return {
      ok: false,
      success: false,
      message: t("captureRegionPinFailed", {
        dims: item.dimensions,
        annotated: annotatedNote,
        reason: t("pinToScreenNoResponse"),
        notice: sizeNotice
      }),
      error: "CAPTURE_PIN_FAILED",
      screenshot: item
    };
  }

  /** Phase 2 工具栏「OCR 识别文字」结束动作的结果封装 */
  private async finalizeOcrCaptureResult(
    raw: RawCapturedScreenshotPayload,
    item: ScreenshotItem,
    trimmedOcrText: string,
    ocrErrorText: string,
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    if (ocrErrorText) {
      return {
        ok: false,
        success: false,
        message: t("captureRegionOcrFailed", {
          reason: describeHostError(ocrErrorText, t("ocrTextFailedFallback"))
        }),
        error: "CAPTURE_OCR_FAILED",
        screenshot: item
      };
    }
    if (raw.ocrEmpty === true || !trimmedOcrText) {
      return {
        ok: false,
        success: false,
        message: t("captureRegionOcrEmpty"),
        error: "OCR_EMPTY",
        screenshot: item
      };
    }
    if (raw.copied === true) {
      return {
        ok: true,
        success: true,
        message: t("captureRegionOcrCopied", { count: trimmedOcrText.length }),
        screenshot: item,
        ocrText: trimmedOcrText
      };
    }
    if (raw.copied === false) {
      const clipReason =
        typeof raw.clipboardError === "string" && raw.clipboardError.trim()
          ? raw.clipboardError.trim()
          : t("clipboardUnavailable");
      return {
        ok: false,
        success: false,
        message: t("captureRegionOcrCopyFailed", {
          count: trimmedOcrText.length,
          reason: describeHostError(clipReason, t("clipboardUnavailable"))
        }),
        error: "CAPTURE_COPY_FAILED",
        screenshot: item,
        ocrText: trimmedOcrText
      };
    }
    try {
      await writeRealClipboardText(trimmedOcrText, hostOverride);
      return {
        ok: true,
        success: true,
        message: t("captureRegionOcrCopied", { count: trimmedOcrText.length }),
        screenshot: item,
        ocrText: trimmedOcrText
      };
    } catch (err: unknown) {
      return {
        ok: false,
        success: false,
        message: t("captureRegionOcrCopyFailed", {
          count: trimmedOcrText.length,
          reason: describeHostError(resolveErrorMessage(err, t("clipboardUnavailable")), t("clipboardUnavailable"))
        }),
        error: "CAPTURE_COPY_FAILED",
        screenshot: item,
        ocrText: trimmedOcrText
      };
    }
  }

  /** 将宿主刚生成的截图文件入列并按需复制到剪贴板（全屏截取与区域截取共用） */
  private async finalizeCapturedScreenshot(
    raw: RawCapturedScreenshotPayload,
    options: { copyToClipboard: boolean; isRegion: boolean },
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    const rawAction = typeof raw.action === "string" ? raw.action : undefined;
    const trimmedOcrText = typeof raw.ocrText === "string" ? raw.ocrText.trim() : "";
    const ocrErrorText = typeof raw.ocrError === "string" ? raw.ocrError.trim() : "";

    const filePath = String(raw.tempFile || raw.path || raw.filePath || "");
    if (!filePath) {
      if (rawAction === "ocr") {
        if (ocrErrorText) {
          return {
            ok: false,
            success: false,
            message: t("captureRegionOcrFailed", { reason: describeHostError(ocrErrorText, t("ocrTextFailedFallback")) }),
            error: "CAPTURE_OCR_FAILED"
          };
        }
        if (raw.ocrEmpty === true) {
          return {
            ok: false,
            success: false,
            message: t("captureRegionOcrEmpty"),
            error: "OCR_EMPTY"
          };
        }
      }
      return { ok: false, success: false, message: t("captureNoFile"), error: "CAPTURE_NO_FILE" };
    }

    // 宿主已直接返回有效 fileSize 时直接复用，避免多余的 filesystem_get_file_size IPC
    const hostFileSize =
      typeof raw.fileSize === "number" && Number.isSafeInteger(raw.fileSize) && raw.fileSize >= 0
        ? raw.fileSize
        : undefined;
    let bytes: number | undefined = hostFileSize;
    let sizeNotice = "";
    if (bytes === undefined) {
      const fileSize = await callHostTransport<{ size: number }>("filesystem_get_file_size", { path: filePath }, hostOverride);
      bytes = fileSize.ok ? fileSize.data?.size : undefined;
      const sizeKnown = typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= 0;
      sizeNotice = sizeKnown ? "" : t("sizeUnknownNotice", { reason: resolveErrorMessage(fileSize, t("hostNoValidSize")) });
    }

    const now = new Date();
    const filename = `${t("captureFilenamePrefix")} ${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}.${pad2(now.getMinutes())}.${pad2(now.getSeconds())}.png`;
    const ocrItemFields =
      rawAction === "ocr"
        ? trimmedOcrText
          ? { ocrText: trimmedOcrText, ocrStatus: "ready" as const }
          : ocrErrorText
            ? { ocrStatus: "failed" as const }
            : raw.ocrEmpty === true
              ? { ocrStatus: "empty" as const }
              : {}
        : {};
    const item = this.mapHostScreenshot({
      id: `capture:${filePath}`,
      filename,
      path: filePath,
      width: raw.width ?? raw.rect?.width,
      height: raw.height ?? raw.rect?.height,
      sizeBytes: bytes,
      modifiedAt: now.getTime(),
      source: "capture",
      ...ocrItemFields
    });
    this.captures = [item, ...this.captures.filter((c) => c.path !== item.path)];
    this.items = sortScreenshots([item, ...this.items.filter((i) => i.path !== item.path)]);

    const annotatedNote = raw.annotated === true ? t("captureAnnotatedSuffix") : "";
    const savedAsPath = typeof raw.savedAsPath === "string" ? raw.savedAsPath.trim() : "";
    const savedAsNote = savedAsPath ? t("captureSavedAsSuffix", { path: savedAsPath }) : "";

    if (rawAction === "pin") {
      return this.finalizePinCaptureResult(raw, item, annotatedNote, sizeNotice);
    }
    if (rawAction === "ocr") {
      return this.finalizeOcrCaptureResult(raw, item, trimmedOcrText, ocrErrorText, hostOverride);
    }

    if (!options.copyToClipboard) {
      return {
        ok: true,
        success: true,
        message: options.isRegion
          ? t("captureRegionSavedOnly", {
              dims: item.dimensions,
              annotated: annotatedNote,
              savedAs: savedAsNote,
              notice: sizeNotice
            })
          : t("captureSavedOnly", { dims: item.dimensions, notice: sizeNotice }),
        screenshot: item
      };
    }

    // 新宿主若明确返回 copied 布尔值，直接采用宿主结果（零冗余读文件+写剪贴板 IPC；失败则 Fail-Fast）
    if (typeof raw.copied === "boolean") {
      if (raw.copied) {
        return {
          ok: true,
          success: true,
          message: options.isRegion
            ? t("captureRegionCopied", {
                dims: item.dimensions,
                annotated: annotatedNote,
                mod: modKey(),
                savedAs: savedAsNote,
                notice: sizeNotice
              })
            : t("captureCopied", {
                dims: item.dimensions,
                mod: modKey(),
                notice: sizeNotice
              }),
          screenshot: item
        };
      }
      const clipReason =
        typeof raw.clipboardError === "string" && raw.clipboardError.trim()
          ? raw.clipboardError.trim()
          : t("clipboardUnavailable");
      return {
        ok: false,
        success: false,
        message: options.isRegion
          ? t("captureRegionCopyFailed", {
              dims: item.dimensions,
              annotated: annotatedNote,
              reason: describeHostError(clipReason, t("clipboardUnavailable")),
              savedAs: savedAsNote,
              notice: sizeNotice
            })
          : t("captureCopyFailed", {
              dims: item.dimensions,
              reason: describeHostError(clipReason, t("clipboardUnavailable")),
              notice: sizeNotice
            }),
        error: "CAPTURE_COPY_FAILED",
        screenshot: item
      };
    }

    // 兼容老宿主（未返回 copied 布尔字段）：回退由插件侧读取图片并写入剪贴板
    const copied = await this.copyImageFile(filePath, hostOverride);
    if (!copied.ok) {
      return {
        ok: false,
        success: false,
        message: options.isRegion
          ? t("captureRegionCopyFailed", {
              dims: item.dimensions,
              annotated: annotatedNote,
              reason: describeHostError(copied.error, t("clipboardUnavailable")),
              savedAs: savedAsNote,
              notice: sizeNotice
            })
          : t("captureCopyFailed", {
              dims: item.dimensions,
              reason: describeHostError(copied.error, t("clipboardUnavailable")),
              notice: sizeNotice
            }),
        error: "CAPTURE_COPY_FAILED",
        screenshot: item
      };
    }
    return {
      ok: true,
      success: true,
      message: options.isRegion
        ? t("captureRegionCopied", {
            dims: item.dimensions,
            annotated: annotatedNote,
            mod: modKey(),
            savedAs: savedAsNote,
            notice: sizeNotice
          })
        : t("captureCopied", {
            dims: item.dimensions,
            mod: modKey(),
            notice: sizeNotice
          }),
      screenshot: item
    };
  }

  /**
   * 立即截取全部显示器并加入截图列表（宿主 screen_capture 只接受可选 rect，返回 { tempFile, width, height }）
   * 截取前隐藏 ZTools 窗口，避免把自己截进去；截完立即恢复显示
   */
  public async captureScreenNow(
    options: { copyToClipboard?: boolean } = {},
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    const copyToClipboard = options?.copyToClipboard !== false;
    let capRes: { ok: boolean; data?: unknown; error?: string };
    const hideRes = await callHostTransport<unknown>("window_hide", {}, hostOverride);
    try {
      if (hideRes.ok) await new Promise((r) => setTimeout(r, 250));
      capRes = await callHostTransport<unknown>("screen_capture", {}, hostOverride);
    } finally {
      if (hideRes.ok) await callHostTransport<unknown>("window_show", {}, hostOverride);
    }

    if (!capRes.ok) {
      return {
        ok: false,
        success: false,
        message: t("captureFailedPrefix", { reason: resolveErrorMessage(capRes, t("captureNoResponse")) }),
        error: capRes.error || "CAPTURE_FAILED"
      };
    }
    const raw = (capRes.data && typeof capRes.data === "object" ? capRes.data : {}) as RawCapturedScreenshotPayload;
    return this.finalizeCapturedScreenshot(raw, { copyToClipboard, isRegion: false }, hostOverride);
  }

  /**
   * 唤起宿主跨平台交互式框选区域截图（screen_capture_region）
   * 用户取消时返回 { ok: false, success: false, canceled: true }，不作为错误处理
   */
  public async captureRegionScreen(
    optionsOrHost?: CaptureRegionScreenOptions | unknown,
    maybeHost?: unknown
  ): Promise<ScreenshotActionResult> {
    const isOptionsObj = (v: unknown): v is CaptureRegionScreenOptions => {
      if (!v || typeof v !== "object" || Array.isArray(v)) return false;
      const rec = v as Record<string, unknown>;
      if (typeof rec.screen_capture_region === "function" || typeof rec.transport === "object") return false;
      return (
        "copyToClipboard" in rec ||
        "restoreWindow" in rec ||
        "showToolbar" in rec ||
        "autoFinishOnSelect" in rec ||
        "allowResize" in rec ||
        "allowAnnotate" in rec ||
        "allowPin" in rec ||
        "allowOcr" in rec ||
        Object.keys(rec).length === 0
      );
    };
    const opts = maybeHost !== undefined
      ? ((optionsOrHost && typeof optionsOrHost === "object" ? optionsOrHost : {}) as CaptureRegionScreenOptions)
      : isOptionsObj(optionsOrHost)
        ? optionsOrHost
        : {};
    const hostOverride = maybeHost !== undefined ? maybeHost : isOptionsObj(optionsOrHost) ? undefined : optionsOrHost;
    const copyToClipboard = opts.copyToClipboard !== false;
    const restoreWindow = opts.restoreWindow !== false;

    const captureParams: Record<string, unknown> = {
      restoreWindow,
      saveToFile: true,
      copyToClipboard,
      ...(opts.showToolbar !== undefined ? { showToolbar: opts.showToolbar } : {}),
      ...(opts.autoFinishOnSelect !== undefined ? { autoFinishOnSelect: opts.autoFinishOnSelect } : {}),
      ...(opts.allowResize !== undefined ? { allowResize: opts.allowResize } : {}),
      ...(opts.allowAnnotate !== undefined ? { allowAnnotate: opts.allowAnnotate } : {}),
      ...(opts.allowPin !== undefined ? { allowPin: opts.allowPin } : {}),
      ...(opts.allowOcr !== undefined ? { allowOcr: opts.allowOcr } : {}),
      returnDataUrl: false
    };

    const capRes = await callHostTransport<unknown>(
      "screen_capture_region",
      captureParams,
      hostOverride
    );

    if (!capRes.ok) {
      const code = String(capRes.errorCode || "").toUpperCase();
      if (code === "CANCELED" || code === "CANCELLED") {
        return { ok: false, success: false, canceled: true, message: t("captureRegionCanceled") };
      }
      return {
        ok: false,
        success: false,
        message: t("captureRegionFailedPrefix", { reason: resolveErrorMessage(capRes, t("captureRegionNoResponse")) }),
        error: capRes.error || "CAPTURE_REGION_FAILED"
      };
    }

    const raw = (capRes.data && typeof capRes.data === "object" ? capRes.data : {}) as RawCapturedScreenshotPayload;
    if (raw.canceled === true || raw.cancelled === true) {
      return { ok: false, success: false, canceled: true, message: t("captureRegionCanceled") };
    }

    return this.finalizeCapturedScreenshot(raw, { copyToClipboard, isRegion: true }, hostOverride);
  }

  /**
   * 将指定历史截图贴图（置顶悬浮窗）到屏幕。
   * 兼容无 hostOverride 时优先走 SDK Screen.pinImage，否则走 callHostTransport("screen_pin_image")；
   * 失败时如实返回权限或错误原因（未授权目录时提示用户先授权），绝不伪造成功。
   */
  public async pinScreenshotToScreen(
    item: ScreenshotItem,
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    if (!item || !item.path) {
      return { ok: false, success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };
    }

    if (!hostOverride && typeof getDeclarativeBridge()?.pinScreenImage === "function") {
      try {
        await Screen.pinImage({ path: item.path });
        return {
          ok: true,
          success: true,
          message: t("pinToScreenSuccess", { name: item.filename }),
          screenshot: item
        };
      } catch (err: unknown) {
        const resolved = resolveErrorMessage(err, t("pinToScreenNoResponse"));
        const permErr = isPermissionError(err) || isPermissionError(resolved);
        const reason = permErr && !isPermissionError(resolved)
          ? t("permErrorHint", { msg: resolved, mod: modKey() })
          : describeHostError(resolved, t("pinToScreenNoResponse"));
        return {
          ok: false,
          success: false,
          message: t("pinToScreenFailedPrefix", { reason }),
          error: extractErrorCode(err) || (permErr ? "PERMISSION_DENIED" : "PIN_TO_SCREEN_FAILED"),
          screenshot: item
        };
      }
    }

    const res = await callHostTransport<{ ok?: boolean; pinId?: string; width?: number; height?: number; error?: string } | null>(
      "screen_pin_image",
      { path: item.path },
      hostOverride
    );
    if (!res.ok || res.data?.ok === false) {
      const errorSource = !res.ok ? res : res.data;
      const resolved = resolveErrorMessage(errorSource, t("pinToScreenNoResponse"));
      const permErr = isPermissionError(res) || isPermissionError(res.error) || isPermissionError(res.data?.error);
      const reason = permErr && !isPermissionError(resolved)
        ? t("permErrorHint", { msg: resolved, mod: modKey() })
        : describeHostError(resolved, t("pinToScreenNoResponse"));
      return {
        ok: false,
        success: false,
        message: t("pinToScreenFailedPrefix", { reason }),
        error: extractErrorCode(errorSource) || (permErr ? "PERMISSION_DENIED" : "PIN_TO_SCREEN_FAILED"),
        screenshot: item
      };
    }

    return {
      ok: true,
      success: true,
      message: t("pinToScreenSuccess", { name: item.filename }),
      screenshot: item
    };
  }

  /**
   * 弹出选择目录对话框，由用户授权 ZTools 访问截图所在目录（宿主授权有效期 1 小时）
   * 授权后复制、回贴、打开、定位与读取尺寸才能访问该目录下的截图
   */
  public async authorizeFolder(defaultPath?: string, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    const res = await callHostTransport<{ canceled?: unknown; folderPath?: unknown } | null>(
      "window_show_select_folder_dialog",
      { title: t("selectAuthFolderDialogTitle"), ...(defaultPath ? { defaultPath } : {}) },
      hostOverride
    );
    if (!res.ok) {
      return { success: false, message: t("authFailedPrefix", { reason: resolveErrorMessage(res, t("folderDialogUnavailable")) }), error: res.error || "AUTHORIZE_FAILED" };
    }
    if (res.data?.canceled || !res.data?.folderPath) {
      return { success: false, message: t("authCanceled"), error: "CANCELED" };
    }
    return { success: true, message: t("authSuccess", { path: String(res.data.folderPath) }) };
  }

  /**
   * 探测系统默认截图目录 (支持 Windows Pictures/Screenshots 与 macOS Desktop / Pictures)
   */
  public getDefaultLocations(): readonly string[] {
    const locations: string[] = [];
    const home = typeof process !== "undefined" ? process.env.USERPROFILE || process.env.HOME || "" : "";

    if (home) {
      if (home.startsWith("/")) {
        locations.push(`${home}/Desktop`);
        locations.push(`${home}/Pictures/Screenshots`);
        locations.push(`${home}/Pictures`);
      } else {
        locations.push(`${home}\\Pictures\\Screenshots`);
        locations.push(`${home}\\OneDrive\\Pictures\\Screenshots`);
        locations.push(`${home}\\Pictures`);
      }
    }

    return locations;
  }

  /**
   * 扫描真实截图文件并解析图片宽高
   */
  public async scanRealScreenshots(hostOverride?: unknown): Promise<ScreenshotItem[]> {
    return this.loadScreenshots(true, hostOverride);
  }

  /**
   * 扫描系统磁盘中的截图文件 (优先通过 screenshots_scan IPC 调用主进程扫描，或扫描真实 Pictures / Desktop 目录并解析真实图片文件头尺寸)
   */
  public async loadScreenshots(forceRefresh = false, hostOverride?: unknown): Promise<ScreenshotItem[]> {
    const strictReal = isStrictRealHost(hostOverride);
    if (forceRefresh) {
      this.clearThumbnailCache();
    }
    if (this.scanned && !forceRefresh && !hostOverride) {
      return [...this.items];
    }

    try {
      const storedPinned = await LocalStorage.getItem<string[]>(PINNED_STORAGE_KEY);
      if (Array.isArray(storedPinned)) {
        const valid = storedPinned.filter((id) => typeof id === "string" && !LEGACY_COLLIDING_ID_RE.test(id));
        this.pinnedSet = new Set(valid);
        if (valid.length !== storedPinned.length) {
          await LocalStorage.setItem(PINNED_STORAGE_KEY, valid);
        }
      }
    } catch {
      // ignore
    }

    let loadedFromHost = false;
    let scanFailures: ScreenshotScanFailure[] = [];
    const deniedDirs = new Set<string>();

    // 1. 优先尝试通过宿主 IPC 通道 screenshots_scan 获取跨平台截图列表
    try {
      if (strictReal) {
        // 宿主只提供 screenshots_scan；失败时如实报告它的错误，不再回退到不存在的方法（会把真实原因覆盖掉）
        const scanRes = await callHostTransport("screenshots_scan", { forceRefresh }, hostOverride);
        if (scanRes.ok && scanRes.data) {
          const failures: unknown = scanRes.data.failedDirs;
          if (failures !== undefined) {
            if (!Array.isArray(failures) || failures.some((failure: unknown) => {
              if (!failure || typeof failure !== "object") return true;
              const value = failure as Record<string, unknown>;
              return typeof value.path !== "string" || !value.path || typeof value.message !== "string" || !value.message;
            })) throw new Error(t("invalidScanFailures"));
            scanFailures = failures.map((failure: ScreenshotScanFailure) => ({ path: failure.path, message: failure.message }));
          }
          const rawList = Array.isArray(scanRes.data)
            ? scanRes.data
            : Array.isArray(scanRes.data?.screenshots)
              ? scanRes.data.screenshots
              : Array.isArray(scanRes.data?.items)
                ? scanRes.data.items
                : Array.isArray(scanRes.data?.files)
                  ? scanRes.data.files
                  : [];
          if (Array.isArray(scanRes.data) || Array.isArray(scanRes.data?.screenshots) || Array.isArray(scanRes.data?.items) || Array.isArray(scanRes.data?.files)) {
            const mapped: ScreenshotItem[] = [];
            for (const r of rawList) {
              const hasDims = Number(r?.width) > 0 && Number(r?.height) > 0;
              const dims = hasDims ? null : await probeImageDimensions(String(r?.path || ""), hostOverride, deniedDirs);
              mapped.push(this.mapHostScreenshot(r, dims));
            }
            this.items = mapped;
            loadedFromHost = true;
          }
        }

        if (!scanRes.ok) throw new Error(resolveErrorMessage(scanRes, t("scanFailedToast")))
        if (!loadedFromHost) throw new Error(t("invalidScanResult"))
      }
    } catch (error) {
      if (strictReal) throw error
    }

    // 2. 在非显式 hostOverride 模式下尝试读取本地文件系统真实系统截图
    if (!loadedFromHost && !hostOverride) {
      try {
        if (typeof process !== "undefined" && process.versions?.node) {
          const fs = await import("node:fs").catch(() => null);
          const path = await import("node:path").catch(() => null);

          if (fs && path) {
            const dirs = this.getDefaultLocations();
            const discovered: ScreenshotItem[] = [];

            for (const dir of dirs) {
              try {
                if (!fs.existsSync(dir)) continue;
                const files = fs.readdirSync(dir);
                for (const f of files) {
                  const ext = path.extname(f).toLowerCase();
                  if (ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp" || ext === ".bmp") {
                    const full = path.join(dir, f);
                    const stat = fs.statSync(full);
                    if (!stat.isFile()) continue;
                    discovered.push(
                      this.mapHostScreenshot(
                        { id: `disk:${full}`, filename: f, path: full, size: stat.size, modifiedAt: stat.mtimeMs, createdAt: stat.birthtimeMs },
                        readLocalImageHeader(fs, full)
                      )
                    );
                  }
                }
              } catch {
                // ignore
              }
            }

            if (discovered.length > 0) {
              const map = new Map<string, ScreenshotItem>();
              for (const item of discovered) map.set(item.id, item);
              if (!strictReal) {
                for (const item of this.items) {
                  if (!map.has(item.id)) map.set(item.id, item);
                }
              }
              this.items = Array.from(map.values());
            }
          }
        }
      } catch {
        // ignore
      }
    }

    // 合并本次运行中立即截取的截图（宿主扫描不到缓存目录）
    if (this.captures.length > 0) {
      const scannedPaths = new Set(this.items.map((s) => s.path));
      this.items = [...this.captures.filter((c) => !scannedPaths.has(c.path)), ...this.items];
    }

    // 同步置顶状态
    this.items = this.items.map((s) => ({
      ...s,
      pinned: Boolean(s.pinned) || this.pinnedSet.has(s.id)
    }));

    // 排序：置顶在前，其余按修改时间降序
    sortScreenshots(this.items);

    this.scanFailures = scanFailures;
    this.scanned = true;
    return [...this.items];
  }

  /**
   * 搜索与筛选截图 (支持文件名、路径以及 OCR 提取文字过滤)
   */
  public filterScreenshots(
    items: ScreenshotItem[],
    query: string,
    category: ScreenshotCategory = "all"
  ): ScreenshotItem[] {
    const raw = (query || "").trim().toLowerCase();

    return items.filter((item) => {
      // 1. 分类过滤
      if (category === "pinned" && !item.pinned) return false;
      if (category === "recent") {
        const oneHourAgo = Date.now() - 1000 * 60 * 60;
        if (item.modifiedAt < oneHourAgo) return false;
      }
      if (category === "ocr" && (!item.ocrText || item.ocrStatus !== "ready")) return false;

      // 2. 搜索词匹配
      if (!raw) return true;
      if (item.filename.toLowerCase().includes(raw)) return true;
      if (item.path.toLowerCase().includes(raw)) return true;
      if (item.dimensions.toLowerCase().includes(raw)) return true;
      if (item.ocrText.toLowerCase().includes(raw)) return true;

      return false;
    });
  }

  /**
   * 提取指定截图的真实 OCR 文字并写入剪贴板
   * 优先调用宿主 image_ocr 接口（不受跨插件 dllplugin_call 归属拦截）；
   * 仅当 image_ocr 不可用（METHOD_NOT_AVAILABLE 或测试桩仅 mock 了 dllplugin_call/invokeNative）时回退 invokePluginService('OcrPlugin', 'recognizeImage')。
   */
  public async extractOcr(item: ScreenshotItem, hostOverride?: unknown): Promise<string> {
    if (!item || !item.path) {
      throw new Error(t("errInvalidShotItem"));
    }

    const strictReal = isStrictRealHost(hostOverride);
    if (strictReal && !isOcrSupported()) {
      throw new Error(t("errOcrUnsupported"));
    }

    type OcrPayload = string | { text?: unknown; content?: unknown; result?: unknown };
    const extractOcrText = (data: OcrPayload | undefined | null): string => {
      if (data === undefined || data === null) return "";
      if (typeof data === "string") return data.trim();
      if (typeof data === "object") {
        return String(data.text ?? data.content ?? data.result ?? "").trim();
      }
      return "";
    };
    const isMethodUnavailable = (res: { ok: boolean; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }): boolean => {
      if (res.ok) return false;
      const code = extractErrorCode(res).toUpperCase();
      const hostCode = extractHostCode(res).toUpperCase();
      if (
        code === "METHOD_NOT_AVAILABLE" ||
        code === "METHOD_NOT_FOUND" ||
        hostCode === "METHOD_NOT_AVAILABLE" ||
        hostCode === "METHOD_NOT_FOUND"
      ) {
        return true;
      }
      const raw = String(res.error || "");
      // i18n-allow: legacy host fallback
      return /\b(?:METHOD_NOT_AVAILABLE|METHOD_NOT_FOUND|CHANNEL_NOT_IMPLEMENTED)\b|unknown method|未知方法/i.test(raw);
    };

    // 1. 优先调用宿主统一 image_ocr 接口
    let finalRes = await callHostTransport<OcrPayload>(
      "image_ocr",
      { action: "recognizeImage", path: item.path },
      hostOverride
    );

    // 2. 仅当宿主未实现 image_ocr（旧客户端或仅 mock 了 dllplugin_call / invokeNative 的测试桩）时回退
    if (isMethodUnavailable(finalRes)) {
      finalRes = await invokePluginService<OcrPayload>(
        "OcrPlugin",
        "recognizeImage",
        { path: item.path },
        hostOverride
      );
    }

    if (finalRes.ok) {
      const text = extractOcrText(finalRes.data);
      if (text) {
        ;(item as { ocrText?: string; ocrStatus?: string }).ocrText = text;
        ;(item as { ocrText?: string; ocrStatus?: string }).ocrStatus = "ready";
        await writeRealClipboardText(text, hostOverride);
        return text;
      }
    }

    // 真实宿主下识别失败时绝不伪造 `系统自动提取文件文本 [...]`
    if (strictReal) {
      ;(item as { ocrStatus?: string }).ocrStatus = "failed";
      throw new Error(
        resolveErrorMessage(finalRes, t("errOcrFailed", { name: item.filename }))
      );
    }

    if (item.ocrText && item.ocrText.trim()) {
      await writeRealClipboardText(item.ocrText.trim(), hostOverride);
      return item.ocrText.trim();
    }

    return "";
  }

  /**
   * 粘贴截图到当前活动窗口 (Paste to Active Window)
   * 先读出图片交给宿主 clipboard_hide_and_paste_image（写剪贴板 → 隐藏窗口 → 模拟粘贴）；
   * 宿主无法模拟粘贴（如 macOS 未授予辅助功能权限）时，确保图片已在剪贴板并提示用户手动粘贴
   */
  public async pasteToActiveWindow(
    item: ScreenshotItem,
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    if (!item || !item.path) {
      return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };
    }

    let pasteError = "";
    const read = await this.readImageBase64WithRenew(item.path, hostOverride);
    if (read.ok && read.base64) {
      const pasteRes = await callHostTransport<unknown>("clipboard_hide_and_paste_image", { image: read.base64 }, hostOverride);
      if (pasteRes.ok) {
        return { success: true, message: t("pastedToActiveMsg", { name: item.filename }), screenshot: item };
      }
      pasteError = String(pasteRes.error || "");
    } else if (read.permissionDenied || isPermissionError(read)) {
      return {
        success: false,
        message: t("pasteFailedPrefix", { reason: t("permExpiredOrDeniedHint", { mod: modKey() }) }),
        error: "PERMISSION_DENIED",
        screenshot: item
      };
    }

    const copied = await this.copyImageFile(item.path, hostOverride);
    if (copied.ok) {
      return {
        success: true,
        message: t("copiedFallbackPasteMsg", {
          name: item.filename,
          mod: modKey(),
          axHint: /辅助功能|Accessibility/i.test(pasteError) ? t("axPermHint") : ""
        }),
        screenshot: item
      };
    }
    return {
      success: false,
      message: t("pasteFailedPrefix", { reason: describeHostError(copied.error, t("clipboardApiNoResponse")) }),
      error: copied.error || "PASTE_FAILED",
      screenshot: item
    };
  }

  /**
   * 快速回贴最新一张截图 (优先调用 screenshots_paste_latest IPC)
   */
  public async pasteLatestScreenshot(hostOverride?: unknown): Promise<ScreenshotActionResult> {
    // 宿主只认识扫描目录里的截图；本次「立即截取」的文件在缓存目录里，比已扫描到的都新时由插件自己回贴
    const newestCapture = newestScreenshot(this.captures);
    const newestScanned = newestScreenshot(this.items.filter((s) => s.source !== "capture"));
    if (newestCapture && (!newestScanned || newestCapture.modifiedAt >= newestScanned.modifiedAt)) {
      return this.pasteToActiveWindow(newestCapture, hostOverride);
    }
    if (isStrictRealHost(hostOverride)) {
      const ipcRes = await callHostTransport<{ screenshot?: unknown; message?: string; pasted?: unknown } | null>("screenshots_paste_latest", {}, hostOverride);
      if (ipcRes.ok) {
        const target = ipcRes.data?.screenshot
          ? this.mapHostScreenshot(ipcRes.data.screenshot)
          : this.items[0];
        // 宿主返回 success:false 时 callHostTransport 给出 ok:false，走下面的插件自身回退；这里按宿主实际结果提示
        return {
          success: true,
          message:
            ipcRes.data?.message ||
            (ipcRes.data?.pasted
              ? t("pastedLatestMsg", { name: target?.filename || "Latest" })
              : t("copiedLatestMsg", { name: target?.filename || "Latest", mod: modKey() })),
          screenshot: target
        };
      }
    }

    const list = await this.loadScreenshots(false, hostOverride);
    const latest = newestScreenshot(list);
    if (!latest) {
      return { success: false, message: t("noRecentShots"), error: "NO_SCREENSHOTS" };
    }
    return this.pasteToActiveWindow(latest, hostOverride);
  }

  /**
   * 复制图片本身到剪贴板
   */
  public async copyImageToClipboard(
    item: ScreenshotItem,
    hostOverride?: unknown
  ): Promise<ScreenshotActionResult> {
    if (!item || !item.path) return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };

    const copied = await this.copyImageFile(item.path, hostOverride);
    if (copied.ok) {
      return { success: true, message: t("copiedImageMsg", { name: item.filename }), screenshot: item };
    }
    return {
      success: false,
      message: t("copyImageFailedPrefix", { reason: describeHostError(copied.error, t("clipboardApiNoResponse")) }),
      error: copied.error || "COPY_FILE_FAILED",
      screenshot: item
    };
  }

  /**
   * 复制图片本地路径
   */
  public async copyImagePath(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    if (!item) return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };
    await writeRealClipboardText(item.path, hostOverride);
    return {
      success: true,
      message: t("copiedPathToast", { path: item.path }),
      screenshot: item
    };
  }

  /**
   * 复制 OCR 提取文字
   */
  public async copyOcrText(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    if (!item) return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };
    try {
      const text = await this.extractOcr(item, hostOverride);
      return {
        success: true,
        message: t("copiedOcrMsg", { len: text.length }),
        screenshot: item,
        ocrText: text
      };
    } catch (err: unknown) {
      return {
        success: false,
        message: errorMessageOf(err) || t("ocrTextFailedFallback"),
        error: "OCR_FAILED",
        screenshot: item
      };
    }
  }

  /**
   * 在访达 / 资源管理器中定位，按宿主真实结果返回
   */
  public async showInExplorer(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    if (!item || !item.path) return { success: false, message: t("invalidFilePath"), error: "INVALID_PATH" };

    const res = await callHostTransport<unknown>("shell_show_item_in_folder", { fullPath: item.path }, hostOverride);
    if (!res.ok) {
      return {
        success: false,
        message: t("locateFailedPrefix", { reason: describeHostError(res.error, t("hostNoResponse")) }),
        error: res.error || "SHOW_IN_FOLDER_FAILED",
        screenshot: item
      };
    }
    return { success: true, message: t("locatedInMgrMsg", { mgr: fileManagerName(item.path), name: item.filename }), screenshot: item };
  }

  /**
   * 用默认图片查看器打开 (Open with Default App)，按宿主真实结果返回
   */
  public async openWithDefaultApp(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    if (!item || !item.path) return { success: false, message: t("invalidFilePath"), error: "INVALID_PATH" };

    const res = await callHostTransport<unknown>("shell_open_path", { fullPath: item.path }, hostOverride);
    if (!res.ok) {
      return {
        success: false,
        message: t("openFailedPrefix", { reason: describeHostError(res.error, t("hostNoResponse")) }),
        error: res.error || "OPEN_FAILED",
        screenshot: item
      };
    }
    return { success: true, message: t("openedDefaultMsg", { name: item.filename }), screenshot: item };
  }

  /**
   * 判断截图路径是否位于宿主临时缓存截屏目录（如 Cache/main/screenshots）。
   * 区域截图现落盘至 DataV2/Screenshots 并已纳入 ScreenshotsService 默认扫描目录，
   * 仅有只读结果授权，必须走 screenshots_delete（移入回收站 / 废纸篓），不能走 filesystem_delete_file。
   */
  private isTemporaryCaptureCachePath(filePath: string): boolean {
    const normalized = String(filePath || "").replace(/\\/g, "/").toLowerCase();
    if (!normalized) return false;
    if (/(?:^|\/)datav2\/screenshots(?:\/|$)/.test(normalized)) return false;
    return /(?:^|\/)(?:cache|temp|tmp)(?:\/|$)/.test(normalized);
  }

  /**
   * 删除截图文件：
   * - 仅当目标确认位于当前缓存/临时目录内（且为本次截取）时，才允许调用 filesystem_delete_file；
   * - 非缓存目录截图优先经宿主 screenshots_delete 移入回收站/废纸篓，若不在扫描索引或接口不可用，
   *   仅允许兜底走 shell_trash_item，严禁对只读结果授权路径调用 filesystem_delete_file。
   * 宿主失败时保留列表行并返回失败原因。
   */
  public async deleteScreenshot(item: ScreenshotItem, hostOverride?: unknown): Promise<ScreenshotActionResult> {
    if (!item || !item.path) return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };

    if (isStrictRealHost(hostOverride)) {
      const useTempDelete = item.source === "capture" && this.isTemporaryCaptureCachePath(item.path);
      let res = useTempDelete
        ? await callHostTransport<unknown>("filesystem_delete_file", { path: item.path }, hostOverride)
        : await callHostTransport<unknown>("screenshots_delete", { filePath: item.path }, hostOverride);

      // 非缓存目录截图严禁兜底调用 filesystem_delete_file（只读结果授权路径会触发 PERMISSION_DENIED），
      // 仅允许通过 shell_trash_item 移入回收站 / 废纸篓
      if (
        !res.ok &&
        !useTempDelete &&
        !isPermissionError(res)
      ) {
        const errText = `${res.errorCode || ""} ${res.error || ""}`;
        const notInScan = /NOT_IN_SCAN|不在扫描|not scanned|METHOD_NOT_AVAILABLE|METHOD_NOT_FOUND/i.test(errText);
        const captureNotFound = item.source === "capture" && /NOT_FOUND|未找到/i.test(errText);
        if (notInScan || captureNotFound) {
          res = await callHostTransport<unknown>("shell_trash_item", { fullPath: item.path }, hostOverride);
        }
      }

      if (!res.ok) {
        return {
          success: false,
          message: t("deleteFailedPrefix", { reason: describeHostError(res.error, t("hostTrashFailed", { trash: trashName() })) }),
          error: res.error || "DELETE_FAILED",
          screenshot: item
        };
      }
    } else if (typeof process !== "undefined" && process.versions?.node) {
      const fs = await import("node:fs").catch(() => null);
      if (fs && fs.existsSync(item.path)) {
        try {
          await fs.promises.unlink(item.path);
        } catch (err: unknown) {
          return { success: false, message: t("deleteFailedPrefix", { reason: errorMessageOf(err) || String(err) }), error: "DELETE_FAILED", screenshot: item };
        }
      }
    }

    this.items = this.items.filter((s) => s.id !== item.id);
    this.captures = this.captures.filter((s) => s.id !== item.id);
    for (const key of this.thumbnailCache.keys()) {
      if (key.startsWith(`${item.path}|`)) {
        this.thumbnailCache.delete(key);
      }
    }
    if (this.pinnedSet.delete(item.id)) {
      try {
        await LocalStorage.setItem(PINNED_STORAGE_KEY, Array.from(this.pinnedSet));
      } catch {
        // 置顶记录写回失败不影响删除结果
      }
    }

    return {
      success: true,
      message: t("deletedShotMsg", { name: item.filename }),
      screenshot: item
    };
  }

  /**
   * 置顶/取消置顶截图
   */
  public async togglePinScreenshot(item: ScreenshotItem): Promise<ScreenshotActionResult> {
    if (!item) return { success: false, message: t("nullItemMsg"), error: "NULL_ITEM" };

    const nextPinned = !item.pinned;
    if (nextPinned) {
      this.pinnedSet.add(item.id);
    } else {
      this.pinnedSet.delete(item.id);
    }

    this.items = this.items.map((s) => (s.id === item.id ? { ...s, pinned: nextPinned } : s));
    this.captures = this.captures.map((s) => (s.id === item.id ? { ...s, pinned: nextPinned } : s));
    sortScreenshots(this.items);

    await LocalStorage.setItem(PINNED_STORAGE_KEY, Array.from(this.pinnedSet));

    return {
      success: true,
      message: nextPinned ? t("pinnedShotMsg", { name: item.filename }) : t("unpinnedShotMsg", { name: item.filename }),
      screenshot: { ...item, pinned: nextPinned }
    };
  }
}

export const defaultScreenshotsManager = new ScreenshotsManager();

export async function scanRealScreenshots(hostOverride?: unknown): Promise<ScreenshotItem[]> {
  return defaultScreenshotsManager.scanRealScreenshots(hostOverride);
}

export async function extractOcr(item: ScreenshotItem, hostOverride?: unknown): Promise<string> {
  return defaultScreenshotsManager.extractOcr(item, hostOverride);
}

export async function pasteToActiveWindow(
  item: ScreenshotItem,
  hostOverride?: unknown
): Promise<ScreenshotActionResult> {
  return defaultScreenshotsManager.pasteToActiveWindow(item, hostOverride);
}

export async function copyImageToClipboard(
  item: ScreenshotItem,
  hostOverride?: unknown
): Promise<ScreenshotActionResult> {
  return defaultScreenshotsManager.copyImageToClipboard(item, hostOverride);
}

export async function captureRegionScreen(
  optionsOrHost?: CaptureRegionScreenOptions | unknown,
  hostOverride?: unknown
): Promise<ScreenshotActionResult> {
  return defaultScreenshotsManager.captureRegionScreen(optionsOrHost, hostOverride);
}

export async function pinScreenshotToScreen(
  item: ScreenshotItem,
  hostOverride?: unknown
): Promise<ScreenshotActionResult> {
  return defaultScreenshotsManager.pinScreenshotToScreen(item, hostOverride);
}
