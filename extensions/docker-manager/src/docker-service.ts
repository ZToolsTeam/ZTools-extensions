import { t } from './i18n.js'
import type { ContainerSummary, DockerFailure, DockerFailureCode, DockerLogs, DockerPlatform, DockerSnapshot } from './types.js'
import { extractErrorCode, extractHostCode, extractRawErrorText, isDisplayableInCurrentLocale, resolveErrorMessage } from './error-i18n.js'

export const DOCKER_DOWNLOAD_URLS = {
  win32: 'https://docs.docker.com/desktop/setup/install/windows-install/',
  darwin: 'https://docs.docker.com/desktop/setup/install/mac-install/',
  default: 'https://www.docker.com/products/docker-desktop/'
} as const

/** 检测当前运行平台（优先读取浏览器 navigator，Node 测试环境下回退 process.platform） */
export function detectDockerPlatform(overridePlatform?: string): DockerPlatform {
  const probe = (
    overridePlatform ??
    (() => {
      const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator
      const navText = `${nav?.platform || ''} ${nav?.userAgent || ''}`.trim()
      if (navText) return navText
      const proc = (globalThis as { process?: { platform?: string } }).process
      return proc?.platform || ''
    })()
  ).trim()
  if (/darwin|mac/i.test(probe)) return 'darwin'
  if (/win/i.test(probe)) return 'win32'
  return 'other'
}

/** 按当前操作系统返回对应的 Docker 官方下载安装页地址 */
export function dockerDownloadUrl(platform: DockerPlatform = detectDockerPlatform()): string {
  if (platform === 'win32') return DOCKER_DOWNLOAD_URLS.win32
  if (platform === 'darwin') return DOCKER_DOWNLOAD_URLS.darwin
  return DOCKER_DOWNLOAD_URLS.default
}
interface ReplyError {
  code?: string
  errorCode?: string
  message?: string
  details?: Record<string, unknown>
  errorDetails?: Record<string, unknown>
}
interface Reply { success?: boolean; data?: unknown; error?: ReplyError | string }
interface Bridge { transport?: { methods?: Record<string, (request: unknown) => Promise<Reply>> } }
let sequence = 0
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function validContainer(raw: unknown): raw is ContainerSummary {
  return record(raw) && typeof raw.id === 'string' && /^[0-9a-f]{64}$/.test(raw.id) && ['name', 'image', 'state', 'status', 'ports', 'createdAt'].every(k => typeof raw[k] === 'string') &&
    ['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead'].includes(String(raw.state)) && (raw.cpu === null || typeof raw.cpu === 'string') && (raw.memory === null || typeof raw.memory === 'string')
}

const KNOWN_HOST_CODES: ReadonlySet<DockerFailureCode> = new Set([
  'DOCKER_CLI_NOT_FOUND',
  'DOCKER_DAEMON_OFFLINE',
  'DOCKER_PERMISSION_DENIED',
  'DOCKER_REMOTE_CONTEXT',
  'DOCKER_INVALID_CONTEXT',
  'DOCKER_CONTEXT_ENDPOINT_UNAVAILABLE',
  'DOCKER_REQUEST_TIMEOUT',
  'DOCKER_REQUEST_CANCELLED',
  'DOCKER_OUTPUT_TOO_LARGE',
  'DOCKER_SERVICE_STOPPED',
  'DOCKER_OPERATION_IN_PROGRESS',
  'DOCKER_DAEMON_INVALID_IDENTITY',
  'DOCKER_TOO_MANY_SESSIONS',
  'DOCKER_SESSION_EXPIRED',
  'DOCKER_CONTEXT_CHANGED',
  'DOCKER_CONTAINER_NOT_IN_LIST',
  'DOCKER_CONTAINER_STATE_UNVERIFIABLE',
  'DOCKER_CONTAINER_STATE_CHANGED',
  'DOCKER_CONTAINER_STATE_UNSUPPORTED',
  'DOCKER_CONTAINER_STATE_UNCONFIRMED',
  'DOCKER_INVALID_CONTAINER_LIST',
  'DOCKER_REMOVE_NOT_STOPPED',
  'DOCKER_CLIENT_UPGRADE_REQUIRED'
])

function readPublicMeta(source: unknown): { context?: string; state?: string } {
  if (!record(source)) return {}
  const details = record(source.errorDetails) ? source.errorDetails : record(source.details) ? source.details : undefined
  if (!details) return {}
  const context = typeof details.context === 'string' && details.context.trim() ? details.context.trim() : undefined
  const state = typeof details.state === 'string' && details.state.trim() ? details.state.trim() : undefined
  return { ...(context ? { context } : {}), ...(state ? { state } : {}) }
}

/** 根据标准宿主码或兼容旧宿主的原文模式识别结构化 Docker 错误类别 */
function detectFailureCodeFromText(rawText: string): { code: DockerFailureCode; context?: string; state?: string } {
  if (!rawText) return { code: 'DOCKER_UNKNOWN' }
  if (
    /DOCKER_CLI_NOT_FOUND|Docker CLI not found|not recognized as an internal or external command|command not found/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /未找到 Docker 命令行|当前设备未安装 Docker|未安装 Docker/.test(rawText)
  ) {
    return { code: 'DOCKER_CLI_NOT_FOUND' }
  }
  if (
    /DOCKER_DAEMON_OFFLINE|cannot connect to the docker daemon|unable to connect to local docker daemon|failed to connect to the docker API|is the docker daemon running|open \/\/\.\/pipe\/(?:docker_engine|dockerDesktopLinuxEngine)|dial unix .*docker\.sock.*(?:no such file or directory|connection refused)|error during connect[\s\S]*(?:cannot find the file specified|no such file or directory|connection refused|pipe\/docker|docker\.sock|dockerDesktopLinuxEngine|docker_engine)/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /无法连接本机 Docker 引擎|Docker 服务未启动|Docker 引擎未运行/.test(rawText)
  ) {
    return { code: 'DOCKER_DAEMON_OFFLINE' }
  }
  if (
    /DOCKER_PERMISSION_DENIED|(?:got\s+)?permission denied while trying to connect|permission denied (?:while connecting to|when accessing) (?:the )?local docker (?:daemon|engine)|access is denied.*(?:pipe|docker)|permission denied.*(?:docker\.sock|docker_engine|dockerDesktopLinuxEngine)|permission denied when executing docker cli/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /无权访问本机 Docker 引擎|权限不足，无法访问本机 Docker 引擎/.test(rawText)
  ) {
    return { code: 'DOCKER_PERMISSION_DENIED' }
  }
  if (
    /DOCKER_REMOTE_CONTEXT|not a local connection/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /不是本机连接/.test(rawText)
  ) {
    const match = rawText.match(/context\s+([a-zA-Z0-9][a-zA-Z0-9_.-]{0,199})\s+is not a local connection/i)
    return { code: 'DOCKER_REMOTE_CONTEXT', ...(match?.[1] ? { context: match[1] } : {}) }
  }
  if (/DOCKER_INVALID_CONTEXT|Current Docker context is invalid/i.test(rawText)) {
    return { code: 'DOCKER_INVALID_CONTEXT' }
  }
  if (/DOCKER_CONTEXT_ENDPOINT_UNAVAILABLE|Unable to read Docker context endpoint/i.test(rawText)) {
    return { code: 'DOCKER_CONTEXT_ENDPOINT_UNAVAILABLE' }
  }
  if (
    /DOCKER_REQUEST_TIMEOUT|Docker request timed out/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /操作 Docker 超时|Docker 响应超时/.test(rawText)
  ) {
    return { code: 'DOCKER_REQUEST_TIMEOUT' }
  }
  if (
    /DOCKER_REQUEST_CANCELLED|Docker request was cancelled/i.test(rawText) ||
    // i18n-allow: legacy host fallback
    /已取消本次 Docker 操作/.test(rawText)
  ) {
    return { code: 'DOCKER_REQUEST_CANCELLED' }
  }
  if (/DOCKER_OUTPUT_TOO_LARGE|Docker output exceeded 4 MiB/i.test(rawText)) {
    return { code: 'DOCKER_OUTPUT_TOO_LARGE' }
  }
  if (/DOCKER_SERVICE_STOPPED|Docker service has stopped/i.test(rawText)) {
    return { code: 'DOCKER_SERVICE_STOPPED' }
  }
  if (/DOCKER_OPERATION_IN_PROGRESS|Docker operation is already in progress/i.test(rawText)) {
    return { code: 'DOCKER_OPERATION_IN_PROGRESS' }
  }
  if (/DOCKER_DAEMON_INVALID_IDENTITY|Docker engine did not return a valid identity/i.test(rawText)) {
    return { code: 'DOCKER_DAEMON_INVALID_IDENTITY' }
  }
  if (/DOCKER_TOO_MANY_SESSIONS|Too many Docker sessions/i.test(rawText)) {
    return { code: 'DOCKER_TOO_MANY_SESSIONS' }
  }
  if (/DOCKER_SESSION_EXPIRED|Container list has expired/i.test(rawText)) {
    return { code: 'DOCKER_SESSION_EXPIRED' }
  }
  if (/DOCKER_CONTEXT_CHANGED|Docker context or engine has changed/i.test(rawText)) {
    return { code: 'DOCKER_CONTEXT_CHANGED' }
  }
  if (/DOCKER_CONTAINER_NOT_IN_LIST|This container is not in the loaded list/i.test(rawText)) {
    return { code: 'DOCKER_CONTAINER_NOT_IN_LIST' }
  }
  if (/DOCKER_CONTAINER_STATE_UNVERIFIABLE|did not return a verifiable container state/i.test(rawText)) {
    return { code: 'DOCKER_CONTAINER_STATE_UNVERIFIABLE' }
  }
  if (/DOCKER_CONTAINER_STATE_CHANGED|Container state has changed/i.test(rawText)) {
    return { code: 'DOCKER_CONTAINER_STATE_CHANGED' }
  }
  if (/DOCKER_CONTAINER_STATE_UNSUPPORTED|Current container state does not support this operation/i.test(rawText)) {
    return { code: 'DOCKER_CONTAINER_STATE_UNSUPPORTED' }
  }
  if (/DOCKER_CONTAINER_STATE_UNCONFIRMED|Command returned, but container state is/i.test(rawText)) {
    const match = rawText.match(/state is ([a-zA-Z0-9_.-]+)/i)
    return { code: 'DOCKER_CONTAINER_STATE_UNCONFIRMED', ...(match?.[1] ? { state: match[1] } : {}) }
  }
  if (/DOCKER_INVALID_CONTAINER_LIST|Invalid container record returned by Docker|contains duplicate IDs/i.test(rawText)) {
    return { code: 'DOCKER_INVALID_CONTAINER_LIST' }
  }
  if (/DOCKER_REMOVE_NOT_STOPPED|not confirmed stopped/i.test(rawText)) {
    return { code: 'DOCKER_REMOVE_NOT_STOPPED' }
  }
  return { code: 'DOCKER_UNKNOWN' }
}

/** 按当前运行语言与操作系统格式化结构化 Docker 失败信息（支持语言热切换实时重算） */
export function formatDockerFailure(failure: DockerFailure, platform: DockerPlatform = detectDockerPlatform()): string {
  if (failure.customMessage) return failure.customMessage
  switch (failure.code) {
    case 'DOCKER_CLI_NOT_FOUND':
      return platform === 'win32' ? t('errCliNotFoundWin') : platform === 'darwin' ? t('errCliNotFoundMac') : t('errCliNotFound')
    case 'DOCKER_DAEMON_OFFLINE':
      return platform === 'win32' ? t('errDaemonOfflineWin') : platform === 'darwin' ? t('errDaemonOfflineMac') : t('errDaemonOffline')
    case 'DOCKER_PERMISSION_DENIED':
      return platform === 'win32' ? t('errPermissionDeniedWin') : t('errPermissionDenied')
    case 'DOCKER_REMOTE_CONTEXT':
      return failure.context ? t('errRemoteContextNamed', { context: failure.context }) : t('errRemoteContext')
    case 'DOCKER_INVALID_CONTEXT': return t('errInvalidContext')
    case 'DOCKER_CONTEXT_ENDPOINT_UNAVAILABLE': return t('errContextEndpointUnavailable')
    case 'DOCKER_REQUEST_TIMEOUT': return t('errTimeout')
    case 'DOCKER_REQUEST_CANCELLED': return t('errCancelled')
    case 'DOCKER_OUTPUT_TOO_LARGE': return t('errOutputTooLarge')
    case 'DOCKER_SERVICE_STOPPED': return t('errServiceStopped')
    case 'DOCKER_OPERATION_IN_PROGRESS': return t('errOperationInProgress')
    case 'DOCKER_DAEMON_INVALID_IDENTITY': return t('errDaemonInvalidIdentity')
    case 'DOCKER_TOO_MANY_SESSIONS': return t('errTooManySessions')
    case 'DOCKER_SESSION_EXPIRED': return t('errSessionExpired')
    case 'DOCKER_CONTEXT_CHANGED': return t('errContextChanged')
    case 'DOCKER_CONTAINER_NOT_IN_LIST': return t('errContainerNotInList')
    case 'DOCKER_CONTAINER_STATE_UNVERIFIABLE': return t('errContainerStateUnverifiable')
    case 'DOCKER_CONTAINER_STATE_CHANGED': return t('errContainerStateChanged')
    case 'DOCKER_CONTAINER_STATE_UNSUPPORTED': return t('errContainerStateUnsupported')
    case 'DOCKER_CONTAINER_STATE_UNCONFIRMED':
      return failure.state ? t('errContainerStateUnconfirmedWithState', { state: failure.state }) : t('errContainerStateUnconfirmed')
    case 'DOCKER_INVALID_CONTAINER_LIST': return t('errInvalidContainerList')
    case 'DOCKER_REMOVE_NOT_STOPPED': return t('errRemoveNotStopped')
    case 'DOCKER_CLIENT_UPGRADE_REQUIRED': return t('upgradeClient')
    case 'DOCKER_UNKNOWN':
    default:
      return failure.fallbackMessage || t('dockerRequestFailed')
  }
}

export class DockerServiceError extends Error {
  readonly failure: DockerFailure
  constructor(failure: DockerFailure) {
    super(formatDockerFailure(failure))
    this.name = 'DockerServiceError'
    this.failure = failure
  }
}

/** 将宿主 IPC 错误信封或异常统一解析为结构化 DockerFailure（兼容新旧宿主） */
export function classifyDockerFailure(source: unknown): DockerFailure {
  if (source instanceof DockerServiceError) return source.failure

  const hostCode = extractHostCode(source)
  const code = extractErrorCode(source)
  const rawText = extractRawErrorText(source)
  const meta = readPublicMeta(source)

  // 1. 新宿主显式返回的结构化 DOCKER_* hostCode：完全按当前语言实时翻译
  if (hostCode && KNOWN_HOST_CODES.has(hostCode as DockerFailureCode)) {
    return {
      code: hostCode as DockerFailureCode,
      ...(meta.context ? { context: meta.context } : {}),
      ...(meta.state ? { state: meta.state } : {})
    }
  }

  // 2. 宿主标准错误码映射（如客户端版本过低、权限不足、超时、取消、正忙、输出过大）
  if (code === 'METHOD_NOT_FOUND' || code === 'METHOD_NOT_AVAILABLE') {
    return { code: 'DOCKER_CLIENT_UPGRADE_REQUIRED' }
  }
  if (code === 'PERMISSION_DENIED') {
    return { code: 'DOCKER_PERMISSION_DENIED' }
  }
  if (code === 'REQUEST_TIMEOUT') {
    return { code: 'DOCKER_REQUEST_TIMEOUT' }
  }
  if (code === 'CANCELLED' || code === 'OPERATION_CANCELLED') {
    return { code: 'DOCKER_REQUEST_CANCELLED' }
  }
  if (code === 'PLUGIN_BUSY') {
    return { code: 'DOCKER_OPERATION_IN_PROGRESS' }
  }
  if (code === 'RESPONSE_TOO_LARGE') {
    return { code: 'DOCKER_OUTPUT_TOO_LARGE' }
  }

  // 3. 兼容旧宿主或未带 hostCode 的错误文本：先特征分类，防止被 NATIVE_HOST_ERROR 吞成「原生宿主执行失败」
  const detected = detectFailureCodeFromText(rawText)
  if (detected.code !== 'DOCKER_UNKNOWN') {
    // 若原文已属于当前语种（例如明确的手写中文/英文引导文案），保留原文并附带精确分类；
    // 若原文语种不匹配（如旧宿主在中文模式下发来英文 "Docker CLI not found..."），交由插件本地 t(...) 翻译
    const keepCustom = Boolean(rawText && isDisplayableInCurrentLocale(rawText))
    return {
      code: detected.code,
      ...(keepCustom ? { customMessage: rawText } : {}),
      ...(meta.context || detected.context ? { context: meta.context || detected.context } : {}),
      ...(meta.state || detected.state ? { state: meta.state || detected.state } : {})
    }
  }

  // 4. 其他未知或通用命令错误：若为 DOCKER_COMMAND_FAILED 且原文语种不匹配，回落为通用 Docker 请求失败，而非晦涩的“原生宿主执行失败”
  if (hostCode === 'DOCKER_COMMAND_FAILED') {
    return {
      code: 'DOCKER_UNKNOWN',
      fallbackMessage: rawText && isDisplayableInCurrentLocale(rawText) ? rawText : t('dockerRequestFailed')
    }
  }
  const resolved = resolveErrorMessage(source, t('dockerRequestFailed'))
  return {
    code: 'DOCKER_UNKNOWN',
    fallbackMessage: resolved
  }
}

async function invoke(params: Record<string, unknown>) {
  const call = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.docker_manager
  if (!call) throw new DockerServiceError({ code: 'DOCKER_CLIENT_UPGRADE_REQUIRED' })
  let result: Reply
  try {
    result = await call({ messageId: `docker_${Date.now()}_${++sequence}`, params, timeoutMs: 240000 })
  } catch (err) {
    throw new DockerServiceError(classifyDockerFailure(err))
  }
  if (result?.success !== true) throw new DockerServiceError(classifyDockerFailure(result?.error))
  if (!record(result.data) || result.data.success !== true) throw new Error(t('dockerUnconfirmed'))
  return result.data
}
export async function listContainers(): Promise<DockerSnapshot> {
  const data = await invoke({ action: 'list' })
  if (typeof data.sessionId !== 'string' || !/^[0-9a-f-]{36}$/.test(data.sessionId) || typeof data.context !== 'string' || !Array.isArray(data.containers) || !data.containers.every(validContainer) || new Set(data.containers.map(c => c.id)).size !== data.containers.length || !(data.statsError === null || typeof data.statsError === 'string')) throw new Error(t('dockerListIncomplete'))
  return data as unknown as DockerSnapshot
}
export async function controlContainer(sessionId: string, id: string, operation: 'start' | 'stop' | 'restart') {
  const data = await invoke({ action: 'control', sessionId, id, operation })
  if (data.id !== id || (operation === 'stop' ? !['created', 'exited', 'dead'].includes(String(data.state)) : data.state !== 'running')) throw new Error(t('dockerStateUnconfirmed'))
}
export async function removeContainers(sessionId: string, ids: string[]) {
  const data = await invoke({ action: 'remove', sessionId, ids })
  if (!Array.isArray(data.removed) || !data.removed.every(id => typeof id === 'string' && ids.includes(id)) || !Array.isArray(data.failures) || !data.failures.every(f => record(f) && typeof f.id === 'string' && ids.includes(f.id) && typeof f.error === 'string')) throw new Error(t('pruneUnconfirmed'))
  const accounted = [...data.removed, ...data.failures.map(f => f.id)]
  if (accounted.length !== ids.length || new Set(accounted).size !== ids.length) throw new Error(t('pruneIncomplete'))
  return { removed: data.removed as string[], failures: data.failures as Array<{ id: string; error: string }> }
}
export function cleanContainerLogText(raw: string) {
  return raw.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
}
export async function getContainerTailLogs(sessionId: string, id: string): Promise<DockerLogs> {
  const data = await invoke({ action: 'logs', sessionId, id })
  if (data.id !== id || typeof data.stdout !== 'string' || typeof data.stderr !== 'string') throw new Error(t('logsIncomplete'))
  return { stdout: cleanContainerLogText(data.stdout), stderr: cleanContainerLogText(data.stderr) }
}
export async function cancelDocker() { await invoke({ action: 'cancel' }) }
/** 只为明确的本机 TCP 网页端口提供入口，保留实际绑定地址，不把 UDP 或数据库端口当成网页。 */
export function containerWebUrl(ports: string): string | undefined {
  const webPorts = new Set([80, 443, 3000, 3001, 4000, 5000, 5173, 8000, 8080, 8081, 8888, 9000])
  for (const match of ports.matchAll(/(?:^|,\s*)(\[[0-9a-f:]+\]|[0-9.:]+):(\d+)->(\d+)\/tcp(?=,|$)/gi)) {
    const [, address, host, inner] = match, port = Number(host), target = Number(inner)
    if (port < 1 || port > 65535 || !webPorts.has(target)) continue
    const hostname = ['0.0.0.0', '::', '[::]'].includes(address!) ? 'localhost' : address
    return `${target === 443 ? 'https' : 'http'}://${hostname}:${port}`
  }
}

export function logMarkdown(logs?: DockerLogs): string {
  if (!logs) return t('logsPlaceholder')
  const block = (raw: string) => {
    if (!raw) return t('logsEmptyStream')
    const text = raw.replace(/\r\n?/g, '\n')
    let ticks = 2, tildes = 2
    for (const match of text.matchAll(/`+|~+/g)) {
      if (match[0][0] === '`') ticks = Math.max(ticks, match[0].length)
      else tildes = Math.max(tildes, match[0].length)
    }
    const fence = (ticks <= tildes ? '`' : '~').repeat(Math.min(ticks, tildes) + 1)
    return `${fence}text\n${text}\n${fence}`
  }
  return t('logsMarkdown', { stdout: block(logs.stdout), stderr: block(logs.stderr) })
}
