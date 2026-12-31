import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  Color,
  Clipboard,
  confirmAlert,
  showToast,
  ToastStyle,
  useNavigation,
  useState,
  useMemo,
  useRef,
  useEffect,
  useLocale,
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import type {
  CodeTargetLang,
  CurlHistoryEntry,
  HttpResponseSnapshot,
  ParsedCurlRequest,
} from './types.js'
import {
  parseCurlCommand,
  buildCurlCommand,
  generateCodeFromCurl,
  executeCurlRequest,
} from './curl-service.js'
import {
  DEFAULT_TIMEOUT_MS,
  MAX_HISTORY_ITEMS,
  loadHistory,
  saveHistoryEntries,
  upsertHistoryEntry,
  removeHistoryEntry,
  filterHistoryEntries,
  formatShortUrl,
  formatUrlHost,
  formatRelativeTime,
  formatBytes,
} from './history-service.js'
import { RequestEditorForm } from './request-editor-form.js'

export * from './types.js'
export * from './curl-service.js'
export * from './history-service.js'
export { RequestEditorForm } from './request-editor-form.js'

/** 是否运行在 macOS：Mac 用户只会从开发者工具复制 bash 写法，说明里不提 cmd / PowerShell */
export function isMacPlatform(): boolean {
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator
  return /Mac/i.test(String(nav?.platform || nav?.userAgent || ''))
}

/** 支持的复制格式与续行写法，按平台给 */
export function copyFormatHint(mac: boolean = isMacPlatform()): string {
  return mac ? t('hint.copyFormatMac') : t('hint.copyFormatWin')
}

/** 生成不会被内容里的反引号提前截断的 Markdown 代码块 */
function fenced(content: string, lang = ''): string {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${lang}\n${content}\n${fence}`
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function langDisplayLabel(lang: CodeTargetLang): string {
  switch (lang) {
    case 'curl': return 'cURL'
    case 'fetch': return 'JavaScript Fetch'
    case 'axios': return 'TypeScript Axios'
    case 'python': return 'Python Requests'
    case 'go': return 'Go net/http'
  }
}

function langShortTag(lang: CodeTargetLang): string {
  switch (lang) {
    case 'curl': return 'cURL'
    case 'fetch': return 'Fetch'
    case 'axios': return 'Axios'
    case 'python': return 'Python'
    case 'go': return 'Go'
  }
}

function langFenceId(lang: CodeTargetLang): string {
  switch (lang) {
    case 'curl': return 'bash'
    case 'python': return 'python'
    case 'go': return 'go'
    case 'fetch':
    case 'axios':
      return 'ts'
  }
}

function looksLikeDirectCurlOrUrl(trimmed: string): boolean {
  return (
    /^https?:\/\//i.test(trimmed) ||
    /^curl(?:\.exe)?(?:\s|$)/i.test(trimmed) ||
    trimmed.startsWith('-')
  )
}

function findHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

function responseBodyMarkdown(snap: HttpResponseSnapshot | null, ignoredOptions: string[]): string {
  const notes: string[] = []
  if (ignoredOptions.length > 0) notes.push(t('note.ignoredOptions', { list: ignoredOptions.join(', ') }))
  if (snap && snap.ignoredHeaders.length > 0) notes.push(t('note.ignoredHeaders', { list: snap.ignoredHeaders.join(', ') }))
  const noteText = notes.length > 0 ? `\n\n${notes.map((n) => `- ${n}`).join('\n')}` : ''
  if (!snap) return t('response.empty', { notes: noteText })
  const bodyBlock = snap.bodyText.length > 0
    ? fenced(snap.bodyText, snap.isJson ? 'json' : 'text')
    : t('response.emptyBody')
  return t('response.title', {
    status: snap.status,
    statusText: snap.statusText,
    elapsedMs: snap.elapsedMs,
    size: formatBytes(snap.sizeBytes),
    notes: noteText,
    body: bodyBlock,
  })
}

function responseHeadersMarkdown(snap: HttpResponseSnapshot | null): string {
  if (!snap) return t('responseHeaders.empty')
  const entries = Object.entries(snap.responseHeaders)
  if (entries.length === 0) {
    return t('responseHeaders.noneReturned', {
      status: snap.status,
      statusText: snap.statusText,
    })
  }
  const rows = entries
    .map(([k, v]) => `| \`${escapeMdCell(k)}\` | ${escapeMdCell(v)} |`)
    .join('\n')
  return [
    t('responseHeaders.heading', {
      count: entries.length,
      status: snap.status,
      statusText: snap.statusText,
    }),
    '',
    `| ${t('responseHeaders.colName')} | ${t('responseHeaders.colValue')} |`,
    '| --- | --- |',
    rows,
  ].join('\n')
}

function requestInspectMarkdown(parsed: ParsedCurlRequest): string {
  const sections: string[] = [
    t('detail.requestHeading', { method: parsed.method }),
    '',
    fenced(parsed.url, 'text'),
  ]

  try {
    const u = new URL(parsed.url)
    const params = Array.from(u.searchParams.entries())
    if (params.length > 0) {
      sections.push('', t('detail.requestQueryHeading', { count: params.length }), '')
      sections.push(`| ${t('responseHeaders.colName')} | ${t('responseHeaders.colValue')} |`)
      sections.push('| --- | --- |')
      for (const [k, v] of params) {
        sections.push(`| \`${escapeMdCell(k)}\` | ${escapeMdCell(v)} |`)
      }
    }
  } catch {
    // URL already validated during parse; ignore searchParams extraction error
  }

  const headerEntries = Object.entries(parsed.headers)
  sections.push('', t('detail.requestHeadersHeading', { count: headerEntries.length }), '')
  if (headerEntries.length === 0) {
    sections.push(t('detail.requestHeadersEmpty'))
  } else {
    sections.push(`| ${t('responseHeaders.colName')} | ${t('responseHeaders.colValue')} |`)
    sections.push('| --- | --- |')
    for (const [k, v] of headerEntries) {
      sections.push(`| \`${escapeMdCell(k)}\` | ${escapeMdCell(v)} |`)
    }
  }

  if (parsed.body !== undefined) {
    let formattedBody = parsed.body
    let bodyLang = 'text'
    try {
      const obj = JSON.parse(parsed.body)
      formattedBody = JSON.stringify(obj, null, 2)
      bodyLang = 'json'
    } catch {
      bodyLang = 'text'
    }
    sections.push('', t('detail.requestBodyHeading'), '', fenced(formattedBody, bodyLang))
  }

  if (parsed.ignoredOptions && parsed.ignoredOptions.length > 0) {
    sections.push('', `- ${t('note.ignoredOptions', { list: parsed.ignoredOptions.join(', ') })}`)
  }

  return sections.join('\n')
}

function historyPreviewMarkdown(entry: CurlHistoryEntry): string {
  const lines: string[] = [
    t('detail.historyPreviewHeading', { method: entry.method }),
    '',
    fenced(entry.rawCommand, 'bash'),
  ]
  if (entry.lastStatus !== undefined) {
    lines.push(
      '',
      t('detail.historyLastStatus', {
        status: entry.lastStatus,
        statusText: entry.lastStatusText ?? '',
        elapsedMs: entry.lastElapsedMs ?? 0,
        size: formatBytes(entry.lastSizeBytes ?? 0),
      }),
    )
  }
  return lines.join('\n')
}

export function CurlHttpCommand() {
  useLocale()
  const { push } = useNavigation()
  // 初始为空，不预填示例请求
  const [rawCurl, setRawCurl] = useState<string>('')
  const [timeoutMs, setTimeoutMs] = useState<number>(DEFAULT_TIMEOUT_MS)
  const [targetLang, setTargetLang] = useState<CodeTargetLang>('fetch')
  const [responseSnap, setResponseSnap] = useState<HttpResponseSnapshot | null>(null)
  const [isSending, setIsSending] = useState<boolean>(false)
  const [selectedItemId, setSelectedItemId] = useState<string | undefined>(undefined)
  const [history, setHistory] = useState<CurlHistoryEntry[]>([])
  const historyRef = useRef<CurlHistoryEntry[]>([])
  const requestRevision = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    void loadHistory().then((loaded) => {
      if (!mounted.current) return
      historyRef.current = loaded
      setHistory(loaded)
    })
    return () => {
      mounted.current = false
      requestRevision.current += 1
    }
  }, [])

  const persistHistory = async (next: CurlHistoryEntry[]): Promise<void> => {
    historyRef.current = next
    if (mounted.current) setHistory(next)
    try {
      await saveHistoryEntries(next)
    } catch (err) {
      if (mounted.current) {
        await showToast({
          style: ToastStyle.Failure,
          title: t('toast.historySaveFailed'),
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
  }

  const replaceRequest = (value: string, nextTimeoutMs?: number): void => {
    requestRevision.current += 1
    setRawCurl(value)
    if (nextTimeoutMs !== undefined) setTimeoutMs(nextTimeoutMs)
    setResponseSnap(null)
  }

  const trimmedInput = rawCurl.trim()

  const inputMode = useMemo(() => {
    if (!trimmedInput) {
      return { kind: 'empty' as const }
    }
    if (!looksLikeDirectCurlOrUrl(trimmedInput)) {
      const matchedHistory = filterHistoryEntries(history, trimmedInput)
      if (matchedHistory.length > 0) {
        return { kind: 'historySearch' as const, matches: matchedHistory }
      }
    }
    try {
      const parsed = parseCurlCommand(trimmedInput)
      const generatedCode = generateCodeFromCurl(parsed, targetLang)
      const canonicalCurl = buildCurlCommand(parsed, { multiline: true })
      return { kind: 'parsed' as const, parsed, generatedCode, canonicalCurl }
    } catch (err) {
      return {
        kind: 'error' as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [trimmedInput, targetLang, history])

  const handleSendRequest = async (
    overrideParsed?: ParsedCurlRequest,
    overrideTimeoutMs?: number,
  ): Promise<void> => {
    const targetParsed = overrideParsed ?? (inputMode.kind === 'parsed' ? inputMode.parsed : null)
    if (!targetParsed || isSending) return
    const effectiveTimeout = overrideTimeoutMs ?? timeoutMs
    const { method, url } = targetParsed
    // DELETE / PUT 会删除或覆盖服务器上的数据，发送前请用户确认；取消或无法确认时不发送
    if (method === 'DELETE' || method === 'PUT') {
      const confirmed = await confirmAlert({
        title: t('confirm.title', { method }),
        message: t('confirm.message', {
          url,
          warning: method === 'DELETE' ? t('confirm.deleteWarning') : t('confirm.putWarning'),
        }),
        primaryAction: { title: t('confirm.primary', { method }), style: 'destructive' },
        dismissAction: { title: t('confirm.cancel') },
      })
      if (!confirmed) return
    }
    const revision = requestRevision.current
    setIsSending(true)
    setResponseSnap(null)
    try {
      const snap = await executeCurlRequest(targetParsed, { timeoutMs: effectiveTimeout })
      if (revision !== requestRevision.current) return
      setResponseSnap(snap)
      setSelectedItemId('curl-response-body')
      const nextHistory = upsertHistoryEntry(historyRef.current, targetParsed, {
        timeoutMs: effectiveTimeout,
        response: snap,
      })
      await persistHistory(nextHistory)
      await showToast({
        style: snap.ok ? ToastStyle.Success : ToastStyle.Failure,
        title: `HTTP ${snap.status} (${snap.elapsedMs}ms)`,
        message: formatBytes(snap.sizeBytes),
      })
    } catch (err) {
      if (revision !== requestRevision.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toast.requestFailed'),
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      if (mounted.current) setIsSending(false)
    }
  }

  const handleLoadClipboard = async (): Promise<void> => {
    try {
      const clip = await Clipboard.readText()
      if (!clip || !clip.trim()) {
        await showToast({
          style: ToastStyle.Failure,
          title: t('toast.clipboardEmpty'),
          message: t('toast.clipboardEmptyMsg'),
        })
        return
      }
      replaceRequest(clip.trim())
      await showToast({
        style: ToastStyle.Success,
        title: t('toast.clipboardLoaded'),
      })
    } catch (err) {
      await showToast({
        style: ToastStyle.Failure,
        title: t('toast.clipboardReadFailed'),
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleApplyFromForm = (
    parsed: ParsedCurlRequest,
    nextTimeoutMs: number,
    sendImmediately: boolean,
  ): void => {
    replaceRequest(parsed.rawCommand, nextTimeoutMs)
    setSelectedItemId('curl-response-body')
    if (sendImmediately) {
      void handleSendRequest(parsed, nextTimeoutMs)
    } else {
      const nextHistory = upsertHistoryEntry(historyRef.current, parsed, {
        timeoutMs: nextTimeoutMs,
      })
      void persistHistory(nextHistory)
    }
  }

  const createEditorForm = (initialReq?: ParsedCurlRequest | null, initialTimeout?: number) => (
    <RequestEditorForm
      initialRequest={initialReq ?? (inputMode.kind === 'parsed' ? inputMode.parsed : null)}
      initialTimeoutMs={initialTimeout ?? timeoutMs}
      onApply={handleApplyFromForm}
    />
  )

  const handleOpenEditorForm = (initialReq?: ParsedCurlRequest | null, initialTimeout?: number): void => {
    push(createEditorForm(initialReq, initialTimeout))
  }

  const handleLoadHistoryEntry = (entry: CurlHistoryEntry, replay: boolean): void => {
    replaceRequest(entry.rawCommand, entry.timeoutMs)
    setSelectedItemId('curl-response-body')
    if (replay) {
      const parsed: ParsedCurlRequest = {
        method: entry.method,
        url: entry.url,
        headers: { ...entry.headers },
        ...(entry.body !== undefined ? { body: entry.body } : {}),
        rawCommand: entry.rawCommand,
        ignoredOptions: [],
      }
      void handleSendRequest(parsed, entry.timeoutMs)
    }
  }

  const handleDeleteHistory = async (id: string): Promise<void> => {
    const next = removeHistoryEntry(historyRef.current, id)
    await persistHistory(next)
    await showToast({
      style: ToastStyle.Success,
      title: t('toast.historyDeleted'),
    })
  }

  const handleClearHistory = async (): Promise<void> => {
    if (historyRef.current.length === 0) return
    const confirmed = await confirmAlert({
      title: t('confirm.clearHistoryTitle'),
      message: t('confirm.clearHistoryMessage', { count: historyRef.current.length }),
      primaryAction: { title: t('confirm.clearHistoryPrimary'), style: 'destructive' },
      dismissAction: { title: t('confirm.cancel') },
    })
    if (!confirmed) return
    await persistHistory([])
    await showToast({
      style: ToastStyle.Success,
      title: t('toast.historyCleared'),
    })
  }

  const summaryText = (() => {
    if (inputMode.kind === 'parsed') {
      if (responseSnap) {
        return t('summary.response', {
          status: responseSnap.status,
          statusText: responseSnap.statusText,
          elapsedMs: responseSnap.elapsedMs,
          size: formatBytes(responseSnap.sizeBytes),
        })
      }
      return t('summary.ready', {
        method: inputMode.parsed.method,
        url: formatShortUrl(inputMode.parsed.url),
        count: Object.keys(inputMode.parsed.headers).length,
      })
    }
    if (inputMode.kind === 'error') {
      return t('error.parseTitle')
    }
    if (history.length > 0) {
      return t('summary.historyOnly', { count: history.length })
    }
    return isMacPlatform() ? t('empty.subtitleMac') : t('empty.subtitle')
  })()

  const filterBarActions = inputMode.kind === 'parsed'
    ? [
        {
          id: 'send-request',
          title: t('action.sendRequest'),
          style: 'primary',
          onAction: () => void handleSendRequest(),
        },
        {
          id: 'edit-request-form',
          title: t('action.editRequestForm'),
          style: 'secondary',
          onAction: () => handleOpenEditorForm(),
        },
        {
          id: 'load-clipboard',
          title: t('action.loadClipboard'),
          style: 'secondary',
          onAction: () => void handleLoadClipboard(),
        },
      ]
    : [
        {
          id: 'edit-request-form',
          title: t('action.editRequestForm'),
          style: 'primary',
          onAction: () => handleOpenEditorForm(null),
        },
        {
          id: 'load-clipboard',
          title: t('action.pasteFromClipboard'),
          style: 'secondary',
          onAction: () => void handleLoadClipboard(),
        },
      ]

  const renderRequestActions = (
    parsed: ParsedCurlRequest,
    generatedCode: string,
    canonicalCurl: string,
    preferCopyCode = false,
  ) => {
    const responseHeadersText = responseSnap
      ? Object.entries(responseSnap.responseHeaders)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\n')
      : ''

    return (
      <ActionPanel>
        {preferCopyCode ? (
          <Action.CopyToClipboard
            title={t('action.copyCode', { lang: langDisplayLabel(targetLang) })}
            content={generatedCode}
          />
        ) : (
          <Action
            title={t('action.sendRequest')}
            icon={Icon.Play}
            onAction={() => void handleSendRequest()}
          />
        )}
        {preferCopyCode ? (
          <Action
            title={t('action.sendRequest')}
            icon={Icon.Play}
            onAction={() => void handleSendRequest()}
          />
        ) : (
          <Action.CopyToClipboard
            title={t('action.copyCode', { lang: langDisplayLabel(targetLang) })}
            content={generatedCode}
          />
        )}
        <Action.Push
          title={t('action.editRequestForm')}
          icon={Icon.Pencil}
          target={createEditorForm(parsed)}
          shortcut={{ modifiers: ['ctrl'], key: 'e' }}
        />
        {responseSnap && (
          <Action.CopyToClipboard
            title={t('action.copyResponse')}
            content={responseSnap.bodyText}
            shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }}
          />
        )}
        {responseHeadersText && (
          <Action.CopyToClipboard
            title={t('action.copyResponseHeaders')}
            content={responseHeadersText}
          />
        )}
        <Action.CopyToClipboard
          title={t('action.copyCurl')}
          content={canonicalCurl}
        />
        <Action
          title={t('action.loadClipboard')}
          icon={Icon.Clipboard}
          onAction={() => void handleLoadClipboard()}
        />
      </ActionPanel>
    )
  }

  const renderHistoryItem = (entry: CurlHistoryEntry) => {
    const entryParsed: ParsedCurlRequest = {
      method: entry.method,
      url: entry.url,
      headers: { ...entry.headers },
      ...(entry.body !== undefined ? { body: entry.body } : {}),
      rawCommand: entry.rawCommand,
      ignoredOptions: [],
    }
    const statusTag = entry.lastStatus !== undefined
      ? entry.lastStatus >= 200 && entry.lastStatus < 300
        ? { tag: `${entry.lastStatus}` }
        : { tag: { value: `${entry.lastStatus}`, color: Color.Red } }
      : null

    return (
      <List.Item
        key={entry.id}
        id={`history-${entry.id}`}
        title={`${entry.method} ${formatShortUrl(entry.url)}`}
        subtitle={formatUrlHost(entry.url)}
        icon={Icon.Clock}
        accessories={[
          ...(statusTag ? [statusTag] : []),
          { text: formatRelativeTime(entry.updatedAt) },
        ]}
        detail={
          <List.Item.Detail
            markdown={historyPreviewMarkdown(entry)}
            metadata={
              <List.Item.Detail.Metadata>
                <List.Item.Detail.Metadata.Label title={t('meta.method')} text={entry.method} />
                <List.Item.Detail.Metadata.Label title={t('meta.url')} text={entry.url} />
                <List.Item.Detail.Metadata.Label
                  title={t('meta.headerCount')}
                  text={t('meta.headerCountValue', { count: Object.keys(entry.headers).length })}
                />
                <List.Item.Detail.Metadata.Label
                  title={t('meta.body')}
                  text={
                    entry.body
                      ? t('meta.bodyChars', { count: entry.body.length })
                      : t('meta.noBody')
                  }
                />
                {entry.lastStatus !== undefined && (
                  <List.Item.Detail.Metadata.Label
                    title={t('meta.status')}
                    text={`HTTP ${entry.lastStatus} ${entry.lastStatusText ?? ''}`.trim()}
                  />
                )}
              </List.Item.Detail.Metadata>
            }
          />
        }
        actions={
          <ActionPanel>
            <Action
              title={t('action.loadAndReplay')}
              icon={Icon.Play}
              onAction={() => handleLoadHistoryEntry(entry, true)}
            />
            <Action
              title={t('action.loadHistory')}
              icon={Icon.ArrowRight}
              onAction={() => handleLoadHistoryEntry(entry, false)}
            />
            <Action.Push
              title={t('action.editRequestForm')}
              icon={Icon.Pencil}
              target={createEditorForm(entryParsed, entry.timeoutMs)}
              shortcut={{ modifiers: ['ctrl'], key: 'e' }}
            />
            <Action.CopyToClipboard
              title={t('action.copyCurl')}
              content={entry.rawCommand}
            />
            <Action
              title={t('action.deleteHistory')}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={() => void handleDeleteHistory(entry.id)}
            />
            <Action
              title={t('action.clearHistory')}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={() => void handleClearHistory()}
            />
          </ActionPanel>
        }
      />
    )
  }

  const responseHeaderCount = responseSnap ? Object.keys(responseSnap.responseHeaders).length : 0
  const responseContentType = responseSnap
    ? findHeaderCaseInsensitive(responseSnap.responseHeaders, 'content-type')
    : undefined

  return (
    <List
      isShowingDetail={true}
      isLoading={isSending}
      searchBarPlaceholder={t('search.placeholder')}
      searchText={rawCurl}
      onSearchTextChange={(val: string) => replaceRequest(val)}
      selectedItemId={selectedItemId}
      onSelectionChange={(id: string | null) => setSelectedItemId(id ?? undefined)}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('dropdown.tooltip')}
          value={targetLang}
          onChange={(val: string) => setTargetLang(val as CodeTargetLang)}
        >
          <List.Dropdown.Item title="cURL" value="curl" />
          <List.Dropdown.Item title="JavaScript Fetch" value="fetch" />
          <List.Dropdown.Item title="TypeScript Axios" value="axios" />
          <List.Dropdown.Item title="Python Requests" value="python" />
          <List.Dropdown.Item title="Go net/http" value="go" />
        </List.Dropdown>
      }
      filterBar={{
        summaryText,
        actions: filterBarActions,
      }}
    >
      {inputMode.kind === 'empty' && history.length === 0 && (
        <List.Item
          id="curl-empty"
          title={t('empty.title')}
          subtitle={isMacPlatform() ? t('empty.subtitleMac') : t('empty.subtitle')}
          icon={Icon.Clipboard}
          detail={
            <List.Item.Detail
              markdown={isMacPlatform() ? t('empty.markdownMac') : t('empty.markdown')}
            />
          }
          actions={
            <ActionPanel>
              <Action
                title={t('action.pasteFromClipboard')}
                icon={Icon.Clipboard}
                onAction={() => void handleLoadClipboard()}
              />
              <Action.Push
                title={t('action.editRequestForm')}
                icon={Icon.Pencil}
                target={createEditorForm(null)}
                shortcut={{ modifiers: ['ctrl'], key: 'e' }}
              />
            </ActionPanel>
          }
        />
      )}

      {inputMode.kind === 'error' && (
        <List.Section title={t('section.parseError')}>
          <List.Item
            id="curl-parse-error"
            title={t('error.parseTitle')}
            subtitle={inputMode.error.replace(/^[A-Z_]+:\s*/, '')}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: { value: t('tag.syntaxError'), color: Color.Red } }]}
            detail={
              <List.Item.Detail
                markdown={
                  isMacPlatform()
                    ? t('error.parseMarkdownMac', { code: fenced(inputMode.error, 'text') })
                    : t('error.parseMarkdown', { code: fenced(inputMode.error, 'text') })
                }
              />
            }
            actions={
              <ActionPanel>
                <Action
                  title={t('action.pasteFromClipboard')}
                  icon={Icon.Clipboard}
                  onAction={() => void handleLoadClipboard()}
                />
                <Action.Push
                  title={t('action.editRequestForm')}
                  icon={Icon.Pencil}
                  target={createEditorForm(null)}
                  shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                />
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {inputMode.kind === 'parsed' && (
        <List.Section title={t('section.currentRequest')}>
          <List.Item
            id="curl-response-body"
            title={t('view.responseBody')}
            subtitle={
              responseSnap
                ? responseSnap.isJson
                  ? t('view.responseBodySubJson', { size: formatBytes(responseSnap.sizeBytes) })
                  : t('view.responseBodySubText', { size: formatBytes(responseSnap.sizeBytes) })
                : t('view.responseBodySubEmpty')
            }
            icon={Icon.Document}
            accessories={[
              responseSnap
                ? responseSnap.ok
                  ? { tag: `${responseSnap.status} ${responseSnap.statusText}` }
                  : {
                      tag: {
                        value: `${responseSnap.status} ${responseSnap.statusText}`,
                        color: Color.Red,
                      },
                    }
                : { tag: t('tag.pending') },
            ]}
            detail={
              <List.Item.Detail
                markdown={responseBodyMarkdown(responseSnap, inputMode.parsed.ignoredOptions ?? [])}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.method')}
                      text={inputMode.parsed.method}
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.url')}
                      text={inputMode.parsed.url}
                    />
                    {responseSnap && (
                      <List.Item.Detail.Metadata.Label
                        title={t('meta.status')}
                        text={`HTTP ${responseSnap.status} ${responseSnap.statusText}`}
                      />
                    )}
                    {responseSnap && (
                      <List.Item.Detail.Metadata.Label
                        title={t('meta.elapsed')}
                        text={`${responseSnap.elapsedMs}ms · ${formatBytes(responseSnap.sizeBytes)}`}
                      />
                    )}
                    {responseContentType && (
                      <List.Item.Detail.Metadata.Label
                        title={t('meta.contentType')}
                        text={responseContentType}
                      />
                    )}
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.timeout')}
                      text={`${timeoutMs}ms`}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={renderRequestActions(
              inputMode.parsed,
              inputMode.generatedCode,
              inputMode.canonicalCurl,
            )}
          />

          <List.Item
            id="curl-response-headers"
            title={t('view.responseHeaders')}
            subtitle={t('view.responseHeadersSub')}
            icon={Icon.List}
            accessories={[
              { tag: t('view.responseHeadersCount', { count: responseHeaderCount }) },
            ]}
            detail={
              <List.Item.Detail
                markdown={responseHeadersMarkdown(responseSnap)}
              />
            }
            actions={renderRequestActions(
              inputMode.parsed,
              inputMode.generatedCode,
              inputMode.canonicalCurl,
            )}
          />

          <List.Item
            id="curl-generated-code"
            title={t('view.generatedCode')}
            subtitle={t('view.generatedCodeSub', { lang: langDisplayLabel(targetLang) })}
            icon={Icon.Code}
            accessories={[{ tag: langShortTag(targetLang) }]}
            detail={
              <List.Item.Detail
                markdown={`${t('detail.codeHeading', { lang: langDisplayLabel(targetLang) })}\n\n${fenced(
                  inputMode.generatedCode,
                  langFenceId(targetLang),
                )}`}
              />
            }
            actions={renderRequestActions(
              inputMode.parsed,
              inputMode.generatedCode,
              inputMode.canonicalCurl,
              true,
            )}
          />

          <List.Item
            id="curl-request-inspect"
            title={t('view.requestInspect')}
            subtitle={t('view.requestInspectSub', {
              count: Object.keys(inputMode.parsed.headers).length,
              bodyInfo: inputMode.parsed.body
                ? t('meta.bodyChars', { count: inputMode.parsed.body.length })
                : t('meta.noBody'),
            })}
            icon={Icon.Terminal}
            accessories={[{ tag: inputMode.parsed.method }]}
            detail={
              <List.Item.Detail
                markdown={requestInspectMarkdown(inputMode.parsed)}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.method')}
                      text={inputMode.parsed.method}
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.url')}
                      text={inputMode.parsed.url}
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.headerCount')}
                      text={t('meta.headerCountValue', {
                        count: Object.keys(inputMode.parsed.headers).length,
                      })}
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.body')}
                      text={
                        inputMode.parsed.body
                          ? t('meta.bodyChars', { count: inputMode.parsed.body.length })
                          : t('meta.noBody')
                      }
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('meta.timeout')}
                      text={`${timeoutMs}ms`}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={renderRequestActions(
              inputMode.parsed,
              inputMode.generatedCode,
              inputMode.canonicalCurl,
            )}
          />
        </List.Section>
      )}

      {inputMode.kind === 'historySearch' && (
        <List.Section title={t('section.historySearch', { count: inputMode.matches.length })}>
          {inputMode.matches.map(renderHistoryItem)}
        </List.Section>
      )}

      {inputMode.kind !== 'historySearch' && history.length > 0 && (
        <List.Section title={t('section.history', { count: history.length, max: MAX_HISTORY_ITEMS })}>
          {history.map(renderHistoryItem)}
        </List.Section>
      )}
    </List>
  )
}

export default CurlHttpCommand
