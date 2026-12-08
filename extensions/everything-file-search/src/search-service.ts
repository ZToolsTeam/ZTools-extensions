import { getLocale } from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import {
  FileRecord,
  SortOption,
  TypeFilter,
  KindFilter,
  TimeFilter,
  SizeFilter,
  VolumeScope,
  CommonFolderScope,
  IndexerStats,
  IndexRefreshResult,
  BatchTrashSummary,
  FileQuickLookResult,
  FileActionResult
} from "./types.js";
import {
  callHostTransport,
  isRealElectronHost,
  getRealSystemPath,
  probeRealDiskDrives,
  listDirectChildren,
  DIRECTORY_EMPTY_OR_UNREADABLE,
  trashRealItem,
  computeRealFileSha256
} from "./native-ipc.js";
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'

/** 宿主返回的单条文件记录（不同通道字段名不一，逐个兼容） */
interface RawFileEntry {
  is_dir?: unknown;
  isDir?: unknown;
  isDirectory?: unknown;
  path?: unknown;
  name?: unknown;
  mtime?: unknown;
  mtimeMs?: unknown;
  size?: unknown;
  sizeBytes?: unknown;
  acronym?: unknown;
  pinyin?: unknown;
}

/** 插件窗口上可能存在的宿主全局对象（都可能缺失） */
interface HostGlobals {
  __ztoolsLauncher?: { searchFiles?: (query: string, limit: number) => Promise<unknown> };
  ztools?: {
    system?: { searchFiles?: (query: string, limit: number) => Promise<unknown> };
    clipboard?: { copyFiles?: (paths: string[]) => Promise<unknown> };
  };
}

function hostGlobals(): HostGlobals {
  return globalThis as unknown as HostGlobals;
}

/** 与原来「优先取 message、否则转字符串」的结果一致：有 message 用 message，否则整体转字符串 */
function errorText(err: unknown): string {
  const message = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
  return message ? String(message) : String(err);
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0 || !Number.isFinite(bytes)) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, i);
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function truncatePath(fullPath: string, maxLength = 46): string {
  if (!fullPath) return "";
  if (fullPath.length <= maxLength) return fullPath;
  // macOS 路径用 /，不能按 Windows 写法拼成 \...\（以前 /Users/a/b/c 会显示成 \...\b\c）
  const posix = fullPath.startsWith("/");
  const sep = posix ? "/" : "\\";
  const parts = fullPath.split(posix ? "/" : /[\\/]/);
  if (parts.length <= 3) return fullPath;
  const head = posix ? (parts[1] === "Users" && parts[2] ? `/Users/${parts[2]}` : `/${parts[1]}`) : parts[0];
  return `${head}${sep}...${sep}${parts.slice(-2).join(sep)}`;
}

/**
 * 根据文件名与目录属性进行精细化 8 大类归类
 */
export function getFileCategory(fileName: string, isDir: boolean, detailed = false): TypeFilter {
  if (isDir) return "folder";
  const ext = (fileName.split(".").pop() || "").toLowerCase();

  // 1. 文档类
  if (["doc", "docx", "pdf", "txt", "md", "xls", "xlsx", "ppt", "pptx", "csv", "rtf", "odt", "ods"].includes(ext)) {
    return "document";
  }
  // 2. 图片类
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "tif", "tiff", "psd", "raw", "heic", "heif", "avif"].includes(ext)) {
    return "image";
  }
  // 3. 视频类
  if (["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "rmvb"].includes(ext)) {
    return detailed ? "video" : "media";
  }
  // 4. 音频类
  if (["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "ape"].includes(ext)) {
    return detailed ? "audio" : "media";
  }
  // 5. 压缩包类
  if (["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "cab", "dmg", "tgz"].includes(ext)) {
    return "archive";
  }
  // 6. 代码与脚本类
  if ([
    "js", "ts", "tsx", "jsx", "vue", "html", "css", "scss", "less", "json",
    "py", "rs", "cpp", "c", "h", "hpp", "go", "java", "sql", "sh", "bash",
    "ps1", "bat", "cmd", "yaml", "yml", "xml", "toml", "ini"
  ].includes(ext)) {
    return "code";
  }
  // 7. 应用程序与可执行文件
  if (["exe", "msi", "appx", "msix", "pkg", "apk"].includes(ext)) {
    return "app";
  }

  // 认不出的扩展名（包括没有扩展名的文件）不能算作文档，否则「文档」筛选会混进任意文件
  return "other";
}

/** 不在 ZTools 客户端里运行（拿不到宿主通道）时的提示；此时不显示任何示例数据 */
export function getNotInClientMessage(): string {
  return t("notInClientMessage");
}

/**
 * 系统快速预览只在 macOS 上可用（宿主调用 qlmanage）；Windows 上宿主会改为在资源管理器中定位，
 * 所以只在 macOS 上提供这个动作，避免提示「已调起系统快速预览」却实际打开了资源管理器。
 */
export function supportsSystemQuickLook(platform?: string): boolean {
  const nav = (globalThis as { navigator?: { platform?: string } }).navigator;
  const value = platform ?? String(nav?.platform || "");
  return /^mac/i.test(value) || value === "darwin";
}

export function sortAndFilterFiles(
  files: FileRecord[],
  sortOption: SortOption,
  typeFilter: TypeFilter,
  kindFilter: KindFilter = "all",
  extensions?: readonly string[]
): FileRecord[] {
  let result = files;

  if (kindFilter === "file") {
    result = result.filter((f) => !f.isDir);
  } else if (kindFilter === "directory") {
    result = result.filter((f) => f.isDir);
  }

  const normalizedExts = Array.isArray(extensions)
    ? extensions.map((e) => String(e || "").trim().replace(/^\.+/, "").toLowerCase()).filter(Boolean)
    : [];
  if (normalizedExts.length > 0) {
    const extSet = new Set(normalizedExts);
    result = result.filter((f) => {
      if (f.isDir) return false;
      const dot = f.name.lastIndexOf(".");
      if (dot <= 0 || dot + 1 >= f.name.length) return false;
      return extSet.has(f.name.slice(dot + 1).toLowerCase());
    });
  } else if (typeFilter === "video") {
    result = result.filter((f) => getFileCategory(f.name, f.isDir, true) === "video");
  } else if (typeFilter === "audio") {
    result = result.filter((f) => getFileCategory(f.name, f.isDir, true) === "audio");
  } else if (typeFilter === "media") {
    // 兼容历史 media 分类
    result = result.filter((f) => getFileCategory(f.name, f.isDir) === "media");
  } else if (typeFilter !== "all") {
    result = result.filter((f) => getFileCategory(f.name, f.isDir) === typeFilter);
  }

  const sorted = [...result];
  switch (sortOption) {
    case "relevance":
      // 保留底层引擎相关性打分顺序
      break;
    case "name-asc":
      sorted.sort((a, b) => a.name.localeCompare(b.name, getLocale()));
      break;
    case "name-desc":
      sorted.sort((a, b) => b.name.localeCompare(a.name, getLocale()));
      break;
    case "size-desc":
      sorted.sort((a, b) => b.size - a.size);
      break;
    case "size-asc":
      sorted.sort((a, b) => a.size - b.size);
      break;
    case "mtime-desc":
      sorted.sort((a, b) => b.mtime - a.mtime);
      break;
    case "mtime-asc":
      sorted.sort((a, b) => a.mtime - b.mtime);
      break;
  }
  return sorted;
}

/**
 * 反转当前排序方向；相关性优先时默认切为修改时间最新优先
 */
export function reverseSortOption(opt: SortOption): SortOption {
  switch (opt) {
    case "relevance": return "mtime-desc";
    case "mtime-desc": return "mtime-asc";
    case "mtime-asc": return "mtime-desc";
    case "size-desc": return "size-asc";
    case "size-asc": return "size-desc";
    case "name-asc": return "name-desc";
    case "name-desc": return "name-asc";
  }
}

/**
 * 按不在双引号内的顶层 `|` 拆分 OR 查询分支
 */
function splitTopLevelOrBranches(query: string): string[] {
  const branches: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < query.length; i++) {
    const ch = query[i];
    if (ch === "\"") {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "|" && !inQuotes) {
      const part = current.trim();
      if (part) branches.push(part);
      current = "";
    } else {
      current += ch;
    }
  }
  const tail = current.trim();
  if (tail) branches.push(tail);
  return branches;
}

/**
 * 将搜索框词条与左侧精细筛选（修改时间 / 文件大小）及多选文件类型后缀组合为引擎查询语句。
 * 若用户已在搜索框手写对应语法（dm:/modified: 或 size:），不再重复追加避免冲突；
 * 若包含顶层 OR（`|`），将附加条件施加到每个分支，确保语义准确。
 */
export function composeEffectiveQuery(
  baseQuery: string,
  timeFilter: TimeFilter = "any",
  sizeFilter: SizeFilter = "any",
  extraToken = "",
  extensions?: readonly string[]
): string {
  const trimmed = (baseQuery || "").trim();
  const extra = (extraToken || "").trim();
  const cleanExts = Array.isArray(extensions)
    ? Array.from(
        new Set(
          extensions
            .map((ext) => String(ext || "").trim().replace(/^\.+/, "").toLowerCase())
            .filter(Boolean)
        )
      )
    : [];
  const extToken = cleanExts.length > 0 ? `ext:${cleanExts.join(";")}` : "";

  const appendFiltersToBranch = (branchText: string): string => {
    const parts: string[] = [];
    if (branchText) parts.push(branchText);
    if (extra) parts.push(extra);

    const combined = parts.join(" ");
    const hasTimeToken = /(?:^|\s)(?:dm|modified):/i.test(combined);
    const hasSizeToken = /(?:^|\s)size:/i.test(combined);

    if (!hasTimeToken && timeFilter !== "any") {
      if (timeFilter === "today") parts.push("dm:today");
      else if (timeFilter === "7d") parts.push("dm:7d");
      else if (timeFilter === "30d") parts.push("dm:30d");
    }

    if (!hasSizeToken && sizeFilter !== "any") {
      if (sizeFilter === "gt10mb") parts.push("size:>10mb");
      else if (sizeFilter === "gt50mb") parts.push("size:>50mb");
      else if (sizeFilter === "gt100mb") parts.push("size:>100mb");
      else if (sizeFilter === "empty") parts.push("size:0");
    }

    if (extToken) {
      parts.push(extToken);
    }

    return parts.join(" ").trim();
  };

  if (!trimmed) {
    return appendFiltersToBranch("");
  }

  const branches = splitTopLevelOrBranches(trimmed);
  if (branches.length > 1) {
    return branches.map(appendFiltersToBranch).filter(Boolean).join(" | ");
  }

  return appendFiltersToBranch(trimmed);
}

/**
 * 格式化列表行展示用的相对修改时间（今天 / 昨天 / MM-DD / YYYY-MM-DD）；无效时间返回空串
 */
export function formatRelativeMtime(mtimeMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(mtimeMs) || mtimeMs <= 0) return "";
  const date = new Date(mtimeMs);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date(nowMs);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 24 * 3600 * 1000;
  const pad = (n: number) => String(n).padStart(2, "0");
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (mtimeMs >= startToday) return t("timeToday", { hm });
  if (mtimeMs >= startYesterday) return t("timeYesterday", { hm });
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 紧凑格式化已索引条目数量（中文万级 / 英文 K 级）
 */
export function formatIndexedCount(total: number): string {
  if (!Number.isFinite(total) || total <= 0) return "0";
  const locale = getLocale();
  if (locale === "zh-CN") {
    if (total >= 10000) {
      return t("indexedCountWan", { val: (total / 10000).toFixed(1) });
    }
    return total.toLocaleString("zh-CN");
  }
  if (total >= 1000) {
    return t("indexedCountWan", { val: (total / 1000).toFixed(1) });
  }
  return total.toLocaleString("en-US");
}

function mapRawFileToRecord(raw: unknown): FileRecord {
  const f = raw as RawFileEntry | null | undefined;
  const isDir = Boolean(f?.is_dir || f?.isDir || f?.isDirectory);
  const fullPath = String(f?.path || "");
  const name = String(f?.name || fullPath.split(/[\\/]/).pop() || "");
  const category = getFileCategory(name, isDir);
  const ext = (name.split(".").pop() || "").toLowerCase();
  const rawMtime = Number(f?.mtime ?? f?.mtimeMs ?? 0);
  // 宿主没给修改时间时记为 0（界面显示「未知」），不能用当前时间冒充
  const mtime = rawMtime > 0 && rawMtime < 1e11 ? rawMtime * 1000 : rawMtime > 0 ? rawMtime : 0;
  return {
    name,
    path: fullPath,
    isDir,
    size: Number(f?.size ?? f?.sizeBytes) || 0,
    mtime,
    category,
    extension: isDir ? undefined : ext,
    acronym: f?.acronym as FileRecord["acronym"],
    pinyin: f?.pinyin as FileRecord["pinyin"]
  };
}

export function describeSearchScope(raw: unknown, query: string): string {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  if (!record) return "";
  const degraded = record.degraded === true;
  const source = typeof record.source === "string" ? record.source : "";
  const hasQuery = String(query || "").trim().length > 0;
  const dirs = t("localFallbackDirs");
  if (source === "local-fs") {
    if (degraded) return t("scopeLocalDegraded", { dirs });
    if (hasQuery) return t("scopeLocalEmpty", { dirs });
    return "";
  }
  if (!degraded) return "";
  if (source === "macos-fs" || source === "macos-spotlight") {
    return t("scopeSpotlightDegraded", { dirs });
  }
  return t("scopeDegradedGeneric");
}

export interface FileSearchRequestOptions {
  readonly offset?: number;
  readonly typeFilter?: TypeFilter;
  readonly kind?: KindFilter;
  readonly sortBy?: SortOption;
  readonly includeHidden?: boolean;
  readonly pathPrefix?: string;
}

export interface FileSearchOutcome {
  readonly files: FileRecord[];
  /** 搜索范围受限时的真实说明（来自宿主 degraded / source）；完整搜索时为空字符串 */
  readonly scopeNotice: string;
  /** 引擎命中的总条数（用于区分当前页数量与全盘命中总数） */
  readonly totalMatches: number;
  /** 当前分页偏移量 */
  readonly offset: number;
  /** 是否还有更多分页结果 */
  readonly hasMore: boolean;
  /** 引擎检索耗时（毫秒） */
  readonly elapsedMs?: number;
}

/**
 * 检索文件：交给客户端的文件搜索接口（Win/Mac 优先走同源 C++20 原生索引组件 ztools-indexer，未就绪时自动降级）。
 * 支持将类型筛选、对象类型、隐藏文件、排序、分页偏移量与目录范围下推至引擎层执行，同时透传宿主降级标记。
 */
export async function searchLocalFilesDetailed(
  query: string,
  limit = 100,
  hostOverride?: unknown,
  options?: FileSearchRequestOptions
): Promise<FileSearchOutcome> {
  const trimmed = (query || "").trim();
  const realHost = isRealElectronHost(hostOverride);
  const safeOffset = Math.max(0, Math.trunc(Number(options?.offset ?? 0) || 0));
  const typeFilter = options?.typeFilter && options.typeFilter !== "all" ? options.typeFilter : undefined;
  const kind = options?.kind && options.kind !== "all" ? options.kind : undefined;
  const sortBy = options?.sortBy;
  const includeHidden = typeof options?.includeHidden === "boolean" ? options.includeHidden : undefined;
  const pathPrefix = options?.pathPrefix?.trim() || undefined;

  const extractMeta = (raw: unknown, mappedCount: number): { totalMatches: number; offset: number; hasMore: boolean; elapsedMs?: number } => {
    const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
    const rawTotal = Number(rec?.total_matches);
    const totalMatches = Number.isFinite(rawTotal) && rawTotal >= mappedCount ? rawTotal : mappedCount;
    const rawOffset = Number(rec?.offset);
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : safeOffset;
    const hasMore = typeof rec?.has_more === "boolean" ? rec.has_more : offset + mappedCount < totalMatches;
    const rawElapsed = Number(rec?.elapsed_ms);
    const elapsedMs = Number.isFinite(rawElapsed) && rawElapsed >= 0 ? rawElapsed : undefined;
    return { totalMatches, offset, hasMore, elapsedMs };
  };

  // 1. 在真实宿主环境或注入了 hostOverride 时，调用客户端的 filesearch_query。
  if (hostOverride || realHost) {
    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.trunc(Number(limit))) : 100;
    const errors: string[] = [];
    // 携带目录范围过滤（pathPrefix）时不静默回退到不支持前缀过滤的 system_search_files 全盘搜索
    const methods = pathPrefix ? ["filesearch_query"] : ["filesearch_query", "system_search_files"];
    for (const method of methods) {
      const params: Record<string, unknown> = method === "filesearch_query"
        ? {
            query: trimmed,
            limit: safeLimit,
            ...(safeOffset > 0 ? { offset: safeOffset } : {}),
            ...(typeFilter ? { typeFilter } : {}),
            ...(kind ? { kind } : {}),
            ...(sortBy ? { sortBy } : {}),
            ...(includeHidden !== undefined ? { includeHidden } : {}),
            ...(pathPrefix ? { pathPrefix } : {})
          }
        : { query: trimmed, limit: Math.min(200, Math.max(1, safeLimit)) };
      const result = await callHostTransport<unknown>(method, params, hostOverride);
      const data = result.data;
      const record = data && typeof data === "object" ? data as Record<string, unknown> : undefined;
      const files = Array.isArray(data) ? data : Array.isArray(record?.files) ? record.files : Array.isArray(record?.items) ? record.items : null;
      if (result.ok && files) {
        const mapped = files.map(mapRawFileToRecord);
        const meta = extractMeta(data, mapped.length);
        return {
          files: mapped,
          scopeNotice: describeSearchScope(data, trimmed),
          ...meta
        };
      }
      errors.push(resolveErrorMessage(result, t("errMethodInvalidResult", { method })));
    }
    throw new Error(t("errSearchUnavailable", { detail: errors.join("; ") }));
  } else {
    const launcher = hostGlobals().__ztoolsLauncher;
    const system = hostGlobals().ztools?.system;
    let res: unknown;
    if (launcher?.searchFiles) {
      res = await launcher.searchFiles(trimmed, limit);
      const wrapped = res && typeof res === "object" ? (res as { data?: unknown }).data : undefined;
      if (wrapped) res = wrapped;
    } else if (system?.searchFiles) {
      res = await system.searchFiles(trimmed, limit);
    } else {
      throw new Error(getNotInClientMessage());
    }
    const listed = res && typeof res === "object" ? (res as { files?: unknown }).files : undefined;
    const rawFiles = Array.isArray(res) ? res : Array.isArray(listed) ? listed : null;
    if (!rawFiles) throw new Error(t("errSearchInvalidResult"));
    const mapped = rawFiles.map(mapRawFileToRecord);
    const meta = extractMeta(res, mapped.length);
    return {
      files: mapped,
      scopeNotice: describeSearchScope(res, trimmed),
      ...meta
    };
  }
}

/** 只要文件列表时使用；需要提示搜索范围的界面用 searchLocalFilesDetailed */
export async function searchLocalFiles(
  query: string,
  limit = 50,
  hostOverride?: unknown
): Promise<FileRecord[]> {
  return (await searchLocalFilesDetailed(query, limit, hostOverride)).files;
}

// 常见文本/代码后缀集合
const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "json", "ts", "tsx", "js", "jsx", "mjs", "cjs",
  "vue", "html", "htm", "css", "scss", "less", "py", "rs", "cpp", "c", "h",
  "hpp", "go", "java", "sql", "yaml", "yml", "xml", "toml", "ini", "conf",
  "bat", "cmd", "ps1", "sh", "bash", "log", "csv"
]);

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  vue: "vue",
  json: "json",
  py: "python",
  rs: "rust",
  go: "go",
  java: "java",
  cpp: "cpp",
  c: "c",
  h: "c",
  hpp: "cpp",
  html: "html",
  css: "css",
  sql: "sql",
  md: "markdown",
  markdown: "markdown",
  sh: "bash",
  bash: "bash",
  ps1: "powershell",
  bat: "batch",
  cmd: "batch",
  yml: "yaml",
  yaml: "yaml",
  xml: "xml",
  toml: "toml"
};

const MAX_TEXT_PREVIEW_BYTES = 64 * 1024;

/** 应用内不能预览时提示用户改用什么方式查看（系统快速预览只在 macOS 上有） */
function openElsewhereHint(): string {
  return supportsSystemQuickLook() ? t("hintQuickLookOrOpen") : t("hintEnterToOpen");
}

/** 宿主单次分块读取上限是 2 MiB，应用内图片预览只读一块 */
const MAX_IMAGE_PREVIEW_BYTES = 2 * 1024 * 1024;

/** 浏览器能直接显示的图片格式；psd / raw / tiff 等不在应用内预览 */
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  svg: "image/svg+xml"
};

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 通过宿主只读读取文件头部（filesystem_read_file_chunk，返回 base64）。
 * 宿主拒绝（例如路径未授权）、文件不存在或返回结构不对时返回 ok:false 与真实原因，绝不当成二进制文件处理。
 */
async function readHostFileHead(
  filePath: string,
  maxBytes: number,
  hostOverride?: unknown
): Promise<{ ok: true; base64: string; bytes: Uint8Array; totalSize: number } | { ok: false; error: string }> {
  const res = await callHostTransport<{ content?: unknown; totalSize?: unknown } | null>(
    "filesystem_read_file_chunk",
    { path: filePath, offset: 0, length: maxBytes },
    hostOverride
  );
  if (!res.ok) {
    if (classifyHostFileError(res) === "permission") {
      return { ok: false, error: t("errPreviewPermissionDenied") };
    }
    return { ok: false, error: resolveErrorMessage(res, t("errHostDeniedRead")) };
  }
  const content = res.data?.content;
  if (typeof content !== "string") {
    return { ok: false, error: t("errHostInvalidContent") };
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(content);
  } catch {
    return { ok: false, error: t("errHostInvalidBase64") };
  }
  const totalSize = Number(res.data?.totalSize);
  return { ok: true, base64: content, bytes, totalSize: Number.isFinite(totalSize) ? totalSize : bytes.length };
}

/**
 * 极客空格即时预览 (Space Quick Look Selection) 核心数据抽取器
 */
export async function getFileQuickLook(
  file: FileRecord,
  hostOverride?: unknown
): Promise<FileQuickLookResult> {
  const category = getFileCategory(file.name, file.isDir);
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const base = {
    path: file.path,
    name: file.name,
    isDir: false,
    size: file.size,
    mtime: file.mtime,
    category
  };

  // 1. 文件夹预览
  if (file.isDir) {
    try {
      if (hostOverride || isRealElectronHost()) {
        // 只列直接子项（子目录在前），不能用 dir: 扫描的深层 Top-N 大文件冒充文件夹内容
        const direct = await listDirectChildren(file.path, hostOverride);
        if (direct.empty === true) {
          return {
            path: file.path,
            name: file.name,
            isDir: true,
            size: file.size,
            mtime: file.mtime,
            category,
            previewType: "directory",
            dirEntries: [],
            totalLines: 0,
            truncated: false,
            partial: false
          };
        }
        const { entries, partial, error } = direct;
        if (error && !(partial && error === DIRECTORY_EMPTY_OR_UNREADABLE)) {
          throw new Error(error);
        }
        {
          const dirEntries = entries.slice(0, 25).map((e) => ({
            name: e.name,
            isDir: Boolean(e.isDir || e.isDirectory)
          }));
          return {
            path: file.path,
            name: file.name,
            isDir: true,
            size: file.size,
            mtime: file.mtime,
            category,
            previewType: "directory",
            dirEntries,
            totalLines: entries.length,
            truncated: entries.length > 25,
            partial
          };
        }
      }
    } catch (err: unknown) {
      const friendlyError =
        classifyHostFileError(err) === "permission"
          ? t("errPreviewPermissionDenied")
          : t("errDirReadWithReason", { error: resolveErrorMessage(err, t("errDirCannotRead")) });
      return {
        path: file.path,
        name: file.name,
        isDir: true,
        size: file.size,
        mtime: file.mtime,
        category,
        previewType: "error",
        error: friendlyError
      };
    }

    return {
      path: file.path,
      name: file.name,
      isDir: true,
      size: file.size,
      mtime: file.mtime,
      category,
      previewType: "directory",
      dirEntries: []
    };
  }

  // 2. 空文件拦截 (0 字节)
  if (file.size === 0) {
    return {
      path: file.path,
      name: file.name,
      isDir: false,
      size: 0,
      mtime: file.mtime,
      category,
      previewType: "empty",
      content: t("emptyFileLabel")
    };
  }

  // 3. 图片文件预览：由宿主读出真实字节，转成 data:image URL（渲染器只放行 data:image / https / ztools 图片地址，
  //    也禁止插件用 file:// 访问本地文件）。宿主拒绝读取时如实显示读取异常。
  const imageMime = IMAGE_MIME[ext];
  if (category === "image" && imageMime) {
    if (file.size > MAX_IMAGE_PREVIEW_BYTES) {
      return {
        ...base,
        previewType: "binary",
        content: t("imageTooLargeMsg", { size: formatBytes(file.size), hint: openElsewhereHint() })
      };
    }
    const read = await readHostFileHead(file.path, MAX_IMAGE_PREVIEW_BYTES, hostOverride);
    if (!read.ok) {
      return { ...base, previewType: "error", error: read.error };
    }
    if (read.totalSize > read.bytes.length) {
      return {
        ...base,
        previewType: "binary",
        content: t("imageTooLargeMsg", { size: formatBytes(read.totalSize), hint: openElsewhereHint() })
      };
    }
    return { ...base, previewType: "image", content: `data:${imageMime};base64,${read.base64}` };
  }

  // 4. 文本与代码文件快速安全预览（只读文件头 64KB，截取前 200 行）
  if (TEXT_EXTS.has(ext)) {
    const read = await readHostFileHead(file.path, MAX_TEXT_PREVIEW_BYTES, hostOverride);
    if (!read.ok) {
      return { ...base, previewType: "error", error: read.error };
    }
    const bytes = read.bytes;
    if (bytes.includes(0)) {
      return {
        ...base,
        previewType: "binary",
        content: t("notTextContentMsg", { ext: ext.toUpperCase() })
      };
    }
    // stream:true 丢弃被 64KB 截断的半个多字节字符，避免末尾出现乱码
    const textData = new TextDecoder("utf-8").decode(bytes, { stream: true });
    const allLines = textData.split(/\r?\n/);
    const maxLines = 200;
    const truncated = allLines.length > maxLines || read.totalSize > bytes.length;
    return {
      ...base,
      previewType: ext === "md" || ext === "markdown" ? "markdown" : "code",
      codeLanguage: EXT_TO_LANG[ext] || "plaintext",
      content: allLines.slice(0, maxLines).join("\n"),
      totalLines: allLines.length,
      truncated
    };
  }

  // 5. 其他二进制/多媒体格式，安全降级
  return {
    path: file.path,
    name: file.name,
    isDir: false,
    size: file.size,
    mtime: file.mtime,
    category,
    previewType: "binary",
    content: t("binaryUnsupportedMsg", { ext: ext.toUpperCase() || "BIN" })
  };
}

/**
 * 计算文件 SHA-256 哈希值：由宿主读取文件真实字节计算（filesearch_sha256）。
 * 宿主算不出来时如实报错，不返回编造的值（以前会按路径拼一个看起来像哈希的字符串）。
 */
export async function calculateFileSha256(filePath: string, hostOverride?: unknown): Promise<string> {
  if (!filePath || typeof filePath !== "string" || !filePath.trim()) {
    throw new Error(t("errInvalidOrEmptyPath"));
  }
  // 先直接问宿主 filesearch_sha256 拿到失败原因（未授权 / 文件已删除要如实提示），其余情况再走公共实现（含 Windows DLL 兜底）
  const direct = await callHostTransport<string | { sha256?: unknown; hash?: unknown }>("filesearch_sha256", { path: filePath.trim() }, hostOverride);
  if (direct.ok && direct.data) {
    const value = typeof direct.data === "string" ? direct.data : String(direct.data?.sha256 || direct.data?.hash || "");
    if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  } else if (!direct.ok && classifyHostFileError(direct.error)) {
    throw new Error(describeHostFileError(direct.error, filePath));
  }
  const hash = await computeRealFileSha256(filePath, hostOverride);
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    throw new Error(t("errNoSha256Result"));
  }
  return hash;
}

/**
 * 宿主文件操作失败原因转成用户能看懂的提示。宿主只放行本窗口搜索结果里的路径（结果授权 30 分钟过期，
 * 换窗口不带走），所以 PERMISSION_DENIED 时提示重新搜索；FILE_ERROR / 不存在说明文件已被移动或删除。
 * callHostTransport 只回传错误文本（宿主 message 优先，没有时是错误码），两种都要识别。
 */
const HOST_PERMISSION_CODES = new Set(["PERMISSION_DENIED", "EACCES", "EPERM"]);
const HOST_MISSING_CODES = new Set(["FILE_NOT_FOUND", "FILE_ERROR", "ENOENT"]);

export function classifyHostFileError(error: unknown): "permission" | "missing" | null {
  const code = extractErrorCode(error).toUpperCase();
  const hostCode = extractHostCode(error).toUpperCase();
  if (HOST_PERMISSION_CODES.has(code) || HOST_PERMISSION_CODES.has(hostCode)) return "permission";
  if (HOST_MISSING_CODES.has(code) || HOST_MISSING_CODES.has(hostCode)) return "missing";
  const raw = typeof error === "string"
    ? error.trim()
    : error instanceof Error
      ? error.message.trim()
      : String((error as { error?: unknown; message?: unknown } | null)?.error ?? "").trim();
  // i18n-allow: legacy host fallback
  if (/\b(?:PERMISSION_DENIED|EACCES|EPERM)\b|permission denied|access denied|not permitted|capability/i.test(raw) || /未由当前窗口授权|权限不足|未授权|拒绝访问/.test(raw)) return "permission";
  // i18n-allow: legacy host fallback
  if (/\b(?:FILE_ERROR|FILE_NOT_FOUND|ENOENT)\b|no such file|not found/i.test(raw) || /不存在|文件操作失败|目标不是文件/.test(raw)) return "missing";
  return null;
}

/** 优先按结构化错误码判定，保留当前语言可读原话再补一句处理建议 */
export function describeHostFileError(error: unknown, fallback: string, permissionHint?: string): string {
  const raw = typeof error === "string"
    ? error.trim()
    : error instanceof Error
      ? error.message.trim()
      : String((error as { error?: unknown; message?: unknown } | null)?.error ?? "").trim();
  const kind = classifyHostFileError(error);
  if (!kind) return resolveErrorMessage(error, fallback);
  const hint = kind === "permission"
    ? permissionHint || t("hintPermissionExpired")
    : t("hintFileMissing");
  if (/^[A-Z_]+$/.test(raw) || !raw) return hint;
  const displayRaw = resolveErrorMessage(error, "");
  return displayRaw ? t("errWrapHint", { raw: displayRaw, hint }) : hint;
}

function invalidPathResult(filePath: string): FileActionResult | null {
  if (!filePath || typeof filePath !== "string" || !filePath.trim()) {
    return { success: false, message: t("errInvalidOrEmptyPath"), path: filePath || "", error: "INVALID_PATH" };
  }
  if (filePath.length > 1024) {
    return { success: false, message: t("errPathTooLong"), path: filePath, error: "PATH_TOO_LONG" };
  }
  return null;
}

/**
 * 打开文件 / 文件夹 (Open File)
 * 走宿主文件秒搜服务 filesearch_open：宿主返回 { success:false, error } 时如实报失败（文件不存在、系统打不开等），
 * 不能像以前那样只要调用没抛异常就提示「已成功打开」。
 */
export async function openFile(filePath: string, hostOverride?: unknown): Promise<FileActionResult> {
  const invalid = invalidPathResult(filePath);
  if (invalid) return invalid;
  const res = await callHostTransport("filesearch_open", { path: filePath }, hostOverride);
  if (res.ok) {
    return { success: true, message: t("msgOpened"), path: filePath };
  }
  return { success: false, message: t("msgOpenFailed", { reason: describeHostFileError(res.error, filePath) }), path: filePath, error: "OPEN_FAILED" };
}

/**
 * 在访达 / 资源管理器中定位选定文件 (Show in Finder)，同样以宿主 filesearch_reveal 的真实结果为准
 */
export async function revealFile(filePath: string, hostOverride?: unknown): Promise<FileActionResult> {
  const invalid = invalidPathResult(filePath);
  if (invalid) return invalid;
  const res = await callHostTransport("filesearch_reveal", { path: filePath }, hostOverride);
  if (res.ok) {
    return { success: true, message: t("msgRevealed"), path: filePath };
  }
  return { success: false, message: t("msgRevealFailed", { reason: describeHostFileError(res.error, filePath) }), path: filePath, error: "REVEAL_FAILED" };
}

/**
 * 移入回收站 / 废纸篓 (Move to Trash)：以宿主 shell_trash_item 的真实结果为准。
 * 宿主只允许回收本插件搜索到的普通文件（不含文件夹、符号链接与系统目录），文件夹不在这里处理。
 */
export async function moveToTrash(filePath: string, hostOverride?: unknown, isDir = false): Promise<FileActionResult> {
  const invalid = invalidPathResult(filePath);
  if (invalid) return invalid;
  const mac = supportsSystemQuickLook();
  const trash = mac ? t("trashMac") : t("trashWin");
  if (isDir) {
    return { success: false, message: t("errTrashDirUnsupported", { trash, fm: mac ? t("fmMac") : t("fmWin") }), path: filePath, error: "TRASH_DIRECTORY" };
  }
  const tr = await trashRealItem(filePath, hostOverride);
  if (tr.ok) {
    return { success: true, message: t("msgTrashed", { trash }), path: filePath };
  }
  const reason = describeHostFileError(
    tr.error,
    filePath,
    t("hintTrashPermExpired")
  );
  return { success: false, message: t("msgTrashFailed", { trash, reason }), path: filePath, error: "TRASH_FAILED" };
}

/**
 * 复制文件本身到剪贴板 (Copy File to Clipboard)
 */
export async function copyFileToClipboard(filePath: string): Promise<FileActionResult> {
  if (!filePath) {
    return { success: false, message: t("errPathEmpty"), path: "", error: "INVALID_PATH" };
  }

  try {
    const clipboard = hostGlobals().ztools?.clipboard;
    if (clipboard?.copyFiles) {
      await clipboard.copyFiles([filePath]);
      return { success: true, message: t("msgCopiedFile"), path: filePath };
    }

    // 由宿主把文件本身放进系统剪贴板（粘贴到访达 / 资源管理器即是文件）；以前在这里只写了一段 file:/// 文本却提示已复制文件
    const res = await callHostTransport("clipboard_copy_file", { filePath });
    if (res.ok) {
      return { success: true, message: t("msgCopiedFile"), path: filePath };
    }
    return { success: false, message: resolveErrorMessage(res, t("msgCopyFileFailed", { detail: filePath })), path: filePath, error: "COPY_FILE_FAILED" };
  } catch (err: unknown) {
    return { success: false, message: t("msgCopyFileFailed", { detail: errorText(err) }), path: filePath, error: "COPY_FILE_FAILED" };
  }
}

/**
 * 调用系统快速预览（仅 macOS：宿主执行 qlmanage -p）。Windows 上宿主没有快速预览，这里直接报不支持，
 * 不调用宿主（宿主在 Windows 上会改为在资源管理器中定位，不能当作预览成功）。
 */
export async function quickLookFile(filePath: string, hostOverride?: unknown): Promise<FileActionResult> {
  if (!filePath || !filePath.trim()) {
    return { success: false, message: t("errInvalidOrEmptyPath"), path: filePath || "", error: "INVALID_PATH" };
  }
  if (!supportsSystemQuickLook()) {
    return { success: false, message: t("errQuickLookMacOnly"), path: filePath, error: "QUICK_LOOK_UNSUPPORTED" };
  }
  const res = await callHostTransport("filesearch_quick_look", { path: filePath }, hostOverride);
  if (res.ok) {
    return { success: true, message: t("msgQuickLookOpened"), path: filePath };
  }
  return {
    success: false,
    message: t("msgQuickLookFailed", { reason: describeHostFileError(res.error, filePath) }),
    path: filePath,
    error: "QUICK_LOOK_FAILED"
  };
}

/**
 * 查询底层文件索引统计状态（filesearch_stats）
 */
export async function getIndexerStats(hostOverride?: unknown): Promise<IndexerStats | null> {
  if (!hostOverride && !isRealElectronHost()) return null;
  const res = await callHostTransport<Record<string, unknown>>("filesearch_stats", {}, hostOverride);
  if (!res.ok || !res.data || typeof res.data !== "object") return null;
  const raw = res.data;
  const totalIndexed = Number(raw.total_indexed ?? raw.totalIndexed ?? 0);
  const drivesRaw = raw.indexed_drives ?? raw.indexedDrives;
  const indexedDrives = Array.isArray(drivesRaw)
    ? drivesRaw.map((d) => String(d)).filter(Boolean)
    : [];
  return {
    totalIndexed: Number.isFinite(totalIndexed) && totalIndexed >= 0 ? totalIndexed : 0,
    indexType: String(raw.index_type ?? raw.indexType ?? ""),
    indexing: Boolean(raw.indexing),
    indexedDrives,
    sidecarState: typeof raw.sidecar_state === "string"
      ? raw.sidecar_state
      : typeof raw.sidecarState === "string"
        ? raw.sidecarState
        : undefined
  };
}

/**
 * 手动刷新磁盘索引：增量同步（sync）或全盘重建（rebuild）
 */
export async function refreshFileIndex(
  mode: "sync" | "rebuild" = "sync",
  hostOverride?: unknown
): Promise<IndexRefreshResult> {
  if (!hostOverride && !isRealElectronHost()) {
    return {
      ok: false,
      mode,
      totalIndexed: 0,
      message: getNotInClientMessage()
    };
  }
  const res = await callHostTransport<Record<string, unknown>>("filesearch_refresh", { mode }, hostOverride);
  if (!res.ok) {
    if (res.errorCode === "METHOD_NOT_AVAILABLE" || res.errorCode === "NOT_SUPPORTED") {
      return { ok: false, mode, totalIndexed: 0, message: t("indexRefreshUnsupported") };
    }
    return {
      ok: false,
      mode,
      totalIndexed: 0,
      message: t("indexRefreshFailed", { reason: resolveErrorMessage(res, res.error || "UNKNOWN") })
    };
  }
  const raw = (res.data && typeof res.data === "object" ? res.data : {}) as Record<string, unknown>;
  const totalIndexed = Number(raw.total_indexed ?? raw.totalIndexed ?? 0) || 0;
  const addedCount = Number(raw.added_count ?? raw.addedCount ?? 0) || 0;
  const removedCount = Number(raw.removed_count ?? raw.removedCount ?? 0) || 0;
  const elapsedRaw = Number(raw.elapsed_ms ?? raw.elapsedMs);
  const elapsedMs = Number.isFinite(elapsedRaw) && elapsedRaw >= 0 ? Math.round(elapsedRaw) : undefined;
  const changed = raw.changed === true || addedCount > 0 || removedCount > 0;
  const countStr = formatIndexedCount(totalIndexed);

  let message: string;
  if (mode === "rebuild") {
    message = t("indexRebuildSuccess", { count: countStr, ms: elapsedMs ?? 0 });
  } else if (changed) {
    message = t("indexSyncChanged", { added: addedCount, removed: removedCount, count: countStr });
  } else {
    message = t("indexSyncSuccess", { count: countStr });
  }
  return {
    ok: true,
    mode,
    totalIndexed,
    changed,
    addedCount,
    removedCount,
    elapsedMs,
    message
  };
}

/**
 * 加载系统常用目录（桌面、下载、文档）用于左侧快捷范围导航
 */
export async function loadCommonFolders(hostOverride?: unknown): Promise<CommonFolderScope[]> {
  if (!hostOverride && !isRealElectronHost()) return [];
  const ids: Array<CommonFolderScope["id"]> = ["desktop", "downloads", "documents"];
  const paths = await Promise.all(ids.map((id) => getRealSystemPath(id, hostOverride)));
  const scopes: CommonFolderScope[] = [];
  for (let i = 0; i < ids.length; i++) {
    const p = paths[i]?.trim();
    if (p) scopes.push({ id: ids[i], path: p });
  }
  return scopes;
}

/**
 * 探测本机真实挂载磁盘分区用于左侧盘符范围导航（经 system_list_volumes 枚举全部真实挂载卷）
 */
export async function loadMountedVolumes(hostOverride?: unknown): Promise<VolumeScope[]> {
  if (!hostOverride && !isRealElectronHost()) return [];
  const drives = await probeRealDiskDrives(undefined, hostOverride);
  return drives.map((d) => {
    const isPosix = d.drive.startsWith("/");
    const volumePath = isPosix ? d.drive : `${d.drive}\\`;
    const rawLabel = (d.label || "").trim();
    // 宿主或共享层无卷标时会回填路径本身，此处统一回退到默认本地化磁盘标签避免重复展示盘符
    const isFallbackPath = !rawLabel || rawLabel === d.drive || rawLabel === volumePath;
    return {
      path: volumePath,
      label: isFallbackPath ? t("navDriveDefaultLabel") : rawLabel,
      fileSystem: (d.fileSystem || "").trim(),
      totalBytes: d.totalBytes,
      availableBytes: d.availableBytes
    };
  });
}

/**
 * 通过宿主原生目录选择对话框选取自定义位置文件夹
 */
export async function pickCustomLocationFolder(
  defaultPath?: string,
  hostOverride?: unknown
): Promise<{ canceled: boolean; folderPath?: string; error?: string }> {
  if (!hostOverride && !isRealElectronHost()) {
    return { canceled: false, error: getNotInClientMessage() };
  }
  const params: Record<string, unknown> = {
    title: t("pickFolderDialogTitle"),
    ...(defaultPath?.trim() ? { defaultPath: defaultPath.trim() } : {})
  };
  const res = await callHostTransport<Record<string, unknown>>(
    "window_show_select_folder_dialog",
    params,
    hostOverride
  );
  if (!res.ok) {
    if (res.errorCode === "METHOD_NOT_AVAILABLE" || res.errorCode === "NOT_SUPPORTED") {
      return { canceled: false, error: t("pickFolderUnsupported") };
    }
    return { canceled: false, error: resolveErrorMessage(res, t("pickFolderFailed")) };
  }
  const rec = res.data && typeof res.data === "object" ? res.data : null;
  if (!rec || rec.canceled === true) {
    return { canceled: true };
  }
  const picked =
    (typeof rec.folderPath === "string" && rec.folderPath.trim()) ||
    (typeof rec.filePath === "string" && rec.filePath.trim()) ||
    (Array.isArray(rec.filePaths) && typeof rec.filePaths[0] === "string" ? rec.filePaths[0].trim() : "");
  if (!picked) {
    return { canceled: true };
  }
  return { canceled: false, folderPath: picked };
}

/**
 * 批量移入回收站：仅处理普通文件，自动跳过文件夹并汇总成功/失败明细
 */
export async function batchMoveToTrash(
  files: FileRecord[],
  hostOverride?: unknown
): Promise<BatchTrashSummary> {
  const trashedPaths: string[] = [];
  const skippedDirs: string[] = [];
  const failures: Array<{ path: string; name: string; reason: string }> = [];

  for (const file of files) {
    if (file.isDir) {
      skippedDirs.push(file.path);
      continue;
    }
    const res = await moveToTrash(file.path, hostOverride, false);
    if (res.success) {
      trashedPaths.push(file.path);
    } else {
      failures.push({ path: file.path, name: file.name, reason: res.message });
    }
  }

  return { trashedPaths, skippedDirs, failures };
}

