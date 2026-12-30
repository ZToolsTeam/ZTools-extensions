import { getLocale, LocalStorage } from '@ztools/declarative-ui'
import {
  BROWSERS,
  DOMESTIC_BROWSERS,
  type BookmarkItem,
  type BookmarkMutateRequest,
  type BookmarkMutateResult,
  type BookmarkSourceSummary,
  type BookmarkUsageEntry,
  type BookmarkUsageMap,
  type BrowserFilterValue,
  type BrowserType,
  type ScanBookmarksResponse
} from './types.js'
import { t } from './i18n.js'
import {
  extractRawErrorText,
  isDisplayableInCurrentLocale,
  resolveErrorMessage
} from './error-i18n.js'
import { HOST_UNREADABLE_PREFIX_ZH, HOST_WARNING_NAMES_ZH } from './host-warnings.zh-data.js'

interface BridgeReply {
  success?: boolean
  data?: unknown
  error?: { message?: string; code?: string; details?: { hostCode?: unknown; warnings?: unknown } }
}
interface Bridge {
  transport?: { methods?: Record<string, (request: unknown) => Promise<BridgeReply>> }
}
let sequence = 0

/** 客户端调用成功，但所有书签来源都读不了（例如只有 Safari 且没有完全磁盘访问权限）；附带各来源原因，界面按所选浏览器给结论 */
export class UnreadableSourcesError extends Error {
  readonly warnings: string[]
  /** 原因列表可能不全（客户端整体报错时最多带 5 条），不能据此断定某个浏览器没有问题 */
  readonly partial: boolean
  constructor(warnings: readonly string[], partial = false) {
    super(`${t('unreadablePrefix')}${warnings.slice(0, 5).join(t('warningSep'))}`)
    this.name = 'UnreadableSourcesError'
    this.warnings = [...warnings]
    this.partial = partial
  }
}

const HOST_UNREADABLE_PREFIXES = [HOST_UNREADABLE_PREFIX_ZH, 'Failed to read any browser bookmarks: '] as const
const HOST_WARNING_LIMIT = 5

/**
 * 客户端在一个来源都读不到时整体报错，错误文本为“未能读取任何浏览器书签：原因1；原因2…”（最多 5 条）。
 * 拆回逐个来源的原因，界面才能按所选浏览器下结论；认不出的错误返回 null，按普通失败处理。
 */
export function parseUnreadableSourcesError(message: string): UnreadableSourcesError | null {
  for (const prefix of HOST_UNREADABLE_PREFIXES) {
    const at = message.indexOf(prefix)
    if (at < 0) continue
    const warnings = message.slice(at + prefix.length).split(/[；;]/).map(value => value.trim()).filter(Boolean)
    return warnings.length ? new UnreadableSourcesError(warnings, warnings.length >= HOST_WARNING_LIMIT) : null
  }
  return null
}

/** 客户端把“一个来源都读不到”按原因映射成的细分错误码；details.warnings 为按行拼接的逐个来源原因 */
const HOST_UNREADABLE_CODES = new Set(['FULL_DISK_ACCESS_REQUIRED', 'BOOKMARK_PERMISSION_DENIED', 'BOOKMARK_SOURCES_UNREADABLE'])

export function unreadableFromHostError(error: BridgeReply['error']): UnreadableSourcesError | null {
  const details = error?.details
  if (!details || typeof details.hostCode !== 'string' || !HOST_UNREADABLE_CODES.has(details.hostCode) || typeof details.warnings !== 'string') {
    return null
  }
  const warnings = details.warnings.split('\n').map(value => value.trim()).filter(Boolean)
  // 客户端整体报错时最多带回 5 条来源原因，满 5 条视为可能被截断
  return warnings.length ? new UnreadableSourcesError(warnings, warnings.length >= HOST_WARNING_LIMIT) : null
}

/** macOS 书签需要“完全磁盘访问权限”（Safari 与受保护的其他浏览器数据目录）；客户端只允许打开网页链接，不能直接跳到系统设置，因此提供设置路径 */
export function getFullDiskAccessGuide(): string {
  return t('fullDiskAccessGuide')
}
export function hasSafariWarning(warnings: readonly string[]) {
  return warnings.some(w => /^Safari[ ：:]/.test(w))
}

/** 来源原因是否为“没有读取权限”：客户端固定以 Permission denied 开头（旧版中文为“没有读取权限”） */
const PERMISSION_WARNING = /^([^:：]+?)[:：]\s*(?:Permission denied\b|没有读取权限)/i
export function isPermissionWarning(warning: string) {
  return PERMISSION_WARNING.test(warning)
}
/** 任一浏览器（不只 Safari）因权限读不了时都需要给出授权引导 */
export function hasPermissionWarning(warnings: readonly string[]) {
  return warnings.some(isPermissionWarning)
}
/** 权限类原因换成当前语言的说明（保留“浏览器 / 配置”来源），其他原因原样展示 */
export function localizeHostWarning(warning: string): string {
  const match = warning.match(PERMISSION_WARNING)
  return match ? t('warningPermissionDenied', { source: match[1]!.trim() }) : warning
}

export function validateScan(value: unknown): ScanBookmarksResponse {
  const data = value as ScanBookmarksResponse | null
  if (
    !data ||
    data.success !== true ||
    !Array.isArray(data.bookmarks) ||
    data.bookmarks.length > 20000 ||
    !Array.isArray(data.warnings) ||
    data.warnings.some(w => typeof w !== 'string') ||
    !Number.isSafeInteger(data.sourcesRead) ||
    data.sourcesRead < 0
  ) {
    throw new Error(t('invalidScanResult'))
  }
  if (data.sourcesRead === 0 && data.warnings.length) throw new UnreadableSourcesError(data.warnings)
  if (data.sourcesRead === 0 && data.bookmarks.length) throw new Error(t('missingBookmarkSources'))
  if (data.availableSources !== undefined) {
    if (
      !Array.isArray(data.availableSources) ||
      data.availableSources.length > 256 ||
      data.availableSources.some(
        source =>
          !source ||
          !Object.hasOwn(BROWSERS, source.browser) ||
          typeof source.browserLabel !== 'string' ||
          typeof source.profile !== 'string' ||
          !source.profile.trim()
      )
    ) {
      throw new Error(t('invalidScanResult'))
    }
  }
  const ids = new Set<string>()
  for (const item of data.bookmarks) {
    if (
      !item ||
      !Object.hasOwn(BROWSERS, item.browser) ||
      !['id', 'title', 'url', 'hostname', 'folderBreadcrumb', 'browserLabel', 'profile', 'pinyinFull', 'pinyinInitials'].every(
        key => typeof item[key as keyof BookmarkItem] === 'string'
      ) ||
      (item.nodeKey !== undefined && (typeof item.nodeKey !== 'string' || !item.nodeKey || item.nodeKey.length > 256)) ||
      !item.id ||
      ids.has(item.id) ||
      (item.dateAdded !== null && (!Number.isFinite(item.dateAdded) || item.dateAdded <= 0 || item.dateAdded > 8640000000000000))
    ) {
      throw new Error(t('invalidBookmarkEntry'))
    }
    const url = new URL(item.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== item.hostname) throw new Error(t('unsafeBookmarkUrl'))
    ids.add(item.id)
  }
  return data
}

/** 从扫描结果提取可写入的浏览器 Profile 列表（优先使用宿主返回的 availableSources，否则从已读书签去重推导） */
export function deriveAvailableSources(
  bookmarks: readonly BookmarkItem[],
  availableSources?: readonly BookmarkSourceSummary[]
): BookmarkSourceSummary[] {
  const seen = new Set<string>()
  const out: BookmarkSourceSummary[] = []
  const rawList: readonly BookmarkSourceSummary[] =
    availableSources && availableSources.length > 0
      ? availableSources
      : bookmarks.map(item => ({
          browser: item.browser,
          browserLabel: item.browserLabel || BROWSERS[item.browser],
          profile: item.profile
        }))
  for (const source of rawList) {
    if (!source || !Object.hasOwn(BROWSERS, source.browser) || !source.profile.trim()) continue
    const key = `${source.browser}::${source.profile}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      browser: source.browser,
      browserLabel: source.browserLabel || BROWSERS[source.browser],
      profile: source.profile
    })
  }
  return out
}

export async function scanAllBrowserBookmarksWithMeta(signal: AbortSignal): Promise<ScanBookmarksResponse> {
  const methods = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods
  if (!methods?.browser_bookmarks_scan || !methods.browser_bookmarks_cancel) throw new Error(t('upgradeClientRequired'))
  signal.throwIfAborted()
  const id = `bookmarks_${Date.now()}_${++sequence}`
  const cancel = () => {
    void methods.browser_bookmarks_cancel!({ messageId: `cancel_${id}`, params: { operationId: id }, timeoutMs: 5000 }).catch(error =>
      console.warn(t('cancelScanFailed'), error)
    )
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const response = await methods.browser_bookmarks_scan({ messageId: id, params: { operationId: id }, timeoutMs: 20000 })
    signal.throwIfAborted()
    if (response?.success !== true) {
      const structured = unreadableFromHostError(response?.error)
      if (structured) throw structured
      const text = resolveErrorMessage(response?.error, t('readBrowserBookmarksFailed'))
      throw parseUnreadableSourcesError(text) || new Error(text)
    }
    return validateScan(response.data)
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

function validateMutateResult(value: unknown): BookmarkMutateResult {
  const data = value as Partial<BookmarkMutateResult> | null
  if (
    !data ||
    data.success !== true ||
    (data.action !== 'create' && data.action !== 'update' && data.action !== 'delete') ||
    typeof data.affectedBrowser !== 'string' ||
    !Object.hasOwn(BROWSERS, data.affectedBrowser) ||
    typeof data.affectedProfile !== 'string'
  ) {
    throw new Error(t('invalidMutateResult'))
  }
  return data as BookmarkMutateResult
}

/** 构建书签写入专属错误码的当前语言提示映射 */
export function getBookmarkMutateErrorCodeMap(): Readonly<Record<string, string>> {
  return {
    BROWSER_RUNNING: t('errBrowserRunning'),
    BROWSER_DB_LOCKED: t('errBrowserDbLocked'),
    BOOKMARK_CONFLICT: t('errBookmarkConflict'),
    BOOKMARK_NOT_FOUND: t('errBookmarkNotFound'),
    BOOKMARK_SOURCE_NOT_FOUND: t('errBookmarkSourceNotFound')
  }
}

/** 解析书签写入错误：优先保留宿主已本地化的精准说明，否则按书签写入错误码映射双语提示 */
export function resolveBookmarkMutateError(source: unknown): string {
  const rawText = extractRawErrorText(source)
  if (rawText && isDisplayableInCurrentLocale(rawText)) {
    return rawText
  }
  return resolveErrorMessage(source, t('mutateFailedFallback'), getBookmarkMutateErrorCodeMap())
}

/** 经宿主 IPC 通道真实新增、修改或删除本机浏览器书签 */
export async function mutateBrowserBookmark(request: BookmarkMutateRequest): Promise<BookmarkMutateResult> {
  const methods = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods
  if (!methods?.browser_bookmarks_mutate) {
    const err = new Error(t('upgradeClientMutateRequired'))
    Object.assign(err, { code: 'METHOD_NOT_AVAILABLE' })
    throw err
  }
  const id = `bookmarks_mutate_${Date.now()}_${++sequence}`
  const response = await methods.browser_bookmarks_mutate({
    messageId: id,
    params: request,
    timeoutMs: 20000
  })
  if (response?.success !== true) {
    const errMsg = resolveBookmarkMutateError(response?.error)
    const err = new Error(errMsg)
    if (response?.error?.code) Object.assign(err, { code: response.error.code })
    if (response?.error?.details) Object.assign(err, { details: response.error.details })
    throw err
  }
  return validateMutateResult(response.data)
}

export function formatBookmarkDate(date: number | null) {
  return date === null ? t('dateUnknown') : new Date(date).toLocaleDateString(getLocale())
}

export function bookmarkMarkdown(item: BookmarkItem) {
  const title = item.title.replace(/[\\\[\]`*_<>]/g, value => `\\${value}`).replace(/[\r\n]+/g, ' ')
  const url = item.url.replace(/[<>\s\\]/g, value => encodeURIComponent(value))
  return `[${title}](<${url}>)`
}

export function searchAndFilterBookmarks(
  items: readonly BookmarkItem[],
  query = '',
  browser: BrowserFilterValue = 'all'
): BookmarkItem[] {
  const target = query.trim().toLowerCase()
  const domain = target.startsWith('domain:') ? target.slice(7).trim() : null
  return items.filter(item => {
    if (
      browser !== 'all' &&
      (browser === 'domestic' ? !DOMESTIC_BROWSERS.includes(item.browser) : item.browser !== browser)
    ) {
      return false
    }
    if (domain !== null) return item.hostname.toLowerCase().includes(domain)
    return (
      !target ||
      [item.title, item.url, item.folderBreadcrumb, item.profile, item.pinyinFull, item.pinyinInitials].some(value =>
        value.toLowerCase().includes(target)
      )
    )
  })
}

export type HostPlatform = 'mac' | 'windows' | 'unknown'

/** 只用来决定筛选项与空状态文案；识别不出时按“未知”处理，列出全部浏览器 */
export function detectPlatform(
  nav: { platform?: string; userAgent?: string } | undefined = (
    globalThis as { navigator?: { platform?: string; userAgent?: string } }
  ).navigator
): HostPlatform {
  const value = `${nav?.platform || ''} ${nav?.userAgent || ''}`
  return /Mac/i.test(value) ? 'mac' : /Win/i.test(value) ? 'windows' : 'unknown'
}

// 客户端只在 Windows 读取 360 安全浏览器，只在 macOS 读取 Safari
const PLATFORM_ONLY: Partial<Record<BrowserType, HostPlatform>> = { '360se': 'windows', safari: 'mac' }

export function browserOptions(platform: HostPlatform): Array<[BrowserType, string]> {
  return (Object.entries(BROWSERS) as Array<[BrowserType, string]>).filter(
    ([value]) => platform === 'unknown' || !PLATFORM_ONLY[value] || PLATFORM_ONLY[value] === platform
  )
}

export function domesticLabel(platform: HostPlatform) {
  return platform === 'mac' ? t('domesticLabelMac') : t('domesticLabelWin')
}

function filterLabel(filter: BrowserFilterValue, platform: HostPlatform) {
  return filter === 'all'
    ? t('filterLabelAll')
    : filter === 'domestic'
      ? platform === 'mac'
        ? t('filterLabelDomesticMac')
        : t('filterLabelDomesticWin')
      : BROWSERS[filter]
}

const HOST_WARNING_NAMES: Record<BrowserType, readonly string[]> = {
  chrome: ['Chrome'],
  edge: ['Edge'],
  brave: ['Brave'],
  '360se': [...(HOST_WARNING_NAMES_ZH['360se'] ?? []), '360 Safe'],
  '360chrome': [...(HOST_WARNING_NAMES_ZH['360chrome'] ?? []), '360 Extreme'],
  qqbrowser: [...(HOST_WARNING_NAMES_ZH.qqbrowser ?? []), 'QQ Browser'],
  firefox: ['Firefox'],
  safari: ['Safari']
}

/** 客户端的读取提示以“浏览器名 / 配置：原因”或“浏览器名：原因”开头 */
function matchesFilter(warning: string, filter: Exclude<BrowserFilterValue, 'all'>) {
  return filter === 'domestic'
    ? /^(360|QQ)/.test(warning)
    : HOST_WARNING_NAMES[filter].some(
        name => warning.startsWith(`${name} `) || warning.startsWith(`${name}：`) || warning.startsWith(`${name}:`)
      )
}

/** 判断告警是否归属指定浏览器 */
export function matchesBrowserWarning(warning: string, browser: BrowserType): boolean {
  return matchesFilter(warning, browser)
}

/** 提取归属指定浏览器的全部读取告警 */
export function getWarningsForBrowser(warnings: readonly string[], browser: BrowserType): string[] {
  return warnings.filter(warning => matchesFilter(warning, browser))
}

/** URL 中带用户名或密码时客户端拒绝直接打开，只能复制 */
export function hasCredentials(url: string) {
  try {
    const value = new URL(url)
    return value.username !== '' || value.password !== ''
  } catch {
    return false
  }
}

export interface EmptyStateInput {
  items: readonly BookmarkItem[]
  warnings: readonly string[]
  sources: number
  error: string
  query: string
  filter: BrowserFilterValue
  platform: HostPlatform
  warningsPartial?: boolean
}

/** 空列表时说明真实原因：读取失败、搜索无结果、所选浏览器没有书签，或本机确实没有书签 */
export function emptyState({
  items,
  warnings,
  sources,
  error,
  query,
  filter,
  platform,
  warningsPartial = false
}: EmptyStateInput): { title: string; subtitle: string; failed?: boolean } {
  // 整次读取失败（客户端调用出错）时无法对任何浏览器下结论；各来源读不了的情况走下面按浏览器的判断
  if (error && !items.length) {
    return {
      title: filter === 'all' ? t('emptyReadFailedAll') : t('emptyReadFailedBrowser', { label: filterLabel(filter, platform) }),
      subtitle: error,
      failed: true
    }
  }
  if (query.trim()) {
    return {
      title: t('emptyNoMatchTitle'),
      subtitle: filter === 'all' ? t('emptyNoMatchAllSub') : t('emptyNoMatchBrowserSub', { label: filterLabel(filter, platform) })
    }
  }
  if (filter !== 'all') {
    const label = filterLabel(filter, platform)
    const only = filter === 'domestic' ? null : PLATFORM_ONLY[filter]
    if (only && platform !== 'unknown' && only !== platform) {
      return {
        title: t('emptyPlatformOnlyTitle', { label, os: only === 'mac' ? 'macOS' : 'Windows' }),
        subtitle: t('emptyPlatformOnlySub')
      }
    }
    // 客户端的读取提示以“浏览器名 / 配置：原因”或“浏览器名：原因”开头
    const failed = warnings.some(w => matchesFilter(w, filter))
    if (failed) {
      return {
        title: t('emptyReadFailedBrowser', { label }),
        subtitle:
          filter === 'safari' || (platform !== 'windows' && warnings.some(w => isPermissionWarning(w) && matchesFilter(w, filter)))
            ? t('emptySafariPermissionSub')
            : t('emptyOpenDetailsSub'),
        failed: true
      }
    }
    // 原因列表被截断时，没列出所选浏览器不代表它没有问题
    if (warningsPartial && !sources) {
      return { title: t('emptyUnconfirmedTitle', { label }), subtitle: t('emptyUnconfirmedSub'), failed: true }
    }
    // 其它浏览器（例如 Safari 没有权限）的问题不算在所选浏览器头上，原因放在读取详情
    return {
      title: t('emptyNotFoundBrowserTitle', { label }),
      subtitle: warnings.length ? t('emptyNotFoundWithWarningsSub') : t('emptyNotFoundSub')
    }
  }
  if (warnings.length && !sources) {
    if (platform !== 'windows' && hasPermissionWarning(warnings)) {
      return { title: t('emptyFdaTitle'), subtitle: t('fullDiskAccessGuide'), failed: true }
    }
    return { title: t('emptyUnreadableAllTitle'), subtitle: t('emptyOpenDetailsSub'), failed: true }
  }
  return { title: t('emptyNoBookmarksTitle'), subtitle: t('emptyNoBookmarksSub') }
}

export const BOOKMARK_USAGE_STORAGE_KEY = 'browser_bookmarks_usage_v1'
export const MAX_USAGE_ENTRIES = 200
const MAX_FREQUENT_UNPINNED = 5
const DAY_MS = 24 * 60 * 60 * 1000

export function sanitizeUsageMap(raw: unknown): BookmarkUsageMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: BookmarkUsageMap = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    const count =
      typeof record.count === 'number' && Number.isFinite(record.count) && record.count >= 0 ? Math.floor(record.count) : 0
    const lastUsedAt =
      typeof record.lastUsedAt === 'number' && Number.isFinite(record.lastUsedAt) && record.lastUsedAt >= 0
        ? record.lastUsedAt
        : 0
    const pinned = record.pinned === true
    if (count > 0 || pinned) {
      out[key] = pinned ? { count, lastUsedAt, pinned: true } : { count, lastUsedAt }
    }
  }
  return out
}

export function computeFrecencyScore(entry: BookmarkUsageEntry | undefined, now = Date.now()): number {
  if (!entry) return 0
  if (!entry.pinned && entry.count <= 0) return 0
  const pinBonus = entry.pinned ? 1_000_000_000 : 0
  const countScore = entry.count * 1000
  const age = Math.max(0, now - entry.lastUsedAt)
  const recencyBonus =
    entry.lastUsedAt <= 0 ? 0 : age <= DAY_MS ? 500 : age <= 7 * DAY_MS ? 250 : age <= 30 * DAY_MS ? 100 : 20
  return pinBonus + countScore + recencyBonus
}

function pruneUsageMap(map: BookmarkUsageMap, now = Date.now()): BookmarkUsageMap {
  const entries = Object.entries(map)
  if (entries.length <= MAX_USAGE_ENTRIES) return map
  entries.sort(([, a], [, b]) => computeFrecencyScore(b, now) - computeFrecencyScore(a, now))
  return Object.fromEntries(entries.slice(0, MAX_USAGE_ENTRIES))
}

export async function loadBookmarkUsage(): Promise<BookmarkUsageMap> {
  try {
    const raw = await LocalStorage.getItem<unknown>(BOOKMARK_USAGE_STORAGE_KEY)
    return sanitizeUsageMap(raw)
  } catch (error: unknown) {
    console.warn('Failed to load bookmark usage map:', error)
    return {}
  }
}

export async function recordBookmarkUsage(url: string, now = Date.now()): Promise<BookmarkUsageMap> {
  if (!url) return loadBookmarkUsage()
  const updated = await LocalStorage.updateItem<BookmarkUsageMap>(BOOKMARK_USAGE_STORAGE_KEY, current => {
    const map = sanitizeUsageMap(current)
    const prev = map[url]
    const nextEntry: BookmarkUsageEntry = {
      count: (prev?.count ?? 0) + 1,
      lastUsedAt: now,
      ...(prev?.pinned ? { pinned: true } : {})
    }
    return pruneUsageMap({ ...map, [url]: nextEntry }, now)
  })
  return sanitizeUsageMap(updated)
}

export async function toggleBookmarkPin(
  url: string,
  now = Date.now()
): Promise<{ map: BookmarkUsageMap; pinned: boolean }> {
  let nextPinned = false
  const updated = await LocalStorage.updateItem<BookmarkUsageMap>(BOOKMARK_USAGE_STORAGE_KEY, current => {
    const map = sanitizeUsageMap(current)
    const prev = map[url]
    nextPinned = !prev?.pinned
    const nextMap: BookmarkUsageMap = { ...map }
    if (nextPinned) {
      nextMap[url] = {
        count: prev?.count ?? 0,
        lastUsedAt: prev?.lastUsedAt || now,
        pinned: true
      }
    } else if (prev && prev.count > 0) {
      nextMap[url] = { count: prev.count, lastUsedAt: prev.lastUsedAt }
    } else {
      delete nextMap[url]
    }
    return pruneUsageMap(nextMap, now)
  })
  return { map: sanitizeUsageMap(updated), pinned: nextPinned }
}

/** 按置顶与访问频次（Frecency）分区或排序；无记录时保持原始顺序与平铺结构 */
export function partitionBookmarksByUsage(
  items: readonly BookmarkItem[],
  usage: BookmarkUsageMap,
  hasQuery: boolean,
  now = Date.now()
): { frequent: BookmarkItem[]; regular: BookmarkItem[] } {
  const scored = items.map((item, index) => {
    const entry = usage[item.url]
    return {
      item,
      index,
      pinned: Boolean(entry?.pinned),
      score: computeFrecencyScore(entry, now)
    }
  })

  if (!scored.some(entry => entry.score > 0)) {
    return { frequent: [], regular: [...items] }
  }

  if (hasQuery) {
    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
    return { frequent: [], regular: scored.map(entry => entry.item) }
  }

  const pinnedItems = scored.filter(entry => entry.pinned)
  const unpinnedUsed = scored
    .filter(entry => !entry.pinned && entry.score > 0)
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
    .slice(0, MAX_FREQUENT_UNPINNED)

  pinnedItems.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
  const frequentEntries = [...pinnedItems, ...unpinnedUsed]
  const frequentIds = new Set(frequentEntries.map(entry => entry.item.id))
  const regular = items.filter(item => !frequentIds.has(item.id))
  return {
    frequent: frequentEntries.map(entry => entry.item),
    regular
  }
}

/** 卡片模式下单浏览器内排序：置顶与高频书签优先排在前面，其余保持原序 */
export function sortBookmarksForCard(
  items: readonly BookmarkItem[],
  usage: BookmarkUsageMap,
  now = Date.now()
): BookmarkItem[] {
  const scored = items.map((item, index) => ({
    item,
    index,
    score: computeFrecencyScore(usage[item.url], now)
  }))
  if (!scored.some(entry => entry.score > 0)) {
    return [...items]
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index))
  return scored.map(entry => entry.item)
}
