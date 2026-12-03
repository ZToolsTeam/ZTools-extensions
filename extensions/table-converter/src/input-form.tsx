import React, { Form, ActionPanel, Action, useState, useNavigation, useLocale, showToast, Toast } from '@ztools/declarative-ui'
import { detectAndParse } from './table-service.js'
import type { DelimiterOption, SourceFormat, SqlDialect } from './types.js'
import { t } from './i18n.js'

export interface TableInput {
  text: string
  source: SourceFormat
  delimiter: DelimiterOption
  sqlTableName: string
  sqlDialect: SqlDialect
  sqlIncludeDdl: boolean
}

export function TableInputForm({
  initial,
  hasHeader,
  onApply
}: {
  initial: TableInput
  hasHeader: boolean
  onApply: (value: TableInput) => void
}) {
  useLocale()
  const [text, setText] = useState(initial.text)
  const [source, setSource] = useState<SourceFormat>(initial.source)
  const [delimiter, setDelimiter] = useState<DelimiterOption>(initial.delimiter)
  const [sqlTableName, setSqlTableName] = useState(initial.sqlTableName)
  const [sqlDialect, setSqlDialect] = useState<SqlDialect>(initial.sqlDialect)
  const [sqlIncludeDdl, setSqlIncludeDdl] = useState(initial.sqlIncludeDdl)
  const { pop } = useNavigation()

  const apply = async () => {
    try {
      detectAndParse(text, hasHeader, source, delimiter)
      if (!sqlTableName || sqlTableName.includes('\0')) throw new Error(t('errSqlTableNameInvalid'))
      onApply({ text, source, delimiter, sqlTableName, sqlDialect, sqlIncludeDdl })
      pop()
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastInputInvalid'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }

  return (
    <Form
      navigationTitle={t('formNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('formSubmitTitle')} onSubmit={apply} />
        </ActionPanel>
      }
    >
      <Form.TextArea id="text" title={t('formFieldText')} value={text} onChange={setText} info={t('formFieldTextInfo')} autoFocus={true} />
      <Form.Dropdown id="source" title={t('formFieldSource')} value={source} onChange={value => setSource(value as SourceFormat)}>
        <Form.Dropdown.Item value="auto" title={t('sourceAuto')} />
        <Form.Dropdown.Item value="csv" title="CSV" />
        <Form.Dropdown.Item value="tsv" title={t('sourceTsv')} />
        <Form.Dropdown.Item value="json" title={t('sourceJson')} />
        <Form.Dropdown.Item value="markdown" title={t('sourceMarkdown')} />
        <Form.Dropdown.Item value="html" title={t('sourceHtml')} />
        <Form.Dropdown.Item value="sql" title={t('sourceSql')} />
      </Form.Dropdown>
      <Form.Dropdown id="delimiter" title={t('formFieldDelimiter')} value={delimiter} onChange={value => setDelimiter(value as DelimiterOption)}>
        <Form.Dropdown.Item value="auto" title={t('delimiterAuto')} />
        <Form.Dropdown.Item value="," title={t('delimiterComma')} />
        <Form.Dropdown.Item value={'\t'} title={t('delimiterTab')} />
        <Form.Dropdown.Item value=";" title={t('delimiterSemicolon')} />
        <Form.Dropdown.Item value="|" title={t('delimiterPipe')} />
      </Form.Dropdown>
      <Form.Separator />
      <Form.TextField id="sqlTableName" title={t('formFieldSqlTable')} value={sqlTableName} onChange={setSqlTableName} info={t('formFieldSqlTableInfo')} />
      <Form.Dropdown id="sqlDialect" title={t('formFieldSqlDialect')} value={sqlDialect} onChange={value => setSqlDialect(value as SqlDialect)}>
        <Form.Dropdown.Item value="sqlite" title="SQLite" />
        <Form.Dropdown.Item value="mysql" title="MySQL" />
        <Form.Dropdown.Item value="postgresql" title="PostgreSQL" />
      </Form.Dropdown>
      <Form.Checkbox id="sqlIncludeDdl" title={t('formFieldSqlDdl')} label={t('formFieldSqlDdlLabel')} value={sqlIncludeDdl} onChange={setSqlIncludeDdl} />
    </Form>
  )
}
