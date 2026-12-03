import { t } from './i18n.js'
import type {
  DdlCodegenOptions,
  DdlParsedColumn,
  DdlParsedResult,
  DdlTableResult,
  SqlDialect,
} from './types.js'
import { sqlIdentifier, tokenizeSql, type SqlToken } from './sql-lexer.js'

type TokenList = SqlToken[]
const upper = (tok: SqlToken | undefined): string => (tok?.kind === 'word' ? tok.text.toUpperCase() : '')

function databaseName(token: SqlToken | undefined, dialect: SqlDialect): string {
  const name = sqlIdentifier(token)
  return dialect === 'postgresql' && token?.kind === 'word'
    ? name.replace(/[A-Z]/g, char => char.toLowerCase())
    : name
}

function splitDefinitions(tokens: TokenList): TokenList[] {
  const result: TokenList[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok.text === '(') depth++
    if (tok.text === ')') depth--
    if (tok.text === ',' && depth === 0) {
      result.push(tokens.slice(start, i))
      start = i + 1
    }
  }
  result.push(tokens.slice(start))
  if (result.some(part => !part.length)) throw new Error(t('emptyColumnDef'))
  return result
}

function commentValue(token: SqlToken, dialect: SqlDialect): string {
  const quote = token.text[0]
  if (token.kind !== 'quoted' || (quote !== "'" && !(dialect === 'mysql' && quote === '"'))) {
    throw new Error(t('commentNeedsString'))
  }
  let value = token.text.slice(1, -1).split(quote + quote).join(quote)
  if (dialect === 'mysql') {
    value = value.replace(
      /\\([\s\S])/g,
      (_, c: string) => ({ n: '\n', r: '\r', t: '\t', '0': '\0', b: '\b', Z: '\x1a' }[c] ?? c)
    )
  }
  return value
}

function readColumn(tokens: TokenList, dialect: SqlDialect): DdlParsedColumn {
  const name = databaseName(tokens[0], dialect)
  if (tokens[1]?.kind !== 'word') throw new Error(t('colMissingType', { name }))
  let i = 2
  let dbType = upper(tokens[1])
  if (tokens[i]?.text === '(') {
    const begin = i++
    let depth = 1
    while (i < tokens.length && depth) {
      if (tokens[i]!.text === '(') depth++
      if (tokens[i]!.text === ')') depth--
      i++
    }
    if (depth || i === begin + 2) throw new Error(t('colIncompleteTypeParams', { name }))
    dbType += tokens.slice(begin, i).map(tok => tok.text).join('')
  }
  for (const phrase of [
    ['DOUBLE', 'PRECISION'],
    ['CHARACTER', 'VARYING'],
    ['TIMESTAMP', 'WITH', 'TIME', 'ZONE'],
    ['TIMESTAMP', 'WITHOUT', 'TIME', 'ZONE'],
    ['TIME', 'WITH', 'TIME', 'ZONE'],
    ['TIME', 'WITHOUT', 'TIME', 'ZONE'],
  ]) {
    if (dbType === phrase[0] && phrase.slice(1).every((word, n) => upper(tokens[i + n]) === word)) {
      dbType = phrase.join(' ')
      i += phrase.length - 1
      break
    }
  }
  if (tokens[i]?.text === '(') {
    const begin = i++
    let depth = 1
    while (i < tokens.length && depth) {
      if (tokens[i]!.text === '(') depth++
      if (tokens[i]!.text === ')') depth--
      i++
    }
    if (depth) throw new Error(t('colIncompleteTypeParams', { name }))
    dbType += tokens.slice(begin, i).map(tok => tok.text).join('')
  }
  if (
    dialect === 'postgresql' &&
    ['WITH', 'WITHOUT'].includes(upper(tokens[i])) &&
    upper(tokens[i + 1]) === 'TIME' &&
    upper(tokens[i + 2]) === 'ZONE'
  ) {
    dbType += ' ' + tokens.slice(i, i + 3).map(upper).join(' ')
    i += 3
  }
  while (tokens[i]?.text === '[' && tokens[i + 1]?.text === ']') {
    dbType += '[]'
    i += 2
  }
  let nullable = !(
    (dialect === 'postgresql' && /^(SMALLSERIAL|SERIAL|BIGSERIAL)$/.test(dbType)) ||
    (dialect === 'mysql' && dbType === 'SERIAL')
  )
  let comment: string | undefined
  let unsigned = dialect === 'mysql' && dbType === 'SERIAL'
  let isPrimaryKey = false
  const rest = tokens.slice(i)
  if (
    rest.length &&
    ![
      'NOT',
      'NULL',
      'DEFAULT',
      'PRIMARY',
      'UNIQUE',
      'REFERENCES',
      'CHECK',
      'CONSTRAINT',
      'COLLATE',
      'COMMENT',
      'AUTO_INCREMENT',
      'AUTOINCREMENT',
      'UNSIGNED',
      'ZEROFILL',
      'GENERATED',
      'AS',
      'CHARACTER',
      'ON',
    ].includes(upper(rest[0]))
  ) {
    throw new Error(t('colUnknownAttr', { name, token: rest[0]!.text }))
  }
  let level = 0
  for (let n = 0; n < rest.length; n++) {
    const token = rest[n]!
    if (token.text === '(') level++
    if (token.text === ')') level--
    if (level) continue
    const word = upper(token)
    if (word === 'NOT' && upper(rest[n + 1]) === 'NULL') nullable = false
    if (word === 'PRIMARY' && upper(rest[n + 1]) === 'KEY') {
      isPrimaryKey = true
      if (dialect !== 'sqlite' || (dbType === 'INTEGER' && upper(rest[n + 2]) !== 'DESC')) {
        nullable = false
      }
    }
    if (word === 'UNSIGNED' || (dialect === 'mysql' && word === 'ZEROFILL')) unsigned = true
    if (word === 'COMMENT') {
      if (!rest[n + 1]) throw new Error(t('colMissingComment', { name }))
      comment = commentValue(rest[++n]!, dialect)
    }
    if (word === 'DEFAULT' && !rest[n + 1]) throw new Error(t('colMissingDefault', { name }))
  }
  return { name, dbType, nullable, comment, unsigned, isPrimaryKey }
}

function splitDdlStatements(tokens: TokenList): TokenList[] {
  const statements: TokenList[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok.text === '(') depth++
    else if (tok.text === ')') depth--
    else if (tok.text === ';' && depth === 0) {
      const slice = tokens.slice(start, i)
      if (slice.length > 0) statements.push(slice)
      start = i + 1
    }
  }
  const tail = tokens.slice(start)
  if (tail.length > 0) statements.push(tail)
  return statements
}

function extractSingleTable(tokens: TokenList, dialect: SqlDialect): { tableName: string; columns: DdlParsedColumn[] } {
  let i = 0
  const take = (word: string) => {
    if (upper(tokens[i++]) !== word) throw new Error(t('needKeywordInCreate', { word }))
  }
  take('CREATE')
  if (['TEMP', 'TEMPORARY'].includes(upper(tokens[i]))) i++
  take('TABLE')
  if (upper(tokens[i]) === 'IF') {
    i++
    take('NOT')
    take('EXISTS')
  }
  let tableName = databaseName(tokens[i++], dialect)
  if (tokens[i]?.text === '.') {
    i++
    tableName = databaseName(tokens[i++], dialect)
  }
  if (tokens[i++]?.text !== '(') throw new Error(t('needCreateParens'))
  const begin = i
  let depth = 1
  while (i < tokens.length && depth) {
    if (tokens[i]!.text === '(') depth++
    if (tokens[i]!.text === ')') depth--
    i++
  }
  if (depth) throw new Error(t('unclosedColParens'))
  const definitions = splitDefinitions(tokens.slice(begin, i - 1))
  const tail = tokens.slice(i)
  if (tail.some(tok => ['CREATE', 'SELECT', 'INSERT', 'ALTER', 'DROP'].includes(upper(tok)))) {
    throw new Error(t('singleTableOnly'))
  }
  if (
    tail.length &&
    ![
      'ENGINE',
      'DEFAULT',
      'CHARSET',
      'CHARACTER',
      'COLLATE',
      'COMMENT',
      'AUTO_INCREMENT',
      'WITHOUT',
      'STRICT',
      'ROW_FORMAT',
    ].includes(upper(tail[0]))
  ) {
    throw new Error(t('unrecognizedTableTail'))
  }
  const columns: DdlParsedColumn[] = []
  const primary: string[] = []
  for (const definition of definitions) {
    let d = definition
    if (upper(d[0]) === 'CONSTRAINT') {
      sqlIdentifier(d[1])
      d = d.slice(2)
    }
    const keyword = upper(d[0])
    if (['PRIMARY', 'FOREIGN', 'UNIQUE', 'CHECK', 'KEY', 'INDEX', 'FULLTEXT', 'SPATIAL'].includes(keyword)) {
      if (!d.some(tok => tok.text === '(')) throw new Error(t('incompleteTableConstraint'))
      if (keyword === 'PRIMARY') {
        if (upper(d[1]) !== 'KEY' || d[2]?.text !== '(' || d.at(-1)?.text !== ')') {
          throw new Error(t('unrecognizedPrimaryKey'))
        }
        primary.push(
          ...splitDefinitions(d.slice(3, -1)).map(part => {
            if (part.length !== 1) throw new Error(t('unrecognizedPrimaryCol'))
            return databaseName(part[0], dialect)
          })
        )
      }
      continue
    }
    columns.push(readColumn(definition, dialect))
  }
  if (!columns.length || columns.length > 1000) throw new Error(t('colCountRange'))
  if (new Set(columns.map(c => c.name)).size !== columns.length) throw new Error(t('duplicateColName'))
  for (const name of primary) {
    const col = columns.find(c => c.name === name)
    if (!col) throw new Error(t('missingPrimaryCol', { name }))
    col.isPrimaryKey = true
    if (
      dialect !== 'sqlite' ||
      (primary.length === 1 && col.dbType === 'INTEGER') ||
      tail.some(tok => ['WITHOUT', 'STRICT'].includes(upper(tok)))
    ) {
      col.nullable = false
    }
  }
  if (dialect === 'sqlite' && tail.some(tok => ['WITHOUT', 'STRICT'].includes(upper(tok)))) {
    for (const definition of definitions) {
      if (
        definition.some((tok, n) => upper(tok) === 'PRIMARY' && upper(definition[n + 1]) === 'KEY') &&
        !['PRIMARY', 'CONSTRAINT'].includes(upper(definition[0]))
      ) {
        const col = columns.find(c => c.name === databaseName(definition[0], dialect))
        if (col) col.nullable = false
      }
    }
  }
  return { tableName, columns }
}

function mapColumnTypes(
  column: DdlParsedColumn,
  dialect: SqlDialect
): { ts: string; go: string; java: string; known: boolean } {
  const type = column.dbType.toUpperCase()
  const base = type.split(/[ (]/)[0]!
  if (type.endsWith('[]')) return { ts: 'unknown', go: 'string', java: 'Object', known: false }
  if (/^(DECIMAL|NUMERIC|NUMBER|MONEY)$/.test(base)) {
    return { ts: 'string', go: 'string', java: 'BigDecimal', known: true }
  }
  if (/^(BIGINT|BIGSERIAL|INT8)$/.test(base) || (dialect === 'mysql' && base === 'SERIAL')) {
    return {
      ts: 'string',
      go: column.unsigned ? 'uint64' : 'int64',
      java: column.unsigned ? 'BigInteger' : 'Long',
      known: true,
    }
  }
  if (/^(BOOL|BOOLEAN)$/.test(base) && dialect !== 'mysql') {
    return { ts: 'boolean', go: 'bool', java: 'Boolean', known: true }
  }
  if (/^(INT|INTEGER|SMALLINT|TINYINT|MEDIUMINT|SERIAL|SMALLSERIAL|INT2|INT4|BOOL|BOOLEAN)$/.test(base)) {
    return {
      ts: dialect === 'sqlite' ? 'string' : 'number',
      go: column.unsigned ? 'uint64' : 'int64',
      java: column.unsigned || dialect === 'sqlite' ? 'Long' : 'Integer',
      known: true,
    }
  }
  if (/^(FLOAT|REAL|DOUBLE)$/.test(base)) return { ts: 'number', go: 'float64', java: 'Double', known: true }
  if (dialect === 'mysql' && base === 'TIME') return { ts: 'string', go: 'string', java: 'String', known: true }
  if (/^(TIMESTAMP|TIMESTAMPTZ|DATETIME|DATE|TIME|TIMETZ)$/.test(base)) {
    return {
      ts: 'string',
      go: 'time.Time',
      java:
        base === 'DATE'
          ? 'LocalDate'
          : (/TIME ZONE/.test(type) && !/WITHOUT/.test(type)) || /^(TIMESTAMPTZ|TIMETZ)$/.test(base)
          ? base.startsWith('TIMESTAMP')
            ? 'OffsetDateTime'
            : 'OffsetTime'
          : /^(TIME|TIMETZ)$/.test(base)
          ? 'LocalTime'
          : 'LocalDateTime',
      known: true,
    }
  }
  if (/^(JSON|JSONB)$/.test(base)) return { ts: 'unknown', go: 'json.RawMessage', java: 'Object', known: true }
  if (/^(BLOB|TINYBLOB|MEDIUMBLOB|LONGBLOB|BINARY|VARBINARY|BYTEA)$/.test(base)) {
    return { ts: 'Uint8Array', go: '[]byte', java: 'byte[]', known: true }
  }
  const known = /^(CHAR|CHARACTER|VARCHAR|NVARCHAR|NCHAR|TEXT|TINYTEXT|MEDIUMTEXT|LONGTEXT|CLOB|UUID|ENUM|SET)$/.test(
    base
  )
  return { ts: known ? 'string' : 'unknown', go: 'string', java: known ? 'String' : 'Object', known }
}

function identifier(name: string, pascal: boolean): string {
  const parts = name.replace(/[^A-Za-z0-9_]/g, '_').split('_').filter(Boolean)
  let value =
    parts.map((p, n) => (n || pascal ? p[0]!.toUpperCase() + p.slice(1) : p[0]!.toLowerCase() + p.slice(1))).join('') ||
    'Field'
  if (/^\d/.test(value)) value = `Field${value}`
  return value
}

const JAVA_RESERVED = new Set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record yield sealed permits'.split(
    ' '
  )
)

const TS_VALID_IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function safeComment(text: string): string {
  return text.replace(/[\r\n\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\\/g, '/').replace(/\*\//g, '* /')
}

interface GeneratedTableParts {
  modelName: string
  tsBlock: string
  goImports: Set<string>
  goBlock: string
  javaImports: Set<string>
  javaBlock: string
  warnings: string[]
}

function generateTableParts(
  tableName: string,
  columns: DdlParsedColumn[],
  dialect: SqlDialect,
  options: Required<DdlCodegenOptions>
): GeneratedTableParts {
  const modelName = identifier(tableName.replace(/^(?:t_|tb_)/i, ''), true) + 'Model'
  const warnings: string[] = []
  const tsLines = [`export interface ${modelName} {`]
  const goFields: string[] = []
  const javaFields: string[] = []
  const goImports = new Set<string>()
  const javaImports = new Set<string>()
  const tsNames = new Set<string>()
  const goNames = new Set<string>()
  const javaNames = new Set<string>()

  if (options.javaLombok) javaImports.add('lombok.Data')
  if (options.javaMybatisPlus) {
    javaImports.add('com.baomidou.mybatisplus.annotation.TableName')
    if (columns.some(c => c.isPrimaryKey)) javaImports.add('com.baomidou.mybatisplus.annotation.TableId')
    javaImports.add('com.baomidou.mybatisplus.annotation.TableField')
  }

  for (const [n, col] of columns.entries()) {
    const mapped = mapColumnTypes(col, dialect)
    if (!mapped.known) warnings.push(t('ddlUnmappedTypeWarn', { name: col.name, dbType: col.dbType }))
    const comment = safeComment(`${col.name}: ${col.dbType}${col.comment ? ' — ' + col.comment : ''}`)

    let tsProp: string
    if (options.namingStyle === 'camel') {
      let camel = identifier(col.name, false)
      if (tsNames.has(camel)) camel += `Field${n + 1}`
      while (tsNames.has(camel)) camel += '_'
      tsNames.add(camel)
      tsProp = TS_VALID_IDENT.test(camel) ? camel : JSON.stringify(camel)
    } else {
      tsProp = JSON.stringify(col.name)
    }
    tsLines.push(`  // ${comment}`, `  ${tsProp}: ${mapped.ts}${col.nullable && mapped.ts !== 'unknown' ? ' | null' : ''};`)

    let goName = identifier(col.name, true)
    let javaName = identifier(col.name, false)
    if (goNames.has(goName)) goName += `Field${n + 1}`
    while (goNames.has(goName)) goName += '_'
    if (JAVA_RESERVED.has(javaName)) javaName += 'Field'
    if (javaNames.has(javaName)) javaName += `Field${n + 1}`
    while (javaNames.has(javaName)) javaName += '_'
    goNames.add(goName)
    javaNames.add(javaName)

    if (mapped.go.startsWith('time.')) goImports.add('time')
    if (mapped.go.startsWith('json.')) goImports.add('encoding/json')

    const validJsonName = [...col.name].every(
      char => /[\p{L}\p{Nd}]/u.test(char) || '!#$%&()*+-./:<=>?@[]^_{|}~ '.includes(char)
    )
    if (!col.name || !validJsonName || col.name === '-' || /[;\\]/.test(col.name)) {
      throw new Error(t('ddlUnsafeGoTag', { name: col.name }))
    }
    const jsonKey = options.namingStyle === 'camel' ? identifier(col.name, false) : col.name
    const tags = options.goGormTag
      ? `json:${JSON.stringify(jsonKey)} gorm:${JSON.stringify('column:' + col.name)}`
      : `json:${JSON.stringify(jsonKey)}`
    goFields.push(`  // ${comment}`, `  ${goName} ${col.nullable ? '*' : ''}${mapped.go} ${JSON.stringify(tags)}`)

    if (['BigInteger', 'BigDecimal'].includes(mapped.java)) javaImports.add(`java.math.${mapped.java}`)
    if (/^(Local|Offset)/.test(mapped.java)) javaImports.add(`java.time.${mapped.java}`)
    const javaVisibility = options.javaLombok ? 'private' : 'public'
    javaFields.push(`  // ${comment}`)
    if (options.javaMybatisPlus) {
      if (col.isPrimaryKey) {
        javaFields.push(`  @TableId(${JSON.stringify(col.name)})`)
      } else {
        javaFields.push(`  @TableField(${JSON.stringify(col.name)})`)
      }
    }
    javaFields.push(`  ${javaVisibility} ${mapped.java} ${javaName};`)
  }
  tsLines.push('}')

  const javaAnnotations: string[] = []
  if (options.javaLombok) javaAnnotations.push('@Data')
  if (options.javaMybatisPlus) javaAnnotations.push(`@TableName(${JSON.stringify(tableName)})`)

  return {
    modelName,
    tsBlock: tsLines.join('\n'),
    goImports,
    goBlock: [`type ${modelName} struct {`, ...goFields, '}'].join('\n'),
    javaImports,
    javaBlock: [...javaAnnotations, `public class ${modelName} {`, ...javaFields, '}'].join('\n'),
    warnings,
  }
}

function assembleGoFile(imports: Set<string>, blocks: string[]): string {
  const importLines = [...imports].sort().map(p => `import ${JSON.stringify(p)}`)
  return ['package models', '', ...importLines, '', blocks.join('\n\n')].join('\n')
}

function assembleJavaFile(imports: Set<string>, blocks: string[]): string {
  const importLines = [...imports].sort().map(p => `import ${p};`)
  return [...importLines, '', blocks.join('\n\n')].join('\n')
}

export function parseDdlToEntities(
  rawDdl: string,
  dialect: SqlDialect = 'mysql',
  rawOptions: DdlCodegenOptions = {}
): DdlParsedResult {
  const options: Required<DdlCodegenOptions> = {
    namingStyle: rawOptions.namingStyle ?? 'snake',
    javaLombok: rawOptions.javaLombok ?? false,
    javaMybatisPlus: rawOptions.javaMybatisPlus ?? false,
    goGormTag: rawOptions.goGormTag ?? true,
  }
  try {
    const tokens = tokenizeSql(rawDdl, dialect).filter(tok => tok.kind !== 'comment' && tok.kind !== 'lineComment')
    const statements = splitDdlStatements(tokens)
    if (statements.length === 0) throw new Error(t('needKeywordInCreate', { word: 'CREATE' }))

    const tables: DdlTableResult[] = []
    const allColumns: DdlParsedColumn[] = []
    const allWarnings: string[] = [t('ddlSkeletonWarn')]
    const allGoImports = new Set<string>()
    const allJavaImports = new Set<string>()
    const tsBlocks: string[] = []
    const goBlocks: string[] = []
    const javaBlocks: string[] = []

    for (const stmt of statements) {
      const parsed = extractSingleTable(stmt, dialect)
      const parts = generateTableParts(parsed.tableName, parsed.columns, dialect, options)
      for (const imp of parts.goImports) allGoImports.add(imp)
      for (const imp of parts.javaImports) allJavaImports.add(imp)
      tsBlocks.push(parts.tsBlock)
      goBlocks.push(parts.goBlock)
      javaBlocks.push(parts.javaBlock)
      allColumns.push(...parsed.columns)
      allWarnings.push(...parts.warnings)

      tables.push({
        tableName: parsed.tableName,
        columns: parsed.columns,
        warnings: [t('ddlSkeletonWarn'), ...parts.warnings],
        generatedCode: {
          typescript: parts.tsBlock,
          golang: assembleGoFile(parts.goImports, [parts.goBlock]),
          java: assembleJavaFile(parts.javaImports, [parts.javaBlock]),
        },
      })
    }

    const tableNames = tables.map(item => item.tableName)
    return {
      isValid: true,
      tableName: tableNames[0] ?? '',
      tableNames,
      columns: allColumns,
      tables,
      warnings: allWarnings,
      generatedCode: {
        typescript: tsBlocks.join('\n\n'),
        golang: assembleGoFile(allGoImports, goBlocks),
        java: assembleJavaFile(allJavaImports, javaBlocks),
      },
    }
  } catch (error) {
    return {
      isValid: false,
      warningMessage: error instanceof Error ? error.message : String(error),
      tableName: '',
      tableNames: [],
      columns: [],
      tables: [],
      warnings: [],
      generatedCode: { typescript: '', golang: '', java: '' },
    }
  }
}
