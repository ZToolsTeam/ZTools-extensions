/**
 * 解压与压缩业务逻辑层（Wave 3 薄原语域：archive.list / archive.extract / archive.create）
 *
 * - 支持浏览归档清单（ZIP，以及 7z-family 扩展启用时的 7z / RAR / TAR）与路径穿越拦截
 * - 支持整包或勾选条目解压、密码输入与自定义输出目录
 * - 全新压缩打包工作流：支持多文件/目录打包为 ZIP，以及 7z-family 启用时的 7z / 加密归档与压缩级别
 * - 支持按需准备 7zz 扩展引擎（tool_runtime_ensure）与取消长任务（tool_task_cancel）
 */

import {
  asRecord,
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapability,
  findCapability,
  formatByteCount,
  hasCapabilityExtension,
  nextMessageId,
  pickAnySourcesDialog,
  pickSaveArchiveDialog,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  trashRealItem,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'
import {
  friendlyFileError,
  pathKey,
  type FileImportRules,
  type FileImportTransport,
  type ImportedFile
} from './file-import.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import { ARCHIVE_CATEGORY } from './archive-categories.zh-data.js'

export {
  pickAnySourcesDialog,
  pickSaveArchiveDialog,
  queryRuntimeCapabilities,
  findCapability,
  hasCapabilityExtension,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export type ArchiveCreateFormat = 'zip' | '7z' | 'tar'
export type ArchiveCompressionLevel = 0 | 1 | 5 | 9

export function formatBytes(bytes: number | null | undefined): string {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? formatByteCount(bytes) : t('sizeUnknown')
}

export interface ArchiveCandidateItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  sizeBytes: number | null
  mtime: number | null
}

export interface ArchiveEntryItem {
  id: string
  entryName: string
  name: string
  category: string
  uncompressedSize: number
  compressedSize: number
  compressionRatio: number
  isDirectory: boolean
  isEncrypted: boolean
  hasPathTraversalRisk: boolean
  mtimeMs: number | null
}

export interface ArchiveInspectionResult {
  ok: boolean
  archivePath: string
  archiveName: string
  format: string
  totalEntries: number
  fileCount: number
  totalUncompressedBytes: number
  totalCompressedBytes: number
  encryptedCount: number
  isEncrypted: boolean
  traversalRiskCount: number
  entries: ArchiveEntryItem[]
  error?: string
}

export interface ArchiveExtractResult {
  ok: boolean
  taskId: string
  targetDir: string
  extractedCount: number
  totalBytes: number
  blockedEntries: string[]
  error?: string
}

export interface ArchiveCreateResult {
  ok: boolean
  taskId: string
  outputPath: string
  outputBytes: number
  entryCount: number
  format: string
  error?: string
}

export const FORBIDDEN_TARGET_PATTERN = new RegExp('\\\\Windows\\\\System32|\\.\\.\\\\|\\.\\./', 'i')

let activeArchiveTaskId = ''

export function getActiveArchiveTaskId(): string {
  return activeArchiveTaskId
}

export function resetArchiveRuntimeState(): void {
  activeArchiveTaskId = ''
}

export function getForbiddenReason(): string {
  return t('forbiddenReason')
}

/** 探测宿主是否启用了 7z-family 可选扩展（支持 7z / RAR / 加密归档） */
export function has7zFamilyExtension(snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined): boolean {
  return (
    hasCapabilityExtension(snapshot, 'archive.create', '7z-family') ||
    hasCapabilityExtension(snapshot, 'archive.extract', '7z-family') ||
    hasCapabilityExtension(snapshot, 'archive.list', '7z-family')
  )
}

/** 按能力探测动态返回支持的浏览/解压扩展名 */
export function getSupportedArchiveExtensions(snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined): string[] {
  return has7zFamilyExtension(snapshot) ? ['.zip', '.7z', '.rar', '.tar'] : ['.zip']
}

/** 按能力探测动态返回压缩打包支持的格式（无 7z-family 时自动降级隐藏 7z） */
export function getAvailableCreateFormats(
  snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined
): Array<{ value: ArchiveCreateFormat; label: string }> {
  if (has7zFamilyExtension(snapshot)) {
    return [
      { value: 'zip', label: 'ZIP' },
      { value: '7z', label: '7Z' },
      { value: 'tar', label: 'TAR' }
    ]
  }
  return [{ value: 'zip', label: 'ZIP' }]
}

export function getCompressionLevelOptions(): Array<{ value: string; label: string }> {
  return [
    { value: '0', label: t('levelStore') },
    { value: '1', label: t('levelFast') },
    { value: '5', label: t('levelNormal') },
    { value: '9', label: t('levelMax') }
  ]
}

export function getArchiveCategoryGroups(): Array<{ id: string; name: string }> {
  return [
    { id: 'ALL', name: t('catAll') },
    { id: ARCHIVE_CATEGORY.DOCS, name: t('catDocs') },
    { id: ARCHIVE_CATEGORY.MEDIA, name: t('catMedia') },
    { id: ARCHIVE_CATEGORY.CODE, name: t('catCode') },
    { id: ARCHIVE_CATEGORY.EXEC, name: t('catExec') },
    { id: ARCHIVE_CATEGORY.OTHER, name: t('catOther') }
  ]
}

export function getCategoryLabel(category: string): string {
  switch (category) {
    case ARCHIVE_CATEGORY.FOLDER:
      return t('catLabelFolder')
    case ARCHIVE_CATEGORY.DOCS:
      return t('catLabelDocs')
    case ARCHIVE_CATEGORY.MEDIA:
      return t('catLabelMedia')
    case ARCHIVE_CATEGORY.CODE:
      return t('catLabelCode')
    case ARCHIVE_CATEGORY.EXEC:
      return t('catLabelExec')
    case ARCHIVE_CATEGORY.OTHER:
      return t('catLabelOther')
    default:
      return category
  }
}

/** 校验包内相对路径是否存在 Zip Slip（`..` 或绝对路径）越界风险 */
export function isUnsafeEntryPath(entryName: string): boolean {
  const norm = String(entryName || '').replace(/\\/g, '/')
  if (!norm || norm.includes('\0')) return true
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return true
  return norm.split('/').some((seg) => seg === '..')
}

export function classifyEntryCategory(fileName: string, isDirectory = false): string {
  if (isDirectory) return ARCHIVE_CATEGORY.FOLDER
  const dot = fileName.lastIndexOf('.')
  const ext = dot >= 0 ? fileName.slice(dot).toLowerCase() : ''
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.csv'].includes(ext)) {
    return ARCHIVE_CATEGORY.DOCS
  }
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg', '.mp4', '.mov', '.mp3', '.wav'].includes(ext)) {
    return ARCHIVE_CATEGORY.MEDIA
  }
  if (['.ts', '.tsx', '.js', '.mjs', '.json', '.py', '.rs', '.go', '.java', '.c', '.cpp', '.html', '.css', '.sql', '.xml', '.yaml', '.yml'].includes(ext)) {
    return ARCHIVE_CATEGORY.CODE
  }
  if (['.exe', '.msi', '.dll', '.bat', '.cmd', '.ps1', '.sh'].includes(ext)) {
    return ARCHIVE_CATEGORY.EXEC
  }
  return ARCHIVE_CATEGORY.OTHER
}

export function createArchiveImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

export function buildArchiveImportRules(snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined): FileImportRules {
  return {
    extensions: getSupportedArchiveExtensions(snapshot),
    forbiddenPath: FORBIDDEN_TARGET_PATTERN
  }
}

export function toArchiveCandidateItem(file: ImportedFile): ArchiveCandidateItem {
  return {
    id: `arc:${pathKey(file.path)}`,
    name: file.name,
    path: file.path,
    parentDir: file.parentDir,
    extension: file.extension || '.zip',
    sizeBytes: file.sizeBytes,
    mtime: file.lastModifiedMs
  }
}

export function parentDirOf(p: string): string {
  const clean = String(p || '').replace(/[\\/]+$/, '')
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'))
  return idx > 0 ? clean.slice(0, idx) : clean
}

export function buildDefaultExtractDir(archivePath: string): string {
  const sep = archivePath.includes('\\') ? '\\' : '/'
  const parent = parentDirOf(archivePath)
  const fileName = archivePath.split(/[\\/]/).pop() || 'archive'
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  return `${parent}${sep}${stem}_extracted`
}

export function archiveStemName(archivePath: string): string {
  const fileName = String(archivePath || '').split(/[\\/]/).pop() || ''
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

export function resolveExtractOutputDir(
  selectedDir: string,
  archivePath: string,
  createSubdir: boolean
): string {
  const cleanDir = String(selectedDir || '').replace(/[\\/]+$/, '')
  if (!cleanDir) return ''
  if (!createSubdir) return cleanDir
  const stem = archiveStemName(archivePath)
  if (!stem) return cleanDir
  const currentLeaf = cleanDir.split(/[\\/]/).pop() || ''
  if (currentLeaf.toLowerCase() === stem.toLowerCase()) return cleanDir
  const sep = cleanDir.includes('\\') ? '\\' : '/'
  return `${cleanDir}${sep}${stem}`
}

export function buildDefaultPackOutputPath(firstSourcePath: string, format: ArchiveCreateFormat, now: Date = new Date()): string {
  const sep = firstSourcePath.includes('\\') ? '\\' : '/'
  const parent = parentDirOf(firstSourcePath)
  const baseName = firstSourcePath.split(/[\\/]/).pop() || 'archive'
  const dot = baseName.lastIndexOf('.')
  const stem = dot > 0 ? baseName.slice(0, dot) : baseName
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  return `${parent}${sep}${stem}_${stamp}.${format}`
}

/** 按需下载并准备 7zz 归档扩展引擎 */
export async function ensureArchiveExtensionEngine(
  hostOverride?: unknown
): Promise<{ ok: boolean; provisioned: string[]; error?: string }> {
  const primitives = ['archive.list', 'archive.extract', 'archive.create'] as const
  const provisioned: string[] = []
  for (const primitiveId of primitives) {
    const res = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!res.ok) {
      return { ok: false, provisioned, error: resolveErrorMessage(res, t('errEnsureFailed')) }
    }
    if (res.data?.status === 'unsupported') {
      return { ok: false, provisioned, error: t('errUnsupportedEngine') }
    }
    if (res.data?.provisioned) provisioned.push(primitiveId)
  }
  return { ok: true, provisioned }
}

/** 取消正在运行的解压或打包任务 */
export async function cancelActiveArchiveTask(
  explicitTaskId?: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; taskId: string; cancelled: boolean; error?: string }> {
  const targetTaskId = String(explicitTaskId || activeArchiveTaskId || '').trim()
  if (!targetTaskId) {
    return { ok: false, taskId: '', cancelled: false, error: t('errNoTaskToCancel') }
  }
  const res = await cancelRuntimeTask(targetTaskId, hostOverride)
  if (!res.ok) {
    return { ok: false, taskId: targetTaskId, cancelled: false, error: resolveErrorMessage(res, t('toastCancelFail')) }
  }
  if (targetTaskId === activeArchiveTaskId) activeArchiveTaskId = ''
  return { ok: true, taskId: targetTaskId, cancelled: Boolean(res.data?.cancelled ?? true) }
}

/** 浏览归档内容清单（tool_archive_list） */
export async function inspectArchiveEntries(
  archivePath: string,
  options: { password?: string } = {},
  hostOverride?: unknown
): Promise<ArchiveInspectionResult> {
  const cleanPath = String(archivePath || '').trim()
  const archiveName = cleanPath.split(/[\\/]/).pop() || cleanPath
  if (!cleanPath || FORBIDDEN_TARGET_PATTERN.test(cleanPath)) {
    return {
      ok: false,
      archivePath: cleanPath,
      archiveName,
      format: 'unknown',
      totalEntries: 0,
      fileCount: 0,
      totalUncompressedBytes: 0,
      totalCompressedBytes: 0,
      encryptedCount: 0,
      isEncrypted: false,
      traversalRiskCount: 0,
      entries: [],
      error: cleanPath ? t('forbiddenReason') : t('errArchivePathEmpty')
    }
  }

  const params: Record<string, unknown> = {
    archive: { path: cleanPath },
    ...(options.password ? { password: options.password } : {})
  }
  const res = await callHostTransport<unknown>('tool_archive_list', params, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      archivePath: cleanPath,
      archiveName,
      format: 'unknown',
      totalEntries: 0,
      fileCount: 0,
      totalUncompressedBytes: 0,
      totalCompressedBytes: 0,
      encryptedCount: 0,
      isEncrypted: false,
      traversalRiskCount: 0,
      entries: [],
      error: friendlyFileError(resolveErrorMessage(res, t('errInspectFailed')))
    }
  }

  const raw = asRecord(res.data)
  const rawEntries = Array.isArray(raw?.entries) ? raw.entries.map(asRecord).filter((e): e is Record<string, unknown> => Boolean(e)) : []
  const entries: ArchiveEntryItem[] = rawEntries
    .filter((e) => !Boolean(e.isDirectory))
    .map((e, idx) => {
      const entryName = String(e.path ?? e.entryName ?? '')
      const baseName = entryName.split(/[\\/]/).pop() || entryName
      const uncomp = Number(e.sizeBytes ?? e.uncompressedSize ?? 0)
      const comp = Number(e.compressedBytes ?? e.compressedSize ?? 0)
      const safeUncomp = Number.isFinite(uncomp) && uncomp >= 0 ? uncomp : 0
      const safeComp = Number.isFinite(comp) && comp >= 0 ? comp : 0
      const ratio = safeUncomp > 0 ? Math.max(0, Math.round((1 - safeComp / safeUncomp) * 100)) : 0
      const mtimeVal = Number(e.mtimeMs)
      return {
        id: `entry-${idx}-${entryName}`,
        entryName,
        name: baseName,
        category: classifyEntryCategory(baseName, false),
        uncompressedSize: safeUncomp,
        compressedSize: safeComp,
        compressionRatio: ratio,
        isDirectory: false,
        isEncrypted: Boolean(e.encrypted ?? e.isEncrypted),
        hasPathTraversalRisk: isUnsafeEntryPath(entryName),
        mtimeMs: Number.isFinite(mtimeVal) && mtimeVal > 0 ? mtimeVal : null
      }
    })

  const traversalRiskCount = entries.filter((e) => e.hasPathTraversalRisk).length
  const encryptedCount = entries.filter((e) => e.isEncrypted).length
  const totalUncompressedBytes = Number(raw?.totalUncompressedBytes ?? entries.reduce((acc, e) => acc + e.uncompressedSize, 0))
  const totalCompressedBytes = entries.reduce((acc, e) => acc + e.compressedSize, 0)

  return {
    ok: true,
    archivePath: cleanPath,
    archiveName,
    format: typeof raw?.format === 'string' ? raw.format : 'zip',
    totalEntries: Number(raw?.totalEntries ?? entries.length),
    fileCount: entries.length,
    totalUncompressedBytes: Number.isFinite(totalUncompressedBytes) && totalUncompressedBytes >= 0 ? totalUncompressedBytes : 0,
    totalCompressedBytes,
    encryptedCount,
    isEncrypted: Boolean(raw?.encrypted) || encryptedCount > 0,
    traversalRiskCount,
    entries
  }
}

/** 解压归档（整包或勾选条目，tool_archive_extract） */
export async function extractArchiveEntries(
  archivePath: string,
  options: {
    outputDir?: string
    entries?: string[]
    password?: string
    overwrite?: boolean
  } = {},
  hostOverride?: unknown
): Promise<ArchiveExtractResult> {
  const cleanArchive = String(archivePath || '').trim()
  if (!cleanArchive || FORBIDDEN_TARGET_PATTERN.test(cleanArchive)) {
    return {
      ok: false,
      taskId: '',
      targetDir: '',
      extractedCount: 0,
      totalBytes: 0,
      blockedEntries: [],
      error: cleanArchive ? t('forbiddenReason') : t('errArchivePathEmpty')
    }
  }
  const outputDir = options.outputDir?.trim() || buildDefaultExtractDir(cleanArchive)
  if (FORBIDDEN_TARGET_PATTERN.test(outputDir)) {
    return {
      ok: false,
      taskId: '',
      targetDir: outputDir,
      extractedCount: 0,
      totalBytes: 0,
      blockedEntries: [],
      error: t('forbiddenReason')
    }
  }
  if (Array.isArray(options.entries)) {
    const blocked = options.entries.filter((n) => isUnsafeEntryPath(n))
    if (blocked.length > 0) {
      return {
        ok: false,
        taskId: '',
        targetDir: outputDir,
        extractedCount: 0,
        totalBytes: 0,
        blockedEntries: blocked,
        error: `ZIP_SLIP_BLOCKED: ${t('forbiddenReason')}`
      }
    }
  }

  const taskId = nextMessageId('arc_extract')
  const params: Record<string, unknown> = {
    taskId,
    archive: { path: cleanArchive },
    outputDir: { path: outputDir },
    overwrite: Boolean(options.overwrite)
  }
  if (options.password) params.password = options.password
  if (options.entries && options.entries.length > 0) params.entries = options.entries

  activeArchiveTaskId = taskId
  try {
    const res = await callHostTransport<unknown>('tool_archive_extract', params, hostOverride)
    if (!res.ok) {
      const details = asRecord(res.errorDetails)
      const isAlreadyExists =
        details?.reason === 'FILE_ALREADY_EXISTS' ||
        res.errorCode === 'FILE_ALREADY_EXISTS' ||
        /already exists/i.test(String(res.error || ''))
      return {
        ok: false,
        taskId,
        targetDir: outputDir,
        extractedCount: 0,
        totalBytes: 0,
        blockedEntries: [],
        error: isAlreadyExists
          ? t('errExtractAlreadyExists')
          : friendlyFileError(resolveErrorMessage(res, t('errExtractFailed')))
      }
    }
    const data = asRecord(res.data)
    const extractedCount = Number(data?.extractedCount ?? 0)
    const totalBytes = Number(data?.totalBytes ?? 0)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      targetDir: typeof data?.outputDir === 'string' && data.outputDir ? data.outputDir : outputDir,
      extractedCount: Number.isFinite(extractedCount) && extractedCount >= 0 ? extractedCount : 0,
      totalBytes: Number.isFinite(totalBytes) && totalBytes >= 0 ? totalBytes : 0,
      blockedEntries: []
    }
  } finally {
    if (activeArchiveTaskId === taskId) activeArchiveTaskId = ''
  }
}

/** 压缩打包文件/目录为归档（tool_archive_create） */
export async function createArchivePackage(
  sourcePaths: readonly string[],
  options: {
    outputPath?: string
    format?: ArchiveCreateFormat
    compressionLevel?: number
    password?: string
    overwrite?: boolean
    capabilities?: ToolRuntimeCapabilitiesSnapshot | null
  } = {},
  hostOverride?: unknown
): Promise<ArchiveCreateResult> {
  const validSources = sourcePaths
    .map((p) => String(p || '').trim())
    .filter((p) => p.length > 0 && !FORBIDDEN_TARGET_PATTERN.test(p))
  if (validSources.length === 0) {
    return { ok: false, taskId: '', outputPath: '', outputBytes: 0, entryCount: 0, format: 'zip', error: t('errNoPackSources') }
  }

  const format: ArchiveCreateFormat = options.format === '7z' || options.format === 'tar' ? options.format : 'zip'
  const has7z = options.capabilities ? has7zFamilyExtension(options.capabilities) : true
  if (format === '7z' && !has7z) {
    return { ok: false, taskId: '', outputPath: '', outputBytes: 0, entryCount: 0, format, error: t('err7zNotSupported') }
  }
  const password = String(options.password || '').trim()
  if (password && !has7z) {
    return { ok: false, taskId: '', outputPath: '', outputBytes: 0, entryCount: 0, format, error: t('errPasswordNeeds7z') }
  }

  const outputPath = options.outputPath?.trim() || buildDefaultPackOutputPath(validSources[0]!, format)
  if (FORBIDDEN_TARGET_PATTERN.test(outputPath)) {
    return { ok: false, taskId: '', outputPath, outputBytes: 0, entryCount: 0, format, error: t('forbiddenReason') }
  }

  const levelRaw = options.compressionLevel
  const compressionLevel =
    typeof levelRaw === 'number' && Number.isInteger(levelRaw) && levelRaw >= 0 && levelRaw <= 9 ? levelRaw : 5

  const taskId = nextMessageId('arc_create')
  const params: Record<string, unknown> = {
    taskId,
    inputs: validSources.map((p) => ({ path: p })),
    output: { path: outputPath },
    format,
    compressionLevel,
    overwrite: Boolean(options.overwrite)
  }
  if (password) params.password = password

  activeArchiveTaskId = taskId
  try {
    const res = await callHostTransport<unknown>('tool_archive_create', params, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        taskId,
        outputPath,
        outputBytes: 0,
        entryCount: 0,
        format,
        error: friendlyFileError(resolveErrorMessage(res, t('errCreateFailed')))
      }
    }
    const data = asRecord(res.data)
    const outputBytes = Number(data?.outputBytes ?? 0)
    const entryCount = Number(data?.entryCount ?? 0)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      outputPath,
      outputBytes: Number.isFinite(outputBytes) && outputBytes >= 0 ? outputBytes : 0,
      entryCount: Number.isFinite(entryCount) && entryCount >= 0 ? entryCount : 0,
      format: typeof data?.format === 'string' && data.format ? data.format : format
    }
  } finally {
    if (activeArchiveTaskId === taskId) activeArchiveTaskId = ''
  }
}

export async function openArchiveLocation(targetPath: string, hostOverride?: unknown): Promise<boolean> {
  return showRealItemInFolder(targetPath, hostOverride)
}

export async function trashArchiveFile(archivePath: string, hostOverride?: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!archivePath || FORBIDDEN_TARGET_PATTERN.test(archivePath)) {
    return { ok: false, error: t('forbiddenReason') }
  }
  return trashRealItem(archivePath, hostOverride)
}
