/**
 * 多线程分块下载业务逻辑（基于宿主 download.transfer 薄原语）
 *
 * - 支持 Windows 与 macOS 双端，纯宿主薄原语直连，无第三方本地常驻守护进程依赖
 * - 严格只接受 HTTP / HTTPS 链接；对 magnet: 与 ftp: 链接如实拒绝并给出清晰说明
 * - 活跃任务队列与断点续传状态以 tool_download_transfer_status 为唯一真相源
 * - 下载历史记录与上次输出目录持久化至 LocalStorage
 */

import { LocalStorage } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'
import {
  callHostTransport,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  getRealSystemPath,
  hasCapabilityExtension,
  isRealElectronHost,
  openRealPath,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  readRealClipboardText,
  showRealItemInFolder,
  writeRealClipboardText,
  type ToolCapabilityStatus
} from './tool-runtime.js'

export { formatBytes, isRealElectronHost }

export const DOWNLOAD_TRANSFER_PRIMITIVE_ID = 'download.transfer' as const
export const HISTORY_STORAGE_KEY = 'multi_download_history_v1'
export const OUTPUT_DIR_STORAGE_KEY = 'multi_download_output_dir_v1'
export const MAX_HISTORY_ITEMS = 100
export const STATUS_POLL_INTERVAL_MS = 1000

export const FORBIDDEN_TARGET_PATTERN =
  /(^|[\\/])(Windows|System32|SysWOW64|Program Files|Program Files \(x86\)|Boot|Recovery)($|[\\/])|(^|[\\/])\.\.($|[\\/])/i

export type DownloadTransferState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface DownloadTransferRecord {
  taskId: string
  url: string
  fileName: string
  state: DownloadTransferState
  downloadedBytes: number
  totalBytes?: number
  speedBytesPerSec: number
  connections: number
  errorCode?: string
  errorMessage?: string
  createdAt: number
  updatedAt: number
}

export interface TransferCapabilityState {
  status: ToolCapabilityStatus
  resumablePersist: boolean
  platform: 'windows' | 'macos' | 'other'
  error?: string
}

export interface DownloadHistoryEntry {
  taskId: string
  url: string
  fileName: string
  outputDir: string
  outputPath: string
  totalBytes?: number
  state: DownloadTransferState
  updatedAt: number
}

export interface ActionOutcome<T = unknown> {
  ok: boolean
  message: string
  data?: T
  error?: string
  errorCode?: string
}

export type ConnectionPresetValue = '16' | '8' | '4' | '1'

export interface UrlInspectionResult {
  rawUrl: string
  kind: 'empty' | 'http' | 'magnet' | 'ftp' | 'invalid'
  protocolLabel: string
  suggestedFileName: string
  unsupportedReason?: string
}

export interface AddTransferInput {
  taskId?: string
  url: string
  outputDir: string
  fileName?: string
  maxConnections?: number
  maxRateBytesPerSec?: number
  overwrite?: boolean
  expectedSha256?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function joinOutputPath(outputDir: string, fileName: string): string {
  const dir = outputDir.trim().replace(/[\\/]+$/, '')
  if (!dir) return fileName
  const sep = /^[A-Za-z]:/.test(dir) || dir.includes('\\') ? '\\' : '/'
  return `${dir}${sep}${fileName}`
}

/** 识别输入文本中的下载链接与协议类型，并明确区分受支持协议与暂不支持的 magnet:/ftp: 协议 */
export function inspectDownloadUrl(rawText: string): UrlInspectionResult {
  const text = String(rawText || '').trim()
  if (!text) {
    return {
      rawUrl: '',
      kind: 'empty',
      protocolLabel: t('protocolNone'),
      suggestedFileName: ''
    }
  }

  const magnetMatch = text.match(/magnet:\?[^\s"'<>]+/i)
  if (magnetMatch) {
    return {
      rawUrl: magnetMatch[0],
      kind: 'magnet',
      protocolLabel: t('protocolMagnet'),
      suggestedFileName: '',
      unsupportedReason: t('errUnsupportedProtocolMagnet')
    }
  }

  const ftpMatch = text.match(/ftp:\/\/[^\s"'<>]+/i)
  if (ftpMatch) {
    return {
      rawUrl: ftpMatch[0],
      kind: 'ftp',
      protocolLabel: t('protocolFtp'),
      suggestedFileName: '',
      unsupportedReason: t('errUnsupportedProtocolFtp')
    }
  }

  const httpMatch = text.match(/https?:\/\/[^\s"'<>]+/i)
  if (httpMatch) {
    const url = httpMatch[0]
    let validHttp = false
    let pathname = ''
    try {
      const parsed = new URL(url)
      validHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
      pathname = parsed.pathname
    } catch {
      validHttp = false
    }
    if (validHttp) {
      const lastSeg = pathname.substring(pathname.lastIndexOf('/') + 1)
      const fileName = safeDecode(lastSeg)
        .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_')
        .trim()
        .slice(0, 120)
      return {
        rawUrl: url,
        kind: 'http',
        protocolLabel: t('protocolHttp'),
        suggestedFileName: fileName
      }
    }
  }

  return {
    rawUrl: text,
    kind: 'invalid',
    protocolLabel: t('protocolInvalid'),
    suggestedFileName: ''
  }
}

function normalizeTransferState(raw: unknown): DownloadTransferState {
  switch (raw) {
    case 'queued':
    case 'running':
    case 'paused':
    case 'completed':
    case 'cancelled':
    case 'failed':
      return raw
    default:
      return 'failed'
  }
}

export function normalizeTransferRecord(raw: unknown): DownloadTransferRecord | null {
  const rec = asRecord(raw)
  if (!rec || typeof rec.taskId !== 'string' || !rec.taskId.trim()) return null
  const downloadedBytes = Number(rec.downloadedBytes)
  const totalBytes = rec.totalBytes !== undefined && rec.totalBytes !== null ? Number(rec.totalBytes) : undefined
  const speedBytesPerSec = Number(rec.speedBytesPerSec)
  const connections = Number(rec.connections)
  const createdAt = Number(rec.createdAt)
  const updatedAt = Number(rec.updatedAt)

  return {
    taskId: rec.taskId.trim(),
    url: typeof rec.url === 'string' ? rec.url : '',
    fileName: typeof rec.fileName === 'string' && rec.fileName.trim() ? rec.fileName.trim() : rec.taskId.trim(),
    state: normalizeTransferState(rec.state),
    downloadedBytes: Number.isFinite(downloadedBytes) && downloadedBytes >= 0 ? downloadedBytes : 0,
    ...(totalBytes !== undefined && Number.isFinite(totalBytes) && totalBytes >= 0 ? { totalBytes } : {}),
    speedBytesPerSec: Number.isFinite(speedBytesPerSec) && speedBytesPerSec >= 0 ? speedBytesPerSec : 0,
    connections: Number.isFinite(connections) && connections >= 1 ? Math.round(connections) : 1,
    ...(typeof rec.errorCode === 'string' && rec.errorCode.trim() ? { errorCode: rec.errorCode.trim() } : {}),
    ...(typeof rec.errorMessage === 'string' && rec.errorMessage.trim()
      ? { errorMessage: rec.errorMessage.trim() }
      : {}),
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now(),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : Date.now()
  }
}

export function isActiveTransferState(state: DownloadTransferState): boolean {
  return state === 'queued' || state === 'running'
}

/** 探测宿主 download.transfer 能力与 optionalExtensions */
export async function probeDownloadTransferCapability(
  hostBridge?: unknown
): Promise<TransferCapabilityState> {
  if (!isRealElectronHost(hostBridge)) {
    return {
      status: 'unsupported',
      resumablePersist: false,
      platform: 'other',
      error: t('errHostRequired')
    }
  }
  const res = await queryRuntimeCapabilities(hostBridge)
  if (!res.ok || !res.data) {
    return {
      status: 'unsupported',
      resumablePersist: false,
      platform: 'other',
      error: t('errCapabilityCheckFailed', { error: resolveErrorMessage(res, t('errHostRequired')) })
    }
  }
  const cap = findCapability(res.data, DOWNLOAD_TRANSFER_PRIMITIVE_ID)
  if (!cap) {
    return {
      status: 'unsupported',
      resumablePersist: false,
      platform: res.data.platform,
      error: t('errCapabilityUnsupported')
    }
  }
  return {
    status: cap.status,
    resumablePersist: hasCapabilityExtension(res.data, DOWNLOAD_TRANSFER_PRIMITIVE_ID, 'resumable-persist'),
    platform: res.data.platform
  }
}

/** 按需准备 download.transfer 引擎 */
export async function ensureDownloadTransferEngine(
  hostBridge?: unknown
): Promise<ActionOutcome<{ status: ToolCapabilityStatus; provisioned: boolean }>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const res = await ensureRuntimeCapability(DOWNLOAD_TRANSFER_PRIMITIVE_ID, hostBridge)
  if (!res.ok || !res.data) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return {
      ok: false,
      errorCode: res.errorCode || 'PROVISION_FAILED',
      error: errText,
      message: t('errProvisionFailed', { error: errText })
    }
  }
  return {
    ok: res.data.status === 'ready',
    data: { status: res.data.status, provisioned: res.data.provisioned },
    message:
      res.data.status === 'ready'
        ? t('msgProvisionSuccess')
        : t('errProvisionFailed', { error: res.data.status })
  }
}

/** 读取默认系统下载目录与剪贴板链接 */
export async function fetchInitialDownloadContext(hostBridge?: unknown): Promise<{
  defaultDownloadDir: string
  clipboardUrl: string
}> {
  if (!isRealElectronHost(hostBridge)) {
    return { defaultDownloadDir: '', clipboardUrl: '' }
  }
  const [defaultDownloadDir, clipText] = await Promise.all([
    getRealSystemPath('downloads', hostBridge),
    readRealClipboardText(hostBridge)
  ])
  const inspected = inspectDownloadUrl(clipText)
  return {
    defaultDownloadDir,
    clipboardUrl: inspected.kind === 'http' || inspected.kind === 'magnet' || inspected.kind === 'ftp' ? inspected.rawUrl : ''
  }
}

/** 通过 window_show_open_dialog 选择下载输出目录 */
export async function selectDownloadOutputDir(
  defaultPath?: string,
  hostBridge?: unknown
): Promise<ActionOutcome<{ directoryPath: string }>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const picked = await pickOutputDirectoryDialog(
    { title: t('pickDirTitle'), ...(defaultPath ? { defaultPath } : {}) },
    hostBridge
  )
  if (picked.canceled) {
    return { ok: false, errorCode: 'CANCELED', error: 'CANCELED', message: t('errPickDirCanceled') }
  }
  if (picked.error || !picked.directoryPath) {
    const reason = resolveErrorMessage(picked, t('errMissingOutputDir'))
    return {
      ok: false,
      errorCode: picked.errorCode || 'PICK_DIR_FAILED',
      error: reason,
      message: t('errPickDirFailed', { error: reason })
    }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(picked.directoryPath)) {
    const reason = t('forbiddenReason')
    return { ok: false, errorCode: 'FORBIDDEN_TARGET', error: reason, message: reason }
  }
  return {
    ok: true,
    data: { directoryPath: picked.directoryPath },
    message: t('msgDirUpdated', { dir: picked.directoryPath })
  }
}

/** 提交多线程 HTTP/HTTPS 下载任务（tool_download_transfer_add） */
export async function addDownloadTransfer(
  input: AddTransferInput,
  hostBridge?: unknown
): Promise<ActionOutcome<DownloadTransferRecord>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }

  const inspected = inspectDownloadUrl(input.url)
  if (inspected.kind === 'magnet' || inspected.kind === 'ftp') {
    const reason = inspected.unsupportedReason || t('errInvalidUrl')
    return { ok: false, errorCode: 'UNSUPPORTED_PROTOCOL', error: reason, message: reason }
  }
  if (inspected.kind !== 'http' || !inspected.rawUrl) {
    return { ok: false, errorCode: 'INVALID_URL', error: t('errInvalidUrl'), message: t('errInvalidUrl') }
  }

  const outputDir = String(input.outputDir || '').trim()
  if (!outputDir) {
    return { ok: false, errorCode: 'MISSING_OUTPUT_DIR', error: t('errMissingOutputDir'), message: t('errMissingOutputDir') }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(outputDir)) {
    return { ok: false, errorCode: 'FORBIDDEN_TARGET', error: t('forbiddenReason'), message: t('forbiddenReason') }
  }

  const maxConnections = input.maxConnections ?? 8
  if (!Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 16) {
    return {
      ok: false,
      errorCode: 'INVALID_CONNECTIONS',
      error: t('errConnectionsRange'),
      message: t('errConnectionsRange')
    }
  }

  const sha256 = typeof input.expectedSha256 === 'string' ? input.expectedSha256.trim().toLowerCase() : ''
  if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) {
    return {
      ok: false,
      errorCode: 'INVALID_SHA256',
      error: t('errInvalidSha256'),
      message: t('errInvalidSha256')
    }
  }

  const payload: Record<string, unknown> = {
    ...(input.taskId ? { taskId: input.taskId } : {}),
    url: inspected.rawUrl,
    outputDir: { path: outputDir },
    ...(input.fileName?.trim() ? { fileName: input.fileName.trim() } : {}),
    maxConnections,
    ...(typeof input.maxRateBytesPerSec === 'number' && input.maxRateBytesPerSec > 0
      ? { maxRateBytesPerSec: Math.round(input.maxRateBytesPerSec) }
      : {}),
    ...(input.overwrite === true ? { overwrite: true } : {}),
    ...(sha256 ? { expectedSha256: sha256 } : {})
  }

  const res = await callHostTransport<unknown>('tool_download_transfer_add', payload, hostBridge)
  if (!res.ok) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return {
      ok: false,
      errorCode: res.errorCode || 'ADD_TRANSFER_FAILED',
      error: errText,
      message: t('errAddTransferFailed', { error: errText })
    }
  }

  const record = normalizeTransferRecord(res.data)
  if (!record) {
    return {
      ok: false,
      errorCode: 'INVALID_TRANSFER_RECORD',
      error: 'INVALID_TRANSFER_RECORD',
      message: t('errAddTransferFailed', { error: 'INVALID_TRANSFER_RECORD' })
    }
  }

  return {
    ok: true,
    data: record,
    message: t('msgTransferAdded', { name: record.fileName, connections: record.connections })
  }
}

/** 暂停下载任务（tool_download_transfer_pause） */
export async function pauseDownloadTransfer(
  taskId: string,
  hostBridge?: unknown
): Promise<ActionOutcome<DownloadTransferRecord>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const id = String(taskId || '').trim()
  if (!id) return { ok: false, errorCode: 'INVALID_TASK_ID', error: t('errTaskIdRequired'), message: t('errTaskIdRequired') }
  const res = await callHostTransport<unknown>('tool_download_transfer_pause', { taskId: id }, hostBridge)
  if (!res.ok) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return { ok: false, errorCode: res.errorCode, error: errText, message: t('errPauseFailed', { error: errText }) }
  }
  const record = normalizeTransferRecord(res.data)
  return {
    ok: true,
    data: record ?? undefined,
    message: t('msgTransferPaused', { name: record?.fileName || id })
  }
}

/** 恢复已暂停的下载任务（tool_download_transfer_resume） */
export async function resumeDownloadTransfer(
  taskId: string,
  hostBridge?: unknown
): Promise<ActionOutcome<DownloadTransferRecord>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const id = String(taskId || '').trim()
  if (!id) return { ok: false, errorCode: 'INVALID_TASK_ID', error: t('errTaskIdRequired'), message: t('errTaskIdRequired') }
  const res = await callHostTransport<unknown>('tool_download_transfer_resume', { taskId: id }, hostBridge)
  if (!res.ok) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return { ok: false, errorCode: res.errorCode, error: errText, message: t('errResumeFailed', { error: errText }) }
  }
  const record = normalizeTransferRecord(res.data)
  return {
    ok: true,
    data: record ?? undefined,
    message: t('msgTransferResumed', { name: record?.fileName || id })
  }
}

/** 取消下载任务（tool_download_transfer_cancel） */
export async function cancelDownloadTransfer(
  taskId: string,
  hostBridge?: unknown
): Promise<ActionOutcome<DownloadTransferRecord>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const id = String(taskId || '').trim()
  if (!id) return { ok: false, errorCode: 'INVALID_TASK_ID', error: t('errTaskIdRequired'), message: t('errTaskIdRequired') }
  const res = await callHostTransport<unknown>('tool_download_transfer_cancel', { taskId: id }, hostBridge)
  if (!res.ok) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return { ok: false, errorCode: res.errorCode, error: errText, message: t('errCancelFailed', { error: errText }) }
  }
  const record = normalizeTransferRecord(res.data)
  return {
    ok: true,
    data: record ?? undefined,
    message: t('msgTransferCancelled', { name: record?.fileName || id })
  }
}

/** 查询宿主下载传输队列状态（真相源：tool_download_transfer_status） */
export async function fetchDownloadTransferStatus(
  taskId?: string,
  hostBridge?: unknown
): Promise<ActionOutcome<DownloadTransferRecord[]>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const params: Record<string, unknown> = taskId ? { taskId } : {}
  const res = await callHostTransport<unknown>('tool_download_transfer_status', params, hostBridge)
  if (!res.ok) {
    const errText = resolveErrorMessage(res, t('errHostRequired'))
    return { ok: false, errorCode: res.errorCode, error: errText, message: t('errStatusFailed', { error: errText }) }
  }
  const rec = asRecord(res.data)
  const rawList = Array.isArray(rec?.tasks) ? rec.tasks : Array.isArray(res.data) ? res.data : []
  const tasks = rawList
    .map(normalizeTransferRecord)
    .filter((item): item is DownloadTransferRecord => item !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return { ok: true, data: tasks, message: 'OK' }
}

/** 读取 LocalStorage 下载历史（仅作历史展示，不替代宿主活跃任务真相源） */
export async function loadDownloadHistory(): Promise<DownloadHistoryEntry[]> {
  try {
    const raw = await LocalStorage.getItem<unknown>(HISTORY_STORAGE_KEY)
    if (!Array.isArray(raw)) return []
    const out: DownloadHistoryEntry[] = []
    for (const item of raw) {
      const rec = asRecord(item)
      if (!rec || typeof rec.taskId !== 'string' || typeof rec.fileName !== 'string') continue
      const totalBytes = rec.totalBytes !== undefined ? Number(rec.totalBytes) : undefined
      out.push({
        taskId: rec.taskId,
        url: typeof rec.url === 'string' ? rec.url : '',
        fileName: rec.fileName,
        outputDir: typeof rec.outputDir === 'string' ? rec.outputDir : '',
        outputPath: typeof rec.outputPath === 'string' ? rec.outputPath : '',
        ...(totalBytes !== undefined && Number.isFinite(totalBytes) && totalBytes >= 0 ? { totalBytes } : {}),
        state: normalizeTransferState(rec.state),
        updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now()
      })
    }
    return out.slice(0, MAX_HISTORY_ITEMS)
  } catch {
    return []
  }
}

export async function saveDownloadHistory(entries: readonly DownloadHistoryEntry[]): Promise<void> {
  await LocalStorage.setItem(HISTORY_STORAGE_KEY, entries.slice(0, MAX_HISTORY_ITEMS))
}

export function buildHistoryEntryFromTask(
  task: DownloadTransferRecord,
  outputDir: string
): DownloadHistoryEntry {
  return {
    taskId: task.taskId,
    url: task.url,
    fileName: task.fileName,
    outputDir,
    outputPath: outputDir ? joinOutputPath(outputDir, task.fileName) : task.fileName,
    ...(task.totalBytes !== undefined ? { totalBytes: task.totalBytes } : { totalBytes: task.downloadedBytes }),
    state: task.state,
    updatedAt: task.updatedAt
  }
}

export function mergeHistoryEntry(
  history: readonly DownloadHistoryEntry[],
  entry: DownloadHistoryEntry
): DownloadHistoryEntry[] {
  const filtered = history.filter((item) => item.taskId !== entry.taskId)
  return [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS)
}

export async function loadSavedOutputDir(): Promise<string> {
  try {
    const dir = await LocalStorage.getItem<unknown>(OUTPUT_DIR_STORAGE_KEY)
    return typeof dir === 'string' ? dir.trim() : ''
  } catch {
    return ''
  }
}

export async function saveOutputDirPreference(dir: string): Promise<void> {
  if (!dir.trim()) return
  await LocalStorage.setItem(OUTPUT_DIR_STORAGE_KEY, dir.trim())
}

function isFileNotFoundResult(res: {
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
}): boolean {
  const code = extractErrorCode(res).toUpperCase()
  const hostCode = extractHostCode(res).toUpperCase()
  if (code === 'FILE_NOT_FOUND' || code === 'ENOENT' || hostCode === 'FILE_NOT_FOUND' || hostCode === 'ENOENT') {
    return true
  }
  const raw = String(res.error || '')
  // i18n-allow: legacy host fallback
  return /\b(?:FILE_NOT_FOUND|ENOENT)\b|no such file|not found|does not exist|cannot find the (?:file|path)/i.test(raw) || /不存在|找不到指定/.test(raw)
}

export async function openDownloadItem(targetPath: string, hostBridge?: unknown): Promise<ActionOutcome> {
  const clean = String(targetPath || '').trim()
  if (!clean) {
    return { ok: false, errorCode: 'EMPTY_PATH', error: t('errEmptyPath'), message: t('errEmptyPath') }
  }
  const res = await callHostTransport<{ success?: boolean }>('shell_open_path', { fullPath: clean }, hostBridge)
  if (res.ok && res.data?.success !== false) {
    return { ok: true, message: t('msgOpened', { path: clean }) }
  }
  if (isFileNotFoundResult(res)) {
    const msg = t('errFileMissingOrMoved', { path: clean })
    return { ok: false, errorCode: 'FILE_NOT_FOUND', error: msg, message: msg }
  }
  const reason = resolveErrorMessage(res, '')
  const msg = reason ? t('errOpenFailedReason', { reason }) : t('errOpenFailed', { path: clean })
  return { ok: false, errorCode: res.errorCode || 'OPEN_FAILED', error: msg, message: msg }
}

export async function revealDownloadItem(targetPath: string, hostBridge?: unknown): Promise<ActionOutcome> {
  const clean = String(targetPath || '').trim()
  if (!clean) {
    return { ok: false, errorCode: 'EMPTY_PATH', error: t('errEmptyPath'), message: t('errEmptyPath') }
  }
  const res = await callHostTransport<{ success?: boolean }>('shell_show_item_in_folder', { fullPath: clean }, hostBridge)
  if (res.ok && res.data?.success !== false) {
    return { ok: true, message: t('msgRevealed', { path: clean }) }
  }
  if (isFileNotFoundResult(res)) {
    const msg = t('errFileMissingOrMoved', { path: clean })
    return { ok: false, errorCode: 'FILE_NOT_FOUND', error: msg, message: msg }
  }
  const reason = resolveErrorMessage(res, '')
  const msg = reason ? t('errRevealFailedReason', { reason }) : t('errRevealFailed', { path: clean })
  return { ok: false, errorCode: res.errorCode || 'REVEAL_FAILED', error: msg, message: msg }
}

export async function copyDownloadUrl(url: string, hostBridge?: unknown): Promise<ActionOutcome> {
  if (!url.trim()) {
    return { ok: false, errorCode: 'INVALID_URL', error: t('errInvalidUrl'), message: t('errInvalidUrl') }
  }
  const ok = await writeRealClipboardText(url, hostBridge)
  return ok
    ? { ok: true, message: t('msgLinkCopied') }
    : { ok: false, errorCode: 'CLIPBOARD_FAILED', error: t('errClipboardCopyFailed'), message: t('errClipboardCopyFailed') }
}
