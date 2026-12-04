/**
 * 批量视频处理业务逻辑层（基于宿主 media.probe / media.transcode 薄原语）
 *
 * - 纯宿主薄原语架构：由主进程统一管理长耗时转码生命周期与取消，无客户端短超时截断
 * - 支持格式转换、编码器、码率、帧率、缩放、时间裁切、抽音轨、去音轨、转 GIF、图片水印
 * - 决策 7 特性探测门禁：
 *   * rotate / flip / crop 仅在宿主 optionalExtensions 包含 'geometry' 时才展示并发送
 *   * speedFactor 仅在宿主 optionalExtensions 包含 'speed' 时才展示并发送
 * - 支持 tool_runtime_ensure 按需拉取引擎与 tool_task_cancel 长任务取消
 */

import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  collectFolderFiles,
  isDirWithinAuthorizedDirs,
  isVolumeRoot,
  joinOutputDirAndName,
  normalizeDirForPrefix,
  pickAuthorizedOutputDir,
  pickFiles,
  pickFolder,
  probeFileExistsState
} from './file-import.js'
import type {
  FileImportOptions,
  FileImportResult,
  FileImportRules,
  FileImportTransport,
  ImportedFile
} from './file-import.js'
import {
  asRecord,
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapabilities,
  findCapability,
  formatBytes,
  hasCapabilityExtension,
  isRealElectronHost,
  nextMessageId,
  queryRuntimeCapabilities,
  runMediaTranscodeTask,
  showRealItemInFolder,
  type ToolCapabilityStatus
} from './tool-runtime.js'

export { formatBytes, isRealElectronHost }

export const MEDIA_PROBE_PRIMITIVE_ID = 'media.probe' as const
export const MEDIA_TRANSCODE_PRIMITIVE_ID = 'media.transcode' as const
export const OUTPUT_SUFFIX = '_ztools'

export const FORBIDDEN_TARGET_PATTERN =
  /(?:^|[\\/])Windows[\\/]System32(?:[\\/]|$)|(?:^|[\\/])\.\.(?:[\\/]|$)/i

export const INPUT_VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.mov', '.avi', '.flv', '.webm', '.wmv', '.ts', '.m4v'] as const
export const VIDEO_IMPORT_SUPPORTED_TEXT = 'MP4 / MKV / MOV / AVI / FLV / WebM / WMV / TS / M4V'
export const DERIVED_OUTPUT_REGEX = /_ztools(?:_\d+){0,2}\.[a-z0-9]+$/i

export type VideoTaskId = 'convert-video' | 'to-gif' | 'extract-audio'
export type MediaContainerFormat = 'mp4' | 'mkv' | 'mov' | 'webm' | 'mp3' | 'aac' | 'flac' | 'wav' | 'ogg' | 'gif'
export type MediaVideoCodec = 'h264' | 'hevc' | 'vp9' | 'av1' | 'copy'
export type MediaAudioCodec = 'aac' | 'mp3' | 'opus' | 'flac' | 'pcm' | 'copy'
export type MediaWatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'
export type MediaRotateDegrees = 90 | 180 | 270
export type MediaFlipMode = 'horizontal' | 'vertical' | 'both'

export interface MediaCropOption {
  x: number
  y: number
  width: number
  height: number
}

export interface VideoExtensionsSupport {
  geometry: boolean
  speed: boolean
}

export interface VideoCapabilityState {
  probeStatus: ToolCapabilityStatus
  transcodeStatus: ToolCapabilityStatus
  overallStatus: ToolCapabilityStatus
  extensions: VideoExtensionsSupport
  error?: string
}

export interface OutputFormatOption {
  value: MediaContainerFormat
  label: string
}

export interface VideoTask {
  id: VideoTaskId
  title: string
  subtitle: string
  tag: string
  formats: OutputFormatOption[]
}

export interface VideoProbeMetadata {
  displayName: string
  container?: string
  durationSec?: number
  sizeBytes: number
  bitrateBps?: number
  videoCodec?: string
  audioCodec?: string
  width?: number
  height?: number
  frameRate?: number
}

export interface VideoProcessSettings {
  taskId: VideoTaskId
  format: MediaContainerFormat
  videoCodec?: MediaVideoCodec
  audioCodec?: MediaAudioCodec
  videoBitrateKbps?: number
  audioBitrateKbps?: number
  frameRate?: number
  scaleWidth?: number
  scaleHeight?: number
  stripAudio?: boolean
  trimStartSec?: number
  trimEndSec?: number
  watermarkPath?: string
  watermarkPosition?: MediaWatermarkPosition
  watermarkOpacity?: number
  watermarkMarginPx?: number
  /** 仅当 optionalExtensions 包含 'geometry' 时发送 */
  rotate?: MediaRotateDegrees
  /** 仅当 optionalExtensions 包含 'geometry' 时发送 */
  flip?: MediaFlipMode
  /** 仅当 optionalExtensions 包含 'geometry' 时发送 */
  crop?: MediaCropOption
  /** 仅当 optionalExtensions 包含 'speed' 时发送 */
  speedFactor?: number
  /** 已通过目录选择框获取读写授权的自定义输出目录；未传时默认写回源目录 */
  outputDir?: string
}

export type VideoProcessOutcome =
  | { status: 'done'; outputPath: string; outputBytes: number; durationMs: number }
  | { status: 'cancelled' }
  | { status: 'failed'; error: string }

export interface RealVideoFileItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  sizeBytes: number | null
  probe?: VideoProbeMetadata
  result?: VideoProcessOutcome
  progressPercent?: number
}

export interface VideoBatchSummary {
  total: number
  done: number
  failed: number
  cancelled: number
  outputBytes: number
  firstError: string
}

const AUDIO_FORMAT_CODEC: Readonly<Record<string, MediaAudioCodec>> = {
  mp3: 'mp3',
  aac: 'aac',
  flac: 'flac',
  wav: 'pcm',
  ogg: 'opus'
}

function splitPath(filePath: string): { dirWithSep: string; dir: string; fileName: string; base: string; ext: string } {
  const sepIdx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  const dirWithSep = sepIdx >= 0 ? filePath.slice(0, sepIdx + 1) : ''
  const dir = sepIdx > 0 ? filePath.slice(0, sepIdx) : dirWithSep
  const fileName = sepIdx >= 0 ? filePath.slice(sepIdx + 1) : filePath
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : ''
  return { dirWithSep, dir: /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir, fileName, base, ext }
}

export function fileNameOf(filePath: string): string {
  return splitPath(filePath).fileName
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

export function getVideoTasks(): VideoTask[] {
  return [
    {
      id: 'convert-video',
      title: t('taskConvertTitle'),
      subtitle: t('taskConvertSub'),
      tag: t('taskConvertTag'),
      formats: [
        { value: 'mp4', label: 'MP4' },
        { value: 'mkv', label: 'MKV' },
        { value: 'mov', label: 'MOV' },
        { value: 'webm', label: 'WebM' }
      ]
    },
    {
      id: 'to-gif',
      title: t('taskGifTitle'),
      subtitle: t('taskGifSub'),
      tag: t('taskGifTag'),
      formats: [{ value: 'gif', label: 'GIF' }]
    },
    {
      id: 'extract-audio',
      title: t('taskAudioTitle'),
      subtitle: t('taskAudioSub'),
      tag: t('taskAudioTag'),
      formats: [
        { value: 'mp3', label: 'MP3' },
        { value: 'aac', label: 'AAC' },
        { value: 'flac', label: 'FLAC' },
        { value: 'wav', label: t('formatWavUncompressed') },
        { value: 'ogg', label: 'OGG' }
      ]
    }
  ]
}

export function getVideoTask(id: string): VideoTask {
  const tasks = getVideoTasks()
  return tasks.find((task) => task.id === id) || tasks[0]!
}

export function resolveOutputFormat(task: VideoTask, format: string): MediaContainerFormat | null {
  const value = String(format || '').trim().toLowerCase().replace(/^\./, '')
  const matched = task.formats.find((f) => f.value === value)
  return matched ? matched.value : null
}

/** 解析裁剪文本 "x,y,width,height" */
export function parseCropExpression(raw: string): { valid: boolean; crop?: MediaCropOption } {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return { valid: true }
  const parts = trimmed.split(/[,\s]+/).map((s) => Number(s))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) {
    return { valid: false }
  }
  const [x, y, width, height] = parts
  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    return { valid: false }
  }
  return { valid: true, crop: { x, y, width, height } }
}

/** 探测宿主 media.probe 与 media.transcode 能力及 optionalExtensions */
export async function probeVideoCapabilities(hostOverride?: unknown): Promise<VideoCapabilityState> {
  if (!isRealElectronHost(hostOverride)) {
    return {
      probeStatus: 'unsupported',
      transcodeStatus: 'unsupported',
      overallStatus: 'unsupported',
      extensions: { geometry: false, speed: false },
      error: t('errHostDisconnected')
    }
  }
  const res = await queryRuntimeCapabilities(hostOverride)
  if (!res.ok || !res.data) {
    return {
      probeStatus: 'unsupported',
      transcodeStatus: 'unsupported',
      overallStatus: 'unsupported',
      extensions: { geometry: false, speed: false },
      error: resolveErrorMessage(res, t('errHostDisconnected'))
    }
  }
  const probeCap = findCapability(res.data, MEDIA_PROBE_PRIMITIVE_ID)
  const transcodeCap = findCapability(res.data, MEDIA_TRANSCODE_PRIMITIVE_ID)
  const probeStatus: ToolCapabilityStatus = probeCap?.status ?? 'unsupported'
  const transcodeStatus: ToolCapabilityStatus = transcodeCap?.status ?? 'unsupported'

  let overallStatus: ToolCapabilityStatus = 'ready'
  if (probeStatus === 'unsupported' || transcodeStatus === 'unsupported') {
    overallStatus = 'unsupported'
  } else if (probeStatus === 'needs_provisioning' || transcodeStatus === 'needs_provisioning') {
    overallStatus = 'needs_provisioning'
  }

  return {
    probeStatus,
    transcodeStatus,
    overallStatus,
    extensions: {
      geometry: hasCapabilityExtension(res.data, MEDIA_TRANSCODE_PRIMITIVE_ID, 'geometry'),
      speed: hasCapabilityExtension(res.data, MEDIA_TRANSCODE_PRIMITIVE_ID, 'speed')
    }
  }
}

/** 按需下载并准备视频引擎（tool_runtime_ensure） */
export async function ensureVideoEngine(
  hostOverride?: unknown
): Promise<{ ok: boolean; status: ToolCapabilityStatus; provisioned: boolean; message: string }> {
  if (!isRealElectronHost(hostOverride)) {
    return { ok: false, status: 'unsupported', provisioned: false, message: t('errHostDisconnected') }
  }
  const ensured = await ensureRuntimeCapabilities([MEDIA_PROBE_PRIMITIVE_ID, MEDIA_TRANSCODE_PRIMITIVE_ID], hostOverride)
  if (!ensured.ok) {
    const reason = resolveErrorMessage(ensured, ensured.status || t('errHostDisconnected'))
    return {
      ok: false,
      status: ensured.status,
      provisioned: ensured.provisioned,
      message: t('errProvisionFailed', { error: reason })
    }
  }
  return { ok: true, status: 'ready', provisioned: ensured.provisioned, message: t('msgProvisionSuccess') }
}

/** 探测视频文件元数据（tool_media_probe） */
export async function probeVideoFiles(
  filePaths: readonly string[],
  hostOverride?: unknown
): Promise<{ ok: boolean; items: VideoProbeMetadata[]; error?: string }> {
  if (!filePaths.length) return { ok: true, items: [] }
  if (!isRealElectronHost(hostOverride)) {
    return { ok: false, items: [], error: t('errHostDisconnected') }
  }
  const res = await callHostTransport<unknown>(
    'tool_media_probe',
    { inputs: filePaths.map((p) => ({ path: p })) },
    hostOverride
  )
  if (!res.ok) {
    return {
      ok: false,
      items: [],
      error: t('errProbeFailed', { error: resolveErrorMessage(res, t('errHostDisconnected')) })
    }
  }
  const rec = asRecord(res.data)
  const rawItems = Array.isArray(rec?.items) ? rec.items : []
  const items: VideoProbeMetadata[] = rawItems.map((raw) => {
    const item = asRecord(raw) ?? {}
    const streams = Array.isArray(item.streams) ? item.streams.map(asRecord) : []
    const videoStream = streams.find((s) => s?.kind === 'video') ?? null
    const audioStream = streams.find((s) => s?.kind === 'audio') ?? null
    const durationSec = typeof item.durationSec === 'number' && Number.isFinite(item.durationSec) ? item.durationSec : undefined
    const sizeBytes = typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0 ? item.sizeBytes : 0
    const bitrateBps = typeof item.bitrateBps === 'number' && Number.isFinite(item.bitrateBps) ? item.bitrateBps : undefined
    return {
      displayName: typeof item.displayName === 'string' ? item.displayName : '',
      ...(typeof item.container === 'string' ? { container: item.container } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      sizeBytes,
      ...(bitrateBps !== undefined ? { bitrateBps } : {}),
      ...(typeof videoStream?.codec === 'string' ? { videoCodec: videoStream.codec } : {}),
      ...(typeof audioStream?.codec === 'string' ? { audioCodec: audioStream.codec } : {}),
      ...(typeof videoStream?.width === 'number' ? { width: videoStream.width } : {}),
      ...(typeof videoStream?.height === 'number' ? { height: videoStream.height } : {}),
      ...(typeof videoStream?.frameRate === 'number' ? { frameRate: videoStream.frameRate } : {})
    }
  })
  return { ok: true, items }
}

/**
 * 构建 tool_media_transcode_run 请求载荷。
 * 严格执行决策 7 特性探测门禁：
 * - extensions.geometry 为 false 时，绝不包含 rotate / flip / crop 键
 * - extensions.speed 为 false 时，绝不包含 speedFactor 键
 */
export function buildVideoTranscodeRequest(
  inputPath: string,
  outputPath: string,
  settings: VideoProcessSettings,
  extensions: VideoExtensionsSupport,
  taskId?: string
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    ...(taskId ? { taskId } : {}),
    input: { path: inputPath },
    output: { path: outputPath },
    overwrite: false,
    container: settings.format
  }

  if (settings.taskId === 'extract-audio') {
    payload.extractAudioOnly = true
    const codec = settings.audioCodec ?? AUDIO_FORMAT_CODEC[settings.format]
    if (codec) payload.audioCodec = codec
    if (typeof settings.audioBitrateKbps === 'number' && settings.audioBitrateKbps > 0) {
      payload.audioBitrateKbps = Math.round(settings.audioBitrateKbps)
    }
  } else {
    if (settings.taskId === 'convert-video' && settings.videoCodec) {
      payload.videoCodec = settings.videoCodec
    }
    if (settings.taskId === 'convert-video' && settings.audioCodec && !settings.stripAudio) {
      payload.audioCodec = settings.audioCodec
    }
    if (settings.taskId === 'convert-video' && typeof settings.videoBitrateKbps === 'number' && settings.videoBitrateKbps > 0) {
      payload.videoBitrateKbps = Math.round(settings.videoBitrateKbps)
    }
    if (typeof settings.frameRate === 'number' && settings.frameRate > 0) {
      payload.frameRate = settings.frameRate
    }
    if (settings.taskId === 'convert-video' && settings.stripAudio === true) {
      payload.stripAudio = true
    }
    if (
      (typeof settings.scaleWidth === 'number' && settings.scaleWidth > 0) ||
      (typeof settings.scaleHeight === 'number' && settings.scaleHeight > 0)
    ) {
      payload.scale = {
        ...(typeof settings.scaleWidth === 'number' && settings.scaleWidth > 0 ? { width: Math.round(settings.scaleWidth) } : {}),
        ...(typeof settings.scaleHeight === 'number' && settings.scaleHeight > 0 ? { height: Math.round(settings.scaleHeight) } : {}),
        keepAspectRatio: true
      }
    }
    if (settings.watermarkPath && settings.watermarkPath.trim() && settings.taskId === 'convert-video') {
      payload.watermark = {
        imageSlot: { path: settings.watermarkPath.trim() },
        position: settings.watermarkPosition ?? 'bottom-right',
        opacity: settings.watermarkOpacity ?? 0.85,
        marginPx: settings.watermarkMarginPx ?? 16
      }
    }
  }

  // 时间裁切（允许 startSec === 0）
  const hasStart = typeof settings.trimStartSec === 'number' && Number.isFinite(settings.trimStartSec) && settings.trimStartSec >= 0
  const hasEnd = typeof settings.trimEndSec === 'number' && Number.isFinite(settings.trimEndSec) && settings.trimEndSec > 0
  if (hasStart || hasEnd) {
    payload.trim = {
      ...(hasStart ? { startSec: settings.trimStartSec } : {}),
      ...(hasEnd ? { endSec: settings.trimEndSec } : {})
    }
  }

  // 决策 7 严格门禁：仅宿主上报 'geometry' 时允许发送 rotate / flip / crop
  if (extensions.geometry && settings.taskId !== 'extract-audio') {
    if (settings.rotate === 90 || settings.rotate === 180 || settings.rotate === 270) {
      payload.rotate = settings.rotate
    }
    if (settings.flip === 'horizontal' || settings.flip === 'vertical' || settings.flip === 'both') {
      payload.flip = settings.flip
    }
    if (settings.crop) {
      payload.crop = { ...settings.crop }
    }
  }

  // 决策 7 严格门禁：仅宿主上报 'speed' 时允许发送 speedFactor
  if (extensions.speed) {
    if (
      typeof settings.speedFactor === 'number' &&
      Number.isFinite(settings.speedFactor) &&
      settings.speedFactor > 0 &&
      settings.speedFactor !== 1
    ) {
      payload.speedFactor = settings.speedFactor
    }
  }

  return payload
}

/** 判断目标目录是否位于已授权目录列表（自身或其子目录）内 */
export function isVideoDirAuthorized(targetDir: string, authorizedDirs: readonly string[]): boolean {
  return isDirWithinAuthorizedDirs(targetDir, authorizedDirs)
}

export function buildOutputCandidate(sourcePath: string, ext: string, suffix: string, outputDir?: string): string {
  const { dirWithSep, base } = splitPath(sourcePath)
  const fileName = `${base}${suffix}.${ext}`
  const customOutDir = outputDir?.trim() || ''
  if (customOutDir) {
    const fallbackSep = sourcePath.includes('/') && !sourcePath.includes('\\') ? '/' : '\\'
    return joinOutputDirAndName(customOutDir, fileName, fallbackSep)
  }
  return `${dirWithSep}${fileName}`
}

export function makeBatchTag(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

async function checkPathExists(filePath: string, hostOverride?: unknown): Promise<'exists' | 'missing' | 'denied' | 'unknown'> {
  return probeFileExistsState((method, params) => callHostTransport<unknown>(method, params, hostOverride), filePath)
}

export async function chooseOutputPath(
  sourcePath: string,
  ext: string,
  reserved: Set<string>,
  batchTag: string,
  hostOverride?: unknown,
  options: { outputDir?: string; skipExistsProbe?: boolean; deniedDirs?: Set<string> } = {}
): Promise<string> {
  const customOutDir = options.outputDir?.trim() || ''
  const targetDir = customOutDir || splitPath(sourcePath).dir
  const dirKey = normalizeDirForPrefix(targetDir)

  const key = (p: string) => p.replace(/\//g, '\\').toLowerCase()
  const sourceKey = key(sourcePath)
  const usable = (candidate: string) => !reserved.has(key(candidate)) && key(candidate) !== sourceKey
  const take = (candidate: string) => {
    reserved.add(key(candidate))
    return candidate
  }

  // 未授权目录或同批次已命中 PERMISSION_DENIED 的目录跳过存在性探测，避免刷权限错误日志
  let canProbe = !options.skipExistsProbe && !(dirKey && options.deniedDirs?.has(dirKey))

  if (canProbe) {
    for (let n = 1; n <= 20; n++) {
      const candidate = buildOutputCandidate(sourcePath, ext, n === 1 ? OUTPUT_SUFFIX : `${OUTPUT_SUFFIX}_${n}`, customOutDir)
      if (!usable(candidate)) continue
      const state = await checkPathExists(candidate, hostOverride)
      if (state === 'missing') return take(candidate)
      if (state === 'denied') {
        if (dirKey) options.deniedDirs?.add(dirKey)
        canProbe = false
        break
      }
      if (state === 'unknown') {
        canProbe = false
        break
      }
    }
  }

  for (let n = 1; n <= 50; n++) {
    const suffix = n === 1 ? `${OUTPUT_SUFFIX}_${batchTag}` : `${OUTPUT_SUFFIX}_${batchTag}_${n}`
    const candidate = buildOutputCandidate(sourcePath, ext, suffix, customOutDir)
    if (!usable(candidate)) continue
    if (canProbe) {
      const state = await checkPathExists(candidate, hostOverride)
      if (state === 'exists') continue
      if (state === 'denied') {
        if (dirKey) options.deniedDirs?.add(dirKey)
        canProbe = false
      } else if (state === 'unknown') {
        canProbe = false
      }
    }
    return take(candidate)
  }
  throw new Error(t('errCannotGenUniqueName'))
}

/** 通过 window_show_select_folder_dialog 引导用户选择具备递归读写授权的视频输出目录 */
export async function pickVideoOutputDir(
  defaultPath?: string,
  hostOverride?: unknown
): Promise<{ canceled: boolean; directoryPath?: string; methodUnavailable?: boolean; error?: string }> {
  return pickAuthorizedOutputDir(
    (method, params) => callHostTransport<unknown>(method, params, hostOverride),
    {
      title: t('pickOutputDirDialogTitle'),
      defaultPath,
      forbiddenPattern: FORBIDDEN_TARGET_PATTERN,
      forbiddenReason: t('forbiddenReason'),
      fallbackError: t('noFolderSelected'),
      formatError: (res, fallback) => resolveErrorMessage(res, fallback)
    }
  )
}

/** 取消正在运行的视频转码任务（tool_task_cancel） */
export async function cancelVideoTask(
  taskId: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; cancelled: boolean; error?: string }> {
  if (!isRealElectronHost(hostOverride)) {
    return { ok: false, cancelled: false, error: t('errHostDisconnected') }
  }
  const res = await cancelRuntimeTask(taskId, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      cancelled: false,
      error: t('errCancelFailed', { error: resolveErrorMessage(res, t('errHostDisconnected')) })
    }
  }
  return { ok: true, cancelled: res.data?.cancelled === true }
}

/** 处理单个视频文件 */
export async function processVideoFile(
  file: Pick<RealVideoFileItem, 'path'>,
  settings: VideoProcessSettings,
  extensions: VideoExtensionsSupport,
  reserved: Set<string>,
  batchTag: string,
  options: {
    taskId?: string
    hostOverride?: unknown
    authorizedOutputDirs?: readonly string[]
    deniedDirs?: Set<string>
  } = {}
): Promise<VideoProcessOutcome> {
  if (!isRealElectronHost(options.hostOverride)) {
    return { status: 'failed', error: t('errHostDisconnected') }
  }
  const task = getVideoTask(settings.taskId)
  const ext = resolveOutputFormat(task, settings.format)
  if (!ext) {
    return { status: 'failed', error: t('errUnsupportedFormat', { title: task.title, format: settings.format }) }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(file.path)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }
  const customOutDir = settings.outputDir?.trim() || ''
  if (customOutDir && FORBIDDEN_TARGET_PATTERN.test(customOutDir)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }

  const targetDir = customOutDir || splitPath(file.path).dir
  const skipExistsProbe =
    options.authorizedOutputDirs !== undefined &&
    !customOutDir &&
    !isVideoDirAuthorized(targetDir, options.authorizedOutputDirs)

  let outputPath: string
  try {
    outputPath = await chooseOutputPath(file.path, ext, reserved, batchTag, options.hostOverride, {
      ...(customOutDir ? { outputDir: customOutDir } : {}),
      skipExistsProbe,
      deniedDirs: options.deniedDirs
    })
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) }
  }

  const taskId = options.taskId || nextMessageId('video')
  const payload = buildVideoTranscodeRequest(file.path, outputPath, { ...settings, format: ext }, extensions, taskId)
  const runRes = await runMediaTranscodeTask(payload, options.hostOverride)
  if (runRes.status === 'cancelled') return { status: 'cancelled' }
  if (runRes.status === 'failed') {
    const detail = runRes.error === 'EMPTY_OUTPUT' ? 'EMPTY_OUTPUT' : resolveErrorMessage(runRes, t('errHostDisconnected'))
    return { status: 'failed', error: t('errTranscodeFailed', { error: detail }) }
  }
  return { status: 'done', outputPath, outputBytes: runRes.outputBytes, durationMs: runRes.durationMs }
}

/** 顺序批处理视频队列，支持中途实时取消 */
export async function processVideoBatch(
  files: Array<Pick<RealVideoFileItem, 'id' | 'path'>>,
  settings: VideoProcessSettings,
  extensions: VideoExtensionsSupport,
  options: {
    hostOverride?: unknown
    batchTag?: string
    authorizedOutputDirs?: readonly string[]
    onStart?: (id: string, taskId: string) => void
    onItem?: (id: string, outcome: VideoProcessOutcome) => void
    shouldSkip?: (id: string) => boolean
    shouldStop?: () => boolean
  } = {}
): Promise<Map<string, VideoProcessOutcome>> {
  const reserved = new Set<string>()
  const deniedDirs = new Set<string>()
  const batchTag = options.batchTag || makeBatchTag()
  const outcomes = new Map<string, VideoProcessOutcome>()

  for (const file of files) {
    if (options.shouldStop?.()) break
    if (options.shouldSkip?.(file.id)) continue
    const taskId = nextMessageId('video')
    options.onStart?.(file.id, taskId)
    const outcome = await processVideoFile(file, settings, extensions, reserved, batchTag, {
      taskId,
      hostOverride: options.hostOverride,
      authorizedOutputDirs: options.authorizedOutputDirs,
      deniedDirs
    })
    outcomes.set(file.id, outcome)
    options.onItem?.(file.id, outcome)
    if (outcome.status === 'cancelled') break
  }
  return outcomes
}

export function summarizeOutcomes(outcomes: Iterable<VideoProcessOutcome>): VideoBatchSummary {
  const summary: VideoBatchSummary = { total: 0, done: 0, failed: 0, cancelled: 0, outputBytes: 0, firstError: '' }
  for (const outcome of outcomes) {
    summary.total += 1
    if (outcome.status === 'done') {
      summary.done += 1
      summary.outputBytes += outcome.outputBytes
    } else if (outcome.status === 'cancelled') {
      summary.cancelled += 1
    } else {
      summary.failed += 1
      if (!summary.firstError) summary.firstError = outcome.error
    }
  }
  return summary
}

export function isDerivedOutputName(name: string): boolean {
  return DERIVED_OUTPUT_REGEX.test(String(name || ''))
}

export const VIDEO_IMPORT_RULES: FileImportRules = {
  extensions: INPUT_VIDEO_EXTENSIONS,
  excludeFile: (name) => isDerivedOutputName(name),
  forbiddenPath: FORBIDDEN_TARGET_PATTERN
}

export function createVideoImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

let videoItemSeq = 0

export function makeVideoItem(
  id: string,
  filePath: string,
  sizeBytes: number | null,
  parentDirOverride?: string
): RealVideoFileItem {
  const { dir, fileName, ext } = splitPath(filePath)
  return {
    id,
    name: fileName,
    path: filePath,
    parentDir: parentDirOverride ?? dir,
    extension: ext,
    sizeBytes: typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : null
  }
}

export function toVideoItem(file: ImportedFile): RealVideoFileItem {
  videoItemSeq += 1
  return makeVideoItem(`vid-${videoItemSeq}-${file.path}`, file.path, file.sizeBytes, file.parentDir)
}

export async function selectVideoFiles(hostOverride?: unknown): Promise<FileImportResult> {
  return pickFiles(createVideoImportTransport(hostOverride), VIDEO_IMPORT_RULES, {
    title: t('pickFilesTitle'),
    filterName: t('pickFilesFilterName')
  })
}

export async function selectWatermarkImage(hostOverride?: unknown): Promise<FileImportResult> {
  return pickFiles(
    createVideoImportTransport(hostOverride),
    { extensions: ['.png', '.jpg', '.jpeg', '.webp'], forbiddenPath: FORBIDDEN_TARGET_PATTERN },
    { title: t('pickWatermarkTitle'), filterName: t('pickWatermarkFilter'), multiple: false }
  )
}

function emptyVideoImport(canceled: boolean, error?: string): FileImportResult {
  return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled, ...(error ? { error } : {}) }
}

export async function pickVideoFolderWithConfirm(
  transport: FileImportTransport,
  confirmVolumeRoot: (folderPath: string) => Promise<boolean>,
  options: FileImportOptions & { onFolderAuthorized?: (folderPath: string) => void } = {}
): Promise<FileImportResult> {
  const picked = await pickFolder(transport, { title: t('pickFolderTitle') })
  if (options.signal?.aborted || picked.canceled) return emptyVideoImport(true)
  if (picked.error || !picked.folderPath) {
    return emptyVideoImport(false, resolveErrorMessage(picked, t('noFolderSelected')))
  }
  if (isVolumeRoot(picked.folderPath) && (!(await confirmVolumeRoot(picked.folderPath)) || options.signal?.aborted)) {
    return emptyVideoImport(true)
  }
  options.onFolderAuthorized?.(picked.folderPath)
  return collectFolderFiles(transport, picked.folderPath, VIDEO_IMPORT_RULES, options)
}

export async function revealVideoInFolder(
  file: Pick<RealVideoFileItem, 'path' | 'result'>,
  hostOverride?: unknown
): Promise<'output' | 'source' | 'failed'> {
  if (file.result?.status === 'done' && (await showRealItemInFolder(file.result.outputPath, hostOverride))) {
    return 'output'
  }
  if (await showRealItemInFolder(file.path, hostOverride)) return 'source'
  return 'failed'
}
