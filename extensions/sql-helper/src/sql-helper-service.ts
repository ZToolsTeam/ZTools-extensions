import { t } from './i18n.js'
import type {
  ClipboardSqlHint,
  FormattedSqlOutput,
  MyBatisBatchResult,
  MyBatisLogEntry,
  MyBatisParsedResult,
  SqlDialect,
  SqlFormatOptions,
  SqlKeywordCase,
} from './types.js'
import { tokenizeSql, checkInput, type SqlToken } from './sql-lexer.js'
export { parseDdlToEntities } from './ddl-service.js'

const CLAUSES = new Set([
  'FROM',
  'WHERE',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'SET',
  'VALUES',
  'JOIN',
  'RETURNING',
])

const JOIN_MODIFIERS = new Set(['LEFT', 'RIGHT', 'INNER', 'CROSS', 'FULL', 'NATURAL', 'OUTER'])

const SQL_KEYWORDS = new Set([
  'SELECT',
  'DISTINCT',
  'ALL',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'TRUE',
  'FALSE',
  'AS',
  'ON',
  'USING',
  'JOIN',
  'LEFT',
  'RIGHT',
  'INNER',
  'OUTER',
  'FULL',
  'CROSS',
  'NATURAL',
  'GROUP',
  'ORDER',
  'BY',
  'ASC',
  'DESC',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'CASE',
  'WHEN',
  'THEN',
  'ELSE',
  'END',
  'BETWEEN',
  'LIKE',
  'ILIKE',
  'EXISTS',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'TEMPORARY',
  'TEMP',
  'IF',
  'WITH',
  'RECURSIVE',
  'RETURNING',
  'OVER',
  'PARTITION',
  'WINDOW',
  'CAST',
  'PRIMARY',
  'KEY',
  'FOREIGN',
  'REFERENCES',
  'UNIQUE',
  'DEFAULT',
  'CHECK',
  'CONSTRAINT',
  'INDEX',
  'COMMENT',
  'ENGINE',
  'CHARSET',
  'COLLATE',
  'CHARACTER',
  'UNSIGNED',
  'AUTO_INCREMENT',
  'AUTOINCREMENT',
  'BIGINT',
  'INT',
  'INTEGER',
  'SMALLINT',
  'TINYINT',
  'VARCHAR',
  'CHAR',
  'TEXT',
  'DECIMAL',
  'NUMERIC',
  'BOOLEAN',
  'BOOL',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'DATETIME',
  'JSON',
  'JSONB',
  'BLOB',
  'FLOAT',
  'DOUBLE',
])

const wordOf = (token: SqlToken | undefined): string =>
  token?.kind === 'word' ? token.text.toUpperCase() : ''

function nextSignificantIndex(tokens: SqlToken[], start: number): number {
  let i = start
  while (i < tokens.length && (tokens[i]!.kind === 'comment' || tokens[i]!.kind === 'lineComment')) {
    i++
  }
  return i
}

function prevSignificantToken(tokens: SqlToken[], index: number): SqlToken | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const tok = tokens[i]!
    if (tok.kind !== 'comment' && tok.kind !== 'lineComment') return tok
  }
  return undefined
}

/**
 * 该词是否开始一个新子句：LEFT / INNER / FULL OUTER 等连接修饰词与 JOIN 作为整体换一次行，
 * LEFT(name, 3)、RIGHT(...) 这类同名函数与 CHARACTER SET 不换行。
 */
function startsClause(tokens: SqlToken[], i: number): boolean {
  const upper = wordOf(tokens[i])
  const previous = wordOf(prevSignificantToken(tokens, i))
  if (!upper) return false
  if (upper === 'JOIN') return !JOIN_MODIFIERS.has(previous)
  if (JOIN_MODIFIERS.has(upper)) {
    if (upper === 'OUTER' || JOIN_MODIFIERS.has(previous)) return false
    let j = nextSignificantIndex(tokens, i + 1)
    while (JOIN_MODIFIERS.has(wordOf(tokens[j]))) j = nextSignificantIndex(tokens, j + 1)
    return wordOf(tokens[j]) === 'JOIN'
  }
  if (upper === 'SET') return previous !== 'CHARACTER'
  if (upper === 'ORDER' || upper === 'GROUP') {
    const nextIdx = nextSignificantIndex(tokens, i + 1)
    return wordOf(tokens[nextIdx]) === 'BY'
  }
  if (upper === 'SELECT') {
    return previous !== '' && previous !== '('
  }
  return CLAUSES.has(upper)
}

/** 判断从 SELECT 位置到当前层 FROM/子句结束之间是否包含多个列（存在顶层逗号）。 */
function selectHasMultipleColumns(tokens: SqlToken[], selectIndex: number): boolean {
  let parenDepth = 0
  let caseDepth = 0
  for (let i = selectIndex + 1; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok.kind === 'comment' || tok.kind === 'lineComment') continue
    if (tok.text === '(') {
      parenDepth++
      continue
    }
    if (tok.text === ')') {
      if (parenDepth === 0) return false
      parenDepth--
      continue
    }
    if (parenDepth > 0) continue
    const upper = wordOf(tok)
    if (upper === 'CASE') {
      caseDepth++
      continue
    }
    if (upper === 'END' && caseDepth > 0) {
      caseDepth--
      continue
    }
    if (caseDepth > 0) continue
    if (tok.text === ',') return true
    if (tok.text === ';' || upper === 'FROM' || upper === 'WHERE' || upper === 'UNION' || upper === 'INTERSECT' || upper === 'EXCEPT' || upper === 'LIMIT' || upper === 'ORDER' || upper === 'GROUP') {
      return false
    }
  }
  return false
}

function formatTokenText(tokens: SqlToken[], index: number, keywordCase: SqlKeywordCase): string {
  const token = tokens[index]!
  if (keywordCase === 'preserve' || token.kind !== 'word') return token.text
  const upper = token.text.toUpperCase()
  if (!SQL_KEYWORDS.has(upper)) return token.text
  const prev = prevSignificantToken(tokens, index)
  if (prev?.text === '.') return token.text
  const nextIdx = nextSignificantIndex(tokens, index + 1)
  if (tokens[nextIdx]?.text === '(' && (upper === 'LEFT' || upper === 'RIGHT' || upper === 'REPLACE' || upper === 'CHAR' || upper === 'DATE' || upper === 'TIME')) {
    return token.text
  }
  return keywordCase === 'upper' ? upper : upper.toLowerCase()
}

interface ScopeState {
  isSubquery: boolean
  clause: 'none' | 'select' | 'from' | 'where' | 'having' | 'other'
  multilineSelect: boolean
  pendingBetween: boolean
  caseDepth: number
}

function createScope(isSubquery: boolean): ScopeState {
  return {
    isSubquery,
    clause: 'none',
    multilineSelect: false,
    pendingBetween: false,
    caseDepth: 0,
  }
}

/**
 * 词法安全格式化与单行压缩：
 * 仅调整 token 间空白（及可选 SQL 关键字大小写），绝不破坏字符串、引用标识符、注释与操作符语义。
 */
export function formatAndMinifySql(
  rawSql: string,
  dialect: SqlDialect = 'mysql',
  options: SqlFormatOptions = {}
): FormattedSqlOutput {
  const tokens = tokenizeSql(rawSql, dialect)
  if (!tokens.some(tok => tok.kind !== 'comment' && tok.kind !== 'lineComment')) {
    throw new Error(t('enterSqlStatement'))
  }

  const keywordCase: SqlKeywordCase = options.keywordCase ?? 'preserve'
  const indentUnit = ' '.repeat(options.indentWidth === 4 ? 4 : 2)
  const scopes: ScopeState[] = [createScope(false)]
  let subqueryDepth = 0

  const currentScope = (): ScopeState => scopes[scopes.length - 1]!
  const indentAt = (extra = 0): string => indentUnit.repeat(Math.max(0, subqueryDepth + extra))

  let beautified = ''
  let minified = ''

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    const previous = tokens[i - 1]
    const gap = previous ? rawSql.slice(previous.end, token.start) : ''
    const hasGap = gap.length > 0
    const upper = wordOf(token)
    const prevSig = prevSignificantToken(tokens, i)
    const prevSigUpper = wordOf(prevSig)

    // PostgreSQL 的相邻字符串仅在含换行的空白之间才自动拼接；行注释后也必须保留换行。
    const needsNewline = previous?.kind === 'lineComment' || (dialect === 'postgresql' && /[\r\n]/.test(gap))
    const compactGap = needsNewline ? '\n' : hasGap ? ' ' : ''
    const displayText = formatTokenText(tokens, i, keywordCase)

    // 先处理闭括号对作用域的出栈
    let closingSubquery = false
    if (token.text === ')' && scopes.length > 1) {
      const popped = scopes.pop()!
      if (popped.isSubquery) {
        subqueryDepth = Math.max(0, subqueryDepth - 1)
        closingSubquery = true
      }
    }

    const scope = currentScope()
    let prettyGap = compactGap

    if (previous) {
      if (closingSubquery) {
        prettyGap = '\n' + indentAt()
      } else if (previous.text === ';') {
        prettyGap = '\n' + indentAt()
      } else if (previous.kind === 'lineComment') {
        prettyGap = '\n' + indentAt(scope.clause === 'select' && scope.multilineSelect ? 1 : 0)
      } else if (hasGap && startsClause(tokens, i)) {
        prettyGap = '\n' + indentAt()
      } else if (
        hasGap &&
        (upper === 'AND' || upper === 'OR') &&
        (scope.clause === 'where' || scope.clause === 'having') &&
        scope.caseDepth === 0
      ) {
        if (upper === 'AND' && scope.pendingBetween) {
          scope.pendingBetween = false
        } else {
          prettyGap = '\n' + indentAt(1)
        }
      } else if (hasGap && (upper === 'WHEN' || upper === 'ELSE') && scope.caseDepth > 0) {
        prettyGap = '\n' + indentAt(scope.caseDepth + 1)
      } else if (hasGap && upper === 'END' && scope.caseDepth > 0) {
        prettyGap = '\n' + indentAt(scope.caseDepth)
      } else if (
        previous.text === ',' &&
        scope.clause === 'select' &&
        scope.multilineSelect &&
        scope.caseDepth === 0
      ) {
        prettyGap = '\n' + indentAt(1)
      } else if (
        scope.clause === 'select' &&
        scope.multilineSelect &&
        hasGap &&
        (prevSigUpper === 'SELECT' || prevSigUpper === 'DISTINCT' || prevSigUpper === 'ALL') &&
        upper !== 'DISTINCT' &&
        upper !== 'ALL' &&
        token.kind !== 'comment' &&
        token.kind !== 'lineComment'
      ) {
        prettyGap = '\n' + indentAt(1)
      } else if (previous.text === '(' && scope.isSubquery && (upper === 'SELECT' || upper === 'WITH')) {
        prettyGap = '\n' + indentAt()
      }
    }

    beautified += prettyGap + displayText
    minified += compactGap + token.text

    // 更新当前作用域状态
    if (token.text === ';') {
      scope.clause = 'none'
      scope.multilineSelect = false
      scope.pendingBetween = false
      scope.caseDepth = 0
    } else if (token.text === '(') {
      const nextIdx = nextSignificantIndex(tokens, i + 1)
      const nextUpper = wordOf(tokens[nextIdx])
      const isSub = nextUpper === 'SELECT' || nextUpper === 'WITH'
      if (isSub) subqueryDepth++
      scopes.push(createScope(isSub))
    } else if (upper === 'SELECT') {
      scope.clause = 'select'
      scope.multilineSelect = selectHasMultipleColumns(tokens, i)
      scope.pendingBetween = false
    } else if (upper === 'FROM') {
      scope.clause = 'from'
      scope.multilineSelect = false
      scope.pendingBetween = false
    } else if (upper === 'WHERE') {
      scope.clause = 'where'
      scope.multilineSelect = false
      scope.pendingBetween = false
    } else if (upper === 'HAVING') {
      scope.clause = 'having'
      scope.multilineSelect = false
      scope.pendingBetween = false
    } else if (
      upper === 'GROUP' ||
      upper === 'ORDER' ||
      upper === 'LIMIT' ||
      upper === 'OFFSET' ||
      upper === 'UNION' ||
      upper === 'INTERSECT' ||
      upper === 'EXCEPT' ||
      upper === 'SET' ||
      upper === 'VALUES' ||
      upper === 'RETURNING'
    ) {
      scope.clause = 'other'
      scope.multilineSelect = false
      scope.pendingBetween = false
    } else if (upper === 'BETWEEN') {
      scope.pendingBetween = true
    } else if (upper === 'CASE') {
      scope.caseDepth++
    } else if (upper === 'END' && scope.caseDepth > 0) {
      scope.caseDepth--
    }
  }

  return {
    beautified,
    minified,
    charCount: beautified.length,
    lineCount: beautified.split('\n').length,
  }
}

const NUMERIC = new Set([
  'long',
  'integer',
  'int',
  'short',
  'byte',
  'double',
  'float',
  'bigdecimal',
  'biginteger',
  'number',
])

const TEXT = new Set([
  'string',
  'character',
  'char',
  'uuid',
  'date',
  'time',
  'timestamp',
  'localdate',
  'localtime',
  'localdatetime',
  'offsetdatetime',
  'offsettime',
  'instant',
])

function parameter(part: string, dialect: SqlDialect): MyBatisParsedResult['params'][number] {
  if (part === 'null') return { value: 'null', type: 'Null', injectedSqlPart: 'NULL' }
  const match = part.match(/^([\s\S]*)\(([A-Za-z0-9_$.]+)\)$/)
  if (!match) throw new Error(t('missingTypeTag'))
  const value = match[1]!
  const type = match[2]!.split('.').at(-1)!
  const lower = type.toLowerCase()
  let injectedSqlPart: string
  if (NUMERIC.has(lower)) {
    if (/^(long|integer|int|short|byte|biginteger)$/.test(lower) && !/^[+-]?\d+$/.test(value)) {
      throw new Error(t('invalidIntParam', { type }))
    }
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
      throw new Error(t('invalidNumParam', { type }))
    }
    injectedSqlPart = value
  } else if (lower === 'boolean' || lower === 'bool') {
    if (!/^(true|false)$/i.test(value)) throw new Error(t('invalidBoolParam'))
    injectedSqlPart = value.toUpperCase()
  } else if (TEXT.has(lower)) {
    const escaped = (dialect === 'mysql' ? value.replace(/\\/g, '\\\\') : value).replace(/'/g, "''")
    injectedSqlPart = `'${escaped}'`
  } else {
    throw new Error(t('unsupportedParamType', { type }))
  }
  return { value, type, injectedSqlPart }
}

function summarizeSqlStatement(sql: string, index: number): string {
  const cleaned = sql.trim()
  const verbMatch = cleaned.match(/^(SELECT|INSERT|UPDATE|DELETE|WITH|MERGE|REPLACE|CALL)\b/i)
  const verb = verbMatch ? verbMatch[1]!.toUpperCase() : 'SQL'
  let table = ''
  if (verb === 'SELECT' || verb === 'DELETE') {
    const m = cleaned.match(/\bFROM\s+[`"\[]?([A-Za-z0-9_.$]+)[`"\]]?/i)
    table = m?.[1] ?? ''
  } else if (verb === 'UPDATE') {
    const m = cleaned.match(/\bUPDATE\s+[`"\[]?([A-Za-z0-9_.$]+)[`"\]]?/i)
    table = m?.[1] ?? ''
  } else if (verb === 'INSERT' || verb === 'REPLACE') {
    const m = cleaned.match(/\bINTO\s+[`"\[]?([A-Za-z0-9_.$]+)[`"\]]?/i)
    table = m?.[1] ?? ''
  }
  return table ? `#${index} ${verb} ${table}` : `#${index} ${verb}`
}

function mergeSinglePair(
  rawPreparing: string,
  rawParameters: string,
  dialect: SqlDialect,
  formatOptions: SqlFormatOptions,
  preparingLine?: number,
  parametersLine?: number
): MyBatisParsedResult {
  let params: MyBatisParsedResult['params'] = []
  let placeholderCount = 0
  let hasCountMismatch = false
  try {
    const tokens = tokenizeSql(rawPreparing, dialect)
    const placeholders = tokens.filter(tok => tok.kind === 'symbol' && tok.text === '?')
    placeholderCount = placeholders.length
    if (placeholderCount > 500) throw new Error(t('tooManyParams500'))
    if (tokens.some(tok => tok.kind === 'word' && /^(Preparing|Parameters)$/i.test(tok.text))) {
      throw new Error(t('logMarkersInSql'))
    }
    if (dialect === 'postgresql') {
      for (const p of placeholders) {
        const idx = tokens.indexOf(p)
        const prev = tokens[idx - 1]
        if (
          prev &&
          !['(', ',', '=', '<', '>', '!', '+', '-', '*', '/', '%'].includes(prev.text) &&
          !(
            prev.kind === 'word' &&
            /^(SELECT|VALUES|WHEN|THEN|ELSE|AND|OR|NOT|LIMIT|OFFSET|BY|RETURNING)$/i.test(prev.text)
          )
        ) {
          throw new Error(t('pgQuestionMarkOperator'))
        }
      }
    }
    const parts: string[] = []
    let start = 0
    for (let i = 0; i < rawParameters.length; i++) {
      if (
        rawParameters.startsWith(', ', i) &&
        /(?:\([A-Za-z0-9_$.]{1,128}\)|(?:^|, )null)$/.test(rawParameters.slice(Math.max(start, i - 132), i))
      ) {
        parts.push(rawParameters.slice(start, i))
        start = i + 2
        if (parts.length > 500) throw new Error(t('tooManyParams'))
      }
    }
    if (rawParameters !== '') parts.push(rawParameters.slice(start))
    hasCountMismatch = parts.length !== placeholderCount
    if (hasCountMismatch) {
      throw new Error(t('paramCountMismatch', { placeholders: placeholderCount, parts: parts.length }))
    }
    params = parts.map(part => parameter(part, dialect))
    let mergedSql = ''
    let cursor = 0
    for (const [i, tok] of placeholders.entries()) {
      mergedSql += rawPreparing.slice(cursor, tok.start) + params[i]!.injectedSqlPart
      cursor = tok.end
    }
    mergedSql += rawPreparing.slice(cursor)
    const formatted = formatAndMinifySql(mergedSql, dialect, formatOptions)
    return {
      isSuccess: true,
      hasCountMismatch: false,
      rawPreparing,
      mergedSql,
      beautifiedMergedSql: formatted.beautified,
      minifiedMergedSql: formatted.minified,
      placeholderCount,
      params,
      preparingLine,
      parametersLine,
      paramCountDisplay: t('paramMatchedSummary', { count: params.length }),
    }
  } catch (error) {
    return {
      isSuccess: false,
      hasCountMismatch,
      errorMessage: error instanceof Error ? error.message : String(error),
      rawPreparing,
      mergedSql: '',
      beautifiedMergedSql: '',
      minifiedMergedSql: '',
      paramCountDisplay: t('noResultGenerated'),
      placeholderCount,
      params,
      preparingLine,
      parametersLine,
    }
  }
}

const MYBATIS_LINE_PATTERN =
  /^(?:.*?==>\s*|(?:\d{4}[-/]\d{2}[-/]\d{2}|\d{2}:\d{2}:\d{2}|\[[^\]]+\]|(?:TRACE|DEBUG|INFO|WARN|ERROR)\b)[^\n]*?[\s:\]-]\s*|\s*)(Preparing|Parameters): ?(.*)$/i

/**
 * 从混杂多行控制台日志中提取全部 Preparing + Parameters 组并逐组还原为可执行参考 SQL。
 * 自动忽略时间戳、INFO/DEBUG 日志前缀、Total/Updates 行与无关业务日志；单组异常精准标注行号。
 */
export function extractAndMergeMyBatisLogs(
  rawLogText: string,
  dialect: SqlDialect = 'mysql',
  formatOptions: SqlFormatOptions = {}
): MyBatisBatchResult {
  try {
    checkInput(rawLogText)
    const lines = rawLogText.replace(/\r\n/g, '\n').split('\n')
    const entries: MyBatisLogEntry[] = []
    let pendingPreparing: { text: string; line: number } | null = null

    const pushMissingParametersEntry = (pending: { text: string; line: number }) => {
      const idx = entries.length + 1
      entries.push({
        index: idx,
        summary: summarizeSqlStatement(pending.text, idx),
        isSuccess: false,
        hasCountMismatch: false,
        errorMessage: t('mybatisMissingParameters', { line: pending.line }),
        rawPreparing: pending.text,
        mergedSql: '',
        beautifiedMergedSql: '',
        minifiedMergedSql: '',
        paramCountDisplay: t('noResultGenerated'),
        placeholderCount: 0,
        params: [],
        preparingLine: pending.line,
      })
    }

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1
      const line = lines[i]!
      const trimmed = line.trim()
      if (!trimmed) continue

      const match = line.match(MYBATIS_LINE_PATTERN)
      if (!match) continue

      const marker = match[1]!.toLowerCase()
      const payload = match[2]!

      if (marker === 'preparing') {
        if (pendingPreparing) pushMissingParametersEntry(pendingPreparing)
        pendingPreparing = { text: payload, line: lineNo }
      } else if (marker === 'parameters') {
        if (!pendingPreparing) {
          const idx = entries.length + 1
          entries.push({
            index: idx,
            summary: `#${idx} Parameters`,
            isSuccess: false,
            hasCountMismatch: false,
            errorMessage: t('mybatisOrphanParameters', { line: lineNo }),
            rawPreparing: '',
            mergedSql: '',
            beautifiedMergedSql: '',
            minifiedMergedSql: '',
            paramCountDisplay: t('noResultGenerated'),
            placeholderCount: 0,
            params: [],
            parametersLine: lineNo,
          })
          continue
        }
        const idx = entries.length + 1
        const parsed = mergeSinglePair(
          pendingPreparing.text,
          payload,
          dialect,
          formatOptions,
          pendingPreparing.line,
          lineNo
        )
        entries.push({
          ...parsed,
          index: idx,
          summary: summarizeSqlStatement(pendingPreparing.text, idx),
        })
        pendingPreparing = null
      }
    }

    if (pendingPreparing) pushMissingParametersEntry(pendingPreparing)

    if (entries.length === 0) {
      return {
        isSuccess: false,
        errorMessage: t('mybatisTwoLinesRequired'),
        entries: [],
        successCount: 0,
        failureCount: 0,
        combinedBeautifiedSql: '',
        combinedMinifiedSql: '',
      }
    }

    const succeeded = entries.filter(e => e.isSuccess)
    const failed = entries.filter(e => !e.isSuccess)
    const ensureSemicolon = (sql: string) => (sql.trimEnd().endsWith(';') ? sql.trimEnd() : `${sql.trimEnd()};`)

    return {
      isSuccess: succeeded.length > 0,
      errorMessage: succeeded.length === 0 ? failed[0]?.errorMessage ?? t('mybatisTwoLinesRequired') : undefined,
      entries,
      successCount: succeeded.length,
      failureCount: failed.length,
      combinedBeautifiedSql: succeeded.map(e => ensureSemicolon(e.beautifiedMergedSql)).join('\n\n'),
      combinedMinifiedSql: succeeded.map(e => ensureSemicolon(e.minifiedMergedSql ?? e.mergedSql)).join('\n'),
    }
  } catch (error) {
    return {
      isSuccess: false,
      errorMessage: error instanceof Error ? error.message : String(error),
      entries: [],
      successCount: 0,
      failureCount: 0,
      combinedBeautifiedSql: '',
      combinedMinifiedSql: '',
    }
  }
}

/** 严格两行 MyBatis 文本日志还原接口（向后兼容单组严格契约）。 */
export function mergeMyBatisLog(
  rawLogText: string,
  dialect: SqlDialect = 'mysql',
  formatOptions: SqlFormatOptions = {}
): MyBatisParsedResult {
  try {
    checkInput(rawLogText)
    const records = rawLogText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => line.match(/^(?:.*?==>\s*)?(Preparing|Parameters): ?(.*)$/i))
    if (
      records.some(record => !record) ||
      records.length !== 2 ||
      records[0]![1]!.toLowerCase() !== 'preparing' ||
      records[1]![1]!.toLowerCase() !== 'parameters'
    ) {
      throw new Error(t('mybatisTwoLinesRequired'))
    }
    return mergeSinglePair(records[0]![2]!, records[1]![2]!, dialect, formatOptions, 1, 2)
  } catch (error) {
    return {
      isSuccess: false,
      hasCountMismatch: false,
      errorMessage: error instanceof Error ? error.message : String(error),
      rawPreparing: '',
      mergedSql: '',
      beautifiedMergedSql: '',
      minifiedMergedSql: '',
      paramCountDisplay: t('noResultGenerated'),
      placeholderCount: 0,
      params: [],
    }
  }
}

/** 轻量检测剪贴板内容是否命中 MyBatis 日志 / CREATE TABLE DDL / SQL 语句。 */
export function detectClipboardSqlHint(rawText: string): ClipboardSqlHint | null {
  const text = rawText.trim()
  if (!text || text.length > 256 * 1024) return null

  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let prepCount = 0
  let paramCount = 0
  for (const line of lines) {
    const match = line.match(MYBATIS_LINE_PATTERN)
    if (!match) continue
    if (match[1]!.toLowerCase() === 'preparing') prepCount++
    else paramCount++
  }
  if (prepCount > 0 && paramCount > 0) {
    return { tab: 'mybatis', count: Math.min(prepCount, paramCount), preview: text.slice(0, 80) }
  }

  const createMatches = text.match(/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b/gi)
  if (createMatches && createMatches.length > 0) {
    return { tab: 'ddl', count: createMatches.length, preview: text.slice(0, 80) }
  }

  if (/^(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:SELECT|WITH|INSERT\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b/i.test(text)) {
    return { tab: 'formatter', count: 1, preview: text.slice(0, 80) }
  }

  return null
}
