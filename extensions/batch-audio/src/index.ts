/**
 * 批量音频转换界面（标准布局三：左侧参数工作台 + 右侧音频队列）
 *
 * - 启动自动调用 tool_runtime_capabilities；needs_provisioning 时展示「下载音频引擎」引导并调用 tool_runtime_ensure
 * - 导入文件自动调用 tool_media_probe 探测时长/采样率/声道
 * - 决策 7 特性探测门禁：
 *   * 增益（audioGainDb）与淡入淡出（audioFade）仅在 optionalExtensions 包含 'audio-filters' 时渲染和发送
 *   * 变速（speedFactor）仅在 optionalExtensions 包含 'speed' 时渲染和发送
 * - 转换中支持通过 tool_task_cancel 实时取消当前任务
 */

import {
  Action,
  ActionPanel,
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
  AUDIO_IMPORT_RULES,
  AUDIO_IMPORT_SUPPORTED_TEXT,
  cancelAudioTask,
  createAudioImportTransport,
  ensureAudioEngine,
  fileNameOf,
  formatBytes,
  formatDuration,
  isAudioDirAuthorized,
  isRealElectronHost,
  openAudioFileLocation,
  pickAudioFolderWithConfirm,
  pickAudioOutputDir,
  probeAudioCapabilities,
  probeAudioFiles,
  processAudioBatch,
  toAudioItem,
  type AudioCapabilityState,
  type AudioContainer,
  type AudioTranscodeSettings,
  type RealAudioFileItem
} from './logic.js'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import {
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  mergeByPath,
  normalizeFileInput,
  pickFiles,
  summarizeImport,
  type FileImportResult,
  type NormalizedFileInput
} from './file-import.js'
import { subscribeLegacyFileDrop, subscribeRuntimeProgress } from './tool-runtime.js'

export * from './logic.js'

export function BatchAudioCommand() {
  useLocale()
  const inClient = isRealElectronHost()
  const transport = createAudioImportTransport()

  const [capability, setCapability] = useState<AudioCapabilityState>({
    probeStatus: inClient ? 'needs_provisioning' : 'unsupported',
    transcodeStatus: inClient ? 'needs_provisioning' : 'unsupported',
    overallStatus: inClient ? 'needs_provisioning' : 'unsupported',
    extensions: { audioFilters: false, speed: false }
  })
  const [capChecked, setCapChecked] = useState<boolean>(!inClient)
  const [searchText, setSearchText] = useState<string>('')
  const [container, setContainer] = useState<AudioContainer>('mp3')
  const [bitrateKbps, setBitrateKbps] = useState<string>('320')
  const [sampleRateHz, setSampleRateHz] = useState<string>('keep')
  const [channels, setChannels] = useState<string>('keep')
  const [gainDb, setGainDb] = useState<string>('0')
  const [fadeSec, setFadeSec] = useState<string>('0')
  const [speedFactor, setSpeedFactor] = useState<string>('1')

  const [files, setFiles] = useState<RealAudioFileItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [isImporting, setIsImporting] = useState<boolean>(false)
  const [importProgress, setImportProgress] = useState<{ visitedDirs: number; matchedFiles: number } | null>(null)
  const [isProcessing, setIsProcessing] = useState<boolean>(false)
  const [isProvisioning, setIsProvisioning] = useState<boolean>(false)
  const [runningItemId, setRunningItemId] = useState<string | null>(null)
  const [lastResult, setLastResult] = useState<string>('')
  const [outputDir, setOutputDir] = useState<string>('')

  const mountedRef = useRef<boolean>(true)
  const authorizedDirsRef = useRef<string[]>([])
  const processingRef = useRef<boolean>(false)
  const stopRequestedRef = useRef<boolean>(false)
  const activeTaskIdRef = useRef<string | null>(null)
  const activeItemIdRef = useRef<string | null>(null)
  const importBatchRef = useRef<number>(0)
  const importAbortRef = useRef<AbortController | null>(null)
  const filesRef = useRef<RealAudioFileItem[]>([])
  filesRef.current = files
  const capabilityRef = useRef<AudioCapabilityState>(capability)
  capabilityRef.current = capability

  const refreshCapabilities = async () => {
    if (!inClient) {
      setCapChecked(true)
      return
    }
    const state = await probeAudioCapabilities()
    if (!mountedRef.current) return
    capabilityRef.current = state
    setCapability(state)
    setCapChecked(true)
  }

  const probeAddedItems = async (items: readonly RealAudioFileItem[]) => {
    if (!inClient || items.length === 0 || capabilityRef.current.probeStatus !== 'ready') return
    const res = await probeAudioFiles(items.map((item) => item.path))
    if (!mountedRef.current || !res.ok) return
    const probeMap = new Map<string, RealAudioFileItem['probe']>()
    items.forEach((item, index) => {
      const meta = res.items[index]
      if (meta) probeMap.set(item.id, meta)
    })
    if (probeMap.size === 0) return
    const next = filesRef.current.map((item) => {
      const meta = probeMap.get(item.id)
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

  const runAudioImport = async (
    loader: (
      signal: AbortSignal,
      onProgress: (progress: { visitedDirs: number; matchedFiles: number }) => void
    ) => Promise<FileImportResult>
  ) => {
    importAbortRef.current?.abort()
    const controller = new AbortController()
    importAbortRef.current = controller
    const batch = ++importBatchRef.current
    setIsImporting(true)
    setImportProgress(null)
    try {
      const result = await loader(controller.signal, (p) => {
        if (mountedRef.current && batch === importBatchRef.current) setImportProgress(p)
      })
      if (!mountedRef.current || batch !== importBatchRef.current) return
      const incoming = result.files.map(toAudioItem)
      const { merged, added, duplicates } = mergeByPath(filesRef.current, incoming, (f) => f.path)
      if (added.length > 0) {
        filesRef.current = merged
        setFiles(merged)
        setCheckedIds((prev) => Array.from(new Set([...prev, ...added.map((f) => f.id)])))
        void probeAddedItems(added)
      }
      const tip = summarizeImport(result, { added: added.length, duplicates }, AUDIO_IMPORT_SUPPORTED_TEXT)
      if (tip) {
        void showToast({ style: tip.ok ? Toast.Style.Success : Toast.Style.Failure, title: tip.title, message: tip.message })
      }
    } catch (err) {
      if (!mountedRef.current || batch !== importBatchRef.current) return
      void showToast({ style: Toast.Style.Failure, title: t('importFailedTitle'), message: friendlyFileError(err) })
    } finally {
      if (mountedRef.current && batch === importBatchRef.current) {
        importAbortRef.current = null
        setIsImporting(false)
        setImportProgress(null)
      }
    }
  }

  const handlePickAudioFiles = () => {
    void runAudioImport(() =>
      pickFiles(transport, AUDIO_IMPORT_RULES, { title: t('pickFilesTitle'), filterName: t('pickFilesFilterName') })
    )
  }

  const handlePickAudioFolder = () => {
    void runAudioImport((signal, onProgress) =>
      pickAudioFolderWithConfirm(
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

  const handleAudioFileInput = (input: NormalizedFileInput) => {
    void runAudioImport((signal, onProgress) =>
      expandInputPaths(transport, input.paths, AUDIO_IMPORT_RULES, {
        knownDirectories: input.directories,
        signal,
        onProgress
      })
    )
  }

  const updateActiveItemProgress = (percent: number) => {
    const itemId = activeItemIdRef.current
    if (!itemId) return
    const clamped = Math.max(0, Math.min(100, Math.round(percent)))
    const next = filesRef.current.map((entry) =>
      entry.id === itemId ? { ...entry, progressPercent: clamped } : entry
    )
    filesRef.current = next
    setFiles(next)
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    const unsubProgress = subscribeRuntimeProgress((event) => {
      if (!mountedRef.current || event.taskId !== activeTaskIdRef.current) return
      if (typeof event.percent === 'number' && Number.isFinite(event.percent)) {
        updateActiveItemProgress(event.percent)
      }
    })
    const disposeDrop = isDeclarativeFileInputSupported()
      ? undefined
      : subscribeLegacyFileDrop((envelope) => {
          const input = normalizeFileInput(envelope)
          if (input.paths.length > 0) handleAudioFileInput(input)
        })
    return () => {
      mountedRef.current = false
      importBatchRef.current += 1
      importAbortRef.current?.abort()
      unsubProgress()
      disposeDrop?.()
    }
  }, [])

  const handleDownloadEngine = async () => {
    if (!inClient || isProvisioning) return
    setIsProvisioning(true)
    try {
      const res = await ensureAudioEngine()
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

  const buildCurrentSettings = (): AudioTranscodeSettings => {
    const isLossless = container === 'flac' || container === 'wav'
    return {
      container,
      ...(!isLossless ? { audioBitrateKbps: Number(bitrateKbps) } : {}),
      ...(sampleRateHz !== 'keep' ? { audioSampleRateHz: Number(sampleRateHz) } : {}),
      ...(channels !== 'keep' ? { audioChannels: Number(channels) } : {}),
      ...(capability.extensions.audioFilters && Number(gainDb) !== 0 ? { audioGainDb: Number(gainDb) } : {}),
      ...(capability.extensions.audioFilters && Number(fadeSec) > 0 ? { fadeSec: Number(fadeSec) } : {}),
      ...(capability.extensions.speed && Number(speedFactor) !== 1 ? { speedFactor: Number(speedFactor) } : {})
    }
  }

  const handleCancelCurrentTask = async () => {
    stopRequestedRef.current = true
    const taskId = activeTaskIdRef.current
    if (!taskId) return
    const res = await cancelAudioTask(taskId)
    if (!mountedRef.current) return
    await showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? t('msgCancelled') : resolveErrorMessage(res, t('errTaskCancelled'))
    })
  }

  const handleSelectOutputDir = async (defaultPath?: string) => {
    const picked = await pickAudioOutputDir(defaultPath || outputDir || filesRef.current[0]?.parentDir)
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

  const runConversion = async (targets: RealAudioFileItem[]) => {
    if (processingRef.current) return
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
      await showToast({ style: Toast.Style.Failure, title: t('errSelectAudioFirst') })
      return
    }

    // 单选文件导入的源文件父目录未获目录读写授权：未设置自定义输出目录时，先一次性引导用户选择输出目录
    let effectiveOutputDir = outputDir.trim()
    const needsOutputAuth =
      !effectiveOutputDir && targets.some((item) => !isAudioDirAuthorized(item.parentDir, authorizedDirsRef.current))
    if (needsOutputAuth) {
      const picked = await pickAudioOutputDir(targets[0]?.parentDir)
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

    processingRef.current = true
    stopRequestedRef.current = false
    setIsProcessing(true)
    try {
      const settings: AudioTranscodeSettings = {
        ...buildCurrentSettings(),
        ...(effectiveOutputDir ? { outputDir: effectiveOutputDir } : {})
      }
      const result = await processAudioBatch(targets, settings, capabilityRef.current.extensions, {
        authorizedOutputDirs: authorizedDirsRef.current,
        shouldSkip: (id) => !filesRef.current.some((item) => item.id === id),
        shouldStop: () => stopRequestedRef.current,
        onStart: (id, taskId) => {
          activeItemIdRef.current = id
          activeTaskIdRef.current = taskId
          setRunningItemId(id)
          const next = filesRef.current.map((item) =>
            item.id === id ? { ...item, progressPercent: 0 } : item
          )
          filesRef.current = next
          setFiles(next)
        },
        onDone: (id, outcome) => {
          if (activeItemIdRef.current === id) {
            activeItemIdRef.current = null
            activeTaskIdRef.current = null
          }
          setRunningItemId((curr) => (curr === id ? null : curr))
          const next = filesRef.current.map((item) =>
            item.id === id ? { ...item, outcome, progressPercent: undefined } : item
          )
          filesRef.current = next
          setFiles(next)
        }
      })
      if (!mountedRef.current) return
      const summary = t('runSummary', {
        completed: result.completed,
        failed: result.failed,
        cancelled: result.cancelled > 0 ? t('runCancelledPart', { count: result.cancelled }) : ''
      })
      setLastResult(summary)
      await showToast({
        style: result.failed === 0 && result.cancelled === 0 ? Toast.Style.Success : Toast.Style.Failure,
        title: result.failed === 0 && result.cancelled === 0 ? t('runSuccessTitle') : t('runPartialTitle'),
        message: result.errors[0] ? `${summary}; ${result.errors[0]}` : summary
      })
    } finally {
      activeTaskIdRef.current = null
      activeItemIdRef.current = null
      processingRef.current = false
      stopRequestedRef.current = false
      if (mountedRef.current) {
        setRunningItemId(null)
        setIsProcessing(false)
      }
    }
  }

  const handleRemoveItem = (file: RealAudioFileItem) => {
    if (runningItemId === file.id) {
      void showToast({ style: Toast.Style.Failure, title: t('removeBusy') })
      return
    }
    const next = filesRef.current.filter((item) => item.id !== file.id)
    filesRef.current = next
    setFiles(next)
    setCheckedIds((prev) => prev.filter((id) => id !== file.id))
  }

  const handleClearList = () => {
    if (processingRef.current) {
      void showToast({ style: Toast.Style.Failure, title: t('clearBusy') })
      return
    }
    importBatchRef.current += 1
    importAbortRef.current?.abort()
    importAbortRef.current = null
    setIsImporting(false)
    setImportProgress(null)
    filesRef.current = []
    setFiles([])
    setCheckedIds([])
    setLastResult('')
  }

  const fileInputProps = createImportInputProps(handleAudioFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  const q = searchText.trim().toLowerCase()
  const filteredFiles = files.filter(
    (f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
  )
  const selectedFiles = files.filter((f) => checkedIds.includes(f.id))
  const totalKnownBytes = selectedFiles.reduce((s, f) => s + (f.sizeBytes ?? 0), 0)
  const selectedUnknownCount = selectedFiles.filter((f) => f.sizeBytes === null).length
  const selectedBytesText =
    selectedFiles.length > 0 && selectedUnknownCount === selectedFiles.length
      ? t('sizeUnknown')
      : `${formatBytes(totalKnownBytes)}${selectedUnknownCount > 0 ? t('unknownSizeCount', { count: selectedUnknownCount }) : ''}`
  const doneCount = files.filter((f) => f.outcome?.status === 'done').length
  const allFilteredChecked = filteredFiles.length > 0 && filteredFiles.every((f) => checkedIds.includes(f.id))

  const toggleAllFiltered = () => {
    const visibleIds = new Set(filteredFiles.map((f) => f.id))
    setCheckedIds((prev) =>
      allFilteredChecked ? prev.filter((id) => !visibleIds.has(id)) : Array.from(new Set([...prev, ...visibleIds]))
    )
  }

  const engineStatusText = !capChecked
    ? t('engineChecking')
    : capability.overallStatus === 'ready'
      ? t('engineReady')
      : capability.overallStatus === 'needs_provisioning'
        ? t('engineNeedsProvision')
        : t('engineUnsupported')

  const enabledExtensionsText = (() => {
    const parts: string[] = []
    if (capability.extensions.audioFilters) parts.push(t('extAudioFilters'))
    if (capability.extensions.speed) parts.push(t('extSpeed'))
    return parts.length > 0 ? parts.join(' · ') : t('extNone')
  })()

  const pickFilesAction = () =>
    Action({
      title: t('actionPickFilesEllipsis'),
      icon: Icon.Plus,
      shortcut: { modifiers: ['ctrl'], key: 'o' },
      onAction: handlePickAudioFiles
    })

  const pickFolderAction = () =>
    Action({
      title: t('actionPickFolderEllipsis'),
      icon: Icon.Folder,
      shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' },
      onAction: handlePickAudioFolder
    })

  const rightQueueItems = filteredFiles.map((f) => {
    const isChecked = checkedIds.includes(f.id)
    const isItemRunning = runningItemId === f.id
    const accessories: Array<Record<string, unknown>> = []

    if (isItemRunning) {
      const pct = typeof f.progressPercent === 'number' ? f.progressPercent : 0
      accessories.push({ progress: pct / 100 })
      accessories.push({ tag: { value: pct > 0 ? t('tagRunning', { percent: pct }) : t('tagProcessing') } })
    } else if (f.outcome?.status === 'done') {
      accessories.push({ tag: { value: t('tagDone', { size: formatBytes(f.outcome.outputBytes) }) } })
    } else if (f.outcome?.status === 'failed') {
      accessories.push({ tag: { value: t('tagFailed'), color: Color.Red } })
    } else if (f.outcome?.status === 'cancelled') {
      accessories.push({ tag: { value: t('tagCancelled') } })
    } else {
      accessories.push({ tag: { value: t('tagPending') } })
    }
    accessories.push({ text: f.sizeBytes === null ? t('sizeUnknown') : formatBytes(f.sizeBytes) })

    let subtitle = f.parentDir
    if (f.outcome?.status === 'done') {
      subtitle = t('subDone', { name: fileNameOf(f.outcome.outputPath) })
    } else if (f.outcome?.status === 'failed') {
      subtitle = t('subFailed', { error: f.outcome.error })
    } else if (f.probe) {
      const metaParts = [
        f.probe.codec?.toUpperCase(),
        f.probe.sampleRateHz ? `${(f.probe.sampleRateHz / 1000).toFixed(1)}kHz` : '',
        f.probe.channels ? `${f.probe.channels}ch` : ''
      ].filter(Boolean)
      subtitle = t('subProbed', {
        duration: formatDuration(f.probe.durationSec),
        meta: metaParts.join(' · ') || f.parentDir
      })
    }

    const revealTarget = f.outcome?.status === 'done' ? f.outcome.outputPath : f.path
    const primaryAction = isProcessing
      ? Action({
          title: t('actionCancelCurrent'),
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
            title: t('actionRunBatch', { count: selectedFiles.length }),
            icon: Icon.Bolt,
            onAction: () => runConversion(selectedFiles)
          })

    return List.Item({
      id: f.id,
      title: f.name,
      subtitle,
      checkable: true,
      checked: isChecked,
      onCheckChange: (c) => {
        setCheckedIds((prev) => (c ? Array.from(new Set([...prev, f.id])) : prev.filter((id) => id !== f.id)))
      },
      icon: { source: Icon.Music },
      accessories,
      actions: ActionPanel({
        title: f.name,
        children: [
          primaryAction,
          Action({
            title: t('actionRevealInFolder'),
            icon: Icon.Folder,
            shortcut: { modifiers: ['ctrl'], key: 'enter' },
            onAction: () => {
              void openAudioFileLocation(revealTarget)
            }
          }),
          ...(!isProcessing
            ? [
                Action({
                  title: t('actionRunSingle'),
                  icon: Icon.Play,
                  onAction: () => runConversion([f])
                }),
                Action({
                  title: t('actionProbeSingle'),
                  icon: Icon.Info,
                  onAction: () => probeAddedItems([f])
                })
              ]
            : []),
          ActionPanel.Section({
            title: t('sectionList'),
            children: [
              ...(isItemRunning
                ? []
                : [
                    Action({
                      title: t('actionRemove'),
                      icon: Icon.Minus,
                      shortcut: { modifiers: ['ctrl'], key: 'backspace' },
                      onAction: () => handleRemoveItem(f)
                    })
                  ]),
              pickFilesAction(),
              pickFolderAction(),
              Action({
                title: t('actionSelectOutputDir'),
                icon: Icon.Folder,
                onAction: () => {
                  void handleSelectOutputDir(f.parentDir)
                }
              }),
              Action({
                title: allFilteredChecked ? t('actionDeselectAll') : t('actionSelectAll'),
                icon: Icon.CheckCircle,
                shortcut: { modifiers: ['ctrl'], key: 'a' },
                onAction: toggleAllFiltered
              }),
              Action({
                title: t('actionClearList'),
                icon: Icon.Trash,
                style: Action.Style.Destructive,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                onAction: handleClearList
              })
            ]
          })
        ]
      })
    })
  })

  const isLossless = container === 'flac' || container === 'wav'

  // 构建左侧参数面板字段（严格按 optionalExtensions 探测动态展示高级滤镜与变速参数）
  const workbenchFields: Array<Record<string, unknown>> = [
    {
      id: 'wb-output-format',
      label: t('wbFormatLabel'),
      type: 'select',
      value: container,
      onChange: (val: unknown) => setContainer(String(val) as AudioContainer),
      options: [
        { label: t('optMp3'), value: 'mp3' },
        { label: t('optFlac'), value: 'flac' },
        { label: t('optWav'), value: 'wav' },
        { label: t('optAac'), value: 'aac' },
        { label: t('optOgg'), value: 'ogg' }
      ]
    },
    isLossless
      ? {
          id: 'wb-bitrate',
          label: t('wbBitrateLabel'),
          type: 'info',
          value: t('bitrateLossless')
        }
      : {
          id: 'wb-bitrate',
          label: t('wbBitrateLabel'),
          type: 'select',
          value: bitrateKbps,
          onChange: (val: unknown) => setBitrateKbps(String(val)),
          options: [
            { label: t('bitrate320'), value: '320' },
            { label: t('bitrate256'), value: '256' },
            { label: t('bitrate192'), value: '192' },
            { label: t('bitrate128'), value: '128' }
          ]
        },
    {
      id: 'wb-samplerate',
      label: t('wbSampleRateLabel'),
      type: 'select',
      value: sampleRateHz,
      onChange: (val: unknown) => setSampleRateHz(String(val)),
      options: [
        { label: t('sampleKeep'), value: 'keep' },
        { label: t('sample48k'), value: '48000' },
        { label: t('sample44k'), value: '44100' },
        { label: t('sample32k'), value: '32000' }
      ]
    },
    {
      id: 'wb-channels',
      label: t('wbChannelsLabel'),
      type: 'select',
      value: channels,
      onChange: (val: unknown) => setChannels(String(val)),
      options: [
        { label: t('chKeep'), value: 'keep' },
        { label: t('chStereo'), value: '2' },
        { label: t('chMono'), value: '1' }
      ]
    }
  ]

  // 决策 7：仅宿主上报 'audio-filters' 时才在 UI 展示增益与淡入淡出控件
  if (capability.extensions.audioFilters) {
    workbenchFields.push(
      {
        id: 'wb-audio-gain',
        label: t('wbGainLabel'),
        type: 'select',
        value: gainDb,
        onChange: (val: unknown) => setGainDb(String(val)),
        options: [
          { label: t('gainNone'), value: '0' },
          { label: t('gainPlus3'), value: '3' },
          { label: t('gainPlus6'), value: '6' },
          { label: t('gainMinus3'), value: '-3' },
          { label: t('gainMinus6'), value: '-6' }
        ]
      },
      {
        id: 'wb-audio-fade',
        label: t('wbFadeLabel'),
        type: 'select',
        value: fadeSec,
        onChange: (val: unknown) => setFadeSec(String(val)),
        options: [
          { label: t('fadeNone'), value: '0' },
          { label: t('fade1s'), value: '1' },
          { label: t('fade2s'), value: '2' },
          { label: t('fade3s'), value: '3' }
        ]
      }
    )
  }

  // 决策 7：仅宿主上报 'speed' 时才在 UI 展示变速控件
  if (capability.extensions.speed) {
    workbenchFields.push({
      id: 'wb-speed',
      label: t('wbSpeedLabel'),
      type: 'select',
      value: speedFactor,
      onChange: (val: unknown) => setSpeedFactor(String(val)),
      options: [
        { label: t('speed100'), value: '1' },
        { label: t('speed075'), value: '0.75' },
        { label: t('speed125'), value: '1.25' },
        { label: t('speed150'), value: '1.5' },
        { label: t('speed200'), value: '2' }
      ]
    })
  }

  workbenchFields.push(
    {
      id: 'wb-engine',
      label: t('wbEngineLabel'),
      type: 'info',
      value: engineStatusText
    },
    {
      id: 'wb-outdir',
      label: t('wbOutdirLabel'),
      type: 'info',
      value: outputDir || t('wbOutdirValue', { ext: container })
    }
  )

  const summaryText = isImporting
    ? t('summaryImporting', { dirs: importProgress?.visitedDirs ?? 0, files: importProgress?.matchedFiles ?? 0 })
    : !inClient
      ? t('hostRequired')
      : files.length === 0
        ? t('summaryEmptyClient', { engine: engineStatusText })
        : t('summaryNormal', {
            engine: engineStatusText,
            last: lastResult ? `${lastResult} · ` : '',
            selected: selectedFiles.length,
            total: files.length,
            bytes: selectedBytesText
          })

  const filterBarActions = isProcessing
    ? [
        {
          id: 'run-batch',
          label: t('btnProcessing'),
          title: t('btnProcessing'),
          style: 'primary' as const,
          disabled: true,
          onAction: () => {}
        },
        {
          id: 'cancel-task',
          label: t('btnCancelTask'),
          title: t('btnCancelTask'),
          style: 'secondary' as const,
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
            onAction: handlePickAudioFiles
          }
        ]
      : selectedFiles.length > 0
        ? [
            {
              id: 'pick-files',
              label: t('btnPickFiles'),
              title: t('btnPickFiles'),
              style: 'secondary' as const,
              onAction: handlePickAudioFiles
            },
            {
              id: 'run-batch',
              label: t('btnRunBatch', { count: selectedFiles.length }),
              title: t('btnRunBatch', { count: selectedFiles.length }),
              style: 'primary' as const,
              disabled: isProcessing,
              onAction: () => {
                void runConversion(selectedFiles)
              }
            }
          ]
        : [
            {
              id: 'pick-files',
              label: t('btnPickFiles'),
              title: t('btnPickFiles'),
              style: 'secondary' as const,
              onAction: handlePickAudioFiles
            },
            {
              id: 'pick-folder',
              label: t('btnPickFolder'),
              title: t('btnPickFolder'),
              style: 'secondary' as const,
              onAction: handlePickAudioFolder
            }
          ]

  return List({
    ...fileInputProps,
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isImporting || isProcessing || isProvisioning,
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
        pickFolderAction()
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: t('dropdownTooltip'),
      value: container,
      onChange: (val) => setContainer(val as AudioContainer),
      children: [
        List.Dropdown.Item({ title: t('optMp3'), value: 'mp3' }),
        List.Dropdown.Item({ title: t('optFlac'), value: 'flac' }),
        List.Dropdown.Item({ title: t('optWav'), value: 'wav' }),
        List.Dropdown.Item({ title: t('optAac'), value: 'aac' }),
        List.Dropdown.Item({ title: t('optOgg'), value: 'ogg' })
      ]
    }),
    filterBar: {
      summaryText,
      actions: filterBarActions
    },
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: workbenchFields as never,
      previewCard: {
        title: t('previewTitle'),
        badge:
          capability.overallStatus === 'needs_provisioning'
            ? t('previewBadgeNeedsProvision')
            : t('previewBadgeReady', { count: selectedFiles.length }),
        subtitle: t('previewSubtitle', { ext: container.toUpperCase() }),
        metrics: [
          { label: t('metricRawSize'), value: selectedBytesText },
          { label: t('metricEngine'), value: engineStatusText },
          { label: t('metricExtensions'), value: enabledExtensionsText },
          { label: t('metricSelectedCount'), value: t('metricSelectedCountVal', { done: doneCount, total: files.length }) }
        ]
      }
    },
    subList: {
      title: t('subListTitle'),
      subtitle: t('subListSubtitle', { count: filteredFiles.length, bytes: selectedBytesText }),
      checkable: filteredFiles.length > 0,
      checked: allFilteredChecked
        ? true
        : filteredFiles.some((f) => checkedIds.includes(f.id))
          ? 'indeterminate'
          : false,
      onCheckChange: () => toggleAllFiltered(),
      emptyText: !inClient ? t('hostRequired') : q && files.length > 0 ? t('emptyNoMatch') : t('emptyDefault'),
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

export default BatchAudioCommand
