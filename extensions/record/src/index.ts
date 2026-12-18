/**
 * 屏幕录制（布局三：左侧录制与后期参数 + 右侧录制文件列表）
 *
 * - 支持全屏 / 指定窗口 / 自定义区域三模式，通过宿主交互式遮罩与独立悬浮控制条完成框选、待命、倒计时、暂停/继续与保存
 * - 支持系统音频回采与麦克风开关、录制时隐藏窗口开关、0/3/5 秒倒计时、MP4 / WebM / GIF 导出
 * - 宿主声明 media.capture 的 cursor-effects 扩展时，提供录制画面鼠标特效三档设置（关闭 / 仅点击 / 光圈 + 点击）
 * - 支持录制后媒体探测（tool_media_probe）、二次转码/裁切（tool_media_transcode_run）、任务取消与引擎按需准备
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
  useLocale,
  showToast,
  Toast,
  FilterBar
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  RECORD_FPS_OPTIONS,
  RECORD_FORMAT_VALUES,
  RECORD_MODE_VALUES,
  cancelActiveRecordTask,
  ensureRecordEngines,
  fetchCaptureSources,
  fetchRecordWorkspace,
  formatBytes,
  formatDurationMs,
  formatDurationSec,
  formatRecordTime,
  getRecordAudioSummary,
  getRecordCountdownOptions,
  getRecordCursorFxOptions,
  getCursorFxInactiveMessage,
  getRecordErrorCodeMap,
  getRecordFormatOptions,
  getRecordLimitationNote,
  getRecordModeLabel,
  getRecordModeOptions,
  isActiveRecordState,
  isCursorEffectsSupported,
  isPermissionDeniedResult,
  loadCountdownSetting,
  loadCursorFxSetting,
  loadHideWindowSetting,
  loadSavedRecordDir,
  normalizeCountdownSec,
  normalizeCursorFx,
  openRecordFileLocation,
  openRecordedVideo,
  parseRecordProgressEvent,
  pauseScreenRecording,
  persistCountdownSetting,
  persistCursorFxSetting,
  persistHideWindowSetting,
  persistRecordDir,
  pickOutputDirectoryDialog,
  probeRecordedMedia,
  resumeScreenRecording,
  startScreenRecording,
  stopScreenRecording,
  subscribeRuntimeProgress,
  transcodeRecording,
  type CaptureSourceItem,
  type RecordCountdownSec,
  type RecordCursorFx,
  type RecordFormat,
  type RecordFps,
  type RecordMode,
  type RecordProbeSummary,
  type RecordSessionConfig,
  type RecordSessionState,
  type RecordWorkspaceSnapshot,
  type RecordedVideoItem
} from './logic.js'

export * from './logic.js'

const TOGGLE_SHORTCUT: { modifiers: Array<'cmd' | 'shift'>; key: string } = { modifiers: ['cmd', 'shift'], key: 'r' }

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function handleOpenPath(filePath: string) {
  const res = await openRecordedVideo(filePath)
  if (!res.ok) {
    showToast({
      style: Toast.Style.Failure,
      title: t('openFailedTitle'),
      message: res.error ? `${res.error} (${filePath})` : filePath
    })
  }
}

async function handleRevealPath(filePath: string) {
  const res = await openRecordFileLocation(filePath)
  if (!res.ok) {
    showToast({
      style: Toast.Style.Failure,
      title: t('revealFailedTitle'),
      message: res.error ? `${res.error} (${filePath})` : filePath
    })
  }
}

async function handleOpen(item: RecordedVideoItem) {
  await handleOpenPath(item.path)
}

async function handleReveal(item: RecordedVideoItem) {
  await handleRevealPath(item.path)
}

async function handleCopyPath(item: RecordedVideoItem) {
  try {
    await Clipboard.copy(item.path)
    showToast({ style: Toast.Style.Success, title: t('copiedPathToast') })
  } catch (err) {
    showToast({ style: Toast.Style.Failure, title: t('copyFailedToast'), message: errorText(err) })
  }
}

function formatSourceOptionLabel(src: CaptureSourceItem): string {
  const kindLabel = src.kind === 'window' ? t('sourceKindWindow') : t('sourceKindScreen')
  const dim = src.width !== null && src.height !== null ? ` (${src.width}x${src.height})` : ''
  return `[${kindLabel}] ${src.name}${dim}`
}

function getPoolForMode(sources: readonly CaptureSourceItem[], targetMode: RecordMode): CaptureSourceItem[] {
  if (targetMode === 'window') {
    return sources.filter((s) => s.kind === 'window')
  }
  return sources.filter((s) => s.kind === 'screen')
}

function getStatusTextForState(state: RecordSessionState): string {
  switch (state) {
    case 'selecting':
      return t('statusSelecting')
    case 'armed':
      return t('statusArmed')
    case 'countdown':
      return t('statusCountdown')
    case 'paused':
      return t('statusPaused')
    case 'finalizing':
      return t('statusFinalizing')
    default:
      return t('statusRecording')
  }
}

function getBadgeForState(state: RecordSessionState): string {
  switch (state) {
    case 'selecting':
      return t('badgeSelecting')
    case 'armed':
      return t('badgeArmed')
    case 'countdown':
      return t('badgeCountdown')
    case 'paused':
      return t('badgePaused')
    case 'finalizing':
      return t('badgeFinalizing')
    default:
      return t('badgeRecording')
  }
}

export function RecordCommand() {
  useLocale()
  const [searchText, setSearchText] = useState('')
  const [mode, setMode] = useState<RecordMode>('fullscreen')
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [fps, setFps] = useState<RecordFps>('30')
  const [format, setFormat] = useState<RecordFormat>('mp4')
  const [includeSystemAudio, setIncludeSystemAudio] = useState(true)
  const [includeMicrophone, setIncludeMicrophone] = useState(false)
  const [hideCallerWindow, setHideCallerWindow] = useState(true)
  const [countdownSec, setCountdownSec] = useState<RecordCountdownSec>(0)
  const [cursorFx, setCursorFx] = useState<RecordCursorFx>('all')
  const [trimStartText, setTrimStartText] = useState('')
  const [trimDurationText, setTrimDurationText] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [customSaveDir, setCustomSaveDir] = useState('')
  const [workspace, setWorkspace] = useState<RecordWorkspaceSnapshot | null>(null)
  const [lastProbe, setLastProbe] = useState<RecordProbeSummary | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshingSources, setIsRefreshingSources] = useState(false)
  const [isBusyTask, setIsBusyTask] = useState(false)
  const [liveCaptureState, setLiveCaptureState] = useState<RecordSessionState | null>(null)
  const [liveTaskId, setLiveTaskId] = useState('')
  const [liveDurationMs, setLiveDurationMs] = useState<number | null>(null)
  const [liveOutputPath, setLiveOutputPath] = useState('')

  const refreshSeq = useRef(0)
  const sourceRefreshSeq = useRef(0)
  const isMountedRef = useRef(true)
  const modeRef = useRef<RecordMode>(mode)
  const customSaveDirRef = useRef(customSaveDir)
  const activeTaskIdRef = useRef(liveTaskId)
  const liveOutputPathRef = useRef(liveOutputPath)
  const terminalToastTaskRef = useRef('')
  // 鼠标特效未生效提示去重：记录已提示过的 taskId，同一录制任务只提示一次
  const cursorFxWarnedTaskRef = useRef('')

  modeRef.current = mode
  customSaveDirRef.current = customSaveDir
  activeTaskIdRef.current = liveTaskId
  liveOutputPathRef.current = liveOutputPath

  function clearLiveCaptureState() {
    setLiveCaptureState(null)
    setLiveTaskId('')
    setLiveDurationMs(null)
    setLiveOutputPath('')
    activeTaskIdRef.current = ''
    liveOutputPathRef.current = ''
  }

  /** 宿主告知鼠标特效未生效时仅提示一次（按 taskId 去重），不打断录制 */
  function warnCursorFxInactive(taskId: string, active: boolean | undefined, errorCode: string | undefined) {
    if (active !== false || !errorCode || !taskId) return
    if (cursorFxWarnedTaskRef.current === taskId) return
    cursorFxWarnedTaskRef.current = taskId
    showToast({ style: Toast.Style.Failure, title: getCursorFxInactiveMessage(errorCode) })
  }

  async function refreshWorkspace(announce = false, overrideDir?: string) {
    const seq = ++refreshSeq.current
    setIsLoading(true)
    try {
      const targetDir = overrideDir ?? customSaveDirRef.current
      const ws = await fetchRecordWorkspace(targetDir)
      if (!isMountedRef.current || seq !== refreshSeq.current) return
      setWorkspace(ws)

      const firstSession = ws.sessions[0]
      if (firstSession) {
        setLiveCaptureState(firstSession.state)
        setLiveTaskId(firstSession.taskId)
        activeTaskIdRef.current = firstSession.taskId
        if (firstSession.durationMs !== null) setLiveDurationMs(firstSession.durationMs)
        if (firstSession.outputPath) {
          setLiveOutputPath(firstSession.outputPath)
          liveOutputPathRef.current = firstSession.outputPath
        }
        if (typeof firstSession.includeSystemAudio === 'boolean') {
          setIncludeSystemAudio(firstSession.includeSystemAudio)
        }
        if (typeof firstSession.includeMicrophone === 'boolean') {
          setIncludeMicrophone(firstSession.includeMicrophone)
        }
        warnCursorFxInactive(firstSession.taskId, firstSession.cursorEffectsActive, firstSession.cursorEffectsError)
      } else if (ws.isRecording === false) {
        clearLiveCaptureState()
      }

      setSelectedSourceId((prev) => {
        const pool = getPoolForMode(ws.sources, modeRef.current)
        if (prev && pool.some((s) => s.id === prev)) return prev
        return pool[0]?.id || ''
      })

      if (announce) {
        if (ws.listError) {
          showToast({ style: Toast.Style.Failure, title: t('readFilesFailed'), message: ws.listError })
        } else {
          showToast({
            style: Toast.Style.Success,
            title: t('rescannedTitle'),
            message: t('rescannedMsg', { count: ws.recordings.length, partial: ws.partial ? t('partialSuffix') : '' })
          })
        }
      }
    } catch (err) {
      if (!isMountedRef.current || seq !== refreshSeq.current) return
      showToast({ style: Toast.Style.Failure, title: t('readInfoFailed'), message: errorText(err) })
    } finally {
      if (isMountedRef.current && seq === refreshSeq.current) setIsLoading(false)
    }
  }

  async function refreshSourcesForMode(targetMode: RecordMode, announce = false) {
    // 若首次进入时整个工作台尚未就绪（或加载失败），点击刷新直接走全量恢复
    if (!workspace) {
      await refreshWorkspace(announce)
      return
    }
    const seq = ++sourceRefreshSeq.current
    setIsRefreshingSources(true)
    try {
      const res = await fetchCaptureSources()
      if (!isMountedRef.current || seq !== sourceRefreshSeq.current) return
      if (!res.ok) {
        setWorkspace((prev) => (prev ? { ...prev, sourcesError: res.error } : prev))
        if (announce) {
          showToast({ style: Toast.Style.Failure, title: t('refreshSourcesFailedTitle'), message: res.error })
        }
        return
      }
      setWorkspace((prev) => (prev ? { ...prev, sources: res.sources, sourcesError: undefined } : prev))
      const pool = getPoolForMode(res.sources, targetMode)
      setSelectedSourceId((prev) => {
        if (prev && pool.some((s) => s.id === prev)) return prev
        return pool[0]?.id || ''
      })
      if (announce) {
        const kind = targetMode === 'window' ? t('sourceKindWindow') : t('sourceKindScreen')
        showToast({
          style: Toast.Style.Success,
          title: t('refreshSourcesSuccessTitle'),
          message:
            pool.length > 0
              ? t('refreshSourcesCountMsg', { count: pool.length, kind })
              : t('refreshSourcesEmptyMsg', { kind })
        })
      }
    } catch (err) {
      if (!isMountedRef.current || seq !== sourceRefreshSeq.current) return
      const msg = errorText(err)
      setWorkspace((prev) => (prev ? { ...prev, sourcesError: msg } : prev))
      if (announce) {
        showToast({ style: Toast.Style.Failure, title: t('refreshSourcesFailedTitle'), message: msg })
      }
    } finally {
      if (isMountedRef.current && seq === sourceRefreshSeq.current) {
        setIsRefreshingSources(false)
      }
    }
  }

  useEffect(() => {
    isMountedRef.current = true
    void (async () => {
      const [savedDir, savedHideWindow, savedCountdown, savedCursorFx] = await Promise.all([
        loadSavedRecordDir(),
        loadHideWindowSetting(),
        loadCountdownSetting(),
        loadCursorFxSetting()
      ])
      if (!isMountedRef.current) return
      if (savedDir) {
        setCustomSaveDir(savedDir)
        customSaveDirRef.current = savedDir
      }
      setHideCallerWindow(savedHideWindow)
      setCountdownSec(savedCountdown)
      setCursorFx(savedCursorFx)
      await refreshWorkspace(false, savedDir)
    })()

    const unsubscribe = subscribeRuntimeProgress((rawEvent) => {
      if (!isMountedRef.current) return
      const evt = parseRecordProgressEvent(rawEvent)
      if (!evt) return
      if (evt.primitiveId && evt.primitiveId !== 'media.capture') return
      const matchesCapture =
        evt.primitiveId === 'media.capture' ||
        (activeTaskIdRef.current !== '' && evt.taskId === activeTaskIdRef.current)
      if (!matchesCapture) return

      if (typeof evt.includeSystemAudio === 'boolean') {
        setIncludeSystemAudio(evt.includeSystemAudio)
      }
      if (typeof evt.includeMicrophone === 'boolean') {
        setIncludeMicrophone(evt.includeMicrophone)
      }
      if (evt.durationMs !== undefined) {
        setLiveDurationMs(evt.durationMs)
      }
      if (evt.outputPath) {
        setLiveOutputPath(evt.outputPath)
        liveOutputPathRef.current = evt.outputPath
      }
      warnCursorFxInactive(evt.taskId, evt.cursorEffectsActive, evt.cursorEffectsError)

      const terminalState =
        evt.phase === 'completed' || evt.captureState === 'completed'
          ? 'completed'
          : evt.phase === 'cancelled' || evt.captureState === 'cancelled'
            ? 'cancelled'
            : evt.phase === 'failed' || evt.captureState === 'failed'
              ? 'failed'
              : null

      if (terminalState === 'completed') {
        const outPath = evt.outputPath || liveOutputPathRef.current
        const sizeText = typeof evt.outputBytes === 'number' ? t('sizeParen', { size: formatBytes(evt.outputBytes) }) : ''
        const shouldAnnounce = terminalToastTaskRef.current !== evt.taskId
        terminalToastTaskRef.current = evt.taskId
        clearLiveCaptureState()
        void refreshWorkspace(false, customSaveDirRef.current)
        if (shouldAnnounce) {
          showToast({
            style: Toast.Style.Success,
            title: t('recordingCompletedTitle'),
            message: outPath ? t('recordingCompletedMsg', { path: outPath, size: sizeText }) : t('recordingSaved'),
            ...(outPath
              ? {
                  primaryAction: {
                    title: t('toastActionOpen'),
                    onAction: () => {
                      void handleOpenPath(outPath)
                    }
                  },
                  secondaryAction: {
                    title: t('toastActionReveal'),
                    onAction: () => {
                      void handleRevealPath(outPath)
                    }
                  }
                }
              : {})
          })
        }
        return
      }

      if (terminalState === 'cancelled') {
        const shouldAnnounce = terminalToastTaskRef.current !== evt.taskId
        terminalToastTaskRef.current = evt.taskId
        clearLiveCaptureState()
        void refreshWorkspace(false, customSaveDirRef.current)
        if (shouldAnnounce) {
          showToast({ style: Toast.Style.Success, title: t('recordingCancelledTitle') })
        }
        return
      }

      if (terminalState === 'failed') {
        const shouldAnnounce = terminalToastTaskRef.current !== evt.taskId
        terminalToastTaskRef.current = evt.taskId
        clearLiveCaptureState()
        void refreshWorkspace(false, customSaveDirRef.current)
        if (shouldAnnounce) {
          const msg = resolveErrorMessage(
            { error: evt.message, errorCode: evt.errorCode },
            t('recordingFailedTitle'),
            getRecordErrorCodeMap()
          )
          showToast({ style: Toast.Style.Failure, title: t('recordingFailedTitle'), message: msg })
        }
        return
      }

      const nextState: RecordSessionState = evt.captureState ?? (evt.phase === 'finalizing' ? 'finalizing' : 'recording')
      if (isActiveRecordState(nextState)) {
        setLiveCaptureState(nextState)
        setLiveTaskId(evt.taskId)
        activeTaskIdRef.current = evt.taskId
      }
    })

    return () => {
      isMountedRef.current = false
      unsubscribe()
    }
  }, [])

  const currentSession = workspace?.sessions[0]
  const activeState: RecordSessionState | null =
    liveCaptureState ?? currentSession?.state ?? (workspace?.isRecording === true ? 'recording' : null)
  const hasActiveSession = isActiveRecordState(activeState)
  const isPreRecordState = activeState === 'selecting' || activeState === 'armed' || activeState === 'countdown'
  const isPaused = activeState === 'paused'
  const isRecordingOrPaused = activeState === 'recording' || activeState === 'paused'
  const isFinalizing = activeState === 'finalizing'

  const saveDir = workspace?.saveDir || ''
  const recordings = workspace?.recordings || []
  const allSources = workspace?.sources || []
  // 窗口模式严格仅保留窗口源，严禁静默回退到屏幕源
  const availableSources = getPoolForMode(allSources, mode)
  const effectiveSourceId =
    availableSources.some((s) => s.id === selectedSourceId) ? selectedSourceId : availableSources[0]?.id || ''
  const needsProvisioning =
    workspace?.captureStatus === 'needs_provisioning' || workspace?.transcodeStatus === 'needs_provisioning'
  const isUnsupported = workspace?.captureStatus === 'unsupported'
  const needsSaveDirAuth = customSaveDir.trim() === ''
  // 能力探测：复用工作区已查询的宿主能力快照，宿主未声明 cursor-effects 时不渲染该设置且不传参
  const cursorFxSupported = isCursorEffectsSupported(workspace?.capabilities ?? null)

  function handleModeChange(nextVal: string) {
    if (!RECORD_MODE_VALUES.includes(nextVal as RecordMode)) return
    const nextMode = nextVal as RecordMode
    setMode(nextMode)
    modeRef.current = nextMode
    const pool = getPoolForMode(allSources, nextMode)
    setSelectedSourceId(pool[0]?.id || '')
    if (nextMode === 'window') {
      if (workspace) {
        void refreshSourcesForMode('window')
      } else {
        void refreshWorkspace(false)
      }
    }
  }

  function handleHideWindowChange(nextVal: boolean) {
    const next = Boolean(nextVal)
    setHideCallerWindow(next)
    void persistHideWindowSetting(next)
  }

  function handleCountdownChange(nextVal: string) {
    const next = normalizeCountdownSec(nextVal)
    setCountdownSec(next)
    void persistCountdownSetting(next)
  }

  function handleCursorFxChange(nextVal: string) {
    const next = normalizeCursorFx(nextVal)
    setCursorFx(next)
    void persistCursorFxSetting(next)
  }

  async function handleEnsureEngines(): Promise<void> {
    setIsBusyTask(true)
    try {
      const res = await ensureRecordEngines()
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('ensureFailedTitle'), message: res.error })
      } else {
        showToast({ style: Toast.Style.Success, title: t('ensureSuccessTitle') })
      }
      await refreshWorkspace(false)
    } finally {
      if (isMountedRef.current) setIsBusyTask(false)
    }
  }

  /**
   * 弹出目录选择框获取递归读写授权并持久化。
   * system_get_path('videos') 只给只读结果授权，默认录像目录不可写；写入必须经此处用户显式选择。
   */
  async function promptWritableSaveDir(): Promise<string> {
    const picked = await pickOutputDirectoryDialog({ title: t('pickSaveDirTitle'), defaultPath: saveDir || undefined })
    if (picked.canceled) return ''
    if (!picked.directoryPath) {
      showToast({
        style: Toast.Style.Failure,
        title: t('pickSaveDirFailedTitle'),
        message: resolveErrorMessage(picked, t('missingSaveDir'), getRecordErrorCodeMap())
      })
      return ''
    }
    setCustomSaveDir(picked.directoryPath)
    customSaveDirRef.current = picked.directoryPath
    await persistRecordDir(picked.directoryPath)
    return picked.directoryPath
  }

  async function handleChooseSaveDir() {
    const pickedDir = await promptWritableSaveDir()
    if (!pickedDir) return
    showToast({ style: Toast.Style.Success, title: t('saveDirUpdatedTitle'), message: pickedDir })
    await refreshWorkspace(false, pickedDir)
  }

  async function handleStartRecording() {
    // 全入口前置校验：杜绝按钮、快捷键或 ActionPanel 绕过引擎准备校验
    if (isUnsupported) {
      showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: t('statusUnsupported') })
      return
    }
    if (needsProvisioning) {
      await handleEnsureEngines()
      return
    }
    if (mode === 'window' && !effectiveSourceId) {
      showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: t('missingWindowSource') })
      return
    }

    let targetDir = customSaveDirRef.current.trim()
    if (!targetDir) {
      targetDir = await promptWritableSaveDir()
      if (!targetDir) {
        showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: t('saveDirAuthRequired') })
        return
      }
    }

    const config: RecordSessionConfig = {
      mode,
      ...(mode === 'window' ? { sourceId: effectiveSourceId } : mode === 'fullscreen' && effectiveSourceId ? { sourceId: effectiveSourceId } : {}),
      fps,
      format,
      includeSystemAudio,
      includeMicrophone,
      saveDir: targetDir,
      controls: {
        interactive: true,
        hideCallerWindow,
        countdownSec
      },
      cursorFx,
      cursorEffectsSupported: cursorFxSupported
    }

    let res = await startScreenRecording(config)
    if (!res.ok && isPermissionDeniedResult(res)) {
      await persistRecordDir('')
      setCustomSaveDir('')
      customSaveDirRef.current = ''
      const reauthorizedDir = await promptWritableSaveDir()
      if (reauthorizedDir) {
        targetDir = reauthorizedDir
        res = await startScreenRecording({ ...config, saveDir: reauthorizedDir })
      }
    }
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: res.message })
      await refreshWorkspace(false, targetDir)
      return
    }

    setLiveTaskId(res.taskId)
    activeTaskIdRef.current = res.taskId
    setLiveCaptureState(res.state ?? 'recording')
    setLiveDurationMs(0)
    if (res.outputPath) {
      setLiveOutputPath(res.outputPath)
      liveOutputPathRef.current = res.outputPath
    }

    const detailMsg =
      res.state === 'selecting' || res.state === 'armed'
        ? t('interactiveHintMsg')
        : t('writingMsg', { dir: res.outputPath || res.saveDir || t('defaultSaveDir'), mode: getRecordModeLabel(mode) })

    showToast({
      style: Toast.Style.Success,
      title: res.message,
      message: detailMsg
    })
    await refreshWorkspace(false, targetDir)
  }

  async function handleStopRecording() {
    const taskIdBeforeStop = liveTaskId || currentSession?.taskId || ''
    const res = await stopScreenRecording()
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('stopFailedTitle'), message: res.message })
    } else {
      if (taskIdBeforeStop) terminalToastTaskRef.current = taskIdBeforeStop
      const outPath = res.outputPath || liveOutputPathRef.current
      clearLiveCaptureState()
      const sizeText = typeof res.sizeBytes === 'number' ? t('sizeParen', { size: formatBytes(res.sizeBytes) }) : ''
      showToast({
        style: Toast.Style.Success,
        title: res.message,
        message: `${outPath || saveDir}${sizeText}`,
        ...(outPath
          ? {
              primaryAction: {
                title: t('toastActionOpen'),
                onAction: () => {
                  void handleOpenPath(outPath)
                }
              },
              secondaryAction: {
                title: t('toastActionReveal'),
                onAction: () => {
                  void handleRevealPath(outPath)
                }
              }
            }
          : {})
      })
    }
    await refreshWorkspace(false)
  }

  async function handlePauseRecording() {
    const targetId = liveTaskId || currentSession?.taskId || undefined
    const res = await pauseScreenRecording(targetId)
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('pauseFailedTitle'), message: res.message })
    } else {
      setLiveCaptureState(res.state ?? 'paused')
      if (res.durationMs !== undefined) setLiveDurationMs(res.durationMs)
      showToast({ style: Toast.Style.Success, title: res.message })
    }
    await refreshWorkspace(false)
  }

  async function handleResumeRecording() {
    const targetId = liveTaskId || currentSession?.taskId || undefined
    const res = await resumeScreenRecording(targetId)
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('resumeFailedTitle'), message: res.message })
    } else {
      setLiveCaptureState(res.state ?? 'recording')
      if (res.durationMs !== undefined) setLiveDurationMs(res.durationMs)
      showToast({ style: Toast.Style.Success, title: res.message })
    }
    await refreshWorkspace(false)
  }

  async function handleCancelTask() {
    const targetId = liveTaskId || currentSession?.taskId || undefined
    const res = await cancelActiveRecordTask(targetId)
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('cancelFailedTitle'), message: res.error })
    } else {
      if (res.taskId) terminalToastTaskRef.current = res.taskId
      clearLiveCaptureState()
      showToast({ style: Toast.Style.Success, title: t('cancelSuccessTitle'), message: res.taskId })
    }
    await refreshWorkspace(false)
  }

  async function handleProbeItem(item: RecordedVideoItem) {
    setIsBusyTask(true)
    try {
      const res = await probeRecordedMedia(item.path)
      setLastProbe(res)
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('probeFailedTitle'), message: res.error })
      } else {
        const resolution = res.width !== null && res.height !== null ? `${res.width}x${res.height}` : t('unknownValue')
        showToast({
          style: Toast.Style.Success,
          title: t('probeSuccessTitle'),
          message: t('probeSummary', {
            duration: formatDurationSec(res.durationSec),
            resolution,
            codec: res.videoCodec || res.container || t('unknownValue')
          })
        })
      }
    } finally {
      if (isMountedRef.current) setIsBusyTask(false)
    }
  }

  async function handleTranscodeItem(item: RecordedVideoItem, targetFormat: RecordFormat, withTrim: boolean) {
    const trimStartSec = withTrim && trimStartText.trim() !== '' ? Number(trimStartText) : undefined
    const trimDurationSec = withTrim && trimDurationText.trim() !== '' ? Number(trimDurationText) : undefined
    setIsBusyTask(true)
    showToast({ style: Toast.Style.Animated, title: t('transcodeStartTitle'), message: item.name })
    try {
      const res = await transcodeRecording({
        inputPath: item.path,
        container: targetFormat,
        ...(trimStartSec !== undefined ? { trimStartSec } : {}),
        ...(trimDurationSec !== undefined ? { trimDurationSec } : {}),
        capabilities: workspace?.capabilities ?? null
      })
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('transcodeFailedTitle'), message: res.error })
      } else {
        const sizeText = typeof res.outputBytes === 'number' ? t('sizeParen', { size: formatBytes(res.outputBytes) }) : ''
        showToast({ style: Toast.Style.Success, title: t('transcodeSuccessTitle'), message: `${res.outputPath || ''}${sizeText}` })
        await refreshWorkspace(false)
      }
    } finally {
      if (isMountedRef.current) setIsBusyTask(false)
    }
  }

  const toggleTitle = isRecordingOrPaused
    ? t('finishAndSave')
    : isPreRecordState
      ? t('cancelRecording')
      : t('startRecording')

  const handleToggle = () => {
    if (isRecordingOrPaused) return handleStopRecording()
    if (isPreRecordState) return handleCancelTask()
    return handleStartRecording()
  }

  const q = searchText.trim().toLowerCase()
  const filteredRecordings = recordings.filter((r) => !q || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
  const knownBytes = filteredRecordings.reduce((s, r) => s + (r.sizeBytes ?? 0), 0)

  const toggleAction = () =>
    Action({
      title: toggleTitle,
      icon: isRecordingOrPaused ? Icon.Stop : isPreRecordState ? Icon.XMarkCircle : Icon.Play,
      shortcut: TOGGLE_SHORTCUT,
      onAction: handleToggle
    })

  const items = filteredRecordings.map((item) =>
    List.Item({
      id: item.id,
      title: item.name,
      subtitle: item.modifiedMs !== null ? formatRecordTime(item.modifiedMs) : undefined,
      icon: { source: item.extension === '.gif' ? Icon.Image : Icon.Video },
      accessories: [
        { tag: item.extension.replace('.', '').toUpperCase() || t('unknownExt') },
        { text: item.sizeBytes === null ? t('sizeUnknown') : formatBytes(item.sizeBytes) }
      ],
      actions: ActionPanel({
        title: item.name,
        children: [
          Action({ title: t('openRecording'), icon: Icon.Eye, onAction: () => handleOpen(item) }),
          Action({ title: t('revealInFolder'), icon: Icon.Folder, onAction: () => handleReveal(item) }),
          Action({ title: t('probeRecording'), icon: Icon.Info, onAction: () => handleProbeItem(item) }),
          Action({ title: t('transcodeToMp4'), icon: Icon.Video, onAction: () => handleTranscodeItem(item, 'mp4', false) }),
          Action({ title: t('transcodeToWebm'), icon: Icon.Video, onAction: () => handleTranscodeItem(item, 'webm', false) }),
          Action({ title: t('transcodeToGif'), icon: Icon.Image, onAction: () => handleTranscodeItem(item, 'gif', false) }),
          Action({ title: t('trimRecording'), icon: Icon.Scissors, onAction: () => handleTranscodeItem(item, format, true) }),
          toggleAction(),
          Action({ title: t('copyFilePath'), icon: Icon.CopyClipboard, onAction: () => handleCopyPath(item) })
        ]
      })
    })
  )

  const statusText =
    hasActiveSession && activeState
      ? getStatusTextForState(activeState)
      : isUnsupported
        ? t('statusUnsupported')
        : needsProvisioning
          ? t('statusProvisionNeeded')
          : workspace?.isRecording === false
            ? t('statusIdle')
            : workspace?.statusError
              ? t('statusUnknownErr', { error: workspace.statusError })
              : t('statusLoading')

  const listText = workspace?.listError
    ? t('listReadFailed', { error: workspace.listError })
    : t('listSummary', { count: recordings.length, partial: workspace?.partial ? t('partialSuffix') : '' })

  const emptyText = workspace?.listError
    ? t('emptyReadFailed', { error: workspace.listError })
    : q && recordings.length > 0
      ? t('emptyNoMatch')
      : t('emptyNoRecordings')

  const cardBadge =
    hasActiveSession && activeState
      ? getBadgeForState(activeState)
      : isUnsupported
        ? t('badgeUnsupported')
        : needsProvisioning
          ? t('badgeProvision')
          : workspace?.isRecording === false
            ? t('badgeIdle')
            : t('badgeUnknown')

  const cardMetrics: Array<{ label: string; value: string }> = [
    { label: t('metricSourcesCount'), value: String(availableSources.length) },
    { label: t('metricSaveDir'), value: customSaveDir.trim() || t('saveDirAuthPending') }
  ]
  if (hasActiveSession) {
    const effectiveDuration = liveDurationMs ?? currentSession?.durationMs ?? null
    const effectiveOutPath = liveOutputPath || currentSession?.outputPath || ''
    if (effectiveDuration !== null) {
      cardMetrics.push({ label: t('metricDuration'), value: formatDurationMs(effectiveDuration) })
    } else if (currentSession?.startedAtMs !== undefined) {
      cardMetrics.push({ label: t('metricStartTime'), value: formatRecordTime(currentSession.startedAtMs) })
    }
    if (effectiveOutPath) {
      cardMetrics.push({ label: t('metricOutputFile'), value: effectiveOutPath.split(/[\\/]/).pop() || t('unknownValue') })
    }
  } else if (lastProbe?.ok) {
    const resText = lastProbe.width !== null && lastProbe.height !== null ? `${lastProbe.width}x${lastProbe.height}` : t('unknownValue')
    cardMetrics.push({
      label: t('metricProbeInfo'),
      value: `${formatDurationSec(lastProbe.durationSec)} · ${resText}`
    })
  }

  const emptySourceLabel = mode === 'window' ? t('noWindowSourceAvailable') : t('noSourceAvailable')

  const workbenchFields = [
    {
      id: 'wb-rec-mode',
      label: t('wbModeLabel'),
      type: 'select' as const,
      value: mode,
      onChange: handleModeChange,
      options: getRecordModeOptions().map((o) => ({ label: o.label, value: o.value }))
    },
    {
      id: 'wb-rec-source',
      label: t('wbSourceLabel'),
      type: 'select' as const,
      value: effectiveSourceId,
      onChange: (val: string) => {
        setSelectedSourceId(val)
      },
      options:
        availableSources.length > 0
          ? availableSources.map((s) => ({ label: formatSourceOptionLabel(s), value: s.id }))
          : [{ label: emptySourceLabel, value: '' }],
      action: {
        label: t('refreshSources'),
        icon: Icon.ArrowClockwise,
        loading: isRefreshingSources,
        disabled: isRefreshingSources || isLoading,
        onAction: () => {
          void refreshSourcesForMode(mode, true)
        }
      }
    },
    {
      id: 'wb-rec-fps',
      label: t('wbFpsLabel'),
      type: 'select' as const,
      value: fps,
      onChange: (val: string) => {
        if (RECORD_FPS_OPTIONS.some((o) => o.value === val)) setFps(val as RecordFps)
      },
      options: RECORD_FPS_OPTIONS.map((o) => ({ label: o.label, value: o.value }))
    },
    {
      id: 'wb-rec-format',
      label: t('wbFormatLabel'),
      type: 'select' as const,
      value: format,
      onChange: (val: string) => {
        if (RECORD_FORMAT_VALUES.includes(val as RecordFormat)) setFormat(val as RecordFormat)
      },
      options: getRecordFormatOptions().map((o) => ({ label: o.label, value: o.value }))
    },
    {
      id: 'wb-rec-sys-audio',
      label: t('wbSystemAudioLabel'),
      type: 'select' as const,
      value: includeSystemAudio ? 'on' : 'off',
      onChange: (val: string) => setIncludeSystemAudio(val === 'on'),
      options: [
        { label: t('toggleOn'), value: 'on' },
        { label: t('toggleOff'), value: 'off' }
      ]
    },
    {
      id: 'wb-advanced',
      label: t('wbAdvancedLabel'),
      type: 'toggle' as const,
      value: showAdvanced,
      onChange: (val: boolean) => setShowAdvanced(Boolean(val))
    },
    ...(showAdvanced
      ? [
          {
            id: 'wb-rec-mic',
            label: t('wbMicLabel'),
            type: 'select' as const,
            value: includeMicrophone ? 'on' : 'off',
            onChange: (val: string) => setIncludeMicrophone(val === 'on'),
            options: [
              { label: t('toggleOff'), value: 'off' },
              { label: t('toggleOn'), value: 'on' }
            ]
          },
          {
            id: 'wb-rec-hide-window',
            label: t('wbHideWindowLabel'),
            type: 'toggle' as const,
            value: hideCallerWindow,
            onChange: handleHideWindowChange
          },
          {
            id: 'wb-rec-countdown',
            label: t('wbCountdownLabel'),
            type: 'select' as const,
            value: String(countdownSec),
            onChange: handleCountdownChange,
            options: getRecordCountdownOptions().map((o) => ({ label: o.label, value: o.value }))
          },
          ...(cursorFxSupported
            ? [
                {
                  id: 'wb-rec-cursor-fx',
                  label: t('wbCursorFxLabel'),
                  type: 'select' as const,
                  value: cursorFx,
                  onChange: handleCursorFxChange,
                  options: getRecordCursorFxOptions().map((o) => ({ label: o.label, value: o.value }))
                }
              ]
            : []),
          {
            id: 'wb-rec-trim-start',
            label: t('wbTrimStartLabel'),
            type: 'text' as const,
            value: trimStartText,
            onChange: setTrimStartText
          },
          {
            id: 'wb-rec-trim-duration',
            label: t('wbTrimDurationLabel'),
            type: 'text' as const,
            value: trimDurationText,
            onChange: setTrimDurationText
          }
        ]
      : [])
  ]

  // FilterBar 严格保证任意状态下 actions.length <= 2
  const filterBarActions = isRecordingOrPaused
    ? [
        {
          id: 'finish-record-session',
          label: t('finishAndSave'),
          title: t('finishAndSave'),
          style: 'primary',
          onAction: () => {
            void handleStopRecording()
          }
        },
        {
          id: 'pause-resume-record',
          label: isPaused ? t('resumeRecording') : t('pauseRecording'),
          title: isPaused ? t('resumeRecording') : t('pauseRecording'),
          style: 'secondary',
          onAction: () => {
            void (isPaused ? handleResumeRecording() : handlePauseRecording())
          }
        }
      ]
    : isPreRecordState
      ? [
          {
            id: 'cancel-record-session',
            label: t('cancelRecording'),
            title: t('cancelRecording'),
            style: 'destructive',
            onAction: () => {
              void handleCancelTask()
            }
          },
          {
            id: 'rescan-record',
            label: t('rescan'),
            title: t('rescan'),
            style: 'secondary',
            onAction: () => {
              void refreshWorkspace(true)
            }
          }
        ]
      : isFinalizing
        ? [
            {
              id: 'finalizing-record-session',
              label: t('statusFinalizing'),
              title: t('statusFinalizing'),
              style: 'secondary',
              disabled: true
            },
            {
              id: 'rescan-record',
              label: t('rescan'),
              title: t('rescan'),
              style: 'secondary',
              onAction: () => {
                void refreshWorkspace(true)
              }
            }
          ]
        : [
            {
              id: 'toggle-record-session',
              label: needsProvisioning ? t('ensureRuntimeAction') : t('startRecording'),
              title: needsProvisioning ? t('ensureRuntimeAction') : t('startRecording'),
              style: 'primary',
              onAction: () => {
                void handleStartRecording()
              }
            },
            {
              id: 'rescan-record',
              label: t('rescan'),
              title: t('rescan'),
              style: 'secondary',
              onAction: () => {
                void refreshWorkspace(true)
              }
            }
          ]

  const panelActions = [
    toggleAction(),
    ...(isRecordingOrPaused
      ? [
          Action({
            title: isPaused ? t('resumeRecording') : t('pauseRecording'),
            icon: isPaused ? Icon.Play : Icon.Pause,
            onAction: () => (isPaused ? handleResumeRecording() : handlePauseRecording())
          })
        ]
      : []),
    Action({ title: t('cancelRecording'), icon: Icon.XMarkCircle, onAction: handleCancelTask }),
    Action({ title: t('ensureRuntimeAction'), icon: Icon.Download, onAction: handleEnsureEngines }),
    Action({ title: t('chooseSaveDir'), icon: Icon.Folder, onAction: handleChooseSaveDir }),
    Action({ title: t('refreshSources'), icon: Icon.ArrowClockwise, onAction: () => refreshSourcesForMode(mode, true) })
  ]

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isLoading || isBusyTask,
    filterBar: FilterBar({
      summaryText: `${statusText} · ${listText}`,
      actions: filterBarActions
    }),
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle', {
        mode: getRecordModeLabel(mode),
        audio: getRecordAudioSummary(includeSystemAudio, includeMicrophone)
      }),
      fields: workbenchFields,
      previewCard: {
        title: t('wbCardTitle'),
        badge: cardBadge,
        subtitle: needsProvisioning
          ? t('provisionPromptNote')
          : needsSaveDirAuth
            ? t('saveDirAuthNote')
            : getRecordLimitationNote(),
        metrics: cardMetrics
      }
    },
    subList: {
      title: t('subListTitle'),
      subtitle: t(needsSaveDirAuth ? 'subListSubtitleAuthPending' : 'subListSubtitle', {
        count: filteredRecordings.length,
        size: formatBytes(knownBytes),
        dir: saveDir || t('unknownValue')
      }),
      emptyText,
      items
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children: panelActions
    }),
    children: [
      List.Section({
        title: t('sectionTitle', { count: filteredRecordings.length }),
        children: items
      })
    ]
  })
}

export default RecordCommand
