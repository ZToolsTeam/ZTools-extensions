import React from "@ztools/declarative-ui";
import {
  List,
  Detail,
  Form,
  ActionPanel,
  Action,
  Icon,
  showToast,
  Toast,
  Clipboard,
  LocalStorage,
  confirmAlert,
  useNavigation
} from "@ztools/declarative-ui";
import type { ListSectionAction } from "@ztools/declarative-ui";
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
  FileActionResult,
  SidebarSectionId,
  QuickViewPreset,
  SidebarLayoutConfig,
  CustomLocationItem,
  FileTypeCategoryItem,
  BuiltinFileTypeKey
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
  loadMountedVolumes,
  pickCustomLocationFolder
} from "./search-service.js";
import {
  DEFAULT_SIDEBAR_LAYOUT,
  createDefaultFileTypeCategories,
  createStableId,
  normalizeSidebarLayout,
  moveSectionByDelta,
  reorderSections,
  normalizeLocationKey,
  normalizeLocationPath,
  isSameLocationPath,
  sanitizeHiddenLocations,
  sanitizeCustomLocations,
  parseExtensionInput,
  sanitizeFileTypeCategories,
  formatExtensionsPreview,
  collectSelectedExtensions,
  inferFolderDisplayName
} from "./sidebar-config.js";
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
  history: "efs:history:v1",
  sidebarLayout: "efs:sidebar-layout:v2",
  hiddenLocations: "efs:hidden-locations:v1",
  customLocations: "efs:custom-locations:v1",
  fileTypeCategories: "efs:file-type-categories:v1"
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
  includeHidden: false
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
export * from "./sidebar-config.js";

function builtinTypeDisplayName(key: BuiltinFileTypeKey): string {
  switch (key) {
    case "document": return t("typeDocOnly");
    case "spreadsheet": return t("typeSpreadsheet");
    case "image": return t("typeImageShort");
    case "video": return t("typeVideoShort");
    case "audio": return t("typeAudioShort");
  }
}

function categoryDisplayName(cat: FileTypeCategoryItem): string {
  const custom = cat.name.trim();
  if (custom) return custom;
  if (cat.builtinKey) return builtinTypeDisplayName(cat.builtinKey);
  return cat.id;
}

function categoryIconFor(cat: FileTypeCategoryItem): Icon {
  switch (cat.builtinKey) {
    case "document": return Icon.Document;
    case "spreadsheet": return Icon.Grid;
    case "image": return Icon.Image;
    case "video": return Icon.Video;
    case "audio": return Icon.Music;
    default: return Icon.Tag;
  }
}

/**
 * 二级表单：添加 / 编辑自定义文件夹位置
 */
function LocationEditorForm({
  initial,
  existingLocations,
  onSave
}: {
  initial?: CustomLocationItem;
  existingLocations: CustomLocationItem[];
  onSave: (item: CustomLocationItem) => Promise<void> | void;
}) {
  useLocale();
  const navigation = useNavigation();
  const [name, setName] = useState(initial?.name ?? "");
  const [folderPath, setFolderPath] = useState(initial?.path ?? "");
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [pathError, setPathError] = useState<string | undefined>(undefined);

  const handlePickFolder = async () => {
    const res = await pickCustomLocationFolder(folderPath || undefined);
    if (res.canceled) return;
    if (res.error || !res.folderPath) {
      await showToast(Toast.Style.Failure, resolveErrorMessage(res, t("pickFolderFailed")));
      return;
    }
    const normalized = normalizeLocationPath(res.folderPath);
    setFolderPath(normalized);
    setPathError(undefined);
    if (!name.trim()) {
      setName(inferFolderDisplayName(normalized));
      setNameError(undefined);
    }
  };

  const handleSubmit = async (values?: Record<string, unknown>) => {
    const finalName = String(values?.name ?? name).trim();
    const rawPath = String(values?.path ?? folderPath).trim();
    const normalizedPath = normalizeLocationPath(rawPath);

    let hasErr = false;
    if (!finalName) {
      setNameError(t("formErrLocationNameRequired"));
      hasErr = true;
    } else {
      setNameError(undefined);
    }
    const editId = initial?.id?.trim() || "";
    if (!normalizedPath) {
      setPathError(t("formErrLocationPathRequired"));
      hasErr = true;
    } else {
      const duplicate = existingLocations.some(
        (loc) => loc.id !== editId && isSameLocationPath(loc.path, normalizedPath)
      );
      if (duplicate) {
        setPathError(t("formErrLocationPathDuplicate"));
        hasErr = true;
      } else {
        setPathError(undefined);
      }
    }
    if (hasErr) return;

    await onSave({
      id: editId || createStableId("loc"),
      name: finalName,
      path: normalizedPath
    });
    navigation.pop();
  };

  return (
    <Form
      navigationTitle={initial?.id?.trim() ? t("formEditLocationTitle") : t("formAddLocationTitle")}
      fileInput={{ allowDirectories: true }}
      onFileInput={({ directories, files }) => {
        const picked = directories?.[0] || files?.[0];
        if (!picked) return;
        const normalized = normalizeLocationPath(picked);
        setFolderPath(normalized);
        setPathError(undefined);
        if (!name.trim()) {
          setName(inferFolderDisplayName(normalized));
          setNameError(undefined);
        }
      }}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t("formActionSaveLocation")}
            icon={Icon.Check}
            onSubmit={handleSubmit}
          />
          <Action
            title={t("formActionPickFolder")}
            icon={Icon.Folder}
            shortcut={{ modifiers: ["ctrl"], key: "o" }}
            onAction={handlePickFolder}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title={t("formLocationNameTitle")}
        placeholder={t("formLocationNamePlaceholder")}
        value={name}
        error={nameError}
        autoFocus
        onChange={(val) => {
          setName(val);
          if (nameError) setNameError(undefined);
        }}
      />
      <Form.TextField
        id="path"
        title={t("formLocationPathTitle")}
        placeholder={t("formLocationPathPlaceholder")}
        value={folderPath}
        error={pathError}
        info={t("formLocationDropInfo")}
        action={{
          label: t("formActionPickFolder"),
          icon: Icon.Folder,
          onAction: handlePickFolder
        }}
        onChange={(val) => {
          setFolderPath(val);
          if (pathError) setPathError(undefined);
        }}
      />
    </Form>
  );
}

/**
 * 二级表单：添加 / 编辑自定义文件类型分类
 */
function FileTypeEditorForm({
  initial,
  onSave
}: {
  initial?: FileTypeCategoryItem;
  onSave: (item: FileTypeCategoryItem) => Promise<void> | void;
}) {
  useLocale();
  const navigation = useNavigation();
  const [name, setName] = useState(initial ? categoryDisplayName(initial) : "");
  const [extsText, setExtsText] = useState(initial ? initial.extensions.join(", ") : "");
  const [nameError, setNameError] = useState<string | undefined>(undefined);
  const [extsError, setExtsError] = useState<string | undefined>(undefined);

  const handleSubmit = async (values?: Record<string, unknown>) => {
    const finalName = String(values?.name ?? name).trim();
    const rawExts = String(values?.extensions ?? extsText);
    const parsed = parseExtensionInput(rawExts);

    let hasErr = false;
    if (!finalName) {
      setNameError(t("formErrTypeNameRequired"));
      hasErr = true;
    } else {
      setNameError(undefined);
    }
    if (parsed.invalidTokens.length > 0) {
      setExtsError(t("formErrTypeExtsInvalid", { tokens: parsed.invalidTokens.slice(0, 5).join(", ") }));
      hasErr = true;
    } else if (parsed.extensions.length === 0) {
      setExtsError(t("formErrTypeExtsRequired"));
      hasErr = true;
    } else {
      setExtsError(undefined);
    }
    if (hasErr) return;

    await onSave({
      id: initial?.id ?? createStableId("type"),
      ...(initial?.builtinKey ? { builtinKey: initial.builtinKey } : {}),
      name: finalName,
      extensions: parsed.extensions
    });
    navigation.pop();
  };

  return (
    <Form
      navigationTitle={initial ? t("formEditTypeTitle") : t("formAddTypeTitle")}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t("formActionSaveType")}
            icon={Icon.Check}
            onSubmit={handleSubmit}
          />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="name"
        title={t("formTypeNameTitle")}
        placeholder={t("formTypeNamePlaceholder")}
        value={name}
        error={nameError}
        autoFocus
        onChange={(val) => {
          setName(val);
          if (nameError) setNameError(undefined);
        }}
      />
      <Form.TextArea
        id="extensions"
        title={t("formTypeExtsTitle")}
        placeholder={t("formTypeExtsPlaceholder")}
        value={extsText}
        error={extsError}
        info={t("formTypeExtsInfo")}
        onChange={(val) => {
          setExtsText(val);
          if (extsError) setExtsError(undefined);
        }}
      />
    </Form>
  );
}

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
 * 顶栏搜索框右侧提供直选排序下拉；状态条提供刷新索引全局动作，单条文件通过动作面板进入即时预览页。
 */
export default function EverythingFileSearchCommand() {
  useLocale();
  const navigation = useNavigation();
  const inClient = isRealElectronHost();

  const [query, setQuery] = useState("");
  const [sortOption, setSortOption] = useState<SortOption>(DEFAULT_PREFERENCES.sortOption);
  const [folderOnlySelected, setFolderOnlySelected] = useState(false);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [legacyTypeFilter, setLegacyTypeFilter] = useState<TypeFilter>("all");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("any");
  const [sizeFilter, setSizeFilter] = useState<SizeFilter>("any");
  const [includeHidden, setIncludeHidden] = useState<boolean>(DEFAULT_PREFERENCES.includeHidden);
  const [pathPrefix, setPathPrefix] = useState("");
  const [activeQuickView, setActiveQuickView] = useState<QuickViewPreset | null>(null);
  const [activeBookmarkId, setActiveBookmarkId] = useState<string | null>(null);

  const [sidebarLayout, setSidebarLayout] = useState<SidebarLayoutConfig>(DEFAULT_SIDEBAR_LAYOUT);
  const [hiddenLocations, setHiddenLocations] = useState<string[]>([]);
  const [customLocations, setCustomLocations] = useState<CustomLocationItem[]>([]);
  const [fileTypeCategories, setFileTypeCategories] = useState<FileTypeCategoryItem[]>(() =>
    createDefaultFileTypeCategories()
  );

  const [allFiles, setAllFiles] = useState<FileRecord[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(() => inClient);
  const [searchError, setSearchError] = useState("");
  const [scopeNotice, setScopeNotice] = useState("");

  const [checkedPaths, setCheckedPaths] = useState<string[]>([]);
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
  prefsRef.current = { sortOption, includeHidden };

  const activeExtensions = folderOnlySelected
    ? []
    : collectSelectedExtensions(fileTypeCategories, selectedCategoryIds);
  const effectiveTypeFilter: TypeFilter = folderOnlySelected
    ? "folder"
    : activeExtensions.length > 0
      ? "all"
      : legacyTypeFilter;

  const persistPreferences = (next: SearchPreferences) => {
    void LocalStorage.setItem(STORAGE_KEYS.preferences, next).catch((err) => {
      console.warn("[everything-file-search] persistPreferences failed:", err);
    });
  };

  const persistSidebarLayout = (next: SidebarLayoutConfig) => {
    void LocalStorage.setItem(STORAGE_KEYS.sidebarLayout, next).catch((err) => {
      console.warn("[everything-file-search] persistSidebarLayout failed:", err);
    });
  };

  const persistHiddenLocations = (next: string[]) => {
    void LocalStorage.setItem(STORAGE_KEYS.hiddenLocations, next).catch((err) => {
      console.warn("[everything-file-search] persistHiddenLocations failed:", err);
    });
  };

  const persistCustomLocations = (next: CustomLocationItem[]) => {
    void LocalStorage.setItem(STORAGE_KEYS.customLocations, next).catch((err) => {
      console.warn("[everything-file-search] persistCustomLocations failed:", err);
    });
  };

  const persistFileTypeCategories = (next: FileTypeCategoryItem[]) => {
    void LocalStorage.setItem(STORAGE_KEYS.fileTypeCategories, next).catch((err) => {
      console.warn("[everything-file-search] persistFileTypeCategories failed:", err);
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
      extensions?: readonly string[];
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
    const activeExts = overrides?.extensions !== undefined ? overrides.extensions : activeExtensions;
    const activeType = overrides?.typeFilter ?? (activeExts.length > 0 ? "all" : effectiveTypeFilter);
    const activeKind = overrides?.kindFilter ?? kindFilter;
    const activeTime = overrides?.timeFilter ?? timeFilter;
    const activeSize = overrides?.sizeFilter ?? sizeFilter;
    const activeHidden = overrides?.includeHidden ?? includeHidden;
    const activeSort = overrides?.sortBy ?? sortOption;
    const activePrefix = overrides?.pathPrefix ?? pathPrefix;
    const offset = overrides?.offset ?? 0;
    const append = overrides?.append === true;

    const effectiveQuery = composeEffectiveQuery(text, activeTime, activeSize, "", activeExts);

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
        const [
          savedPrefs,
          savedBookmarks,
          savedHistory,
          savedLayout,
          savedHiddenLocs,
          savedCustomLocs,
          savedTypeCats
        ] = await Promise.all([
          LocalStorage.getItem<Partial<SearchPreferences>>(STORAGE_KEYS.preferences).catch(() => undefined),
          LocalStorage.getItem<SearchBookmark[]>(STORAGE_KEYS.bookmarks).catch(() => undefined),
          LocalStorage.getItem<string[]>(STORAGE_KEYS.history).catch(() => undefined),
          LocalStorage.getItem<unknown>(STORAGE_KEYS.sidebarLayout).catch(() => undefined),
          LocalStorage.getItem<unknown>(STORAGE_KEYS.hiddenLocations).catch(() => undefined),
          LocalStorage.getItem<unknown>(STORAGE_KEYS.customLocations).catch(() => undefined),
          LocalStorage.getItem<unknown>(STORAGE_KEYS.fileTypeCategories).catch(() => undefined)
        ]);
        if (!aliveRef.current) return;

        if (savedPrefs && typeof savedPrefs === "object") {
          const restoredSort = isValidSortOption(savedPrefs.sortOption)
            ? savedPrefs.sortOption
            : DEFAULT_PREFERENCES.sortOption;
          const restoredHidden = typeof savedPrefs.includeHidden === "boolean"
            ? savedPrefs.includeHidden
            : DEFAULT_PREFERENCES.includeHidden;
          initialPrefs = {
            sortOption: restoredSort,
            includeHidden: restoredHidden
          };
          setSortOption(restoredSort);
          setIncludeHidden(restoredHidden);
        }
        if (Array.isArray(savedBookmarks)) {
          setBookmarks(savedBookmarks.filter((b) => b && typeof b.id === "string"));
        }
        if (Array.isArray(savedHistory)) {
          setHistory(savedHistory.filter((h) => typeof h === "string" && h.trim().length > 0).slice(0, MAX_HISTORY_ITEMS));
        }
        if (savedLayout !== undefined) {
          setSidebarLayout(normalizeSidebarLayout(savedLayout));
        }
        if (savedHiddenLocs !== undefined) {
          setHiddenLocations(sanitizeHiddenLocations(savedHiddenLocs));
        }
        if (savedCustomLocs !== undefined) {
          setCustomLocations(sanitizeCustomLocations(savedCustomLocs));
        }
        const restoredCats = sanitizeFileTypeCategories(savedTypeCats);
        if (restoredCats !== null) {
          setFileTypeCategories(restoredCats);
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

  const displayedFiles = sortAndFilterFiles(
    allFiles,
    sortOption,
    effectiveTypeFilter,
    kindFilter,
    activeExtensions
  );
  const totalSizeBytes = displayedFiles.reduce((acc, f) => acc + (f.isDir ? 0 : f.size || 0), 0);

  const handleToggleSectionCollapse = (sectionId: string, collapsed: boolean) => {
    setSidebarLayout((prev) => {
      const next: SidebarLayoutConfig = {
        ...prev,
        collapsedSections: {
          ...prev.collapsedSections,
          [sectionId]: collapsed
        }
      };
      persistSidebarLayout(next);
      return next;
    });
  };

  const handleMoveSection = (sectionId: SidebarSectionId, delta: -1 | 1) => {
    setSidebarLayout((prev) => {
      const nextOrder = moveSectionByDelta(prev.sectionOrder, sectionId, delta);
      const next: SidebarLayoutConfig = { ...prev, sectionOrder: nextOrder };
      persistSidebarLayout(next);
      return next;
    });
  };

  const handleReorderSections = (
    fromSectionId: string,
    toSectionId: string,
    position: "before" | "after"
  ) => {
    setSidebarLayout((prev) => {
      const nextOrder = reorderSections(prev.sectionOrder, fromSectionId, toSectionId, position);
      const next: SidebarLayoutConfig = { ...prev, sectionOrder: nextOrder };
      persistSidebarLayout(next);
      return next;
    });
  };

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

  const handleToggleFolderType = () => {
    const nextFolderOnly = !folderOnlySelected;
    setFolderOnlySelected(nextFolderOnly);
    setSelectedCategoryIds([]);
    setLegacyTypeFilter("all");
    setActiveBookmarkId(null);
    if (inClient) {
      runSearch(query, 0, {
        typeFilter: nextFolderOnly ? "folder" : "all",
        extensions: [],
        offset: 0,
        append: false
      });
    }
  };

  const handleToggleCategoryType = (categoryId: string) => {
    const exists = selectedCategoryIds.includes(categoryId);
    const nextIds = exists
      ? selectedCategoryIds.filter((id) => id !== categoryId)
      : [...selectedCategoryIds, categoryId];
    const nextExts = collectSelectedExtensions(fileTypeCategories, nextIds);
    setFolderOnlySelected(false);
    setSelectedCategoryIds(nextIds);
    setLegacyTypeFilter("all");
    setActiveBookmarkId(null);
    if (inClient) {
      runSearch(query, 0, {
        typeFilter: "all",
        extensions: nextExts,
        offset: 0,
        append: false
      });
    }
  };

  const handleClearTypeSelection = () => {
    setFolderOnlySelected(false);
    setSelectedCategoryIds([]);
    setLegacyTypeFilter("all");
    setActiveBookmarkId(null);
    if (inClient) {
      runSearch(query, 0, {
        typeFilter: "all",
        extensions: [],
        offset: 0,
        append: false
      });
    }
  };

  const handleKindFilterChange = (nextKind: KindFilter) => {
    setKindFilter(nextKind);
    if (activeQuickView === "large" && nextKind !== "file") {
      setActiveQuickView(null);
    }
    if (inClient) {
      runSearch(query, 0, { kindFilter: nextKind, offset: 0, append: false });
    }
  };

  const handleTimeFilterChange = (nextTime: TimeFilter) => {
    setTimeFilter(nextTime);
    if (activeQuickView === "today" && nextTime !== "today") {
      setActiveQuickView(null);
    } else if (activeQuickView === "week" && nextTime !== "7d") {
      setActiveQuickView(null);
    }
    if (inClient) {
      runSearch(query, 0, { timeFilter: nextTime, offset: 0, append: false });
    }
  };

  const handleSizeFilterChange = (nextSize: SizeFilter) => {
    setSizeFilter(nextSize);
    if (activeQuickView === "large" && nextSize !== "gt50mb") {
      setActiveQuickView(null);
    }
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

  const handleScopeDirectory = (nextDir: string) => {
    const normalized = nextDir ? normalizeLocationPath(nextDir) : "";
    setPathPrefix(normalized);
    setActiveBookmarkId(null);
    if (inClient) {
      runSearch(query, 0, { pathPrefix: normalized, offset: 0, append: false });
    }
  };

  const handleToggleScopeDirectory = (targetDir: string) => {
    if (isSameLocationPath(pathPrefix, targetDir)) {
      handleScopeDirectory("");
    } else {
      handleScopeDirectory(targetDir);
    }
  };

  const handleToggleQuickView = (preset: QuickViewPreset) => {
    setActiveBookmarkId(null);
    // 再次点击当前已激活的快捷视图即取消选中
    if (activeQuickView === preset) {
      setActiveQuickView(null);
      if (preset === "today" || preset === "week") {
        setTimeFilter("any");
        if (inClient) {
          runSearch(query, 0, { timeFilter: "any", offset: 0, append: false });
        }
        return;
      }
      setSizeFilter("any");
      setKindFilter("all");
      if (inClient) {
        runSearch(query, 0, { sizeFilter: "any", kindFilter: "all", offset: 0, append: false });
      }
      return;
    }

    const prevPreset = activeQuickView;
    setActiveQuickView(preset);

    let nextTime = timeFilter;
    let nextSize = sizeFilter;
    let nextKind = kindFilter;

    // 切换快捷视图时清理上一个快捷视图附加的独占过滤项，避免残留
    if (prevPreset === "today" || prevPreset === "week") {
      nextTime = "any";
    } else if (prevPreset === "large") {
      nextSize = "any";
      nextKind = "all";
    }

    if (preset === "today") {
      nextTime = "today";
      setTimeFilter(nextTime);
      setSizeFilter(nextSize);
      setKindFilter(nextKind);
      setSortOption("mtime-desc");
      persistPreferences({ ...prefsRef.current, sortOption: "mtime-desc" });
      if (inClient) {
        runSearch(query, 0, {
          timeFilter: nextTime,
          sizeFilter: nextSize,
          kindFilter: nextKind,
          sortBy: "mtime-desc",
          offset: 0,
          append: false
        });
      }
      return;
    }
    if (preset === "week") {
      nextTime = "7d";
      setTimeFilter(nextTime);
      setSizeFilter(nextSize);
      setKindFilter(nextKind);
      setSortOption("mtime-desc");
      persistPreferences({ ...prefsRef.current, sortOption: "mtime-desc" });
      if (inClient) {
        runSearch(query, 0, {
          timeFilter: nextTime,
          sizeFilter: nextSize,
          kindFilter: nextKind,
          sortBy: "mtime-desc",
          offset: 0,
          append: false
        });
      }
      return;
    }
    nextSize = "gt50mb";
    nextKind = "file";
    setTimeFilter(nextTime);
    setSizeFilter(nextSize);
    setKindFilter(nextKind);
    setSortOption("size-desc");
    persistPreferences({ ...prefsRef.current, sortOption: "size-desc" });
    if (inClient) {
      runSearch(query, 0, {
        timeFilter: nextTime,
        sizeFilter: nextSize,
        kindFilter: nextKind,
        sortBy: "size-desc",
        offset: 0,
        append: false
      });
    }
  };

  /** 仅清空「精细筛选」分组内的全部筛选条件（对象类型 / 修改时间 / 文件大小 / 隐藏文件） */
  const handleClearQuickFilters = () => {
    setKindFilter("all");
    setTimeFilter("any");
    setSizeFilter("any");
    setIncludeHidden(false);
    setActiveQuickView(null);
    setActiveBookmarkId(null);
    persistPreferences({ ...prefsRef.current, includeHidden: false });
    if (inClient) {
      runSearch(query, 0, {
        kindFilter: "all",
        timeFilter: "any",
        sizeFilter: "any",
        includeHidden: false,
        offset: 0,
        append: false
      });
    }
  };

  /** 仅清空「快捷视图与位置」分组内的选中（快捷视图与目录位置） */
  const handleClearPresetAndLocationSelection = () => {
    let nextTime = timeFilter;
    let nextSize = sizeFilter;
    let nextKind = kindFilter;

    if (activeQuickView === "today" || activeQuickView === "week") {
      nextTime = "any";
    } else if (activeQuickView === "large") {
      nextSize = "any";
      nextKind = "all";
    }

    setActiveQuickView(null);
    setPathPrefix("");
    setTimeFilter(nextTime);
    setSizeFilter(nextSize);
    setKindFilter(nextKind);
    setActiveBookmarkId(null);

    if (inClient) {
      runSearch(query, 0, {
        pathPrefix: "",
        timeFilter: nextTime,
        sizeFilter: nextSize,
        kindFilter: nextKind,
        offset: 0,
        append: false
      });
    }
  };

  const handleHideDefaultLocation = async (locationKey: string, locationPath: string, displayName: string) => {
    const normalizedKey = normalizeLocationKey(locationKey);
    if (!normalizedKey) return;
    const nextHidden = hiddenLocations.includes(normalizedKey)
      ? hiddenLocations
      : [...hiddenLocations, normalizedKey];
    setHiddenLocations(nextHidden);
    persistHiddenLocations(nextHidden);
    if (isSameLocationPath(pathPrefix, locationPath)) {
      setPathPrefix("");
      if (inClient) {
        runSearch(query, 0, { pathPrefix: "", offset: 0, append: false });
      }
    }
    await showToast(Toast.Style.Success, t("toastLocationRemoved", { name: displayName }));
  };

  const handleRestoreDefaultLocations = async () => {
    setHiddenLocations([]);
    persistHiddenLocations([]);
    await showToast(Toast.Style.Success, t("toastDefaultLocationsRestored"));
  };

  const handleSaveCustomLocation = async (item: CustomLocationItem) => {
    const existing = customLocations.find((loc) => loc.id === item.id);
    const next = existing
      ? customLocations.map((loc) => (loc.id === item.id ? item : loc))
      : [...customLocations, item];
    setCustomLocations(next);
    persistCustomLocations(next);
    if (existing && isSameLocationPath(pathPrefix, existing.path) && !isSameLocationPath(existing.path, item.path)) {
      setPathPrefix(item.path);
      if (inClient) {
        runSearch(query, 0, { pathPrefix: item.path, offset: 0, append: false });
      }
    }
    await showToast(Toast.Style.Success, t("toastLocationSaved", { name: item.name }));
  };

  const handleDeleteCustomLocation = async (item: CustomLocationItem) => {
    const next = customLocations.filter((loc) => loc.id !== item.id);
    setCustomLocations(next);
    persistCustomLocations(next);
    if (isSameLocationPath(pathPrefix, item.path)) {
      setPathPrefix("");
      if (inClient) {
        runSearch(query, 0, { pathPrefix: "", offset: 0, append: false });
      }
    }
    await showToast(Toast.Style.Success, t("toastLocationRemoved", { name: item.name }));
  };

  const openLocationEditor = (initial?: CustomLocationItem) => {
    navigation.push(() => (
      <LocationEditorForm
        initial={initial}
        existingLocations={customLocations}
        onSave={handleSaveCustomLocation}
      />
    ));
  };

  const handleSaveFileTypeCategory = async (item: FileTypeCategoryItem) => {
    const existing = fileTypeCategories.find((cat) => cat.id === item.id);
    const next = existing
      ? fileTypeCategories.map((cat) => (cat.id === item.id ? item : cat))
      : [...fileTypeCategories, item];
    setFileTypeCategories(next);
    persistFileTypeCategories(next);
    if (existing && selectedCategoryIds.includes(item.id) && inClient) {
      const nextExts = collectSelectedExtensions(next, selectedCategoryIds);
      runSearch(query, 0, { typeFilter: "all", extensions: nextExts, offset: 0, append: false });
    }
    await showToast(Toast.Style.Success, t("toastTypeSaved", { name: categoryDisplayName(item) }));
  };

  const handleDeleteFileTypeCategory = async (item: FileTypeCategoryItem) => {
    const displayName = categoryDisplayName(item);
    const next = fileTypeCategories.filter((cat) => cat.id !== item.id);
    setFileTypeCategories(next);
    persistFileTypeCategories(next);
    if (selectedCategoryIds.includes(item.id)) {
      const nextSelected = selectedCategoryIds.filter((id) => id !== item.id);
      setSelectedCategoryIds(nextSelected);
      const nextExts = collectSelectedExtensions(next, nextSelected);
      if (inClient) {
        runSearch(query, 0, { typeFilter: "all", extensions: nextExts, offset: 0, append: false });
      }
    }
    await showToast(Toast.Style.Success, t("toastTypeDeleted", { name: displayName }));
  };

  const handleRestoreDefaultFileTypes = async () => {
    const defaults = createDefaultFileTypeCategories();
    const defaultIdSet = new Set(defaults.map((d) => d.id));
    const customOnly = fileTypeCategories.filter((c) => !defaultIdSet.has(c.id));
    const merged = [...defaults, ...customOnly];
    setFileTypeCategories(merged);
    persistFileTypeCategories(merged);
    if (selectedCategoryIds.length > 0 && inClient) {
      const nextExts = collectSelectedExtensions(merged, selectedCategoryIds);
      runSearch(query, 0, { typeFilter: "all", extensions: nextExts, offset: 0, append: false });
    }
    await showToast(Toast.Style.Success, t("toastDefaultTypesRestored"));
  };

  const openFileTypeEditor = (initial?: FileTypeCategoryItem) => {
    navigation.push(() => (
      <FileTypeEditorForm
        initial={initial}
        onSave={handleSaveFileTypeCategory}
      />
    ));
  };

  const handleResetFilters = async () => {
    setQuery("");
    setFolderOnlySelected(false);
    setSelectedCategoryIds([]);
    setLegacyTypeFilter("all");
    setKindFilter("all");
    setTimeFilter("any");
    setSizeFilter("any");
    setPathPrefix("");
    setActiveQuickView(null);
    setActiveBookmarkId(null);
    if (inClient) {
      runSearch("", 0, {
        typeFilter: "all",
        extensions: [],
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
      folderOnlySelected ||
      selectedCategoryIds.length > 0 ||
      legacyTypeFilter !== "all" ||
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
    if (folderOnlySelected) {
      titleParts.push(t("typeFolder"));
    } else if (selectedCategoryIds.length > 0) {
      const names = fileTypeCategories
        .filter((cat) => selectedCategoryIds.includes(cat.id))
        .map(categoryDisplayName);
      if (names.length > 0) titleParts.push(names.join("+"));
    } else if (legacyTypeFilter !== "all") {
      titleParts.push(legacyTypeFilter);
    }
    if (timeFilter !== "any") titleParts.push(timeFilter);
    if (sizeFilter !== "any") titleParts.push(sizeFilter);
    const title = titleParts.join(" · ") || t("navAllFiles");
    const bookmark: SearchBookmark = {
      id: `bm_${Date.now()}`,
      title,
      query,
      typeFilter: effectiveTypeFilter,
      ...(selectedCategoryIds.length > 0 ? { selectedTypeIds: [...selectedCategoryIds] } : {}),
      ...(activeExtensions.length > 0 ? { activeExtensions: [...activeExtensions] } : {}),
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
    const nextFolderOnly = bm.typeFilter === "folder";
    const matchedIds = Array.isArray(bm.selectedTypeIds)
      ? bm.selectedTypeIds.filter((id) => fileTypeCategories.some((cat) => cat.id === id))
      : [];
    const nextExts = nextFolderOnly
      ? []
      : matchedIds.length > 0
        ? collectSelectedExtensions(fileTypeCategories, matchedIds)
        : Array.isArray(bm.activeExtensions) && bm.activeExtensions.length > 0
          ? bm.activeExtensions
          : [];
    const nextLegacyType: TypeFilter = !nextFolderOnly && nextExts.length === 0 ? bm.typeFilter : "all";

    setQuery(bm.query);
    setFolderOnlySelected(nextFolderOnly);
    setSelectedCategoryIds(nextFolderOnly ? [] : matchedIds);
    setLegacyTypeFilter(nextLegacyType);
    setKindFilter(bm.kindFilter);
    setTimeFilter(bm.timeFilter);
    setSizeFilter(bm.sizeFilter);
    setPathPrefix(bm.pathPrefix);
    setSortOption(bm.sortOption);
    setIncludeHidden(bm.includeHidden);
    setActiveQuickView(
      bm.sizeFilter === "gt50mb" && bm.kindFilter === "file"
        ? "large"
        : bm.timeFilter === "today"
          ? "today"
          : bm.timeFilter === "7d"
            ? "week"
            : null
    );
    setActiveBookmarkId(bm.id);
    persistPreferences({ ...prefsRef.current, sortOption: bm.sortOption, includeHidden: bm.includeHidden });
    if (inClient) {
      runSearch(bm.query, 0, {
        typeFilter: nextFolderOnly ? "folder" : nextLegacyType,
        extensions: nextExts,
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
    folderOnlySelected ||
    selectedCategoryIds.length > 0 ||
    legacyTypeFilter !== "all" ||
    kindFilter !== "all" ||
    timeFilter !== "any" ||
    sizeFilter !== "any" ||
    pathPrefix
  );

  const filterBarActions = [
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
          accessories={accessories}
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

  const hiddenLocationSet = new Set(hiddenLocations.map(normalizeLocationKey));
  const visibleCommonFolders = commonFolders.filter(
    (folder) => !hiddenLocationSet.has(normalizeLocationKey(`folder:${folder.id}`))
  );
  const visibleVolumes = volumes.filter(
    (vol) => !hiddenLocationSet.has(normalizeLocationKey(`vol:${vol.path}`))
  );
  const isPathInListedLocations = Boolean(
    pathPrefix && (
      visibleCommonFolders.some((f) => isSameLocationPath(f.path, pathPrefix)) ||
      visibleVolumes.some((v) => isSameLocationPath(v.path, pathPrefix)) ||
      customLocations.some((c) => isSameLocationPath(c.path, pathPrefix))
    )
  );
  const activePresetLocationCount = (activeQuickView !== null ? 1 : 0) + (pathPrefix ? 1 : 0);
  const activeTypeCount = folderOnlySelected
    ? 1
    : selectedCategoryIds.length > 0
      ? selectedCategoryIds.length
      : legacyTypeFilter !== "all"
        ? 1
        : 0;
  const activeQuickFiltersCount =
    (kindFilter !== "all" ? 1 : 0) +
    (timeFilter !== "any" ? 1 : 0) +
    (sizeFilter !== "any" ? 1 : 0) +
    (includeHidden ? 1 : 0);
  const selectedCategoryIdSet = new Set(selectedCategoryIds);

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
    : sizeFilter === "gt50mb"
      ? t("filterSizeGt50mb")
      : sizeFilter === "gt100mb"
        ? t("filterSizeGt100mb")
        : sizeFilter === "empty"
          ? t("filterSizeEmpty")
          : t("filterSizeAny");

  const renderSidebarSection = (sectionId: SidebarSectionId, idx: number) => {
    const canMoveUp = idx > 0;
    const canMoveDown = idx < sidebarLayout.sectionOrder.length - 1;
    const isCollapsed = Boolean(sidebarLayout.collapsedSections[sectionId]);
    const commonSectionProps = {
      id: sectionId,
      collapsible: true,
      collapsed: isCollapsed,
      onCollapseChange: (nextCollapsed: boolean) => handleToggleSectionCollapse(sectionId, nextCollapsed),
      reorderable: true,
      canMoveUp,
      canMoveDown,
      onMoveUp: () => handleMoveSection(sectionId, -1),
      onMoveDown: () => handleMoveSection(sectionId, 1)
    };

    if (sectionId === "presets") {
      const presetHeaderActions: ListSectionAction[] = [
        ...(activePresetLocationCount > 0
          ? [{
              id: "clear-presets",
              title: t("navSectionClearLocation"),
              label: t("navSectionClearBadge", { count: activePresetLocationCount }),
              icon: Icon.XMarkCircle,
              active: true,
              onAction: handleClearPresetAndLocationSelection
            }]
          : []),
        {
          id: "add-location",
          title: t("navSectionAddLocation"),
          icon: Icon.Plus,
          onAction: () => openLocationEditor()
        }
      ];

      return (
        <List.Section
          key="section:presets"
          {...commonSectionProps}
          title={t("navSecPresets")}
          headerActions={presetHeaderActions}
          keepWhenEmpty
        >
          <List.Item
            id="nav:preset:today"
            title={t("navPresetToday")}
            subtitle={t("navPresetTodaySub")}
            icon={Icon.Clock}
            active={activeQuickView === "today"}
            accessories={[{ text: activeQuickView === "today" ? t("navActiveTag") : "dm:today" }]}
            onSelect={() => handleToggleQuickView("today")}
            actions={
              <ActionPanel>
                <Action
                  title={activeQuickView === "today" ? t("actionClearSectionSelection") : t("navPresetToday")}
                  icon={Icon.Clock}
                  onAction={() => handleToggleQuickView("today")}
                />
                <Action
                  title={t("navSectionAddLocation")}
                  icon={Icon.Plus}
                  onAction={() => openLocationEditor()}
                />
                {hiddenLocations.length > 0 ? (
                  <Action
                    title={t("actionRestoreDefaultLocations")}
                    icon={Icon.ArrowClockwise}
                    onAction={handleRestoreDefaultLocations}
                  />
                ) : null}
              </ActionPanel>
            }
          />
          <List.Item
            id="nav:preset:week"
            title={t("navPresetWeek")}
            subtitle={t("navPresetWeekSub")}
            icon={Icon.Calendar}
            active={activeQuickView === "week"}
            accessories={[{ text: activeQuickView === "week" ? t("navActiveTag") : "dm:7d" }]}
            onSelect={() => handleToggleQuickView("week")}
            actions={
              <ActionPanel>
                <Action
                  title={activeQuickView === "week" ? t("actionClearSectionSelection") : t("navPresetWeek")}
                  icon={Icon.Calendar}
                  onAction={() => handleToggleQuickView("week")}
                />
                <Action
                  title={t("navSectionAddLocation")}
                  icon={Icon.Plus}
                  onAction={() => openLocationEditor()}
                />
                {hiddenLocations.length > 0 ? (
                  <Action
                    title={t("actionRestoreDefaultLocations")}
                    icon={Icon.ArrowClockwise}
                    onAction={handleRestoreDefaultLocations}
                  />
                ) : null}
              </ActionPanel>
            }
          />
          <List.Item
            id="nav:preset:large"
            title={t("navPresetLarge")}
            subtitle={t("navPresetLargeSub")}
            icon={Icon.HardDrive}
            active={activeQuickView === "large"}
            accessories={[{ text: activeQuickView === "large" ? t("navActiveTag") : ">50MB" }]}
            onSelect={() => handleToggleQuickView("large")}
            actions={
              <ActionPanel>
                <Action
                  title={activeQuickView === "large" ? t("actionClearSectionSelection") : t("navPresetLarge")}
                  icon={Icon.HardDrive}
                  onAction={() => handleToggleQuickView("large")}
                />
                <Action
                  title={t("navSectionAddLocation")}
                  icon={Icon.Plus}
                  onAction={() => openLocationEditor()}
                />
                {hiddenLocations.length > 0 ? (
                  <Action
                    title={t("actionRestoreDefaultLocations")}
                    icon={Icon.ArrowClockwise}
                    onAction={handleRestoreDefaultLocations}
                  />
                ) : null}
              </ActionPanel>
            }
          />
          {visibleCommonFolders.map((folder) => {
            const locKey = `folder:${folder.id}`;
            const label = folderLabelMap[folder.id];
            const isCurrent = isSameLocationPath(pathPrefix, folder.path);
            return (
              <List.Item
                key={locKey}
                id={`nav:${locKey}`}
                title={label}
                subtitle={truncatePath(folder.path, 28)}
                icon={Icon.Folder}
                active={isCurrent}
                accessories={[{ text: isCurrent ? t("navActiveTag") : label }]}
                onSelect={() => handleToggleScopeDirectory(folder.path)}
                actions={
                  <ActionPanel>
                    <Action
                      title={isCurrent ? t("actionClearSectionSelection") : label}
                      icon={Icon.Folder}
                      onAction={() => handleToggleScopeDirectory(folder.path)}
                    />
                    <Action
                      title={t("actionRemoveLocation")}
                      icon={Icon.Trash}
                      style="destructive"
                      onAction={() => handleHideDefaultLocation(locKey, folder.path, label)}
                    />
                    <Action
                      title={t("navSectionAddLocation")}
                      icon={Icon.Plus}
                      onAction={() => openLocationEditor()}
                    />
                    {hiddenLocations.length > 0 ? (
                      <Action
                        title={t("actionRestoreDefaultLocations")}
                        icon={Icon.ArrowClockwise}
                        onAction={handleRestoreDefaultLocations}
                      />
                    ) : null}
                  </ActionPanel>
                }
              />
            );
          })}
          {visibleVolumes.map((vol) => {
            const locKey = `vol:${vol.path}`;
            const isCurrent = isSameLocationPath(pathPrefix, vol.path);
            const cleanDrive = vol.path.replace(/[\\]+$/, "");
            const driveTitle = t("navDriveTitle", { label: vol.label, drive: cleanDrive });
            return (
              <List.Item
                key={locKey}
                id={`nav:${locKey}`}
                title={driveTitle}
                subtitle={vol.path}
                icon={Icon.HardDrive}
                active={isCurrent}
                accessories={[{ text: isCurrent ? t("navActiveTag") : t("navDriveAvail", { avail: formatBytes(vol.availableBytes) }) }]}
                onSelect={() => handleToggleScopeDirectory(vol.path)}
                actions={
                  <ActionPanel>
                    <Action
                      title={isCurrent ? t("actionClearSectionSelection") : driveTitle}
                      icon={Icon.HardDrive}
                      onAction={() => handleToggleScopeDirectory(vol.path)}
                    />
                    <Action
                      title={t("actionRemoveLocation")}
                      icon={Icon.Trash}
                      style="destructive"
                      onAction={() => handleHideDefaultLocation(locKey, vol.path, driveTitle)}
                    />
                    <Action
                      title={t("navSectionAddLocation")}
                      icon={Icon.Plus}
                      onAction={() => openLocationEditor()}
                    />
                    {hiddenLocations.length > 0 ? (
                      <Action
                        title={t("actionRestoreDefaultLocations")}
                        icon={Icon.ArrowClockwise}
                        onAction={handleRestoreDefaultLocations}
                      />
                    ) : null}
                  </ActionPanel>
                }
              />
            );
          })}
          {customLocations.map((loc) => {
            const isCurrent = isSameLocationPath(pathPrefix, loc.path);
            return (
              <List.Item
                key={loc.id}
                id={`nav:custom-loc:${loc.id}`}
                title={loc.name}
                subtitle={truncatePath(loc.path, 28)}
                icon={Icon.Folder}
                active={isCurrent}
                accessories={[{ text: isCurrent ? t("navActiveTag") : "" }].filter((a) => a.text)}
                onSelect={() => handleToggleScopeDirectory(loc.path)}
                actions={
                  <ActionPanel>
                    <Action
                      title={isCurrent ? t("actionClearSectionSelection") : loc.name}
                      icon={Icon.Folder}
                      onAction={() => handleToggleScopeDirectory(loc.path)}
                    />
                    <Action
                      title={t("actionEditLocation")}
                      icon={Icon.Pencil}
                      onAction={() => openLocationEditor(loc)}
                    />
                    <Action
                      title={t("actionRemoveLocation")}
                      icon={Icon.Trash}
                      style="destructive"
                      onAction={() => handleDeleteCustomLocation(loc)}
                    />
                    <Action
                      title={t("navSectionAddLocation")}
                      icon={Icon.Plus}
                      onAction={() => openLocationEditor()}
                    />
                  </ActionPanel>
                }
              />
            );
          })}
          {pathPrefix && !isPathInListedLocations ? (
            <List.Item
              id="nav:scope:custom"
              title={t("navActiveDir")}
              subtitle={truncatePath(pathPrefix, 28)}
              icon={Icon.Folder}
              active
              accessories={[{ text: t("navActiveTag") }]}
              onSelect={() => handleScopeDirectory("")}
              actions={
                <ActionPanel>
                  <Action title={t("actionExitDirScope")} icon={Icon.Globe} onAction={() => handleScopeDirectory("")} />
                  <Action title={t("actionParentDirScope")} icon={Icon.ArrowLeft} onAction={() => handleScopeDirectory(parentDirectoryOf(pathPrefix))} />
                  <Action
                    title={t("navSectionAddLocation")}
                    icon={Icon.Plus}
                    onAction={() => openLocationEditor({
                      id: "",
                      name: inferFolderDisplayName(pathPrefix),
                      path: pathPrefix
                    })}
                  />
                </ActionPanel>
              }
            />
          ) : null}
        </List.Section>
      );
    }

    if (sectionId === "types") {
      const typeHeaderActions: ListSectionAction[] = [
        ...(activeTypeCount > 0
          ? [{
              id: "clear-types",
              title: t("navSectionClearTypes"),
              label: t("navSectionClearBadge", { count: activeTypeCount }),
              icon: Icon.XMarkCircle,
              active: true,
              onAction: handleClearTypeSelection
            }]
          : []),
        {
          id: "add-type",
          title: t("navSectionAddType"),
          icon: Icon.Plus,
          onAction: () => openFileTypeEditor()
        }
      ];

      return (
        <List.Section
          key="section:types"
          {...commonSectionProps}
          title={t("navSecTypes")}
          headerActions={typeHeaderActions}
          keepWhenEmpty
        >
          <List.Item
            id="nav:type:folder"
            title={t("typeFolder")}
            subtitle={t("typeFolderSub")}
            icon={Icon.Folder}
            active={folderOnlySelected}
            accessories={folderOnlySelected ? [{ text: t("navSelectedTag") }] : []}
            onSelect={handleToggleFolderType}
            actions={
              <ActionPanel>
                <Action
                  title={folderOnlySelected ? t("actionClearSectionSelection") : t("typeFolder")}
                  icon={Icon.Folder}
                  onAction={handleToggleFolderType}
                />
                <Action
                  title={t("navSectionAddType")}
                  icon={Icon.Plus}
                  onAction={() => openFileTypeEditor()}
                />
                <Action
                  title={t("actionRestoreDefaultTypes")}
                  icon={Icon.ArrowClockwise}
                  onAction={handleRestoreDefaultFileTypes}
                />
              </ActionPanel>
            }
          />
          {fileTypeCategories.map((cat) => {
            const displayName = categoryDisplayName(cat);
            const isSelected = selectedCategoryIdSet.has(cat.id);
            const extsPreview = formatExtensionsPreview(cat.extensions);
            return (
              <List.Item
                key={cat.id}
                id={`nav:type:${cat.id}`}
                title={displayName}
                subtitle={extsPreview}
                icon={categoryIconFor(cat)}
                active={isSelected}
                accessories={[
                  { text: isSelected ? t("navSelectedTag") : t("typeExtCount", { count: cat.extensions.length }) }
                ]}
                onSelect={() => handleToggleCategoryType(cat.id)}
                actions={
                  <ActionPanel>
                    <Action
                      title={isSelected ? t("actionClearSectionSelection") : displayName}
                      icon={categoryIconFor(cat)}
                      onAction={() => handleToggleCategoryType(cat.id)}
                    />
                    <Action
                      title={t("actionEditFileType")}
                      icon={Icon.Pencil}
                      onAction={() => openFileTypeEditor(cat)}
                    />
                    <Action
                      title={t("actionDeleteFileType")}
                      icon={Icon.Trash}
                      style="destructive"
                      onAction={() => handleDeleteFileTypeCategory(cat)}
                    />
                    <Action
                      title={t("navSectionAddType")}
                      icon={Icon.Plus}
                      onAction={() => openFileTypeEditor()}
                    />
                    <Action
                      title={t("actionRestoreDefaultTypes")}
                      icon={Icon.ArrowClockwise}
                      onAction={handleRestoreDefaultFileTypes}
                    />
                  </ActionPanel>
                }
              />
            );
          })}
        </List.Section>
      );
    }

    if (sectionId === "filters") {
      const filterHeaderActions: ListSectionAction[] = activeQuickFiltersCount > 0
        ? [{
            id: "clear-filters",
            title: t("navSectionClearFilters"),
            label: t("navSectionClearBadge", { count: activeQuickFiltersCount }),
            icon: Icon.XMarkCircle,
            active: true,
            onAction: handleClearQuickFilters
          }]
        : [];

      return (
        <List.Section
          key="section:filters"
          {...commonSectionProps}
          title={t("navSecFilters")}
          headerActions={filterHeaderActions}
          keepWhenEmpty
        >
          <List.Item
            id="nav:filter:kind"
            title={t("filterKindTitle")}
            subtitle={kindLabel}
            icon={Icon.Filter}
            active={kindFilter !== "all"}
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
            active={timeFilter !== "any"}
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
            active={sizeFilter !== "any"}
            accessories={[{ text: sizeLabel }]}
            onSelect={() => {
              const order: readonly SizeFilter[] = ["any", "gt10mb", "gt50mb", "gt100mb", "empty"];
              handleSizeFilterChange(order[(order.indexOf(sizeFilter) + 1) % order.length]);
            }}
            actions={
              <ActionPanel>
                <Action title={t("filterSizeAny")} onAction={() => handleSizeFilterChange("any")} />
                <Action title={t("filterSizeGt10mb")} onAction={() => handleSizeFilterChange("gt10mb")} />
                <Action title={t("filterSizeGt50mb")} onAction={() => handleSizeFilterChange("gt50mb")} />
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
            active={includeHidden}
            accessories={[{ text: includeHidden ? t("filterHiddenShow") : t("filterHiddenHide") }]}
            onSelect={handleToggleIncludeHidden}
          />
        </List.Section>
      );
    }

    return (
      <List.Section
        key="section:history"
        {...commonSectionProps}
        title={t("navSecHistory")}
        subtitle={history.length === 0 ? t("navSecHistoryEmpty") : undefined}
        keepWhenEmpty
      >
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
    );
  };

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={false}
      searchText={query}
      searchBarPlaceholder={t("searchPlaceholder")}
      onSearchTextChange={handleSearchTextChange}
      onSectionReorder={handleReorderSections}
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
      {sidebarLayout.sectionOrder.map((secId, idx) => renderSidebarSection(secId, idx))}

      {bookmarks.length > 0 ? (
        <List.Section
          id="bookmarks"
          title={t("navSecBookmarks")}
          collapsible
          collapsed={Boolean(sidebarLayout.collapsedSections.bookmarks)}
          onCollapseChange={(nextCollapsed) => handleToggleSectionCollapse("bookmarks", nextCollapsed)}
          keepWhenEmpty
        >
          {bookmarks.map((bm) => (
            <List.Item
              key={bm.id}
              id={`nav:bm:${bm.id}`}
              title={bm.title}
              subtitle={bm.pathPrefix ? truncatePath(bm.pathPrefix, 24) : t("navAllFiles")}
              icon={Icon.Star}
              active={activeBookmarkId === bm.id}
              accessories={[{ text: activeBookmarkId === bm.id ? t("navActiveTag") : sortOptionLabel(bm.sortOption) }]}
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
    </List>
  );
}
