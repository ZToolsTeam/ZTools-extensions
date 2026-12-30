export type HistoryBrowser = 'chrome' | 'edge' | 'brave' | 'arc' | 'firefox' | 'safari'
export type HistoryBrowserFilter = 'all' | HistoryBrowser
export type HistoryTimeRange = '24h' | '7d' | '30d' | 'all'
export type HistoryViewMode = 'cards' | 'list'
export type HostPlatform = 'windows' | 'mac' | 'unknown'

export interface BrowserHistorySettings {
  readonly enabledBrowsers: readonly HistoryBrowser[]
  readonly viewMode: HistoryViewMode
}

export interface HistoryItem {
  readonly id: string
  readonly title: string
  readonly url: string
  readonly hostname: string
  readonly browser: HistoryBrowser
  readonly browserLabel: string
  readonly profile: string
  readonly visitedAt: number
  readonly visitCount: number
}

export type HistoryWarningCode =
  | 'FULL_DISK_ACCESS_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'DATABASE_CORRUPT'
  | 'DATABASE_BUSY'
  | 'READ_ERROR'

export interface HistoryPermissionWarning {
  readonly browser: HistoryBrowser
  readonly browserLabel: string
  readonly profile: string
  readonly code: HistoryWarningCode
  readonly message: string
  readonly guidance?: string
}

export interface HistoryQueryResponse {
  readonly items: readonly HistoryItem[]
  readonly totalMatched: number
  readonly sourcesRead: number
  readonly browsersDetected: readonly HistoryBrowser[]
  readonly warnings: readonly string[]
  readonly permissionWarnings: readonly HistoryPermissionWarning[]
}

export interface HistoryQueryParams {
  readonly query: string
  readonly browser: HistoryBrowserFilter
  readonly browsers?: readonly HistoryBrowser[]
  readonly timeRange: HistoryTimeRange
  readonly limit?: number
  readonly perBrowserLimit?: number
}

export type HistoryMutateAction = 'update' | 'delete' | 'deleteByDomain'

export type HistoryMutateRequest =
  | {
      readonly action: 'update'
      readonly id: string
      readonly expectedUrl: string
      readonly title: string
      readonly url: string
    }
  | {
      readonly action: 'delete'
      readonly id: string
      readonly expectedUrl: string
    }
  | {
      readonly action: 'deleteByDomain'
      readonly browser: HistoryBrowser
      readonly profile?: string
      readonly hostname: string
    }

export interface HistoryMutateResult {
  readonly success: true
  readonly action: HistoryMutateAction
  readonly affectedCount: number
  readonly affectedBrowser: HistoryBrowser
  readonly affectedProfile: string
}
