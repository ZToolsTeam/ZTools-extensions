import type { PopAndPasteResult, StackItem, StackPopMode } from './types.js'
import { callHostTransport } from './native-ipc.js'
import { t } from './i18n.js'

export const STACK_STORAGE_KEY = 'paste-stack-state-v1'
export interface StackState { version: 1; items: StackItem[]; isListening: boolean; sent?: Array<{ item: StackItem; index: number }> }

export interface HostStackStatus {
  available: boolean
  recording: boolean
  order: StackPopMode
  count: number
}

function isHostMethodUnavailable(res: { ok: boolean; error?: string; errorCode?: string }): boolean {
  if (res.ok) return false
  const code = String(res.errorCode || '').toUpperCase()
  if (
    code === 'METHOD_NOT_AVAILABLE' ||
    code === 'NO_WINDOW_ENV' ||
    code === 'METHOD_NOT_FOUND' ||
    code === 'NOT_SUPPORTED' ||
    code === 'CHANNEL_NOT_IMPLEMENTED'
  ) {
    return true
  }
  const msg = String(res.error || '')
  return /METHOD_NOT_AVAILABLE|NO_WINDOW_ENV|METHOD_NOT_FOUND|NOT_SUPPORTED|CHANNEL_NOT_IMPLEMENTED|unknown method/i.test(msg)
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null
}

/** 将宿主后台粘贴栈返回的原始条目规范化为 StackItem */
export function normalizeHostStackItem(raw: unknown, fallbackIdx = 0): StackItem | null {
  if (typeof raw === 'string') {
    return raw.length > 0 ? stackItem(raw) : null
  }
  const rec = asObj(raw)
  if (!rec) return null
  const text = typeof rec.text === 'string' ? rec.text : typeof rec.content === 'string' ? rec.content : ''
  if (!text.length) return null
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `host-stk-${fallbackIdx}-${text.length}`
  const tsRaw = Number(rec.timestamp ?? rec.createdAt ?? rec.addedAt ?? Date.now())
  const timestamp = Number.isFinite(tsRaw) && tsRaw > 0 ? tsRaw : Date.now()
  const textPreview =
    typeof rec.textPreview === 'string' && rec.textPreview.length
      ? rec.textPreview
      : text.replace(/\s+/g, ' ').slice(0, 60) || t('blankTextPreview')
  const sourceApp =
    typeof rec.sourceApp === 'string' && rec.sourceApp.trim()
      ? rec.sourceApp.trim()
      : t('sourceSystemClipboard')
  return {
    id,
    text,
    textPreview,
    charCount: text.length,
    timestamp,
    timeAgo: typeof rec.timeAgo === 'string' && rec.timeAgo ? rec.timeAgo : t('justNow'),
    sourceApp
  }
}

function parseOrder(value: unknown): StackPopMode {
  return String(value || '').toLowerCase() === 'lifo' ? 'lifo' : 'fifo'
}

/** 查询主进程常驻粘贴栈状态；旧宿主或无后台服务时返回 available: false */
export async function queryHostStackStatus(hostOverride?: unknown): Promise<HostStackStatus> {
  const res = await callHostTransport<unknown>('clipboard_stack_status', {}, hostOverride)
  if (isHostMethodUnavailable(res)) {
    return { available: false, recording: false, order: 'fifo', count: 0 }
  }
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_status failed')
  }
  const data = asObj(res.data) ?? {}
  const recording = Boolean(data.recording ?? data.isRecording ?? data.isListening ?? data.enabled ?? false)
  const order = parseOrder(data.order ?? data.mode)
  const countNum = Number(data.count ?? data.size ?? data.length ?? 0)
  return {
    available: true,
    recording,
    order,
    count: Number.isFinite(countNum) && countNum >= 0 ? Math.floor(countNum) : 0
  }
}

/** 读取主进程常驻粘贴栈条目列表 */
export async function listHostStackItems(hostOverride?: unknown): Promise<{ items: StackItem[]; recording?: boolean; order?: StackPopMode }> {
  const res = await callHostTransport<unknown>('clipboard_stack_list', {}, hostOverride)
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_list failed')
  }
  const data = asObj(res.data)
  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.stack)
        ? data.stack
        : []
  const items: StackItem[] = []
  for (let i = 0; i < rawList.length; i++) {
    const normalized = normalizeHostStackItem(rawList[i], i)
    if (normalized) items.push(normalized)
  }
  const hasRec = data && ('recording' in data || 'isRecording' in data || 'isListening' in data)
  const hasOrder = data && ('order' in data || 'mode' in data)
  return {
    items,
    ...(hasRec ? { recording: Boolean(data.recording ?? data.isRecording ?? data.isListening) } : {}),
    ...(hasOrder ? { order: parseOrder(data.order ?? data.mode) } : {})
  }
}

/** 切换主进程后台粘贴栈录制开关 */
export async function toggleHostStackRecording(
  enabled?: boolean,
  hostOverride?: unknown
): Promise<{ recording: boolean }> {
  const params = typeof enabled === 'boolean' ? { enabled } : {}
  let res = await callHostTransport<unknown>('clipboard_stack_toggle_recording', params, hostOverride)
  if (!res.ok && typeof enabled === 'boolean' && /INVALID_REQUEST|unknown|unexpected/i.test(String(res.error || res.errorCode || ''))) {
    res = await callHostTransport<unknown>('clipboard_stack_toggle_recording', {}, hostOverride)
  }
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_toggle_recording failed')
  }
  const data = asObj(res.data) ?? {}
  const recording =
    typeof data.recording === 'boolean'
      ? data.recording
      : typeof data.isRecording === 'boolean'
        ? data.isRecording
        : typeof data.enabled === 'boolean'
          ? data.enabled
          : typeof enabled === 'boolean'
            ? enabled
            : true
  return { recording }
}

/** 设置主进程后台粘贴栈出栈顺序（fifo / lifo） */
export async function setHostStackOrder(order: StackPopMode, hostOverride?: unknown): Promise<StackPopMode> {
  const res = await callHostTransport<unknown>('clipboard_stack_set_order', { order }, hostOverride)
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_set_order failed')
  }
  const data = asObj(res.data)
  return data && ('order' in data || 'mode' in data) ? parseOrder(data.order ?? data.mode) : order
}

/** 向主进程后台粘贴栈压入一条文本 */
export async function pushHostStackItem(text: string, hostOverride?: unknown): Promise<void> {
  const res = await callHostTransport<unknown>('clipboard_stack_push', { text }, hostOverride)
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_push failed')
  }
}

/** 从主进程后台粘贴栈移除指定条目 */
export async function removeHostStackItem(id: string, hostOverride?: unknown): Promise<void> {
  const res = await callHostTransport<unknown>('clipboard_stack_remove', { id }, hostOverride)
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_remove failed')
  }
}

/** 清空主进程后台粘贴栈 */
export async function clearHostStack(hostOverride?: unknown): Promise<void> {
  const res = await callHostTransport<unknown>('clipboard_stack_clear', {}, hostOverride)
  if (!res.ok) {
    throw new Error(res.error || 'clipboard_stack_clear failed')
  }
}

/** 触发主进程后台粘贴栈顺次出栈并粘贴到原活动窗口 */
export async function popAndPasteFromHostStack(
  options: { order?: StackPopMode; id?: string } = {},
  hostOverride?: unknown
): Promise<PopAndPasteResult & { unavailable?: boolean; empty?: boolean }> {
  const params: Record<string, unknown> = {}
  if (options.order) params.order = options.order
  if (options.id) params.id = options.id
  const res = await callHostTransport<unknown>('clipboard_stack_pop_and_paste', params, hostOverride)
  if (isHostMethodUnavailable(res)) {
    return { ok: false, remainingCount: 0, unavailable: true, errorCode: 'METHOD_NOT_AVAILABLE', error: res.error }
  }
  if (!res.ok) {
    const code = String(res.errorCode || '').toUpperCase()
    if (code === 'STACK_EMPTY' || code === 'EMPTY_STACK') {
      return { ok: false, remainingCount: 0, empty: true, errorCode: 'STACK_EMPTY', error: t('hudStackEmpty') }
    }
    const detail = typeof res.error === 'string' && res.error.trim() ? res.error.trim() : undefined
    return {
      ok: false,
      remainingCount: 0,
      ...(res.errorCode ? { errorCode: res.errorCode } : {}),
      error: detail ?? t('errPopNextFailed')
    }
  }
  const data = asObj(res.data) ?? {}
  if (data.empty === true || (data.popped === null && Number(data.remainingCount ?? data.remaining ?? 0) === 0)) {
    return { ok: false, remainingCount: 0, empty: true, errorCode: 'STACK_EMPTY' }
  }
  const popped = normalizeHostStackItem(data.popped ?? data.item) ?? undefined
  const rawRemaining = Number(data.remainingCount ?? data.remaining ?? data.count ?? 0)
  const remainingCount = Number.isFinite(rawRemaining) && rawRemaining >= 0 ? Math.floor(rawRemaining) : 0
  return {
    ok: true,
    ...(popped ? { popped } : {}),
    remainingCount
  }
}

/** 系统 readText 已是纯文本；清格式只重写文本格式，不能解析或改写文本内容。 */
export function cleanRichTextToPlain(text: string): string { return text }

export function parseStackState(raw: unknown): StackState {
  if (raw === undefined) return { version: 1, items: [], isListening: true }
  const state = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!state || state.version !== 1 || typeof state.isListening !== 'boolean' || !Array.isArray(state.items) || state.items.length > 500) throw new Error(t('errInvalidStateFormat'))
  const sent = state.sent ?? []
  if (!Array.isArray(sent) || state.items.length + sent.length > 500 || sent.some(entry => !entry || !Number.isInteger(entry.index) || entry.index < 0 || entry.index > 499)) throw new Error(t('errInvalidSentRecord'))
  const ids = new Set<string>()
  for (const item of [...state.items, ...sent.map(entry => entry.item)]) {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || typeof item.text !== 'string' || !item.text.length || typeof item.textPreview !== 'string' || !Number.isFinite(item.timestamp) || typeof item.timeAgo !== 'string' || item.charCount !== item.text.length || (item.sourceApp !== undefined && typeof item.sourceApp !== 'string')) throw new Error(t('errInvalidStackItem'))
    ids.add(item.id)
  }
  return state as StackState
}

export function stackItem(text: string): StackItem {
  return { id: `stk-${crypto.randomUUID()}`, text, textPreview: text.replace(/\s+/g, ' ').slice(0, 60) || t('blankTextPreview'), charCount: text.length, timestamp: Date.now(), timeAgo: t('justNow'), sourceApp: t('sourceSystemClipboard') }
}

/** 订阅宿主过滤后的变化，不轮询读取密码管理器等敏感剪贴板。 */
export async function subscribeStackClipboard(onText: (text: string) => void): Promise<() => Promise<void>> {
  type Envelope = { type?: string; payload?: { type?: string; hasData?: boolean; text?: string } }
  const events = (globalThis as unknown as { ztools?: { events?: {
    subscribeConfirmed(type: string, handler: (event: Envelope) => void): Promise<() => Promise<void>>
  } } }).ztools?.events
  if (!events?.subscribeConfirmed) throw new Error(t('errListenUnsupported'))
  return events.subscribeConfirmed('clipboard_change', event => {
    if (event.type === 'clipboard_change' && event.payload?.type === 'text' && event.payload.hasData === true && typeof event.payload.text === 'string' && event.payload.text.length) onText(event.payload.text)
  })
}
