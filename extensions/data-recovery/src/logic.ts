import { getLocale } from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import {
  callHostTransport,
  formatBytes,
  getRealSystemPath,
  invokePluginService,
  isRealElectronHost,
  openRealPath,
  probeRealDiskDrives,
  showRealItemInFolder,
  type NativeInvocationResult
} from "./native-ipc.js";
import { resolveErrorMessage } from "./error-i18n.js";
import {
  FORBIDDEN_TARGET_PATTERN,
  decodeBase64ToBytes,
  extractDriveLetter,
  filetimeToUnixMs,
  parseRecycleBinInfoFile,
  validateRecoveryOutputTarget,
  type ParsedRecycleBinInfo,
  type RecoveryTargetValidationResult
} from "./recycle-bin.js";

type DynamicBridge = ReturnType<typeof JSON.parse>;

export {
  FORBIDDEN_TARGET_PATTERN,
  decodeBase64ToBytes,
  extractDriveLetter,
  filetimeToUnixMs,
  formatBytes,
  parseRecycleBinInfoFile,
  validateRecoveryOutputTarget
};
export type { NativeInvocationResult, ParsedRecycleBinInfo, RecoveryTargetValidationResult };

export const DATA_RECOVERY_DLL_PLUGIN = "DataRecoveryPlugin";

/** DataRecoveryPlugin.dll 真实导出的全部 12 个业务函数白名单 */
export const DATA_RECOVERY_DLL_FUNCTIONS = [
  "GetDeviceList",
  "GetDeviceListAsync",
  "GetPartitions",
  "StartScan",
  "StopScan",
  "EnumFiles",
  "EnumFilesAsync",
  "RecoverFile",
  "GetFileMetadata",
  "PreviewFile",
  "GetScanStatus",
  "GetScanHistory"
] as const;

export type DataRecoveryDllFunctionName = (typeof DATA_RECOVERY_DLL_FUNCTIONS)[number];
export type RecoveryMode = "recycle-bin" | "deep-disk";

export function getNotInClientMessage(): string {
  return t("notInClientMessage");
}
export function getForbiddenReason(): string {
  return t("forbiddenReason");
}
export const RESTORE_FOLDER_NAME = "ZToolsRecovered";

export type RecoveryCategory = "all" | "documents" | "images" | "media" | "archives_code" | "other";

export interface RecoveryCategoryMeta {
  id: Exclude<RecoveryCategory, "all">;
  name: string;
  subtitle: string;
  exts: string[];
}

const CATEGORY_DEFS: Array<{
  id: Exclude<RecoveryCategory, "all">;
  nameKey: "catDocumentsName" | "catImagesName" | "catMediaName" | "catArchivesCodeName" | "catOtherName";
  subtitleKey:
    | "catDocumentsSubtitle"
    | "catImagesSubtitle"
    | "catMediaSubtitle"
    | "catArchivesCodeSubtitle"
    | "catOtherSubtitle";
  exts: string[];
}> = [
  {
    id: "documents",
    nameKey: "catDocumentsName",
    subtitleKey: "catDocumentsSubtitle",
    exts: [".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".pdf", ".md", ".txt", ".csv", ".wps"]
  },
  {
    id: "images",
    nameKey: "catImagesName",
    subtitleKey: "catImagesSubtitle",
    exts: [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".psd", ".svg", ".raw", ".cr2", ".heic"]
  },
  {
    id: "media",
    nameKey: "catMediaName",
    subtitleKey: "catMediaSubtitle",
    exts: [".mp4", ".mov", ".mkv", ".avi", ".mp3", ".wav", ".flac", ".m4a"]
  },
  {
    id: "archives_code",
    nameKey: "catArchivesCodeName",
    subtitleKey: "catArchivesCodeSubtitle",
    exts: [".zip", ".7z", ".rar", ".tar", ".gz", ".sql", ".json", ".ts", ".js", ".py"]
  },
  {
    id: "other",
    nameKey: "catOtherName",
    subtitleKey: "catOtherSubtitle",
    exts: []
  }
];

export function getRecoveryCategories(): RecoveryCategoryMeta[] {
  return CATEGORY_DEFS.map((c) => ({
    id: c.id,
    name: t(c.nameKey),
    subtitle: t(c.subtitleKey),
    exts: c.exts
  }));
}

export interface RecoverableFileItem {
  id: string;
  /** 优先为 $I 元数据还原后的原始文件名，无法读取 $I 时回退回收站内部 $R 文件名 */
  name: string;
  /** 文件在回收站中的真实实体路径（$R*） */
  cachePath: string;
  /** 对应的 $I 元数据文件路径（存在时提供） */
  infoFilePath?: string;
  /** 从 $I 解析出的原始完整路径 */
  originalPath?: string;
  /** 源所在盘符（大写，如 "C"） */
  sourceDrive?: string;
  category: Exclude<RecoveryCategory, "all">;
  categoryName: string;
  sizeBytes: number;
  /** 删除时间（源自 $I FILETIME，无则为空） */
  deletedAtMs?: number;
  deletedAtText?: string;
  /** 文件修改时间或删除时间展示文本 */
  modifiedText: string;
  /** 元数据解析状态：parsed=成功解析 $I，raw=未配对或 $I 损坏 */
  metadataStatus: "parsed" | "raw";
}

export interface DataRecoverySnapshot {
  /** 推荐恢复目录（自动优先避开与源回收站相同的系统盘）；桌面不可用时为空 */
  restoreTargetDir: string;
  items: RecoverableFileItem[];
  totalSizeBytes: number;
  updatedAt: string;
  /** 跨用户 SID 目录因普通权限被拒绝时如实记录 */
  inaccessibleSids: string[];
  permissionWarning?: string;
  error?: string;
}

export interface RestoreFailure {
  name: string;
  error: string;
  errorCode?: string;
}

export interface RestoreResult {
  ok: boolean;
  restoredCount: number;
  restoredBytes: number;
  restoredPaths: string[];
  failed: RestoreFailure[];
  outputDir: string;
  message: string;
}

// ============================================================================
// 磁盘深度恢复（DataRecoveryPlugin 12 个真实导出函数）类型定义
// ============================================================================

export interface PhysicalDiskDevice {
  deviceId: string;
  name: string;
  size: number;
  type: string;
  status: string;
  fileSystem: string;
  volumes: string[];
}

export interface DiskPartitionInfo {
  partitionNum: number;
  start: number;
  length: number;
  description: string;
  type: string;
  fileSystem: string;
  allocated: boolean;
  driveLetter: string;
}

export interface DeepScannedFileItem {
  fileId: string;
  id: number;
  name: string;
  path: string;
  size: number;
  type: string;
  recoverable: boolean;
  integrity: string;
  isDeleted: boolean;
}

export interface DeepScanHistoryItem {
  scanId: string;
  deviceId: string;
  deviceName: string;
  partitionNum: number;
  scanType: string;
  scanScenario: string;
  startTime: number;
  endTime: number | null;
  totalFiles: number;
  totalSize: number;
  status: string;
  description: string;
  cacheAvailable: boolean;
}

export interface DeepCallResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  errorCode?: string;
}

export function createEmptyRecoverySnapshot(error?: string): DataRecoverySnapshot {
  return {
    restoreTargetDir: "",
    items: [],
    totalSizeBytes: 0,
    updatedAt: "",
    inaccessibleSids: [],
    ...(error ? { error } : {})
  };
}

export function classifyRecoveryExt(extRaw: string): RecoveryCategoryMeta {
  const ext = String(extRaw || "").toLowerCase();
  const categories = getRecoveryCategories();
  for (const cat of categories) {
    if (cat.exts.includes(ext)) return cat;
  }
  return categories.find((c) => c.id === "other")!;
}

function hasClientHost(hostBridge?: DynamicBridge): boolean {
  return Boolean(hostBridge) || isRealElectronHost();
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAccessDeniedError(error?: string, errorCode?: string): boolean {
  const code = String(errorCode || "").toUpperCase();
  if (code === "PERMISSION_DENIED" || code === "EACCES" || code === "EPERM" || code === "ACCESS_DENIED") {
    return true;
  }
  const msg = String(error || "");
  return /EACCES|EPERM|access\s*denied|permission\s*denied/i.test(msg);
}

function formatTimestampMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return new Date(ms).toLocaleString(getLocale());
}

function formatModified(raw: DynamicBridge): string {
  const iso = typeof raw?.modifiedAt === "string" ? Date.parse(raw.modifiedAt) : NaN;
  const ms = Number.isFinite(iso) ? iso : Number(raw?.deletedAtMs);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  return new Date(ms).toLocaleString(getLocale());
}

interface RawDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number;
  modifiedAtMs: number;
}

function normalizeDirEntries(parentDir: string, payload: DynamicBridge): RawDirEntry[] {
  const rawList: DynamicBridge[] = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.entries)
      ? payload.entries
      : Array.isArray(payload?.items)
        ? payload.items
        : Array.isArray(payload?.files)
          ? payload.files
          : [];
  const base = parentDir.replace(/[\\/]+$/, "");
  const entries: RawDirEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rawName = String(item.name || item.fileName || "").trim();
    const rawPath = String(item.path || item.fullPath || (rawName ? `${base}\\${rawName}` : "")).trim();
    const name = rawName || rawPath.split(/[\\/]/).pop() || "";
    if (!name || !rawPath) continue;
    const isDirectory = Boolean(item.isDirectory ?? item.isDir ?? item.is_dir ?? item.type === "directory");
    const sizeNum = Number(item.sizeBytes ?? item.size ?? 0);
    const iso = typeof item.modifiedAt === "string" ? Date.parse(item.modifiedAt) : NaN;
    const rawMtime = Number(item.mtimeMs ?? item.mtime ?? 0);
    const modifiedAtMs = Number.isFinite(iso) ? iso : Number.isFinite(rawMtime) && rawMtime > 0 ? rawMtime : 0;
    entries.push({
      name,
      path: rawPath,
      isDirectory,
      sizeBytes: Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0,
      modifiedAtMs
    });
  }
  return entries;
}

function extractBase64Content(payload: DynamicBridge): string {
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object") {
    if (typeof payload.content === "string") return payload.content;
    if (typeof payload.data === "string") return payload.data;
    if (typeof payload.base64 === "string") return payload.base64;
  }
  return "";
}

/**
 * 模式 ①：快速回收站恢复扫描。
 * 遍历各盘符 `$Recycle.Bin\<SID>`，配对读取 `$I*` 二进制头（v1/v2）还原原始文件名、原完整路径、
 * 原始大小与 FILETIME 删除时间；跨用户 SID 目录遇权限拒绝时如实记录并提示需管理员权限，绝不造假。
 */
export async function scanRecycleBinFast(
  hostBridge?: DynamicBridge,
  driveLetters?: string[]
): Promise<DataRecoverySnapshot> {
  if (!hasClientHost(hostBridge)) {
    return createEmptyRecoverySnapshot(getNotInClientMessage());
  }

  try {
    const desktop = await getRealSystemPath("desktop", hostBridge);
    const restoreTargetDir = desktop ? `${desktop.replace(/[\\/]+$/, "")}\\${RESTORE_FOLDER_NAME}` : "";

    let candidateDrives: string[] = [];
    if (Array.isArray(driveLetters) && driveLetters.length > 0) {
      candidateDrives = driveLetters
        .map((d) => extractDriveLetter(d))
        .filter((d): d is string => Boolean(d));
    } else {
      const probed = await probeRealDiskDrives(["C", "D", "E", "F", "G"], hostBridge);
      candidateDrives = probed
        .map((d) => extractDriveLetter(d.drive))
        .filter((d): d is string => Boolean(d));
      if (candidateDrives.length === 0) {
        candidateDrives = ["C", "D", "E"];
      }
    }
    candidateDrives = Array.from(new Set(candidateDrives));

    const items: RecoverableFileItem[] = [];
    const seen = new Set<string>();
    const inaccessibleSids: string[] = [];
    let readSuccessDrives = 0;
    let firstFatalError = "";

    for (const drive of candidateDrives) {
      const recycleRoot = `${drive}:\\$Recycle.Bin`;
      const rootRes = await callHostTransport<DynamicBridge>(
        "filesystem_get_directory_contents",
        { path: recycleRoot },
        hostBridge
      );

      if (!rootRes.ok) {
        if (isAccessDeniedError(rootRes.error, rootRes.errorCode)) {
          inaccessibleSids.push(recycleRoot);
        } else if (!firstFatalError && rootRes.errorCode !== "FILE_NOT_FOUND" && !/ENOENT|not\s*found/i.test(String(rootRes.error || ""))) {
          firstFatalError = resolveErrorMessage(rootRes, t("hostNoResult"));
        }
        continue;
      }

      readSuccessDrives += 1;
      const sidDirs = normalizeDirEntries(recycleRoot, rootRes.data).filter(
        (entry) => entry.isDirectory && /^S-1-/i.test(entry.name)
      );

      for (const sidDir of sidDirs) {
        const sidRes = await callHostTransport<DynamicBridge>(
          "filesystem_get_directory_contents",
          { path: sidDir.path },
          hostBridge
        );
        if (!sidRes.ok) {
          if (isAccessDeniedError(sidRes.error, sidRes.errorCode)) {
            inaccessibleSids.push(sidDir.path);
          }
          continue;
        }

        const dirEntries = normalizeDirEntries(sidDir.path, sidRes.data);
        const infoBySuffix = new Map<string, RawDirEntry>();
        const dataEntries: RawDirEntry[] = [];

        for (const entry of dirEntries) {
          if (entry.name.startsWith("$I") && !entry.isDirectory) {
            infoBySuffix.set(entry.name.slice(2).toLowerCase(), entry);
          } else if (entry.name.startsWith("$R")) {
            dataEntries.push(entry);
          }
        }

        for (const dataEntry of dataEntries) {
          const dedupKey = dataEntry.path.toLowerCase();
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);

          const suffixKey = dataEntry.name.slice(2).toLowerCase();
          const infoEntry = infoBySuffix.get(suffixKey);

          let displayName = dataEntry.name;
          let originalPath: string | undefined;
          let sizeBytes = dataEntry.sizeBytes;
          let deletedAtMs = 0;
          let metadataStatus: "parsed" | "raw" = "raw";

          if (infoEntry) {
            const readInfoRes = await callHostTransport<DynamicBridge>(
              "filesystem_read_file",
              { path: infoEntry.path, encoding: "base64" },
              hostBridge
            );
            if (readInfoRes.ok) {
              const b64 = extractBase64Content(readInfoRes.data);
              const rawBytes = decodeBase64ToBytes(b64);
              if (rawBytes) {
                const parsed = parseRecycleBinInfoFile(rawBytes);
                if (parsed.ok) {
                  displayName = parsed.originalName;
                  originalPath = parsed.originalPath;
                  if (parsed.originalSizeBytes >= 0) {
                    sizeBytes = parsed.originalSizeBytes;
                  }
                  deletedAtMs = parsed.deletedAtMs;
                  metadataStatus = "parsed";
                }
              }
            }
          }

          const extMatch = displayName.match(/\.[^.\\/]+$/);
          const cat = classifyRecoveryExt(extMatch ? extMatch[0] : "");
          const deletedAtText = deletedAtMs > 0 ? formatTimestampMs(deletedAtMs) : "";
          const modifiedText = deletedAtText || (dataEntry.modifiedAtMs > 0 ? formatTimestampMs(dataEntry.modifiedAtMs) : "");

          items.push({
            id: `rb_${drive}_${items.length}`,
            name: displayName,
            cachePath: dataEntry.path,
            ...(infoEntry ? { infoFilePath: infoEntry.path } : {}),
            ...(originalPath ? { originalPath } : {}),
            sourceDrive: drive,
            category: cat.id,
            categoryName: cat.name,
            sizeBytes: Math.max(0, sizeBytes),
            ...(deletedAtMs > 0 ? { deletedAtMs, deletedAtText } : {}),
            modifiedText,
            metadataStatus
          });
        }
      }
    }

    const permissionWarning =
      inaccessibleSids.length > 0
        ? t("crossUserPermissionWarning", { count: inaccessibleSids.length })
        : undefined;

    if (readSuccessDrives === 0 && inaccessibleSids.length === 0 && firstFatalError) {
      return {
        ...createEmptyRecoverySnapshot(t("scanFailed", { error: firstFatalError })),
        restoreTargetDir
      };
    }

    return {
      restoreTargetDir,
      items,
      totalSizeBytes: items.reduce((sum, item) => sum + item.sizeBytes, 0),
      updatedAt: new Date().toLocaleTimeString(getLocale()),
      inaccessibleSids,
      ...(permissionWarning ? { permissionWarning } : {}),
      ...(restoreTargetDir ? {} : { error: t("desktopUnavailable") })
    };
  } catch (err) {
    return createEmptyRecoverySnapshot(t("scanFailed", { error: errorText(err) }));
  }
}

export const fetchRecoverableFiles = scanRecycleBinFast;
export const scanRecoverableFiles = scanRecycleBinFast;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}

/** 本次恢复使用的新子文件夹名，例如 20261028-153012-045 */
export function restoreRunFolderName(now: Date = new Date()): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(
    now.getMinutes()
  )}${pad(now.getSeconds())}-${pad(now.getMilliseconds(), 3)}`;
}

/** 同一次恢复里文件名重复时追加序号，保证不互相覆盖 */
function uniqueName(name: string, used: Set<string>): string {
  const lower = name.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return name;
  }
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
}

/**
 * 恢复选中的回收站文件：
 * - 硬校验输出目录严禁位于系统目录或源待恢复文件所在分区；
 * - 逐个通过宿主 `filesystem_copy_file` 复制到带时间戳的新建子文件夹，不删除回收站原文件。
 */
export async function restoreSelectedFiles(
  items: RecoverableFileItem[],
  restoreDir: string,
  hostOverride?: DynamicBridge,
  now: Date = new Date()
): Promise<RestoreResult> {
  const baseDir = String(restoreDir || "").trim().replace(/[\\/]+$/, "");
  const empty = (message: string): RestoreResult => ({
    ok: false,
    restoredCount: 0,
    restoredBytes: 0,
    restoredPaths: [],
    failed: [],
    outputDir: "",
    message
  });

  if (!items || items.length === 0) return empty(t("selectFilesFirst"));

  const sourceDrives = items
    .map((item) => item.sourceDrive || extractDriveLetter(item.cachePath) || "")
    .filter(Boolean);

  const targetCheck = validateRecoveryOutputTarget(sourceDrives, baseDir);
  if (!targetCheck.ok) {
    return empty(targetCheck.error || getForbiddenReason());
  }

  const outputDir = `${baseDir}\\${restoreRunFolderName(now)}`;
  await callHostTransport("filesystem_create_directory", { path: outputDir }, hostOverride);

  const used = new Set<string>();
  const restoredPaths: string[] = [];
  const failed: RestoreFailure[] = [];
  let restoredBytes = 0;

  for (const item of items) {
    const src = String(item?.cachePath || "").trim();
    const name = String(item?.name || "").trim();
    if (!src || !name || /[\\/]/.test(name) || name === "." || name === "..") {
      failed.push({ name: name || src || t("unknownFile"), error: t("invalidFilePath") });
      continue;
    }
    if (FORBIDDEN_TARGET_PATTERN.test(src)) {
      failed.push({ name, error: getForbiddenReason() });
      continue;
    }

    const perItemDriveCheck = validateRecoveryOutputTarget(src, outputDir);
    if (!perItemDriveCheck.ok) {
      failed.push({
        name,
        error: perItemDriveCheck.error || getForbiddenReason(),
        ...(perItemDriveCheck.errorCode ? { errorCode: perItemDriveCheck.errorCode } : {})
      });
      continue;
    }

    const dest = `${outputDir}\\${uniqueName(name, used)}`;
    const copyRes = await callHostTransport<DynamicBridge>(
      "filesystem_copy_file",
      { sourcePath: src, destPath: dest },
      hostOverride
    );
    if (copyRes.ok) {
      restoredPaths.push(dest);
      restoredBytes += item.sizeBytes;
    } else {
      failed.push({ name, error: resolveErrorMessage(copyRes, t("copyFailed")) });
    }
  }

  const failureText = failed[0] ? `${failed[0].name}: ${failed[0].error}` : "";
  let message: string;
  if (failed.length === 0) {
    message = t("restoreSuccessMsg", {
      count: restoredPaths.length,
      size: formatBytes(restoredBytes),
      dir: outputDir
    });
  } else if (restoredPaths.length === 0) {
    message = t("restoreAllFailedMsg", { count: failed.length, detail: failureText });
  } else {
    message = t("restorePartialMsg", {
      okCount: restoredPaths.length,
      dir: outputDir,
      failCount: failed.length,
      detail: failureText
    });
  }

  return {
    ok: failed.length === 0,
    restoredCount: restoredPaths.length,
    restoredBytes,
    restoredPaths,
    failed,
    outputDir: restoredPaths.length > 0 ? outputDir : "",
    message
  };
}

// ============================================================================
// 模式 ②：磁盘深度恢复 —— 对接 DataRecoveryPlugin 全部 12 个真实导出函数
// ============================================================================

async function callDataRecoveryDll<T>(
  func: DataRecoveryDllFunctionName,
  params: Record<string, unknown>,
  fallbackErrorKey:
    | "deviceListFailed"
    | "partitionsFailed"
    | "deepScanFailed"
    | "stopScanFailed"
    | "enumFilesFailed"
    | "recoverFailed"
    | "metadataFailed"
    | "previewFailed"
    | "scanStatusFailed"
    | "scanHistoryFailed",
  hostOverride?: DynamicBridge,
  useCallbackChannel = false
): Promise<DeepCallResult<T>> {
  if (!hasClientHost(hostOverride)) {
    return { ok: false, error: getNotInClientMessage(), errorCode: "NO_HOST" };
  }

  if (useCallbackChannel) {
    const cbRes = await callHostTransport<DynamicBridge>(
      "dllplugin_call_with_callback",
      { plugin: DATA_RECOVERY_DLL_PLUGIN, func, params },
      hostOverride
    );
    if (!cbRes.ok) {
      const msg = resolveErrorMessage(cbRes, t("hostNoResult"));
      return {
        ok: false,
        error: t(fallbackErrorKey, { error: msg }),
        ...(cbRes.errorCode ? { errorCode: cbRes.errorCode } : {})
      };
    }
    const inner = cbRes.data;
    if (inner && typeof inner === "object" && (inner.success === false || inner.ok === false)) {
      const msg = resolveErrorMessage(inner, t("hostNoResult"));
      return {
        ok: false,
        error: t(fallbackErrorKey, { error: msg }),
        ...(typeof inner.errorCode === "string" ? { errorCode: inner.errorCode } : {})
      };
    }
    return { ok: true, data: inner as T };
  }

  const res = await invokePluginService<DynamicBridge>(DATA_RECOVERY_DLL_PLUGIN, func, params, hostOverride);
  if (!res.ok || (res.data && typeof res.data === "object" && (res.data.success === false || res.data.ok === false))) {
    const errSource = res.data && typeof res.data === "object" && res.data.error ? res.data : res;
    const msg = resolveErrorMessage(errSource, t("hostNoResult"));
    const code =
      typeof res.data?.errorCode === "string"
        ? res.data.errorCode
        : res.errorCode;
    return {
      ok: false,
      error: t(fallbackErrorKey, { error: msg }),
      ...(code ? { errorCode: code } : {})
    };
  }
  return { ok: true, data: res.data as T };
}

/** 1/12: GetDeviceList（同步获取物理磁盘与卷列表） */
export async function getDeviceList(hostOverride?: DynamicBridge): Promise<DeepCallResult<PhysicalDiskDevice[]>> {
  const res = await callDataRecoveryDll<DynamicBridge>("GetDeviceList", {}, "deviceListFailed", hostOverride, false);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  const rawDevices: DynamicBridge[] = Array.isArray(res.data?.devices) ? res.data.devices : [];
  const devices: PhysicalDiskDevice[] = rawDevices
    .filter((d) => d && typeof d === "object" && typeof d.deviceId === "string" && d.deviceId.trim().length > 0)
    .map((d) => ({
      deviceId: String(d.deviceId),
      name: String(d.name || d.deviceId),
      size: Math.max(0, Number(d.size ?? 0) || 0),
      type: String(d.type || "other"),
      status: String(d.status || "normal"),
      fileSystem: String(d.fileSystem || ""),
      volumes: Array.isArray(d.volumes)
        ? d.volumes
            .map((v: DynamicBridge) => (typeof v === "string" ? v : String(v?.letter || "")))
            .map((v: string) => extractDriveLetter(v) || "")
            .filter(Boolean)
        : []
    }));
  return { ok: true, data: devices };
}

/** 2/12: GetDeviceListAsync（带回调异步获取物理磁盘列表） */
export async function getDeviceListAsync(
  taskId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<DynamicBridge>> {
  return callDataRecoveryDll<DynamicBridge>(
    "GetDeviceListAsync",
    { taskId },
    "deviceListFailed",
    hostOverride,
    true
  );
}

/** 3/12: GetPartitions（读取指定物理磁盘的分区列表） */
export async function getPartitions(
  deviceId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<DiskPartitionInfo[]>> {
  const res = await callDataRecoveryDll<DynamicBridge>(
    "GetPartitions",
    { deviceId },
    "partitionsFailed",
    hostOverride,
    false
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  const rawList: DynamicBridge[] = Array.isArray(res.data?.partitions) ? res.data.partitions : [];
  const partitions: DiskPartitionInfo[] = rawList
    .filter((p) => p && typeof p === "object")
    .map((p) => ({
      partitionNum: typeof p.partitionNum === "number" && Number.isFinite(p.partitionNum) ? p.partitionNum : -1,
      start: Math.max(0, Number(p.start ?? 0) || 0),
      length: Math.max(0, Number(p.length ?? 0) || 0),
      description: String(p.description || ""),
      type: String(p.type || ""),
      fileSystem: String(p.fileSystem || ""),
      allocated: Boolean(p.allocated),
      driveLetter: extractDriveLetter(String(p.driveLetter || "")) || ""
    }));
  return { ok: true, data: partitions };
}

/** 4/12: StartScan（启动物理磁盘或指定分区的深度扫描任务） */
export async function startDiskScan(
  params: {
    taskId: string;
    deviceId: string;
    partitionNum?: number;
    scanType?: "quick" | "deep" | "raw";
    scanScenario?: string;
  },
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ scanId: string; taskId: string }>> {
  const partitionNum =
    typeof params.partitionNum === "number" && Number.isFinite(params.partitionNum) ? params.partitionNum : -1;
  const payload = {
    taskId: params.taskId,
    deviceId: params.deviceId,
    partitionNum,
    scanType: params.scanType || "quick",
    scanScenario: params.scanScenario || "deleted"
  };
  const res = await callDataRecoveryDll<DynamicBridge>("StartScan", payload, "deepScanFailed", hostOverride, true);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return {
    ok: true,
    data: {
      scanId: String(res.data?.scanId || ""),
      taskId: params.taskId
    }
  };
}

/** 5/12: StopScan（停止指定扫描任务） */
export async function stopDiskScan(
  taskId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ message: string }>> {
  const res = await callDataRecoveryDll<DynamicBridge>("StopScan", { taskId }, "stopScanFailed", hostOverride, false);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return { ok: true, data: { message: String(res.data?.message || "Scan stopped") } };
}

function parseDeepFileRows(data: DynamicBridge): { files: DeepScannedFileItem[]; totalCount: number } {
  const rawFiles: DynamicBridge[] = Array.isArray(data?.files) ? data.files : [];
  const files: DeepScannedFileItem[] = rawFiles
    .filter((f) => f && typeof f === "object")
    .map((f) => ({
      fileId: String(f.fileId ?? f.id ?? ""),
      id: Number(f.id ?? f.fileId ?? 0) || 0,
      name: String(f.name || ""),
      path: String(f.path || "/"),
      size: Math.max(0, Number(f.size ?? 0) || 0),
      type: String(f.type || "other"),
      recoverable: f.recoverable !== false,
      integrity: String(f.integrity || "good"),
      isDeleted: Boolean(f.isDeleted)
    }));
  const totalCount =
    typeof data?.totalCount === "number" && Number.isFinite(data.totalCount) ? data.totalCount : files.length;
  return { files, totalCount };
}

/** 6/12: EnumFiles（同步分页查询扫描数据库中的文件） */
export async function enumScanFiles(
  params: {
    scanId: string;
    pageIndex?: number;
    pageSize?: number;
    fileType?: string;
    searchKeyword?: string;
  },
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ files: DeepScannedFileItem[]; totalCount: number }>> {
  const payload = {
    scanId: params.scanId,
    pageIndex: typeof params.pageIndex === "number" && Number.isFinite(params.pageIndex) ? params.pageIndex : 0,
    pageSize: typeof params.pageSize === "number" && Number.isFinite(params.pageSize) ? params.pageSize : 100,
    fileType: params.fileType || "all",
    searchKeyword: params.searchKeyword || ""
  };
  const res = await callDataRecoveryDll<DynamicBridge>("EnumFiles", payload, "enumFilesFailed", hostOverride, false);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return { ok: true, data: parseDeepFileRows(res.data) };
}

/** 7/12: EnumFilesAsync（异步回调查询扫描数据库中的文件） */
export async function enumScanFilesAsync(
  params: {
    taskId: string;
    scanId: string;
    pageIndex?: number;
    pageSize?: number;
    fileType?: string;
    searchKeyword?: string;
  },
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<DynamicBridge>> {
  const payload = {
    taskId: params.taskId,
    scanId: params.scanId,
    pageIndex: typeof params.pageIndex === "number" && Number.isFinite(params.pageIndex) ? params.pageIndex : 0,
    pageSize: typeof params.pageSize === "number" && Number.isFinite(params.pageSize) ? params.pageSize : 100,
    fileType: params.fileType || "all",
    searchKeyword: params.searchKeyword || ""
  };
  return callDataRecoveryDll<DynamicBridge>("EnumFilesAsync", payload, "enumFilesFailed", hostOverride, true);
}

/**
 * 8/12: RecoverFile（将扫描结果中的指定文件恢复到目标目录）
 * 硬约束：调用 DLL 前必须通过 `validateRecoveryOutputTarget` 校验目标目录盘符严禁落在源待恢复分区！
 */
export async function recoverDeepFiles(
  params: {
    taskId: string;
    scanId: string;
    fileIds: string[];
    targetPath: string;
    sourceDrives: string | string[];
    options?: { skipExisting?: boolean; overwriteExisting?: boolean };
  },
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ message: string; targetPath: string }>> {
  const validation = validateRecoveryOutputTarget(params.sourceDrives, params.targetPath);
  if (!validation.ok) {
    return {
      ok: false,
      error: validation.error || getForbiddenReason(),
      errorCode: validation.errorCode
    };
  }
  if (!Array.isArray(params.fileIds) || params.fileIds.length === 0) {
    return { ok: false, error: t("selectFilesFirst"), errorCode: "EMPTY_SELECTION" };
  }

  const payload = {
    taskId: params.taskId,
    scanId: params.scanId,
    fileIds: params.fileIds,
    targetPath: params.targetPath,
    options: params.options || { skipExisting: false, overwriteExisting: false }
  };
  const res = await callDataRecoveryDll<DynamicBridge>("RecoverFile", payload, "recoverFailed", hostOverride, true);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return {
    ok: true,
    data: {
      message: String(res.data?.message || "Recovery started"),
      targetPath: params.targetPath
    }
  };
}

/** 9/12: GetFileMetadata（获取指定扫描文件的元数据详情） */
export async function getDeepFileMetadata(
  scanId: string,
  fileId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<DeepScannedFileItem>> {
  const res = await callDataRecoveryDll<DynamicBridge>(
    "GetFileMetadata",
    { scanId, fileId },
    "metadataFailed",
    hostOverride,
    false
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  const d = res.data || {};
  return {
    ok: true,
    data: {
      fileId,
      id: Number(fileId) || 0,
      name: String(d.name || ""),
      path: String(d.path || "/"),
      size: Math.max(0, Number(d.size ?? 0) || 0),
      type: String(d.type || "other"),
      recoverable: d.recoverable !== false,
      integrity: String(d.integrity || "good"),
      isDeleted: Boolean(d.isDeleted)
    }
  };
}

/** 10/12: PreviewFile（提取图片类扫描文件的临时预览路径） */
export async function previewDeepFile(
  scanId: string,
  fileId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ previewPath: string; fileType: string }>> {
  const res = await callDataRecoveryDll<DynamicBridge>(
    "PreviewFile",
    { scanId, fileId },
    "previewFailed",
    hostOverride,
    false
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  return {
    ok: true,
    data: {
      previewPath: String(res.data?.previewPath || ""),
      fileType: String(res.data?.fileType || "")
    }
  };
}

/** 11/12: GetScanStatus（查询指定扫描任务运行状态） */
export async function getScanStatus(
  taskId: string,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<{ scanning: boolean; scanId?: string; deviceId?: string; scanType?: string }>> {
  const res = await callDataRecoveryDll<DynamicBridge>("GetScanStatus", { taskId }, "scanStatusFailed", hostOverride, false);
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  const d = res.data || {};
  return {
    ok: true,
    data: {
      scanning: Boolean(d.scanning),
      ...(typeof d.scanId === "string" ? { scanId: d.scanId } : {}),
      ...(typeof d.deviceId === "string" ? { deviceId: d.deviceId } : {}),
      ...(typeof d.scanType === "string" ? { scanType: d.scanType } : {})
    }
  };
}

/** 12/12: GetScanHistory（读取历史深度扫描记录） */
export async function getScanHistory(
  limit = 100,
  hostOverride?: DynamicBridge
): Promise<DeepCallResult<DeepScanHistoryItem[]>> {
  const res = await callDataRecoveryDll<DynamicBridge>(
    "GetScanHistory",
    { limit },
    "scanHistoryFailed",
    hostOverride,
    false
  );
  if (!res.ok) return { ok: false, error: res.error, errorCode: res.errorCode };
  const rawList: DynamicBridge[] = Array.isArray(res.data?.history) ? res.data.history : [];
  const history: DeepScanHistoryItem[] = rawList
    .filter((h) => h && typeof h === "object")
    .map((h) => ({
      scanId: String(h.scanId || ""),
      deviceId: String(h.deviceId || ""),
      deviceName: String(h.deviceName || h.deviceId || ""),
      partitionNum: typeof h.partitionNum === "number" && Number.isFinite(h.partitionNum) ? h.partitionNum : -1,
      scanType: String(h.scanType || "quick"),
      scanScenario: String(h.scanScenario || "deleted"),
      startTime: Number(h.startTime ?? 0) || 0,
      endTime: typeof h.endTime === "number" && Number.isFinite(h.endTime) ? h.endTime : null,
      totalFiles: Math.max(0, Number(h.totalFiles ?? 0) || 0),
      totalSize: Math.max(0, Number(h.totalSize ?? 0) || 0),
      status: String(h.status || ""),
      description: String(h.description || ""),
      cacheAvailable: Boolean(h.cacheAvailable)
    }));
  return { ok: true, data: history };
}

export async function showRecoveryItem(targetPath: string, hostBridge?: DynamicBridge): Promise<boolean> {
  if (!targetPath) return false;
  return showRealItemInFolder(targetPath, hostBridge);
}

export async function openRecoveryFolder(dirPath: string, hostBridge?: DynamicBridge): Promise<boolean> {
  if (!dirPath) return false;
  return openRealPath(dirPath, hostBridge);
}

export { formatModified };
