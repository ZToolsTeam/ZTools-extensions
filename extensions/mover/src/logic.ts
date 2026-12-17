type DynamicBridge = ReturnType<typeof JSON.parse>;
/**
 * C 盘搬家业务逻辑
 *
 * 1. 扫描 C 盘用户目录下的微信、QQ 文件、下载、文档、视频与 npm / pip / NuGet 缓存目录
 * 2. 通过客户端把目录复制到其他分区（<盘符>\ZToolsMoved\<目录名>），再在原位置建立目录联接 (Junction)
 * 3. 迁移前检查：目录互不包含、迁移后不重名、目标位置没有同名文件或文件夹、原目录不是已有的联接
 * 4. 迁移失败时，只有确认原目录仍完整、且目标位置是本次新建的，才删除复制到目标位置的内容；无法确认时不删除，如实提示手动检查
 */

import { LocalStorage } from "@ztools/declarative-ui";
import {
  callHostTransport,
  formatBytes,
  getRealSystemPath,
  invokePluginService,
  isRealElectronHost,
  joinWinPath,
  resolveRealSpecialPaths,
  scanRealDirectoryTree,
  showRealItemInFolder,
  type RealDiskDriveInfo
} from "./native-ipc.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from './error-i18n.js'

export { formatBytes };

export function getNotInClientMessage(): string {
  return t("notInClient");
}
export const DLL_PLUGIN_NAME = "MoverPlugin";
export const FORBIDDEN_TARGET_PATTERN =
  /(^|[\\/])(Windows|System32|SysWOW64|Program Files|Program Files \(x86\)|Boot|Recovery|\.\.)($|[\\/])/i;
export function getForbiddenReason(): string {
  return t("forbiddenReason");
}
/** 客户端迁移中途出错时，原目录会被改名为带这个标记的备份 */
export const BACKUP_MARKER = ".ztools-mover-bak-";

export type MoverCategory = "all" | "social_office" | "user_profile" | "dev_cache" | "custom";

export interface MoverCategoryMeta {
  id: MoverCategory;
  name: string;
  subtitle: string;
}

export function getMoverCategories(): MoverCategoryMeta[] {
  return [
    { id: "social_office", name: t("catSocialName"), subtitle: t("catSocialSubtitle") },
    { id: "user_profile", name: t("catUserName"), subtitle: t("catUserSubtitle") },
    { id: "dev_cache", name: t("catDevName"), subtitle: t("catDevSubtitle") },
    { id: "custom", name: t("catCustomName"), subtitle: t("catCustomSubtitle") }
  ];
}

export interface TargetDriveOption {
  id: string;
  driveLetter: string;
  targetRoot: string;
  label: string;
  freeBytes: number;
  totalBytes: number;
}

export const MOVER_SCAN_OPTIONS = {
  maxDepth: 16,
  maxFiles: 200
} as const;

/** 含抽样估算目录时的空间预检安全冗余系数（预留 25% 余量防目标盘写满） */
export const APPROXIMATE_SPACE_SAFETY_MULTIPLIER = 1.25;

export interface MovableFolderItem {
  id: string;
  name: string;
  sourcePath: string;
  category: MoverCategory;
  categoryName: string;
  sizeBytes: number;
  fileCount: number;
  /** 扫描触达上限时的抽样估算标记（sizeBytes 仅作下限参考，实际可能更大） */
  isApproximate?: boolean;
}

export const MIGRATED_MAPPINGS_STORAGE_KEY = "mover_migrated_mappings";

export interface MigratedMappingRecord {
  sourcePath: string;
  targetPath: string;
  name: string;
  category: MoverCategory;
}

export interface MigratedFolderItem {
  id: string;
  name: string;
  sourcePath: string;
  targetPath: string;
  category: MoverCategory;
  categoryName: string;
  sizeBytes: number;
}

export interface MoverSnapshot {
  cDriveTotalBytes: number;
  cDriveFreeBytes: number;
  targetDrives: TargetDriveOption[];
  folders: MovableFolderItem[];
  migratedFolders: MigratedFolderItem[];
  totalMovableBytes: number;
  error?: string;
}

export type MoveItemStatus = "moved" | "failed" | "needs_check" | "skipped" | "not_attempted";

export interface MoveItemResult {
  name: string;
  sourcePath: string;
  destinationPath: string;
  status: MoveItemStatus;
  detail: string;
}

export interface MoveBatchResult {
  ok: boolean;
  movedCount: number;
  freedBytes: number;
  message: string;
  results: MoveItemResult[];
}

export function createEmptyMoverSnapshot(error?: string): MoverSnapshot {
  return {
    cDriveTotalBytes: 0,
    cDriveFreeBytes: 0,
    targetDrives: [],
    folders: [],
    migratedFolders: [],
    totalMovableBytes: 0,
    ...(error ? { error } : {})
  };
}

export async function loadMigratedMappings(): Promise<MigratedMappingRecord[]> {
  try {
    const raw = await LocalStorage.getItem<unknown>(MIGRATED_MAPPINGS_STORAGE_KEY);
    if (!Array.isArray(raw)) return [];
    const out: MigratedMappingRecord[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const sourcePath = trimTrailingSeparators(String(rec.sourcePath || ""));
      const targetPath = trimTrailingSeparators(String(rec.targetPath || ""));
      if (!sourcePath) continue;
      const key = normalizeWinPath(sourcePath);
      if (seen.has(key)) continue;
      seen.add(key);
      const name = String(rec.name || sourcePath.split(/[\\/]/).pop() || sourcePath);
      const category = (typeof rec.category === "string" ? rec.category : "custom") as MoverCategory;
      out.push({ sourcePath, targetPath, name, category });
    }
    return out;
  } catch (err) {
    console.warn("[mover] loadMigratedMappings failed:", err);
    return [];
  }
}

async function saveMigratedMappings(records: MigratedMappingRecord[]): Promise<void> {
  try {
    await LocalStorage.setItem(MIGRATED_MAPPINGS_STORAGE_KEY, records);
  } catch (err) {
    console.warn("[mover] saveMigratedMappings failed:", err);
  }
}

async function recordMigratedMappings(newRecords: MigratedMappingRecord[]): Promise<void> {
  if (newRecords.length === 0) return;
  const existing = await loadMigratedMappings();
  const byPath = new Map<string, MigratedMappingRecord>();
  for (const rec of existing) {
    byPath.set(normalizeWinPath(rec.sourcePath), rec);
  }
  for (const rec of newRecords) {
    const cleanSource = trimTrailingSeparators(rec.sourcePath);
    if (!cleanSource) continue;
    byPath.set(normalizeWinPath(cleanSource), {
      sourcePath: cleanSource,
      targetPath: trimTrailingSeparators(rec.targetPath),
      name: rec.name || cleanSource.split(/[\\/]/).pop() || cleanSource,
      category: rec.category
    });
  }
  await saveMigratedMappings(Array.from(byPath.values()));
}

async function removeMigratedMapping(sourcePath: string): Promise<void> {
  const targetKey = normalizeWinPath(sourcePath);
  if (!targetKey) return;
  const existing = await loadMigratedMappings();
  const filtered = existing.filter((rec) => normalizeWinPath(rec.sourcePath) !== targetKey);
  if (filtered.length !== existing.length) {
    await saveMigratedMappings(filtered);
  }
}

function trimTrailingSeparators(value: string): string {
  return String(value || "").trim().replace(/[\\/]+$/, "");
}

/** Windows 路径不区分大小写，统一成小写、反斜杠、折叠重复分隔符并去掉末尾分隔符后比较 */
function normalizeWinPath(value: string): string {
  const unified = trimTrailingSeparators(value).replace(/\//g, "\\");
  const collapsed = unified.startsWith("\\\\")
    ? `\\\\${unified.slice(2).replace(/\\+/g, "\\")}`
    : unified.replace(/\\+/g, "\\");
  return collapsed.toLowerCase();
}

function isSameOrInside(child: string, parent: string): boolean {
  const c = normalizeWinPath(child);
  const p = normalizeWinPath(parent);
  return c === p || c.startsWith(`${p}\\`);
}

export function destinationPathFor(sourcePath: string, targetRoot: string): string {
  const source = trimTrailingSeparators(sourcePath);
  const base = source.split(/[\\/]/).pop() || "";
  return `${trimTrailingSeparators(targetRoot)}\\${base}`;
}

/** 解析 system_list_volumes 返回的单条卷记录 */
function parseVolumeEntry(raw: DynamicBridge): RealDiskDriveInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const rawPath = String(raw.path ?? raw.mount ?? raw.mountpoint ?? raw.drive ?? raw.letter ?? "").trim();
  const driveMatch = rawPath.match(/^([A-Za-z]):/);
  if (!driveMatch) return null;
  const totalBytes = Number(raw.totalBytes ?? raw.total ?? 0);
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const usedRaw = Number(raw.usedBytes ?? raw.used ?? NaN);
  const availRaw = Number(raw.availableBytes ?? raw.available ?? raw.freeBytes ?? raw.free ?? NaN);
  const availableBytes =
    Number.isFinite(availRaw) && availRaw >= 0
      ? availRaw
      : Number.isFinite(usedRaw) && usedRaw >= 0
        ? Math.max(0, totalBytes - usedRaw)
        : 0;
  const usedBytes =
    Number.isFinite(usedRaw) && usedRaw >= 0 ? usedRaw : Math.max(0, totalBytes - availableBytes);
  const pctRaw = Number(raw.usagePercent ?? raw.percent ?? NaN);
  const usagePercent = Number.isFinite(pctRaw) ? pctRaw : Math.round((usedBytes / totalBytes) * 100);
  return {
    drive: `${driveMatch[1].toUpperCase()}:`,
    totalBytes,
    usedBytes,
    availableBytes,
    usagePercent
  };
}

/** 仅通过宿主 system_list_volumes 获取真实挂载磁盘分区，失败时如实向上透出错误、为空时返回空卷列表，严禁盲猜 C~Z 盘符 */
async function listMoverDiskDrives(
  hostBridge?: DynamicBridge
): Promise<{ drives: RealDiskDriveInfo[]; error?: string }> {
  const res = await callHostTransport<DynamicBridge>("system_list_volumes", {}, hostBridge);
  if (!res.ok) {
    return { drives: [], error: resolveErrorMessage(res, t("errListVolumesFailed")) };
  }
  if (!res.data) {
    return { drives: [] };
  }
  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data.volumes)
      ? res.data.volumes
      : Array.isArray(res.data.drives)
        ? res.data.drives
        : [];
  const seen = new Set<string>();
  const parsed: RealDiskDriveInfo[] = [];
  for (const entry of rawList) {
    const info = parseVolumeEntry(entry);
    if (info && !seen.has(info.drive)) {
      seen.add(info.drive);
      parsed.push(info);
    }
  }
  return { drives: parsed };
}

export async function fetchMoverSnapshot(hostBridge?: DynamicBridge): Promise<MoverSnapshot> {
  if (!hostBridge && !isRealElectronHost()) return createEmptyMoverSnapshot(t("notInClient"));
  try {
    // 拿不到真实用户目录时不能退回默认用户目录去扫描
    const home = await getRealSystemPath("home", hostBridge);
    if (!home) return createEmptyMoverSnapshot(t("errNoHomePath"));
    const [paths, volumeResult] = await Promise.all([
      resolveRealSpecialPaths(hostBridge),
      listMoverDiskDrives(hostBridge)
    ]);
    const drives = volumeResult.drives;

    const cDrive = drives.find((d) => d.drive.toUpperCase() === "C:");
    const targetDrives: TargetDriveOption[] = drives
      .filter((d) => /^[A-Z]:$/i.test(d.drive) && d.drive.toUpperCase() !== "C:")
      .map((d) => {
        const letter = d.drive.toUpperCase();
        const root = `${letter}\\ZToolsMoved`;
        return {
          id: root,
          driveLetter: letter,
          targetRoot: root,
          label: t("driveLabel", { root, free: formatBytes(d.availableBytes) }),
          freeBytes: d.availableBytes,
          totalBytes: d.totalBytes
        };
      });

    const catSocial = t("catSocialName");
    const catUser = t("catUserName");
    const catDev = t("catDevName");
    const candidateDefs: Array<Omit<MovableFolderItem, "sizeBytes" | "fileCount">> = [
      { id: "mover_wechat", name: t("folderWechat"), sourcePath: joinWinPath(paths.documents, "WeChat Files"), category: "social_office", categoryName: catSocial },
      { id: "mover_xwechat", name: t("folderXwechat"), sourcePath: joinWinPath(paths.documents, "xwechat_files"), category: "social_office", categoryName: catSocial },
      { id: "mover_qq", name: t("folderQq"), sourcePath: joinWinPath(paths.documents, "Tencent Files"), category: "social_office", categoryName: catSocial },
      { id: "mover_downloads", name: t("folderDownloads"), sourcePath: trimTrailingSeparators(paths.downloads), category: "user_profile", categoryName: catUser },
      { id: "mover_documents", name: t("folderDocuments"), sourcePath: trimTrailingSeparators(paths.documents), category: "user_profile", categoryName: catUser },
      { id: "mover_videos", name: t("folderVideos"), sourcePath: trimTrailingSeparators(paths.videos), category: "user_profile", categoryName: catUser },
      { id: "mover_npm_cache", name: t("folderNpm"), sourcePath: joinWinPath(paths.localAppData, "npm-cache"), category: "dev_cache", categoryName: catDev },
      { id: "mover_pip_cache", name: t("folderPip"), sourcePath: joinWinPath(paths.localAppData, "pip", "Cache"), category: "dev_cache", categoryName: catDev },
      { id: "mover_nuget_cache", name: t("folderNuget"), sourcePath: joinWinPath(paths.userProfile, ".nuget", "packages"), category: "dev_cache", categoryName: catDev }
    ];

    const scanned = await Promise.all(
      candidateDefs.map(async (def): Promise<MovableFolderItem | null> => {
        // 只列 C 盘上的目录：已在其他分区的目录迁移后不能为 C 盘腾出空间
        if (!/^c:[\\/]/i.test(def.sourcePath)) return null;
        const scan = await scanRealDirectoryTree(def.sourcePath, MOVER_SCAN_OPTIONS, hostBridge);
        if (scan.totalFiles <= 0 && scan.totalBytes <= 0 && scan.files.length === 0) return null;
        const isApproximate = Boolean(
          scan.truncated ||
            scan.approximate ||
            scan.subdirs?.some((sub) => sub.approximate === true)
        );
        return {
          ...def,
          sizeBytes: scan.totalBytes,
          fileCount: Math.max(scan.totalFiles, scan.files.length),
          ...(isApproximate ? { isApproximate: true } : {})
        };
      })
    );
    let folders = scanned.filter((item): item is MovableFolderItem => item !== null);
    const savedMappings = await loadMigratedMappings();
    const mappingByPath = new Map(savedMappings.map((m) => [normalizeWinPath(m.sourcePath), m]));
    const candidateByPath = new Map(candidateDefs.map((d) => [normalizeWinPath(d.sourcePath), d]));
    const scannedByPath = new Map(folders.map((f) => [normalizeWinPath(f.sourcePath), f]));

    const checkPathMap = new Map<string, string>();
    for (const f of folders) checkPathMap.set(normalizeWinPath(f.sourcePath), f.sourcePath);
    for (const d of candidateDefs) {
      if (/^c:[\\/]/i.test(d.sourcePath)) {
        const key = normalizeWinPath(d.sourcePath);
        if (!checkPathMap.has(key)) checkPathMap.set(key, d.sourcePath);
      }
    }
    for (const m of savedMappings) {
      const key = normalizeWinPath(m.sourcePath);
      if (!checkPathMap.has(key)) checkPathMap.set(key, m.sourcePath);
    }

    const migratedFolders: MigratedFolderItem[] = [];
    if (checkPathMap.size > 0) {
      const states = await readSourceStates(
        Array.from(checkPathMap.values()),
        hostBridge,
        { skipSize: true }
      );
      if (states.ok) {
        folders = folders.filter((f) => states.map.get(normalizeWinPath(f.sourcePath))?.isJunction !== true);
        const migratedSeen = new Set<string>();
        for (const [normPath, state] of states.map.entries()) {
          if (state.isJunction !== true) continue;
          if (!/^c:[\\/]/i.test(state.sourcePath)) continue;
          if (migratedSeen.has(normPath)) continue;
          migratedSeen.add(normPath);

          const cand = candidateByPath.get(normPath);
          const scannedItem = scannedByPath.get(normPath);
          const saved = mappingByPath.get(normPath);
          const category = cand?.category ?? saved?.category ?? "custom";
          const categoryName =
            cand?.categoryName ??
            (getMoverCategories().find((c) => c.id === category)?.name || t("catCustomName"));
          const name =
            cand?.name ??
            saved?.name ??
            (state.name || state.sourcePath.split(/[\\/]/).pop() || state.sourcePath);
          const id = cand?.id ?? buildCustomFolderId(state.sourcePath);
          const targetPath = trimTrailingSeparators(state.targetPath || saved?.targetPath || "");
          const sizeBytes = scannedItem?.sizeBytes ?? state.sizeBytes ?? 0;

          migratedFolders.push({
            id,
            name,
            sourcePath: state.sourcePath,
            targetPath,
            category,
            categoryName,
            sizeBytes
          });
        }

        const activeJunctionKeys = new Set(migratedFolders.map((m) => normalizeWinPath(m.sourcePath)));
        const survivingMappings = savedMappings.filter((m) => activeJunctionKeys.has(normalizeWinPath(m.sourcePath)));
        if (survivingMappings.length !== savedMappings.length) {
          await saveMigratedMappings(survivingMappings);
        }
      }
    }
    return {
      cDriveTotalBytes: cDrive?.totalBytes || 0,
      cDriveFreeBytes: cDrive?.availableBytes || 0,
      targetDrives,
      folders,
      migratedFolders,
      totalMovableBytes: folders.reduce((acc, item) => acc + item.sizeBytes, 0),
      ...(volumeResult.error ? { error: volumeResult.error } : {})
    };
  } catch (err) {
    return createEmptyMoverSnapshot(t("errScanFailed", { error: err instanceof Error ? err.message : String(err) }));
  }
}

/**
 * 迁移前的本地检查，返回错误说明；通过时返回 null。
 * targetFreeBytes 为目标分区可用空间（未知时传 0 或不传，跳过空间检查）
 */
export function validateMoveSelection(
  items: MovableFolderItem[],
  targetRoot: string,
  targetFreeBytes = 0
): string | null {
  const list = (items || []).filter(Boolean);
  if (list.length === 0) return t("errSelectFolderFirst");
  const root = trimTrailingSeparators(targetRoot);
  if (!/^[A-Za-z]:\\./.test(root) || FORBIDDEN_TARGET_PATTERN.test(root)) return t("forbiddenReason");
  if (/^c:/i.test(root)) return t("errTargetNotC");
  for (const item of list) {
    if (!item.sourcePath || FORBIDDEN_TARGET_PATTERN.test(item.sourcePath)) return t("forbiddenReason");
    if (isSameOrInside(root, item.sourcePath) || isSameOrInside(item.sourcePath, root)) {
      return t("errOverlap", { name: item.name });
    }
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < list.length; j++) {
      if (i !== j && isSameOrInside(list[i].sourcePath, list[j].sourcePath)) {
        return t("errNested", { child: list[i].name, parent: list[j].name });
      }
    }
  }
  const seen = new Map<string, MovableFolderItem>();
  for (const item of list) {
    const key = normalizeWinPath(destinationPathFor(item.sourcePath, root));
    const other = seen.get(key);
    if (other) return t("errSameDestName", { other: other.name, item: item.name });
    seen.set(key, item);
  }
  const totalBytes = list.reduce((acc, item) => acc + (item.sizeBytes || 0), 0);
  const hasApproximate = list.some((item) => item.isApproximate === true);
  if (targetFreeBytes > 0) {
    if (totalBytes > targetFreeBytes) {
      return hasApproximate
        ? t("errInsufficientSpaceApproximate", {
            selected: formatBytes(totalBytes),
            free: formatBytes(targetFreeBytes),
            recommended: formatBytes(Math.ceil(totalBytes * APPROXIMATE_SPACE_SAFETY_MULTIPLIER))
          })
        : t("errInsufficientSpace", { selected: formatBytes(totalBytes), free: formatBytes(targetFreeBytes) });
    }
    if (hasApproximate) {
      const recommendedBytes = Math.ceil(totalBytes * APPROXIMATE_SPACE_SAFETY_MULTIPLIER);
      if (recommendedBytes > targetFreeBytes) {
        return t("errInsufficientSpaceApproximate", {
          selected: formatBytes(totalBytes),
          free: formatBytes(targetFreeBytes),
          recommended: formatBytes(recommendedBytes)
        });
      }
    }
  }
  return null;
}

/** 计算所选源目录的最深共同父目录，用于一次选择框授权覆盖全部已勾选源目录 */
function computeCommonParentDir(paths: string[]): string {
  const splitList = paths
    .map((p) => {
      const unified = trimTrailingSeparators(p).replace(/\//g, "\\").replace(/\\+/g, "\\");
      const parts = unified.split("\\").filter(Boolean);
      if (parts.length > 0 && /^[A-Za-z]:$/.test(parts[0])) {
        parts[0] = parts[0].toUpperCase();
      }
      return parts;
    })
    .filter((parts) => parts.length > 0);
  if (splitList.length === 0) return "";
  if (splitList.length === 1) {
    const parts = splitList[0];
    if (parts.length <= 1) return `${parts[0]}\\`;
    const parentParts = parts.slice(0, -1);
    return parentParts.length === 1 ? `${parentParts[0]}\\` : parentParts.join("\\");
  }
  let commonLen = splitList[0].length;
  for (let i = 1; i < splitList.length; i++) {
    const parts = splitList[i];
    const max = Math.min(commonLen, parts.length);
    let matched = 0;
    while (matched < max && splitList[0][matched].toLowerCase() === parts[matched].toLowerCase()) {
      matched++;
    }
    commonLen = matched;
    if (commonLen === 0) break;
  }
  if (commonLen === 0) {
    return splitList[0].length > 0 ? `${splitList[0][0]}\\` : "";
  }
  const common = splitList[0].slice(0, commonLen);
  return common.length === 1 ? `${common[0]}\\` : common.join("\\");
}

async function authorizeSourcePathsDialog(
  paths: string[],
  title: string,
  mismatchError: string,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  const defaultPath = computeCommonParentDir(paths);
  const picked = await callHostTransport<{ canceled?: boolean; folderPath?: string }>(
    "window_show_select_folder_dialog",
    { title, defaultPath },
    hostOverride
  );
  if (!picked.ok) return { ok: false, error: resolveErrorMessage(picked, t("errOpenFolderDialog")) };
  if (picked.data?.canceled) return { ok: false, canceled: true };
  const folder = String(picked.data?.folderPath || "");
  if (!folder || !paths.every((p) => isSameOrInside(p, folder))) {
    return { ok: false, error: mismatchError };
  }
  return { ok: true };
}

/**
 * 让用户在系统窗口里选择源目录的共同父目录（或覆盖全部勾选目录的上级目录），授权插件对原目录执行迁移与建立联接
 */
export async function authorizeMoveSources(
  items: MovableFolderItem[],
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  const list = (items || []).filter(Boolean);
  if (list.length === 0) return { ok: false, error: t("errSelectFolderFirst") };
  const paths = list.map((item) => item.sourcePath);
  const defaultPath = computeCommonParentDir(paths);
  return authorizeSourcePathsDialog(
    paths,
    t("authorizeSourceDialogTitle", { defaultPath }),
    t("errAuthorizeSourceMismatch", { defaultPath }),
    hostOverride
  );
}

/**
 * 迁回原位前授权原目录（目录联接所在位置）写入权限
 */
export async function authorizeRestoreSource(
  item: Pick<MigratedFolderItem, "sourcePath">,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  if (!item?.sourcePath) return { ok: false, error: t("errRestorePathMissing") };
  const paths = [item.sourcePath];
  const defaultPath = computeCommonParentDir(paths);
  return authorizeSourcePathsDialog(
    paths,
    t("authorizeRestoreDialogTitle", { defaultPath }),
    t("errAuthorizeRestoreMismatch", { defaultPath }),
    hostOverride
  );
}

/**
 * 让用户在系统窗口里选择目标分区根目录（或目标文件夹本身），授权插件检查目标位置是否已有内容、失败时清理本次复制的内容
 */
export async function authorizeMoveTarget(
  targetRoot: string,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; canceled?: boolean; error?: string }> {
  const root = trimTrailingSeparators(targetRoot);
  const driveRoot = `${root.slice(0, 2).toUpperCase()}\\`;
  const picked = await callHostTransport<{ canceled?: boolean; folderPath?: string }>(
    "window_show_select_folder_dialog",
    { title: t("authorizeDialogTitle", { driveRoot, root }), defaultPath: driveRoot },
    hostOverride
  );
  if (!picked.ok) return { ok: false, error: resolveErrorMessage(picked, t("errOpenFolderDialog")) };
  if (picked.data?.canceled) return { ok: false, canceled: true };
  const folder = String(picked.data?.folderPath || "");
  if (!folder || !isSameOrInside(root, folder)) {
    return { ok: false, error: t("errAuthorizeMismatch", { driveRoot, root }) };
  }
  return { ok: true };
}

interface SourceStateEntry {
  isJunction: boolean;
  sourcePath: string;
  targetPath: string;
  name: string;
  sizeBytes: number;
}

interface SourceStates {
  ok: boolean;
  error?: string;
  /** 规范化路径 → 原目录状态；不在表中表示目录不存在或读取不到 */
  map: Map<string, SourceStateEntry>;
}

/** 通过客户端读取原目录状态（存在与否、是否已经是目录联接） */
async function readSourceStates(
  sourcePaths: string[],
  hostOverride?: DynamicBridge,
  options?: { skipSize?: boolean }
): Promise<SourceStates> {
  const params: Record<string, unknown> = {
    customPaths: sourcePaths,
    ...(options?.skipSize ? { skipSize: true } : {})
  };
  const res = await invokePluginService<DynamicBridge>(
    DLL_PLUGIN_NAME,
    "scanCandidates",
    params,
    hostOverride
  );
  if (!res.ok || res.data?.ok === false || res.data?.success === false) {
    return { ok: false, error: resolveErrorMessage(res.error ? res : res.data, t("errReadFailed")), map: new Map() };
  }
  const list = Array.isArray(res.data?.items) ? res.data.items : Array.isArray(res.data?.candidates) ? res.data.candidates : null;
  if (!list) return { ok: false, error: t("errInvalidHostFormat"), map: new Map() };
  const map = new Map<string, SourceStateEntry>();
  for (const entry of list) {
    if (entry && typeof entry.sourcePath === "string") {
      const cleanSource = trimTrailingSeparators(entry.sourcePath);
      map.set(normalizeWinPath(cleanSource), {
        isJunction: entry.isJunction === true,
        sourcePath: cleanSource,
        targetPath: typeof entry.targetPath === "string" ? trimTrailingSeparators(entry.targetPath) : "",
        name: typeof entry.name === "string" ? entry.name.trim() : "",
        sizeBytes: typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : 0
      });
    }
  }
  return { ok: true, map };
}

async function checkDestinationFree(dest: string, hostOverride?: DynamicBridge): Promise<string | null> {
  const [dir, file] = await Promise.all([
    callHostTransport<{ exists?: boolean }>("filesystem_directory_exists", { path: dest }, hostOverride),
    callHostTransport<{ exists?: boolean }>("filesystem_file_exists", { path: dest }, hostOverride)
  ]);
  for (const res of [dir, file]) {
    if (!res.ok || typeof res.data?.exists !== "boolean") {
      return t("errCheckDestFailed", { dest, error: resolveErrorMessage(res, t("errHostNoResult")) });
    }
  }
  if (dir.data?.exists) return t("errDestDirExists", { dest });
  if (file.data?.exists) return t("errDestFileExists", { dest });
  return null;
}

/**
 * 迁移失败后的回滚：目标位置是本次新建的（迁移前已确认不存在），
 * 且原目录仍在原处、不是联接时，才删除复制到目标位置的内容。
 */
async function rollbackAfterFailure(
  sourcePath: string,
  dest: string,
  hostOverride?: DynamicBridge
): Promise<{ status: "failed" | "needs_check"; detail: string }> {
  const destNow = await callHostTransport<{ exists?: boolean }>("filesystem_directory_exists", { path: dest }, hostOverride);
  if (!destNow.ok || typeof destNow.data?.exists !== "boolean") {
    return { status: "needs_check", detail: t("errDestStatusUnknown", { dest }) };
  }
  if (!destNow.data.exists) return { status: "failed", detail: t("detailNoLeftover") };

  const states = await readSourceStates([sourcePath], hostOverride, { skipSize: true });
  if (!states.ok) {
    return { status: "needs_check", detail: t("detailSourceCheckFailed", { error: states.error || "", dest }) };
  }
  const state = states.map.get(normalizeWinPath(sourcePath));
  if (!state) {
    return {
      status: "needs_check",
      detail: t("detailSourceMissing", { marker: BACKUP_MARKER, dest })
    };
  }
  if (state.isJunction) {
    return {
      status: "needs_check",
      detail: t("detailJunctionCreated", { dest, marker: BACKUP_MARKER })
    };
  }
  const del = await callHostTransport<{ success?: boolean }>("filesystem_delete_directory", { path: dest }, hostOverride);
  if (del.ok && del.data?.success === true) {
    return { status: "failed", detail: t("detailRolledBack", { dest }) };
  }
  return { status: "needs_check", detail: t("detailCleanupFailed", { error: resolveErrorMessage(del, t("errHostNoDeleteConfirm")), dest }) };
}

function summarizeMoveResults(results: MoveItemResult[], targetRoot: string, freedBytes: number): string {
  const moved = results.filter((r) => r.status === "moved");
  const problem = results.find((r) => r.status === "failed" || r.status === "needs_check");
  const skipped = results.filter((r) => r.status === "skipped");
  const notAttempted = results.filter((r) => r.status === "not_attempted");
  const parts: string[] = [];
  if (moved.length > 0) parts.push(t("summaryMoved", { count: moved.length, targetRoot, freed: formatBytes(freedBytes) }));
  if (problem) parts.push(t("summaryProblem", { name: problem.name, detail: problem.detail }));
  if (skipped.length > 0) parts.push(t("summarySkipped", { count: skipped.length, name: skipped[0].name, detail: skipped[0].detail }));
  if (notAttempted.length > 0) parts.push(t("summaryNotAttempted", { count: notAttempted.length }));
  return parts.join(t("summarySep")) || t("summaryNone");
}

/**
 * 逐个迁移已勾选的目录。调用前应先经用户确认并完成 authorizeMoveSources 与 authorizeMoveTarget 授权。
 * 遇到迁移失败立即停止，其余目录不再执行。
 */
export async function executeDirectoryMove(
  items: MovableFolderItem[],
  targetRoot: string,
  hostOverride?: DynamicBridge
): Promise<MoveBatchResult> {
  const invalid = validateMoveSelection(items, targetRoot);
  if (invalid) return { ok: false, movedCount: 0, freedBytes: 0, message: invalid, results: [] };
  const root = trimTrailingSeparators(targetRoot);

  const states = await readSourceStates(items.map((i) => i.sourcePath), hostOverride, { skipSize: true });
  if (!states.ok) {
    return {
      ok: false,
      movedCount: 0,
      freedBytes: 0,
      message: t("errSourceStateUnknown", { error: states.error || "" }),
      results: []
    };
  }

  const results: MoveItemResult[] = [];
  let freedBytes = 0;
  let stopped = false;
  for (const item of items) {
    const base = { name: item.name, sourcePath: item.sourcePath, destinationPath: destinationPathFor(item.sourcePath, root) };
    if (stopped) {
      results.push({ ...base, status: "not_attempted", detail: t("detailPrevFailed") });
      continue;
    }
    const state = states.map.get(normalizeWinPath(item.sourcePath));
    if (!state) {
      results.push({ ...base, status: "skipped", detail: t("detailSourceMissingSkip") });
      continue;
    }
    if (state.isJunction) {
      results.push({ ...base, status: "skipped", detail: t("detailAlreadyJunction") });
      continue;
    }
    const occupied = await checkDestinationFree(base.destinationPath, hostOverride);
    if (occupied) {
      results.push({ ...base, status: "skipped", detail: occupied });
      continue;
    }
    const res = await invokePluginService<DynamicBridge>(
      DLL_PLUGIN_NAME,
      "relocateWithJunction",
      { sourcePath: item.sourcePath, targetRoot: root },
      hostOverride
    );
    if (res.ok && res.data?.ok !== false && res.data?.success !== false) {
      freedBytes += item.sizeBytes;
      results.push({ ...base, status: "moved", detail: t("detailMovedTo", { dest: base.destinationPath }) });
      continue;
    }
    const hostError = resolveErrorMessage(res.error ? res : res.data, t("errHostMoveIncomplete"));
    const rollback = await rollbackAfterFailure(item.sourcePath, base.destinationPath, hostOverride);
    results.push({ ...base, status: rollback.status, detail: `${hostError}。${rollback.detail}` });
    stopped = true;
  }

  const movedItems = results
    .filter((r) => r.status === "moved")
    .map((r) => {
      const matched = items.find((i) => normalizeWinPath(i.sourcePath) === normalizeWinPath(r.sourcePath));
      return {
        sourcePath: r.sourcePath,
        targetPath: r.destinationPath,
        name: r.name,
        category: matched?.category ?? ("custom" as MoverCategory)
      };
    });
  await recordMigratedMappings(movedItems);

  const movedCount = movedItems.length;
  return {
    ok: movedCount > 0 && results.every((r) => r.status === "moved"),
    movedCount,
    freedBytes,
    message: summarizeMoveResults(results, root, freedBytes),
    results
  };
}

/**
 * 调用宿主 MoverPlugin.restore 原语，将已迁移的目录联接迁回原位。
 */
export async function restoreMigratedFolder(
  item: Pick<MigratedFolderItem, "name" | "sourcePath">,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; message: string }> {
  const sourcePath = trimTrailingSeparators(item?.sourcePath || "");
  if (!sourcePath) {
    return { ok: false, message: t("errRestorePathMissing") };
  }
  const res = await invokePluginService<DynamicBridge>(
    DLL_PLUGIN_NAME,
    "restore",
    { sourcePath },
    hostOverride
  );
  if (res.ok && res.data?.ok !== false && res.data?.success !== false) {
    await removeMigratedMapping(sourcePath);
    return {
      ok: true,
      message: t("restoreSuccessMessage", {
        name: item.name || sourcePath.split(/[\\/]/).pop() || sourcePath,
        sourcePath
      })
    };
  }
  return {
    ok: false,
    message: resolveErrorMessage(res.error ? res : res.data, t("errRestoreFailed"))
  };
}

export async function openMoverFolderLocation(folderPath: string, hostBridge?: DynamicBridge): Promise<boolean> {
  if (!folderPath) return false;
  return showRealItemInFolder(folderPath, hostBridge);
}

/** 规范化用户输入的 Windows 目录路径（统一反斜杠、去除末尾分隔符） */
function formatWinDirPath(value: string): string {
  const unified = trimTrailingSeparators(value).replace(/\//g, "\\");
  return unified.startsWith("\\\\")
    ? `\\\\${unified.slice(2).replace(/\\+/g, "\\")}`
    : unified.replace(/\\+/g, "\\");
}

function buildCustomFolderId(folderPath: string): string {
  const slug = normalizeWinPath(folderPath).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `mover_custom_${slug || "dir"}`;
}

/**
 * 校验并扫描单个自定义 C 盘目录：
 * ① 必须位于 C 盘子目录（拒绝 C:\ 根目录与非 C 盘）；
 * ② 拒绝 FORBIDDEN_TARGET_PATTERN 系统目录；
 * ③ 按 normalizeWinPath 去重；
 * ④ 调用 readSourceStates 拒绝已是 Junction 的目录；
 * ⑤ 调用 scanRealDirectoryTree 扫描体积返回 MovableFolderItem。
 */
export async function validateAndScanCustomFolder(
  folderPath: string,
  existingFolders: MovableFolderItem[],
  hostOverride?: DynamicBridge
): Promise<{ ok: true; item: MovableFolderItem } | { ok: false; error: string }> {
  const formatted = formatWinDirPath(folderPath);
  if (!/^c:\\[^\\]/i.test(formatted)) {
    return { ok: false, error: t("errCustomMustBeCSubdir") };
  }
  if (FORBIDDEN_TARGET_PATTERN.test(formatted)) {
    return { ok: false, error: t("forbiddenReason") };
  }
  const normalized = normalizeWinPath(formatted);
  if ((existingFolders || []).some((item) => normalizeWinPath(item.sourcePath) === normalized)) {
    return { ok: false, error: t("errCustomAlreadyAdded", { path: formatted }) };
  }

  const states = await readSourceStates([formatted], hostOverride, { skipSize: true });
  if (!states.ok) {
    return {
      ok: false,
      error: states.error ? t("errSourceStateUnknown", { error: states.error }) : t("errReadFailed")
    };
  }
  const sourceState = states.map.get(normalized);
  if (!sourceState) {
    return { ok: false, error: t("detailSourceMissingSkip") };
  }
  if (sourceState.isJunction === true) {
    return { ok: false, error: t("detailAlreadyJunction") };
  }

  const scan = await scanRealDirectoryTree(formatted, MOVER_SCAN_OPTIONS, hostOverride);
  if (scan.missing) {
    return { ok: false, error: t("detailSourceMissingSkip") };
  }
  if (scan.error) {
    return { ok: false, error: t("errScanFailed", { error: scan.error }) };
  }
  const isApproximate = Boolean(
    scan.truncated ||
      scan.approximate ||
      scan.subdirs?.some((sub) => sub.approximate === true)
  );
  const name = formatted.split("\\").pop() || formatted;
  return {
    ok: true,
    item: {
      id: buildCustomFolderId(formatted),
      name,
      sourcePath: formatted,
      category: "custom",
      categoryName: t("catCustomName"),
      sizeBytes: scan.totalBytes,
      fileCount: Math.max(scan.totalFiles, scan.files.length),
      ...(isApproximate ? { isApproximate: true } : {})
    }
  };
}

/**
 * 通过系统目录选择框添加自定义 C 盘待搬家目录，执行严格安全校验并扫描真实体积。
 */
export async function pickAndScanCustomFolder(
  existingFolders: MovableFolderItem[],
  hostOverride?: DynamicBridge
): Promise<{ ok: true; item: MovableFolderItem } | { ok: false; canceled?: boolean; error?: string }> {
  const picked = await callHostTransport<{ canceled?: boolean; folderPath?: string; path?: string }>(
    "window_show_select_folder_dialog",
    { title: t("addCustomFolderDialogTitle"), defaultPath: "C:\\" },
    hostOverride
  );
  if (!picked.ok) {
    return { ok: false, error: resolveErrorMessage(picked, t("errOpenFolderDialog")) };
  }
  if (picked.data?.canceled) {
    return { ok: false, canceled: true };
  }
  const rawPath = String(picked.data?.folderPath || picked.data?.path || "").trim();
  if (!rawPath) {
    return { ok: false, canceled: true };
  }
  return validateAndScanCustomFolder(rawPath, existingFolders, hostOverride);
}

/**
 * 重新扫描会话级保留的自定义目录，自动跳过已被迁移为联接或不再合法的目录。
 */
export async function rescanCustomFolders(
  customPaths: string[],
  existingFolders: MovableFolderItem[],
  hostOverride?: DynamicBridge
): Promise<MovableFolderItem[]> {
  const added: MovableFolderItem[] = [];
  const combined = [...(existingFolders || [])];
  for (const rawPath of customPaths) {
    const res = await validateAndScanCustomFolder(rawPath, combined, hostOverride);
    if (res.ok) {
      added.push(res.item);
      combined.push(res.item);
    }
  }
  return added;
}
