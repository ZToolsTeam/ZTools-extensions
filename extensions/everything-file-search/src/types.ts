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

export type SizeFilter = "any" | "gt10mb" | "gt100mb" | "empty";

export interface SearchPreferences {
  sortOption: SortOption;
  includeHidden: boolean;
  livePreview: boolean;
}

export interface SearchBookmark {
  id: string;
  title: string;
  query: string;
  typeFilter: TypeFilter;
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
