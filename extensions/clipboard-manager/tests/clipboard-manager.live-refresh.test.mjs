// 插件停留在前台时的实时刷新：宿主广播 clipboard_change 后列表立即出现新记录，不必关闭重开
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ClipboardHistoryCommand, { watchClipboardHistoryChanges } from '../dist/index.js'

const host = createHost()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** 模拟宿主历史库：先入库再广播，与宿主采集器时序一致 */
function installRows(rows) {
  let clock = 1000
  const db = rows.map((r) => ({ format_type: 'text', is_pinned: 0, created_at: ++clock, updated_at: clock, ...r }))
  host.ipc.clipboard_history_query = async () => [...db].sort((a, b) => b.updated_at - a.updated_at)
  return {
    add(id, content) {
      db.push({ id, content, format_type: 'text', is_pinned: 0, created_at: ++clock, updated_at: clock })
    }
  }
}

/** 给测试宿主装上确认式订阅，记录订阅与释放情况 */
function installSubscribe({ reject = false } = {}) {
  const state = { handlers: new Map(), subscribed: [], released: 0 }
  const events = globalThis.window.ztools.events
  events.subscribeConfirmed = async (type, handler) => {
    state.subscribed.push(type)
    if (reject) throw new Error('订阅被拒绝')
    state.handlers.set(type, handler)
    return async () => {
      state.released++
      state.handlers.delete(type)
    }
  }
  state.emit = (type, payload) => state.handlers.get(type)?.({ type, payload })
  return state
}

test.beforeEach(() => {
  host.reset()
  delete globalThis.window.ztools.events.subscribeConfirmed
})

test('停留在前台时收到 clipboard_change 立即刷新出新记录，卸载后释放订阅', async () => {
  const db = installRows([{ id: 'h-1', content: 'OLD-ONE' }])
  const sub = installSubscribe()
  const view = await mount(ClipboardHistoryCommand)
  await tick(20)
  assert.deepEqual(sub.subscribed, ['clipboard_change'])
  assert.deepEqual(view.items().map((i) => i.props.title), ['OLD-ONE'])

  db.add('h-2', 'NEW-COPIED')
  sub.emit('clipboard_change', { type: 'text', hasData: true, text: 'NEW-COPIED' })
  await wait(200)
  await tick(20)
  assert.deepEqual(view.items().map((i) => i.props.title), ['NEW-COPIED', 'OLD-ONE'])
  // 静默刷新不弹任何提示
  assert.equal(host.toasts.length, 0)

  view.unmount()
  await tick(10)
  assert.equal(sub.released, 1)
})

test('大图等不带数据的变化事件同样触发刷新（只要历史库变了就重新查询）', async () => {
  const db = installRows([{ id: 'h-1', content: 'A' }])
  const sub = installSubscribe()
  const view = await mount(ClipboardHistoryCommand)
  await tick(20)
  db.add('h-2', 'B')
  sub.emit('clipboard_change', { type: 'image', hasData: false })
  await wait(200)
  await tick(20)
  assert.deepEqual(view.items().map((i) => i.props.title), ['B', 'A'])
  view.unmount()
})

test('连续多次变化合并为一次查询', async () => {
  let calls = 0
  const events = {
    async subscribeConfirmed(_type, handler) {
      events.fire = handler
      return async () => {}
    }
  }
  const stop = watchClipboardHistoryChanges(() => { calls++ }, { events, debounceMs: 50 })
  await tick()
  for (let i = 0; i < 5; i++) events.fire({ type: 'clipboard_change' })
  await wait(120)
  assert.equal(calls, 1)
  stop()
})

test('旧宿主没有事件订阅能力时退回定时刷新，取消后停止', async () => {
  let calls = 0
  const stop = watchClipboardHistoryChanges(() => { calls++ }, { events: {}, fallbackPollMs: 200 })
  await wait(450)
  assert.ok(calls >= 2, `应至少定时刷新 2 次，实际 ${calls}`)
  stop()
  const after = calls
  await wait(300)
  assert.equal(calls, after)
})

test('订阅被宿主拒绝时退回定时刷新，不让列表永久停在旧数据', async () => {
  let calls = 0
  const events = { subscribeConfirmed: async () => { throw new Error('denied') } }
  const warn = console.warn
  console.warn = () => {}
  try {
    const stop = watchClipboardHistoryChanges(() => { calls++ }, { events, fallbackPollMs: 200 })
    await wait(450)
    assert.ok(calls >= 1, `应退回定时刷新，实际 ${calls}`)
    stop()
  } finally {
    console.warn = warn
  }
})

test('订阅确认前就卸载：确认后立即释放订阅，不泄漏', async () => {
  let released = 0
  let resolveSub
  const events = {
    subscribeConfirmed: () => new Promise((r) => { resolveSub = r })
  }
  const stop = watchClipboardHistoryChanges(() => {}, { events })
  stop()
  resolveSub(async () => { released++ })
  await tick(10)
  assert.equal(released, 1)
})

test('宿主事件刷新时查询失败：保留当前列表并在状态栏说明，不清空', async () => {
  installRows([{ id: 'h-1', content: 'KEEP-ME' }])
  const sub = installSubscribe()
  const view = await mount(ClipboardHistoryCommand)
  await tick(20)
  host.ipc.clipboard_history_query = async () => { throw new Error('数据库被占用') }
  sub.emit('clipboard_change', { type: 'text', hasData: true, text: 'X' })
  await wait(200)
  await tick(20)
  assert.deepEqual(view.items().map((i) => i.props.title), ['KEEP-ME'])
  assert.match(String(view.tree().props.filterBar.summaryText), /数据库被占用/)
  assert.equal(host.toasts.length, 0)
  view.unmount()
})
