import React, {
  Action,
  ActionPanel,
  Clipboard,
  Form,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useNavigation,
  useRef,
  useState
} from '@ztools/declarative-ui'
import { resolveErrorMessage } from './error-i18n.js'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import { t } from './i18n.js'
import {
  isValidMarkdownBytes,
  markdownToPlainText,
  prepareSafePreviewMarkdown
} from './markdown-analyzer.js'
import { SuperMarkdownService, buildVirtualDocument } from './markdown-service.js'
import type {
  ExportedDocxInfo,
  LoadedMarkdownDoc,
  MarkdownDocSource,
  MarkdownExportOptions,
  MarkdownFontSize,
  MarkdownPreset,
  MarkdownViewMode,
  OutlineHeading
} from './types.js'

export * from './types.js'
export * from './markdown-analyzer.js'
export * from './markdown-service.js'

const PRESET_ORDER: readonly MarkdownPreset[] = ['business', 'official', 'academic']
const FONT_SIZE_ORDER: readonly MarkdownFontSize[] = ['size-3', 'size-s4', 'size-5']
const FAST_OFFICIAL_OPTIONS: MarkdownExportOptions = {
  preset: 'official',
  fontSize: 'size-3',
  firstLineIndent: true
}

function presetLabel(preset: MarkdownPreset): string {
  if (preset === 'official') return t('presetOfficial')
  if (preset === 'academic') return t('presetAcademic')
  return t('presetBusiness')
}

function fontSizeLabel(fontSize: MarkdownFontSize): string {
  if (fontSize === 'size-3') return t('fontSize3')
  if (fontSize === 'size-5') return t('fontSize5')
  return t('fontSizeS4')
}

function indentLabel(enabled: boolean): string {
  return enabled ? t('indentOn') : t('indentOff')
}

function sourceLabel(source: MarkdownDocSource): string {
  if (source === 'clipboard') return t('sourceClipboard')
  if (source === 'manual') return t('sourceManual')
  return t('sourceFile')
}

function defaultExportOptions(preset: MarkdownPreset): MarkdownExportOptions {
  if (preset === 'official') {
    return { preset: 'official', fontSize: 'size-3', firstLineIndent: true }
  }
  if (preset === 'academic') {
    return { preset: 'academic', fontSize: 'size-5', firstLineIndent: false }
  }
  return { preset: 'business', fontSize: 'size-s4', firstLineIndent: false }
}

function headingIndentPrefix(level: number): string {
  return level > 1 ? `${'  '.repeat(Math.min(level - 1, 4))}H${level} ` : 'H1 '
}

interface MarkdownEditorFormProps {
  readonly initial: string
  readonly onApply: (markdown: string, isAlive: () => boolean) => Promise<boolean>
}

/** 内联 Markdown 编辑与新建表单（带卸载保护与并发提交锁） */
function MarkdownEditorForm({ initial, onApply }: MarkdownEditorFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const aliveRef = useRef(true)
  const submittingRef = useRef(false)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const handleSubmit = async () => {
    if (submittingRef.current || !aliveRef.current) return
    if (!isValidMarkdownBytes(text)) {
      setError(t('errInvalidMarkdown'))
      return
    }
    submittingRef.current = true
    setBusy(true)
    setError('')
    try {
      const applied = await onApply(text, () => aliveRef.current)
      if (applied && aliveRef.current) {
        pop()
      }
    } catch (err) {
      if (aliveRef.current) {
        setError(resolveErrorMessage(err, t('errOperationFailed')))
      }
    } finally {
      submittingRef.current = false
      if (aliveRef.current) {
        setBusy(false)
      }
    }
  }

  return (
    <Form
      navigationTitle={t('formNavTitle')}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('formSubmitTitle')} onSubmit={() => void handleSubmit()} />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="markdown"
        title={t('formFieldTitle')}
        value={text}
        autoFocus
        onChange={(value) => {
          setText(value)
          if (error) setError('')
        }}
        placeholder={t('formFieldPlaceholder')}
      />
      <Form.Description title={t('formDescTitle')} text={error || t('formDescHelp')} />
    </Form>
  )
}

export interface SuperMarkdownCommandProps {
  readonly autoClipboardCopy?: boolean
}

export default function SuperMarkdownCommand({ autoClipboardCopy = false }: SuperMarkdownCommandProps = {}) {
  useLocale()
  const { push } = useNavigation()
  const serviceRef = useRef<SuperMarkdownService | null>(null)
  if (!serviceRef.current) {
    serviceRef.current = new SuperMarkdownService()
  }
  const mountedRef = useRef(true)
  const autoRunDoneRef = useRef(false)

  const [docs, setDocs] = useState<readonly LoadedMarkdownDoc[]>([])
  const [activeDocId, setActiveDocId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<MarkdownViewMode>('documents')
  const [query, setQuery] = useState('')
  const [exportOptions, setExportOptions] = useState<MarkdownExportOptions>(() => defaultExportOptions('business'))
  const [lastExported, setLastExported] = useState<ExportedDocxInfo | null>(null)
  const [busy, setBusy] = useState(false)

  const exportOptionsRef = useRef(exportOptions)
  exportOptionsRef.current = exportOptions

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId) ?? docs[0] ?? null,
    [docs, activeDocId]
  )

  const upsertDocuments = (incoming: readonly LoadedMarkdownDoc[]) => {
    if (incoming.length === 0) return
    setDocs((prev) => {
      const map = new Map<string, LoadedMarkdownDoc>()
      for (const item of prev) map.set(item.id, item)
      for (const item of incoming) map.set(item.id, item)
      return [...map.values()].sort((a, b) => b.loadedAt - a.loadedAt)
    })
    setActiveDocId(incoming[0]!.id)
  }

  useEffect(() => {
    mountedRef.current = true
    if (autoClipboardCopy && !autoRunDoneRef.current) {
      autoRunDoneRef.current = true
      void (async () => {
        setBusy(true)
        try {
          const markdown = await serviceRef.current!.readClipboardMarkdown()
          if (!mountedRef.current) return
          const doc = buildVirtualDocument('clipboard', markdown, t('sourceClipboard'))
          upsertDocuments([doc])
          setViewMode('documents')
          setExportOptions(FAST_OFFICIAL_OPTIONS)
          exportOptionsRef.current = FAST_OFFICIAL_OPTIONS
          await serviceRef.current!.copyRichText(markdown, FAST_OFFICIAL_OPTIONS)
          if (!mountedRef.current) return
          await showToast({
            style: Toast.Style.Success,
            title: t('fastCopiedToast')
          })
        } catch (err) {
          if (!mountedRef.current) return
          await showToast({
            style: Toast.Style.Failure,
            title: t('opFailedTitle'),
            message: resolveErrorMessage(err, t('errOperationFailed'))
          })
        } finally {
          if (mountedRef.current) setBusy(false)
        }
      })()
    }
    return () => {
      mountedRef.current = false
      void serviceRef.current?.cancelActive()
    }
  }, [autoClipboardCopy])

  const loadFilePaths = async (paths: readonly string[]) => {
    if (paths.length === 0) return
    setBusy(true)
    const loaded: LoadedMarkdownDoc[] = []
    let skipped = 0
    let lastErr: unknown = null

    try {
      for (const filePath of paths) {
        try {
          const doc = await serviceRef.current!.readDocument(filePath)
          loaded.push(doc)
        } catch (err) {
          skipped += 1
          lastErr = err
        }
      }
      if (!mountedRef.current) return
      if (loaded.length > 0) {
        upsertDocuments(loaded)
        setViewMode('documents')
        if (skipped > 0) {
          await showToast({
            style: Toast.Style.Success,
            title: t('folderPartialSkippedToast', { loaded: loaded.length, skipped })
          })
        } else if (loaded.length === 1) {
          await showToast({
            style: Toast.Style.Success,
            title: t('loadedFileToast', { name: loaded[0]!.name })
          })
        } else {
          await showToast({
            style: Toast.Style.Success,
            title: t('loadedFolderToast', { count: loaded.length })
          })
        }
      } else if (lastErr) {
        await showToast({
          style: Toast.Style.Failure,
          title: t('opFailedTitle'),
          message: resolveErrorMessage(lastErr, t('errOperationFailed'))
        })
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleOpenFiles = async () => {
    try {
      const paths = await serviceRef.current!.pickMarkdownFiles()
      if (!mountedRef.current) return
      if (paths.length > 0) {
        await loadFilePaths(paths)
      }
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    }
  }

  const handleOpenFolder = async () => {
    setBusy(true)
    try {
      const folder = await serviceRef.current!.pickMarkdownFolder()
      if (!folder || !mountedRef.current) return
      const files = await serviceRef.current!.listMarkdownFilesInFolder(folder)
      if (!mountedRef.current) return
      if (files.length === 0) {
        await showToast({ style: Toast.Style.Failure, title: t('folderNoMarkdownToast') })
        return
      }
      await loadFilePaths(files)
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleReadClipboard = async () => {
    setBusy(true)
    try {
      const markdown = await serviceRef.current!.readClipboardMarkdown()
      if (!mountedRef.current) return
      const doc = buildVirtualDocument('clipboard', markdown, t('sourceClipboard'))
      upsertDocuments([doc])
      setViewMode('documents')
      await showToast({
        style: Toast.Style.Success,
        title: t('loadedClipboardToast', { title: doc.title })
      })
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handlePasteMarkdownText = async (pastedText: string) => {
    if (!isValidMarkdownBytes(pastedText)) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: t('errInvalidMarkdown')
      })
      return
    }
    const doc = buildVirtualDocument('clipboard', pastedText, t('sourceClipboard'))
    upsertDocuments([doc])
    setViewMode('documents')
    await showToast({
      style: Toast.Style.Success,
      title: t('loadedClipboardToast', { title: doc.title })
    })
  }

  const handleOpenEditor = (initial = '', editDoc?: LoadedMarkdownDoc) => {
    const idOverride = editDoc && editDoc.source === 'manual' ? editDoc.id : undefined
    push(
      <MarkdownEditorForm
        initial={initial}
        onApply={async (markdown, isFormAlive) => {
          if (!mountedRef.current || !isFormAlive()) return false
          const doc = buildVirtualDocument('manual', markdown, t('sourceManual'), idOverride)
          upsertDocuments([doc])
          setViewMode('documents')
          setQuery('')
          await showToast({
            style: Toast.Style.Success,
            title: t('loadedManualToast', { title: doc.title })
          })
          return true
        }}
      />
    )
  }

  const handleCopyPlainText = async (markdown: string) => {
    try {
      const plain = markdownToPlainText(markdown)
      await Clipboard.copy(plain)
      if (!mountedRef.current) return
      await showToast({ style: Toast.Style.Success, title: t('copiedPlainToast') })
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    }
  }

  const handleCopyRichText = async (markdown: string) => {
    setBusy(true)
    const options = exportOptionsRef.current
    try {
      await serviceRef.current!.copyRichText(markdown, options)
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Success,
        title: t('copiedRichToast', { preset: presetLabel(options.preset) })
      })
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleExportDocx = async (doc: LoadedMarkdownDoc) => {
    setBusy(true)
    const options = exportOptionsRef.current
    try {
      const result = await serviceRef.current!.exportDocx(doc, options)
      if (!mountedRef.current) return
      if (result) {
        setLastExported(result)
        await showToast({
          style: Toast.Style.Success,
          title: t('exportedDocxToast', { name: result.name })
        })
      }
    } catch (err) {
      if (!mountedRef.current) return
      await showToast({
        style: Toast.Style.Failure,
        title: t('opFailedTitle'),
        message: resolveErrorMessage(err, t('errOperationFailed'))
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const handleCyclePreset = async () => {
    const current = exportOptionsRef.current
    const nextPreset = PRESET_ORDER[(PRESET_ORDER.indexOf(current.preset) + 1) % PRESET_ORDER.length]!
    const nextOptions = defaultExportOptions(nextPreset)
    setExportOptions(nextOptions)
    exportOptionsRef.current = nextOptions
    await showToast({
      style: Toast.Style.Success,
      title: t('presetSwitchedToast', { preset: presetLabel(nextPreset) })
    })
  }

  const handleCycleFontSize = async () => {
    const current = exportOptionsRef.current
    const nextFontSize = FONT_SIZE_ORDER[(FONT_SIZE_ORDER.indexOf(current.fontSize) + 1) % FONT_SIZE_ORDER.length]!
    const nextOptions: MarkdownExportOptions = { ...current, fontSize: nextFontSize }
    setExportOptions(nextOptions)
    exportOptionsRef.current = nextOptions
    await showToast({
      style: Toast.Style.Success,
      title: t('fontSizeSwitchedToast', { fontSize: fontSizeLabel(nextFontSize) })
    })
  }

  const handleToggleIndent = async () => {
    const current = exportOptionsRef.current
    const nextIndent = !current.firstLineIndent
    const nextOptions: MarkdownExportOptions = { ...current, firstLineIndent: nextIndent }
    setExportOptions(nextOptions)
    exportOptionsRef.current = nextOptions
    await showToast({
      style: Toast.Style.Success,
      title: t('indentToggledToast', { state: indentLabel(nextIndent) })
    })
  }

  const handleRemoveDoc = (docId: string) => {
    setDocs((prev) => {
      const next = prev.filter((item) => item.id !== docId)
      if (activeDocId === docId) {
        setActiveDocId(next[0]?.id ?? null)
      }
      if (next.length === 0) setViewMode('documents')
      return next
    })
  }

  const filteredDocs = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return docs
    return docs.filter((doc) =>
      `${doc.title} ${doc.name} ${doc.path} ${doc.markdown}`.toLowerCase().includes(q)
    )
  }, [docs, query])

  const filteredOutline = useMemo(() => {
    const headings = activeDoc?.outline ?? []
    const q = query.trim().toLowerCase()
    if (!q) return headings
    return headings.filter((h) => h.text.toLowerCase().includes(q))
  }, [activeDoc, query])

  const renderExportedSection = () =>
    lastExported ? (
      <ActionPanel.Section title={t('sectionExported')}>
        <Action.Open title={t('actionOpenExported')} target={lastExported.path} icon={Icon.Document} />
        <Action.ShowInFinder title={t('actionRevealExported')} path={lastExported.path} icon={Icon.Folder} />
        <Action.CopyToClipboard title={t('actionCopyExportedPath')} content={lastExported.path} icon={Icon.Link} />
      </ActionPanel.Section>
    ) : null

  const renderFormattingSection = () => (
    <ActionPanel.Section title={t('sectionFormatting')}>
      <Action
        title={t('actionSwitchPreset', { preset: presetLabel(exportOptions.preset) })}
        icon={Icon.Gear}
        onAction={() => void handleCyclePreset()}
      />
      <Action
        title={t('actionSwitchFontSize', { fontSize: fontSizeLabel(exportOptions.fontSize) })}
        icon={Icon.Text}
        onAction={() => void handleCycleFontSize()}
      />
      <Action
        title={t('actionToggleIndent', { state: indentLabel(exportOptions.firstLineIndent) })}
        icon={Icon.List}
        onAction={() => void handleToggleIndent()}
      />
    </ActionPanel.Section>
  )

  const renderSourceActions = () => (
    <>
      <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={() => void handleReadClipboard()} />
      <Action title={t('actionInputMarkdown')} icon={Icon.Pencil} onAction={() => handleOpenEditor(query.trim())} />
      <Action title={t('openFileAction')} icon={Icon.Document} onAction={() => void handleOpenFiles()} />
      <Action title={t('openFolderAction')} icon={Icon.Folder} onAction={() => void handleOpenFolder()} />
    </>
  )

  const renderDocMetadata = (doc: LoadedMarkdownDoc, heading?: OutlineHeading) => (
    <List.Item.Detail.Metadata>
      <List.Item.Detail.Metadata.Label title={t('metaDocSource')} text={sourceLabel(doc.source)} />
      <List.Item.Detail.Metadata.Label title={t('metaWords')} text={t('wordsUnit', { count: doc.stats.words })} />
      <List.Item.Detail.Metadata.Label title={t('metaCharacters')} text={String(doc.stats.characters)} />
      <List.Item.Detail.Metadata.Label
        title={t('metaReadingTime')}
        text={t('readMinutesUnit', { minutes: doc.stats.readingMinutes })}
      />
      <List.Item.Detail.Metadata.Label
        title={t('metaHeadings')}
        text={t('headingsUnit', { count: doc.stats.headings })}
      />
      <List.Item.Detail.Metadata.Label
        title={t('metaCodeAndMath')}
        text={`${doc.stats.codeBlocks} / ${doc.stats.mathBlocks}`}
      />
      <List.Item.Detail.Metadata.Label title={t('metaExportPreset')} text={presetLabel(exportOptions.preset)} />
      <List.Item.Detail.Metadata.Label title={t('metaFontSize')} text={fontSizeLabel(exportOptions.fontSize)} />
      <List.Item.Detail.Metadata.Label
        title={t('metaFirstLineIndent')}
        text={indentLabel(exportOptions.firstLineIndent)}
      />
      {lastExported && (
        <List.Item.Detail.Metadata.Label
          title={t('metaLastExported')}
          text={t('exportedSizeInfo', {
            name: lastExported.name,
            sizeKb: (lastExported.size / 1024).toFixed(1)
          })}
        />
      )}
      {heading && (
        <List.Item.Detail.Metadata.Label title={t('metaLineNumber')} text={`L${heading.lineNumber}`} />
      )}
    </List.Item.Detail.Metadata>
  )

  const summaryText =
    docs.length === 0
      ? t('summaryEmpty')
      : viewMode === 'outline' && activeDoc
        ? t('summaryOutline', { title: activeDoc.title, count: activeDoc.outline.length })
        : t('summaryDocuments', { count: filteredDocs.length, preset: presetLabel(exportOptions.preset) })

  const supportsDrop = isDeclarativeFileInputSupported()

  return (
    <List
      isShowingDetail={docs.length > 0}
      isLoading={busy}
      navigationTitle={t('navTitle')}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder={
        viewMode === 'outline' ? t('searchOutlinePlaceholder') : t('searchDocumentsPlaceholder')
      }
      onSelectionChange={(selectedId) => {
        if (viewMode === 'documents' && selectedId && docs.some((d) => d.id === selectedId)) {
          setActiveDocId(selectedId)
        }
      }}
      searchBarAccessory={
        <List.Dropdown
          value={viewMode}
          onChange={(val) => {
            setViewMode(val as MarkdownViewMode)
            setQuery('')
          }}
          tooltip={t('modeTooltip')}
        >
          <List.Dropdown.Item title={t('modeDocuments')} value="documents" />
          <List.Dropdown.Item title={t('modeOutline')} value="outline" />
        </List.Dropdown>
      }
      filterBar={{
        summaryText,
        actions: [
          {
            id: 'open-file',
            title: t('openFileAction'),
            icon: Icon.Document,
            onAction: () => void handleOpenFiles()
          },
          {
            id: 'open-folder',
            title: t('openFolderAction'),
            icon: Icon.Folder,
            onAction: () => void handleOpenFolder()
          }
        ]
      }}
      {...(supportsDrop
        ? {
            fileInput: {
              extensions: ['.md', '.markdown', '.txt'],
              allowDirectories: false,
              dropTitle: t('dropTitle'),
              dropSubtitle: t('dropSubtitle'),
              onTextPaste: (pastedText: string) => {
                void handlePasteMarkdownText(pastedText)
                return true
              }
            },
            onFileInput: (payload: { files: string[] }) => {
              const matched = (payload.files ?? []).filter((f) => /\.(?:md|markdown|txt)$/i.test(f))
              if (matched.length === 0) {
                void showToast({ style: Toast.Style.Failure, title: t('opFailedTitle'), message: t('errDropMarkdown') })
                return
              }
              void loadFilePaths(matched)
            }
          }
        : {})}
    >
      {docs.length === 0 && (
        <List.Item
          id="empty-docs"
          title={t('emptyTitle')}
          subtitle={t('emptySubtitle')}
          icon={Icon.Document}
          actions={
            <ActionPanel>
              <Action title={t('openFileAction')} icon={Icon.Document} onAction={() => void handleOpenFiles()} />
              <Action title={t('openFolderAction')} icon={Icon.Folder} onAction={() => void handleOpenFolder()} />
              <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={() => void handleReadClipboard()} />
              <Action title={t('actionInputMarkdown')} icon={Icon.Pencil} onAction={() => handleOpenEditor(query.trim())} />
            </ActionPanel>
          }
        />
      )}

      {docs.length > 0 && viewMode === 'documents' && filteredDocs.map((doc) => (
        <List.Item
          key={doc.id}
          id={doc.id}
          title={doc.title}
          subtitle={doc.name}
          icon={Icon.Document}
          accessories={[
            { text: t('wordsUnit', { count: doc.stats.words }) },
            { tag: t('readMinutesUnit', { minutes: doc.stats.readingMinutes }) }
          ]}
          detail={
            <List.Item.Detail
              markdown={prepareSafePreviewMarkdown(doc.markdown)}
              metadata={renderDocMetadata(doc)}
            />
          }
          actions={
            <ActionPanel>
              <Action
                title={t('actionViewOutline')}
                icon={Icon.List}
                onAction={() => {
                  setActiveDocId(doc.id)
                  setViewMode('outline')
                  setQuery('')
                }}
              />
              <Action
                title={t('actionCopyRichText')}
                icon={Icon.CopyClipboard}
                shortcut={{ modifiers: ['cmd'], key: 'enter' }}
                onAction={() => void handleCopyRichText(doc.markdown)}
              />
              <Action
                title={t('actionCopyPlainText')}
                icon={Icon.Text}
                onAction={() => void handleCopyPlainText(doc.markdown)}
              />
              <Action
                title={t('actionExportDocx')}
                icon={Icon.Download}
                onAction={() => void handleExportDocx(doc)}
              />
              {renderExportedSection()}
              {renderFormattingSection()}
              <ActionPanel.Section title={t('sectionDocument')}>
                <Action
                  title={t('actionEditMarkdown')}
                  icon={Icon.Pencil}
                  onAction={() => handleOpenEditor(doc.markdown, doc)}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyRawMarkdown')}
                  content={doc.markdown}
                  icon={Icon.Code}
                />
                {renderSourceActions()}
                {doc.source === 'file' && doc.path && (
                  <Action
                    title={t('actionReloadDoc')}
                    icon={Icon.ArrowClockwise}
                    onAction={() => void loadFilePaths([doc.path])}
                  />
                )}
                <Action
                  title={t('actionRemoveDoc')}
                  icon={Icon.Trash}
                  style="destructive"
                  onAction={() => handleRemoveDoc(doc.id)}
                />
              </ActionPanel.Section>
            </ActionPanel>
          }
        />
      ))}

      {docs.length > 0 && viewMode === 'documents' && filteredDocs.length === 0 && (
        <List.Item
          id="empty-search"
          title={t('emptyNoMatchTitle')}
          subtitle={t('emptyNoMatchSubtitle')}
          icon={Icon.MagnifyingGlass}
          actions={
            <ActionPanel>
              {renderSourceActions()}
            </ActionPanel>
          }
        />
      )}

      {docs.length > 0 && viewMode === 'outline' && activeDoc && filteredOutline.map((heading) => (
        <List.Item
          key={heading.id}
          id={heading.id}
          title={`${headingIndentPrefix(heading.level)}${heading.text}`}
          subtitle={`L${heading.lineNumber}`}
          icon={Icon.List}
          detail={
            <List.Item.Detail
              markdown={prepareSafePreviewMarkdown(heading.sectionMarkdown)}
              metadata={renderDocMetadata(activeDoc, heading)}
            />
          }
          actions={
            <ActionPanel>
              <Action
                title={t('actionCopySectionMarkdown')}
                icon={Icon.CopyClipboard}
                onAction={() => {
                  void Clipboard.copy(heading.sectionMarkdown).then(() =>
                    showToast({ style: Toast.Style.Success, title: t('copiedPlainToast') })
                  )
                }}
              />
              <Action
                title={t('actionCopyRichText')}
                icon={Icon.Text}
                shortcut={{ modifiers: ['cmd'], key: 'enter' }}
                onAction={() => void handleCopyRichText(heading.sectionMarkdown)}
              />
              <Action
                title={t('actionExportDocx')}
                icon={Icon.Download}
                onAction={() => void handleExportDocx(activeDoc)}
              />
              <Action
                title={t('actionBackToDocuments')}
                icon={Icon.ArrowLeft}
                onAction={() => {
                  setViewMode('documents')
                  setQuery('')
                }}
              />
              {renderExportedSection()}
              {renderFormattingSection()}
            </ActionPanel>
          }
        />
      ))}

      {docs.length > 0 && viewMode === 'outline' && (!activeDoc || filteredOutline.length === 0) && (
        <List.Item
          id="empty-outline"
          title={t('emptyNoHeadingsTitle')}
          subtitle={t('emptyNoHeadingsSubtitle')}
          icon={Icon.List}
          actions={
            <ActionPanel>
              <Action
                title={t('actionBackToDocuments')}
                icon={Icon.ArrowLeft}
                onAction={() => setViewMode('documents')}
              />
            </ActionPanel>
          }
        />
      )}
    </List>
  )
}

export const commands = {
  'markdown-workbench': () => <SuperMarkdownCommand />,
  'markdown-clipboard-fast': () => <SuperMarkdownCommand autoClipboardCopy />
}
