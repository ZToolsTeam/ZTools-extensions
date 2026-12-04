/**
 * 屏幕录制（布局三：左侧录制与后期参数 + 右侧录制文件列表）
 *
 * - 支持全屏 / 指定窗口 / 自定义区域（透传真实 sourceId 与 DPI scaleFactor 选区）
 * - 支持系统音频回采与麦克风开关、MP4 / WebM / GIF 导出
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
  showHUD,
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
  fetchRecordWorkspace,
  formatBytes,
  formatDurationSec,
  formatRecordTime,
  getRecordAudioSummary,
  getRecordFormatOptions,
  getRecordLimitationNote,
  getRecordModeLabel,
  getRecordModeOptions,
  openRecordFileLocation,
  openRecordedVideo,
  parseRegionInput,
  pickOutputDirectoryDialog,
  probeRecordedMedia,
  selectRecordRegion,
  startScreenRecording,
  stopScreenRecording,
  transcodeRecording,
  type CaptureSourceItem,
  type RecordFormat,
  type RecordFps,
  type RecordMode,
  type RecordProbeSummary,
  type RecordWorkspaceSnapshot,
  type RecordedVideoItem
} from './logic.js'

export * from './logic.js'

const TOGGLE_SHORTCUT: { modifiers: Array<'cmd' | 'shift'>; key: string } = { modifiers: ['cmd', 'shift'], key: 'r' }

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function handleOpen(item: RecordedVideoItem) {
  if (!(await openRecordedVideo(item.path))) {
    showToast({ style: Toast.Style.Failure, title: t('openFailedTitle'), message: item.path })
  }
}

async function handleReveal(item: RecordedVideoItem) {
  if (!(await openRecordFileLocation(item.path))) {
    showToast({ style: Toast.Style.Failure, title: t('revealFailedTitle'), message: item.path })
  }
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

export function RecordCommand() {
  useLocale()
  const [searchText, setSearchText] = useState('')
  const [mode, setMode] = useState<RecordMode>('fullscreen')
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [regionText, setRegionText] = useState('0,0,1280,720')
  const [scaleFactorText, setScaleFactorText] = useState('1')
  const [fps, setFps] = useState<RecordFps>('30')
  const [format, setFormat] = useState<RecordFormat>('mp4')
  const [includeSystemAudio, setIncludeSystemAudio] = useState(true)
  const [includeMicrophone, setIncludeMicrophone] = useState(false)
  const [trimStartText, setTrimStartText] = useState('')
  const [trimDurationText, setTrimDurationText] = useState('')
  const [customSaveDir, setCustomSaveDir] = useState('')
  const [workspace, setWorkspace] = useState<RecordWorkspaceSnapshot | null>(null)
  const [lastProbe, setLastProbe] = useState<RecordProbeSummary | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isBusyTask, setIsBusyTask] = useState(false)
  const refreshSeq = useRef(0)

  async function refreshWorkspace(announce = false, overrideDir?: string) {
    const seq = ++refreshSeq.current
    setIsLoading(true)
    try {
      const ws = await fetchRecordWorkspace(overrideDir ?? customSaveDir)
      if (seq !== refreshSeq.current) return
      setWorkspace(ws)
      setSelectedSourceId((prev) => {
        const pool = mode === 'window'
          ? ws.sources.filter((s) => s.kind === 'window')
          : ws.sources.filter((s) => s.kind === 'screen')
        const effectivePool = pool.length > 0 ? pool : ws.sources
        if (prev && effectivePool.some((s) => s.id === prev)) return prev
        const first = effectivePool[0]
        if (first) {
          setScaleFactorText(String(first.scaleFactor || 1))
          return first.id
        }
        return ''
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
      if (seq !== refreshSeq.current) return
      showToast({ style: Toast.Style.Failure, title: t('readInfoFailed'), message: errorText(err) })
    } finally {
      if (seq === refreshSeq.current) setIsLoading(false)
    }
  }

  useEffect(() => {
    void refreshWorkspace(false)
  }, [])

  const isRecording = workspace ? workspace.isRecording : null
  const saveDir = workspace?.saveDir || ''
  const recordings = workspace?.recordings || []
  const allSources = workspace?.sources || []
  const modeSources = mode === 'window'
    ? allSources.filter((s) => s.kind === 'window')
    : allSources.filter((s) => s.kind === 'screen')
  const availableSources = modeSources.length > 0 ? modeSources : allSources
  const effectiveSourceId =
    availableSources.some((s) => s.id === selectedSourceId) ? selectedSourceId : availableSources[0]?.id || ''
  const needsProvisioning =
    workspace?.captureStatus === 'needs_provisioning' || workspace?.transcodeStatus === 'needs_provisioning'
  const isUnsupported = workspace?.captureStatus === 'unsupported'

  function handleModeChange(nextVal: string) {
    if (!RECORD_MODE_VALUES.includes(nextVal as RecordMode)) return
    const nextMode = nextVal as RecordMode
    setMode(nextMode)
    const pool = nextMode === 'window'
      ? allSources.filter((s) => s.kind === 'window')
      : allSources.filter((s) => s.kind === 'screen')
    const first = pool[0] ?? allSources[0]
    if (first) {
      setSelectedSourceId(first.id)
      setScaleFactorText(String(first.scaleFactor || 1))
    }
  }

  async function handleEnsureEngines() {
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
      setIsBusyTask(false)
    }
  }

  async function handleChooseSaveDir() {
    const picked = await pickOutputDirectoryDialog({ title: t('pickSaveDirTitle'), defaultPath: saveDir || undefined })
    if (picked.canceled || !picked.directoryPath) return
    setCustomSaveDir(picked.directoryPath)
    showToast({ style: Toast.Style.Success, title: t('saveDirUpdatedTitle'), message: picked.directoryPath })
    await refreshWorkspace(false, picked.directoryPath)
  }

  async function handleSelectRegion() {
    const res = await selectRecordRegion()
    if (res.canceled) {
      await showHUD(t('selectRegionCanceledTitle'))
      return
    }
    if (!res.ok || !res.region) {
      showToast({
        style: Toast.Style.Failure,
        title: t('selectRegionFailedTitle'),
        message: resolveErrorMessage(res, t('invalidRegionConfig'))
      })
      return
    }
    const rect = res.region
    setMode('region')
    if (res.displayId) {
      const matched = allSources.find((s) => s.kind === 'screen' && s.displayId === res.displayId)
      if (matched) setSelectedSourceId(matched.id)
    } else if (!allSources.some((s) => s.kind === 'screen' && s.id === selectedSourceId)) {
      const firstScreen = allSources.find((s) => s.kind === 'screen')
      if (firstScreen) setSelectedSourceId(firstScreen.id)
    }
    setRegionText(`${rect.x},${rect.y},${rect.width},${rect.height}`)
    setScaleFactorText(String(rect.scaleFactor || 1))
    showToast({
      style: Toast.Style.Success,
      title: t('selectRegionSuccessTitle'),
      message: t('selectRegionSuccessMsg', {
        width: rect.width,
        height: rect.height,
        x: rect.x,
        y: rect.y,
        scale: rect.scaleFactor || 1
      })
    })
  }

  async function handleStartRecording() {
    const scaleFactor = Number(scaleFactorText)
    const region = mode === 'region' ? parseRegionInput(regionText, Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1) : undefined
    if (mode === 'region' && !region) {
      showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: t('invalidRegionConfig') })
      return
    }
    const res = await startScreenRecording({
      mode,
      sourceId: effectiveSourceId,
      ...(region ? { region } : {}),
      fps,
      format,
      includeSystemAudio,
      includeMicrophone,
      saveDir
    })
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('startFailedTitle'), message: res.message })
      await refreshWorkspace(false)
      return
    }
    showToast({
      style: Toast.Style.Success,
      title: res.message,
      message: t('writingMsg', { dir: res.outputPath || res.saveDir || t('defaultSaveDir'), mode: getRecordModeLabel(mode) })
    })
    await refreshWorkspace(false)
  }

  async function handleStopRecording() {
    const res = await stopScreenRecording()
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('stopFailedTitle'), message: res.message })
    } else {
      const sizeText = typeof res.sizeBytes === 'number' ? t('sizeParen', { size: formatBytes(res.sizeBytes) }) : ''
      showToast({ style: Toast.Style.Success, title: res.message, message: `${res.outputPath || saveDir}${sizeText}` })
    }
    await refreshWorkspace(false)
  }

  async function handleCancelTask() {
    const res = await cancelActiveRecordTask()
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('cancelFailedTitle'), message: res.error })
    } else {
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
      setIsBusyTask(false)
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
      setIsBusyTask(false)
    }
  }

  const toggleTitle = isRecording === true ? t('stopRecordingSave') : t('startRecording')
  const handleToggle = () => (isRecording === true ? handleStopRecording() : handleStartRecording())

  const q = searchText.trim().toLowerCase()
  const filteredRecordings = recordings.filter((r) => !q || r.name.toLowerCase().includes(q) || r.path.toLowerCase().includes(q))
  const knownBytes = filteredRecordings.reduce((s, r) => s + (r.sizeBytes ?? 0), 0)

  const toggleAction = () =>
    Action({
      title: toggleTitle,
      icon: isRecording === true ? Icon.Stop : Icon.Play,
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
    isRecording === true
      ? t('statusRecording')
      : isUnsupported
        ? t('statusUnsupported')
        : needsProvisioning
          ? t('statusProvisionNeeded')
          : isRecording === false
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

  const currentSession = isRecording === true ? workspace?.sessions[0] : undefined
  const cardBadge =
    isRecording === true
      ? t('badgeRecording')
      : isUnsupported
        ? t('badgeUnsupported')
        : needsProvisioning
          ? t('badgeProvision')
          : isRecording === false
            ? t('badgeIdle')
            : t('badgeUnknown')

  const cardMetrics: Array<{ label: string; value: string }> = [
    { label: t('metricSourcesCount'), value: String(allSources.length) }
  ]
  if (currentSession) {
    cardMetrics.push(
      { label: t('metricStartTime'), value: formatRecordTime(currentSession.startedAtMs) },
      { label: t('metricOutputFile'), value: currentSession.outputPath.split(/[\\/]/).pop() || t('unknownValue') }
    )
  } else if (lastProbe?.ok) {
    const resText = lastProbe.width !== null && lastProbe.height !== null ? `${lastProbe.width}x${lastProbe.height}` : t('unknownValue')
    cardMetrics.push({
      label: t('metricProbeInfo'),
      value: `${formatDurationSec(lastProbe.durationSec)} · ${resText}`
    })
  }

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
        const found = allSources.find((s) => s.id === val)
        if (found) setScaleFactorText(String(found.scaleFactor || 1))
      },
      options:
        availableSources.length > 0
          ? availableSources.map((s) => ({ label: formatSourceOptionLabel(s), value: s.id }))
          : [{ label: t('noSourceAvailable'), value: '' }]
    },
    ...(mode === 'region'
      ? [
          {
            id: 'wb-rec-region',
            label: t('wbRegionLabel'),
            type: 'text' as const,
            value: regionText,
            onChange: setRegionText
          },
          {
            id: 'wb-rec-scale',
            label: t('wbScaleLabel'),
            type: 'text' as const,
            value: scaleFactorText,
            onChange: setScaleFactorText
          }
        ]
      : []),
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

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isLoading || isBusyTask,
    filterBar: FilterBar({
      summaryText: `${statusText} · ${listText}`,
      actions: [
        {
          id: 'toggle-record-session',
          label: needsProvisioning ? t('ensureRuntimeAction') : toggleTitle,
          title: needsProvisioning ? t('ensureRuntimeAction') : toggleTitle,
          style: 'primary',
          onAction: () => {
            if (needsProvisioning) {
              void handleEnsureEngines()
            } else {
              void handleToggle()
            }
          }
        },
        {
          id: 'select-record-region',
          label: t('selectRegionAction'),
          title: t('selectRegionAction'),
          style: 'secondary',
          onAction: () => {
            void handleSelectRegion()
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
        subtitle: needsProvisioning ? t('provisionPromptNote') : getRecordLimitationNote(),
        metrics: cardMetrics
      }
    },
    subList: {
      title: t('subListTitle'),
      subtitle: t('subListSubtitle', {
        count: filteredRecordings.length,
        size: formatBytes(knownBytes),
        dir: saveDir || t('unknownValue')
      }),
      emptyText,
      items
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children: [
        toggleAction(),
        Action({ title: t('selectRegionAction'), icon: Icon.Maximize, onAction: handleSelectRegion }),
        Action({ title: t('cancelActiveTask'), icon: Icon.XMarkCircle, onAction: handleCancelTask }),
        Action({ title: t('ensureRuntimeAction'), icon: Icon.Download, onAction: handleEnsureEngines }),
        Action({ title: t('chooseSaveDir'), icon: Icon.Folder, onAction: handleChooseSaveDir }),
        Action({ title: t('refreshSources'), icon: Icon.Repeat, onAction: () => refreshWorkspace(true) })
      ]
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
