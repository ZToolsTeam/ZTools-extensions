import React, {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  showToast,
  ToastStyle,
  useState,
  useMemo,
  useNavigation,
  useRef,
  useEffect,
  useLocale
} from '@ztools/declarative-ui'
import { createCompatFileInputProps, isDeclarativeFileInputSupported } from './host-compat.js'
import {
  buildPreviewSvgDataUri,
  copyPngImageToClipboard,
  deriveComponentName,
  deriveFileBaseName,
  extractDroppedSvgPath,
  optimizeSvgSource,
  pickSvgFilePath,
  readSvgFileContent,
  renderSvgToPng,
  savePngArtifactFile,
  saveTextArtifactFile
} from './svg-service.js'
import type { FloatPrecision, PngScale, PreviewBackground, SvgOptimizeMetrics } from './types.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './svg-service.js'

const PRECISION_CYCLE: FloatPrecision[] = [2, 3, 1, 0, null]
const PNG_SCALE_CYCLE: PngScale[] = [1, 2, 3]

/** 快捷键文案按平台区分：macOS 只写 ⌘，Windows 写 Ctrl */
export function modEnterLabel(): string {
  const nav = typeof navigator === 'undefined' ? undefined : navigator
  return /Mac/i.test(nav?.platform || nav?.userAgent || '') ? '⌘Enter' : 'Ctrl+Enter'
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatByteNumber(bytes: number): string {
  return `${bytes.toLocaleString('en-US')} B`
}

function precisionLabel(precision: FloatPrecision): string {
  return precision === null ? t('optPrecisionRaw') : t('optPrecisionDigits', { n: precision })
}

function buildCleanupSummary(metrics: SvgOptimizeMetrics): string {
  const parts: string[] = []
  const s = metrics.stats
  if (s.removedMetadata > 0) parts.push(t('metaCleanupMetadata', { n: s.removedMetadata }))
  if (s.removedComments > 0) parts.push(t('metaCleanupComments', { n: s.removedComments }))
  if (s.removedEmptyGroups > 0) parts.push(t('metaCleanupEmptyGroups', { n: s.removedEmptyGroups }))
  if (s.removedDefaultAttrs > 0) parts.push(t('metaCleanupDefaultAttrs', { n: s.removedDefaultAttrs }))
  if (s.removedUnusedXmlns > 0) parts.push(t('metaCleanupXmlns', { n: s.removedUnusedXmlns }))
  if (s.removedWhitespaceNodes > 0) parts.push(t('metaCleanupWhitespace', { n: s.removedWhitespaceNodes }))
  if (s.roundedNumbers > 0) parts.push(t('metaCleanupRounded', { n: s.roundedNumbers }))
  if (s.currentColorReplacements > 0) parts.push(t('metaCleanupCurrentColor', { n: s.currentColorReplacements }))
  if (metrics.removedItems > 0) parts.push(t('metaCleanupRemovedSecurity', { n: metrics.removedItems }))
  return parts.length > 0 ? parts.join(' / ') : t('metaCleanupNone')
}

export function SvgSourceForm({
  initial,
  initialComponentName,
  floatPrecision,
  useCurrentColor,
  save
}: {
  initial: string
  initialComponentName: string
  floatPrecision: FloatPrecision
  useCurrentColor: boolean
  save: (source: string, componentName: string) => void
}) {
  useLocale()
  const [source, setSource] = useState(initial)
  const [compName, setCompName] = useState(initialComponentName)
  const { pop } = useNavigation()

  const submit = async () => {
    try {
      optimizeSvgSource(source, {
        floatPrecision,
        useCurrentColor,
        componentName: compName
      })
      save(source, compName)
      pop()
    } catch (error) {
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastValidationFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return (
    <Form
      navigationTitle={t('formNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('formSubmitTitle')} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="componentName"
        title={t('formComponentNameTitle')}
        placeholder={t('formComponentNamePlaceholder')}
        value={compName}
        onChange={setCompName}
      />
      <Form.TextArea
        id="source"
        title={t('formFieldTitle')}
        value={source}
        autoFocus
        onChange={setSource}
      />
      <Form.Description text={t('formDesc', { modEnter: modEnterLabel() })} />
    </Form>
  )
}

function previewImage(dataUri: string): string {
  return `![${t('previewAlt')}](${dataUri})\n\n`
}

function codeBlock(source: string, language: string): string {
  let length = 3
  for (const match of source.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1)
  const fence = '`'.repeat(length)
  return `${fence}${language}\n${source}\n${fence}`
}

export function SvgIconStudioCommand() {
  const locale = useLocale()
  const [rawSvg, setRawSvg] = useState('')
  const [sourceName, setSourceName] = useState('')
  const [customComponentName, setCustomComponentName] = useState('')
  const [query, setQuery] = useState('')
  const [previewBg, setPreviewBg] = useState<PreviewBackground>('checkerboard')
  const [floatPrecision, setFloatPrecision] = useState<FloatPrecision>(2)
  const [useCurrentColor, setUseCurrentColor] = useState(false)
  const [pngScale, setPngScale] = useState<PngScale>(2)
  const { push } = useNavigation()
  const revision = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    void (async () => {
      try {
        const text = await Clipboard.readText()
        if (!mounted.current || revision.current !== 0) return
        if (!text || !/<svg/i.test(text)) return
        // 预先校验是否可安全解析，避免无效剪贴板内容覆盖空态引导
        optimizeSvgSource(text, { floatPrecision, useCurrentColor })
        if (!mounted.current || revision.current !== 0) return
        revision.current++
        updateSource(text, '', '')
      } catch {
        // 首次挂载静默探查剪贴板：读取异常或非合法 SVG 时静默忽略
      }
    })()

    return () => {
      mounted.current = false
      revision.current++
    }
  }, [])

  const updateSource = (source: string, label: string, nextCompName?: string) => {
    setRawSvg(source)
    setSourceName(label)
    if (nextCompName !== undefined) {
      setCustomComponentName(nextCompName)
    }
    setQuery('')
  }

  const effectiveComponentName = customComponentName.trim() || deriveComponentName(sourceName)

  const loadSvgFromFile = async (filePath: string): Promise<void> => {
    const request = ++revision.current
    try {
      const text = await readSvgFileContent(filePath)
      if (!mounted.current || request !== revision.current) return
      const fileName = filePath.split(/[\\/]/).pop() || filePath
      const nextComp = deriveComponentName(fileName)
      updateSource(text || '', fileName, nextComp)
      optimizeSvgSource(text || '', {
        floatPrecision,
        useCurrentColor,
        componentName: nextComp
      })
      await showToast({ style: ToastStyle.Success, title: t('toastLoadedSuccess') })
    } catch (error) {
      if (!mounted.current || request !== revision.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastLoadFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handlePickSvgFile = async (): Promise<void> => {
    try {
      const picked = await pickSvgFilePath()
      if (picked.canceled || !picked.filePath || !mounted.current) return
      await loadSvgFromFile(picked.filePath)
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastLoadFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleDrop = (envelope: unknown) => {
    const dropped = extractDroppedSvgPath(envelope)
    if (!dropped) {
      void showToast({ style: ToastStyle.Failure, title: t('toastLoadFailed'), message: t('toastDropInvalid') })
      return
    }
    void loadSvgFromFile(dropped)
  }

  const fileInputProps = createCompatFileInputProps(
    files => handleDrop({ files }),
    {
      extensions: ['.svg'],
      onTextPaste: async (text: string) => {
        if (!/<svg/i.test(text)) {
          await showToast({ style: ToastStyle.Failure, title: t('toastLoadFailed'), message: t('toastPasteInvalid') })
          return
        }
        const request = ++revision.current
        try {
          updateSource(text, '', '')
          optimizeSvgSource(text, { floatPrecision, useCurrentColor })
          if (!mounted.current || request !== revision.current) return
          await showToast({ style: ToastStyle.Success, title: t('toastLoadedSuccess') })
        } catch (error) {
          if (!mounted.current || request !== revision.current) return
          await showToast({
            style: ToastStyle.Failure,
            title: t('toastLoadFailed'),
            message: error instanceof Error ? error.message : String(error)
          })
        }
      }
    }
  )

  useEffect(() => {
    if (isDeclarativeFileInputSupported()) return undefined
    const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null
    const eventsApi = (w?.ztools as {
      events?: {
        on?: (ev: string, cb: (payload: unknown) => void) => unknown
        off?: (ev: string, cb: (payload: unknown) => void) => void
      }
    } | undefined)?.events
    if (!eventsApi || typeof eventsApi.on !== 'function') return undefined
    const dispose = eventsApi.on('plugin_files_dropped', handleDrop)
    return () => {
      if (typeof dispose === 'function') (dispose as () => void)()
      else if (typeof eventsApi.off === 'function') eventsApi.off('plugin_files_dropped', handleDrop)
    }
  }, [])

  const saveSource = (source: string, nextCompName: string) => {
    revision.current++
    updateSource(source, sourceName || t('sourceManual'), nextCompName)
  }

  const editSource = () => {
    revision.current++
    push(
      <SvgSourceForm
        initial={rawSvg}
        initialComponentName={effectiveComponentName}
        floatPrecision={floatPrecision}
        useCurrentColor={useCurrentColor}
        save={saveSource}
      />
    )
  }

  const handleLoadClipboard = async (): Promise<void> => {
    const request = ++revision.current
    try {
      const text = await Clipboard.readText()
      if (!mounted.current || request !== revision.current) return
      updateSource(text || '', '', '')
      optimizeSvgSource(text || '', { floatPrecision, useCurrentColor })
      await showToast({ style: ToastStyle.Success, title: t('toastLoadedSuccess') })
    } catch (error) {
      if (!mounted.current || request !== revision.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastLoadFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const cyclePrecision = () => {
    setFloatPrecision(prev => {
      const idx = PRECISION_CYCLE.indexOf(prev)
      return PRECISION_CYCLE[(idx + 1) % PRECISION_CYCLE.length]
    })
  }

  const toggleCurrentColor = () => {
    setUseCurrentColor(prev => !prev)
  }

  const cyclePngScale = () => {
    setPngScale(prev => {
      const idx = PNG_SCALE_CYCLE.indexOf(prev)
      return PNG_SCALE_CYCLE[(idx + 1) % PNG_SCALE_CYCLE.length]
    })
  }

  const svgState = useMemo(() => {
    if (!rawSvg.trim()) return { status: 'empty' as const }
    try {
      return {
        status: 'ready' as const,
        result: optimizeSvgSource(rawSvg, {
          floatPrecision,
          useCurrentColor,
          componentName: effectiveComponentName
        })
      }
    } catch (error) {
      return {
        status: 'error' as const,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }, [rawSvg, floatPrecision, useCurrentColor, effectiveComponentName, locale])

  const result = svgState.status === 'ready' ? svgState.result : null

  const previewDataUri = useMemo(() => {
    if (!result) return ''
    return buildPreviewSvgDataUri(result.optimizedSvg, result.metrics.width, result.metrics.height, previewBg)
  }, [result, previewBg])

  const handleSaveTextArtifact = async (
    content: string,
    defaultName: string,
    dialogTitle: string,
    dialogFilter: string
  ): Promise<void> => {
    try {
      const savedPath = await saveTextArtifactFile(content, defaultName, dialogTitle, dialogFilter)
      if (!savedPath || !mounted.current) return
      await showToast({ style: ToastStyle.Success, title: t('toastSavedFile'), message: savedPath })
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastSaveFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleCopyPng = async (scale: PngScale = pngScale): Promise<void> => {
    if (!result) return
    try {
      const png = await renderSvgToPng(result.optimizedSvg, result.metrics.width, result.metrics.height, scale)
      if (!mounted.current) return
      await copyPngImageToClipboard(png.dataUrl)
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Success,
        title: t('toastPngCopied'),
        message: `${png.width}×${png.height} px · ${formatBytes(png.bytes)}`
      })
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastPngFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleSavePng = async (scale: PngScale = pngScale): Promise<void> => {
    if (!result) return
    try {
      const png = await renderSvgToPng(result.optimizedSvg, result.metrics.width, result.metrics.height, scale)
      if (!mounted.current) return
      const baseName = deriveFileBaseName(sourceName)
      const savedPath = await savePngArtifactFile(png.base64, `${baseName}@${scale}x.png`)
      if (!savedPath || !mounted.current) return
      await showToast({
        style: ToastStyle.Success,
        title: t('toastSavedFile'),
        message: `${savedPath} (${png.width}×${png.height} px)`
      })
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastPngFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const handleCopyPngDataUrl = async (scale: PngScale = pngScale): Promise<void> => {
    if (!result) return
    try {
      const png = await renderSvgToPng(result.optimizedSvg, result.metrics.width, result.metrics.height, scale)
      if (!mounted.current) return
      await Clipboard.copy(png.dataUrl)
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Success,
        title: t('toastPngDataUrlCopied'),
        message: `${png.width}×${png.height} px · ${formatBytes(png.bytes)}`
      })
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastPngFailed'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const baseFileName = deriveFileBaseName(sourceName)
  const pngOutWidth = result ? Math.round(result.metrics.width * pngScale) : 0
  const pngOutHeight = result ? Math.round(result.metrics.height * pngScale) : 0

  const renderMetadata = () => {
    if (!result) return undefined
    const m = result.metrics
    const sizeText = m.savedBytes >= 0
      ? t('metaSizeSaved', { orig: formatByteNumber(m.originalBytes), opt: formatByteNumber(m.optimizedBytes), pct: Math.abs(m.savedPercentage) })
      : t('metaSizeAdded', { orig: formatByteNumber(m.originalBytes), opt: formatByteNumber(m.optimizedBytes), pct: Math.abs(m.savedPercentage) })
    return (
      <List.Item.Detail.Metadata>
        <List.Item.Detail.Metadata.Label title={t('metaSizeCompare')} text={sizeText} />
        <List.Item.Detail.Metadata.Label
          title={t('metaGeometry')}
          text={t('metaGeometryValue', { viewBox: m.viewBox, width: m.width, height: m.height, paths: m.pathCount })}
        />
        <List.Item.Detail.Metadata.Label title={t('metaCleanup')} text={buildCleanupSummary(m)} />
        <List.Item.Detail.Metadata.Label
          title={t('metaParams')}
          text={t('metaParamsValue', {
            precision: precisionLabel(floatPrecision),
            cc: useCurrentColor ? t('optStateOn') : t('optStateOff'),
            scale: pngScale
          })}
        />
      </List.Item.Detail.Metadata>
    )
  }

  const renderSharedOptionsMenu = () => (
    <ActionPanel.Section>
      <ActionPanel.Submenu title={t('submenuOptions')} icon={Icon.Gear}>
        <Action title={`${t('actionTogglePrecision')} (${precisionLabel(floatPrecision)})`} icon={Icon.Gear} onAction={cyclePrecision} />
        <Action title={`${t('actionToggleCurrentColor')} (${useCurrentColor ? t('optStateOn') : t('optStateOff')})`} icon={Icon.Brush} onAction={toggleCurrentColor} />
        <Action title={`${t('actionCyclePngScale')} (${pngScale}x)`} icon={Icon.Image} onAction={cyclePngScale} />
      </ActionPanel.Submenu>
      <Action title={t('actionPickSvgFile')} icon={Icon.Folder} onAction={() => void handlePickSvgFile()} />
      <Action title={t('actionLoadFromClipboard')} icon={Icon.Clipboard} onAction={() => void handleLoadClipboard()} />
      <Action title={t('actionEditSource')} icon={Icon.Code} onAction={editSource} />
    </ActionPanel.Section>
  )

  const exportItems = result
    ? [
        {
          id: 'svg',
          title: t('exportSvgTitle'),
          subtitle: t('exportSvgSub'),
          accessory: formatBytes(result.metrics.optimizedBytes),
          icon: Icon.Code,
          language: 'xml',
          content: result.optimizedSvg,
          saveName: `${baseFileName}.min.svg`,
          saveTitle: t('dialogSaveSvgTitle'),
          saveFilter: t('dialogSaveSvgFilter'),
          keywords: t('kwSvg').split(' ')
        },
        {
          id: 'react',
          title: t('exportReactTitle'),
          subtitle: t('exportReactSub'),
          accessory: '.tsx',
          icon: Icon.Code,
          language: 'tsx',
          content: result.reactTsxCode,
          saveName: `${result.componentName}.tsx`,
          saveTitle: t('dialogSaveTsxTitle'),
          saveFilter: t('dialogSaveTsxFilter'),
          keywords: t('kwReact').split(' ')
        },
        {
          id: 'vue',
          title: t('exportVueTitle'),
          subtitle: t('exportVueSub'),
          accessory: '.vue',
          icon: Icon.Code,
          language: 'vue',
          content: result.vueSfcCode,
          saveName: `${result.componentName}.vue`,
          saveTitle: t('dialogSaveVueTitle'),
          saveFilter: t('dialogSaveVueFilter'),
          keywords: t('kwVue').split(' ')
        },
        {
          id: 'uri',
          title: t('exportUriTitle'),
          subtitle: t('exportUriSub'),
          accessory: 'base64',
          icon: Icon.Code,
          language: 'text',
          content: result.dataUri,
          saveName: `${baseFileName}-data-uri.txt`,
          saveTitle: t('dialogSaveUriTitle'),
          saveFilter: t('dialogSaveUriFilter'),
          keywords: t('kwUri').split(' ')
        }
      ]
    : []

  const normalizedQuery = query.trim().toLowerCase()
  const matchesQuery = (title: string, subtitle: string, keywords: string[]) => {
    if (!normalizedQuery) return true
    return (
      title.toLowerCase().includes(normalizedQuery) ||
      subtitle.toLowerCase().includes(normalizedQuery) ||
      keywords.some(k => k.toLowerCase().includes(normalizedQuery))
    )
  }

  const filteredExports = exportItems.filter(item => matchesQuery(item.title, item.subtitle, item.keywords))
  const pngTitle = t('exportPngTitle', { scale: pngScale })
  const pngSub = t('exportPngSub', { width: pngOutWidth, height: pngOutHeight })
  const showPngItem = Boolean(result) && matchesQuery(pngTitle, pngSub, t('kwPng').split(' '))

  const optionItems = result
    ? [
        {
          id: 'opt-precision',
          title: t('optPrecisionTitle', { label: precisionLabel(floatPrecision) }),
          subtitle: t('optPrecisionSub'),
          icon: Icon.Gear,
          keywords: t('kwPrecision').split(' '),
          onAction: cyclePrecision
        },
        {
          id: 'opt-current-color',
          title: t('optCurrentColorTitle', { state: useCurrentColor ? t('optStateOn') : t('optStateOff') }),
          subtitle: t('optCurrentColorSub'),
          icon: Icon.Brush,
          keywords: t('kwCurrentColor').split(' '),
          onAction: toggleCurrentColor
        },
        {
          id: 'opt-png-scale',
          title: t('optPngScaleTitle', { scale: pngScale }),
          subtitle: t('optPngScaleSub', { width: pngOutWidth, height: pngOutHeight }),
          icon: Icon.Maximize,
          keywords: t('kwPngScale').split(' '),
          onAction: cyclePngScale
        }
      ].filter(item => matchesQuery(item.title, item.subtitle, item.keywords))
    : []

  const sourceLabel = sourceName || t('sourceClipboard')
  const summaryText = result
    ? `${sourceLabel} | ${formatBytes(result.metrics.originalBytes)} -> ${formatBytes(result.metrics.optimizedBytes)} (${result.metrics.savedBytes >= 0 ? '-' : '+'}${Math.abs(result.metrics.savedPercentage)}%)`
    : svgState.status === 'error'
      ? t('emptyErrorTitle')
      : t('emptyReadySub')

  const warningBlock = result && result.warnings.length > 0
    ? t('warningsHeading', { warnings: codeBlock(result.warnings.join('\n'), 'text') })
    : ''

  return (
    <List
      {...fileInputProps}
      isShowingDetail={Boolean(result)}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('bgTooltip')}
          value={previewBg}
          onChange={(val) => {
            if (val === 'checkerboard' || val === 'light' || val === 'dark') {
              setPreviewBg(val)
            }
          }}
        >
          <List.Dropdown.Item value="checkerboard" title={t('bgCheckerboard')} icon={Icon.Image} />
          <List.Dropdown.Item value="light" title={t('bgLight')} icon={Icon.Brush} />
          <List.Dropdown.Item value="dark" title={t('bgDark')} icon={Icon.Moon} />
        </List.Dropdown>
      }
      filterBar={{
        summaryText,
        actions: [
          {
            id: 'pick-file',
            title: t('actionPickFile'),
            icon: Icon.Folder,
            style: !result ? 'primary' : undefined,
            onAction: () => void handlePickSvgFile()
          },
          {
            id: 'load-clipboard',
            title: t('actionLoadClipboard'),
            icon: Icon.Clipboard,
            onAction: () => void handleLoadClipboard()
          }
        ]
      }}
      actions={
        <ActionPanel>
          <Action title={t('actionPickSvgFile')} icon={Icon.Folder} onAction={() => void handlePickSvgFile()} />
          <Action title={t('actionLoadFromClipboard')} icon={Icon.Clipboard} onAction={() => void handleLoadClipboard()} />
          <Action
            title={t('actionEditSource')}
            icon={Icon.Code}
            onAction={editSource}
            shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
          />
        </ActionPanel>
      }
    >
      {!result && (
        <List.EmptyView
          icon={svgState.status === 'error' ? Icon.ExclamationMark : Icon.Code}
          title={svgState.status === 'error' ? t('emptyErrorTitle') : t('emptyReadyTitle')}
          description={svgState.status === 'error' ? svgState.error : t('emptyReadyDetail')}
        />
      )}

      {result && (filteredExports.length > 0 || showPngItem) && (
        <List.Section title={t('sectionExports')}>
          {filteredExports.map(item => (
            <List.Item
              key={item.id}
              id={item.id}
              title={item.title}
              subtitle={item.subtitle}
              icon={item.icon}
              accessories={[{ text: item.accessory }]}
              detail={
                <List.Item.Detail
                  markdown={`${previewImage(previewDataUri)}${warningBlock}${codeBlock(item.content, item.language)}`}
                  metadata={renderMetadata()}
                />
              }
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard title={t('actionCopyPrefix', { title: item.title })} content={item.content} />
                  <Action
                    title={t('actionSaveAsFile')}
                    icon={Icon.Download}
                    shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
                    onAction={() => void handleSaveTextArtifact(item.content, item.saveName, item.saveTitle, item.saveFilter)}
                  />
                  {item.id === 'uri' && (
                    <Action.CopyToClipboard title={t('actionCopyBase64Uri')} content={result.base64DataUri} />
                  )}
                  {renderSharedOptionsMenu()}
                </ActionPanel>
              }
            />
          ))}

          {showPngItem && (
            <List.Item
              id="png"
              title={pngTitle}
              subtitle={pngSub}
              icon={Icon.Image}
              accessories={[{ text: '.png' }]}
              detail={
                <List.Item.Detail
                  markdown={`${previewImage(previewDataUri)}${warningBlock}${t('pngPreviewDetail', {
                    scale: pngScale,
                    width: pngOutWidth,
                    height: pngOutHeight,
                    modEnter: modEnterLabel()
                  })}`}
                  metadata={renderMetadata()}
                />
              }
              actions={
                <ActionPanel>
                  <Action
                    title={t('actionCopyPngImage', { scale: pngScale })}
                    icon={Icon.Image}
                    onAction={() => void handleCopyPng(pngScale)}
                  />
                  <Action
                    title={t('actionSavePngFile', { scale: pngScale })}
                    icon={Icon.Download}
                    shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
                    onAction={() => void handleSavePng(pngScale)}
                  />
                  <Action
                    title={t('actionCopyPngDataUrl', { scale: pngScale })}
                    icon={Icon.Clipboard}
                    onAction={() => void handleCopyPngDataUrl(pngScale)}
                  />
                  {renderSharedOptionsMenu()}
                </ActionPanel>
              }
            />
          )}
        </List.Section>
      )}

      {result && optionItems.length > 0 && (
        <List.Section title={t('sectionOptions')}>
          {optionItems.map(opt => (
            <List.Item
              key={opt.id}
              id={opt.id}
              title={opt.title}
              subtitle={opt.subtitle}
              icon={opt.icon}
              detail={
                <List.Item.Detail
                  markdown={`${previewImage(previewDataUri)}${warningBlock}${codeBlock(result.optimizedSvg, 'xml')}`}
                  metadata={renderMetadata()}
                />
              }
              actions={
                <ActionPanel>
                  <Action title={opt.title} icon={opt.icon} onAction={opt.onAction} />
                  {renderSharedOptionsMenu()}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  )
}

export default SvgIconStudioCommand
