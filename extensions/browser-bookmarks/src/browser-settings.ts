/**
 * 网页书签显示偏好持久化与归一化校验
 *
 * 持久化键：browser_bookmarks_settings_v1
 * 结构：{ enabledBrowsers: BrowserType[], viewMode: 'cards' | 'list' }
 */
import { LocalStorage } from '@ztools/declarative-ui'
import {
  BROWSER_ORDER,
  type BookmarkViewMode,
  type BrowserBookmarksSettings,
  type BrowserType
} from './types.js'
import { browserOptions, type HostPlatform } from './bookmark-scanner.js'

export const BROWSER_SETTINGS_STORAGE_KEY = 'browser_bookmarks_settings_v1'

export function isBookmarkViewMode(value: unknown): value is BookmarkViewMode {
  return value === 'cards' || value === 'list'
}

/** 获取当前操作系统受支持的浏览器有序列表（Windows 过滤 safari，macOS 过滤 360se） */
export function getSupportedBrowsers(platform: HostPlatform): BrowserType[] {
  const supportedSet = new Set<BrowserType>(browserOptions(platform).map(([browser]) => browser))
  return BROWSER_ORDER.filter(browser => supportedSet.has(browser))
}

/** 归一化已启用浏览器列表：去重、过滤当前平台不支持浏览器、按标准顺序排序，为空时保底回退当前平台全部受支持浏览器 */
export function normalizeEnabledBrowsers(raw: unknown, platform: HostPlatform): BrowserType[] {
  const supported = getSupportedBrowsers(platform)
  if (!Array.isArray(raw)) return [...supported]
  const supportedSet = new Set<BrowserType>(supported)
  const picked = new Set<BrowserType>()
  for (const item of raw) {
    if (typeof item === 'string' && supportedSet.has(item as BrowserType)) {
      picked.add(item as BrowserType)
    }
  }
  if (picked.size === 0) return [...supported]
  return supported.filter(browser => picked.has(browser))
}

export function createDefaultSettings(platform: HostPlatform): BrowserBookmarksSettings {
  return {
    enabledBrowsers: getSupportedBrowsers(platform),
    viewMode: 'cards'
  }
}

export function parseStoredSettings(raw: unknown, platform: HostPlatform): BrowserBookmarksSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultSettings(platform)
  }
  const record = raw as Record<string, unknown>
  return {
    enabledBrowsers: normalizeEnabledBrowsers(record.enabledBrowsers, platform),
    viewMode: isBookmarkViewMode(record.viewMode) ? record.viewMode : 'cards'
  }
}

export async function loadBrowserSettings(platform: HostPlatform): Promise<BrowserBookmarksSettings> {
  try {
    const raw = await LocalStorage.getItem<unknown>(BROWSER_SETTINGS_STORAGE_KEY)
    return parseStoredSettings(raw, platform)
  } catch (error: unknown) {
    console.warn('Failed to load browser bookmark settings:', error)
    return createDefaultSettings(platform)
  }
}

export async function saveBrowserSettings(
  settings: BrowserBookmarksSettings,
  platform: HostPlatform
): Promise<BrowserBookmarksSettings> {
  const normalized: BrowserBookmarksSettings = {
    enabledBrowsers: normalizeEnabledBrowsers(settings.enabledBrowsers, platform),
    viewMode: isBookmarkViewMode(settings.viewMode) ? settings.viewMode : 'cards'
  }
  await LocalStorage.setItem(BROWSER_SETTINGS_STORAGE_KEY, normalized)
  return normalized
}
