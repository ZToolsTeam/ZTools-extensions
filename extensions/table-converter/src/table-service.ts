import type {
  ConversionOptions,
  DelimiterOption,
  DetectedSourceFormat,
  JsonValue,
  SourceFormat,
  SqlDialect,
  TableConversionTarget,
  TableGrid
} from './types.js'
import { boundedJoin, cellValue, jsonGrid, makeGrid, matrixGrid, transposeGrid } from './table-model.js'
import { parseDelimitedRows, parseHtmlTable, parseMarkdownTable, markdownCell, escapeHtml } from './text-formats.js'
import { parseSqlInsert, gridToSql, gridToSqlDdl, sqlDialectLabel } from './sql-format.js'
import { t } from './i18n.js'

export { parseDelimitedRows, gridToSql, gridToSqlDdl, sqlDialectLabel, transposeGrid }

export interface ParsedTableResult {
  format: DetectedSourceFormat
  grid: TableGrid
  delimiter?: ',' | '\t' | ';' | '|'
}

export function detectAndParse(
  rawText: string,
  hasHeader = true,
  source: SourceFormat = 'auto',
  customDelimiter: DelimiterOption = 'auto'
): ParsedTableResult {
  if (rawText.length > 2_000_000) throw new Error(t('errInputCharLimit'))
  const text = rawText.replace(/^\uFEFF/, ''), trimmed = text.trim()
  if (!text.length) return { format: 'empty', grid: makeGrid([], []) }

  let format: Exclude<DetectedSourceFormat, 'empty' | 'unrecognized'>
  let detectedDelimiter: ',' | '\t' | ';' | '|' | undefined

  if (source !== 'auto') {
    format = source
    if (format === 'tsv') detectedDelimiter = customDelimiter === 'auto' ? '\t' : customDelimiter
    else if (format === 'csv') detectedDelimiter = customDelimiter === 'auto' ? ',' : customDelimiter
  } else if (customDelimiter !== 'auto') {
    detectedDelimiter = customDelimiter
    format = customDelimiter === '\t' ? 'tsv' : 'csv'
  } else if (/^[\[{]/.test(trimmed)) {
    format = 'json'
  } else if (/^INSERT\b/i.test(trimmed)) {
    format = 'sql'
  } else if (/^<(?:table\b|!--)/i.test(trimmed)) {
    format = 'html'
  } else if (/^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+(?:[ \t]*:?-+:?[ \t]*)?$/m.test(text)) {
    // GFM 分隔行：每格至少一个 -，可带 : 对齐标记（|-|-|、|:-:|--:|、--- | --- 均合法）
    format = 'markdown'
  } else {
    // 仅统计首条记录引号外的分隔符，避免把 CSV 单元格内的制表符识别成 TSV。
    let quoted = false, tabs = 0, commas = 0, semicolons = 0
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      if (char === '"') {
        if (quoted && text[i + 1] === '"') i++
        else quoted = !quoted
      } else if (!quoted) {
        if (char === '\r' || char === '\n') break
        if (char === '\t') tabs++
        if (char === ',') commas++
        if (char === ';') semicolons++
      }
    }
    // 自动识别时，单行且没有任何分隔符的普通文本不是表格，交给界面给出中性引导而不是“0 行 × 1 列”。
    if (trimmed && !tabs && !commas && !semicolons && !/[\r\n]/.test(trimmed)) {
      return { format: 'unrecognized', grid: makeGrid([], []) }
    }
    if (tabs > commas && tabs >= semicolons) {
      format = 'tsv'
      detectedDelimiter = '\t'
    } else if (semicolons > commas && commas === 0 && tabs === 0) {
      format = 'csv'
      detectedDelimiter = ';'
    } else {
      format = 'csv'
      detectedDelimiter = ','
    }
  }

  const grid = format === 'json'
    ? jsonGrid(trimmed, hasHeader)
    : format === 'sql'
      ? parseSqlInsert(text)
      : matrixGrid(
        format === 'html'
          ? parseHtmlTable(trimmed)
          : format === 'markdown'
            ? parseMarkdownTable(trimmed)
            : parseDelimitedRows(text, detectedDelimiter ?? (format === 'tsv' ? '\t' : ',')),
        hasHeader
      )
  return { format, grid, ...(detectedDelimiter ? { delimiter: detectedDelimiter } : {}) }
}

export function gridToJson(grid: TableGrid, pretty = true): string {
  if (!grid.rows.length) return '[]'
  if (!pretty) {
    function* compactRows() {
      for (let r = 0; r < grid.rows.length; r++) {
        const item: Record<string, JsonValue | undefined> = Object.create(null)
        grid.headers.forEach((name, c) => { item[name] = cellValue(grid, r, c) })
        yield JSON.stringify(item)
      }
    }
    return boundedJoin(compactRows(), ',', '[', ']')
  }
  function* rows() {
    for (let r = 0; r < grid.rows.length; r++) {
      const item: Record<string, JsonValue | undefined> = Object.create(null)
      grid.headers.forEach((name, c) => { item[name] = cellValue(grid, r, c) })
      yield JSON.stringify(item, null, 2).replace(/^/gm, '  ')
    }
  }
  return boundedJoin(rows(), ',\n', '[\n', '\n]')
}

export function gridToMarkdown(grid: TableGrid): string {
  if (!grid.headers.length) return ''
  const rows = [grid.headers, ...grid.rows].map(row => row.map(markdownCell))
  const widths = grid.headers.map((_, c) => rows.reduce((size, row) => Math.max(size, Math.min(80, row[c]!.length)), grid.inferredTypes[c] === 'number' ? 4 : 3))
  const formatRow = (cells: string[]) => '| ' + cells.map((cell, i) => cell.padEnd(widths[i]!, ' ')).join(' | ') + ' |'
  const separator = widths.map((width, c) => grid.inferredTypes[c] === 'number' ? '-'.repeat(width - 1) + ':' : '-'.repeat(width))
  function* lines() {
    yield formatRow(rows[0]!); yield formatRow(separator)
    for (let i = 1; i < rows.length; i++) yield formatRow(rows[i]!)
  }
  return boundedJoin(lines(), '\n')
}

export function gridToHtml(grid: TableGrid): string {
  if (!grid.headers.length) return ''
  const header = grid.headers.map(name => `<th>${escapeHtml(name)}</th>`).join('')
  function* rows() {
    for (const row of grid.rows) yield `    <tr>${row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`
  }
  return boundedJoin(rows(), '\n', `<table>\n  <thead><tr>${header}</tr></thead>\n  <tbody>\n`, '\n  </tbody>\n</table>')
}

export function gridToTsv(grid: TableGrid): string {
  if (!grid.headers.length) return ''
  const encode = (text: string) => /[\t"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  function* rows() {
    yield grid.headers.map(encode).join('\t')
    for (const row of grid.rows) yield row.map(encode).join('\t')
  }
  return boundedJoin(rows(), '\r\n')
}

export function gridToCsv(grid: TableGrid, options: { bom?: boolean } = {}): string {
  if (!grid.headers.length) return ''
  const encode = (text: string) => /[,"\r\n]/.test(text) || text === '' ? `"${text.replace(/"/g, '""')}"` : text
  function* rows() {
    yield grid.headers.map(encode).join(',')
    for (const row of grid.rows) yield row.map(encode).join(',')
  }
  const content = boundedJoin(rows(), '\r\n')
  return options.bom ? `\uFEFF${content}` : content
}

export function fencedPreview(content: string, language: string): string {
  const normalized = content.replace(/\r\n?/g, '\n')
  let size = 3
  for (const run of normalized.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1)
  const fence = '`'.repeat(size)
  return `${fence}${language}\n${normalized}\n${fence}`
}

export function buildAllConversionTargets(
  grid: TableGrid,
  sqlTableNameOrOptions: string | ConversionOptions = 'my_table'
): TableConversionTarget[] {
  const options: ConversionOptions = typeof sqlTableNameOrOptions === 'string'
    ? { sqlTableName: sqlTableNameOrOptions }
    : sqlTableNameOrOptions
  const sqlTableName = options.sqlTableName ?? 'my_table'
  const sqlDialect: SqlDialect = options.sqlDialect ?? 'sqlite'
  const sqlIncludeDdl = options.sqlIncludeDdl ?? false
  const csvBom = options.csvBom ?? false
  const jsonPretty = options.jsonPretty ?? true
  const workingGrid = options.transpose ? transposeGrid(grid) : grid

  const typeSummary = workingGrid.headers.map((h, i) => `${h}: ${workingGrid.inferredTypes[i]}`).join(' · ')
  const dialectName = sqlDialectLabel(sqlDialect)

  const specs = [
    [
      'markdown',
      t('targetMdTitle'),
      t('targetMdSub'),
      t('targetMdBadgeSource'),
      'markdown',
      '.md',
      () => gridToMarkdown(workingGrid)
    ],
    [
      'tsv',
      t('targetTsvTitle'),
      t('targetTsvSub'),
      t('targetTsvBadge'),
      'tsv',
      '.tsv',
      () => gridToTsv(workingGrid)
    ],
    [
      'json',
      t('targetJsonTitle'),
      t('targetJsonSub'),
      jsonPretty ? t('targetJsonBadgePretty') : t('targetJsonBadgeCompact'),
      'json',
      '.json',
      () => gridToJson(workingGrid, jsonPretty)
    ],
    [
      'sql',
      t('targetSqlTitle', { dialect: dialectName, table: sqlTableName }),
      sqlIncludeDdl ? t('targetSqlSubWithDdl', { dialect: dialectName }) : t('targetSqlSubInsertOnly', { dialect: dialectName }),
      sqlIncludeDdl ? t('targetSqlBadgeDdl') : dialectName,
      'sql',
      '.sql',
      () => {
        if (workingGrid.headers.length && !workingGrid.rows.length && !sqlIncludeDdl) {
          throw new Error(t('errSqlNoDataRows'))
        }
        return gridToSql(workingGrid, sqlTableName, { dialect: sqlDialect, includeDdl: sqlIncludeDdl })
      }
    ],
    [
      'csv',
      csvBom ? t('targetCsvTitleBom') : t('targetCsvTitle'),
      csvBom ? t('targetCsvSubBom') : t('targetCsvSub'),
      csvBom ? t('targetCsvBadgeBom') : t('targetCsvBadgePlain'),
      'csv',
      '.csv',
      () => gridToCsv(workingGrid, { bom: csvBom })
    ],
    [
      'html',
      t('targetHtmlTitle'),
      t('targetHtmlSub'),
      t('targetHtmlBadge'),
      'html',
      '.html',
      () => gridToHtml(workingGrid)
    ]
  ] as const

  return specs.map<TableConversionTarget>(([id, title, subtitle, badge, language, fileExtension, convert]) => {
    const base = { id, title, subtitle, badge, language, fileExtension, typeSummary }
    try {
      const fullText = convert()
      const visibleText = fullText.replace(/^\uFEFF/, '')
      const lines = visibleText.split(/\r?\n/)
      const clipped = lines.length > 100 || visibleText.length > 30_000
      const previewText = clipped
        ? lines.slice(0, 100).join('\n').slice(0, 30_000) + t('previewTruncatedNote')
        : visibleText
      return { ...base, fullText, previewText }
    } catch (error) {
      return { ...base, fullText: '', previewText: '', error: error instanceof Error ? error.message : String(error) }
    }
  }).filter(target => target.fullText || target.error)
}
