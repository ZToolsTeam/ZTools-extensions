import React, {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Form,
  Icon,
  List,
  ToastStyle,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useNavigation,
  useRef,
  useState,
  type FileInputPayload,
} from '@ztools/declarative-ui'
import { pickTextFile, readTextFile, saveTextToFile } from './host.js'
import { t } from './i18n.js'
import {
  detectClipboardSqlHint,
  extractAndMergeMyBatisLogs,
  formatAndMinifySql,
  mergeMyBatisLog,
  parseDdlToEntities,
} from './sql-helper-service.js'
import type {
  ClipboardSqlHint,
  DdlCodegenOptions,
  DdlNamingStyle,
  SqlDialect,
  SqlFormatOptions,
  SqlHelperTab,
  SqlKeywordCase,
} from './types.js'
export * from './types.js'
export * from './sql-helper-service.js'

interface Source {
  text: string
  dialect: SqlDialect
  keywordCase: SqlKeywordCase
  indentWidth: 2 | 4
  namingStyle: DdlNamingStyle
  javaLombok: boolean
  javaMybatisPlus: boolean
  goGormTag: boolean
}

interface OutputItem {
  id: string
  title: string
  subtitle: string
  language: 'sql' | 'ts' | 'go' | 'java'
  content: string
  fileBaseName: string
  detailNote: string
  isError?: boolean
  section: 'primary' | 'secondary'
}

const DEFAULT_SOURCE: Source = {
  text: '',
  dialect: 'mysql',
  keywordCase: 'upper',
  indentWidth: 2,
  namingStyle: 'snake',
  javaLombok: false,
  javaMybatisPlus: false,
  goGormTag: true,
}

const DIALECT_ORDER: SqlDialect[] = ['mysql', 'postgresql', 'sqlite']
const KEYWORD_CASE_ORDER: SqlKeywordCase[] = ['upper', 'preserve', 'lower']

const getModes = (): Record<SqlHelperTab, string> => ({
  formatter: t('modeFormatter'),
  mybatis: t('modeMybatis'),
  ddl: t('modeDdl'),
})

const getDialectShortLabel = (dialect: SqlDialect): string =>
  dialect === 'postgresql'
    ? t('dialectShortPg')
    : dialect === 'sqlite'
    ? t('dialectShortSqlite')
    : t('dialectShortMysql')

const getKeywordCaseShortLabel = (keywordCase: SqlKeywordCase): string =>
  keywordCase === 'upper'
    ? t('keywordCaseShortUpper')
    : keywordCase === 'lower'
    ? t('keywordCaseShortLower')
    : t('keywordCaseShortPreserve')

const getGuides = (): Record<SqlHelperTab, { title: string; detail: string }> => ({
  formatter: { title: t('guideFormatterTitle'), detail: t('guideFormatterDetail') },
  mybatis: { title: t('guideMybatisTitle'), detail: t('guideMybatisDetail') },
  ddl: { title: t('guideDdlTitle'), detail: t('guideDdlDetail') },
})

function formatOptionsOf(source: Source): SqlFormatOptions {
  return { keywordCase: source.keywordCase, indentWidth: source.indentWidth }
}

function ddlOptionsOf(source: Source): DdlCodegenOptions {
  return {
    namingStyle: source.namingStyle,
    javaLombok: source.javaLombok,
    javaMybatisPlus: source.javaMybatisPlus,
    goGormTag: source.goGormTag,
  }
}

function ddlOptionsSummary(source: Source): string {
  const parts = [source.namingStyle === 'camel' ? t('ddlNamingShortCamel') : t('ddlNamingShortSnake')]
  if (source.javaLombok) parts.push('Lombok')
  if (source.javaMybatisPlus) parts.push('MyBatis-Plus')
  if (source.goGormTag) parts.push('GORM')
  return parts.join(' · ')
}

function convert(tab: SqlHelperTab, source: Source): { outputs: OutputItem[]; notice: string } {
  if (!source.text.trim()) throw new Error(t('emptyInputError'))
  const dialectLabel = getDialectShortLabel(source.dialect)
  const caseLabel = getKeywordCaseShortLabel(source.keywordCase)

  if (tab === 'formatter') {
    const result = formatAndMinifySql(source.text, source.dialect, formatOptionsOf(source))
    const notice = t('formatterNotice', { dialect: dialectLabel, caseLabel })
    return {
      outputs: [
        {
          id: 'beautified',
          title: t('beautifiedTitle'),
          subtitle: t('beautifiedSubtitle', {
            lines: result.lineCount,
            chars: result.charCount,
            dialect: dialectLabel,
          }),
          language: 'sql',
          content: result.beautified,
          fileBaseName: 'formatted',
          detailNote: notice,
          section: 'primary',
        },
        {
          id: 'minified',
          title: t('minifiedTitle'),
          subtitle: t('minifiedSubtitle', { chars: result.minified.length }),
          language: 'sql',
          content: result.minified,
          fileBaseName: 'minified',
          detailNote: notice,
          section: 'primary',
        },
      ],
      notice,
    }
  }

  if (tab === 'mybatis') {
    const batch = extractAndMergeMyBatisLogs(source.text, source.dialect, formatOptionsOf(source))
    if (!batch.isSuccess && batch.entries.length <= 1) {
      throw new Error(batch.errorMessage ?? t('mybatisTwoLinesRequired'))
    }
    const failPart = batch.failureCount > 0 ? t('mybatisFailPart', { failed: batch.failureCount }) : ''
    const notice = t('mybatisNotice', {
      total: batch.entries.length,
      success: batch.successCount,
      failPart,
    })
    const outputs: OutputItem[] = []
    if (batch.successCount >= 2) {
      outputs.push({
        id: 'merged-all',
        title: t('mergedAllTitle', { count: batch.successCount }),
        subtitle: t('mergedAllSubtitle', { count: batch.successCount }),
        language: 'sql',
        content: batch.combinedBeautifiedSql,
        fileBaseName: 'mybatis-restored-all',
        detailNote: notice,
        section: 'primary',
      })
    }
    for (const entry of batch.entries) {
      const id = batch.entries.length === 1 && entry.isSuccess ? 'merged' : `mybatis-${entry.index}`
      if (entry.isSuccess) {
        const prepLine = entry.preparingLine ?? 1
        const paramLine = entry.parametersLine ?? prepLine + 1
        const subtitle =
          entry.params.length > 0
            ? t('mybatisEntrySubtitle', { count: entry.params.length, prepLine, paramLine })
            : t('mybatisEntryNoParamSubtitle', { prepLine, paramLine })
        const detailHeader = t('mybatisEntryDetailHeader', {
          prepLine,
          paramLine,
          paramSummary: entry.paramCountDisplay,
        })
        outputs.push({
          id,
          title: batch.entries.length === 1 ? `${entry.summary} · ${t('mergedTitle')}` : entry.summary,
          subtitle,
          language: 'sql',
          content: entry.beautifiedMergedSql,
          fileBaseName: `mybatis-${entry.index}`,
          detailNote: `${detailHeader}\n${notice}`,
          section: 'primary',
        })
      } else {
        const errLine = entry.parametersLine ?? entry.preparingLine ?? 1
        const errMsg = entry.errorMessage ?? t('noResultGenerated')
        outputs.push({
          id,
          title: entry.summary,
          subtitle: t('mybatisEntryErrorSubtitle', { line: errLine, error: errMsg }),
          language: 'sql',
          content: '',
          fileBaseName: `mybatis-${entry.index}`,
          detailNote: t('mybatisErrorDetail', { line: errLine, error: errMsg }),
          isError: true,
          section: 'primary',
        })
      }
    }
    return { outputs, notice }
  }

  const result = parseDdlToEntities(source.text, source.dialect, ddlOptionsOf(source))
  if (!result.isValid) throw new Error(result.warningMessage)
  const optsSummary = ddlOptionsSummary(source)
  const notice = t('ddlNotice', {
    tables: result.tables.length,
    tableNames: result.tableNames.join(', '),
    count: result.columns.length,
    warnings: result.warnings.join('\n'),
  })
  const subtitle = t('ddlModelSubtitle', {
    tables: result.tables.length,
    columns: result.columns.length,
    options: optsSummary,
  })
  const outputs: OutputItem[] = [
    {
      id: 'typescript',
      title: t('tsModelTitle'),
      subtitle,
      language: 'ts',
      content: result.generatedCode.typescript,
      fileBaseName: result.tableName || 'models',
      detailNote: notice,
      section: 'primary',
    },
    {
      id: 'golang',
      title: t('goModelTitle'),
      subtitle,
      language: 'go',
      content: result.generatedCode.golang,
      fileBaseName: result.tableName || 'models',
      detailNote: notice,
      section: 'primary',
    },
    {
      id: 'java',
      title: t('javaModelTitle'),
      subtitle,
      language: 'java',
      content: result.generatedCode.java,
      fileBaseName: result.tableName || 'Models',
      detailNote: notice,
      section: 'primary',
    },
  ]

  if (result.tables.length >= 2) {
    for (const table of result.tables) {
      const tableNotice = t('ddlNotice', {
        tables: 1,
        tableNames: table.tableName,
        count: table.columns.length,
        warnings: table.warnings.join('\n'),
      })
      const tableSub = t('ddlSingleTableSubtitle', { columns: table.columns.length })
      outputs.push(
        {
          id: `table-${table.tableName}-ts`,
          title: t('ddlSingleTableTitle', { tableName: table.tableName, lang: 'TypeScript' }),
          subtitle: tableSub,
          language: 'ts',
          content: table.generatedCode.typescript,
          fileBaseName: table.tableName,
          detailNote: tableNotice,
          section: 'secondary',
        },
        {
          id: `table-${table.tableName}-go`,
          title: t('ddlSingleTableTitle', { tableName: table.tableName, lang: 'Go' }),
          subtitle: tableSub,
          language: 'go',
          content: table.generatedCode.golang,
          fileBaseName: table.tableName,
          detailNote: tableNotice,
          section: 'secondary',
        },
        {
          id: `table-${table.tableName}-java`,
          title: t('ddlSingleTableTitle', { tableName: table.tableName, lang: 'Java' }),
          subtitle: tableSub,
          language: 'java',
          content: table.generatedCode.java,
          fileBaseName: table.tableName,
          detailNote: tableNotice,
          section: 'secondary',
        }
      )
    }
  }

  return { outputs, notice }
}

function noticeMarkdown(value: string): string {
  return value.replace(/[\\`*_{}\[\]()#+.!<>|~-]/g, '\\$&').split('\n').join('\n\n')
}

function fenced(value: string, language = 'text'): string {
  let n = 3
  for (const match of value.matchAll(/`+/g)) n = Math.max(n, match[0].length + 1)
  const fence = '`'.repeat(n)
  return `${fence}${language}\n${value}\n${fence}`
}

function saveFilterForLanguage(language: OutputItem['language']): { ext: string; filter: string } {
  if (language === 'ts') return { ext: '.ts', filter: t('saveFilterTs') }
  if (language === 'go') return { ext: '.go', filter: t('saveFilterGo') }
  if (language === 'java') return { ext: '.java', filter: t('saveFilterJava') }
  return { ext: '.sql', filter: t('saveFilterSql') }
}

function formatClipboardHintText(hint: ClipboardSqlHint): string {
  if (hint.tab === 'mybatis') return t('clipboardDetectedMybatis', { count: hint.count })
  if (hint.tab === 'ddl') return t('clipboardDetectedDdl', { count: hint.count })
  return t('clipboardDetectedSql')
}

export function SqlSourceForm({
  tab,
  source,
  save,
}: {
  tab: SqlHelperTab
  source: Source
  save: (value: Source) => void
}) {
  useLocale()
  const modes = getModes()
  const [text, setText] = useState(source.text)
  const [dialect, setDialect] = useState<SqlDialect>(source.dialect)
  const [keywordCase, setKeywordCase] = useState<SqlKeywordCase>(source.keywordCase)
  const [indentWidth, setIndentWidth] = useState<2 | 4>(source.indentWidth)
  const [namingStyle, setNamingStyle] = useState<DdlNamingStyle>(source.namingStyle)
  const [javaLombok, setJavaLombok] = useState(source.javaLombok)
  const [javaMybatisPlus, setJavaMybatisPlus] = useState(source.javaMybatisPlus)
  const [goGormTag, setGoGormTag] = useState(source.goGormTag)
  const { pop } = useNavigation()

  const submit = async () => {
    const next: Source = {
      text,
      dialect,
      keywordCase,
      indentWidth,
      namingStyle,
      javaLombok,
      javaMybatisPlus,
      goGormTag,
    }
    try {
      convert(tab, next)
      save(next)
      pop()
    } catch (error) {
      await showToast({
        style: ToastStyle.Failure,
        title: t('cannotGenerate'),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return (
    <Form
      navigationTitle={modes[tab]}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('generateResult')} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        id="dialect"
        title={t('sqlDialect')}
        value={dialect}
        onChange={value => setDialect(value as SqlDialect)}
      >
        <Form.Dropdown.Item value="mysql" title={t('dialectMysql')} />
        <Form.Dropdown.Item value="postgresql" title={t('dialectPg')} />
        <Form.Dropdown.Item value="sqlite" title={t('dialectSqlite')} />
      </Form.Dropdown>

      {tab !== 'ddl' && (
        <Form.Dropdown
          id="keywordCase"
          title={t('keywordCaseLabel')}
          value={keywordCase}
          onChange={value => setKeywordCase(value as SqlKeywordCase)}
        >
          <Form.Dropdown.Item value="upper" title={t('keywordCaseUpper')} />
          <Form.Dropdown.Item value="preserve" title={t('keywordCasePreserve')} />
          <Form.Dropdown.Item value="lower" title={t('keywordCaseLower')} />
        </Form.Dropdown>
      )}

      {tab !== 'ddl' && (
        <Form.Dropdown
          id="indentWidth"
          title={t('indentWidthLabel')}
          value={String(indentWidth)}
          onChange={value => setIndentWidth(value === '4' ? 4 : 2)}
        >
          <Form.Dropdown.Item value="2" title={t('indent2')} />
          <Form.Dropdown.Item value="4" title={t('indent4')} />
        </Form.Dropdown>
      )}

      {tab === 'ddl' && (
        <Form.Dropdown
          id="namingStyle"
          title={t('ddlNamingLabel')}
          value={namingStyle}
          onChange={value => setNamingStyle(value as DdlNamingStyle)}
        >
          <Form.Dropdown.Item value="camel" title={t('ddlNamingCamel')} />
          <Form.Dropdown.Item value="snake" title={t('ddlNamingSnake')} />
        </Form.Dropdown>
      )}

      {tab === 'ddl' && (
        <Form.Checkbox
          id="javaLombok"
          title={t('ddlJavaLombokLabel')}
          label={t('ddlJavaLombokCheckbox')}
          value={javaLombok}
          onChange={setJavaLombok}
        />
      )}

      {tab === 'ddl' && (
        <Form.Checkbox
          id="javaMybatisPlus"
          title={t('ddlJavaMpLabel')}
          label={t('ddlJavaMpCheckbox')}
          value={javaMybatisPlus}
          onChange={setJavaMybatisPlus}
        />
      )}

      {tab === 'ddl' && (
        <Form.Checkbox
          id="goGormTag"
          title={t('ddlGoGormLabel')}
          label={t('ddlGoGormCheckbox')}
          value={goGormTag}
          onChange={setGoGormTag}
        />
      )}

      <Form.TextArea
        id="source"
        title={
          tab === 'mybatis'
            ? t('sourceMybatisLabel')
            : tab === 'ddl'
            ? t('sourceDdlLabel')
            : t('sourceSqlLabel')
        }
        value={text}
        autoFocus
        onChange={setText}
      />
      <Form.Description text={t('localOnlyHint')} />
    </Form>
  )
}

interface OutputRowHandlers {
  tab: SqlHelperTab
  source: Source
  dialectLabel: string
  caseLabel: string
  onSave: (item: OutputItem) => void
  onEdit: () => void
  onCycleDialect: () => void
  onCycleKeywordCase: () => void
  onToggleDdlNaming: () => void
  onToggleDdlLombok: () => void
  onToggleDdlMybatisPlus: () => void
  onToggleDdlGoGorm: () => void
}

function buildOutputItemElement(item: OutputItem, ctx: OutputRowHandlers) {
  const { ext } = saveFilterForLanguage(item.language)
  const detailMarkdown = item.isError
    ? fenced(item.detailNote)
    : `${fenced(item.content, item.language)}\n\n${noticeMarkdown(item.detailNote)}`

  return (
    <List.Item
      key={item.id}
      id={item.id}
      title={item.title}
      subtitle={item.subtitle}
      icon={item.isError ? Icon.ExclamationMark : Icon.Code}
      accessories={item.isError ? [{ tag: { value: 'ERR', color: Color.Red } }] : undefined}
      detail={<List.Item.Detail markdown={detailMarkdown} />}
      actions={
        <ActionPanel>
          {!item.isError && (
            <Action.CopyToClipboard title={t('copyItem', { title: item.title })} content={item.content} />
          )}
          {!item.isError && (
            <Action.Paste
              title={t('pasteItem')}
              content={item.content}
              shortcut={{ modifiers: ['ctrl'], key: 'return' }}
            />
          )}
          {!item.isError && (
            <Action
              title={t('saveAsFile', { ext })}
              icon={Icon.Download}
              shortcut={{ modifiers: ['ctrl'], key: 's' }}
              onAction={() => ctx.onSave(item)}
            />
          )}
          <Action
            title={t('editSource')}
            icon={Icon.Pencil}
            shortcut={{ modifiers: ['ctrl'], key: 'e' }}
            onAction={ctx.onEdit}
          />
          <Action
            title={t('switchDialectAction', { dialect: ctx.dialectLabel })}
            icon={Icon.Gear}
            shortcut={{ modifiers: ['ctrl'], key: 'd' }}
            onAction={ctx.onCycleDialect}
          />
          {ctx.tab === 'ddl' ? (
            <Action
              title={t('toggleDdlNamingAction', {
                naming:
                  ctx.source.namingStyle === 'camel' ? t('ddlNamingShortCamel') : t('ddlNamingShortSnake'),
              })}
              icon={Icon.Text}
              shortcut={{ modifiers: ['ctrl'], key: 't' }}
              onAction={ctx.onToggleDdlNaming}
            />
          ) : (
            <Action
              title={t('toggleKeywordCaseAction', { caseLabel: ctx.caseLabel })}
              icon={Icon.Text}
              shortcut={{ modifiers: ['ctrl'], key: 't' }}
              onAction={ctx.onCycleKeywordCase}
            />
          )}
          {ctx.tab === 'ddl' && (
            <Action
              title={t('toggleDdlLombokAction', {
                state: ctx.source.javaLombok ? t('toggleOn') : t('toggleOff'),
              })}
              icon={Icon.Code}
              shortcut={{ modifiers: ['ctrl'], key: 'l' }}
              onAction={ctx.onToggleDdlLombok}
            />
          )}
          {ctx.tab === 'ddl' && (
            <Action
              title={t('toggleDdlMpAction', {
                state: ctx.source.javaMybatisPlus ? t('toggleOn') : t('toggleOff'),
              })}
              icon={Icon.Code}
              onAction={ctx.onToggleDdlMybatisPlus}
            />
          )}
          {ctx.tab === 'ddl' && (
            <Action
              title={t('toggleDdlGormAction', {
                state: ctx.source.goGormTag ? t('toggleOn') : t('toggleOff'),
              })}
              icon={Icon.Code}
              onAction={ctx.onToggleDdlGoGorm}
            />
          )}
        </ActionPanel>
      }
    />
  )
}

interface EmptyStateProps {
  isError: boolean
  errorMessage?: string
  showHintBanner: boolean
  clipboardHint: ClipboardSqlHint | null
  guide: { title: string; detail: string }
  dialectLabel: string
  onLoadClipboard: () => void
  onEdit: () => void
  onOpenFile: () => void
  onCycleDialect: () => void
}

function buildEmptyStateItem(props: EmptyStateProps) {
  const title = props.isError
    ? t('inputErrorTitle')
    : props.showHintBanner && props.clipboardHint
    ? formatClipboardHintText(props.clipboardHint)
    : props.guide.title
  const subtitle = props.isError ? props.errorMessage ?? '' : t('emptyGuideSubtitle')
  const markdown = props.isError ? fenced(props.errorMessage ?? '') : props.guide.detail

  return (
    <List.Item
      id="input"
      title={title}
      subtitle={subtitle}
      icon={props.isError ? Icon.ExclamationMark : Icon.Code}
      detail={<List.Item.Detail markdown={markdown} />}
      actions={
        <ActionPanel>
          <Action
            title={props.showHintBanner ? t('loadDetectedClipboard') : t('loadClipboard')}
            onAction={props.onLoadClipboard}
          />
          <Action
            title={t('editSource')}
            shortcut={{ modifiers: ['ctrl'], key: 'return' }}
            onAction={props.onEdit}
          />
          <Action title={t('openFileAction')} icon={Icon.Document} onAction={props.onOpenFile} />
          <Action
            title={t('switchDialectAction', { dialect: props.dialectLabel })}
            shortcut={{ modifiers: ['ctrl'], key: 'd' }}
            onAction={props.onCycleDialect}
          />
        </ActionPanel>
      }
    />
  )
}

function computeSummaryText(args: {
  tab: SqlHelperTab
  source: Source
  dialectLabel: string
  caseLabel: string
  hasOutput: boolean
  isError: boolean
  showHintBanner: boolean
  clipboardHint: ClipboardSqlHint | null
  modes: Record<SqlHelperTab, string>
  guides: Record<SqlHelperTab, { title: string; detail: string }>
}): string {
  if (args.hasOutput) {
    return args.tab === 'ddl'
      ? `${args.modes[args.tab]} · ${args.dialectLabel} · ${ddlOptionsSummary(args.source)}`
      : `${args.modes[args.tab]} · ${args.dialectLabel} · ${args.caseLabel}`
  }
  if (args.isError) return t('inputErrorTitle')
  if (args.showHintBanner && args.clipboardHint) {
    return `${formatClipboardHintText(args.clipboardHint)} · ${args.dialectLabel}`
  }
  return `${args.guides[args.tab].title} · ${args.dialectLabel}`
}

function fileNameOf(filePath: string): string {
  const parts = filePath.split(/[/\\]/)
  return parts[parts.length - 1] || filePath
}

export function SqlHelperCommand({ initialTab = 'formatter' }: { initialTab?: SqlHelperTab } = {}) {
  const locale = useLocale()
  const modes = getModes()
  const guides = getGuides()
  const [tab, setTab] = useState<SqlHelperTab>(initialTab)
  const [sources, setSources] = useState<Record<SqlHelperTab, Source>>({
    formatter: DEFAULT_SOURCE,
    mybatis: DEFAULT_SOURCE,
    ddl: DEFAULT_SOURCE,
  })
  const [query, setQuery] = useState('')
  const [clipboardHint, setClipboardHint] = useState<ClipboardSqlHint | null>(null)
  const { push } = useNavigation()
  const revision = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const probeRev = revision.current
    void (async () => {
      try {
        const text = (await Clipboard.readText()) || ''
        if (!mounted.current || probeRev !== revision.current) return
        setClipboardHint(detectClipboardSqlHint(text))
      } catch {
        // 静默探测剪贴板失败不影响主流程；用户显式点击读取时会展示真实错误
      }
    })()
    return () => {
      mounted.current = false
      revision.current++
    }
  }, [])

  const source = sources[tab]
  const state = useMemo(() => {
    if (!source.text.trim()) return { kind: 'empty' as const }
    try {
      return { kind: 'ready' as const, value: convert(tab, source) }
    } catch (error) {
      return { kind: 'error' as const, message: error instanceof Error ? error.message : String(error) }
    }
  }, [tab, source, locale])

  const updateCurrentSource = (updater: (prev: Source) => Source) => {
    revision.current++
    setSources(previous => ({ ...previous, [tab]: updater(previous[tab]) }))
  }

  const update = (value: Source) => {
    revision.current++
    setSources(previous => ({ ...previous, [tab]: value }))
    setClipboardHint(null)
    setQuery('')
  }

  const edit = () => {
    revision.current++
    push(<SqlSourceForm tab={tab} source={source} save={update} />)
  }

  const cycleDialect = () => {
    const nextDialect = DIALECT_ORDER[(DIALECT_ORDER.indexOf(source.dialect) + 1) % DIALECT_ORDER.length]!
    updateCurrentSource(prev => ({ ...prev, dialect: nextDialect }))
  }

  const cycleKeywordCase = () => {
    const nextCase = KEYWORD_CASE_ORDER[(KEYWORD_CASE_ORDER.indexOf(source.keywordCase) + 1) % KEYWORD_CASE_ORDER.length]!
    updateCurrentSource(prev => ({ ...prev, keywordCase: nextCase }))
  }

  const runWithToast = async (
    task: (isStale: () => boolean) => Promise<string | null>,
    onSuccessTitle?: (res: string) => string
  ) => {
    const request = ++revision.current
    const isStale = () => !mounted.current || request !== revision.current
    try {
      const result = await task(isStale)
      if (isStale()) return
      if (result !== null && onSuccessTitle) {
        await showToast({ style: ToastStyle.Success, title: onSuccessTitle(result) })
      }
    } catch (error) {
      if (isStale()) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('generateFailedToast'),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const applyRawInput = (text: string, autoSwitchTab: boolean) => {
    const detected = detectClipboardSqlHint(text)
    const targetTab = autoSwitchTab && detected ? detected.tab : tab
    const targetSource: Source = { ...sources[targetTab], text }
    if (targetTab !== tab) setTab(targetTab)
    setSources(previous => ({ ...previous, [targetTab]: targetSource }))
    setClipboardHint(null)
    setQuery('')
    convert(targetTab, targetSource)
  }

  const loadFromClipboard = (autoSwitchTab = false) =>
    runWithToast(
      async isStale => {
        const text = (await Clipboard.readText()) || ''
        if (isStale()) return null
        applyRawInput(text, autoSwitchTab)
        return ''
      },
      () => t('generatedToast')
    )

  const handleTextPaste = (text: string) =>
    runWithToast(
      async isStale => {
        if (isStale()) return null
        applyRawInput(text, true)
        return ''
      },
      () => t('generatedToast')
    )

  const handleFileInput = (payload: FileInputPayload) => {
    const filePath = payload.files[0]
    if (!filePath) return
    void runWithToast(
      async isStale => {
        const content = await readTextFile(filePath)
        if (isStale()) return null
        applyRawInput(content, true)
        return fileNameOf(filePath)
      },
      name => t('loadedFileToast', { name })
    )
  }

  const openFile = () =>
    void runWithToast(
      async isStale => {
        const picked = await pickTextFile()
        if (isStale() || !picked) return null
        applyRawInput(picked.content, true)
        return fileNameOf(picked.path)
      },
      name => t('loadedFileToast', { name })
    )

  const saveOutputItem = async (item: OutputItem) => {
    try {
      const { ext, filter } = saveFilterForLanguage(item.language)
      const savedPath = await saveTextToFile(item.content, `${item.fileBaseName}${ext}`, filter)
      if (!mounted.current || !savedPath) return
      await showToast({ style: ToastStyle.Success, title: t('savedToast'), message: savedPath })
    } catch (error) {
      if (!mounted.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('saveFailedToast'),
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const output = state.kind === 'ready' ? state.value : undefined
  const dialectLabel = getDialectShortLabel(source.dialect)
  const caseLabel = getKeywordCaseShortLabel(source.keywordCase)
  const showHintBanner = !output && clipboardHint !== null
  const summaryText = computeSummaryText({
    tab,
    source,
    dialectLabel,
    caseLabel,
    hasOutput: Boolean(output),
    isError: state.kind === 'error',
    showHintBanner,
    clipboardHint,
    modes,
    guides,
  })

  const normalizedQuery = query.trim().toLowerCase()
  const filteredOutputs = output
    ? output.outputs.filter(item =>
        `${item.title} ${item.subtitle} ${item.language}`.toLowerCase().includes(normalizedQuery)
      )
    : []
  const primaryOutputs = filteredOutputs.filter(item => item.section === 'primary')
  const secondaryOutputs = filteredOutputs.filter(item => item.section === 'secondary')

  const rowHandlers: OutputRowHandlers = {
    tab,
    source,
    dialectLabel,
    caseLabel,
    onSave: item => void saveOutputItem(item),
    onEdit: edit,
    onCycleDialect: cycleDialect,
    onCycleKeywordCase: cycleKeywordCase,
    onToggleDdlNaming: () =>
      updateCurrentSource(prev => ({ ...prev, namingStyle: prev.namingStyle === 'camel' ? 'snake' : 'camel' })),
    onToggleDdlLombok: () => updateCurrentSource(prev => ({ ...prev, javaLombok: !prev.javaLombok })),
    onToggleDdlMybatisPlus: () => updateCurrentSource(prev => ({ ...prev, javaMybatisPlus: !prev.javaMybatisPlus })),
    onToggleDdlGoGorm: () => updateCurrentSource(prev => ({ ...prev, goGormTag: !prev.goGormTag })),
  }
  const renderOutputItem = (item: OutputItem) => buildOutputItemElement(item, rowHandlers)

  const handleSearchTextChange = (text: string) => {
    if (!output) {
      const trimmed = text.trim()
      const detected = trimmed ? detectClipboardSqlHint(text) : null
      const isMultiLine = /[\r\n]/.test(text)
      const isPasteJump = text.length - query.length > 1
      const endsWithSemicolon = trimmed.endsWith(';')
      const isBareVerbOnly =
        detected?.tab === 'formatter' &&
        !isMultiLine &&
        /^(?:SELECT|WITH|INSERT\s+INTO|DELETE\s+FROM)\s*$/i.test(trimmed)
      const shouldTryAutoParse =
        Boolean(trimmed) &&
        !isBareVerbOnly &&
        (isMultiLine || (detected !== null && (isPasteJump || endsWithSemicolon)))
      if (shouldTryAutoParse) {
        const targetTab = detected ? detected.tab : tab
        const candidate: Source = { ...sources[targetTab], text }
        try {
          convert(targetTab, candidate)
          applyRawInput(text, true)
          return
        } catch {
          // 半截输入或未闭合引号/括号时保留在搜索框中，不中断继续输入
        }
      }
    }
    setQuery(text)
  }

  return (
    <List
      isShowingDetail={true}
      searchText={query}
      onSearchTextChange={handleSearchTextChange}
      searchBarPlaceholder={t('searchPlaceholder')}
      actions={
        <ActionPanel>
          <Action title={t('openFileAction')} icon={Icon.Document} onAction={openFile} />
          <Action
            title={showHintBanner ? t('loadDetectedClipboard') : t('loadClipboard')}
            icon={Icon.CopyClipboard}
            onAction={() => void loadFromClipboard(showHintBanner)}
          />
          <Action title={t('editSource')} icon={Icon.Pencil} onAction={edit} />
        </ActionPanel>
      }
      fileInput={{
        extensions: ['.sql', '.log', '.txt'],
        onTextPaste: text => void handleTextPaste(text),
      }}
      onFileInput={handleFileInput}
      searchBarAccessory={
        <List.Dropdown
          value={tab}
          onChange={value => {
            revision.current++
            setTab(value as SqlHelperTab)
            setQuery('')
          }}
          tooltip={t('switchToolTooltip')}
        >
          {Object.entries(modes).map(([value, title]) => (
            <List.Dropdown.Item key={value} value={value} title={title} />
          ))}
        </List.Dropdown>
      }
      filterBar={{
        summaryText,
        actions: [
          {
            id: 'clipboard',
            title: showHintBanner ? t('loadDetectedClipboard') : t('loadClipboard'),
            ...(output ? {} : { style: 'primary' as const }),
            onAction: () => void loadFromClipboard(showHintBanner),
          },
          { id: 'edit', title: t('editSource'), onAction: edit },
        ],
      }}
    >
      {!output &&
        buildEmptyStateItem({
          isError: state.kind === 'error',
          errorMessage: state.kind === 'error' ? state.message : undefined,
          showHintBanner,
          clipboardHint,
          guide: guides[tab],
          dialectLabel,
          onLoadClipboard: () => void loadFromClipboard(showHintBanner),
          onEdit: edit,
          onOpenFile: openFile,
          onCycleDialect: cycleDialect,
        })}

      {output && primaryOutputs.length > 0 && (
        <List.Section
          title={
            tab === 'mybatis'
              ? t('sectionMybatisEntries')
              : tab === 'ddl'
              ? t('sectionDdlMerged')
              : t('sectionOutputs')
          }
        >
          {primaryOutputs.map(renderOutputItem)}
        </List.Section>
      )}

      {output && secondaryOutputs.length > 0 && (
        <List.Section title={t('ddlTableSectionTitle')}>
          {secondaryOutputs.map(renderOutputItem)}
        </List.Section>
      )}
    </List>
  )
}

export const commands = {
  'sql-formatter': () => <SqlHelperCommand initialTab="formatter" />,
  'mybatis-merge': () => <SqlHelperCommand initialTab="mybatis" />,
  'ddl-to-entity': () => <SqlHelperCommand initialTab="ddl" />,
}
export default SqlHelperCommand
