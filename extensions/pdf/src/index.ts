/**
 * PDF 工具箱（布局三：左侧纯 PDF 参数工作台 + 右侧待处理文件队列）
 *
 * - 支持全部 11 项纯 PDF 能力：检查/提文本、合并、拆分、重排、旋转、压缩、加密、解密、水印、PDF 转图片、多图合 PDF
 * - 零 Word/Excel/PPT 互转假入口
 * - 按 optionalExtensions 探测 qpdf 并在需要时引导 tool_runtime_ensure 按需下载
 */
import {
  List,
  Detail,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useLocale,
  useNavigation,
  useState,
  useEffect,
  useRef,
  showToast,
  Toast,
  FilterBar,
  confirmAlert,
  KeyboardShortcut
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  PDF_IMPORT_RULES,
  PDF_IMPORT_SUPPORTED_TEXT,
  cancelActivePdfTask,
  createPdfImportTransport,
  ensurePdfEngine,
  findCapability,
  formatBytes,
  getAvailableTools,
  hasQpdfExtension,
  openPdfDocument,
  openPdfFileLocation,
  queryRuntimeCapabilities,
  runPdfTool,
  toPdfDocItem,
  type PdfOperationId,
  type PdfRenderFormat,
  type PdfRotateDegrees,
  type PdfRunResult,
  type RealPdfDocItem,
  type ToolRuntimeCapabilitiesSnapshot
} from './logic.js'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import {
  FileImportResult,
  NormalizedFileInput,
  collectFolderFiles,
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  isVolumeRoot,
  mergeByPath,
  normalizeFileInput,
  pickFiles,
  pickFolder,
  summarizeImport
} from './file-import.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

function sizeText(bytes: number | null): string {
  return bytes === null ? t('sizeUnknown') : formatBytes(bytes)
}

function fencedTextBlock(content: string): string {
  const runs = String(content).match(/`+/g) || []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${content}\n${fence}`
}

interface ImportProgress {
  visitedDirs: number
  matchedFiles: number
}

type ImportTask = (
  signal: AbortSignal,
  onProgress: (progress: ImportProgress) => void
) => Promise<FileImportResult>

const SHORTCUT_PICK_FILES: KeyboardShortcut = { modifiers: ['ctrl'], key: 'o' }
const SHORTCUT_PICK_FOLDER: KeyboardShortcut = { modifiers: ['ctrl', 'shift'], key: 'o' }
const SHORTCUT_REMOVE: KeyboardShortcut = { modifiers: ['ctrl'], key: 'backspace' }
const SHORTCUT_CLEAR: KeyboardShortcut = { modifiers: ['ctrl', 'shift'], key: 'backspace' }
const SHORTCUT_TOGGLE_ALL: KeyboardShortcut = { modifiers: ['ctrl'], key: 'a' }

export function PdfCommand() {
  useLocale()
  const { push } = useNavigation()
  const tools = getAvailableTools()
  const transport = createPdfImportTransport()

  const [searchText, setSearchText] = useState('')
  const [activeToolId, setActiveToolId] = useState<PdfOperationId>('pdf-inspect')
  const [files, setFiles] = useState<RealPdfDocItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [capabilities, setCapabilities] = useState<ToolRuntimeCapabilitiesSnapshot | null>(null)

  const [pageRangesText, setPageRangesText] = useState('1-2')
  const [pageOrderText, setPageOrderText] = useState('1,2')
  const [rotateDegrees, setRotateDegrees] = useState<PdfRotateDegrees>(90)
  const [password, setPassword] = useState('')
  const [ownerPassword, setOwnerPassword] = useState('')
  const [watermarkText, setWatermarkText] = useState('CONFIDENTIAL')
  const [watermarkOpacity, setWatermarkOpacity] = useState('0.3')
  const [renderFormat, setRenderFormat] = useState<PdfRenderFormat>('png')
  const [renderDpi, setRenderDpi] = useState('150')

  const [isImporting, setIsImporting] = useState(false)
  const [isRunning, setIsRunning] = useState(false)
  const [runningIds, setRunningIds] = useState<string[]>([])
  const [lastResult, setLastResult] = useState<PdfRunResult | null>(null)

  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  const importSeqRef = useRef(0)
  const importAbortRef = useRef<AbortController | null>(null)
  const filesRef = useRef<RealPdfDocItem[]>([])
  filesRef.current = files
  const activeToolIdRef = useRef<PdfOperationId>(activeToolId)
  activeToolIdRef.current = activeToolId

  async function refreshCapabilities() {
    const res = await queryRuntimeCapabilities()
    if (mountedRef.current && res.ok && res.data) {
      setCapabilities(res.data)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    let dispose: unknown = null
    let eventsApi:
      | {
          on?: (ev: string, cb: (payload: unknown) => void) => unknown
          off?: (ev: string, cb: (payload: unknown) => void) => void
        }
      | undefined
    const handleLegacyDrop = (raw: unknown) => {
      const input = normalizeFileInput(raw)
      if (input.paths.length > 0) handleFileInput(input)
    }

    if (!isDeclarativeFileInputSupported()) {
      const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null
      eventsApi = (w?.ztools as { events?: typeof eventsApi } | undefined)?.events
      if (eventsApi && typeof eventsApi.on === 'function') {
        dispose = eventsApi.on('plugin_files_dropped', handleLegacyDrop)
      }
    }

    return () => {
      mountedRef.current = false
      importSeqRef.current += 1
      importAbortRef.current?.abort()
      if (typeof dispose === 'function') {
        ;(dispose as () => void)()
      } else if (eventsApi && typeof eventsApi.off === 'function') {
        eventsApi.off('plugin_files_dropped', handleLegacyDrop)
      }
    }
  }, [])

  function applyImportResult(result: FileImportResult) {
    const incoming = result.files.map(toPdfDocItem)
    const { merged, added, duplicates } = mergeByPath(filesRef.current, incoming, (f) => f.path)
    if (added.length > 0) {
      filesRef.current = merged
      setFiles(merged)
      setCheckedIds((prev) => Array.from(new Set([...prev, ...added.map((f) => f.id)])))
    }

    const currentToolId = activeToolIdRef.current
    const currentTool = tools.find((item) => item.id === currentToolId) ?? tools[0]!
    const batchForSwitch = added.length > 0 ? added : incoming
    const imageCount = batchForSwitch.filter((f) => f.docType === 'image').length
    const pdfCount = batchForSwitch.filter((f) => f.docType === 'pdf').length

    let switchedTo: PdfOperationId | null = null
    if (currentTool.inputKind === 'pdf' && imageCount > 0 && pdfCount === 0) {
      switchedTo = 'images-to-pdf'
    } else if (currentToolId === 'images-to-pdf' && pdfCount > 0 && imageCount === 0) {
      switchedTo = 'pdf-inspect'
    }

    if (switchedTo) {
      activeToolIdRef.current = switchedTo
      setActiveToolId(switchedTo)
    }

    const summary = summarizeImport(result, { added: added.length, duplicates }, PDF_IMPORT_SUPPORTED_TEXT)
    if (added.length > 0 && switchedTo) {
      showToast({
        style: Toast.Style.Success,
        title:
          switchedTo === 'images-to-pdf'
            ? t('toastAutoSwitchImagesToPdf', { count: imageCount })
            : t('toastAutoSwitchPdfInspect', { count: pdfCount }),
        ...(summary?.message ? { message: summary.message } : {})
      })
      return
    }

    if (summary) {
      const switchNote =
        switchedTo === 'images-to-pdf'
          ? t('toastSwitchedImagesToPdfNote')
          : switchedTo === 'pdf-inspect'
            ? t('toastSwitchedPdfInspectNote')
            : ''
      const message = [summary.message, switchNote].filter(Boolean).join(' · ') || undefined
      showToast({
        style: summary.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: summary.title,
        ...(message ? { message } : {})
      })
    }
  }

  async function runImport(task: ImportTask) {
    importAbortRef.current?.abort()
    const controller = new AbortController()
    importAbortRef.current = controller
    const seq = ++importSeqRef.current
    setIsImporting(true)
    try {
      const result = await task(controller.signal, () => undefined)
      if (!mountedRef.current || seq !== importSeqRef.current || controller.signal.aborted) return
      applyImportResult(result)
    } catch (err) {
      if (!mountedRef.current || seq !== importSeqRef.current) return
      showToast({ style: Toast.Style.Failure, title: t('toastImportFailed'), message: friendlyFileError(err) })
    } finally {
      if (mountedRef.current && seq === importSeqRef.current) {
        importAbortRef.current = null
        setIsImporting(false)
      }
    }
  }

  function handlePickFiles() {
    void runImport(() => pickFiles(transport, PDF_IMPORT_RULES, { title: t('pickFilesTitle'), filterName: t('pickFilesFilter') }))
  }

  function handlePickFolder() {
    void runImport(async (signal, onProgress) => {
      const picked = await pickFolder(transport, { title: t('pickFolderTitle') })
      if (picked.canceled || signal.aborted) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      if (picked.error || !picked.folderPath) {
        return {
          files: [],
          ignored: 0,
          truncated: false,
          failedDirs: [],
          canceled: false,
          error: resolveErrorMessage(picked, t('errNoFolderPicked'))
        }
      }
      if (isVolumeRoot(picked.folderPath)) {
        const confirmed = await confirmAlert({
          title: t('confirmVolumeTitle', { path: picked.folderPath }),
          message: t('confirmVolumeMessage'),
          primaryAction: { title: t('confirmVolumePrimary'), style: 'default' }
        })
        if (!confirmed || signal.aborted) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      }
      return collectFolderFiles(transport, picked.folderPath, PDF_IMPORT_RULES, { signal, onProgress })
    })
  }

  function handleFileInput(input: NormalizedFileInput) {
    void runImport((signal, onProgress) =>
      expandInputPaths(transport, input.paths, PDF_IMPORT_RULES, {
        knownDirectories: input.directories,
        signal,
        onProgress
      })
    )
  }

  function handleRemove(file: RealPdfDocItem) {
    if (busyRef.current) {
      showToast({ style: Toast.Style.Failure, title: t('toastRunningRemove') })
      return
    }
    const next = filesRef.current.filter((f) => f.id !== file.id)
    filesRef.current = next
    setFiles(next)
    setCheckedIds((prev) => prev.filter((id) => id !== file.id))
  }

  function handleClear() {
    if (busyRef.current) {
      showToast({ style: Toast.Style.Failure, title: t('toastBusyClear') })
      return
    }
    importSeqRef.current += 1
    importAbortRef.current?.abort()
    filesRef.current = []
    setFiles([])
    setCheckedIds([])
    setLastResult(null)
  }

  async function handleEnsureEngine() {
    if (busyRef.current) return
    busyRef.current = true
    setIsRunning(true)
    try {
      const res = await ensurePdfEngine()
      if (!mountedRef.current) return
      if (!res.ok) {
        showToast({ style: Toast.Style.Failure, title: t('toastEnsureFail'), message: res.error })
      } else {
        showToast({ style: Toast.Style.Success, title: t('toastEnsureOk') })
      }
      await refreshCapabilities()
    } finally {
      busyRef.current = false
      if (mountedRef.current) setIsRunning(false)
    }
  }

  async function handleCancel() {
    const res = await cancelActivePdfTask()
    if (!res.ok) {
      showToast({ style: Toast.Style.Failure, title: t('toastCancelFail'), message: res.error })
    } else {
      showToast({ style: Toast.Style.Success, title: t('toastCancelOk'), message: res.taskId })
    }
  }

  const activeTool = tools.find((item) => item.id === activeToolId) ?? tools[0]!
  const queueFiles = files.filter((f) => f.docType === activeTool.inputKind)
  const selectedFiles = queueFiles.filter((f) => checkedIds.includes(f.id))
  const selectedBytes = selectedFiles.reduce((s, f) => s + (f.sizeBytes ?? 0), 0)
  const q = searchText.trim().toLowerCase()
  const visibleFiles = queueFiles.filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
  const allVisibleChecked = visibleFiles.length > 0 && visibleFiles.every((f) => checkedIds.includes(f.id))

  const transformCap = findCapability(capabilities, 'document.pdf.transform')
  const qpdfAvailable = hasQpdfExtension(capabilities)
  const needsProvision = transformCap?.status === 'needs_provisioning'
  const isUnsupported = transformCap?.status === 'unsupported'

  async function handleRun(targets: RealPdfDocItem[]) {
    if (busyRef.current) {
      showToast({ style: Toast.Style.Failure, title: t('toastBatchBusy') })
      return
    }
    busyRef.current = true
    setIsRunning(true)
    setRunningIds(targets.map((f) => f.id))
    try {
      const opacityNum = Number(watermarkOpacity)
      const dpiNum = Number(renderDpi)
      const result = await runPdfTool(activeTool.id, targets, {
        pageRangesText,
        pageOrderText,
        rotateDegrees,
        password,
        ownerPassword,
        watermarkText,
        watermarkOpacity: Number.isFinite(opacityNum) ? opacityNum : 0.3,
        renderFormat,
        renderDpi: Number.isFinite(dpiNum) ? dpiNum : 150,
        capabilities
      })
      if (!mountedRef.current) return
      setLastResult(result)
      showToast({
        style: result.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: result.ok ? t('toastRunOk', { tag: activeTool.tag }) : t('toastRunFail', { tag: activeTool.tag }),
        message: result.message
      })
      if (activeTool.id === 'pdf-inspect' && result.ok) {
        const targetFile = targets[0]
        const targetPath = targetFile?.path || ''
        const displayName = result.fileName || targetFile?.name || result.title || 'PDF'
        const extractedText = result.extractedText ?? ''
        const hasText = extractedText.trim().length > 0
        const markdown = hasText
          ? `# ${displayName}\n\n${fencedTextBlock(extractedText)}`
          : `# ${displayName}\n\n> ${t('inspectEmptyTextNotice', { pages: result.pageCount ?? 0 })}`

        const metadata = Detail.Metadata(
          {},
          Detail.Metadata.Label({ title: t('detailMetaFile'), text: displayName, icon: Icon.Document }),
          ...(result.title ? [Detail.Metadata.Label({ title: t('detailMetaTitle'), text: result.title })] : []),
          ...(result.author ? [Detail.Metadata.Label({ title: t('detailMetaAuthor'), text: result.author })] : []),
          Detail.Metadata.Label({ title: t('detailMetaPages'), text: String(result.pageCount ?? 0) }),
          Detail.Metadata.Label({
            title: t('detailMetaSize'),
            text: typeof result.outputBytes === 'number' ? formatBytes(result.outputBytes) : t('sizeUnknown')
          }),
          Detail.Metadata.Label({ title: t('detailMetaChars'), text: String(extractedText.length) }),
          Detail.Metadata.TagList(
            { title: t('detailMetaEncrypted') },
            Detail.Metadata.TagList.Item({
              text: result.encrypted ? t('encryptedYes') : t('encryptedNo'),
              icon: result.encrypted ? Icon.Lock : Icon.CheckCircle
            })
          )
        )

        const detailActions = ActionPanel(
          { title: displayName },
          ...(hasText
            ? [
                Action.CopyToClipboard({
                  title: t('actionCopyExtractedText'),
                  content: extractedText,
                  icon: Icon.CopyClipboard
                })
              ]
            : []),
          ...(targetPath
            ? [
                Action({ title: t('actionOpenFile'), icon: Icon.Eye, onAction: () => handleOpen(targetPath, 'open') }),
                Action({ title: t('actionRevealFile'), icon: Icon.Folder, onAction: () => handleOpen(targetPath, 'reveal') })
              ]
            : [])
        )

        push(
          Detail({
            navigationTitle: t('inspectDetailTitle', { name: displayName }),
            markdown,
            metadata,
            actions: detailActions
          })
        )
      }
    } finally {
      busyRef.current = false
      if (mountedRef.current) {
        setIsRunning(false)
        setRunningIds([])
      }
    }
  }

  async function handleOpen(path: string, mode: 'open' | 'reveal') {
    const ok = mode === 'open' ? await openPdfDocument(path) : await openPdfFileLocation(path)
    if (!mountedRef.current) return
    if (!ok) {
      showToast({
        style: Toast.Style.Failure,
        title: mode === 'open' ? t('toastOpenFailed') : t('toastRevealFailed'),
        message: path
      })
    }
  }

  async function handleCopyExtractedText() {
    const text = lastResult?.extractedText || ''
    if (!text) {
      showToast({ style: Toast.Style.Failure, title: t('toastNoTextExtracted') })
      return
    }
    await Clipboard.copy(text)
    showToast({ style: Toast.Style.Success, title: t('toastCopiedText') })
  }

  function toggleAllVisible() {
    const visibleIds = visibleFiles.map((f) => f.id)
    setCheckedIds((prev) =>
      allVisibleChecked ? prev.filter((id) => !visibleIds.includes(id)) : Array.from(new Set([...prev, ...visibleIds]))
    )
  }

  const fileInputProps = createImportInputProps(handleFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  const isInspectTool = activeTool.id === 'pdf-inspect'
  const getRunActionTitle = (count: number) =>
    isInspectTool ? (isRunning ? t('btnExtracting') : t('btnExtractText', { count })) : t('actionRunTool', { tag: activeTool.tag })
  const primaryRunLabel = isInspectTool
    ? isRunning
      ? t('btnExtracting')
      : t('btnExtractText', { count: selectedFiles.length })
    : isRunning
      ? t('btnExporting')
      : t('btnRunExport', { count: selectedFiles.length })

  const queueItems = visibleFiles.map((f) => {
    const isChecked = checkedIds.includes(f.id)
    const isProcessing = isRunning && runningIds.includes(f.id)
    const targets = selectedFiles.length > 0 ? selectedFiles : [f]
    return List.Item({
      id: f.id,
      title: f.name,
      subtitle: f.parentDir,
      icon: { source: f.docType === 'image' ? Icon.Image : Icon.Document },
      checkable: true,
      checked: isChecked,
      onCheckChange: () => {
        setCheckedIds((prev) => (prev.includes(f.id) ? prev.filter((id) => id !== f.id) : [...prev, f.id]))
      },
      accessories: [
        ...(isProcessing ? [{ tag: { value: isInspectTool ? t('tagExtracting') : t('tagExporting') } }] : []),
        { tag: f.extension.replace('.', '').toUpperCase() },
        { text: sizeText(f.sizeBytes) }
      ],
      actions: ActionPanel({
        title: f.name,
        children: [
          Action({ title: getRunActionTitle(targets.length), icon: Icon.Play, onAction: () => handleRun(targets) }),
          ...(lastResult?.extractedText
            ? [Action({ title: t('actionCopyExtractedText'), icon: Icon.CopyClipboard, onAction: handleCopyExtractedText })]
            : []),
          ...(lastResult?.outputPath
            ? [Action({ title: t('actionRevealLastOutput'), icon: Icon.Folder, onAction: () => handleOpen(lastResult.outputPath!, 'reveal') })]
            : []),
          Action({ title: t('actionOpenFile'), icon: Icon.Eye, onAction: () => handleOpen(f.path, 'open') }),
          Action({ title: t('actionRevealFile'), icon: Icon.Folder, onAction: () => handleOpen(f.path, 'reveal') }),
          Action({ title: t('actionPickFiles'), icon: Icon.Plus, shortcut: SHORTCUT_PICK_FILES, onAction: handlePickFiles }),
          Action({ title: t('actionPickFolder'), icon: Icon.Folder, shortcut: SHORTCUT_PICK_FOLDER, onAction: handlePickFolder }),
          Action({ title: t('actionToggleAll'), icon: Icon.CheckCircle, shortcut: SHORTCUT_TOGGLE_ALL, onAction: toggleAllVisible }),
          Action({ title: t('actionRemoveItem'), icon: Icon.Trash, shortcut: SHORTCUT_REMOVE, onAction: () => handleRemove(f) }),
          Action({ title: t('actionClearList'), icon: Icon.Trash, shortcut: SHORTCUT_CLEAR, onAction: handleClear })
        ]
      })
    })
  })

  type PdfWorkbenchField = NonNullable<NonNullable<NonNullable<Parameters<typeof List>[0]>['workbenchPanel']>['fields']>[number]
  const dynamicFields: PdfWorkbenchField[] = [
    {
      id: 'pdf-tool-select',
      label: t('wbToolLabel'),
      type: 'select',
      value: activeTool.id,
      onChange: (val: string) => {
        if (tools.some((item) => item.id === val)) setActiveToolId(val as PdfOperationId)
      },
      options: tools.map((item) => ({ label: item.title, value: item.id }))
    }
  ]

  if (activeTool.id === 'pdf-split') {
    dynamicFields.push({
      id: 'pdf-page-ranges',
      label: t('wbPageRangesLabel'),
      type: 'text',
      value: pageRangesText,
      onChange: setPageRangesText
    })
  } else if (activeTool.id === 'pdf-reorder') {
    dynamicFields.push({
      id: 'pdf-page-order',
      label: t('wbPageOrderLabel'),
      type: 'text',
      value: pageOrderText,
      onChange: setPageOrderText
    })
  } else if (activeTool.id === 'pdf-rotate') {
    dynamicFields.push({
      id: 'pdf-rotate-deg',
      label: t('wbRotateLabel'),
      type: 'select',
      value: String(rotateDegrees),
      onChange: (val: string) => {
        const n = Number(val)
        if (n === 90 || n === 180 || n === 270) setRotateDegrees(n)
      },
      options: [
        { label: t('rotate90'), value: '90' },
        { label: t('rotate180'), value: '180' },
        { label: t('rotate270'), value: '270' }
      ]
    })
  } else if (activeTool.id === 'pdf-encrypt' || activeTool.id === 'pdf-decrypt' || activeTool.id === 'pdf-inspect') {
    dynamicFields.push({
      id: 'pdf-password',
      label: t('wbPasswordLabel'),
      type: 'text',
      value: password,
      onChange: setPassword
    })
    if (activeTool.id === 'pdf-encrypt') {
      dynamicFields.push({
        id: 'pdf-owner-password',
        label: t('wbOwnerPasswordLabel'),
        type: 'text',
        value: ownerPassword,
        onChange: setOwnerPassword
      })
    }
  } else if (activeTool.id === 'pdf-watermark') {
    dynamicFields.push(
      {
        id: 'pdf-watermark-text',
        label: t('wbWatermarkLabel'),
        type: 'text',
        value: watermarkText,
        onChange: setWatermarkText
      },
      {
        id: 'pdf-watermark-opacity',
        label: t('wbWatermarkOpacityLabel'),
        type: 'text',
        value: watermarkOpacity,
        onChange: setWatermarkOpacity
      }
    )
  } else if (activeTool.id === 'pdf-render') {
    dynamicFields.push(
      {
        id: 'pdf-render-format',
        label: t('wbRenderFormatLabel'),
        type: 'select',
        value: renderFormat,
        onChange: (val: string) => {
          if (val === 'png' || val === 'jpeg') setRenderFormat(val)
        },
        options: [
          { label: 'PNG', value: 'png' },
          { label: 'JPEG', value: 'jpeg' }
        ]
      },
      {
        id: 'pdf-render-dpi',
        label: t('wbRenderDpiLabel'),
        type: 'select',
        value: renderDpi,
        onChange: setRenderDpi,
        options: [
          { label: '150 DPI', value: '150' },
          { label: '200 DPI', value: '200' },
          { label: '300 DPI', value: '300' }
        ]
      }
    )
  }

  const cardMetrics: Array<{ label: string; value: string }> = [
    { label: t('metricEngineQpdf'), value: qpdfAvailable ? t('metricQpdfAvailable') : t('metricQpdfMissing') },
    { label: t('metricSelectedCount'), value: String(selectedFiles.length) }
  ]
  if (lastResult?.ok && typeof lastResult.pageCount === 'number') {
    cardMetrics.push({ label: t('metricLastPages'), value: String(lastResult.pageCount) })
  }
  if (lastResult?.ok && typeof lastResult.outputBytes === 'number') {
    cardMetrics.push({ label: t('metricLastSize'), value: formatBytes(lastResult.outputBytes) })
  }

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isImporting || isRunning,
    ...fileInputProps,
    filterBar: FilterBar({
      summaryText: t('filterSummary', {
        tool: activeTool.title,
        selected: selectedFiles.length,
        total: queueFiles.length
      }),
      actions: needsProvision
        ? [
            {
              id: 'pick-files',
              label: t('actionPickFiles'),
              title: t('actionPickFiles'),
              style: 'secondary',
              onAction: handlePickFiles
            },
            {
              id: 'pdf-ensure-engine',
              label: t('actionEnsureEngine'),
              title: t('actionEnsureEngine'),
              style: 'primary',
              disabled: isRunning,
              onAction: () => {
                void handleEnsureEngine()
              }
            }
          ]
        : selectedFiles.length > 0
          ? [
              {
                id: 'pick-files',
                label: t('actionPickFiles'),
                title: t('actionPickFiles'),
                style: 'secondary',
                onAction: handlePickFiles
              },
              {
                id: 'run-export',
                label: primaryRunLabel,
                title: primaryRunLabel,
                style: 'primary',
                disabled: isRunning,
                onAction: () => {
                  void handleRun(selectedFiles)
                }
              }
            ]
          : [
              {
                id: 'pick-files',
                label: t('actionPickFiles'),
                title: t('actionPickFiles'),
                style: 'secondary',
                onAction: handlePickFiles
              },
              {
                id: 'pick-folder',
                label: t('actionPickFolder'),
                title: t('actionPickFolder'),
                style: 'secondary',
                onAction: handlePickFolder
              }
            ]
    }),
    workbenchPanel: {
      title: t('wbTitle'),
      subtitle: t('wbSubtitle'),
      fields: dynamicFields,
      previewCard: {
        title: t('wbCardTitle'),
        badge: isRunning
          ? t('badgeRunning')
          : isUnsupported
            ? t('badgeUnsupported')
            : needsProvision
              ? t('badgeProvision')
              : t('badgeReady'),
        subtitle: needsProvision ? t('cardNoteProvision') : t('cardNoteReady'),
        metrics: cardMetrics
      }
    },
    subList: {
      title: t('subListTitle', { count: visibleFiles.length }),
      subtitle: t('subListSubtitle', { selected: selectedFiles.length, size: formatBytes(selectedBytes) }),
      emptyText: q && queueFiles.length > 0 ? t('emptyNoMatch') : t('emptyQueue'),
      checkable: visibleFiles.length > 0,
      checked: allVisibleChecked ? true : selectedFiles.length > 0 ? 'indeterminate' : false,
      onCheckChange: toggleAllVisible,
      items: queueItems
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children:
        selectedFiles.length > 0
          ? [
              Action({ title: getRunActionTitle(selectedFiles.length), icon: Icon.Play, onAction: () => handleRun(selectedFiles) }),
              Action({ title: t('actionEnsureEngine'), icon: Icon.Download, onAction: handleEnsureEngine }),
              Action({ title: t('actionCancelTask'), icon: Icon.XMarkCircle, onAction: handleCancel }),
              Action({ title: t('actionPickFiles'), icon: Icon.Plus, shortcut: SHORTCUT_PICK_FILES, onAction: handlePickFiles }),
              Action({ title: t('actionPickFolder'), icon: Icon.Folder, shortcut: SHORTCUT_PICK_FOLDER, onAction: handlePickFolder }),
              Action({ title: t('actionClearList'), icon: Icon.Trash, shortcut: SHORTCUT_CLEAR, onAction: handleClear })
            ]
          : [
              Action({ title: t('actionPickFiles'), icon: Icon.Plus, shortcut: SHORTCUT_PICK_FILES, onAction: handlePickFiles }),
              Action({ title: t('actionPickFolder'), icon: Icon.Folder, shortcut: SHORTCUT_PICK_FOLDER, onAction: handlePickFolder }),
              Action({ title: t('actionEnsureEngine'), icon: Icon.Download, onAction: handleEnsureEngine })
            ]
    }),
    children: [
      List.Section({
        title: t('sectionTitle', { count: visibleFiles.length }),
        children: queueItems
      })
    ]
  })
}

export default PdfCommand
