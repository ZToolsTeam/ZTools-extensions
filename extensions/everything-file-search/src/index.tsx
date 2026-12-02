import React from "@ztools/declarative-ui";
import {
  List,
  Detail,
  ActionPanel,
  Action,
  Icon,
  showToast,
  Toast,
  Clipboard,
  LocalStorage,
  confirmAlert
} from "@ztools/declarative-ui";
import { useState, useEffect, useRef, useLocale, getLocale } from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import {
  FileRecord,
  SortOption,
  TypeFilter,
  KindFilter,
  TimeFilter,
  SizeFilter,
  SearchPreferences,
  SearchBookmark,
  VolumeScope,
  CommonFolderScope,
  IndexerStats,
  FileQuickLookResult,
  FileActionResult
} from "./types.js";
import {
  formatBytes,
  truncatePath,
  getFileCategory,
  getNotInClientMessage,
  supportsSystemQuickLook,
  sortAndFilterFiles,
  reverseSortOption,
  composeEffectiveQuery,
  formatRelativeMtime,
  formatIndexedCount,
  searchLocalFilesDetailed,
  getFileQuickLook,
  calculateFileSha256,
  openFile,
  revealFile,
  moveToTrash,
  batchMoveToTrash,
  copyFileToClipboard,
  quickLookFile,
  getIndexerStats,
  refreshFileIndex,
  loadCommonFolders,
  loadMountedVolumes
} from "./search-service.js";
import { isRealElectronHost } from "./native-ipc.js";
import { resolveErrorMessage } from "./error-i18n.js";

/** 文件管理器与回收站的系统叫法：macOS 为「访达」「废纸篓」，Windows 为「资源管理器」「回收站」 */
const platformNames = () => supportsSystemQuickLook()
  ? { manager: t("fmMac"), trash: t("trashMac") }
  : { manager: t("fmWin"), trash: t("trashWin") };

/** 预览页自动计算 SHA-256 的体积上限；更大的文件按需在列表动作里计算，不在打开预览时读完整个大文件 */
const AUTO_SHA256_MAX_BYTES = 64 * 1024 * 1024;

/** 输入停顿多久后才发起检索；同时用递增序号只采用最新一次检索的结果 */
export const SEARCH_DEBOUNCE_MS = 120;

/** 每页从底层引擎拉取的最大条数（支持分页续拉） */
export const PAGE_SIZE = 100;

const STORAGE_KEYS = {
  preferences: "efs:preferences:v1",
  bookmarks: "efs:bookmarks:v1",
  history: "efs:history:v1"
} as const;

const MAX_HISTORY_ITEMS = 8;
const MAX_BOOKMARKS = 12;

const SORT_OPTIONS: readonly SortOption[] = [
  "relevance",
  "mtime-desc",
  "mtime-asc",
  "size-desc",
  "size-asc",
  "name-asc",
  "name-desc"
];

const DEFAULT_PREFERENCES: SearchPreferences = {
  sortOption: "relevance",
  includeHidden: false,
  livePreview: false
};

function sortOptionLabel(opt: SortOption): string {
  switch (opt) {
    case "relevance": return t("sortRelevance");
    case "name-asc": return t("sortNameAsc");
    case "name-desc": return t("sortNameDesc");
    case "size-desc": return t("sortSizeDesc");
    case "size-asc": return t("sortSizeAsc");
    case "mtime-desc": return t("sortMtimeDesc");
    case "mtime-asc": return t("sortMtimeAsc");
  }
}

function parentDirectoryOf(dirPath: string): string {
  const trimmed = dirPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  if (/^[a-zA-Z]:$/.test(trimmed)) return "";
  const sep = trimmed.includes("\\") ? "\\" : "/";
  const idx = trimmed.lastIndexOf(sep);
  if (idx <= 0) return sep === "/" && trimmed.length > 1 ? "/" : "";
  const parent = trimmed.slice(0, idx);
  if (/^[a-zA-Z]:$/.test(parent)) return `${parent}\\`;
  return parent;
}

function fileIconFor(file: FileRecord): Icon {
  if (file.isDir) return Icon.Folder;
  const category = getFileCategory(file.name, false);
  if (category === "image") return Icon.Image;
  if (category === "video") return Icon.Video;
  if (category === "audio") return Icon.Play;
  if (category === "code") return Icon.Code;
  if (category === "archive") return Icon.HardDrive;
  if (category === "app") return Icon.Terminal;
  return Icon.Document;
}

function buildQuickLookMarkdown(file: FileRecord, ql: FileQuickLookResult | null): string {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  let markdown = `# ${file.name}\n\n`;

  if (!ql) {
    markdown += t("qlReading");
  } else if (ql.previewType === "error") {
    markdown += t("qlReadErrTitle", {
      error: resolveErrorMessage(ql, t("qlReadErrDefault")),
      hint: supportsSystemQuickLook() ? t("qlReadErrHintMac") : t("qlReadErrHintOther")
    });
  } else if (ql.previewType === "empty") {
    markdown += t("qlEmptyFileMd");
  } else if (ql.previewType === "directory") {
    markdown += t("qlDirHeading", { count: ql.totalLines ?? 0, plus: ql.partial ? "+" : "" });
    if (ql.dirEntries && ql.dirEntries.length > 0) {
      markdown += ql.dirEntries
        .map((e) => `- \`${e.name}${e.isDir ? "/" : ""}\`${e.isDir ? t("qlDirSuffix") : ""}`)
        .join("\n");
      if (ql.truncated) markdown += t("qlDirTruncated");
      if (ql.partial) markdown += t("qlDirPartial");
    } else {
      markdown += ql.partial ? t("qlDirEmptyPartial") : t("qlDirEmpty");
    }
  } else if (ql.previewType === "image") {
    markdown += `![${t("qlImageAlt")}](${ql.content})`;
  } else if (ql.previewType === "markdown") {
    markdown += `${ql.content}\n\n`;
    if (ql.truncated) markdown += t("qlTextTruncated");
  } else if (ql.previewType === "code") {
    markdown += `\`\`\`${ql.codeLanguage || ext}\n${ql.content}\n\`\`\`\n\n`;
    if (ql.truncated) markdown += t("qlCodeTruncated");
  } else {
    markdown += `> ${ql.content || t("qlBinaryFallback")}`;
  }
  return markdown;
}

async function toastResult(res: FileActionResult) {
  await showToast(res.success ? Toast.Style.Success : Toast.Style.Failure, res.message);
}

/** 详情页与主列表复用的文件核心打开/定位/QuickLook 动作 */
function renderCoreFileActions(file: FileRecord) {
  const isDir = file.isDir;
  return (
    <>
      <Action
        title={isDir ? t("actionOpenFolder") : t("actionOpenFile")}
        icon={isDir ? Icon.Folder : Icon.Document}
        onAction={async () => toastResult(await openFile(file.path))}
      />
      <Action
        title={t("actionRevealInFm", { fm: platformNames().manager })}
        icon={Icon.Folder}
        shortcut={{ modifiers: ["ctrl"], key: "enter" }}
        onAction={async () => toastResult(await revealFile(file.path))}
      />
      {supportsSystemQuickLook() ? (
        <Action
          title={t("actionQuickLookSys")}
          icon={Icon.Eye}
          shortcut={{ modifiers: ["ctrl"], key: "y" }}
          onAction={async () => toastResult(await quickLookFile(file.path))}
        />
      ) : null}
    </>
  );
}

function isValidSortOption(value: unknown): value is SortOption {
  return typeof value === "string" && (SORT_OPTIONS as readonly string[]).includes(value);
}

export * from "./types.js";
export * from "./search-service.js";

/**
 * 即时预览视图（从动作面板进入）
 * 显示选中文件的内容预览，或文件夹的直接子项
 */
export function FileQuickLookDetailView({
  file,
  initialQuickLook
}: {
  file: FileRecord;
  initialQuickLook?: FileQuickLookResult;
}) {
  useLocale();
  const [quickLook, setQuickLook] = useState<FileQuickLookResult | null>(initialQuickLook || null);
  const [sha256, setSha256] = useState<string>("");
  const [sha256Note, setSha256Note] = useState<string>("");

  React.useEffect(() => {
    let alive = true;
    if (!initialQuickLook) {
      void getFileQuickLook(file).then((value) => { if (alive) setQuickLook(value); });
    }
    if (file.isDir) {
      setSha256Note("");
    } else if (file.size > AUTO_SHA256_MAX_BYTES) {
      setSha256Note(t("sha256LargeFileNote"));
    } else {
      void calculateFileSha256(file.path).then(
        (hash) => { if (alive) { setSha256(hash); setSha256Note(""); } },
        (err) => { if (alive) { setSha256(""); setSha256Note(t("sha256CalcFailedNote", { error: err instanceof Error ? err.message : String(err) })); } }
      );
    }
    return () => { alive = false; };
  }, [file.path]);

  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const ql = quickLook;
  const markdown = buildQuickLookMarkdown(file, ql);

  return (
    <Detail
      markdown={markdown}
      navigationTitle={t("qlNavTitle", { name: file.name })}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title={t("metaName")} text={file.name} icon={Icon.Document} />
          <Detail.Metadata.Label title={t("metaLocation")} text={file.path} icon={Icon.Folder} />
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label
            title={t("metaSize")}
            text={file.isDir ? t("folderLabel") : formatBytes(file.size)}
            icon={Icon.HardDrive}
          />
          <Detail.Metadata.Label
            title={t("metaModified")}
            text={file.mtime > 0 ? new Date(file.mtime).toLocaleString(getLocale()) : t("unknownTime")}
            icon={Icon.Calendar}
          />
          {ql?.totalLines !== undefined && ql.previewType === "code" && (
            <Detail.Metadata.Label
              title={t("metaLines")}
              text={t("metaLinesText", { count: ql.totalLines, trunc: ql.truncated ? t("metaLinesTruncated") : "" })}
              icon={Icon.List}
            />
          )}
          {sha256 || sha256Note ? (
            <Detail.Metadata.Label
              title="SHA-256"
              text={sha256 ? `${sha256.slice(0, 16)}...` : sha256Note}
              icon={Icon.Lock}
            />
          ) : null}
          <Detail.Metadata.TagList title={t("metaCategory")}>
            <Detail.Metadata.TagList.Item
              text={file.isDir ? t("metaDirTag") : `.${ext.toUpperCase() || "FILE"}`}
            />
          </Detail.Metadata.TagList>
        </Detail.Metadata>
      }
      actions={
        <ActionPanel title={t("actionPanelOps")}>
          {renderCoreFileActions(file)}
          <Action.CopyToClipboard
            title={t("actionCopyAbsPath")}
            content={file.path}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "c" }}
          />
          <Action.CopyToClipboard
            title={t("actionCopyName")}
            content={file.name}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "n" }}
          />
          {sha256 ? (
            <Action.CopyToClipboard
              title={t("actionCopySha256")}
              content={sha256}
              shortcut={{ modifiers: ["ctrl", "shift"], key: "h" }}
            />
          ) : null}
        </ActionPanel>
      }
    />
  );
}

/**
 * 根命令：文件秒搜（布局二：左侧导航与精细筛选树 + 右侧可勾选结果明细列表）
 * 顶栏搜索框右侧提供直选排序下拉；状态条提供实时预览与刷新索引两个全局动作。
 */
export default function EverythingFileSearchCommand() {
  useLocale();
  const inClient = isRealElectronHost();

  const [query, setQuery] = useState("");
  const [sortOption, setSortOption] = useState<SortOption>(DEFAULT_PREFERENCES.sortOption);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("any");
  const [sizeFilter, setSizeFilter] = useState<SizeFilter>("any");
  const [includeHidden, setIncludeHidden] = useState<boolean>(DEFAULT_PREFERENCES.includeHidden);
  const [livePreview, setLivePreview] = useState<boolean>(DEFAULT_PREFERENCES.livePreview);
  const [pathPrefix, setPathPrefix] = useState("");
  const [activeNavId, setActiveNavId] = useState("preset:all");

  const [allFiles, setAllFiles] = useState<FileRecord[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(() => inClient);
  const [searchError, setSearchError] = useState("");
  const [scopeNotice, setScopeNotice] = useState("");

  const [checkedPaths, setCheckedPaths] = useState<string[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState("");
  const [previewCache, setPreviewCache] = useState<Record<string, FileQuickLookResult>>({});
  const [commonFolders, setCommonFolders] = useState<CommonFolderScope[]>([]);
  const [volumes, setVolumes] = useState<VolumeScope[]>([]);
  const [indexerStats, setIndexerStats] = useState<IndexerStats | null>(null);
  const [isRefreshingIndex, setIsRefreshingIndex] = useState(false);

  const [bookmarks, setBookmarks] = useState<SearchBookmark[]>([]);
  const [history, setHistory] = useState<string[]>([]);

  const searchSeqRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aliveRef = useRef(true);
  const prefsRef = useRef<SearchPreferences>(DEFAULT_PREFERENCES);
  prefsRef.current = { sortOption, includeHidden, livePreview };

  const persistPreferences = (next: SearchPreferences) => {
    void LocalStorage.setItem(STORAGE_KEYS.preferences, next).catch((err) => {
      console.warn("[everything-file-search] persistPreferences failed:", err);
    });
  };

  const recordSearchHistory = (text: string) => {
    const clean = text.trim();
    if (clean.length < 2) return;
    setHistory((prev) => {
      const updated = [clean, ...prev.filter((item) => item !== clean)].slice(0, MAX_HISTORY_ITEMS);
      void LocalStorage.setItem(STORAGE_KEYS.history, updated).catch((err) => {
        console.warn("[everything-file-search] recordSearchHistory failed:", err);
      });
      return updated;
    });
  };

  const runSearch = (
    text: string,
    delayMs: number,
    overrides?: {
      typeFilter?: TypeFilter;
      kindFilter?: KindFilter;
      timeFilter?: TimeFilter;
      sizeFilter?: SizeFilter;
      includeHidden?: boolean;
      sortBy?: SortOption;
      pathPrefix?: string;
      offset?: number;
      append?: boolean;
      recordHistory?: boolean;
    }
  ) => {
    const activeType = overrides?.typeFilter ?? typeFilter;
    const activeKind = overrides?.kindFilter ?? kindFilter;
    const activeTime = overrides?.timeFilter ?? timeFilter;
    const activeSize = overrides?.sizeFilter ?? sizeFilter;
    const activeHidden = overrides?.includeHidden ?? includeHidden;
    const activeSort = overrides?.sortBy ?? sortOption;
    const activePrefix = overrides?.pathPrefix ?? pathPrefix;
    const offset = overrides?.offset ?? 0;
    const append = overrides?.append === true;

    const effectiveQuery = composeEffectiveQuery(text, activeTime, activeSize);

    const seq = ++searchSeqRef.current;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setIsLoading(true);
    debounceTimerRef.current = setTimeout(async () => {
      debounceTimerRef.current = null;
      let results: FileRecord[] = [];
      let notice = "";
      let failure = "";
      let matchedTotal = 0;
      let more = false;
      let costMs: number | undefined;
      try {
        const outcome = await searchLocalFilesDetailed(effectiveQuery, PAGE_SIZE, undefined, {
          offset,
          typeFilter: activeType,
          kind: activeKind,
          sortBy: activeSort,
          includeHidden: activeHidden,
          pathPrefix: activePrefix
        });
        results = outcome.files;
        notice = outcome.scopeNotice;
        matchedTotal = outcome.totalMatches;
        more = outcome.hasMore;
        costMs = outcome.elapsedMs;
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      if (!aliveRef.current || seq !== searchSeqRef.current) return;
      setSearchError(failure);
      setScopeNotice(notice);
      setTotalMatches(matchedTotal);
      setHasMore(more);
      setElapsedMs(costMs);
      if (append) {
        setAllFiles((prev) => {
          const seen = new Set(prev.map((item) => item.path));
          return [...prev, ...results.filter((item) => !seen.has(item.path))];
        });
      } else {
        setAllFiles(results);
        setCheckedPaths([]);
      }
      if (!failure && overrides?.recordHistory) {
        recordSearchHistory(text);
      }
      setIsLoading(false);
    }, delayMs);
  };

  useEffect(() => {
    aliveRef.current = true;
    let initialPrefs = DEFAULT_PREFERENCES;

    const bootstrap = async () => {
      try {
        const [savedPrefs, savedBookmarks, savedHistory] = await Promise.all([
          LocalStorage.getItem<Partial<SearchPreferences>>(STORAGE_KEYS.preferences).catch(() => undefined),
          LocalStorage.getItem<SearchBookmark[]>(STORAGE_KEYS.bookmarks).catch(() => undefined),
          LocalStorage.getItem<string[]>(STORAGE_KEYS.history).catch(() => undefined)
        ]);
        if (!aliveRef.current) return;

        if (savedPrefs && typeof savedPrefs === "object") {
          const restoredSort = isValidSortOption(savedPrefs.sortOption)
            ? savedPrefs.sortOption
            : DEFAULT_PREFERENCES.sortOption;
          const restoredHidden = typeof savedPrefs.includeHidden === "boolean"
            ? savedPrefs.includeHidden
            : DEFAULT_PREFERENCES.includeHidden;
          const restoredPreview = typeof savedPrefs.livePreview === "boolean"
            ? savedPrefs.livePreview
            : DEFAULT_PREFERENCES.livePreview;
          initialPrefs = {
            sortOption: restoredSort,
            includeHidden: restoredHidden,
            livePreview: restoredPreview
          };
          setSortOption(restoredSort);
          setIncludeHidden(restoredHidden);
          setLivePreview(restoredPreview);
        }
        if (Array.isArray(savedBookmarks)) {
          setBookmarks(savedBookmarks.filter((b) => b && typeof b.id === "string"));
        }
        if (Array.isArray(savedHistory)) {
          setHistory(savedHistory.filter((h) => typeof h === "string" && h.trim().length > 0).slice(0, MAX_HISTORY_ITEMS));
        }
      } catch {
        // 忽略存储读取异常，使用默认配置
      }

      if (!aliveRef.current) return;
      if (isRealElectronHost()) {
        runSearch("", 0, {
          sortBy: initialPrefs.sortOption,
          includeHidden: initialPrefs.includeHidden
        });
        void Promise.allSettled([
          loadCommonFolders(),
          loadMountedVolumes(),
          getIndexerStats()
        ]).then(([foldersRes, drivesRes, statsRes]) => {
          if (!aliveRef.current) return;
          if (foldersRes.status === "fulfilled" && foldersRes.value.length > 0) setCommonFolders(foldersRes.value);
          if (drivesRes.status === "fulfilled" && drivesRes.value.length > 0) setVolumes(drivesRes.value);
          if (statsRes.status === "fulfilled" && statsRes.value) setIndexerStats(statsRes.value);
        });
      }
    };

    void bootstrap();

    return () => {
      aliveRef.current = false;
      searchSeqRef.current++;
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    };
  }, []);

  const displayedFiles = sortAndFilterFiles(allFiles, sortOption, typeFilter, kindFilter);
  const totalSizeBytes = displayedFiles.reduce((acc, f) => acc + (f.isDir ? 0 : f.size || 0), 0);

  // 实时侧边预览：选中项变化且开启 livePreview 时，懒加载该文件的 QuickLook 内容
  const activePreviewFile = displayedFiles.find((f) => f.path === selectedFilePath) || displayedFiles[0];
  useEffect(() => {
    if (!livePreview || !inClient || !activePreviewFile) return;
    if (previewCache[activePreviewFile.path]) return;
    let alive = true;
    void getFileQuickLook(activePreviewFile).then((ql) => {
      if (!alive || !aliveRef.current) return;
      setPreviewCache((prev) => ({ ...prev, [activePreviewFile.path]: ql }));
    });
    return () => { alive = false; };
  }, [livePreview, activePreviewFile?.path]);

  const handleSearchTextChange = (text: string) => {
    setQuery(text);
    runSearch(text, SEARCH_DEBOUNCE_MS, { recordHistory: true });
  };

  const handleSortChange = (nextSort: SortOption) => {
    setSortOption(nextSort);
    persistPreferences({ ...prefsRef.current, sortOption: nextSort });
    if (inClient) {
      runSearch(query, 0, { sortBy: nextSort, offset: 0, append: false });
    }
  };

  const handleReverseSort = () => {
    handleSortChange(reverseSortOption(sortOption));
  };

  const handleTypeFilterChange = (nextType: TypeFilter, navId?: string) => {
    setTypeFilter(nextType);
    if (navId) setActiveNavId(navId);
    if (inClient) {
      runSearch(query, 0, { typeFilter: nextType, offset: 0, append: false });
    }
  };

  const handleKindFilterChange = (nextKind: KindFilter) => {
    setKindFilter(nextKind);
    if (inClient) {
      runSearch(query, 0, { kindFilter: nextKind, offset: 0, append: false });
    }
  };

  const handleTimeFilterChange = (nextTime: TimeFilter) => {
    setTimeFilter(nextTime);
    if (inClient) {
      runSearch(query, 0, { timeFilter: nextTime, offset: 0, append: false });
    }
  };

  const handleSizeFilterChange = (nextSize: SizeFilter) => {
    setSizeFilter(nextSize);
    if (inClient) {
      runSearch(query, 0, { sizeFilter: nextSize, offset: 0, append: false });
    }
  };

  const handleToggleIncludeHidden = () => {
    const next = !includeHidden;
    setIncludeHidden(next);
    persistPreferences({ ...prefsRef.current, includeHidden: next });
    if (inClient) {
      runSearch(query, 0, { includeHidden: next, offset: 0, append: false });
    }
  };

  const handleToggleLivePreview = () => {
    const next = !livePreview;
    setLivePreview(next);
    persistPreferences({ ...prefsRef.current, livePreview: next });
  };

  const handleScopeDirectory = (nextDir: string, navId?: string) => {
    setPathPrefix(nextDir);
    if (navId) setActiveNavId(navId);
    else setActiveNavId(nextDir ? "scope:custom" : "preset:all");
    if (inClient) {
      runSearch(query, 0, { pathPrefix: nextDir, offset: 0, append: false });
    }
  };

  const handleApplyPreset = (preset: "all" | "today" | "week" | "large") => {
    setActiveNavId(`preset:${preset}`);
    if (preset === "all") {
      setPathPrefix("");
      setTypeFilter("all");
      setKindFilter("all");
      setTimeFilter("any");
      setSizeFilter("any");
      if (inClient) {
        runSearch(query, 0, {
          pathPrefix: "",
          typeFilter: "all",
          kindFilter: "all",
          timeFilter: "any",
          sizeFilter: "any",
          offset: 0,
          append: false
        });
      }
      return;
    }
    if (preset === "today") {
      setTimeFilter("today");
      setSortOption("mtime-desc");
      persistPreferences({ ...prefsRef.current, sortOption: "mtime-desc" });
      if (inClient) {
        runSearch(query, 0, { timeFilter: "today", sortBy: "mtime-desc", offset: 0, append: false });
      }
      return;
    }
    if (preset === "week") {
      setTimeFilter("7d");
      setSortOption("mtime-desc");
      persistPreferences({ ...prefsRef.current, sortOption: "mtime-desc" });
      if (inClient) {
        runSearch(query, 0, { timeFilter: "7d", sortBy: "mtime-desc", offset: 0, append: false });
      }
      return;
    }
    setSizeFilter("gt10mb");
    setKindFilter("file");
    setSortOption("size-desc");
    persistPreferences({ ...prefsRef.current, sortOption: "size-desc" });
    if (inClient) {
      runSearch(query, 0, { sizeFilter: "gt10mb", kindFilter: "file", sortBy: "size-desc", offset: 0, append: false });
    }
  };

  const handleResetFilters = async () => {
    setQuery("");
    setTypeFilter("all");
    setKindFilter("all");
    setTimeFilter("any");
    setSizeFilter("any");
    setPathPrefix("");
    setActiveNavId("preset:all");
    if (inClient) {
      runSearch("", 0, {
        typeFilter: "all",
        kindFilter: "all",
        timeFilter: "any",
        sizeFilter: "any",
        pathPrefix: "",
        offset: 0,
        append: false
      });
    }
    await showToast(Toast.Style.Success, t("toastFiltersReset"));
  };

  const handleSaveBookmark = async () => {
    const hasFilter = Boolean(
      query.trim() ||
      typeFilter !== "all" ||
      kindFilter !== "all" ||
      timeFilter !== "any" ||
      sizeFilter !== "any" ||
      pathPrefix
    );
    if (!hasFilter) {
      await showToast(Toast.Style.Failure, t("toastBookmarkEmpty"));
      return;
    }
    const titleParts: string[] = [];
    if (query.trim()) titleParts.push(query.trim());
    if (pathPrefix) titleParts.push(truncatePath(pathPrefix, 20));
    if (typeFilter !== "all") titleParts.push(typeFilter);
    if (timeFilter !== "any") titleParts.push(timeFilter);
    if (sizeFilter !== "any") titleParts.push(sizeFilter);
    const title = titleParts.join(" · ") || t("navAllFiles");
    const bookmark: SearchBookmark = {
      id: `bm_${Date.now()}`,
      title,
      query,
      typeFilter,
      kindFilter,
      timeFilter,
      sizeFilter,
      pathPrefix,
      sortOption,
      includeHidden,
      createdAt: Date.now()
    };
    const next = [bookmark, ...bookmarks].slice(0, MAX_BOOKMARKS);
    try {
      await LocalStorage.setItem(STORAGE_KEYS.bookmarks, next);
      if (!aliveRef.current) return;
      setBookmarks(next);
      await showToast(Toast.Style.Success, t("toastBookmarkSaved", { title }));
    } catch (err) {
      if (aliveRef.current) {
        await showToast(Toast.Style.Failure, err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleApplyBookmark = (bm: SearchBookmark) => {
    setQuery(bm.query);
    setTypeFilter(bm.typeFilter);
    setKindFilter(bm.kindFilter);
    setTimeFilter(bm.timeFilter);
    setSizeFilter(bm.sizeFilter);
    setPathPrefix(bm.pathPrefix);
    setSortOption(bm.sortOption);
    setIncludeHidden(bm.includeHidden);
    setActiveNavId(`bm:${bm.id}`);
    persistPreferences({ ...prefsRef.current, sortOption: bm.sortOption, includeHidden: bm.includeHidden });
    if (inClient) {
      runSearch(bm.query, 0, {
        typeFilter: bm.typeFilter,
        kindFilter: bm.kindFilter,
        timeFilter: bm.timeFilter,
        sizeFilter: bm.sizeFilter,
        pathPrefix: bm.pathPrefix,
        sortBy: bm.sortOption,
        includeHidden: bm.includeHidden,
        offset: 0,
        append: false
      });
    }
  };

  const handleDeleteBookmark = async (id: string) => {
    const next = bookmarks.filter((b) => b.id !== id);
    try {
      await LocalStorage.setItem(STORAGE_KEYS.bookmarks, next);
      if (!aliveRef.current) return;
      setBookmarks(next);
      await showToast(Toast.Style.Success, t("toastBookmarkRemoved"));
    } catch (err) {
      if (aliveRef.current) {
        await showToast(Toast.Style.Failure, err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleDeleteHistory = (term: string) => {
    const next = history.filter((h) => h !== term);
    setHistory(next);
    void LocalStorage.setItem(STORAGE_KEYS.history, next).catch((err) => {
      console.warn("[everything-file-search] handleDeleteHistory failed:", err);
    });
  };

  const handleClearHistory = async () => {
    try {
      await LocalStorage.removeItem(STORAGE_KEYS.history);
      if (!aliveRef.current) return;
      setHistory([]);
      await showToast(Toast.Style.Success, t("toastHistoryCleared"));
    } catch (err) {
      if (aliveRef.current) {
        await showToast(Toast.Style.Failure, err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleRefreshIndex = async (mode: "sync" | "rebuild" = "sync") => {
    if (!inClient || isRefreshingIndex) return;
    setIsRefreshingIndex(true);
    try {
      const result = await refreshFileIndex(mode);
      if (!aliveRef.current) return;
      await showToast(result.ok ? Toast.Style.Success : Toast.Style.Failure, result.message);
      if (result.ok) {
        const stats = await getIndexerStats();
        if (!aliveRef.current) return;
        if (stats) setIndexerStats(stats);
        runSearch(query, 0, { offset: 0, append: false });
      }
    } finally {
      if (aliveRef.current) setIsRefreshingIndex(false);
    }
  };

  const handleViewIndexStats = async () => {
    const stats = indexerStats ?? await getIndexerStats();
    if (!aliveRef.current) return;
    if (!stats) {
      await showToast(Toast.Style.Failure, t("toastIndexStatsUnavailable"));
      return;
    }
    setIndexerStats(stats);
    const count = formatIndexedCount(stats.totalIndexed);
    const msg = stats.indexedDrives.length > 0
      ? t("toastIndexStatsMsg", { count, drives: stats.indexedDrives.join(", ") })
      : t("toastIndexStatsNoDrives", { count, type: stats.indexType || "local" });
    await showToast(Toast.Style.Success, t("toastIndexStatsTitle"), msg);
  };

  const handleLoadMore = () => {
    if (!inClient || isLoading || !hasMore) return;
    runSearch(query, 0, { offset: allFiles.length, append: true });
  };

  const handleMoveToTrash = async (file: FileRecord) => {
    const confirmed = await confirmAlert({
      title: t("confirmTrashTitle", { name: file.name, trash: platformNames().trash }),
      message: file.path,
      primaryAction: { title: t("actionMoveToTrash", { trash: platformNames().trash }), style: "destructive" },
      dismissAction: { title: t("actionCancel") }
    });
    if (!confirmed || !aliveRef.current) return;
    const res = await moveToTrash(file.path, undefined, file.isDir);
    if (!aliveRef.current) return;
    if (res.success) {
      setAllFiles((prev) => prev.filter((f) => f.path !== file.path));
      setCheckedPaths((prev) => prev.filter((p) => p !== file.path));
    }
    await toastResult(res);
  };

  const checkedSet = new Set(checkedPaths);
  const checkedFiles = displayedFiles.filter((f) => checkedSet.has(f.path));
  const checkedSizeBytes = checkedFiles.reduce((acc, f) => acc + (f.isDir ? 0 : f.size || 0), 0);
  const checkedRegularFiles = checkedFiles.filter((f) => !f.isDir);

  const handleToggleCheckPath = (filePath: string, nextChecked: boolean) => {
    setCheckedPaths((prev) => {
      if (nextChecked) {
        return prev.includes(filePath) ? prev : [...prev, filePath];
      }
      return prev.filter((p) => p !== filePath);
    });
  };

  const handleToggleCheckAll = (nextChecked: boolean) => {
    if (nextChecked) {
      setCheckedPaths(displayedFiles.map((f) => f.path));
    } else {
      setCheckedPaths([]);
    }
  };

  const handleBatchCopyPaths = async () => {
    if (checkedFiles.length === 0) return;
    await Clipboard.copy(checkedFiles.map((f) => f.path).join("\n"));
    await showToast(Toast.Style.Success, t("toastBatchCopiedPaths", { count: checkedFiles.length }));
  };

  const handleBatchTrash = async () => {
    if (checkedRegularFiles.length === 0) {
      await showToast(Toast.Style.Failure, t("toastBatchTrashNoFiles", { trash: platformNames().trash }));
      return;
    }
    const trash = platformNames().trash;
    const skippedCount = checkedFiles.length - checkedRegularFiles.length;
    const confirmed = await confirmAlert({
      title: t("confirmBatchTrashTitle", { count: checkedRegularFiles.length, trash }),
      message: t("confirmBatchTrashMsg", {
        first: checkedRegularFiles[0].name,
        more: checkedRegularFiles.length > 1 ? t("confirmBatchTrashMore", { count: checkedRegularFiles.length - 1 }) : "",
        skipNote: skippedCount > 0 ? t("confirmBatchTrashSkipDirs", { dirs: skippedCount }) : ""
      }),
      primaryAction: { title: t("actionMoveToTrash", { trash }), style: "destructive" },
      dismissAction: { title: t("actionCancel") }
    });
    if (!confirmed || !aliveRef.current) return;

    const summary = await batchMoveToTrash(checkedFiles);
    if (!aliveRef.current) return;
    if (summary.trashedPaths.length > 0) {
      const removedSet = new Set(summary.trashedPaths);
      setAllFiles((prev) => prev.filter((f) => !removedSet.has(f.path)));
      setCheckedPaths((prev) => prev.filter((p) => !removedSet.has(p)));
    }
    if (summary.failures.length === 0) {
      await showToast(Toast.Style.Success, t("toastBatchTrashDone", { count: summary.trashedPaths.length, trash }));
    } else {
      await showToast(
        Toast.Style.Failure,
        t("toastBatchTrashPartial", {
          ok: summary.trashedPaths.length,
          fail: summary.failures.length,
          reason: summary.failures[0]?.reason || ""
        })
      );
    }
  };

  const handleCopyFile = async (file: FileRecord) => toastResult(await copyFileToClipboard(file.path));

  const handleCalculateSha256 = async (file: FileRecord) => {
    try {
      const hash = await calculateFileSha256(file.path);
      await Clipboard.copy(hash);
      await showToast(Toast.Style.Success, t("toastCopiedSha256", { prefix: hash.slice(0, 16) }));
    } catch (err: unknown) {
      const message = typeof err === "object" && err !== null ? (err as { message?: unknown }).message : undefined;
      await showToast(Toast.Style.Failure, t("toastCalcSha256Failed", { error: message ? String(message) : String(err) }));
    }
  };

  const notInClientMsg = getNotInClientMessage();
  const scopeParts: string[] = [];
  if (pathPrefix) scopeParts.push(t("scopeDirPrefix", { dir: truncatePath(pathPrefix, 32) }));
  if (scopeNotice) scopeParts.push(scopeNotice);
  const scopeLead = scopeParts.length > 0 ? `${scopeParts.join(" · ")} · ` : "";
  const elapsedText = elapsedMs !== undefined && elapsedMs >= 0
    ? t("summaryElapsed", { ms: elapsedMs < 10 ? elapsedMs.toFixed(1) : Math.round(elapsedMs) })
    : "";
  const indexedPart = indexerStats
    ? indexerStats.indexing
      ? ` · ${t("indexedWarming")}`
      : indexerStats.totalIndexed > 0
        ? ` · ${t("indexedCountBrief", { count: formatIndexedCount(indexerStats.totalIndexed) })}`
        : ""
    : "";
  const remainingCount = Math.max(0, totalMatches - displayedFiles.length);
  const hasAnyFilter = Boolean(
    query.trim() ||
    typeFilter !== "all" ||
    kindFilter !== "all" ||
    timeFilter !== "any" ||
    sizeFilter !== "any" ||
    pathPrefix
  );

  const filterBarActions = [
    {
      id: "toggle-live-preview",
      title: livePreview ? t("btnDisablePreview") : t("btnEnablePreview"),
      onAction: handleToggleLivePreview
    },
    {
      id: "refresh-index",
      title: isRefreshingIndex ? t("btnRefreshingIndex") : t("btnRefreshIndex"),
      disabled: isRefreshingIndex,
      onAction: () => { void handleRefreshIndex("sync"); }
    }
  ];

  const folderLabelMap: Record<CommonFolderScope["id"], string> = {
    desktop: t("navFolderDesktop"),
    downloads: t("navFolderDownloads"),
    documents: t("navFolderDocuments")
  };

  const buildFileActions = (file: FileRecord) => {
    const isDir = file.isDir;
    const parentDir = parentDirectoryOf(file.path);
    return (
      <ActionPanel title={file.name}>
        <ActionPanel.Section title={t("secCoreActions")}>
          {renderCoreFileActions(file)}
          <Action.Push
            title={t("actionInstantPreview")}
            icon={Icon.Eye}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "y" }}
            target={() => <FileQuickLookDetailView file={file} />}
          />
          <Action
            title={t("actionTogglePreview")}
            icon={Icon.Sidebar}
            onAction={handleToggleLivePreview}
          />
        </ActionPanel.Section>

        {checkedFiles.length > 0 ? (
          <ActionPanel.Section title={t("secBatchActions", { count: checkedFiles.length })}>
            <Action
              title={t("actionBatchCopyPaths", { count: checkedFiles.length })}
              icon={Icon.Clipboard}
              onAction={handleBatchCopyPaths}
            />
            {checkedRegularFiles.length > 0 ? (
              <Action
                title={t("actionBatchTrash", { trash: platformNames().trash, count: checkedRegularFiles.length })}
                icon={Icon.Trash}
                style="destructive"
                onAction={handleBatchTrash}
              />
            ) : null}
            <Action
              title={t("actionClearChecked")}
              icon={Icon.XMarkCircle}
              onAction={() => setCheckedPaths([])}
            />
          </ActionPanel.Section>
        ) : null}

        <ActionPanel.Section title={t("secSortMenu")}>
          <Action
            title={t("actionReverseSort")}
            icon={Icon.ArrowDown}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "s" }}
            onAction={handleReverseSort}
          />
          {SORT_OPTIONS.map((opt) => (
            <Action
              key={opt}
              title={sortOption === opt ? `${sortOptionLabel(opt)} · ${t("navActiveTag")}` : sortOptionLabel(opt)}
              icon={Icon.List}
              onAction={() => handleSortChange(opt)}
            />
          ))}
        </ActionPanel.Section>

        <ActionPanel.Section title={t("secDirectoryNav")}>
          {isDir ? (
            <Action
              title={t("actionSearchInDir")}
              icon={Icon.Folder}
              shortcut={{ modifiers: ["ctrl"], key: "arrowRight" }}
              onAction={() => handleScopeDirectory(file.path)}
            />
          ) : parentDir ? (
            <Action
              title={t("actionSearchInParentDir")}
              icon={Icon.Folder}
              onAction={() => handleScopeDirectory(parentDir)}
            />
          ) : null}
          {pathPrefix ? (
            <Action
              title={t("actionParentDirScope")}
              icon={Icon.ArrowLeft}
              shortcut={{ modifiers: ["ctrl"], key: "arrowLeft" }}
              onAction={() => handleScopeDirectory(parentDirectoryOf(pathPrefix))}
            />
          ) : null}
          {pathPrefix ? (
            <Action
              title={t("actionExitDirScope")}
              icon={Icon.Globe}
              onAction={() => handleScopeDirectory("")}
            />
          ) : null}
          <Action
            title={t("actionSaveBookmark")}
            icon={Icon.Star}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "d" }}
            onAction={handleSaveBookmark}
          />
          {hasAnyFilter ? (
            <Action
              title={t("actionResetFilters")}
              icon={Icon.ArrowClockwise}
              shortcut={{ modifiers: ["ctrl", "shift"], key: "r" }}
              onAction={handleResetFilters}
            />
          ) : null}
          <Action
            title={t("actionSyncIndex")}
            icon={Icon.ArrowClockwise}
            onAction={() => handleRefreshIndex("sync")}
          />
          <Action
            title={t("actionRebuildIndex")}
            icon={Icon.HardDrive}
            onAction={() => handleRefreshIndex("rebuild")}
          />
          <Action
            title={t("actionViewIndexStats")}
            icon={Icon.Info}
            onAction={handleViewIndexStats}
          />
        </ActionPanel.Section>

        <ActionPanel.Section title={t("secQuickCopy")}>
          <Action.CopyToClipboard
            title={t("actionCopyAbsPath")}
            content={file.path}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "c" }}
          />
          {parentDir ? (
            <Action.CopyToClipboard
              title={t("actionCopyParentPath")}
              content={parentDir}
            />
          ) : null}
          <Action.CopyToClipboard
            title={t("actionCopyName")}
            content={file.name}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "n" }}
          />
          <Action
            title={t("actionCopyFileObj")}
            icon={Icon.Clipboard}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "v" }}
            onAction={() => handleCopyFile(file)}
          />
          <Action
            title={t("actionCalcCopySha256")}
            icon={Icon.Lock}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "h" }}
            onAction={() => handleCalculateSha256(file)}
          />
        </ActionPanel.Section>

        {/* 宿主不允许回收文件夹（误删整个目录后果太大），文件夹结果不提供该动作 */}
        {isDir ? null : (
          <ActionPanel.Section title={t("secFileManage")}>
            <Action
              title={t("actionMoveToTrash", { trash: platformNames().trash })}
              icon={Icon.Trash}
              style="destructive"
              shortcut={{ modifiers: ["ctrl", "shift"], key: "backspace" }}
              onAction={() => handleMoveToTrash(file)}
            />
          </ActionPanel.Section>
        )}
      </ActionPanel>
    );
  };

  // 构建右侧列表项（布局二：subList.items；非客户端或失败时展示错误节点）
  const subListItems = (() => {
    if (!inClient) {
      return [
        <List.Item
          key="search-error"
          id="search-error"
          title={notInClientMsg}
          subtitle={t("notInClientSub")}
          icon={Icon.ExclamationMark}
          accessories={[{ text: t("searchErrTitle") }]}
        />
      ];
    }
    if (searchError) {
      return [
        <List.Item
          key="search-error"
          id="search-error"
          title={t("searchErrTitle")}
          subtitle={searchError}
          icon={Icon.ExclamationMark}
          accessories={[{ text: t("actionRetrySearch") }]}
          actions={
            <ActionPanel>
              <Action title={t("actionRetrySearch")} icon={Icon.ArrowClockwise} onAction={() => runSearch(query, 0)} />
            </ActionPanel>
          }
        />
      ];
    }
    const items = displayedFiles.map((file) => {
      const mtimeLabel = formatRelativeMtime(file.mtime);
      const sizeLabel = file.isDir ? t("folderLabel") : formatBytes(file.size);
      const accessories = mtimeLabel
        ? [{ text: mtimeLabel }, { text: sizeLabel }]
        : [{ text: sizeLabel }];
      const cachedQl = livePreview ? previewCache[file.path] : undefined;
      return (
        <List.Item
          key={file.path}
          id={file.path}
          title={file.name}
          subtitle={truncatePath(file.path)}
          icon={fileIconFor(file)}
          checkable
          checked={checkedSet.has(file.path)}
          onCheckChange={(checked) => handleToggleCheckPath(file.path, checked)}
          onSelect={() => setSelectedFilePath(file.path)}
          accessories={accessories}
          detail={livePreview ? <List.Item.Detail markdown={buildQuickLookMarkdown(file, cachedQl ?? null)} /> : undefined}
          actions={buildFileActions(file)}
        />
      );
    });
    if (hasMore && remainingCount > 0) {
      const nextCount = Math.min(PAGE_SIZE, remainingCount);
      items.push(
        <List.Item
          key="load-more-results"
          id="load-more-results"
          title={t("loadMoreTitle", { count: nextCount })}
          subtitle={t("loadMoreSubtitle", { remaining: remainingCount })}
          icon={Icon.ArrowDown}
          accessories={[{ text: `+${nextCount}` }]}
          actions={
            <ActionPanel>
              <Action
                title={t("loadMoreTitle", { count: nextCount })}
                icon={Icon.ArrowDown}
                onAction={handleLoadMore}
              />
            </ActionPanel>
          }
        />
      );
    }
    return items;
  })();

  const allCheckedState: boolean | "indeterminate" =
    displayedFiles.length === 0 || checkedFiles.length === 0
      ? false
      : checkedFiles.length === displayedFiles.length
        ? true
        : "indeterminate";

  const subListTitle = pathPrefix
    ? t("scopeDirPrefix", { dir: truncatePath(pathPrefix, 36) })
    : t("navAllFiles");
  const subListSubtitle = checkedFiles.length > 0
    ? t("subListSubtitleChecked", {
        checked: checkedFiles.length,
        checkedSize: formatBytes(checkedSizeBytes),
        count: displayedFiles.length
      })
    : t("subListSubtitleCount", {
        count: displayedFiles.length,
        size: formatBytes(totalSizeBytes)
      });

  const typeMenuItems: Array<{ id: TypeFilter; title: string; icon: Icon }> = [
    { id: "all", title: t("typeAll"), icon: Icon.List },
    { id: "folder", title: t("typeFolder"), icon: Icon.Folder },
    { id: "document", title: t("typeDocument"), icon: Icon.Document },
    { id: "image", title: t("typeImage"), icon: Icon.Image },
    { id: "video", title: t("typeVideo"), icon: Icon.Video },
    { id: "audio", title: t("typeAudio"), icon: Icon.Play },
    { id: "archive", title: t("typeArchive"), icon: Icon.HardDrive },
    { id: "code", title: t("typeCode"), icon: Icon.Code },
    { id: "app", title: t("typeApp"), icon: Icon.Terminal }
  ];

  const kindLabel = kindFilter === "file"
    ? t("filterKindFile")
    : kindFilter === "directory"
      ? t("filterKindDir")
      : t("filterKindAll");
  const timeLabel = timeFilter === "today"
    ? t("filterTimeToday")
    : timeFilter === "7d"
      ? t("filterTime7d")
      : timeFilter === "30d"
        ? t("filterTime30d")
        : t("filterTimeAny");
  const sizeLabel = sizeFilter === "gt10mb"
    ? t("filterSizeGt10mb")
    : sizeFilter === "gt100mb"
      ? t("filterSizeGt100mb")
      : sizeFilter === "empty"
        ? t("filterSizeEmpty")
        : t("filterSizeAny");

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={livePreview}
      searchText={query}
      searchBarPlaceholder={t("searchPlaceholder")}
      onSearchTextChange={handleSearchTextChange}
      filterBar={{
        summaryText: !inClient
          ? t("summarySearchFailed", { error: notInClientMsg })
          : searchError
            ? t("summarySearchFailed", { error: searchError })
            : totalMatches > displayedFiles.length
              ? t("summaryMatchedWithTotal", {
                  scope: scopeLead,
                  count: displayedFiles.length,
                  total: totalMatches,
                  size: formatBytes(totalSizeBytes),
                  elapsed: `${elapsedText}${indexedPart}`,
                  queryPart: query ? t("summaryQueryPart", { query }) : ""
                })
              : t("summaryMatched", {
                  scope: scopeLead,
                  count: displayedFiles.length,
                  size: formatBytes(totalSizeBytes),
                  queryPart: `${elapsedText}${indexedPart}${query ? t("summaryQueryPart", { query }) : ""}`
                }),
        actions: inClient ? filterBarActions : []
      }}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t("sortDropdownTooltip")}
          value={`sort:${sortOption}`}
          onChange={(val: string) => {
            if (val.startsWith("sort:")) {
              const next = val.slice(5);
              if (isValidSortOption(next)) handleSortChange(next);
            }
          }}
        >
          <List.Dropdown.Section title={t("secSortOption")}>
            {SORT_OPTIONS.map((opt) => (
              <List.Dropdown.Item key={opt} title={sortOptionLabel(opt)} value={`sort:${opt}`} />
            ))}
          </List.Dropdown.Section>
        </List.Dropdown>
      }
      subList={{
        title: subListTitle,
        subtitle: subListSubtitle,
        emptyText: hasAnyFilter ? t("emptyFilteredHint") : t("emptyNoMatch"),
        checkable: displayedFiles.length > 0 && !searchError && inClient,
        checked: allCheckedState,
        onCheckChange: handleToggleCheckAll,
        items: subListItems
      }}
    >
      <List.Section title={t("navSecPresets")}>
        <List.Item
          id="nav:preset:all"
          title={t("navAllFiles")}
          subtitle={t("navAllFilesSub")}
          icon={Icon.Globe}
          accessories={[{ text: activeNavId === "preset:all" ? t("navActiveTag") : sortOptionLabel(sortOption) }]}
          onSelect={() => handleApplyPreset("all")}
        />
        <List.Item
          id="nav:preset:today"
          title={t("navPresetToday")}
          subtitle={t("navPresetTodaySub")}
          icon={Icon.Clock}
          accessories={[{ text: activeNavId === "preset:today" ? t("navActiveTag") : "dm:today" }]}
          onSelect={() => handleApplyPreset("today")}
        />
        <List.Item
          id="nav:preset:week"
          title={t("navPresetWeek")}
          subtitle={t("navPresetWeekSub")}
          icon={Icon.Calendar}
          accessories={[{ text: activeNavId === "preset:week" ? t("navActiveTag") : "dm:7d" }]}
          onSelect={() => handleApplyPreset("week")}
        />
        <List.Item
          id="nav:preset:large"
          title={t("navPresetLarge")}
          subtitle={t("navPresetLargeSub")}
          icon={Icon.HardDrive}
          accessories={[{ text: activeNavId === "preset:large" ? t("navActiveTag") : ">10MB" }]}
          onSelect={() => handleApplyPreset("large")}
        />
        {commonFolders.map((folder) => {
          const navId = `folder:${folder.id}`;
          const isCurrent = activeNavId === navId || pathPrefix === folder.path;
          return (
            <List.Item
              key={navId}
              id={`nav:${navId}`}
              title={folderLabelMap[folder.id]}
              subtitle={truncatePath(folder.path, 28)}
              icon={Icon.Folder}
              accessories={[{ text: isCurrent ? t("navActiveTag") : folderLabelMap[folder.id] }]}
              onSelect={() => handleScopeDirectory(folder.path, navId)}
            />
          );
        })}
        {volumes.map((vol) => {
          const navId = `vol:${vol.path}`;
          const isCurrent = activeNavId === navId || pathPrefix === vol.path;
          const cleanDrive = vol.path.replace(/[\\]+$/, "");
          return (
            <List.Item
              key={navId}
              id={`nav:${navId}`}
              title={t("navDriveTitle", { label: vol.label, drive: cleanDrive })}
              subtitle={vol.path}
              icon={Icon.HardDrive}
              accessories={[{ text: isCurrent ? t("navActiveTag") : t("navDriveAvail", { avail: formatBytes(vol.availableBytes) }) }]}
              onSelect={() => handleScopeDirectory(vol.path, navId)}
            />
          );
        })}
        {pathPrefix && activeNavId === "scope:custom" ? (
          <List.Item
            id="nav:scope:custom"
            title={t("navActiveDir")}
            subtitle={truncatePath(pathPrefix, 28)}
            icon={Icon.Folder}
            accessories={[{ text: t("navActiveTag") }]}
            actions={
              <ActionPanel>
                <Action title={t("actionExitDirScope")} icon={Icon.Globe} onAction={() => handleScopeDirectory("")} />
                <Action title={t("actionParentDirScope")} icon={Icon.ArrowLeft} onAction={() => handleScopeDirectory(parentDirectoryOf(pathPrefix))} />
              </ActionPanel>
            }
          />
        ) : null}
      </List.Section>

      <List.Section title={t("navSecTypes")}>
        {typeMenuItems.map((item) => {
          const navId = `type:${item.id}`;
          return (
            <List.Item
              key={navId}
              id={`nav:${navId}`}
              title={item.title}
              subtitle={t("navSecTypes")}
              icon={item.icon}
              accessories={[{ text: typeFilter === item.id ? t("navActiveTag") : item.title }]}
              onSelect={() => handleTypeFilterChange(item.id, navId)}
            />
          );
        })}
      </List.Section>

      <List.Section title={t("navSecFilters")}>
        <List.Item
          id="nav:filter:kind"
          title={t("filterKindTitle")}
          subtitle={kindLabel}
          icon={Icon.Filter}
          accessories={[{ text: kindLabel }]}
          onSelect={() => {
            const order: readonly KindFilter[] = ["all", "file", "directory"];
            handleKindFilterChange(order[(order.indexOf(kindFilter) + 1) % order.length]);
          }}
          actions={
            <ActionPanel>
              <Action title={t("filterKindAll")} onAction={() => handleKindFilterChange("all")} />
              <Action title={t("filterKindFile")} onAction={() => handleKindFilterChange("file")} />
              <Action title={t("filterKindDir")} onAction={() => handleKindFilterChange("directory")} />
            </ActionPanel>
          }
        />
        <List.Item
          id="nav:filter:time"
          title={t("filterTimeTitle")}
          subtitle={timeLabel}
          icon={Icon.Clock}
          accessories={[{ text: timeLabel }]}
          onSelect={() => {
            const order: readonly TimeFilter[] = ["any", "today", "7d", "30d"];
            handleTimeFilterChange(order[(order.indexOf(timeFilter) + 1) % order.length]);
          }}
          actions={
            <ActionPanel>
              <Action title={t("filterTimeAny")} onAction={() => handleTimeFilterChange("any")} />
              <Action title={t("filterTimeToday")} onAction={() => handleTimeFilterChange("today")} />
              <Action title={t("filterTime7d")} onAction={() => handleTimeFilterChange("7d")} />
              <Action title={t("filterTime30d")} onAction={() => handleTimeFilterChange("30d")} />
            </ActionPanel>
          }
        />
        <List.Item
          id="nav:filter:size"
          title={t("filterSizeTitle")}
          subtitle={sizeLabel}
          icon={Icon.HardDrive}
          accessories={[{ text: sizeLabel }]}
          onSelect={() => {
            const order: readonly SizeFilter[] = ["any", "gt10mb", "gt100mb", "empty"];
            handleSizeFilterChange(order[(order.indexOf(sizeFilter) + 1) % order.length]);
          }}
          actions={
            <ActionPanel>
              <Action title={t("filterSizeAny")} onAction={() => handleSizeFilterChange("any")} />
              <Action title={t("filterSizeGt10mb")} onAction={() => handleSizeFilterChange("gt10mb")} />
              <Action title={t("filterSizeGt100mb")} onAction={() => handleSizeFilterChange("gt100mb")} />
              <Action title={t("filterSizeEmpty")} onAction={() => handleSizeFilterChange("empty")} />
            </ActionPanel>
          }
        />
        <List.Item
          id="nav:filter:hidden"
          title={t("filterHiddenTitle")}
          subtitle={includeHidden ? t("filterHiddenShow") : t("filterHiddenHide")}
          icon={Icon.Eye}
          accessories={[{ text: includeHidden ? t("filterHiddenShow") : t("filterHiddenHide") }]}
          onSelect={handleToggleIncludeHidden}
        />
      </List.Section>

      {bookmarks.length > 0 ? (
        <List.Section title={t("navSecBookmarks")}>
          {bookmarks.map((bm) => (
            <List.Item
              key={bm.id}
              id={`nav:bm:${bm.id}`}
              title={bm.title}
              subtitle={bm.pathPrefix ? truncatePath(bm.pathPrefix, 24) : t("navAllFiles")}
              icon={Icon.Star}
              accessories={[{ text: activeNavId === `bm:${bm.id}` ? t("navActiveTag") : sortOptionLabel(bm.sortOption) }]}
              onSelect={() => handleApplyBookmark(bm)}
              actions={
                <ActionPanel>
                  <Action title={bm.title} icon={Icon.Star} onAction={() => handleApplyBookmark(bm)} />
                  <Action title={t("actionDeleteBookmark")} icon={Icon.Trash} style="destructive" onAction={() => handleDeleteBookmark(bm.id)} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}

      {history.length > 0 ? (
        <List.Section title={t("navSecHistory")}>
          {history.map((term) => (
            <List.Item
              key={term}
              id={`nav:hist:${term}`}
              title={term}
              subtitle={t("navSecHistory")}
              icon={Icon.MagnifyingGlass}
              accessories={[{ text: t("navSecHistory") }]}
              onSelect={() => {
                setQuery(term);
                if (inClient) runSearch(term, 0, { offset: 0, append: false });
              }}
              actions={
                <ActionPanel>
                  <Action
                    title={term}
                    icon={Icon.MagnifyingGlass}
                    onAction={() => {
                      setQuery(term);
                      if (inClient) runSearch(term, 0, { offset: 0, append: false });
                    }}
                  />
                  <Action title={t("actionDeleteHistory")} icon={Icon.Trash} onAction={() => handleDeleteHistory(term)} />
                  <Action title={t("actionClearHistory")} icon={Icon.Trash} style="destructive" onAction={handleClearHistory} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
    </List>
  );
}
