import { t } from './i18n.js'

export const BROWSERS = {
  chrome: 'Chrome',
  edge: 'Edge',
  brave: 'Brave',
  get '360se'() {
    return t('browser360se')
  },
  get '360chrome'() {
    return t('browser360chrome')
  },
  get qqbrowser() {
    return t('browserQQ')
  },
  firefox: 'Firefox',
  safari: 'Safari'
} as const

export type BrowserType = keyof typeof BROWSERS

export const BROWSER_ORDER: readonly BrowserType[] = Object.freeze([
  'chrome',
  'edge',
  'brave',
  '360se',
  '360chrome',
  'qqbrowser',
  'firefox',
  'safari'
])

export const DOMESTIC_BROWSERS: readonly BrowserType[] = Object.freeze([
  '360se',
  '360chrome',
  'qqbrowser'
])

export type BrowserFilterValue = 'all' | 'domestic' | BrowserType
export type BookmarkViewMode = 'cards' | 'list'

export interface BrowserBookmarksSettings {
  readonly enabledBrowsers: readonly BrowserType[]
  readonly viewMode: BookmarkViewMode
}

export interface BookmarkSourceSummary {
  browser: BrowserType
  browserLabel: string
  profile: string
}

export interface BookmarkItem {
  id: string
  title: string
  url: string
  hostname: string
  folderBreadcrumb: string
  browser: BrowserType
  browserLabel: string
  profile: string
  dateAdded: number | null
  pinyinFull: string
  pinyinInitials: string
  /** 浏览器底层稳定节点标识（Chromium guid/id、Firefox moz_bookmarks.id、Safari WebBookmarkUUID） */
  nodeKey?: string
}

export interface ScanBookmarksResponse {
  success: true
  bookmarks: BookmarkItem[]
  warnings: string[]
  sourcesRead: number
  /** 已成功读取的浏览器 Profile 列表（供新增书签选择写入目标） */
  availableSources?: BookmarkSourceSummary[]
}

export type BookmarkMutateAction = 'create' | 'update' | 'delete'

export interface BookmarkMutateRequest {
  readonly action: BookmarkMutateAction
  readonly id?: string
  readonly nodeKey?: string
  readonly expectedUrl?: string
  readonly expectedTitle?: string
  readonly browser?: BrowserType
  readonly profile?: string
  readonly title?: string
  readonly url?: string
}

export interface BookmarkMutateResult {
  readonly success: true
  readonly action: BookmarkMutateAction
  readonly affectedBrowser: BrowserType
  readonly affectedProfile: string
  readonly bookmark?: BookmarkItem
}

export interface BookmarkUsageEntry {
  count: number
  lastUsedAt: number
  pinned?: boolean
}

export type BookmarkUsageMap = Record<string, BookmarkUsageEntry>
