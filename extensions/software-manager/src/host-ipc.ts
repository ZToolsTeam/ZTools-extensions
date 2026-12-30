/**
 * software-manager 专用精简宿主 IPC 封装层。
 *
 * 仅提供软件列表查询、卸载程序启动、AppData 只读目录扫描与系统路径/定位能力，
 * 不包含任何原生 DLL 扩展调用入口。
 */

import { getHostTransport } from '@ztools/declarative-ui'

export interface HostIpcResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
}

export interface ScanDirectoryTreeOptions {
  hostOverride?: unknown
  filterExt?: RegExp
  collectTopN?: number
  maxFiles?: number
  maxDepth?: number
}

export type RealDirectorySubdirSummary = {
  path: string
  name: string
  totalBytes: number
  fileCount: number
  mtime: number
  approximate?: boolean
}

export type RealIndexedFileEntry = {
  path: string
  name: string
  isDirectory: boolean
  isDir: boolean
  sizeBytes: number
  size: number
  ext: string
  lastModifiedMs: number
  mtimeMs: number
  mtime: number
}

export type RealDirectoryScanResult = Iterable<RealIndexedFileEntry> & {
  subdirs: RealDirectorySubdirSummary[]
  files: RealIndexedFileEntry[]
  totalBytes: number
  fileCount: number
  totalFiles: number
  visitedEntries?: number
  approximate?: boolean
  truncated?: boolean
  error?: string
}

type MethodFn = (req: { messageId: string; params: Record<string, unknown> }) => Promise<unknown>

interface RendererBridgeWindow {
  __ztoolsElectron?: { transport?: { methods?: Record<string, MethodFn> } }
  __ztoolsLauncher?: { searchFiles?: (query: string, limit: number) => Promise<unknown> }
  ztools?: {
    transport?: {
      methods?: Record<string, MethodFn>
      call?: (method: string, params: Record<string, unknown>) => Promise<unknown>
    }
  }
}

let seqCounter = 1

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function getFallbackIpcCode(kind: 'outer' | 'inner'): string {
  return kind === 'outer' ? 'IPC_CALL_FAILED' : 'IPC_INNER_FAILED'
}

function readErrorMetadata(source: unknown): Pick<HostIpcResult, 'errorCode' | 'errorDetails'> {
  if (!isPlainRecord(source)) return {}
  const rawCode = typeof source.errorCode === 'string' ? source.errorCode : typeof source.code === 'string' ? source.code : ''
  const code = rawCode.trim() || undefined
  const details = isPlainRecord(source.errorDetails)
    ? source.errorDetails
    : isPlainRecord(source.details)
      ? source.details
      : undefined
  return { ...(code ? { errorCode: code } : {}), ...(details ? { errorDetails: details } : {}) }
}

function parseFailurePayload(rec: Record<string, unknown>, kind: 'outer' | 'inner'): HostIpcResult<never> {
  const errField = rec.error
  const message = isPlainRecord(errField)
    ? String(errField.message || errField.code || JSON.stringify(errField))
    : String(errField || getFallbackIpcCode(kind))
  return { ok: false, error: message, ...readErrorMetadata(rec), ...readErrorMetadata(errField) }
}

function decodeTransportPayload<T>(raw: unknown): HostIpcResult<T> {
  if (raw === null || raw === undefined) {
    return { ok: false, error: 'EMPTY_IPC_RESPONSE', errorCode: 'EMPTY_IPC_RESPONSE' }
  }
  if (!isPlainRecord(raw)) return { ok: true, data: raw as T }
  if (raw.success === false) return parseFailurePayload(raw, 'outer')

  const unwrapped = 'data' in raw && raw.data !== undefined ? raw.data : raw
  if (isPlainRecord(unwrapped)) {
    if (unwrapped.success === false) return parseFailurePayload(unwrapped, 'inner')
    if ('data' in unwrapped && unwrapped.data !== undefined) {
      return { ok: true, data: unwrapped.data as T }
    }
  }
  return { ok: true, data: unwrapped as T }
}

function formatThrownError(err: unknown): HostIpcResult<never> {
  return {
    ok: false,
    error: err instanceof Error ? err.message : String(err),
    ...readErrorMetadata(err)
  }
}

/** 判断当前是否处于真实的 Electron 客户端渲染进程中 */
export function isRealElectronHost(hostOverride?: unknown): boolean {
  if (hostOverride) return false
  if (typeof getHostTransport === 'function' && getHostTransport()) return true
  if (typeof window === 'undefined') return false
  const bridge = window as unknown as RendererBridgeWindow
  return Boolean(
    bridge.__ztoolsElectron?.transport?.methods ||
    bridge.ztools?.transport?.call ||
    bridge.ztools?.transport?.methods
  )
}

/** 通过宿主标准通道执行单次 IPC 请求并做双层响应解包 */
export async function callHostTransport<T = unknown>(
  method: string,
  params: Record<string, unknown> = {},
  hostOverride?: unknown
): Promise<HostIpcResult<T>> {
  const payload = isPlainRecord(params) ? { ...params } : {}

  if (isPlainRecord(hostOverride)) {
    const direct = hostOverride[method]
    if (typeof direct === 'function') {
      try {
        return decodeTransportPayload<T>(await (direct as (p: Record<string, unknown>) => Promise<unknown>)(payload))
      } catch (err) {
        return formatThrownError(err)
      }
    }
    const stubTransport = isPlainRecord(hostOverride.transport) ? hostOverride.transport : null
    if (stubTransport && typeof stubTransport.call === 'function') {
      try {
        const res = await (stubTransport.call as (m: string, p: Record<string, unknown>) => Promise<unknown>)(method, payload)
        return decodeTransportPayload<T>(res)
      } catch (err) {
        return formatThrownError(err)
      }
    }
  }

  if (typeof getHostTransport === 'function') {
    const activeTransport = getHostTransport()
    if (activeTransport) {
      try {
        return decodeTransportPayload<T>(await activeTransport.call<T>(method, payload))
      } catch (err) {
        return formatThrownError(err)
      }
    }
  }

  if (typeof window === 'undefined') {
    return { ok: false, error: 'NO_WINDOW_ENV', errorCode: 'NO_WINDOW_ENV' }
  }

  const bridge = window as unknown as RendererBridgeWindow
  const methodTable = bridge.__ztoolsElectron?.transport?.methods || bridge.ztools?.transport?.methods
  const targetMethod = methodTable?.[method]
  if (typeof targetMethod === 'function') {
    try {
      seqCounter = (seqCounter + 1) % 1_000_000
      const cleanTag = method.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24)
      const messageId = `${cleanTag}_${Date.now()}_${seqCounter}`
      return decodeTransportPayload<T>(await targetMethod({ messageId, params: payload }))
    } catch (err) {
      return formatThrownError(err)
    }
  }

  if (typeof bridge.ztools?.transport?.call === 'function') {
    try {
      return decodeTransportPayload<T>(await bridge.ztools.transport.call(method, payload))
    } catch (err) {
      return formatThrownError(err)
    }
  }

  return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: 'METHOD_NOT_AVAILABLE' }
}

/** 读取系统标准目录路径，并在非 home 目录缺失时从 home 派生标准路径 */
export async function getRealSystemPath(
  name: 'home' | 'appData' | 'userData' | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos' | 'temp' | 'cache',
  hostOverride?: unknown
): Promise<string> {
  const res = await callHostTransport<unknown>('system_get_path', { name }, hostOverride)
  if (res.ok && res.data) {
    if (typeof res.data === 'string' && res.data.trim()) return res.data.trim()
    if (isPlainRecord(res.data) && typeof res.data.path === 'string' && res.data.path.trim()) {
      return res.data.path.trim()
    }
  }
  if (name === 'home') return ''

  const home = await getRealSystemPath('home', hostOverride)
  if (!home) return ''
  const posix = home.startsWith('/')
  const winSub: Record<string, string> = {
    appData: `${home}\\AppData\\Roaming`,
    userData: `${home}\\AppData\\Roaming\\ZTools`,
    temp: `${home}\\AppData\\Local\\Temp`,
    cache: `${home}\\AppData\\Local`
  }
  const macSub: Record<string, string> = {
    appData: `${home}/Library/Application Support`,
    userData: `${home}/Library/Application Support/ZTools`,
    temp: '/tmp',
    cache: `${home}/Library/Caches`
  }
  if (posix) {
    return macSub[name] ?? `${home}/${name[0].toUpperCase()}${name.slice(1)}`
  }
  return winSub[name] ?? `${home}\\${name[0].toUpperCase()}${name.slice(1)}`
}

function buildFileEntry(raw: Record<string, unknown>): RealIndexedFileEntry {
  const fullPath = String(raw.path ?? '')
  const fileName = String(raw.name || fullPath.split(/[\\/]/).pop() || '')
  const dotPos = fileName.lastIndexOf('.')
  const ext = dotPos > 0 ? fileName.slice(dotPos).toLowerCase() : ''
  const size = Math.max(0, Number(raw.size ?? raw.sizeBytes ?? 0) || 0)
  const isDir = Boolean(raw.is_dir || raw.isDir || raw.isDirectory)
  const rawTime = Number(raw.mtime ?? raw.mtimeMs ?? 0)
  const mtimeMs = rawTime > 1e11 ? rawTime : rawTime > 0 ? rawTime * 1000 : Date.now()
  const mtimeSec = rawTime > 1e11 ? Math.floor(rawTime / 1000) : rawTime
  return {
    name: fileName,
    path: fullPath,
    ext,
    isDir,
    isDirectory: isDir,
    size,
    sizeBytes: size,
    mtime: mtimeSec,
    mtimeMs,
    lastModifiedMs: mtimeMs
  }
}

function createScanBundle(
  files: RealIndexedFileEntry[],
  totalFiles: number,
  totalBytes: number,
  subdirs: RealDirectorySubdirSummary[],
  extra: { truncated?: boolean; approximate?: boolean; visitedEntries?: number; error?: string } = {}
): RealDirectoryScanResult {
  return {
    files,
    totalFiles,
    fileCount: totalFiles,
    totalBytes,
    subdirs,
    ...(extra.truncated ? { truncated: true } : {}),
    ...(extra.approximate ? { approximate: true } : {}),
    ...(typeof extra.visitedEntries === 'number' ? { visitedEntries: extra.visitedEntries } : {}),
    ...(extra.error ? { error: extra.error } : {}),
    [Symbol.iterator]() {
      return files[Symbol.iterator]()
    }
  }
}

/** 通过索引通道只读扫描目录树统计信息（AppData 体积展示专用） */
export async function scanRealDirectoryTree(
  dirPath: string,
  limitOrOptions: number | ScanDirectoryTreeOptions = 160,
  hostOverrideArg?: unknown
): Promise<RealDirectoryScanResult> {
  const target = String(dirPath || '').trim()
  if (!target) return createScanBundle([], 0, 0, [], { error: 'EMPTY_DIRECTORY_PATH' })

  const opts: ScanDirectoryTreeOptions =
    typeof limitOrOptions === 'number'
      ? { maxFiles: limitOrOptions, hostOverride: hostOverrideArg }
      : { ...limitOrOptions, hostOverride: limitOrOptions?.hostOverride ?? hostOverrideArg }

  const limit = Math.min(200, Math.max(1, Math.floor(opts.maxFiles ?? opts.collectTopN ?? 160)))
  const query = `dir:${target}`

  let payload: Record<string, unknown> | null = null
  const res = await callHostTransport<unknown>('system_search_files', { query, limit }, opts.hostOverride)
  if (res.ok && isPlainRecord(res.data)) {
    payload = res.data
  } else if (!opts.hostOverride && typeof window !== 'undefined') {
    const launcher = (window as unknown as RendererBridgeWindow).__ztoolsLauncher
    if (typeof launcher?.searchFiles === 'function') {
      try {
        const raw = await launcher.searchFiles(query, limit)
        const inner = isPlainRecord(raw) && isPlainRecord(raw.data) ? raw.data : raw
        if (isPlainRecord(inner)) payload = inner
      } catch (err) {
        void err
      }
    }
  }

  if (!payload || !Array.isArray(payload.files)) {
    return createScanBundle([], 0, 0, [], { error: res.error || 'DIRECTORY_READ_FAILED' })
  }

  let files = payload.files
    .filter(isPlainRecord)
    .map(buildFileEntry)
  if (opts.filterExt instanceof RegExp) {
    const re = opts.filterExt
    files = files.filter((item) => !item.isDir && (re.test(item.name) || re.test(item.ext)))
  }
  if (typeof opts.collectTopN === 'number' && opts.collectTopN > 0 && files.length > opts.collectTopN) {
    files = files.slice(0, opts.collectTopN)
  }

  const subdirs: RealDirectorySubdirSummary[] = Array.isArray(payload.subdirs)
    ? payload.subdirs.filter(isPlainRecord).map((sub) => ({
        name: String(sub.name ?? ''),
        path: String(sub.path ?? ''),
        fileCount: Number(sub.file_count ?? sub.fileCount ?? 0) || 0,
        totalBytes: Number(sub.total_bytes ?? sub.totalBytes ?? 0) || 0,
        mtime: Number(sub.mtime ?? 0) || 0,
        ...(sub.approximate === true ? { approximate: true } : {})
      }))
    : []

  const sumFileBytes = files.reduce((acc, item) => acc + (item.isDir ? 0 : item.size), 0)
  const totalFiles = opts.filterExt instanceof RegExp ? files.length : Number(payload.total_matches ?? files.length)
  const totalBytes = opts.filterExt instanceof RegExp ? sumFileBytes : Number(payload.total_bytes ?? sumFileBytes)
  const visited = Number(payload.visited_entries)

  return createScanBundle(files, totalFiles, totalBytes, subdirs, {
    truncated: payload.truncated === true,
    approximate: payload.approximate === true,
    ...(Number.isFinite(visited) && visited >= 0 ? { visitedEntries: visited } : {}),
    ...(typeof payload.scan_error === 'string' && payload.scan_error ? { error: payload.scan_error } : {})
  })
}

/** 列出指定目录下的子目录与直接文件（只读） */
export async function readRealDirectory(
  dirPath: string,
  hostOverride?: unknown
): Promise<RealIndexedFileEntry[]> {
  if (!dirPath) return []
  const tree = await scanRealDirectoryTree(dirPath, { maxFiles: 120, hostOverride })
  const dirEntries = tree.subdirs.map((sub) =>
    buildFileEntry({
      name: sub.name,
      path: sub.path,
      isDir: true,
      isDirectory: true,
      size: sub.totalBytes,
      mtime: sub.mtime
    })
  )
  return [...dirEntries, ...tree.files]
}

/** 在资源管理器 / 访达中定位目标文件或目录（保留完整错误详情） */
export async function showRealItemInFolder(
  fullPath: string,
  hostOverride?: unknown
): Promise<HostIpcResult<{ success?: boolean }>> {
  const target = String(fullPath || '').trim()
  if (!target) return { ok: false, error: 'EMPTY_PATH', errorCode: 'EMPTY_PATH' }
  const res = await callHostTransport<{ success?: boolean }>('shell_show_item_in_folder', { fullPath: target }, hostOverride)
  if (res.ok && res.data?.success === false) {
    return { ok: false, error: res.error || 'REVEAL_FAILED', errorCode: res.errorCode || 'REVEAL_FAILED', errorDetails: res.errorDetails }
  }
  return res
}

/** 使用系统默认应用打开目标路径（保留完整错误详情） */
export async function openRealPath(
  fullPath: string,
  hostOverride?: unknown
): Promise<HostIpcResult<{ success?: boolean }>> {
  const target = String(fullPath || '').trim()
  if (!target) return { ok: false, error: 'EMPTY_PATH', errorCode: 'EMPTY_PATH' }
  const res = await callHostTransport<{ success?: boolean }>('shell_open_path', { fullPath: target }, hostOverride)
  if (res.ok && res.data?.success === false) {
    return { ok: false, error: res.error || 'OPEN_FAILED', errorCode: res.errorCode || 'OPEN_FAILED', errorDetails: res.errorDetails }
  }
  return res
}

/** 拼接 Windows 风格路径片段 */
export function joinWinPath(...segments: string[]): string {
  return segments
    .filter((seg) => typeof seg === 'string' && seg.trim().length > 0)
    .map((seg, idx) => (idx === 0 ? seg.replace(/[\\/]+$/, '') : seg.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join('\\')
}
