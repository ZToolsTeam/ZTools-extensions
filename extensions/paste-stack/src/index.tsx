import React, { List, ActionPanel, Action, Icon, Clipboard, LocalStorage, showToast, showHUD, Toast, confirmAlert, useLocale, useState, useEffect, useMemo, useCallback, useRef } from '@ztools/declarative-ui'
import type { PopAndPasteResult, StackItem, StackPopMode } from './types.js'
import {
  STACK_STORAGE_KEY,
  cleanRichTextToPlain,
  parseStackState,
  stackItem,
  subscribeStackClipboard,
  queryHostStackStatus,
  listHostStackItems,
  toggleHostStackRecording,
  setHostStackOrder,
  pushHostStackItem,
  removeHostStackItem,
  clearHostStack,
  popAndPasteFromHostStack
} from './stack-manager.js'
import type { StackState } from './stack-manager.js'
import { callHostTransport } from './native-ipc.js'
import { t } from './i18n.js'
export * from './types.js'
export * from './stack-manager.js'

function fencedBlock(content: string): string {
  const runs = String(content).match(/`+/g) || []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${content}\n${fence}`
}

/**
 * 剪贴板里是否是文件：在访达 / 资源管理器里复制文件时，系统同时放一份文件名文本，
 * 若照常“洗成纯文本”会把复制的文件替换成文件名。宿主不支持查询时按没有文件处理。
 */
async function clipboardHoldsFiles(): Promise<boolean> {
  const res = await callHostTransport<{ files?: unknown }>('clipboard_read_files')
  return res.ok && Array.isArray(res.data?.files) && res.data.files.length > 0
}

export async function CleanClipboardCommand() {
  if (await clipboardHoldsFiles()) throw new Error(t('errClipboardHoldsFiles'))
  const text = cleanRichTextToPlain(await Clipboard.readText() || '')
  if (!text.length) throw new Error(t('errNoTextInClipboard'))
  await Clipboard.copy(text)
  return t('msgRichTextCleaned')
}

/**
 * 全局 no-view 顺次出栈并粘贴命令（paste-stack-pop-next）：
 * 优先调用主进程常驻粘贴栈 clipboard_stack_pop_and_paste；
 * 在未启用主进程粘贴栈服务的环境下兼容从 LocalStorage 出栈粘贴。
 */
export async function pasteStackPopNext(
  optionsOrHost?: { order?: StackPopMode; hostOverride?: unknown } | unknown
): Promise<PopAndPasteResult> {
  const isOpts =
    Boolean(optionsOrHost) &&
    typeof optionsOrHost === 'object' &&
    !Array.isArray(optionsOrHost) &&
    ('order' in (optionsOrHost as Record<string, unknown>) || 'hostOverride' in (optionsOrHost as Record<string, unknown>))
  const order = isOpts ? (optionsOrHost as { order?: StackPopMode }).order : undefined
  const hostOverride = isOpts ? (optionsOrHost as { hostOverride?: unknown }).hostOverride : optionsOrHost

  const hostRes = await popAndPasteFromHostStack(order ? { order } : {}, hostOverride)
  if (!hostRes.unavailable) {
    if (hostRes.empty) {
      await showHUD(t('hudStackEmpty'))
      return { ok: false, remainingCount: 0, errorCode: 'STACK_EMPTY', error: t('hudStackEmpty') }
    }
    if (!hostRes.ok) {
      await showToast({ style: Toast.Style.Failure, title: t('errPopNextFailed'), message: hostRes.error })
      return { ok: false, remainingCount: hostRes.remainingCount, errorCode: hostRes.errorCode, error: hostRes.error }
    }
    await showHUD(t('hudPastedRemaining', { count: hostRes.remainingCount }))
    return {
      ok: true,
      ...(hostRes.popped ? { popped: hostRes.popped } : {}),
      remainingCount: hostRes.remainingCount
    }
  }

  // 兼容旧宿主/测试环境：回落到 LocalStorage 栈顺次出栈
  const raw = await LocalStorage.getItem(STACK_STORAGE_KEY)
  const state = parseStackState(raw)
  if (state.items.length === 0) {
    await showHUD(t('hudStackEmpty'))
    return { ok: false, remainingCount: 0, errorCode: 'STACK_EMPTY', error: t('hudStackEmpty') }
  }
  const useLifo = order === 'lifo'
  const idx = useLifo ? state.items.length - 1 : 0
  const item = state.items[idx]!
  try {
    await Clipboard.paste(item.text)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    await showToast({ style: Toast.Style.Failure, title: t('errPasteFailedKept'), message: msg })
    return { ok: false, remainingCount: state.items.length, error: msg }
  }
  const remainingItems = state.items.filter((_, i) => i !== idx)
  const nextState: StackState = {
    ...state,
    items: remainingItems,
    sent: [...(state.sent || []), { item, index: idx }]
  }
  const saved = await LocalStorage.compareAndSet(STACK_STORAGE_KEY, raw, JSON.stringify(nextState))
  if (!saved) {
    await showToast({ style: Toast.Style.Failure, title: t('errSentSaveFailed'), message: t('errStackChangedKept') })
    return { ok: false, remainingCount: state.items.length, error: t('errStackChangedKept') }
  }
  await showHUD(t('hudPastedRemaining', { count: remainingItems.length }))
  return { ok: true, popped: item, remainingCount: remainingItems.length }
}

export function PasteStack({ featureCode = 'paste-stack-queue' }: { featureCode?: string } = {}) {
  useLocale()
  const [state, setState] = useState<StackState>({ version: 1, items: [], isListening: true })
  const [hostDaemonMode, setHostDaemonMode] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [listenError, setListenError] = useState('')
  const [listening, setListening] = useState(false)
  const [reload, setReload] = useState(0)
  const [search, setSearch] = useState('')
  const [mode, setMode] = useState<StackPopMode | 'sent'>(featureCode === 'paste-stack-lifo' ? 'lifo' : 'fifo')
  const current = useRef(state), expected = useRef<unknown>(undefined), ready = useRef(false), alive = useRef(true)
  const daemonRef = useRef(false)
  const jobs = useRef<Promise<unknown>>(Promise.resolve()), pasting = useRef(false)
  // 宿主粘贴会把内容写入剪贴板，开启剪贴板历史时这次写入同样会广播；忽略一次自己刚发送的内容，避免出栈后又被加回
  const pastedEcho = useRef<{ text: string; until: number } | null>(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false; ready.current = false } }, [])
  const fail = useCallback(async (title: string, error: unknown) => {
    if (alive.current) await showToast({ style: Toast.Style.Failure, title, message: error instanceof Error ? error.message : String(error) })
  }, [])
  const enqueue = useCallback((operation: () => Promise<void>) => {
    const task = jobs.current.then(operation)
    jobs.current = task.catch(() => undefined)
    return task
  }, [])

  const syncFromHostDaemon = useCallback(async (requestedOrder?: StackPopMode) => {
    const [status, listed] = await Promise.all([queryHostStackStatus(), listHostStackItems()])
    if (!status.available) return false
    const effectiveOrder = requestedOrder ?? listed.order ?? status.order
    if (requestedOrder && requestedOrder !== status.order) {
      await setHostStackOrder(requestedOrder)
    }
    const nextState: StackState = {
      version: 1,
      items: listed.items,
      isListening: listed.recording ?? status.recording,
      sent: current.current.sent || []
    }
    current.current = nextState
    ready.current = true
    daemonRef.current = true
    if (alive.current) {
      setHostDaemonMode(true)
      setState(nextState)
      setListening(nextState.isListening)
      if (!requestedOrder && mode !== 'sent' && featureCode === 'paste-stack-queue') {
        setMode(effectiveOrder)
      }
    }
    return true
  }, [featureCode, mode])

  useEffect(() => {
    let active = true
    ready.current = false; setLoading(true); setLoadError('')
    void jobs.current.then(async () => {
      try {
        const status = await queryHostStackStatus()
        if (!active || !alive.current) return
        if (status.available) {
          const initialOrder: StackPopMode | undefined =
            featureCode === 'paste-stack-lifo' ? 'lifo' : featureCode === 'paste-stack-fifo' ? 'fifo' : undefined
          if (initialOrder && initialOrder !== status.order) {
            await setHostStackOrder(initialOrder)
          }
          const listed = await listHostStackItems()
          if (!active || !alive.current) return
          const recording = listed.recording ?? status.recording
          const nextState: StackState = {
            version: 1,
            items: listed.items,
            isListening: recording,
            sent: current.current.sent || []
          }
          current.current = nextState
          ready.current = true
          daemonRef.current = true
          setHostDaemonMode(true)
          setListening(recording)
          setState(nextState)
          if (!initialOrder) {
            setMode(listed.order ?? status.order)
          }
          return
        }
        daemonRef.current = false
        setHostDaemonMode(false)
        const raw = await LocalStorage.getItem(STACK_STORAGE_KEY), value = parseStackState(raw)
        if (!active || !alive.current) return
        current.current = value; expected.current = raw; ready.current = true; setState(value)
      } catch (error) { if (active && alive.current) setLoadError(error instanceof Error ? error.message : String(error)) }
      finally { if (active && alive.current) setLoading(false) }
    })
    return () => { active = false }
  }, [reload, featureCode])

  const save = useCallback(async (next: StackState) => {
    if (!ready.current || !alive.current) throw new Error(t('errReloadStackFirst'))
    const raw = JSON.stringify(next)
    if (next.items.length + (next.sent?.length || 0) > 500 || new TextEncoder().encode(raw).length > 8 * 1024 * 1024) throw new Error(t('errStackLimitReached'))
    const saved = await LocalStorage.compareAndSet(STACK_STORAGE_KEY, expected.current, raw)
    if (!saved) {
      ready.current = false
      if (alive.current) setLoadError(t('errStackChangedOtherWin'))
      throw new Error(t('errStackChangedKept'))
    }
    expected.current = raw; current.current = next
    if (alive.current) setState(next)
  }, [])

  useEffect(() => {
    // 主进程常驻模式下由主进程负责后台监听与持久化，UI 打开时仅拉取增量刷新，无需再走前端本地存储订阅
    if (hostDaemonMode) {
      if (loading || loadError) return
      let active = true
      setListenError('')
      setListening(state.isListening)
      const timer = state.isListening
        ? setInterval(() => {
            if (!active || !alive.current || pasting.current) return
            void listHostStackItems()
              .then((listed) => {
                if (!active || !alive.current) return
                const nextState: StackState = {
                  ...current.current,
                  items: listed.items,
                  ...(typeof listed.recording === 'boolean' ? { isListening: listed.recording } : {})
                }
                current.current = nextState
                setState(nextState)
                setListening(nextState.isListening)
              })
              .catch(() => {
                // 后台定时拉取单次失败不破坏已有列表，用户手动刷新或下一次轮询恢复
              })
          }, 1500)
        : undefined
      const bgTimer = timer as unknown as { unref?: () => void } | undefined
      bgTimer?.unref?.()
      return () => {
        active = false
        if (timer) clearInterval(timer)
      }
    }

    if (loading || loadError || !state.isListening) { setListening(false); return }
    let active = true, dispose: (() => Promise<void>) | undefined
    setListenError(''); setListening(false)
    void subscribeStackClipboard(text => {
      if (!active || !alive.current) return
      const echo = pastedEcho.current
      if (echo && echo.text === text && Date.now() <= echo.until) { pastedEcho.current = null; return }
      void enqueue(async () => {
        if (!active || !alive.current || !current.current.isListening) return
        const items = current.current.items
        if (items.at(-1)?.text === text) return
        await save({ ...current.current, items: [...items, stackItem(text)] })
      }).catch(error => {
        active = false; setListening(false); setListenError(error instanceof Error ? error.message : String(error))
        if (dispose) void dispose().catch(error => { void fail(t('errStopListenFailed'), error) })
      })
    }).then(release => {
      dispose = release
      if (!active || !alive.current) return release()
      setListening(true)
    }).catch(error => { if (active && alive.current) setListenError(error instanceof Error ? error.message : String(error)) })
    return () => {
      active = false
      if (dispose) void dispose().catch(error => { void fail(t('errStopListenFailed'), error) })
    }
  }, [hostDaemonMode, loading, loadError, state.isListening, reload, enqueue, save, fail])

  const mutate = useCallback((update: (value: StackState) => StackState) => enqueue(async () => {
    await save(update(current.current))
  }).catch(error => fail(t('errNotSavedKept'), error)), [enqueue, save, fail])

  const pasteItem = useCallback(async (id: string) => {
    if (pasting.current) return
    pasting.current = true
    let dispatched = false
    try {
      await enqueue(async () => {
        if (!ready.current || !alive.current) throw new Error(t('errReloadStackFirst'))
        const itemIndex = current.current.items.findIndex(value => value.id === id)
        const item = itemIndex >= 0 ? current.current.items[itemIndex] : undefined
        if (!item) throw new Error(t('errItemMissing'))

        if (daemonRef.current) {
          const activeOrder: StackPopMode = mode === 'lifo' ? 'lifo' : 'fifo'
          const isHead = activeOrder === 'lifo' ? itemIndex === current.current.items.length - 1 : itemIndex === 0
          if (isHead) {
            const popped = await popAndPasteFromHostStack({ order: activeOrder })
            if (!popped.ok) {
              if (typeof popped.error === 'string' && popped.error.trim()) {
                throw new Error(popped.error)
              }
              throw new Error(t('errPasteFailedKept'))
            }
          } else {
            await Clipboard.paste(item.text)
            dispatched = true
            await removeHostStackItem(item.id)
          }
          const nextSent = [...(current.current.sent || []), { item, index: itemIndex }]
          current.current = { ...current.current, sent: nextSent }
          await syncFromHostDaemon()
          return
        }

        pastedEcho.current = { text: item.text, until: Date.now() + 5000 }
        try { await Clipboard.paste(item.text) } catch (error) { pastedEcho.current = null; throw error }
        dispatched = true
        await save({ ...current.current, items: current.current.items.filter(value => value.id !== id),
          sent: [...(current.current.sent || []), { item, index: itemIndex }] })
      })
      if (alive.current) await showToast({ style: Toast.Style.Success, title: t('toastSentSuccess') })
    } catch (error) { await fail(dispatched ? t('errSentSaveFailed') : t('errPasteFailedKept'), error) }
    finally { pasting.current = false }
  }, [enqueue, save, fail, mode, syncFromHostDaemon])

  const showingSent = mode === 'sent'
  const restore = (id: string) => {
    if (daemonRef.current) {
      return enqueue(async () => {
        const entry = current.current.sent?.find(e => e.item.id === id)
        if (!entry) throw new Error(t('errSentChanged'))
        await pushHostStackItem(entry.item.text)
        current.current = { ...current.current, sent: current.current.sent?.filter(e => e.item.id !== id) }
        await syncFromHostDaemon()
      }).catch(error => fail(t('errNotSavedKept'), error))
    }
    return mutate(value => {
      const entry = value.sent?.find(entry => entry.item.id === id)
      if (!entry) throw new Error(t('errSentChanged'))
      const items = [...value.items]
      items.splice(Math.min(entry.index, items.length), 0, entry.item)
      return { ...value, items, sent: value.sent?.filter(entry => entry.item.id !== id) }
    })
  }
  const items = useMemo(() => {
    const ordered = mode === 'sent' ? (state.sent || []).map(entry => entry.item).reverse() : mode === 'lifo' ? [...state.items].reverse() : state.items
    const query = search.trim().toLowerCase()
    return ordered.filter(item => !query || item.text.toLowerCase().includes(query))
  }, [state.items, state.sent, mode, search])
  const move = (id: string, otherId?: string) => {
    if (!otherId) return
    return mutate(value => {
      const next = [...value.items], from = next.findIndex(item => item.id === id), to = next.findIndex(item => item.id === otherId)
      if (from >= 0 && to >= 0) [next[from], next[to]] = [next[to], next[from]]
      return { ...value, items: next }
    })
  }
  const retry = () => { setReload(value => value + 1) }
  const handleModeChange = (value: string) => {
    const next = value as StackPopMode | 'sent'
    setMode(next)
    if (daemonRef.current && (next === 'fifo' || next === 'lifo')) {
      void enqueue(async () => {
        await setHostStackOrder(next)
      }).catch(error => fail(t('errNotSavedKept'), error))
    }
  }
  const toggleListening = () => {
    if (daemonRef.current) {
      return enqueue(async () => {
        const res = await toggleHostStackRecording(!current.current.isListening)
        const nextState: StackState = { ...current.current, isListening: res.recording }
        current.current = nextState
        if (alive.current) {
          setState(nextState)
          setListening(res.recording)
        }
      }).catch(error => fail(t('errNotSavedKept'), error))
    }
    return mutate(value => ({ ...value, isListening: !value.isListening }))
  }
  const removeItem = (id: string) => {
    if (daemonRef.current && !showingSent) {
      return enqueue(async () => {
        await removeHostStackItem(id)
        await syncFromHostDaemon()
      }).catch(error => fail(t('errNotSavedKept'), error))
    }
    if (daemonRef.current && showingSent) {
      const nextState: StackState = { ...current.current, sent: current.current.sent?.filter(entry => entry.item.id !== id) }
      current.current = nextState
      setState(nextState)
      return Promise.resolve()
    }
    return mutate(value => showingSent ? { ...value, sent: value.sent?.filter(entry => entry.item.id !== id) } : { ...value, items: value.items.filter(current => current.id !== id) })
  }
  const clean = async () => { try { await showToast({ style: Toast.Style.Success, title: await CleanClipboardCommand() }) } catch (error) { await fail(t('errCleanFailed'), error) } }
  const currentListCount = showingSent ? (state.sent?.length || 0) : state.items.length
  const handleClear = async () => {
    if (currentListCount === 0) return
    const confirmed = await confirmAlert({
      title: showingSent ? t('confirmClearSentTitle') : t('confirmClearQueueTitle'),
      message: showingSent ? t('confirmClearSentMsg', { count: currentListCount }) : t('confirmClearQueueMsg', { count: currentListCount }),
      primaryAction: { title: showingSent ? t('btnClearSent') : t('btnClearQueue'), style: 'destructive' },
      dismissAction: { title: t('cancelBtn') }
    })
    if (!confirmed) return
    if (daemonRef.current) {
      if (showingSent) {
        const nextState: StackState = { ...current.current, sent: [] }
        current.current = nextState
        setState(nextState)
        return
      }
      await enqueue(async () => {
        await clearHostStack()
        await syncFromHostDaemon()
      }).catch(error => fail(t('errNotSavedKept'), error))
      return
    }
    await mutate(value => showingSent ? { ...value, sent: [] } : { ...value, items: [] })
  }
  const isSearching = Boolean(search.trim())
  const noMatches = isSearching && items.length === 0
  return <List isLoading={loading} searchText={search} onSearchTextChange={setSearch} searchBarPlaceholder={t('searchPlaceholder')} isShowingDetail={!loading && !loadError && items.length > 0}
    searchBarAccessory={<List.Dropdown value={mode} onChange={handleModeChange} tooltip={t('modeTooltip')}>
      <List.Dropdown.Item title={t('modeFifo')} value="fifo" /><List.Dropdown.Item title={t('modeLifo')} value="lifo" /><List.Dropdown.Item title={t('modeSent')} value="sent" />
    </List.Dropdown>}
    filterBar={{ summaryText: loadError || listenError || t('summaryStatus', {
      listenStatus: listening
        ? (hostDaemonMode ? t('statusBackgroundRecording') : t('statusListening'))
        : state.isListening ? t('statusConnecting') : t('statusPaused'),
      pending: state.items.length,
      sent: state.sent?.length || 0
    }),
      actions: loadError || listenError ? [{ id: 'retry', title: t('btnRetry'), onAction: retry }] : noMatches || loading ? [] : [
        // 空状态时底栏主动作已是切换监听，顶部工具栏放洗纯文本；有条目时监听开关回到工具栏
        ...(!items.length
          ? [{ id: 'clean', title: t('actionCleanClipboard'), onAction: clean }]
          : [{ id: 'listen', title: state.isListening ? t('btnPauseListen') : t('btnStartListen'), onAction: toggleListening }]),
        ...(currentListCount > 0 ? [{ id: 'clear', title: showingSent ? t('btnClearSent') : t('btnClearQueue'), style: 'destructive' as const, onAction: () => { void handleClear() } }] : [])
      ] }}
    actions={loading || loadError || listenError ? undefined : noMatches ? <ActionPanel>
      <Action title={t('actionClearSearch')} icon={Icon.XMarkCircle} onAction={() => setSearch('')} />
    </ActionPanel> : <ActionPanel>
      <Action title={state.isListening ? t('btnPauseListen') : t('btnStartListen')} icon={state.isListening ? Icon.Pause : Icon.Play} onAction={toggleListening} />
      <Action title={t('actionCleanClipboard')} icon={Icon.Text} onAction={clean} />
    </ActionPanel>}>
    {!loading && !loadError && !listenError && !items.length ? <List.Item id="empty-state" icon={Icon.Clipboard}
      title={isSearching ? t('emptyNoMatch') : showingSent ? t('emptySent') : state.isListening ? t('emptyListening') : t('emptyPaused')}
      subtitle={isSearching ? t('emptyNoMatchSub') : showingSent ? t('emptySentSub') : t('emptyUsageSub')} /> : null}
    {items.map((item: StackItem, index: number) => <List.Item key={item.id} id={item.id} title={item.textPreview} subtitle={t('charCount', { count: item.charCount })} icon={Icon.Text} accessories={[{ tag: showingSent ? t('tagSentRestorable') : t('tagPendingOrder', { index: index + 1 }) }]}
      detail={<List.Item.Detail markdown={fencedBlock(item.text)} metadata={<List.Item.Detail.Metadata>
        <List.Item.Detail.Metadata.Label title={t('metaStatus')} text={showingSent ? t('tagSentRestorable') : t('tagPendingOrder', { index: index + 1 })} />
        <List.Item.Detail.Metadata.Label title={t('metaCharCount')} text={t('charCount', { count: item.charCount })} />
      </List.Item.Detail.Metadata>} />}
      actions={<ActionPanel>
        <Action title={showingSent ? t('actionRestore') : t('actionPasteSend')} icon={Icon.ArrowUp} onAction={() => showingSent ? restore(item.id) : pasteItem(item.id)} />
        <Action.CopyToClipboard title={t('actionCopyItem')} content={item.text} shortcut={{ modifiers: ['ctrl'], key: 'c' }} />
        {!hostDaemonMode && !showingSent && !isSearching && index > 0 && <Action title={t('actionMoveUp')} icon={Icon.ArrowUp} shortcut={{ modifiers: ['ctrl', 'shift'], key: 'arrowUp' }} onAction={() => move(item.id, items[index - 1]?.id)} />}
        {!hostDaemonMode && !showingSent && !isSearching && index < items.length - 1 && <Action title={t('actionMoveDown')} icon={Icon.ArrowDown} shortcut={{ modifiers: ['ctrl', 'shift'], key: 'arrowDown' }} onAction={() => move(item.id, items[index + 1]?.id)} />}
        <Action title={showingSent ? t('actionRemoveSent') : t('actionRemoveQueue')} icon={Icon.Trash} style={Action.Style.Destructive} shortcut={{ modifiers: ['ctrl'], key: 'backspace' }} onAction={() => removeItem(item.id)} />
      </ActionPanel>} />)}
  </List>
}
export const PasteStackCommand = PasteStack
export const commands = {
  'paste-stack-queue': PasteStack,
  'paste-stack-fifo': () => PasteStack({ featureCode: 'paste-stack-fifo' }),
  'paste-stack-lifo': () => PasteStack({ featureCode: 'paste-stack-lifo' }),
  'paste-stack-pop-next': pasteStackPopNext,
  'paste-clean-text': CleanClipboardCommand
}
export default PasteStack
