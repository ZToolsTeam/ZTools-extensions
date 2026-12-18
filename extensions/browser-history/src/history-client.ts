import { LocalStorage, getLocale } from '@ztools/declarative-ui'
import {
  extractErrorCode,
  extractHostCode,
  extractRawErrorText,
  isDisplayableInCurrentLocale,
  resolveErrorMessage
} from './error-i18n.js'
import { t } from './i18n.js'
import type {
  HistoryBrowser,
  HistoryItem,
  HistoryMutateAction,
  HistoryMutateRequest,
  HistoryMutateResult,
  HistoryPermissionWarning,
  HistoryQueryParams,
  HistoryQueryResponse,
  HostPlatform
} from './types.js'

export const PRIVACY_CONSENT_STORAGE_KEY = 'browser_history_privacy_consent_v1'
export const SUPPORTED_BROWSERS: readonly HistoryBrowser[] = Object.freeze([
  'chrome',
  'edge',
  'brave',
  'arc',
  'firefox',
  'safari'
])

const BROWSER_LABELS: Readonly<Record<HistoryBrowser, string>> = Object.freeze({
  chrome: 'Chrome',
  edge: 'Edge',
  brave: 'Brave',
  arc: 'Arc',
  firefox: 'Firefox',
  safari: 'Safari'
})

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/

interface HostBridge {
  transport?: {
    methods?: Record<
      string,
      (req: {
        messageId: string
        params: Record<string, unknown>
        timeoutMs?: number
      }) => Promise<{ success?: boolean; data?: unknown; error?: { code?: string; message?: string } }>
    >
  }
}

let reqSeq = 0
function nextId(prefix = 'bh'): string {
  reqSeq = (reqSeq + 1) % 1_000_000
  return `${prefix}_${Date.now()}_${reqSeq}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** 获取浏览器标准显示名 */
export function getBrowserLabel(browser: HistoryBrowser): string {
  return BROWSER_LABELS[browser] ?? browser
}

/** 识别当前宿主平台（用于按平台显示 Safari 选项） */
export function detectPlatform(nav?: { platform?: string; userAgent?: string }): HostPlatform {
  const source = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
  const text = `${source?.platform ?? ''} ${source?.userAgent ?? ''}`.toLowerCase()
  if (text.includes('mac')) return 'mac'
  if (text.includes('win')) return 'windows'
  return 'unknown'
}

export function browserFilterOptions(platform: HostPlatform): ReadonlyArray<readonly [HistoryBrowser, string]> {
  const all: ReadonlyArray<readonly [HistoryBrowser, string]> = SUPPORTED_BROWSERS.map((id) => [
    id,
    BROWSER_LABELS[id]
  ])
  if (platform === 'windows') {
    return all.filter(([id]) => id !== 'safari')
  }
  return all
}

/** 严格协议白名单校验：仅放行 http:// 与 https:// */
export function isSafeHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 16384 || CONTROL_CHAR_PATTERN.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** 校验编辑标题是否合法（允许空串回退域名，禁止控制字符和超长） */
export function isValidHistoryTitle(rawTitle: string): boolean {
  return typeof rawTitle === 'string' && rawTitle.length <= 1024 && !CONTROL_CHAR_PATTERN.test(rawTitle)
}

/** 检测 URL 是否内嵌账号或密码（含凭据的链接禁止直接调起系统浏览器） */
export function hasUrlCredentials(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return Boolean(parsed.username || parsed.password)
  } catch {
    return false
  }
}

/** 构造安全转义后的 Markdown 链接 */
export function formatHistoryMarkdown(item: Pick<HistoryItem, 'title' | 'url'>): string {
  const safeTitle = item.title
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\[\]<>]/g, (ch) => `\\${ch}`)
  const safeUrl = item.url.replace(/>/g, '%3E').replace(/\s/g, '%20')
  return `[${safeTitle}](<${safeUrl}>)`
}

/** 格式化本地访问时间 */
export function formatVisitedAt(visitedAt: number | null | undefined): string {
  if (typeof visitedAt !== 'number' || !Number.isFinite(visitedAt) || visitedAt <= 0) {
    return t('timeUnknown')
  }
  try {
    return new Intl.DateTimeFormat(getLocale(), {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(visitedAt))
  } catch {
    return new Date(visitedAt).toISOString().slice(0, 16).replace('T', ' ')
  }
}

/** 格式化卡片行项紧凑时间（当日显示 HH:mm，跨日显示 MM-DD HH:mm） */
export function formatCompactVisitedAt(visitedAt: number | null | undefined, now = Date.now()): string {
  if (typeof visitedAt !== 'number' || !Number.isFinite(visitedAt) || visitedAt <= 0) {
    return t('timeUnknown')
  }
  const date = new Date(visitedAt)
  const current = new Date(now)
  const isSameDay =
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  try {
    if (isSameDay) {
      return new Intl.DateTimeFormat(getLocale(), {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(date)
    }
    return new Intl.DateTimeFormat(getLocale(), {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date)
  } catch {
    return isSameDay ? date.toISOString().slice(11, 16) : date.toISOString().slice(5, 16).replace('T', ' ')
  }
}

/** 检测告警中是否包含 macOS Safari 完全磁盘访问权限受限 */
export function hasSafariPermissionWarning(warnings: readonly HistoryPermissionWarning[]): boolean {
  return warnings.some(
    (w) => w.browser === 'safari' && (w.code === 'FULL_DISK_ACCESS_REQUIRED' || w.code === 'PERMISSION_DENIED')
  )
}

/**
 * 需要“完全磁盘访问权限”的浏览器（去重后的显示名）：macOS 上 Safari 与 Chrome 等浏览器的数据目录都受系统隐私保护，
 * 客户端对它们统一返回 FULL_DISK_ACCESS_REQUIRED；旧客户端只对 Safari 这样标注，Safari 的 PERMISSION_DENIED 也算。
 */
export function fullDiskAccessBrowsers(warnings: readonly HistoryPermissionWarning[]): string[] {
  const labels = warnings
    .filter((w) => w.code === 'FULL_DISK_ACCESS_REQUIRED' || (w.browser === 'safari' && w.code === 'PERMISSION_DENIED'))
    .map((w) => w.browserLabel)
  return [...new Set(labels)]
}

/** 告警原因按结构化 code 换成当前语言说明（不再直接展示宿主英文原文）；READ_ERROR 附带原始细节便于排查 */
export function describeHistoryWarning(w: HistoryPermissionWarning): string {
  const source = `${w.browserLabel} / ${w.profile}`
  if (w.code === 'FULL_DISK_ACCESS_REQUIRED') return t('warnFullDiskAccess', { source })
  if (w.code === 'PERMISSION_DENIED') return t('warnPermissionDenied', { source })
  if (w.code === 'DATABASE_BUSY') return t('warnDatabaseBusy', { source })
  if (w.code === 'DATABASE_CORRUPT') return t('warnDatabaseCorrupt', { source })
  return w.message ? t('warnReadErrorDetail', { source, detail: w.message }) : t('warnReadError', { source })
}

/** 读取用户首次隐私告知确认态 */
export async function readPrivacyConsent(): Promise<boolean> {
  const stored = await LocalStorage.getItem<string | boolean>(PRIVACY_CONSENT_STORAGE_KEY)
  return stored === 'accepted' || stored === true
}

/** 持久化用户隐私告知确认态 */
export async function savePrivacyConsent(accepted: boolean): Promise<void> {
  if (accepted) {
    await LocalStorage.setItem(PRIVACY_CONSENT_STORAGE_KEY, 'accepted')
  } else {
    await LocalStorage.removeItem(PRIVACY_CONSENT_STORAGE_KEY)
  }
}

/** 校验并净化宿主返回的浏览器历史查询结果（严禁放行非法协议与畸形数据） */
export function validateHistoryResponse(raw: unknown): HistoryQueryResponse {
  if (!isObject(raw) || raw.success !== true || !Array.isArray(raw.items)) {
    throw new Error(t('invalidHostResult'))
  }
  const items: HistoryItem[] = []
  const seenIds = new Set<string>()
  for (const entry of raw.items) {
    if (!isObject(entry)) continue
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : ''
    const url = typeof entry.url === 'string' ? entry.url : ''
    const browser = entry.browser as HistoryBrowser
    const visitedAt = Number(entry.visitedAt)
    const visitCount = Number(entry.visitCount)
    if (!id || seenIds.has(id) || !SUPPORTED_BROWSERS.includes(browser) || !isSafeHttpUrl(url)) {
      continue
    }
    if (!Number.isFinite(visitedAt) || visitedAt <= 0) continue
    seenIds.add(id)
    const parsed = new URL(url)
    const title = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : parsed.hostname
    const browserLabel =
      typeof entry.browserLabel === 'string' && entry.browserLabel.trim()
        ? entry.browserLabel.trim()
        : getBrowserLabel(browser)
    const profile = typeof entry.profile === 'string' && entry.profile.trim() ? entry.profile.trim() : 'Default'
    items.push({
      id,
      title,
      url,
      hostname: parsed.hostname,
      browser,
      browserLabel,
      profile,
      visitedAt,
      visitCount: Number.isFinite(visitCount) && visitCount >= 0 ? Math.floor(visitCount) : 1
    })
  }

  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
    : []

  const permissionWarnings: HistoryPermissionWarning[] = []
  if (Array.isArray(raw.permissionWarnings)) {
    for (const w of raw.permissionWarnings) {
      if (!isObject(w)) continue
      const browser = w.browser as HistoryBrowser
      if (!SUPPORTED_BROWSERS.includes(browser)) continue
      const code = typeof w.code === 'string' ? w.code : 'READ_ERROR'
      const validCode =
        code === 'FULL_DISK_ACCESS_REQUIRED' ||
        code === 'PERMISSION_DENIED' ||
        code === 'DATABASE_CORRUPT' ||
        code === 'DATABASE_BUSY' ||
        code === 'READ_ERROR'
          ? code
          : 'READ_ERROR'
      permissionWarnings.push({
        browser,
        browserLabel: typeof w.browserLabel === 'string' && w.browserLabel ? w.browserLabel : getBrowserLabel(browser),
        profile: typeof w.profile === 'string' && w.profile ? w.profile : 'Default',
        code: validCode,
        message: typeof w.message === 'string' ? w.message : '',
        ...(typeof w.guidance === 'string' && w.guidance ? { guidance: w.guidance } : {})
      })
    }
  }

  const browsersDetected = Array.isArray(raw.browsersDetected)
    ? raw.browsersDetected.filter((b): b is HistoryBrowser => SUPPORTED_BROWSERS.includes(b as HistoryBrowser))
    : []

  const sourcesRead =
    typeof raw.sourcesRead === 'number' && Number.isSafeInteger(raw.sourcesRead) && raw.sourcesRead >= 0
      ? raw.sourcesRead
      : 0
  const totalMatched =
    typeof raw.totalMatched === 'number' && Number.isSafeInteger(raw.totalMatched) && raw.totalMatched >= 0
      ? raw.totalMatched
      : items.length

  return {
    items,
    totalMatched,
    sourcesRead,
    browsersDetected,
    warnings,
    permissionWarnings
  }
}

/** 校验宿主返回的历史记录写回结果 */
export function validateMutateResult(raw: unknown, expectedAction: HistoryMutateAction): HistoryMutateResult {
  if (!isObject(raw) || raw.success !== true) {
    throw new Error(t('invalidHostResult'))
  }
  const action = raw.action === 'update' || raw.action === 'delete' || raw.action === 'deleteByDomain'
    ? raw.action
    : expectedAction
  const affectedCount =
    typeof raw.affectedCount === 'number' && Number.isSafeInteger(raw.affectedCount) && raw.affectedCount >= 0
      ? raw.affectedCount
      : 0
  const affectedBrowser = SUPPORTED_BROWSERS.includes(raw.affectedBrowser as HistoryBrowser)
    ? (raw.affectedBrowser as HistoryBrowser)
    : 'chrome'
  const affectedProfile =
    typeof raw.affectedProfile === 'string' && raw.affectedProfile.trim() ? raw.affectedProfile.trim() : 'Default'
  return {
    success: true,
    action,
    affectedCount,
    affectedBrowser,
    affectedProfile
  }
}

/** 构造浏览器历史写回专属错误码表（动态读取当前 locale，严禁模块顶层静态求值） */
function getHistoryErrorCodeMap(): Readonly<Record<string, string>> {
  return {
    BROWSER_RUNNING: t('errBrowserRunning'),
    BROWSER_DB_LOCKED: t('errBrowserDbLocked'),
    HISTORY_CONFLICT: t('errHistoryConflict'),
    HISTORY_NOT_FOUND: t('errHistoryNotFound'),
    HISTORY_URL_CONFLICT: t('errHistoryUrlConflict'),
    HISTORY_SOURCE_NOT_FOUND: t('errHistorySourceNotFound')
  }
}

/**
 * 解析浏览器历史接口错误文案：
 * - 若宿主原文符合当前语种（例如明确指出“请先关闭 Chrome 后重试”），优先保留更具体的原文；
 * - 否则优先按插件专属错误码（BROWSER_RUNNING / BROWSER_DB_LOCKED / HISTORY_*）及标准宿主错误码映射双语文案。
 */
export function resolveHistoryErrorMessage(source: unknown, fallback: string): string {
  const rawText = extractRawErrorText(source)
  const hostCode = extractHostCode(source)
  const code = extractErrorCode(source)
  const codeMap = getHistoryErrorCodeMap()
  const hasMappedCode = Boolean((hostCode && codeMap[hostCode]) || (code && codeMap[code]))
  if (hasMappedCode && (!rawText || !isDisplayableInCurrentLocale(rawText))) {
    return resolveErrorMessage(source, fallback, codeMap)
  }
  return resolveErrorMessage(source, fallback)
}

async function callHost(
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 20000
): Promise<unknown> {
  const bridge = (globalThis as unknown as { __ztoolsElectron?: HostBridge }).__ztoolsElectron
  const fn = bridge?.transport?.methods?.[method]
  if (typeof fn !== 'function') {
    throw new Error(t('upgradeClientRequired'))
  }
  const response = await fn({ messageId: nextId(method.slice(0, 16)), params, timeoutMs })
  if (!isObject(response) || response.success !== true) {
    const errMsg = resolveHistoryErrorMessage(response?.error ?? response, t('readFailedFallback'))
    const err = new Error(errMsg) as Error & { code?: string }
    if (isObject(response?.error) && typeof response.error.code === 'string') {
      err.code = response.error.code
    }
    throw err
  }
  return response.data
}

/** 调用宿主 `browser_history_query`（支持 AbortSignal 自动发送取消通知及卡片分浏览器限额） */
export async function queryBrowserHistory(
  params: HistoryQueryParams,
  signal?: AbortSignal
): Promise<HistoryQueryResponse> {
  const operationId = nextId('hist')
  const onAbort = () => {
    void callHost('browser_history_cancel', { operationId }, 5000).catch(() => {
      // 取消通知失败不影响已中止的前端态
    })
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const payload: Record<string, unknown> = {
      operationId,
      query: params.query,
      browser: params.browser,
      timeRange: params.timeRange,
      limit: params.limit ?? 200
    }
    if (Array.isArray(params.browsers) && params.browsers.length > 0) {
      payload.browsers = [...params.browsers]
    }
    if (
      typeof params.perBrowserLimit === 'number' &&
      Number.isSafeInteger(params.perBrowserLimit) &&
      params.perBrowserLimit > 0
    ) {
      payload.perBrowserLimit = params.perBrowserLimit
    }
    const raw = await callHost('browser_history_query', payload)
    if (signal?.aborted) {
      throw new Error('CANCELLED')
    }
    return validateHistoryResponse(raw)
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 调用宿主 `browser_history_mutate`（修改标题/网址、删除单条或按域名批量删除） */
export async function mutateBrowserHistory(req: HistoryMutateRequest): Promise<HistoryMutateResult> {
  let payload: Record<string, unknown>
  if (req.action === 'update') {
    const trimmedUrl = req.url.trim()
    if (!isSafeHttpUrl(trimmedUrl) || !isSafeHttpUrl(req.expectedUrl)) {
      throw new Error(t('unsafeUrlBlocked'))
    }
    if (!isValidHistoryTitle(req.title)) {
      throw new Error(t('editErrorTitleInvalid'))
    }
    payload = {
      action: 'update',
      id: req.id,
      expectedUrl: req.expectedUrl,
      title: req.title.trim(),
      url: trimmedUrl
    }
  } else if (req.action === 'delete') {
    if (!isSafeHttpUrl(req.expectedUrl)) {
      throw new Error(t('unsafeUrlBlocked'))
    }
    payload = {
      action: 'delete',
      id: req.id,
      expectedUrl: req.expectedUrl
    }
  } else {
    const hostname = req.hostname.trim().toLowerCase()
    if (!hostname) {
      throw new Error(t('invalidHostResult'))
    }
    payload = {
      action: 'deleteByDomain',
      browser: req.browser,
      hostname,
      ...(typeof req.profile === 'string' && req.profile.trim() ? { profile: req.profile.trim() } : {})
    }
  }

  const raw = await callHost('browser_history_mutate', payload, 20000)
  return validateMutateResult(raw, req.action)
}
