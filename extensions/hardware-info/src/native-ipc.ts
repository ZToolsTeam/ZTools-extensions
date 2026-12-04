import { getLocale } from '@ztools/declarative-ui'

type DynamicBridge = ReturnType<typeof JSON.parse>

const NATIVE_IPC_MESSAGES: Record<string, {
  ipcCallFailed: string
  ipcInnerFailed: string
  scanIncomplete: string
  dirReadFailed: (details: string, moreCount: number) => string
  dirEntrySep: string
  dirErrorColon: string
  deepScanUnavailable: string
  pathEmpty: string
  invalidMethodEmpty: string
  invalidMethodFormat: string
  invalidParamsObject: string
  paramTooLong: (key: string) => string
  paramOutOfRange: (key: string) => string
  methodParamEmpty: string
  invalidMethodType: string
  malformedDllResponse: string
  unknownDllError: string
  hostIpcFailed: (pluginName: string, method: string) => string
  hostUnavailable: (pluginName: string, method: string) => string
  callFailed: string
  movedToTrash: string
  deleteFailed: string
  revealedInFolder: string
  revealFailed: string
  opened: string
  openFailed: string
  pluginCallNotReady: string
}> = {
  'zh-CN': {
    ipcCallFailed: 'IPC 调用返回失败',
    ipcInnerFailed: 'IPC 内部调用失败',
    scanIncomplete: '扫描结果不完整',
    dirReadFailed: (details, moreCount) =>
      `目录读取失败或不完整：${details}${moreCount > 0 ? `；另有 ${moreCount} 个目录` : ''}`,
    dirEntrySep: '；',
    dirErrorColon: '：',
    deepScanUnavailable: '深度扫描不可用，仅列出一级目录，结果不完整',
    pathEmpty: '路径不能为空',
    invalidMethodEmpty: 'INVALID_METHOD: 调用方法名不能为空',
    invalidMethodFormat: 'INVALID_METHOD_FORMAT: 方法名包含非法字符或超长',
    invalidParamsObject: 'INVALID_PARAMS: 参数必须为非空对象',
    paramTooLong: (key) => `PARAM_TOO_LONG: 参数 ${key} 超过最大长度限制`,
    paramOutOfRange: (key) => `PARAM_OUT_OF_RANGE: 数值参数 ${key} 越界或非有限数`,
    methodParamEmpty: 'method 参数不能为空',
    invalidMethodType: 'INVALID_METHOD: method 不能为空且必须为字符串',
    malformedDllResponse: 'MALFORMED_DLL_RESPONSE: 原生组件返回了损坏的 JSON 数据',
    unknownDllError: '原生组件返回未知错误',
    hostIpcFailed: (pluginName, method) => `HOST_IPC_FAILED: ${pluginName}.${method} 调用失败`,
    hostUnavailable: (pluginName, method) => `HOST_UNAVAILABLE: ${pluginName}.${method} 宿主接口未就绪`,
    callFailed: '调用失败',
    movedToTrash: '已移入回收站',
    deleteFailed: '删除失败',
    revealedInFolder: '已定位文件',
    revealFailed: '定位失败',
    opened: '已打开',
    openFailed: '打开失败',
    pluginCallNotReady: '插件调用未就绪'
  },
  'en-US': {
    ipcCallFailed: 'IPC call failed',
    ipcInnerFailed: 'Internal IPC call failed',
    scanIncomplete: 'Incomplete scan results',
    dirReadFailed: (details, moreCount) =>
      `Directory read failed or incomplete: ${details}${moreCount > 0 ? `; and ${moreCount} more` : ''}`,
    dirEntrySep: '; ',
    dirErrorColon: ': ',
    deepScanUnavailable: 'Deep scan unavailable; only top-level directory listed (incomplete)',
    pathEmpty: 'Path cannot be empty',
    invalidMethodEmpty: 'INVALID_METHOD: Method name cannot be empty',
    invalidMethodFormat: 'INVALID_METHOD_FORMAT: Method name contains invalid characters or is too long',
    invalidParamsObject: 'INVALID_PARAMS: Parameters must be a non-null object',
    paramTooLong: (key) => `PARAM_TOO_LONG: Parameter "${key}" exceeds maximum length`,
    paramOutOfRange: (key) => `PARAM_OUT_OF_RANGE: Numeric parameter "${key}" is out of range or non-finite`,
    methodParamEmpty: 'Method parameter cannot be empty',
    invalidMethodType: 'INVALID_METHOD: Method must be a non-empty string',
    malformedDllResponse: 'MALFORMED_DLL_RESPONSE: Native component returned malformed JSON',
    unknownDllError: 'Native component returned an unknown error',
    hostIpcFailed: (pluginName, method) => `HOST_IPC_FAILED: ${pluginName}.${method} call failed`,
    hostUnavailable: (pluginName, method) => `HOST_UNAVAILABLE: ${pluginName}.${method} host interface not ready`,
    callFailed: 'Call failed',
    movedToTrash: 'Moved to Trash',
    deleteFailed: 'Delete failed',
    revealedInFolder: 'Revealed in folder',
    revealFailed: 'Failed to reveal item',
    opened: 'Opened',
    openFailed: 'Failed to open',
    pluginCallNotReady: 'Plugin invocation not ready'
  }
}

function ipcStrings() {
  const locale = getLocale()
  return NATIVE_IPC_MESSAGES[locale] ?? NATIVE_IPC_MESSAGES['en-US']
}
/**
 * ZTools 真实宿主 IPC 与系统能力桥接层 (Real Host IPC Bridge)
 *
 * 严格遵循《ZTools Declarative UI 2.0 架构与 35 款原生插件全量升级规范》5.1 真实环境铁律：
 * - 在真实 Electron 宿主环境中，100% 走通 Preload (__ztoolsElectron.transport.methods / window.ztools / __ztoolsLauncher) 真实调用链路
 * - 严禁在真实环境中因参数格式或嵌套响应结构差异而回退到假数据
 */

let ipcReqSeq = 1
const realFileSizeCache = new Map<string, number>()

export function nextMessageId(prefix = 'ipc'): string {
  ipcReqSeq = (ipcReqSeq + 1) % 1_000_000
  return `${prefix}_${Date.now()}_${ipcReqSeq}`
}

/**
 * 判断当前是否处于真实的 ZTools Electron 渲染进程宿主环境
 */
export function isRealElectronHost(hostOverride?: unknown): boolean {
  if (hostOverride) return false
  if (typeof window === 'undefined') return false
  const w = window as DynamicBridge
  return Boolean(
    w.__ztoolsElectron?.transport?.methods ||
    w.ztools?.transport?.call ||
    w.ztools?.transport?.methods
  )
}

function normalizeMethodParams(method: string, params: Record<string, unknown>): Record<string, unknown> {
  if (!params || typeof params !== 'object') return {}
  const next = { ...params }
  if (method === 'system_get_disk_usage') {
    const rawValue = next.drive ?? next.path
    if (typeof rawValue === 'string' && rawValue.trim()) {
      const rawDrive = rawValue.trim()
      if (rawDrive.startsWith('/')) {
        next.drive = rawDrive
      } else {
        const match = rawDrive.match(/^([A-Za-z]):/)
        next.drive = match ? `${match[1].toUpperCase()}:\\` : rawDrive.replace(/\//g, '\\')
      }
    } else {
      // 省略 drive 时交给主进程按当前平台自动解析默认系统卷（Windows 为 SystemDrive，POSIX 为 '/'）
      delete next.drive
    }
    delete next.path
  }
  return next
}

function normalizeMethodResult(method: string, payload: DynamicBridge): DynamicBridge {
  if (!payload || typeof payload !== 'object') return payload

  if (method === 'system_get_disk_usage') {
    const avail = typeof payload.available === 'number'
      ? payload.available
      : typeof payload.free === 'number'
      ? payload.free
      : Math.max(0, Number(payload.total || 0) - Number(payload.used || 0))
    return {
      ...payload,
      available: avail,
      free: avail
    }
  }

  if (method === 'system_get_hardware_summary') {
    const cpuModel =
      typeof payload.cpuModel === 'string' && payload.cpuModel.trim()
        ? payload.cpuModel.trim()
        : Array.isArray(payload.cpuModels) && payload.cpuModels.length > 0
        ? String(payload.cpuModels[0]).trim()
        : 'x86_64 Processor'
    return {
      ...payload,
      cpuModel
    }
  }

  if (method === 'system_get_battery_status') {
    // 宿主约定 percent 超出 0-100（如 255）表示无电池或电量未知，不能改写成 100%
    // 若宿主明确给出 hasBattery 布尔值，必须原样保留，仅在缺失时按合法电量推算
    const rawPct = payload.percent
    const validPct = typeof rawPct === 'number' && Number.isFinite(rawPct) && rawPct >= 0 && rawPct <= 100
    const hasBattery = typeof payload.hasBattery === 'boolean' ? payload.hasBattery : validPct
    return {
      ...payload,
      percent: validPct ? rawPct : null,
      hasBattery
    }
  }

  if (method === 'screen_get_all_displays') {
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload.displays)
      ? payload.displays
      : []
    return list.map((d: DynamicBridge) => ({
      ...d,
      label: d?.label || d?.name || `Display #${d?.id ?? 1}`
    }))
  }

  return payload
}

function extractIpcErrorMeta(errObj: DynamicBridge): {
  errorCode?: string
  errorDetails?: Record<string, unknown>
} {
  if (!errObj || typeof errObj !== 'object') return {}
  const errorCode =
    typeof errObj.errorCode === 'string' && errObj.errorCode.trim()
      ? errObj.errorCode.trim()
      : typeof errObj.code === 'string' && errObj.code.trim()
        ? errObj.code.trim()
        : undefined
  const rawDetails =
    errObj.errorDetails && typeof errObj.errorDetails === 'object' && !Array.isArray(errObj.errorDetails)
      ? (errObj.errorDetails as Record<string, unknown>)
      : errObj.details && typeof errObj.details === 'object' && !Array.isArray(errObj.details)
        ? (errObj.details as Record<string, unknown>)
        : undefined
  return {
    ...(errorCode ? { errorCode } : {}),
    ...(rawDetails ? { errorDetails: rawDetails } : {})
  }
}

function unwrapTransportResponse(
  method: string,
  raw: DynamicBridge
): { ok: boolean; data?: DynamicBridge; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> } {
  if (raw === null || raw === undefined) {
    return { ok: false, error: 'EMPTY_IPC_RESPONSE', errorCode: 'EMPTY_IPC_RESPONSE' }
  }
  if (typeof raw !== 'object') {
    return { ok: true, data: raw }
  }
  if (raw.success === false) {
    const errObj = raw.error
    const errMsg =
      typeof errObj === 'object' && errObj !== null
        ? String(errObj.message || errObj.code || JSON.stringify(errObj))
        : String(errObj || ipcStrings().ipcCallFailed)
    return { ok: false, error: errMsg, ...extractIpcErrorMeta(raw), ...extractIpcErrorMeta(errObj) }
  }

  const firstLayer = 'data' in raw && raw.data !== undefined ? raw.data : raw
  if (firstLayer && typeof firstLayer === 'object' && !Array.isArray(firstLayer)) {
    if (firstLayer.success === false) {
      const errObj = firstLayer.error
      const errMsg =
        typeof errObj === 'object' && errObj !== null
          ? String(errObj.message || errObj.code || JSON.stringify(errObj))
          : String(errObj || ipcStrings().ipcInnerFailed)
      return { ok: false, error: errMsg, ...extractIpcErrorMeta(firstLayer), ...extractIpcErrorMeta(errObj) }
    }
    if ('data' in firstLayer && firstLayer.data !== undefined) {
      return { ok: true, data: normalizeMethodResult(method, firstLayer.data) }
    }
  }

  return { ok: true, data: normalizeMethodResult(method, firstLayer) }
}

/**
 * 调用 Electron Preload Transport 方法（自动封装合法的 alphanumeric messageId 与双层解包）
 */
export async function callHostTransport<T = DynamicBridge>(
  method: string,
  params: Record<string, unknown> = {},
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; data?: T; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }> {
  const normalizedParams = normalizeMethodParams(method, params)

  // 1. 测试注入的 hostOverride 优先
  if (hostOverride) {
    if (typeof hostOverride[method] === 'function') {
      try {
        const res = await hostOverride[method](normalizedParams)
        const unwrapped = unwrapTransportResponse(method, res)
        return unwrapped as { ok: boolean; data?: T; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
      } catch (err: DynamicBridge) {
        return { ok: false, error: err instanceof Error ? err.message : String(err), ...extractIpcErrorMeta(err) }
      }
    }
    if (typeof hostOverride?.transport?.call === 'function') {
      try {
        const res = await hostOverride.transport.call(method, normalizedParams)
        const unwrapped = unwrapTransportResponse(method, res)
        return unwrapped as { ok: boolean; data?: T; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
      } catch (err: DynamicBridge) {
        return { ok: false, error: err instanceof Error ? err.message : String(err), ...extractIpcErrorMeta(err) }
      }
    }
  }

  if (typeof window === 'undefined') {
    return { ok: false, error: 'NO_WINDOW_ENV', errorCode: 'NO_WINDOW_ENV' }
  }

  const w = window as DynamicBridge
  const methods = w.__ztoolsElectron?.transport?.methods || w.ztools?.transport?.methods
  const fn = methods?.[method]

  if (typeof fn === 'function') {
    try {
      const messageId = nextMessageId(method.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 24))
      const raw = await fn({ messageId, params: normalizedParams })
      return unwrapTransportResponse(method, raw) as { ok: boolean; data?: T; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
    } catch (err: DynamicBridge) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), ...extractIpcErrorMeta(err) }
    }
  }

  if (typeof w.ztools?.transport?.call === 'function') {
    try {
      const raw = await w.ztools.transport.call(method, normalizedParams)
      return unwrapTransportResponse(method, raw) as { ok: boolean; data?: T; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
    } catch (err: DynamicBridge) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), ...extractIpcErrorMeta(err) }
    }
  }

  return { ok: false, error: `METHOD_NOT_AVAILABLE: ${method}`, errorCode: 'METHOD_NOT_AVAILABLE' }
}

export interface RealDiskDriveInfo {
  drive: string
  label?: string
  fileSystem?: string
  capacityGroup?: string
  totalBytes: number
  usedBytes: number
  availableBytes: number
  usagePercent: number
}

function normalizeDriveFilterKey(value: string): string {
  const raw = String(value || '').trim()
  if (!raw) return ''
  if (raw.startsWith('/')) return raw.replace(/\/+$/, '') || '/'
  const match = raw.match(/^([A-Za-z]):?[\\/]?$/)
  return match ? `${match[1].toUpperCase()}:` : raw.toUpperCase()
}

/**
 * 通过宿主 `system_list_volumes` 枚举本机真实已挂载卷，严禁盲猜盘符调用 `system_get_disk_usage`。
 * 若传入非空 `candidateLetters`，仅对宿主返回的真实卷做过滤，绝不向不存在的盘符发起探测。
 */
export async function probeRealDiskDrives(
  candidateLetters?: string[],
  hostOverride?: DynamicBridge
): Promise<RealDiskDriveInfo[]> {
  const res = await callHostTransport<{ volumes?: unknown[] }>('system_list_volumes', {}, hostOverride)
  if (!res.ok || !Array.isArray(res.data?.volumes)) {
    return []
  }

  const filterSet =
    Array.isArray(candidateLetters) && candidateLetters.length > 0
      ? new Set(candidateLetters.map(normalizeDriveFilterKey).filter(Boolean))
      : null

  const drives: RealDiskDriveInfo[] = []
  for (const item of res.data.volumes) {
    if (!item || typeof item !== 'object') continue
    const v = item as Record<string, unknown>
    const volumePath = typeof v.path === 'string' ? v.path.trim() : ''
    const total = Number(v.totalBytes)
    const used = Number(v.usedBytes)
    const available = Number(v.availableBytes)
    if (
      !volumePath ||
      !Number.isFinite(total) ||
      total <= 0 ||
      !Number.isFinite(used) ||
      used < 0 ||
      !Number.isFinite(available) ||
      available < 0
    ) {
      continue
    }
    const normalizedDrive = volumePath.replace(/^([A-Za-z]:)[\\/]$/, '$1')
    if (filterSet && !filterSet.has(normalizeDriveFilterKey(normalizedDrive))) {
      continue
    }
    drives.push({
      drive: normalizedDrive,
      label: typeof v.label === 'string' && v.label.trim() ? v.label.trim() : volumePath,
      fileSystem: typeof v.fileSystem === 'string' ? v.fileSystem.trim() : '',
      capacityGroup: typeof v.capacityGroup === 'string' && v.capacityGroup.trim() ? v.capacityGroup.trim() : volumePath,
      totalBytes: total,
      usedBytes: used,
      availableBytes: available,
      usagePercent: Math.round((used / total) * 100)
    })
  }

  return drives
}

/**
 * 获取本机真实系统特殊路径（支持 home 派生标准子目录兜底，自动兼容 Windows 与 macOS/POSIX）
 */
export async function getRealSystemPath(
  name: 'home' | 'appData' | 'userData' | 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos' | 'temp' | 'cache',
  hostOverride?: DynamicBridge
): Promise<string> {
  const res = await callHostTransport<DynamicBridge>('system_get_path', { name }, hostOverride)
  if (res.ok && res.data) {
    if (typeof res.data === 'string' && res.data.trim().length > 0) {
      return res.data.trim()
    }
    if (typeof res.data.path === 'string' && res.data.path.trim().length > 0) {
      return res.data.path.trim()
    }
  }

  if (name !== 'home') {
    const home = await getRealSystemPath('home', hostOverride)
    if (home) {
      const isPosix = home.startsWith('/')
      const subMap: Record<string, string> = isPosix
        ? {
            desktop: `${home}/Desktop`,
            documents: `${home}/Documents`,
            downloads: `${home}/Downloads`,
            music: `${home}/Music`,
            pictures: `${home}/Pictures`,
            videos: `${home}/Videos`,
            appData: `${home}/Library/Application Support`,
            userData: `${home}/Library/Application Support/ZTools`,
            temp: '/tmp',
            cache: `${home}/Library/Caches`
          }
        : {
            desktop: `${home}\\Desktop`,
            documents: `${home}\\Documents`,
            downloads: `${home}\\Downloads`,
            music: `${home}\\Music`,
            pictures: `${home}\\Pictures`,
            videos: `${home}\\Videos`,
            appData: `${home}\\AppData\\Roaming`,
            userData: `${home}\\AppData\\Roaming\\ZTools`,
            temp: `${home}\\AppData\\Local\\Temp`,
            cache: `${home}\\AppData\\Local`
          }
      if (subMap[name]) return subMap[name]
    }
  }

  return ''
}

export type RealDriveUsageInfo = RealDiskDriveInfo

export interface RealIndexedFileEntry {
  name: string
  path: string
  ext: string
  isDir: boolean
  isDirectory: boolean
  size: number
  sizeBytes: number
  mtime: number
  mtimeMs: number
  lastModifiedMs: number
}

export interface RealDirectorySubdirSummary {
  name: string
  path: string
  fileCount: number
  totalBytes: number
  mtime: number
  /** 体积不是完整统计（宿主扫描截断且独立统计超时 / 无权限），totalBytes 只是下限 */
  approximate?: boolean
}

export interface RealDirectoryScanResult extends Iterable<RealIndexedFileEntry> {
  files: RealIndexedFileEntry[]
  totalFiles: number
  fileCount: number
  totalBytes: number
  subdirs: RealDirectorySubdirSummary[]
  /** 宿主扫描达到条目上限后停止：files / totalFiles 只是已遍历部分的抽样 */
  truncated?: boolean
  /** totalBytes 为近似值（下限） */
  approximate?: boolean
  /** 宿主实际遍历的条目数 */
  visitedEntries?: number
  /** 目录本身不存在（ENOENT） */
  missing?: boolean
  /** 读取失败的真实原因；已有文件仍可使用，但不能当作完整结果。 */
  error?: string
}

interface ScanResultMeta {
  truncated?: boolean
  approximate?: boolean
  visitedEntries?: number
  missing?: boolean
}

export interface ScanDirectoryTreeOptions {
  maxDepth?: number
  maxFiles?: number
  collectTopN?: number
  filterExt?: RegExp
  /** 为 true 时，目录本身不存在（ENOENT）按空目录处理，不返回 error（权限拒绝/读取失败仍照常报错） */
  ignoreMissing?: boolean
  /** Top-N 保留与排序方式：默认按体积降序，下载/录屏等时效场景可传 mtime-desc */
  sortBy?: 'size-desc' | 'mtime-desc'
  /** 仅当调用方确认目标目录已通过系统对话框获得宿主授权时，才允许在 dir: 扫描不可用后回落至 filesystem_get_directory_contents */
  allowAuthorizedFsFallback?: boolean
  hostOverride?: DynamicBridge
}

function extractFileExt(fileNameOrPath: string): string {
  const base = String(fileNameOrPath || '').split(/[\\/]/).pop() || ''
  const dotIdx = base.lastIndexOf('.')
  return dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : ''
}

function normalizeIndexedFileEntry(f: DynamicBridge): RealIndexedFileEntry {
  const p = String(f?.path || '')
  const name = String(f?.name || p.split(/[\\/]/).pop() || '')
  const sz = Number(f?.size ?? f?.sizeBytes ?? 0)
  const isDir = Boolean(f?.is_dir || f?.isDir || f?.isDirectory)
  const rawMtime = Number(f?.mtime ?? f?.mtimeMs ?? 0)
  const validMtime = Number.isFinite(rawMtime) && rawMtime > 0
  const mtimeMs = validMtime ? (rawMtime > 1e11 ? rawMtime : rawMtime * 1000) : 0
  const mtimeSec = validMtime ? (rawMtime > 1e11 ? Math.floor(rawMtime / 1000) : rawMtime) : 0
  if (p && sz >= 0) realFileSizeCache.set(p, sz)
  return {
    name,
    path: p,
    ext: extractFileExt(name || p),
    isDir,
    isDirectory: isDir,
    size: sz,
    sizeBytes: sz,
    mtime: mtimeSec,
    mtimeMs,
    lastModifiedMs: mtimeMs
  }
}

function makeScanResult(
  files: RealIndexedFileEntry[],
  totalFiles: number,
  totalBytes: number,
  subdirs: RealDirectorySubdirSummary[],
  meta: ScanResultMeta = {}
): RealDirectoryScanResult {
  return {
    files,
    totalFiles,
    fileCount: totalFiles,
    totalBytes,
    subdirs,
    ...(meta.truncated ? { truncated: true } : {}),
    ...(meta.approximate ? { approximate: true } : {}),
    ...(meta.missing ? { missing: true } : {}),
    ...(typeof meta.visitedEntries === 'number' ? { visitedEntries: meta.visitedEntries } : {}),
    [Symbol.iterator]() {
      return files[Symbol.iterator]()
    }
  }
}

/**
 * 调用客户端的原生文件索引组件 (ztools-indexer) 检索文件
 */
export async function searchRealIndexedFiles(
  query: string,
  limit = 40,
  hostOverride?: DynamicBridge
): Promise<RealIndexedFileEntry[]> {
  if (!query || !query.trim()) return []
  const q = query.trim()
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit || 40)))

  try {
    const res = await callHostTransport<{ files?: DynamicBridge[] }>(
      'system_search_files',
      { query: q, limit: safeLimit },
      hostOverride
    )
    if (res.ok && res.data && Array.isArray(res.data.files)) {
      return res.data.files.map(normalizeIndexedFileEntry)
    }

    if (!hostOverride && typeof window !== 'undefined') {
      const w = window as DynamicBridge
      if (typeof w.__ztoolsLauncher?.searchFiles === 'function') {
        const rawOuter = await w.__ztoolsLauncher.searchFiles(q, safeLimit)
        const raw = rawOuter && typeof rawOuter === 'object' && 'data' in rawOuter && rawOuter.data ? rawOuter.data : rawOuter
        if (raw && Array.isArray(raw.files)) {
          return raw.files.map(normalizeIndexedFileEntry)
        }
      }
    }
  } catch {
    // ignore
  }
  return []
}

/**
 * 深度扫描指定真实物理目录树（支持符号链接穿透，如 AppData\Roaming\Tencent -> D:\Local\Roaming\Tencent）
 * 返回该目录下 Top 文件列表、全树真实文件总数、全树真实总字节数与一级子目录汇总
 */
export async function scanRealDirectoryTree(
  dirPath: string,
  limitOrOptions: number | ScanDirectoryTreeOptions = 160,
  hostOverrideArg?: DynamicBridge
): Promise<RealDirectoryScanResult> {
  const result = await scanDirectoryTreeWithError(dirPath, limitOrOptions, hostOverrideArg)
  return result.error ? { ...result.scan, error: result.error } : result.scan
}

/** 仅当正则明确声明了扩展名（含 `\.`）时提取后缀列表，避免把 `thumbcache|iconcache` 等文件名关键词误拆成假扩展名 */
function extractExtensionTokensFromFilter(filterExt: RegExp): string[] {
  const src = filterExt.source
  if (!src.includes('\\.')) return []
  const afterDot = src.slice(src.indexOf('\\.') + 2)
  const rawTokens = afterDot.match(/[a-z0-9]{1,8}/gi) || []
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of rawTokens) {
    const lower = token.toLowerCase()
    if (!lower || seen.has(lower)) continue
    seen.add(lower)
    out.push(lower)
  }
  return out
}

function isMissingDirectoryError(res: { error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }): boolean {
  if (res.errorDetails?.reason === 'ENOENT' || res.errorCode === 'ENOENT') return true
  const msg = String(res.error || '')
  return /Directory does not exist|ENOENT/i.test(msg)
}

/** 一次界面扫描的错误与抽样截断汇总；多个目录并行扫描时保留可读目录的结果。 */
export function createDirectoryScanner(hostOverride?: DynamicBridge) {
  const failures = new Map<string, string>()
  const truncatedDirs = new Set<string>()
  return {
    async scan(dir: string, options: number | ScanDirectoryTreeOptions = 160) {
      const result = await scanRealDirectoryTree(dir, options, hostOverride)
      const ignoreMissing = typeof options === 'object' && options !== null && options.ignoreMissing === true
      const error = result.missing && ignoreMissing ? '' : (result.error || '')
      if (error) {
        failures.set(dir, error)
        truncatedDirs.delete(dir)
      } else {
        failures.delete(dir)
        if (result.truncated || result.approximate) {
          truncatedDirs.add(dir)
        } else {
          truncatedDirs.delete(dir)
        }
      }
      return result
    },
    get error(): string | undefined {
      if (!failures.size) return undefined
      const s = ipcStrings()
      const details = [...failures].slice(0, 3).map(([dir, error]) => `${dir}${s.dirErrorColon}${error}`).join(s.dirEntrySep)
      return s.dirReadFailed(details, Math.max(0, failures.size - 3))
    },
    /** 仅因大目录条目上限抽样截断（且无真实读取错误）的目录数量 */
    get truncatedCount(): number {
      return truncatedDirs.size
    }
  }
}

/** scanRealDirectoryTree 的实现：额外带回读取失败原因（目录不存在 / 为空 / 无权限 / 载荷异常） */
async function scanDirectoryTreeWithError(
  dirPath: string,
  limitOrOptions: number | ScanDirectoryTreeOptions,
  hostOverrideArg?: DynamicBridge
): Promise<{ scan: RealDirectoryScanResult; error?: string }> {
  const empty = makeScanResult([], 0, 0, [])
  if (!dirPath || !dirPath.trim()) return { scan: empty, error: 'EMPTY_DIRECTORY_PATH' }
  const targetDir = dirPath.trim()

  const opts: ScanDirectoryTreeOptions =
    typeof limitOrOptions === 'number'
      ? { maxFiles: limitOrOptions, hostOverride: hostOverrideArg }
      : { ...limitOrOptions, hostOverride: limitOrOptions?.hostOverride ?? hostOverrideArg }

  const rawLimit = opts.maxFiles ?? opts.collectTopN ?? 160
  const safeLimit = Math.min(200, Math.max(1, Math.floor(rawLimit || 160)))
  const hostOverride = opts.hostOverride
  const filterExt = opts.filterExt
  const ignoreMissing = opts.ignoreMissing === true
  const dirQuery = `dir:${targetDir}`

  try {
    let rawPayload: DynamicBridge = null
    const searchParams: Record<string, unknown> = {
      query: dirQuery,
      limit: safeLimit,
      ...(opts.sortBy ? { sortBy: opts.sortBy } : {})
    }
    const res = await callHostTransport<DynamicBridge>(
      'system_search_files',
      searchParams,
      hostOverride
    )
    if (res.ok && res.data && res.data.degraded !== true) {
      rawPayload = res.data
    } else if (!res.ok && ignoreMissing && isMissingDirectoryError(res)) {
      const missingScan = makeScanResult([], 0, 0, [], { missing: true })
      return { scan: missingScan }
    }
    if (!rawPayload && !hostOverride && res.errorCode === 'METHOD_NOT_AVAILABLE' && typeof window !== 'undefined') {
      const w = window as DynamicBridge
      if (typeof w.__ztoolsLauncher?.searchFiles === 'function') {
        const rawOuter = await w.__ztoolsLauncher.searchFiles(dirQuery, safeLimit)
        const candidate =
          rawOuter && typeof rawOuter === 'object' && 'data' in rawOuter && rawOuter.data
            ? rawOuter.data
            : rawOuter
        if (candidate && candidate.degraded !== true && candidate.success !== false) {
          rawPayload = candidate
        }
      }
    }

    if (
      rawPayload &&
      Array.isArray(rawPayload.files)
    ) {
      let files: RealIndexedFileEntry[] = rawPayload.files.map(normalizeIndexedFileEntry)
      if (filterExt instanceof RegExp) {
        files = files.filter(f => !f.isDir && (filterExt.test(f.name) || filterExt.test(f.ext)))
        // 若目录 Top-N 大文件均为其他后缀，使用 MFT 索引直接检索明确声明的目标扩展名
        if (files.length === 0 && !hostOverride) {
          const extTokens = extractExtensionTokensFromFilter(filterExt)
          if (extTokens.length > 0) {
            // 只接受确实位于目标目录下的检索结果，不能用别处同后缀文件冒充目录内容
            const prefixLower = `${targetDir.replace(/[\\/]+$/, '')}${isWindowsStylePath(targetDir) ? '\\' : '/'}`.toLowerCase()
            const extraLists = await Promise.all(
              extTokens.map(ext => searchRealIndexedFiles(`.${ext}`, 30, hostOverride))
            )
            const seen = new Set<string>()
            for (const list of extraLists) {
              for (const item of list) {
                if (!item.isDir && item.size > 0 && !seen.has(item.path)) {
                  if (item.path.replace(/\//g, isWindowsStylePath(targetDir) ? '\\' : '/').toLowerCase().startsWith(prefixLower)) {
                    seen.add(item.path)
                    files.push(item)
                  }
                }
              }
            }
          }
        }
      }
      // 先基于过滤后的完整命中集合计算总文件数与总字节数，再按 collectTopN 裁剪样本列表
      const matchedCount = files.length
      const matchedBytes = files.reduce((acc, f) => acc + (f.isDir ? 0 : f.size), 0)
      if (typeof opts.collectTopN === 'number' && opts.collectTopN > 0 && files.length > opts.collectTopN) {
        files = files.slice(0, opts.collectTopN)
      }
      const subdirs: RealDirectorySubdirSummary[] = Array.isArray(rawPayload.subdirs)
        ? rawPayload.subdirs.map((s: DynamicBridge) => ({
            name: String(s.name || ''),
            path: String(s.path || ''),
            fileCount: Number(s.file_count ?? s.fileCount ?? 0),
            totalBytes: Number(s.total_bytes ?? s.totalBytes ?? 0),
            mtime: Number(s.mtime || 0),
            ...(s.approximate === true ? { approximate: true } : {})
          }))
        : []
      const totalFilesCount =
        filterExt instanceof RegExp ? matchedCount : Number(rawPayload.total_matches ?? matchedCount)
      const totalBytesCount =
        filterExt instanceof RegExp ? matchedBytes : Number(rawPayload.total_bytes ?? matchedBytes)
      const visited = Number(rawPayload.visited_entries)
      return {
        scan: makeScanResult(files, totalFilesCount, totalBytesCount, subdirs, {
          truncated: rawPayload.truncated === true,
          approximate: rawPayload.approximate === true,
          ...(Number.isFinite(visited) && visited >= 0 ? { visitedEntries: visited } : {})
        }),
        ...(typeof rawPayload.scan_error === 'string' && rawPayload.scan_error ? { error: rawPayload.scan_error } : {})
      }
    }

    // 默认禁止自动回落至 filesystem_get_directory_contents，避免对未获对话框授权的系统/业务目录刷出 PERMISSION_DENIED；
    // 仅当调用方显式声明目标目录已授权（allowAuthorizedFsFallback: true）时才回落。
    if (opts.allowAuthorizedFsFallback === true) {
      const listing = await listDirectoryViaFilesystem(targetDir, hostOverride, { withSizes: true, limit: safeLimit })
      if (listing.ok && listing.entries.length > 0) {
        const files: RealIndexedFileEntry[] = []
        let totalBytes = 0
        for (const entry of listing.entries) {
          if (filterExt instanceof RegExp && !filterExt.test(entry.name) && !filterExt.test(entry.ext)) {
            continue
          }
          files.push(entry)
          totalBytes += entry.isDir ? 0 : entry.size
        }
        const incomplete = listing.entries.some(entry => entry.isDir) || listing.entries.length >= safeLimit
        return {
          scan: makeScanResult(files, files.filter(file => !file.isDir).length, totalBytes, [], { approximate: incomplete }),
          ...(incomplete ? { error: res.error || ipcStrings().deepScanUnavailable } : {})
        }
      }
      return listing.ok ? { scan: empty } : { scan: empty, error: listing.error || 'DIRECTORY_READ_FAILED' }
    }
    return { scan: empty, error: res.error || ipcStrings().deepScanUnavailable }
  } catch (error) {
    return { scan: empty, error: error instanceof Error ? error.message : String(error) }
  }
}


/** 目录读取不到任何条目（不存在 / 为空 / 无权限）时的错误码 */
export const DIRECTORY_EMPTY_OR_UNREADABLE = 'DIRECTORY_EMPTY_OR_UNREADABLE'

export interface RealDirectoryListingResult {
  /** 目录内条目的完整路径；读取失败时为空数组 */
  entries: string[]
  /** 读取失败或目录为空时的错误码 / 宿主错误信息 */
  error?: string
}

export interface RealDirectChildrenResult {
  /** 目录的直接子项（子目录在前），按路径去重 */
  entries: RealIndexedFileEntry[]
  /** 宿主扫描达到条目上限，可能只返回了部分直接子项 */
  partial: boolean
  /** 宿主已确认该目录为空（无需再二次调用 filesystem_get_directory_contents 探测） */
  empty?: boolean
  error?: string
}

function stripTrailingSeparators(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '')
  return trimmed || p.slice(0, 1)
}

function isWindowsStylePath(p: string): boolean {
  return /^[A-Za-z]:/.test(p) || p.startsWith('\\\\') || (p.includes('\\') && !p.includes('/'))
}

function comparablePath(p: string): string {
  const stripped = stripTrailingSeparators(String(p || '').trim())
  return isWindowsStylePath(stripped) ? stripped.replace(/\//g, '\\').toLowerCase() : stripped
}

function parentDirOf(p: string): string {
  const stripped = stripTrailingSeparators(String(p || ''))
  const idx = Math.max(stripped.lastIndexOf('/'), stripped.lastIndexOf('\\'))
  if (idx < 0) return ''
  if (idx === 0) return stripped.slice(0, 1)
  const parent = stripped.slice(0, idx)
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent
}

function isDirectChildPath(dirPath: string, candidate: string): boolean {
  if (!candidate) return false
  return comparablePath(parentDirOf(candidate)) === comparablePath(dirPath)
}

function joinChildPath(dirPath: string, name: string): string {
  const sep = isWindowsStylePath(dirPath) ? '\\' : '/'
  const base = dirPath.replace(/[\\/]+$/, '')
  return `${base}${sep}${name}`
}

/**
 * 通过 filesystem_get_directory_contents 读取一级目录（需宿主授权）。
 * 宿主真实返回 { success, files: [{ name, size, isDirectory, lastModified }] }（name 为文件名）；
 * 兼容旧测试替身返回的完整路径字符串数组。
 */
async function listDirectoryViaFilesystem(
  dirPath: string,
  hostOverride: DynamicBridge,
  options: { withSizes?: boolean; limit?: number } = {}
): Promise<{ ok: boolean; entries: RealIndexedFileEntry[]; error?: string }> {
  const res = await callHostTransport<DynamicBridge>('filesystem_get_directory_contents', { path: dirPath }, hostOverride)
  if (!res.ok) return { ok: false, entries: [], error: res.error || 'DIRECTORY_READ_FAILED' }
  const data = res.data
  const rawList: unknown[] | null = Array.isArray(data) ? data : Array.isArray(data?.files) ? data.files : null
  if (!rawList) return { ok: false, entries: [], error: 'INVALID_DIRECTORY_PAYLOAD' }

  const limit = Math.max(1, Math.floor(options.limit ?? 1000))
  const nowSec = Math.floor(Date.now() / 1000)
  const entries: RealIndexedFileEntry[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (entries.length >= limit) break
    let entry: RealIndexedFileEntry | null = null
    if (typeof item === 'string') {
      const itemPath = item.trim()
      if (!itemPath) continue
      const name = itemPath.split(/[\\/]/).pop() || itemPath
      const sz = options.withSizes ? await getRealFileSize(itemPath, hostOverride) : 0
      entry = normalizeIndexedFileEntry({
        name,
        path: itemPath,
        isDir: sz === 0 && !name.includes('.'),
        size: sz,
        mtime: nowSec
      })
    } else if (item && typeof item === 'object' && typeof (item as DynamicBridge).name === 'string') {
      const raw = item as DynamicBridge
      const rawName = raw.name.trim()
      if (!rawName || rawName === '.' || rawName === '..') continue
      // 只接受文件名，或确实位于该目录下的完整路径，拒绝越界路径
      const fullPath = /[\\/]/.test(rawName) ? rawName : joinChildPath(dirPath, rawName)
      if (!isDirectChildPath(dirPath, fullPath)) continue
      const isDir = Boolean(raw.isDirectory ?? raw.isDir ?? raw.is_dir)
      const parsedMtime = Date.parse(String(raw.lastModified || ''))
      entry = normalizeIndexedFileEntry({
        name: fullPath.split(/[\\/]/).pop() || rawName,
        path: fullPath,
        isDir,
        size: isDir ? 0 : Math.max(0, Number(raw.size) || 0),
        mtime: Number.isFinite(parsedMtime) ? parsedMtime : nowSec
      })
    }
    if (!entry || seen.has(entry.path)) continue
    seen.add(entry.path)
    entries.push(entry)
  }
  return { ok: true, entries }
}

/**
 * 读取真实目录下的条目路径（真实宿主中优先走 dir: 扫描：一级子目录 + 全树 Top-N 大文件），并返回失败原因。
 * 目录不存在、为空或无权限时返回空列表与错误码，绝不用全盘关键词搜索结果冒充目录内容。
 */
export async function listRealDirectoryContentsResult(
  dirPath: string,
  hostOverride?: DynamicBridge,
  options: { allowAuthorizedFsFallback?: boolean } = {}
): Promise<RealDirectoryListingResult> {
  if (!dirPath || !dirPath.trim()) return { entries: [], error: 'EMPTY_DIRECTORY_PATH' }
  const targetDir = dirPath.trim()

  const { scan: tree, error } = await scanDirectoryTreeWithError(targetDir, {
    maxFiles: 60,
    hostOverride,
    ...(options.allowAuthorizedFsFallback ? { allowAuthorizedFsFallback: true } : {})
  })
  const paths: string[] = []
  for (const s of tree.subdirs) {
    if (s.path) paths.push(s.path)
  }
  for (const f of tree.files) {
    if (f.path) paths.push(f.path)
  }
  if (paths.length > 0) return { entries: Array.from(new Set(paths)) }
  if (!error) return { entries: [], error: DIRECTORY_EMPTY_OR_UNREADABLE }

  if (options.allowAuthorizedFsFallback === true) {
    const listing = await listDirectoryViaFilesystem(targetDir, hostOverride)
    if (!listing.ok) return { entries: [], error: listing.error }
    if (listing.entries.length === 0) return { entries: [], error: DIRECTORY_EMPTY_OR_UNREADABLE }
    return { entries: listing.entries.map(e => e.path) }
  }
  return { entries: [], error }
}

/**
 * 读取真实目录下的条目路径（保持旧签名：失败时返回空数组，需要失败原因请用 listRealDirectoryContentsResult）
 */
export async function listRealDirectoryContents(
  dirPath: string,
  hostOverride?: DynamicBridge
): Promise<string[]> {
  return (await listRealDirectoryContentsResult(dirPath, hostOverride)).entries
}

/**
 * 只列出目录的直接子项（子目录 + 直接位于该目录下的文件），用于文件夹预览、按目录改名等场景。
 * dir: 扫描结果中只保留 subdirs 与父目录等于 dirPath 的文件；扫描达到上限时 partial=true，由插件如实提示「仅显示部分」。
 */
export async function listDirectChildren(
  dirPath: string,
  hostOverride?: DynamicBridge
): Promise<RealDirectChildrenResult> {
  if (!dirPath || !dirPath.trim()) return { entries: [], partial: false, error: 'EMPTY_DIRECTORY_PATH' }
  const targetDir = dirPath.trim()
  const scanLimit = 200
  const entries: RealIndexedFileEntry[] = []
  const seen = new Set<string>()
  const push = (entry: RealIndexedFileEntry) => {
    const key = comparablePath(entry.path)
    if (!entry.path || seen.has(key)) return
    seen.add(key)
    entries.push(entry)
  }

  const { scan: tree, error } = await scanDirectoryTreeWithError(targetDir, { maxFiles: scanLimit, hostOverride })
  for (const s of tree.subdirs) {
    if (!s.path || !isDirectChildPath(targetDir, s.path)) continue
    push(
      normalizeIndexedFileEntry({
        name: s.name || s.path.split(/[\\/]/).pop(),
        path: s.path,
        isDir: true,
        size: s.totalBytes,
        mtime: s.mtime
      })
    )
  }
  let directFileCount = 0
  for (const f of tree.files) {
    if (!isDirectChildPath(targetDir, f.path)) continue
    directFileCount++
    push(f)
  }
  // 宿主 total_matches 是全树文件数、subdirs[].file_count 是各子目录全树文件数，差值即直接子文件数；
  // 拿到的直接子文件少于它就说明被 Top-N 截断了。计数不可用时按是否达到扫描上限判断
  const expectedDirectFiles = tree.totalFiles - tree.subdirs.reduce((sum, d) => sum + (Number(d.fileCount) || 0), 0)
  const partial =
    Number.isFinite(expectedDirectFiles) && expectedDirectFiles >= 0
      ? directFileCount < expectedDirectFiles
      : tree.files.length >= scanLimit
  if (entries.length > 0) {
    return { entries, partial }
  }

  if (tree.files.length > 0) {
    // dir: 扫描只返回了深层文件（直接子文件被 Top-N 截掉），如实标注部分结果
    return { entries: [], partial: true, error: DIRECTORY_EMPTY_OR_UNREADABLE }
  }
  if (!error) {
    // 宿主明确返回空目录且无错误：直接标注 empty: true，避免调用方再二次调用 filesystem_get_directory_contents
    return { entries: [], partial: false, empty: true }
  }
  return { entries: [], partial: false, error }
}

/**
 * 获取真实文件字节大小（优先用扫描结果里的大小，再走 filesystem_get_file_size）；读不到时返回 0
 */
export async function getRealFileSize(
  filePath: string,
  hostOverride?: DynamicBridge
): Promise<number> {
  if (!filePath) return 0
  if (!hostOverride && realFileSizeCache.has(filePath)) {
    const cached = realFileSizeCache.get(filePath)!
    if (cached > 0) return cached
  }
  const res = await callHostTransport<DynamicBridge>('filesystem_get_file_size', { path: filePath }, hostOverride)
  // 客户端返回 { success, size }（目录时 size 为 -1），旧的测试替身直接返回数字
  const size = typeof res.data === 'number' ? res.data : res.data?.size
  if (res.ok && typeof size === 'number' && Number.isFinite(size) && size >= 0) {
    realFileSizeCache.set(filePath, size)
    return size
  }
  return 0
}

/**
 * 在访达 / 资源管理器中定位并高亮文件或目录。
 * 定位失败直接返回 false，不能改用“打开”：对可执行文件那等于运行它。
 */
export async function showRealItemInFolder(
  fullPath: string,
  hostOverride?: DynamicBridge
): Promise<boolean> {
  if (!fullPath) return false
  const res = await callHostTransport('shell_show_item_in_folder', { fullPath }, hostOverride)
  return res.ok
}

/**
 * 使用系统默认程序打开文件或目录
 */
export async function openRealPath(
  fullPath: string,
  hostOverride?: DynamicBridge
): Promise<boolean> {
  if (!fullPath) return false
  const res = await callHostTransport('shell_open_path', { fullPath }, hostOverride)
  return res.ok
}

/**
 * 将真实文件或目录移入系统回收站（安全可恢复删除）
 */
export async function trashRealItem(
  fullPath: string,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }> {
  if (!fullPath) return { ok: false, error: ipcStrings().pathEmpty }
  const res = await callHostTransport('shell_trash_item', { fullPath }, hostOverride)
  return {
    ok: res.ok,
    error: res.error,
    ...(!res.ok && res.errorCode ? { errorCode: res.errorCode } : {}),
    ...(!res.ok && res.errorDetails ? { errorDetails: res.errorDetails } : {})
  }
}

export interface NativeInvocationResult<T = DynamicBridge> {
  ok: boolean
  code: number
  message: string
  data?: T
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
}

export interface DllCapabilityResponse<T = DynamicBridge> {
  ok: boolean
  code: number
  data: T | null
  message?: string
  error?: string
  errorCode?: string
  errorDetails?: Record<string, unknown>
  pluginName: string
  method: string
  fromFallback?: boolean
}

/** 声明式能力菜单项及其调用回执，供相同宿主协议的插件共用。 */
export interface CapabilityActionItem {
  id: string
  title: string
  subtitle: string
  tag: string
  method: string
  params: Record<string, unknown>
}

export type PluginInvocationResult = Pick<
  DllCapabilityResponse<unknown>, 'ok' | 'pluginName' | 'method' | 'error' | 'errorCode' | 'errorDetails' | 'fromFallback'
> & { data?: unknown }

/** 多个原生能力插件共用的参数边界校验；保护目标由各插件按自身业务提供。 */
export function validateNativeCapabilityPayload(
  method: string,
  params: unknown,
  forbiddenPattern: RegExp,
  forbiddenReason: string
): { valid: boolean; error?: string } {
  const s = ipcStrings()
  if (typeof method !== 'string' || method.trim().length === 0) {
    return { valid: false, error: s.invalidMethodEmpty }
  }
  if (method.length > 128 || !/^[A-Za-z0-9_]+$/.test(method.trim())) {
    return { valid: false, error: s.invalidMethodFormat }
  }
  if (params === null || params === undefined || typeof params !== 'object' || Array.isArray(params)) {
    return { valid: false, error: s.invalidParamsObject }
  }

  const record = params as Record<string, unknown>
  for (const [key, val] of Object.entries(record)) {
    if (typeof val === 'string') {
      if (val.length > 4096) {
        return { valid: false, error: s.paramTooLong(key) }
      }
      if (forbiddenPattern.test(val)) {
        return { valid: false, error: `SECURITY_INTERCEPTED: ${forbiddenReason}` }
      }
    } else if (typeof val === 'number') {
      if (!Number.isFinite(val) || val < -1000 || val > 100_000_000) {
        return { valid: false, error: s.paramOutOfRange(key) }
      }
    }
  }

  return { valid: true }
}

export async function invokeDllPluginCapability<T = DynamicBridge>(
  pluginName: string,
  method: string,
  params: Record<string, DynamicBridge> = {},
  hostBridge?: DynamicBridge,
  offlineFallback?: () => T | Promise<T>
): Promise<DllCapabilityResponse<T>> {
  const s = ipcStrings()
  if (!method || typeof method !== 'string' || method.trim().length === 0) {
    return {
      ok: false,
      code: -1,
      data: null,
      message: s.methodParamEmpty,
      error: s.invalidMethodType,
      pluginName,
      method: String(method || '')
    }
  }

  const trimmedMethod = method.trim()

  const unwrapDllRawPayload = (raw: unknown, unwrapDataProperty: boolean): DllCapabilityResponse<T> => {
    let parsed: DynamicBridge = raw
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new Error(s.malformedDllResponse)
      }
    }
    if (parsed && typeof parsed === 'object') {
      if ('error' in parsed && parsed.error !== undefined && parsed.error !== null && parsed.error !== '') {
        const errMsg = `DLL_ERROR: ${String(parsed.error)}`
        return {
          ok: false,
          code: typeof parsed.code === 'number' ? parsed.code : -1,
          data: null,
          message: errMsg,
          error: errMsg,
          ...extractIpcErrorMeta(parsed),
          ...extractIpcErrorMeta(parsed.error),
          pluginName,
          method: trimmedMethod,
          fromFallback: false
        }
      }
      if ('ok' in parsed && parsed.ok === false) {
        const errMsg = `DLL_ERROR: ${String(parsed.error || parsed.message || s.unknownDllError)}`
        return {
          ok: false,
          code: typeof parsed.code === 'number' ? parsed.code : -1,
          data: null,
          message: errMsg,
          error: errMsg,
          ...extractIpcErrorMeta(parsed),
          ...extractIpcErrorMeta(parsed.error),
          pluginName,
          method: trimmedMethod,
          fromFallback: false
        }
      }
      const dataPayload = unwrapDataProperty && 'data' in parsed && parsed.data !== undefined ? parsed.data : parsed
      return {
        ok: true,
        code: typeof parsed.code === 'number' ? parsed.code : 0,
        data: dataPayload as T,
        message: typeof parsed.message === 'string' ? parsed.message : undefined,
        pluginName,
        method: trimmedMethod,
        fromFallback: false
      }
    }
    return {
      ok: true,
      code: 0,
      data: (parsed ?? null) as T,
      pluginName,
      method: trimmedMethod,
      fromFallback: false
    }
  }

  const wrapCaughtDllError = (err: unknown): DllCapabilityResponse<T> => {
    const message = err instanceof Error ? err.message : String(err)
    if (message.startsWith('MALFORMED_DLL_RESPONSE:')) {
      throw err
    }
    const errMsg = `NATIVE_CALL_FAILED: ${message}`
    return {
      ok: false,
      code: -1,
      data: null,
      message: errMsg,
      error: errMsg,
      ...extractIpcErrorMeta(err),
      pluginName,
      method: trimmedMethod,
      fromFallback: false
    }
  }

  if (hostBridge && typeof hostBridge.invokeNative === 'function') {
    try {
      const raw = await hostBridge.invokeNative(pluginName, trimmedMethod, params)
      return unwrapDllRawPayload(raw, true)
    } catch (err: unknown) {
      return wrapCaughtDllError(err)
    }
  }

  const runtimeHost = (hostBridge ?? (globalThis as Record<string, unknown>).ztools) as
    | { dllplugin?: { call?: (plugin: string, fn: string, payload: unknown) => Promise<unknown> | unknown } }
    | undefined

  const callFn = runtimeHost?.dllplugin?.call
  if (typeof callFn === 'function') {
    try {
      const raw = await callFn.call(runtimeHost?.dllplugin, pluginName, trimmedMethod, params)
      return unwrapDllRawPayload(raw, false)
    } catch (err: unknown) {
      return wrapCaughtDllError(err)
    }
  }

  const ipcRes = await callHostTransport<DynamicBridge>(
    'dllplugin_call',
    {
      plugin: pluginName,
      func: trimmedMethod,
      params
    },
    hostBridge
  )

  if (ipcRes.ok && ipcRes.data !== undefined && ipcRes.data !== null) {
    return unwrapDllRawPayload(ipcRes.data, false)
  }

  const isExplicitTransportFailure =
    typeof ipcRes.error === 'string' &&
    ipcRes.error.length > 0 &&
    ipcRes.error !== 'NO_WINDOW_ENV' &&
    !ipcRes.error.startsWith('METHOD_NOT_AVAILABLE:')

  if (
    isRealElectronHost(hostBridge) ||
    isRealElectronHost() ||
    Boolean((hostBridge as DynamicBridge)?.__isRealHost) ||
    isExplicitTransportFailure
  ) {
    const errMsg =
      ipcRes.error || s.hostIpcFailed(pluginName, trimmedMethod)
    return {
      ok: false,
      code: -1,
      data: null,
      message: errMsg,
      error: errMsg,
      ...(ipcRes.errorCode ? { errorCode: ipcRes.errorCode } : {}),
      ...(ipcRes.errorDetails ? { errorDetails: ipcRes.errorDetails } : {}),
      pluginName,
      method: trimmedMethod,
      fromFallback: false
    }
  }

  if (typeof offlineFallback === 'function') {
    const fallbackData = await offlineFallback()
    return {
      ok: true,
      code: 0,
      data: fallbackData,
      pluginName,
      method: trimmedMethod,
      fromFallback: true
    }
  }

  const unavailableMsg = s.hostUnavailable(pluginName, trimmedMethod)
  return {
    ok: false,
    code: -1,
    data: null,
    message: unavailableMsg,
    error: unavailableMsg,
    ...(ipcRes.errorCode ? { errorCode: ipcRes.errorCode } : {}),
    ...(ipcRes.errorDetails ? { errorDetails: ipcRes.errorDetails } : {}),
    pluginName,
    method: trimmedMethod,
    fromFallback: true
  }
}

export function formatBytes(bytes: number, decimals = 1): string {
  const num = Number(bytes)
  if (!Number.isFinite(num) || num <= 0) return '0 B'
  if (num < 1024) return `${Math.round(num)} B`
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = num
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  const safeDecimals = Math.max(0, Math.floor(decimals))
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(safeDecimals)} ${units[idx]}`
}

export function joinWinPath(...segments: string[]): string {
  return segments
    .filter(s => typeof s === 'string' && s.trim().length > 0)
    .map((s, i) => (i === 0 ? s.replace(/[\\/]+$/, '') : s.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join('\\')
}

export interface RealEnvPaths {
  home: string
  userProfile: string
  appData: string
  localAppData: string
  temp: string
  downloads: string
  documents: string
  desktop: string
  pictures: string
  videos: string
  music: string
}

export async function getRealEnvPaths(hostOverride?: DynamicBridge): Promise<RealEnvPaths> {
  const [homeRaw, appData, downloads, documents, desktop, pictures, videos, music] = await Promise.all([
    getRealSystemPath('home', hostOverride),
    getRealSystemPath('appData', hostOverride),
    getRealSystemPath('downloads', hostOverride),
    getRealSystemPath('documents', hostOverride),
    getRealSystemPath('desktop', hostOverride),
    getRealSystemPath('pictures', hostOverride),
    getRealSystemPath('videos', hostOverride),
    getRealSystemPath('music', hostOverride)
  ])
  const home = homeRaw || 'C:\\Users\\Default'
  const isPosix = home.startsWith('/')
  const tempRes = hostOverride ? await getRealSystemPath('temp', hostOverride) : ''
  if (isPosix) {
    return {
      home,
      userProfile: home,
      appData: appData || `${home}/Library/Application Support`,
      localAppData: `${home}/Library/Application Support`,
      temp: tempRes || '/tmp',
      downloads: downloads || `${home}/Downloads`,
      documents: documents || `${home}/Documents`,
      desktop: desktop || `${home}/Desktop`,
      pictures: pictures || `${home}/Pictures`,
      videos: videos || `${home}/Videos`,
      music: music || `${home}/Music`
    }
  }
  return {
    home,
    userProfile: home,
    appData: appData || `${home}\\AppData\\Roaming`,
    localAppData: `${home}\\AppData\\Local`,
    temp: tempRes || `${home}\\AppData\\Local\\Temp`,
    downloads: downloads || `${home}\\Downloads`,
    documents: documents || `${home}\\Documents`,
    desktop: desktop || `${home}\\Desktop`,
    pictures: pictures || `${home}\\Pictures`,
    videos: videos || `${home}\\Videos`,
    music: music || `${home}\\Music`
  }
}

export const resolveRealSpecialPaths = getRealEnvPaths

export async function readRealDirectory(
  dirPath: string,
  hostOverride?: DynamicBridge
): Promise<RealIndexedFileEntry[]> {
  if (!dirPath) return []
  const tree = await scanRealDirectoryTree(dirPath, { maxFiles: 120, hostOverride })
  const entries: RealIndexedFileEntry[] = []
  for (const s of tree.subdirs) {
    entries.push(
      normalizeIndexedFileEntry({
        name: s.name,
        path: s.path,
        isDir: true,
        isDirectory: true,
        size: s.totalBytes,
        mtime: s.mtime
      })
    )
  }
  for (const f of tree.files) {
    entries.push(f)
  }
  // scanRealDirectoryTree 已在 dir: 扫描无结果时退回一级目录读取；仍为空即目录不存在 / 为空 / 无权限，如实返回空列表
  return entries
}

export async function moveRealFilesToTrash(
  paths: string[],
  hostOverride?: DynamicBridge
): Promise<{
  ok: boolean
  trashedCount: number
  deletedCount: number
  failedPaths: string[]
  error?: string
}> {
  let deletedCount = 0
  const failedPaths: string[] = []
  let lastError: string | undefined
  for (const p of paths) {
    if (!p) continue
    const res = await trashRealItem(p, hostOverride)
    if (res.ok) {
      deletedCount += 1
    } else {
      failedPaths.push(p)
      if (res.error) lastError = res.error
    }
  }
  return {
    ok: deletedCount > 0 || paths.length === 0,
    trashedCount: deletedCount,
    deletedCount,
    failedPaths,
    error: lastError
  }
}

const CAPABILITY_TO_PLUGIN_MAP: Record<string, { plugin: string; func: string }> = {
  'mover.relocateWithJunction': { plugin: 'MoverPlugin', func: 'relocateWithJunction' },
  'mover.scanCandidates': { plugin: 'MoverPlugin', func: 'scanCandidates' },
  'recovery.restoreFile': { plugin: 'DataRecoveryPlugin', func: 'restoreFile' },
  'recovery.scanDeletedFiles': { plugin: 'DataRecoveryPlugin', func: 'scanDeletedFiles' },
  'shredder.secureWipeFile': { plugin: 'ShredderPlugin', func: 'secureWipeFile' },
  'shredder.scanCandidates': { plugin: 'ShredderPlugin', func: 'scanCandidates' },
  'backup.createSnapshotArchive': { plugin: 'SystemBackupPlugin', func: 'createSnapshotArchive' },
  'backup.restoreSnapshotArchive': { plugin: 'SystemBackupPlugin', func: 'restoreSnapshotArchive' },
  'backup.scanSnapshots': { plugin: 'SystemBackupPlugin', func: 'scanSnapshots' },
  'sqlite.execute': { plugin: 'SqlitePlugin', func: 'execute' },
  'sqlite.query': { plugin: 'SqlitePlugin', func: 'executeQuery' },
  'sqlite.inspectWorkspace': { plugin: 'SqlitePlugin', func: 'inspectWorkspace' }
}

export async function invokeHostCapability<T = DynamicBridge>(
  capability: string,
  params: Record<string, unknown> = {},
  hostOverride?: DynamicBridge
): Promise<NativeInvocationResult<T>> {
  const normalizedMethod = capability.replace(/\./g, '_')

  // 若测试显式注入了对应 normalizedMethod 的 mock 函数，优先调用测试桩
  if (hostOverride && typeof hostOverride[normalizedMethod] === 'function') {
    const mockRes = await callHostTransport<T>(normalizedMethod, params, hostOverride)
    return {
      ok: mockRes.ok,
      code: mockRes.ok ? 0 : -1,
      message: mockRes.ok ? 'OK' : mockRes.error || ipcStrings().callFailed,
      data: mockRes.data,
      error: mockRes.error,
      ...(!mockRes.ok && mockRes.errorCode ? { errorCode: mockRes.errorCode } : {}),
      ...(!mockRes.ok && mockRes.errorDetails ? { errorDetails: mockRes.errorDetails } : {})
    }
  }

  if (capability === 'system.info') {
    const drives = await probeRealDiskDrives(undefined, hostOverride)
    return {
      ok: true,
      code: 0,
      message: 'OK',
      data: {
        storage: drives.map(d => ({
          mount: d.drive,
          fs: d.drive,
          size: d.totalBytes,
          total: d.totalBytes,
          used: d.usedBytes,
          available: d.availableBytes,
          free: d.availableBytes,
          percent: d.usagePercent
        }))
      } as unknown as T
    }
  }
  if (capability === 'filesystem.deleteItem') {
    const targetPath = String(params.path || params.fullPath || '')
    const tr = await trashRealItem(targetPath, hostOverride)
    const s = ipcStrings()
    return {
      ok: tr.ok,
      code: tr.ok ? 0 : -1,
      message: tr.ok ? s.movedToTrash : tr.error || s.deleteFailed,
      error: tr.error,
      ...(!tr.ok && tr.errorCode ? { errorCode: tr.errorCode } : {}),
      ...(!tr.ok && tr.errorDetails ? { errorDetails: tr.errorDetails } : {})
    }
  }
  if (capability === 'system.showItemInFolder') {
    const targetPath = String(params.path || params.fullPath || '')
    const s = ipcStrings()
    if (!targetPath) {
      return { ok: false, code: -1, message: s.revealFailed }
    }
    const res = await callHostTransport('shell_show_item_in_folder', { fullPath: targetPath }, hostOverride)
    return {
      ok: res.ok,
      code: res.ok ? 0 : -1,
      message: res.ok ? s.revealedInFolder : res.error || s.revealFailed,
      ...(!res.ok && res.error ? { error: res.error } : {}),
      ...(!res.ok && res.errorCode ? { errorCode: res.errorCode } : {}),
      ...(!res.ok && res.errorDetails ? { errorDetails: res.errorDetails } : {})
    }
  }
  if (capability === 'filesystem.openItem' || capability === 'system.openUrl') {
    const target = String(params.path || params.url || params.fullPath || '')
    const method = capability === 'system.openUrl' ? 'shell_open_external' : 'shell_open_path'
    const res = await callHostTransport<T>(
      method,
      capability === 'system.openUrl' ? { url: target } : { fullPath: target },
      hostOverride
    )
    const s = ipcStrings()
    return {
      ok: res.ok,
      code: res.ok ? 0 : -1,
      message: res.ok ? s.opened : res.error || s.openFailed,
      data: res.data,
      error: res.error,
      ...(!res.ok && res.errorCode ? { errorCode: res.errorCode } : {}),
      ...(!res.ok && res.errorDetails ? { errorDetails: res.errorDetails } : {})
    }
  }

  const pluginMapping = CAPABILITY_TO_PLUGIN_MAP[capability]
  if (pluginMapping) {
    const dllRes = await invokePluginService<T>(
      pluginMapping.plugin,
      pluginMapping.func,
      params,
      hostOverride
    )
    if (dllRes.ok) return dllRes
    if (hostOverride) {
      const fallbackMock = await callHostTransport<T>(normalizedMethod, params, hostOverride)
      if (fallbackMock.ok) {
        return {
          ok: true,
          code: 0,
          message: 'OK',
          data: fallbackMock.data
        }
      }
    }
    return dllRes
  }

  const res = await callHostTransport<T>(normalizedMethod, params, hostOverride)
  return {
    ok: res.ok,
    code: res.ok ? 0 : -1,
    message: res.ok ? 'OK' : res.error || ipcStrings().callFailed,
    data: res.data,
    error: res.error,
    ...(!res.ok && res.errorCode ? { errorCode: res.errorCode } : {}),
    ...(!res.ok && res.errorDetails ? { errorDetails: res.errorDetails } : {})
  }
}

export async function invokePluginService<T = DynamicBridge>(
  pluginName: string,
  action: string,
  params: Record<string, unknown> = {},
  hostOverride?: DynamicBridge
): Promise<NativeInvocationResult<T>> {
  const s = ipcStrings()
  // 1. 若测试注入了专门拦截 plugin_invoke 的 mock，支持调用
  if (hostOverride && typeof hostOverride.plugin_invoke === 'function') {
    const mockRes = await callHostTransport<T>(
      'plugin_invoke',
      { plugin: pluginName, action, params },
      hostOverride
    )
    return {
      ok: mockRes.ok,
      code: mockRes.ok ? 0 : -1,
      message: mockRes.ok ? 'OK' : mockRes.error || s.pluginCallNotReady,
      data: mockRes.data,
      error: mockRes.error,
      ...(!mockRes.ok && mockRes.errorCode ? { errorCode: mockRes.errorCode } : {}),
      ...(!mockRes.ok && mockRes.errorDetails ? { errorDetails: mockRes.errorDetails } : {})
    }
  }

  // 2. 优先走真实 Electron IPC 的 dllplugin_call 通道
  const dllRes = await callHostTransport<DynamicBridge>(
    'dllplugin_call',
    { plugin: pluginName, func: action, params },
    hostOverride
  )
  if (dllRes.ok) {
    const inner = dllRes.data
    if (inner && typeof inner === 'object' && typeof inner.error === 'string' && inner.error.length > 0 && inner.ok !== true) {
      return {
        ok: false,
        code: -1,
        message: inner.error,
        error: inner.error,
        ...extractIpcErrorMeta(inner)
      }
    }
    return {
      ok: true,
      code: 0,
      message: 'OK',
      data: inner as T
    }
  }

  // 3. 兼容单元测试中通过 transport.call('plugin_invoke') 注入的测试桩
  if (hostOverride) {
    const legacyRes = await callHostTransport<T>(
      'plugin_invoke',
      { plugin: pluginName, action, params },
      hostOverride
    )
    if (legacyRes.ok) {
      return {
        ok: true,
        code: 0,
        message: 'OK',
        data: legacyRes.data
      }
    }
  }

  // 4. 兼容旧版 globalThis.ztools.dllplugin.call
  const g = globalThis as DynamicBridge
  if (!hostOverride && typeof g?.ztools?.dllplugin?.call === 'function') {
    try {
      const raw = await g.ztools.dllplugin.call(pluginName, action, params)
      if (raw && typeof raw === 'object' && raw.ok === false) {
        return {
          ok: false,
          code: -1,
          message: String(raw.error || s.callFailed),
          error: String(raw.error || s.callFailed),
          ...extractIpcErrorMeta(raw),
          ...extractIpcErrorMeta(raw.error)
        }
      }
      const data = raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw
      return { ok: true, code: 0, message: 'OK', data: data as T }
    } catch (err: DynamicBridge) {
      return {
        ok: false,
        code: -1,
        message: err instanceof Error ? err.message : String(err),
        error: err instanceof Error ? err.message : String(err),
        ...extractIpcErrorMeta(err)
      }
    }
  }

  return {
    ok: false,
    code: -1,
    message: dllRes.error || s.pluginCallNotReady,
    error: dllRes.error || s.pluginCallNotReady,
    ...(dllRes.errorCode ? { errorCode: dllRes.errorCode } : {}),
    ...(dllRes.errorDetails ? { errorDetails: dllRes.errorDetails } : {})
  }
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/**
 * 标准 FIPS 180-4 SHA-256 真实字节摘要算法（返回 64 位小写 Hex）
 */
export function computeRealSha256Hex(input: string | Uint8Array): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input || [])
  const bitLen = bytes.length * 8
  const padLen = ((bytes.length + 9 + 63) & ~63)
  const buf = new Uint8Array(padLen)
  buf.set(bytes, 0)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(padLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i++) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(v => (v >>> 0).toString(16).padStart(8, '0'))
    .join('')
}

/**
 * 读取本地文件真实字节并计算标准 SHA-256：宿主 filesearch_sha256（只接受 path 字段）优先，Windows 上再试 FileComparePlugin。
 * 都拿不到时返回空字符串，由调用方提示失败；不再把文件按 UTF-8 文本读出来再算（二进制文件会算出错误的值）。
 */
export async function computeRealFileSha256(
  filePath: string,
  hostOverride?: DynamicBridge
): Promise<string> {
  if (!filePath || !filePath.trim()) return ''
  const target = filePath.trim()

  const shaRes = await callHostTransport<DynamicBridge>('filesearch_sha256', { fullPath: target }, hostOverride)
  if (shaRes.ok && shaRes.data) {
    const hash = typeof shaRes.data === 'string' ? shaRes.data : String(shaRes.data?.sha256 || shaRes.data?.hash || '')
    if (/^[0-9a-f]{64}$/i.test(hash)) return hash.toLowerCase()
  }

  const dllRes = await invokePluginService<DynamicBridge>('FileComparePlugin', 'computeFileSha256', { path: target }, hostOverride)
  if (dllRes.ok && dllRes.data) {
    const hash = typeof dllRes.data === 'string' ? dllRes.data : String(dllRes.data?.sha256 || dllRes.data?.hash || '')
    if (/^[0-9a-f]{64}$/i.test(hash)) return hash.toLowerCase()
  }

  return ''
}

export async function readRealClipboardText(hostOverride?: DynamicBridge): Promise<string> {
  const res = await callHostTransport<DynamicBridge>('clipboard_read_text', {}, hostOverride)
  if (res.ok && res.data !== undefined && res.data !== null) {
    if (typeof res.data === 'string') return res.data
    if (typeof res.data?.text === 'string') return res.data.text
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      return await navigator.clipboard.readText()
    }
  } catch {
    // ignore
  }
  return ''
}

export async function writeRealClipboardText(text: string, hostOverride?: DynamicBridge): Promise<boolean> {
  const payload = { text: String(text || '') }
  const res = await callHostTransport('clipboard_copy_text', payload, hostOverride)
  if (res.ok) return true
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(String(text || ''))
      return true
    }
  } catch {
    // ignore
  }
  return false
}

export async function showRealToast(
  title: string,
  style: 'success' | 'failure' | 'info' = 'info'
): Promise<void> {
  try {
    const { showToast, Toast } = await import('@ztools/declarative-ui')
    await showToast({
      title,
      style:
        style === 'success'
          ? Toast.Style.Success
          : style === 'failure'
            ? Toast.Style.Failure
            : Toast.Style.Animated
    })
  } catch {
    // ignore
  }
}

