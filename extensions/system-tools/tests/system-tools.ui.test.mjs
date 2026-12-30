// 界面集成测试：真实声明式运行时 + 模拟客户端（确认框、提示、导航表单、preload IPC 可注入结果或故障）
// 覆盖：纯灰阶与精简界面（空闲无 summaryIdle）；启动加载开关与防止熄屏共享状态及降级；
// 4 个 no-view 命令成功与抛错；活动计划 4 项动作顺序、延后 10 分钟（含超 24h）、clock 模式表单回填；
// 替换现有计划确认；合并取消定时与部分失败同步；精确音量（含 0%）与中文口语时间搜索；剪贴板与执行故障
import test from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge, Toast } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import SystemCommand, { commands, CANCEL_SHUTDOWN_COMMAND, getShutdownCliCommand } from '../dist/index.js'

const host = createHost()
const rejections = []
process.on('unhandledRejection', (reason) => rejections.push(reason))

/** 注入剪贴板写入故障，返回恢复函数 */
function failClipboard(error) {
  const bridge = getDeclarativeBridge()
  const original = bridge.copyToClipboard
  bridge.copyToClipboard = async () => {
    throw error
  }
  return () => {
    bridge.copyToClipboard = original
  }
}

/** 安装可维护状态的定时电源模拟宿主 */
function installPowerScheduleMock(hostObj, initial = {}) {
  let activeTask = initial.activeTask ?? null
  let lastError = initial.lastError ?? null
  let nextId = activeTask ? activeTask.id + 1 : 1
  const calls = []
  hostObj.ipc.system_power_schedule = async (params) => {
    calls.push(params)
    if (params.op === 'status') {
      return { success: true, active: Boolean(activeTask), task: activeTask, lastError }
    }
    if (params.op === 'schedule') {
      const now = Date.now()
      activeTask = {
        id: nextId++,
        action: params.action,
        force: params.force === true,
        delaySeconds: params.delaySeconds,
        scheduledAtMs: now,
        executeAtMs: now + params.delaySeconds * 1000,
        remainingMs: params.delaySeconds * 1000,
        backend: 'host-timer',
        timeMode: params.timeMode === 'clock' ? 'clock' : 'countdown'
      }
      lastError = null
      return { success: true, active: true, task: activeTask, lastError: null }
    }
    if (params.op === 'cancel') {
      const wasActive = Boolean(activeTask)
      activeTask = null
      return { success: true, active: false, task: null, canceled: wasActive, lastError }
    }
    throw new Error(`Unexpected op: ${params.op}`)
  }
  return {
    calls,
    getActive: () => activeTask
  }
}

/** 安装默认的开关状态与全局防熄屏会话模拟宿主 */
function installStateMocks(hostObj, opts = {}) {
  const state = {
    darkMode: opts.darkMode ?? false,
    showHiddenFiles: opts.showHiddenFiles ?? false,
    showExtensions: opts.showExtensions ?? true,
    caffeinated: opts.caffeinated ?? false,
    expiresAtMs: opts.expiresAtMs ?? null,
    durationMinutes: opts.durationMinutes ?? 0
  }
  hostObj.ipc.dllplugin_call = async (params) => {
    if (params.func === 'getToggleStates') {
      if (opts.failGetToggleStates) return { ok: false, success: false, errorCode: 'PLATFORM_NOT_SUPPORTED', error: '不支持' }
      return {
        ok: true,
        success: true,
        darkMode: state.darkMode,
        showHiddenFiles: state.showHiddenFiles,
        showExtensions: state.showExtensions
      }
    }
    if (params.func === 'toggleHiddenFiles') {
      state.showHiddenFiles = !state.showHiddenFiles
      return { ok: true, success: true, showHiddenFiles: state.showHiddenFiles, refreshed: opts.refreshed ?? true }
    }
    if (params.func === 'toggleFileExtensions') {
      state.showExtensions = !state.showExtensions
      return { ok: true, success: true, showExtensions: state.showExtensions, refreshed: opts.refreshed ?? true }
    }
    if (params.func === 'emptyTrash') {
      return { ok: true, success: true, alreadyEmpty: opts.alreadyEmpty ?? false }
    }
    return { ok: true, success: true }
  }
  hostObj.ipc.system_toggle_dark_mode = async () => {
    state.darkMode = !state.darkMode
    return { success: true, darkMode: state.darkMode }
  }
  hostObj.ipc.system_power_session = async (params) => {
    if (params.action === 'toggle') {
      state.caffeinated = !state.caffeinated
      state.expiresAtMs = null
      state.durationMinutes = 0
    }
    return {
      active: state.caffeinated,
      scope: 'global',
      mode: 'display',
      durationMinutes: state.durationMinutes,
      startedAtMs: state.caffeinated ? Date.now() - 60_000 : null,
      expiresAtMs: state.caffeinated ? state.expiresAtMs : null,
      remainingMs: state.caffeinated && state.expiresAtMs ? Math.max(0, state.expiresAtMs - Date.now()) : null,
      sessionId: 1
    }
  }
  return state
}

test.beforeEach(() => {
  host.reset()
  rejections.length = 0
})

test('空闲状态不显示教学 filterBar，纯灰阶标签，分类为显示与维护，定时预设精简为 7 条', async () => {
  installPowerScheduleMock(host)
  installStateMocks(host)
  const view = await mount(SystemCommand)
  await tick(15)
  const text = view.text()
  assert.equal(/"color"/.test(text), false, '列表里不应设置任何颜色')
  assert.equal(/跳过/.test(text), false)
  assert.equal(view.tree().props.filterBar, undefined, '空闲时不应渲染 filterBar')
  assert.match(text, /显示与维护/)
  assert.equal(/文件与维护/.test(text), false)

  // 确认 7 条定时预设（旧的 shutdown-10m 不再存在）
  assert.equal(view.items().some((i) => i.props.id === 'shutdown-10m'), false)
  for (const id of ['shutdown-30m', 'shutdown-60m', 'shutdown-120m', 'lock-15m', 'sleep-30m', 'hibernate-60m', 'restart-30m']) {
    assert.ok(view.items().some((i) => i.props.id === id), `缺少预设 ${id}`)
  }
  view.unmount()
})

test('加载开关状态与全局防止熄屏（含限时剩余时间），切换后即时刷新；getToggleStates 失败静默降级不弹 Toast', async () => {
  installPowerScheduleMock(host)
  const expiresAtMs = Date.now() + 28 * 60_000
  installStateMocks(host, {
    darkMode: true,
    showHiddenFiles: true,
    showExtensions: false,
    caffeinated: true,
    expiresAtMs,
    durationMinutes: 30
  })

  const view = await mount(SystemCommand)
  await tick(15)
  assert.equal(view.item('toggle-dark-mode').props.title, '切换为浅色模式')
  assert.deepEqual(view.item('toggle-dark-mode').props.accessories, [{ tag: { value: '当前深色' } }])
  assert.equal(view.item('toggle-hidden-files').props.title, '隐藏系统隐藏文件')
  assert.deepEqual(view.item('toggle-hidden-files').props.accessories, [{ tag: { value: '已显示' } }])
  assert.equal(view.item('toggle-file-extensions').props.title, '显示文件扩展名')
  assert.deepEqual(view.item('toggle-file-extensions').props.accessories, [{ tag: { value: '已隐藏' } }])
  assert.equal(view.item('toggle-caffeinate').props.title, '关闭防止熄屏')
  assert.match(view.item('toggle-caffeinate').props.accessories[0].tag.value, /已开启 · 剩余 28 分钟/)

  // 切换文件扩展名后即时更新标题和标签，且 refreshed=true 不带刷新提示
  await view.run(view.item('toggle-file-extensions'), '显示文件扩展名')
  await tick(10)
  assert.equal(view.item('toggle-file-extensions').props.title, '隐藏文件扩展名')
  assert.deepEqual(view.item('toggle-file-extensions').props.accessories, [{ tag: { value: '已显示' } }])
  assert.equal(host.lastToast().title, '已设为显示文件扩展名')

  // 切换深浅色与关闭防止熄屏后即时更新
  await view.run(view.item('toggle-dark-mode'), '切换为浅色模式')
  await tick(10)
  assert.equal(view.item('toggle-dark-mode').props.title, '切换为深色模式')
  assert.deepEqual(view.item('toggle-dark-mode').props.accessories, [{ tag: { value: '当前浅色' } }])

  await view.run(view.item('toggle-caffeinate'), '关闭防止熄屏')
  await tick(10)
  assert.equal(view.item('toggle-caffeinate').props.title, '开启防止熄屏')
  assert.deepEqual(view.item('toggle-caffeinate').props.accessories, [])
  view.unmount()

  // getToggleStates 失败时静默回退中性标题，不弹任何 Toast
  host.reset()
  installPowerScheduleMock(host)
  installStateMocks(host, { failGetToggleStates: true })
  const degraded = await mount(SystemCommand)
  await tick(15)
  assert.equal(host.toasts.length, 0, 'getToggleStates 失败不应弹 Toast 打扰用户')
  assert.equal(degraded.item('toggle-dark-mode').props.title, '切换深浅色模式')
  assert.equal(degraded.item('toggle-hidden-files').props.title, '切换显示隐藏的文件')
  assert.equal(degraded.item('toggle-file-extensions').props.title, '切换显示文件扩展名')
  degraded.unmount()
})

test('4 个 no-view 命令成功返回结果文案，宿主失败时抛出真实原因', async () => {
  installStateMocks(host, { darkMode: false, showHiddenFiles: false, refreshed: true })
  host.ipc.system_lock = async () => ({ success: true })
  host.ipc.system_sleep = async () => ({ success: true })

  assert.equal(await commands['sys-lock'](), '已锁定屏幕')
  assert.equal(await commands['sys-sleep'](), '已发送睡眠指令')
  assert.equal(await commands['sys-dark-mode'](), '已切换为深色模式')
  assert.equal(await commands['sys-hidden-files'](), '已设为显示隐藏的文件')

  host.ipc.system_lock = async () => ({ success: false, error: { code: 'PROCESS_ERROR', message: '无法锁定当前桌面会话' } })
  await assert.rejects(() => commands['sys-lock'](), /无法锁定当前桌面会话/)
})

test('存在活动计划时仅在顶栏展示状态且定时预设选中后展示预计时刻', async () => {
  const now = Date.now()
  const targetClockDate = new Date(now + 3600_000)
  targetClockDate.setSeconds(0, 0)
  const clockTask = {
    id: 1,
    action: 'shutdown',
    force: true,
    delaySeconds: 3600,
    scheduledAtMs: now,
    executeAtMs: targetClockDate.getTime(),
    remainingMs: 3600_000,
    backend: 'host-timer',
    timeMode: 'clock'
  }
  installPowerScheduleMock(host, { activeTask: clockTask })
  installStateMocks(host)

  const view = await mount(commands['sys-shutdown-timer'])
  try {
    await tick(15)

    // 列表不再重复渲染 active-plan-* 项，仅在顶栏 filterBar.summaryText 展示进行中状态
    assert.equal(view.items().some((i) => i.props.id === 'active-plan-1'), false)
    assert.match(view.tree().props.filterBar.summaryText, /进行中：.*关机/)

    // 定时预设项未选中时显示静态倒计时文案，选中后显示预计执行时刻
    const presetBefore = view.item('shutdown-30m')
    assert.match(presetBefore.props.subtitle, /倒计时 1800 秒/)
    view.tree().props.onSelectionChange?.('shutdown-30m')
    await tick(5)
    const presetAfter = view.item('shutdown-30m')
    assert.match(presetAfter.props.subtitle, /预计 .* 执行关机/)

    // 点击「在表单中调整」进入自定义定时表单并可正常返回
    await view.run(presetAfter, '在表单中调整')
    const form = await mountPushed(host)
    try {
      assert.equal(form.field('action').props.value, 'shutdown')
      assert.equal(form.field('mode').props.value, 'countdown')
      await form.run(null, '返回列表')
    } finally {
      form.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('替换现有定时计划确认、中文口语时间搜索与精确音量调节（含 0%）端到端交互', async () => {
  const scheduleMock = installPowerScheduleMock(host)
  installStateMocks(host)
  const volumeCalls = []
  host.ipc.system_execute_action = async (p) => {
    volumeCalls.push(p)
    return { success: true, action: p.actionKey, state: { volume: p.volume } }
  }

  const view = await mount(SystemCommand)
  await tick(15)

  // 中文口语：半小时后休眠（无现有计划，直接调度）
  await view.search('半小时后休眠')
  const customHib = view.item('custom-hibernate-countdown-1800')
  assert.equal(customHib.props.title, '30 分钟后休眠')
  await view.run(customHib, '30 分钟后休眠')
  await tick(15)
  assert.equal(host.confirms.length, 0)
  assert.equal(scheduleMock.getActive()?.action, 'hibernate')

  // 已有活动计划时搜「11点半 锁屏」：必须弹替换确认框；取消保留原休眠计划
  await view.search('11点半 锁屏')
  const customLock = view.items().find((i) => i.props.id.startsWith('custom-lock-clock-'))
  assert.ok(customLock)
  host.setConfirm(false)
  await view.run(customLock, customLock.props.title)
  await tick(15)
  assert.equal(host.confirms.length, 1)
  assert.match(host.confirms[0].message, /当前已有『.*休眠』，是否替换为/)
  assert.equal(scheduleMock.getActive()?.action, 'hibernate')

  // 确认替换后切换为锁屏计划
  host.setConfirm(true)
  await view.run(customLock, customLock.props.title)
  await tick(15)
  assert.equal(scheduleMock.getActive()?.action, 'lock')
  assert.equal(scheduleMock.getActive()?.timeMode, 'clock')

  // 精确设置音量 0%（测试 0 边界值）
  await view.search('音量 0')
  const vol0 = view.item('volume-set-0')
  assert.equal(vol0.props.title, '将系统音量设为 0%')
  await view.run(vol0, '将系统音量设为 0%')
  await tick(10)
  assert.deepEqual(volumeCalls[0], { actionKey: 'volume-set', volume: 0 })
  assert.equal(host.lastToast().title, '系统音量已设为 0%')

  // 精确设置音量 30%（英文写法）
  await view.search('vol 30')
  await view.run(view.item('volume-set-30'), '将系统音量设为 30%')
  await tick(10)
  assert.deepEqual(volumeCalls[1], { actionKey: 'volume-set', volume: 30 })
  assert.equal(host.lastToast().title, '系统音量已设为 30%')
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('合并取消定时入口：成功与部分失败均如实反馈且即时同步顶部活动计划，保留复制取消命令', async () => {
  const now = Date.now()
  installPowerScheduleMock(host, {
    activeTask: {
      id: 3,
      action: 'shutdown',
      force: false,
      delaySeconds: 1800,
      scheduledAtMs: now,
      executeAtMs: now + 1800_000,
      remainingMs: 1800_000,
      backend: 'host-timer',
      timeMode: 'countdown'
    }
  })
  installStateMocks(host)
  host.ipc.system_cancel_shutdown = async () => ({
    success: false,
    error: { code: 'SHELL_ERROR', message: '无权限调用 shutdown.exe' }
  })

  const view = await mount(commands['sys-shutdown-timer'])
  await tick(15)
  const cancelItem = view.item('cancel-shutdown')
  assert.equal(cancelItem.props.title, '取消定时')
  assert.deepEqual(view.actions(cancelItem).map((a) => a.props.title), ['取消定时', '复制取消命令'])

  // 执行合并取消：ZTools 计划被取消，但 Windows 命令失败 -> 弹 Failure Toast 附带两部分结果，且顶部活动计划被清掉
  await view.run(cancelItem, '取消定时')
  await tick(15)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.match(host.lastToast().message, /无权限调用 shutdown\.exe/)
  assert.match(host.lastToast().message, /已取消 ZTools 定时计划/)
  assert.equal(view.items().some((i) => i.props.id === 'active-plan-3'), false)

  // 次动作复制取消命令
  await view.run(cancelItem, '复制取消命令')
  await tick(10)
  assert.equal(host.clipboard.text, CANCEL_SHUTDOWN_COMMAND)
  assert.equal(host.lastToast().title, '已复制取消命令')
  view.unmount()
})

test('上次调度失败时显示状态条；剪贴板故障、清空回收站取消与确认、空态动作均正常', async () => {
  installPowerScheduleMock(host, {
    lastError: { action: 'hibernate', message: '系统未启用休眠功能', occurredAtMs: Date.now() }
  })
  installStateMocks(host, { alreadyEmpty: true })

  const view = await mount(SystemCommand)
  await tick(15)
  assert.match(view.tree().props.filterBar.summaryText, /上次定时休眠失败：系统未启用休眠功能/)

  // 清空回收站：取消不调宿主，确认后如实提示本来就是空的
  host.setConfirm(false)
  await view.run(view.item('empty-trash'), '清空回收站（需确认）')
  await tick(10)
  assert.equal(host.lastToast().title, '已取消')

  host.setConfirm(true)
  await view.run(view.item('empty-trash'), '清空回收站（需确认）')
  await tick(10)
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '回收站本来就是空的')

  // 复制等价命令正常与失败
  await view.run(view.item('shutdown-30m'), '复制等价命令')
  await tick(10)
  assert.equal(host.clipboard.text, getShutdownCliCommand(1800))

  const restore = failClipboard(new Error('剪贴板正忙'))
  try {
    await view.run(view.item('shutdown-30m'), '复制等价命令')
    await tick(10)
  } finally {
    restore()
  }
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '复制失败')
  assert.equal(host.lastToast().message, '剪贴板正忙')

  // 无匹配结果渲染 EmptyView 且支持清空搜索
  await view.search('不存在的操作xyz')
  assert.ok(view.emptyView())
  await view.run(null, '清空搜索')
  assert.equal(view.tree().props.searchText, '')
  assert.equal(view.emptyView(), null)
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('sys-misc 分类包含文件扩展名并支持输入精确音量', async () => {
  installPowerScheduleMock(host)
  installStateMocks(host)
  const view = await mount(commands['sys-misc'])
  await tick(15)
  assert.deepEqual(
    view.items().map((i) => i.props.id),
    [
      'toggle-mute',
      'volume-up',
      'volume-down',
      'toggle-dark-mode',
      'toggle-hidden-files',
      'toggle-file-extensions',
      'toggle-caffeinate',
      'empty-trash'
    ]
  )
  await view.search('音量30%')
  assert.equal(view.items()[0]?.props.id, 'volume-set-30')
  view.unmount()
})
