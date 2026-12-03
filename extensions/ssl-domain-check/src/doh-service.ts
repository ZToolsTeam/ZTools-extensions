import type { DnsQueryError, DnsRecordEntry, DnsRecordType, DohProviderId, DohResolveResult } from './types.js'
import { normalizeDomainInput } from './domain.js'
import { DEFAULT_DOH_PROVIDER, isDohProviderId } from './storage.js'
import { t } from './i18n.js'

export const ALL_DNS_RECORD_TYPES: readonly DnsRecordType[] = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'CAA']

export interface DohProviderConfig {
  id: DohProviderId
  endpoint: string
  host: string
}

export const DOH_PROVIDERS: Readonly<Record<DohProviderId, DohProviderConfig>> = {
  alidns: {
    id: 'alidns',
    endpoint: 'https://dns.alidns.com/resolve',
    host: 'dns.alidns.com'
  },
  dnspod: {
    id: 'dnspod',
    endpoint: 'https://doh.pub/resolve',
    host: 'doh.pub'
  },
  cloudflare: {
    id: 'cloudflare',
    endpoint: 'https://cloudflare-dns.com/dns-query',
    host: 'cloudflare-dns.com'
  }
}

export const DOH_PROVIDER_LIST: readonly DohProviderConfig[] = [
  DOH_PROVIDERS.alidns,
  DOH_PROVIDERS.dnspod,
  DOH_PROVIDERS.cloudflare
]

export function getDohProviderLabel(provider: DohProviderId, short = false): string {
  if (provider === 'dnspod') return short ? t('providerShortDnspod') : t('providerDnspod')
  if (provider === 'cloudflare') return short ? t('providerShortCloudflare') : t('providerCloudflare')
  return short ? t('providerShortAlidns') : t('providerAlidns')
}

const DNS_TYPE_CODES: Readonly<Record<DnsRecordType, number>> = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  CAA: 257
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error(t('errDnsEmptyBody'))
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      size += next.value.length
      if (size > 256 * 1024) throw new Error(t('errDnsTooLarge'))
      parts.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error(t('errDnsInvalidJson'))
  }
}

async function querySingleType(
  domain: string,
  type: DnsRecordType,
  endpoint: string,
  fetchFn: typeof fetch,
  signal: AbortSignal
): Promise<DnsRecordEntry[]> {
  signal.throwIfAborted()
  const response = await fetchFn(`${endpoint}?name=${encodeURIComponent(domain)}&type=${type}`, {
    headers: { accept: 'application/dns-json' },
    credentials: 'omit',
    redirect: 'error',
    signal
  })
  if (!response.ok) throw new Error(t('errDnsHttpFailed', { status: response.status }))
  const payload = await boundedJson(response)
  if (!isPlainObject(payload) || !Number.isInteger(payload.Status)) throw new Error(t('errDnsMissingStatus'))
  if (payload.Status === 3) throw new Error(t('errDnsNxdomain'))
  if (payload.Status !== 0) throw new Error(t('errDnsServerError', { status: String(payload.Status) }))
  if (payload.TC === true) throw new Error(t('errDnsTruncated'))
  if (payload.Answer === undefined) return []
  if (!Array.isArray(payload.Answer) || payload.Answer.length > 128) throw new Error(t('errDnsTooManyRecords'))

  const expectedCode = DNS_TYPE_CODES[type]
  const records: DnsRecordEntry[] = []
  for (const answer of payload.Answer) {
    if (
      !isPlainObject(answer) ||
      typeof answer.name !== 'string' ||
      answer.name.length > 253 ||
      typeof answer.data !== 'string' ||
      answer.data.length > 8192 ||
      !Number.isInteger(answer.type) ||
      !Number.isInteger(answer.TTL) ||
      Number(answer.TTL) < 0 ||
      Number(answer.TTL) > 4294967295
    ) {
      throw new Error(t('errDnsIncompleteRecord'))
    }
    if (answer.type === expectedCode) {
      records.push({
        name: answer.name.replace(/\.$/, ''),
        type,
        ttl: Number(answer.TTL),
        data: answer.data
      })
    }
  }
  return records
}

export interface DohQueryOptions {
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  provider?: DohProviderId
}

/** 并发执行多类型 DoH 查询，返回完整记录、部分错误列表及耗时。 */
export async function resolveDomainDohDetailed(
  rawDomain: string,
  types: readonly DnsRecordType[] = ALL_DNS_RECORD_TYPES,
  options: DohQueryOptions = {}
): Promise<DohResolveResult> {
  const domain = normalizeDomainInput(rawDomain)
  const timeoutMs = options.timeoutMs ?? 8000
  const provider = options.provider ?? DEFAULT_DOH_PROVIDER
  if (
    !Array.isArray(types) ||
    types.length < 1 ||
    types.length > ALL_DNS_RECORD_TYPES.length ||
    new Set(types).size !== types.length ||
    types.some(type => !Object.hasOwn(DNS_TYPE_CODES, type)) ||
    !isDohProviderId(provider) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 15000
  ) {
    throw new Error(t('errDnsInvalidParams'))
  }
  options.signal?.throwIfAborted()

  const providerConfig = DOH_PROVIDERS[provider]
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timer = setTimeout(abort, timeoutMs)
  options.signal?.addEventListener('abort', abort, { once: true })
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const startMs = Date.now()

  try {
    const settled = await Promise.allSettled(
      types.map(type => querySingleType(domain, type, providerConfig.endpoint, fetchFn, controller.signal))
    )
    if (controller.signal.aborted) {
      throw new Error(options.signal?.aborted ? t('errDnsCancelled') : t('errDnsTimeout'))
    }

    const records: DnsRecordEntry[] = []
    const errors: DnsQueryError[] = []
    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i]
      const type = types[i]
      if (outcome.status === 'fulfilled') {
        records.push(...outcome.value)
      } else {
        const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)
        errors.push({ type, message })
      }
    }

    if (errors.length === types.length) {
      const nxdomainMsg = t('errDnsNxdomain')
      const nx = errors.find(item => item.message === nxdomainMsg)
      throw new Error(nx ? nx.message : errors[0].message)
    }

    return {
      domain,
      provider,
      records,
      errors,
      durationMs: Math.max(0, Date.now() - startMs)
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(options.signal?.aborted ? t('errDnsCancelled') : t('errDnsTimeout'))
    }
    throw error
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
    controller.abort()
  }
}

/** 兼容接口：并发执行 DoH 查询并直接返回记录数组。 */
export async function resolveDomainDoh(
  rawDomain: string,
  types: readonly DnsRecordType[] = ALL_DNS_RECORD_TYPES,
  options: DohQueryOptions = {}
): Promise<DnsRecordEntry[]> {
  const result = await resolveDomainDohDetailed(rawDomain, types, options)
  return result.records
}
