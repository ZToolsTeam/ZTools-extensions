import React, {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useRef,
  useState,
  type WorkbenchFieldItem,
  type WorkbenchPreviewCard
} from '@ztools/declarative-ui'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import { t } from './i18n.js'
import {
  DEFAULT_EDITOR_SETTINGS,
  IMAGE_EXTENSIONS,
  buildEditedFileName,
  ensureImageCapabilities,
  estimateOutputDimensions,
  fileNameOf,
  formatBytes,
  inspectImageFile,
  isSupportedImagePath,
  joinOutputPath,
  parseFreeCropExpression,
  pickExportDirectory,
  pickImageFiles,
  pickSaveImagePath,
  probeImageCapabilities,
  processImageFile,
  readClipboardImagePaths,
  summarizeActiveSteps
} from './logic.js'
import type {
  FrameThemeToken,
  ImageCapabilityState,
  ImageCropPreset,
  ImageEditorSettings,
  ImageFlipMode,
  ImageOutputFormat,
  ImageQueueItem,
  ImageRotateAngle,
  ImageScaleMode,
  WatermarkPosition
} from './types.js'

export * from './types.js'
export * from './logic.js'

function statusLabel(status: ImageQueueItem['status']): string {
  if (status === 'processing') return t('statusProcessing')
  if (status === 'done') return t('statusDone')
  if (status === 'failed') return t('statusFailed')
  return t('statusPending')
}

export default function ImageEditorCommand() {
  useLocale()

  const [capability, setCapability] = useState<ImageCapabilityState>({
    inspectStatus: 'ready',
    processStatus: 'ready',
    overallStatus: 'ready'
  })
  const [settings, setSettings] = useState<ImageEditorSettings>(DEFAULT_EDITOR_SETTINGS)
  const [queue, setQueue] = useState<readonly ImageQueueItem[]>([])
  const [checkedIds, setCheckedIds] = useState<readonly string[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchText, setSearchText] = useState('')
  const [busy, setBusy] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)

  const mountedRef = useRef(true)
  const queueRef = useRef<readonly ImageQueueItem[]>(queue)
  queueRef.current = queue

  const refreshCapabilities = async () => {
    const state = await probeImageCapabilities()
    if (mountedRef.current) setCapability(state)
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshCapabilities()
    return () => {
      mountedRef.current = false
    }
  }, [])

  const inspectPaths = async (paths: readonly string[]) => {
    for (const filePath of paths) {
      const inspected = await inspectImageFile(filePath)
      if (!mountedRef.current) return
      setQueue((prev) =>
        prev.map((item) =>
          item.path === filePath
            ? {
                ...item,
                meta: inspected.ok ? (inspected.meta ?? null) : null,
                ...(inspected.ok ? { inspectError: undefined } : { inspectError: inspected.error })
              }
            : item
        )
      )
    }
  }

  const enqueueImages = async (rawPaths: readonly string[]) => {
    const existing = new Set(queueRef.current.map((item) => item.path.toLowerCase()))
    const addedPaths: string[] = []
    const addedItems: ImageQueueItem[] = []

    for (const raw of rawPaths) {
      const p = raw.trim()
      if (!p || !isSupportedImagePath(p)) continue
      const key = p.toLowerCase()
      if (existing.has(key)) continue
      existing.add(key)
      addedPaths.push(p)
      addedItems.push({
        id: p,
        path: p,
        name: fileNameOf(p),
        meta: null,
        status: 'pending'
      })
    }

    if (addedItems.length === 0) return
    setQueue((prev) => [...prev, ...addedItems])
    setCheckedIds((prev) => Array.from(new Set([...prev, ...addedItems.map((item) => item.id)])))
    setSelectedId((prev) => prev ?? addedItems[0]!.id)
    await inspectPaths(addedPaths)
  }

  const handleSelectImages = async () => {
    const picked = await pickImageFiles()
    if (picked.error) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastPickImagesFailed'),
        message: picked.error
      })
      return
    }
    if (picked.paths.length > 0) {
      await enqueueImages(picked.paths)
    }
  }

  const handlePasteClipboard = async () => {
    const files = await readClipboardImagePaths()
    if (files.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: t('toastClipboardEmpty') })
      return
    }
    await enqueueImages(files)
    await showToast({ style: Toast.Style.Success, title: t('toastClipboardLoaded') })
  }

  const handleEnsureEngine = async () => {
    setBusy(true)
    try {
      const res = await ensureImageCapabilities()
      if (!mountedRef.current) return
      if (res.ok) {
        await refreshCapabilities()
        await showToast({ style: Toast.Style.Success, title: t('toastEngineReady') })
      } else {
        await showToast({
          style: Toast.Style.Failure,
          title: t('toastEngineFailed'),
          message: res.error
        })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const validateBeforeProcess = (): boolean => {
    if (capability.overallStatus === 'unsupported') {
      void showToast({ style: Toast.Style.Failure, title: t('toastUnsupportedEngine') })
      return false
    }
    if (settings.cropPreset === 'free' && !parseFreeCropExpression(settings.freeCropText)) {
      void showToast({ style: Toast.Style.Failure, title: t('toastInvalidFreeCrop') })
      return false
    }
    return true
  }

  const handleSaveSingle = async (item: ImageQueueItem) => {
    if (!validateBeforeProcess()) return
    const outputPath = await pickSaveImagePath(item.path, settings.format)
    if (!outputPath) return

    setBusy(true)
    setQueue((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it)))
    try {
      const res = await processImageFile(item, outputPath, settings)
      if (!mountedRef.current) return
      if (res.ok && res.result) {
        setQueue((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? {
                  ...it,
                  status: 'done',
                  outputPath: res.result!.outputPath ?? outputPath,
                  outputBytes: res.result!.outputBytes,
                  outputWidth: res.result!.width,
                  outputHeight: res.result!.height,
                  previewImageUrl: res.result!.previewDataUrl,
                  durationMs: res.result!.durationMs,
                  error: undefined
                }
              : it
          )
        )
        await showToast({
          style: Toast.Style.Success,
          title: t('toastSingleExported', { name: fileNameOf(res.result.outputPath ?? outputPath) })
        })
      } else {
        setQueue((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'failed', error: res.error } : it))
        )
        await showToast({ style: Toast.Style.Failure, title: t('errProcessFailed'), message: res.error })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleBatchExport = async () => {
    if (!validateBeforeProcess()) return
    const targets = queue.filter((item) => checkedIds.includes(item.id))
    if (targets.length === 0) {
      await showToast({ style: Toast.Style.Failure, title: t('toastNoCheckedItems') })
      return
    }
    const outputDir = await pickExportDirectory()
    if (!outputDir) return

    setBusy(true)
    let succeeded = 0
    let failed = 0
    try {
      for (const item of targets) {
        if (!mountedRef.current) break
        const outPath = joinOutputPath(outputDir, buildEditedFileName(item.path, settings.format))
        setQueue((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it))
        )
        const res = await processImageFile(item, outPath, settings)
        if (!mountedRef.current) break
        if (res.ok && res.result) {
          succeeded += 1
          setQueue((prev) =>
            prev.map((it) =>
              it.id === item.id
                ? {
                    ...it,
                    status: 'done',
                    outputPath: res.result!.outputPath ?? outPath,
                    outputBytes: res.result!.outputBytes,
                    outputWidth: res.result!.width,
                    outputHeight: res.result!.height,
                    previewImageUrl: res.result!.previewDataUrl,
                    durationMs: res.result!.durationMs,
                    error: undefined
                  }
                : it
            )
          )
        } else {
          failed += 1
          setQueue((prev) =>
            prev.map((it) => (it.id === item.id ? { ...it, status: 'failed', error: res.error } : it))
          )
        }
      }
      if (mountedRef.current) {
        await showToast({
          style: failed === 0 ? Toast.Style.Success : Toast.Style.Failure,
          title: t('toastBatchDone', { succeeded, failed })
        })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleRemoveItem = (id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id))
    setCheckedIds((prev) => prev.filter((itemId) => itemId !== id))
    if (selectedId === id) setSelectedId(null)
  }

  const activeItem = useMemo(
    () => queue.find((item) => item.id === selectedId) ?? queue[0] ?? null,
    [queue, selectedId]
  )

  const filteredQueue = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    if (!q) return queue
    return queue.filter((item) => `${item.name} ${item.path}`.toLowerCase().includes(q))
  }, [queue, searchText])

  const updateSetting = <K extends keyof ImageEditorSettings>(key: K, value: ImageEditorSettings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }))
  }

  const workbenchFields: WorkbenchFieldItem[] = [
    {
      id: 'format',
      label: t('fieldFormat'),
      type: 'select',
      value: settings.format,
      options: [
        { label: 'PNG', value: 'png' },
        { label: 'JPEG', value: 'jpeg' },
        { label: 'WebP', value: 'webp' }
      ],
      onChange: (val) => updateSetting('format', val as ImageOutputFormat)
    },
    {
      id: 'scaleMode',
      label: t('fieldScaleMode'),
      type: 'select',
      value: settings.scaleMode,
      options: [
        { label: t('scaleSource'), value: 'source' },
        { label: t('scale1920'), value: '1920' },
        { label: t('scale1280'), value: '1280' },
        { label: t('scale800'), value: '800' },
        { label: t('scaleCustom'), value: 'custom' }
      ],
      onChange: (val) => updateSetting('scaleMode', val as ImageScaleMode)
    },
    ...(settings.scaleMode === 'custom'
      ? [
          {
            id: 'customWidth',
            label: t('fieldCustomWidth'),
            type: 'text' as const,
            value: settings.customWidth,
            onChange: (val: string) => updateSetting('customWidth', String(val ?? ''))
          }
        ]
      : []),
    {
      id: 'cropPreset',
      label: t('fieldCropPreset'),
      type: 'select',
      value: settings.cropPreset,
      options: [
        { label: t('cropNone'), value: 'none' },
        { label: '1:1', value: '1:1' },
        { label: '16:9', value: '16:9' },
        { label: '4:3', value: '4:3' },
        { label: t('cropFree'), value: 'free' }
      ],
      onChange: (val) => updateSetting('cropPreset', val as ImageCropPreset)
    },
    ...(settings.cropPreset === 'free'
      ? [
          {
            id: 'freeCropText',
            label: t('fieldFreeCrop'),
            type: 'text' as const,
            value: settings.freeCropText,
            onChange: (val: string) => updateSetting('freeCropText', String(val ?? ''))
          }
        ]
      : []),
    {
      id: 'advancedOptions',
      label: t('fieldAdvancedOptions'),
      type: 'toggle',
      value: showAdvanced,
      onChange: (val) => setShowAdvanced(Boolean(val))
    },
    ...(showAdvanced
      ? [
          {
            id: 'rotate',
            label: t('fieldRotate'),
            type: 'select' as const,
            value: String(settings.rotate),
            options: [
              { label: t('rotate0'), value: '0' },
              { label: t('rotate90'), value: '90' },
              { label: t('rotate180'), value: '180' },
              { label: t('rotate270'), value: '270' }
            ],
            onChange: (val: string) => updateSetting('rotate', Number(val) as ImageRotateAngle)
          },
          {
            id: 'flip',
            label: t('fieldFlip'),
            type: 'select' as const,
            value: settings.flip,
            options: [
              { label: t('flipNone'), value: 'none' },
              { label: t('flipHorizontal'), value: 'horizontal' },
              { label: t('flipVertical'), value: 'vertical' },
              { label: t('flipBoth'), value: 'both' }
            ],
            onChange: (val: string) => updateSetting('flip', val as ImageFlipMode)
          },
          {
            id: 'watermarkText',
            label: t('fieldWatermarkText'),
            type: 'text' as const,
            value: settings.watermarkText,
            onChange: (val: string) => updateSetting('watermarkText', String(val ?? ''))
          },
          ...(settings.watermarkText.trim()
            ? [
                {
                  id: 'watermarkPosition',
                  label: t('fieldWatermarkPos'),
                  type: 'select' as const,
                  value: settings.watermarkPosition,
                  options: [
                    { label: t('posBottomRight'), value: 'bottom-right' },
                    { label: t('posBottomLeft'), value: 'bottom-left' },
                    { label: t('posTopRight'), value: 'top-right' },
                    { label: t('posTopLeft'), value: 'top-left' },
                    { label: t('posCenter'), value: 'center' }
                  ],
                  onChange: (val: string) => updateSetting('watermarkPosition', val as WatermarkPosition)
                },
                {
                  id: 'watermarkOpacity',
                  label: t('fieldWatermarkOpacity'),
                  type: 'select' as const,
                  value: settings.watermarkOpacity,
                  options: [
                    { label: '20%', value: '0.2' },
                    { label: '40%', value: '0.4' },
                    { label: '60%', value: '0.6' },
                    { label: '80%', value: '0.8' }
                  ],
                  onChange: (val: string) => updateSetting('watermarkOpacity', val)
                }
              ]
            : []),
          {
            id: 'cornerRadius',
            label: t('fieldCornerRadius'),
            type: 'select' as const,
            value: settings.cornerRadius,
            options: [
              { label: '0px', value: '0' },
              { label: '12px', value: '12' },
              { label: '24px', value: '24' },
              { label: '36px', value: '36' }
            ],
            onChange: (val: string) => updateSetting('cornerRadius', val)
          },
          {
            id: 'frameTheme',
            label: t('fieldFrameTheme'),
            type: 'select' as const,
            value: settings.frameTheme,
            options: [
              { label: t('themeNone'), value: 'none' },
              { label: t('themeSurface'), value: 'surface' },
              { label: t('themeOcean'), value: 'ocean' },
              { label: t('themeSlate'), value: 'slate' },
              { label: t('themeForest'), value: 'forest' },
              { label: t('themeSunset'), value: 'sunset' }
            ],
            onChange: (val: string) => updateSetting('frameTheme', val as FrameThemeToken)
          },
          ...(settings.frameTheme !== 'none'
            ? [
                {
                  id: 'framePadding',
                  label: t('fieldFramePadding'),
                  type: 'select' as const,
                  value: settings.framePadding,
                  options: [
                    { label: '0px', value: '0' },
                    { label: '24px', value: '24' },
                    { label: '48px', value: '48' },
                    { label: '72px', value: '72' }
                  ],
                  onChange: (val: string) => updateSetting('framePadding', val)
                }
              ]
            : [])
        ]
      : [])
  ]

  const activeSteps = summarizeActiveSteps(settings)
  const estimatedDim = estimateOutputDimensions(activeItem?.meta ?? null, settings)

  const previewCard: WorkbenchPreviewCard = activeItem
    ? {
        title: activeItem.name,
        subtitle: activeItem.meta
          ? `${activeItem.meta.width} × ${activeItem.meta.height} · ${activeItem.meta.format.toUpperCase()} · ${formatBytes(activeItem.meta.sizeBytes)}`
          : activeItem.inspectError || t('inspectingText'),
        badge: statusLabel(activeItem.status),
        ...(activeItem.previewImageUrl ? { imageUrl: activeItem.previewImageUrl } : {}),
        metrics: [
          {
            label: t('previewTargetMetric'),
            value: estimatedDim ? `${estimatedDim.width} × ${estimatedDim.height}` : '-'
          },
          {
            label: t('previewPipelineMetric'),
            value: activeSteps.length > 0 ? activeSteps.join(' · ') : t('previewNoSteps')
          },
          {
            label: t('previewFormatMetric'),
            value: settings.format.toUpperCase()
          }
        ]
      }
    : {
        title: t('previewEmptyTitle'),
        subtitle: t('previewEmptySubtitle')
      }

  const summaryText =
    capability.overallStatus === 'unsupported'
      ? t('summaryUnsupported')
      : capability.overallStatus === 'needs_provisioning'
        ? t('summaryNeedsProvision')
        : t('summaryReady', { count: queue.length })

  const allChecked = queue.length > 0 && checkedIds.length === queue.length
  const checkedState: boolean | 'indeterminate' =
    allChecked ? true : checkedIds.length > 0 ? 'indeterminate' : false

  const subListItems = filteredQueue.map((item) => {
    const dimText = item.meta
      ? `${item.meta.width} × ${item.meta.height} · ${item.meta.format.toUpperCase()}`
      : item.inspectError || t('inspectingText')
    const outSummary =
      item.status === 'done' && item.outputBytes !== undefined
        ? `${formatBytes(item.outputBytes)}${item.outputWidth && item.outputHeight ? ` · ${item.outputWidth}×${item.outputHeight}` : ''}`
        : item.error || ''

    return (
      <List.Item
        key={item.id}
        id={item.id}
        title={item.name}
        subtitle={outSummary ? `${dimText} · ${outSummary}` : dimText}
        icon={Icon.Image}
        checkable={true}
        checked={checkedIds.includes(item.id)}
        onCheckChange={(checked) => {
          setCheckedIds((prev) =>
            checked ? Array.from(new Set([...prev, item.id])) : prev.filter((id) => id !== item.id)
          )
        }}
        onSelect={() => setSelectedId(item.id)}
        accessories={[
          {
            tag:
              item.status === 'failed'
                ? { value: statusLabel(item.status), color: Color.Red }
                : statusLabel(item.status)
          }
        ]}
        actions={
          <ActionPanel>
            <Action
              title={t('actionSaveSingle')}
              icon={Icon.Download}
              onAction={() => void handleSaveSingle(item)}
            />
            <Action
              title={t('actionBatchExport')}
              icon={Icon.Layers}
              shortcut={{ modifiers: ['cmd'], key: 'enter' }}
              onAction={() => void handleBatchExport()}
            />
            {item.outputPath && (
              <Action
                title={t('actionCopyOutputPath')}
                icon={Icon.CopyClipboard}
                onAction={() => {
                  void Clipboard.copy(item.outputPath!).then(() =>
                    showToast({ style: Toast.Style.Success, title: t('toastCopiedPath') })
                  )
                }}
              />
            )}
            <Action
              title={t('actionPasteClipboard')}
              icon={Icon.Clipboard}
              onAction={() => void handlePasteClipboard()}
            />
            <Action
              title={t('actionRemoveItem')}
              icon={Icon.Trash}
              style="destructive"
              onAction={() => handleRemoveItem(item.id)}
            />
          </ActionPanel>
        }
      />
    )
  })

  const supportsFileInput = isDeclarativeFileInputSupported()

  const topActions =
    capability.overallStatus === 'needs_provisioning'
      ? [
          {
            id: 'ensure-engine',
            title: t('actionEnsureEngine'),
            icon: Icon.Download,
            style: 'primary',
            onAction: () => void handleEnsureEngine()
          },
          {
            id: 'add-images',
            title: t('actionAddImages'),
            icon: Icon.Image,
            onAction: () => void handleSelectImages()
          }
        ]
      : [
          {
            id: 'add-images',
            title: t('actionAddImages'),
            icon: Icon.Image,
            onAction: () => void handleSelectImages()
          },
          ...(queue.length > 0
            ? [
                {
                  id: 'batch-export',
                  title: t('actionBatchExport'),
                  icon: Icon.Download,
                  style: 'primary',
                  onAction: () => void handleBatchExport()
                }
              ]
            : [
                {
                  id: 'paste-clipboard',
                  title: t('actionPasteClipboard'),
                  icon: Icon.Clipboard,
                  onAction: () => void handlePasteClipboard()
                }
              ])
        ]

  return (
    <List
      isShowingDetail={false}
      isLoading={busy}
      navigationTitle={t('navTitle')}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('searchPlaceholder')}
      filterBar={{
        summaryText,
        actions: topActions
      }}
      workbenchPanel={{
        title: t('workbenchTitle'),
        subtitle: t('workbenchSubtitle'),
        fields: workbenchFields,
        previewCard
      }}
      subList={{
        title: t('queueTitle'),
        subtitle: t('queueSubtitle', { checked: checkedIds.length, total: queue.length }),
        emptyText: t('queueEmptyText'),
        checkable: true,
        checked: checkedState,
        onCheckChange: (checked) => {
          setCheckedIds(checked ? queue.map((item) => item.id) : [])
        },
        items: subListItems
      }}
      actions={
        <ActionPanel>
          <Action title={t('actionAddImages')} icon={Icon.Image} onAction={() => void handleSelectImages()} />
          <Action
            title={t('actionPasteClipboard')}
            icon={Icon.Clipboard}
            onAction={() => void handlePasteClipboard()}
          />
          {queue.length > 0 && (
            <Action
              title={t('actionClearQueue')}
              icon={Icon.Trash}
              style="destructive"
              onAction={() => {
                setQueue([])
                setCheckedIds([])
                setSelectedId(null)
              }}
            />
          )}
        </ActionPanel>
      }
      {...(supportsFileInput
        ? {
            fileInput: {
              extensions: [...IMAGE_EXTENSIONS],
              allowDirectories: false,
              allowClipboardImage: true,
              dropTitle: t('dropTitle'),
              dropSubtitle: t('dropSubtitle')
            },
            onFileInput: (payload: { files: string[] }) => {
              if (Array.isArray(payload.files) && payload.files.length > 0) {
                void enqueueImages(payload.files)
              }
            }
          }
        : {})}
    />
  )
}

export const commands = {
  'image-editor-workbench': () => <ImageEditorCommand />
}
