/**
 * 批量音频转换业务逻辑层（基于宿主 media.probe / media.transcode 薄原语）
 *
 * - 零原生 DLL 依赖，严格走 tool_runtime_capabilities / tool_runtime_ensure / tool_media_probe / tool_media_transcode_run / tool_task_cancel
 * - 决策 7 特性探测门禁：
 *   * audioGainDb / audioFade 仅当宿主 optionalExtensions 包含 'audio-filters' 时才允许展示与发送
 *   * speedFactor 仅当宿主 optionalExtensions 包含 'speed' 时才允许展示与发送
 */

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
import {
  collectFolderFiles,
  isDirWithinAuthorizedDirs,
  isVolumeRoot,
  joinOutputDirAndName,
  normalizeDirForPrefix,
  pickAuthorizedOutputDir,
  pickFolder,
  probeFileExistsState,
  type FileImportOptions,
  type FileImportResult,
  type FileImportRules,
  type FileImportTransport,
  type ImportedFile
} from './file-import.js'
import { resolveErrorMessage } from './error-i18n.js'
import { t } from './i18n.js'

export { formatBytes, isRealElectronHost }

export const MEDIA_PROBE_PRIMITIVE_ID = 'media.probe' as const
export const MEDIA_TRANSCODE_PRIMITIVE_ID = 'media.transcode' as const
export const OUTPUT_SUFFIX = '_audio'

export const FORBIDDEN_TARGET_PATTERN =
  /(?:^|[\\/])Windows[\\/]System32(?:[\\/]|$)|(?:^|[\\/])\.\.(?:[\\/]|$)/i

export const AUDIO_IMPORT_EXTENSIONS = ['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.wma', '.opus', '.aiff'] as const
export const AUDIO_IMPORT_SUPPORTED_TEXT = 'MP3 / FLAC / WAV / AAC / M4A / OGG / WMA / OPUS / AIFF'

export const AUDIO_IMPORT_RULES: FileImportRules = {
  extensions: AUDIO_IMPORT_EXTENSIONS,
  forbiddenPath: FORBIDDEN_TARGET_PATTERN
}

export type AudioContainer = 'mp3' | 'flac' | 'wav' | 'aac' | 'ogg'
export type AudioCodec = 'mp3' | 'flac' | 'pcm' | 'aac' | 'opus'

export interface AudioExtensionsSupport {
  audioFilters: boolean
  speed: boolean
}

export interface AudioCapabilityState {
  probeStatus: ToolCapabilityStatus
  transcodeStatus: ToolCapabilityStatus
  overallStatus: ToolCapabilityStatus
  extensions: AudioExtensionsSupport
  error?: string
}

export interface AudioProbeMetadata {
  displayName: string
  container?: string
  durationSec?: number
  sizeBytes: number
  bitrateBps?: number
  codec?: string
  sampleRateHz?: number
  channels?: number
}

export interface AudioTranscodeSettings {
  container: AudioContainer
  audioBitrateKbps?: number
  audioSampleRateHz?: number
  audioChannels?: number
  /** 仅当 optionalExtensions 包含 'audio-filters' 时生效 */
  audioGainDb?: number
  /** 仅当 optionalExtensions 包含 'audio-filters' 时生效 */
  fadeSec?: number
  /** 仅当 optionalExtensions 包含 'speed' 时生效 */
  speedFactor?: number
  /** 已通过目录选择框获取读写授权的自定义输出目录；未传时默认写回源目录 */
  outputDir?: string
}

export type AudioItemOutcome =
  | { status: 'done'; outputPath: string; outputBytes: number; durationMs: number }
  | { status: 'cancelled' }
  | { status: 'failed'; error: string }

export interface RealAudioFileItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  sizeBytes: number | null
  probe?: AudioProbeMetadata
  outcome?: AudioItemOutcome
  progressPercent?: number
}

export interface AudioBatchResult {
  completed: number
  failed: number
  cancelled: number
  outputs: string[]
  errors: string[]
}

const CONTAINER_CODEC_MAP: Readonly<Record<AudioContainer, AudioCodec>> = {
  mp3: 'mp3',
  flac: 'flac',
  wav: 'pcm',
  aac: 'aac',
  ogg: 'opus'
}

function splitAudioPath(filePath: string): { dirWithSep: string; dir: string; fileName: string; base: string; ext: string } {
  const sepIdx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  const dirWithSep = sepIdx >= 0 ? filePath.slice(0, sepIdx + 1) : ''
  const dir = sepIdx >= 0 ? filePath.slice(0, sepIdx) : ''
  const fileName = sepIdx >= 0 ? filePath.slice(sepIdx + 1) : filePath
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : '.mp3'
  return { dirWithSep, dir: /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir, fileName, base, ext }
}

export function fileNameOf(filePath: string): string {
  return splitAudioPath(filePath).fileName
}

export function formatDuration(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return t('durationUnknown')
  const total = Math.round(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

/** 探测宿主 media.probe 与 media.transcode 能力及 optionalExtensions */
export async function probeAudioCapabilities(hostOverride?: unknown): Promise<AudioCapabilityState> {
  if (!isRealElectronHost(hostOverride)) {
    return {
      probeStatus: 'unsupported',
      transcodeStatus: 'unsupported',
      overallStatus: 'unsupported',
      extensions: { audioFilters: false, speed: false },
      error: t('errHostDisconnected')
    }
  }
  const res = await queryRuntimeCapabilities(hostOverride)
  if (!res.ok || !res.data) {
    return {
      probeStatus: 'unsupported',
      transcodeStatus: 'unsupported',
      overallStatus: 'unsupported',
      extensions: { audioFilters: false, speed: false },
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
      audioFilters: hasCapabilityExtension(res.data, MEDIA_TRANSCODE_PRIMITIVE_ID, 'audio-filters'),
      speed: hasCapabilityExtension(res.data, MEDIA_TRANSCODE_PRIMITIVE_ID, 'speed')
    }
  }
}

/** 按需下载并准备音频引擎组件（tool_runtime_ensure） */
export async function ensureAudioEngine(
  hostOverride?: unknown
): Promise<{ ok: boolean; status: ToolCapabilityStatus; provisioned: boolean; message: string }> {
  if (!isRealElectronHost(hostOverride)) {
    return { ok: false, status: 'unsupported', provisioned: false, message: t('errHostDisconnected') }
  }
  const result = await ensureRuntimeCapabilities([MEDIA_PROBE_PRIMITIVE_ID, MEDIA_TRANSCODE_PRIMITIVE_ID], hostOverride)
  if (!result.ok) {
    const errText = resolveErrorMessage(result, result.status || t('errHostDisconnected'))
    return {
      ok: false,
      status: result.status,
      provisioned: result.provisioned,
      message: t('errProvisionFailed', { error: errText })
    }
  }
  return { ok: true, status: 'ready', provisioned: result.provisioned, message: t('msgProvisionSuccess') }
}

/** 探测单文件或多文件音频元数据（tool_media_probe） */
export async function probeAudioFiles(
  filePaths: readonly string[],
  hostOverride?: unknown
): Promise<{ ok: boolean; items: AudioProbeMetadata[]; error?: string }> {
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
  const items: AudioProbeMetadata[] = rawItems.map((raw) => {
    const item = asRecord(raw) ?? {}
    const streams = Array.isArray(item.streams) ? item.streams : []
    const audioStream = streams.map(asRecord).find((s) => s?.kind === 'audio') ?? null
    const durationSec = typeof item.durationSec === 'number' && Number.isFinite(item.durationSec) ? item.durationSec : undefined
    const sizeBytes = typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes) && item.sizeBytes >= 0 ? item.sizeBytes : 0
    const bitrateBps = typeof item.bitrateBps === 'number' && Number.isFinite(item.bitrateBps) ? item.bitrateBps : undefined
    const sampleRateHz =
      typeof audioStream?.sampleRateHz === 'number' && Number.isFinite(audioStream.sampleRateHz)
        ? audioStream.sampleRateHz
        : undefined
    const channels =
      typeof audioStream?.channels === 'number' && Number.isFinite(audioStream.channels)
        ? audioStream.channels
        : undefined
    return {
      displayName: typeof item.displayName === 'string' ? item.displayName : '',
      ...(typeof item.container === 'string' ? { container: item.container } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      sizeBytes,
      ...(bitrateBps !== undefined ? { bitrateBps } : {}),
      ...(typeof audioStream?.codec === 'string' ? { codec: audioStream.codec } : {}),
      ...(sampleRateHz !== undefined ? { sampleRateHz } : {}),
      ...(channels !== undefined ? { channels } : {})
    }
  })
  return { ok: true, items }
}

/**
 * 构建 tool_media_transcode_run 请求体。
 * 严格执行决策 7 特性探测门禁：
 * - extensions.audioFilters 为 false 时，绝对不包含 audioGainDb / audioFade 键
 * - extensions.speed 为 false 时，绝对不包含 speedFactor 键
 */
export function buildAudioTranscodeRequest(
  inputPath: string,
  outputPath: string,
  settings: AudioTranscodeSettings,
  extensions: AudioExtensionsSupport,
  options: { taskId?: string; totalDurationSec?: number } = {}
): Record<string, unknown> {
  const codec = CONTAINER_CODEC_MAP[settings.container]
  const isLossless = settings.container === 'flac' || settings.container === 'wav'

  const payload: Record<string, unknown> = {
    ...(options.taskId ? { taskId: options.taskId } : {}),
    input: { path: inputPath },
    output: { path: outputPath },
    overwrite: false,
    container: settings.container,
    audioCodec: codec,
    extractAudioOnly: true
  }

  if (!isLossless && typeof settings.audioBitrateKbps === 'number' && Number.isFinite(settings.audioBitrateKbps) && settings.audioBitrateKbps > 0) {
    payload.audioBitrateKbps = Math.round(settings.audioBitrateKbps)
  }
  if (typeof settings.audioSampleRateHz === 'number' && Number.isFinite(settings.audioSampleRateHz) && settings.audioSampleRateHz > 0) {
    payload.audioSampleRateHz = Math.round(settings.audioSampleRateHz)
  }
  if (typeof settings.audioChannels === 'number' && Number.isInteger(settings.audioChannels) && settings.audioChannels >= 1) {
    payload.audioChannels = settings.audioChannels
  }

  // 严格门禁：仅当宿主声明支持 'audio-filters' 时发送音频增益与淡入淡出字段
  if (extensions.audioFilters) {
    if (typeof settings.audioGainDb === 'number' && Number.isFinite(settings.audioGainDb) && settings.audioGainDb !== 0) {
      payload.audioGainDb = settings.audioGainDb
    }
    if (typeof settings.fadeSec === 'number' && Number.isFinite(settings.fadeSec) && settings.fadeSec > 0) {
      payload.audioFade = {
        fadeInSec: settings.fadeSec,
        fadeOutSec: settings.fadeSec,
        ...(typeof options.totalDurationSec === 'number' && options.totalDurationSec > 0
          ? { totalDurationSec: options.totalDurationSec }
          : {})
      }
    }
  }

  // 严格门禁：仅当宿主声明支持 'speed' 时发送变速字段
  if (extensions.speed) {
    if (typeof settings.speedFactor === 'number' && Number.isFinite(settings.speedFactor) && settings.speedFactor > 0 && settings.speedFactor !== 1) {
      payload.speedFactor = settings.speedFactor
    }
  }

  return payload
}

/** 判断目标目录是否位于已授权目录列表（自身或其子目录）内 */
export function isAudioDirAuthorized(targetDir: string, authorizedDirs: readonly string[]): boolean {
  return isDirWithinAuthorizedDirs(targetDir, authorizedDirs)
}

async function checkFileExists(filePath: string, hostOverride?: unknown): Promise<'exists' | 'missing' | 'denied' | 'unknown'> {
  return probeFileExistsState((method, params) => callHostTransport<unknown>(method, params, hostOverride), filePath)
}

export async function chooseAudioOutputPath(
  sourcePath: string,
  ext: AudioContainer,
  reserved: Set<string>,
  hostOverride?: unknown,
  options: { outputDir?: string; skipExistsProbe?: boolean; deniedDirs?: Set<string> } = {}
): Promise<string> {
  const { dirWithSep, dir, base } = splitAudioPath(sourcePath)
  const fallbackSep = sourcePath.includes('/') && !sourcePath.includes('\\') ? '/' : '\\'
  const customOutDir = options.outputDir?.trim() || ''
  const targetDir = customOutDir || dir
  const dirKey = normalizeDirForPrefix(targetDir)
  const buildCandidate = (suffix: string) => {
    const fileName = `${base}${suffix}.${ext}`
    return customOutDir ? joinOutputDirAndName(customOutDir, fileName, fallbackSep) : `${dirWithSep}${fileName}`
  }

  const key = (p: string) => p.replace(/\//g, '\\').toLowerCase()
  const sourceKey = key(sourcePath)
  const usable = (candidate: string) => !reserved.has(key(candidate)) && key(candidate) !== sourceKey
  const take = (candidate: string) => {
    reserved.add(key(candidate))
    return candidate
  }

  // 未授权目录或同批次已命中 PERMISSION_DENIED 的目录跳过存在性探测，避免连环刷权错日志
  let canProbe = !options.skipExistsProbe && !(dirKey && options.deniedDirs?.has(dirKey))

  if (canProbe) {
    for (let n = 1; n <= 30; n++) {
      const suffix = n === 1 ? OUTPUT_SUFFIX : `${OUTPUT_SUFFIX}_${n}`
      const candidate = buildCandidate(suffix)
      if (!usable(candidate)) continue
      const state = await checkFileExists(candidate, hostOverride)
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

  const stamp = String(Date.now())
  for (let n = 1; n <= 20; n++) {
    const suffix = n === 1 ? `${OUTPUT_SUFFIX}_${stamp}` : `${OUTPUT_SUFFIX}_${stamp}_${n}`
    const candidate = buildCandidate(suffix)
    if (!usable(candidate)) continue
    if (canProbe) {
      const state = await checkFileExists(candidate, hostOverride)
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

/** 通过 window_show_select_folder_dialog 引导用户选择具备递归读写授权的音频输出目录 */
export async function pickAudioOutputDir(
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

/** 取消正在运行的音频转码任务（tool_task_cancel） */
export async function cancelAudioTask(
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

/** 转换单个音频文件 */
export async function transcodeAudioFile(
  file: Pick<RealAudioFileItem, 'path' | 'probe'>,
  settings: AudioTranscodeSettings,
  extensions: AudioExtensionsSupport,
  reserved: Set<string>,
  options: {
    taskId?: string
    hostOverride?: unknown
    authorizedOutputDirs?: readonly string[]
    deniedDirs?: Set<string>
  } = {}
): Promise<AudioItemOutcome> {
  if (!isRealElectronHost(options.hostOverride)) {
    return { status: 'failed', error: t('errHostDisconnected') }
  }
  if (!(settings.container in CONTAINER_CODEC_MAP)) {
    return { status: 'failed', error: t('errUnsupportedContainer', { format: settings.container }) }
  }
  if (FORBIDDEN_TARGET_PATTERN.test(file.path)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }
  const customOutDir = settings.outputDir?.trim() || ''
  if (customOutDir && FORBIDDEN_TARGET_PATTERN.test(customOutDir)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }

  const targetDir = customOutDir || splitAudioPath(file.path).dir
  const skipExistsProbe =
    options.authorizedOutputDirs !== undefined &&
    !customOutDir &&
    !isAudioDirAuthorized(targetDir, options.authorizedOutputDirs)

  let outputPath: string
  try {
    outputPath = await chooseAudioOutputPath(file.path, settings.container, reserved, options.hostOverride, {
      ...(customOutDir ? { outputDir: customOutDir } : {}),
      skipExistsProbe,
      deniedDirs: options.deniedDirs
    })
  } catch (err) {
    return { status: 'failed', error: err instanceof Error ? err.message : String(err) }
  }

  if (FORBIDDEN_TARGET_PATTERN.test(outputPath)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }

  const taskId = options.taskId || nextMessageId('audio')
  const payload = buildAudioTranscodeRequest(file.path, outputPath, settings, extensions, {
    taskId,
    totalDurationSec: file.probe?.durationSec
  })

  const transcodeRes = await runMediaTranscodeTask(payload, options.hostOverride)
  if (transcodeRes.status === 'cancelled') return { status: 'cancelled' }
  if (transcodeRes.status === 'failed') {
    const reason =
      transcodeRes.error === 'EMPTY_OUTPUT'
        ? 'EMPTY_OUTPUT'
        : resolveErrorMessage(transcodeRes, t('errHostDisconnected'))
    return { status: 'failed', error: t('errTranscodeFailed', { error: reason }) }
  }
  return {
    status: 'done',
    outputPath,
    outputBytes: transcodeRes.outputBytes,
    durationMs: transcodeRes.durationMs
  }
}

/** 批量顺序转换选中音频，支持中途实时取消 */
export async function processAudioBatch(
  files: readonly RealAudioFileItem[],
  settings: AudioTranscodeSettings,
  extensions: AudioExtensionsSupport,
  options: {
    hostOverride?: unknown
    authorizedOutputDirs?: readonly string[]
    shouldSkip?: (id: string) => boolean
    shouldStop?: () => boolean
    onStart?: (id: string, taskId: string) => void
    onDone?: (id: string, outcome: AudioItemOutcome) => void
  } = {}
): Promise<AudioBatchResult> {
  const result: AudioBatchResult = { completed: 0, failed: 0, cancelled: 0, outputs: [], errors: [] }
  const reserved = new Set<string>()
  const deniedDirs = new Set<string>()

  for (const file of files) {
    if (options.shouldStop?.()) break
    if (options.shouldSkip?.(file.id)) continue
    const taskId = nextMessageId('audio')
    options.onStart?.(file.id, taskId)
    const outcome = await transcodeAudioFile(file, settings, extensions, reserved, {
      taskId,
      hostOverride: options.hostOverride,
      authorizedOutputDirs: options.authorizedOutputDirs,
      deniedDirs
    })
    options.onDone?.(file.id, outcome)
    if (outcome.status === 'done') {
      result.completed += 1
      result.outputs.push(outcome.outputPath)
    } else if (outcome.status === 'cancelled') {
      result.cancelled += 1
      break
    } else {
      result.failed += 1
      result.errors.push(`${file.name}: ${outcome.error}`)
    }
  }
  return result
}

export function createAudioImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

export async function pickAudioFolderWithConfirm(
  transport: FileImportTransport,
  confirmVolumeRoot: (folderPath: string) => Promise<boolean>,
  options: FileImportOptions & { onFolderAuthorized?: (folderPath: string) => void } = {}
): Promise<FileImportResult> {
  const folder = await pickFolder(transport, { title: t('pickFolderTitle') })
  if (options.signal?.aborted || folder.canceled) {
    return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
  }
  if (folder.error || !folder.folderPath) {
    return {
      files: [],
      ignored: 0,
      truncated: false,
      failedDirs: [],
      canceled: false,
      error: resolveErrorMessage(folder, t('noFolderSelected'))
    }
  }
  if (isVolumeRoot(folder.folderPath) && (!(await confirmVolumeRoot(folder.folderPath)) || options.signal?.aborted)) {
    return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
  }
  options.onFolderAuthorized?.(folder.folderPath)
  return collectFolderFiles(transport, folder.folderPath, AUDIO_IMPORT_RULES, options)
}

let audioItemSeq = 0

export function makeAudioItem(
  id: string,
  filePath: string,
  sizeBytes: number | null,
  parentDirOverride?: string
): RealAudioFileItem {
  const { dir, fileName, ext } = splitAudioPath(filePath)
  return {
    id,
    name: fileName,
    path: filePath,
    parentDir: parentDirOverride ?? dir,
    extension: ext,
    sizeBytes: typeof sizeBytes === 'number' && Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : null
  }
}

export function toAudioItem(file: ImportedFile): RealAudioFileItem {
  audioItemSeq += 1
  return makeAudioItem(`aud-${audioItemSeq}-${file.path}`, file.path, file.sizeBytes, file.parentDir)
}

export async function openAudioFileLocation(fullPath: string, hostOverride?: unknown): Promise<boolean> {
  if (!fullPath) return false
  return showRealItemInFolder(fullPath, hostOverride)
}
