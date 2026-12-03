import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  confirmAlert,
  useLocale,
  useState,
  useEffect,
  useRef,
  showToast,
  Toast
} from '@ztools/declarative-ui'
import {
  type LanShareStatus,
  type SharedFileItem,
  type LanActionResult,
  type LanInterface,
  LAN_SHARE_IMPORT_RULES,
  LAN_SHARE_MAX_FILES,
  addFilesToShareBatched,
  buildDownloadUrlForIp,
  buildPortalUrlForIp,
  clearAllSharedFiles,
  createLanShareImportTransport,
  formatBytes,
  formatInterfaceLabel,
  fetchLanShareStatus,
  generateRandomPin,
  resolveActiveInterface,
  resolveActiveLanIp,
  startLanShare,
  stopLanShare,
  updateLanSharePin,
  setFileShared,
  removeSharedFile,
  generateQrCodeSvgDataUri,
  filterSharedFiles
} from './logic.js'
import {
  collectFolderFiles,
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  isVolumeRoot,
  normalizeFileInput,
  pickFiles,
  pickFolder,
  summarizeImport,
  type FileImportResult,
  type NormalizedFileInput
} from './file-import.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

function isDeclarativeFileInputSupported(): boolean {
  if (typeof window === 'undefined') return true
  const w = window as unknown as { __ztoolsDeclarativeFeatures?: { fileInput?: boolean } }
  return w.__ztoolsDeclarativeFeatures?.fileInput === true
}

/**
 * 复制文本：等宿主确认写入成功后才提示成功；写入失败（内容为空、超过上限、剪贴板被占用等）时提示失败原因，不能假装已复制
 */
async function copyWithToast(text: string, successTitle: string, successMessage?: string): Promise<void> {
  try {
    await Clipboard.copy(text)
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t('toastCopyFailed'),
      message: err instanceof Error ? err.message : String(err)
    })
    return
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, message: successMessage })
}

function qrMarkdown(url: string): string {
  const qr = generateQrCodeSvgDataUri(url)
  return qr ? `![${t('qrAltText')}](${qr})\n\n` : t('qrTooLongMsg')
}

function serviceDetailMarkdown(
  status: LanShareStatus,
  activePortalUrl: string,
  activeLanIp: string,
  pendingRequirePin: boolean
): string {
  if (!status.ok) return t('detailReadFailedHeader', { error: status.error || '' })
  if (!status.running) {
    const pinNote = pendingRequirePin ? t('pinPendingNote') : t('noPasswordNote')
    return t('detailNotRunning', {
      pinNote,
      oneWayNote: t('oneWayOnlyNote'),
      firewall: t('firewallNote')
    })
  }
  const pinActive = status.requirePin && Boolean(status.pin)
  const others = status.interfaces.filter((i) => i.address !== activeLanIp)
  const otherLines = others.length
    ? `${t('detailOtherAddrsHeader')}${others
        .map((i) => `- ${i.name || t('nicUnknown')}: \`${buildPortalUrlForIp(i.address, status.port, { pin: status.pin, requirePin: status.requirePin })}\``)
        .join('\n')}`
    : ''
  const noLan = status.interfaces.length === 0 ? t('detailNoLanAddr') : ''
  const pinNote = pinActive ? t('pinProtectedNote', { pin: status.pin }) : t('noPasswordNote')
  return t('detailRunning', {
    qr: qrMarkdown(activePortalUrl),
    url: activePortalUrl,
    pinNote,
    oneWayNote: t('oneWayOnlyNote'),
    keepRunning: t('keepRunningNote'),
    firewall: t('firewallNote'),
    others: otherLines,
    noLan
  })
}

function serviceDetailMetadata(
  status: LanShareStatus,
  activeInterface: LanInterface | null,
  pendingRequirePin: boolean
) {
  const nicText = activeInterface
    ? formatInterfaceLabel(activeInterface)
    : t('metaValueNotDetected')
  const pinText = status.running
    ? status.requirePin && status.pin
      ? t('metaValuePinOn', { pin: status.pin })
      : t('metaValuePinOff')
    : pendingRequirePin
      ? t('metaValuePinPending')
      : t('metaValuePinOff')

  const children = [
    List.Item.Detail.Metadata.Label({
      title: t('metaStatus'),
      text: !status.ok ? t('errReadStatusFailed') : status.running ? t('tagRunning') : t('tagStopped')
    }),
    List.Item.Detail.Metadata.Label({
      title: t('metaNic'),
      text: nicText
    }),
    ...(status.running && status.port > 0
      ? [
          List.Item.Detail.Metadata.Label({
            title: t('metaPort'),
            text: String(status.port)
          })
        ]
      : []),
    List.Item.Detail.Metadata.Label({
      title: t('metaPin'),
      text: pinText
    }),
    ...(status.running || status.totalClientRequests > 0
      ? [
          List.Item.Detail.Metadata.Label({
            title: t('metaRequests'),
            text: t('metaValueRequests', { count: status.totalClientRequests })
          })
        ]
      : []),
    List.Item.Detail.Metadata.Label({
      title: t('metaDirection'),
      text: t('metaValueDirection')
    })
  ]

  return List.Item.Detail.Metadata({ children })
}

function fileDetailMarkdown(file: SharedFileItem, status: LanShareStatus, activeDownloadUrl: string): string {
  const head = t('fileDetailHead', { name: file.name, path: file.path, size: formatBytes(file.sizeBytes) })
  if (file.isDirectory) return t('fileDetailDir', { head })
  if (!file.shared) return t('fileDetailPaused', { head })
  if (!status.running || !activeDownloadUrl) return t('fileDetailStopped', { head })
  const pinHint = status.requirePin && status.pin ? t('fileDetailPinHint', { pin: status.pin }) : ''
  return `${head}${qrMarkdown(activeDownloadUrl)}\`\`\`text\n${activeDownloadUrl}\n\`\`\`${pinHint}`
}

function fileDetailMetadata(file: SharedFileItem, status: LanShareStatus) {
  const stateText = file.isDirectory
    ? t('tagDirectory')
    : !file.shared
      ? t('tagPaused')
      : status.running
        ? t('tagSharing')
        : t('tagServiceStopped')

  return List.Item.Detail.Metadata({
    children: [
      List.Item.Detail.Metadata.Label({ title: t('metaFileState'), text: stateText }),
      List.Item.Detail.Metadata.Label({ title: t('metaFileSize'), text: formatBytes(file.sizeBytes) }),
      List.Item.Detail.Metadata.Label({ title: t('metaFilePath'), text: file.path })
    ]
  })
}

const EMPTY_STATUS: LanShareStatus = {
  ok: true,
  running: false,
  lanIp: '',
  port: 0,
  portalUrl: '',
  pin: '',
  requirePin: false,
  totalClientRequests: 0,
  interfaces: [],
  files: []
}

export function LanShareCommand() {
  useLocale()
  const transport = createLanShareImportTransport()
  const [searchText, setSearchText] = useState('')
  const [status, setStatus] = useState<LanShareStatus>(EMPTY_STATUS)
  const [selectedIp, setSelectedIp] = useState('')
  const [pendingRequirePin, setPendingRequirePin] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isImporting, setIsImporting] = useState(false)
  const [importProgress, setImportProgress] = useState<{ visitedDirs: number; matchedFiles: number } | null>(null)

  const mountedRef = useRef(true)
  const busyRef = useRef(false)
  const importSeqRef = useRef(0)
  const importAbortRef = useRef<AbortController | null>(null)
  const statusRef = useRef<LanShareStatus>(EMPTY_STATUS)
  statusRef.current = status
  const pendingRequirePinRef = useRef(false)
  pendingRequirePinRef.current = pendingRequirePin

  function syncSelectedInterface(next: LanShareStatus) {
    setSelectedIp((prev) => resolveActiveLanIp(next, prev))
    if (next.ok && next.running) {
      setPendingRequirePin(next.requirePin)
    }
  }

  async function refresh(showNotice = false) {
    setIsLoading(true)
    try {
      const next = await fetchLanShareStatus()
      if (!mountedRef.current) return
      setStatus(next)
      syncSelectedInterface(next)
      if (showNotice) {
        const activeIp = resolveActiveLanIp(next, selectedIp)
        const noticeUrl = next.running
          ? buildPortalUrlForIp(activeIp, next.port, { pin: next.pin, requirePin: next.requirePin }) || next.portalUrl
          : ''
        await showToast(
          next.ok
            ? { style: Toast.Style.Success, title: t('toastRefreshed'), message: next.running ? noticeUrl : t('toastNotRunning') }
            : { style: Toast.Style.Failure, title: t('errReadStatusFailed'), message: next.error }
        )
      }
    } finally {
      if (mountedRef.current) setIsLoading(false)
    }
  }

  /** 执行一个改变共享状态的操作：结果以客户端返回为准，先即时落态再重新读取完整状态 */
  async function applyResult(res: LanActionResult, failureTitle: string, successMessage?: string) {
    if (res.status?.ok && mountedRef.current) {
      setStatus(res.status)
      syncSelectedInterface(res.status)
    }
    if (res.ok) {
      await showToast({ style: Toast.Style.Success, title: res.message, message: successMessage })
    } else {
      await showToast({ style: Toast.Style.Failure, title: failureTitle, message: res.message })
    }
    await refresh(false)
  }

  async function shareCollectedResult(result: FileImportResult) {
    if (result.canceled) return
    if (result.error) {
      await showToast({ style: Toast.Style.Failure, title: t('toastPickFailed'), message: result.error })
      return
    }
    if (result.files.length === 0) {
      const emptySummary = summarizeImport(result, { added: 0 })
      await showToast({
        style: Toast.Style.Failure,
        title: emptySummary?.title || t('toastNoFilesFound'),
        message: emptySummary?.message
      })
      return
    }

    busyRef.current = true
    try {
      const batch = await addFilesToShareBatched(result.files.map((f) => f.path))
      if (!mountedRef.current) return

      // 若用户在未启动前已勾选 PIN 保护，且添加文件触发了宿主自动启动，补发 PIN 保护开启
      let latestStatus = batch.status
      if (batch.addedCount > 0 && pendingRequirePinRef.current && latestStatus?.running && !latestStatus.requirePin) {
        const pinRes = await updateLanSharePin(true, latestStatus.pin || generateRandomPin())
        if (pinRes.ok && pinRes.status?.ok) {
          latestStatus = pinRes.status
        }
      }

      const extraNotes: string[] = []
      if (result.ignored > 0) extraNotes.push(t('noteIgnoredHidden', { count: result.ignored }))
      if (result.truncated) extraNotes.push(t('noteTruncated', { max: LAN_SHARE_MAX_FILES }))
      if (result.failedDirs.length > 0) extraNotes.push(t('noteFailedDirs', { count: result.failedDirs.length }))
      if (batch.failedBatches > 0) {
        extraNotes.push(t('notePartialBatchFail', { error: batch.errorMessage ? ` (${batch.errorMessage})` : '' }))
      }
      if (batch.duplicateNameCount > 0) {
        extraNotes.push(t('noteDuplicateNames', { count: batch.duplicateNameCount }))
      }

      if (batch.addedCount === 0) {
        const failParts = [batch.errorMessage || t('errNoFilesAdded'), ...extraNotes]
        await showToast({
          style: Toast.Style.Failure,
          title: t('toastShareFailed'),
          message: failParts.filter(Boolean).join(t('semiSep'))
        })
        await refresh(false)
        return
      }

      const title =
        batch.skipped.length > 0
          ? t('msgSharedPartial', { added: batch.addedCount, skipped: batch.skipped.length })
          : t('msgSharedAll', { added: batch.addedCount })
      const portal = latestStatus?.running
        ? buildPortalUrlForIp(resolveActiveLanIp(latestStatus, selectedIp), latestStatus.port, {
            pin: latestStatus.pin,
            requirePin: latestStatus.requirePin
          }) || latestStatus.portalUrl
        : ''
      const securityNote = latestStatus?.requirePin && latestStatus.pin
        ? t('pinPartOn', { pin: latestStatus.pin })
        : t('noPasswordNote')
      const portalNote = portal ? `${portal} · ${securityNote}` : extraNotes.length === 0 ? undefined : securityNote
      const message = [...extraNotes, portalNote].filter(Boolean).join(t('semiSep')) || undefined
      await showToast({
        style: batch.failedBatches > 0 ? Toast.Style.Failure : Toast.Style.Success,
        title,
        message
      })
      await refresh(false)
    } finally {
      busyRef.current = false
    }
  }

  async function runShareImport(
    task: (signal: AbortSignal, onProgress: (p: { visitedDirs: number; matchedFiles: number }) => void) => Promise<FileImportResult>
  ) {
    importAbortRef.current?.abort()
    const controller = new AbortController()
    importAbortRef.current = controller
    const seq = ++importSeqRef.current
    setIsImporting(true)
    setImportProgress(null)
    try {
      const result = await task(controller.signal, (progress) => {
        if (mountedRef.current && seq === importSeqRef.current) setImportProgress(progress)
      })
      if (!mountedRef.current || seq !== importSeqRef.current) return
      await shareCollectedResult(result)
    } catch (err) {
      if (!mountedRef.current || seq !== importSeqRef.current) return
      await showToast({ style: Toast.Style.Failure, title: t('toastImportFailed'), message: friendlyFileError(err) })
    } finally {
      if (mountedRef.current && seq === importSeqRef.current) {
        importAbortRef.current = null
        setIsImporting(false)
        setImportProgress(null)
      }
    }
  }

  function handleAddFiles() {
    void runShareImport(() => pickFiles(transport, LAN_SHARE_IMPORT_RULES, { title: t('pickFilesTitle') }))
  }

  function handleAddFolder() {
    void runShareImport(async (signal, onProgress) => {
      const picked = await pickFolder(transport, { title: t('pickFolderTitle') })
      if (picked.canceled) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      if (picked.error || !picked.folderPath) {
        return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: false, error: resolveErrorMessage(picked, t('errNoFolderSelected')) }
      }
      if (isVolumeRoot(picked.folderPath)) {
        const confirmed = await confirmAlert({
          title: t('confirmRootTitle', { path: picked.folderPath }),
          message: t('confirmRootMsg', { max: LAN_SHARE_MAX_FILES }),
          primaryAction: { title: t('confirmRootAction'), style: 'default' }
        })
        if (!confirmed) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      }
      return collectFolderFiles(transport, picked.folderPath, LAN_SHARE_IMPORT_RULES, { signal, onProgress })
    })
  }

  function handleFileInput(input: NormalizedFileInput) {
    void runShareImport((signal, onProgress) =>
      expandInputPaths(transport, input.paths, LAN_SHARE_IMPORT_RULES, {
        knownDirectories: input.directories,
        signal,
        onProgress
      })
    )
  }

  useEffect(() => {
    mountedRef.current = true
    void refresh(false)

    let cleanupDrop: (() => void) | undefined
    if (!isDeclarativeFileInputSupported()) {
      const ztools = (
        globalThis as {
          window?: {
            ztools?: {
              events?: {
                on?: (event: string, cb: (payload: unknown) => void) => (() => void) | void
                off?: (event: string, cb: (payload: unknown) => void) => void
              }
            }
          }
        }
      ).window?.ztools
      if (typeof ztools?.events?.on === 'function') {
        const handler = (raw: unknown) => {
          const input = normalizeFileInput(raw)
          if (input.paths.length > 0) handleFileInput(input)
        }
        const off = ztools.events.on('plugin_files_dropped', handler)
        cleanupDrop = () => {
          if (typeof off === 'function') off()
          else ztools?.events?.off?.('plugin_files_dropped', handler)
        }
      }
    }

    return () => {
      mountedRef.current = false
      busyRef.current = false
      importSeqRef.current += 1
      importAbortRef.current?.abort()
      importAbortRef.current = null
      cleanupDrop?.()
    }
  }, [])

  const fileInputProps = createImportInputProps(handleFileInput, {
    allowClipboardImage: true,
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  async function handleStart() {
    const startOpts = pendingRequirePinRef.current
      ? { requirePin: true, pin: statusRef.current.pin || generateRandomPin() }
      : { requirePin: false }
    const res = await startLanShare(undefined, startOpts)
    const nextUrl = res.status?.running
      ? buildPortalUrlForIp(resolveActiveLanIp(res.status, selectedIp), res.status.port, {
          pin: res.status.pin,
          requirePin: res.status.requirePin
        }) || res.status.portalUrl
      : undefined
    await applyResult(res, t('errStartFailed'), nextUrl)
  }

  async function handleStop() {
    const res = await stopLanShare()
    await applyResult(res, t('errStopFailed'))
  }

  async function handleTogglePin() {
    const cur = statusRef.current
    if (!cur.running) {
      const next = !pendingRequirePinRef.current
      setPendingRequirePin(next)
      await showToast({
        style: Toast.Style.Success,
        title: next ? t('msgPinPendingEnable') : t('msgPinPendingDisable')
      })
      return
    }
    const nextRequirePin = !cur.requirePin
    const nextPin = nextRequirePin ? cur.pin || generateRandomPin() : undefined
    const res = await updateLanSharePin(nextRequirePin, nextPin)
    const detailMsg = res.ok && nextRequirePin && res.status?.pin
      ? t('pinPartOn', { pin: res.status.pin })
      : undefined
    await applyResult(res, t('errPinUpdateFailed'), detailMsg)
  }

  async function handleRefreshPin() {
    const cur = statusRef.current
    if (!cur.running) return
    const nextPin = generateRandomPin()
    const res = await updateLanSharePin(true, nextPin)
    await applyResult(res, t('errPinUpdateFailed'), res.ok && res.status?.pin ? t('pinPartOn', { pin: res.status.pin }) : undefined)
  }

  async function handleToggle(file: SharedFileItem) {
    await applyResult(await setFileShared(file.id, !file.shared), t('errToggleFailed'))
  }

  async function handleRemove(file: SharedFileItem) {
    await applyResult(await removeSharedFile(file.id), t('errRemoveFailed'))
  }

  async function handleClearAll() {
    if (busyRef.current || isImporting) {
      await showToast({ style: Toast.Style.Failure, title: t('toastWaitClearing') })
      return
    }
    if (statusRef.current.files.length === 0) return
    busyRef.current = true
    setIsLoading(true)
    try {
      const res = await clearAllSharedFiles(statusRef.current.files)
      if (!mountedRef.current) return
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.message,
        message: res.detail
      })
      await refresh(false)
    } finally {
      busyRef.current = false
      if (mountedRef.current) setIsLoading(false)
    }
  }

  const activeLanIp = resolveActiveLanIp(status, selectedIp)
  const activeInterface = resolveActiveInterface(status, selectedIp)
  const pinOptions = { pin: status.pin, requirePin: status.requirePin }
  const activePortalUrl = status.running
    ? buildPortalUrlForIp(activeLanIp, status.port, pinOptions)
    : ''
  const activeBaseUrl = status.running && activeLanIp && status.port > 0
    ? `http://${activeLanIp}:${status.port}`
    : ''
  const effectivePinEnabled = status.running ? status.requirePin : pendingRequirePin

  const filtered = filterSharedFiles(status.files, searchText)
  const downloadable = status.running
    ? status.files.filter((f) => f.shared && !f.isDirectory && Boolean(activePortalUrl)).length
    : 0

  const pickFilesAction = () =>
    Action({
      title: t('actionPickFiles'),
      icon: Icon.Plus,
      shortcut: { modifiers: ['ctrl'], key: 'o' },
      onAction: () => handleAddFiles()
    })

  const pickFolderAction = () =>
    Action({
      title: t('actionPickFolder'),
      icon: Icon.Folder,
      shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' },
      onAction: () => handleAddFolder()
    })

  const refreshAction = () =>
    Action({
      title: t('actionRefreshStatus'),
      icon: Icon.ArrowClockwise,
      onAction: () => refresh(true)
    })

  const clearAllAction = () =>
    Action({
      title: t('actionClearAll'),
      icon: Icon.Trash,
      style: Action.Style.Destructive,
      shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
      onAction: () => handleClearAll()
    })

  const togglePinAction = () =>
    Action({
      title: effectivePinEnabled ? t('actionDisablePin') : t('actionEnablePin'),
      icon: effectivePinEnabled ? Icon.LockUnlocked : Icon.Lock,
      onAction: () => handleTogglePin()
    })

  const refreshPinAction = () =>
    Action({
      title: t('actionRefreshPin'),
      icon: Icon.Key,
      shortcut: { modifiers: ['ctrl'], key: 'p' },
      onAction: () => handleRefreshPin()
    })

  const listSection = (includeRefresh = true) =>
    ActionPanel.Section({
      title: t('sectionList'),
      children: [
        pickFilesAction(),
        pickFolderAction(),
        ...(includeRefresh ? [refreshAction()] : []),
        ...(status.files.length > 0 ? [clearAllAction()] : [])
      ]
    })

  const securitySection = () =>
    ActionPanel.Section({
      title: t('sectionSecurity'),
      children: [
        togglePinAction(),
        ...(status.running && status.requirePin
          ? [
              refreshPinAction(),
              ...(status.pin
                ? [
                    Action({
                      title: t('actionCopyPin'),
                      icon: Icon.Clipboard,
                      onAction: () => copyWithToast(status.pin, t('toastCopiedPin'), status.pin)
                    })
                  ]
                : [])
            ]
          : [])
      ]
    })

  const activeNicDisplay = activeInterface
    ? activeInterface.name || activeInterface.address
    : t('nicUnknown')
  const pinSummaryPart = status.requirePin && status.pin
    ? t('pinPartOn', { pin: status.pin })
    : t('pinPartOff')

  const serviceItem = !status.ok
    ? List.Item({
        id: 'lan-service',
        title: t('errReadStatusFailed'),
        subtitle: status.error,
        icon: Icon.ExclamationMark,
        detail: List.Item.Detail({
          markdown: serviceDetailMarkdown(status, '', '', pendingRequirePin),
          metadata: serviceDetailMetadata(status, activeInterface, pendingRequirePin)
        }),
        actions: ActionPanel({
          title: t('errReadStatusFailed'),
          children: [
            Action({ title: t('actionReload'), icon: Icon.ArrowClockwise, onAction: () => refresh(true) }),
            listSection(false)
          ]
        })
      })
    : status.running
      ? List.Item({
          id: 'lan-service',
          title: t('serviceRunningTitle', { url: activeBaseUrl || activePortalUrl }),
          subtitle: t('serviceRunningSub', {
            nic: activeNicDisplay,
            pinPart: pinSummaryPart,
            requests: status.totalClientRequests
          }),
          icon: Icon.Wifi,
          accessories: [
            ...(status.requirePin && status.pin ? [{ tag: { value: t('tagPinBadge', { pin: status.pin }) } }] : []),
            { tag: { value: t('tagRunning') } }
          ],
          detail: List.Item.Detail({
            markdown: serviceDetailMarkdown(status, activePortalUrl, activeLanIp, pendingRequirePin),
            metadata: serviceDetailMetadata(status, activeInterface, pendingRequirePin)
          }),
          actions: ActionPanel({
            title: t('panelShareService'),
            children: [
              ...(activePortalUrl
                ? [
                    Action({
                      title: t('actionCopyPortalUrl'),
                      icon: Icon.Clipboard,
                      onAction: () => copyWithToast(activePortalUrl, t('toastCopiedPortalUrl'), activePortalUrl)
                    })
                  ]
                : []),
              Action({
                title: t('actionStopService'),
                icon: Icon.Stop,
                shortcut: { modifiers: ['ctrl'], key: 'return' },
                onAction: () => handleStop()
              }),
              refreshAction(),
              securitySection(),
              listSection(false)
            ]
          })
        })
      : List.Item({
          id: 'lan-service',
          title: t('toastNotRunning'),
          subtitle: pendingRequirePin ? t('serviceStoppedSubWithPin') : t('serviceStoppedSub'),
          icon: Icon.Wifi,
          accessories: [
            ...(pendingRequirePin ? [{ tag: { value: t('tagPinPending') } }] : []),
            { tag: { value: t('tagStopped') } }
          ],
          detail: List.Item.Detail({
            markdown: serviceDetailMarkdown(status, '', activeLanIp, pendingRequirePin),
            metadata: serviceDetailMetadata(status, activeInterface, pendingRequirePin)
          }),
          actions: ActionPanel({
            title: t('panelShareService'),
            children: [
              Action({ title: t('actionStartService'), icon: Icon.Play, onAction: () => handleStart() }),
              refreshAction(),
              securitySection(),
              listSection(false)
            ]
          })
        })

  const fileItems =
    status.files.length === 0
      ? [
          List.Item({
            id: 'lan-empty-files',
            title: t('emptyFilesTitle'),
            subtitle: t('emptyFilesSub'),
            icon: Icon.Folder,
            accessories: [{ tag: { value: t('emptyFilesTag') } }],
            detail: List.Item.Detail({
              markdown: t('emptyFilesDetail', { oneWayNote: t('oneWayOnlyNote') })
            }),
            actions: ActionPanel({
              title: t('sectionList'),
              children: [
                pickFilesAction(),
                pickFolderAction(),
                refreshAction()
              ]
            })
          })
        ]
      : filtered.length === 0
        ? [
            List.Item({
              id: 'lan-search-empty',
              title: t('searchEmptyTitle', { query: searchText.trim() }),
              subtitle: t('searchEmptySub', { total: status.files.length }),
              icon: Icon.MagnifyingGlass,
              detail: List.Item.Detail({
                markdown: t('searchEmptyDetail', { query: searchText.trim(), total: status.files.length })
              }),
              actions: ActionPanel({
                title: t('sectionList'),
                children: [pickFilesAction(), pickFolderAction(), refreshAction()]
              })
            })
          ]
        : filtered.map((file) => {
            const activeDownloadUrl =
              status.running && file.shared && !file.isDirectory && activeLanIp && status.port > 0
                ? buildDownloadUrlForIp(activeLanIp, status.port, file.id, file.name, pinOptions)
                : ''
            const actions: Array<ReturnType<typeof Action> | ReturnType<typeof ActionPanel.Section>> = []
            if (activeDownloadUrl) {
              actions.push(
                Action({
                  title: t('actionCopyDownloadUrl'),
                  icon: Icon.Clipboard,
                  onAction: () => copyWithToast(activeDownloadUrl, t('toastCopiedDownloadUrl'), activeDownloadUrl)
                })
              )
            }
            actions.push(
              Action({
                title: file.shared ? t('actionPauseFile') : t('actionResumeFile'),
                icon: file.shared ? Icon.Pause : Icon.Play,
                // 仅当存在「复制下载地址」作为首项时由第 2 顺位自动承接 Ctrl+Enter，避免无下载地址时首项错位
                onAction: () => handleToggle(file)
              }),
              Action({
                title: t('actionRemoveFile'),
                icon: Icon.XMarkCircle,
                shortcut: { modifiers: ['ctrl'], key: 'backspace' },
                onAction: () => handleRemove(file)
              }),
              listSection(true)
            )
            return List.Item({
              id: `lan-file-${file.id}`,
              title: file.name,
              subtitle: file.path,
              icon: file.isDirectory ? Icon.Folder : Icon.Document,
              accessories: [
                {
                  tag: {
                    value: file.isDirectory
                      ? t('tagDirectory')
                      : !file.shared
                        ? t('tagPaused')
                        : status.running
                          ? t('tagSharing')
                          : t('tagServiceStopped')
                  }
                },
                { text: formatBytes(file.sizeBytes) }
              ],
              detail: List.Item.Detail({
                markdown: fileDetailMarkdown(file, status, activeDownloadUrl),
                metadata: fileDetailMetadata(file, status)
              }),
              actions: ActionPanel({ title: file.name, children: actions })
            })
          })

  const clearSuffix = status.files.length > 0 ? t('summaryClearSuffix') : ''
  const summaryText = isImporting
    ? t('summaryImporting', { dirs: importProgress?.visitedDirs ?? 0, files: importProgress?.matchedFiles ?? 0 })
    : !status.ok
      ? t('summaryReadFailed', { error: status.error || '' })
      : status.running
        ? t('summaryRunning', {
            url: activeBaseUrl || activePortalUrl,
            count: downloadable,
            pinPart: pinSummaryPart,
            suffix: clearSuffix
          })
        : status.files.length === 0
          ? t('summaryIdleEmpty')
          : t('summaryIdleWithFiles', { count: status.files.length, suffix: clearSuffix })

  const searchBarAccessory =
    status.interfaces.length > 1
      ? List.Dropdown({
          tooltip: t('nicDropdownTooltip'),
          value: activeLanIp,
          onChange: (nextIp: string) => setSelectedIp(nextIp),
          children: [
            List.Dropdown.Section({
              title: t('nicDropdownSection'),
              children: status.interfaces.map((iface) =>
                List.Dropdown.Item({
                  title: formatInterfaceLabel(iface),
                  value: iface.address,
                  icon: Icon.Globe
                })
              )
            })
          ]
        })
      : undefined

  return List({
    ...fileInputProps,
    navigationTitle: t('navTitle'),
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    searchBarAccessory,
    isShowingDetail: true,
    isLoading: isLoading || isImporting,
    actions: ActionPanel({
      children: [
        pickFilesAction(),
        pickFolderAction(),
        refreshAction(),
        securitySection(),
        ...(status.files.length > 0 ? [clearAllAction()] : [])
      ]
    }),
    filterBar: {
      summaryText,
      actions: [
        {
          id: 'pick-files',
          label: t('barPickFiles'),
          title: t('barPickFiles'),
          style: 'secondary',
          onAction: handleAddFiles
        },
        {
          id: 'pick-folder',
          label: t('barPickFolder'),
          title: t('barPickFolder'),
          style: 'secondary',
          onAction: handleAddFolder
        },
        {
          id: 'toggle-service',
          label: status.running ? t('barStopService') : t('barStartService'),
          title: status.running ? t('actionStopService') : t('actionStartService'),
          style: status.running ? 'destructive' : 'primary',
          onAction: () => {
            void (status.running ? handleStop() : handleStart())
          }
        },
        {
          id: 'toggle-pin',
          label: effectivePinEnabled ? t('barPinOn') : t('barPinOff'),
          title: effectivePinEnabled ? t('actionDisablePin') : t('actionEnablePin'),
          style: 'secondary',
          onAction: () => {
            void handleTogglePin()
          }
        }
      ]
    },
    children: [
      List.Section({ title: t('secShareService'), children: [serviceItem] }),
      List.Section({ title: t('secSharedFiles', { count: status.files.length }), children: fileItems })
    ]
  })
}

export default LanShareCommand
