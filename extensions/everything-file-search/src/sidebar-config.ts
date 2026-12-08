import {
  BuiltinFileTypeKey,
  CustomLocationItem,
  FileTypeCategoryItem,
  SidebarLayoutConfig,
  SidebarSectionId
} from "./types.js";

export const DEFAULT_SECTION_ORDER: readonly SidebarSectionId[] = [
  "types",
  "filters",
  "presets",
  "history"
];

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayoutConfig = {
  sectionOrder: [...DEFAULT_SECTION_ORDER],
  collapsedSections: {}
};

const VALID_SECTION_ID_SET = new Set<string>(DEFAULT_SECTION_ORDER);
const VALID_BUILTIN_TYPE_KEYS = new Set<string>(["document", "spreadsheet", "image", "video", "audio"]);

/** 允许的扩展名字符：字母/数字开头，仅允许常见后缀字符，防止注入查询运算符（如空格、|、:、*、!） */
const SAFE_EXTENSION_PATTERN = /^[a-z0-9][a-z0-9._+-]{0,15}$/;

export function createDefaultFileTypeCategories(): FileTypeCategoryItem[] {
  return [
    {
      id: "builtin:document",
      builtinKey: "document",
      name: "",
      extensions: ["doc", "docx", "pdf", "txt", "md", "ppt", "pptx", "rtf", "odt", "pages", "key"]
    },
    {
      id: "builtin:spreadsheet",
      builtinKey: "spreadsheet",
      name: "",
      extensions: ["xls", "xlsx", "csv", "ods", "numbers", "tsv"]
    },
    {
      id: "builtin:image",
      builtinKey: "image",
      name: "",
      extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "tif", "tiff", "psd", "raw", "heic", "heif", "avif"]
    },
    {
      id: "builtin:video",
      builtinKey: "video",
      name: "",
      extensions: ["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "rmvb"]
    },
    {
      id: "builtin:audio",
      builtinKey: "audio",
      name: "",
      extensions: ["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "ape"]
    }
  ];
}

/**
 * 归一化左侧四大核心分组顺序：过滤非法值、去重并自动补全缺失分组，保证任何损坏存储都不会丢失模块
 */
export function normalizeSectionOrder(raw: unknown): SidebarSectionId[] {
  const seen = new Set<SidebarSectionId>();
  const result: SidebarSectionId[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && VALID_SECTION_ID_SET.has(item)) {
        const id = item as SidebarSectionId;
        if (!seen.has(id)) {
          seen.add(id);
          result.push(id);
        }
      }
    }
  }
  for (const id of DEFAULT_SECTION_ORDER) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function normalizeSidebarLayout(raw: unknown): SidebarLayoutConfig {
  const rec = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
  const sectionOrder = normalizeSectionOrder(rec?.sectionOrder);
  const collapsedSections: Record<string, boolean> = {};
  if (rec?.collapsedSections && typeof rec.collapsedSections === "object" && !Array.isArray(rec.collapsedSections)) {
    for (const [key, val] of Object.entries(rec.collapsedSections as Record<string, unknown>)) {
      if (typeof val === "boolean") {
        collapsedSections[key] = val;
      }
    }
  }
  return { sectionOrder, collapsedSections };
}

/**
 * 通过上移（-1）/ 下移（+1）调整分组相对位置
 */
export function moveSectionByDelta(
  order: readonly SidebarSectionId[],
  id: SidebarSectionId,
  delta: -1 | 1
): SidebarSectionId[] {
  const next = [...order];
  const idx = next.indexOf(id);
  if (idx === -1) return next;
  const target = idx + delta;
  if (target < 0 || target >= next.length) return next;
  [next[idx], next[target]] = [next[target], next[idx]];
  return next;
}

/**
 * 通过拖拽调整分组相对位置
 */
export function reorderSections(
  order: readonly SidebarSectionId[],
  fromId: string,
  toId: string,
  position: "before" | "after"
): SidebarSectionId[] {
  const next = [...order];
  const fromIdx = next.indexOf(fromId as SidebarSectionId);
  const toIdx = next.indexOf(toId as SidebarSectionId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return next;
  const [moved] = next.splice(fromIdx, 1);
  const updatedTargetIdx = next.indexOf(toId as SidebarSectionId);
  const insertAt = position === "after" ? updatedTargetIdx + 1 : updatedTargetIdx;
  next.splice(insertAt, 0, moved);
  return next;
}

/**
 * 规范化位置唯一键，用于隐藏默认位置（桌面/下载/文档/盘符）及路径去重比对
 */
export function normalizeLocationKey(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("folder:")) {
    return trimmed.toLowerCase();
  }
  if (trimmed.startsWith("vol:")) {
    return `vol:${normalizeLocationPath(trimmed.slice(4)).toLowerCase()}`;
  }
  return normalizeLocationPath(trimmed).toLowerCase();
}

export function normalizeLocationPath(rawPath: string): string {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return "";
  // Windows 盘符根路径统一为 C:\
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) {
    return `${trimmed[0].toUpperCase()}:\\`;
  }
  if (trimmed === "/") return "/";
  return trimmed.replace(/[\\/]+$/, "");
}

export function isSameLocationPath(a: string, b: string): boolean {
  if (!a || !b) return false;
  const na = normalizeLocationPath(a);
  const nb = normalizeLocationPath(b);
  // POSIX 路径保留大小写敏感，Windows 盘符路径忽略大小写与分隔符差异
  if (na.startsWith("/") && nb.startsWith("/")) {
    return na === nb;
  }
  return na.replace(/\//g, "\\").toLowerCase() === nb.replace(/\//g, "\\").toLowerCase();
}

export function sanitizeHiddenLocations(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const key = normalizeLocationKey(item);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function sanitizeCustomLocations(raw: unknown): CustomLocationItem[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const out: CustomLocationItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    const normalizedPath = normalizeLocationPath(typeof rec.path === "string" ? rec.path : "");
    if (!id || !name || !normalizedPath || seenIds.has(id)) continue;
    seenIds.add(id);
    out.push({ id, name, path: normalizedPath });
  }
  return out;
}

export interface ParsedExtensionInput {
  extensions: string[];
  invalidTokens: string[];
}

/**
 * 解析用户输入的后缀文本（支持逗号、分号、中文逗号、空格、换行分隔，可带前导点）
 */
export function parseExtensionInput(raw: string): ParsedExtensionInput {
  const tokens = String(raw || "")
    .split(/[\s,，;；|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const extensions: string[] = [];
  const invalidTokens: string[] = [];

  for (const rawToken of tokens) {
    const cleaned = rawToken.replace(/^\*+/, "").replace(/^\.+/, "").toLowerCase();
    if (!cleaned) {
      invalidTokens.push(rawToken);
      continue;
    }
    if (!SAFE_EXTENSION_PATTERN.test(cleaned)) {
      invalidTokens.push(rawToken);
      continue;
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      extensions.push(cleaned);
    }
  }
  return { extensions, invalidTokens };
}

export function sanitizeFileTypeCategories(raw: unknown): FileTypeCategoryItem[] | null {
  if (!Array.isArray(raw)) return null;
  const seenIds = new Set<string>();
  const out: FileTypeCategoryItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id || seenIds.has(id)) continue;
    const builtinKey = typeof rec.builtinKey === "string" && VALID_BUILTIN_TYPE_KEYS.has(rec.builtinKey)
      ? (rec.builtinKey as BuiltinFileTypeKey)
      : undefined;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!builtinKey && !name) continue;
    const rawExts = Array.isArray(rec.extensions)
      ? rec.extensions.filter((e): e is string => typeof e === "string").join(",")
      : "";
    const { extensions } = parseExtensionInput(rawExts);
    if (extensions.length === 0) continue;
    seenIds.add(id);
    out.push({
      id,
      ...(builtinKey ? { builtinKey } : {}),
      name,
      extensions
    });
  }
  return out;
}

/**
 * 格式化文件类型分类的后缀预览文本（用于在左侧分类副标题展示支持的后缀）
 */
export function formatExtensionsPreview(extensions: readonly string[]): string {
  if (!extensions || extensions.length === 0) return "";
  return extensions.map((ext) => `.${ext}`).join(" ");
}

/**
 * 根据选中的分类 ID 列表合并去重后的扩展名集合（用于多选叠加检索）
 */
export function collectSelectedExtensions(
  categories: readonly FileTypeCategoryItem[],
  selectedIds: readonly string[]
): string[] {
  if (!selectedIds || selectedIds.length === 0) return [];
  const idSet = new Set(selectedIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const cat of categories) {
    if (!idSet.has(cat.id)) continue;
    for (const ext of cat.extensions) {
      const lower = ext.toLowerCase();
      if (lower && !seen.has(lower)) {
        seen.add(lower);
        out.push(lower);
      }
    }
  }
  return out;
}

let fallbackIdSeq = 0;

/**
 * 生成自定义位置/文件类型分类的稳定 ID（优先使用 WebCrypto randomUUID，不引入额外权限）
 */
export function createStableId(prefix: string): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === "function") {
    return `${prefix}_${webCrypto.randomUUID().slice(0, 8)}`;
  }
  fallbackIdSeq += 1;
  return `${prefix}_${Date.now()}_${fallbackIdSeq}`;
}

/**
 * 从路径中提取末级目录名，用于在用户选择文件夹后自动填充名称字段
 */
export function inferFolderDisplayName(folderPath: string): string {
  const normalized = normalizeLocationPath(folderPath);
  if (!normalized) return "";
  if (/^[a-zA-Z]:\\$/.test(normalized)) return normalized.slice(0, 2);
  if (normalized === "/") return "/";
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || normalized;
}
