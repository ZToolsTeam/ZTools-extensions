// 系统操作与客户端接口的对接测试（导入本插件的 dist/，不加载模拟客户端界面）
// 覆盖：每项操作调用的客户端真实接口与参数；7 条定时预设与图标去重；防止熄屏共享状态与畸形返回拦截；
// 开关状态查询与动态标题；文件扩展名与刷新提示；no-view 直达命令；替换现有计划确认；延后 10 分钟与超 24h 拦截；
// 合并取消定时（含部分/全部失败）；中文口语化时间解析与边界；精确音量 0~100 与越界拦截；多语言切换
import test from 'node:test'
import assert from 'node:assert/strict'
import { Icon, setDeclarativeBridge, setRuntimeLocale } from '@ztools/declarative-ui'
import {
  SYSTEM_ACTIONS,
  CATEGORY_TITLES,
  CANCEL_SHUTDOWN_COMMAND,
  MAX_SHUTDOWN_SECONDS,
  MAX_SHUTDOWN_MINUTES,
  POSTPONE_SECONDS,
  QUICK_COMMAND_ACTIONS,
  getHostRequiredMessage,
  getShutdownCliCommand,
  getPowerScheduleCliCommand,
  calculateTargetTime,
  formatDurationLabel,
  formatRemainingTime,
  formatShutdownConfirmMessage,
  createScheduledPowerAction,
  createScheduledShutdownAction,
  createVolumeSetAction,
  parseCountdownSeconds,
  parseClockTime,
  parseTimeInput,
  parseQuickScheduleQuery,
  parseCustomShutdownMinutes,
  parseVolumeQuery,
  parsePowerSessionPayload,
  buildCustomScheduleItems,
  resolveActionTitle,
  fetchToggleStates,
  fetchCaffeinateStatus,
  fetchPowerScheduleStatus,
  cancelActivePowerSchedule,
  postponeActivePowerSchedule,
  cancelAllSchedules,
  executeSystemAction,
  runQuickCommand,
  filterSystemActions
} from '../dist/system-actions.js'

setRuntimeLocale('zh-CN')

// 2026-01-01 22:00:00 本地时间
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

function makeScheduleHost(calls, initialTask = null) {
  let activeTask = initialTask
  let nextId = initialTask ? initialTask.id + 1 : 1
  return {
    system_power_schedule: async (params) => {
      calls.push(params)
      if (params.op === 'schedule') {
        activeTask = {
          id: nextId++,
          action: params.action,
          force: params.force === true,
          delaySeconds: params.delaySeconds,
          scheduledAtMs: NOW,
          executeAtMs: NOW + params.delaySeconds * 1000,
          remainingMs: params.delaySeconds * 1000,
          backend: 'host-timer',
          timeMode: params.timeMode === 'clock' ? 'clock' : 'countdown'
        }
        return { success: true, active: true, task: activeTask, lastError: null }
      }
      if (params.op === 'cancel') {
        const wasActive = Boolean(activeTask)
        activeTask = null
        return { success: true, active: false, task: null, canceled: wasActive, lastError: null }
      }
      return { success: true, active: Boolean(activeTask), task: activeTask, lastError: null }
    }
  }
}

test.afterEach(() => {
  setDeclarativeBridge(null)
  setRuntimeLocale('zh-CN')
})

// 宿主内置系统操作处理器能识别的动作（宿主把名字转小写并去掉 - _ 空格后比对）
const HOST_SYSTEM_ACTIONS = new Set([
  'lockscreen', 'emptytrash', 'sleep', 'togglemute', 'volumeup', 'volumedown',
  'togglehiddenfiles', 'togglefileextensions', 'toggledarkmode', 'flushdns', 'gettogglestates'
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
  system_toggle_dark_mode: [],
  system_power_session: ['action', 'scope', 'mode', 'durationMinutes'],
  system_power_schedule: ['op', 'action', 'delaySeconds', 'force', 'timeMode']
}
const normalize = (name) => name.toLowerCase().replace(/[-_\s]/g, '')

test('每项操作对应客户端真实接口，定时预设精简为 7 条，图标已去重且无副标题热键噪音', () => {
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
    } else if (inv.kind === 'cancel-all') {
      assert.equal(item.id, 'cancel-shutdown')
    } else if (inv.kind === 'copy-command') {
      assert.equal(inv.command, CANCEL_SHUTDOWN_COMMAND)
    } else {
      assert.equal(inv.kind, 'execute-action')
      assert.ok(
        ['volume-mute', 'volume-up', 'volume-down', 'volume-set'].includes(inv.actionKey),
        `${item.id}: 宿主不支持 execute-action ${inv.actionKey}`
      )
    }
    if (item.timeoutSeconds !== undefined) {
      assert.ok(Number.isInteger(item.timeoutSeconds) && item.timeoutSeconds >= 1 && item.timeoutSeconds <= MAX_SHUTDOWN_SECONDS)
    }
  }

  // 定时预设精简为精确 7 条
  const schedulePresetIds = SYSTEM_ACTIONS.filter((a) => a.category === 'schedule' && a.scheduledAction).map((a) => a.id)
  assert.deepEqual(schedulePresetIds, [
    'shutdown-30m',
    'shutdown-60m',
    'shutdown-120m',
    'lock-15m',
    'sleep-30m',
    'hibernate-60m',
    'restart-30m'
  ])

  // 图标去重
  const byId = Object.fromEntries(SYSTEM_ACTIONS.map((a) => [a.id, a]))
  assert.notEqual(byId['log-out'].icon, Icon.Circle)
  assert.notEqual(byId['hibernate'].icon, Icon.Power)
  assert.notEqual(byId['toggle-dark-mode'].icon, Icon.Moon)
  assert.equal(byId['log-out'].schedulableAction, undefined)

  // 立即电源副标题不含 “Ctrl+T”
  for (const id of ['lock-screen', 'sleep', 'hibernate', 'restart', 'shut-down']) {
    assert.equal(byId[id].description.includes('Ctrl+T'), false, `${id} 副标题不应含 Ctrl+T`)
  }
  assert.equal(byId['volume-up'].description, '调高 10%')
  assert.equal(byId['volume-down'].description, '调低 10%')
  assert.equal(CATEGORY_TITLES.maintenance, '显示与维护')
  assert.match(byId['toggle-caffeinate'].description, /防休眠常亮/)
  assert.match(byId['toggle-caffeinate'].description, /退出 ZTools 后失效/)
})

test('防止熄屏：改为调用 system_power_session 全局会话，严格校验返回体，畸形数据如实报错', async () => {
  const calls = []
  const validOn = {
    active: true,
    scope: 'global',
    mode: 'display',
    durationMinutes: 30,
    startedAtMs: NOW,
    expiresAtMs: NOW + 30 * 60_000,
    remainingMs: 30 * 60_000,
    sessionId: 7
  }
  const validOff = {
    active: false,
    scope: 'global',
    mode: 'display',
    durationMinutes: 0,
    startedAtMs: null,
    expiresAtMs: null,
    remainingMs: null,
    sessionId: 7
  }

  const hostOverride = {
    system_power_session: async (params) => {
      calls.push(params)
      return params.action === 'status' ? validOn : validOff
    }
  }

  const st = await fetchCaffeinateStatus({ hostOverride })
  assert.equal(st.ok, true)
  assert.equal(st.caffeinated, true)
  assert.equal(st.expiresAtMs, NOW + 30 * 60_000)
  assert.deepEqual(calls[0], { action: 'status', scope: 'global' })

  const toggledOff = await executeSystemAction('toggle-caffeinate', { hostOverride })
  assert.equal(toggledOff.success, true)
  assert.deepEqual(calls[1], { action: 'toggle', scope: 'global', mode: 'display' })
  assert.equal(toggledOff.message, '已关闭防止熄屏')
  assert.deepEqual(toggledOff.toggleStates, { caffeinated: false, caffeinateExpiresAtMs: null })

  const toggledOn = await executeSystemAction('toggle-caffeinate', {
    hostOverride: { system_power_session: async () => validOn }
  })
  assert.equal(toggledOn.success, true)
  assert.match(toggledOn.message, /已开启防止熄屏.*防休眠常亮.*退出 ZTools 后失效/)
  assert.deepEqual(toggledOn.toggleStates, { caffeinated: true, caffeinateExpiresAtMs: validOn.expiresAtMs })

  // [故障] 畸形返回体必须被拦截
  const malformedPayloads = [
    { active: 'yes', mode: 'display', durationMinutes: 0, sessionId: 1, startedAtMs: NOW, expiresAtMs: null },
    { active: true, mode: 'unknown', durationMinutes: 0, sessionId: 1, startedAtMs: NOW, expiresAtMs: null },
    { active: true, mode: 'display', durationMinutes: 1.5, sessionId: 1, startedAtMs: NOW, expiresAtMs: null },
    { active: true, mode: 'display', durationMinutes: -5, sessionId: 1, startedAtMs: NOW, expiresAtMs: null },
    { active: true, mode: 'display', durationMinutes: 0, sessionId: '1', startedAtMs: NOW, expiresAtMs: null },
    { active: true, mode: 'display', durationMinutes: 0, sessionId: 1, startedAtMs: null, expiresAtMs: null },
    { active: false, mode: 'display', durationMinutes: 0, sessionId: 1, startedAtMs: null, expiresAtMs: 'bad' },
    { active: false, mode: 'display', durationMinutes: 0, sessionId: 1, startedAtMs: null }
  ]
  for (const bad of malformedPayloads) {
    assert.equal(parsePowerSessionPayload(bad), null, `应拦截畸形载荷: ${JSON.stringify(bad)}`)
    const badStatus = await fetchCaffeinateStatus({
      hostOverride: { system_power_session: async () => bad }
    })
    assert.equal(badStatus.ok, false)
    const badExec = await executeSystemAction('toggle-caffeinate', {
      hostOverride: { system_power_session: async () => bad }
    })
    assert.equal(badExec.success, false)
    assert.equal(badExec.executed, false)
  }
})

test('开关状态查询、动态标题、新增文件扩展名与刷新提示逻辑', async () => {
  const calls = []
  const states = await fetchToggleStates({
    hostOverride: {
      dllplugin_call: async (p) => {
        calls.push(p)
        return { ok: true, success: true, darkMode: true, showHiddenFiles: false, showExtensions: true }
      }
    }
  })
  assert.deepEqual(calls[0], { plugin: 'SystemActionsPlugin', func: 'getToggleStates', params: {} })
  assert.deepEqual(states, { darkMode: true, showHiddenFiles: false, showExtensions: true })

  // getToggleStates 失败或不支持时静默回退全 null
  const fallbackErr = await fetchToggleStates({
    hostOverride: { dllplugin_call: async () => ({ ok: false, success: false, errorCode: 'PLATFORM_NOT_SUPPORTED', error: 'unsupported' }) }
  })
  assert.deepEqual(fallbackErr, { darkMode: null, showHiddenFiles: null, showExtensions: null })
  const fallbackNoHost = await fetchToggleStates()
  assert.deepEqual(fallbackNoHost, { darkMode: null, showHiddenFiles: null, showExtensions: null })

  // 动态标题与中性回退
  const byId = Object.fromEntries(SYSTEM_ACTIONS.map((a) => [a.id, a]))
  assert.equal(resolveActionTitle(byId['toggle-dark-mode'], { darkMode: true }), '切换为浅色模式')
  assert.equal(resolveActionTitle(byId['toggle-dark-mode'], { darkMode: false }), '切换为深色模式')
  assert.equal(resolveActionTitle(byId['toggle-dark-mode'], { darkMode: null }), '切换深浅色模式')
  assert.equal(resolveActionTitle(byId['toggle-hidden-files'], { showHiddenFiles: true }), '隐藏系统隐藏文件')
  assert.equal(resolveActionTitle(byId['toggle-hidden-files'], { showHiddenFiles: false }), '显示系统隐藏文件')
  assert.equal(resolveActionTitle(byId['toggle-file-extensions'], { showExtensions: true }), '隐藏文件扩展名')
  assert.equal(resolveActionTitle(byId['toggle-file-extensions'], { showExtensions: false }), '显示文件扩展名')
  assert.equal(resolveActionTitle(byId['toggle-caffeinate'], { caffeinated: true }), '关闭防止熄屏')
  assert.equal(resolveActionTitle(byId['toggle-caffeinate'], { caffeinated: false }), '开启防止熄屏')

  // 隐藏文件与文件扩展名：refreshed === true 时不附带刷新提示，否则保留
  const hiddenRefreshed = await executeSystemAction('toggle-hidden-files', {
    hostOverride: { dllplugin_call: async () => ({ ok: true, success: true, showHiddenFiles: true, refreshed: true }) }
  })
  assert.equal(hiddenRefreshed.success, true)
  assert.equal(hiddenRefreshed.message, '已设为显示隐藏的文件')
  assert.deepEqual(hiddenRefreshed.toggleStates, { showHiddenFiles: true })

  const hiddenNotRefreshed = await executeSystemAction('toggle-hidden-files', {
    hostOverride: { dllplugin_call: async () => ({ ok: true, success: true, showHiddenFiles: false, refreshed: false }) }
  })
  assert.match(hiddenNotRefreshed.message, /不显示隐藏的文件.*资源管理器窗口刷新后生效/)

  let extParams = null
  const extRefreshed = await executeSystemAction('toggle-file-extensions', {
    hostOverride: {
      dllplugin_call: async (p) => {
        extParams = p
        return { ok: true, success: true, showExtensions: true, refreshed: true }
      }
    }
  })
  assert.deepEqual(extParams, { plugin: 'SystemActionsPlugin', func: 'toggleFileExtensions', params: {} })
  assert.equal(extRefreshed.success, true)
  assert.equal(extRefreshed.message, '已设为显示文件扩展名')
  assert.deepEqual(extRefreshed.toggleStates, { showExtensions: true })

  const extNeedRefresh = await executeSystemAction('toggle-file-extensions', {
    hostOverride: { dllplugin_call: async () => ({ ok: true, success: true, showExtensions: false }) }
  })
  assert.match(extNeedRefresh.message, /隐藏文件扩展名.*资源管理器窗口刷新后生效/)

  // 检索词命中文件扩展名
  for (const kw of ['扩展名', '文件后缀', '显示扩展名', 'file extensions']) {
    assert.ok(filterSystemActions(kw).some((a) => a.id === 'toggle-file-extensions'), `关键词 "${kw}" 应命中 toggle-file-extensions`)
  }
})

test('no-view 直达命令：4 个非破坏性操作直达返回提示，失败抛错，破坏性操作不做 no-view', async () => {
  assert.deepEqual(Object.keys(QUICK_COMMAND_ACTIONS).sort(), [
    'sys-dark-mode',
    'sys-hidden-files',
    'sys-lock',
    'sys-sleep'
  ])

  const hostOverride = {
    system_lock: async () => ({ success: true }),
    system_sleep: async () => ({ success: true }),
    system_toggle_dark_mode: async () => ({ success: true, darkMode: true }),
    dllplugin_call: async () => ({ ok: true, success: true, showHiddenFiles: true, refreshed: true })
  }

  assert.equal(await runQuickCommand('sys-lock', { hostOverride }), '已锁定屏幕')
  assert.equal(await runQuickCommand('sys-sleep', { hostOverride }), '已发送睡眠指令')
  assert.equal(await runQuickCommand('sys-dark-mode', { hostOverride }), '已切换为深色模式')
  assert.equal(await runQuickCommand('sys-hidden-files', { hostOverride }), '已设为显示隐藏的文件')

  // 宿主失败必须抛出带真实原因的 Error
  await assert.rejects(
    () => runQuickCommand('sys-sleep', {
      hostOverride: { system_sleep: async () => ({ success: false, error: { code: 'PROCESS_ERROR', message: '睡眠策略已被组策略禁用' } }) }
    }),
    /睡眠策略已被组策略禁用/
  )
  await assert.rejects(
    () => runQuickCommand('sys-unknown', { hostOverride }),
    /未知的系统操作/
  )
})

test('替换现有定时计划前确认：锁屏/睡眠也弹确认，关机/重启合并进同一确认框，status 失败时继续交由调度报错', async () => {
  const existingTask = {
    id: 5,
    action: 'shutdown',
    force: false,
    delaySeconds: 5400,
    scheduledAtMs: NOW,
    executeAtMs: new Date(2026, 0, 1, 23, 30, 0).getTime(),
    remainingMs: 5400_000,
    backend: 'host-timer',
    timeMode: 'clock'
  }

  // 1. 已有计划时设定时锁屏：用户取消时不调用 schedule
  const calls1 = []
  const confirms1 = withConfirm(false)
  const cancelReplace = await executeSystemAction('lock-15m', {
    hostOverride: makeScheduleHost(calls1, existingTask),
    now: NOW
  })
  assert.equal(cancelReplace.canceled, true)
  assert.equal(cancelReplace.executed, false)
  assert.equal(confirms1.length, 1)
  assert.match(confirms1[0].message, /当前已有『今日 23:30 关机』，是否替换为『15 分钟后锁屏』？/)
  assert.deepEqual(calls1, [{ op: 'status' }])

  // 2. 已有计划时设定时锁屏：无 confirmAlert 时也不调度
  const calls2 = []
  setDeclarativeBridge(null)
  const noConfirm = await executeSystemAction('lock-15m', {
    hostOverride: makeScheduleHost(calls2, existingTask),
    now: NOW
  })
  assert.equal(noConfirm.canceled, true)
  assert.deepEqual(calls2, [{ op: 'status' }])

  // 3. 已有计划时设定时关机：只弹 1 个确认框，同时包含替换提示、退出失效、前 1 分钟通知
  const calls3 = []
  const confirms3 = withConfirm(true)
  const replacedShutdown = await executeSystemAction('shutdown-30m', {
    hostOverride: makeScheduleHost(calls3, existingTask),
    now: NOW
  })
  assert.equal(replacedShutdown.success, true)
  assert.equal(confirms3.length, 1, '关机替换不应连弹两个确认框')
  assert.match(confirms3[0].message, /当前已有『今日 23:30 关机』，是否替换为『30 分钟后关机』？/)
  assert.match(confirms3[0].message, /退出 ZTools 后计划失效/)
  assert.match(confirms3[0].message, /执行前 1 分钟会发出系统通知/)
  assert.deepEqual(calls3[1], { op: 'schedule', action: 'shutdown', delaySeconds: 1800, timeMode: 'countdown' })

  // 4. 前置 status 查询失败时，仍继续走 schedule 并返回真实宿主错误
  withConfirm(true)
  const ops = []
  const statusFailRes = await executeSystemAction('lock-15m', {
    hostOverride: {
      system_power_schedule: async (p) => {
        ops.push(p.op)
        if (p.op === 'status') return { success: false, error: { code: 'INTERNAL_ERROR', message: '状态查询暂不可用' } }
        return { success: false, error: { code: 'PROCESS_ERROR', message: '调度器拒绝创建新任务' } }
      }
    },
    now: NOW
  })
  assert.deepEqual(ops, ['status', 'schedule'])
  assert.equal(statusFailRes.success, false)
  assert.equal(statusFailRes.message, '调度器拒绝创建新任务')
})

test('活动计划延后 10 分钟：保持原 action/force/timeMode 且不弹确认；超过 24 小时上限如实报错', async () => {
  const calls = []
  const confirms = withConfirm(false)
  const clockTask = {
    id: 9,
    action: 'restart',
    force: true,
    delaySeconds: 1800,
    scheduledAtMs: NOW,
    executeAtMs: NOW + 1800_000,
    remainingMs: 1800_000,
    backend: 'host-timer',
    timeMode: 'clock'
  }
  const okRes = await postponeActivePowerSchedule(clockTask, {
    hostOverride: makeScheduleHost(calls, clockTask),
    now: NOW
  })
  assert.equal(okRes.success, true)
  assert.equal(confirms.length, 0, '延后不应弹确认框')
  assert.deepEqual(calls[0], {
    op: 'schedule',
    action: 'restart',
    delaySeconds: 1800 + POSTPONE_SECONDS,
    force: true,
    timeMode: 'clock'
  })
  assert.match(okRes.message, /已延后 10 分钟/)
  assert.match(okRes.detail, /退出 ZTools 后计划失效/)

  // 超过 24 小时上限时直接报错，不调用宿主
  const nearLimitTask = {
    ...clockTask,
    executeAtMs: NOW + (MAX_SHUTDOWN_SECONDS - 100) * 1000
  }
  let called = false
  const overRes = await postponeActivePowerSchedule(nearLimitTask, {
    hostOverride: {
      system_power_schedule: async () => {
        called = true
        return { success: true }
      }
    },
    now: NOW
  })
  assert.equal(overRes.success, false)
  assert.equal(overRes.executed, false)
  assert.match(overRes.message, /24 小时/)
  assert.equal(called, false)
})

test('合并取消定时：覆盖 4 种成功组合与 3 种失败组合（含 noPendingShutdown 判定）', async () => {
  // 1. 两者都取消
  const both = await executeSystemAction('cancel-shutdown', {
    hostOverride: {
      system_power_schedule: async () => ({ success: true, active: false, task: null, canceled: true, lastError: null }),
      system_cancel_shutdown: async () => ({ success: true, ok: true, noPendingShutdown: false })
    }
  })
  assert.equal(both.success, true)
  assert.match(both.message, /ZTools.*Windows/)

  // 2. 仅取消 ZTools（Windows 返回 noPendingShutdown: true）
  const zOnly = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: true, active: false, task: null, canceled: true, lastError: null }),
      system_cancel_shutdown: async () => ({ success: true, ok: true, noPendingShutdown: true })
    }
  })
  assert.equal(zOnly.success, true)
  assert.match(zOnly.message, /已取消 ZTools.*无待执行关机/)

  // 3. 仅取消 Windows 系统关机计划
  const sOnly = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: true, active: false, task: null, canceled: false, lastError: null }),
      system_cancel_shutdown: async () => ({ success: true, ok: true, noPendingShutdown: false })
    }
  })
  assert.equal(sOnly.success, true)
  assert.match(sOnly.message, /已取消 Windows.*无进行中计划/)

  // 4. 两者均无待执行计划
  const none = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: true, active: false, task: null, canceled: false, lastError: null }),
      system_cancel_shutdown: async () => ({ success: true, ok: true, noPendingShutdown: true })
    }
  })
  assert.equal(none.success, true)
  assert.match(none.message, /当前均无待执行/)

  // 5. ZTools 成功但系统关机取消失败：必须报失败并附带 ZTools 已取消状态
  const sysFail = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: true, active: false, task: null, canceled: true, lastError: null }),
      system_cancel_shutdown: async () => ({ success: false, error: { code: 'SHELL_ERROR', message: 'shutdown.exe 权限被拒绝' } })
    }
  })
  assert.equal(sysFail.success, false)
  assert.equal(sysFail.executed, true)
  assert.equal(sysFail.status?.active, false)
  assert.match(sysFail.message, /shutdown\.exe 权限被拒绝/)
  assert.match(sysFail.message, /已取消 ZTools 定时计划/)

  // 6. ZTools 取消失败但系统关机取消成功
  const zFail = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: false, error: { code: 'INTERNAL_ERROR', message: '定时服务繁忙' } }),
      system_cancel_shutdown: async () => ({ success: true, ok: true, noPendingShutdown: false })
    }
  })
  assert.equal(zFail.success, false)
  assert.equal(zFail.executed, true)
  assert.match(zFail.message, /定时服务繁忙/)
  assert.match(zFail.message, /已取消 Windows 系统关机计划/)

  // 7. 两者均失败
  const bothFail = await cancelAllSchedules({
    hostOverride: {
      system_power_schedule: async () => ({ success: false, error: { code: 'INTERNAL_ERROR', message: '调度器异常' } }),
      system_cancel_shutdown: async () => ({ success: false, error: { code: 'SHELL_ERROR', message: '系统命令异常' } })
    }
  })
  assert.equal(bothFail.success, false)
  assert.match(bothFail.message, /调度器异常/)
  assert.match(bothFail.message, /系统命令异常/)
})

test('中文口语化时间解析：倒计时、时刻、明天跨日边界、动作组合与非法输入拦截', () => {
  // 倒计时口语
  assert.equal(parseCountdownSeconds('半小时'), 1800)
  assert.equal(parseCountdownSeconds('半个小时'), 1800)
  assert.equal(parseCountdownSeconds('一个半小时'), 5400)
  assert.equal(parseCountdownSeconds('1个半小时'), 5400)
  assert.equal(parseCountdownSeconds('两个半小时'), 9000)
  assert.equal(parseCountdownSeconds('一小时'), 3600)
  assert.equal(parseCountdownSeconds('两小时'), 7200)
  assert.equal(parseCountdownSeconds('十分钟'), 600)
  assert.equal(parseCountdownSeconds('二十五分钟'), 1500)
  assert.equal(parseCountdownSeconds('一刻钟'), 900)
  assert.equal(parseCountdownSeconds('三刻钟'), 2700)
  assert.equal(parseCountdownSeconds('45'), 2700)
  assert.equal(parseCountdownSeconds('1h30m'), 5400)

  // 非法倒计时
  for (const bad of ['', '0', '-10', '1441', '25h', '1h2h', '零小时', '三十十分钟', '半刻钟', '二十五', 'abc45']) {
    assert.equal(parseCountdownSeconds(bad), null, `不应解析倒计时: ${bad}`)
  }

  // 中文时刻（基准 NOW = 22:00）
  const morningNow = new Date(2026, 0, 1, 7, 0, 0).getTime()
  const eveNow = new Date(2026, 0, 1, 21, 0, 0).getTime()

  assert.equal(parseClockTime('11点半', morningNow)?.clockLabel, '11:30')
  assert.equal(parseClockTime('十一点半', morningNow)?.clockLabel, '11:30')
  assert.equal(parseClockTime('十一点零五分', morningNow)?.clockLabel, '11:05')
  assert.equal(parseClockTime('晚上11点', NOW)?.clockLabel, '23:00')
  assert.equal(parseClockTime('晚上11点', NOW)?.isTomorrow, false)
  assert.equal(parseClockTime('晚上11点半', NOW)?.clockLabel, '23:30')
  assert.equal(parseClockTime('晚上12点', NOW)?.clockLabel, '00:00')
  assert.equal(parseClockTime('晚上12点', NOW)?.isTomorrow, true)
  assert.equal(parseClockTime('晚上12点', NOW)?.seconds, 7200)
  assert.equal(parseClockTime('下午3点', morningNow)?.clockLabel, '15:00')
  assert.equal(parseClockTime('上午9点', morningNow)?.clockLabel, '09:00')
  assert.equal(parseClockTime('凌晨1点', NOW)?.clockLabel, '01:00')
  assert.equal(parseClockTime('凌晨1点', NOW)?.isTomorrow, true)
  assert.equal(parseClockTime('中午12点', morningNow)?.clockLabel, '12:00')

  // 明天 / 明早 / 明晚强制次日，距今 <= 24h 合法，> 24h 返回 null
  const tmr8 = parseClockTime('明天8点', NOW)
  assert.equal(tmr8?.isTomorrow, true)
  assert.equal(tmr8?.clockLabel, '08:00')
  assert.equal(tmr8?.seconds, 10 * 3600)
  assert.equal(parseClockTime('明早8点', NOW)?.clockLabel, '08:00')
  assert.equal(parseClockTime('明晚10点', NOW)?.seconds, 24 * 3600)
  assert.equal(parseClockTime('明天8点', morningNow), null, '07:00 时明天 08:00 距今 25 小时应返回 null')
  assert.equal(parseClockTime('明晚10点', eveNow), null, '21:00 时明晚 22:00 距今 25 小时应返回 null')

  // 非法时刻
  for (const badClock of ['24:00', '12:60', '上午15点', '凌晨15点', '两十点', '明天25点', 'invalid', '']) {
    assert.equal(parseClockTime(badClock, NOW), null, `不应解析时刻: ${badClock}`)
  }

  // 与动作组合
  const q1 = parseQuickScheduleQuery('晚上11点关机', NOW)
  assert.equal(q1?.action, 'shutdown')
  assert.equal(q1?.time.mode, 'clock')
  assert.equal(q1?.time.clockLabel, '23:00')

  const q2 = parseQuickScheduleQuery('半小时后休眠', NOW)
  assert.equal(q2?.action, 'hibernate')
  assert.equal(q2?.time.mode, 'countdown')
  assert.equal(q2?.time.seconds, 1800)

  const q3 = parseQuickScheduleQuery('11点半 锁屏', morningNow)
  assert.equal(q3?.action, 'lock')
  assert.equal(q3?.time.clockLabel, '11:30')

  const q4 = parseQuickScheduleQuery('一刻钟后锁屏', NOW)
  assert.equal(q4?.action, 'lock')
  assert.equal(q4?.time.seconds, 900)

  const q5 = parseQuickScheduleQuery('重启 23点', NOW)
  assert.equal(q5?.action, 'restart')
  assert.equal(q5?.time.clockLabel, '23:00')

  assert.equal(parseCustomShutdownMinutes('45'), 45)
  assert.equal(parseCustomShutdownMinutes('45 锁屏'), null)
  assert.equal(parseTimeInput('countdown', '半小时', NOW)?.seconds, 1800)
  assert.equal(parseTimeInput('clock', '晚上11点半', NOW)?.clockLabel, '23:30')
})

test('精确设置系统音量：支持 0~100 整数（含 0 边界），拦截负数/越界/小数，仅在 all/audio/misc 生效', async () => {
  assert.equal(parseVolumeQuery('音量 30'), 30)
  assert.equal(parseVolumeQuery('音量30%'), 30)
  assert.equal(parseVolumeQuery('volume 30'), 30)
  assert.equal(parseVolumeQuery('vol 30'), 30)
  assert.equal(parseVolumeQuery('音量 0'), 0)
  assert.equal(parseVolumeQuery('vol 100'), 100)

  for (const bad of ['音量 -1', '音量 101', 'volume 30.5', 'vol abc', '音量 999', '']) {
    assert.equal(parseVolumeQuery(bad), null, `应拦截非法音量输入: ${bad}`)
  }

  for (const cat of ['all', 'audio', 'misc']) {
    const items = filterSystemActions('音量 0', cat, NOW)
    assert.equal(items[0]?.id, 'volume-set-0', `${cat} 分类应生成 volume-set-0`)
    assert.equal(items[0]?.title, '将系统音量设为 0%')
  }
  assert.equal(filterSystemActions('音量 30', 'power', NOW).some((i) => i.id === 'volume-set-30'), false)
  assert.equal(filterSystemActions('音量 30', 'schedule', NOW).some((i) => i.id === 'volume-set-30'), false)

  // 执行 volume-set（含 0 与 30）
  const calls = []
  const hostOverride = {
    system_execute_action: async (p) => {
      calls.push(p)
      return { success: true, action: 'volume-set', state: { volume: p.volume } }
    }
  }
  const zeroRes = await executeSystemAction(createVolumeSetAction(0), { hostOverride })
  assert.equal(zeroRes.success, true)
  assert.equal(zeroRes.message, '系统音量已设为 0%')
  assert.deepEqual(calls[0], { actionKey: 'volume-set', volume: 0 })

  const thirtyRes = await executeSystemAction(createVolumeSetAction(30), { hostOverride })
  assert.equal(thirtyRes.success, true)
  assert.equal(thirtyRes.message, '系统音量已设为 30%')
  assert.deepEqual(calls[1], { actionKey: 'volume-set', volume: 30 })

  // 越界参数直接被拦截，不调宿主
  let called = false
  for (const invalidVol of [-1, 101, 50.5, Number.NaN]) {
    const badItem = createVolumeSetAction(invalidVol)
    const res = await executeSystemAction(badItem, {
      hostOverride: {
        system_execute_action: async () => {
          called = true
          return { success: true }
        }
      }
    })
    assert.equal(res.success, false)
    assert.equal(called, false)
  }
})

test('基础工具函数与故障/边界行为保持稳定', async () => {
  assert.equal(getShutdownCliCommand(600), 'shutdown.exe /s /t 600')
  assert.equal(getShutdownCliCommand(600, true), 'shutdown.exe /s /f /t 600')
  assert.equal(getPowerScheduleCliCommand('restart', 1800, true), 'shutdown.exe /r /f /t 1800')
  assert.equal(getPowerScheduleCliCommand('lock', 600), undefined)
  assert.equal(calculateTargetTime(600, NOW), '22:10:00')
  assert.equal(formatRemainingTime(3665), '01:01:05')
  assert.equal(formatDurationLabel(5400), '1 小时 30 分钟')
  assert.match(formatShutdownConfirmMessage(600, NOW), /退出 ZTools 后计划失效.*执行前 1 分钟会发出系统通知/)

  // 纯时间展开 5 类动作；已命中预设去重
  const parsed = parseQuickScheduleQuery('45', NOW)
  assert.deepEqual(buildCustomScheduleItems(parsed, NOW).map((i) => i.scheduledAction), ['shutdown', 'lock', 'sleep', 'hibernate', 'restart'])
  const hitPreset = filterSystemActions('30', 'schedule', NOW)
  assert.equal(hitPreset.some((a) => a.id === 'shutdown-30m'), true)
  assert.equal(hitPreset.some((a) => a.id === 'custom-shutdown-countdown-1800'), false)

  // 无宿主、未知操作、越界定时
  assert.equal((await executeSystemAction('non-existent')).success, false)
  assert.equal((await executeSystemAction('lock-screen')).message, getHostRequiredMessage())
  assert.equal((await fetchPowerScheduleStatus()).error, getHostRequiredMessage())

  const base = createScheduledShutdownAction(10)
  for (const badTimeout of [0, -60, 1.5, MAX_SHUTDOWN_SECONDS + 1]) {
    const res = await executeSystemAction({ ...base, timeoutSeconds: badTimeout }, { hostOverride: {} })
    assert.equal(res.success, false)
  }
  assert.equal((await executeSystemAction(createScheduledShutdownAction(MAX_SHUTDOWN_MINUTES + 1), { hostOverride: {} })).success, false)
})

test('英文 locale 切换：分类、文案、动态标题、确认文案与取消标题正确本地化', () => {
  setRuntimeLocale('en-US')
  assert.equal(CATEGORY_TITLES.maintenance, 'Display & Maintenance')
  const byId = Object.fromEntries(SYSTEM_ACTIONS.map((a) => [a.id, a]))
  assert.equal(byId['volume-up'].description, 'Increase by 10%')
  assert.equal(byId['volume-down'].description, 'Decrease by 10%')
  assert.equal(byId['cancel-shutdown'].title, 'Cancel Timer')
  assert.equal(resolveActionTitle(byId['toggle-dark-mode'], { darkMode: true }), 'Switch to Light Mode')
  assert.equal(resolveActionTitle(byId['toggle-file-extensions'], { showExtensions: false }), 'Show File Extensions')
  assert.equal(resolveActionTitle(byId['toggle-caffeinate'], { caffeinated: true }), 'Disable Keep Awake')
  assert.match(formatShutdownConfirmMessage(60, NOW), /in 1 minute\b/)
  assert.match(formatShutdownConfirmMessage(600, NOW), /ZTools exits.*1 minute before execution/)
})
