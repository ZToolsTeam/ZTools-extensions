/**
 * 配置快照备份（布局三：左侧显式路径授权与安全策略工作台 + 右侧授权源 / 恢复冲突 Diff 列表）
 *
 * - 支持 Windows / macOS 双端零外部依赖
 * - 备份模式：经 window_show_open_dialog 显式授权文件/目录与输出目录，默认硬排除私钥与敏感凭据，拒绝 hosts 等特权文件
 * - 恢复模式：经 archive.list 校验路径穿越并展示同名冲突 diff，覆盖前备份原文件，失败自动回滚
 */
import {
  Action,
  ActionPanel,
  FilterBar,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useRef,
  useState
} from '@ztools/declarative-ui'
import {
  buildAuthorizedSources,
  createExplicitBackupSnapshot,
  ensureBackupEngines,
  formatBytes,
  openBackupLocation,
  openDialogSelectPaths,
  openDirectoryPath,
  pickOutputDirectoryDialog,
  previewRestoreSnapshot,
  probeBackupCapabilities,
  restoreBackupSnapshot,
  type AuthorizedBackupSource,
  type RestorePreviewResult,
  type ToolCapabilityStatus
} from './logic.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

type BackupWorkflowMode = 'backup' | 'restore'

export function SystemBackupCommand() {
  useLocale()
  const [mode, setMode] = useState<BackupWorkflowMode>('backup')
  const [searchText, setSearchText] = useState('')
  const [sources, setSources] = useState<AuthorizedBackupSource[]>([])
  const [outputDir, setOutputDir] = useState('')
  const [includeSensitiveConfirmed, setIncludeSensitiveConfirmed] = useState(false)

  const [snapshotArchivePath, setSnapshotArchivePath] = useState('')
  const [restoreTargetDir, setRestoreTargetDir] = useState('')
  const [restorePreview, setRestorePreview] = useState<RestorePreviewResult | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [engineStatus, setEngineStatus] = useState<ToolCapabilityStatus>('ready')
  const mountedRef = useRef(true)

  async function refreshCapabilities() {
    const cap = await probeBackupCapabilities()
    if (!mountedRef.current) return
    setEngineStatus(cap.status)
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function handleEnsureEngines(): Promise<boolean> {
    setIsBusy(true)
    try {
      const res = await ensureBackupEngines()
      if (!mountedRef.current) return false
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastEnsureEnginesOk') : t('toastEnsureEnginesFail'),
        message: res.ok ? undefined : res.error
      })
      await refreshCapabilities()
      return res.ok
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function handleSelectBackupSources(directories: boolean) {
    const picked = await openDialogSelectPaths({
      title: directories ? t('actionAddDirs') : t('actionAddFiles'),
      properties: directories ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
    })
    if (picked.error) {
      await showToast({ style: Toast.Style.Failure, title: t('errPickSourcesFailed'), message: resolveErrorMessage(picked, '') || undefined })
      return
    }
    if (picked.canceled || picked.paths.length === 0) return
    const { accepted, blockedPrivileged } = buildAuthorizedSources(picked.paths)
    if (blockedPrivileged.length > 0) {
      await showToast({ style: Toast.Style.Failure, title: t('toastPrivilegedBlocked'), message: blockedPrivileged.join(', ') })
    }
    if (accepted.length > 0) {
      setSources((prev) => {
        const map = new Map(prev.map((item) => [item.id, item]))
        for (const item of accepted) map.set(item.id, item)
        return [...map.values()]
      })
      await showToast({ style: Toast.Style.Success, title: t('toastSourcesAdded', { count: accepted.length }) })
    }
  }

  async function handleChooseOutputDir() {
    const picked = await pickOutputDirectoryDialog({
      title: t('actionChooseOutputDir'),
      ...(outputDir ? { defaultPath: outputDir } : {})
    })
    if (picked.canceled || !picked.directoryPath) return
    setOutputDir(picked.directoryPath)
  }

  async function handleToggleSensitivePolicy(val: string) {
    if (val === 'exclude') {
      setIncludeSensitiveConfirmed(false)
      return
    }
    const confirmed = await confirmAlert({
      title: t('confirmSensitiveTitle'),
      message: t('confirmSensitiveMessage'),
      primaryAction: { title: t('confirmSensitivePrimary'), style: 'destructive' }
    })
    setIncludeSensitiveConfirmed(Boolean(confirmed))
  }

  async function handleCreateSnapshot() {
    if (engineStatus === 'needs_provisioning') {
      const ready = await handleEnsureEngines()
      if (!ready) return
    }
    setIsBusy(true)
    try {
      const res = await createExplicitBackupSnapshot(
        sources.map((s) => s.path),
        outputDir,
        { includeSensitiveConfirmed }
      )
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastCreatedOk') : t('toastCreatedFail'),
        message: res.message
      })
    } finally {
      setIsBusy(false)
    }
  }

  async function refreshRestorePreview(archivePath: string, targetDir: string) {
    if (!archivePath || !targetDir) return
    if (engineStatus === 'needs_provisioning') {
      const ready = await handleEnsureEngines()
      if (!ready) return
    }
    setIsBusy(true)
    try {
      const res = await previewRestoreSnapshot(archivePath, targetDir)
      setRestorePreview(res)
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastPreviewOk') : t('toastPreviewFail'),
        message: res.ok
          ? t('toastPreviewMsg', { total: res.entries.length, added: res.newFiles.length, conflicts: res.conflicts.length })
          : res.error
      })
    } finally {
      setIsBusy(false)
    }
  }

  async function handlePickSnapshotArchive() {
    const picked = await openDialogSelectPaths({
      title: t('actionPickSnapshot'),
      properties: ['openFile'],
      filters: [{ name: 'ZIP Snapshot', extensions: ['zip'] }]
    })
    if (picked.canceled || !picked.paths[0]) return
    const nextArchive = picked.paths[0]
    setSnapshotArchivePath(nextArchive)
    if (restoreTargetDir) {
      await refreshRestorePreview(nextArchive, restoreTargetDir)
    }
  }

  async function handleChooseRestoreDir() {
    const picked = await pickOutputDirectoryDialog({
      title: t('actionChooseRestoreDir'),
      ...(restoreTargetDir ? { defaultPath: restoreTargetDir } : {})
    })
    if (picked.canceled || !picked.directoryPath) return
    const nextDir = picked.directoryPath
    setRestoreTargetDir(nextDir)
    if (snapshotArchivePath) {
      await refreshRestorePreview(snapshotArchivePath, nextDir)
    }
  }

  async function handleExecuteRestore() {
    if (engineStatus === 'needs_provisioning') {
      const ready = await handleEnsureEngines()
      if (!ready) return
    }
    const conflictsCount = restorePreview?.conflicts.length ?? 0
    if (conflictsCount > 0) {
      const ok = await confirmAlert({
        title: t('confirmRestoreTitle', { conflicts: conflictsCount }),
        message: t('confirmRestoreMessage', { conflicts: conflictsCount }),
        primaryAction: { title: t('confirmRestorePrimary'), style: 'destructive' }
      })
      if (!ok) return
    }
    setIsBusy(true)
    try {
      const res = await restoreBackupSnapshot(snapshotArchivePath, restoreTargetDir)
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastRestoreOk') : t('toastRestoreFail'),
        message: res.message
      })
      if (res.ok) {
        await refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
      }
    } finally {
      setIsBusy(false)
    }
  }

  const q = searchText.trim().toLowerCase()
  const sensitiveCount = sources.filter((s) => s.isSensitive).length
  const visibleSources = sources.filter((s) => !q || s.name.toLowerCase().includes(q) || s.path.toLowerCase().includes(q))
  const visibleDiffs = (restorePreview?.entries ?? []).filter((e) => !q || e.entryPath.toLowerCase().includes(q) || e.targetPath.toLowerCase().includes(q))

  const backupItems = visibleSources.map((src) =>
    List.Item({
      id: src.id,
      title: src.name,
      subtitle: src.path,
      icon: { source: src.isSensitive ? Icon.Shield : Icon.Document },
      accessories: [
        {
          tag: src.isSensitive
            ? includeSensitiveConfirmed
              ? t('tagSensitiveAllowed')
              : t('tagSensitiveExcluded')
            : t('tagNormalSource')
        }
      ],
      actions: ActionPanel({
        title: src.name,
        children: [
          Action({ title: t('actionCreateSnapshot', { count: sources.length }), icon: Icon.Download, onAction: handleCreateSnapshot }),
          Action({ title: t('actionRevealInFolder'), icon: Icon.Folder, onAction: () => { void openBackupLocation(src.path) } }),
          Action({
            title: t('actionRemoveSource'),
            icon: Icon.Trash,
            onAction: () => setSources((prev) => prev.filter((item) => item.id !== src.id))
          }),
          Action({ title: t('actionClearSources'), icon: Icon.Trash, onAction: () => setSources([]) })
        ]
      })
    })
  )

  const restoreItems = visibleDiffs.map((entry) =>
    List.Item({
      id: `diff:${entry.entryPath}`,
      title: entry.entryPath,
      subtitle: entry.targetPath,
      icon: { source: entry.isConflict ? Icon.ExclamationMark : Icon.Document },
      accessories: [
        { tag: entry.isConflict ? t('tagConflictOverwrite') : t('tagNewFile') },
        { text: formatBytes(entry.sizeBytes) }
      ],
      actions: ActionPanel({
        title: entry.entryPath,
        children: [
          Action({ title: t('actionExecuteRestore'), icon: Icon.Download, onAction: handleExecuteRestore }),
          Action({ title: t('actionPreviewRestore'), icon: Icon.Repeat, onAction: () => refreshRestorePreview(snapshotArchivePath, restoreTargetDir) }),
          Action({ title: t('actionOpenDir'), icon: Icon.Folder, onAction: () => { void openDirectoryPath(restoreTargetDir) } })
        ]
      })
    })
  )

  const backupGuideItems =
    sources.length === 0
      ? [
          List.Item({
            id: 'guide-add-dirs',
            title: t('actionAddDirs'),
            subtitle: t('guideAddDirsSubtitle'),
            icon: { source: Icon.Folder },
            accessories: [{ tag: t('tagNotConfigured') }],
            actions: ActionPanel({
              title: t('actionAddDirs'),
              children: [
                Action({ title: t('actionAddDirs'), icon: Icon.Folder, onAction: () => handleSelectBackupSources(true) })
              ]
            })
          }),
          List.Item({
            id: 'guide-add-files',
            title: t('actionAddFiles'),
            subtitle: t('guideAddFilesSubtitle'),
            icon: { source: Icon.Document },
            accessories: [{ tag: t('tagNotConfigured') }],
            actions: ActionPanel({
              title: t('actionAddFiles'),
              children: [
                Action({ title: t('actionAddFiles'), icon: Icon.Plus, onAction: () => handleSelectBackupSources(false) })
              ]
            })
          }),
          List.Item({
            id: 'guide-choose-output',
            title: t('actionChooseOutputDir'),
            subtitle: outputDir ? t('guideConfiguredPath', { path: outputDir }) : t('guideChooseOutputSubtitle'),
            icon: { source: Icon.Folder },
            accessories: [{ tag: outputDir ? t('tagConfigured') : t('tagNotConfigured') }],
            actions: ActionPanel({
              title: t('actionChooseOutputDir'),
              children: [
                Action({ title: t('actionChooseOutputDir'), icon: Icon.Folder, onAction: handleChooseOutputDir })
              ]
            })
          })
        ]
      : []

  const restorePreviewEntries = restorePreview?.entries ?? []
  const restoreGuideItems =
    restorePreviewEntries.length === 0
      ? [
          ...(snapshotArchivePath && restoreTargetDir && restorePreview
            ? [
                List.Item({
                  id: 'guide-restore-status',
                  title: restorePreview.ok ? t('guideRestoreEmptyArchiveTitle') : t('guideRestoreCheckFailed'),
                  subtitle: restorePreview.ok
                    ? t('guideRestoreEmptyArchiveSubtitle')
                    : resolveErrorMessage(restorePreview, t('toastPreviewFail')),
                  icon: { source: restorePreview.ok ? Icon.Info : Icon.ExclamationMark },
                  accessories: [{ tag: restorePreview.ok ? t('tagEmptyArchive') : t('tagCheckBlocked') }],
                  actions: ActionPanel({
                    title: t('actionPreviewRestore'),
                    children: [
                      Action({ title: t('actionPickSnapshot'), icon: Icon.Document, onAction: handlePickSnapshotArchive }),
                      Action({
                        title: t('actionPreviewRestore'),
                        icon: Icon.ArrowClockwise,
                        onAction: () => refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
                      })
                    ]
                  })
                })
              ]
            : []),
          List.Item({
            id: 'guide-pick-snapshot',
            title: t('actionPickSnapshot'),
            subtitle: snapshotArchivePath
              ? t('guideConfiguredPath', { path: snapshotArchivePath })
              : t('guidePickSnapshotSubtitle'),
            icon: { source: Icon.Document },
            accessories: [{ tag: snapshotArchivePath ? t('tagConfigured') : t('tagNotConfigured') }],
            actions: ActionPanel({
              title: t('actionPickSnapshot'),
              children: [
                Action({ title: t('actionPickSnapshot'), icon: Icon.Document, onAction: handlePickSnapshotArchive })
              ]
            })
          }),
          List.Item({
            id: 'guide-choose-restore-dir',
            title: t('actionChooseRestoreDir'),
            subtitle: restoreTargetDir
              ? t('guideConfiguredPath', { path: restoreTargetDir })
              : t('guideChooseRestoreDirSubtitle'),
            icon: { source: Icon.Folder },
            accessories: [{ tag: restoreTargetDir ? t('tagConfigured') : t('tagNotConfigured') }],
            actions: ActionPanel({
              title: t('actionChooseRestoreDir'),
              children: [
                Action({ title: t('actionChooseRestoreDir'), icon: Icon.Folder, onAction: handleChooseRestoreDir })
              ]
            })
          })
        ]
      : []

  const activeItems =
    mode === 'backup'
      ? (sources.length === 0 ? backupGuideItems : backupItems)
      : (restorePreviewEntries.length === 0 ? restoreGuideItems : restoreItems)
  const conflictsCount = restorePreview?.conflicts.length ?? 0

  return List({
    navigationTitle: t('pluginTitle'),
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isBusy,
    filterBar: FilterBar({
      summaryText:
        mode === 'backup'
          ? t('summaryBackup', { count: sources.length, dir: outputDir || t('notSelected') })
          : t('summaryRestore', { total: restorePreview?.entries.length ?? 0, conflicts: conflictsCount }),
      actions:
        engineStatus === 'needs_provisioning'
          ? [
              {
                id: 'ensure-archive-engines',
                label: t('actionEnsureEngines'),
                title: t('actionEnsureEngines'),
                style: 'primary',
                onAction: () => {
                  void handleEnsureEngines()
                }
              },
              {
                id: 'add-dirs',
                label: t('actionAddDirs'),
                title: t('actionAddDirs'),
                style: 'secondary',
                onAction: () => {
                  void handleSelectBackupSources(true)
                }
              }
            ]
          : mode === 'backup'
          ? sources.length === 0
            ? [
                {
                  id: 'add-dirs',
                  label: t('actionAddDirs'),
                  title: t('actionAddDirs'),
                  style: 'primary',
                  onAction: () => {
                    void handleSelectBackupSources(true)
                  }
                },
                {
                  id: 'add-files',
                  label: t('actionAddFiles'),
                  title: t('actionAddFiles'),
                  style: 'secondary',
                  onAction: () => {
                    void handleSelectBackupSources(false)
                  }
                }
              ]
            : !outputDir
              ? [
                  {
                    id: 'choose-output-dir',
                    label: t('actionChooseOutputDir'),
                    title: t('actionChooseOutputDir'),
                    style: 'primary',
                    onAction: () => {
                      void handleChooseOutputDir()
                    }
                  },
                  {
                    id: 'add-dirs',
                    label: t('actionAddDirs'),
                    title: t('actionAddDirs'),
                    style: 'secondary',
                    onAction: () => {
                      void handleSelectBackupSources(true)
                    }
                  }
                ]
              : [
                  {
                    id: 'create-backup',
                    label: t('actionCreateSnapshot', { count: sources.length }),
                    title: t('actionCreateSnapshot', { count: sources.length }),
                    style: 'primary',
                    onAction: () => {
                      void handleCreateSnapshot()
                    }
                  },
                  {
                    id: 'open-output',
                    label: t('actionOpenDir'),
                    title: t('actionOpenDir'),
                    style: 'secondary',
                    onAction: () => {
                      void openDirectoryPath(outputDir)
                    }
                  }
                ]
          : !snapshotArchivePath
            ? [
                {
                  id: 'pick-snapshot',
                  label: t('actionPickSnapshot'),
                  title: t('actionPickSnapshot'),
                  style: 'primary',
                  onAction: () => {
                    void handlePickSnapshotArchive()
                  }
                },
                {
                  id: 'choose-restore-dir',
                  label: t('actionChooseRestoreDir'),
                  title: t('actionChooseRestoreDir'),
                  style: 'secondary',
                  onAction: () => {
                    void handleChooseRestoreDir()
                  }
                }
              ]
            : !restoreTargetDir
              ? [
                  {
                    id: 'choose-restore-dir',
                    label: t('actionChooseRestoreDir'),
                    title: t('actionChooseRestoreDir'),
                    style: 'primary',
                    onAction: () => {
                      void handleChooseRestoreDir()
                    }
                  },
                  {
                    id: 'pick-snapshot',
                    label: t('actionPickSnapshot'),
                    title: t('actionPickSnapshot'),
                    style: 'secondary',
                    onAction: () => {
                      void handlePickSnapshotArchive()
                    }
                  }
                ]
              : [
                  {
                    id: 'execute-restore',
                    label: t('actionExecuteRestore'),
                    title: t('actionExecuteRestore'),
                    style: 'primary',
                    onAction: () => {
                      void handleExecuteRestore()
                    }
                  },
                  {
                    id: 'rescan',
                    label: t('actionPreviewRestore'),
                    title: t('actionPreviewRestore'),
                    style: 'secondary',
                    onAction: () => {
                      void refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
                    }
                  }
                ]
    }),
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: [
        {
          id: 'bak-mode',
          label: t('wbModeLabel'),
          type: 'select',
          value: mode,
          onChange: (val: string) => {
            if (val === 'backup' || val === 'restore') setMode(val)
          },
          options: [
            { label: t('modeBackup'), value: 'backup' },
            { label: t('modeRestore'), value: 'restore' }
          ]
        },
        ...(mode === 'backup'
          ? [
              {
                id: 'bak-sources',
                label: t('wbSourcesLabel'),
                type: 'info' as const,
                value: sources.length > 0 ? t('wbSourcesValue', { count: sources.length }) : t('notSelected'),
                action: {
                  label: t('actionAddDirs'),
                  icon: Icon.Folder,
                  onAction: () => {
                    void handleSelectBackupSources(true)
                  }
                }
              },
              {
                id: 'bak-output-dir',
                label: t('metricOutputDir'),
                type: 'info' as const,
                value: outputDir || t('notSelected'),
                action: {
                  label: t('actionChooseOutputDir'),
                  icon: Icon.Folder,
                  onAction: () => {
                    void handleChooseOutputDir()
                  }
                }
              },
              {
                id: 'bak-sensitive-policy',
                label: t('wbSensitiveLabel'),
                type: 'select' as const,
                value: includeSensitiveConfirmed ? 'include' : 'exclude',
                onChange: (val: string) => {
                  void handleToggleSensitivePolicy(val)
                },
                options: [
                  { label: t('sensitiveExclude'), value: 'exclude' },
                  { label: t('sensitiveInclude'), value: 'include' }
                ]
              }
            ]
          : [
              {
                id: 'bak-snapshot-zip',
                label: t('wbSnapshotLabel'),
                type: 'info' as const,
                value: snapshotArchivePath || t('notSelected'),
                action: {
                  label: t('actionPickSnapshot'),
                  icon: Icon.Folder,
                  onAction: () => {
                    void handlePickSnapshotArchive()
                  }
                }
              },
              {
                id: 'bak-restore-dir',
                label: t('wbRestoreDirLabel'),
                type: 'info' as const,
                value: restoreTargetDir || t('notSelected'),
                action: {
                  label: t('actionChooseRestoreDir'),
                  icon: Icon.Folder,
                  onAction: () => {
                    void handleChooseRestoreDir()
                  }
                }
              }
            ])
      ],
      previewCard: {
        title: t('wbCardTitle'),
        badge:
          engineStatus === 'needs_provisioning'
            ? t('badgeEngineProvision')
            : engineStatus === 'unsupported'
              ? t('badgeEngineUnsupported')
              : mode === 'restore' && conflictsCount > 0
                ? t('badgeConflict', { count: conflictsCount })
                : includeSensitiveConfirmed
                  ? t('badgeSensitiveOn')
                  : t('badgeSafe'),
        subtitle: mode === 'backup' ? t('cardNoteBackup') : t('cardNoteRestore'),
        metrics:
          mode === 'backup'
            ? [
                { label: t('metricSources'), value: String(sources.length) },
                { label: t('metricSensitiveExcluded'), value: String(includeSensitiveConfirmed ? 0 : sensitiveCount) },
                { label: t('metricOutputDir'), value: outputDir || t('notSelected') }
              ]
            : [
                { label: t('metricRestoreEntries'), value: String(restorePreview?.entries.length ?? 0) },
                { label: t('metricRestoreConflicts'), value: String(conflictsCount) }
              ]
      }
    },
    subList: {
      title:
        mode === 'backup'
          ? t('subListBackupTitle', { count: visibleSources.length })
          : t('subListRestoreTitle', { count: visibleDiffs.length }),
      emptyText: mode === 'backup' ? t('emptyBackup') : t('emptyRestore'),
      items: activeItems
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children: [
        ...(engineStatus === 'needs_provisioning'
          ? [Action({ title: t('actionEnsureEngines'), icon: Icon.Download, onAction: () => { void handleEnsureEngines() } })]
          : []),
        mode === 'backup'
          ? Action({ title: t('actionCreateSnapshot', { count: sources.length }), icon: Icon.Download, onAction: handleCreateSnapshot })
          : Action({ title: t('actionExecuteRestore'), icon: Icon.Download, onAction: handleExecuteRestore }),
        Action({
          title: t('actionPreviewRestore'),
          icon: Icon.ArrowClockwise,
          shortcut: { modifiers: ['ctrl'], key: 'r' },
          onAction: () => refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
        }),
        ...(mode === 'backup' && outputDir
          ? [Action({ title: t('actionOpenDir'), icon: Icon.Folder, onAction: () => { void openDirectoryPath(outputDir) } })]
          : mode === 'restore' && restoreTargetDir
            ? [Action({ title: t('actionOpenDir'), icon: Icon.Folder, onAction: () => { void openDirectoryPath(restoreTargetDir) } })]
            : []),
        Action({ title: t('actionAddFiles'), icon: Icon.Plus, onAction: () => handleSelectBackupSources(false) }),
        Action({ title: t('actionAddDirs'), icon: Icon.Folder, onAction: () => handleSelectBackupSources(true) }),
        Action({ title: t('actionChooseOutputDir'), icon: Icon.Folder, onAction: handleChooseOutputDir }),
        ...(mode === 'restore'
          ? [Action({ title: t('actionCreateSnapshot', { count: sources.length }), icon: Icon.Download, onAction: handleCreateSnapshot })]
          : []),
        Action({ title: t('actionPickSnapshot'), icon: Icon.Document, onAction: handlePickSnapshotArchive }),
        Action({ title: t('actionChooseRestoreDir'), icon: Icon.Folder, onAction: handleChooseRestoreDir }),
        ...(mode === 'backup'
          ? [Action({ title: t('actionExecuteRestore'), icon: Icon.Download, onAction: handleExecuteRestore })]
          : [])
      ]
    }),
    children: [
      List.Section({
        title: t('sectionTitle', { count: activeItems.length }),
        children: activeItems
      })
    ]
  })
}

export default SystemBackupCommand
