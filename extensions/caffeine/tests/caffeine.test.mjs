import assert from 'node:assert/strict'
import test from 'node:test'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import { CaffeineCommand, CaffeineToggleCommand, CAFFEINE_MODE_STORAGE_KEY, commands, parseCaffeineInput, parseCustomCaffeineMinutes, startCaffeineSession } from '../dist/index.js'

async function waitUntil(check) {
  for (let i = 0; i < 40 && !check(); i++) await tick()
  assert.ok(check(), '界面应完成异步状态更新')
}
const host = createHost()
const state = active => ({ success: true, active, mode: 'display', durationMinutes: 15, startedAtMs: active ? Date.now() : null, expiresAtMs: active ? Date.now() + 900000 : null, remainingMs: active ? 900000 : null, sessionId: active ? 1 : 0 })
test.beforeEach(() => host.reset())

test('真实声明式操作走跨平台入口；非法时长不调用宿主', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), mode: p.mode, durationMinutes: p.durationMinutes }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    await view.dropdown('system')
    await view.run(view.item('caffeine-15'), '开启防休眠')
    assert.match(view.text(), /系统保活/)
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'start', scope: 'global', durationMinutes: 15, mode: 'system' }])
    await view.run(view.item('caffeine-15'), '停止防休眠')
    await tick()
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'stop', scope: 'global' }])
    assert.match(view.text(), /未开启/)
    const calls = host.ipcCalls.length
    for (const minutes of [-1, 0.5, 10081, NaN]) assert.equal((await startCaffeineSession(minutes)).ok, false)
    assert.equal(host.ipcCalls.length, calls)
    assert.ok(host.ipcCalls.every(([method]) => method !== 'dllplugin_call'))
    assert.ok(host.ipcCalls.filter(([method]) => method === 'system_power_session').every(([, params]) => params.scope === 'global'))
  } finally { view.unmount() }
})

test('查询失败显示未知，重复点击只发一次操作，操作失败不能显示成功', async () => {
  host.ipc.system_power_session = () => { throw new Error('宿主拒绝') }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    assert.match(view.text(), /状态无法确认.*宿主拒绝/)
    assert.doesNotMatch(view.text(), /未开启 · 系统/)
    let finish
    host.ipc.system_power_session = () => new Promise(resolve => { finish = resolve })
    const operation = view.run(view.item('caffeine-15'), '开启防休眠')
    await tick()
    const calls = host.ipcCalls.length
    await view.run(view.item('caffeine-15'), '开启防休眠')
    assert.equal(host.ipcCalls.length, calls)
    finish({ success: false, error: '创建断言失败' })
    await operation
    assert.match(host.lastToast().title, /失败/)
    assert.match(view.text(), /状态无法确认/)
  } finally { view.unmount() }
})

test('慢状态查询只保留一个在途请求，停止操作后迟到的活动状态不能回写', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  host.ipc.system_power_session = () => state(true)
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    let finish
    host.ipc.system_power_session = p => p.action === 'status' ? new Promise(resolve => { finish = resolve }) : state(false)
    const before = host.ipcCalls.length
    t.mock.timers.tick(3000)
    await tick()
    assert.equal(host.ipcCalls.length, before + 1)
    finish(state(true))
    await tick()
    assert.match(view.text(), /已开启/)
    t.mock.timers.tick(1000)
    await tick()
    await view.run(view.item('caffeine-15'), '停止防休眠')
    finish(state(true))
    await tick()
    assert.match(view.text(), /未开启/)
  } finally { view.unmount() }
})

test('功能码切换入口为 no-view 静默切换：成功返回回执并触发 HUD/Toast，失败抛错且防并发重入', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
  assert.equal(manifest.features.find(f => f.code === 'caffeine-toggle').mode, 'no-view')

  host.ipc.system_power_session = () => { throw new Error('不能切换') }
  await assert.rejects(() => commands['caffeine-toggle'](), /不能切换/)
  assert.deepEqual(host.ipcCalls.map(([, p]) => p.action), ['toggle'])
  assert.match(host.lastToast().title, /失败/)

  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'toggle') current = current.active ? state(false) : { ...state(true), durationMinutes: 0, expiresAtMs: null, remainingMs: null }
    return current
  }
  const onMsg = await commands['caffeine-toggle']()
  assert.match(onMsg, /已开启防休眠/)
  const offMsg = await commands['caffeine-toggle']()
  assert.match(offMsg, /已关闭防休眠/)

  // 并发重入拒绝
  let release
  host.ipc.system_power_session = () => new Promise(resolve => { release = resolve })
  const first = CaffeineToggleCommand()
  await tick()
  await assert.rejects(() => CaffeineToggleCommand(), /正在执行/)
  release({ ...state(true), durationMinutes: 0, expiresAtMs: null, remainingMs: null })
  await first
})

test('清单只声明实际用到的 system 权限，不再申请未使用的 shell', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
  assert.deepEqual(manifest.permissions, ['system'])
})

test('正在生效的那一档主动作是停止，不再重复开启', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), mode: p.mode, durationMinutes: p.durationMinutes }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    await view.run(view.item('caffeine-15'), '开启防休眠')
    await tick()
    await view.run(view.item('caffeine-15'), '停止防休眠')
    await tick()
    assert.equal(host.ipcCalls.at(-1)[1].action, 'stop')
    assert.match(view.text(), /未开启/)
  } finally { view.unmount() }
})

test('生效项只标“生效中”，剩余时间只在顶部显示一次；无限期写“直到手动关闭”，未生效项不带重复标签', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = p.durationMinutes === 0
      ? { ...state(true), durationMinutes: 0, expiresAtMs: null, remainingMs: null }
      : { ...state(true), durationMinutes: p.durationMinutes }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    for (const item of view.items()) assert.deepEqual(item.props.accessories, [])
    await view.run(view.item('caffeine-0'), '开启防休眠')
    await waitUntil(() => /已开启/.test(view.tree().props.filterBar.summaryText))
    assert.equal(view.tree().props.filterBar.summaryText, '已开启屏幕常亮 · 直到手动关闭')
    assert.deepEqual(view.item('caffeine-0').props.accessories, [{ tag: '生效中' }])
    assert.doesNotMatch(view.text(), /剩余 无限期|到期自动停止|手动停止"/)
    for (const item of view.items().filter(i => i.props.id !== 'caffeine-0')) assert.deepEqual(item.props.accessories, [])
    await view.run(view.item('caffeine-0'), '停止防休眠'); await tick()
    await view.run(view.item('caffeine-15'), '开启防休眠')
    await waitUntil(() => /剩余/.test(view.tree().props.filterBar.summaryText))
    assert.match(view.tree().props.filterBar.summaryText, /^已开启屏幕常亮 · 剩余 15 分/)
    assert.deepEqual(view.item('caffeine-15').props.accessories, [{ tag: '生效中' }])
  } finally { view.unmount() }
})

test('停止防休眠只出现一次：生效项可见时只在该项主动作，被搜索过滤掉时才放到顶部；其它档动作名简短', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), durationMinutes: p.durationMinutes }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(commands['caffeine-panel'])
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    for (const item of view.items()) {
      const titles = view.actions(item).map(a => a.props.title)
      assert.deepEqual(titles, ['开启防休眠'])
    }
    assert.deepEqual(view.tree().props.filterBar.actions, [])
    await view.run(view.item('caffeine-0'), '开启防休眠')
    await waitUntil(() => /已开启/.test(view.tree().props.filterBar.summaryText))
    assert.deepEqual(view.actions(view.item('caffeine-0')).map(a => a.props.title), ['停止防休眠'])
    assert.deepEqual(view.actions(view.item('caffeine-15')).map(a => a.props.title), ['改为此时长'])
    assert.equal(view.tree().props.filterBar.actions.some(a => a.id === 'stop'), false)
    const stopCount = JSON.stringify(view.tree(), (k, v) => typeof v === 'function' ? undefined : v).match(/停止防休眠/g).length
    assert.equal(stopCount, 1)
    // 搜索把生效项过滤掉后，顶部提供停止入口，且能真正停止
    await view.search('15')
    assert.equal(view.items().some(i => i.props.id === 'caffeine-0'), false)
    const stop = view.tree().props.filterBar.actions.find(a => a.id === 'stop')
    assert.ok(stop)
    await stop.onAction(); await tick()
    assert.match(view.tree().props.filterBar.summaryText, /未开启/)
    assert.equal(host.ipcCalls.at(-1)[1].action, 'stop')
  } finally { view.unmount() }
})

test('caffeine-toggle 视图模式开启后，停止防休眠不在顶部与主动作重复出现', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), durationMinutes: p.durationMinutes }
    if (p.action === 'toggle') current = current.active ? state(false) : { ...state(true), durationMinutes: 0, expiresAtMs: null, remainingMs: null }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(() => CaffeineCommand({ featureCode: 'caffeine-toggle' }))
  try {
    await waitUntil(() => /已开启/.test(view.tree().props.filterBar.summaryText))
    const text = JSON.stringify(view.tree(), (k, v) => typeof v === 'function' ? undefined : v)
    assert.equal(text.match(/停止防休眠/g).length, 1)
  } finally { view.unmount() }
})

test('搜索框输入 5~720 纯数字分钟数动态生成自定义常亮项并可真实开启', async () => {
  assert.equal(parseCustomCaffeineMinutes('45'), 45)
  assert.equal(parseCustomCaffeineMinutes('5'), 5)
  assert.equal(parseCustomCaffeineMinutes('720'), 720)
  assert.equal(parseCustomCaffeineMinutes('4'), null)
  assert.equal(parseCustomCaffeineMinutes('721'), null)
  assert.equal(parseCustomCaffeineMinutes('45m'), null)

  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), mode: p.mode, durationMinutes: p.durationMinutes, remainingMs: p.durationMinutes * 60_000 }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    await view.search('45')
    const custom = view.item('caffeine-custom-45')
    assert.ok(custom)
    assert.equal(custom.props.title, '保持屏幕常亮 45 分钟')
    await view.run(custom, '开启防休眠')
    await waitUntil(() => /已开启/.test(view.tree().props.filterBar.summaryText))
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'start', scope: 'global', durationMinutes: 45, mode: 'display' }])
    assert.deepEqual(view.item('caffeine-custom-45').props.accessories, [{ tag: '生效中' }])

    // 已有预设（如 15）不重复生成自定义项
    await view.search('15')
    assert.equal(view.items().some(i => i.props.id === 'caffeine-custom-15'), false)
    assert.ok(view.item('caffeine-15'))

    // 越界数字不生成自定义项
    await view.search('4')
    assert.equal(view.items().some(i => i.props.id === 'caffeine-custom-4'), false)
  } finally { view.unmount() }
})

test('自然时长与截止时刻解析（1.5h / 2h30m / 90m / 18:30 / 跨日顺延）与界面开启、清空搜索后保留生效会话', async () => {
  const baseNow = new Date(2026, 9, 20, 17, 0, 0, 0).getTime()
  assert.deepEqual(parseCaffeineInput('45', baseNow), { minutes: 45, kind: 'minutes' })
  assert.deepEqual(parseCaffeineInput('1.5h', baseNow), { minutes: 90, kind: 'duration' })
  assert.deepEqual(parseCaffeineInput('2h30m', baseNow), { minutes: 150, kind: 'duration' })
  assert.deepEqual(parseCaffeineInput('1小时20分', baseNow), { minutes: 80, kind: 'duration' })
  assert.deepEqual(parseCaffeineInput('90m', baseNow), { minutes: 90, kind: 'duration' })
  assert.deepEqual(parseCaffeineInput('18:30', baseNow), { minutes: 90, kind: 'until', targetTimeText: '18:30', isNextDay: false })
  assert.deepEqual(parseCaffeineInput('至 18:30', baseNow), { minutes: 90, kind: 'until', targetTimeText: '18:30', isNextDay: false })
  // 16:00 已过 17:00，自动顺延到次日（23 小时 = 1380 分钟）
  assert.deepEqual(parseCaffeineInput('16:00', baseNow), { minutes: 1380, kind: 'until', targetTimeText: '16:00', isNextDay: true })
  // 非法或越界输入拒绝
  assert.equal(parseCaffeineInput('25:00', baseNow), null)
  assert.equal(parseCaffeineInput('18:60', baseNow), null)
  assert.equal(parseCaffeineInput('20h', baseNow), null)
  assert.equal(parseCaffeineInput('0m', baseNow), null)

  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') {
      const now = Date.now()
      current = {
        ...state(true),
        mode: p.mode,
        durationMinutes: p.durationMinutes,
        startedAtMs: now,
        expiresAtMs: now + p.durationMinutes * 60_000,
        remainingMs: p.durationMinutes * 60_000
      }
    }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)
    await view.search('1.5h')
    const item90 = view.item('caffeine-custom-90')
    assert.ok(item90)
    assert.match(item90.props.title, /1 小时 30 分钟/)
    await view.run(item90, '开启防休眠')
    await waitUntil(() => /已开启/.test(view.tree().props.filterBar.summaryText))
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'start', scope: 'global', durationMinutes: 90, mode: 'display' }])

    // 清空搜索框后，90 分钟自定义生效会话仍置顶可见，且可直接续时 +15 分钟或回车停止
    await view.search('')
    const persisted = view.item('caffeine-custom-90')
    assert.ok(persisted, '清空搜索框后当前自定义生效会话应保留在列表顶部')
    assert.deepEqual(persisted.props.accessories, [{ tag: '生效中' }])
    assert.ok(view.actions(persisted).some(a => a.props.title === '续时 +15 分钟'))
    await view.run(persisted, '停止防休眠')
    await tick()
    assert.match(view.tree().props.filterBar.summaryText, /未开启/)
  } finally { view.unmount() }
})

test('LocalStorage 记忆上次选择的模式，重新进入面板与 caffeine-toggle 均沿用该模式', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), mode: p.mode, durationMinutes: p.durationMinutes }
    if (p.action === 'toggle') current = current.active ? state(false) : { ...state(true), mode: p.mode, durationMinutes: 0, expiresAtMs: null, remainingMs: null }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view1 = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view1.tree().props.isLoading)
    await view1.dropdown('system')
    await tick()
    assert.equal(host.storage.get(CAFFEINE_MODE_STORAGE_KEY), JSON.stringify('system'))
  } finally { view1.unmount() }

  // 无界面切换命令应自动读取记忆的 system 模式并走全局共享会话
  await CaffeineToggleCommand()
  assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'toggle', scope: 'global', mode: 'system' }])
  await CaffeineToggleCommand()

  // 重新挂载面板，空闲态下拉框应恢复为 system
  const view2 = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view2.tree().props.isLoading)
    await view2.run(view2.item('caffeine-15'), '开启防休眠')
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'start', scope: 'global', durationMinutes: 15, mode: 'system' }])
  } finally { view2.unmount() }
})

test('搜索 30m / 2h / 0.5h 命中对应预设档位，不匹配时渲染 EmptyView 提示语法并支持清空搜索', async () => {
  let current = state(false)
  host.ipc.system_power_session = p => {
    if (p.action === 'start') current = { ...state(true), mode: p.mode, durationMinutes: p.durationMinutes }
    if (p.action === 'stop') current = state(false)
    return current
  }
  const view = await mount(CaffeineCommand)
  try {
    await waitUntil(() => !view.tree().props.isLoading)

    await view.search('30m')
    assert.deepEqual(view.items().map(i => i.props.id), ['caffeine-30'])
    assert.equal(view.emptyView(), null)

    await view.search('2h')
    assert.deepEqual(view.items().map(i => i.props.id), ['caffeine-120'])
    await view.run(view.item('caffeine-120'), '开启防休眠')
    assert.deepEqual(host.ipcCalls.at(-1), ['system_power_session', { action: 'start', scope: 'global', durationMinutes: 120, mode: 'display' }])

    await view.search('0.5h')
    assert.deepEqual(view.items().map(i => i.props.id), ['caffeine-30'])

    await view.search('NO_SUCH_DURATION_XYZ')
    assert.equal(view.items().length, 0)
    assert.ok(view.emptyView(), '无匹配时应渲染 List.EmptyView')
    assert.equal(view.emptyView().props.title, '未找到匹配的防休眠时长')
    assert.match(view.emptyView().props.description, /45.*1\.5h.*2h30m.*18:30/)
    assert.deepEqual(view.actions().map(a => a.props.title), ['清空搜索词'])

    await view.run(undefined, '清空搜索词')
    assert.equal(view.tree().props.searchText, '')
    assert.equal(view.items().length, 6)
    assert.equal(view.emptyView(), null)
  } finally { view.unmount() }
})
