/**
 * 解压与压缩（布局三：左侧工作模式与参数工作台 + 右侧归档条目 / 待打包源文件队列）
 *
 * - 支持两种工作模式：浏览与解压（tool_archive_list / tool_archive_extract）与压缩打包（tool_archive_create）
 * - 按宿主 optionalExtensions 自动探测 7z-family：无扩展时自动隐藏 7z 格式与加密选项，并提供按需下载 7zz 引导
 */
import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useState,
  useEffect,
  useRef,
  showToast,
  Toast,
  confirmAlert,
  FilterBar,
  useLocale
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  buildArchiveImportRules,
  buildDefaultPackOutputPath,
  cancelActiveArchiveTask,
  createArchiveImportTransport,
  createArchivePackage,
  ensureArchiveExtensionEngine,
  extractArchiveEntries,
  findCapability,
  formatBytes,
  getAvailableCreateFormats,
  getCategoryLabel,
  getCompressionLevelOptions,
  has7zFamilyExtension,
  inspectArchiveEntries,
  openArchiveLocation,
  parentDirOf,
  pickAnySourcesDialog,
  pickSaveArchiveDialog,
  queryRuntimeCapabilities,
  resolveExtractOutputDir,
  trashArchiveFile,
  type ArchiveCreateFormat,
  type ArchiveEntryItem,
  type ToolRuntimeCapabilitiesSnapshot
} from './logic.js'
import {
  NormalizedFileInput,
  createImportInputProps,
  pickFiles,
  pickFolder
} from './file-import.js'

export * from './logic.js'

type WorkflowMode = 'browse' | 'pack'

function readLaunchFeature(): string {
  const scope = ((globalThis as Record<string, unknown>).window || globalThis) as {
    __ztoolsLaunchContext?: { pluginId?: string; featureCode?: string }
  }
  const ctx = scope.__ztoolsLaunchContext
  if (!ctx || (ctx.pluginId && ctx.pluginId !== 'archive-manager')) return ''
  return String(ctx.featureCode || '').trim()
}

export function ArchiveManagerCommand() {
  useLocale()
  const initialMode: WorkflowMode = readLaunchFeature() === 'archive-create' ? 'pack' : 'browse'
  const transport = createArchiveImportTransport()

  const [mode, setMode] = useState<WorkflowMode>(initialMode)
  const [searchText, setSearchText] = useState('')
  const [capabilities, setCapabilities] = useState<ToolRuntimeCapabilitiesSnapshot | null>(null)
  const [activeArchivePath, setActiveArchivePath] = useState('')
  const [entries, setEntries] = useState<ArchiveEntryItem[]>([])
  const [checkedEntryIds, setCheckedEntryIds] = useState<string[]>([])
  const [totalUncompressedBytes, setTotalUncompressedBytes] = useState(0)
  const [archivePassword, setArchivePassword] = useState('')
  const [extractToSubdir, setExtractToSubdir] = useState(true)
  const [overwriteExisting, setOverwriteExisting] = useState(false)

  const [packSources, setPackSources] = useState<string[]>([])
  const [packFormat, setPackFormat] = useState<ArchiveCreateFormat>('zip')
  const [compressionLevel, setCompressionLevel] = useState('5')
  const [isBusy, setIsBusy] = useState(false)
  const [isExtracting, setIsExtracting] = useState(false)

  const mountedRef = useRef(true)

  async function refreshCapabilities() {
    const res = await queryRuntimeCapabilities()
    if (mountedRef.current && res.ok && res.data) {
      setCapabilities(res.data)
      if (!has7zFamilyExtension(res.data)) {
        setPackFormat('zip')
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const has7z = has7zFamilyExtension(capabilities)
  const createCap = findCapability(capabilities, 'archive.create')
  const canProvision7z = !has7z && createCap?.status === 'needs_provisioning'
  const formatOptions = getAvailableCreateFormats(capabilities)

  async function loadArchive(archivePath: string) {
    if (!archivePath) return
    setIsBusy(true)
    try {
      const res = await inspectArchiveEntries(archivePath, { password: archivePassword || undefined })
      if (!mountedRef.current) return
      if (!res.ok) {
        setEntries([])
        setTotalUncompressedBytes(0)
        showToast({ style: Toast.Style.Failure, title: t('toastInspectFail'), message: res.error })
        return
      }
      setActiveArchivePath(res.archivePath)
      setEntries(res.entries)
      setCheckedEntryIds([])
      setTotalUncompressedBytes(res.totalUncompressedBytes)
      showToast({
        style: Toast.Style.Success,
        title: t('toastInspectOk'),
        message: t('toastInspectOkMsg', { count: res.entries.length, size: formatBytes(res.totalUncompressedBytes) })
      })
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function handlePickArchive() {
    const rules = buildArchiveImportRules(capabilities)
    const res = await pickFiles(transport, rules, {
      title: t('pickArchiveTitle'),
      filterName: t('pickArchiveFilter')
    })
    if (res.files.length > 0) {
      setMode('browse')
      await loadArchive(res.files[0]!.path)
    }
  }

  async function handleAddPackSources(directories: boolean) {
    const picked = await pickAnySourcesDialog({
      title: directories ? t('pickPackFoldersTitle') : t('pickPackFilesTitle'),
      directories
    })
    if (picked.canceled || picked.paths.length === 0) return
    setMode('pack')
    setPackSources((prev) => Array.from(new Set([...prev, ...picked.paths])))
  }

  function handleFileInput(input: NormalizedFileInput) {
    if (input.paths.length === 0) return
    if (mode === 'pack') {
      setPackSources((prev) => Array.from(new Set([...prev, ...input.paths])))
      return
    }
    const first = input.paths[0]!
    if (/\.(?:zip|7z|rar|tar)$/i.test(first)) {
      void loadArchive(first)
    } else {
      setMode('pack')
      setPackSources((prev) => Array.from(new Set([...prev, ...input.paths])))
    }
  }

  async function handleExtract(selectedOnly: boolean) {
    if (!activeArchivePath) {
      showToast({ style: Toast.Style.Failure, title: t('toastExtractFail'), message: t('errArchivePathEmpty') })
      return
    }
    const defaultDir = parentDirOf(activeArchivePath)
    const pickedDir = await pickFolder(transport, {
      title: t('pickExtractDirTitle'),
      ...(defaultDir ? { defaultPath: defaultDir } : {})
    })
    if (pickedDir.canceled) return
    const targetOutputDir = pickedDir.folderPath
      ? resolveExtractOutputDir(pickedDir.folderPath, activeArchivePath, extractToSubdir)
      : undefined
    const selectedNames = selectedOnly
      ? entries.filter((e) => checkedEntryIds.includes(e.id)).map((e) => e.entryName)
      : undefined

    setIsBusy(true)
    setIsExtracting(true)
    try {
      const res = await extractArchiveEntries(activeArchivePath, {
        outputDir: targetOutputDir,
        entries: selectedNames && selectedNames.length > 0 ? selectedNames : undefined,
        password: has7z && archivePassword ? archivePassword : undefined,
        overwrite: overwriteExisting
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('toastExtractFail'), message: res.error })
      } else {
        showToast({
          style: Toast.Style.Success,
          title: t('toastExtractOk'),
          message: t('toastExtractOkMsg', { count: res.extractedCount, dir: res.targetDir })
        })
      }
    } finally {
      if (mountedRef.current) {
        setIsExtracting(false)
        setIsBusy(false)
      }
    }
  }

  async function handleCreateArchive() {
    if (packSources.length === 0) {
      showToast({ style: Toast.Style.Failure, title: t('toastCreateFail'), message: t('errNoPackSources') })
      return
    }
    const defaultOut = buildDefaultPackOutputPath(packSources[0]!, packFormat)
    const saved = await pickSaveArchiveDialog({
      title: t('saveArchiveTitle'),
      defaultPath: defaultOut,
      format: packFormat
    })
    if (saved.canceled) return

    setIsBusy(true)
    try {
      const res = await createArchivePackage(packSources, {
        outputPath: saved.filePath || defaultOut,
        format: packFormat,
        compressionLevel: Number(compressionLevel),
        password: has7z && archivePassword ? archivePassword : undefined,
        capabilities
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('toastCreateFail'), message: res.error })
      } else {
        showToast({
          style: Toast.Style.Success,
          title: t('toastCreateOk'),
          message: t('toastCreateOkMsg', {
            count: res.entryCount,
            size: formatBytes(res.outputBytes),
            path: res.outputPath
          })
        })
      }
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function handleEnsure7z() {
    setIsBusy(true)
    try {
      const res = await ensureArchiveExtensionEngine()
      if (!mountedRef.current) return
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('toastEnsureFail'), message: res.error })
      } else {
        showToast({ style: Toast.Style.Success, title: t('toastEnsureOk') })
      }
      await refreshCapabilities()
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  function handleCloseArchive() {
    setActiveArchivePath('')
    setEntries([])
    setCheckedEntryIds([])
    setTotalUncompressedBytes(0)
    setSearchText('')
  }

  async function handleTrashActiveArchive() {
    const targetPath = activeArchivePath
    if (!targetPath) return
    const parentDir = parentDirOf(targetPath)
    if (parentDir) {
      const grant = await pickFolder(transport, {
        title: t('authorizeTrashFolderTitle'),
        defaultPath: parentDir
      })
      if (!mountedRef.current || grant.canceled) return
      if (grant.error || !grant.folderPath) {
        showToast({ style: Toast.Style.Failure, title: t('toastTrashedFail'), message: grant.error })
        return
      }
    }
    const confirmed = await confirmAlert({
      title: t('confirmTrashArchiveTitle'),
      message: t('confirmTrashArchiveMsg', { path: targetPath }),
      primaryAction: { title: t('confirmTrashArchiveBtn'), style: 'destructive' }
    })
    if (!confirmed || !mountedRef.current) return
    const res = await trashArchiveFile(targetPath)
    if (!mountedRef.current) return
    if (res.ok) {
      handleCloseArchive()
      showToast({ style: Toast.Style.Success, title: t('toastTrashedOk') })
    } else {
      showToast({ style: Toast.Style.Failure, title: t('toastTrashedFail'), message: res.error })
    }
  }

  async function handleCancel() {
    const res = await cancelActiveArchiveTask()
    showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? t('toastCancelOk') : t('toastCancelFail'),
      message: res.ok ? res.taskId : res.error
    })
  }

  const q = searchText.trim().toLowerCase()
  const visibleEntries = entries.filter((e) => !q || e.name.toLowerCase().includes(q) || e.entryName.toLowerCase().includes(q))
  const visiblePackSources = packSources.filter((p) => !q || p.toLowerCase().includes(q))
  const hasChecked = checkedEntryIds.length > 0

  const browseItems = visibleEntries.map((entry) => {
    const isChecked = checkedEntryIds.includes(entry.id)
    return List.Item({
      id: entry.id,
      title: entry.name,
      subtitle: entry.entryName,
      icon: { source: Icon.Document },
      checkable: !entry.hasPathTraversalRisk,
      checked: isChecked,
      onCheckChange: () => {
        if (entry.hasPathTraversalRisk) return
        setCheckedEntryIds((prev) => (prev.includes(entry.id) ? prev.filter((id) => id !== entry.id) : [...prev, entry.id]))
      },
      accessories: [
        ...(entry.hasPathTraversalRisk ? [{ tag: t('tagTraversalRisk') }] : []),
        ...(entry.isEncrypted ? [{ tag: t('tagEncrypted') }] : []),
        { tag: getCategoryLabel(entry.category) },
        { text: formatBytes(entry.uncompressedSize) }
      ],
      actions: ActionPanel({
        title: entry.name,
        children: [
          Action({
            title: hasChecked ? t('actionExtractSelected', { count: checkedEntryIds.length }) : t('actionExtractAll'),
            icon: Icon.Download,
            onAction: () => handleExtract(hasChecked)
          }),
          Action({
            title: t('actionCopyEntryPath'),
            icon: Icon.CopyClipboard,
            onAction: async () => {
              await Clipboard.copy(entry.entryName)
              showToast({ style: Toast.Style.Success, title: t('toastCopied') })
            }
          }),
          Action({
            title: t('actionRevealInFolder'),
            icon: Icon.Folder,
            onAction: async () => {
              if (!(await openArchiveLocation(activeArchivePath))) {
                showToast({ style: Toast.Style.Failure, title: t('toastRevealFail') })
              }
            }
          })
        ]
      })
    })
  })

  const packItems = visiblePackSources.map((srcPath) => {
    const name = srcPath.split(/[\\/]/).pop() || srcPath
    return List.Item({
      id: `pack:${srcPath}`,
      title: name,
      subtitle: srcPath,
      icon: { source: Icon.Folder },
      actions: ActionPanel({
        title: name,
        children: [
          Action({ title: t('actionCreateArchive', { count: packSources.length }), icon: Icon.Download, onAction: handleCreateArchive }),
          Action({
            title: t('actionRemoveSource'),
            icon: Icon.Trash,
            onAction: () => setPackSources((prev) => prev.filter((p) => p !== srcPath))
          }),
          Action({ title: t('actionClearList'), icon: Icon.Trash, onAction: () => setPackSources([]) })
        ]
      })
    })
  })

  type ArchiveWorkbenchField = NonNullable<NonNullable<NonNullable<Parameters<typeof List>[0]>['workbenchPanel']>['fields']>[number]
  const workbenchFields: ArchiveWorkbenchField[] = [
    {
      id: 'arc-mode',
      label: t('wbModeLabel'),
      type: 'select',
      value: mode,
      onChange: (val: string) => {
        if (val === 'browse' || val === 'pack') setMode(val)
      },
      options: [
        { label: t('modeBrowse'), value: 'browse' },
        { label: t('modePack'), value: 'pack' }
      ]
    }
  ]

  if (mode === 'browse') {
    workbenchFields.push(
      {
        id: 'arc-extract-subdir',
        label: t('wbExtractSubdirLabel'),
        type: 'toggle',
        value: extractToSubdir,
        onChange: (val: boolean | string) => setExtractToSubdir(Boolean(val))
      },
      {
        id: 'arc-overwrite',
        label: t('wbOverwriteLabel'),
        type: 'toggle',
        value: overwriteExisting,
        onChange: (val: boolean | string) => setOverwriteExisting(Boolean(val))
      }
    )
  }

  if (mode === 'pack') {
    workbenchFields.push(
      {
        id: 'arc-format',
        label: t('wbFormatLabel'),
        type: 'select',
        value: packFormat,
        onChange: (val: string) => {
          if (formatOptions.some((o) => o.value === val)) setPackFormat(val as ArchiveCreateFormat)
        },
        options: formatOptions
      },
      {
        id: 'arc-level',
        label: t('wbLevelLabel'),
        type: 'select',
        value: compressionLevel,
        onChange: setCompressionLevel,
        options: getCompressionLevelOptions()
      }
    )
  }

  // 仅当宿主具备 7z-family 扩展时才展示加密密码输入框（否则降级隐藏）
  if (has7z) {
    workbenchFields.push({
      id: 'arc-password',
      label: t('wbPasswordLabel'),
      type: 'text',
      value: archivePassword,
      onChange: setArchivePassword
    })
  }

  const activeItems = mode === 'pack' ? packItems : browseItems
  const fileInputProps = createImportInputProps(handleFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  const extractActionLabel = isExtracting
    ? t('btnExtracting')
    : hasChecked
      ? t('btnExtractSelected', { count: checkedEntryIds.length })
      : t('btnExtractAll')

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isBusy,
    ...fileInputProps,
    filterBar: FilterBar({
      summaryText:
        mode === 'pack'
          ? t('summaryPack', { count: packSources.length, format: packFormat.toUpperCase() })
          : t('summaryBrowse', {
              archive: activeArchivePath ? activeArchivePath.split(/[\\/]/).pop() || activeArchivePath : t('noArchiveSelected'),
              entries: entries.length
            }),
      actions:
        mode === 'pack'
          ? [
              {
                id: 'arc-primary',
                label: t('actionCreateArchive', { count: packSources.length }),
                title: t('actionCreateArchive', { count: packSources.length }),
                style: 'primary',
                disabled: isBusy,
                onAction: () => {
                  void handleCreateArchive()
                }
              },
              {
                id: 'arc-secondary',
                label: t('actionAddPackFiles'),
                title: t('actionAddPackFiles'),
                style: 'secondary',
                onAction: () => {
                  void handleAddPackSources(false)
                }
              }
            ]
          : activeArchivePath
            ? [
                {
                  id: 'close-archive',
                  label: t('actionCloseArchive'),
                  title: t('actionCloseArchive'),
                  style: 'secondary',
                  onAction: handleCloseArchive
                },
                entries.length > 0
                  ? {
                      id: 'extract-action',
                      label: extractActionLabel,
                      title: extractActionLabel,
                      style: 'primary',
                      disabled: isExtracting || isBusy,
                      onAction: () => {
                        void handleExtract(hasChecked)
                      }
                    }
                  : {
                      id: 'pick-files',
                      label: t('actionPickArchive'),
                      title: t('actionPickArchive'),
                      style: 'primary',
                      onAction: () => {
                        void handlePickArchive()
                      }
                    }
              ]
            : [
                {
                  id: 'pick-files',
                  label: t('actionPickArchive'),
                  title: t('actionPickArchive'),
                  style: 'secondary',
                  onAction: () => {
                    void handlePickArchive()
                  }
                },
                {
                  id: 'pick-folder',
                  label: t('actionAddPackFolder'),
                  title: t('actionAddPackFolder'),
                  style: 'secondary',
                  onAction: () => {
                    void handleAddPackSources(true)
                  }
                }
              ]
    }),
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: mode === 'pack' ? t('modePack') : t('modeBrowse'),
      fields: workbenchFields,
      previewCard: {
        title: t('wbCardTitle'),
        badge: isBusy ? t('badgeRunning') : canProvision7z ? t('badgeProvision') : t('badgeReady'),
        subtitle: has7z ? t('cardNote7zReady') : t('cardNoteZipOnly'),
        metrics: [
          { label: t('metric7zExt'), value: has7z ? t('metricExtReady') : t('metricExtHidden') },
          mode === 'pack'
            ? { label: t('metricPackSources'), value: String(packSources.length) }
            : { label: t('metricTotalSize'), value: formatBytes(totalUncompressedBytes) }
        ]
      }
    },
    subList: {
      title: mode === 'pack' ? t('subListPackTitle', { count: visiblePackSources.length }) : t('subListBrowseTitle', { count: visibleEntries.length }),
      emptyText: q ? t('emptyNoMatch') : mode === 'pack' ? t('emptyPack') : t('emptyBrowse'),
      items: activeItems
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children: [
        Action({ title: t('actionPickArchive'), icon: Icon.Folder, onAction: handlePickArchive }),
        Action({ title: t('actionAddPackFiles'), icon: Icon.Plus, onAction: () => handleAddPackSources(false) }),
        Action({ title: t('actionAddPackFolder'), icon: Icon.Folder, onAction: () => handleAddPackSources(true) }),
        Action({ title: t('actionEnsure7z'), icon: Icon.Download, onAction: handleEnsure7z }),
        Action({ title: t('actionCancelTask'), icon: Icon.XMarkCircle, onAction: handleCancel }),
        ...(activeArchivePath
          ? [
              Action({
                title: t('actionCloseArchiveMenu'),
                icon: Icon.XMarkCircle,
                onAction: handleCloseArchive
              }),
              Action({
                title: t('actionTrashArchive'),
                icon: Icon.Trash,
                style: Action.Style.Destructive,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'delete' },
                onAction: () => {
                  void handleTrashActiveArchive()
                }
              })
            ]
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

export default ArchiveManagerCommand
