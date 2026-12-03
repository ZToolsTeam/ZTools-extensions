import type { DnsQueryError, DnsRecordEntry, DohProviderId, SslCertHealthReport, WatchlistEntry } from './types.js'
import { formatTarget, markdownLiteral } from './domain.js'
import { getDohProviderLabel } from './doh-service.js'
import { t } from './i18n.js'

export function resolveCertificateStatusLabel(cert: SslCertHealthReport): string {
  if (cert.isExpired) return t('certExpired')
  if (cert.isNotYetValid) return t('certNotYetValid')
  if (!cert.hostnameMatches) return t('certHostnameMismatch')
  if (!cert.authorized) return t('certUntrusted')
  if (cert.isExpiringSoon) return t('certExpiringSoon', { days: cert.daysRemaining })
  return t('certVerified')
}

export function certificateMarkdown(
  cert: SslCertHealthReport,
  dnsRecords?: readonly DnsRecordEntry[],
  dnsErrors?: readonly DnsQueryError[],
  provider?: DohProviderId
): string {
  const fields: Array<[string, string]> = [
    [t('fieldTarget'), formatTarget(cert.domain, cert.port)],
    [t('fieldTrustVerify'), cert.authorized ? t('trustPassed') : t('trustFailed', { error: cert.authorizationError })],
    [t('fieldDomainMatch'), cert.hostnameMatches ? t('matched') : t('mismatched')],
    [t('fieldTlsProtocol'), cert.cipher ? `${cert.protocol} (${cert.cipher})` : cert.protocol],
    [t('fieldDaysRemaining'), cert.isExpired ? t('certExpiredSub', { days: Math.abs(cert.daysRemaining) }) : t('daysUnit', { days: cert.daysRemaining })],
    [t('fieldValidFrom'), cert.validFromIso],
    [t('fieldValidTo'), cert.validToIso],
    [t('fieldCommonName'), cert.subjectCN || t('notProvided')],
    [t('fieldIssuer'), cert.issuerName || t('notProvided')],
    [t('fieldSan'), cert.subjectAltName || t('notProvided')],
    [t('fieldSerialNumber'), cert.serialNumber],
    [t('fieldSha256'), cert.fingerprint256]
  ]

  const sections: string[] = [
    fields.map(([key, value]) => `${key}：${value}`).join('\n\n'),
    `${t('certChainTitle', { count: cert.chain.length })}\n\n` +
      cert.chain
        .map(
          (entry, index) =>
            `${index + 1}. ${entry.subjectCN || t('unnamed')}\n` +
            `${t('chainIssuer', { issuer: entry.issuerName })}\n` +
            `${t('chainValidity', { from: entry.validFrom, to: entry.validTo })}\n` +
            `${t('chainSha256', { fp: entry.fingerprint256 })}`
        )
        .join('\n\n') +
      (cert.chainTruncated ? `\n\n${t('chainTruncatedNote')}` : '')
  ]

  if (provider && (dnsRecords?.length || dnsErrors?.length)) {
    const providerLabel = getDohProviderLabel(provider, true)
    const dnsLines: string[] = [t('dnsSummaryTitle', { provider: providerLabel })]
    if (dnsRecords && dnsRecords.length > 0) {
      for (const rec of dnsRecords) {
        dnsLines.push(`[${rec.type}] ${rec.name} (TTL ${rec.ttl}s): ${rec.data}`)
      }
    } else {
      dnsLines.push(t('dnsNoRecords'))
    }
    if (dnsErrors && dnsErrors.length > 0) {
      dnsLines.push('')
      dnsLines.push(t('dnsPartialFailuresTitle'))
      for (const err of dnsErrors) {
        dnsLines.push(`[${err.type}] ${err.message}`)
      }
    }
    sections.push(dnsLines.join('\n'))
  }

  return markdownLiteral(sections.join('\n\n'))
}

export function watchlistEntryMarkdown(entry: WatchlistEntry): string {
  const lines: string[] = [
    `${t('watchDetailTitle')}`,
    `${t('fieldTarget')}：${entry.target}`,
    `${t('watchFieldAddedAt')}：${entry.addedAt}`
  ]
  if (!entry.lastCheckedAt) {
    lines.push('', t('watchNotCheckedYet'))
    return markdownLiteral(lines.join('\n'))
  }

  lines.push(`${t('watchFieldLastChecked')}：${entry.lastCheckedAt}`)
  if (entry.lastError) {
    lines.push(`${t('watchFieldStatus')}：${t('watchErrorTag')}`)
    lines.push(`${t('watchFieldLastError')}：${entry.lastError}`)
    return markdownLiteral(lines.join('\n'))
  }

  const statusText = entry.isExpired
    ? t('certExpired')
    : entry.isNotYetValid
      ? t('certNotYetValid')
      : entry.hostnameMatches === false
        ? t('certHostnameMismatch')
        : entry.authorized === false
          ? t('certUntrusted')
          : typeof entry.daysRemaining === 'number' && entry.daysRemaining <= 30
            ? t('certExpiringSoon', { days: entry.daysRemaining })
            : t('certVerified')

  lines.push(`${t('watchFieldStatus')}：${statusText}`)
  if (typeof entry.daysRemaining === 'number') {
    lines.push(
      `${t('fieldDaysRemaining')}：${entry.isExpired ? t('certExpiredSub', { days: Math.abs(entry.daysRemaining) }) : t('daysUnit', { days: entry.daysRemaining })}`
    )
  }
  if (entry.protocol) {
    lines.push(`${t('fieldTlsProtocol')}：${entry.cipher ? `${entry.protocol} (${entry.cipher})` : entry.protocol}`)
  }
  if (entry.issuerName) lines.push(`${t('fieldIssuer')}：${entry.issuerName}`)
  if (entry.validFromIso) lines.push(`${t('fieldValidFrom')}：${entry.validFromIso}`)
  if (entry.validToIso) lines.push(`${t('fieldValidTo')}：${entry.validToIso}`)
  if (entry.authorizationError) lines.push(`${t('fieldTrustVerify')}：${t('trustFailed', { error: entry.authorizationError })}`)

  return markdownLiteral(lines.join('\n'))
}

export function formatFullDiagnosticReport(params: {
  target: string
  provider: DohProviderId
  durationMs?: number
  cert: SslCertHealthReport | null
  certError: string
  records: readonly DnsRecordEntry[]
  dnsError: string
  dnsPartialErrors: readonly DnsQueryError[]
}): string {
  const { target, provider, durationMs, cert, certError, records, dnsError, dnsPartialErrors } = params
  const lines: string[] = [
    t('reportHeader'),
    `${t('fieldTarget')}: ${target}`,
    `DoH: ${getDohProviderLabel(provider)}`
  ]
  if (typeof durationMs === 'number') {
    lines.push(`Duration: ${durationMs}ms`)
  }
  lines.push('', t('reportSectionTls'))
  if (cert) {
    const status = resolveCertificateStatusLabel(cert)
    lines.push(`Status: ${status}`)
    lines.push(`Protocol: ${cert.cipher ? `${cert.protocol} (${cert.cipher})` : cert.protocol}`)
    lines.push(`Trusted: ${String(cert.authorized)}${cert.authorizationError ? ` (${cert.authorizationError})` : ''}`)
    lines.push(`Hostname Match: ${String(cert.hostnameMatches)}`)
    lines.push(`Days Remaining: ${cert.daysRemaining}`)
    lines.push(`Validity: ${cert.validFromIso} ~ ${cert.validToIso}`)
    lines.push(`CN: ${cert.subjectCN || '-'}`)
    lines.push(`Issuer: ${cert.issuerName || '-'}`)
    lines.push(`SAN: ${cert.subjectAltName || '-'}`)
    lines.push(`SHA-256: ${cert.fingerprint256}`)
    lines.push(`Chain (${cert.chain.length}): ${cert.chain.map(c => c.subjectCN || t('unnamed')).join(' -> ')}`)
  } else if (certError) {
    lines.push(`Error: ${certError}`)
  } else {
    lines.push('-')
  }

  lines.push('', t('reportSectionDns'))
  if (records.length > 0) {
    for (const rec of records) {
      lines.push(`[${rec.type}] ${rec.name} TTL=${rec.ttl} ${rec.data}`)
    }
  } else if (dnsError) {
    lines.push(`Error: ${dnsError}`)
  } else {
    lines.push(t('dnsNoRecords'))
  }

  if (dnsPartialErrors.length > 0) {
    lines.push('', t('reportSectionErrors'))
    for (const err of dnsPartialErrors) {
      lines.push(`[DNS ${err.type}] ${err.message}`)
    }
  }

  return lines.join('\n')
}
