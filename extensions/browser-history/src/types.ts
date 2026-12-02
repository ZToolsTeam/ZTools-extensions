export type HistoryBrowser = 'chrome' | 'edge' | 'brave' | 'arc' | 'firefox' | 'safari'
export type HistoryBrowserFilter = 'all' | HistoryBrowser
export type HistoryTimeRange = '24h' | '7d' | '30d' | 'all'
export type HostPlatform = 'windows' | 'mac' | 'unknown'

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
  readonly timeRange: HistoryTimeRange
  readonly limit?: number
}
