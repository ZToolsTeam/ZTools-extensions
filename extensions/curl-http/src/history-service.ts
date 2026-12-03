import { LocalStorage } from '@ztools/declarative-ui'
import type { CurlHistoryEntry, HttpResponseSnapshot, ParsedCurlRequest } from './types.js'
import { t } from './i18n.js'

export const HISTORY_STORAGE_KEY = 'curl-http:history:v1'
export const MAX_HISTORY_ITEMS = 30
export const DEFAULT_TIMEOUT_MS = 10000

let historyIdSequence = 0

function createHistoryId(now: number): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (typeof cryptoObj?.randomUUID === 'function') {
    return `hist_${cryptoObj.randomUUID()}`
  }
  historyIdSequence += 1
  return `hist_${now}_${historyIdSequence}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeHeaders(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (typeof key === 'string' && key.trim() && typeof val === 'string') {
      out[key] = val
    }
  }
  return out
}

function normalizeEntry(raw: unknown): CurlHistoryEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null
  if (typeof raw.method !== 'string' || !raw.method.trim()) return null
  if (typeof raw.url !== 'string' || !raw.url.trim()) return null
  if (typeof raw.rawCommand !== 'string' || !raw.rawCommand.trim()) return null
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
    ? raw.updatedAt
    : Date.now()
  const timeoutMs = typeof raw.timeoutMs === 'number' && Number.isSafeInteger(raw.timeoutMs) && raw.timeoutMs >= 1 && raw.timeoutMs <= 300000
    ? raw.timeoutMs
    : DEFAULT_TIMEOUT_MS
  return {
    id: raw.id,
    method: raw.method.toUpperCase(),
    url: raw.url,
    headers: sanitizeHeaders(raw.headers),
    ...(typeof raw.body === 'string' ? { body: raw.body } : {}),
    rawCommand: raw.rawCommand,
    timeoutMs,
    ...(typeof raw.lastStatus === 'number' && Number.isInteger(raw.lastStatus) ? { lastStatus: raw.lastStatus } : {}),
    ...(typeof raw.lastStatusText === 'string' ? { lastStatusText: raw.lastStatusText } : {}),
    ...(typeof raw.lastElapsedMs === 'number' && Number.isFinite(raw.lastElapsedMs) ? { lastElapsedMs: raw.lastElapsedMs } : {}),
    ...(typeof raw.lastSizeBytes === 'number' && Number.isFinite(raw.lastSizeBytes) ? { lastSizeBytes: raw.lastSizeBytes } : {}),
    updatedAt,
  }
}

export function historyFingerprint(entry: Pick<CurlHistoryEntry, 'method' | 'url' | 'headers' | 'body'>): string {
  const sortedHeaders = Object.keys(entry.headers)
    .sort((a, b) => a.localeCompare(b))
    .map((k) => `${k}:${entry.headers[k]}`)
    .join('\n')
  return `${entry.method.toUpperCase()}\u0000${entry.url}\u0000${sortedHeaders}\u0000${entry.body ?? ''}`
}

export async function loadHistory(): Promise<CurlHistoryEntry[]> {
  try {
    const stored = await LocalStorage.getItem<unknown>(HISTORY_STORAGE_KEY)
    if (!Array.isArray(stored)) return []
    const items: CurlHistoryEntry[] = []
    for (const raw of stored) {
      const normalized = normalizeEntry(raw)
      if (normalized) items.push(normalized)
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt)
    return items.slice(0, MAX_HISTORY_ITEMS)
  } catch (err) {
    console.warn('[curl-http] Failed to load history from LocalStorage:', err)
    return []
  }
}

export async function saveHistoryEntries(entries: CurlHistoryEntry[]): Promise<void> {
  const trimmed = entries.slice(0, MAX_HISTORY_ITEMS)
  await LocalStorage.setItem(HISTORY_STORAGE_KEY, trimmed)
}

export function upsertHistoryEntry(
  current: CurlHistoryEntry[],
  parsed: ParsedCurlRequest,
  options?: {
    timeoutMs?: number
    response?: HttpResponseSnapshot | null
    now?: number
  },
): CurlHistoryEntry[] {
  const now = options?.now ?? Date.now()
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fp = historyFingerprint(parsed)
  const existing = current.find((item) => historyFingerprint(item) === fp)
  const nextEntry: CurlHistoryEntry = {
    id: existing?.id ?? createHistoryId(now),
    method: parsed.method.toUpperCase(),
    url: parsed.url,
    headers: { ...parsed.headers },
    ...(parsed.body !== undefined ? { body: parsed.body } : {}),
    rawCommand: parsed.rawCommand,
    timeoutMs,
    ...(options?.response
      ? {
          lastStatus: options.response.status,
          lastStatusText: options.response.statusText,
          lastElapsedMs: options.response.elapsedMs,
          lastSizeBytes: options.response.sizeBytes,
        }
      : existing?.lastStatus !== undefined
        ? {
            lastStatus: existing.lastStatus,
            lastStatusText: existing.lastStatusText,
            lastElapsedMs: existing.lastElapsedMs,
            lastSizeBytes: existing.lastSizeBytes,
          }
        : {}),
    updatedAt: now,
  }
  const rest = current.filter((item) => historyFingerprint(item) !== fp)
  return [nextEntry, ...rest].slice(0, MAX_HISTORY_ITEMS)
}

export function removeHistoryEntry(current: CurlHistoryEntry[], id: string): CurlHistoryEntry[] {
  return current.filter((item) => item.id !== id)
}

export function filterHistoryEntries(entries: CurlHistoryEntry[], keyword: string): CurlHistoryEntry[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return entries
  return entries.filter((entry) => {
    if (entry.method.toLowerCase().includes(q)) return true
    if (entry.url.toLowerCase().includes(q)) return true
    if (entry.body && entry.body.toLowerCase().includes(q)) return true
    for (const [k, v] of Object.entries(entry.headers)) {
      if (k.toLowerCase().includes(q) || v.toLowerCase().includes(q)) return true
    }
    return false
  })
}

export function formatShortUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    const pathAndQuery = `${parsed.pathname}${parsed.search}`
    if (!pathAndQuery || pathAndQuery === '/') return parsed.host
    return pathAndQuery.length > 36 ? `${pathAndQuery.slice(0, 35)}…` : pathAndQuery
  } catch {
    return rawUrl.length > 36 ? `${rawUrl.slice(0, 35)}…` : rawUrl
  }
}

export function formatUrlHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host
  } catch {
    return rawUrl
  }
}

export function formatRelativeTime(updatedAt: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - updatedAt) / 1000))
  if (diffSec < 60) return t('time.justNow')
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return t('time.minutesAgo', { count: diffMin })
  const diffHour = Math.floor(diffMin / 60)
  if (diffHour < 24) return t('time.hoursAgo', { count: diffHour })
  const diffDay = Math.floor(diffHour / 24)
  return t('time.daysAgo', { count: diffDay })
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
