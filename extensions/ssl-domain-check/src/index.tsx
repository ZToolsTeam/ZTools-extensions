import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  Color,
  showToast,
  ToastStyle,
  useState,
  useRef,
  useEffect,
  useLocale
} from '@ztools/declarative-ui'
import type {
  DnsQueryError,
  DnsRecordEntry,
  DohProviderId,
  SslCertHealthReport,
  WatchlistEntry
} from './types.js'
import {
  ALL_DNS_RECORD_TYPES,
  DOH_PROVIDER_LIST,
  formatTarget,
  getDohProviderLabel,
  inspectDomainSslCert,
  markdownLiteral,
  parseTargetInput,
  resolveDomainDohDetailed
} from './ssl-dns-service.js'
import {
  DEFAULT_DOH_PROVIDER,
  buildWatchlistEntryFromCert,
  buildWatchlistEntryFromError,
  isDohProviderId,
  loadDohProvider,
  loadWatchlist,
  saveDohProvider,
  saveWatchlist
} from './storage.js'
import {
  certificateMarkdown,
  formatFullDiagnosticReport,
  resolveCertificateStatusLabel,
  watchlistEntryMarkdown
} from './report.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './ssl-dns-service.js'
export * from './storage.js'
export { certificateMarkdown, formatFullDiagnosticReport, watchlistEntryMarkdown } from './report.js'

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

function formatShortTime(iso?: string): string {
  if (!iso) return ''
  return iso.slice(0, 16).replace('T', ' ')
}

type AccessoryTag = { tag: string | { value: string; color: Color } }

function getWatchlistAccessory(entry: WatchlistEntry): AccessoryTag {
  if (!entry.lastCheckedAt) {
    return { tag: t('watchUnchecked') }
  }
  if (entry.lastError) {
    return { tag: { value: t('watchErrorTag'), color: Color.Red } }
  }
  if (entry.isExpired) {
    return { tag: { value: t('certExpired'), color: Color.Red } }
  }
  if (entry.isNotYetValid) {
    return { tag: { value: t('certNotYetValid'), color: Color.Red } }
  }
  if (entry.hostnameMatches === false) {
    return { tag: { value: t('certHostnameMismatch'), color: Color.Red } }
  }
  if (entry.authorized === false) {
    return { tag: { value: t('certUntrusted'), color: Color.Red } }
  }
  if (typeof entry.daysRemaining === 'number') {
    if (entry.daysRemaining <= 30) {
      return { tag: { value: t('certExpiringSoon', { days: entry.daysRemaining }), color: Color.Red } }
    }
    return { tag: t('certHealthyTag', { days: entry.daysRemaining }) }
  }
  return { tag: t('certVerified') }
}

function getWatchlistIcon(entry: WatchlistEntry): Icon {
  if (!entry.lastCheckedAt) return Icon.Star
  if (entry.lastError || entry.isExpired || entry.isHealthy === false) return Icon.ExclamationMark
  if (typeof entry.daysRemaining === 'number' && entry.daysRemaining <= 30) return Icon.Clock
  return Icon.Shield
}

function getCertAccessory(cert: SslCertHealthReport): AccessoryTag {
  if (!cert.isHealthy) {
    return { tag: { value: resolveCertificateStatusLabel(cert), color: Color.Red } }
  }
  if (cert.isExpiringSoon) {
    return { tag: { value: t('certExpiringSoon', { days: cert.daysRemaining }), color: Color.Red } }
  }
  return { tag: t('certHealthyTag', { days: cert.daysRemaining }) }
}

interface StatusState {
  type: 'empty' | 'cancelled' | 'querying' | 'refreshing' | 'done'
  target?: string
  failures?: number
  dnsCount?: number
  durationMs?: number
  provider?: DohProviderId
  watchCount?: number
}

function formatStatusText(statusKey: StatusState, dohProvider: DohProviderId): string {
  if (statusKey.type === 'empty') return ''
  if (statusKey.type === 'cancelled') return t('statusCancelled')
  if (statusKey.type === 'querying') return t('statusQuerying', { target: statusKey.target ?? '' })
  if (statusKey.type === 'refreshing') return t('statusRefreshingWatchlist', { count: statusKey.watchCount ?? 0 })
  const outcome =
    statusKey.failures === 2
      ? t('statusAllFailed')
      : statusKey.failures
        ? t('statusPartialFailed')
        : t('statusCompleted')
  const durationPart =
    typeof statusKey.durationMs === 'number' ? t('statusDuration', { ms: statusKey.durationMs }) : ''
  const dnsPart =
    statusKey.dnsCount !== undefined
      ? t('statusDnsCount', {
          count: statusKey.dnsCount,
          provider: getDohProviderLabel(statusKey.provider ?? dohProvider, true)
        })
      : ''
  return `${statusKey.target} · ${outcome}${durationPart}${dnsPart}`
}

function resolveWatchCandidate(lastTarget: string, query: string): string {
  if (lastTarget) return lastTarget
  if (!query.trim()) return ''
  try {
    const parsed = parseTargetInput(query)
    return formatTarget(parsed.domain, parsed.port)
  } catch {
    return ''
  }
}

interface DiagnosisSectionProps {
  cert: SslCertHealthReport | null
  certError: string
  records: DnsRecordEntry[]
  dnsError: string
  dnsPartialErrors: DnsQueryError[]
  dohProvider: DohProviderId
  lastTarget: string
  query: string
  lastDurationMs?: number
  fullReportText: string
  currentTargetForWatch: string
  isCurrentWatched: boolean
  onRun: () => void
  onToggleWatch: (target: string) => void
}

function DiagnosisSection(props: DiagnosisSectionProps) {
  const {
    cert,
    certError,
    records,
    dnsError,
    dnsPartialErrors,
    dohProvider,
    lastTarget,
    query,
    lastDurationMs,
    fullReportText,
    currentTargetForWatch,
    isCurrentWatched,
    onRun,
    onToggleWatch
  } = props
  const providerShortLabel = getDohProviderLabel(dohProvider, true)
  const targetLabel = lastTarget || query.trim()

  return (
    <List.Section
      title={t('sectionCurrentDiagnosis')}
      subtitle={lastDurationMs !== undefined ? `${lastDurationMs}ms · ${providerShortLabel}` : providerShortLabel}
    >
      {certError && (
        <List.Item
          id="tls-error"
          title={t('tlsErrorTitle')}
          subtitle={certError}
          icon={Icon.ExclamationMark}
          accessories={[{ tag: { value: t('watchErrorTag'), color: Color.Red } }]}
          detail={
            <List.Item.Detail
              markdown={t('tlsErrorDetailMarkdown', {
                target: targetLabel,
                error: markdownLiteral(certError)
              })}
            />
          }
          actions={
            <ActionPanel>
              <Action title={t('retryAction')} icon={Icon.ArrowClockwise} onAction={onRun} />
              <Action.CopyToClipboard title={t('copyErrorAction')} content={certError} />
              {fullReportText && <Action.CopyToClipboard title={t('copyFullReportAction')} content={fullReportText} />}
              {currentTargetForWatch && (
                <Action
                  title={isCurrentWatched ? t('removeWatchAction') : t('addWatchAction')}
                  icon={isCurrentWatched ? Icon.StarDisabled : Icon.Star}
                  shortcut={{ modifiers: ['cmd'], key: 's' }}
                  onAction={() => onToggleWatch(currentTargetForWatch)}
                />
              )}
            </ActionPanel>
          }
        />
      )}

      {cert && (
        <List.Item
          id="ssl-certificate"
          title={formatTarget(cert.domain, cert.port)}
          subtitle={`${cert.protocol}${cert.cipher ? ` (${cert.cipher})` : ''} · ${
            cert.isExpired
              ? t('certExpiredSub', { days: Math.abs(cert.daysRemaining) })
              : t('certDaysRemainingSub', { days: cert.daysRemaining })
          }`}
          icon={cert.isHealthy ? (cert.isExpiringSoon ? Icon.Clock : Icon.Shield) : Icon.ExclamationMark}
          accessories={[getCertAccessory(cert)]}
          detail={<List.Item.Detail markdown={certificateMarkdown(cert, records, dnsPartialErrors, dohProvider)} />}
          actions={
            <ActionPanel>
              <Action.CopyToClipboard title={t('copyFullReportAction')} content={fullReportText} />
              <Action.CopyToClipboard
                title={t('copyCertDiagAction')}
                content={t('certDiagClipboard', {
                  target: formatTarget(cert.domain, cert.port),
                  status: resolveCertificateStatusLabel(cert),
                  matches: String(cert.hostnameMatches),
                  authorized: String(cert.authorized),
                  authError: cert.authorizationError,
                  protocol: cert.cipher ? `${cert.protocol} (${cert.cipher})` : cert.protocol,
                  from: cert.validFromIso,
                  to: cert.validToIso,
                  fp: cert.fingerprint256
                })}
              />
              <Action
                title={isCurrentWatched ? t('removeWatchAction') : t('addWatchAction')}
                icon={isCurrentWatched ? Icon.StarDisabled : Icon.Star}
                shortcut={{ modifiers: ['cmd'], key: 's' }}
                onAction={() => onToggleWatch(formatTarget(cert.domain, cert.port))}
              />
              <Action
                title={t('retryAction')}
                icon={Icon.ArrowClockwise}
                shortcut={{ modifiers: ['cmd'], key: 'r' }}
                onAction={onRun}
              />
            </ActionPanel>
          }
        />
      )}

      {dnsError && (
        <List.Item
          id="dns-error"
          title={t('dnsErrorTitle', { provider: providerShortLabel })}
          subtitle={dnsError}
          icon={Icon.ExclamationMark}
          accessories={[{ tag: { value: t('watchErrorTag'), color: Color.Red } }]}
          detail={
            <List.Item.Detail
              markdown={t('dnsErrorDetailMarkdown', {
                domain: targetLabel,
                provider: getDohProviderLabel(dohProvider),
                error: markdownLiteral(dnsError)
              })}
            />
          }
          actions={
            <ActionPanel>
              <Action title={t('retryAction')} icon={Icon.ArrowClockwise} onAction={onRun} />
              <Action.CopyToClipboard title={t('copyErrorAction')} content={dnsError} />
              {fullReportText && <Action.CopyToClipboard title={t('copyFullReportAction')} content={fullReportText} />}
            </ActionPanel>
          }
        />
      )}

      {dnsPartialErrors.length > 0 && (
        <List.Item
          id="dns-partial-error"
          title={t('dnsPartialErrorTitle', { count: dnsPartialErrors.length })}
          subtitle={t('dnsPartialErrorSub', { types: dnsPartialErrors.map(e => e.type).join(', ') })}
          icon={Icon.ExclamationMark}
          accessories={[{ tag: { value: providerShortLabel, color: Color.Red } }]}
          detail={
            <List.Item.Detail
              markdown={t('dnsPartialErrorDetailMarkdown', {
                domain: targetLabel,
                provider: getDohProviderLabel(dohProvider),
                details: markdownLiteral(dnsPartialErrors.map(e => `[${e.type}] ${e.message}`).join('\n'))
              })}
            />
          }
          actions={
            <ActionPanel>
              <Action title={t('retryAction')} icon={Icon.ArrowClockwise} onAction={onRun} />
              <Action.CopyToClipboard
                title={t('copyErrorAction')}
                content={dnsPartialErrors.map(e => `[${e.type}] ${e.message}`).join('\n')}
              />
            </ActionPanel>
          }
        />
      )}
    </List.Section>
  )
}

function WatchlistSection(props: {
  watchlist: WatchlistEntry[]
  onDiagnose: (entry: WatchlistEntry) => void
  onRefreshAll: () => void
  onRemove: (target: string) => void
}) {
  const { watchlist, onDiagnose, onRefreshAll, onRemove } = props
  return (
    <List.Section title={t('sectionWatchlist', { count: watchlist.length })}>
      {watchlist.map(entry => {
        const subtitle = !entry.lastCheckedAt
          ? t('watchUncheckedSub')
          : entry.lastError
            ? t('watchErrorSub', { error: entry.lastError })
            : t('watchLastCheckedSub', {
                issuer: entry.issuerName || entry.protocol || t('notProvided'),
                time: formatShortTime(entry.lastCheckedAt)
              })
        return (
          <List.Item
            key={entry.target}
            id={`watch-${entry.target}`}
            title={entry.target}
            subtitle={subtitle}
            icon={getWatchlistIcon(entry)}
            accessories={[getWatchlistAccessory(entry)]}
            detail={<List.Item.Detail markdown={watchlistEntryMarkdown(entry)} />}
            actions={
              <ActionPanel>
                <Action title={t('watchDiagnoseAction')} icon={Icon.Globe} onAction={() => onDiagnose(entry)} />
                <Action
                  title={t('refreshWatchlistAction')}
                  icon={Icon.ArrowClockwise}
                  shortcut={{ modifiers: ['cmd'], key: 'r' }}
                  onAction={onRefreshAll}
                />
                <Action
                  title={t('removeWatchAction')}
                  icon={Icon.Trash}
                  style={Action.Style.Destructive}
                  onAction={() => onRemove(entry.target)}
                />
                <Action.CopyToClipboard title={t('copyTargetAction')} content={entry.target} />
              </ActionPanel>
            }
          />
        )
      })}
    </List.Section>
  )
}

export function SslDomainCheckCommand() {
  useLocale()
  const [query, setQuery] = useState('')
  const [dohProvider, setDohProvider] = useState<DohProviderId>(DEFAULT_DOH_PROVIDER)
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>([])
  const [cert, setCert] = useState<SslCertHealthReport | null>(null)
  const [records, setRecords] = useState<DnsRecordEntry[]>([])
  const [certError, setCertError] = useState('')
  const [dnsError, setDnsError] = useState('')
  const [dnsPartialErrors, setDnsPartialErrors] = useState<DnsQueryError[]>([])
  const [lastTarget, setLastTarget] = useState('')
  const [lastDurationMs, setLastDurationMs] = useState<number | undefined>(undefined)
  const [statusKey, setStatusKey] = useState<StatusState>({ type: 'empty' })
  const [loading, setLoading] = useState(false)

  const operation = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const alive = useRef(true)
  const watchlistRef = useRef<WatchlistEntry[]>([])
  watchlistRef.current = watchlist

  const clearDiagnosis = () => {
    setCert(null)
    setRecords([])
    setCertError('')
    setDnsError('')
    setDnsPartialErrors([])
    setLastTarget('')
    setLastDurationMs(undefined)
  }

  const cancel = () => {
    generation.current++
    operation.current?.abort()
    operation.current = null
    setLoading(false)
    clearDiagnosis()
    setStatusKey({ type: 'cancelled' })
  }

  const changeQuery = (value: string) => {
    cancel()
    setQuery(value)
    setStatusKey({ type: 'empty' })
  }

  useEffect(() => {
    alive.current = true
    void (async () => {
      const [savedProvider, savedWatchlist] = await Promise.all([loadDohProvider(), loadWatchlist()])
      if (!alive.current) return
      setDohProvider(savedProvider)
      setWatchlist(savedWatchlist)
    })()
    return () => {
      alive.current = false
      generation.current++
      operation.current?.abort()
    }
  }, [])

  const handleProviderChange = async (value: string) => {
    if (!isDohProviderId(value) || value === dohProvider) return
    setDohProvider(value)
    try {
      await saveDohProvider(value)
      await showToast({
        style: ToastStyle.Success,
        title: t('dohProviderSwitched', { provider: getDohProviderLabel(value, true) })
      })
    } catch (error) {
      await showToast({ style: ToastStyle.Failure, title: t('errStorageFailed'), message: reason(error) })
    }
  }

  const syncWatchlistAfterProbe = async (
    targetDomain: string,
    targetPort: number,
    certResult: SslCertHealthReport | null,
    tlsFailure: string
  ) => {
    const target = formatTarget(targetDomain, targetPort)
    const current = watchlistRef.current
    const idx = current.findIndex(item => item.target === target)
    if (idx === -1) return
    const nextList = [...current]
    nextList[idx] = certResult
      ? buildWatchlistEntryFromCert(certResult, current[idx])
      : buildWatchlistEntryFromError(targetDomain, targetPort, tlsFailure || t('errTlsUnconfirmed'), current[idx])
    try {
      const saved = await saveWatchlist(nextList)
      if (alive.current) setWatchlist(saved)
    } catch (error) {
      console.warn('[ssl-domain-check] failed to sync watchlist entry:', error)
    }
  }

  const runTarget = async (rawInput: string) => {
    if (operation.current) return
    let parsed: { domain: string; port: number }
    try {
      parsed = parseTargetInput(rawInput)
    } catch (error) {
      await showToast({ style: ToastStyle.Failure, title: t('errInvalidDomain'), message: reason(error) })
      return
    }
    const target = formatTarget(parsed.domain, parsed.port)
    const controller = new AbortController()
    const id = ++generation.current
    operation.current = controller
    clearDiagnosis()
    setLastTarget(target)
    setLoading(true)
    setStatusKey({ type: 'querying', target })
    const startedAt = Date.now()
    try {
      const [tls, dns] = await Promise.allSettled([
        inspectDomainSslCert(target, { signal: controller.signal, port: parsed.port }),
        resolveDomainDohDetailed(parsed.domain, ALL_DNS_RECORD_TYPES, {
          signal: controller.signal,
          provider: dohProvider
        })
      ])
      if (!alive.current || id !== generation.current || controller.signal.aborted) return
      const durationMs = Math.max(0, Date.now() - startedAt)
      setLastDurationMs(durationMs)

      const nextCert = tls.status === 'fulfilled' ? tls.value : null
      const nextCertError = tls.status === 'rejected' ? reason(tls.reason) : ''
      if (nextCert) setCert(nextCert)
      else setCertError(nextCertError)

      if (dns.status === 'fulfilled') {
        setRecords(dns.value.records)
        setDnsPartialErrors(dns.value.errors)
      } else {
        setDnsError(reason(dns.reason))
      }

      const failures = Number(tls.status === 'rejected') + Number(dns.status === 'rejected')
      setStatusKey({
        type: 'done',
        target,
        failures,
        dnsCount: dns.status === 'fulfilled' ? dns.value.records.length : undefined,
        durationMs,
        provider: dohProvider
      })
      await syncWatchlistAfterProbe(parsed.domain, parsed.port, nextCert, nextCertError)
    } finally {
      if (alive.current && id === generation.current) {
        operation.current = null
        setLoading(false)
      }
    }
  }

  const run = () => {
    if (!query.trim()) {
      void showToast({
        style: ToastStyle.Success,
        title: t('emptyQueryGuideTitle'),
        message: t('emptyQueryGuideMsg')
      })
      return
    }
    void runTarget(query)
  }

  const toggleWatch = async (rawTarget?: string) => {
    let parsed: { domain: string; port: number }
    try {
      parsed = parseTargetInput(rawTarget ?? (lastTarget || query))
    } catch (error) {
      await showToast({ style: ToastStyle.Failure, title: t('errInvalidDomain'), message: reason(error) })
      return
    }
    const target = formatTarget(parsed.domain, parsed.port)
    const current = watchlistRef.current
    const exists = current.some(item => item.target === target)
    try {
      const next = exists
        ? current.filter(item => item.target !== target)
        : [
            ...current,
            cert && formatTarget(cert.domain, cert.port) === target
              ? buildWatchlistEntryFromCert(cert)
              : { target, domain: parsed.domain, port: parsed.port, addedAt: new Date().toISOString() }
          ]
      const saved = await saveWatchlist(next)
      if (alive.current) setWatchlist(saved)
      await showToast({
        style: ToastStyle.Success,
        title: exists ? t('watchRemovedToast', { target }) : t('watchAddedToast', { target })
      })
    } catch (error) {
      await showToast({ style: ToastStyle.Failure, title: t('errStorageFailed'), message: reason(error) })
    }
  }

  const refreshWatchlist = async () => {
    const current = watchlistRef.current
    if (operation.current || current.length === 0) return
    const controller = new AbortController()
    const id = ++generation.current
    operation.current = controller
    setLoading(true)
    setStatusKey({ type: 'refreshing', watchCount: current.length })
    try {
      const settled = await Promise.allSettled(
        current.map(entry => inspectDomainSslCert(entry.target, { signal: controller.signal, port: entry.port }))
      )
      if (!alive.current || id !== generation.current || controller.signal.aborted) return
      let okCount = 0
      let failCount = 0
      const updated = current.map((entry, idx) => {
        const result = settled[idx]
        if (result.status === 'fulfilled') {
          if (result.value.isHealthy && !result.value.isExpiringSoon) okCount++
          else failCount++
          return buildWatchlistEntryFromCert(result.value, entry)
        }
        failCount++
        return buildWatchlistEntryFromError(entry.domain, entry.port, reason(result.reason), entry)
      })
      const saved = await saveWatchlist(updated)
      if (!alive.current) return
      setWatchlist(saved)
      setStatusKey({ type: 'empty' })
      await showToast({
        style: failCount > 0 ? ToastStyle.Failure : ToastStyle.Success,
        title: t('watchRefreshedToast', { ok: okCount, fail: failCount })
      })
    } catch (error) {
      if (alive.current && !controller.signal.aborted) {
        await showToast({ style: ToastStyle.Failure, title: t('errStorageFailed'), message: reason(error) })
      }
    } finally {
      if (alive.current && id === generation.current) {
        operation.current = null
        setLoading(false)
      }
    }
  }

  const diagnoseFromWatchlist = (entry: WatchlistEntry) => {
    if (operation.current) {
      generation.current++
      operation.current.abort()
      operation.current = null
    }
    setQuery(entry.target)
    void runTarget(entry.target)
  }

  const status = formatStatusText(statusKey, dohProvider)
  const providerShortLabel = getDohProviderLabel(dohProvider, true)
  const hasDiagnosis = Boolean(cert || records.length || certError || dnsError || dnsPartialErrors.length)
  const currentTargetForWatch = resolveWatchCandidate(lastTarget, query)
  const isCurrentWatched = Boolean(currentTargetForWatch && watchlist.some(w => w.target === currentTargetForWatch))
  const fullReportText = hasDiagnosis
    ? formatFullDiagnosticReport({
        target: lastTarget || query.trim(),
        provider: dohProvider,
        durationMs: lastDurationMs,
        cert,
        certError,
        records,
        dnsError,
        dnsPartialErrors
      })
    : ''

  const filterBarActions = loading
    ? [{ id: 'cancel', title: t('cancelAction'), onAction: cancel }]
    : [
        ...(currentTargetForWatch
          ? [
              {
                id: 'toggle-watch',
                title: isCurrentWatched ? t('removeWatchAction') : t('addWatchAction'),
                onAction: () => {
                  void toggleWatch(currentTargetForWatch)
                }
              }
            ]
          : []),
        ...(watchlist.length > 0
          ? [
              {
                id: 'refresh-watchlist',
                title: t('refreshWatchlistAction'),
                onAction: () => {
                  void refreshWatchlist()
                }
              }
            ]
          : [])
      ]

  return (
    <List
      isShowingDetail={hasDiagnosis || watchlist.length > 0}
      isLoading={loading}
      searchText={query}
      onSearchTextChange={changeQuery}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('dohProviderTooltip')}
          value={dohProvider}
          onChange={value => {
            void handleProviderChange(value)
          }}
        >
          {DOH_PROVIDER_LIST.map(provider => (
            <List.Dropdown.Item key={provider.id} title={getDohProviderLabel(provider.id)} value={provider.id} />
          ))}
        </List.Dropdown>
      }
      filterBar={{ summaryText: status, actions: filterBarActions }}
    >
      <List.Item
        id="ssl-probe-trigger"
        title={
          loading
            ? t('probeLoadingTitle')
            : query.trim()
              ? t('probeDiagnoseTitle', { query: query.trim() })
              : t('probePromptTitle')
        }
        subtitle={t('probeSubtitle')}
        icon={Icon.Globe}
        actions={
          <ActionPanel>
            <Action title={t('queryAction')} icon={Icon.Globe} onAction={run} />
            {!query.trim() && !loading && (
              <Action
                title={t('tryExampleAction')}
                icon={Icon.ArrowRight}
                onAction={() => {
                  setQuery('example.com')
                  void runTarget('example.com')
                }}
              />
            )}
            {currentTargetForWatch && (
              <Action
                title={isCurrentWatched ? t('removeWatchAction') : t('addWatchAction')}
                icon={isCurrentWatched ? Icon.StarDisabled : Icon.Star}
                shortcut={{ modifiers: ['cmd'], key: 's' }}
                onAction={() => {
                  void toggleWatch(currentTargetForWatch)
                }}
              />
            )}
            {fullReportText && (
              <Action.CopyToClipboard
                title={t('copyFullReportAction')}
                content={fullReportText}
                shortcut={{ modifiers: ['cmd', 'shift'], key: 'c' }}
              />
            )}
            {watchlist.length > 0 && (
              <Action
                title={t('refreshWatchlistAction')}
                icon={Icon.ArrowClockwise}
                shortcut={{ modifiers: ['cmd'], key: 'r' }}
                onAction={() => {
                  void refreshWatchlist()
                }}
              />
            )}
          </ActionPanel>
        }
      />

      {hasDiagnosis && (
        <DiagnosisSection
          cert={cert}
          certError={certError}
          records={records}
          dnsError={dnsError}
          dnsPartialErrors={dnsPartialErrors}
          dohProvider={dohProvider}
          lastTarget={lastTarget}
          query={query}
          lastDurationMs={lastDurationMs}
          fullReportText={fullReportText}
          currentTargetForWatch={currentTargetForWatch}
          isCurrentWatched={isCurrentWatched}
          onRun={run}
          onToggleWatch={target => {
            void toggleWatch(target)
          }}
        />
      )}

      {records.length > 0 && (
        <List.Section title={t('sectionDnsRecords', { count: records.length })} subtitle={providerShortLabel}>
          {records.map((record, index) => (
            <List.Item
              key={`${record.type}-${record.name}-${index}`}
              id={`dns-${record.type}-${index}`}
              title={record.data}
              subtitle={t('dnsTtlSub', { name: record.name, ttl: record.ttl })}
              icon={Icon.Globe}
              accessories={[{ tag: record.type }]}
              detail={
                <List.Item.Detail
                  markdown={t('dnsDetailMarkdown', {
                    type: record.type,
                    name: record.name,
                    ttl: record.ttl,
                    provider: providerShortLabel,
                    value: markdownLiteral(record.data)
                  })}
                />
              }
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard title={t('copyRecordAction')} content={record.data} />
                  {fullReportText && <Action.CopyToClipboard title={t('copyFullReportAction')} content={fullReportText} />}
                  <Action title={t('retryAction')} icon={Icon.ArrowClockwise} onAction={run} />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}

      {watchlist.length > 0 && (
        <WatchlistSection
          watchlist={watchlist}
          onDiagnose={diagnoseFromWatchlist}
          onRefreshAll={() => {
            void refreshWatchlist()
          }}
          onRemove={target => {
            void toggleWatch(target)
          }}
        />
      )}
    </List>
  )
}

export default SslDomainCheckCommand
