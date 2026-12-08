export type SortOption =
  | "relevance"
  | "name-asc"
  | "name-desc"
  | "size-desc"
  | "size-asc"
  | "mtime-desc"
  | "mtime-asc";

export type TypeFilter =
  | "all"
  | "document"
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "code"
  | "folder"
  | "media" // 向后兼容
  | "app"
  | "other"; // 不属于以上任何一类（以前误归为文档）

export type KindFilter = "all" | "file" | "directory";

export type TimeFilter = "any" | "today" | "7d" | "30d";

export type SizeFilter = "any" | "gt10mb" | "gt50mb" | "gt100mb" | "empty";

export type SidebarSectionId = "presets" | "types" | "filters" | "history";

export type QuickViewPreset = "today" | "week" | "large";

export interface SidebarLayoutConfig {
  sectionOrder: SidebarSectionId[];
  collapsedSections: Record<string, boolean>;
}

export interface CustomLocationItem {
  id: string;
  name: string;
  path: string;
}

export type BuiltinFileTypeKey = "document" | "spreadsheet" | "image" | "video" | "audio";

export interface FileTypeCategoryItem {
  id: string;
  /** 内置默认分类标识；未自定义重命名时按当前语言展示译名 */
  builtinKey?: BuiltinFileTypeKey;
  /** 用户自定义分类名称（或对内置分类重命名后的名称） */
  name: string;
  /** 规范化后的小写无前导点后缀列表 */
  extensions: string[];
}

export interface SearchPreferences {
  sortOption: SortOption;
  includeHidden: boolean;
}

export interface SearchBookmark {
  id: string;
  title: string;
  query: string;
  typeFilter: TypeFilter;
  /** 兼容新版多选文件类型分类 ID 列表（不含 folder 时走扩展名合集） */
  selectedTypeIds?: string[];
  /** 保存书签时生效的自定义后缀快照，防止后续删除分类导致书签失效 */
  activeExtensions?: string[];
  kindFilter: KindFilter;
  timeFilter: TimeFilter;
  sizeFilter: SizeFilter;
  pathPrefix: string;
  sortOption: SortOption;
  includeHidden: boolean;
  createdAt: number;
}

export interface VolumeScope {
  path: string;
  label: string;
  fileSystem: string;
  totalBytes: number;
  availableBytes: number;
}

export interface CommonFolderScope {
  id: "desktop" | "downloads" | "documents";
  path: string;
}

export interface IndexerStats {
  totalIndexed: number;
  indexType: string;
  indexing: boolean;
  indexedDrives: string[];
  sidecarState?: string;
}

export interface IndexRefreshResult {
  ok: boolean;
  mode: "sync" | "rebuild";
  totalIndexed: number;
  changed?: boolean;
  addedCount?: number;
  removedCount?: number;
  elapsedMs?: number;
  message: string;
}

export interface BatchTrashSummary {
  trashedPaths: string[];
  skippedDirs: string[];
  failures: Array<{ path: string; name: string; reason: string }>;
}

export interface FileRecord {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtime: number;
  category?: TypeFilter;
  extension?: string;
  acronym?: string;
  pinyin?: string;
  md5?: string;
  sha256?: string;
  attributes?: {
    isHidden?: boolean;
    isReadOnly?: boolean;
    isSystem?: boolean;
  };
}

export interface FileQuickLookResult {
  path: string;
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
  category: TypeFilter;
  previewType: "code" | "image" | "markdown" | "directory" | "binary" | "empty" | "error";
  content?: string;
  codeLanguage?: string;
  totalLines?: number;
  truncated?: boolean;
  dirEntries?: Array<{ name: string; isDir: boolean }>;
  /** 文件夹预览：宿主扫描达到上限，只拿到了部分直接子项 */
  partial?: boolean;
  error?: string;
}

export interface FileActionResult {
  success: boolean;
  message: string;
  path: string;
  error?: string;
}
