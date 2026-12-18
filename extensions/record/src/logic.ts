/**
 * 屏幕录制业务逻辑层（Wave 3 薄原语域：media.capture / media.probe / media.transcode）
 *
 * - 全部经由宿主标准薄原语 IPC 执行，零原生扩展依赖
 * - 支持全屏、指定窗口、自定义区域三模式，以及交互式遮罩与悬浮控制条（controls.interactive）
 * - 支持暂停/继续、系统音频回采与麦克风开关、MP4 / WebM / GIF 输出
 * - 支持录制后媒体探测（tool_media_probe）、二次转码/裁切（tool_media_transcode_run）、任务取消（tool_task_cancel）与引擎按需准备（tool_runtime_ensure）
 */

import { getLocale, LocalStorage } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'
import {
  asRecord,
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  getRealSystemPath,
  hasCapabilityExtension,
  nextMessageId,
  openRealPath,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  subscribeRuntimeProgress,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'

export {
  formatBytes,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  findCapability,
  hasCapabilityExtension,
  subscribeRuntimeProgress,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export type RecordMode = 'fullscreen' | 'window' | 'region'
export type RecordFps = '15' | '30' | '60'
export type RecordFormat = 'mp4' | 'webm' | 'gif'
export type RecordCountdownSec = 0 | 3 | 5
/** 录制画面鼠标特效三档：关闭 / 仅点击特效 / 光圈 + 点击特效 */
export type RecordCursorFx = 'off' | 'clicks' | 'all'
/** 宿主 tool_media_capture_start 的 cursorEffects 参数结构 */
export interface RecordCursorEffectsParam {
  highlight: boolean
  clicks: boolean
}
export type RecordStartState = 'selecting' | 'armed' | 'recording'
export type RecordSessionState =
  | 'selecting'
  | 'armed'
  | 'countdown'
  | 'recording'
  | 'paused'
  | 'finalizing'
  | 'completed'
  | 'cancelled'
  | 'failed'
export type RecordProgressPhase =
  | 'provisioning'
  | 'running'
  | 'finalizing'
  | 'completed'
  | 'cancelled'
  | 'failed'

export const RECORD_FPS_OPTIONS: ReadonlyArray<{ value: RecordFps; label: string }> = [
  { value: '30', label: '30 FPS' },
  { value: '15', label: '15 FPS' },
  { value: '60', label: '60 FPS' }
]

export const RECORD_MODE_VALUES: readonly RecordMode[] = ['fullscreen', 'window', 'region']
export const RECORD_FORMAT_VALUES: readonly RecordFormat[] = ['mp4', 'webm', 'gif']
export const RECORD_COUNTDOWN_VALUES: readonly RecordCountdownSec[] = [0, 3, 5]
export const RECORD_CURSOR_FX_VALUES: readonly RecordCursorFx[] = ['off', 'clicks', 'all']
/** 鼠标特效默认档位：光圈 + 点击特效 */
export const DEFAULT_RECORD_CURSOR_FX: RecordCursorFx = 'all'
/** media.capture 声明支持鼠标特效的可选扩展名（能力探测，不依赖宿主版本号） */
export const CURSOR_EFFECTS_EXTENSION = 'cursor-effects'
export const ACTIVE_RECORD_STATES: readonly RecordSessionState[] = [
  'selecting',
  'armed',
  'countdown',
  'recording',
  'paused',
  'finalizing'
]
const ALL_RECORD_SESSION_STATES: readonly RecordSessionState[] = [
  ...ACTIVE_RECORD_STATES,
  'completed',
  'cancelled',
  'failed'
]
const ALL_RECORD_PROGRESS_PHASES: readonly RecordProgressPhase[] = [
  'provisioning',
  'running',
  'finalizing',
  'completed',
  'cancelled',
  'failed'
]
const VALID_START_STATES: readonly RecordStartState[] = ['selecting', 'armed', 'recording']

export function isActiveRecordState(state: RecordSessionState | null | undefined): boolean {
  return Boolean(state && ACTIVE_RECORD_STATES.includes(state))
}

export function getRecordModeOptions(): ReadonlyArray<{ value: RecordMode; label: string }> {
  return [
    { value: 'fullscreen', label: t('modeFullscreen') },
    { value: 'window', label: t('modeWindow') },
    { value: 'region', label: t('modeRegion') }
  ]
}

export function getRecordFormatOptions(): ReadonlyArray<{ value: RecordFormat; label: string }> {
  return [
    { value: 'mp4', label: t('formatMp4') },
    { value: 'webm', label: t('formatWebm') },
    { value: 'gif', label: t('formatGif') }
  ]
}

export function getRecordCountdownOptions(): ReadonlyArray<{ value: string; label: string }> {
  return [
    { value: '0', label: t('countdownOff') },
    { value: '3', label: t('countdown3s') },
    { value: '5', label: t('countdown5s') }
  ]
}

export function getRecordCursorFxOptions(): ReadonlyArray<{ value: RecordCursorFx; label: string }> {
  return [
    { value: 'off', label: t('cursorFxOff') },
    { value: 'clicks', label: t('cursorFxClicks') },
    { value: 'all', label: t('cursorFxAll') }
  ]
}

/** 将宿主稳定错误码映射为当前语言的鼠标特效未生效原因（未知码返回通用原因） */
export function getCursorFxErrorReason(code: unknown): string {
  const key = typeof code === 'string' ? code.trim().toUpperCase() : ''
  switch (key) {
    case 'CURSOR_FX_HELPER_MISSING':
      return t('cursorFxReasonHelperMissing')
    case 'CURSOR_FX_TRACKER_FAILED':
      return t('cursorFxReasonTrackerFailed')
    case 'CURSOR_FX_TRACKER_EXITED':
      return t('cursorFxReasonTrackerExited')
    case 'CURSOR_FX_COMPOSITOR_UNSUPPORTED':
      return t('cursorFxReasonCompositorUnsupported')
    default:
      return t('cursorFxReasonUnknown')
  }
}

/** 组装「本次录制鼠标特效未生效」提示文案 */
export function getCursorFxInactiveMessage(code: unknown): string {
  return t('cursorFxInactiveToast', { reason: getCursorFxErrorReason(code) })
}

export function getRecordModeLabel(mode: RecordMode): string {
  if (mode === 'window') return t('modeWindow')
  if (mode === 'region') return t('modeRegion')
  return t('modeFullscreen')
}

export function getRecordAudioSummary(includeSystemAudio: boolean, includeMicrophone: boolean): string {
  if (includeSystemAudio && includeMicrophone) return t('audioBoth')
  if (includeSystemAudio) return t('audioSystemOnly')
  if (includeMicrophone) return t('audioMicOnly')
  return t('audioMuted')
}

export function getRecordLimitationNote(): string {
  return t('limitationNote')
}

/** 录制专属双语错误码映射表（随当前运行语言实时求值） */
export function getRecordErrorCodeMap(): Readonly<Record<string, string>> {
  return {
    TOOL_BUSY: t('errToolBusy'),
    TOOL_CONCURRENCY_LIMITED: t('errToolConcurrencyLimited'),
    TOOL_INVALID_REQUEST: t('errToolInvalidRequest'),
    TOOL_PATH_DENIED: t('errToolPathDenied'),
    TOOL_TASK_NOT_FOUND: t('errToolTaskNotFound'),
    TOOL_CAPABILITY_UNSUPPORTED: t('errToolCapabilityUnsupported'),
    TOOL_BINARY_UNAVAILABLE: t('errToolBinaryUnavailable'),
    TOOL_EXECUTION_FAILED: t('errToolExecutionFailed')
  }
}

export const RECORDINGS_FOLDER_NAME = 'ZTools_Recordings'
/** 经目录选择框授权（宿主持久化递归读写授权）的保存目录持久化键 */
export const SAVE_DIR_STORAGE_KEY = 'record_save_dir_v1'
/** 录制时是否自动隐藏 ZTools 主窗口的持久化键（默认 true） */
export const HIDE_WINDOW_STORAGE_KEY = 'record_hide_window_v1'
/** 开始前倒计时秒数的持久化键（允许 0 | 3 | 5，默认 0） */
export const COUNTDOWN_STORAGE_KEY = 'record_countdown_v1'
/** 录制画面鼠标特效档位的持久化键（允许 off | clicks | all，默认 all） */
export const CURSOR_FX_STORAGE_KEY = 'record_cursor_fx_v1'

/** 读取上次经目录选择框授权的保存目录（无宿主存储或未设置时返回空串） */
export async function loadSavedRecordDir(): Promise<string> {
  try {
    const dir = await LocalStorage.getItem<unknown>(SAVE_DIR_STORAGE_KEY)
    return typeof dir === 'string' ? dir.trim() : ''
  } catch (err) {
    void err
    return ''
  }
}

/** 持久化经目录选择框授权的保存目录；传空串则清除 */
export async function persistRecordDir(dir: string): Promise<void> {
  const value = String(dir || '').trim()
  try {
    if (value) await LocalStorage.setItem(SAVE_DIR_STORAGE_KEY, value)
    else await LocalStorage.removeItem(SAVE_DIR_STORAGE_KEY)
  } catch (err) {
    // 存储不可用仅影响下次启动的目录记忆，不阻断本次录制
    void err
  }
}

/** 读取「录制时隐藏 ZTools 窗口」配置（默认 true） */
export async function loadHideWindowSetting(): Promise<boolean> {
  try {
    const raw = await LocalStorage.getItem<unknown>(HIDE_WINDOW_STORAGE_KEY)
    if (typeof raw === 'boolean') return raw
    if (raw === 'false' || raw === 0) return false
    if (raw === 'true' || raw === 1) return true
    return true
  } catch (err) {
    void err
    return true
  }
}

/** 持久化「录制时隐藏 ZTools 窗口」配置 */
export async function persistHideWindowSetting(hide: boolean): Promise<void> {
  try {
    await LocalStorage.setItem(HIDE_WINDOW_STORAGE_KEY, Boolean(hide))
  } catch (err) {
    void err
  }
}

/** 将未知输入归一化为合法的倒计时秒数（0 | 3 | 5），非法值返回 0 */
export function normalizeCountdownSec(raw: unknown): RecordCountdownSec {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (num === 3 || num === 5) return num
  return 0
}

/** 读取「开始前倒计时」配置（仅允许 0 | 3 | 5，默认 0） */
export async function loadCountdownSetting(): Promise<RecordCountdownSec> {
  try {
    const raw = await LocalStorage.getItem<unknown>(COUNTDOWN_STORAGE_KEY)
    return normalizeCountdownSec(raw)
  } catch (err) {
    void err
    return 0
  }
}

/** 持久化「开始前倒计时」配置 */
export async function persistCountdownSetting(sec: RecordCountdownSec): Promise<void> {
  try {
    await LocalStorage.setItem(COUNTDOWN_STORAGE_KEY, normalizeCountdownSec(sec))
  } catch (err) {
    void err
  }
}

/** 将未知输入归一化为合法的鼠标特效档位，非法值（含 null / undefined / 数字 / 空串）回退默认 all */
export function normalizeCursorFx(raw: unknown): RecordCursorFx {
  if (typeof raw !== 'string') return DEFAULT_RECORD_CURSOR_FX
  const trimmed = raw.trim()
  return (RECORD_CURSOR_FX_VALUES as readonly string[]).includes(trimmed)
    ? (trimmed as RecordCursorFx)
    : DEFAULT_RECORD_CURSOR_FX
}

/** 读取「鼠标特效」档位配置（默认 all） */
export async function loadCursorFxSetting(): Promise<RecordCursorFx> {
  try {
    const raw = await LocalStorage.getItem<unknown>(CURSOR_FX_STORAGE_KEY)
    return normalizeCursorFx(raw)
  } catch (err) {
    void err
    return DEFAULT_RECORD_CURSOR_FX
  }
}

/** 持久化「鼠标特效」档位配置 */
export async function persistCursorFxSetting(fx: RecordCursorFx): Promise<void> {
  try {
    await LocalStorage.setItem(CURSOR_FX_STORAGE_KEY, normalizeCursorFx(fx))
  } catch (err) {
    void err
  }
}

/** 能力探测：宿主 media.capture 声明了 cursor-effects 可选扩展才允许传 cursorEffects（老宿主会拒绝未知字段） */
export function isCursorEffectsSupported(snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined): boolean {
  return hasCapabilityExtension(snapshot, 'media.capture', CURSOR_EFFECTS_EXTENSION)
}

/** 档位映射为宿主 cursorEffects 参数；off 返回 null 表示不传该字段 */
export function buildCursorEffectsParam(fx: unknown): RecordCursorEffectsParam | null {
  const normalized = normalizeCursorFx(fx)
  if (normalized === 'off') return null
  return { highlight: normalized === 'all', clicks: true }
}

const RECORDING_FILE_REGEX = /\.(?:mp4|webm|gif)$/i
const RECORDING_SCAN_LIMIT = 200

export interface CaptureRegion {
  x: number
  y: number
  width: number
  height: number
  scaleFactor: number
}

export interface CaptureSourceItem {
  id: string
  name: string
  kind: 'screen' | 'window'
  displayId?: string
  width: number | null
  height: number | null
  scaleFactor: number
}

export interface RecordedVideoItem {
  id: string
  name: string
  path: string
  extension: string
  sizeBytes: number | null
  modifiedMs: number | null
}

export interface RecordSessionInfo {
  id: string
  taskId: string
  state: RecordSessionState
  mode?: RecordMode
  sourceId?: string
  outputPath: string
  startedAtMs: number | null
  durationMs: number | null
  bytesWritten: number | null
  includeSystemAudio?: boolean
  includeMicrophone?: boolean
  cursorEffectsActive?: boolean
  cursorEffectsError?: string
}

export interface RecordCaptureControls {
  interactive: true
  hideCallerWindow?: boolean
  countdownSec?: RecordCountdownSec
}

export interface RecordSessionConfig {
  mode: RecordMode
  sourceId?: string
  region?: CaptureRegion
  fps: RecordFps
  format: RecordFormat
  includeSystemAudio: boolean
  includeMicrophone: boolean
  saveDir?: string
  controls?: RecordCaptureControls
  /** 鼠标特效档位（缺省按默认 all 处理，仅在宿主支持时生效） */
  cursorFx?: RecordCursorFx
  /** 宿主是否声明 media.capture 的 cursor-effects 扩展；非 true 时绝不传 cursorEffects */
  cursorEffectsSupported?: boolean
}

export interface RecordActionResult {
  ok: boolean
  sessionId: string
  taskId: string
  state?: RecordStartState
  message: string
  saveDir: string
  outputPath?: string
  error?: string
  errorCode?: string
}

export interface RecordPauseResumeResult {
  ok: boolean
  taskId: string
  state?: 'recording' | 'paused'
  durationMs?: number
  message: string
  error?: string
  errorCode?: string
}

export interface RecordStopResult {
  ok: boolean
  message: string
  outputPath?: string
  sizeBytes?: number
  durationMs?: number
  error?: string
}

export interface RecordStatusResult {
  ok: boolean
  recording: boolean
  sessions: RecordSessionInfo[]
  error?: string
}

export interface RecordProgressEvent {
  taskId: string
  primitiveId?: string
  phase: RecordProgressPhase
  captureState?: RecordSessionState
  durationMs?: number
  outputPath?: string
  outputBytes?: number
  includeSystemAudio?: boolean
  includeMicrophone?: boolean
  message?: string
  errorCode?: string
  cursorEffectsActive?: boolean
  cursorEffectsError?: string
}

export interface RecordProbeSummary {
  ok: boolean
  filePath: string
  container: string | null
  durationSec: number | null
  sizeBytes: number | null
  width: number | null
  height: number | null
  frameRate: number | null
  videoCodec: string | null
  audioCodec: string | null
  error?: string
}

export interface RecordTranscodeOptions {
  inputPath: string
  container: RecordFormat
  trimStartSec?: number
  trimDurationSec?: number
  crop?: { x: number; y: number; width: number; height: number }
  speedFactor?: number
  capabilities?: ToolRuntimeCapabilitiesSnapshot | null
}

export interface RecordTranscodeResult {
  ok: boolean
  taskId: string
  outputPath?: string
  outputBytes?: number
  durationMs?: number
  error?: string
}

export interface RecordingListResult {
  files: RecordedVideoItem[]
  partial: boolean
  missing: boolean
  error?: string
}

export interface RecordWorkspaceSnapshot {
  saveDir: string
  recordings: RecordedVideoItem[]
  partial: boolean
  missing: boolean
  listError?: string
  isRecording: boolean | null
  sessions: RecordSessionInfo[]
  statusError?: string
  sources: CaptureSourceItem[]
  sourcesError?: string
  capabilities: ToolRuntimeCapabilitiesSnapshot | null
  captureStatus: ToolCapabilityStatus | 'unknown'
  transcodeStatus: ToolCapabilityStatus | 'unknown'
  capabilitiesError?: string
}

let activeSessionId = ''
let activeTaskId = ''
let recordOpInFlight = false

export function resetRecordRuntimeState(): void {
  activeSessionId = ''
  activeTaskId = ''
  recordOpInFlight = false
}

export function getActiveTaskId(): string {
  return activeTaskId
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isWindowsStylePath(p: string): boolean {
  return /^[A-Za-z]:/.test(p) || p.startsWith('\\\\') || (p.includes('\\') && !p.includes('/'))
}

function trimTrailingSeparators(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '')
  return trimmed || p
}

function joinPath(dir: string, name: string): string {
  const sep = isWindowsStylePath(dir) ? '\\' : '/'
  return `${trimTrailingSeparators(dir)}${sep}${name}`
}

function comparablePath(p: string): string {
  const stripped = trimTrailingSeparators(String(p || '').trim())
  return isWindowsStylePath(stripped) ? stripped.replace(/\//g, '\\').toLowerCase() : stripped
}

function parentDirOf(p: string): string {
  const stripped = trimTrailingSeparators(String(p || ''))
  const idx = Math.max(stripped.lastIndexOf('/'), stripped.lastIndexOf('\\'))
  return idx > 0 ? stripped.slice(0, idx) : ''
}

function baseNameOf(p: string): string {
  return String(p || '').split(/[\\/]/).pop() || ''
}

function toEpochMs(raw: unknown): number | null {
  let n: number
  if (typeof raw === 'number') {
    n = raw
  } else if (typeof raw === 'string' && raw.trim()) {
    const text = raw.trim()
    n = /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : Date.parse(text)
  } else {
    return null
  }
  if (!Number.isFinite(n) || n <= 0) return null
  return n > 1e11 ? Math.round(n) : Math.round(n * 1000)
}

/** 安全解析非空有限数值，避免 null / undefined / 空字符串被 Number() 误转为 0 */
function parseFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatRecordTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return t('timeUnknown')
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatDurationSec(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return t('unknownValue')
  const total = Math.round(sec)
  const mins = Math.floor(total / 60)
  const secs = total % 60
  return mins > 0 ? `${mins}m ${pad2(secs)}s` : `${secs}s`
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return t('unknownValue')
  return formatDurationSec(ms / 1000)
}

export function resolveRecordingsDir(videosDir: string): string {
  const dir = String(videosDir || '').trim()
  return dir ? joinPath(dir, RECORDINGS_FOLDER_NAME) : ''
}

export function validateCaptureRegion(region: CaptureRegion | undefined): region is CaptureRegion {
  if (!region || typeof region !== 'object') return false
  return (
    Number.isFinite(region.x) &&
    region.x >= 0 &&
    Number.isFinite(region.y) &&
    region.y >= 0 &&
    Number.isFinite(region.width) &&
    region.width > 0 &&
    Number.isFinite(region.height) &&
    region.height > 0 &&
    Number.isFinite(region.scaleFactor) &&
    region.scaleFactor > 0
  )
}

export function buildRecordingOutputPath(saveDir: string, format: RecordFormat, now: Date = new Date()): string {
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  const fileName = `recording_${stamp}.${format}`
  return saveDir ? joinPath(saveDir, fileName) : fileName
}

export function buildTranscodeOutputPath(inputPath: string, container: RecordFormat, suffix = 'export', now: Date = new Date()): string {
  const dir = parentDirOf(inputPath)
  const name = baseNameOf(inputPath)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const stamp = `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  const outName = `${stem}_${suffix}_${stamp}.${container}`
  return dir ? joinPath(dir, outName) : outName
}

function readOptionalNonEmptyString(rec: Record<string, unknown>, key: string): string | undefined {
  const value = rec[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readOptionalBoolean(rec: Record<string, unknown>, key: string): boolean | undefined {
  const value = rec[key]
  return typeof value === 'boolean' ? value : undefined
}

function parseSessionState(raw: unknown): RecordSessionState | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return (ALL_RECORD_SESSION_STATES as readonly string[]).includes(trimmed)
    ? (trimmed as RecordSessionState)
    : undefined
}

function parseProgressPhase(raw: unknown): RecordProgressPhase | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return (ALL_RECORD_PROGRESS_PHASES as readonly string[]).includes(trimmed)
    ? (trimmed as RecordProgressPhase)
    : undefined
}

/** 类型安全解析 subscribeRuntimeProgress 推送的录屏进度事件（零显式 any） */
export function parseRecordProgressEvent(raw: unknown): RecordProgressEvent | null {
  const outer = asRecord(raw)
  if (!outer) return null
  const rec = asRecord(outer.payload) ?? outer
  const taskId = readOptionalNonEmptyString(rec, 'taskId')
  const phase = parseProgressPhase(rec.phase)
  if (!taskId || !phase) return null

  const primitiveId = readOptionalNonEmptyString(rec, 'primitiveId')
  const captureState = parseSessionState(rec.captureState)
  const durationVal = parseFiniteNumber(rec.durationMs)
  const outputBytesVal = parseFiniteNumber(rec.outputBytes)
  const outputPath = readOptionalNonEmptyString(rec, 'outputPath')
  const includeSystemAudio = readOptionalBoolean(rec, 'includeSystemAudio')
  const includeMicrophone = readOptionalBoolean(rec, 'includeMicrophone')
  const message = readOptionalNonEmptyString(rec, 'message')
  const errorCode = readOptionalNonEmptyString(rec, 'errorCode')
  const cursorEffectsActive = readOptionalBoolean(rec, 'cursorEffectsActive')
  const cursorEffectsError = readOptionalNonEmptyString(rec, 'cursorEffectsError')

  return {
    taskId,
    phase,
    ...(primitiveId ? { primitiveId } : {}),
    ...(captureState ? { captureState } : {}),
    ...(durationVal !== null && durationVal >= 0 ? { durationMs: Math.round(durationVal) } : {}),
    ...(outputPath ? { outputPath } : {}),
    ...(outputBytesVal !== null && outputBytesVal >= 0 ? { outputBytes: Math.round(outputBytesVal) } : {}),
    ...(includeSystemAudio !== undefined ? { includeSystemAudio } : {}),
    ...(includeMicrophone !== undefined ? { includeMicrophone } : {}),
    ...(message ? { message } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(cursorEffectsActive !== undefined ? { cursorEffectsActive } : {}),
    ...(cursorEffectsError ? { cursorEffectsError } : {})
  }
}

/** 枚举宿主采集源（屏幕与窗口） */
export async function fetchCaptureSources(
  hostOverride?: unknown
): Promise<{ ok: boolean; sources: CaptureSourceItem[]; error?: string }> {
  const res = await callHostTransport<unknown>(
    'tool_media_capture_sources',
    { includeScreens: true, includeWindows: true },
    hostOverride
  )
  if (!res.ok) {
    return {
      ok: false,
      sources: [],
      error: resolveErrorMessage(res, t('hostCallFailed', { method: 'tool_media_capture_sources' }), getRecordErrorCodeMap())
    }
  }
  const rec = asRecord(res.data)
  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(rec?.sources)
      ? rec.sources
      : null
  if (!rawList) {
    return { ok: false, sources: [], error: t('hostInvalidResult', { method: 'tool_media_capture_sources' }) }
  }
  const sources: CaptureSourceItem[] = []
  for (const raw of rawList) {
    const s = asRecord(raw)
    if (!s) continue
    const id = typeof s.id === 'string' ? s.id.trim() : typeof s.sourceId === 'string' ? s.sourceId.trim() : ''
    if (!id) continue
    const rawKind = String(s.kind ?? s.type ?? '').toLowerCase()
    const kind: 'screen' | 'window' = rawKind === 'window' || id.startsWith('window:') ? 'window' : 'screen'
    const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : id
    const bounds = asRecord(s.bounds)
    const widthVal = parseFiniteNumber(s.width ?? bounds?.width)
    const heightVal = parseFiniteNumber(s.height ?? bounds?.height)
    const scaleVal = parseFiniteNumber(s.scaleFactor)
    sources.push({
      id,
      name,
      kind,
      ...(typeof s.displayId === 'string' && s.displayId.trim() ? { displayId: s.displayId.trim() } : {}),
      width: widthVal !== null && widthVal > 0 ? Math.round(widthVal) : null,
      height: heightVal !== null && heightVal > 0 ? Math.round(heightVal) : null,
      scaleFactor: scaleVal !== null && scaleVal > 0 ? scaleVal : 1
    })
  }
  return { ok: true, sources }
}

/** 按需下载并准备录屏与转码所需的薄原语运行组件 */
export async function ensureRecordEngines(
  hostOverride?: unknown
): Promise<{ ok: boolean; provisioned: string[]; error?: string }> {
  const required = ['media.capture', 'media.probe', 'media.transcode'] as const
  const provisioned: string[] = []
  for (const primitiveId of required) {
    const res = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        provisioned,
        error: resolveErrorMessage(res, t('ensureFailedTitle'), getRecordErrorCodeMap())
      }
    }
    if (res.data?.status === 'unsupported') {
      return {
        ok: false,
        provisioned,
        error: t('statusUnsupported')
      }
    }
    if (res.data?.provisioned) provisioned.push(primitiveId)
  }
  return { ok: true, provisioned }
}

/** 解析活动录制会话列表：将 selecting/armed/countdown/recording/paused/finalizing 均视为活动态 */
export function parseSessions(raw: unknown): RecordSessionInfo[] {
  if (!Array.isArray(raw)) return []
  const out: RecordSessionInfo[] = []
  for (const item of raw) {
    const s = asRecord(item)
    if (!s) continue
    const taskId = String(s.taskId ?? s.sessionId ?? s.id ?? '').trim()
    if (!taskId) continue
    const state = parseSessionState(s.state ?? 'recording')
    if (!state || !isActiveRecordState(state)) continue
    const rawMode = String(s.mode ?? '')
    const mode: RecordMode | undefined =
      rawMode === 'fullscreen' || rawMode === 'window' || rawMode === 'region' ? rawMode : undefined
    const durationVal = parseFiniteNumber(s.durationMs)
    const bytesVal = parseFiniteNumber(s.bytesWritten)
    const includeSystemAudio = readOptionalBoolean(s, 'includeSystemAudio')
    const includeMicrophone = readOptionalBoolean(s, 'includeMicrophone')
    const cursorEffectsActive = readOptionalBoolean(s, 'cursorEffectsActive')
    const cursorEffectsError = readOptionalNonEmptyString(s, 'cursorEffectsError')
    out.push({
      id: taskId,
      taskId,
      state,
      ...(mode ? { mode } : {}),
      ...(typeof s.sourceId === 'string' && s.sourceId ? { sourceId: s.sourceId } : {}),
      outputPath: typeof s.outputPath === 'string' ? s.outputPath : '',
      startedAtMs: toEpochMs(s.startedAt ?? s.startedAtMs),
      durationMs: durationVal !== null && durationVal >= 0 ? Math.round(durationVal) : null,
      bytesWritten: bytesVal !== null && bytesVal >= 0 ? Math.round(bytesVal) : null,
      ...(includeSystemAudio !== undefined ? { includeSystemAudio } : {}),
      ...(includeMicrophone !== undefined ? { includeMicrophone } : {}),
      ...(cursorEffectsActive !== undefined ? { cursorEffectsActive } : {}),
      ...(cursorEffectsError ? { cursorEffectsError } : {})
    })
  }
  return out
}

/** 向宿主查询当前录制状态（tool_media_capture_status） */
export async function getRecordingStatus(hostOverride?: unknown): Promise<RecordStatusResult> {
  const res = await callHostTransport<unknown>('tool_media_capture_status', {}, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      recording: false,
      sessions: [],
      error: resolveErrorMessage(res, t('hostCallFailed', { method: 'tool_media_capture_status' }), getRecordErrorCodeMap())
    }
  }
  const data = asRecord(res.data)
  if (!data || !Array.isArray(data.sessions)) {
    return { ok: false, recording: false, sessions: [], error: t('hostNoRecordingStatus') }
  }
  const sessions = parseSessions(data.sessions)
  const recording = typeof data.recording === 'boolean' ? data.recording : sessions.length > 0
  if (!recording) {
    activeSessionId = ''
    if (!activeTaskId.startsWith('rec_transcode_')) activeTaskId = ''
  } else if (!sessions.some((s) => s.taskId === activeTaskId)) {
    activeSessionId = sessions[0]?.id || ''
    activeTaskId = sessions[0]?.taskId || activeSessionId
  }
  return { ok: true, recording, sessions }
}

export function isPermissionDeniedResult(res: {
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
}): boolean {
  const code = extractErrorCode(res).toUpperCase()
  const hostCode = extractHostCode(res).toUpperCase()
  if (
    code === 'PERMISSION_DENIED' ||
    code === 'TOOL_PATH_DENIED' ||
    code === 'EACCES' ||
    code === 'EPERM' ||
    hostCode === 'PERMISSION_DENIED' ||
    hostCode === 'TOOL_PATH_DENIED' ||
    hostCode === 'EACCES' ||
    hostCode === 'EPERM'
  ) {
    return true
  }
  const raw = String(res.error || '')
  // i18n-allow: legacy host fallback
  return /\b(?:PERMISSION_DENIED|TOOL_PATH_DENIED|EACCES|EPERM)\b|permission denied|access denied/i.test(raw) || /未由当前窗口授权|路径未授权|拒绝访问/.test(raw)
}

/** 每次列出/刷新录像目录前主动续签 system_get_path('videos') 的 30 分钟结果授权 */
async function refreshVideosDirGrant(fallbackVideosDir: string, hostOverride?: unknown): Promise<string> {
  const fallback = String(fallbackVideosDir || '').trim()
  try {
    const refreshed = String((await getRealSystemPath('videos', hostOverride)) || '').trim()
    if (refreshed) return refreshed
  } catch (err) {
    // 宿主暂不可用或未模拟 system_get_path 时回退已传入路径，后续由实际读取统一汇报错误
    void err
  }
  return fallback
}

async function recordingsDirExists(
  videosDir: string,
  hostOverride?: unknown
): Promise<{ exists: boolean | null; permissionError?: string }> {
  if (!videosDir) return { exists: null }
  const res = await callHostTransport<unknown>('filesystem_get_directory_contents', { path: videosDir }, hostOverride)
  if (!res.ok) {
    if (isPermissionDeniedResult(res)) {
      return {
        exists: null,
        permissionError: resolveErrorMessage(res, t('videosDirPermissionDenied'))
      }
    }
    return { exists: null }
  }
  const filesField = asRecord(res.data)?.files
  const list: unknown[] | null = Array.isArray(res.data) ? res.data : Array.isArray(filesField) ? filesField : null
  if (!list) return { exists: null }
  const target = RECORDINGS_FOLDER_NAME.toLowerCase()
  const exists = list.some((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const e = entry as Record<string, unknown>
    const isDir = Boolean(e.isDirectory ?? e.isDir ?? e.is_dir)
    return isDir && baseNameOf(String(e.name ?? '')).toLowerCase() === target
  })
  return { exists }
}

export async function listRecordingFiles(
  saveDir: string,
  videosDir = '',
  hostOverride?: unknown
): Promise<RecordingListResult> {
  const dir = String(saveDir || '').trim()
  if (!dir) return { files: [], partial: false, missing: false, error: t('noVideosFolder') }

  // 主动续签 system_get_path('videos') 的 30 分钟结果授权，防止缓存的 videosDir 过期后报 PERMISSION_DENIED
  const activeVideosDir = await refreshVideosDirGrant(videosDir, hostOverride)

  if (activeVideosDir && comparablePath(dir) === comparablePath(resolveRecordingsDir(activeVideosDir))) {
    const check = await recordingsDirExists(activeVideosDir, hostOverride)
    if (check.permissionError) {
      return { files: [], partial: false, missing: false, error: check.permissionError }
    }
    if (check.exists === false) return { files: [], partial: false, missing: true }
  }

  const res = await callHostTransport<unknown>(
    'system_search_files',
    { query: `dir:${dir}`, limit: RECORDING_SCAN_LIMIT, sortBy: 'mtime-desc' },
    hostOverride
  )
  if (!res.ok) {
    const fallback = isPermissionDeniedResult(res) ? t('videosDirPermissionDenied') : t('readSaveDirFailed')
    return { files: [], partial: false, missing: false, error: resolveErrorMessage(res, fallback) }
  }
  const data = asRecord(res.data)
  const rawFiles = data?.files
  if (!data || !Array.isArray(rawFiles)) {
    return { files: [], partial: false, missing: false, error: t('unrecognizedDirContent') }
  }

  const dirKey = comparablePath(dir)
  const seen = new Set<string>()
  const files: RecordedVideoItem[] = []
  for (const raw of rawFiles) {
    const f = asRecord(raw)
    if (!f) continue
    const filePath = typeof f.path === 'string' ? f.path.trim() : ''
    if (!filePath) continue
    if (f.is_dir === true || f.isDir === true || f.isDirectory === true) continue
    if (comparablePath(parentDirOf(filePath)) !== dirKey) continue
    const name = typeof f.name === 'string' && f.name ? f.name : baseNameOf(filePath)
    if (!RECORDING_FILE_REGEX.test(name)) continue
    const key = comparablePath(filePath)
    if (seen.has(key)) continue
    seen.add(key)
    const size = parseFiniteNumber(f.size ?? f.sizeBytes)
    const dot = name.lastIndexOf('.')
    files.push({
      id: filePath,
      name,
      path: filePath,
      extension: dot > 0 ? name.slice(dot).toLowerCase() : '',
      sizeBytes: size !== null && size >= 0 ? size : null,
      modifiedMs: toEpochMs(f.mtime ?? f.mtimeMs)
    })
  }

  files.sort((a, b) => {
    if (a.modifiedMs !== null && b.modifiedMs !== null && a.modifiedMs !== b.modifiedMs) return b.modifiedMs - a.modifiedMs
    if (a.modifiedMs === null && b.modifiedMs !== null) return 1
    if (a.modifiedMs !== null && b.modifiedMs === null) return -1
    return b.name.localeCompare(a.name, getLocale())
  })

  const totalMatches = parseFiniteNumber(data.total_matches)
  const partial = data.truncated === true || (totalMatches !== null && totalMatches > rawFiles.length)
  return { files, partial, missing: false }
}

/** 读取保存目录、录制文件、采集源、录制状态与宿主薄原语能力快照 */
export async function fetchRecordWorkspace(
  customSaveDir = '',
  hostOverride?: unknown
): Promise<RecordWorkspaceSnapshot> {
  let videosDir = ''
  try {
    videosDir = await getRealSystemPath('videos', hostOverride)
  } catch (err) {
    void err
    videosDir = ''
  }
  const saveDir = customSaveDir.trim() || resolveRecordingsDir(videosDir)

  const [listing, status, sourcesRes, capsRes] = await Promise.all([
    listRecordingFiles(saveDir, videosDir, hostOverride).catch(
      (err): RecordingListResult => ({ files: [], partial: false, missing: false, error: errorText(err) })
    ),
    getRecordingStatus(hostOverride).catch(
      (err): RecordStatusResult => ({ ok: false, recording: false, sessions: [], error: errorText(err) })
    ),
    fetchCaptureSources(hostOverride).catch(
      (err): { ok: boolean; sources: CaptureSourceItem[]; error?: string } => ({ ok: false, sources: [], error: errorText(err) })
    ),
    queryRuntimeCapabilities(hostOverride).catch(
      (err) => ({ ok: false as const, error: errorText(err) })
    )
  ])

  const capabilities = capsRes.ok && capsRes.data ? capsRes.data : null
  const captureCap = findCapability(capabilities, 'media.capture')
  const transcodeCap = findCapability(capabilities, 'media.transcode')

  return {
    saveDir,
    recordings: listing.files,
    partial: listing.partial,
    missing: listing.missing,
    ...(listing.error ? { listError: listing.error } : {}),
    isRecording: status.ok ? status.recording : null,
    sessions: status.sessions,
    ...(status.ok ? {} : { statusError: resolveErrorMessage(status, t('queryStatusFailed'), getRecordErrorCodeMap()) }),
    sources: sourcesRes.sources,
    ...(sourcesRes.ok ? {} : { sourcesError: sourcesRes.error }),
    capabilities,
    captureStatus: captureCap ? captureCap.status : 'unknown',
    transcodeStatus: transcodeCap ? transcodeCap.status : 'unknown',
    ...(capsRes.ok ? {} : { capabilitiesError: capsRes.error })
  }
}

function failStart(message: string, error: string, saveDir = '', sessionId = '', errorCode?: string): RecordActionResult {
  return {
    ok: false,
    sessionId,
    taskId: '',
    message,
    saveDir,
    error,
    ...(errorCode ? { errorCode } : {})
  }
}

/** 发起屏幕录制（tool_media_capture_start）：支持交互式遮罩控制流（controls.interactive）与非交互直录 */
export async function startScreenRecording(
  config: RecordSessionConfig,
  hostOverride?: unknown
): Promise<RecordActionResult> {
  if (
    !config ||
    !RECORD_MODE_VALUES.includes(config.mode) ||
    !RECORD_FPS_OPTIONS.some((o) => o.value === config.fps) ||
    !RECORD_FORMAT_VALUES.includes(config.format)
  ) {
    return failStart(t('invalidRecordConfig'), 'INVALID_RECORD_CONFIG')
  }
  const isInteractive = config.controls?.interactive === true
  const sourceId = String(config.sourceId || '').trim()
  if (isInteractive) {
    if (config.mode === 'window' && !sourceId) {
      return failStart(t('missingWindowSource'), 'MISSING_CAPTURE_SOURCE')
    }
  } else {
    if (!sourceId) {
      return failStart(t('missingCaptureSource'), 'MISSING_CAPTURE_SOURCE')
    }
    if (config.mode === 'region' && !validateCaptureRegion(config.region)) {
      return failStart(t('invalidRecordConfig'), 'INVALID_REGION_CONFIG')
    }
  }
  if (config.mode === 'region' && config.region && !validateCaptureRegion(config.region)) {
    return failStart(t('invalidRecordConfig'), 'INVALID_REGION_CONFIG')
  }

  const saveDir = String(config.saveDir || '').trim()
  if (!saveDir) {
    return failStart(t('missingSaveDir'), 'MISSING_SAVE_DIR')
  }
  if (recordOpInFlight) return failStart(t('recordBusy'), 'RECORD_BUSY')
  recordOpInFlight = true
  try {
    const status = await getRecordingStatus(hostOverride)
    if (!status.ok) {
      return failStart(t('cannotConfirmStatus', { error: status.error || '' }), status.error || 'RECORD_STATUS_UNKNOWN', saveDir)
    }
    if (status.recording) {
      return failStart(t('alreadyRecording'), 'RECORD_ALREADY_RUNNING', saveDir, status.sessions[0]?.id || '')
    }

    const taskId = nextMessageId('rec_capture')
    const targetPath = buildRecordingOutputPath(saveDir, config.format)
    const params: Record<string, unknown> = {
      taskId,
      mode: config.mode,
      frameRate: Number(config.fps),
      container: config.format,
      includeSystemAudio: Boolean(config.includeSystemAudio),
      includeMicrophone: Boolean(config.includeMicrophone),
      overwrite: false,
      output: { path: targetPath }
    }
    if (sourceId) {
      params.sourceId = sourceId
    }
    if (config.mode === 'region' && config.region) {
      params.region = {
        x: config.region.x,
        y: config.region.y,
        width: config.region.width,
        height: config.region.height,
        scaleFactor: config.region.scaleFactor
      }
    }
    if (isInteractive && config.controls) {
      const controlsPayload: Record<string, unknown> = { interactive: true }
      if (typeof config.controls.hideCallerWindow === 'boolean') {
        controlsPayload.hideCallerWindow = config.controls.hideCallerWindow
      }
      if (config.controls.countdownSec !== undefined) {
        controlsPayload.countdownSec = normalizeCountdownSec(config.controls.countdownSec)
      }
      params.controls = controlsPayload
    }
    // 仅在宿主能力探测明确支持且档位非 off 时附带 cursorEffects，否则绝不传该字段（老宿主拒绝未知字段）
    if (config.cursorEffectsSupported === true) {
      const cursorEffects = buildCursorEffectsParam(config.cursorFx)
      if (cursorEffects) params.cursorEffects = cursorEffects
    }

    const res = await callHostTransport<unknown>('tool_media_capture_start', params, hostOverride)
    if (!res.ok) {
      const msg = resolveErrorMessage(
        res,
        t('hostCallFailed', { method: 'tool_media_capture_start' }),
        getRecordErrorCodeMap()
      )
      return failStart(msg, msg, saveDir, '', res.errorCode)
    }
    const data = asRecord(res.data)
    const returnedTaskId = typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId
    const outputPath = typeof data?.outputPath === 'string' && data.outputPath ? data.outputPath : targetPath
    const rawState = typeof data?.state === 'string' ? data.state.trim() : ''
    const startState: RecordStartState = (VALID_START_STATES as readonly string[]).includes(rawState)
      ? (rawState as RecordStartState)
      : isInteractive && config.mode === 'region'
        ? 'selecting'
        : 'recording'
    activeSessionId = returnedTaskId
    activeTaskId = returnedTaskId

    const messageKey = startState === 'recording' ? 'recordingStarted' : 'recordingOverlayStarted'
    return {
      ok: true,
      sessionId: returnedTaskId,
      taskId: returnedTaskId,
      state: startState,
      message: t(messageKey, {
        mode: getRecordModeLabel(config.mode),
        fps: config.fps,
        format: config.format.toUpperCase()
      }),
      saveDir: parentDirOf(outputPath) || saveDir,
      outputPath
    }
  } catch (err) {
    const msg = errorText(err)
    return failStart(msg, msg, saveDir)
  } finally {
    recordOpInFlight = false
  }
}

async function resolveTargetCaptureTaskId(explicitTaskId?: string, hostOverride?: unknown): Promise<string> {
  const direct = String(explicitTaskId || activeTaskId || activeSessionId || '').trim()
  if (direct) return direct
  const status = await getRecordingStatus(hostOverride)
  if (status.ok && status.sessions.length > 0) {
    return status.sessions[0]!.taskId
  }
  return ''
}

/** 暂停正在进行的屏幕录制（tool_media_capture_pause） */
export async function pauseScreenRecording(
  taskId?: string,
  hostOverride?: unknown
): Promise<RecordPauseResumeResult> {
  if (recordOpInFlight) return { ok: false, taskId: '', message: t('recordBusy'), error: 'RECORD_BUSY' }
  recordOpInFlight = true
  try {
    const targetTaskId = await resolveTargetCaptureTaskId(taskId, hostOverride)
    if (!targetTaskId) {
      return { ok: false, taskId: '', message: t('noActiveTaskToCancel'), error: 'NO_ACTIVE_SESSION' }
    }
    const res = await callHostTransport<unknown>('tool_media_capture_pause', { taskId: targetTaskId }, hostOverride)
    if (!res.ok) {
      const msg = resolveErrorMessage(res, t('pauseFailedTitle'), getRecordErrorCodeMap())
      return {
        ok: false,
        taskId: targetTaskId,
        message: msg,
        error: msg,
        ...(res.errorCode ? { errorCode: res.errorCode } : {})
      }
    }
    const data = asRecord(res.data)
    const returnedTaskId = typeof data?.taskId === 'string' && data.taskId ? data.taskId : targetTaskId
    const duration = parseFiniteNumber(data?.durationMs)
    const state = data?.state === 'recording' ? 'recording' : 'paused'
    activeSessionId = returnedTaskId
    activeTaskId = returnedTaskId
    return {
      ok: true,
      taskId: returnedTaskId,
      state,
      ...(duration !== null && duration >= 0 ? { durationMs: Math.round(duration) } : {}),
      message: t('pausedToastTitle')
    }
  } catch (err) {
    const msg = errorText(err)
    return { ok: false, taskId: String(taskId || ''), message: msg, error: msg }
  } finally {
    recordOpInFlight = false
  }
}

/** 恢复已暂停的屏幕录制（tool_media_capture_resume） */
export async function resumeScreenRecording(
  taskId?: string,
  hostOverride?: unknown
): Promise<RecordPauseResumeResult> {
  if (recordOpInFlight) return { ok: false, taskId: '', message: t('recordBusy'), error: 'RECORD_BUSY' }
  recordOpInFlight = true
  try {
    const targetTaskId = await resolveTargetCaptureTaskId(taskId, hostOverride)
    if (!targetTaskId) {
      return { ok: false, taskId: '', message: t('noActiveTaskToCancel'), error: 'NO_ACTIVE_SESSION' }
    }
    const res = await callHostTransport<unknown>('tool_media_capture_resume', { taskId: targetTaskId }, hostOverride)
    if (!res.ok) {
      const msg = resolveErrorMessage(res, t('resumeFailedTitle'), getRecordErrorCodeMap())
      return {
        ok: false,
        taskId: targetTaskId,
        message: msg,
        error: msg,
        ...(res.errorCode ? { errorCode: res.errorCode } : {})
      }
    }
    const data = asRecord(res.data)
    const returnedTaskId = typeof data?.taskId === 'string' && data.taskId ? data.taskId : targetTaskId
    const duration = parseFiniteNumber(data?.durationMs)
    const state = data?.state === 'paused' ? 'paused' : 'recording'
    activeSessionId = returnedTaskId
    activeTaskId = returnedTaskId
    return {
      ok: true,
      taskId: returnedTaskId,
      state,
      ...(duration !== null && duration >= 0 ? { durationMs: Math.round(duration) } : {}),
      message: t('resumedToastTitle')
    }
  } catch (err) {
    const msg = errorText(err)
    return { ok: false, taskId: String(taskId || ''), message: msg, error: msg }
  } finally {
    recordOpInFlight = false
  }
}

/** 停止录制并优雅封装保存（tool_media_capture_stop） */
export async function stopScreenRecording(hostOverride?: unknown): Promise<RecordStopResult> {
  if (recordOpInFlight) return { ok: false, message: t('recordBusy'), error: 'RECORD_BUSY' }
  recordOpInFlight = true
  try {
    const targetTaskId = await resolveTargetCaptureTaskId(undefined, hostOverride)
    if (!targetTaskId) {
      return { ok: false, message: t('noActiveTaskToCancel'), error: 'NO_ACTIVE_SESSION' }
    }
    const res = await callHostTransport<unknown>('tool_media_capture_stop', { taskId: targetTaskId }, hostOverride)
    if (!res.ok) {
      const msg = resolveErrorMessage(
        res,
        t('hostCallFailed', { method: 'tool_media_capture_stop' }),
        getRecordErrorCodeMap()
      )
      return { ok: false, message: msg, error: msg }
    }
    activeSessionId = ''
    activeTaskId = ''
    const data = asRecord(res.data)
    const outputPath = typeof data?.outputPath === 'string' && data.outputPath ? data.outputPath : undefined
    const size = parseFiniteNumber(data?.outputBytes ?? data?.sizeBytes)
    const duration = parseFiniteNumber(data?.durationMs)
    return {
      ok: true,
      message: t('recordingSaved'),
      ...(outputPath ? { outputPath } : {}),
      ...(size !== null && size >= 0 ? { sizeBytes: size } : {}),
      ...(duration !== null && duration >= 0 ? { durationMs: duration } : {})
    }
  } catch (err) {
    const msg = errorText(err)
    return { ok: false, message: msg, error: msg }
  } finally {
    recordOpInFlight = false
  }
}

/** 取消正在进行的录制或后期转码任务（tool_task_cancel） */
export async function cancelActiveRecordTask(
  explicitTaskId?: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; taskId: string; cancelled: boolean; error?: string }> {
  const targetTaskId = await resolveTargetCaptureTaskId(explicitTaskId, hostOverride)
  if (!targetTaskId) {
    return { ok: false, taskId: '', cancelled: false, error: t('noActiveTaskToCancel') }
  }
  const res = await cancelRuntimeTask(targetTaskId, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      taskId: targetTaskId,
      cancelled: false,
      error: resolveErrorMessage(res, t('cancelFailedTitle'), getRecordErrorCodeMap())
    }
  }
  if (targetTaskId === activeTaskId || targetTaskId === activeSessionId) {
    activeTaskId = ''
    activeSessionId = ''
  }
  return {
    ok: true,
    taskId: targetTaskId,
    cancelled: Boolean(res.data?.cancelled ?? true)
  }
}

/** 探测录制文件的真实媒体元信息（tool_media_probe） */
export async function probeRecordedMedia(
  filePath: string,
  hostOverride?: unknown
): Promise<RecordProbeSummary> {
  const clean = String(filePath || '').trim()
  if (!clean) {
    return {
      ok: false,
      filePath: '',
      container: null,
      durationSec: null,
      sizeBytes: null,
      width: null,
      height: null,
      frameRate: null,
      videoCodec: null,
      audioCodec: null,
      error: t('invalidRecordConfig')
    }
  }
  const res = await callHostTransport<unknown>('tool_media_probe', { inputs: [{ path: clean }] }, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      filePath: clean,
      container: null,
      durationSec: null,
      sizeBytes: null,
      width: null,
      height: null,
      frameRate: null,
      videoCodec: null,
      audioCodec: null,
      error: resolveErrorMessage(res, t('probeFailedTitle'), getRecordErrorCodeMap())
    }
  }
  const rec = asRecord(res.data)
  const items = Array.isArray(rec?.items) ? rec.items : []
  const first = asRecord(items[0])
  if (!first) {
    return {
      ok: false,
      filePath: clean,
      container: null,
      durationSec: null,
      sizeBytes: null,
      width: null,
      height: null,
      frameRate: null,
      videoCodec: null,
      audioCodec: null,
      error: t('hostInvalidResult', { method: 'tool_media_probe' })
    }
  }
  const streams = Array.isArray(first.streams) ? first.streams.map(asRecord).filter((s): s is Record<string, unknown> => Boolean(s)) : []
  const videoStream = streams.find((s) => s.kind === 'video')
  const audioStream = streams.find((s) => s.kind === 'audio')
  const durationVal = parseFiniteNumber(first.durationSec)
  const sizeVal = parseFiniteNumber(first.sizeBytes)
  const widthVal = parseFiniteNumber(videoStream?.width)
  const heightVal = parseFiniteNumber(videoStream?.height)
  const fpsVal = parseFiniteNumber(videoStream?.frameRate)
  return {
    ok: true,
    filePath: clean,
    container: typeof first.container === 'string' && first.container ? first.container : null,
    durationSec: durationVal !== null && durationVal >= 0 ? durationVal : null,
    sizeBytes: sizeVal !== null && sizeVal >= 0 ? sizeVal : null,
    width: widthVal !== null && widthVal > 0 ? Math.round(widthVal) : null,
    height: heightVal !== null && heightVal > 0 ? Math.round(heightVal) : null,
    frameRate: fpsVal !== null && fpsVal > 0 ? Number(fpsVal.toFixed(2)) : null,
    videoCodec: typeof videoStream?.codec === 'string' && videoStream.codec ? videoStream.codec : null,
    audioCodec: typeof audioStream?.codec === 'string' && audioStream.codec ? audioStream.codec : null
  }
}

/** 后期二次转码 / 时间裁切 / 空间裁剪导出（tool_media_transcode_run，严禁覆盖原文件） */
export async function transcodeRecording(
  options: RecordTranscodeOptions,
  hostOverride?: unknown
): Promise<RecordTranscodeResult> {
  const inputPath = String(options?.inputPath || '').trim()
  if (!inputPath || !RECORD_FORMAT_VALUES.includes(options.container)) {
    return { ok: false, taskId: '', error: t('invalidRecordConfig') }
  }
  const hasTrim = options.trimStartSec !== undefined || options.trimDurationSec !== undefined
  if (hasTrim) {
    const start = options.trimStartSec ?? 0
    const dur = options.trimDurationSec
    if (!Number.isFinite(start) || start < 0 || (dur !== undefined && (!Number.isFinite(dur) || dur <= 0))) {
      return { ok: false, taskId: '', error: t('invalidTrimRange') }
    }
  }

  const taskId = nextMessageId('rec_transcode')
  const suffix = hasTrim ? 'trimmed' : 'export'
  const outputPath = buildTranscodeOutputPath(inputPath, options.container, suffix)
  const params: Record<string, unknown> = {
    taskId,
    input: { path: inputPath },
    output: { path: outputPath },
    overwrite: false,
    container: options.container
  }
  if (hasTrim) {
    params.trim = {
      ...(options.trimStartSec !== undefined ? { startSec: options.trimStartSec } : {}),
      ...(options.trimDurationSec !== undefined ? { durationSec: options.trimDurationSec } : {})
    }
  }
  if (
    options.crop &&
    hasCapabilityExtension(options.capabilities, 'media.transcode', 'geometry') &&
    Number.isFinite(options.crop.x) &&
    options.crop.x >= 0 &&
    Number.isFinite(options.crop.y) &&
    options.crop.y >= 0 &&
    options.crop.width > 0 &&
    options.crop.height > 0
  ) {
    params.crop = { ...options.crop }
  }
  if (
    typeof options.speedFactor === 'number' &&
    Number.isFinite(options.speedFactor) &&
    options.speedFactor > 0 &&
    hasCapabilityExtension(options.capabilities, 'media.transcode', 'speed')
  ) {
    params.speedFactor = options.speedFactor
  }

  activeTaskId = taskId
  try {
    const res = await callHostTransport<unknown>('tool_media_transcode_run', params, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        taskId,
        error: resolveErrorMessage(res, t('transcodeFailedTitle'), getRecordErrorCodeMap())
      }
    }
    const data = asRecord(res.data)
    const outBytes = parseFiniteNumber(data?.outputBytes)
    const durMs = parseFiniteNumber(data?.durationMs)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      outputPath,
      ...(outBytes !== null && outBytes >= 0 ? { outputBytes: outBytes } : {}),
      ...(durMs !== null && durMs >= 0 ? { durationMs: durMs } : {})
    }
  } finally {
    if (activeTaskId === taskId) activeTaskId = ''
  }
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

export async function openRecordedVideo(
  fullPath: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; error?: string; errorCode?: string }> {
  const target = String(fullPath || '').trim()
  if (!target) return { ok: false, error: t('errEmptyPath'), errorCode: 'EMPTY_PATH' }
  const res = await callHostTransport<{ success?: boolean }>('shell_open_path', { fullPath: target }, hostOverride)
  if (res.ok && res.data?.success !== false) return { ok: true }
  if (isFileNotFoundResult(res)) {
    return { ok: false, error: t('errFileMissingOrMoved'), errorCode: 'FILE_NOT_FOUND' }
  }
  const code = extractErrorCode(res) || extractHostCode(res) || undefined
  return {
    ok: false,
    error: resolveErrorMessage(res, t('openFailedTitle'), getRecordErrorCodeMap()),
    ...(code ? { errorCode: code } : {})
  }
}

export async function openRecordFileLocation(
  fullPath: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; error?: string; errorCode?: string }> {
  const target = String(fullPath || '').trim()
  if (!target) return { ok: false, error: t('errEmptyPath'), errorCode: 'EMPTY_PATH' }
  const res = await callHostTransport<{ success?: boolean }>('shell_show_item_in_folder', { fullPath: target }, hostOverride)
  if (res.ok && res.data?.success !== false) return { ok: true }
  if (isFileNotFoundResult(res)) {
    return { ok: false, error: t('errFileMissingOrMoved'), errorCode: 'FILE_NOT_FOUND' }
  }
  const code = extractErrorCode(res) || extractHostCode(res) || undefined
  return {
    ok: false,
    error: resolveErrorMessage(res, t('revealFailedTitle'), getRecordErrorCodeMap()),
    ...(code ? { errorCode: code } : {})
  }
}
