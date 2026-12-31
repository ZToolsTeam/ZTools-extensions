import { LocalStorage, getLocale } from '@ztools/declarative-ui'
import { resolveErrorMessage } from './error-i18n.js'
import { t } from './i18n.js'
import type {
  HistoryBrowser,
  HistoryItem,
  HistoryPermissionWarning,
  HistoryQueryParams,
  HistoryQueryResponse,
  HostPlatform
} from './types.js'

export const PRIVACY_CONSENT_STORAGE_KEY = 'browser_history_privacy_consent_v1'
const SUPPORTED_BROWSERS: readonly HistoryBrowser[] = ['chrome', 'edge', 'brave', 'arc', 'firefox', 'safari']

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

/** 识别当前宿主平台（用于按平台显示 Safari 选项） */
export function detectPlatform(nav?: { platform?: string; userAgent?: string }): HostPlatform {
  const source = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
  const text = `${source?.platform ?? ''} ${source?.userAgent ?? ''}`.toLowerCase()
  if (text.includes('mac')) return 'mac'
  if (text.includes('win')) return 'windows'
  return 'unknown'
}

export function browserFilterOptions(platform: HostPlatform): ReadonlyArray<readonly [HistoryBrowser, string]> {
  const all: ReadonlyArray<readonly [HistoryBrowser, string]> = [
    ['chrome', 'Chrome'],
    ['edge', 'Edge'],
    ['brave', 'Brave'],
    ['arc', 'Arc'],
    ['firefox', 'Firefox'],
    ['safari', 'Safari']
  ]
  if (platform === 'windows') {
    return all.filter(([id]) => id !== 'safari')
  }
  return all
}

/** 严格协议白名单校验：仅放行 http:// 与 https:// */
export function isSafeHttpUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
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

/** 检测告警中是否包含 macOS Safari 完全磁盘访问权限受限 */
export function hasSafariPermissionWarning(warnings: readonly HistoryPermissionWarning[]): boolean {
  return warnings.some(
    (w) => w.browser === 'safari' && (w.code === 'FULL_DISK_ACCESS_REQUIRED' || w.code === 'PERMISSION_DENIED')
  )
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
      typeof entry.browserLabel === 'string' && entry.browserLabel.trim() ? entry.browserLabel.trim() : browser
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
        browserLabel: typeof w.browserLabel === 'string' && w.browserLabel ? w.browserLabel : browser,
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
    const errMsg = resolveErrorMessage(response?.error ?? response, t('readFailedFallback'))
    const err = new Error(errMsg) as Error & { code?: string }
    if (isObject(response?.error) && typeof response.error.code === 'string') {
      err.code = response.error.code
    }
    throw err
  }
  return response.data
}

/** 调用宿主 `browser_history_query`（支持 AbortSignal 自动发送取消通知） */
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
    const raw = await callHost('browser_history_query', {
      operationId,
      query: params.query,
      browser: params.browser,
      timeRange: params.timeRange,
      limit: params.limit ?? 200
    })
    if (signal?.aborted) {
      throw new Error('CANCELLED')
    }
    return validateHistoryResponse(raw)
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}
