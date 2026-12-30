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
  formatBytes,
  openBackupLocation,
  openDialogSelectPaths,
  openDirectoryPath,
  pickOutputDirectoryDialog,
  previewRestoreSnapshot,
  probeBackupCapabilities,
  restoreBackupSnapshot,
  type AuthorizedBackupSource,
  type RestorePreviewResult
} from './logic.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

type BackupWorkflowMode = 'backup' | 'restore'

async function showPickerError(picked: { error?: string; errorCode?: string }) {
  await showToast({ style: Toast.Style.Failure, title: t('errPickSourcesFailed'), message: resolveErrorMessage(picked, '') || undefined })
}

function previewRows(preview: RestorePreviewResult | null) {
  if (!preview) return []
  return preview.manifestEntry?.isConflict ? [...preview.entries, preview.manifestEntry] : preview.entries
}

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
  const [engineUnsupported, setEngineUnsupported] = useState(false)
  const mountedRef = useRef(true)
  const previewRequest = useRef(0)
  const restoring = useRef(false)

  async function refreshCapabilities() {
    const cap = await probeBackupCapabilities()
    if (!mountedRef.current) return
    // 普通 ZIP 的创建、列举和解压走宿主内置 worker。needs_provisioning 仅指可选的 7z 扩展。
    setEngineUnsupported(cap.status === 'unsupported')
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function handleSelectBackupSources(directories: boolean) {
    const picked = await openDialogSelectPaths({
      title: directories ? t('actionAddDirs') : t('actionAddFiles'),
      properties: directories ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections']
    })
    if (picked.error) return showPickerError(picked)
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
    if (picked.error) return showPickerError(picked)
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
    const request = ++previewRequest.current
    setRestorePreview(null)
    setIsBusy(true)
    try {
      const res = await previewRestoreSnapshot(archivePath, targetDir)
      if (!mountedRef.current || request !== previewRequest.current) return
      setRestorePreview(res)
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastPreviewOk') : t('toastPreviewFail'),
        message: res.ok
          ? t('toastPreviewMsg', { total: previewRows(res).length, added: res.newFiles.length, conflicts: res.conflicts.length })
          : res.error
      })
    } finally {
      if (mountedRef.current && request === previewRequest.current) setIsBusy(false)
    }
  }

  async function handlePickSnapshotArchive() {
    if (restoring.current) return
    const picked = await openDialogSelectPaths({
      title: t('actionPickSnapshot'),
      properties: ['openFile'],
      filters: [{ name: 'ZIP Snapshot', extensions: ['zip'] }]
    })
    if (picked.error) return showPickerError(picked)
    if (picked.canceled || !picked.paths[0] || restoring.current || !mountedRef.current) return
    const nextArchive = picked.paths[0]
    setSnapshotArchivePath(nextArchive)
    if (restoreTargetDir) {
      await refreshRestorePreview(nextArchive, restoreTargetDir)
    }
  }

  async function handleChooseRestoreDir() {
    if (restoring.current) return
    const picked = await pickOutputDirectoryDialog({
      title: t('actionChooseRestoreDir'),
      ...(restoreTargetDir ? { defaultPath: restoreTargetDir } : {})
    })
    if (picked.error) return showPickerError(picked)
    if (picked.canceled || !picked.directoryPath || restoring.current || !mountedRef.current) return
    const nextDir = picked.directoryPath
    setRestoreTargetDir(nextDir)
    if (snapshotArchivePath) {
      await refreshRestorePreview(snapshotArchivePath, nextDir)
    }
  }

  async function handleExecuteRestore() {
    if (!canRestore || !restorePreview || restoring.current || previewVersion !== previewRequest.current) return
    restoring.current = true
    try {
      if (conflictsCount > 0) {
        const ok = await confirmAlert({
          title: t('confirmRestoreTitle', { conflicts: conflictsCount }),
          message: t('confirmRestoreMessage', { conflicts: conflictsCount }),
          primaryAction: { title: t('confirmRestorePrimary'), style: 'destructive' }
        })
        if (!ok) return
      }
      if (!mountedRef.current || previewVersion !== previewRequest.current) return
      setIsBusy(true)
      const res = await restoreBackupSnapshot(snapshotArchivePath, restoreTargetDir, restorePreview)
      if (!mountedRef.current) return
      if (!res.ok) setRestorePreview(null)
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastRestoreOk') : t('toastRestoreFail'),
        message: res.message
      })
      if (res.ok) {
        await refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
      }
    } finally {
      restoring.current = false
      if (mountedRef.current && previewVersion === previewRequest.current) setIsBusy(false)
    }
  }

  const q = searchText.trim().toLowerCase()
  const sensitiveCount = sources.filter((s) => s.isSensitive).length
  const visibleSources = sources.filter((s) => !q || s.name.toLowerCase().includes(q) || s.path.toLowerCase().includes(q))
  const previewVersion = previewRequest.current
  const restorePreviewEntries = previewRows(restorePreview)
  const visibleDiffs = restorePreviewEntries.filter((e) => !q || e.entryPath.toLowerCase().includes(q) || e.targetPath.toLowerCase().includes(q))

  const canCreate = !isBusy && sources.length > 0 && Boolean(outputDir)
  const canPreview = mode === 'restore' && !isBusy && Boolean(snapshotArchivePath && restoreTargetDir)
  const canRestore = canPreview && restorePreview?.ok && restorePreview.entries.length > 0 &&
    restorePreview.archivePath === snapshotArchivePath && restorePreview.targetDir === restoreTargetDir

  const addFiles = Action({ title: t('actionAddFiles'), icon: Icon.Plus, onAction: () => handleSelectBackupSources(false) })
  const addDirs = Action({ title: t('actionAddDirs'), icon: Icon.Folder, onAction: () => handleSelectBackupSources(true) })
  const chooseOutput = Action({ title: t('actionChooseOutputDir'), icon: Icon.Folder, onAction: handleChooseOutputDir })
  const createSnapshot = Action({ title: t('actionCreateSnapshot', { count: sources.length }), icon: Icon.Download, onAction: handleCreateSnapshot })
  const pickSnapshot = Action({ title: t('actionPickSnapshot'), icon: Icon.Document, onAction: handlePickSnapshotArchive })
  const chooseTarget = Action({ title: t('actionChooseRestoreDir'), icon: Icon.Folder, onAction: handleChooseRestoreDir })
  // 宿主合并行与列表动作时优先采用行级描述符，刷新要共用同一个快捷键。
  const previewActions = canPreview ? [Action({
    title: t('actionPreviewRestore'),
    icon: Icon.ArrowClockwise,
    shortcut: { modifiers: ['ctrl'], key: 'r' },
    onAction: () => refreshRestorePreview(snapshotArchivePath, restoreTargetDir)
  })] : []
  const restoreActions = [
    ...(canRestore ? [Action({ title: t('actionExecuteRestore'), icon: Icon.Download, onAction: handleExecuteRestore })] : []),
    ...previewActions,
    ...(restoreTargetDir ? [Action({ title: t('actionOpenDir'), icon: Icon.Folder, onAction: () => { void openDirectoryPath(restoreTargetDir) } })] : [])
  ]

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
          ...(canCreate ? [createSnapshot] : !outputDir ? [chooseOutput] : []),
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
        children: restoreActions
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
              children: [addDirs]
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
              children: [addFiles]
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
              children: [chooseOutput]
            })
          })
        ]
      : []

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
                    children: [pickSnapshot, ...previewActions]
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
              children: [pickSnapshot]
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
              children: [chooseTarget]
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
          : t('summaryRestore', { total: restorePreviewEntries.length, conflicts: conflictsCount })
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
            if (!restoring.current && (val === 'backup' || val === 'restore')) setMode(val)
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
        badge: engineUnsupported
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
                { label: t('metricRestoreEntries'), value: String(restorePreviewEntries.length) },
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
        ...(mode === 'backup'
          ? [
              ...(canCreate ? [createSnapshot] : []),
              ...(outputDir ? [Action({ title: t('actionOpenDir'), icon: Icon.Folder, onAction: () => { void openDirectoryPath(outputDir) } })] : []),
              addFiles,
              addDirs,
              chooseOutput
            ]
          : [...restoreActions, pickSnapshot, chooseTarget])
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
