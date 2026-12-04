/**
 * 宿主薄原语与基础系统能力传输层（唯一权威公共源文件，纯标准 IPC，零原生 DLL 依赖）
 *
 * 修改本文件后需同步复制到各使用插件的 src/tool-runtime.ts，
 * 构建脚本 build-declarative.mjs 会在编译前校验副本与本文件一字不差。
 */

import { getHostTransport } from '@ztools/declarative-ui'

export type ToolCapabilityStatus = 'ready' | 'needs_provisioning' | 'unsupported'

export interface ToolCapabilityDescriptor {
  readonly primitiveId: string
  readonly domain: string
  readonly summary: string
  readonly ipcMethods: readonly string[]
  readonly requiredPermissions: readonly string[]
  readonly status: ToolCapabilityStatus
  readonly optionalExtensions: readonly string[]
}

export interface ToolRuntimeCapabilitiesSnapshot {
  readonly contractVersion: number
  readonly platform: 'windows' | 'macos' | 'other'
  readonly domains: readonly string[]
  readonly capabilities: readonly ToolCapabilityDescriptor[]
}

export interface ToolRuntimeEnsureResult {
  readonly primitiveId: string
  readonly status: ToolCapabilityStatus
  readonly provisioned: boolean
}

export interface ToolCapabilitiesEnsureResult {
  readonly ok: boolean
  readonly status: ToolCapabilityStatus
  readonly provisioned: boolean
  readonly failedPrimitiveId?: string
  readonly error?: string
  readonly errorCode?: string
  readonly errorDetails?: Record<string, unknown>
}

export interface ToolTaskCancelResult {
  readonly taskId: string
  readonly cancelled: boolean
}

export interface ToolPathSlot {
  readonly grantId?: string
  readonly relativePath?: string
  readonly path?: string
}

export interface ToolProgressEvent {
  readonly taskId: string
  readonly primitiveId?: string
  readonly phase: 'provisioning' | 'running' | 'finalizing' | 'completed' | 'cancelled' | 'failed'
  readonly percent?: number
  readonly transferredBytes?: number
  readonly totalBytes?: number
  readonly speedBytesPerSec?: number
  readonly stage?: string
  readonly errorCode?: string
  readonly retryable?: boolean
  readonly userAction?: string
  readonly message?: string
  readonly timestamp?: number
}

export type MediaTranscodeRunResult =
  | { readonly status: 'done'; readonly outputBytes: number; readonly durationMs: number }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'failed'
      readonly error?: string
      readonly errorCode?: string
      readonly errorDetails?: Record<string, unknown>
    }

export interface HostTransportResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
}

export interface HostCallOptions {
  timeoutMs?: number
}

type TransportMethodFn = (req: { messageId: string; params: Record<string, unknown>; timeoutMs?: number }) => Promise<unknown>

interface WindowHostBridge {
  __ztoolsElectron?: {
    transport?: {
      methods?: Record<string, TransportMethodFn>
    }
  }
  ztools?: {
    transport?: {
      methods?: Record<string, TransportMethodFn>
      call?: (method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<unknown>
    }
    events?: {
      subscribe?: (event: string) => Promise<unknown> | void
      on?: (event: string, cb: (payload: unknown) => void) => (() => void) | void
      off?: (event: string, cb: (payload: unknown) => void) => void
    }
  }
}

interface HostOverrideLike {
  transport?: {
    call?: (method: string, params: Record<string, unknown>, options?: { timeoutMs?: number }) => Promise<unknown>
  }
  [method: string]: unknown
}

let reqSeq = 1

export function nextMessageId(prefix = 'tool'): string {
  reqSeq = (reqSeq + 1) % 1_000_000
  return `${prefix}_${Date.now()}_${reqSeq}`
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function extractErrorMeta(errObj: unknown): {
  errorCode?: string
  errorDetails?: Record<string, unknown>
} {
  const rec = asRecord(errObj)
  if (!rec) return {}
  const errorCode =
    typeof rec.errorCode === 'string' && rec.errorCode.trim()
      ? rec.errorCode.trim()
      : typeof rec.code === 'string' && rec.code.trim()
        ? rec.code.trim()
        : undefined
  const rawDetails = asRecord(rec.errorDetails) ?? asRecord(rec.details) ?? undefined
  return {
    ...(errorCode ? { errorCode } : {}),
    ...(rawDetails ? { errorDetails: rawDetails } : {})
  }
}

function toTransportError(err: unknown): HostTransportResult<never> {
  return {
    ok: false,
    error: err instanceof Error ? err.message : String(err),
    ...extractErrorMeta(err)
  }
}

function buildFailureResult(rec: Record<string, unknown>, fallbackMsg: string): HostTransportResult<never> {
  const errObj = asRecord(rec.error)
  const errMsg = errObj
    ? String(errObj.message || errObj.code || JSON.stringify(errObj))
    : String(rec.error || rec.message || fallbackMsg)
  return { ok: false, error: errMsg, ...extractErrorMeta(rec), ...extractErrorMeta(errObj) }
}

function unwrapTransportResponse<T>(raw: unknown): HostTransportResult<T> {
  if (raw === null || raw === undefined) {
    return { ok: false, error: 'EMPTY_IPC_RESPONSE', errorCode: 'EMPTY_IPC_RESPONSE' }
  }
  if (typeof raw !== 'object') {
    return { ok: true, data: raw as T }
  }
  const outer = asRecord(raw)
  if (!outer) {
    return { ok: true, data: raw as T }
  }
  if (outer.success === false || outer.ok === false) {
    return buildFailureResult(outer, 'IPC_CALL_FAILED')
  }

  const firstLayer = 'data' in outer && outer.data !== undefined ? outer.data : outer
  const inner = asRecord(firstLayer)
  if (inner) {
    if (inner.success === false || inner.ok === false) {
      return buildFailureResult(inner, 'IPC_INNER_FAILED')
    }
    if ('data' in inner && inner.data !== undefined) {
      return { ok: true, data: inner.data as T }
    }
  }

  return { ok: true, data: firstLayer as T }
}

/** 判断当前是否处于真实的 ZTools Electron 渲染进程宿主环境 */
export function isRealElectronHost(hostOverride?: unknown): boolean {
  if (hostOverride) return true
  if (typeof window === 'undefined') return false
  const w = window as unknown as WindowHostBridge
  return Boolean(
    w.__ztoolsElectron?.transport?.methods ||
    w.ztools?.transport?.call ||
    w.ztools?.transport?.methods
  )
}

/** 统一调用宿主 IPC 传输层（优先测试桩，其次 declarative-ui 宿主通道与 preload 通道） */
export async function callHostTransport<T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  hostOverride?: unknown,
  options?: HostCallOptions
): Promise<HostTransportResult<T>> {
  const override = asRecord(hostOverride) as HostOverrideLike | null
  if (override) {
    const directFn = override[method]
    if (typeof directFn === 'function') {
      try {
        return unwrapTransportResponse<T>(await (directFn as (p: Record<string, unknown>) => Promise<unknown>)(params))
      } catch (err) {
        return toTransportError(err)
      }
    }
    if (typeof override.transport?.call === 'function') {
      try {
        return unwrapTransportResponse<T>(await override.transport.call(method, params, options))
      } catch (err) {
        return toTransportError(err)
      }
    }
    return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: 'METHOD_NOT_AVAILABLE' }
  }

  // 优先走 declarative-ui 运行时注入的带归属令牌通道
  if (typeof getHostTransport === 'function') {
    const transport = getHostTransport()
    if (transport) {
      try {
        const callOpts = typeof options?.timeoutMs === 'number' ? { timeoutMs: options.timeoutMs } : undefined
        return unwrapTransportResponse<T>(await transport.call<T>(method, params, callOpts))
      } catch (err) {
        return toTransportError(err)
      }
    }
  }

  if (typeof window === 'undefined') {
    return { ok: false, error: 'NO_WINDOW_ENV', errorCode: 'NO_WINDOW_ENV' }
  }

  const w = window as unknown as WindowHostBridge
  const methods = w.__ztoolsElectron?.transport?.methods || w.ztools?.transport?.methods
  const fn = methods?.[method]
  if (typeof fn === 'function') {
    try {
      const messageId = nextMessageId(method.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24))
      const payload = {
        messageId,
        params,
        ...(typeof options?.timeoutMs === 'number' ? { timeoutMs: options.timeoutMs } : {})
      }
      return unwrapTransportResponse<T>(await fn(payload))
    } catch (err) {
      return toTransportError(err)
    }
  }

  if (typeof w.ztools?.transport?.call === 'function') {
    try {
      return unwrapTransportResponse<T>(await w.ztools.transport.call(method, params, options))
    } catch (err) {
      return toTransportError(err)
    }
  }

  return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: 'METHOD_NOT_AVAILABLE' }
}

/** 探测宿主薄原语能力快照（tool_runtime_capabilities） */
export async function queryRuntimeCapabilities(
  hostOverride?: unknown
): Promise<HostTransportResult<ToolRuntimeCapabilitiesSnapshot>> {
  const res = await callHostTransport<unknown>('tool_runtime_capabilities', {}, hostOverride)
  if (!res.ok) return res as HostTransportResult<ToolRuntimeCapabilitiesSnapshot>
  const rec = asRecord(res.data)
  if (!rec || !Array.isArray(rec.capabilities)) {
    return {
      ok: false,
      error: 'INVALID_CAPABILITIES_SNAPSHOT',
      errorCode: 'INVALID_CAPABILITIES_SNAPSHOT'
    }
  }
  const capabilities: ToolCapabilityDescriptor[] = []
  for (const rawCap of rec.capabilities) {
    const cap = asRecord(rawCap)
    if (!cap || typeof cap.primitiveId !== 'string') continue
    const rawStatus = cap.status
    const status: ToolCapabilityStatus =
      rawStatus === 'ready' || rawStatus === 'needs_provisioning' || rawStatus === 'unsupported'
        ? rawStatus
        : 'unsupported'
    const optionalExtensions = Array.isArray(cap.optionalExtensions)
      ? cap.optionalExtensions.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
      : []
    capabilities.push({
      primitiveId: cap.primitiveId,
      domain: typeof cap.domain === 'string' ? cap.domain : '',
      summary: typeof cap.summary === 'string' ? cap.summary : '',
      ipcMethods: Array.isArray(cap.ipcMethods) ? cap.ipcMethods.filter((m): m is string => typeof m === 'string') : [],
      requiredPermissions: Array.isArray(cap.requiredPermissions)
        ? cap.requiredPermissions.filter((p): p is string => typeof p === 'string')
        : [],
      status,
      optionalExtensions
    })
  }
  const platform =
    rec.platform === 'windows' || rec.platform === 'macos' || rec.platform === 'other'
      ? rec.platform
      : 'other'
  return {
    ok: true,
    data: {
      contractVersion: typeof rec.contractVersion === 'number' ? rec.contractVersion : 1,
      platform,
      domains: Array.isArray(rec.domains) ? rec.domains.filter((d): d is string => typeof d === 'string') : [],
      capabilities
    }
  }
}

export function findCapability(
  snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined,
  primitiveId: string
): ToolCapabilityDescriptor | null {
  if (!snapshot) return null
  return snapshot.capabilities.find((c) => c.primitiveId === primitiveId) ?? null
}

export function hasCapabilityExtension(
  snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined,
  primitiveId: string,
  extensionName: string
): boolean {
  const cap = findCapability(snapshot, primitiveId)
  return Boolean(cap && cap.optionalExtensions.includes(extensionName))
}

/** 按需拉取并准备指定薄原语运行组件（tool_runtime_ensure） */
export async function ensureRuntimeCapability(
  primitiveId: string,
  hostOverride?: unknown
): Promise<HostTransportResult<ToolRuntimeEnsureResult>> {
  return callHostTransport<ToolRuntimeEnsureResult>('tool_runtime_ensure', { primitiveId }, hostOverride)
}

/** 顺序按需准备多个薄原语运行组件，任一项未就绪即中止并聚合 provisioned 标记 */
export async function ensureRuntimeCapabilities(
  primitiveIds: readonly string[],
  hostOverride?: unknown
): Promise<ToolCapabilitiesEnsureResult> {
  let provisionedAny = false
  for (const primitiveId of primitiveIds) {
    const res = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!res.ok || !res.data || res.data.status !== 'ready') {
      return {
        ok: false,
        status: res.data?.status ?? 'unsupported',
        provisioned: provisionedAny,
        failedPrimitiveId: primitiveId,
        error: res.error,
        errorCode: res.errorCode,
        errorDetails: res.errorDetails
      }
    }
    if (res.data.provisioned) provisionedAny = true
  }
  return { ok: true, status: 'ready', provisioned: provisionedAny }
}

/** 取消正在执行的宿主薄原语任务（tool_task_cancel） */
export async function cancelRuntimeTask(
  taskId: string,
  hostOverride?: unknown
): Promise<HostTransportResult<ToolTaskCancelResult>> {
  return callHostTransport<ToolTaskCancelResult>('tool_task_cancel', { taskId }, hostOverride)
}

/** 判断错误码是否表示用户主动取消任务 */
export function isTaskCancelledCode(errorCode?: string): boolean {
  const code = (errorCode || '').trim().toUpperCase()
  return code === 'TOOL_TASK_CANCELLED' || code === 'CANCELLED' || code === 'OPERATION_CANCELLED'
}

/** 执行单个媒体转码任务（tool_media_transcode_run），统一处理取消与产物字节数校验 */
export async function runMediaTranscodeTask(
  payload: Record<string, unknown>,
  hostOverride?: unknown
): Promise<MediaTranscodeRunResult> {
  const res = await callHostTransport<unknown>('tool_media_transcode_run', payload, hostOverride)
  if (!res.ok) {
    if (isTaskCancelledCode(res.errorCode)) {
      return { status: 'cancelled' }
    }
    return {
      status: 'failed',
      error: res.error,
      errorCode: res.errorCode,
      errorDetails: res.errorDetails
    }
  }
  const rec = asRecord(res.data)
  const outputBytes = Number(rec?.outputBytes)
  const durationMs = Number(rec?.durationMs)
  if (!Number.isFinite(outputBytes) || outputBytes <= 0) {
    return { status: 'failed', error: 'EMPTY_OUTPUT', errorCode: 'EMPTY_OUTPUT' }
  }
  return {
    status: 'done',
    outputBytes,
    durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0
  }
}

/** 订阅宿主推送的 tool_runtime_progress 任务进度事件 */
export function subscribeRuntimeProgress(
  handler: (event: ToolProgressEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined
  const w = window as unknown as WindowHostBridge
  const eventsApi = w.ztools?.events
  if (!eventsApi || typeof eventsApi.on !== 'function') return () => undefined

  try {
    void eventsApi.subscribe?.('tool_runtime_progress')
  } catch (err) {
    // 某些测试桩或旧渲染层可能未提供 subscribe，继续注册 on 监听
    void err
  }

  const listener = (raw: unknown) => {
    const outer = asRecord(raw)
    if (!outer) return
    const inner = asRecord(outer.payload) ?? outer
    if (typeof inner.taskId !== 'string' || typeof inner.phase !== 'string') return
    handler(inner as unknown as ToolProgressEvent)
  }

  const off = eventsApi.on('tool_runtime_progress', listener)
  return () => {
    if (typeof off === 'function') {
      off()
    } else if (typeof eventsApi.off === 'function') {
      eventsApi.off('tool_runtime_progress', listener)
    }
  }
}

/** 订阅旧版宿主 plugin_files_dropped 拖拽回退事件并返回卸载函数 */
export function subscribeLegacyFileDrop(onDrop: (envelope: unknown) => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const w = window as unknown as WindowHostBridge
  const eventsApi = w.ztools?.events
  if (!eventsApi || typeof eventsApi.on !== 'function') return () => undefined

  const off = eventsApi.on('plugin_files_dropped', onDrop)
  return () => {
    if (typeof off === 'function') {
      off()
    } else if (typeof eventsApi.off === 'function') {
      eventsApi.off('plugin_files_dropped', onDrop)
    }
  }
}

/** 字节数格式化 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`
}

/** 字节数格式化别名（兼容 archive-manager 等插件既有导出名） */
export function formatByteCount(bytes: number): string {
  return formatBytes(bytes)
}

/** 获取系统标准目录路径（支持 Windows 与 macOS） */
export async function getRealSystemPath(
  name: 'home' | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos' | 'temp',
  hostOverride?: unknown
): Promise<string> {
  const res = await callHostTransport<unknown>('system_get_path', { name }, hostOverride)
  if (res.ok && res.data) {
    if (typeof res.data === 'string' && res.data.trim()) return res.data.trim()
    const rec = asRecord(res.data)
    if (rec && typeof rec.path === 'string' && rec.path.trim()) return rec.path.trim()
  }
  return ''
}

/** 读取剪贴板文本 */
export async function readRealClipboardText(hostOverride?: unknown): Promise<string> {
  const res = await callHostTransport<unknown>('clipboard_read_text', {}, hostOverride)
  if (res.ok && res.data !== undefined && res.data !== null) {
    if (typeof res.data === 'string') return res.data
    const rec = asRecord(res.data)
    if (rec && typeof rec.text === 'string') return rec.text
  }
  return ''
}

/** 写入剪贴板文本 */
export async function writeRealClipboardText(text: string, hostOverride?: unknown): Promise<boolean> {
  const res = await callHostTransport('clipboard_copy_text', { text: String(text || '') }, hostOverride)
  return res.ok
}

/** 在系统文件管理器中显示文件 */
export async function showRealItemInFolder(fullPath: string, hostOverride?: unknown): Promise<boolean> {
  if (!fullPath) return false
  const res = await callHostTransport('shell_show_item_in_folder', { fullPath }, hostOverride)
  return res.ok
}

/** 用系统默认应用打开文件或文件夹 */
export async function openRealPath(fullPath: string, hostOverride?: unknown): Promise<boolean> {
  if (!fullPath) return false
  const res = await callHostTransport('shell_open_path', { fullPath }, hostOverride)
  return res.ok
}

/** 将文件或目录移入系统回收站 */
export async function trashRealItem(fullPath: string, hostOverride?: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!fullPath) return { ok: false, error: 'EMPTY_PATH' }
  const res = await callHostTransport('shell_trash_item', { fullPath }, hostOverride)
  return res.ok ? { ok: true } : { ok: false, error: res.error }
}

/** 通过 window_show_select_folder_dialog 选择输出目录并获取递归读写授权（兼容 Windows 与 macOS） */
export async function pickOutputDirectoryDialog(
  options: { title: string; defaultPath?: string },
  hostOverride?: unknown
): Promise<{ canceled: boolean; directoryPath?: string; error?: string; errorCode?: string }> {
  const params: Record<string, unknown> = {
    title: options.title
  }
  if (options.defaultPath) params.defaultPath = options.defaultPath
  const res = await callHostTransport<unknown>('window_show_select_folder_dialog', params, hostOverride)
  if (!res.ok) {
    return { canceled: false, error: res.error || 'OPEN_DIALOG_FAILED', errorCode: res.errorCode }
  }
  const rec = asRecord(res.data)
  if (!rec) return { canceled: false, error: 'INVALID_DIALOG_RESULT' }
  if (rec.canceled === true) return { canceled: true }
  const firstPath =
    (typeof rec.folderPath === 'string' && rec.folderPath.trim()) ||
    (typeof rec.filePath === 'string' && rec.filePath.trim()) ||
    (Array.isArray(rec.filePaths) && typeof rec.filePaths[0] === 'string' && rec.filePaths[0].trim()) ||
    ''
  if (!firstPath) return { canceled: false, error: 'NO_DIRECTORY_SELECTED' }
  return { canceled: false, directoryPath: firstPath }
}

/** 通用文件/目录选择对话框（支持自定义 properties 与 filters） */
export async function openDialogSelectPaths(
  options: {
    title: string
    properties: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory'>
    filters?: Array<{ name: string; extensions: string[] }>
  },
  hostOverride?: unknown
): Promise<{ canceled: boolean; paths: string[]; error?: string }> {
  const params: Record<string, unknown> = {
    title: options.title,
    properties: options.properties,
    ...(options.filters ? { filters: options.filters } : {})
  }
  const res = await callHostTransport<unknown>('window_show_open_dialog', params, hostOverride)
  if (!res.ok) return { canceled: false, paths: [], error: res.error || 'OPEN_DIALOG_FAILED' }
  const rec = asRecord(res.data)
  if (!rec) return { canceled: false, paths: [], error: 'INVALID_DIALOG_RESPONSE' }
  if (rec.canceled === true) return { canceled: true, paths: [] }
  const paths: string[] = []
  if (Array.isArray(rec.filePaths)) {
    for (const item of rec.filePaths) {
      if (typeof item === 'string' && item.trim()) {
        paths.push(item.trim())
      } else {
        const entry = asRecord(item)
        if (entry && typeof entry.path === 'string' && entry.path.trim()) {
          paths.push(entry.path.trim())
        }
      }
    }
  } else if (typeof rec.filePath === 'string' && rec.filePath.trim()) {
    paths.push(rec.filePath.trim())
  }
  return { canceled: false, paths: Array.from(new Set(paths)) }
}

/** 选择待归档的源文件或目录列表（多选） */
export async function pickAnySourcesDialog(
  options: { title: string; directories?: boolean },
  hostOverride?: unknown
): Promise<{ canceled: boolean; paths: string[]; error?: string }> {
  return openDialogSelectPaths(
    {
      title: options.title,
      properties: options.directories ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
    },
    hostOverride
  )
}

/** 保存归档文件对话框（zip / 7z / tar） */
export async function pickSaveArchiveDialog(
  options: { title: string; defaultPath?: string; format: 'zip' | '7z' | 'tar' },
  hostOverride?: unknown
): Promise<{ canceled: boolean; filePath?: string; error?: string }> {
  const ext = options.format === '7z' ? '7z' : options.format === 'tar' ? 'tar' : 'zip'
  const params: Record<string, unknown> = {
    title: options.title,
    filters: [{ name: `${ext.toUpperCase()} Archive`, extensions: [ext] }]
  }
  if (options.defaultPath) params.defaultPath = options.defaultPath
  const res = await callHostTransport<unknown>('window_show_save_dialog', params, hostOverride)
  if (!res.ok) return { canceled: false, error: res.error || 'SAVE_DIALOG_FAILED' }
  const rec = asRecord(res.data)
  if (!rec) return { canceled: false, error: 'INVALID_SAVE_DIALOG' }
  if (rec.canceled === true) return { canceled: true }
  const filePath = typeof rec.filePath === 'string' ? rec.filePath.trim() : ''
  if (!filePath) return { canceled: true }
  return { canceled: false, filePath }
}
