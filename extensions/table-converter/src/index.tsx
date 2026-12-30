import React, {
  Action,
  ActionPanel,
  Clipboard,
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
import {
  buildAllConversionTargets,
  detectAndParse,
  fencedPreview,
  sqlDialectLabel,
  transposeGrid
} from './table-service.js'
import { pickTableFileFromHost, readTableFileFromHost, saveTableFileToHost } from './host-io.js'
import { TableInputForm } from './input-form.js'
import { createCompatFileInputProps } from './host-compat.js'
import type {
  ConversionTargetId,
  DelimiterOption,
  DetectedSourceFormat,
  SourceFormat,
  SqlDialect,
  TableConversionTarget
} from './types.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './table-service.js'

const SUPPORTED_EXTENSIONS = ['.csv', '.tsv', '.json', '.md', '.sql', '.txt']

function extractBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] || filePath
}

function buildDefaultSaveName(sourceFileName: string, extension: string): string {
  if (!sourceFileName) return `table${extension}`
  const stem = sourceFileName.replace(/\.[^.\\/]+$/, '') || 'table'
  return `${stem}${extension}`
}

function saveDialogFilterForTarget(id: ConversionTargetId): string {
  switch (id) {
    case 'markdown': return t('dialogFilterMd')
    case 'tsv': return t('dialogFilterTsv')
    case 'json': return t('dialogFilterJson')
    case 'sql': return t('dialogFilterSql')
    case 'csv': return t('dialogFilterCsv')
    case 'html': return t('dialogFilterHtml')
  }
}

function describeDetectedSource(format?: DetectedSourceFormat, delimiter?: ',' | '\t' | ';' | '|'): string {
  switch (format) {
    case 'csv':
      if (delimiter === ';') return t('srcDescCsvSemicolon')
      if (delimiter === '|') return t('srcDescCsvPipe')
      return t('srcDescCsvComma')
    case 'tsv': return t('srcDescTsv')
    case 'json': return t('srcDescJson')
    case 'markdown': return t('srcDescMarkdown')
    case 'html': return t('srcDescHtml')
    case 'sql': return t('srcDescSql')
    default: return ''
  }
}

export interface TableConverterCommandProps {
  featureCode?: string
  initialRawText?: string
  initialHeaderMode?: 'first-row-header' | 'no-header'
  initialSqlTableName?: string
  initialSourceFormat?: SourceFormat
  initialSqlDialect?: SqlDialect
  initialSqlIncludeDdl?: boolean
}

/** 空状态说明：按入口写明目标，没有专门入口时列出全部输出格式 */
export function featureGoal(featureCode?: string): string {
  switch (featureCode) {
    case 'table-to-markdown': return t('goalMarkdown')
    case 'table-to-json': return t('goalJson')
    case 'table-to-sql': return t('goalSql')
    default: return t('goalDefault')
  }
}

export function TableConverterCommand(props: TableConverterCommandProps = {}) {
  const locale = useLocale()
  const [rawText, setRawText] = useState(props.initialRawText ?? '')
  const [sourceFileName, setSourceFileName] = useState('')
  const [headerMode, setHeaderMode] = useState<'first-row-header' | 'no-header'>(props.initialHeaderMode ?? 'first-row-header')
  const [sqlTableName, setSqlTableName] = useState(props.initialSqlTableName ?? 'my_table')
  const [sqlDialect, setSqlDialect] = useState<SqlDialect>(props.initialSqlDialect ?? 'sqlite')
  const [sqlIncludeDdl, setSqlIncludeDdl] = useState(props.initialSqlIncludeDdl ?? false)
  const [csvBom, setCsvBom] = useState(true)
  const [jsonPretty, setJsonPretty] = useState(true)
  const [markdownRendered, setMarkdownRendered] = useState(false)
  const [transpose, setTranspose] = useState(false)
  const [source, setSource] = useState<SourceFormat>(props.initialSourceFormat ?? 'auto')
  const [delimiter, setDelimiter] = useState<DelimiterOption>('auto')
  const [searchText, setSearchText] = useState('')
  const [isReading, setIsReading] = useState(false)
  const [readErrorKey, setReadErrorKey] = useState<'' | 'clipboard' | 'file'>('')
  const generation = useRef(0)
  const alive = useRef(true)
  const { push } = useNavigation()

  useEffect(() => () => {
    alive.current = false
    generation.current++
  }, [])

  const loadFileFromPath = async (targetPath: string) => {
    const trimmed = targetPath.trim()
    if (!trimmed) return
    const request = ++generation.current
    setIsReading(true)
    setReadErrorKey('')
    try {
      const content = await readTableFileFromHost(trimmed)
      if (!alive.current || request !== generation.current) return
      setSource('auto')
      setDelimiter('auto')
      setSourceFileName(extractBaseName(trimmed))
      setRawText(content)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setReadErrorKey('file')
      await showToast({ style: Toast.Style.Failure, title: t('toastFileReadFailed'), message })
    } finally {
      if (alive.current && request === generation.current) setIsReading(false)
    }
  }

  const handlePickFile = async () => {
    const request = ++generation.current
    setReadErrorKey('')
    try {
      const picked = await pickTableFileFromHost()
      if (!alive.current || request !== generation.current || picked.canceled || !picked.filePath) return
      await loadFileFromPath(picked.filePath)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setReadErrorKey('file')
      await showToast({ style: Toast.Style.Failure, title: t('toastFileReadFailed'), message })
    }
  }

  const handleReadClipboard = async () => {
    const request = ++generation.current
    setIsReading(true)
    setReadErrorKey('')
    try {
      const text = await Clipboard.readText()
      if (!alive.current || request !== generation.current) return
      setSourceFileName('')
      setRawText(text ?? '')
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setReadErrorKey('clipboard')
      await showToast({ style: Toast.Style.Failure, title: t('toastClipboardReadFailed'), message })
    } finally {
      if (alive.current && request === generation.current) setIsReading(false)
    }
  }

  const handleSaveTarget = async (target: TableConversionTarget) => {
    try {
      const defaultName = buildDefaultSaveName(sourceFileName, target.fileExtension)
      const filters = saveDialogFilterForTarget(target.id)
      const saved = await saveTableFileToHost(target.fullText, defaultName, filters)
      if (!alive.current || saved.canceled || !saved.filePath) return
      await showToast({
        style: Toast.Style.Success,
        title: t('toastSavedFile'),
        message: extractBaseName(saved.filePath)
      })
    } catch (error) {
      if (!alive.current) return
      const message = error instanceof Error ? error.message : String(error)
      await showToast({ style: Toast.Style.Failure, title: t('toastSaveFileFailed'), message })
    }
  }

  useEffect(() => {
    if (props.initialRawText === undefined) void handleReadClipboard()
  }, [props.featureCode])

  const result = useMemo(() => {
    try {
      const parsed = detectAndParse(rawText, headerMode === 'first-row-header', source, delimiter)
      if (parsed.format === 'empty' || parsed.format === 'unrecognized') {
        return { parsed, activeGrid: null, targets: [] as TableConversionTarget[], error: '' }
      }
      const activeGrid = transpose ? transposeGrid(parsed.grid) : parsed.grid
      const targets = buildAllConversionTargets(activeGrid, {
        sqlTableName,
        sqlDialect,
        sqlIncludeDdl,
        csvBom,
        jsonPretty
      })
      return { parsed, activeGrid, targets, error: '' }
    } catch (error) {
      return {
        parsed: null,
        activeGrid: null,
        targets: [] as TableConversionTarget[],
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }, [rawText, headerMode, source, delimiter, sqlTableName, sqlDialect, sqlIncludeDdl, csvBom, jsonPretty, transpose, locale])

  const query = searchText.trim().toLowerCase()
  // 说明里也可能提到其他格式，精确格式名应优先于入口命令的默认顺序。
  const preferred = result.targets.find(target => target.id === query)?.id ?? props.featureCode?.replace('table-to-', '')
  const targets = result.targets
    .filter(target => [target.id, target.title, target.subtitle, target.badge].some(text =>
      text.toLowerCase().includes(query)
    ))
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))

  const grid = result.activeGrid
  const summary = result.error
    ? t('summaryParseError')
    : result.parsed?.format === 'empty'
      ? ''
      : result.parsed?.format === 'unrecognized'
        ? t('summaryUnrecognized')
        : sourceFileName
          ? t('summaryFromFile', { fileName: sourceFileName, rows: grid?.rows.length ?? 0, cols: grid?.headers.length ?? 0 })
          : t('summaryDimensions', { format: result.parsed?.format.toUpperCase() ?? '', rows: grid?.rows.length ?? 0, cols: grid?.headers.length ?? 0 })

  const readError = readErrorKey === 'clipboard'
    ? t('errClipboardReadBanner')
    : readErrorKey === 'file'
      ? t('errFileReadBanner')
      : ''

  const editInput = () => {
    generation.current++
    setIsReading(false)
    push(
      <TableInputForm
        initial={{ text: rawText, source, delimiter, sqlTableName, sqlDialect, sqlIncludeDdl }}
        hasHeader={headerMode === 'first-row-header'}
        onApply={value => {
          if (!alive.current) return
          generation.current++
          setRawText(value.text)
          setSource(value.source)
          setDelimiter(value.delimiter)
          setSqlTableName(value.sqlTableName)
          setSqlDialect(value.sqlDialect)
          setSqlIncludeDdl(value.sqlIncludeDdl)
          setSourceFileName('')
          setReadErrorKey('')
        }}
      />
    )
  }

  const goal = featureGoal(props.featureCode)
  const inputActions = (
    <ActionPanel>
      <Action title={t('actionPickFile')} icon={Icon.Folder} onAction={handlePickFile} />
      <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={handleReadClipboard} />
      <Action title={t('actionEditInput')} icon={Icon.Pencil} onAction={editInput} />
    </ActionPanel>
  )

  const fileInputProps = createCompatFileInputProps(
    async (files) => {
      const targetPath = files[0]?.trim()
      if (!targetPath) return
      await loadFileFromPath(targetPath)
    },
    {
      extensions: SUPPORTED_EXTENSIONS,
      onTextPaste: (text) => {
        if (!alive.current || !text) return
        generation.current++
        setIsReading(false)
        setReadErrorKey('')
        setSourceFileName('')
        setRawText(text)
      }
    }
  )

  const formatTargetOptions = (target: TableConversionTarget): string => {
    const items = [t('metaOptTranspose', { state: transpose ? t('metaStateOn') : t('metaStateOff') })]
    if (target.id === 'markdown') {
      items.push(markdownRendered ? t('metaOptPreviewRendered') : t('metaOptPreviewSource'))
    } else if (target.id === 'csv') {
      items.push(t('metaOptBom', { state: csvBom ? t('metaStateOn') : t('metaStateOff') }))
    } else if (target.id === 'sql') {
      items.push(sqlDialectLabel(sqlDialect))
      items.push(t('metaOptDdl', { state: sqlIncludeDdl ? t('metaStateOn') : t('metaStateOff') }))
    } else if (target.id === 'json') {
      items.push(jsonPretty ? t('metaOptJsonPretty') : t('metaOptJsonCompact'))
    }
    return items.join(' · ')
  }

  const sourceDesc = describeDetectedSource(result.parsed?.format, result.parsed?.delimiter)

  return (
    <List
      {...fileInputProps}
      navigationTitle={t('navTitle')}
      isLoading={isReading}
      isShowingDetail={targets.length > 0 || (!isReading && Boolean(result.error))}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('searchPlaceholder')}
      actions={inputActions}
      searchBarAccessory={
        <List.Dropdown
          value={headerMode}
          onChange={value => setHeaderMode(value as 'first-row-header' | 'no-header')}
          tooltip={t('headerModeTooltip')}
        >
          <List.Dropdown.Item title={t('headerFirstRow')} value="first-row-header" />
          <List.Dropdown.Item title={t('headerNoHeader')} value="no-header" />
        </List.Dropdown>
      }
      filterBar={{
        summaryText: readError || summary,
        actions: [
          { id: 'pick-file', title: t('actionPickFile'), icon: Icon.Folder, onAction: handlePickFile },
          { id: 'read-clipboard', title: t('actionReadClipboard'), icon: Icon.Clipboard, onAction: handleReadClipboard }
        ]
      }}
    >
      {!isReading && result.error ? (
        <List.Item
          id="parse-error"
          title={t('itemParseErrorTitle')}
          subtitle={t('itemParseErrorSub')}
          icon={Icon.ExclamationMark}
          actions={inputActions}
          detail={<List.Item.Detail markdown={fencedPreview(result.error, 'text')} />}
        />
      ) : null}

      {!isReading && !result.error && result.parsed?.format === 'unrecognized' ? (
        <List.EmptyView title={t('itemNotTableTitle')} description={goal} icon={Icon.Document} />
      ) : null}

      {!isReading && !result.error && result.parsed?.format !== 'unrecognized' && !targets.length ? (
        <List.EmptyView
          title={rawText ? t('itemNoMatchTitle') : t('itemWaitingTitle')}
          description={goal}
          icon={Icon.Document}
        />
      ) : null}

      {!isReading && targets.map(target => {
        const displayBadge = target.id === 'markdown'
          ? (markdownRendered ? t('targetMdBadgeRendered') : t('targetMdBadgeSource'))
          : target.badge
        const detailMarkdown = target.error
          ? fencedPreview(target.error, 'text')
          : target.id === 'markdown' && markdownRendered
            ? target.previewText
            : fencedPreview(target.previewText, target.language)

        return (
          <List.Item
            key={target.id}
            id={target.id}
            title={target.title}
            subtitle={target.subtitle}
            icon={Icon.Document}
            accessories={[{ tag: displayBadge }]}
            detail={
              <List.Item.Detail
                markdown={detailMarkdown}
                metadata={
                  <List.Item.Detail.Metadata>
                    {sourceDesc ? <List.Item.Detail.Metadata.Label title={t('metaSourceTitle')} text={sourceDesc} /> : null}
                    <List.Item.Detail.Metadata.Label
                      title={t('metaSizeTitle')}
                      text={t('metaSizeText', { rows: grid?.rows.length ?? 0, cols: grid?.headers.length ?? 0 })}
                    />
                    <List.Item.Detail.Metadata.Label title={t('metaCharsTitle')} text={String(target.fullText.length)} />
                    <List.Item.Detail.Metadata.Label title={t('metaTypesTitle')} text={target.typeSummary} />
                    <List.Item.Detail.Metadata.Label title={t('metaOptionsTitle')} text={formatTargetOptions(target)} />
                    {grid?.warnings?.map((warning, i) => (
                      <List.Item.Detail.Metadata.Label key={i} title={t('metaHeaderTitle')} text={warning} />
                    ))}
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              target.error ? inputActions : (
                <ActionPanel>
                  <ActionPanel.Section title={t('sectionOutputActions')}>
                    <Action.CopyToClipboard title={t('actionCopyResult')} content={target.fullText} icon={Icon.Clipboard} />
                    <Action.Paste
                      title={t('actionPasteResult')}
                      content={target.fullText}
                      icon={Icon.Text}
                      shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
                    />
                    <Action
                      title={t('actionSaveFile')}
                      icon={Icon.Download}
                      shortcut={{ modifiers: ['ctrl'], key: 's' }}
                      onAction={() => handleSaveTarget(target)}
                    />
                  </ActionPanel.Section>
                  <ActionPanel.Section title={t('sectionFormatOptions')}>
                    {target.id === 'sql' ? (
                      <ActionPanel.Submenu title={t('actionSqlDialectMenu')} icon={Icon.Code}>
                        {(['sqlite', 'mysql', 'postgresql'] as const).map(dialect => (
                          <Action
                            key={dialect}
                            title={t('actionSqlDialectOption', { dialect: sqlDialectLabel(dialect) })}
                            icon={sqlDialect === dialect ? Icon.CheckCircle : Icon.Circle}
                            onAction={() => setSqlDialect(dialect)}
                          />
                        ))}
                      </ActionPanel.Submenu>
                    ) : null}
                    {target.id === 'sql' ? (
                      <Action
                        title={t('actionToggleSqlDdl')}
                        icon={sqlIncludeDdl ? Icon.CheckCircle : Icon.Circle}
                        onAction={() => setSqlIncludeDdl(v => !v)}
                      />
                    ) : null}
                    {target.id === 'csv' ? (
                      <Action
                        title={t('actionToggleBom')}
                        icon={csvBom ? Icon.CheckCircle : Icon.Circle}
                        onAction={() => setCsvBom(v => !v)}
                      />
                    ) : null}
                    {target.id === 'markdown' ? (
                      <Action
                        title={t('actionToggleMdPreview')}
                        icon={Icon.Eye}
                        onAction={() => setMarkdownRendered(v => !v)}
                      />
                    ) : null}
                    {target.id === 'json' ? (
                      <Action
                        title={t('actionToggleJsonPretty')}
                        icon={Icon.Code}
                        onAction={() => setJsonPretty(v => !v)}
                      />
                    ) : null}
                    <Action
                      title={t('actionToggleTranspose')}
                      icon={Icon.RotateClockwise}
                      onAction={() => setTranspose(v => !v)}
                    />
                  </ActionPanel.Section>
                  <ActionPanel.Section title={t('sectionInputActions')}>
                    <Action title={t('actionPickFile')} icon={Icon.Folder} onAction={handlePickFile} />
                    <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={handleReadClipboard} />
                    <Action title={t('actionEditInput')} icon={Icon.Pencil} onAction={editInput} />
                  </ActionPanel.Section>
                </ActionPanel>
              )
            }
          />
        )
      })}
    </List>
  )
}

export const commands = {
  'table-auto': TableConverterCommand,
  'table-to-markdown': () => TableConverterCommand({ featureCode: 'table-to-markdown' }),
  'table-to-json': () => TableConverterCommand({ featureCode: 'table-to-json' }),
  'table-to-sql': () => TableConverterCommand({ featureCode: 'table-to-sql' })
}
export default TableConverterCommand
