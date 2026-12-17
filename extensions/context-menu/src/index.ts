import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useState,
  useEffect,
  useRef,
  useLocale,
  showToast,
  Toast,
  confirmAlert
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  type ContextMenuEntry,
  type ContextMenuFilterMode,
  fetchContextMenuEntries,
  toggleContextMenuEntry,
  switchWin11ClassicMenu,
  restartWindowsExplorer,
  filterContextMenuEntries,
  buildSummaryText,
  win11ModeLabel
} from './logic.js'
import { resolveErrorMessage } from './error-i18n.js'
import { WIN11_ROW_ZH_KEYWORDS } from './keywords.zh-data.js'

export * from './logic.js'

const WIN11_ROW_KEYWORDS = `windows 11 win11 classic ${WIN11_ROW_ZH_KEYWORDS}`

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function scanErrorSection(scanError: string, hasEntries: boolean, onRescan: () => Promise<void>) {
  return List.Section({
    title: t('section.scanError'),
    children: [
      List.Item({
        id: 'ctx-scan-error',
        title: hasEntries ? t('item.rescanFailed') : t('item.scanFailed'),
        subtitle: scanError,
        icon: Icon.ExclamationMark,
        actions: ActionPanel({
          children: [Action({ title: t('action.rescan'), icon: Icon.ArrowClockwise, onAction: onRescan })]
        })
      })
    ]
  })
}

function win11Section(
  mode: boolean | null,
  onSwitch: (useClassic: boolean) => Promise<void>,
  onRestartExplorer: () => Promise<void>
) {
  const actions = [
    mode !== true
      ? Action({ title: t('action.switchToClassic'), icon: Icon.List, onAction: () => onSwitch(true) })
      : null,
    mode !== false
      ? Action({ title: t('action.restoreWin11'), icon: Icon.ArrowClockwise, onAction: () => onSwitch(false) })
      : null,
    Action({ title: t('action.restartExplorer'), icon: Icon.ArrowClockwise, onAction: onRestartExplorer })
  ].filter(Boolean)
  return List.Section({
    title: t('section.systemSettings'),
    children: [
      List.Item({
        id: 'ctx-win11-classic',
        title: t('win11.title'),
        subtitle: t('win11.subtitle'),
        icon: Icon.Gear,
        accessories: [{ text: win11ModeLabel(mode) }],
        actions: ActionPanel({ title: t('win11.title'), children: actions })
      })
    ]
  })
}

function buildEntrySubtitle(item: ContextMenuEntry): string {
  const parts: string[] = []
  if (item.publisher) parts.push(item.publisher)
  if (item.dllPath) parts.push(item.dllPath)
  else if (item.command) parts.push(item.command)
  if (parts.length === 0) return item.registryKey
  if (item.sourceKind === 'shell') return `${item.registryKey} · ${parts.join(' · ')}`
  return parts.join(' · ')
}

function entryItem(
  item: ContextMenuEntry,
  onToggle: (item: ContextMenuEntry) => Promise<void>,
  onCopy: (text: string, successTitle: string) => Promise<void>
) {
  const canToggle = item.canToggle && item.enabled !== null
  const moduleOrCommand = item.dllPath || item.command
  return List.Item({
    id: item.id,
    title: item.title,
    subtitle: buildEntrySubtitle(item),
    icon: item.enabled === null ? Icon.QuestionMark : item.enabled ? Icon.Checkmark : Icon.XMarkCircle,
    accessories: [
      { tag: { value: item.sourceLabel } },
      { tag: { value: item.scopeLabel } },
      ...(item.requiresAdmin ? [{ tag: { value: t('tag.admin') } }] : []),
      { text: item.enabled === null ? t('status.unknown') : item.enabled ? t('status.enabled') : t('status.disabled') }
    ],
    actions: ActionPanel({
      title: item.title,
      children: [
        canToggle
          ? Action({
              title: item.enabled ? t('action.disableEntry') : t('action.enableEntry'),
              icon: item.enabled ? Icon.XMarkCircle : Icon.Checkmark,
              onAction: () => onToggle(item)
            })
          : null,
        item.registryKey
          ? Action({
              title: t('action.copyRegPath'),
              icon: Icon.Clipboard,
              onAction: () => onCopy(item.registryKey, t('toast.copiedRegPath'))
            })
          : null,
        moduleOrCommand
          ? Action({
              title: t('action.copyCommand'),
              icon: Icon.Code,
              shortcut: { modifiers: ['cmd', 'shift'], key: 'c' },
              onAction: () => onCopy(moduleOrCommand, t('toast.copiedCommand'))
            })
          : null,
        item.clsid
          ? Action({
              title: t('action.copyClsid'),
              icon: Icon.Clipboard,
              onAction: () => onCopy(item.clsid!, t('toast.copiedClsid'))
            })
          : null
      ].filter(Boolean)
    })
  })
}

export function ContextMenuCommand() {
  useLocale()
  const [searchText, setSearchText] = useState('')
  const [filterMode, setFilterMode] = useState<ContextMenuFilterMode>('all')
  const [entries, setEntries] = useState<ContextMenuEntry[]>([])
  const [scanError, setScanError] = useState('')
  const [truncatedLocations, setTruncatedLocations] = useState<string[]>([])
  const [win11Classic, setWin11Classic] = useState<boolean | null>(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [privilegedServiceReady, setPrivilegedServiceReady] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const generation = useRef(0)
  const pendingIds = useRef(new Set<string>())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function refreshEntries(showNotice = false) {
    const request = ++generation.current
    setIsLoading(true)
    try {
      const snap = await fetchContextMenuEntries()
      if (request !== generation.current) return
      if (!snap.ok) {
        setScanError(resolveErrorMessage(snap, t('item.scanFailed')))
        showToast({ style: Toast.Style.Failure, title: t('item.scanFailed'), message: snap.error })
        return
      }
      setScanError('')
      setEntries(snap.entries)
      setTruncatedLocations(snap.truncatedLocations)
      setIsAdmin(snap.isAdmin)
      setPrivilegedServiceReady(snap.privilegedServiceReady)
      if (snap.win11ClassicEnabled !== null) setWin11Classic(snap.win11ClassicEnabled)
      if (showNotice) {
        showToast({
          style: Toast.Style.Success,
          title: t('toast.rescanSuccess'),
          message: t('toast.rescanSummary', { enabled: snap.enabledCount, disabled: snap.disabledCount })
        })
      }
    } catch (err) {
      if (request !== generation.current) return
      setScanError(errorText(err))
      showToast({ style: Toast.Style.Failure, title: t('item.scanFailed'), message: errorText(err) })
    } finally {
      if (request === generation.current) setIsLoading(false)
    }
  }

  useEffect(() => {
    void refreshEntries(false)
  }, [])

  async function handleToggleEntry(item: ContextMenuEntry) {
    if (!item.canToggle || item.enabled === null || pendingIds.current.has(item.id)) return
    pendingIds.current.add(item.id)
    try {
      const res = await toggleContextMenuEntry(item.id, !item.enabled, undefined, item.registryKey, item.title)
      if (res.ok) {
        setEntries((prev) => prev.map((cur) => (cur.id === item.id ? { ...cur, enabled: res.enabled } : cur)))
        showToast({ style: Toast.Style.Success, title: res.message, message: item.registryKey })
      } else {
        showToast({ style: Toast.Style.Failure, title: t('toast.toggleFailed'), message: res.message })
      }
    } catch (err) {
      showToast({ style: Toast.Style.Failure, title: t('toast.toggleFailed'), message: errorText(err) })
    } finally {
      pendingIds.current.delete(item.id)
    }
  }

  async function handleSwitchWin11(useClassic: boolean) {
    try {
      const res = await switchWin11ClassicMenu(useClassic)
      if (res.ok) {
        setWin11Classic(useClassic)
        showToast({ style: Toast.Style.Success, title: res.message })
      } else {
        showToast({ style: Toast.Style.Failure, title: t('toast.switchWin11Failed'), message: res.message })
      }
    } catch (err) {
      showToast({ style: Toast.Style.Failure, title: t('toast.switchWin11Failed'), message: errorText(err) })
    }
  }

  async function handleRestartExplorer() {
    const confirmed = await confirmAlert({
      title: t('confirm.restartExplorerTitle'),
      message: t('confirm.restartExplorerMsg'),
      primaryAction: { title: t('confirm.restartExplorerBtn'), style: 'destructive' }
    })
    if (!confirmed || !mountedRef.current) return
    try {
      const res = await restartWindowsExplorer()
      if (!mountedRef.current) return
      if (res.ok) {
        showToast({ style: Toast.Style.Success, title: res.message })
      } else {
        showToast({ style: Toast.Style.Failure, title: t('toast.restartExplorerFailed'), message: res.message })
      }
    } catch (err) {
      showToast({ style: Toast.Style.Failure, title: t('toast.restartExplorerFailed'), message: errorText(err) })
    }
  }

  async function copyText(text: string, successTitle: string) {
    try {
      await Clipboard.copy(text)
      showToast({ style: Toast.Style.Success, title: successTitle, message: text })
    } catch (err) {
      showToast({ style: Toast.Style.Failure, title: t('toast.copyFailed'), message: errorText(err) })
    }
  }

  const filtered = filterContextMenuEntries(entries, searchText, filterMode)
  const query = searchText.trim().toLowerCase()
  const showWin11Row = win11Classic !== null && filterMode === 'all' && (!query || WIN11_ROW_KEYWORDS.includes(query))

  return List({
    navigationTitle: t('nav.title'),
    searchBarPlaceholder: t('search.placeholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading,
    searchBarAccessory: List.Dropdown({
      tooltip: t('filter.tooltip'),
      value: filterMode,
      onChange: (val: string) => setFilterMode(val as ContextMenuFilterMode),
      children: [
        List.Dropdown.Item({ title: t('filter.all'), value: 'all' }),
        List.Dropdown.Item({ title: t('filter.shell'), value: 'shell' }),
        List.Dropdown.Item({ title: t('filter.shellex'), value: 'shellex' }),
        List.Dropdown.Item({ title: t('filter.packaged'), value: 'packaged' }),
        List.Dropdown.Item({ title: t('filter.file'), value: 'file' }),
        List.Dropdown.Item({ title: t('filter.directory'), value: 'directory' }),
        List.Dropdown.Item({ title: t('filter.background'), value: 'background' }),
        List.Dropdown.Item({ title: t('filter.disabled'), value: 'disabled' })
      ]
    }),
    filterBar: {
      summaryText: buildSummaryText({
        entries,
        scanError,
        isLoading,
        truncatedLocations,
        isAdmin,
        privilegedServiceReady
      }),
      actions: [
        {
          id: 'rescan-reg',
          label: isLoading ? t('filterBar.scanning') : t('action.rescan'),
          title: t('action.rescan'),
          style: 'secondary',
          disabled: isLoading,
          onAction: () => void refreshEntries(true)
        }
      ]
    },
    children: [
      scanError ? scanErrorSection(scanError, entries.length > 0, () => refreshEntries(true)) : null,
      showWin11Row ? win11Section(win11Classic, handleSwitchWin11, handleRestartExplorer) : null,
      List.Section({
        title: t('section.entries', { count: filtered.length }),
        subtitle: t('section.entriesSubtitle'),
        children: filtered.map((item) => entryItem(item, handleToggleEntry, copyText))
      })
    ].filter(Boolean)
  })
}

export default ContextMenuCommand
