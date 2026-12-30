/**
 * 批量视频处理界面（标准布局三：左侧参数工作台 + 右侧视频队列）
 *
 * - 启动调用 tool_runtime_capabilities，needs_provisioning 展示「下载视频引擎」并调 tool_runtime_ensure
 * - 导入视频后自动调用 tool_media_probe 探测分辨率/帧率/编码/时长
 * - 支持格式转换、编码器、码率、帧率、缩放、时间裁切、抽音轨、去音轨、转 GIF、图片水印
 * - 决策 7 特性探测：
 *   * rotate / flip / crop 仅在 optionalExtensions 包含 'geometry' 时渲染并发送
 *   * speedFactor 仅在 optionalExtensions 包含 'speed' 时渲染并发送
 * - 长任务运行中支持 tool_task_cancel 实时取消并接收 tool_runtime_progress 实时进度
 */

import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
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
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  OUTPUT_SUFFIX,
  VIDEO_IMPORT_RULES,
  VIDEO_IMPORT_SUPPORTED_TEXT,
  cancelVideoTask,
  createVideoImportTransport,
  ensureVideoEngine,
  fileNameOf,
  formatBytes,
  formatDuration,
  getVideoTask,
  getVideoTasks,
  isRealElectronHost,
  isVideoDirAuthorized,
  parseCropExpression,
  pickVideoFolderWithConfirm,
  pickVideoOutputDir,
  probeVideoCapabilities,
  probeVideoFiles,
  processVideoBatch,
  resolveOutputFormat,
  revealVideoInFolder,
  selectVideoFiles,
  selectWatermarkImage,
  summarizeOutcomes,
  toVideoItem,
  type MediaContainerFormat,
  type MediaFlipMode,
  type MediaRotateDegrees,
  type MediaVideoCodec,
  type MediaWatermarkPosition,
  type RealVideoFileItem,
  type VideoCapabilityState,
  type VideoProcessOutcome,
  type VideoProcessSettings,
  type VideoTaskId
} from './logic.js'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import {
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  mergeByPath,
  normalizeFileInput,
  summarizeImport,
  type FileImportResult,
  type NormalizedFileInput
} from './file-import.js'
import { subscribeLegacyFileDrop, subscribeRuntimeProgress } from './tool-runtime.js'

export * from './logic.js'

const DEFAULT_FORMATS: Record<VideoTaskId, MediaContainerFormat> = {
  'convert-video': 'mp4',
  'to-gif': 'gif',
  'extract-audio': 'mp3'
}

export function BatchVideoCommand() {
  useLocale()
  const inClient = isRealElectronHost()
  const videoTasks = getVideoTasks()
  const transport = createVideoImportTransport()

  const [capability, setCapability] = useState<VideoCapabilityState>({
    probeStatus: inClient ? 'needs_provisioning' : 'unsupported',
    transcodeStatus: inClient ? 'needs_provisioning' : 'unsupported',
    overallStatus: inClient ? 'needs_provisioning' : 'unsupported',
    extensions: { geometry: false, speed: false }
  })
  const [capChecked, setCapChecked] = useState<boolean>(!inClient)
  const [searchText, setSearchText] = useState<string>('')
  const [taskId, setTaskId] = useState<VideoTaskId>('convert-video')
  const [formatByTask, setFormatByTask] = useState<Record<VideoTaskId, MediaContainerFormat>>(DEFAULT_FORMATS)
  const [videoCodec, setVideoCodec] = useState<string>('auto')
  const [videoBitrateKbps, setVideoBitrateKbps] = useState<string>('auto')
  const [frameRate, setFrameRate] = useState<string>('source')
  const [scaleWidth, setScaleWidth] = useState<string>('source')
  const [stripAudio, setStripAudio] = useState<boolean>(false)
  const [trimStartText, setTrimStartText] = useState<string>('')
  const [trimEndText, setTrimEndText] = useState<string>('')
  const [watermarkPath, setWatermarkPath] = useState<string>('')
  const [watermarkPosition, setWatermarkPosition] = useState<MediaWatermarkPosition>('bottom-right')
  const [rotateDeg, setRotateDeg] = useState<string>('0')
  const [flipMode, setFlipMode] = useState<string>('none')
  const [cropText, setCropText] = useState<string>('')
  const [speedFactor, setSpeedFactor] = useState<string>('1')
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false)

  const [files, setFiles] = useState<RealVideoFileItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [isImporting, setIsImporting] = useState<boolean>(false)
  const [importProgress, setImportProgress] = useState<{ visitedDirs: number; matchedFiles: number } | null>(null)
  const [running, setRunning] = useState<boolean>(false)
  const [isProvisioning, setIsProvisioning] = useState<boolean>(false)
  const [runningItemId, setRunningItemId] = useState<string | null>(null)
  const [outputDir, setOutputDir] = useState<string>('')

  const mountedRef = useRef<boolean>(true)
  const authorizedDirsRef = useRef<string[]>([])
  const runningRef = useRef<boolean>(false)
  const stopRef = useRef<boolean>(false)
  const activeTaskIdRef = useRef<string | null>(null)
  const activeItemIdRef = useRef<string | null>(null)
  const importTicketRef = useRef<number>(0)
  const importAbortRef = useRef<AbortController | null>(null)
  const filesRef = useRef<RealVideoFileItem[]>([])
  filesRef.current = files
  const capabilityRef = useRef<VideoCapabilityState>(capability)
  capabilityRef.current = capability

  const refreshCapabilities = async () => {
    if (!inClient) {
      setCapChecked(true)
      return
    }
    const state = await probeVideoCapabilities()
    if (!mountedRef.current) return
    capabilityRef.current = state
    setCapability(state)
    setCapChecked(true)
  }

  const probeAddedItems = async (items: readonly RealVideoFileItem[]) => {
    if (!inClient || items.length === 0 || capabilityRef.current.probeStatus !== 'ready') return
    const res = await probeVideoFiles(items.map((item) => item.path))
    if (!mountedRef.current || !res.ok) return
    const map = new Map<string, RealVideoFileItem['probe']>()
    items.forEach((item, index) => {
      const meta = res.items[index]
      if (meta) map.set(item.id, meta)
    })
    if (map.size === 0) return
    const next = filesRef.current.map((item) => {
      const meta = map.get(item.id)
      if (!meta) return item
      return {
        ...item,
        probe: meta,
        ...(item.sizeBytes === null && meta.sizeBytes > 0 ? { sizeBytes: meta.sizeBytes } : {})
      }
    })
    filesRef.current = next
    setFiles(next)
  }

  const importWithTicket = async (
    executor: (
      signal: AbortSignal,
      onProgress: (progress: { visitedDirs: number; matchedFiles: number }) => void
    ) => Promise<FileImportResult>
  ) => {
    importAbortRef.current?.abort()
    const controller = new AbortController()
    importAbortRef.current = controller
    const ticket = ++importTicketRef.current
    setIsImporting(true)
    setImportProgress(null)
    try {
      const result = await executor(controller.signal, (progress) => {
        if (mountedRef.current && ticket === importTicketRef.current) setImportProgress(progress)
      })
      if (!mountedRef.current || ticket !== importTicketRef.current) return
      const incoming = result.files.map(toVideoItem)
      const { merged, added, duplicates } = mergeByPath(filesRef.current, incoming, (item) => item.path)
      if (added.length > 0) {
        filesRef.current = merged
        setFiles(merged)
        setCheckedIds((prev) => Array.from(new Set([...prev, ...added.map((item) => item.id)])))
        void probeAddedItems(added)
      }
      const notice = summarizeImport(result, { added: added.length, duplicates }, VIDEO_IMPORT_SUPPORTED_TEXT)
      if (notice) {
        void showToast({
          style: notice.ok ? Toast.Style.Success : Toast.Style.Failure,
          title: notice.title,
          message: notice.message
        })
      }
    } catch (err) {
      if (!mountedRef.current || ticket !== importTicketRef.current) return
      void showToast({ style: Toast.Style.Failure, title: t('importFailedTitle'), message: friendlyFileError(err) })
    } finally {
      if (mountedRef.current && ticket === importTicketRef.current) {
        importAbortRef.current = null
        setIsImporting(false)
        setImportProgress(null)
      }
    }
  }

  const handleAddVideoFiles = () => {
    void importWithTicket(() => selectVideoFiles())
  }

  const handleAddVideoFolder = () => {
    void importWithTicket((signal, onProgress) =>
      pickVideoFolderWithConfirm(
        transport,
        (folderPath) =>
          confirmAlert({
            title: t('confirmRootTitle', { path: folderPath }),
            message: t('confirmRootMsg'),
            primaryAction: { title: t('confirmRootAction'), style: 'default' }
          }),
        {
          signal,
          onProgress,
          onFolderAuthorized: (folderPath) => {
            if (!authorizedDirsRef.current.includes(folderPath)) {
              authorizedDirsRef.current = [...authorizedDirsRef.current, folderPath]
            }
          }
        }
      )
    )
  }

  const handleVideoFileInput = (input: NormalizedFileInput) => {
    void importWithTicket((signal, onProgress) =>
      expandInputPaths(transport, input.paths, VIDEO_IMPORT_RULES, {
        knownDirectories: input.directories,
        signal,
        onProgress
      })
    )
  }

  const handlePickWatermark = async () => {
    const res = await selectWatermarkImage()
    if (res.canceled || res.files.length === 0) return
    const path = res.files[0].path
    setWatermarkPath(path)
    await showToast({ style: Toast.Style.Success, title: t('watermarkSetTitle'), message: fileNameOf(path) })
  }

  const handleDownloadEngine = async () => {
    if (!inClient || isProvisioning) return
    setIsProvisioning(true)
    try {
      const res = await ensureVideoEngine()
      if (!mountedRef.current) return
      await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
      await refreshCapabilities()
      if (res.ok && filesRef.current.length > 0) {
        const unprobed = filesRef.current.filter((item) => !item.probe)
        if (unprobed.length > 0) void probeAddedItems(unprobed)
      }
    } finally {
      if (mountedRef.current) setIsProvisioning(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()

    const unsubProgress = subscribeRuntimeProgress((event) => {
      if (!mountedRef.current || !activeTaskIdRef.current || event.taskId !== activeTaskIdRef.current) return
      const itemId = activeItemIdRef.current
      if (!itemId || typeof event.percent !== 'number' || !Number.isFinite(event.percent)) return
      const clamped = Math.max(0, Math.min(100, Math.round(event.percent)))
      const next = filesRef.current.map((item) =>
        item.id === itemId ? { ...item, progressPercent: clamped } : item
      )
      filesRef.current = next
      setFiles(next)
    })

    const disposeDrop = isDeclarativeFileInputSupported()
      ? undefined
      : subscribeLegacyFileDrop((envelope) => {
          const parsed = normalizeFileInput(envelope)
          if (parsed.paths.length > 0) handleVideoFileInput(parsed)
        })

    return () => {
      mountedRef.current = false
      importTicketRef.current += 1
      importAbortRef.current?.abort()
      unsubProgress()
      disposeDrop?.()
    }
  }, [])

  const activeTask = getVideoTask(taskId)
  const activeFormat = resolveOutputFormat(activeTask, formatByTask[taskId]) || activeTask.formats[0]!.value

  const handleCancelCurrentTask = async () => {
    stopRef.current = true
    const currentTaskId = activeTaskIdRef.current
    if (!currentTaskId) return
    const res = await cancelVideoTask(currentTaskId)
    if (!mountedRef.current) return
    await showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? t('msgCancelled') : resolveErrorMessage(res, t('stoppedNoProcessed'))
    })
  }

  const handleSelectOutputDir = async (defaultPath?: string) => {
    const picked = await pickVideoOutputDir(defaultPath || outputDir || filesRef.current[0]?.parentDir)
    if (!mountedRef.current) return
    if (picked.canceled || picked.methodUnavailable) return
    if (picked.error || !picked.directoryPath) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('selectOutputDirFailedTitle'),
        message: resolveErrorMessage(picked, t('noFolderSelected'))
      })
      return
    }
    setOutputDir(picked.directoryPath)
    if (!authorizedDirsRef.current.includes(picked.directoryPath)) {
      authorizedDirsRef.current = [...authorizedDirsRef.current, picked.directoryPath]
    }
    await showToast({ style: Toast.Style.Success, title: t('outputDirSelectedTitle'), message: picked.directoryPath })
  }

  const executeBatch = async (targets: RealVideoFileItem[]) => {
    if (runningRef.current) {
      await showToast({ style: Toast.Style.Failure, title: t('busyWait') })
      return
    }
    if (!inClient) {
      await showToast({ style: Toast.Style.Failure, title: t('errHostDisconnected') })
      return
    }
    if (capabilityRef.current.overallStatus === 'needs_provisioning') {
      await handleDownloadEngine()
      return
    }
    if (capabilityRef.current.overallStatus !== 'ready') {
      await showToast({ style: Toast.Style.Failure, title: t('errEngineNotReady') })
      return
    }
    if (targets.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: t('selectVideoFirst') })
      return
    }

    // 校验时间裁切参数
    const rawStart = trimStartText.trim()
    const rawEnd = trimEndText.trim()
    const parsedStart = rawStart ? Number(rawStart) : undefined
    const parsedEnd = rawEnd ? Number(rawEnd) : undefined
    if (
      (parsedStart !== undefined && (!Number.isFinite(parsedStart) || parsedStart < 0)) ||
      (parsedEnd !== undefined && (!Number.isFinite(parsedEnd) || parsedEnd <= 0)) ||
      (parsedStart !== undefined && parsedEnd !== undefined && parsedEnd <= parsedStart)
    ) {
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidTrim') })
      return
    }

    // 校验区域裁剪参数（仅在支持 geometry 时）
    const cropParsed = capabilityRef.current.extensions.geometry ? parseCropExpression(cropText) : { valid: true }
    if (!cropParsed.valid) {
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidCrop') })
      return
    }

    // 单选文件导入的源文件父目录未获目录读写授权：未设置自定义输出目录时，先一次性引导用户选择输出目录
    let effectiveOutputDir = outputDir.trim()
    const needsOutputAuth =
      !effectiveOutputDir && targets.some((item) => !isVideoDirAuthorized(item.parentDir, authorizedDirsRef.current))
    if (needsOutputAuth) {
      const picked = await pickVideoOutputDir(targets[0]?.parentDir)
      if (!mountedRef.current) return
      if (picked.canceled) {
        await showToast({ style: Toast.Style.Success, title: t('outputDirCanceledTitle') })
        return
      }
      if (picked.directoryPath) {
        effectiveOutputDir = picked.directoryPath
        setOutputDir(picked.directoryPath)
        if (!authorizedDirsRef.current.includes(picked.directoryPath)) {
          authorizedDirsRef.current = [...authorizedDirsRef.current, picked.directoryPath]
        }
      } else if (!picked.methodUnavailable) {
        await showToast({
          style: Toast.Style.Failure,
          title: t('selectOutputDirFailedTitle'),
          message: resolveErrorMessage(picked, t('noFolderSelected'))
        })
        return
      }
    }

    const settings: VideoProcessSettings = {
      taskId,
      format: activeFormat,
      ...(effectiveOutputDir ? { outputDir: effectiveOutputDir } : {}),
      ...(videoCodec !== 'auto' ? { videoCodec: videoCodec as MediaVideoCodec } : {}),
      ...(videoBitrateKbps !== 'auto' ? { videoBitrateKbps: Number(videoBitrateKbps) } : {}),
      ...(frameRate !== 'source' ? { frameRate: Number(frameRate) } : {}),
      ...(scaleWidth !== 'source' ? { scaleWidth: Number(scaleWidth) } : {}),
      ...(stripAudio ? { stripAudio: true } : {}),
      ...(parsedStart !== undefined ? { trimStartSec: parsedStart } : {}),
      ...(parsedEnd !== undefined ? { trimEndSec: parsedEnd } : {}),
      ...(watermarkPath ? { watermarkPath, watermarkPosition } : {}),
      ...(capabilityRef.current.extensions.geometry && rotateDeg !== '0'
        ? { rotate: Number(rotateDeg) as MediaRotateDegrees }
        : {}),
      ...(capabilityRef.current.extensions.geometry && flipMode !== 'none'
        ? { flip: flipMode as MediaFlipMode }
        : {}),
      ...(capabilityRef.current.extensions.geometry && cropParsed.crop ? { crop: cropParsed.crop } : {}),
      ...(capabilityRef.current.extensions.speed && Number(speedFactor) !== 1
        ? { speedFactor: Number(speedFactor) }
        : {})
    }

    runningRef.current = true
    stopRef.current = false
    setRunning(true)
    const appliedOutcomes = new Map<string, VideoProcessOutcome>()
    try {
      await processVideoBatch(targets, settings, capabilityRef.current.extensions, {
        authorizedOutputDirs: authorizedDirsRef.current,
        shouldSkip: (id) => !filesRef.current.some((item) => item.id === id),
        shouldStop: () => stopRef.current,
        onStart: (id, tid) => {
          activeItemIdRef.current = id
          activeTaskIdRef.current = tid
          setRunningItemId(id)
          const next = filesRef.current.map((item) =>
            item.id === id ? { ...item, progressPercent: 0 } : item
          )
          filesRef.current = next
          setFiles(next)
        },
        onItem: (id, outcome) => {
          if (activeItemIdRef.current === id) {
            activeItemIdRef.current = null
            activeTaskIdRef.current = null
          }
          setRunningItemId((curr) => (curr === id ? null : curr))
          appliedOutcomes.set(id, outcome)
          const next = filesRef.current.map((item) =>
            item.id === id ? { ...item, result: outcome, progressPercent: undefined } : item
          )
          filesRef.current = next
          setFiles(next)
        }
      })
      if (!mountedRef.current) return
      const summary = summarizeOutcomes(appliedOutcomes.values())
      if (summary.done === 0 && summary.failed === 0) {
        await showToast({ style: Toast.Style.Failure, title: t('stoppedNoProcessed') })
        return
      }
      if (summary.done === 0) {
        await showToast({
          style: Toast.Style.Failure,
          title: summary.total > 1 ? t('allFailedTitle', { total: summary.total }) : t('singleFailedTitle'),
          message: summary.firstError
        })
        return
      }
      if (summary.failed > 0 || summary.cancelled > 0) {
        await showToast({
          style: Toast.Style.Failure,
          title: t('partialTitle', {
            done: summary.done,
            failed: summary.failed,
            cancelled: summary.cancelled > 0 ? t('partialCancelledPart', { count: summary.cancelled }) : ''
          }),
          message: summary.firstError
        })
        return
      }
      await showToast({
        style: Toast.Style.Success,
        title: t('successTitle', { done: summary.done }),
        message: t('successMsg', { size: formatBytes(summary.outputBytes), suffix: OUTPUT_SUFFIX })
      })
    } finally {
      activeTaskIdRef.current = null
      activeItemIdRef.current = null
      runningRef.current = false
      stopRef.current = false
      if (mountedRef.current) {
        setRunningItemId(null)
        setRunning(false)
      }
    }
  }

  const handleRemoveVideo = (file: RealVideoFileItem) => {
    if (runningItemId === file.id) {
      void showToast({ style: Toast.Style.Failure, title: t('removeBusy') })
      return
    }
    const next = filesRef.current.filter((item) => item.id !== file.id)
    filesRef.current = next
    setFiles(next)
    setCheckedIds((prev) => prev.filter((id) => id !== file.id))
  }

  const handleClearVideos = () => {
    if (runningRef.current) {
      void showToast({ style: Toast.Style.Failure, title: t('clearBusy') })
      return
    }
    importTicketRef.current += 1
    importAbortRef.current?.abort()
    importAbortRef.current = null
    setIsImporting(false)
    setImportProgress(null)
    filesRef.current = []
    setFiles([])
    setCheckedIds([])
  }

  const handleReveal = async (file: RealVideoFileItem) => {
    const shown = await revealVideoInFolder(file)
    if (shown === 'failed') {
      await showToast({ style: Toast.Style.Failure, title: t('revealFailedTitle'), message: file.path })
      return
    }
    if (shown === 'source' && file.result?.status === 'done') {
      await showToast({
        style: Toast.Style.Success,
        title: t('revealSourceToastTitle'),
        message: fileNameOf(file.result.outputPath)
      })
    }
  }

  const fileInputProps = createImportInputProps(handleVideoFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  const q = searchText.trim().toLowerCase()
  const filteredFiles = files.filter(
    (f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
  )
  const selectedFiles = files.filter((f) => checkedIds.includes(f.id))
  const selectedKnownBytes = selectedFiles.reduce((sum, f) => sum + (f.sizeBytes ?? 0), 0)
  const selectedUnknownCount = selectedFiles.filter((f) => f.sizeBytes === null).length
  const selectedBytesText =
    selectedFiles.length > 0 && selectedUnknownCount === selectedFiles.length
      ? t('sizeUnknown')
      : `${formatBytes(selectedKnownBytes)}${selectedUnknownCount > 0 ? t('unknownSizePart', { count: selectedUnknownCount }) : ''}`

  const resultSummary = summarizeOutcomes(
    files.map((f) => f.result).filter((r): r is VideoProcessOutcome => Boolean(r))
  )
  const hasResults = resultSummary.total > 0
  const allFilteredChecked = filteredFiles.length > 0 && filteredFiles.every((f) => checkedIds.includes(f.id))

  const setFilteredChecked = (checked: boolean) => {
    const filteredIds = new Set(filteredFiles.map((f) => f.id))
    setCheckedIds((prev) =>
      checked ? Array.from(new Set([...prev, ...filteredIds])) : prev.filter((id) => !filteredIds.has(id))
    )
  }

  const engineStatusText = !capChecked
    ? t('engineChecking')
    : capability.overallStatus === 'ready'
      ? t('engineReady')
      : capability.overallStatus === 'needs_provisioning'
        ? t('engineNeedsProvision')
        : t('engineUnsupported')

  const extensionsSummaryText = (() => {
    const parts: string[] = []
    if (capability.extensions.geometry) parts.push(t('extGeometry'))
    if (capability.extensions.speed) parts.push(t('extSpeed'))
    return parts.length > 0 ? parts.join(' · ') : t('extNone')
  })()

  const pickFilesAction = () =>
    Action({
      title: t('actionPickFilesEllipsis'),
      icon: Icon.Plus,
      shortcut: { modifiers: ['ctrl'], key: 'o' },
      onAction: handleAddVideoFiles
    })

  const pickFolderAction = () =>
    Action({
      title: t('actionPickFolderEllipsis'),
      icon: Icon.Folder,
      shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' },
      onAction: handleAddVideoFolder
    })

  const watermarkActions = () =>
    taskId === 'convert-video'
      ? [
          Action({
            title: t('actionPickWatermark'),
            icon: Icon.Image,
            onAction: handlePickWatermark
          }),
          ...(watermarkPath
            ? [
                Action({
                  title: t('actionClearWatermark'),
                  icon: Icon.XMarkCircle,
                  onAction: () => {
                    setWatermarkPath('')
                    void showToast({ style: Toast.Style.Success, title: t('watermarkClearedTitle') })
                  }
                })
              ]
            : [])
        ]
      : []

  const selectOutputDirAction = (defaultPath?: string) =>
    Action({
      title: t('actionSelectOutputDir'),
      icon: Icon.Folder,
      onAction: () => {
        void handleSelectOutputDir(defaultPath)
      }
    })

  const rightQueueItems = filteredFiles.map((f) => {
    const doneResult = f.result?.status === 'done' ? f.result : null
    const isItemRunning = runningItemId === f.id
    const accessories: Array<Record<string, unknown>> = []
    if (isItemRunning) {
      const pct = typeof f.progressPercent === 'number' ? f.progressPercent : 0
      accessories.push({ progress: Math.min(100, Math.max(0, pct)) })
      accessories.push({ tag: { value: pct > 0 ? t('tagRunning', { percent: pct }) : t('tagProcessing') } })
    } else if (f.result?.status === 'done') {
      accessories.push({ tag: { value: t('tagDone', { size: formatBytes(f.result.outputBytes) }) } })
    } else if (f.result?.status === 'failed') {
      accessories.push({ tag: { value: t('tagFailed'), color: Color.Red } })
    } else if (f.result?.status === 'cancelled') {
      accessories.push({ tag: { value: t('tagCancelled') } })
    } else {
      accessories.push({ tag: { value: t('tagPending') } })
    }
    accessories.push({ text: f.sizeBytes === null ? t('sizeUnknown') : formatBytes(f.sizeBytes) })

    let subtitle = f.parentDir
    if (f.result?.status === 'done') {
      subtitle = t('subOutput', { name: fileNameOf(f.result.outputPath) })
    } else if (f.result?.status === 'failed') {
      subtitle = t('subFailed', { error: f.result.error })
    } else if (f.probe) {
      const meta = [
        f.probe.width && f.probe.height ? `${f.probe.width}x${f.probe.height}` : '',
        f.probe.videoCodec?.toUpperCase(),
        f.probe.frameRate ? `${Math.round(f.probe.frameRate)}fps` : ''
      ]
        .filter(Boolean)
        .join(' · ')
      subtitle = t('subProbed', { duration: formatDuration(f.probe.durationSec), meta: meta || f.parentDir })
    }

    const primaryAction = running
      ? Action({
          title: t('actionCancelProcessing'),
          icon: Icon.Stop,
          style: Action.Style.Destructive,
          onAction: handleCancelCurrentTask
        })
      : capability.overallStatus === 'needs_provisioning'
        ? Action({
            title: t('actionDownloadEngine'),
            icon: Icon.Download,
            onAction: handleDownloadEngine
          })
        : Action({
            title: t('actionStartSelected', { count: selectedFiles.length }),
            icon: Icon.Bolt,
            onAction: () => executeBatch(selectedFiles)
          })

    return List.Item({
      id: f.id,
      title: f.name,
      subtitle,
      checkable: true,
      checked: checkedIds.includes(f.id),
      onCheckChange: (c) => {
        setCheckedIds((prev) => (c ? Array.from(new Set([...prev, f.id])) : prev.filter((id) => id !== f.id)))
      },
      icon: { source: Icon.Video },
      accessories,
      actions: ActionPanel({
        title: f.name,
        children: [
          primaryAction,
          Action({
            title: doneResult ? t('actionRevealOutput') : t('actionReveal'),
            icon: Icon.Folder,
            shortcut: { modifiers: ['ctrl'], key: 'enter' },
            onAction: () => handleReveal(f)
          }),
          ...(!running
            ? [
                Action({
                  title: t('actionRunSingle'),
                  icon: Icon.Play,
                  onAction: () => executeBatch([f])
                }),
                Action({
                  title: t('actionProbeSingle'),
                  icon: Icon.Info,
                  onAction: () => probeAddedItems([f])
                })
              ]
            : []),
          ...(doneResult
            ? [
                Action({
                  title: t('actionCopyOutputPath'),
                  icon: Icon.Clipboard,
                  onAction: async () => {
                    try {
                      await Clipboard.copy(doneResult.outputPath)
                      await showToast({ style: Toast.Style.Success, title: t('copiedOutputPathTitle') })
                    } catch (err) {
                      await showToast({
                        style: Toast.Style.Failure,
                        title: t('copyFailedTitle'),
                        message: err instanceof Error ? err.message : String(err)
                      })
                    }
                  }
                })
              ]
            : []),
          ActionPanel.Section({
            title: t('sectionList'),
            children: [
              ...watermarkActions(),
              ...(isItemRunning
                ? []
                : [
                    Action({
                      title: t('actionRemove'),
                      icon: Icon.Minus,
                      shortcut: { modifiers: ['ctrl'], key: 'backspace' },
                      onAction: () => handleRemoveVideo(f)
                    })
                  ]),
              pickFilesAction(),
              pickFolderAction(),
              selectOutputDirAction(f.parentDir),
              Action({
                title: allFilteredChecked ? t('actionDeselectAll') : t('actionSelectAll'),
                icon: Icon.CheckCircle,
                shortcut: { modifiers: ['ctrl'], key: 'a' },
                onAction: () => setFilteredChecked(!allFilteredChecked)
              }),
              Action({
                title: t('actionClearList'),
                icon: Icon.Trash,
                style: Action.Style.Destructive,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                onAction: handleClearVideos
              })
            ]
          })
        ]
      })
    })
  })

  // 构建左侧工作台字段（严格按 optionalExtensions 动态开放 geometry / speed 高级参数）
  const workbenchFields: Array<Record<string, unknown>> = [
    activeTask.formats.length > 1
      ? {
          id: 'wb-format',
          label: t('wbFormatLabel'),
          type: 'select',
          value: activeFormat,
          onChange: (val: unknown) => {
            const next = resolveOutputFormat(activeTask, String(val))
            if (next) setFormatByTask((prev) => ({ ...prev, [taskId]: next }))
          },
          options: activeTask.formats.map((opt) => ({ label: opt.label, value: opt.value }))
        }
      : {
          id: 'wb-format',
          label: t('wbFormatLabel'),
          type: 'info',
          value: activeTask.formats[0]!.label
        }
  ]

  if (taskId === 'convert-video') {
    workbenchFields.push(
      {
        id: 'wb-video-codec',
        label: t('wbVideoCodecLabel'),
        type: 'select',
        value: videoCodec,
        onChange: (val: unknown) => setVideoCodec(String(val)),
        options: [
          { label: t('codecAuto'), value: 'auto' },
          { label: t('codecH264'), value: 'h264' },
          { label: t('codecHevc'), value: 'hevc' },
          { label: t('codecVp9'), value: 'vp9' },
          { label: t('codecAv1'), value: 'av1' },
          { label: t('codecCopy'), value: 'copy' }
        ]
      },
      {
        id: 'wb-strip-audio',
        label: t('wbStripAudioLabel'),
        type: 'toggle',
        value: stripAudio,
        onChange: (val: unknown) => setStripAudio(Boolean(val))
      },
      {
        id: 'wb-watermark-file',
        label: t('wbWatermarkFileLabel'),
        type: 'info',
        value: watermarkPath ? fileNameOf(watermarkPath) : t('wbWatermarkUnset'),
        action: {
          label: t('wbPickWatermarkBtn'),
          icon: Icon.Image,
          onAction: () => {
            void handlePickWatermark()
          }
        }
      }
    )
  } else if (taskId !== 'extract-audio') {
    workbenchFields.push({
      id: 'wb-scale',
      label: t('wbScaleLabel'),
      type: 'select',
      value: scaleWidth,
      onChange: (val: unknown) => setScaleWidth(String(val)),
      options: [
        { label: t('scaleSource'), value: 'source' },
        { label: t('scale1080'), value: '1920' },
        { label: t('scale720'), value: '1280' },
        { label: t('scale480'), value: '854' }
      ]
    })
  }

  workbenchFields.push(
    {
      id: 'wb-outdir',
      label: t('wbOutdirLabel'),
      type: 'info',
      value: outputDir || t('wbOutdirValue', { suffix: OUTPUT_SUFFIX, ext: activeFormat }),
      action: {
        label: t('wbPickOutdirBtn'),
        icon: Icon.Folder,
        onAction: () => {
          void handleSelectOutputDir(filesRef.current[0]?.parentDir)
        }
      }
    },
    {
      id: 'wb-advanced',
      label: t('wbAdvancedLabel'),
      type: 'toggle',
      value: showAdvanced,
      onChange: (val: unknown) => setShowAdvanced(Boolean(val))
    }
  )

  if (showAdvanced) {
    if (taskId === 'convert-video') {
      workbenchFields.push({
        id: 'wb-video-bitrate',
        label: t('wbBitrateLabel'),
        type: 'select',
        value: videoBitrateKbps,
        onChange: (val: unknown) => setVideoBitrateKbps(String(val)),
        options: [
          { label: t('bitrateAuto'), value: 'auto' },
          { label: t('bitrate1500'), value: '1500' },
          { label: t('bitrate3000'), value: '3000' },
          { label: t('bitrate6000'), value: '6000' },
          { label: t('bitrate12000'), value: '12000' }
        ]
      })
    }

    if (taskId !== 'extract-audio') {
      workbenchFields.push({
        id: 'wb-fps',
        label: t('wbFpsLabel'),
        type: 'select',
        value: frameRate,
        onChange: (val: unknown) => setFrameRate(String(val)),
        options: [
          { label: t('fpsSource'), value: 'source' },
          { label: t('fps15'), value: '15' },
          { label: t('fps24'), value: '24' },
          { label: t('fps30'), value: '30' },
          { label: t('fps60'), value: '60' }
        ]
      })
    }

    if (taskId === 'convert-video') {
      workbenchFields.push({
        id: 'wb-scale',
        label: t('wbScaleLabel'),
        type: 'select',
        value: scaleWidth,
        onChange: (val: unknown) => setScaleWidth(String(val)),
        options: [
          { label: t('scaleSource'), value: 'source' },
          { label: t('scale1080'), value: '1920' },
          { label: t('scale720'), value: '1280' },
          { label: t('scale480'), value: '854' }
        ]
      })
    }

    workbenchFields.push(
      {
        id: 'wb-trim-start',
        label: t('wbTrimStartLabel'),
        type: 'text',
        value: trimStartText,
        onChange: (val: unknown) => setTrimStartText(String(val))
      },
      {
        id: 'wb-trim-end',
        label: t('wbTrimEndLabel'),
        type: 'text',
        value: trimEndText,
        onChange: (val: unknown) => setTrimEndText(String(val))
      }
    )

    if (taskId === 'convert-video' && watermarkPath) {
      workbenchFields.push({
        id: 'wb-watermark-pos',
        label: t('wbWatermarkPosLabel'),
        type: 'select',
        value: watermarkPosition,
        onChange: (val: unknown) => setWatermarkPosition(String(val) as MediaWatermarkPosition),
        options: [
          { label: t('wmTopLeft'), value: 'top-left' },
          { label: t('wmTopRight'), value: 'top-right' },
          { label: t('wmBottomLeft'), value: 'bottom-left' },
          { label: t('wmBottomRight'), value: 'bottom-right' },
          { label: t('wmCenter'), value: 'center' }
        ]
      })
    }

    // 决策 7：仅宿主上报 'geometry' 时渲染旋转、翻转、裁剪字段
    if (capability.extensions.geometry && taskId !== 'extract-audio') {
      workbenchFields.push(
        {
          id: 'wb-rotate',
          label: t('wbRotateLabel'),
          type: 'select',
          value: rotateDeg,
          onChange: (val: unknown) => setRotateDeg(String(val)),
          options: [
            { label: t('rotateNone'), value: '0' },
            { label: t('rotate90'), value: '90' },
            { label: t('rotate180'), value: '180' },
            { label: t('rotate270'), value: '270' }
          ]
        },
        {
          id: 'wb-flip',
          label: t('wbFlipLabel'),
          type: 'select',
          value: flipMode,
          onChange: (val: unknown) => setFlipMode(String(val)),
          options: [
            { label: t('flipNone'), value: 'none' },
            { label: t('flipHorizontal'), value: 'horizontal' },
            { label: t('flipVertical'), value: 'vertical' },
            { label: t('flipBoth'), value: 'both' }
          ]
        },
        {
          id: 'wb-crop',
          label: t('wbCropLabel'),
          type: 'text',
          value: cropText,
          onChange: (val: unknown) => setCropText(String(val))
        }
      )
    }

    // 决策 7：仅宿主上报 'speed' 时渲染视频变速字段
    if (capability.extensions.speed) {
      workbenchFields.push({
        id: 'wb-speed',
        label: t('wbSpeedLabel'),
        type: 'select',
        value: speedFactor,
        onChange: (val: unknown) => setSpeedFactor(String(val)),
        options: [
          { label: t('speed100'), value: '1' },
          { label: t('speed050'), value: '0.5' },
          { label: t('speed075'), value: '0.75' },
          { label: t('speed125'), value: '1.25' },
          { label: t('speed150'), value: '1.5' },
          { label: t('speed200'), value: '2' }
        ]
      })
    }
  }

  const resultText = hasResults ? t('resultSummaryPart', { done: resultSummary.done, failed: resultSummary.failed }) : ''
  const summaryText = isImporting
    ? t('summaryImporting', { dirs: importProgress?.visitedDirs ?? 0, files: importProgress?.matchedFiles ?? 0 })
    : !inClient
      ? t('hostRequired')
      : files.length === 0
        ? t('summaryEmptyClient', { engine: engineStatusText })
        : t('summaryNormal', {
            engine: engineStatusText,
            selected: selectedFiles.length,
            total: files.length,
            bytes: selectedBytesText,
            result: resultText
          })

  const filterBarActions = running
    ? [
        {
          id: 'pick-files',
          label: t('btnPickFiles'),
          title: t('btnPickFiles'),
          style: 'secondary' as const,
          onAction: handleAddVideoFiles
        },
        {
          id: 'stop-batch',
          label: t('btnStopProcessing'),
          title: t('btnStopProcessing'),
          style: 'destructive' as const,
          onAction: () => {
            void handleCancelCurrentTask()
          }
        }
      ]
    : capability.overallStatus === 'needs_provisioning'
      ? [
          {
            id: 'download-engine',
            label: t('btnDownloadEngine'),
            title: t('btnDownloadEngine'),
            style: 'primary' as const,
            onAction: () => {
              void handleDownloadEngine()
            }
          },
          {
            id: 'pick-files',
            label: t('btnPickFiles'),
            title: t('btnPickFiles'),
            style: 'secondary' as const,
            onAction: handleAddVideoFiles
          }
        ]
      : selectedFiles.length > 0
        ? [
            {
              id: 'pick-files',
              label: t('btnPickFiles'),
              title: t('btnPickFiles'),
              style: 'secondary' as const,
              onAction: handleAddVideoFiles
            },
            {
              id: 'run-batch',
              label: t('btnRunBatch', { count: selectedFiles.length }),
              title: t('btnRunBatch', { count: selectedFiles.length }),
              style: 'primary' as const,
              onAction: () => {
                void executeBatch(selectedFiles)
              }
            }
          ]
        : [
            {
              id: 'pick-files',
              label: t('btnPickFiles'),
              title: t('btnPickFiles'),
              style: 'secondary' as const,
              onAction: handleAddVideoFiles
            },
            {
              id: 'pick-folder',
              label: t('btnPickFolder'),
              title: t('btnPickFolder'),
              style: 'secondary' as const,
              onAction: handleAddVideoFolder
            }
          ]

  return List({
    ...fileInputProps,
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isImporting || running || isProvisioning,
    actions: ActionPanel({
      children: [
        ...(capability.overallStatus === 'needs_provisioning'
          ? [
              Action({
                title: t('actionDownloadEngine'),
                icon: Icon.Download,
                onAction: handleDownloadEngine
              })
            ]
          : []),
        pickFilesAction(),
        pickFolderAction(),
        ...watermarkActions(),
        selectOutputDirAction(filesRef.current[0]?.parentDir)
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: t('dropdownTooltip'),
      value: taskId,
      onChange: (val) => setTaskId(getVideoTask(val).id),
      children: videoTasks.map((task) =>
        List.Dropdown.Item({
          title: t('dropdownItemTitle', { tag: task.tag }),
          value: task.id
        })
      )
    }),
    filterBar: {
      summaryText,
      actions: filterBarActions
    },
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: activeTask.tag,
      fields: workbenchFields as never,
      previewCard: {
        title: hasResults ? t('previewTitleResults') : t('previewTitleInfo'),
        badge:
          capability.overallStatus === 'needs_provisioning'
            ? t('previewBadgeNeedsProvision')
            : hasResults
              ? t('previewBadgeResults', { done: resultSummary.done, failed: resultSummary.failed })
              : t('previewBadgePending'),
        subtitle: t('previewSubtitle', { subtitle: activeTask.subtitle, suffix: OUTPUT_SUFFIX }),
        metrics: [
          { label: t('metricDone'), value: t('metricCountVal', { count: resultSummary.done }) },
          { label: t('metricFailed'), value: t('metricCountVal', { count: resultSummary.failed }) },
          { label: t('metricOutSize'), value: resultSummary.done > 0 ? formatBytes(resultSummary.outputBytes) : '—' },
          { label: t('metricExtensions'), value: extensionsSummaryText }
        ]
      }
    },
    subList: {
      title: t('subListTitle'),
      subtitle: t('subListSubtitle', { count: filteredFiles.length }),
      checkable: filteredFiles.length > 0,
      checked: allFilteredChecked
        ? true
        : filteredFiles.some((f) => checkedIds.includes(f.id))
          ? 'indeterminate'
          : false,
      onCheckChange: (checked) => setFilteredChecked(Boolean(checked)),
      emptyText: !inClient
        ? t('hostRequired')
        : q && files.length > 0
          ? t('emptyNoMatch')
          : t('summaryEmptyClient', { engine: engineStatusText }),
      items: rightQueueItems
    },
    children: [
      List.Section({
        title: t('sectionQueueTitle', { count: filteredFiles.length }),
        children: rightQueueItems
      })
    ]
  })
}

export default BatchVideoCommand
