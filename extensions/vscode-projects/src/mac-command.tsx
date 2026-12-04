import React, {
  Action, ActionPanel, Form, Icon, List, LocalStorage, Toast, showToast,
  useEffect, useLocale, useNavigation, useRef, useState, getLocale
} from '@ztools/declarative-ui'
import {
  addCustomScanDir, cancelMacProjects, CUSTOM_SCAN_DIRS_STORAGE_KEY, describeOpenError,
  filterMacProjects, mergeProjectsWithCustom, normalizeCustomScanDirs, normalizePinnedProjectIds,
  normalizeProjectPath, openMacProject, openPathInSystem, openProjectWithOtherEditor, OTHER_EDITORS,
  PINNED_PROJECTS_STORAGE_KEY, projectOperationId, removeCustomScanDir, revealMacProjectInFolder,
  scanCustomScanDirs, scanMacProjects, selectCustomScanFolder, sortProjectsWithPinned,
  togglePinnedProjectId, type MacProject, type MacProjectsReport, type OtherEditorId
} from './mac-service.js'
import { t } from './i18n.js'

function AddCustomScanDirForm({ onAdd }: { onAdd: (dirPath: string) => Promise<boolean> }) {
  useLocale()
  const { pop } = useNavigation()
  const [dirPath, setDirPath] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const submitting = useRef(false)

  const handleSubmit = async (values: Record<string, unknown>) => {
    const raw = typeof values.dirPath === 'string' && values.dirPath ? values.dirPath : dirPath
    const trimmed = raw.trim()
    if (!trimmed || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed)) {
      setError(t('scanDirsPathEmpty'))
      await showToast({ style: Toast.Style.Failure, title: t('scanDirsPathEmpty') })
      return
    }
    if (submitting.current) return
    submitting.current = true
    try {
      const ok = await onAdd(trimmed)
      if (ok) pop()
    } finally {
      submitting.current = false
    }
  }

  return (
    <Form
      navigationTitle={t('scanDirsFormTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('scanDirsSave')} icon={Icon.Check} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="dirPath"
        title={t('scanDirsFieldPath')}
        placeholder={t('scanDirsFieldPlaceholder')}
        value={dirPath}
        error={error}
        autoFocus
        onChange={val => {
          setDirPath(val)
          if (error) setError(undefined)
        }}
      />
    </Form>
  )
}

function CustomScanDirsView({
  initialDirs,
  unauthorizedDirs = [],
  onChange
}: {
  initialDirs: string[]
  unauthorizedDirs?: string[]
  onChange: (nextDirs: string[]) => void
}) {
  useLocale()
  const { push } = useNavigation()
  const [dirs, setDirs] = useState<string[]>(initialDirs)
  const [unauthNormSet, setUnauthNormSet] = useState<Set<string>>(() => new Set(unauthorizedDirs.map(d => normalizeProjectPath(d) || d)))
  const [query, setQuery] = useState('')
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const persistDir = async (dirPath: string): Promise<boolean> => {
    const { next, added } = addCustomScanDir(dirs, dirPath)
    if (!added) {
      await showToast({ style: Toast.Style.Failure, title: t('scanDirsAlreadyExists'), message: dirPath })
      return false
    }
    try {
      await LocalStorage.setItem(CUSTOM_SCAN_DIRS_STORAGE_KEY, next)
      if (alive.current) {
        setDirs(next)
        onChange(next)
        await showToast({ style: Toast.Style.Success, title: t('scanDirsAdded'), message: dirPath })
      }
      return true
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsSaveFailed'), message: e instanceof Error ? e.message : String(e) })
      }
      return false
    }
  }

  const pickFolder = async () => {
    try {
      const folderPath = await selectCustomScanFolder(t('scanDirsFormTitle'))
      if (!folderPath || !alive.current) return
      await persistDir(folderPath)
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsSaveFailed'), message: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  const reauthorizeDir = async (dirPath: string) => {
    try {
      const folderPath = await selectCustomScanFolder(t('scanDirsReauthDialogTitle'), dirPath)
      if (!folderPath || !alive.current) return
      const oldNorm = normalizeProjectPath(dirPath) || dirPath
      const nextNorm = normalizeProjectPath(folderPath) || folderPath
      let nextDirs = dirs
      if (oldNorm !== nextNorm) {
        const replaced = dirs.map(d => ((normalizeProjectPath(d) || d) === oldNorm ? folderPath : d))
        nextDirs = normalizeCustomScanDirs(replaced)
        await LocalStorage.setItem(CUSTOM_SCAN_DIRS_STORAGE_KEY, nextDirs)
      }
      if (alive.current) {
        setDirs(nextDirs)
        setUnauthNormSet(prev => {
          const nextSet = new Set(prev)
          nextSet.delete(oldNorm)
          nextSet.delete(nextNorm)
          return nextSet
        })
        onChange(nextDirs)
        await showToast({ style: Toast.Style.Success, title: t('scanDirsReauthSuccess'), message: folderPath })
      }
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsReauthFailed'), message: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  const removeDir = async (dirPath: string) => {
    const next = removeCustomScanDir(dirs, dirPath)
    try {
      await LocalStorage.setItem(CUSTOM_SCAN_DIRS_STORAGE_KEY, next)
      if (alive.current) {
        const oldNorm = normalizeProjectPath(dirPath) || dirPath
        setDirs(next)
        setUnauthNormSet(prev => {
          const nextSet = new Set(prev)
          nextSet.delete(oldNorm)
          return nextSet
        })
        onChange(next)
        await showToast({ style: Toast.Style.Success, title: t('scanDirsRemoved'), message: dirPath })
      }
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsSaveFailed'), message: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  const q = query.trim().toLowerCase()
  const filtered = q ? dirs.filter(d => d.toLowerCase().includes(q)) : dirs

  const globalActions = (
    <ActionPanel>
      <Action title={t('scanDirsAddPicker')} icon={Icon.Folder} onAction={pickFolder} />
      <Action title={t('scanDirsAddManual')} icon={Icon.Plus} shortcut={{ modifiers: ['ctrl'], key: 'n' }} onAction={() => push(<AddCustomScanDirForm onAdd={persistDir} />)} />
    </ActionPanel>
  )

  return (
    <List
      isShowingDetail={false}
      navigationTitle={t('scanDirsNavTitle')}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder={t('scanDirsSearchPlaceholder')}
      filterBar={{
        summaryText: t('scanDirsSummary', { count: dirs.length }),
        actions: [
          { id: 'pick-dir', title: t('scanDirsAddPicker'), icon: Icon.Folder, onAction: pickFolder },
          { id: 'manual-dir', title: t('scanDirsAddManual'), icon: Icon.Plus, onAction: () => push(<AddCustomScanDirForm onAdd={persistDir} />) }
        ]
      }}
      actions={globalActions}
    >
      {filtered.map(dir => {
        const needsReauth = unauthNormSet.has(normalizeProjectPath(dir) || dir)
        return (
          <List.Item
            key={dir}
            id={`custom-dir:${dir}`}
            title={dir}
            subtitle={needsReauth ? t('scanDirsReauthItemSub') : undefined}
            icon={Icon.Folder}
            accessories={[
              ...(needsReauth ? [{ tag: t('tagNeedsReauth') }] : []),
              { tag: t('tagCustomDir') }
            ]}
            actions={
              <ActionPanel>
                {needsReauth && (
                  <Action title={t('actionReauthorizeDir')} icon={Icon.Folder} onAction={() => reauthorizeDir(dir)} />
                )}
                <Action title={t('scanDirsRemove')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => removeDir(dir)} />
                {!needsReauth && (
                  <Action title={t('actionReauthorizeDir')} icon={Icon.Folder} onAction={() => reauthorizeDir(dir)} />
                )}
                <Action.CopyToClipboard title={t('actionCopyPath')} content={dir} shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }} />
              </ActionPanel>
            }
          />
        )
      })}
      {!filtered.length && (
        <List.EmptyView
          title={t('scanDirsEmptyTitle')}
          description={t('scanDirsEmptySub')}
          icon={Icon.Folder}
        />
      )}
    </List>
  )
}

export default function MacProjectsCommand({ featureCode, platform = 'macos' }: { featureCode?: string; platform?: 'macos' | 'windows' }) {
  useLocale()
  const { push } = useNavigation()
  const [report, setReport] = useState<MacProjectsReport | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [query, setQuery] = useState(''), [family, setFamily] = useState(featureCode === 'projects-vscode-cursor' ? 'vsc' : featureCode === 'projects-jetbrains' ? 'jetbrains' : 'all'), [hideMissing, setHideMissing] = useState(false)
  const [pinnedIds, setPinnedIds] = useState<string[]>([])
  const [customDirs, setCustomDirs] = useState<string[]>([])
  const [customProjects, setCustomProjects] = useState<MacProject[]>([])
  const [customWarnings, setCustomWarnings] = useState<string[]>([])
  const [unauthorizedCustomDirs, setUnauthorizedCustomDirs] = useState<string[]>([])
  const customDirsRef = useRef<string[]>([])
  const alive = useRef(true), guard = useRef(false), pending = useRef<string | null>(null), pendingAction = useRef<'scan' | 'open' | null>(null), cancelled = useRef(false)

  const refreshCustomProjects = async (dirs: readonly string[]) => {
    const res = await scanCustomScanDirs(dirs)
    if (alive.current) {
      setCustomProjects(res.projects)
      setCustomWarnings(res.warnings)
      setUnauthorizedCustomDirs(res.unauthorizedDirs)
    }
  }

  const scan = async (dirsOverride?: readonly string[]) => {
    if (guard.current) return
    guard.current = true; cancelled.current = false; setBusy(true); setError('')
    const operationId = projectOperationId(); pending.current = operationId; pendingAction.current = 'scan'
    const dirsToScan = dirsOverride ?? customDirsRef.current
    try {
      const [data, customRes] = await Promise.all([
        scanMacProjects(operationId),
        scanCustomScanDirs(dirsToScan)
      ])
      if (alive.current && !cancelled.current) {
        setReport(data)
        setCustomProjects(customRes.projects)
        setCustomWarnings(customRes.warnings)
        setUnauthorizedCustomDirs(customRes.unauthorizedDirs)
      }
    } catch (e) {
      if (alive.current && !cancelled.current) {
        setReport(null)
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      pending.current = null; pendingAction.current = null; guard.current = false; if (alive.current) setBusy(false)
    }
  }

  const stop = async () => {
    cancelled.current = true
    const message = pendingAction.current === 'scan' ? t('statusScanStopped') : t('statusOpenCancelled')
    try { if (pending.current) await cancelMacProjects(pending.current); if (alive.current) { if (pendingAction.current === 'scan') setReport(null); setError(message) } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)) }
  }

  useEffect(() => {
    alive.current = true
    void LocalStorage.getItem(PINNED_PROJECTS_STORAGE_KEY)
      .then(raw => { if (alive.current) setPinnedIds(normalizePinnedProjectIds(raw)) })
      .catch(() => { if (alive.current) setPinnedIds([]) })
    void LocalStorage.getItem(CUSTOM_SCAN_DIRS_STORAGE_KEY)
      .then(raw => {
        const dirs = normalizeCustomScanDirs(raw)
        customDirsRef.current = dirs
        if (alive.current) setCustomDirs(dirs)
        void scan(dirs)
      })
      .catch(() => {
        customDirsRef.current = []
        if (alive.current) setCustomDirs([])
        void scan([])
      })
    return () => { alive.current = false; cancelled.current = true; if (pending.current) void cancelMacProjects(pending.current).catch(e => console.error('Stop project scan failed', e)) }
  }, [])

  const open = async (item: MacProject, action: 'open' | 'terminal') => {
    if (guard.current) return
    // 扫描时已确认路径不存在：直接如实提示，不再向系统发送注定失败的打开请求
    if (item.pathState === 'missing') { await showToast({ style: Toast.Style.Failure, title: t('toastPathMissingTitle'), message: t('toastPathMissingMsg', { path: item.path }) }); return }
    if (item.isCustom) {
      try {
        await openPathInSystem(item.path)
        if (alive.current) await showToast({ style: Toast.Style.Success, title: platform === 'macos' ? t('toastRevealedFinder') : t('toastRevealedExplorer'), message: item.path })
      } catch (e) {
        if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastOpenFailed'), message: describeOpenError(e, item) })
      }
      return
    }
    guard.current = true; cancelled.current = false; pending.current = item.id; pendingAction.current = 'open'; setBusy(true); setError('')
    try { await openMacProject(item, action); if (alive.current && !cancelled.current) await showToast({ style: Toast.Style.Success, title: action === 'open' ? t('toastOpenedEditor', { editor: item.editorName }) : t('toastOpenedTerminal') }) }
    catch (e) { if (alive.current && !cancelled.current) await showToast({ style: Toast.Style.Failure, title: t('toastOpenFailed'), message: describeOpenError(e, item) }) }
    finally { if (pending.current === item.id) { pending.current = null; pendingAction.current = null }; guard.current = false; if (alive.current) setBusy(false) }
  }

  const openWithOther = async (item: MacProject, targetEditor: OtherEditorId) => {
    if (guard.current) return
    if (item.pathState === 'missing') {
      await showToast({ style: Toast.Style.Failure, title: t('toastPathMissingTitle'), message: t('toastPathMissingMsg', { path: item.path }) })
      return
    }
    guard.current = true; cancelled.current = false; pending.current = item.id; pendingAction.current = 'open'; setBusy(true); setError('')
    try {
      const outcome = await openProjectWithOtherEditor(item, targetEditor, report?.projects || [])
      if (alive.current && !cancelled.current) {
        if (outcome.mode === 'launched') {
          await showToast({ style: Toast.Style.Success, title: t('toastOpenedEditor', { editor: outcome.editorName }) })
        } else {
          await showToast({
            style: Toast.Style.Success,
            title: t('toastCopiedEditorCmdTitle', { editor: outcome.editorName }),
            message: t('toastCopiedEditorCmdMsg', { editor: outcome.editorName, cmd: outcome.command })
          })
        }
      }
    } catch (e) {
      if (alive.current && !cancelled.current) {
        await showToast({ style: Toast.Style.Failure, title: t('toastOpenFailed'), message: describeOpenError(e, item) })
      }
    } finally {
      if (pending.current === item.id) { pending.current = null; pendingAction.current = null }
      guard.current = false
      if (alive.current) setBusy(false)
    }
  }

  const reveal = async (item: MacProject) => {
    if (item.pathState === 'missing') { await showToast({ style: Toast.Style.Failure, title: t('toastPathMissingTitle'), message: t('toastPathMissingMsg', { path: item.path }) }); return }
    try {
      await revealMacProjectInFolder(item)
      if (alive.current) await showToast({ style: Toast.Style.Success, title: platform === 'macos' ? t('toastRevealedFinder') : t('toastRevealedExplorer'), message: item.path })
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastRevealFailed'), message: describeOpenError(e, item) })
    }
  }

  const togglePin = async (item: MacProject) => {
    const { next, pinned } = togglePinnedProjectId(pinnedIds, item.id)
    try {
      await LocalStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, next)
      if (alive.current) {
        setPinnedIds(next)
        await showToast({ style: Toast.Style.Success, title: pinned ? t('toastPinned') : t('toastUnpinned'), message: item.name })
      }
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastPinSaveFailed'), message: e instanceof Error ? e.message : String(e) })
    }
  }

  const reauthorizeCustomDir = async (dirPath: string) => {
    try {
      const folderPath = await selectCustomScanFolder(t('scanDirsReauthDialogTitle'), dirPath)
      if (!folderPath || !alive.current) return
      const currentDirs = customDirsRef.current
      const oldNorm = normalizeProjectPath(dirPath) || dirPath
      const nextNorm = normalizeProjectPath(folderPath) || folderPath
      let nextDirs = currentDirs
      if (oldNorm !== nextNorm) {
        const replaced = currentDirs.map(d => ((normalizeProjectPath(d) || d) === oldNorm ? folderPath : d))
        nextDirs = normalizeCustomScanDirs(replaced)
        await LocalStorage.setItem(CUSTOM_SCAN_DIRS_STORAGE_KEY, nextDirs)
        customDirsRef.current = nextDirs
        if (alive.current) setCustomDirs(nextDirs)
      }
      if (alive.current) {
        await showToast({ style: Toast.Style.Success, title: t('scanDirsReauthSuccess'), message: folderPath })
        await refreshCustomProjects(nextDirs)
      }
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsReauthFailed'), message: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  const removeCustomDirFromMain = async (dirPath: string) => {
    const nextDirs = removeCustomScanDir(customDirsRef.current, dirPath)
    try {
      await LocalStorage.setItem(CUSTOM_SCAN_DIRS_STORAGE_KEY, nextDirs)
      customDirsRef.current = nextDirs
      if (alive.current) {
        setCustomDirs(nextDirs)
        await showToast({ style: Toast.Style.Success, title: t('scanDirsRemoved'), message: dirPath })
        await refreshCustomProjects(nextDirs)
      }
    } catch (e) {
      if (alive.current) {
        await showToast({ style: Toast.Style.Failure, title: t('scanDirsSaveFailed'), message: e instanceof Error ? e.message : String(e) })
      }
    }
  }

  const openManageScanDirs = () => {
    push(
      <CustomScanDirsView
        initialDirs={customDirs}
        unauthorizedDirs={unauthorizedCustomDirs}
        onChange={nextDirs => {
          customDirsRef.current = nextDirs
          if (alive.current) {
            setCustomDirs(nextDirs)
            void refreshCustomProjects(nextDirs)
          }
        }}
      />
    )
  }

  const pinnedSet = new Set(pinnedIds)
  const mergedProjects = mergeProjectsWithCustom(report?.projects || [], customProjects)
  const rows = sortProjectsWithPinned(filterMacProjects(mergedProjects, query, family, hideMissing), pinnedIds)
  const allWarnings = [...(report?.warnings || []), ...customWarnings]
  const revealTitle = platform === 'macos' ? t('actionRevealInFinder') : t('actionRevealInExplorer')
  const manageScanDirsTitle = customDirs.length > 0
    ? t('actionManageScanDirsCount', { count: customDirs.length })
    : t('actionManageScanDirs')

  const globalActions = (
    <ActionPanel>
      <Action title={t('actionRescan')} icon={Icon.ArrowClockwise} onAction={() => scan()} />
      <Action title={manageScanDirsTitle} icon={Icon.Folder} onAction={openManageScanDirs} />
      <Action title={hideMissing ? t('actionShowMissing') : t('actionHideMissing')} icon={Icon.Eye} onAction={() => setHideMissing(!hideMissing)} />
    </ActionPanel>
  )

  return <List isShowingDetail={false} isLoading={busy} searchText={query} onSearchTextChange={setQuery} searchBarPlaceholder={t('searchPlaceholder')}
    searchBarAccessory={<List.Dropdown value={family} tooltip={t('filterTooltip')} onChange={setFamily}><List.Dropdown.Item title={t('filterAll')} value="all" /><List.Dropdown.Item title="VS Code / Cursor / Trae / Windsurf" value="vsc" /><List.Dropdown.Item title="JetBrains" value="jetbrains" /></List.Dropdown>}
    filterBar={{
      summaryText: busy ? (pendingAction.current === 'scan' ? t('summaryScanning') : t('summaryOpening')) : error || t('summaryReady', { count: rows.length, sources: (report?.sourcesRead || 0) + customDirs.length, skipped: report?.skippedRemote ? t('summarySkippedRemote', { count: report.skippedRemote }) : '' }),
      actions: [
        ...(!busy && !rows.length ? [] : [{ id: 'scan', title: busy ? (pendingAction.current === 'scan' ? t('actionStopScan') : t('actionCancelOpen')) : t('actionRescan'), onAction: () => busy ? stop() : scan() }]),
        { id: 'custom-dirs', title: manageScanDirsTitle, icon: Icon.Folder, onAction: openManageScanDirs }
      ]
    }}
    actions={globalActions}>
    {rows.map(item => {
      const isPinned = pinnedSet.has(item.id)
      const otherEditorOptions = OTHER_EDITORS.filter(opt => item.isCustom || !opt.matchEditors.includes(item.editor))
      return <List.Item key={item.id} id={item.id} title={item.name} subtitle={item.path} icon={isPinned ? Icon.Pin : Icon.Folder} accessories={[
        ...(isPinned ? [{ tag: t('tagPinned') }] : []),
        { tag: item.editorName }, ...(item.gitBranch ? [{ text: item.gitBranch }] : []),
        ...(item.pathState === 'available' ? [] : [{ tag: item.pathState === 'missing' ? t('tagPathMissing') : t('tagPathUnreadable') }]),
        ...(item.lastOpenedMs ? [{ text: new Date(item.lastOpenedMs).toLocaleDateString(getLocale()) }] : [])
      ]} actions={<ActionPanel>
        {item.isCustom
          ? <Action title={t('actionOpenFolder')} icon={Icon.Folder} onAction={() => open(item, 'open')} />
          : <Action title={t('actionOpenWithEditor', { editor: item.editorName })} onAction={() => open(item, 'open')} />}
        {item.isCustom
          ? <Action title={revealTitle} icon={Icon.Folder} shortcut={{ modifiers: ['ctrl'], key: 'return' }} onAction={() => reveal(item)} />
          : <Action title={t('actionOpenInTerminal')} shortcut={{ modifiers: ['ctrl'], key: 'return' }} onAction={() => open(item, 'terminal')} />}
        <ActionPanel.Submenu title={t('actionOpenWithOther')} icon={Icon.AppWindow}>
          {otherEditorOptions.map(opt => (
            <Action
              key={opt.id}
              title={t('actionOpenWithSpecific', { editor: opt.name })}
              icon={Icon.Code}
              onAction={() => openWithOther(item, opt.id)}
            />
          ))}
        </ActionPanel.Submenu>
        {!item.isCustom && <Action title={revealTitle} icon={Icon.Folder} shortcut={{ modifiers: ['ctrl'], key: 'o' }} onAction={() => reveal(item)} />}
        <Action title={isPinned ? t('actionUnpinProject') : t('actionPinProject')} icon={Icon.Pin} shortcut={{ modifiers: ['ctrl'], key: 'p' }} onAction={() => togglePin(item)} />
        <Action.CopyToClipboard title={t('actionCopyPath')} content={item.path} shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }} />
        {item.gitBranch && <Action.CopyToClipboard title={t('actionCopyBranch')} content={item.gitBranch} shortcut={{ modifiers: ['ctrl', 'shift'], key: 'b' }} />}
        <Action title={hideMissing ? t('actionShowMissing') : t('actionHideMissing')} icon={Icon.Eye} onAction={() => setHideMissing(!hideMissing)} />
      </ActionPanel>} />
    })}
    {!rows.length && !busy && !unauthorizedCustomDirs.length && <List.Item id="empty" title={error || (mergedProjects.length ? t('emptyNoMatch') : t('emptyNoHistory'))} subtitle={error ? t('emptyErrorSub') : t('emptyDefaultSub')}
      actions={<ActionPanel>
        <Action title={t('actionRescan')} icon={Icon.ArrowClockwise} onAction={() => scan()} />
        <Action title={manageScanDirsTitle} icon={Icon.Folder} onAction={openManageScanDirs} />
      </ActionPanel>} />}
    {unauthorizedCustomDirs.map((dir, index) => (
      <List.Item
        key={`unauth-${dir}`}
        id={`unauthorized-dir-${index}`}
        title={t('scanDirsReauthItemTitle', { dir })}
        subtitle={t('scanDirsReauthItemSub')}
        icon={Icon.Folder}
        accessories={[{ tag: t('tagNeedsReauth') }]}
        actions={
          <ActionPanel>
            <Action title={t('actionReauthorizeDir')} icon={Icon.Folder} onAction={() => reauthorizeCustomDir(dir)} />
            <Action title={t('scanDirsRemove')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => removeCustomDirFromMain(dir)} />
            <Action title={manageScanDirsTitle} icon={Icon.Folder} onAction={openManageScanDirs} />
          </ActionPanel>
        }
      />
    ))}
    {allWarnings.map((warning, index) => <List.Item key={index} id={`warning-${index}`} title={t('warningPartialHistory')} subtitle={warning} />)}
  </List>
}
