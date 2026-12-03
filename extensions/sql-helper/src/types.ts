export type SqlDialect = 'mysql' | 'postgresql' | 'sqlite'

export type SqlHelperTab = 'formatter' | 'mybatis' | 'ddl'

export type SqlKeywordCase = 'preserve' | 'upper' | 'lower'

export type DdlNamingStyle = 'camel' | 'snake'

export interface SqlFormatOptions {
  keywordCase?: SqlKeywordCase
  indentWidth?: 2 | 4
}

export interface FormattedSqlOutput {
  beautified: string
  minified: string
  charCount: number
  lineCount: number
}

export interface MyBatisParamItem {
  value: string
  type: string
  injectedSqlPart: string
}

export interface MyBatisParsedResult {
  isSuccess: boolean
  hasCountMismatch: boolean
  errorMessage?: string
  rawPreparing: string
  mergedSql: string
  beautifiedMergedSql: string
  minifiedMergedSql?: string
  paramCountDisplay: string
  placeholderCount: number
  params: MyBatisParamItem[]
  preparingLine?: number
  parametersLine?: number
}

export interface MyBatisLogEntry extends MyBatisParsedResult {
  index: number
  summary: string
}

export interface MyBatisBatchResult {
  isSuccess: boolean
  errorMessage?: string
  entries: MyBatisLogEntry[]
  successCount: number
  failureCount: number
  combinedBeautifiedSql: string
  combinedMinifiedSql: string
}

export interface DdlCodegenOptions {
  namingStyle?: DdlNamingStyle
  javaLombok?: boolean
  javaMybatisPlus?: boolean
  goGormTag?: boolean
}

export interface DdlParsedColumn {
  name: string
  dbType: string
  nullable: boolean
  comment?: string
  unsigned?: boolean
  isPrimaryKey?: boolean
}

export interface DdlTableResult {
  tableName: string
  columns: DdlParsedColumn[]
  warnings: string[]
  generatedCode: {
    typescript: string
    golang: string
    java: string
  }
}

export interface DdlParsedResult {
  isValid: boolean
  warningMessage?: string
  tableName: string
  tableNames: string[]
  columns: DdlParsedColumn[]
  tables: DdlTableResult[]
  warnings: string[]
  generatedCode: {
    typescript: string
    golang: string
    java: string
  }
}

export interface ClipboardSqlHint {
  tab: SqlHelperTab
  count: number
  preview: string
}
