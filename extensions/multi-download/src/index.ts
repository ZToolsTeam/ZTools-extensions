/**
 * 多线程下载界面（标准布局三：左侧参数工作台 + 右侧传输队列与下载历史）
 *
 * - 严格基于宿主 download.transfer 薄原语（支持 Windows 与 macOS）
 * - 活跃任务进度与续传状态以 tool_download_transfer_status 为唯一真相源，同时接收 tool_runtime_progress 实时推送
 * - LocalStorage 持久化保存下载历史与输出目录偏好
 */

import {
  Action,
  ActionPanel,
  Color,
  Form,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useNavigation,
  useRef,
  useState
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  STATUS_POLL_INTERVAL_MS,
  addDownloadTransfer,
  buildHistoryEntryFromTask,
  cancelDownloadTransfer,
  copyDownloadUrl,
  ensureDownloadTransferEngine,
  fetchDownloadTransferStatus,
  fetchInitialDownloadContext,
  formatBytes,
  inspectDownloadUrl,
  isActiveTransferState,
  isRealElectronHost,
  loadDownloadHistory,
  loadSavedOutputDir,
  mergeHistoryEntry,
  openDownloadItem,
  pauseDownloadTransfer,
  probeDownloadTransferCapability,
  resumeDownloadTransfer,
  revealDownloadItem,
  saveDownloadHistory,
  saveOutputDirPreference,
  selectDownloadOutputDir,
  type ConnectionPresetValue,
  type DownloadHistoryEntry,
  type DownloadTransferRecord,
  type DownloadTransferState,
  type TransferCapabilityState
} from './logic.js'
import { subscribeRuntimeProgress } from './tool-runtime.js'

export * from './logic.js'

const RATE_LIMIT_MAP: Readonly<Record<string, number>> = {
  unlimited: 0,
  '2m': 2 * 1024 * 1024,
  '5m': 5 * 1024 * 1024,
  '10m': 10 * 1024 * 1024,
  '20m': 20 * 1024 * 1024
}

function getStateLabel(state: DownloadTransferState): string {
  switch (state) {
    case 'queued':
      return t('stateQueued')
    case 'running':
      return t('stateRunning')
    case 'paused':
      return t('statePaused')
    case 'completed':
      return t('stateCompleted')
    case 'cancelled':
      return t('stateCancelled')
    case 'failed':
      return t('stateFailed')
  }
}

function getStateIcon(state: DownloadTransferState): Icon {
  switch (state) {
    case 'queued':
      return Icon.Clock
    case 'running':
      return Icon.Download
    case 'paused':
      return Icon.Pause
    case 'completed':
      return Icon.CheckCircle
    case 'cancelled':
      return Icon.Stop
    case 'failed':
      return Icon.XMarkCircle
  }
}

type DownloadWorkbenchField = NonNullable<
  NonNullable<NonNullable<Parameters<typeof List>[0]>['workbenchPanel']>['fields']
>[number] & {
  placeholder?: string
}

interface NewDownloadFormProps {
  initialUrl: string
  initialSha256: string
  onSubmitDownload: (url: string, expectedSha256: string) => Promise<boolean>
}

export function NewDownloadForm({ initialUrl, initialSha256, onSubmitDownload }: NewDownloadFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const [url, setUrl] = useState<string>(initialUrl)
  const [sha256, setSha256] = useState<string>(initialSha256)
  const [urlError, setUrlError] = useState<string | undefined>(undefined)
  const [shaError, setShaError] = useState<string | undefined>(undefined)

  const handleSubmit = async (values: Record<string, unknown>) => {
    const targetUrl = String(values.url ?? url).trim()
    const targetSha = String(values.sha256 ?? sha256).trim()
    const inspected = inspectDownloadUrl(targetUrl)

    if (inspected.kind === 'magnet' || inspected.kind === 'ftp') {
      const reason = inspected.unsupportedReason || t('errInvalidUrl')
      setUrlError(reason)
      await showToast({ style: Toast.Style.Failure, title: reason })
      return
    }
    if (inspected.kind !== 'http') {
      setUrlError(t('errInvalidUrl'))
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidUrl') })
      return
    }
    if (targetSha && !/^[0-9a-f]{64}$/i.test(targetSha)) {
      setShaError(t('errInvalidSha256'))
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidSha256') })
      return
    }

    const started = await onSubmitDownload(inspected.rawUrl, targetSha)
    if (started) {
      pop()
    }
  }

  return Form(
    {
      navigationTitle: t('newDownloadFormTitle'),
      actions: ActionPanel(
        { title: t('newDownloadFormTitle') },
        [
          Action.SubmitForm({
            title: t('btnStartDownload'),
            icon: Icon.Download,
            onSubmit: handleSubmit
          })
        ]
      )
    },
    [
      Form.TextField({
        id: 'url',
        title: t('formFieldUrlTitle'),
        placeholder: t('formFieldUrlPlaceholder'),
        value: url,
        error: urlError,
        autoFocus: true,
        onChange: (val) => {
          setUrl(val)
          if (urlError) setUrlError(undefined)
        }
      }),
      Form.TextField({
        id: 'sha256',
        title: t('wbFieldSha256'),
        placeholder: t('wbFieldSha256Placeholder'),
        value: sha256,
        error: shaError,
        onChange: (val) => {
          setSha256(val)
          if (shaError) setShaError(undefined)
        }
      })
    ]
  )
}

export function MultiDownloadCommand() {
  useLocale()
  const { push } = useNavigation()
  const inClient = isRealElectronHost()

  const [capability, setCapability] = useState<TransferCapabilityState>({
    status: inClient ? 'needs_provisioning' : 'unsupported',
    resumablePersist: false,
    platform: 'other'
  })
  const [capChecked, setCapChecked] = useState<boolean>(!inClient)
  const [searchText, setSearchText] = useState<string>('')
  const [outputDir, setOutputDir] = useState<string>('')
  const [connections, setConnections] = useState<ConnectionPresetValue>('8')
  const [rateLimitKey, setRateLimitKey] = useState<string>('unlimited')
  const [overwrite, setOverwrite] = useState<boolean>(false)
  const [expectedSha256, setExpectedSha256] = useState<string>('')
  const [tasks, setTasks] = useState<DownloadTransferRecord[]>([])
  const [history, setHistory] = useState<DownloadHistoryEntry[]>([])
  const [isBusy, setIsBusy] = useState<boolean>(false)

  const mountedRef = useRef<boolean>(true)
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const outputDirByTaskRef = useRef<Map<string, string>>(new Map())
  const historyRef = useRef<DownloadHistoryEntry[]>([])
  historyRef.current = history
  const outputDirRef = useRef<string>('')
  outputDirRef.current = outputDir

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }

  const syncTerminalTasksToHistory = async (list: readonly DownloadTransferRecord[]) => {
    let nextHistory = historyRef.current
    let changed = false
    for (const task of list) {
      if (task.state === 'completed' || task.state === 'failed' || task.state === 'cancelled') {
        const dir = outputDirByTaskRef.current.get(task.taskId) || outputDirRef.current
        const entry = buildHistoryEntryFromTask(task, dir)
        const prev = nextHistory.find((h) => h.taskId === task.taskId)
        if (!prev || prev.state !== entry.state || prev.updatedAt !== entry.updatedAt) {
          nextHistory = mergeHistoryEntry(nextHistory, entry)
          changed = true
        }
      }
    }
    if (changed && mountedRef.current) {
      historyRef.current = nextHistory
      setHistory(nextHistory)
      await saveDownloadHistory(nextHistory)
    }
  }

  const refreshTransferStatus = async (scheduleNext = true) => {
    if (!inClient || !mountedRef.current) return
    const res = await fetchDownloadTransferStatus()
    if (!mountedRef.current) return
    if (res.ok && res.data) {
      setTasks(res.data)
      await syncTerminalTasksToHistory(res.data)
      if (scheduleNext && res.data.some((task) => isActiveTransferState(task.state))) {
        clearPollTimer()
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null
          void refreshTransferStatus(true)
        }, STATUS_POLL_INTERVAL_MS)
      }
    }
  }

  const initializePlugin = async () => {
    const storedHistory = await loadDownloadHistory()
    const savedDir = await loadSavedOutputDir()
    if (!mountedRef.current) return
    historyRef.current = storedHistory
    setHistory(storedHistory)
    if (savedDir) {
      outputDirRef.current = savedDir
      setOutputDir(savedDir)
    }
    if (!inClient) {
      setCapChecked(true)
      return
    }
    setIsBusy(true)
    try {
      const [cap, ctx] = await Promise.all([
        probeDownloadTransferCapability(),
        fetchInitialDownloadContext()
      ])
      if (!mountedRef.current) return
      setCapability(cap)
      setCapChecked(true)
      if (!savedDir && ctx.defaultDownloadDir) {
        outputDirRef.current = ctx.defaultDownloadDir
        setOutputDir(ctx.defaultDownloadDir)
      }
      if (ctx.clipboardUrl && !searchText.trim()) {
        setSearchText(ctx.clipboardUrl)
      }
      if (cap.status === 'ready') {
        await refreshTransferStatus(true)
      }
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void initializePlugin()
    const unsub = subscribeRuntimeProgress((event) => {
      if (!mountedRef.current) return
      if (event.primitiveId && event.primitiveId !== 'download.transfer') return
      setTasks((prev) =>
        prev.map((task) => {
          if (task.taskId !== event.taskId) return task
          return {
            ...task,
            ...(typeof event.transferredBytes === 'number' ? { downloadedBytes: event.transferredBytes } : {}),
            ...(typeof event.totalBytes === 'number' ? { totalBytes: event.totalBytes } : {}),
            ...(typeof event.speedBytesPerSec === 'number' ? { speedBytesPerSec: event.speedBytesPerSec } : {}),
            updatedAt: event.timestamp ?? Date.now()
          }
        })
      )
      if (event.phase === 'completed' || event.phase === 'failed' || event.phase === 'cancelled') {
        void refreshTransferStatus(true)
      }
    })
    return () => {
      mountedRef.current = false
      clearPollTimer()
      unsub()
    }
  }, [])

  const requireClient = (): boolean => {
    if (inClient) return true
    void showToast({ style: Toast.Style.Failure, title: t('errHostRequired') })
    return false
  }

  const handlePrepareEngine = async (): Promise<{ ready: boolean }> => {
    if (!requireClient()) return { ready: false }
    setIsBusy(true)
    try {
      const res = await ensureDownloadTransferEngine()
      if (!mountedRef.current) return { ready: false }
      await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
      const nextCap = await probeDownloadTransferCapability()
      if (!mountedRef.current) return { ready: false }
      setCapability(nextCap)
      if (nextCap.status === 'ready') {
        await refreshTransferStatus(true)
        return { ready: true }
      }
      return { ready: false }
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  const handleChooseOutputDir = async (): Promise<string> => {
    if (!requireClient()) return ''
    const res = await selectDownloadOutputDir(outputDirRef.current || undefined)
    if (!mountedRef.current) return ''
    if (!res.ok || !res.data) {
      if (res.errorCode !== 'CANCELED') {
        await showToast({ style: Toast.Style.Failure, title: res.message })
      }
      return ''
    }
    outputDirRef.current = res.data.directoryPath
    setOutputDir(res.data.directoryPath)
    await saveOutputDirPreference(res.data.directoryPath)
    await showToast({ style: Toast.Style.Success, title: res.message })
    return res.data.directoryPath
  }

  const startDownloadForUrl = async (targetUrl: string, sha256Override?: string): Promise<boolean> => {
    if (!requireClient()) return false
    const inspected = inspectDownloadUrl(targetUrl)
    if (inspected.kind === 'magnet' || inspected.kind === 'ftp') {
      await showToast({ style: Toast.Style.Failure, title: inspected.unsupportedReason || t('errInvalidUrl') })
      return false
    }
    if (inspected.kind !== 'http') {
      await showToast({ style: Toast.Style.Failure, title: t('errInvalidUrl') })
      return false
    }
    if (capability.status === 'unsupported') {
      await showToast({ style: Toast.Style.Failure, title: resolveErrorMessage(capability, t('errCapabilityUnsupported')) })
      return false
    }
    if (capability.status === 'needs_provisioning') {
      const { ready } = await handlePrepareEngine()
      if (!ready || !mountedRef.current) return false
    }

    let targetDir = outputDirRef.current
    if (!targetDir) {
      targetDir = await handleChooseOutputDir()
      if (!targetDir) return false
    }

    const effectiveSha256 = (sha256Override !== undefined ? sha256Override : expectedSha256).trim()
    setIsBusy(true)
    try {
      const maxRate = RATE_LIMIT_MAP[rateLimitKey] ?? 0
      const res = await addDownloadTransfer({
        url: inspected.rawUrl,
        outputDir: targetDir,
        fileName: inspected.suggestedFileName || undefined,
        maxConnections: Number(connections),
        ...(maxRate > 0 ? { maxRateBytesPerSec: maxRate } : {}),
        overwrite,
        ...(effectiveSha256 ? { expectedSha256: effectiveSha256 } : {})
      })
      if (!mountedRef.current) return false
      await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
      if (res.ok && res.data) {
        outputDirByTaskRef.current.set(res.data.taskId, targetDir)
        setTasks((prev) => [res.data!, ...prev.filter((item) => item.taskId !== res.data!.taskId)])
        await refreshTransferStatus(true)
        return true
      }
      return false
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  const handleTaskControl = async (
    action: 'pause' | 'resume' | 'cancel',
    taskId: string
  ) => {
    if (!requireClient()) return
    const res =
      action === 'pause'
        ? await pauseDownloadTransfer(taskId)
        : action === 'resume'
          ? await resumeDownloadTransfer(taskId)
          : await cancelDownloadTransfer(taskId)
    if (!mountedRef.current) return
    await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
    await refreshTransferStatus(true)
  }

  const handleRemoveHistoryItem = async (taskId: string) => {
    const next = historyRef.current.filter((item) => item.taskId !== taskId)
    historyRef.current = next
    setHistory(next)
    await saveDownloadHistory(next)
    await showToast({ style: Toast.Style.Success, title: t('msgHistoryRemoved') })
  }

  const handleClearHistory = async () => {
    historyRef.current = []
    setHistory([])
    await saveDownloadHistory([])
    await showToast({ style: Toast.Style.Success, title: t('msgHistoryCleared') })
  }

  const inspected = inspectDownloadUrl(searchText)
  const isUrlInput = inspected.kind === 'http' || inspected.kind === 'magnet' || inspected.kind === 'ftp'
  const keyword = isUrlInput ? '' : searchText.trim().toLowerCase()

  const filteredTasks = tasks.filter((item) => {
    if (!keyword) return true
    return `${item.fileName} ${item.url} ${item.taskId}`.toLowerCase().includes(keyword)
  })
  const activeTaskIds = new Set(tasks.map((item) => item.taskId))
  const filteredHistory = history.filter((item) => {
    if (activeTaskIds.has(item.taskId)) return false
    if (!keyword) return true
    return `${item.fileName} ${item.url} ${item.outputDir}`.toLowerCase().includes(keyword)
  })

  const activeCount = tasks.filter((item) => isActiveTransferState(item.state)).length

  const engineLabel = !capChecked
    ? t('engineChecking')
    : capability.status === 'ready'
      ? capability.resumablePersist
        ? t('engineReadyResumable')
        : t('engineReady')
      : capability.status === 'needs_provisioning'
        ? t('engineNeedsProvision')
        : t('engineUnsupported')

  const summaryText = !inClient
    ? t('summaryOutside')
    : t('summaryNormal', {
        engine: engineLabel,
        active: activeCount,
        history: history.length,
        dir: outputDir || t('summaryDirUnset')
      })

  const primaryTopAction =
    capability.status === 'needs_provisioning'
      ? {
          id: 'prepare-engine',
          label: t('btnPrepareEngine'),
          title: t('btnPrepareEngine'),
          style: 'primary' as const,
          onAction: () => {
            void handlePrepareEngine()
          }
        }
      : {
          id: 'start-download',
          label: t('btnStartDownload'),
          title: t('btnStartDownload'),
          style: 'primary' as const,
          onAction: () => {
            void startDownloadForUrl(searchText)
          }
        }

  const openNewDownloadForm = () => {
    push(() =>
      NewDownloadForm({
        initialUrl: isUrlInput ? inspected.rawUrl : '',
        initialSha256: expectedSha256,
        onSubmitDownload: async (targetUrl, targetSha256) => {
          setExpectedSha256(targetSha256)
          return startDownloadForUrl(targetUrl, targetSha256)
        }
      })
    )
  }

  const globalActions = () =>
    ActionPanel.Section({
      title: t('sectionActions'),
      children: [
        Action({
          title: t('actionNewDownload'),
          icon: Icon.Plus,
          shortcut: { modifiers: ['ctrl'], key: 'n' },
          onAction: openNewDownloadForm
        }),
        Action({
          title: t('actionChooseDir'),
          icon: Icon.Folder,
          shortcut: { modifiers: ['ctrl'], key: 'o' },
          onAction: () => {
            void handleChooseOutputDir()
          }
        }),
        Action({
          title: t('actionRefreshStatus'),
          icon: Icon.ArrowClockwise,
          shortcut: { modifiers: ['ctrl'], key: 'r' },
          onAction: () => {
            void initializePlugin()
          }
        }),
        ...(outputDir
          ? [
              Action({
                title: t('actionOpenDir'),
                icon: Icon.ArrowRight,
                onAction: async () => {
                  const res = await openDownloadItem(outputDir)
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

  const activeListItems = filteredTasks.map((task) => {
    const pct =
      task.state === 'completed'
        ? 100
        : typeof task.totalBytes === 'number' && task.totalBytes > 0
          ? Math.min(100, Math.max(0, Math.round((task.downloadedBytes / task.totalBytes) * 100)))
          : 0
    const subtitle =
      task.state === 'failed' && task.errorMessage
        ? t('taskSubError', { error: task.errorMessage })
        : typeof task.totalBytes === 'number' && task.totalBytes > 0
          ? t('taskSubRunning', {
              state: getStateLabel(task.state),
              downloaded: formatBytes(task.downloadedBytes),
              total: formatBytes(task.totalBytes),
              speed: formatBytes(task.speedBytesPerSec),
              connections: task.connections
            })
          : t('taskSubRunningUnknownTotal', {
              state: getStateLabel(task.state),
              downloaded: formatBytes(task.downloadedBytes),
              speed: formatBytes(task.speedBytesPerSec),
              connections: task.connections
            })

    const taskDir = outputDirByTaskRef.current.get(task.taskId) || outputDir
    const taskOutputPath = taskDir ? `${taskDir.replace(/[\\/]+$/, '')}${taskDir.includes('\\') ? '\\' : '/'}${task.fileName}` : ''
    const accessories: Array<Record<string, unknown>> = []
    if (task.state === 'running' || task.state === 'paused' || task.state === 'completed') {
      accessories.push({ progress: pct })
    }
    accessories.push({
      tag: {
        value: getStateLabel(task.state),
        ...(task.state === 'failed' ? { color: Color.Red } : {})
      }
    })
    if (typeof task.totalBytes === 'number' && task.totalBytes > 0) {
      accessories.push({ text: formatBytes(task.totalBytes) })
    }

    const actions: Array<ReturnType<typeof Action> | ReturnType<typeof ActionPanel.Section>> = []
    if (task.state === 'running' || task.state === 'queued') {
      actions.push(
        Action({
          title: t('actionPause'),
          icon: Icon.Pause,
          onAction: () => handleTaskControl('pause', task.taskId)
        }),
        Action({
          title: t('actionCancel'),
          icon: Icon.Stop,
          style: Action.Style.Destructive,
          onAction: () => handleTaskControl('cancel', task.taskId)
        })
      )
    } else if (task.state === 'paused') {
      actions.push(
        Action({
          title: t('actionResume'),
          icon: Icon.Play,
          onAction: () => handleTaskControl('resume', task.taskId)
        }),
        Action({
          title: t('actionCancel'),
          icon: Icon.Stop,
          style: Action.Style.Destructive,
          onAction: () => handleTaskControl('cancel', task.taskId)
        })
      )
    } else if (task.state === 'completed' && taskOutputPath) {
      actions.push(
        Action({
          title: t('actionOpenFile'),
          icon: Icon.ArrowRight,
          onAction: async () => {
            const res = await openDownloadItem(taskOutputPath)
            if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
          }
        }),
        Action({
          title: t('actionRevealFile'),
          icon: Icon.Folder,
          onAction: async () => {
            const res = await revealDownloadItem(taskOutputPath)
            if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
          }
        })
      )
    } else {
      actions.push(
        Action({
          title: t('actionRedownload'),
          icon: Icon.Download,
          onAction: async () => { await startDownloadForUrl(task.url) }
        })
      )
    }
    actions.push(
      Action({
        title: t('actionCopyUrl'),
        icon: Icon.Clipboard,
        onAction: async () => {
          const res = await copyDownloadUrl(task.url)
          await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
        }
      }),
      globalActions()
    )

    return List.Item({
      id: `transfer-task-${task.taskId}`,
      title: task.fileName,
      subtitle,
      icon: getStateIcon(task.state),
      accessories,
      actions: ActionPanel({
        title: task.fileName,
        children: actions
      })
    })
  })

  const historyListItems = filteredHistory.map((item) => {
    const sizeText = typeof item.totalBytes === 'number' && item.totalBytes > 0 ? formatBytes(item.totalBytes) : t('sizeUnknown')
    return List.Item({
      id: `transfer-history-${item.taskId}`,
      title: item.fileName,
      subtitle: t('historySub', {
        state: getStateLabel(item.state),
        size: sizeText,
        dir: item.outputDir || item.outputPath
      }),
      icon: getStateIcon(item.state),
      accessories: [
        {
          tag: {
            value: getStateLabel(item.state),
            ...(item.state === 'failed' ? { color: Color.Red } : {})
          }
        },
        { text: sizeText }
      ],
      actions: ActionPanel({
        title: item.fileName,
        children: [
          ...(item.outputPath
            ? [
                Action({
                  title: t('actionOpenFile'),
                  icon: Icon.ArrowRight,
                  onAction: async () => {
                    const res = await openDownloadItem(item.outputPath)
                    if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
                  }
                }),
                Action({
                  title: t('actionRevealFile'),
                  icon: Icon.Folder,
                  onAction: async () => {
                    const res = await revealDownloadItem(item.outputPath)
                    if (!res.ok) await showToast({ style: Toast.Style.Failure, title: res.message })
                  }
                })
              ]
            : []),
          Action({
            title: t('actionRedownload'),
            icon: Icon.Download,
            onAction: async () => { await startDownloadForUrl(item.url) }
          }),
          Action({
            title: t('actionCopyUrl'),
            icon: Icon.Clipboard,
            onAction: async () => {
              const res = await copyDownloadUrl(item.url)
              await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
            }
          }),
          Action({
            title: t('actionRemoveHistory'),
            icon: Icon.Minus,
            onAction: () => handleRemoveHistoryItem(item.taskId)
          }),
          globalActions()
        ]
      })
    })
  })

  const urlCandidateItem = isUrlInput
    ? inspected.kind === 'http'
      ? List.Item({
          id: 'transfer-url-candidate',
          title: t('urlActionTitle', { name: inspected.suggestedFileName || inspected.rawUrl }),
          subtitle: inspected.rawUrl,
          icon: Icon.Download,
          accessories: [{ tag: { value: t('previewBadgeReady') } }],
          actions: ActionPanel({
            title: inspected.suggestedFileName || inspected.rawUrl,
            children: [
              Action({
                title: t('actionStartDownload'),
                icon: Icon.Download,
                onAction: async () => { await startDownloadForUrl(searchText) }
              }),
              Action({
                title: t('actionCopyUrl'),
                icon: Icon.Clipboard,
                onAction: async () => {
                  const res = await copyDownloadUrl(inspected.rawUrl)
                  await showToast({ style: res.ok ? Toast.Style.Success : Toast.Style.Failure, title: res.message })
                }
              }),
              globalActions()
            ]
          })
        })
      : List.Item({
          id: 'transfer-url-candidate',
          title: t('urlActionUnsupportedTitle', { protocol: inspected.protocolLabel }),
          subtitle: inspected.unsupportedReason || inspected.rawUrl,
          icon: Icon.ExclamationMark,
          accessories: [{ tag: { value: t('previewBadgeUnsupported'), color: Color.Red } }],
          actions: ActionPanel({
            title: inspected.protocolLabel,
            children: [
              Action({
                title: t('actionStartDownload'),
                icon: Icon.Download,
                onAction: async () => { await startDownloadForUrl(searchText) }
              }),
              globalActions()
            ]
          })
        })
    : null

  const combinedQueueItems = [...(urlCandidateItem ? [urlCandidateItem] : []), ...activeListItems, ...historyListItems]
  const previewTitle =
    inspected.kind === 'http'
      ? inspected.suggestedFileName || t('previewTitleActive')
      : inspected.kind === 'magnet' || inspected.kind === 'ftp'
        ? inspected.protocolLabel
        : t('previewTitleIdle')
  const previewSubtitle =
    inspected.kind === 'http'
      ? inspected.rawUrl
      : inspected.kind === 'magnet' || inspected.kind === 'ftp'
        ? t('previewSubUnsupported', { reason: inspected.unsupportedReason || '' })
        : t('previewSubIdle')
  const previewBadge =
    inspected.kind === 'http'
      ? t('previewBadgeReady')
      : inspected.kind === 'magnet' || inspected.kind === 'ftp'
        ? t('previewBadgeUnsupported')
        : t('previewBadgeIdle')

  const workbenchFields: DownloadWorkbenchField[] = [
    {
      id: 'wb-connections',
      label: t('wbFieldConnections'),
      type: 'select',
      value: connections,
      onChange: (val) => setConnections(String(val) as ConnectionPresetValue),
      options: [
        { label: t('conn16'), value: '16' },
        { label: t('conn8'), value: '8' },
        { label: t('conn4'), value: '4' },
        { label: t('conn1'), value: '1' }
      ]
    },
    {
      id: 'wb-rate-limit',
      label: t('wbFieldRateLimit'),
      type: 'select',
      value: rateLimitKey,
      onChange: (val) => setRateLimitKey(String(val)),
      options: [
        { label: t('rateUnlimited'), value: 'unlimited' },
        { label: t('rate2m'), value: '2m' },
        { label: t('rate5m'), value: '5m' },
        { label: t('rate10m'), value: '10m' },
        { label: t('rate20m'), value: '20m' }
      ]
    },
    {
      id: 'wb-overwrite',
      label: t('wbFieldOverwrite'),
      type: 'toggle',
      value: overwrite,
      onChange: (val) => setOverwrite(Boolean(val))
    },
    {
      id: 'wb-sha256',
      label: t('wbFieldSha256'),
      type: 'text',
      value: expectedSha256,
      placeholder: t('wbFieldSha256Placeholder'),
      onChange: (val) => setExpectedSha256(String(val))
    },
    {
      id: 'wb-output-dir',
      label: t('wbFieldOutputDir'),
      type: 'info',
      value: outputDir || t('wbOutputDirUnset')
    },
    {
      id: 'wb-engine',
      label: t('wbFieldEngine'),
      type: 'info',
      value: engineLabel
    }
  ]

  return List({
    isLoading: isBusy,
    isShowingDetail: false,
    selectedItemId: isUrlInput ? 'transfer-url-candidate' : undefined,
    searchBarPlaceholder: t('searchPlaceholder'),
    searchText,
    onSearchTextChange: setSearchText,
    actions: ActionPanel({
      children: [
        isUrlInput || capability.status !== 'needs_provisioning'
          ? Action({
              title: t('actionStartDownload'),
              icon: Icon.Download,
              onAction: async () => { await startDownloadForUrl(searchText) }
            })
          : Action({
              title: t('actionPrepareEngine'),
              icon: Icon.Download,
              onAction: async () => { await handlePrepareEngine() }
            }),
        globalActions()
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: t('dropdownTooltip'),
      value: connections,
      onChange: (val) => setConnections(val as ConnectionPresetValue),
      children: [
        List.Dropdown.Item({ title: t('conn16'), value: '16' }),
        List.Dropdown.Item({ title: t('conn8'), value: '8' }),
        List.Dropdown.Item({ title: t('conn4'), value: '4' }),
        List.Dropdown.Item({ title: t('conn1'), value: '1' })
      ]
    }),
    filterBar: {
      summaryText,
      actions: [
        primaryTopAction,
        {
          id: 'choose-dir',
          label: t('btnChooseDir'),
          title: t('btnChooseDir'),
          style: 'secondary',
          onAction: () => {
            void handleChooseOutputDir()
          }
        }
      ]
    },
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: workbenchFields,
      previewCard: {
        title: previewTitle,
        badge: previewBadge,
        subtitle: previewSubtitle,
        metrics: [
          { label: t('metricProtocol'), value: inspected.protocolLabel },
          { label: t('metricFileName'), value: inspected.suggestedFileName || t('fileNameAuto') },
          { label: t('metricConnections'), value: connections },
          {
            label: t('metricResume'),
            value: capability.resumablePersist ? t('resumeSupported') : t('resumeNotReported')
          }
        ]
      }
    },
    subList: {
      title: t('subListTitle', { active: filteredTasks.length, history: filteredHistory.length }),
      subtitle: outputDir || t('summaryDirUnset'),
      emptyText: !inClient
        ? t('outsideClient')
        : keyword
          ? t('subListNoMatch')
          : t('subListEmpty'),
      items: combinedQueueItems
    },
    children: [
      ...(urlCandidateItem ? [urlCandidateItem] : []),
      List.Section({
        title: t('sectionActiveTasks', { count: filteredTasks.length }),
        children: activeListItems
      }),
      List.Section({
        title: t('sectionHistory', { count: filteredHistory.length }),
        children: historyListItems
      })
    ]
  })
}

export default MultiDownloadCommand
