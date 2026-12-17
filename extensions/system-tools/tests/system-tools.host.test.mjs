// 系统操作与客户端接口的对接测试（导入本插件的 dist/，不加载模拟客户端界面）
// 覆盖：每项操作调用的是客户端真实存在的方法与参数；客户端失败、返回失败结果、不在客户端里运行时都如实报错；
// 需要确认的操作在没有确认框时不执行
import test from 'node:test'
import assert from 'node:assert/strict'
import { setDeclarativeBridge, setRuntimeLocale } from '@ztools/declarative-ui'
import {
  SYSTEM_ACTIONS,
  CANCEL_SHUTDOWN_COMMAND,
  MAX_SHUTDOWN_SECONDS,
  MAX_SHUTDOWN_MINUTES,
  getHostRequiredMessage,
  getShutdownCliCommand,
  calculateTargetTime,
  formatShutdownConfirmMessage,
  createScheduledShutdownAction,
  parseCustomShutdownMinutes,
  executeSystemAction,
  filterSystemActions
} from '../dist/system-actions.js'

setRuntimeLocale('zh-CN')

const NOW = new Date(2026, 0, 1, 22, 0, 0).getTime()

function withConfirm(answer) {
  const confirms = []
  setDeclarativeBridge({
    confirmAlert: async (opts) => {
      confirms.push(opts)
      return answer
    }
  })
  return confirms
}

test.afterEach(() => {
  setDeclarativeBridge(null)
  setRuntimeLocale('zh-CN')
})

// 宿主内置系统操作处理器能识别的动作（宿主把名字转小写并去掉 - _ 空格后比对）
const HOST_SYSTEM_ACTIONS = new Set([
  'lockscreen', 'emptytrash', 'sleep', 'togglemute', 'volumeup', 'volumedown',
  'togglehiddenfiles', 'togglefileextensions', 'toggledarkmode', 'flushdns'
])
// 直接调用的宿主方法及其允许的参数（宿主会拒绝未知参数）
const HOST_METHOD_PARAMS = {
  system_lock: [],
  system_sleep: [],
  system_hibernate: [],
  system_restart: ['force'],
  system_logout: ['force'],
  system_shutdown: ['force', 'timeout'],
  system_cancel_shutdown: [],
  system_toggle_dark_mode: []
}
const EXECUTE_ACTION_KEYS = ['actionKey', 'action', 'volume', 'level', 'muted', 'params']
const normalize = (name) => name.toLowerCase().replace(/[-_\s]/g, '')

test('每项操作都对应客户端真实存在的方法和参数', () => {
  assert.ok(SYSTEM_ACTIONS.length > 0)
  for (const item of SYSTEM_ACTIONS) {
    const inv = item.invoke
    if (inv.kind === 'system-actions') {
      assert.ok(HOST_SYSTEM_ACTIONS.has(normalize(inv.func)), `${item.id}: 宿主不认识 ${inv.func}`)
    } else if (inv.kind === 'method') {
      assert.ok(inv.method in HOST_METHOD_PARAMS, `${item.id}: 宿主没有 ${inv.method}`)
      for (const key of Object.keys(inv.params)) {
        assert.ok(HOST_METHOD_PARAMS[inv.method].includes(key), `${item.id}: ${inv.method} 不接受参数 ${key}`)
      }
    } else if (inv.kind === 'copy-command') {
      assert.equal(inv.command, CANCEL_SHUTDOWN_COMMAND)
    } else {
      assert.equal(inv.kind, 'execute-action')
      assert.ok(
        ['toggle-caffeinate', 'volume-mute', 'volume-up', 'volume-down'].includes(inv.actionKey),
        `${item.id}: 宿主不支持 execute-action ${inv.actionKey}`
      )
    }
    if (item.timeoutSeconds !== undefined) {
      assert.ok(Number.isInteger(item.timeoutSeconds) && item.timeoutSeconds >= 1 && item.timeoutSeconds <= MAX_SHUTDOWN_SECONDS)
    }
  }
  assert.equal(SYSTEM_ACTIONS.some((a) => a.category === 'schedule' && /重启/.test(a.title)), false, '不提供定时重启')
  // 宿主没有实现的操作不能出现在列表里
  for (const removed of ['sleep-displays', 'toggle-appearance', 'toggle-desktop-icons', 'quit-all-applications', 'eject-all-disks', 'volume-mixer', 'toggle-bluetooth']) {
    assert.equal(SYSTEM_ACTIONS.some((a) => a.id === removed), false, `${removed} 不应出现`)
  }
})

test('调高 / 调低音量与休眠接到客户端真实存在的方法', async () => {
  const calls = []
  const hostOverride = {
    system_execute_action: async (payload) => {
      calls.push({ method: 'system_execute_action', payload })
      if (payload.actionKey === 'volume-up') return { success: true, action: 'volume-up', state: { volume: 60 } }
      if (payload.actionKey === 'volume-down') return { success: true, action: 'volume-down', state: { volume: 50 } }
      if (payload.actionKey === 'volume-mute') return { success: true, action: 'volume-mute', state: { muted: true } }
      return { success: true, action: payload.actionKey }
    },
    system_hibernate: async (payload) => {
      calls.push({ method: 'system_hibernate', payload })
      return { success: true, action: 'hibernate' }
    }
  }
  const up = await executeSystemAction('volume-up', { hostOverride })
  assert.equal(up.success, true)
  assert.equal(up.message, '系统音量已调至 60%')
  assert.deepEqual(calls[0], { method: 'system_execute_action', payload: { actionKey: 'volume-up' } })
  const down = await executeSystemAction('volume-down', { hostOverride })
  assert.equal(down.success, true)
  assert.equal(down.message, '系统音量已调至 50%')
  assert.deepEqual(calls[1], { method: 'system_execute_action', payload: { actionKey: 'volume-down' } })
  const mute = await executeSystemAction('toggle-mute', { hostOverride })
  assert.equal(mute.success, true)
  assert.equal(mute.message, '系统音频已静音')
  assert.deepEqual(calls[2], { method: 'system_execute_action', payload: { actionKey: 'volume-mute' } })
  const hib = await executeSystemAction('hibernate', { hostOverride })
  assert.equal(hib.success, true)
  assert.equal(hib.message, '已发送休眠指令')
  assert.deepEqual(calls[3], { method: 'system_hibernate', payload: {} })
})

test('锁屏调用 system_lock，防止熄屏只传宿主接受的参数并按返回状态提示', async () => {
  let lockParams = null
  let executeParams = null
  const hostOverride = {
    system_lock: async (p) => {
      lockParams = p
      return { success: true, action: 'lock' }
    },
    system_execute_action: async (p) => {
      executeParams = p
      return { success: true, action: 'toggle-caffeinate', message: 'x', state: { caffeinated: true } }
    }
  }
  const lock = await executeSystemAction('lock-screen', { hostOverride })
  assert.equal(lock.success, true)
  assert.deepEqual(lockParams, {})

  const on = await executeSystemAction('toggle-caffeinate', { hostOverride })
  assert.equal(on.success, true)
  assert.deepEqual(executeParams, { actionKey: 'toggle-caffeinate' })
  assert.ok(Object.keys(executeParams).every((k) => EXECUTE_ACTION_KEYS.includes(k)))
  assert.match(on.message, /已开启防止熄屏/)
})

test('切换隐藏文件按宿主返回的状态提示（回收站见界面测试）', async () => {
  const hidden = await executeSystemAction('toggle-hidden-files', {
    hostOverride: { dllplugin_call: async () => ({ ok: true, success: true, showHiddenFiles: false }) }
  })
  assert.equal(hidden.success, true)
  assert.match(hidden.message, /不显示隐藏的文件/)
})

test('[故障] 客户端调用抛错、返回失败结果时如实报错，不报成功', async () => {
  const thrown = await executeSystemAction('volume-up', {
    hostOverride: { system_execute_action: async () => { throw new Error('IPC 通道已关闭') } }
  })
  assert.equal(thrown.success, false)
  assert.equal(thrown.executed, false)
  assert.equal(thrown.message, 'IPC 通道已关闭')

  const failed = await executeSystemAction('toggle-mute', {
    hostOverride: {
      system_execute_action: async () => ({ ok: false, success: false, errorCode: 'ACTION_FAILED', error: 'ACTION_FAILED: 音频服务不可用' })
    }
  })
  assert.equal(failed.success, false)
  assert.match(failed.message, /音频服务不可用/)

  const rejected = await executeSystemAction('sleep', {
    hostOverride: {
      system_sleep: async () => ({ success: false, error: { code: 'PROCESS_ERROR', message: '系统电源操作失败' } })
    }
  })
  assert.equal(rejected.success, false)
  assert.equal(rejected.message, '系统电源操作失败')
})

test('[边界] 未知操作、不在客户端里运行时如实报错', async () => {
  const unknown = await executeSystemAction('non-existent-system-cmd', {})
  assert.equal(unknown.success, false)
  assert.equal(unknown.executed, false)

  // 没有 window，也没有注入的客户端
  const noHost = await executeSystemAction('lock-screen')
  assert.equal(noHost.success, false)
  assert.equal(noHost.message, getHostRequiredMessage())
})

test('[边界] 需要确认的操作在没有确认框时按取消处理，不调用客户端', async () => {
  for (const id of ['restart', 'shut-down', 'log-out', 'empty-trash']) {
    let called = false
    const res = await executeSystemAction(id, {
      hostOverride: {
        system_restart: async () => { called = true; return { success: true } },
        system_shutdown: async () => { called = true; return { success: true } },
        system_logout: async () => { called = true; return { success: true } },
        dllplugin_call: async () => { called = true; return { ok: true } }
      }
    })
    assert.equal(res.canceled, true, id)
    assert.equal(res.executed, false, id)
    assert.equal(called, false, `${id} 未确认就调用了客户端`)
  }
})

test('按分类与关键字过滤', () => {
  assert.ok(filterSystemActions('', 'audio').every((a) => a.category === 'audio'))
  assert.deepEqual(filterSystemActions('回收站').map((a) => a.id), ['empty-trash'])
  assert.deepEqual(filterSystemActions('hibernate').map((a) => a.id), ['hibernate'])
  assert.equal(filterSystemActions('不存在的操作').length, 0)
})

test('定时关机纯函数：等价命令、目标时刻、确认文案与自定义分钟解析', () => {
  assert.equal(getShutdownCliCommand(600), 'shutdown.exe /s /t 600')
  assert.equal(getShutdownCliCommand(-5), 'shutdown.exe /s /t 0')
  assert.equal(getShutdownCliCommand(60.9), 'shutdown.exe /s /t 60')
  assert.equal(getShutdownCliCommand(MAX_SHUTDOWN_SECONDS + 100), `shutdown.exe /s /t ${MAX_SHUTDOWN_SECONDS}`)
  assert.equal(calculateTargetTime(600, NOW), '22:10:00')

  const confirmMsg = formatShutdownConfirmMessage(600, NOW)
  assert.match(confirmMsg, /10 分钟/)
  assert.match(confirmMsg, /22:10:00/)
  assert.match(confirmMsg, /shutdown\.exe \/a/)

  assert.equal(parseCustomShutdownMinutes('45'), 45)
  assert.equal(parseCustomShutdownMinutes('45m'), 45)
  assert.equal(parseCustomShutdownMinutes('45分钟'), 45)
  assert.equal(parseCustomShutdownMinutes('定时关机 45'), 45)
  assert.equal(parseCustomShutdownMinutes('shutdown 15m'), 15)
  assert.equal(parseCustomShutdownMinutes('1'), 1)
  assert.equal(parseCustomShutdownMinutes(String(MAX_SHUTDOWN_MINUTES)), MAX_SHUTDOWN_MINUTES)

  for (const invalid of ['', '0', '-10', '1441', '45.5', 'abc45', '定时关机 0', '定时关机 1441']) {
    assert.equal(parseCustomShutdownMinutes(invalid), null, `不应解析：${invalid}`)
  }
})

test('动态自定义定时关机过滤：仅在全部或定时关机分类插入非预设分钟数', () => {
  const customAll = filterSystemActions('45')
  assert.equal(customAll[0].id, 'shutdown-custom-45m')
  assert.equal(customAll[0].timeoutSeconds, 2700)
  assert.equal(customAll[0].equivalentCommand, 'shutdown.exe /s /t 2700')

  const customSchedule = filterSystemActions('定时关机 45', 'schedule')
  assert.equal(customSchedule[0].id, 'shutdown-custom-45m')

  // 预设分钟数 10/30/60/120 不重复插入 custom 项
  for (const preset of [10, 30, 60, 120]) {
    const res = filterSystemActions(String(preset), 'schedule')
    assert.equal(res.some((a) => a.id === `shutdown-custom-${preset}m`), false)
    assert.equal(res.some((a) => a.id === `shutdown-${preset}m`), true)
  }

  // 在音频分类下输入数字不插入定时关机项
  assert.equal(filterSystemActions('45', 'audio').length, 0)
})

test('定时关机：确认后调用 system_shutdown 并返回预计时刻与取消指引', async () => {
  const confirms = withConfirm(true)
  const calls = []
  const hostOverride = {
    system_shutdown: async (params) => {
      calls.push(params)
      return { success: true, action: 'shutdown' }
    }
  }

  const presetRes = await executeSystemAction('shutdown-10m', { hostOverride, now: NOW })
  assert.equal(presetRes.success, true)
  assert.equal(presetRes.executed, true)
  assert.equal(presetRes.message, '已设定 10 分钟后关机')
  assert.match(presetRes.detail, /22:10:00/)
  assert.match(presetRes.detail, /shutdown\.exe \/a/)
  assert.deepEqual(calls[0], { force: false, timeout: 600 })
  assert.equal(confirms.length, 1)
  assert.match(confirms[0].message, /22:10:00/)
  assert.match(confirms[0].message, /shutdown\.exe \/a/)

  const customItem = createScheduledShutdownAction(45, 'shutdown-custom-45m')
  const customRes = await executeSystemAction(customItem, { hostOverride, now: NOW })
  assert.equal(customRes.success, true)
  assert.equal(customRes.message, '已设定 45 分钟后关机')
  assert.match(customRes.detail, /22:45:00/)
  assert.deepEqual(calls[1], { force: false, timeout: 2700 })
})

test('[边界] 定时关机：取消确认、无确认框与倒计时越界时均不调用客户端', async () => {
  let called = false
  const hostOverride = {
    system_shutdown: async () => {
      called = true
      return { success: true }
    }
  }

  withConfirm(false)
  const canceled = await executeSystemAction('shutdown-30m', { hostOverride })
  assert.equal(canceled.canceled, true)
  assert.equal(canceled.executed, false)
  assert.equal(called, false)

  setDeclarativeBridge(null)
  const noBridge = await executeSystemAction('shutdown-30m', { hostOverride })
  assert.equal(noBridge.canceled, true)
  assert.equal(called, false)

  const confirms = withConfirm(true)
  const base = createScheduledShutdownAction(10)
  for (const badTimeout of [0, -60, 1.5, MAX_SHUTDOWN_SECONDS + 1]) {
    const res = await executeSystemAction({ ...base, timeoutSeconds: badTimeout }, { hostOverride })
    assert.equal(res.success, false, `越界值 ${badTimeout} 必须被拦截`)
    assert.equal(res.executed, false)
  }
  const overMax = await executeSystemAction(createScheduledShutdownAction(MAX_SHUTDOWN_MINUTES + 1), { hostOverride })
  assert.equal(overMax.success, false)
  assert.equal(confirms.length, 0, '越界拦截前不应弹出确认框')
  assert.equal(called, false)
})

test('取消关机计划与切换深浅色模式真实调用宿主 system_cancel_shutdown / system_toggle_dark_mode', async () => {
  const calls = []
  const hostOverride = {
    system_cancel_shutdown: async (p) => {
      calls.push({ method: 'system_cancel_shutdown', params: p })
      return { success: true }
    },
    system_toggle_dark_mode: async (p) => {
      calls.push({ method: 'system_toggle_dark_mode', params: p })
      return { success: true, darkMode: true }
    }
  }
  const cancelRes = await executeSystemAction('cancel-shutdown', { hostOverride })
  assert.equal(cancelRes.success, true)
  assert.equal(cancelRes.executed, true)
  assert.match(cancelRes.message, /已取消设定的关机计划/)
  assert.deepEqual(calls[0], { method: 'system_cancel_shutdown', params: {} })

  const darkRes = await executeSystemAction('toggle-dark-mode', { hostOverride })
  assert.equal(darkRes.success, true)
  assert.equal(darkRes.executed, true)
  assert.match(darkRes.message, /已切换为深色模式/)
  assert.deepEqual(calls[1], { method: 'system_toggle_dark_mode', params: {} })

  const lightRes = await executeSystemAction('toggle-dark-mode', {
    hostOverride: { system_toggle_dark_mode: async () => ({ success: true, darkMode: false }) }
  })
  assert.match(lightRes.message, /已切换为浅色模式/)

  const darkItem = SYSTEM_ACTIONS.find((a) => a.id === 'toggle-dark-mode')
  assert.deepEqual(darkItem.platforms, ['windows', 'macos'])
})

test('[故障] 定时关机宿主失败时附带已有计划取消提示，无宿主时提示需在客户端使用', async () => {
  withConfirm(true)
  const errRes = await executeSystemAction('shutdown-60m', {
    hostOverride: {
      system_shutdown: async () => ({ success: false, error: { code: 'PROCESS_ERROR', message: '系统电源操作失败' } })
    }
  })
  assert.equal(errRes.success, false)
  assert.equal(errRes.message, '系统电源操作失败')
  assert.match(errRes.detail, /shutdown\.exe \/a/)

  const noHost = await executeSystemAction('shutdown-10m')
  assert.equal(noHost.success, false)
  assert.equal(noHost.message, getHostRequiredMessage())
  assert.equal(noHost.detail, undefined)
})

test('英文 locale 切换：定时关机单复数与取消文案正确本地化', () => {
  setRuntimeLocale('en-US')
  const oneMin = createScheduledShutdownAction(1, 'shutdown-custom-1m')
  assert.equal(oneMin.title, 'Shut Down in 1 min')
  assert.match(formatShutdownConfirmMessage(60, NOW), /in 1 minute\b/)
  assert.match(formatShutdownConfirmMessage(600, NOW), /in 10 minutes\b/)
  const cancelItem = SYSTEM_ACTIONS.find((a) => a.id === 'cancel-shutdown')
  assert.equal(cancelItem.title, 'Cancel Scheduled Shutdown')
  assert.match(cancelItem.description, /shutdown\.exe \/a/)
})
