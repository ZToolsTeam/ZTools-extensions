/**
 * 公开视频下载业务逻辑层（基于宿主 download.stream 薄原语，彻底去 DLL 化）
 *
 * - 纯宿主薄原语流媒体架构，不暴露未实现假入口
 * - 仅用于解析与下载用户有权访问的公开视频链接
 * - 能力探测：tool_runtime_capabilities / tool_runtime_ensure
 * - 流媒体解析：tool_download_stream_probe
 * - 流媒体下载：tool_download_stream_run
 * - 任务取消：tool_task_cancel
 * - 下载历史与保存目录偏好持久化到 LocalStorage
 */

import { LocalStorage } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'
import {
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  getRealSystemPath,
  hasCapabilityExtension,
  isRealElectronHost,
  nextMessageId,
  openRealPath,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  readRealClipboardText,
  showRealItemInFolder,
  writeRealClipboardText,
  type ToolCapabilityStatus
} from './tool-runtime.js'

export { formatBytes, isRealElectronHost }

export const DOWNLOAD_STREAM_PRIMITIVE_ID = 'download.stream' as const
export const HISTORY_STORAGE_KEY = 'video_downloader_history_v2'
export const SAVE_DIR_STORAGE_KEY = 'video_downloader_save_dir_v2'
export const MAX_HISTORY_ITEMS = 100

export const FORBIDDEN_TARGET_PATTERN =
  /(^|[\\/])(Windows|System32|SysWOW64|Program Files|Program Files \(x86\)|Boot|Recovery)($|[\\/])|(^|[\\/])\.\.($|[\\/])/i

export type StreamAudioFormat = 'mp3' | 'flac' | 'm4a'
export type StreamMergeContainer = 'mp4' | 'mkv' | 'webm'

export interface StreamCapabilityState {
  status: ToolCapabilityStatus
  /** 预留特性标识位：仅当宿主 optionalExtensions 包含 'browser-sniff' 时为 true（一期不展示假入口） */
  supportsBrowserSniff: boolean
  error?: string
}

export interface StreamTrackInfo {
  trackId: string
  kind: 'combined' | 'video' | 'audio'
  container?: string
  qualityLabel?: string
  width?: number
  height?: number
  frameRate?: number
  bitrateKbps?: number
  sizeBytes?: number
}

export interface StreamProbeResult {
  url: string
  title: string
  uploader?: string
  thumbnail?: string
  webpageUrl?: string
  durationSec?: number
  tracks: StreamTrackInfo[]
}

export interface StreamDownloadParams {
  taskId?: string
  url: string
  outputDir: string
  fileName?: string
  trackId?: string
  preferAudioOnly?: boolean
  audioFormat?: StreamAudioFormat
  mergeContainer?: StreamMergeContainer
  maxRateBytesPerSec?: number
  timeoutMs?: number
  overwrite?: boolean
}

export interface StreamDownloadResult {
  taskId: string
  outputFileName: string
  outputPath: string
  outputBytes: number
  durationMs: number
}

export interface StreamHistoryEntry {
  id: string
  title: string
  url: string
  outputDir: string
  outputFileName: string
  outputPath: string
  outputBytes: number
  durationMs: number
  audioOnly: boolean
  createdAt: number
}

export interface ActionOutcome<T = unknown> {
  ok: boolean
  message: string
  data?: T
  error?: string
  errorCode?: string
}

const TRAILING_PUNCTUATION = /[，。！？；：）】》」』、‘’“”.,!?;:]+$/

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function joinOutputPath(outputDir: string, fileName: string): string {
  const dir = outputDir.trim().replace(/[\\/]+$/, '')
  if (!dir) return fileName
  const sep = /^[A-Za-z]:/.test(dir) || dir.includes('\\') ? '\\' : '/'
  return `${dir}${sep}${fileName}`
}

/** 仅允许安全封面图协议（https / http / data:image） */
export function sanitizeThumbnailUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('//')) return `https:${trimmed}`
  if (/^(https?:\/\/|data:image\/)/i.test(trimmed)) return trimmed
  return undefined
}

/** 从用户输入或分享文本中提取规范 HTTP/HTTPS 公开视频链接（兼容 B 站 BV 号） */
export function extractStreamUrl(rawText: string): string {
  const text = String(rawText || '').trim()
  if (!text) return ''
  const urlMatch = text.match(/https?:\/\/[^\s"'<>，。！？；：（）【】《》「」『』、‘’“”]+/i)
  if (urlMatch) {
    const cleaned = urlMatch[0].replace(TRAILING_PUNCTUATION, '').trim()
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return cleaned
      }
    } catch {
      return ''
    }
  }
  const bvMatch = text.match(/\b(BV[0-9A-Za-z]{10})\b/)
  if (bvMatch) {
    return `https://www.bilibili.com/video/${bvMatch[1]}`
  }
  return ''
}

export function formatDuration(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return t('durationUnknown')
  const total = Math.round(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatTrackOptionLabel(track: StreamTrackInfo): string {
  const parts: string[] = []
  if (track.qualityLabel) {
    parts.push(track.qualityLabel)
  } else if (track.width && track.height) {
    parts.push(`${track.height}p`)
  } else {
    parts.push(track.trackId)
  }
  const kindText =
    track.kind === 'combined'
      ? t('trackKindCombined')
      : track.kind === 'video'
        ? t('trackKindVideo')
        : t('trackKindAudio')
  parts.push(kindText)
  if (track.container) parts.push(track.container.toUpperCase())
  if (typeof track.frameRate === 'number' && track.frameRate > 0) parts.push(`${Math.round(track.frameRate)}fps`)
  if (typeof track.sizeBytes === 'number' && track.sizeBytes > 0) parts.push(formatBytes(track.sizeBytes))
  return parts.join(' · ')
}

/** 探测宿主 download.stream 能力与 optionalExtensions */
export async function probeStreamCapability(hostBridge?: unknown): Promise<StreamCapabilityState> {
  if (!isRealElectronHost(hostBridge)) {
    return {
      status: 'unsupported',
      supportsBrowserSniff: false,
      error: t('errHostRequired')
    }
  }
  const res = await queryRuntimeCapabilities(hostBridge)
  if (!res.ok || !res.data) {
    return {
      status: 'unsupported',
      supportsBrowserSniff: false,
      error: resolveErrorMessage(res, t('errHostRequired'))
    }
  }
  const cap = findCapability(res.data, DOWNLOAD_STREAM_PRIMITIVE_ID)
  if (!cap) {
    return {
      status: 'unsupported',
      supportsBrowserSniff: false,
      error: t('engineUnsupported')
    }
  }
  return {
    status: cap.status,
    supportsBrowserSniff: hasCapabilityExtension(res.data, DOWNLOAD_STREAM_PRIMITIVE_ID, 'browser-sniff')
  }
}

/** 按需下载并准备流媒体下载引擎（tool_runtime_ensure） */
export async function ensureStreamEngine(
  hostBridge?: unknown
): Promise<ActionOutcome<{ status: ToolCapabilityStatus; provisioned: boolean }>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const res = await ensureRuntimeCapability(DOWNLOAD_STREAM_PRIMITIVE_ID, hostBridge)
  if (!res.ok || !res.data || res.data.status !== 'ready') {
    const reason = resolveErrorMessage(res, res.data?.status || t('errHostRequired'))
    return {
      ok: false,
      errorCode: res.errorCode || 'PROVISION_FAILED',
      error: reason,
      message: t('errProvisionFailed', { error: reason })
    }
  }
  return {
    ok: true,
    data: { status: res.data.status, provisioned: res.data.provisioned },
    message: t('msgProvisionSuccess')
  }
}

/** 读取默认系统视频目录与剪贴板公开视频链接 */
export async function fetchInitialStreamContext(hostBridge?: unknown): Promise<{
  defaultSaveDir: string
  clipboardUrl: string
}> {
  if (!isRealElectronHost(hostBridge)) {
    return { defaultSaveDir: '', clipboardUrl: '' }
  }
  const [defaultSaveDir, clipText] = await Promise.all([
    getRealSystemPath('videos', hostBridge),
    readRealClipboardText(hostBridge)
  ])
  return {
    defaultSaveDir,
    clipboardUrl: extractStreamUrl(clipText)
  }
}

/** 选择视频保存目录（优先 window_show_select_folder_dialog，回退 window_show_open_dialog） */
export async function selectVideoSaveDir(
  defaultPath?: string,
  hostBridge?: unknown
): Promise<ActionOutcome<{ directoryPath: string }>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }

  const folderParams: Record<string, unknown> = { title: t('pickDirTitle') }
  if (defaultPath) folderParams.defaultPath = defaultPath
  const folderRes = await callHostTransport<unknown>('window_show_select_folder_dialog', folderParams, hostBridge)
  if (folderRes.ok) {
    const rec = asRecord(folderRes.data)
    if (rec?.canceled === true) {
      return { ok: false, errorCode: 'CANCELED', error: 'CANCELED', message: t('errPickDirCanceled') }
    }
    const folderPath = typeof rec?.folderPath === 'string' ? rec.folderPath.trim() : ''
    if (folderPath) {
      if (FORBIDDEN_TARGET_PATTERN.test(folderPath)) {
        return { ok: false, errorCode: 'FORBIDDEN_TARGET', error: t('forbiddenReason'), message: t('forbiddenReason') }
      }
      return { ok: true, data: { directoryPath: folderPath }, message: t('msgDirUpdated', { dir: folderPath }) }
    }
  }

  const openRes = await pickOutputDirectoryDialog(
    { title: t('pickDirTitle'), ...(defaultPath ? { defaultPath } : {}) },
    hostBridge
  )
  if (openRes.canceled) {
    return { ok: false, errorCode: 'CANCELED', error: 'CANCELED', message: t('errPickDirCanceled') }
  }
  if (openRes.error || !openRes.directoryPath) {
    const reason = resolveErrorMessage(openRes, t('errMissingOutputDir'))
    return { ok: false, errorCode: openRes.errorCode || 'PICK_DIR_FAILED', error: reason, message: t('errPickDirFailed', { error: reason }) }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(openRes.directoryPath)) {
    return { ok: false, errorCode: 'FORBIDDEN_TARGET', error: t('forbiddenReason'), message: t('forbiddenReason') }
  }
  return { ok: true, data: { directoryPath: openRes.directoryPath }, message: t('msgDirUpdated', { dir: openRes.directoryPath }) }
}

/** 解析公开视频流元数据与可选清晰度/音轨（tool_download_stream_probe） */
export async function probeVideoStream(
  rawUrl: string,
  options: { timeoutMs?: number } = {},
  hostBridge?: unknown
): Promise<ActionOutcome<StreamProbeResult>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const url = extractStreamUrl(rawUrl)
  if (!url) {
    return { ok: false, errorCode: 'INVALID_URL', error: t('errInvalidUrl'), message: t('errInvalidUrl') }
  }

  const params: Record<string, unknown> = {
    url,
    ...(typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? { timeoutMs: Math.round(options.timeoutMs) } : {})
  }
  const res = await callHostTransport<unknown>('tool_download_stream_probe', params, hostBridge)
  if (!res.ok) {
    const reason = resolveErrorMessage(res, t('errHostRequired'))
    return {
      ok: false,
      errorCode: res.errorCode || 'PROBE_FAILED',
      error: reason,
      message: t('errProbeFailed', { error: reason })
    }
  }

  const rec = asRecord(res.data)
  if (!rec || typeof rec.title !== 'string' || !rec.title.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_PROBE_RESPONSE',
      error: 'INVALID_PROBE_RESPONSE',
      message: t('errProbeFailed', { error: 'INVALID_PROBE_RESPONSE' })
    }
  }

  const rawTracks = Array.isArray(rec.tracks) ? rec.tracks : []
  const tracks: StreamTrackInfo[] = []
  for (const rawTrack of rawTracks) {
    const tr = asRecord(rawTrack)
    if (!tr || typeof tr.trackId !== 'string' || !tr.trackId.trim()) continue
    const kind = tr.kind === 'combined' || tr.kind === 'video' || tr.kind === 'audio' ? tr.kind : 'combined'
    const width = typeof tr.width === 'number' && Number.isFinite(tr.width) && tr.width > 0 ? tr.width : undefined
    const height = typeof tr.height === 'number' && Number.isFinite(tr.height) && tr.height > 0 ? tr.height : undefined
    const frameRate = typeof tr.frameRate === 'number' && Number.isFinite(tr.frameRate) && tr.frameRate > 0 ? tr.frameRate : undefined
    const bitrateKbps = typeof tr.bitrateKbps === 'number' && Number.isFinite(tr.bitrateKbps) && tr.bitrateKbps > 0 ? tr.bitrateKbps : undefined
    const sizeBytes = typeof tr.sizeBytes === 'number' && Number.isFinite(tr.sizeBytes) && tr.sizeBytes > 0 ? tr.sizeBytes : undefined
    tracks.push({
      trackId: tr.trackId.trim(),
      kind,
      ...(typeof tr.container === 'string' && tr.container.trim() ? { container: tr.container.trim() } : {}),
      ...(typeof tr.qualityLabel === 'string' && tr.qualityLabel.trim() ? { qualityLabel: tr.qualityLabel.trim() } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(frameRate !== undefined ? { frameRate } : {}),
      ...(bitrateKbps !== undefined ? { bitrateKbps } : {}),
      ...(sizeBytes !== undefined ? { sizeBytes } : {})
    })
  }

  const durationSec =
    typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) && rec.durationSec >= 0
      ? rec.durationSec
      : undefined
  const thumbnail = sanitizeThumbnailUrl(rec.thumbnail)

  const parsed: StreamProbeResult = {
    url,
    title: rec.title.trim(),
    ...(typeof rec.uploader === 'string' && rec.uploader.trim() ? { uploader: rec.uploader.trim() } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    ...(typeof rec.webpageUrl === 'string' && rec.webpageUrl.trim() ? { webpageUrl: rec.webpageUrl.trim() } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    tracks
  }

  return {
    ok: true,
    data: parsed,
    message: t('msgParseSuccess', { title: parsed.title })
  }
}

/** 下载公开视频或提取音频（tool_download_stream_run） */
export async function runVideoStreamDownload(
  params: StreamDownloadParams,
  hostBridge?: unknown
): Promise<ActionOutcome<StreamDownloadResult>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const url = extractStreamUrl(params.url)
  if (!url) {
    return { ok: false, errorCode: 'INVALID_URL', error: t('errInvalidUrl'), message: t('errInvalidUrl') }
  }
  const outputDir = String(params.outputDir || '').trim()
  if (!outputDir) {
    return { ok: false, errorCode: 'MISSING_OUTPUT_DIR', error: t('errMissingOutputDir'), message: t('errMissingOutputDir') }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(outputDir)) {
    return { ok: false, errorCode: 'FORBIDDEN_TARGET', error: t('forbiddenReason'), message: t('forbiddenReason') }
  }

  const taskId = params.taskId || nextMessageId('stream')
  const payload: Record<string, unknown> = {
    taskId,
    url,
    outputDir: { path: outputDir },
    ...(params.fileName?.trim() ? { fileName: params.fileName.trim() } : {}),
    ...(params.trackId?.trim() ? { trackId: params.trackId.trim() } : {}),
    ...(params.preferAudioOnly === true ? { preferAudioOnly: true } : {}),
    ...(params.preferAudioOnly === true && params.audioFormat ? { audioFormat: params.audioFormat } : {}),
    ...(params.preferAudioOnly !== true && params.mergeContainer ? { mergeContainer: params.mergeContainer } : {}),
    ...(typeof params.maxRateBytesPerSec === 'number' && params.maxRateBytesPerSec > 0
      ? { maxRateBytesPerSec: Math.round(params.maxRateBytesPerSec) }
      : {}),
    ...(typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? { timeoutMs: Math.round(params.timeoutMs) } : {}),
    ...(params.overwrite === true ? { overwrite: true } : {})
  }

  const res = await callHostTransport<unknown>('tool_download_stream_run', payload, hostBridge)
  if (!res.ok) {
    const code = (res.errorCode || '').toUpperCase()
    if (code === 'TOOL_TASK_CANCELLED' || code === 'CANCELLED' || code === 'OPERATION_CANCELLED') {
      return { ok: false, errorCode: 'TOOL_TASK_CANCELLED', error: 'TOOL_TASK_CANCELLED', message: t('msgTaskCancelled') }
    }
    const reason = resolveErrorMessage(res, t('errHostRequired'))
    return {
      ok: false,
      errorCode: res.errorCode || 'DOWNLOAD_FAILED',
      error: reason,
      message: t('errDownloadFailed', { error: reason })
    }
  }

  const rec = asRecord(res.data)
  const outputFileName = typeof rec?.outputFileName === 'string' ? rec.outputFileName.trim() : ''
  const outputBytes = Number(rec?.outputBytes)
  const durationMs = Number(rec?.durationMs)
  if (!outputFileName || !Number.isFinite(outputBytes) || outputBytes <= 0) {
    return {
      ok: false,
      errorCode: 'INVALID_DOWNLOAD_RESULT',
      error: 'INVALID_DOWNLOAD_RESULT',
      message: t('errDownloadFailed', { error: 'INVALID_DOWNLOAD_RESULT' })
    }
  }

  const outputPath = joinOutputPath(outputDir, outputFileName)
  return {
    ok: true,
    data: {
      taskId: typeof rec?.taskId === 'string' && rec.taskId.trim() ? rec.taskId.trim() : taskId,
      outputFileName,
      outputPath,
      outputBytes,
      durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0
    },
    message: t('msgDownloadCompleted', { name: outputFileName, size: formatBytes(outputBytes) })
  }
}

/** 取消正在执行的流媒体下载任务（tool_task_cancel） */
export async function cancelVideoStreamTask(
  taskId: string,
  hostBridge?: unknown
): Promise<ActionOutcome<{ cancelled: boolean }>> {
  if (!isRealElectronHost(hostBridge)) {
    return { ok: false, errorCode: 'HOST_REQUIRED', error: t('errHostRequired'), message: t('errHostRequired') }
  }
  const res = await cancelRuntimeTask(taskId, hostBridge)
  if (!res.ok) {
    const reason = resolveErrorMessage(res, t('errHostRequired'))
    return { ok: false, errorCode: res.errorCode, error: reason, message: t('errCancelFailed', { error: reason }) }
  }
  return {
    ok: true,
    data: { cancelled: res.data?.cancelled === true },
    message: t('msgTaskCancelled')
  }
}

/** 读取 LocalStorage 下载历史 */
export async function loadStreamHistory(): Promise<StreamHistoryEntry[]> {
  try {
    const raw = await LocalStorage.getItem<unknown>(HISTORY_STORAGE_KEY)
    if (!Array.isArray(raw)) return []
    const out: StreamHistoryEntry[] = []
    for (const item of raw) {
      const rec = asRecord(item)
      if (!rec || typeof rec.id !== 'string' || typeof rec.outputFileName !== 'string') continue
      out.push({
        id: rec.id,
        title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : rec.outputFileName,
        url: typeof rec.url === 'string' ? rec.url : '',
        outputDir: typeof rec.outputDir === 'string' ? rec.outputDir : '',
        outputFileName: rec.outputFileName,
        outputPath: typeof rec.outputPath === 'string' ? rec.outputPath : '',
        outputBytes: typeof rec.outputBytes === 'number' && Number.isFinite(rec.outputBytes) ? rec.outputBytes : 0,
        durationMs: typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) ? rec.durationMs : 0,
        audioOnly: rec.audioOnly === true,
        createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now()
      })
    }
    return out.slice(0, MAX_HISTORY_ITEMS)
  } catch {
    return []
  }
}

export async function saveStreamHistory(entries: readonly StreamHistoryEntry[]): Promise<void> {
  await LocalStorage.setItem(HISTORY_STORAGE_KEY, entries.slice(0, MAX_HISTORY_ITEMS))
}

export async function loadSavedVideoDir(): Promise<string> {
  try {
    const dir = await LocalStorage.getItem<unknown>(SAVE_DIR_STORAGE_KEY)
    return typeof dir === 'string' ? dir.trim() : ''
  } catch {
    return ''
  }
}

export async function saveVideoDirPreference(dir: string): Promise<void> {
  if (!dir.trim()) return
  await LocalStorage.setItem(SAVE_DIR_STORAGE_KEY, dir.trim())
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

export async function openVideoPath(targetPath: string, hostBridge?: unknown): Promise<ActionOutcome> {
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

export async function revealVideoPath(targetPath: string, hostBridge?: unknown): Promise<ActionOutcome> {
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

export async function copyVideoUrl(url: string, hostBridge?: unknown): Promise<ActionOutcome> {
  if (!url.trim()) {
    return { ok: false, errorCode: 'INVALID_URL', error: t('errInvalidUrl'), message: t('errInvalidUrl') }
  }
  const ok = await writeRealClipboardText(url, hostBridge)
  return ok
    ? { ok: true, message: t('msgLinkCopied') }
    : { ok: false, errorCode: 'CLIPBOARD_FAILED', error: t('errClipboardCopyFailed'), message: t('errClipboardCopyFailed') }
}
