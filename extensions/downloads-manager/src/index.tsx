import React, {
  Action,
  ActionPanel,
  Color,
  Detail,
  Form,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useNavigation,
  useState,
  useRef
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  createCompatFileInputProps
} from './host-compat.js'
import {
  addCustomDownloadDirectory,
  checkDroppedDirectoryPath,
  cleanExpiredDownloads,
  cleanRedundantInstallers,
  computeDashboardSummary,
  copyDownloadFileEntity,
  copyDownloadFilePath,
  filterDownloadEntries,
  getDownloadCategoryLabel,
  getDownloadChannelLabel,
  getClientPlatform,
  getCustomDownloadDirectories,
  openDownloadItem,
  removeCustomDownloadDirectory,
  revealDownloadItem,
  scanDownloadsDirectory,
  selectDownloadDirectory,
  togglePinEntry,
  trashDownloadItem
} from './downloads-service.js'
import type {
  DownloadEntry,
  DownloadFileCategory,
  DownloadsDashboardSummary
} from './types.js'
import { resolveErrorMessage } from './error-i18n.js'

function getCategoryIcon(category: Exclude<DownloadFileCategory, 'all'>): string {
  switch (category) {
    case 'installer':
      return Icon.Download
    case 'archive':
      return Icon.Layers
    case 'document':
      return Icon.Document
    case 'image':
      return Icon.Image
    case 'media':
      return Icon.Video
    case 'code':
      return Icon.Code
    case 'other':
      return Icon.Document
  }
}

/** 安装包筛选项只列当前平台用得上的扩展名；平台未知时全部列出。 */
export function installerExtensionsLabel(platform: string | undefined): string {
  if (platform === 'windows') return '.exe / .msi'
  if (platform === 'macos') return '.dmg / .pkg'
  if (platform === 'linux') return '.deb / .rpm / .AppImage'
  return '.exe / .msi / .dmg / .pkg'
}

/** 网盘与下载器筛选项只列当前平台上存在的客户端；IDM 只有 Windows 版。 */
export function netdiskFilterLabel(platform: string | undefined): string {
  return platform === 'windows' || platform === undefined
    ? t('netdiskLabelWin')
    : t('netdiskLabelOther')
}

/** 摘要按当前筛选结果计数；筛选后数量与总数不同时再补总数。 */
export function filteredSummaryText(shown: number, total: number, sourceCount: number, partial: boolean, issueCount: number): string {
  return t('summaryText', {
    shown,
    totalPart: shown !== total ? t('summaryTotalPart', { total }) : '',
    sources: sourceCount,
    partialPart: partial ? t('summaryPartialPart') : '',
    issuePart: issueCount ? t('summaryIssuePart', { count: issueCount }) : ''
  })
}

function resolveInitialFilterFromFeature(featureCode?: string): string {
  switch (featureCode) {
    case 'downloads-netdisk':
      return 'netdisk'
    case 'downloads-im':
      return 'im'
    case 'downloads-clean-installers':
      return 'type:installer'
    default:
      return 'all'
  }
}

export function AddCustomDownloadDirectoryForm(props: {
  customDirs: string[]
  onAdded: (dirPath: string) => void
  onRemoved: (dirPath: string) => void
}) {
  useLocale()
  const { pop } = useNavigation()
  const [selectedDir, setSelectedDir] = useState('')
  const busy = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  return (
    <Form
      navigationTitle={t('formNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t('formSubmitTitle')}
            icon={Icon.Plus}
            onSubmit={async () => {
              if (busy.current || !alive.current) return
              busy.current = true
              try {
                const selected = await selectDownloadDirectory()
                if (!selected || !alive.current) return
                setSelectedDir(selected)
                const res = await addCustomDownloadDirectory(selected, undefined, () => alive.current)
                if (!alive.current) return
                if (!res.ok || !res.path) throw new Error(resolveErrorMessage(res, t('errDirNotSaved')))
                await showToast({ style: Toast.Style.Success, title: t('toastDirAdded'), message: res.path })
                if (alive.current) { props.onAdded(res.path); pop() }
              } catch (error) {
                if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastDirAddFailed'), message: error instanceof Error ? error.message : String(error) })
              } finally { busy.current = false }
            }}
          />
          {props.customDirs.map((customDir) => (
            <Action
              key={`rm-${customDir}`}
              title={t('actionRemoveCustomDir', { dir: customDir })}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={async () => {
                if (busy.current || !alive.current) return
                busy.current = true
                try {
                  await removeCustomDownloadDirectory(customDir)
                  if (!alive.current) return
                  props.onRemoved(customDir)
                  await showToast({ style: Toast.Style.Success, title: t('toastDirRemoved'), message: t('toastDirRemovedMsg') })
                  pop()
                } catch (error) {
                  if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastDirSaveFailed'), message: error instanceof Error ? error.message : String(error) })
                } finally { busy.current = false }

              }}
            />
          ))}
        </ActionPanel>
      }
    >
      <Form.Description title={t('formDescTitle')} text={t('formDescText')} />
      {selectedDir && <Form.Description title={t('formLastSelectedTitle')} text={selectedDir} />}
    </Form>
  )
}

export function DownloadFileDetailView({ entry }: { entry: DownloadEntry }) {
  useLocale()
  const content = t('detailContent', {
    name: entry.name,
    source: entry.sourceLabel,
    category: getDownloadCategoryLabel(entry.category),
    size: entry.sizeFormatted,
    modified: entry.modifiedAt,
    path: entry.path
  })
  let size = 3
  for (const run of content.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1)
  const fence = '`'.repeat(size)
  const markdown = `${fence}text\n${content.replace(/\r\n?/g, '\n')}\n${fence}`

  return <Detail navigationTitle={entry.name} markdown={markdown} />
}

export default function DownloadsManagerCommand(props?: {
  launchContext?: { featureCode?: string }
  featureCode?: string
}) {
  const locale = useLocale()
  const { push } = useNavigation()
  const activeFeatureCode = props?.launchContext?.featureCode || props?.featureCode
  const cleanInstallersMode = activeFeatureCode === 'downloads-clean-installers'
  const [summary, setSummary] = useState<DownloadsDashboardSummary>(() =>
    computeDashboardSummary('', [], [])
  )
  const [filterValue, setFilterValue] = useState<string>(() =>
    resolveInitialFilterFromFeature(activeFeatureCode)
  )
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [customDirs, setCustomDirs] = useState<string[]>([])
  const [loadError, setLoadError] = useState('')
  // 只有确认是 Windows 才展示微信 / QQ / 企业微信等 IM 接收目录承诺（自动发现只按 Windows 目录布局实现）
  const [platform, setPlatform] = useState<string | undefined>(undefined)
  const imAutoDiscovery = platform === 'windows'
  // macOS 的回收站叫“废纸篓”
  const trashName = platform === 'macos' ? t('trashMac') : t('trashWin')
  const generation = useRef(0), alive = useRef(true), busy = useRef(false)
  useEffect(() => () => { alive.current = false; generation.current++ }, [])
  useEffect(() => {
    void getClientPlatform().then(
      (value) => { if (alive.current) setPlatform(value) },
      () => { if (alive.current) setPlatform(undefined) }
    )
  }, [])

  const reloadDownloads = async (nextCustomDirs?: string[]) => {
    if (busy.current) return
    const request = ++generation.current
    setIsLoading(true); setLoadError('')
    try {
      const directories = nextCustomDirs ?? await getCustomDownloadDirectories()
      const result = await scanDownloadsDirectory({ customDirs: directories, maxFilesPerSource: 100, shouldContinue: () => alive.current && request === generation.current })
      if (!alive.current || request !== generation.current) return
      setCustomDirs(directories); setSummary(result)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      await showToast({ style: Toast.Style.Failure, title: t('toastListNotUpdated'), message })
    } finally {
      if (alive.current && request === generation.current) setIsLoading(false)
    }
  }
  useEffect(() => { void reloadDownloads() }, [])
  useEffect(() => { setFilterValue(resolveInitialFilterFromFeature(activeFeatureCode)) }, [activeFeatureCode])

  const switchToDirectory = async (rawDir: string) => {
    if (busy.current) return
    const target = (rawDir || '').trim()
    if (!target) return
    const checked = await checkDroppedDirectoryPath(target)
    if (!alive.current) return
    if (!checked.ok || !checked.normalizedPath) {
      await showToast({
        style: Toast.Style.Failure,
        title: checked.errorCode === 'PERMISSION_DENIED' ? t('toastDropAuthRequiredTitle') : t('toastDropDirOnlyTitle'),
        message: resolveErrorMessage(checked, checked.errorCode === 'PERMISSION_DENIED' ? t('errDropNeedsDialogAuth') : t('errDropNotDirectory'))
      })
      return
    }
    const request = ++generation.current
    setIsLoading(true); setLoadError('')
    try {
      const result = await scanDownloadsDirectory(checked.normalizedPath)
      if (!alive.current || request !== generation.current) return
      setCustomDirs(prev => prev.includes(result.downloadDir) ? prev : [result.downloadDir, ...prev])
      setSummary(result)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      await showToast({ style: Toast.Style.Failure, title: t('toastListNotUpdated'), message })
    } finally {
      if (alive.current && request === generation.current) setIsLoading(false)
    }
  }

  const fileInputProps = createCompatFileInputProps((files) => {
    if (files.length > 0) void switchToDirectory(files[0]!)
  }, { allowDirectories: true })

  const runMutation = async (operation: () => Promise<void>) => {
    if (busy.current || !alive.current) return
    busy.current = true; generation.current++; setIsLoading(true)
    try { await operation() }
    catch (error) { if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastOpNotCompleted'), message: error instanceof Error ? error.message : String(error) }) }
    finally { busy.current = false; if (alive.current) setIsLoading(false) }
  }
  const isInstallerCleanMode = filterValue === 'type:installer'

  const filteredEntries = useMemo(
    () =>
      filterDownloadEntries(summary.entries, {
        filterValue,
        query: searchQuery,
        sortBy: isInstallerCleanMode ? 'size' : 'mtime'
      }),
    [summary.entries, filterValue, searchQuery, isInstallerCleanMode]
  )

  const groupedSections = useMemo(() => {
    if (isInstallerCleanMode) {
      return [
        {
          id: 'sec-installers',
          title: t('secInstallersTitle'),
          subtitle: t('secInstallersSub', { count: filteredEntries.length, size: summary.installerSizeFormatted }),
          items: filteredEntries
        }
      ]
    }
    const todayItems: DownloadEntry[] = []
    const weekItems: DownloadEntry[] = []
    const olderItems: DownloadEntry[] = []
    for (const item of filteredEntries) {
      if (item.ageDays !== null && item.ageDays <= 0) {
        todayItems.push(item)
      } else if (item.ageDays !== null && item.ageDays <= 7) {
        weekItems.push(item)
      } else {
        olderItems.push(item)
      }
    }
    const sections: Array<{ id: string; title: string; subtitle: string; items: DownloadEntry[] }> = []
    if (todayItems.length > 0) {
      sections.push({
        id: 'sec-today',
        title: t('secTodayTitle'),
        subtitle: t('itemCountSub', { count: todayItems.length }),
        items: todayItems
      })
    }
    if (weekItems.length > 0) {
      sections.push({
        id: 'sec-week',
        title: t('secWeekTitle'),
        subtitle: t('itemCountSub', { count: weekItems.length }),
        items: weekItems
      })
    }
    if (olderItems.length > 0 || sections.length === 0) {
      sections.push({
        id: 'sec-older',
        title: sections.length === 0 ? t('secAllRecordsTitle') : t('secOlderTitle'),
        subtitle: t('itemCountSub', { count: olderItems.length }),
        items: olderItems
      })
    }
    return sections
  }, [filteredEntries, isInstallerCleanMode, summary.installerSizeFormatted, locale])

  const cleanVisible = async (installers: boolean) => runMutation(async () => {
    const candidates = filteredEntries.filter(item => !item.isPinned && (installers ? item.category === 'installer' : item.ageDays !== null && item.ageDays >= 30 && item.sizeBytes >= 100 * 1024 * 1024))
    if (!candidates.length) {
      await showToast({ style: Toast.Style.Failure, title: t('toastNoUnprotectedMatch') }); return
    }
    const confirmed = await confirmAlert({ title: t('confirmCleanTitle', { count: candidates.length, trash: trashName }),
      message: t('confirmCleanMsg', { paths: candidates.map(item => item.path).join('\n'), trash: trashName }) })
    if (!confirmed || !alive.current) return
    const result = installers ? await cleanRedundantInstallers(candidates, undefined, () => alive.current) : await cleanExpiredDownloads(candidates, 30, 100 * 1024 * 1024, undefined, () => alive.current)
    const remaining = new Set(result.remainingEntries.map(item => item.id)), targets = new Set(candidates.map(item => item.id))
    if (!alive.current) return
    setSummary(current => computeDashboardSummary(current.downloadDir, current.entries.filter(item => !targets.has(item.id) || remaining.has(item.id)), current.sources, current))
    const failures = result.failedPaths?.length ?? 0
    await showToast({ style: failures || !result.cleanedCount ? Toast.Style.Failure : Toast.Style.Success,
      title: t('toastMovedSummary', { trash: trashName, okCount: result.cleanedCount, failPart: failures ? t('toastMovedFailPart', { failCount: failures }) : '' }),
      message: resolveErrorMessage(result, t('toastMovedMsg', { size: result.freedFormatted, trash: trashName })) })
  })
  const handleCleanInstallers = () => cleanVisible(true)
  const handleCleanLargeOldFiles = () => cleanVisible(false)

  const openCustomDirManager = () => {
    push(
      <AddCustomDownloadDirectoryForm
        customDirs={customDirs}
        onAdded={(added) => {
          if (alive.current) void reloadDownloads()
        }}
        onRemoved={(removed) => {
          if (alive.current) void reloadDownloads()
        }}
      />
    )
  }

  // 清理安装包入口的主动作是移入废纸篓/回收站（带确认），避免 Enter 直接运行 dmg / 安装包
  const renderItemActions = (item: DownloadEntry) => {
    const openAction = (
      <Action
        key="open"
        title={t('actionOpenFile')}
        icon={Icon.Document}
        onAction={async () => {
          const res = await openDownloadItem(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastOpened', { name: item.name }) : t('toastOpenFailed'),
            message: res.ok ? item.path : (res.error ? `${res.error} (${item.path})` : item.path)
          })
        }}
      />
    )
    const revealAction = (
      <Action
        key="reveal"
        title={t('actionRevealFolder')}
        icon={Icon.Folder}
        shortcut={{ modifiers: ['ctrl'], key: 'return' }}
        onAction={async () => {
          const res = await revealDownloadItem(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastRevealed') : t('toastRevealFailed'),
            message: res.ok ? item.path : (res.error ? `${res.error} (${item.path})` : item.path)
          })
        }}
      />
    )
    const copyEntityAction = (
      <Action
        key="copy-entity"
        title={t('actionCopyEntity')}
        icon={Icon.Clipboard}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }}
        onAction={async () => {
          const res = await copyDownloadFileEntity(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastCopiedEntity', { name: item.name }) : t('toastCopyEntityFailed'),
            message: res.ok ? t('toastCopiedEntityHint') : res.error
          })
        }}
      />
    )
    const copyPathAction = (
      <Action
        key="copy-path"
        title={t('actionCopyPath')}
        icon={Icon.Clipboard}
        shortcut={{ modifiers: ['ctrl'], key: 'c' }}
        onAction={async () => {
          const ok = await copyDownloadFilePath(item.path)
          await showToast({
            style: ok ? Toast.Style.Success : Toast.Style.Failure,
            title: ok ? t('toastCopiedPath') : t('toastCopyPathFailed'),
            message: item.path
          })
        }}
      />
    )
    const pinAction = (
      <Action
        key="pin"
        title={item.isPinned ? t('actionUnpin') : t('actionPin')}
        icon={Icon.Pin}
        shortcut={{ modifiers: ['ctrl'], key: 'p' }}
        onAction={() => runMutation(async () => {
          const next = await togglePinEntry(summary.entries, item.id)
          if (alive.current) setSummary(current => computeDashboardSummary(current.downloadDir, next, current.sources, current))
        })}
      />
    )
    const trashAction = (
      <Action
        key="trash"
        title={t('actionMoveToTrash', { trash: trashName })}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={{ modifiers: ['ctrl'], key: 'backspace' }}
        onAction={() => runMutation(async () => {
          const confirmed = await confirmAlert({
            title: t('confirmTrashTitle', { name: item.name, trash: trashName }),
            message: t('confirmTrashMsg', { size: item.sizeFormatted, path: item.path })
          })
          if (!confirmed || !alive.current) return
          const res = await trashDownloadItem(summary.entries, item.id)
          if (!res.ok) {
            await showToast({
              style: Toast.Style.Failure,
              title: t('toastTrashFailed', { trash: trashName }),
              message: resolveErrorMessage(res, t('toastFileBusy'))
            })
            return
          }
          if (!alive.current) return
          setSummary(current => computeDashboardSummary(current.downloadDir, current.entries.filter(entry => entry.id !== item.id), current.sources, current))
          await showToast({
            style: Toast.Style.Success,
            title: t('toastTrashed', { trash: trashName, name: item.name }),
            message: t('toastTrashedMsg', { size: item.sizeFormatted, trash: trashName })
          })
        })}
      />
    )
    return cleanInstallersMode
      ? [trashAction, revealAction, openAction, copyEntityAction, copyPathAction, pinAction]
      : [openAction, revealAction, copyEntityAction, copyPathAction, pinAction, trashAction]
  }

  // 列表为空时没有可清理的文件，不提供清理动作
  const renderGlobalActions = (includeClean = true) => (
    <ActionPanel.Section title={includeClean ? t('secGlobalCleanAndConfig') : t('secGlobalConfig')}>
      {includeClean && <Action
        title={t('actionCleanInstallers')}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'backspace' }}
        onAction={handleCleanInstallers}
      />}
      {includeClean && <Action
        title={t('actionCleanOldLarge')}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        onAction={handleCleanLargeOldFiles}
      />}
      <Action
        title={t('actionManageDirs')}
        icon={Icon.Plus}
        onAction={openCustomDirManager}
      />
      <Action
        title={t('actionRefreshAll')}
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ['ctrl'], key: 'r' }}
        onAction={() => reloadDownloads(customDirs)}
      />
    </ActionPanel.Section>
  )

  return (
    <List
      {...fileInputProps}
      navigationTitle={t('navTitle')}
      searchBarPlaceholder={imAutoDiscovery ? t('searchPlaceholderWin') : t('searchPlaceholderOther')}
      isLoading={isLoading}
      isShowingDetail={false}
      searchText={searchQuery}
      onSearchTextChange={(q: string) => setSearchQuery(q)}
      filterBar={{
        summaryText: loadError ? t('summaryLoadError') : filteredSummaryText(filteredEntries.length, summary.totalCount, summary.sources.length, summary.partial, summary.scanIssues.length),
        actions: [
          {
            id: 'open-download-dir',
            label: t('btnOpenDownloadDir'),
            title: t('btnOpenDownloadDir'),
            icon: Icon.Folder,
            style: 'primary',
            onAction: () => {
              const targetDir = summary.downloadDir || summary.sources[0]?.path || ''
              if (!targetDir) {
                void showToast({ style: Toast.Style.Failure, title: t('toastNoDownloadDir') })
                return
              }
              void openDownloadItem(targetDir).then((res) => {
                if (!res.ok) {
                  void showToast({
                    style: Toast.Style.Failure,
                    title: t('toastOpenFailed'),
                    message: res.error ? `${res.error} (${targetDir})` : targetDir
                  })
                }
              })
            }
          },
          {
            id: 'refresh-downloads',
            label: t('btnRefresh'),
            title: t('actionRefreshAll'),
            icon: Icon.ArrowClockwise,
            style: 'secondary',
            onAction: () => {
              void reloadDownloads(customDirs)
            }
          }
        ]
      }}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('filterTooltip')}
          value={filterValue}
          onChange={(val: string) => setFilterValue(val)}
        >
          <List.Dropdown.Section title={t('filterSecChannel')}>
            <List.Dropdown.Item title={t('chanAll')} value="all" />
            <List.Dropdown.Item
              title={imAutoDiscovery ? t('filterImWin') : t('filterImOther')}
              value="im"
            />
            <List.Dropdown.Item title={netdiskFilterLabel(platform)} value="netdisk" />
            <List.Dropdown.Item title={t('chanBrowser')} value="browser" />
            <List.Dropdown.Item title={t('chanCustom')} value="custom" />
          </List.Dropdown.Section>
          <List.Dropdown.Section title={t('filterSecType')}>
            <List.Dropdown.Item
              title={t('filterInstallerItem', { exts: installerExtensionsLabel(platform), count: summary.installerCount })}
              value="type:installer"
            />
            <List.Dropdown.Item title={t('filterDocumentItem')} value="type:document" />
            <List.Dropdown.Item title={t('filterArchiveItem')} value="type:archive" />
            <List.Dropdown.Item title={t('filterImageItem')} value="type:image" />
            <List.Dropdown.Item title={t('filterMediaItem')} value="type:media" />
            <List.Dropdown.Item title={t('filterCodeItem')} value="type:code" />
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    >
      {filteredEntries.length === 0 ? (
        <List.Section title={t('emptySecTitle')}>
          <List.Item
            id="downloads-empty"
            icon={{ source: Icon.Folder, tintColor: Color.SecondaryText }}
            title={isLoading ? t('emptyScanningTitle') : loadError || summary.scanIssues.length ? t('emptyIncompleteTitle') : filterValue === 'im' && !imAutoDiscovery ? t('emptyNoImTitle') : t('emptyNoMatchTitle')}
            subtitle={filterValue === 'im' && !imAutoDiscovery ? t('emptyNoImSub') : t('emptyDefaultSub')}
            actions={
              <ActionPanel>
                {filterValue === 'im' && !imAutoDiscovery && <Action
                  title={t('actionAddCustomDir')}
                  icon={Icon.Plus}
                  onAction={openCustomDirManager}
                />}
                {(filterValue !== 'all' || searchQuery) && <Action
                  title={t('actionResetFilter')}
                  icon={Icon.ArrowClockwise}
                  onAction={() => {
                    setFilterValue('all')
                    setSearchQuery('')
                  }}
                />}
                {renderGlobalActions(false)}
              </ActionPanel>
            }
          />
        </List.Section>
      ) : (
        groupedSections.map((section) => (
          <List.Section key={section.id} title={section.title} subtitle={section.subtitle}>
            {section.items.map((item) => (
              <List.Item
                key={item.id}
                id={item.id}
                icon={{
                  source: getCategoryIcon(item.category),
                  tintColor: Color.SecondaryText
                }}
                title={item.name}
                subtitle={`${item.sourceLabel} · ${getDownloadCategoryLabel(item.category)}`}
                keywords={[
                  item.ext,
                  item.category,
                  item.channel,
                  item.sourceLabel,
                  item.appName,
                  getDownloadCategoryLabel(item.category)
                ]}
                accessories={[
                  ...(item.isPinned ? [{ tag: { value: t('tagPinned'), color: Color.SecondaryText } }] : []),
                  { text: item.sizeFormatted },
                  { text: item.ageDays === null ? t('unknownModifiedTime') : item.ageDays === 0 ? t('ageToday', { time: item.modifiedAt.slice(11) }) : t('ageDaysAgo', { days: item.ageDays }) }
                ]}
                actions={
                  <ActionPanel>
                    <ActionPanel.Section title={item.name}>
                      {renderItemActions(item)}
                    </ActionPanel.Section>
                    {renderGlobalActions()}
                  </ActionPanel>
                }
              />
            ))}
          </List.Section>
        ))
      )}
      {(loadError || summary.scanIssues.length > 0) && <List.Section title={t('secIssuesTitle')}>
        {loadError && <List.Item id="downloads-load-error" title={t('loadErrorItemTitle')} subtitle={loadError} actions={<ActionPanel>{renderGlobalActions()}</ActionPanel>} />}
        {summary.scanIssues.map((issue, index) => <List.Item key={index} id={`scan-issue-${index}`} title={issue.path} subtitle={issue.message} actions={<ActionPanel><Action title={t('actionRefreshList')} icon={Icon.ArrowClockwise} onAction={() => reloadDownloads()} /></ActionPanel>} />)}
      </List.Section>}
    </List>
  )
}

export const commands = {
  'downloads-all': DownloadsManagerCommand,
  'downloads-netdisk': () => DownloadsManagerCommand({ featureCode: 'downloads-netdisk' }),
  'downloads-im': () => DownloadsManagerCommand({ featureCode: 'downloads-im' }),
  'downloads-clean-installers': () => DownloadsManagerCommand({ featureCode: 'downloads-clean-installers' })
}
