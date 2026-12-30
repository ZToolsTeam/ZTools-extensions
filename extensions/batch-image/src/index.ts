/**
 * 图片压缩与工具（布局三：左侧单图深度检查 / 批量参数工作台 + 右侧图片队列）
 *
 * - 合并吸收 image-tool：选中/导入单张图片自动进入深度检查模式（展示尺寸、色彩空间、格式、体积与 EXIF/GPS 标签），
 *   提供一键抹除隐私 EXIF、单图格式转换、转 Base64 复制、生成 ICO/Favicon
 * - 多图模式：无缝切换批量压缩、缩放、改格式、旋转翻转与真实嵌图合并 PDF（images-to-pdf）
 */
import {
  List,
  Detail,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useState,
  useEffect,
  useRef,
  useNavigation,
  showToast,
  Toast,
  confirmAlert,
  FilterBar,
  useLocale
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  IMAGE_IMPORT_RULES,
  IMAGE_IMPORT_SUPPORTED_TEXT,
  cancelActiveImageTask,
  convertImageToBase64,
  createImageImportTransport,
  ensureImageEngines,
  findCapability,
  formatBytes,
  generateImageIco,
  getFormatOptions,
  getImageWorkshopPresets,
  getQualityOptions,
  getResizeOptions,
  inspectImageMetadata,
  isImageDirAuthorized,
  mergeImagesToPdf,
  openImageFileLocation,
  pickImageOutputDir,
  processImageBatch,
  queryRuntimeCapabilities,
  stripImageExif,
  toImageItem,
  trashImageFileItem,
  type ImageFlipOption,
  type ImageInspectMetadata,
  type ImageProcessOutcome,
  type ImageProcessSettings,
  type ImageRotateOption,
  type QualityTier,
  type RealImageFileItem,
  type ResizePreset,
  type TargetFormatOption,
  type ToolRuntimeCapabilitiesSnapshot
} from './logic.js'
import {
  FileImportResult,
  NormalizedFileInput,
  collectFolderFiles,
  createImportInputProps,
  expandInputPaths,
  friendlyFileError,
  isVolumeRoot,
  mergeByPath,
  pickFiles,
  pickFolder,
  summarizeImport
} from './file-import.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function formatExifDetailMarkdown(metadata: ImageInspectMetadata): string {
  const exifEntries = Object.entries(metadata.exif)
  const alphaText = metadata.hasAlpha === null ? t('unknownValue') : metadata.hasAlpha ? t('yesLabel') : t('noLabel')
  const colorText = metadata.colorSpace || t('unknownValue')
  const lines: string[] = [
    `# ${metadata.displayName}`,
    '',
    `## ${t('detailBasicSection')}`,
    '',
    `| ${t('detailTableTag')} | ${t('detailTableValue')} |`,
    '| --- | --- |',
    `| ${t('metricResolution')} | ${metadata.width} × ${metadata.height} |`,
    `| ${t('metricFormatColor')} | ${escapeMarkdownCell(`${metadata.format} / ${colorText}`)} |`,
    `| ${t('detailAlphaLabel')} | ${escapeMarkdownCell(alphaText)} |`,
    `| ${t('metricSize')} | ${escapeMarkdownCell(formatBytes(metadata.sizeBytes))} |`,
    `| ${t('detailPathLabel')} | \`${escapeMarkdownCell(metadata.filePath)}\` |`,
    '',
    `## ${t('detailExifSection', { count: exifEntries.length })}`,
    ''
  ]
  if (exifEntries.length === 0) {
    lines.push(t('detailNoExifTags'))
  } else {
    lines.push(`| ${t('detailTableTag')} | ${t('detailTableValue')} |`)
    lines.push('| --- | --- |')
    for (const [key, val] of exifEntries) {
      lines.push(`| ${escapeMarkdownCell(key)} | ${escapeMarkdownCell(String(val))} |`)
    }
  }
  return lines.join('\n')
}

function ImageMetadataDetail({
  metadata,
  onStripExif
}: {
  metadata: ImageInspectMetadata
  onStripExif: () => Promise<void> | void
}) {
  useLocale()
  const { pop } = useNavigation()
  const exifEntries = Object.entries(metadata.exif)
  const markdown = formatExifDetailMarkdown(metadata)

  return Detail({
    navigationTitle: t('detailNavTitle', { name: metadata.displayName }),
    markdown,
    metadata: Detail.Metadata({}, [
      Detail.Metadata.Label({ title: t('metricResolution'), text: `${metadata.width} × ${metadata.height}` }),
      Detail.Metadata.Label({
        title: t('metricFormatColor'),
        text: `${metadata.format}${metadata.colorSpace ? ` / ${metadata.colorSpace}` : ''}`
      }),
      Detail.Metadata.Label({
        title: t('detailAlphaLabel'),
        text: metadata.hasAlpha === null ? t('unknownValue') : metadata.hasAlpha ? t('yesLabel') : t('noLabel')
      }),
      Detail.Metadata.Label({ title: t('metricSize'), text: formatBytes(metadata.sizeBytes) }),
      Detail.Metadata.Label({ title: t('metricExifTags'), text: String(exifEntries.length) })
    ]),
    actions: ActionPanel(
      { title: metadata.displayName },
      [
        Action({
          title: t('actionStripExif'),
          icon: Icon.Shield,
          onAction: () => onStripExif()
        }),
        Action.CopyToClipboard({
          title: t('detailCopyAll'),
          icon: Icon.CopyClipboard,
          content: markdown
        }),
        Action({
          title: t('detailBack'),
          icon: Icon.ArrowLeft,
          onAction: () => pop()
        })
      ]
    )
  })
}

export function BatchImageCommand({ initialPresetId }: { initialPresetId?: string } = {}) {
  useLocale()
  const { push } = useNavigation()
  const presets = getImageWorkshopPresets()
  const initialPreset = presets.find((p) => p.id === initialPresetId) ?? presets[0]!
  const transport = createImageImportTransport()

  const [searchText, setSearchText] = useState('')
  const [capabilities, setCapabilities] = useState<ToolRuntimeCapabilitiesSnapshot | null>(null)
  const [activePresetId, setActivePresetId] = useState(initialPreset.id)
  const [outputFormat, setOutputFormat] = useState<TargetFormatOption>(initialPreset.defaultFormat)
  const [qualityTier, setQualityTier] = useState<QualityTier>(initialPreset.defaultQuality)
  const [resizePreset, setResizePreset] = useState<ResizePreset>(initialPreset.defaultResize)
  const [stripExif, setStripExif] = useState<boolean>(initialPreset.stripExif)
  const [rotate, setRotate] = useState<ImageRotateOption>(0)
  const [flip, setFlip] = useState<ImageFlipOption>('none')

  const [files, setFiles] = useState<RealImageFileItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [inspectedMeta, setInspectedMeta] = useState<ImageInspectMetadata | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [isRunning, setIsRunning] = useState(false)
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [outputDir, setOutputDir] = useState('')

  const mountedRef = useRef(true)
  const authorizedDirsRef = useRef<string[]>([])
  const filesRef = useRef<RealImageFileItem[]>(files)
  filesRef.current = files

  async function refreshCapabilities() {
    const res = await queryRuntimeCapabilities()
    if (mountedRef.current && res.ok && res.data) {
      setCapabilities(res.data)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  async function inspectSingleFile(file: RealImageFileItem, announce = false): Promise<ImageInspectMetadata | null> {
    const res = await inspectImageMetadata(file.path)
    if (!mountedRef.current) return null
    if (!res.ok || !res.metadata) {
      if (announce) showToast({ style: Toast.Style.Failure, title: t('toastInspectFail'), message: res.error })
      return null
    }
    setInspectedMeta(res.metadata)
    setFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, metadata: res.metadata, sizeBytes: res.metadata!.sizeBytes } : f)))
    if (announce) {
      showToast({
        style: Toast.Style.Success,
        title: t('toastInspectOk'),
        message: `${res.metadata.width}x${res.metadata.height} · ${res.metadata.format}`
      })
    }
    return res.metadata
  }

  async function handleInspectDetail(file: RealImageFileItem) {
    const meta = await inspectSingleFile(file, true)
    if (!meta || !mountedRef.current) return
    push(() =>
      ImageMetadataDetail({
        metadata: meta,
        onStripExif: () => handleStripExif(file)
      })
    )
  }

  function applyImportResult(result: FileImportResult) {
    const incoming = result.files.map(toImageItem)
    const { merged, added, duplicates } = mergeByPath(filesRef.current, incoming, (f) => f.path)
    if (added.length > 0) {
      filesRef.current = merged
      setFiles(merged)
      setCheckedIds((prev) => Array.from(new Set([...prev, ...added.map((f) => f.id)])))
      // 导入后若仅有一张图，自动触发单图深度检查
      if (merged.length === 1) {
        void inspectSingleFile(merged[0]!, false)
      }
    }
    const summary = summarizeImport(result, { added: added.length, duplicates }, IMAGE_IMPORT_SUPPORTED_TEXT)
    if (summary) {
      showToast({
        style: summary.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: summary.title,
        message: summary.message
      })
    }
  }

  async function runImport(task: () => Promise<FileImportResult>) {
    setIsBusy(true)
    try {
      const result = await task()
      if (!mountedRef.current) return
      applyImportResult(result)
    } catch (err) {
      if (!mountedRef.current) return
      showToast({ style: Toast.Style.Failure, title: t('toastImportFailed'), message: friendlyFileError(err) })
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  function handlePickFiles() {
    void runImport(() => pickFiles(transport, IMAGE_IMPORT_RULES, { title: t('pickFilesTitle'), filterName: t('pickFilesFilter') }))
  }

  function handlePickFolder() {
    void runImport(async () => {
      const picked = await pickFolder(transport, { title: t('pickFolderTitle') })
      if (picked.canceled) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      if (picked.error || !picked.folderPath) {
        return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: false, error: resolveErrorMessage(picked, t('errNoFolderPicked')) }
      }
      if (isVolumeRoot(picked.folderPath)) {
        const ok = await confirmAlert({
          title: t('confirmRootTitle', { path: picked.folderPath }),
          message: t('confirmRootMsg'),
          primaryAction: { title: t('confirmRootAction'), style: 'default' }
        })
        if (!ok) return { files: [], ignored: 0, truncated: false, failedDirs: [], canceled: true }
      }
      // 经 window_show_select_folder_dialog 选中的目录已具备递归读写授权，记录供后续输出复用
      if (!authorizedDirsRef.current.includes(picked.folderPath)) {
        authorizedDirsRef.current = [...authorizedDirsRef.current, picked.folderPath]
      }
      return collectFolderFiles(transport, picked.folderPath, IMAGE_IMPORT_RULES)
    })
  }

  function handleFileInput(input: NormalizedFileInput) {
    void runImport(() => expandInputPaths(transport, input.paths, IMAGE_IMPORT_RULES, { knownDirectories: input.directories }))
  }

  function handleClearList() {
    if (isRunning) return
    filesRef.current = []
    setFiles([])
    setCheckedIds([])
    setInspectedMeta(null)
  }

  function handleSelectPreset(presetId: string) {
    setActivePresetId(presetId)
    const found = presets.find((p) => p.id === presetId)
    if (found) {
      setOutputFormat(found.defaultFormat)
      setQualityTier(found.defaultQuality)
      setResizePreset(found.defaultResize)
      setStripExif(found.stripExif)
    }
  }

  const activePreset = presets.find((p) => p.id === activePresetId) ?? presets[0]!
  const isPdfPreset = activePreset.outputMode === 'pdf'
  const selectedFiles = files.filter((f) => checkedIds.includes(f.id))
  const isSingleMode = files.length === 1 || selectedFiles.length === 1
  const singleTarget = selectedFiles.length === 1 ? selectedFiles[0]! : files.length === 1 ? files[0]! : null

  const processCap = findCapability(capabilities, 'image.process')
  const needsProvision = processCap?.status === 'needs_provisioning'

  async function handleSelectOutputDir(defaultPath?: string) {
    const picked = await pickImageOutputDir(defaultPath || outputDir || filesRef.current[0]?.parentDir)
    if (!mountedRef.current) return
    if (picked.canceled || picked.methodUnavailable) return
    if (picked.error || !picked.directoryPath) {
      showToast({
        style: Toast.Style.Failure,
        title: t('selectOutputDirFailedTitle'),
        message: resolveErrorMessage(picked, t('errNoFolderPicked'))
      })
      return
    }
    setOutputDir(picked.directoryPath)
    if (!authorizedDirsRef.current.includes(picked.directoryPath)) {
      authorizedDirsRef.current = [...authorizedDirsRef.current, picked.directoryPath]
    }
    showToast({ style: Toast.Style.Success, title: t('outputDirSelectedTitle'), message: picked.directoryPath })
  }

  /** 若输出目标目录为未通过目录选择框授权的原文件父目录，先一次性引导用户选定输出目录 */
  async function ensureOutputDirForTargets(
    targets: readonly RealImageFileItem[]
  ): Promise<{ ok: boolean; outputDir: string }> {
    let effectiveOutputDir = outputDir.trim()
    const needsOutputAuth =
      !effectiveOutputDir && targets.some((item) => !isImageDirAuthorized(item.parentDir, authorizedDirsRef.current))
    if (!needsOutputAuth) {
      return { ok: true, outputDir: effectiveOutputDir }
    }
    const picked = await pickImageOutputDir(targets[0]?.parentDir)
    if (!mountedRef.current) return { ok: false, outputDir: '' }
    if (picked.canceled) {
      showToast({ style: Toast.Style.Success, title: t('outputDirCanceledTitle') })
      return { ok: false, outputDir: '' }
    }
    if (picked.directoryPath) {
      effectiveOutputDir = picked.directoryPath
      setOutputDir(picked.directoryPath)
      if (!authorizedDirsRef.current.includes(picked.directoryPath)) {
        authorizedDirsRef.current = [...authorizedDirsRef.current, picked.directoryPath]
      }
      return { ok: true, outputDir: effectiveOutputDir }
    }
    if (picked.methodUnavailable) {
      return { ok: true, outputDir: '' }
    }
    showToast({
      style: Toast.Style.Failure,
      title: t('selectOutputDirFailedTitle'),
      message: resolveErrorMessage(picked, t('errNoFolderPicked'))
    })
    return { ok: false, outputDir: '' }
  }

  async function handleBatchProcess(targets: RealImageFileItem[]) {
    if (targets.length === 0) {
      showToast({ style: Toast.Style.Failure, title: t('errSelectAtLeastOne') })
      return
    }
    const dirChoice = await ensureOutputDirForTargets(targets)
    if (!dirChoice.ok) return
    const settings: ImageProcessSettings = {
      outputFormat,
      qualityTier,
      resizePreset,
      stripExif,
      rotate,
      flip,
      sizeLimitBytes: activePreset.sizeLimitBytes,
      ...(dirChoice.outputDir ? { outputDir: dirChoice.outputDir } : {})
    }
    setIsBusy(true)
    setIsRunning(true)
    try {
      const outcomes = await processImageBatch(targets, settings, {
        authorizedOutputDirs: authorizedDirsRef.current,
        onStart: (id) => {
          if (mountedRef.current) setProcessingId(id)
        },
        onItem: (id, outcome) => {
          if (!mountedRef.current) return
          setProcessingId((curr) => (curr === id ? null : curr))
          setFiles((prev) => prev.map((item) => (item.id === id ? { ...item, result: outcome } : item)))
        }
      })
      if (!mountedRef.current) return
      let done = 0
      let failed = 0
      let overLimit = 0
      for (const o of outcomes.values()) {
        if (o.status === 'done') {
          done += 1
          if (o.overLimitBytes !== null) overLimit += 1
        } else {
          failed += 1
        }
      }
      if (overLimit > 0) {
        showToast({ style: Toast.Style.Failure, title: t('toastBatchOverLimit', { done, overLimit }) })
      } else {
        showToast({
          style: failed === 0 ? Toast.Style.Success : Toast.Style.Failure,
          title: t('toastBatchDone', { done, failed })
        })
      }
    } finally {
      if (mountedRef.current) {
        setProcessingId(null)
        setIsRunning(false)
        setIsBusy(false)
      }
    }
  }

  async function handleStripExif(target: RealImageFileItem) {
    const dirChoice = await ensureOutputDirForTargets([target])
    if (!dirChoice.ok) return
    setIsBusy(true)
    setProcessingId(target.id)
    try {
      const outcome = await stripImageExif(target, undefined, {
        ...(dirChoice.outputDir ? { outputDir: dirChoice.outputDir } : {}),
        authorizedOutputDirs: authorizedDirsRef.current
      })
      if (!mountedRef.current) return
      setFiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, result: outcome } : item)))
      showToast({
        style: outcome.status === 'done' ? Toast.Style.Success : Toast.Style.Failure,
        title: outcome.status === 'done' ? t('toastStripExifOk') : t('toastStripExifFail'),
        message: outcome.status === 'done' ? outcome.outputPath : outcome.error
      })
    } finally {
      if (mountedRef.current) {
        setProcessingId(null)
        setIsBusy(false)
      }
    }
  }

  async function handleCopyBase64(target: RealImageFileItem) {
    const dirChoice = await ensureOutputDirForTargets([target])
    if (!dirChoice.ok) return
    setIsBusy(true)
    try {
      const res = await convertImageToBase64(target, undefined, {
        ...(dirChoice.outputDir ? { outputDir: dirChoice.outputDir } : {}),
        authorizedOutputDirs: authorizedDirsRef.current
      })
      if (!mountedRef.current) return
      if (!res.ok || !res.dataUrl) {
        showToast({ style: Toast.Style.Failure, title: t('toastBase64Fail'), message: res.error })
      } else {
        await Clipboard.copy(res.dataUrl)
        showToast({ style: Toast.Style.Success, title: t('toastBase64Ok') })
      }
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function handleGenerateIco(target: RealImageFileItem) {
    const dirChoice = await ensureOutputDirForTargets([target])
    if (!dirChoice.ok) return
    setIsBusy(true)
    setProcessingId(target.id)
    try {
      const outcome = await generateImageIco(target, undefined, {
        ...(dirChoice.outputDir ? { outputDir: dirChoice.outputDir } : {}),
        authorizedOutputDirs: authorizedDirsRef.current
      })
      if (!mountedRef.current) return
      setFiles((prev) => prev.map((item) => (item.id === target.id ? { ...item, result: outcome } : item)))
      showToast({
        style: outcome.status === 'done' ? Toast.Style.Success : Toast.Style.Failure,
        title: outcome.status === 'done' ? t('toastIcoOk') : t('toastIcoFail'),
        message: outcome.status === 'done' ? outcome.outputPath : outcome.error
      })
    } finally {
      if (mountedRef.current) {
        setProcessingId(null)
        setIsBusy(false)
      }
    }
  }

  async function handleMergePdf(targets: RealImageFileItem[]) {
    if (targets.length === 0) {
      showToast({ style: Toast.Style.Failure, title: t('errSelectAtLeastOne') })
      return
    }
    const dirChoice = await ensureOutputDirForTargets(targets)
    if (!dirChoice.ok) return
    setIsBusy(true)
    try {
      const res = await mergeImagesToPdf(targets, {
        ...(dirChoice.outputDir ? { outputDir: dirChoice.outputDir } : {})
      })
      if (!mountedRef.current) return
      showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastMergePdfOk') : t('toastMergePdfFail'),
        message: res.ok
          ? t('toastMergePdfMsg', { pages: res.pageCount, size: formatBytes(res.outputBytes), path: res.outputPath })
          : res.error
      })
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  function runPrimaryForPreset(targets: RealImageFileItem[]) {
    if (isPdfPreset) {
      return handleMergePdf(targets)
    }
    return handleBatchProcess(targets)
  }

  async function handleEnsureEngine() {
    setIsBusy(true)
    try {
      const res = await ensureImageEngines()
      if (!mountedRef.current) return
      showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t('toastEnsureOk') : t('toastEnsureFail'),
        message: res.error
      })
      await refreshCapabilities()
    } finally {
      if (mountedRef.current) setIsBusy(false)
    }
  }

  async function handleCancel() {
    const res = await cancelActiveImageTask()
    showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? t('toastCancelOk') : t('toastCancelFail'),
      message: res.ok ? res.taskId : res.error
    })
  }

  const q = searchText.trim().toLowerCase()
  const visibleFiles = files.filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
  const allVisibleChecked = visibleFiles.length > 0 && visibleFiles.every((f) => checkedIds.includes(f.id))
  const selectedBytes = selectedFiles.reduce((s, f) => s + (f.sizeBytes ?? 0), 0)

  function toggleAllVisible() {
    const ids = visibleFiles.map((f) => f.id)
    setCheckedIds((prev) => (allVisibleChecked ? prev.filter((id) => !ids.includes(id)) : Array.from(new Set([...prev, ...ids]))))
  }

  const activeMeta = singleTarget?.metadata || (inspectedMeta && singleTarget && inspectedMeta.filePath === singleTarget.path ? inspectedMeta : null)
  const exifKeys = activeMeta ? Object.keys(activeMeta.exif) : []

  const items = visibleFiles.map((file) => {
    const isChecked = checkedIds.includes(file.id)
    const isProcessingItem = processingId === file.id
    const outcome: ImageProcessOutcome | undefined = file.result
    const accessories: Array<{ tag?: string; text?: string }> = []
    if (isProcessingItem) {
      accessories.push({ tag: t('tagProcessing') })
      accessories.push({ text: file.sizeBytes === null ? t('sizeUnknown') : formatBytes(file.sizeBytes) })
    } else if (outcome?.status === 'done') {
      if (outcome.overLimitBytes !== null) accessories.push({ tag: t('tagOverLimit') })
      else accessories.push({ tag: outcome.exifStripped ? t('tagExifStripped') : t('tagDone') })
      accessories.push({ text: formatBytes(outcome.outputBytes) })
    } else if (outcome?.status === 'failed') {
      accessories.push({ tag: t('tagFailed') })
    } else {
      accessories.push({ tag: file.extension.replace('.', '').toUpperCase() })
      accessories.push({ text: file.sizeBytes === null ? t('sizeUnknown') : formatBytes(file.sizeBytes) })
    }

    return List.Item({
      id: file.id,
      title: file.name,
      subtitle: file.metadata ? `${file.metadata.width}x${file.metadata.height} · ${file.metadata.format}` : file.parentDir,
      icon: { source: Icon.Image },
      checkable: true,
      checked: isChecked,
      onCheckChange: () => {
        setCheckedIds((prev) => (prev.includes(file.id) ? prev.filter((id) => id !== file.id) : [...prev, file.id]))
      },
      accessories,
      actions: ActionPanel({
        title: file.name,
        children: [
          Action({
            title: isPdfPreset
              ? t('actionMergePdf', { count: selectedFiles.length > 0 ? selectedFiles.length : 1 })
              : t('actionRunBatch', { count: selectedFiles.length > 0 ? selectedFiles.length : 1 }),
            icon: isPdfPreset ? Icon.Document : Icon.Play,
            onAction: () => runPrimaryForPreset(selectedFiles.length > 0 ? selectedFiles : [file])
          }),
          Action({ title: t('actionInspectImage'), icon: Icon.Info, onAction: () => handleInspectDetail(file) }),
          Action({ title: t('actionStripExif'), icon: Icon.Shield, onAction: () => handleStripExif(file) }),
          Action({ title: t('actionCopyBase64'), icon: Icon.CopyClipboard, onAction: () => handleCopyBase64(file) }),
          Action({ title: t('actionMakeIco'), icon: Icon.Image, onAction: () => handleGenerateIco(file) }),
          ...(isPdfPreset
            ? []
            : [
                Action({
                  title: t('actionMergePdf', { count: selectedFiles.length > 0 ? selectedFiles.length : 1 }),
                  icon: Icon.Document,
                  onAction: () => handleMergePdf(selectedFiles.length > 0 ? selectedFiles : [file])
                })
              ]),
          ...(outcome?.status === 'done'
            ? [
                Action({
                  title: t('actionRevealOutput'),
                  icon: Icon.Folder,
                  onAction: async () => {
                    if (!(await openImageFileLocation(outcome.outputPath))) {
                      showToast({ style: Toast.Style.Failure, title: t('toastRevealFailed') })
                    }
                  }
                })
              ]
            : []),
          Action({
            title: t('actionRevealOriginal'),
            icon: Icon.Folder,
            onAction: async () => {
              if (!(await openImageFileLocation(file.path))) {
                showToast({ style: Toast.Style.Failure, title: t('toastRevealFailed') })
              }
            }
          }),
          Action({
            title: t('actionRemoveItem'),
            icon: Icon.Trash,
            shortcut: { modifiers: ['ctrl'], key: 'backspace' },
            onAction: () => {
              const next = filesRef.current.filter((f) => f.id !== file.id)
              filesRef.current = next
              setFiles(next)
              setCheckedIds((prev) => prev.filter((id) => id !== file.id))
            }
          }),
          Action({
            title: t('actionClearList'),
            icon: Icon.Trash,
            shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
            onAction: handleClearList
          }),
          ...(isRunning
            ? [
                Action({
                  title: t('actionCancelTask'),
                  icon: Icon.XMarkCircle,
                  onAction: handleCancel
                })
              ]
            : []),
          Action({
            title: t('actionTrashItem'),
            icon: Icon.Trash,
            style: Action.Style.Destructive,
            shortcut: { modifiers: ['ctrl', 'shift'], key: 'delete' },
            onAction: async () => {
              await trashImageFileItem(file.path)
            }
          })
        ]
      })
    })
  })

  const previewCard = isSingleMode && activeMeta
    ? {
        title: t('wbCardInspectorTitle'),
        badge: activeMeta.hasExif ? t('badgeExifYes') : t('badgeExifNo'),
        subtitle: activeMeta.hasExif
          ? t('inspectorExifSummary', {
              count: exifKeys.length,
              preview: exifKeys
                .slice(0, 3)
                .map((k) => `${k}: ${String(activeMeta.exif[k])}`)
                .join(', ')
            })
          : t('inspectorNoExifNote'),
        metrics: [
          { label: t('metricResolution'), value: `${activeMeta.width}x${activeMeta.height}` },
          { label: t('metricFormatColor'), value: `${activeMeta.format}${activeMeta.colorSpace ? ` / ${activeMeta.colorSpace}` : ''}` },
          { label: t('metricSize'), value: formatBytes(activeMeta.sizeBytes) },
          { label: t('metricExifTags'), value: String(exifKeys.length) }
        ]
      }
    : {
        title: t('wbCardBatchTitle'),
        badge: isBusy ? t('badgeRunning') : needsProvision ? t('badgeProvision') : t('badgeReady'),
        subtitle: needsProvision ? t('batchNoteProvision') : files.length === 0 ? t('inspectorEmptyNote') : t('batchNoteReady'),
        metrics: [
          { label: t('metricSelected'), value: String(selectedFiles.length) },
          { label: t('metricSize'), value: formatBytes(selectedBytes) }
        ]
      }

  const fileInputProps = createImportInputProps(handleFileInput, {
    dropTitle: t('dropTitle'),
    dropSubtitle: t('dropSubtitle')
  })

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: isBusy,
    ...fileInputProps,
    filterBar: FilterBar({
      summaryText: isRunning
        ? t('summaryProcessing', { count: selectedFiles.length })
        : t('summaryText', {
            mode: isSingleMode ? t('modeSingle') : t('modeBatch'),
            selected: selectedFiles.length,
            total: files.length
          }),
      actions: needsProvision // ui-filterbar-exempt: 批量图片队列非空时需直出选择图片/清空列表/开始处理
        ? [
            {
              id: 'img-primary',
              label: t('actionEnsureEngine'),
              title: t('actionEnsureEngine'),
              style: 'primary',
              onAction: () => {
                void handleEnsureEngine()
              }
            },
            {
              id: 'pick-files',
              label: t('actionPickFiles'),
              title: t('actionPickFiles'),
              style: 'secondary',
              onAction: handlePickFiles
            }
          ]
        : isRunning
          ? [
              {
                id: 'cancel-task',
                label: t('actionCancelTask'),
                title: t('actionCancelTask'),
                style: 'destructive',
                onAction: () => {
                  void handleCancel()
                }
              },
              {
                id: 'run-batch',
                label: t('btnProcessing'),
                title: t('btnProcessing'),
                style: 'primary',
                disabled: true,
                onAction: () => {}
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
                  id: 'clear-list',
                  label: t('actionClearList'),
                  title: t('actionClearList'),
                  style: 'secondary',
                  disabled: isBusy,
                  onAction: handleClearList
                },
                {
                  id: 'run-batch',
                  label: isPdfPreset
                    ? t('btnMergePdf', { count: selectedFiles.length })
                    : t('btnRunBatch', { count: selectedFiles.length }),
                  title: isPdfPreset
                    ? t('btnMergePdf', { count: selectedFiles.length })
                    : t('btnRunBatch', { count: selectedFiles.length }),
                  style: 'primary',
                  disabled: isBusy,
                  onAction: () => {
                    void runPrimaryForPreset(selectedFiles)
                  }
                }
              ]
            : files.length > 0
              ? [
                  {
                    id: 'pick-files',
                    label: t('actionPickFiles'),
                    title: t('actionPickFiles'),
                    style: 'secondary',
                    onAction: handlePickFiles
                  },
                  {
                    id: 'clear-list',
                    label: t('actionClearList'),
                    title: t('actionClearList'),
                    style: 'secondary',
                    disabled: isBusy,
                    onAction: handleClearList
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
      subtitle: isSingleMode ? t('wbSubtitleSingle') : t('wbSubtitleBatch'),
      fields: [
        {
          id: 'img-preset',
          label: t('wbPresetLabel'),
          type: 'select',
          value: activePresetId,
          onChange: handleSelectPreset,
          options: presets.map((p) => ({ label: p.title, value: p.id }))
        },
        {
          id: 'img-format',
          label: t('wbFormatLabel'),
          type: 'select',
          value: outputFormat,
          onChange: (val: string) => setOutputFormat(val as TargetFormatOption),
          options: getFormatOptions()
        },
        {
          id: 'img-quality',
          label: t('wbQualityLabel'),
          type: 'select',
          value: qualityTier,
          onChange: (val: string) => setQualityTier(val as QualityTier),
          options: getQualityOptions()
        },
        {
          id: 'img-resize',
          label: t('wbResizeLabel'),
          type: 'select',
          value: resizePreset,
          onChange: (val: string) => setResizePreset(val as ResizePreset),
          options: getResizeOptions()
        },
        {
          id: 'img-strip-exif',
          label: t('wbStripExifLabel'),
          type: 'select',
          value: stripExif ? 'on' : 'off',
          onChange: (val: string) => setStripExif(val === 'on'),
          options: [
            { label: t('stripExifOn'), value: 'on' },
            { label: t('stripExifOff'), value: 'off' }
          ]
        },
        {
          id: 'img-rotate',
          label: t('wbRotateLabel'),
          type: 'select',
          value: String(rotate),
          onChange: (val: string) => {
            const n = Number(val)
            if (n === 0 || n === 90 || n === 180 || n === 270) setRotate(n)
          },
          options: [
            { label: t('rotateNone'), value: '0' },
            { label: t('rotate90'), value: '90' },
            { label: t('rotate180'), value: '180' },
            { label: t('rotate270'), value: '270' }
          ]
        },
        {
          id: 'img-flip',
          label: t('wbFlipLabel'),
          type: 'select',
          value: flip,
          onChange: (val: string) => {
            if (val === 'none' || val === 'horizontal' || val === 'vertical' || val === 'both') setFlip(val)
          },
          options: [
            { label: t('flipNone'), value: 'none' },
            { label: t('flipHorizontal'), value: 'horizontal' },
            { label: t('flipVertical'), value: 'vertical' }
          ]
        }
      ],
      previewCard
    },
    subList: {
      title: t('subListTitle', { count: visibleFiles.length }),
      subtitle: t('subListSubtitle', { selected: selectedFiles.length, size: formatBytes(selectedBytes) }),
      emptyText: q && files.length > 0 ? t('emptyNoMatch') : t('emptyQueue'),
      checkable: visibleFiles.length > 0,
      checked: allVisibleChecked ? true : selectedFiles.length > 0 ? 'indeterminate' : false,
      onCheckChange: toggleAllVisible,
      items
    },
    actions: ActionPanel({
      title: t('panelTitle'),
      children:
        selectedFiles.length > 0
          ? [
              Action({
                title: isPdfPreset
                  ? t('actionMergePdf', { count: selectedFiles.length })
                  : t('actionRunBatch', { count: selectedFiles.length }),
                icon: isPdfPreset ? Icon.Document : Icon.Play,
                onAction: () => runPrimaryForPreset(selectedFiles)
              }),
              ...(isPdfPreset
                ? []
                : [
                    Action({
                      title: t('actionMergePdf', { count: selectedFiles.length }),
                      icon: Icon.Document,
                      onAction: () => handleMergePdf(selectedFiles)
                    })
                  ]),
              Action({ title: t('actionPickFiles'), icon: Icon.Plus, onAction: handlePickFiles }),
              Action({ title: t('actionPickFolder'), icon: Icon.Folder, onAction: handlePickFolder }),
              Action({ title: t('actionEnsureEngine'), icon: Icon.Download, onAction: handleEnsureEngine }),
              Action({ title: t('actionCancelTask'), icon: Icon.XMarkCircle, onAction: handleCancel }),
              Action({
                title: t('actionSelectOutputDir'),
                icon: Icon.Folder,
                onAction: () => {
                  void handleSelectOutputDir()
                }
              }),
              Action({ title: t('actionToggleAll'), icon: Icon.CheckCircle, onAction: toggleAllVisible }),
              Action({
                title: t('actionClearList'),
                icon: Icon.Trash,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                onAction: handleClearList
              })
            ]
          : [
              Action({ title: t('actionPickFiles'), icon: Icon.Plus, onAction: handlePickFiles }),
              Action({ title: t('actionPickFolder'), icon: Icon.Folder, onAction: handlePickFolder }),
              Action({ title: t('actionEnsureEngine'), icon: Icon.Download, onAction: handleEnsureEngine }),
              Action({
                title: t('actionSelectOutputDir'),
                icon: Icon.Folder,
                onAction: () => {
                  void handleSelectOutputDir()
                }
              }),
              ...(files.length > 0
                ? [
                    Action({
                      title: t('actionClearList'),
                      icon: Icon.Trash,
                      shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                      onAction: handleClearList
                    })
                  ]
                : [])
            ]
    }),
    children: [
      List.Section({
        title: t('sectionTitle', { count: visibleFiles.length }),
        children: items
      })
    ]
  })
}

export const commands = {
  'preset-lossless': () => BatchImageCommand({ initialPresetId: 'preset-smart-lossless' }),
  'preset-gov-limit': () => BatchImageCommand({ initialPresetId: 'preset-extreme-300k' }),
  'preset-to-jpg': () => BatchImageCommand({ initialPresetId: 'preset-to-jpg' }),
  'preset-merge-pdf': () => BatchImageCommand({ initialPresetId: 'preset-merge-pdf' })
}

export default BatchImageCommand
