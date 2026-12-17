import { LocalStorage } from '@ztools/declarative-ui'
import type { BrowserHistorySettings, HistoryBrowser, HistoryViewMode, HostPlatform } from './types.js'

export const BROWSER_SETTINGS_STORAGE_KEY = 'browser_history_settings_v1'
export const DEFAULT_VIEW_MODE: HistoryViewMode = 'cards'

const ALL_BROWSERS: readonly HistoryBrowser[] = Object.freeze([
  'chrome',
  'edge',
  'brave',
  'arc',
  'firefox',
  'safari'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** 返回当前平台受支持的全部浏览器列表（Windows 过滤 safari） */
export function supportedBrowsersForPlatform(platform: HostPlatform): readonly HistoryBrowser[] {
  if (platform === 'windows') {
    return ALL_BROWSERS.filter((b) => b !== 'safari')
  }
  return ALL_BROWSERS
}

export function isHistoryViewMode(value: unknown): value is HistoryViewMode {
  return value === 'cards' || value === 'list'
}

/**
 * 强校验规范化已启用浏览器集合：
 * - 去重；
 * - 过滤掉非法值与当前平台不支持的浏览器；
 * - 按标准顺序排列；
 * - 保底至少启用 1 个浏览器（为空时回退当前平台全部受支持浏览器）。
 */
export function normalizeEnabledBrowsers(raw: unknown, platform: HostPlatform): readonly HistoryBrowser[] {
  const supported = supportedBrowsersForPlatform(platform)
  if (!Array.isArray(raw)) {
    return [...supported]
  }
  const supportedSet = new Set<HistoryBrowser>(supported)
  const picked = new Set<HistoryBrowser>()
  for (const item of raw) {
    if (typeof item === 'string' && supportedSet.has(item as HistoryBrowser)) {
      picked.add(item as HistoryBrowser)
    }
  }
  if (picked.size === 0) {
    return [...supported]
  }
  return supported.filter((id) => picked.has(id))
}

/** 获取当前平台默认设置 */
export function defaultBrowserSettings(platform: HostPlatform): BrowserHistorySettings {
  return {
    enabledBrowsers: [...supportedBrowsersForPlatform(platform)],
    viewMode: DEFAULT_VIEW_MODE
  }
}

/** 解析并规范化本地存储的设置对象 */
export function parseBrowserSettings(raw: unknown, platform: HostPlatform): BrowserHistorySettings {
  if (!isRecord(raw)) {
    return defaultBrowserSettings(platform)
  }
  return {
    enabledBrowsers: normalizeEnabledBrowsers(raw.enabledBrowsers, platform),
    viewMode: isHistoryViewMode(raw.viewMode) ? raw.viewMode : DEFAULT_VIEW_MODE
  }
}

/** 从 LocalStorage 读取浏览器历史显示配置 */
export async function readBrowserSettings(platform: HostPlatform): Promise<BrowserHistorySettings> {
  const raw = await LocalStorage.getItem<unknown>(BROWSER_SETTINGS_STORAGE_KEY)
  return parseBrowserSettings(raw, platform)
}

/** 规范化并持久化浏览器历史显示配置到 LocalStorage */
export async function saveBrowserSettings(
  settings: BrowserHistorySettings,
  platform: HostPlatform
): Promise<BrowserHistorySettings> {
  const normalized: BrowserHistorySettings = {
    enabledBrowsers: normalizeEnabledBrowsers(settings.enabledBrowsers, platform),
    viewMode: isHistoryViewMode(settings.viewMode) ? settings.viewMode : DEFAULT_VIEW_MODE
  }
  await LocalStorage.setItem(BROWSER_SETTINGS_STORAGE_KEY, normalized)
  return normalized
}
