import React, {
  Action,
  ActionPanel,
  Detail,
  Icon,
  List,
  LocalStorage,
  Toast,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useNavigation,
  useRef,
  useState,
  type ListItemAccessory
} from '@ztools/declarative-ui'
import { BrowserConfigView } from './browser-config-view.js'
import {
  defaultBrowserSettings,
  normalizeEnabledBrowsers,
  readBrowserSettings,
  saveBrowserSettings
} from './browser-settings.js'
import {
  describeHistoryWarning,
  detectPlatform,
  formatCompactVisitedAt,
  formatHistoryMarkdown,
  formatVisitedAt,
  fullDiskAccessBrowsers,
  getBrowserLabel,
  hasUrlCredentials,
  isSafeHttpUrl,
  mutateBrowserHistory,
  queryBrowserHistory,
  readPrivacyConsent,
  resolveHistoryErrorMessage,
  savePrivacyConsent
} from './history-client.js'
import { HistoryEditForm } from './history-edit-form.js'
import { t } from './i18n.js'
import type {
  BrowserHistorySettings,
  HistoryBrowser,
  HistoryBrowserFilter,
  HistoryItem,
  HistoryPermissionWarning,
  HistoryTimeRange,
  HostPlatform
} from './types.js'

export * from './types.js'
export * from './history-client.js'
export * from './browser-settings.js'
export { BrowserConfigView } from './browser-config-view.js'
export { HistoryEditForm } from './history-edit-form.js'

const CARD_VISIBLE_ITEMS = 10
const CARD_PER_BROWSER_LIMIT = 30
const CARD_TOTAL_LIMIT = 300
const LIST_TOTAL_LIMIT = 200

/**
 * 声明式 Markdown 渲染器不还原反斜杠转义（`\(` 会原样显示），因此只把会触发格式或链接的字符换成全角/不可解析形式，
 * 括号、尖括号与 “>” 原样保留，避免出现转义符外露。
 */
function plainMarkdown(text: string): string {
  return text
    .replace(
      /[`*_[\]#|!]/g,
      (ch) => ({ '`': 'ˋ', '*': '＊', _: '＿', '[': '［', ']': '］', '#': '＃', '|': '｜', '!': '！' })[ch] ?? ch
    )
    .replace(/^>/gm, '＞')
}

interface RowActionHandlers {
  readonly isCardsMode: boolean
  readonly browser: HistoryBrowserFilter
  readonly warningLinesCount: number
  readonly safariBlocked: boolean
  readonly onSelectBrowser: (next: HistoryBrowserFilter) => void
  readonly onToggleViewMode: () => Promise<void>
  readonly onOpenBrowserConfig: () => void
  readonly onRefresh: () => Promise<void>
  readonly onOpenWarningsDetail: () => void
  readonly onRevokeConsent: () => Promise<void>
  readonly onOpenEditForm: (item: HistoryItem) => void
  readonly onDeleteEntry: (item: HistoryItem) => Promise<void>
  readonly onDeleteByDomain: (item: HistoryItem) => Promise<void>
}

function renderSharedGlobalActions(handlers: RowActionHandlers) {
  return (
    <>
      <Action
        title={handlers.isCardsMode ? t('actionSwitchToListView') : t('actionSwitchToCardView')}
        icon={handlers.isCardsMode ? Icon.List : Icon.AppWindow}
        shortcut={{ modifiers: ['ctrl'], key: 'l' }}
        onAction={() => void handlers.onToggleViewMode()}
      />
      <Action
        title={t('configureBrowsersAction')}
        icon={Icon.Gear}
        shortcut={{ modifiers: ['ctrl'], key: 'e' }}
        onAction={handlers.onOpenBrowserConfig}
      />
      <Action
        title={t('refreshAction')}
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ['ctrl'], key: 'r' }}
        onAction={() => void handlers.onRefresh()}
      />
      {handlers.warningLinesCount > 0 && (
        <Action title={t('detailsAction')} icon={Icon.Info} onAction={handlers.onOpenWarningsDetail} />
      )}
      {handlers.safariBlocked && (
        <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
      )}
      <Action title={t('revokeConsent')} icon={Icon.Shield} onAction={handlers.onRevokeConsent} />
    </>
  )
}

function renderHistoryItem(
  item: HistoryItem,
  handlers: RowActionHandlers,
  compactCardRow: boolean,
  hasMultipleProfiles = false
) {
  const allowOpen = isSafeHttpUrl(item.url) && !hasUrlCredentials(item.url)
  const accessories: ListItemAccessory[] = compactCardRow
    ? [
        ...(hasMultipleProfiles ? [{ tag: item.profile }] : []),
        { text: formatCompactVisitedAt(item.visitedAt) }
      ]
    : [
        { tag: `${item.browserLabel} / ${item.profile}` },
        { text: formatVisitedAt(item.visitedAt) }
      ]

  return (
    <List.Item
      key={item.id}
      id={item.id}
      title={item.title}
      subtitle={compactCardRow ? undefined : `${item.hostname} · ${item.visitCount} ${t('visitCountSuffix')}`}
      icon={compactCardRow ? undefined : Icon.Globe}
      accessories={accessories}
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
              shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
            />
          )}
          <Action
            title={t('actionEditEntry')}
            icon={Icon.Pencil}
            shortcut={{ modifiers: ['ctrl'], key: 'm' }}
            onAction={() => handlers.onOpenEditForm(item)}
          />
          <Action.CopyToClipboard title={t('copyMarkdownLink')} content={formatHistoryMarkdown(item)} />
          <Action.CopyToClipboard title={t('copyTitle')} content={item.title} />
          <ActionPanel.Section>
            <Action
              title={t('actionDeleteEntry')}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={() => void handlers.onDeleteEntry(item)}
            />
            <Action
              title={t('actionDeleteDomain', { hostname: item.hostname })}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={() => void handlers.onDeleteByDomain(item)}
            />
          </ActionPanel.Section>
          <ActionPanel.Section>
            {handlers.browser === 'all' ? (
              <Action
                title={t('actionViewSingleBrowser', { browser: item.browserLabel })}
                icon={Icon.ArrowRight}
                onAction={() => handlers.onSelectBrowser(item.browser)}
              />
            ) : (
              <Action
                title={t('actionBackToAllBrowsers')}
                icon={Icon.ArrowLeft}
                onAction={() => handlers.onSelectBrowser('all')}
              />
            )}
            {renderSharedGlobalActions(handlers)}
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  )
}

function buildCardSections(params: {
  enabledBrowsers: readonly HistoryBrowser[]
  items: readonly HistoryItem[]
  permissionWarnings: readonly HistoryPermissionWarning[]
  query: string
  handlers: RowActionHandlers
}): Array<ReturnType<typeof List.Section>> {
  const { enabledBrowsers, items, permissionWarnings, query, handlers } = params
  if (items.length === 0) return []

  const groupedByBrowser = new Map<HistoryBrowser, HistoryItem[]>()
  for (const item of items) {
    const bucket = groupedByBrowser.get(item.browser)
    if (bucket) bucket.push(item)
    else groupedByBrowser.set(item.browser, [item])
  }

  const sections: Array<ReturnType<typeof List.Section>> = []
  for (const browserId of enabledBrowsers) {
    const browserItems = groupedByBrowser.get(browserId) ?? []
    const browserWarnings = permissionWarnings.filter((w) => w.browser === browserId)
    const keepWarningCard = browserItems.length === 0 && browserWarnings.length > 0 && !query.trim()
    if (browserItems.length === 0 && !keepWarningCard) continue

    const profiles = new Set<string>(browserItems.map((it) => it.profile))
    const hasMultipleProfiles = profiles.size > 1
    const sectionSubtitle =
      browserItems.length > 0
        ? browserWarnings.length > 0
          ? t('cardSectionCountWithWarn', { count: browserItems.length })
          : t('cardSectionCount', { count: browserItems.length })
        : describeHistoryWarning(browserWarnings[0])

    sections.push(
      <List.Section
        key={`card-${browserId}`}
        id={`card-${browserId}`}
        title={getBrowserLabel(browserId)}
        subtitle={sectionSubtitle}
        keepWhenEmpty={keepWarningCard}
        headerActions={[
          {
            id: `view-${browserId}`,
            title: t('sectionActionViewAll'),
            icon: Icon.ArrowRight,
            onAction: () => handlers.onSelectBrowser(browserId)
          },
          {
            id: `refresh-${browserId}`,
            title: t('refreshAction'),
            icon: Icon.ArrowClockwise,
            onAction: () => void handlers.onRefresh()
          }
        ]}
      >
        {browserItems.map((item) => renderHistoryItem(item, handlers, true, hasMultipleProfiles))}
      </List.Section>
    )
  }
  return sections
}

export interface BrowserHistoryProps {
  readonly initialTimeRange?: HistoryTimeRange
  readonly initialBrowser?: HistoryBrowserFilter
  readonly platform?: HostPlatform
}

const LAST_QUERY_KEY = 'bh:last-query:v1'
let bhQueryTimer: ReturnType<typeof setTimeout> | null = null
let bhPendingQuery: string | null = null
const flushLastQuery = () => {
  if (bhQueryTimer) { clearTimeout(bhQueryTimer); bhQueryTimer = null }
  if (bhPendingQuery === null) return
  const next = bhPendingQuery; bhPendingQuery = null
  void (next.trim() ? LocalStorage.setItem(LAST_QUERY_KEY, next) : LocalStorage.removeItem(LAST_QUERY_KEY)).catch(() => {})
}
const persistLastQuery = (value: string, immediate = false) => {
  bhPendingQuery = value.trim() ? value : ''
  if (immediate || !bhPendingQuery) { flushLastQuery(); return }
  if (bhQueryTimer) clearTimeout(bhQueryTimer)
  bhQueryTimer = setTimeout(flushLastQuery, 250)
}

function useBrowserHistoryController(
  platform: HostPlatform,
  initialBrowser: HistoryBrowserFilter,
  initialTimeRange: HistoryTimeRange
) {
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentAccepted, setConsentAccepted] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [settings, setSettings] = useState<BrowserHistorySettings>(() => defaultBrowserSettings(platform))

  const [query, setQuery] = useState('')
  const [browser, setBrowser] = useState<HistoryBrowserFilter>(initialBrowser)
  const [timeRange, setTimeRange] = useState<HistoryTimeRange>(initialTimeRange)

  const [items, setItems] = useState<readonly HistoryItem[]>([])
  const [totalMatched, setTotalMatched] = useState(0)
  const [browsersDetected, setBrowsersDetected] = useState<readonly HistoryBrowser[]>([])
  const [warnings, setWarnings] = useState<readonly string[]>([])
  const [permissionWarnings, setPermissionWarnings] = useState<readonly HistoryPermissionWarning[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const mountedRef = useRef(true)
  const userEditedQueryRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const seqRef = useRef(0)
  const settingsRef = useRef<BrowserHistorySettings>(settings)
  const queryRef = useRef(query)
  const browserRef = useRef<HistoryBrowserFilter>(browser)
  const timeRangeRef = useRef<HistoryTimeRange>(timeRange)

  settingsRef.current = settings
  queryRef.current = query
  browserRef.current = browser
  timeRangeRef.current = timeRange

  useEffect(() => {
    mountedRef.current = true
    void LocalStorage.getItem<unknown>(LAST_QUERY_KEY).then(saved => {
      if (!mountedRef.current || userEditedQueryRef.current || typeof saved !== 'string' || !saved.trim()) return
      if (queryRef.current === '') {
        queryRef.current = saved
        setQuery(saved)
      }
    }).catch(() => {})
    void (async () => {
      const [consentRes, settingsRes] = await Promise.allSettled([
        readPrivacyConsent(),
        readBrowserSettings(platform)
      ])
      if (!mountedRef.current) return

      const accepted = consentRes.status === 'fulfilled' ? consentRes.value : false
      const loadedSettings =
        settingsRes.status === 'fulfilled' ? settingsRes.value : defaultBrowserSettings(platform)

      settingsRef.current = loadedSettings
      setSettings(loadedSettings)
      if (browserRef.current !== 'all' && !loadedSettings.enabledBrowsers.includes(browserRef.current)) {
        browserRef.current = 'all'
        setBrowser('all')
      }
      setConsentAccepted(accepted)
      setConsentChecked(true)
      setSettingsLoaded(true)
    })()

    return () => {
      mountedRef.current = false
      flushLastQuery()
      abortRef.current?.abort()
    }
  }, [platform])

  const runQuery = async (
    nextQuery: string,
    nextBrowser: HistoryBrowserFilter,
    nextRange: HistoryTimeRange,
    nextSettings: BrowserHistorySettings = settingsRef.current
  ) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const ticket = ++seqRef.current

    setLoading(true)
    setError('')

    const effectiveIsCards = nextBrowser === 'all' && nextSettings.viewMode === 'cards'

    try {
      const result = await queryBrowserHistory(
        {
          query: nextQuery,
          browser: nextBrowser,
          ...(nextBrowser === 'all' ? { browsers: nextSettings.enabledBrowsers } : {}),
          timeRange: nextRange,
          limit: effectiveIsCards ? CARD_TOTAL_LIMIT : LIST_TOTAL_LIMIT,
          ...(effectiveIsCards ? { perBrowserLimit: CARD_PER_BROWSER_LIMIT } : {})
        },
        controller.signal
      )
      if (!mountedRef.current || ticket !== seqRef.current || controller.signal.aborted) return
      setItems(result.items)
      setTotalMatched(result.totalMatched)
      setBrowsersDetected(result.browsersDetected)
      setWarnings(result.warnings)
      setPermissionWarnings(result.permissionWarnings)
    } catch (failure) {
      if (!mountedRef.current || ticket !== seqRef.current || controller.signal.aborted) return
      const msg = resolveHistoryErrorMessage(failure, t('readFailedFallback'))
      setError(msg)
      await showToast({ style: Toast.Style.Failure, title: t('readFailedTitle'), message: msg })
    } finally {
      if (mountedRef.current && ticket === seqRef.current) {
        abortRef.current = null
        setLoading(false)
      }
    }
  }

  const refreshCurrent = async () => {
    await runQuery(queryRef.current, browserRef.current, timeRangeRef.current, settingsRef.current)
  }

  const enabledBrowsersKey = settings.enabledBrowsers.join(',')

  useEffect(() => {
    if (!consentChecked || !consentAccepted || !settingsLoaded) return
    const timer = setTimeout(() => {
      void runQuery(query, browser, timeRange, settingsRef.current)
    }, query ? 120 : 0)
    return () => clearTimeout(timer)
  }, [consentChecked, consentAccepted, settingsLoaded, query, browser, timeRange, enabledBrowsersKey, settings.viewMode])

  const persistSettings = async (next: BrowserHistorySettings): Promise<BrowserHistorySettings> => {
    const normalized: BrowserHistorySettings = {
      enabledBrowsers: normalizeEnabledBrowsers(next.enabledBrowsers, platform),
      viewMode: next.viewMode
    }
    settingsRef.current = normalized
    setSettings(normalized)
    try {
      return await saveBrowserSettings(normalized, platform)
    } catch (err) {
      if (mountedRef.current) {
        await showToast(
          Toast.Style.Failure,
          t('toastSettingsSaveFailed'),
          resolveHistoryErrorMessage(err, t('toastSettingsSaveFailed'))
        )
      }
      return normalized
    }
  }

  const handleUpdateEnabledBrowsers = async (nextEnabled: readonly HistoryBrowser[]): Promise<void> => {
    const normalized = normalizeEnabledBrowsers(nextEnabled, platform)
    await persistSettings({
      ...settingsRef.current,
      enabledBrowsers: normalized
    })
    if (browserRef.current !== 'all' && !normalized.includes(browserRef.current)) {
      browserRef.current = 'all'
      setBrowser('all')
    }
  }

  const handleToggleViewMode = async (): Promise<void> => {
    const current = settingsRef.current
    const currentlyCards = browserRef.current === 'all' && current.viewMode === 'cards'
    const nextViewMode = currentlyCards ? 'list' : 'cards'
    await persistSettings({ ...current, viewMode: nextViewMode })
    if (nextViewMode === 'cards' && browserRef.current !== 'all') {
      browserRef.current = 'all'
      setBrowser('all')
    }
    await showToast(
      Toast.Style.Success,
      nextViewMode === 'cards' ? t('toastSwitchedToCardView') : t('toastSwitchedToListView')
    )
  }

  const handleAcceptConsent = async () => {
    try {
      await savePrivacyConsent(true)
      if (mountedRef.current) setConsentAccepted(true)
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('readFailedTitle'),
        message: resolveHistoryErrorMessage(err, t('readFailedFallback'))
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
    setBrowsersDetected([])
    setWarnings([])
    setPermissionWarnings([])
    setError('')
    await showToast({ style: Toast.Style.Success, title: t('consentRevokedToast') })
  }

  const handleDeleteEntry = async (item: HistoryItem): Promise<void> => {
    const confirmed = await confirmAlert({
      title: t('confirmDeleteTitle'),
      message: t('confirmDeleteMessage', { title: item.title, browser: item.browserLabel }),
      primaryAction: { title: t('confirmDeletePrimary'), style: 'destructive' },
      dismissAction: { title: t('confirmCancel') }
    })
    if (!confirmed) return
    try {
      await mutateBrowserHistory({ action: 'delete', id: item.id, expectedUrl: item.url })
      await showToast(
        Toast.Style.Success,
        t('toastDeleteSuccessTitle'),
        t('toastDeleteSuccessMsg', { browser: item.browserLabel })
      )
      await refreshCurrent()
    } catch (err) {
      await showToast(
        Toast.Style.Failure,
        t('toastDeleteFailedTitle'),
        resolveHistoryErrorMessage(err, t('toastDeleteFailedFallback'))
      )
    }
  }

  const handleDeleteByDomain = async (item: HistoryItem): Promise<void> => {
    const confirmed = await confirmAlert({
      title: t('confirmDeleteDomainTitle', { hostname: item.hostname }),
      message: t('confirmDeleteDomainMessage', {
        browser: item.browserLabel,
        profile: item.profile,
        hostname: item.hostname
      }),
      primaryAction: { title: t('confirmDeleteDomainPrimary'), style: 'destructive' },
      dismissAction: { title: t('confirmCancel') }
    })
    if (!confirmed) return
    try {
      const res = await mutateBrowserHistory({
        action: 'deleteByDomain',
        browser: item.browser,
        profile: item.profile,
        hostname: item.hostname
      })
      await showToast(
        Toast.Style.Success,
        t('toastDeleteDomainSuccessTitle'),
        t('toastDeleteDomainSuccessMsg', {
          browser: item.browserLabel,
          hostname: item.hostname,
          count: res.affectedCount
        })
      )
      await refreshCurrent()
    } catch (err) {
      await showToast(
        Toast.Style.Failure,
        t('toastDeleteFailedTitle'),
        resolveHistoryErrorMessage(err, t('toastDeleteFailedFallback'))
      )
    }
  }

  const updateQuery = (value: string, immediate = false) => {
    userEditedQueryRef.current = true
    setQuery(value)
    persistLastQuery(value, immediate)
  }

  return {
    consentChecked,
    consentAccepted,
    settingsLoaded,
    settings,
    settingsRef,
    query,
    setQuery,
    updateQuery,
    browser,
    setBrowser,
    timeRange,
    setTimeRange,
    items,
    totalMatched,
    browsersDetected,
    warnings,
    permissionWarnings,
    loading,
    error,
    refreshCurrent,
    handleUpdateEnabledBrowsers,
    handleToggleViewMode,
    handleAcceptConsent,
    handleRevokeConsent,
    handleDeleteEntry,
    handleDeleteByDomain
  }
}

export default function BrowserHistoryCommand({
  initialTimeRange = '7d',
  initialBrowser = 'all',
  platform = detectPlatform()
}: BrowserHistoryProps = {}) {
  useLocale()
  const { push } = useNavigation()
  const ctrl = useBrowserHistoryController(platform, initialBrowser, initialTimeRange)

  if (!ctrl.consentChecked || !ctrl.settingsLoaded) {
    return (
      <List isLoading={true} navigationTitle={t('navTitle')}>
        <List.EmptyView title={t('emptyLoadingTitle')} icon={Icon.Clock} />
      </List>
    )
  }

  if (!ctrl.consentAccepted) {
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
            <Action title={t('consentAccept')} icon={Icon.CheckCircle} onAction={ctrl.handleAcceptConsent} />
          </ActionPanel>
        }
      />
    )
  }

  const isCardsMode = ctrl.browser === 'all' && ctrl.settings.viewMode === 'cards'

  const itemCounts: Partial<Record<HistoryBrowser, number>> = {}
  const detectedMerged = new Set<HistoryBrowser>(ctrl.browsersDetected)
  for (const item of ctrl.items) {
    itemCounts[item.browser] = (itemCounts[item.browser] ?? 0) + 1
    detectedMerged.add(item.browser)
  }
  const detectedList = [...detectedMerged]

  const openBrowserConfig = () => {
    push(() => (
      <BrowserConfigView
        platform={platform}
        initialEnabled={ctrl.settingsRef.current.enabledBrowsers}
        browsersDetected={detectedList}
        itemCounts={itemCounts}
        onUpdateEnabled={ctrl.handleUpdateEnabledBrowsers}
      />
    ))
  }

  const openEditForm = (item: HistoryItem) => {
    push(() => <HistoryEditForm item={item} onSaved={ctrl.refreshCurrent} />)
  }

  const fdaBrowsers = fullDiskAccessBrowsers(ctrl.permissionWarnings)
  const safariBlocked = fdaBrowsers.length > 0
  const fdaRelevant =
    safariBlocked &&
    (ctrl.browser === 'all' ||
      ctrl.permissionWarnings.some((w) => w.browser === ctrl.browser && fdaBrowsers.includes(w.browserLabel)))
  const warningLines = [
    ...(ctrl.error ? [ctrl.error] : []),
    ...ctrl.permissionWarnings.map(describeHistoryWarning),
    ...ctrl.warnings.filter((w) => !ctrl.permissionWarnings.some((pw) => pw.message && w.includes(pw.message)))
  ]

  const openWarningsDetail = () => {
    const safariBlock = safariBlocked ? `\n\n${t('safariWarningPrefix')}${plainMarkdown(t('safariGuideText'))}` : ''
    push(() => (
      <Detail
        navigationTitle={t('detailsNavTitle')}
        markdown={warningLines.map((line) => `- ${plainMarkdown(line)}`).join('\n') + safariBlock}
        actions={
          <ActionPanel>
            {safariBlocked && (
              <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
            )}
            <Action
              title={t('refreshAction')}
              icon={Icon.ArrowClockwise}
              shortcut={{ modifiers: ['ctrl'], key: 'r' }}
              onAction={() => void ctrl.refreshCurrent()}
            />
          </ActionPanel>
        }
      />
    ))
  }

  const handlers: RowActionHandlers = {
    isCardsMode,
    browser: ctrl.browser,
    warningLinesCount: warningLines.length,
    safariBlocked,
    onSelectBrowser: ctrl.setBrowser,
    onToggleViewMode: ctrl.handleToggleViewMode,
    onOpenBrowserConfig: openBrowserConfig,
    onRefresh: ctrl.refreshCurrent,
    onOpenWarningsDetail: openWarningsDetail,
    onRevokeConsent: ctrl.handleRevokeConsent,
    onOpenEditForm: openEditForm,
    onDeleteEntry: ctrl.handleDeleteEntry,
    onDeleteByDomain: ctrl.handleDeleteByDomain
  }

  const cardSections = isCardsMode
    ? buildCardSections({
        enabledBrowsers: ctrl.settings.enabledBrowsers,
        items: ctrl.items,
        permissionWarnings: ctrl.permissionWarnings,
        query: ctrl.query,
        handlers
      })
    : []

  const summaryPrefix = warningLines.length > 0 ? t('summaryPartial') : ''
  const summaryText = ctrl.loading
    ? t('summaryLoading')
    : ctrl.error && ctrl.items.length === 0
      ? t('summaryFailed')
      : t('summaryResult', { prefix: summaryPrefix, total: ctrl.totalMatched, visible: ctrl.items.length })

  const showEmpty = !ctrl.loading && ctrl.items.length === 0
  const emptyTitle = ctrl.error
    ? t('emptyFailedTitle')
    : fdaRelevant
      ? t('emptySafariTitle', {
          browsers:
            ctrl.browser === 'all'
              ? fdaBrowsers.join(' / ')
              : fdaBrowsers
                  .filter((label) =>
                    ctrl.permissionWarnings.some((w) => w.browser === ctrl.browser && w.browserLabel === label)
                  )
                  .join(' / ')
        })
      : ctrl.query.trim()
        ? t('emptyNoMatchTitle')
        : t('emptyNoDataTitle')
  const emptySubtitle = ctrl.error
    ? ctrl.error
    : fdaRelevant
      ? t('emptySafariSubtitle')
      : ctrl.query.trim()
        ? t('emptyNoMatchSubtitle')
        : t('emptyNoDataSubtitle')

  return (
    <List
      isShowingDetail={false}
      isLoading={ctrl.loading}
      navigationTitle={t('navTitle')}
      sectionLayout={isCardsMode ? 'cards' : 'list'}
      sectionCardVisibleItems={isCardsMode ? CARD_VISIBLE_ITEMS : undefined}
      searchText={ctrl.query}
      onSearchTextChange={value => {
        ctrl.updateQuery(value)
      }}
      searchBarPlaceholder={t('searchPlaceholder')}
      filterBar={{
        summaryText,
        groups: [
          {
            id: 'browser',
            label: t('browserFilterTooltip'),
            value: ctrl.browser,
            options: [
              { value: 'all', label: t('allBrowsers') },
              ...ctrl.settings.enabledBrowsers.map((id) => ({ value: id, label: getBrowserLabel(id) }))
            ],
            onChange: (value) => ctrl.setBrowser(value as HistoryBrowserFilter)
          },
          {
            id: 'timeRange',
            label: t('timeRangeLabel'),
            value: ctrl.timeRange,
            options: [
              { value: '24h', label: t('range24h') },
              { value: '7d', label: t('range7d') },
              { value: '30d', label: t('range30d') },
              { value: 'all', label: t('rangeAll') }
            ],
            onChange: (value) => ctrl.setTimeRange(value as HistoryTimeRange)
          }
        ],
        actions: [
          {
            id: 'configure-browsers',
            title: t('configureBrowsersAction'),
            icon: Icon.Gear,
            onAction: openBrowserConfig
          },
          {
            id: 'refresh',
            title: t('refreshAction'),
            icon: Icon.ArrowClockwise,
            onAction: () => void ctrl.refreshCurrent()
          }
        ]
      }}
      actions={<ActionPanel>{renderSharedGlobalActions(handlers)}</ActionPanel>}
    >
      {isCardsMode
        ? cardSections
        : ctrl.items.map((item) => renderHistoryItem(item, handlers, false))}

      {showEmpty && (
        <List.Item
          id="empty"
          title={emptyTitle}
          subtitle={emptySubtitle}
          icon={ctrl.error || safariBlocked ? Icon.ExclamationMark : Icon.Clock}
          actions={
            <ActionPanel>
              {safariBlocked && (
                <Action.CopyToClipboard title={t('copySafariGuide')} content={t('safariGuideText')} />
              )}
              <Action
                title={t('configureBrowsersAction')}
                icon={Icon.Gear}
                shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                onAction={openBrowserConfig}
              />
              <Action
                title={t('refreshAction')}
                icon={Icon.ArrowClockwise}
                shortcut={{ modifiers: ['ctrl'], key: 'r' }}
                onAction={() => void ctrl.refreshCurrent()}
              />
              {warningLines.length > 0 && (
                <Action title={t('detailsAction')} icon={Icon.Info} onAction={openWarningsDetail} />
              )}
              <Action
                title={isCardsMode ? t('actionSwitchToListView') : t('actionSwitchToCardView')}
                icon={isCardsMode ? Icon.List : Icon.AppWindow}
                shortcut={{ modifiers: ['ctrl'], key: 'l' }}
                onAction={() => void ctrl.handleToggleViewMode()}
              />
              <Action title={t('revokeConsent')} icon={Icon.Shield} onAction={ctrl.handleRevokeConsent} />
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
