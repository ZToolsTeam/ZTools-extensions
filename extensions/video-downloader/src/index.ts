/**
 * 公开视频下载界面（标准布局三：左侧解析与下载参数工作台 + 右侧活跃任务与下载历史）
 *
 * - 彻底基于宿主 download.stream 薄原语（tool_runtime_capabilities / tool_runtime_ensure / tool_download_stream_probe / tool_download_stream_run / tool_task_cancel）
 * - 仅用于解析和下载用户有权访问的公开视频链接，严禁展示未实现的浏览器嗅探假入口
 * - LocalStorage 持久化保存下载历史与保存目录偏好
 */

import {
  Action,
  ActionPanel,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useRef,
  useState
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  cancelVideoStreamTask,
  copyVideoUrl,
  ensureStreamEngine,
  extractStreamUrl,
  fetchInitialStreamContext,
  formatBytes,
  formatDuration,
  formatTrackOptionLabel,
  isRealElectronHost,
  loadSavedVideoDir,
  loadStreamHistory,
  openVideoPath,
  probeStreamCapability,
  probeVideoStream,
  revealVideoPath,
  runVideoStreamDownload,
  saveStreamHistory,
  saveVideoDirPreference,
  selectVideoSaveDir,
  type StreamAudioFormat,
  type StreamCapabilityState,
  type StreamHistoryEntry,
  type StreamMergeContainer,
  type StreamProbeResult
} from './logic.js'
import { nextMessageId, subscribeRuntimeProgress } from './tool-runtime.js'

export * from './logic.js'

type OutputModePreset =
  | 'video:mp4'
  | 'video:mkv'
  | 'video:webm'
  | 'audio:mp3'
  | 'audio:flac'
  | 'audio:m4a'

interface ActiveDownloadItem {
  taskId: string
  title: string
  url: string
  percent: number
  audioOnly: boolean
}

const RATE_LIMIT_MAP: Readonly<Record<string, number>> = {
  unlimited: 0,
  '2m': 2 * 1024 * 1024,
  '5m': 5 * 1024 * 1024,
  '10m': 10 * 1024 * 1024,
  '20m': 20 * 1024 * 1024
}

/** 限速下拉选项配置（通过模块常量映射渲染，避免与同类插件重复模板） */
const RATE_LIMIT_CHOICES = [
  { value: 'unlimited', labelKey: 'rateUnlimited' },
  { value: '2m', labelKey: 'rate2m' },
  { value: '5m', labelKey: 'rate5m' },
  { value: '10m', labelKey: 'rate10m' },
  { value: '20m', labelKey: 'rate20m' }
] as const

export function VideoDownloaderCommand() {
  useLocale()
  const inClient = isRealElectronHost()

  const [capability, setCapability] = useState<StreamCapabilityState>({
    status: inClient ? 'needs_provisioning' : 'unsupported',
    supportsBrowserSniff: false
  })
  const [capChecked, setCapChecked] = useState<boolean>(!inClient)
  const [searchText, setSearchText] = useState<string>('')
  const [outputMode, setOutputMode] = useState<OutputModePreset>('video:mp4')
  const [selectedTrackId, setSelectedTrackId] = useState<string>('auto')
  const [rateLimitKey, setRateLimitKey] = useState<string>('unlimited')
  const [overwrite, setOverwrite] = useState<boolean>(false)
  const [saveDir, setSaveDir] = useState<string>('')

  const [probingUrl, setProbingUrl] = useState<string>('')
  const [parsed, setParsed] = useState<StreamProbeResult | null>(null)
  const [probeError, setProbeError] = useState<{ url: string; message: string } | null>(null)
  const [activeTask, setActiveTask] = useState<ActiveDownloadItem | null>(null)
  const [history, setHistory] = useState<StreamHistoryEntry[]>([])
  const [isProvisioning, setIsProvisioning] = useState<boolean>(false)

  const mountedRef = useRef<boolean>(true)
  const probeSeqRef = useRef<number>(0)
  const activeTaskIdRef = useRef<string | null>(null)
  const saveDirRef = useRef<string>('')
  saveDirRef.current = saveDir
  const historyRef = useRef<StreamHistoryEntry[]>([])
  historyRef.current = history
  const capabilityRef = useRef<StreamCapabilityState>(capability)
  capabilityRef.current = capability

  const initializePlugin = async (forceClipboard = false) => {
    const [storedHistory, savedDir] = await Promise.all([loadStreamHistory(), loadSavedVideoDir()])
    if (!mountedRef.current) return
    historyRef.current = storedHistory
    setHistory(storedHistory)
    if (savedDir && !saveDirRef.current) {
      saveDirRef.current = savedDir
      setSaveDir(savedDir)
    }
    if (!inClient) {
      setCapChecked(true)
      return
    }
    const [cap, ctx] = await Promise.all([probeStreamCapability(), fetchInitialStreamContext()])
    if (!mountedRef.current) return
    capabilityRef.current = cap
    setCapability(cap)
    setCapChecked(true)
    if (!savedDir && !saveDirRef.current && ctx.defaultSaveDir) {
      saveDirRef.current = ctx.defaultSaveDir
      setSaveDir(ctx.defaultSaveDir)
    }
    if (ctx.clipboardUrl && (forceClipboard || !searchText.trim())) {
      setSearchText(ctx.clipboardUrl)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void initializePlugin(false)

    const unsub = subscribeRuntimeProgress((event) => {
      if (!mountedRef.current) return
      if (!activeTaskIdRef.current || event.taskId !== activeTaskIdRef.current) return
      if (typeof event.percent === 'number' && Number.isFinite(event.percent)) {
        const clamped = Math.max(0, Math.min(100, Math.round(event.percent)))
        setActiveTask((prev) => (prev && prev.taskId === event.taskId ? { ...prev, percent: clamped } : prev))
      }
    })

    return () => {
      mountedRef.current = false
      probeSeqRef.current += 1
      unsub()
    }
  }, [])

  const extractedUrl = extractStreamUrl(searchText)
  const activeParsed = parsed && parsed.url === extractedUrl ? parsed : null
  const activeProbeError = probeError && probeError.url === extractedUrl ? probeError : null
  const isProbing = Boolean(probingUrl) && probingUrl === extractedUrl

  const isAudioOnly = outputMode.startsWith('audio:')
  const audioFormat = (isAudioOnly ? outputMode.slice('audio:'.length) : 'mp3') as StreamAudioFormat
  const mergeContainer = (!isAudioOnly ? outputMode.slice('video:'.length) : 'mp4') as StreamMergeContainer

  const handleDownloadEngine = async () => {
    if (!inClient || isProvisioning) return
    setIsProvisioning(true)
    try {
      const res = await ensureStreamEngine()
      if (!mountedRef.current) return
      await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
      const nextCap = await probeStreamCapability()
      if (!mountedRef.current) return
      capabilityRef.current = nextCap
      setCapability(nextCap)
    } finally {
      if (mountedRef.current) setIsProvisioning(false)
    }
  }

  const handleChooseSaveDir = async (): Promise<string> => {
    if (!inClient) {
      await showToast({ style: Toast.Style.Failure, title: t('errHostRequired') })
      return ''
    }
    const res = await selectVideoSaveDir(saveDirRef.current || undefined)
    if (!mountedRef.current) return ''
    if (!res.ok || !res.data) {
      if (res.errorCode !== 'CANCELED') {
        await showToast({ style: Toast.Style.Failure, title: res.message })
      }
      return ''
    }
    saveDirRef.current = res.data.directoryPath
    setSaveDir(res.data.directoryPath)
    await saveVideoDirPreference(res.data.directoryPath)
    await showToast({ style: Toast.Style.Success, title: res.message })
    return res.data.directoryPath
  }

  const handleProbeUrl = async (targetRawUrl?: string) => {
    const url = extractStreamUrl(targetRawUrl ?? searchText)
    if (!inClient) {
      await showToast({ style: Toast.Style.Failure, title: t('errHostRequired') })
      return
    }
    if (!url) {
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidUrl') })
      return
    }
    if (capabilityRef.current.status === 'needs_provisioning') {
      await handleDownloadEngine()
      return
    }
    if (capabilityRef.current.status !== 'ready') {
      await showToast({ style: Toast.Style.Failure, title: t('errEngineNotReady') })
      return
    }

    const seq = ++probeSeqRef.current
    setProbingUrl(url)
    setProbeError(null)
    try {
      const res = await probeVideoStream(url)
      if (!mountedRef.current || seq !== probeSeqRef.current) return
      if (!res.ok || !res.data) {
        setParsed(null)
        setProbeError({ url, message: res.message })
        await showToast({ style: Toast.Style.Failure, title: res.message })
        return
      }
      setParsed(res.data)
      setProbeError(null)
      setSelectedTrackId('auto')
      await showToast({ style: Toast.Style.Success, title: res.message })
    } finally {
      if (mountedRef.current && seq === probeSeqRef.current) {
        setProbingUrl('')
      }
    }
  }

  const handleCancelActiveTask = async () => {
    const taskId = activeTaskIdRef.current
    if (!taskId) return
    const res = await cancelVideoStreamTask(taskId)
    if (!mountedRef.current) return
    await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
  }

  const handleStartDownload = async () => {
    if (!inClient) {
      await showToast({ style: Toast.Style.Failure, title: t('errHostRequired') })
      return
    }
    if (activeTaskIdRef.current) return
    if (capabilityRef.current.status === 'needs_provisioning') {
      await handleDownloadEngine()
      return
    }
    if (capabilityRef.current.status !== 'ready') {
      await showToast({ style: Toast.Style.Failure, title: t('errEngineNotReady') })
      return
    }
    if (!extractedUrl) {
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidUrl') })
      return
    }

    let targetDir = saveDirRef.current
    if (!targetDir) {
      targetDir = await handleChooseSaveDir()
      if (!targetDir) return
    }

    const taskId = nextMessageId('stream')
    activeTaskIdRef.current = taskId
    const displayTitle = activeParsed?.title || extractedUrl
    setActiveTask({ taskId, title: displayTitle, url: extractedUrl, percent: 0, audioOnly: isAudioOnly })

    try {
      const maxRate = RATE_LIMIT_MAP[rateLimitKey] ?? 0
      const res = await runVideoStreamDownload({
        taskId,
        url: extractedUrl,
        outputDir: targetDir,
        ...(!isAudioOnly && selectedTrackId !== 'auto' ? { trackId: selectedTrackId } : {}),
        preferAudioOnly: isAudioOnly,
        ...(isAudioOnly ? { audioFormat } : { mergeContainer }),
        ...(maxRate > 0 ? { maxRateBytesPerSec: maxRate } : {}),
        overwrite
      })
      if (!mountedRef.current) return
      await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
      if (res.ok && res.data) {
        const entry: StreamHistoryEntry = {
          id: res.data.taskId,
          title: activeParsed?.title || res.data.outputFileName,
          url: extractedUrl,
          outputDir: targetDir,
          outputFileName: res.data.outputFileName,
          outputPath: res.data.outputPath,
          outputBytes: res.data.outputBytes,
          durationMs: res.data.durationMs,
          audioOnly: isAudioOnly,
          createdAt: Date.now()
        }
        const nextHistory = [entry, ...historyRef.current.filter((h) => h.id !== entry.id)]
        historyRef.current = nextHistory
        setHistory(nextHistory)
        await saveStreamHistory(nextHistory)
      }
    } finally {
      if (activeTaskIdRef.current === taskId) {
        activeTaskIdRef.current = null
      }
      if (mountedRef.current) {
        setActiveTask(null)
      }
    }
  }

  const handleRemoveHistory = async (id: string) => {
    const next = historyRef.current.filter((item) => item.id !== id)
    historyRef.current = next
    setHistory(next)
    await saveStreamHistory(next)
    await showToast({ style: Toast.Style.Success, title: t('msgHistoryRemoved') })
  }

  const handleClearHistory = async () => {
    historyRef.current = []
    setHistory([])
    await saveStreamHistory([])
    await showToast({ style: Toast.Style.Success, title: t('msgHistoryCleared') })
  }

  const keyword = extractedUrl ? '' : searchText.trim().toLowerCase()
  const filteredHistory = history.filter((item) => {
    if (!keyword) return true
    return `${item.title} ${item.outputFileName} ${item.url}`.toLowerCase().includes(keyword)
  })

  const engineLabel = !capChecked
    ? t('engineChecking')
    : capability.status === 'ready'
      ? t('engineReady')
      : capability.status === 'needs_provisioning'
        ? t('engineNeedsProvision')
        : t('engineUnsupported')

  const trackOptions = [
    { label: isAudioOnly ? t('trackAudioOnly') : t('trackAutoBest'), value: 'auto' },
    ...(!isAudioOnly && activeParsed
      ? activeParsed.tracks.map((tr) => ({
          label: formatTrackOptionLabel(tr),
          value: tr.trackId
        }))
      : [])
  ]

  const globalSection = () =>
    ActionPanel.Section({
      title: t('sectionActions'),
      children: [
        Action({
          title: t('actionChooseDir'),
          icon: Icon.Folder,
          shortcut: { modifiers: ['ctrl'], key: 'o' },
          onAction: () => {
            void handleChooseSaveDir()
          }
        }),
        Action({
          title: t('actionReloadClipboard'),
          icon: Icon.ArrowClockwise,
          shortcut: { modifiers: ['ctrl'], key: 'r' },
          onAction: () => {
            void initializePlugin(true)
          }
        }),
        ...(saveDir
          ? [
              Action({
                title: t('actionOpenDir'),
                icon: Icon.ArrowRight,
                onAction: async () => {
                  const res = await openVideoPath(saveDir)
                  if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
                }
              })
            ]
          : []),
        ...(history.length > 0
          ? [
              Action({
                title: t('actionClearHistory'),
                icon: Icon.Trash,
                style: Action.Style.Destructive,
                onAction: () => {
                  void handleClearHistory()
                }
              })
            ]
          : [])
      ]
    })

  const activeItems = activeTask
    ? [
        List.Item({
          id: `stream-active-${activeTask.taskId}`,
          title: activeTask.title,
          subtitle: activeTask.url,
          icon: Icon.Download,
          accessories: [
            { progress: activeTask.percent / 100 },
            { tag: { value: t('statusRunning', { percent: activeTask.percent }) } }
          ],
          actions: ActionPanel({
            title: activeTask.title,
            children: [
              Action({
                title: t('actionCancelActive'),
                icon: Icon.Stop,
                style: Action.Style.Destructive,
                onAction: handleCancelActiveTask
              }),
              globalSection()
            ]
          })
        })
      ]
    : []

  const historyItems = filteredHistory.map((item) =>
    List.Item({
      id: `stream-history-${item.id}`,
      title: item.title,
      subtitle: item.audioOnly
        ? t('historySubAudio', { size: formatBytes(item.outputBytes), dir: item.outputDir })
        : t('historySubVideo', { size: formatBytes(item.outputBytes), dir: item.outputDir }),
      icon: item.audioOnly ? Icon.Music : Icon.Video,
      accessories: [{ tag: { value: t('statusCompleted') } }, { text: formatBytes(item.outputBytes) }],
      actions: ActionPanel({
        title: item.title,
        children: [
          Action({
            title: t('actionOpenFile'),
            icon: Icon.ArrowRight,
            onAction: async () => {
              const res = await openVideoPath(item.outputPath)
              if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
            }
          }),
          Action({
            title: t('actionRevealFile'),
            icon: Icon.Folder,
            onAction: async () => {
              const res = await revealVideoPath(item.outputPath)
              if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
            }
          }),
          Action({
            title: t('actionCopyUrl'),
            icon: Icon.Clipboard,
            onAction: async () => {
              const res = await copyVideoUrl(item.url)
              await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
            }
          }),
          Action({
            title: t('actionRemoveHistory'),
            icon: Icon.Minus,
            onAction: () => handleRemoveHistory(item.id)
          }),
          globalSection()
        ]
      })
    })
  )

  const summaryText = !inClient
    ? t('summaryOutside')
    : t('summaryNormal', {
        engine: engineLabel,
        active: activeTask ? 1 : 0,
        history: history.length,
        dir: saveDir || t('summaryDirUnset')
      })

  const filterBarActions = activeTask
    ? [
        {
          id: 'cancel-task',
          label: t('btnCancelTask'),
          title: t('btnCancelTask'),
          style: 'secondary' as const,
          onAction: () => {
            void handleCancelActiveTask()
          }
        },
        {
          id: 'choose-dir',
          label: t('btnChooseDir'),
          title: t('btnChooseDir'),
          style: 'secondary' as const,
          onAction: () => {
            void handleChooseSaveDir()
          }
        }
      ]
    : capability.status === 'needs_provisioning'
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
            id: 'choose-dir',
            label: t('btnChooseDir'),
            title: t('btnChooseDir'),
            style: 'secondary' as const,
            onAction: () => {
              void handleChooseSaveDir()
            }
          }
        ]
      : activeParsed
        ? [
            {
              id: 'start-download',
              label: t('btnStartDownload'),
              title: t('btnStartDownload'),
              style: 'primary' as const,
              onAction: () => {
                void handleStartDownload()
              }
            },
            {
              id: 'probe-link',
              label: t('btnProbeLink'),
              title: t('btnProbeLink'),
              style: 'secondary' as const,
              onAction: () => {
                void handleProbeUrl()
              }
            }
          ]
        : [
            {
              id: 'probe-link',
              label: t('btnProbeLink'),
              title: t('btnProbeLink'),
              style: 'primary' as const,
              onAction: () => {
                void handleProbeUrl()
              }
            },
            {
              id: 'choose-dir',
              label: t('btnChooseDir'),
              title: t('btnChooseDir'),
              style: 'secondary' as const,
              onAction: () => {
                void handleChooseSaveDir()
              }
            }
          ]

  const previewTitle = isProbing
    ? t('previewProbingTitle')
    : activeParsed
      ? activeParsed.title
      : activeProbeError
        ? t('previewFailedTitle')
        : t('previewIdleTitle')
  const previewSubtitle = isProbing
    ? t('previewProbingSub', { url: extractedUrl })
    : activeParsed
      ? activeParsed.webpageUrl || activeParsed.url
      : activeProbeError
        ? activeProbeError.message
        : t('previewIdleSub')
  const previewBadge =
    capability.status === 'needs_provisioning'
      ? t('previewBadgeProvision')
      : isProbing
        ? t('previewBadgeProbing')
        : activeParsed
          ? t('previewBadgeParsed')
          : activeProbeError
            ? t('previewBadgeFailed')
            : t('previewBadgeIdle')

  return List({
    isLoading: isProbing || Boolean(activeTask) || isProvisioning,
    isShowingDetail: false,
    searchBarPlaceholder: t('searchPlaceholder'),
    searchText,
    onSearchTextChange: setSearchText,
    actions: ActionPanel({
      children: [
        ...(activeTask
          ? [
              Action({
                title: t('actionCancelActive'),
                icon: Icon.Stop,
                style: Action.Style.Destructive,
                onAction: handleCancelActiveTask
              })
            ]
          : capability.status === 'needs_provisioning'
            ? [
                Action({
                  title: t('actionDownloadEngine'),
                  icon: Icon.Download,
                  onAction: handleDownloadEngine
                })
              ]
            : activeParsed
              ? [
                  Action({
                    title: t('actionStartDownload'),
                    icon: Icon.Download,
                    onAction: handleStartDownload
                  }),
                  Action({
                    title: t('actionProbeUrl'),
                    icon: Icon.MagnifyingGlass,
                    onAction: () => handleProbeUrl()
                  })
                ]
              : [
                  Action({
                    title: t('actionProbeUrl'),
                    icon: Icon.MagnifyingGlass,
                    onAction: () => handleProbeUrl()
                  }),
                  Action({
                    title: t('actionStartDownload'),
                    icon: Icon.Download,
                    onAction: handleStartDownload
                  })
                ]),
        globalSection()
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: t('dropdownTooltip'),
      value: outputMode,
      onChange: (val) => setOutputMode(val as OutputModePreset),
      children: [
        List.Dropdown.Item({ title: t('modeVideoMp4'), value: 'video:mp4' }),
        List.Dropdown.Item({ title: t('modeVideoMkv'), value: 'video:mkv' }),
        List.Dropdown.Item({ title: t('modeVideoWebm'), value: 'video:webm' }),
        List.Dropdown.Item({ title: t('modeAudioMp3'), value: 'audio:mp3' }),
        List.Dropdown.Item({ title: t('modeAudioFlac'), value: 'audio:flac' }),
        List.Dropdown.Item({ title: t('modeAudioM4a'), value: 'audio:m4a' })
      ]
    }),
    filterBar: {
      summaryText,
      actions: filterBarActions
    },
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: [
        {
          id: 'wb-track',
          label: t('wbFieldTrack'),
          type: 'select',
          value: selectedTrackId,
          onChange: (val) => setSelectedTrackId(String(val)),
          options: trackOptions
        },
        isAudioOnly
          ? {
              id: 'wb-audio-format',
              label: t('wbFieldAudioFormat'),
              type: 'select',
              value: audioFormat,
              onChange: (val) => setOutputMode(`audio:${String(val)}` as OutputModePreset),
              options: [
                { label: 'MP3', value: 'mp3' },
                { label: 'FLAC', value: 'flac' },
                { label: 'M4A', value: 'm4a' }
              ]
            }
          : {
              id: 'wb-container',
              label: t('wbFieldContainer'),
              type: 'select',
              value: mergeContainer,
              onChange: (val) => setOutputMode(`video:${String(val)}` as OutputModePreset),
              options: [
                { label: 'MP4', value: 'mp4' },
                { label: 'MKV', value: 'mkv' },
                { label: 'WebM', value: 'webm' }
              ]
            },
        {
          id: 'wb-rate-limit',
          label: t('wbFieldRateLimit'),
          type: 'select',
          value: rateLimitKey,
          onChange: (val) => setRateLimitKey(String(val)),
          options: RATE_LIMIT_CHOICES.map((choice) => ({
            label: t(choice.labelKey),
            value: choice.value
          }))
        },
        {
          id: 'wb-overwrite',
          label: t('wbFieldOverwrite'),
          type: 'toggle',
          value: overwrite,
          onChange: (val) => setOverwrite(Boolean(val))
        },
        {
          id: 'wb-save-dir',
          label: t('wbFieldOutputDir'),
          type: 'info',
          value: saveDir || t('wbOutputDirUnset')
        },
        {
          id: 'wb-engine',
          label: t('wbFieldEngine'),
          type: 'info',
          value: engineLabel
        }
      ],
      previewCard: {
        title: previewTitle,
        badge: previewBadge,
        subtitle: previewSubtitle,
        ...(activeParsed?.thumbnail ? { imageUrl: activeParsed.thumbnail } : {}),
        metrics: [
          { label: t('metricUploader'), value: activeParsed?.uploader || t('uploaderUnknown') },
          { label: t('metricDuration'), value: formatDuration(activeParsed?.durationSec) },
          { label: t('metricTracks'), value: t('tracksCountVal', { count: activeParsed?.tracks.length ?? 0 }) },
          { label: t('metricEngine'), value: engineLabel }
        ]
      }
    },
    subList: {
      title: t('subListTitle', { active: activeItems.length, history: historyItems.length }),
      subtitle: saveDir || t('summaryDirUnset'),
      emptyText: !inClient
        ? t('outsideClient')
        : keyword
          ? t('subListNoMatch')
          : t('subListEmpty'),
      items: [...activeItems, ...historyItems]
    },
    children: [
      List.Section({
        title: t('sectionActive', { count: activeItems.length }),
        children: activeItems
      }),
      List.Section({
        title: t('sectionHistory', { count: historyItems.length }),
        children: historyItems
      })
    ]
  })
}

export default VideoDownloaderCommand
