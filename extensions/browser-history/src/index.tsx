import React, {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useNavigation,
  useRef,
  useState
} from '@ztools/declarative-ui'
import { resolveErrorMessage } from './error-i18n.js'
import {
  browserFilterOptions,
  detectPlatform,
  formatHistoryMarkdown,
  formatVisitedAt,
  hasSafariPermissionWarning,
  hasUrlCredentials,
  isSafeHttpUrl,
  queryBrowserHistory,
  readPrivacyConsent,
  savePrivacyConsent
} from './history-client.js'
import { t } from './i18n.js'
import type {
  HistoryBrowserFilter,
  HistoryItem,
  HistoryPermissionWarning,
  HistoryTimeRange,
  HostPlatform
} from './types.js'

export * from './types.js'
export * from './history-client.js'

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()<>#!|]/g, (ch) => `\\${ch}`)
}

export interface BrowserHistoryProps {
  readonly initialTimeRange?: HistoryTimeRange
  readonly initialBrowser?: HistoryBrowserFilter
  readonly platform?: HostPlatform
}

export default function BrowserHistoryCommand({
  initialTimeRange = '7d',
  initialBrowser = 'all',
  platform = detectPlatform()
}: BrowserHistoryProps = {}) {
  useLocale()
  const { push } = useNavigation()

  const [consentChecked, setConsentChecked] = useState(false)
  const [consentAccepted, setConsentAccepted] = useState(false)

  const [query, setQuery] = useState('')
  const [browser, setBrowser] = useState<HistoryBrowserFilter>(initialBrowser)
  const [timeRange, setTimeRange] = useState<HistoryTimeRange>(initialTimeRange)

  const [items, setItems] = useState<readonly HistoryItem[]>([])
  const [totalMatched, setTotalMatched] = useState(0)
  const [warnings, setWarnings] = useState<readonly string[]>([])
  const [permissionWarnings, setPermissionWarnings] = useState<readonly HistoryPermissionWarning[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)

  // 启动时读取本地隐私告知确认态
  useEffect(() => {
    mountedRef.current = true
    void (async () => {
      try {
        const accepted = await readPrivacyConsent()
        if (mountedRef.current) {
          setConsentAccepted(accepted)
        }
      } catch {
        if (mountedRef.current) {
          setConsentAccepted(false)
        }
      } finally {
        if (mountedRef.current) {
          setConsentChecked(true)
        }
      }
    })()
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const runQuery = async (nextQuery: string, nextBrowser: HistoryBrowserFilter, nextRange: HistoryTimeRange) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const ticket = ++seqRef.current

    setLoading(true)
    setError('')

    try {
      const result = await queryBrowserHistory(
        {
          query: nextQuery,
          browser: nextBrowser,
          timeRange: nextRange,
          limit: 200
        },
        controller.signal
      )
      if (!mountedRef.current || ticket !== seqRef.current || controller.signal.aborted) return
      setItems(result.items)
      setTotalMatched(result.totalMatched)
      setWarnings(result.warnings)
      setPermissionWarnings(result.permissionWarnings)
    } catch (failure) {
      if (!mountedRef.current || ticket !== seqRef.current || controller.signal.aborted) return
      const msg = resolveErrorMessage(failure, t('readFailedFallback'))
      setError(msg)
      await showToast({ style: Toast.Style.Failure, title: t('readFailedTitle'), message: msg })
    } finally {
      if (mountedRef.current && ticket === seqRef.current) {
        abortRef.current = null
        setLoading(false)
      }
    }
  }

  // 已同意隐私告知后，随检索参数变化触发防抖查询
  useEffect(() => {
    if (!consentChecked || !consentAccepted) return
    const timer = setTimeout(() => {
      void runQuery(query, browser, timeRange)
    }, query ? 120 : 0)
    return () => clearTimeout(timer)
  }, [consentChecked, consentAccepted, query, browser, timeRange])

  const handleAcceptConsent = async () => {
    try {
      await savePrivacyConsent(true)
      if (mountedRef.current) {
        setConsentAccepted(true)
      }
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('readFailedTitle'),
        message: resolveErrorMessage(err, t('readFailedFallback'))
      })
    }
  }

  const handleRevokeConsent = async () => {
    abortRef.current?.abort()
    await savePrivacyConsent(false)
    if (!mountedRef.current) return
    setConsentAccepted(false)
    setItems([])
    setTotalMatched(0)
    setWarnings([])
    setPermissionWarnings([])
    setError('')
    await showToast({ style: Toast.Style.Success, title: t('consentRevokedToast') })
  }

  // 等待读取本地同意状态期间展示加载态
  if (!consentChecked) {
    return (
      <List isLoading={true} navigationTitle={t('navTitle')}>
        <List.EmptyView title={t('emptyLoadingTitle')} icon={Icon.Clock} />
      </List>
    )
  }

  // 首次使用：显式展示只读隐私告知，确认后持久化到 LocalStorage
  if (!consentAccepted) {
    return (
      <Detail
        navigationTitle={t('consentNavTitle')}
        markdown={t('consentMarkdown')}
        metadata={
          <Detail.Metadata>
            <Detail.Metadata.Label title={t('consentMetaScopeLabel')} text={t('consentMetaScopeValue')} />
            <Detail.Metadata.Label title={t('consentMetaUploadLabel')} text={t('consentMetaUploadValue')} />
            <Detail.Metadata.Label title={t('consentMetaBrowsersLabel')} text={t('consentMetaBrowsersValue')} />
          </Detail.Metadata>
        }
        actions={
          <ActionPanel>
            <Action title={t('consentAccept')} icon={Icon.CheckCircle} onAction={handleAcceptConsent} />
          </ActionPanel>
        }
      />
    )
  }

  const safariBlocked = hasSafariPermissionWarning(permissionWarnings)
  const warningLines = [
    ...(error ? [error] : []),
    ...permissionWarnings.map((w) =>
      w.guidance ? `${w.browserLabel} / ${w.profile}: ${w.message} (${w.guidance})` : `${w.browserLabel} / ${w.profile}: ${w.message}`
    ),
    ...warnings.filter((w) => !permissionWarnings.some((pw) => w.includes(pw.message)))
  ]

  const openWarningsDetail = () => {
    const safariBlock = safariBlocked ? `\n\n> ${t('safariWarningPrefix')}${escapeMarkdown(t('safariGuideText'))}` : ''
    push(
      <Detail
        navigationTitle={t('detailsNavTitle')}
        markdown={warningLines.map((line) => `- ${escapeMarkdown(line)}`).join('\n') + safariBlock}
        actions={
          <ActionPanel>
            {safariBlocked && (
              <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
            )}
            <Action
              title={t('refreshAction')}
              icon={Icon.ArrowClockwise}
              onAction={() => void runQuery(query, browser, timeRange)}
            />
          </ActionPanel>
        }
      />
    )
  }

  const summaryPrefix = warningLines.length > 0 ? t('summaryPartial') : ''
  const summaryText = loading
    ? t('summaryLoading')
    : error && items.length === 0
      ? t('summaryFailed')
      : t('summaryResult', { prefix: summaryPrefix, total: totalMatched, visible: items.length })

  const showEmpty = !loading && items.length === 0
  const emptyTitle = error
    ? t('emptyFailedTitle')
    : safariBlocked && (browser === 'safari' || browser === 'all')
      ? t('emptySafariTitle')
      : query.trim()
        ? t('emptyNoMatchTitle')
        : t('emptyNoDataTitle')
  const emptySubtitle = error
    ? error
    : safariBlocked && (browser === 'safari' || browser === 'all')
      ? t('emptySafariSubtitle')
      : query.trim()
        ? t('emptyNoMatchSubtitle')
        : t('emptyNoDataSubtitle')

  return (
    <List
      isShowingDetail={false}
      isLoading={loading}
      navigationTitle={t('navTitle')}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder={t('searchPlaceholder')}
      filterBar={{
        summaryText,
        groups: [
          {
            id: 'browser',
            label: t('browserFilterTooltip'),
            value: browser,
            options: [
              { value: 'all', label: t('allBrowsers') },
              ...browserFilterOptions(platform).map(([value, label]) => ({ value, label }))
            ],
            onChange: (value) => setBrowser(value as HistoryBrowserFilter)
          },
          {
            id: 'timeRange',
            label: t('timeRangeLabel'),
            value: timeRange,
            options: [
              { value: '24h', label: t('range24h') },
              { value: '7d', label: t('range7d') },
              { value: '30d', label: t('range30d') },
              { value: 'all', label: t('rangeAll') }
            ],
            onChange: (value) => setTimeRange(value as HistoryTimeRange)
          }
        ],
        actions: showEmpty
          ? []
          : [
              {
                id: 'refresh',
                title: t('refreshAction'),
                icon: Icon.ArrowClockwise,
                onAction: () => void runQuery(query, browser, timeRange)
              },
              ...(warningLines.length > 0
                ? [
                    {
                      id: 'warnings',
                      title: t('detailsAction'),
                      icon: Icon.Info,
                      onAction: openWarningsDetail
                    }
                  ]
                : [])
            ]
      }}
    >
      {items.map((item) => {
        const allowOpen = isSafeHttpUrl(item.url) && !hasUrlCredentials(item.url)
        return (
          <List.Item
            key={item.id}
            id={item.id}
            title={item.title}
            subtitle={`${item.hostname} · ${item.visitCount} ${t('visitCountSuffix')}`}
            icon={Icon.Globe}
            accessories={[
              { tag: `${item.browserLabel} / ${item.profile}` },
              { text: formatVisitedAt(item.visitedAt) }
            ]}
            actions={
              <ActionPanel>
                {allowOpen ? (
                  <Action.OpenInBrowser title={t('openInBrowser')} url={item.url} />
                ) : (
                  <Action.CopyToClipboard title={t('copyUrlWithCredentials')} content={item.url} />
                )}
                {allowOpen && (
                  <Action.CopyToClipboard
                    title={t('copyUrl')}
                    content={item.url}
                    shortcut={{ modifiers: ['cmd'], key: 'enter' }}
                  />
                )}
                <Action.CopyToClipboard title={t('copyMarkdownLink')} content={formatHistoryMarkdown(item)} />
                <Action.CopyToClipboard title={t('copyTitle')} content={item.title} />
                {safariBlocked && (
                  <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
                )}
                <Action title={t('revokeConsent')} icon={Icon.Shield} onAction={handleRevokeConsent} />
              </ActionPanel>
            }
          />
        )
      })}

      {showEmpty && (
        <List.Item
          id="empty"
          title={emptyTitle}
          subtitle={emptySubtitle}
          icon={error || safariBlocked ? Icon.ExclamationMark : Icon.Clock}
          actions={
            <ActionPanel>
              {safariBlocked && (
                <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
              )}
              <Action
                title={t('refreshAction')}
                icon={Icon.ArrowClockwise}
                onAction={() => void runQuery(query, browser, timeRange)}
              />
              {warningLines.length > 0 && (
                <Action title={t('detailsAction')} icon={Icon.Info} onAction={openWarningsDetail} />
              )}
              <Action title={t('revokeConsent')} icon={Icon.Shield} onAction={handleRevokeConsent} />
            </ActionPanel>
          }
        />
      )}
    </List>
  )
}

export const commands = {
  'history-all': () => <BrowserHistoryCommand initialTimeRange="7d" />,
  'history-today': () => <BrowserHistoryCommand initialTimeRange="24h" />
}
