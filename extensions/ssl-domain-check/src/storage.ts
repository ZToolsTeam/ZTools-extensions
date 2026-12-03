import { LocalStorage } from '@ztools/declarative-ui'
import type { DohProviderId, SslCertHealthReport, WatchlistEntry } from './types.js'
import { formatTarget } from './domain.js'

export const DOH_PROVIDER_STORAGE_KEY = 'ssl-domain-check:doh-provider'
export const WATCHLIST_STORAGE_KEY = 'ssl-domain-check:watchlist'
export const DEFAULT_DOH_PROVIDER: DohProviderId = 'alidns'

const VALID_PROVIDERS = new Set<DohProviderId>(['alidns', 'dnspod', 'cloudflare'])
const MAX_WATCHLIST_ITEMS = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isDohProviderId(value: unknown): value is DohProviderId {
  return typeof value === 'string' && VALID_PROVIDERS.has(value as DohProviderId)
}

export async function loadDohProvider(): Promise<DohProviderId> {
  try {
    const stored = await LocalStorage.getItem<unknown>(DOH_PROVIDER_STORAGE_KEY)
    return isDohProviderId(stored) ? stored : DEFAULT_DOH_PROVIDER
  } catch (error) {
    console.warn('[ssl-domain-check] failed to load DoH provider preference:', error)
    return DEFAULT_DOH_PROVIDER
  }
}

export async function saveDohProvider(provider: DohProviderId): Promise<void> {
  if (!isDohProviderId(provider)) return
  await LocalStorage.setItem(DOH_PROVIDER_STORAGE_KEY, provider)
}

function sanitizeWatchlistEntry(raw: unknown): WatchlistEntry | null {
  if (!isRecord(raw)) return null
  if (typeof raw.domain !== 'string' || !raw.domain.trim()) return null
  const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : 443
  const domain = raw.domain.trim().toLowerCase()
  const target = formatTarget(domain, port)
  const entry: WatchlistEntry = {
    target,
    domain,
    port,
    addedAt: typeof raw.addedAt === 'string' && raw.addedAt ? raw.addedAt : new Date().toISOString()
  }
  if (typeof raw.lastCheckedAt === 'string') entry.lastCheckedAt = raw.lastCheckedAt
  if (typeof raw.daysRemaining === 'number' && Number.isFinite(raw.daysRemaining)) entry.daysRemaining = raw.daysRemaining
  if (typeof raw.isExpired === 'boolean') entry.isExpired = raw.isExpired
  if (typeof raw.isExpiringSoon === 'boolean') entry.isExpiringSoon = raw.isExpiringSoon
  if (typeof raw.isNotYetValid === 'boolean') entry.isNotYetValid = raw.isNotYetValid
  if (typeof raw.isHealthy === 'boolean') entry.isHealthy = raw.isHealthy
  if (typeof raw.authorized === 'boolean') entry.authorized = raw.authorized
  if (typeof raw.hostnameMatches === 'boolean') entry.hostnameMatches = raw.hostnameMatches
  if (typeof raw.authorizationError === 'string') entry.authorizationError = raw.authorizationError
  if (typeof raw.protocol === 'string') entry.protocol = raw.protocol
  if (typeof raw.cipher === 'string') entry.cipher = raw.cipher
  if (typeof raw.issuerName === 'string') entry.issuerName = raw.issuerName
  if (typeof raw.validFromIso === 'string') entry.validFromIso = raw.validFromIso
  if (typeof raw.validToIso === 'string') entry.validToIso = raw.validToIso
  if (typeof raw.lastError === 'string') entry.lastError = raw.lastError
  return entry
}

/** 按紧迫度排序：已过期/异常优先 -> 剩余天数升序 -> 未检测在后 */
export function sortWatchlist(entries: WatchlistEntry[]): WatchlistEntry[] {
  const rank = (item: WatchlistEntry): number => {
    if (item.isExpired) return 0
    if (item.lastError || item.isHealthy === false) return 1
    if (typeof item.daysRemaining === 'number') {
      if (item.daysRemaining <= 30) return 2
      return 3
    }
    return 4
  }
  return [...entries].sort((a, b) => {
    const diff = rank(a) - rank(b)
    if (diff !== 0) return diff
    if (typeof a.daysRemaining === 'number' && typeof b.daysRemaining === 'number') {
      if (a.daysRemaining !== b.daysRemaining) return a.daysRemaining - b.daysRemaining
    }
    return a.target.localeCompare(b.target)
  })
}

export async function loadWatchlist(): Promise<WatchlistEntry[]> {
  try {
    const stored = await LocalStorage.getItem<unknown>(WATCHLIST_STORAGE_KEY)
    if (!Array.isArray(stored)) return []
    const seen = new Set<string>()
    const list: WatchlistEntry[] = []
    for (const item of stored) {
      const entry = sanitizeWatchlistEntry(item)
      if (!entry || seen.has(entry.target)) continue
      seen.add(entry.target)
      list.push(entry)
      if (list.length >= MAX_WATCHLIST_ITEMS) break
    }
    return sortWatchlist(list)
  } catch (error) {
    console.warn('[ssl-domain-check] failed to load watchlist:', error)
    return []
  }
}

export async function saveWatchlist(entries: WatchlistEntry[]): Promise<WatchlistEntry[]> {
  const sorted = sortWatchlist(entries).slice(0, MAX_WATCHLIST_ITEMS)
  await LocalStorage.setItem(WATCHLIST_STORAGE_KEY, sorted)
  return sorted
}

export function buildWatchlistEntryFromCert(
  cert: SslCertHealthReport,
  existing?: WatchlistEntry,
  nowIso = new Date().toISOString()
): WatchlistEntry {
  const target = formatTarget(cert.domain, cert.port)
  return {
    target,
    domain: cert.domain,
    port: cert.port,
    addedAt: existing?.addedAt ?? nowIso,
    lastCheckedAt: nowIso,
    daysRemaining: cert.daysRemaining,
    isExpired: cert.isExpired,
    isExpiringSoon: cert.isExpiringSoon,
    isNotYetValid: cert.isNotYetValid,
    isHealthy: cert.isHealthy,
    authorized: cert.authorized,
    hostnameMatches: cert.hostnameMatches,
    authorizationError: cert.authorizationError,
    protocol: cert.protocol,
    cipher: cert.cipher,
    issuerName: cert.issuerName,
    validFromIso: cert.validFromIso,
    validToIso: cert.validToIso,
    lastError: undefined
  }
}

export function buildWatchlistEntryFromError(
  domain: string,
  port: number,
  errorMessage: string,
  existing?: WatchlistEntry,
  nowIso = new Date().toISOString()
): WatchlistEntry {
  const target = formatTarget(domain, port)
  return {
    target,
    domain,
    port,
    addedAt: existing?.addedAt ?? nowIso,
    lastCheckedAt: nowIso,
    lastError: errorMessage
  }
}
