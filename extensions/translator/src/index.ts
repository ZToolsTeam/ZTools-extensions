import {
  List,
  ActionPanel,
  Action,
  Icon,
  Color,
  Clipboard,
  useState,
  useEffect,
  useLocale,
  useRef,
  showToast,
  showHUD,
  Toast,
  FilterBar
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  TranslationResult,
  TranslationHistoryEntry,
  TranslatorEngineMode,
  buildDirectNamingResult,
  describeTranslateError,
  englishTextOf,
  fetchTranslationHistoryFromHost,
  formatIdentifierCase,
  getTranslatorConfigFromHost,
  languageName,
  setTranslatorConfigToHost,
  startInteractiveSelectionTranslate,
  translateSelectedWithHost,
  translateTextWithHost,
  triggerQuickTranslatePopup
} from './logic.js'
import { isRealElectronHost } from './native-ipc.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

function readLaunchContext(): { featureCode: string; initialText: string } {
  const scope = ((globalThis as Record<string, unknown>).window || globalThis) as {
    __ztoolsLaunchContext?: { pluginId?: string; featureCode?: string; selectedText?: string; query?: string }
  }
  const ctx = scope.__ztoolsLaunchContext
  if (!ctx || (ctx.pluginId && ctx.pluginId !== 'translator')) return { featureCode: '', initialText: '' }
  return {
    featureCode: String(ctx.featureCode || '').trim(),
    initialText: String(ctx.selectedText || ctx.query || '').trim()
  }
}

function readLaunchFeature(): string {
  return readLaunchContext().featureCode
}

function quoteLines(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

function buildDetailMarkdown(result: TranslationResult): string {
  return [
    t('detailHeadingTrans'),
    '',
    quoteLines(result.translatedText),
    '',
    '---',
    '',
    t('detailHeadingOrigWithLang', { lang: languageName(result.sourceLanguage) }),
    '',
    quoteLines(result.originalText)
  ].join('\n')
}

async function copyWithToast(text: string, successTitle: string, message?: string): Promise<void> {
  try {
    await Clipboard.copy(text)
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t('toastCopyFailed'),
      message: err instanceof Error ? err.message : String(err)
    })
    return
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, ...(message ? { message } : {}) })
}

export const TRANSLATE_DEBOUNCE_MS = 180

function namingActions(english: string, onCopied?: () => void) {
  const camel = formatIdentifierCase(english, 'camel')
  const snake = formatIdentifierCase(english, 'snake')
  const constant = formatIdentifierCase(english, 'constant')
  return {
    camel: Action({
      title: t('actionCopyCamel'),
      icon: Icon.Code,
      shortcut: { modifiers: ['ctrl', 'shift'], key: '1' },
      onAction: async () => {
        await copyWithToast(camel, t('toastCopiedCamel'), camel)
        onCopied?.()
      }
    }),
    snake: Action({
      title: t('actionCopySnake'),
      icon: Icon.Code,
      shortcut: { modifiers: ['ctrl', 'shift'], key: '2' },
      onAction: async () => {
        await copyWithToast(snake, t('toastCopiedSnake'), snake)
        onCopied?.()
      }
    }),
    constant: Action({
      title: t('actionCopyConstant'),
      icon: Icon.Code,
      shortcut: { modifiers: ['ctrl', 'shift'], key: '3' },
      onAction: async () => {
        await copyWithToast(constant, t('toastCopiedConstant'), constant)
        onCopied?.()
      }
    })
  }
}

function buildResultItem(result: TranslationResult, namingMode: boolean, onCopied?: (r: TranslationResult) => void) {
  const english = englishTextOf(result)
  const hasIdentifier = Boolean(english && formatIdentifierCase(english, 'camel'))
  const isDirect = result.sourceLanguage === result.targetLanguage
  const notifyCopied = onCopied ? () => onCopied(result) : undefined

  const copyTranslation = Action({
    title: isDirect ? t('actionCopyOriginal') : t('actionCopyTranslation'),
    icon: Icon.CopyClipboard,
    shortcut: { modifiers: ['ctrl'], key: 'c' },
    onAction: async () => {
      await copyWithToast(result.translatedText, isDirect ? t('toastCopiedOriginal') : t('toastCopiedTranslation'), result.translatedText)
      notifyCopied?.()
    }
  })
  const copyBilingual = Action({
    title: t('actionCopyBilingual'),
    icon: Icon.Clipboard,
    shortcut: { modifiers: ['ctrl', 'shift'], key: 'c' },
    onAction: async () => {
      await copyWithToast(`${result.originalText}\n${result.translatedText}`, t('toastCopiedBilingual'))
      notifyCopied?.()
    }
  })

  const children: ReturnType<typeof Action>[] = []
  if (hasIdentifier) {
    const naming = namingActions(english, notifyCopied)
    if (namingMode) {
      children.push(naming.camel, naming.snake, naming.constant, copyTranslation)
      if (!isDirect) children.push(copyBilingual)
    } else {
      children.push(copyTranslation)
      if (!isDirect) children.push(copyBilingual)
      children.push(naming.camel, naming.snake)
    }
  } else {
    children.push(copyTranslation)
    if (!isDirect) children.push(copyBilingual)
  }

  const metadata = [
    List.Item.Detail.Metadata.Label({
      title: t('metaDirection'),
      text: isDirect ? languageName(result.sourceLanguage) : `${languageName(result.sourceLanguage)} → ${languageName(result.targetLanguage)}`
    }),
    List.Item.Detail.Metadata.Label({ title: t('metaSource'), text: result.engineLabel })
  ]
  if (hasIdentifier) {
    metadata.push(
      List.Item.Detail.Metadata.Separator(),
      List.Item.Detail.Metadata.Label({ title: 'camelCase', text: formatIdentifierCase(english, 'camel') }),
      List.Item.Detail.Metadata.Label({ title: 'snake_case', text: formatIdentifierCase(english, 'snake') })
    )
  }

  return List.Item({
    id: 'translation-result',
    title: namingMode && hasIdentifier ? formatIdentifierCase(english, 'camel') : result.translatedText,
    subtitle: result.originalText,
    icon: { source: Icon.Text, tintColor: Color.SecondaryText },
    accessories: [{ tag: { value: isDirect ? t('tagDirect') : `${languageName(result.sourceLanguage)}→${languageName(result.targetLanguage)}` } }],
    detail: List.Item.Detail({
      markdown: buildDetailMarkdown(result),
      metadata: List.Item.Detail.Metadata({ children: metadata })
    }),
    actions: ActionPanel({ title: t('panelTranslation'), children })
  })
}

function buildHistoryItems(history: TranslationHistoryEntry[], historyError: string) {
  return historyError
    ? [
        List.Item({
          id: 'history-failed',
          title: t('errReadHistoryFailed'),
          subtitle: historyError,
          icon: { source: Icon.ExclamationMark, tintColor: Color.SecondaryText }
        })
      ]
    : history.map((h) =>
        List.Item({
          id: h.id,
          title: h.translatedText,
          subtitle: h.originalText,
          icon: { source: Icon.Clock, tintColor: Color.SecondaryText },
          accessories: [
            { tag: { value: `${languageName(h.sourceLanguage)}→${languageName(h.targetLanguage)}` } },
            ...(h.timestampText ? [{ text: h.timestampText }] : [])
          ],
          detail: List.Item.Detail({
            markdown: [t('detailHeadingTrans'), '', quoteLines(h.translatedText), '', '---', '', t('detailHeadingOrig'), '', quoteLines(h.originalText)].join('\n')
          }),
          actions: ActionPanel({
            title: t('panelHistory'),
            children: [
              Action({
                title: t('actionCopyTranslation'),
                icon: Icon.CopyClipboard,
                shortcut: { modifiers: ['ctrl'], key: 'c' },
                onAction: () => copyWithToast(h.translatedText, t('toastCopiedTranslation'), h.translatedText)
              }),
              Action({
                title: t('actionCopyBilingual'),
                icon: Icon.Clipboard,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'c' },
                onAction: () => copyWithToast(`${h.originalText}\n${h.translatedText}`, t('toastCopiedBilingual'))
              })
            ]
          })
        })
      )
}

const ENGINE_CYCLE: TranslatorEngineMode[] = ['auto', 'online', 'ai', 'offline']

function engineModeLabel(mode: TranslatorEngineMode): string {
  if (mode === 'online') return t('engineModeOnline')
  if (mode === 'ai') return t('engineModeAi')
  if (mode === 'offline') return t('engineModeOffline')
  return t('engineModeAuto')
}

export function TranslatorCommand() {
  useLocale()
  const inClient = isRealElectronHost()
  const launch = readLaunchContext()
  const namingMode = launch.featureCode === 'translate-naming'
  const [searchText, setSearchText] = useState(launch.initialText)
  const [engineMode, setEngineMode] = useState<TranslatorEngineMode>('auto')
  const [result, setResult] = useState<TranslationResult | null>(null)
  const [errorText, setErrorText] = useState('')
  const [history, setHistory] = useState<TranslationHistoryEntry[]>([])
  const [historyError, setHistoryError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  // 输入防抖 180ms + 递增序号只采用最后一次请求的结果，避免逐字发 IPC 且中间态污染历史
  const seqRef = useRef(0)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const skipDebounceTextRef = useRef<string | null>(null)
  const engineModeRef = useRef<TranslatorEngineMode>(engineMode)
  engineModeRef.current = engineMode
  const latestSearchTextRef = useRef(searchText)
  latestSearchTextRef.current = searchText

  function rememberHistory(r: TranslationResult) {
    setHistory((prev) => [
      {
        id: `hist-${Date.now()}`,
        originalText: r.originalText,
        translatedText: r.translatedText,
        sourceLanguage: r.sourceLanguage,
        targetLanguage: r.targetLanguage,
        timestampText: t('justNow')
      },
      ...prev.filter((h) => h.originalText !== r.originalText)
    ].slice(0, 15))
  }

  async function runTranslate(inputText: string, _options?: { mode?: TranslatorEngineMode }) {
    const text = inputText.trim()
    const seq = ++seqRef.current
    if (!inClient || !text) {
      setResult(null)
      setErrorText('')
      setIsLoading(false)
      return
    }
    if (namingMode) {
      const direct = buildDirectNamingResult(text)
      if (direct) {
        setResult(direct)
        setErrorText('')
        setIsLoading(false)
        return
      }
    }
    setIsLoading(true)
    const outcome = await translateTextWithHost(text)
    if (seq !== seqRef.current) return
    setIsLoading(false)
    if (outcome.ok) {
      setResult(outcome.result)
      setErrorText('')
      rememberHistory(outcome.result)
    } else {
      setResult(null)
      setErrorText(outcome.error)
    }
  }

  useEffect(() => {
    if (!inClient) return
    ;(async () => {
      const cfg = await getTranslatorConfigFromHost()
      if (cfg?.mode) {
        engineModeRef.current = cfg.mode
        setEngineMode(cfg.mode)
      }
      const res = await fetchTranslationHistoryFromHost()
      if (res.ok) {
        // 本次打开后新翻译的条目排在前面，客户端已有的记录接在后面，按原文去重
        setHistory((prev) => {
          const seen = new Set(prev.map((h) => h.originalText))
          const merged = [...prev]
          for (const h of res.items) {
            if (seen.has(h.originalText)) continue
            seen.add(h.originalText)
            merged.push(h)
          }
          return merged.slice(0, 15)
        })
        setHistoryError('')
      } else {
        setHistoryError(resolveErrorMessage(res, t('errReadHistoryFailed')))
      }
    })()
  }, [])

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const text = searchText.trim()
    if (!inClient || !text) {
      ++seqRef.current
      setResult(null)
      setErrorText('')
      setIsLoading(false)
      return
    }
    if (namingMode) {
      const direct = buildDirectNamingResult(text)
      if (direct) {
        ++seqRef.current
        setResult(direct)
        setErrorText('')
        setIsLoading(false)
        return
      }
    }
    if (skipDebounceTextRef.current === searchText) {
      skipDebounceTextRef.current = null
      return
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null
      void runTranslate(searchText)
    }, TRANSLATE_DEBOUNCE_MS)
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }
  }, [searchText])

  async function handlePasteAndTranslate() {
    let clip = ''
    try {
      clip = String((await Clipboard.readText()) ?? '').trim()
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastClipboardReadFailed'),
        message: err instanceof Error ? err.message : String(err)
      })
      return
    }
    if (!clip) {
      await showToast({ style: Toast.Style.Failure, title: t('toastClipboardEmpty'), message: t('toastClipboardEmptyMsg') })
      return
    }
    if (clip === searchText.trim()) {
      await runTranslate(clip)
      return
    }
    skipDebounceTextRef.current = clip
    setSearchText(clip)
    await runTranslate(clip)
  }

  async function handleStartInteractiveSelection() {
    const seq = ++seqRef.current
    setIsLoading(true)
    const outcome = await startInteractiveSelectionTranslate()
    if (seq !== seqRef.current) return
    setIsLoading(false)
    if (outcome.ok) {
      skipDebounceTextRef.current = outcome.result.originalText
      setSearchText(outcome.result.originalText)
      setResult(outcome.result)
      setErrorText('')
      rememberHistory(outcome.result)
      return
    }
    if (outcome.canceled) {
      if (outcome.reason === 'timeout') {
        await showToast({
          style: Toast.Style.Failure,
          title: t('toastSelectionTimeout'),
          message: t('toastSelectionTimeoutMsg')
        })
      } else if (outcome.reason === 'unsupported') {
        await showToast({
          style: Toast.Style.Failure,
          title: t('toastSelectionUnsupported'),
          message: resolveErrorMessage({ error: outcome.error }, t('toastSelectionEmptyMsg'))
        })
      }
      return
    }
    await showToast({
      style: Toast.Style.Failure,
      title: t('toastSelectionEmpty'),
      message: resolveErrorMessage({ error: outcome.error }, t('toastSelectionEmptyMsg'))
    })
  }

  async function handleTranslateSelection() {
    const seq = ++seqRef.current
    setIsLoading(true)
    const outcome = await translateSelectedWithHost()
    if (seq !== seqRef.current) return
    setIsLoading(false)
    if (outcome.ok) {
      skipDebounceTextRef.current = outcome.result.originalText
      setSearchText(outcome.result.originalText)
      setResult(outcome.result)
      setErrorText('')
      rememberHistory(outcome.result)
    } else {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSelectionEmpty'),
        message: resolveErrorMessage({ error: outcome.error }, t('toastSelectionEmptyMsg'))
      })
    }
  }

  async function handleSelectEngineMode(nextMode: TranslatorEngineMode) {
    if (!ENGINE_CYCLE.includes(nextMode)) return
    engineModeRef.current = nextMode
    setEngineMode(nextMode)
    const updated = await setTranslatorConfigToHost({ mode: nextMode })
    const effective = updated?.mode || nextMode
    if (effective !== nextMode) {
      engineModeRef.current = effective
      setEngineMode(effective)
    }
    await showToast({
      style: Toast.Style.Success,
      title: t('toastEngineSwitched', { mode: engineModeLabel(effective) })
    })
    const currentText = latestSearchTextRef.current
    if (currentText.trim()) {
      await runTranslate(currentText, { mode: effective })
    }
  }

  async function handleCycleEngineMode() {
    const nextIdx = (ENGINE_CYCLE.indexOf(engineModeRef.current) + 1) % ENGINE_CYCLE.length
    const nextMode = ENGINE_CYCLE[nextIdx] || 'auto'
    await handleSelectEngineMode(nextMode)
  }

  const placeholder = namingMode ? t('placeholderNaming') : t('placeholderDefault')

  if (!inClient) {
    return List({
      searchBarPlaceholder: placeholder,
      children: [
        List.Section({
          title: t('sectionTranslate'),
          children: [
            List.Item({
              id: 'translator-client-required',
              title: t('notInClient'),
              subtitle: t('clientRequiredSub'),
              icon: { source: Icon.Info }
            })
          ]
        })
      ]
    })
  }

  let resultItem
  if (result) {
    resultItem = buildResultItem(result, namingMode, rememberHistory)
  } else if (errorText) {
    resultItem = List.Item({
      id: 'translation-failed',
      title: t('failedTitle'),
      subtitle: describeTranslateError(errorText),
      icon: { source: Icon.ExclamationMark, tintColor: Color.SecondaryText },
      detail: List.Item.Detail({ markdown: t('failedMarkdown', { reason: describeTranslateError(errorText) }) }),
      actions: ActionPanel({
        title: t('panelTranslation'),
        children: [
          Action({
            title: t('actionRetryTranslate'),
            icon: Icon.Repeat,
            shortcut: { modifiers: ['ctrl'], key: 'r' },
            onAction: () => { void runTranslate(searchText) }
          }),
          ...(searchText.trim()
            ? [
                Action({
                  title: t('actionCopyOriginal'),
                  icon: Icon.CopyClipboard,
                  shortcut: { modifiers: ['ctrl', 'shift'], key: 'c' },
                  onAction: () => copyWithToast(searchText.trim(), t('toastCopiedOriginal'), searchText.trim())
                })
              ]
            : [])
        ]
      })
    })
  } else {
    resultItem = List.Item({
      id: 'translation-empty',
      title: namingMode ? t('emptyTitleNaming') : t('emptyTitleDefault'),
      subtitle: t('emptySubtitle'),
      icon: { source: Icon.Info, tintColor: Color.SecondaryText },
      detail: List.Item.Detail({
        markdown: t('emptyDetailMarkdown')
      }),
      actions: ActionPanel({
        title: t('panelTranslation'),
        children: [
          Action({
            title: t('actionTranslateClipboard'),
            icon: Icon.Clipboard,
            onAction: handlePasteAndTranslate
          }),
          Action({
            title: t('actionStartSelection'),
            icon: Icon.Text,
            shortcut: { modifiers: ['ctrl'], key: 'enter' },
            onAction: handleStartInteractiveSelection
          }),
          Action({
            title: t('actionTranslateSelection'),
            icon: Icon.Document,
            onAction: handleTranslateSelection
          }),
          Action({
            title: t('actionSwitchEngine', { mode: engineModeLabel(engineMode) }),
            icon: Icon.Gear,
            onAction: handleCycleEngineMode
          })
        ]
      })
    })
  }

  const historyChildren = buildHistoryItems(history, historyError)

  return List({
    searchText,
    searchBarPlaceholder: placeholder,
    onSearchTextChange: setSearchText,
    isShowingDetail: true,
    isLoading,
    searchBarAccessory: List.Dropdown({
      tooltip: t('engineModeTooltip'),
      value: engineMode,
      onChange: (next) => handleSelectEngineMode(next as TranslatorEngineMode),
      children: ENGINE_CYCLE.map((mode) =>
        List.Dropdown.Item({
          title: engineModeLabel(mode),
          value: mode
        })
      )
    }),
    filterBar: FilterBar({
      summaryText: result
        ? `${result.sourceLanguage === result.targetLanguage ? t('summaryDirectEn') : `${languageName(result.sourceLanguage)} → ${languageName(result.targetLanguage)}`} · ${result.engineLabel}`
        : t('summaryIdle', { mode: engineModeLabel(engineMode) }),
      actions: [
        {
          id: 'start-selection-btn',
          label: t('actionStartSelection'),
          title: t('actionStartSelection'),
          style: 'primary',
          onAction: handleStartInteractiveSelection
        },
        {
          id: 'paste-translate-btn',
          label: t('actionTranslateClipboard'),
          title: t('actionTranslateClipboard'),
          style: 'secondary',
          onAction: handlePasteAndTranslate
        }
      ]
    }),
    children: [
      List.Section({ title: namingMode ? t('sectionNaming') : t('sectionResult'), children: [resultItem] }),
      ...(historyChildren.length > 0
        ? [List.Section({ title: historyError ? t('sectionHistory') : t('sectionHistoryCount', { count: history.length }), children: historyChildren })]
        : [])
    ]
  })
}

/**
 * 全局快捷键划词翻译（no-view 模式）：
 * 在任意外部应用选中文本后按绑定的全局热键，由宿主抓取选区并在光标附近弹出轻量译文浮窗。
 */
export async function translateSelection(): Promise<void> {
  const res = await triggerQuickTranslatePopup({})
  if (!res.ok) {
    await showHUD(resolveErrorMessage({ error: res.error }, t('toastSelectionEmpty')))
  }
}

export const commands = {
  'translate-selection': translateSelection,
  'translate-standard': TranslatorCommand,
  'translate-naming': TranslatorCommand
}

export default TranslatorCommand
