import React, {
  List,
  Detail,
  Action,
  ActionPanel,
  Icon,
  Toast,
  Clipboard,
  LocalStorage,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useRef,
  useState,
  useNavigation,
  type ListItemAccessory
} from '@ztools/declarative-ui'
import {
  BROWSERS,
  DOMESTIC_BROWSERS,
  type BookmarkItem,
  type BookmarkSourceSummary,
  type BookmarkUsageMap,
  type BookmarkViewMode,
  type BrowserBookmarksSettings,
  type BrowserFilterValue,
  type BrowserType
} from './types.js'
import {
  scanAllBrowserBookmarksWithMeta,
  searchAndFilterBookmarks,
  deriveAvailableSources,
  mutateBrowserBookmark,
  resolveBookmarkMutateError,
  getWarningsForBrowser,
  sortBookmarksForCard,
  UnreadableSourcesError,
  getFullDiskAccessGuide,
  hasPermissionWarning,
  localizeHostWarning,
  formatBookmarkDate,
  bookmarkMarkdown,
  detectPlatform,
  domesticLabel,
  emptyState,
  hasCredentials,
  loadBookmarkUsage,
  recordBookmarkUsage,
  toggleBookmarkPin,
  partitionBookmarksByUsage,
  type HostPlatform
} from './bookmark-scanner.js'
import {
  createDefaultSettings,
  loadBrowserSettings,
  normalizeEnabledBrowsers,
  saveBrowserSettings
} from './browser-settings.js'
import { BrowserConfigView } from './browser-config-view.js'
import { BookmarkEditForm } from './bookmark-edit-form.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './types.js'
export * from './bookmark-scanner.js'
export * from './browser-settings.js'

const CARD_VISIBLE_ITEMS = 10
const CARD_PREVIEW_LIMIT = 30
const LIST_PAGE_SIZE = 200

const message = (error: unknown) => resolveErrorMessage(error, t('readFailedFallback'))
const markdownText = (text: string) => text.replace(/[\\`*_{}\[\]()<>#!|]/g, value => `\\${value}`)

interface ManagementActionContext {
  readonly isCardsMode: boolean
  readonly hasWritableSources: boolean
  readonly hasDetails: boolean
  readonly onCreate: (defaultBrowser?: BrowserType) => void
  readonly onToggleViewMode: () => Promise<void>
  readonly onOpenConfig: () => void
  readonly onReload: () => Promise<void>
  readonly onOpenDetails: () => void
}

interface RowActionContext extends ManagementActionContext {
  readonly usageMap: BookmarkUsageMap
  readonly profileCountByBrowser: Readonly<Partial<Record<BrowserType, number>>>
  readonly onTrackUsage: (url: string) => Promise<void>
  readonly onEdit: (item: BookmarkItem) => void
  readonly onDelete: (item: BookmarkItem) => Promise<void>
  readonly onTogglePin: (item: BookmarkItem) => Promise<void>
  readonly onOpenInSourceBrowserHint: (item: BookmarkItem) => Promise<void>
  readonly onFilterByDomain: (hostname: string) => void
}

function renderSharedManagementActions(ctx: ManagementActionContext) {
  return (
    <>
      {ctx.hasWritableSources && (
        <Action
          title={t('actionAddBookmark')}
          icon={Icon.Plus}
          shortcut={{ modifiers: ['ctrl'], key: 'n' }}
          onAction={() => ctx.onCreate()}
        />
      )}
      <Action
        title={ctx.isCardsMode ? t('switchToListView') : t('switchToCardView')}
        icon={ctx.isCardsMode ? Icon.List : Icon.AppWindow}
        shortcut={{ modifiers: ['ctrl'], key: 'l' }}
        onAction={() => {
          void ctx.onToggleViewMode()
        }}
      />
      <Action
        title={t('configBrowsersBtn')}
        icon={Icon.Gear}
        shortcut={{ modifiers: ['ctrl'], key: 'e' }}
        onAction={ctx.onOpenConfig}
      />
      <Action
        title={t('refreshBookmarks')}
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ['ctrl'], key: 'r' }}
        onAction={() => {
          void ctx.onReload()
        }}
      />
      {ctx.hasDetails && <Action title={t('readDetails')} icon={Icon.Info} onAction={ctx.onOpenDetails} />}
    </>
  )
}

function renderBookmarkRow(item: BookmarkItem, ctx: RowActionContext, compactCardRow: boolean) {
  const usage = ctx.usageMap[item.url]
  const isPinned = Boolean(usage?.pinned)
  const accessories: ListItemAccessory[] = []
  if (compactCardRow) {
    if (isPinned) accessories.push({ tag: t('tagPinned') })
    if ((ctx.profileCountByBrowser[item.browser] ?? 0) > 1) {
      accessories.push({ tag: item.profile })
    } else if (item.hostname) {
      accessories.push({ text: item.hostname })
    }
  } else {
    if (isPinned) accessories.push({ tag: t('tagPinned') })
    if (usage && usage.count > 0) accessories.push({ text: t('usedCountBadge', { count: usage.count }) })
    accessories.push({ tag: `${item.browserLabel} / ${item.profile}` })
    accessories.push({ text: formatBookmarkDate(item.dateAdded) })
  }
  const credentialUrl = hasCredentials(item.url)

  return (
    <List.Item
      key={item.id}
      id={item.id}
      title={item.title}
      icon={compactCardRow ? undefined : isPinned ? Icon.Pin : Icon.Globe}
      subtitle={compactCardRow ? undefined : [item.folderBreadcrumb, item.hostname].filter(Boolean).join(' · ')}
      accessories={accessories}
      actions={
        <ActionPanel>
          {credentialUrl ? (
            // 客户端只打开不含用户名、密码的网址（shell_open_external 会拒绝），这类书签只提供复制
            <Action.CopyToClipboard
              title={t('copyLinkWithCredentials')}
              content={item.url}
              onCopy={() => {
                void ctx.onTrackUsage(item.url)
              }}
            />
          ) : (
            <Action.OpenInBrowser title={t('openInBrowser')} url={item.url} />
          )}
          {!credentialUrl && (
            <Action.CopyToClipboard
              title={t('copyLink')}
              content={item.url}
              shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
              onCopy={() => {
                void ctx.onTrackUsage(item.url)
              }}
            />
          )}
          <Action
            title={t('actionEditBookmark')}
            icon={Icon.Pencil}
            shortcut={{ modifiers: ['ctrl'], key: 'm' }}
            onAction={() => ctx.onEdit(item)}
          />
          <Action
            title={t('actionDeleteBookmark')}
            icon={Icon.Trash}
            style={Action.Style.Destructive}
            onAction={() => {
              void ctx.onDelete(item)
            }}
          />
          <ActionPanel.Section>
            <Action.CopyToClipboard
              title={t('copyMarkdownLink')}
              content={bookmarkMarkdown(item)}
              onCopy={() => {
                void ctx.onTrackUsage(item.url)
              }}
            />
            <Action.CopyToClipboard title={t('copyTitle')} content={item.title} />
            <Action
              title={isPinned ? t('unpinBookmark') : t('pinBookmark')}
              icon={Icon.Pin}
              shortcut={{ modifiers: ['ctrl'], key: 'p' }}
              onAction={() => {
                void ctx.onTogglePin(item)
              }}
            />
            {!credentialUrl && (
              <Action
                title={t('openInSourceBrowserHint', { browser: item.browserLabel })}
                icon={Icon.Globe}
                onAction={() => {
                  void ctx.onOpenInSourceBrowserHint(item)
                }}
              />
            )}
            {item.hostname && (
              <Action
                title={t('filterByDomain', { hostname: item.hostname })}
                icon={Icon.MagnifyingGlass}
                onAction={() => ctx.onFilterByDomain(item.hostname)}
              />
            )}
          </ActionPanel.Section>
          <ActionPanel.Section>{renderSharedManagementActions(ctx)}</ActionPanel.Section>
        </ActionPanel>
      }
    />
  )
}

function buildBrowserCardSections(params: {
  enabledBrowsers: readonly BrowserType[]
  filtered: readonly BookmarkItem[]
  totalItemsCount: number
  warnings: readonly string[]
  availableSources: readonly BookmarkSourceSummary[]
  queryTrimmed: string
  rowCtx: RowActionContext
  onSelectBrowser: (browser: BrowserType) => void
}): Array<ReturnType<typeof List.Section>> {
  const {
    enabledBrowsers,
    filtered,
    totalItemsCount,
    warnings,
    availableSources,
    queryTrimmed,
    rowCtx,
    onSelectBrowser
  } = params
  const byBrowser = new Map<BrowserType, BookmarkItem[]>()
  for (const item of filtered) {
    let bucket = byBrowser.get(item.browser)
    if (!bucket) {
      bucket = []
      byBrowser.set(item.browser, bucket)
    }
    bucket.push(item)
  }

  const sections: Array<ReturnType<typeof List.Section>> = []
  for (const browser of enabledBrowsers) {
    const rawItems = byBrowser.get(browser) ?? []
    const sorted = sortBookmarksForCard(rawItems, rowCtx.usageMap)
    const displayItems = queryTrimmed ? sorted : sorted.slice(0, CARD_PREVIEW_LIMIT)
    const browserWarnings = getWarningsForBrowser(warnings, browser)
    const keepWarningCard = totalItemsCount > 0 && !queryTrimmed && browserWarnings.length > 0

    if (displayItems.length === 0 && !keepWarningCard) continue

    const subtitle =
      displayItems.length === 0 && browserWarnings.length > 0
        ? localizeHostWarning(browserWarnings[0]!)
        : !queryTrimmed && sorted.length > displayItems.length
          ? t('cardSubtitlePreview', { shown: displayItems.length, total: sorted.length })
          : t('cardSubtitleCount', { count: displayItems.length })

    const hasWritableSource = availableSources.some(source => source.browser === browser)
    const headerActions = [
      {
        id: `view-${browser}`,
        title: t('cardActionViewAll'),
        icon: Icon.ArrowRight,
        onAction: () => onSelectBrowser(browser)
      },
      ...(hasWritableSource
        ? [
            {
              id: `add-${browser}`,
              title: t('cardActionAddBookmark'),
              icon: Icon.Plus,
              onAction: () => rowCtx.onCreate(browser)
            }
          ]
        : [])
    ]

    sections.push(
      <List.Section
        key={`card-${browser}`}
        id={`card-${browser}`}
        title={BROWSERS[browser]}
        subtitle={subtitle}
        keepWhenEmpty={keepWarningCard}
        headerActions={headerActions}
      >
        {displayItems.map(item => renderBookmarkRow(item, rowCtx, true))}
      </List.Section>
    )
  }
  return sections
}

const LAST_QUERY_KEY = 'bb:last-query:v1'
let bbQueryTimer: ReturnType<typeof setTimeout> | null = null
let bbPendingQuery: string | null = null
const flushLastQuery = () => {
  if (bbQueryTimer) { clearTimeout(bbQueryTimer); bbQueryTimer = null }
  if (bbPendingQuery === null) return
  const next = bbPendingQuery; bbPendingQuery = null
  void (next.trim() ? LocalStorage.setItem(LAST_QUERY_KEY, next) : LocalStorage.removeItem(LAST_QUERY_KEY)).catch(() => {})
}
const persistLastQuery = (value: string, immediate = false) => {
  bbPendingQuery = value.trim() ? value : ''
  if (immediate || !bbPendingQuery) { flushLastQuery(); return }
  if (bbQueryTimer) clearTimeout(bbQueryTimer)
  bbQueryTimer = setTimeout(flushLastQuery, 250)
}

function useBookmarksController(initialFilter: BrowserFilterValue, platform: HostPlatform) {
  const [items, setItems] = useState<BookmarkItem[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [sources, setSources] = useState(0)
  const [availableSources, setAvailableSources] = useState<BookmarkSourceSummary[]>([])
  const [usageMap, setUsageMap] = useState<BookmarkUsageMap>({})
  const [settings, setSettings] = useState<BrowserBookmarksSettings>(() => createDefaultSettings(platform))
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<BrowserFilterValue>(initialFilter)
  const [visible, setVisible] = useState(LIST_PAGE_SIZE)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [loadedOnce, setLoadedOnce] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  const [warningsPartial, setWarningsPartial] = useState(false)

  const pending = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const userEditedQueryRef = useRef(false)
  const loadedOnceRef = useRef(false)
  const settingsRef = useRef<BrowserBookmarksSettings>(settings)
  const filterRef = useRef<BrowserFilterValue>(filter)

  loadedOnceRef.current = loadedOnce
  settingsRef.current = settings
  filterRef.current = filter

  const reload = async () => {
    if (pending.current) return
    const task = new AbortController()
    pending.current = task
    setLoading(true)
    setError('')
    setUnreadable(false)
    setWarningsPartial(false)
    try {
      const result = await scanAllBrowserBookmarksWithMeta(task.signal)
      if (mounted.current) {
        setItems(result.bookmarks)
        setWarnings(result.warnings)
        setSources(result.sourcesRead)
        setAvailableSources(deriveAvailableSources(result.bookmarks, result.availableSources))
        setVisible(LIST_PAGE_SIZE)
        setLoadedOnce(true)
      }
    } catch (failure) {
      if (!mounted.current || task.signal.aborted) return
      // 从未读成功过且只是各来源都读不了：按来源原因展示，按所选浏览器给结论；读成功过则保留上次结果
      if (failure instanceof UnreadableSourcesError && !loadedOnceRef.current) {
        setWarnings(failure.warnings)
        setWarningsPartial(failure.partial)
        setSources(0)
        setAvailableSources([])
        setUnreadable(true)
        return
      }
      setError(message(failure))
      await showToast(Toast.Style.Failure, t('notUpdatedTitle'), message(failure))
    } finally {
      pending.current = null
      if (mounted.current) setLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void reload()
    void LocalStorage.getItem<unknown>(LAST_QUERY_KEY).then(saved => {
      if (!mounted.current || userEditedQueryRef.current || typeof saved !== 'string' || !saved.trim()) return
      setQuery(prev => (prev === '' ? saved : prev))
    }).catch(() => {})
    void loadBookmarkUsage().then(map => {
      if (mounted.current) setUsageMap(map)
    })
    void loadBrowserSettings(platform).then(loaded => {
      if (!mounted.current) return
      settingsRef.current = loaded
      setSettings(loaded)
    })
    return () => {
      mounted.current = false
      flushLastQuery()
      pending.current?.abort()
    }
  }, [])

  const persistSettings = async (next: BrowserBookmarksSettings): Promise<boolean> => {
    const normalized: BrowserBookmarksSettings = {
      enabledBrowsers: normalizeEnabledBrowsers(next.enabledBrowsers, platform),
      viewMode: next.viewMode
    }
    settingsRef.current = normalized
    setSettings(normalized)
    try {
      await saveBrowserSettings(normalized, platform)
      return true
    } catch (failure) {
      if (mounted.current) {
        await showToast(
          Toast.Style.Failure,
          t('toastSettingsSaveFailed'),
          resolveErrorMessage(failure, t('toastSettingsSaveFailed'))
        )
      }
      return false
    }
  }

  const updateFilter = (nextFilter: BrowserFilterValue) => {
    filterRef.current = nextFilter
    setFilter(nextFilter)
    setVisible(LIST_PAGE_SIZE)
  }

  const handleUpdateEnabledBrowsers = async (nextEnabled: readonly BrowserType[]): Promise<void> => {
    const normalized = normalizeEnabledBrowsers(nextEnabled, platform)
    const currentFilter = filterRef.current
    if (currentFilter === 'domestic') {
      if (!normalized.some(browser => DOMESTIC_BROWSERS.includes(browser))) {
        updateFilter('all')
      }
    } else if (currentFilter !== 'all' && !normalized.includes(currentFilter)) {
      updateFilter('all')
    }
    await persistSettings({ ...settingsRef.current, enabledBrowsers: normalized })
  }

  const handleToggleViewMode = async (): Promise<void> => {
    const current = settingsRef.current
    const isCurrentlyCards = filterRef.current === 'all' && current.viewMode === 'cards'
    const nextViewMode: BookmarkViewMode = isCurrentlyCards ? 'list' : 'cards'
    if (nextViewMode === 'cards' && filterRef.current !== 'all') {
      updateFilter('all')
    }
    const ok = await persistSettings({ ...current, viewMode: nextViewMode })
    if (ok) {
      await showToast(
        Toast.Style.Success,
        nextViewMode === 'cards' ? t('toastSwitchedToCardView') : t('toastSwitchedToListView')
      )
    }
  }

  const trackUsage = async (url: string) => {
    try {
      const updated = await recordBookmarkUsage(url)
      if (mounted.current) setUsageMap(updated)
    } catch (failure) {
      console.warn('Failed to record bookmark usage:', failure)
    }
  }

  const handleTogglePin = async (item: BookmarkItem) => {
    try {
      const result = await toggleBookmarkPin(item.url)
      if (mounted.current) setUsageMap(result.map)
      await showToast(Toast.Style.Success, result.pinned ? t('pinnedToast') : t('unpinnedToast'), item.title)
    } catch (failure) {
      await showToast(Toast.Style.Failure, t('usageSaveFailed'), message(failure))
    }
  }

  const handleOpenInSourceBrowserHint = async (item: BookmarkItem) => {
    await Clipboard.copy(item.url)
    await trackUsage(item.url)
    await showToast(
      Toast.Style.Success,
      t('sourceBrowserCopiedToast', { browser: item.browserLabel, profile: item.profile }),
      t('sourceBrowserDefaultNotice')
    )
  }

  const handleDeleteBookmark = async (item: BookmarkItem) => {
    const confirmed = await confirmAlert({
      title: t('confirmDeleteTitle'),
      message: t('confirmDeleteMessage', {
        title: item.title,
        browser: item.browserLabel,
        profile: item.profile
      }),
      primaryAction: { title: t('confirmDeleteAction'), style: 'destructive' },
      dismissAction: { title: t('confirmCancelAction') }
    })
    if (!confirmed) return
    try {
      await mutateBrowserBookmark({
        action: 'delete',
        id: item.id,
        ...(item.nodeKey ? { nodeKey: item.nodeKey } : {}),
        expectedUrl: item.url,
        expectedTitle: item.title,
        browser: item.browser,
        profile: item.profile
      })
      await showToast(Toast.Style.Success, t('toastBookmarkDeleted'), item.title)
      await reload()
    } catch (failure) {
      await showToast(Toast.Style.Failure, t('toastDeleteFailed'), resolveBookmarkMutateError(failure))
    }
  }

  const updateQuery = (value: string, immediate = false) => {
    userEditedQueryRef.current = true
    setQuery(value)
    persistLastQuery(value, immediate)
    setVisible(LIST_PAGE_SIZE)
  }

  return {
    items,
    warnings,
    sources,
    availableSources,
    usageMap,
    settings,
    settingsRef,
    query,
    setQuery,
    updateQuery,
    filter,
    updateFilter,
    visible,
    setVisible,
    loading,
    error,
    loadedOnce,
    unreadable,
    warningsPartial,
    reload,
    handleUpdateEnabledBrowsers,
    handleToggleViewMode,
    trackUsage,
    handleTogglePin,
    handleOpenInSourceBrowserHint,
    handleDeleteBookmark
  }
}

export default function BrowserBookmarks({
  initialFilter = 'all',
  platform = detectPlatform()
}: {
  initialFilter?: BrowserFilterValue
  platform?: HostPlatform
} = {}) {
  useLocale()
  const { push } = useNavigation()
  const state = useBookmarksController(initialFilter, platform)

  const countByBrowser = useMemo(() => {
    const counts: Partial<Record<BrowserType, number>> = {}
    for (const item of state.items) counts[item.browser] = (counts[item.browser] ?? 0) + 1
    return counts
  }, [state.items])

  const profileCountByBrowser = useMemo(() => {
    const profileSets = new Map<BrowserType, Set<string>>()
    const addProfile = (browser: BrowserType, profile: string) => {
      let set = profileSets.get(browser)
      if (!set) {
        set = new Set<string>()
        profileSets.set(browser, set)
      }
      set.add(profile)
    }
    for (const source of state.availableSources) addProfile(source.browser, source.profile)
    for (const item of state.items) addProfile(item.browser, item.profile)
    const out: Partial<Record<BrowserType, number>> = {}
    for (const [browser, set] of profileSets.entries()) out[browser] = set.size
    return out
  }, [state.items, state.availableSources])

  const openBrowserConfig = () => {
    push(() => (
      <BrowserConfigView
        platform={platform}
        initialEnabled={state.settingsRef.current.enabledBrowsers}
        countByBrowser={countByBrowser}
        onUpdateEnabled={state.handleUpdateEnabledBrowsers}
      />
    ))
  }

  const openEditForm = (item: BookmarkItem) => {
    push(() => <BookmarkEditForm config={{ mode: 'edit', item }} onSaved={state.reload} />)
  }

  const openCreateForm = (defaultBrowser?: BrowserType) => {
    if (state.availableSources.length === 0) {
      void showToast(Toast.Style.Failure, t('toastNoWritableSources'))
      return
    }
    const preferred =
      defaultBrowser ?? (state.filter !== 'all' && state.filter !== 'domestic' ? state.filter : undefined)
    push(() => (
      <BookmarkEditForm
        config={{ mode: 'create', sources: state.availableSources, defaultBrowser: preferred }}
        onSaved={state.reload}
      />
    ))
  }

  const enabledSet = useMemo(() => new Set<BrowserType>(state.settings.enabledBrowsers), [state.settings.enabledBrowsers])
  const hasEnabledDomestic = useMemo(
    () => state.settings.enabledBrowsers.some(browser => DOMESTIC_BROWSERS.includes(browser)),
    [state.settings.enabledBrowsers]
  )
  const scopedItems = useMemo(() => {
    if (state.filter === 'all') return state.items.filter(item => enabledSet.has(item.browser))
    if (state.filter === 'domestic') {
      return state.items.filter(item => DOMESTIC_BROWSERS.includes(item.browser) && enabledSet.has(item.browser))
    }
    return state.items
  }, [state.items, state.filter, enabledSet])

  const queryTrimmed = state.query.trim()
  const isCardsMode = state.filter === 'all' && state.settings.viewMode === 'cards'
  const filtered = useMemo(
    () => searchAndFilterBookmarks(scopedItems, state.query, state.filter),
    [scopedItems, state.query, state.filter]
  )
  const { frequent, regular } = useMemo(
    () => partitionBookmarksByUsage(filtered, state.usageMap, Boolean(queryTrimmed)),
    [filtered, state.usageMap, queryTrimmed]
  )
  const visibleFrequent = frequent.slice(0, state.visible)
  const visibleRegular = regular.slice(0, Math.max(0, state.visible - visibleFrequent.length))

  const details = [state.error, ...state.warnings].filter(Boolean)
  const fdaGuide = getFullDiskAccessGuide()
  // 任一浏览器（Chrome、Safari 等）因 macOS 隐私保护读不了，都给出完全磁盘访问授权引导；Windows 没有该设置
  const fdaHint = platform !== 'windows' && hasPermissionWarning(state.warnings)
  const openDetails = () =>
    push(
      <Detail
        navigationTitle={t('detailNavTitle')}
        markdown={
          [state.error, ...state.warnings.map(localizeHostWarning)]
            .filter(Boolean)
            .map(value => `- ${markdownText(value)}`)
            .join('\n') + (fdaHint ? `\n\n${t('permissionGuidePrefix')}${fdaGuide}` : '')
        }
        actions={
          fdaHint ? (
            <ActionPanel>
              <Action.CopyToClipboard title={t('copyFdaGuide')} content={fdaGuide} />
            </ActionPanel>
          ) : undefined
        }
      />
    )

  const rowCtx: RowActionContext = {
    isCardsMode,
    hasWritableSources: state.availableSources.length > 0,
    hasDetails: details.length > 0,
    usageMap: state.usageMap,
    profileCountByBrowser,
    onCreate: openCreateForm,
    onToggleViewMode: state.handleToggleViewMode,
    onOpenConfig: openBrowserConfig,
    onReload: state.reload,
    onOpenDetails: openDetails,
    onTrackUsage: state.trackUsage,
    onEdit: openEditForm,
    onDelete: state.handleDeleteBookmark,
    onTogglePin: state.handleTogglePin,
    onOpenInSourceBrowserHint: state.handleOpenInSourceBrowserHint,
    onFilterByDomain: hostname => {
      state.updateQuery(`domain:${hostname}`, true)
    }
  }

  const cardSections = isCardsMode
    ? buildBrowserCardSections({
        enabledBrowsers: state.settings.enabledBrowsers,
        filtered,
        totalItemsCount: state.items.length,
        warnings: state.warnings,
        availableSources: state.availableSources,
        queryTrimmed,
        rowCtx,
        onSelectBrowser: browser => state.updateFilter(browser)
      })
    : []

  const browserCount = new Set(scopedItems.map(item => item.browser)).size
  const status = state.error
    ? state.loadedOnce
      ? t('statusRefreshFailed')
      : t('statusReadFailed')
    : state.unreadable
      ? t('statusUnreadable')
      : state.warnings.length
        ? t('statusPartialWarnings')
        : ''
  const browsers = browserCount ? t('summaryBrowserCount', { count: browserCount }) : ''
  const summary = state.loading
    ? t('summaryLoading')
    : isCardsMode
      ? t('summaryCards', { status, browsers, total: filtered.length })
      : t('summaryShowing', { status, browsers, visible: Math.min(state.visible, filtered.length), total: filtered.length })

  const empty = emptyState({
    items: state.items,
    warnings: state.warnings,
    sources: state.sources,
    error: state.error,
    query: state.query,
    filter: state.filter,
    platform,
    warningsPartial: state.warningsPartial
  })
  const emptyFailed = Boolean(empty.failed)
  const showEmpty = !state.loading && (isCardsMode ? cardSections.length === 0 : filtered.length === 0)

  const dropdownBrowsers = useMemo(() => {
    const list: BrowserType[] = [...state.settings.enabledBrowsers]
    if (state.filter !== 'all' && state.filter !== 'domestic' && !list.includes(state.filter)) {
      list.push(state.filter)
    }
    return list
  }, [state.settings.enabledBrowsers, state.filter])

  return (
    <List
      isShowingDetail={false}
      isLoading={state.loading}
      sectionLayout={isCardsMode ? 'cards' : 'list'}
      sectionCardVisibleItems={isCardsMode ? CARD_VISIBLE_ITEMS : undefined}
      searchText={state.query}
      onSearchTextChange={value => {
        state.updateQuery(value)
      }}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchBarAccessory={
        <List.Dropdown
          value={state.filter}
          onChange={value => state.updateFilter(value as BrowserFilterValue)}
          tooltip={t('filterTooltip')}
        >
          <List.Dropdown.Item title={t('allBrowsers')} value="all" />
          {dropdownBrowsers.map(browser => (
            <List.Dropdown.Item key={browser} value={browser} title={BROWSERS[browser]} />
          ))}
          {(hasEnabledDomestic || state.filter === 'domestic') && (
            <List.Dropdown.Item title={domesticLabel(platform)} value="domestic" />
          )}
        </List.Dropdown>
      }
      filterBar={{
        summaryText: summary,
        actions: showEmpty
          ? []
          : [
              { id: 'config', title: t('configBrowsersBtn'), icon: Icon.Gear, onAction: openBrowserConfig },
              {
                id: 'refresh',
                title: t('refreshBookmarks'),
                icon: Icon.ArrowClockwise,
                disabled: state.loading,
                onAction: () => {
                  void state.reload()
                }
              }
            ]
      }}
      actions={<ActionPanel>{renderSharedManagementActions(rowCtx)}</ActionPanel>}
    >
      {isCardsMode ? (
        cardSections
      ) : visibleFrequent.length > 0 ? (
        <>
          <List.Section title={t('sectionPinnedFrequent')}>
            {visibleFrequent.map(item => renderBookmarkRow(item, rowCtx, false))}
          </List.Section>
          {visibleRegular.length > 0 && (
            <List.Section title={t('sectionAllBookmarks')}>
              {visibleRegular.map(item => renderBookmarkRow(item, rowCtx, false))}
            </List.Section>
          )}
        </>
      ) : (
        visibleRegular.map(item => renderBookmarkRow(item, rowCtx, false))
      )}
      {!isCardsMode && filtered.length > state.visible && (
        <List.Item
          id="more"
          title={t('showMoreTitle', { remaining: filtered.length - state.visible })}
          subtitle={t('showMoreSubtitle')}
          icon={Icon.ArrowDown}
          actions={
            <ActionPanel>
              <Action title={t('showMoreAction')} onAction={() => state.setVisible(count => count + LIST_PAGE_SIZE)} />
            </ActionPanel>
          }
        />
      )}
      {showEmpty && (
        <List.Item
          id="empty"
          title={empty.title}
          subtitle={empty.subtitle}
          icon={emptyFailed ? Icon.ExclamationMark : Icon.Globe}
          actions={
            <ActionPanel>
              {emptyFailed && fdaHint && <Action.CopyToClipboard title={t('copyFdaGuide')} content={fdaGuide} />}
              <Action title={t('refreshBookmarks')} icon={Icon.ArrowClockwise} onAction={state.reload} />
              {details.length > 0 && <Action title={t('readDetails')} icon={Icon.Info} onAction={openDetails} />}
              {state.availableSources.length > 0 && (
                <Action
                  title={t('actionAddBookmark')}
                  icon={Icon.Plus}
                  shortcut={{ modifiers: ['ctrl'], key: 'n' }}
                  onAction={() => openCreateForm()}
                />
              )}
              {!emptyFailed && (
                <Action
                  title={t('configBrowsersBtn')}
                  icon={Icon.Gear}
                  shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                  onAction={openBrowserConfig}
                />
              )}
            </ActionPanel>
          }
        />
      )}
    </List>
  )
}

export const commands = {
  'bookmarks-all': () => <BrowserBookmarks />,
  'bookmarks-edge': () => <BrowserBookmarks initialFilter="edge" />,
  'bookmarks-chrome': () => <BrowserBookmarks initialFilter="chrome" />,
  'bookmarks-domestic': () => <BrowserBookmarks initialFilter="domestic" />,
  'bookmarks-firefox': () => <BrowserBookmarks initialFilter="firefox" />
}
