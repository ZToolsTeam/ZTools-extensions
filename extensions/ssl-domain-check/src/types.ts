export type DnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS' | 'SOA' | 'CAA'

export type DohProviderId = 'alidns' | 'dnspod' | 'cloudflare'

export interface TargetAddress {
  domain: string
  port: number
}

export interface CertificateSummary {
  subjectCN: string
  issuerName: string
  validFrom: string
  validTo: string
  serialNumber: string
  fingerprint256: string
}

export interface SslCertHealthReport extends CertificateSummary {
  domain: string
  port: number
  protocol: string
  cipher?: string
  subjectAltName: string
  authorized: boolean
  authorizationError: string
  hostnameMatches: boolean
  chain: CertificateSummary[]
  chainTruncated: boolean
  validFromIso: string
  validToIso: string
  daysRemaining: number
  isExpired: boolean
  isExpiringSoon: boolean
  isNotYetValid: boolean
  isHealthy: boolean
}

export interface DnsRecordEntry {
  name: string
  type: DnsRecordType
  ttl: number
  data: string
}

export interface DnsQueryError {
  type: DnsRecordType
  message: string
}

export interface DohResolveResult {
  domain: string
  provider: DohProviderId
  records: DnsRecordEntry[]
  errors: DnsQueryError[]
  durationMs: number
}

export interface WatchlistEntry {
  target: string
  domain: string
  port: number
  addedAt: string
  lastCheckedAt?: string
  daysRemaining?: number
  isExpired?: boolean
  isExpiringSoon?: boolean
  isNotYetValid?: boolean
  isHealthy?: boolean
  authorized?: boolean
  hostnameMatches?: boolean
  authorizationError?: string
  protocol?: string
  cipher?: string
  issuerName?: string
  validFromIso?: string
  validToIso?: string
  lastError?: string
}
