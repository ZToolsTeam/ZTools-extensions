// 界面集成测试：真实声明式运行时 + 模拟客户端（确认框、提示、preload IPC 可注入结果或故障）
// 覆盖：灰阶标签；需要确认的操作取消时不调用客户端、确认后才执行；执行失败提示原因；没有跳过确认的入口
import test from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge, Toast } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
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

test.beforeEach(() => {
  host.reset()
  rejections.length = 0
})

const dllCalls = () => host.ipcCalls.filter(([m]) => m === 'dllplugin_call')

test('列表只用灰阶标签，没有跳过确认的动作', async () => {
  const view = await mount(SystemCommand)
  const text = view.text()
  assert.equal(/"color"/.test(text), false, '列表里不应设置颜色')
  assert.equal(/跳过/.test(text), false)
  const trash = view.item('empty-trash')
  assert.deepEqual(trash.props.accessories, [{ tag: { value: '执行前确认' } }])
  assert.equal(view.actions(trash).length, 1)
  view.unmount()
})

test('清空回收站：用户取消确认时不调用客户端，提示已取消', async () => {
  host.setConfirm(false)
  host.ipc.dllplugin_call = async () => ({ ok: true, success: true })
  const view = await mount(SystemCommand)
  await view.run(view.item('empty-trash'), '清空回收站（需确认）')
  await tick(10)
  assert.equal(host.confirms.length, 1)
  assert.equal(host.confirms[0].primaryAction.style, 'destructive')
  assert.equal(dllCalls().length, 0)
  assert.equal(host.lastToast().title, '已取消')
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('清空回收站：确认后调用客户端并按结果提示', async () => {
  host.setConfirm(true)
  host.ipc.dllplugin_call = async () => ({ ok: true, success: true, alreadyEmpty: true })
  const view = await mount(SystemCommand)
  await view.run(view.item('empty-trash'), '清空回收站（需确认）')
  await tick(10)
  assert.equal(dllCalls().length, 1)
  assert.deepEqual(dllCalls()[0][1], { plugin: 'SystemActionsPlugin', func: 'emptyTrash', params: {} })
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '回收站本来就是空的')
  view.unmount()
})

test('[故障] 调高音量时客户端返回失败：提示失败原因，不提示成功', async () => {
  host.ipc.system_execute_action = async () => ({ ok: false, success: false, error: 'ACTION_FAILED: 音频服务不可用' })
  const view = await mount(SystemCommand)
  await view.run(view.item('volume-up'), '调高系统音量')
  await tick(10)
  assert.equal(host.confirms.length, 0)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '调高系统音量失败')
  assert.match(host.lastToast().message, /音频服务不可用/)
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('[故障] 关机：确认后客户端抛错，提示失败原因', async () => {
  host.setConfirm(true)
  host.ipc.system_shutdown = async (params) => {
    assert.deepEqual(params, { force: false, timeout: 0 })
    throw Object.assign(new Error('系统电源操作失败'), { code: 'PROCESS_ERROR' })
  }
  const view = await mount(SystemCommand)
  await view.run(view.item('shut-down'), '关机（需确认）')
  await tick(10)
  assert.equal(host.confirms.length, 1)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().message, '系统电源操作失败')
  view.unmount()
})

test('按分类筛选与搜索', async () => {
  const view = await mount(SystemCommand)
  await view.dropdown('audio')
  assert.deepEqual(view.items().map((i) => i.props.id), ['toggle-mute', 'volume-up', 'volume-down'])
  await view.dropdown('all')
  await view.search('锁屏')
  assert.deepEqual(view.items().map((i) => i.props.id), ['lock-screen'])
  view.unmount()
})

test('sys-shutdown-timer 入口默认定位到定时关机分类，动作面板与纯灰阶标签符合契约', async () => {
  const view = await mount(commands['sys-shutdown-timer'])
  assert.equal(/"color"/.test(view.text()), false, '列表里不应设置颜色')
  assert.deepEqual(
    view.items().map((i) => i.props.id),
    ['shutdown-10m', 'shutdown-30m', 'shutdown-60m', 'shutdown-120m', 'cancel-shutdown']
  )
  assert.equal(/重启/.test(view.text()), false, '定时关机分类不含定时重启')

  const preset10 = view.item('shutdown-10m')
  assert.deepEqual(preset10.props.accessories, [{ tag: { value: '执行前确认' } }])
  const presetActions = view.actions(preset10)
  assert.deepEqual(presetActions.map((a) => a.props.title), ['10 分钟后关机（需确认）', '复制等价命令'])
  assert.deepEqual(presetActions[1].props.shortcut, { modifiers: ['ctrl'], key: 'return' })

  const cancelItem = view.item('cancel-shutdown')
  assert.deepEqual(cancelItem.props.accessories, [])
  assert.deepEqual(view.actions(cancelItem).map((a) => a.props.title), ['取消已设定的关机计划', '复制取消命令'])
  view.unmount()
})

test('界面触发取消关机计划与切换深浅色模式真实调用宿主接口并展示反馈', async () => {
  let cancelCalled = 0
  let darkCalled = 0
  host.ipc.system_cancel_shutdown = async () => {
    cancelCalled++
    return { success: true }
  }
  host.ipc.system_toggle_dark_mode = async () => {
    darkCalled++
    return { success: true, darkMode: true }
  }

  const view = await mount(SystemCommand)
  await view.run(view.item('cancel-shutdown'), '取消已设定的关机计划')
  await tick(10)
  assert.equal(cancelCalled, 1)
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '已取消设定的关机计划')

  await view.run(view.item('toggle-dark-mode'), '切换深浅色模式')
  await tick(10)
  assert.equal(darkCalled, 1)
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '已切换为深色模式')
  view.unmount()
})

test('自定义分钟数搜索：确认后执行定时关机，取消时不调用客户端', async () => {
  const shutdownCalls = []
  host.ipc.system_shutdown = async (params) => {
    shutdownCalls.push(params)
    return { success: true, action: 'shutdown' }
  }
  const view = await mount(commands['sys-shutdown-timer'])
  await view.search('定时关机 45')
  const custom = view.item('shutdown-custom-45m')
  assert.equal(custom.props.title, '45 分钟后关机')

  host.setConfirm(false)
  await view.run(custom, '45 分钟后关机（需确认）')
  await tick(10)
  assert.equal(shutdownCalls.length, 0)
  assert.equal(host.lastToast().title, '已取消')

  host.setConfirm(true)
  await view.run(custom, '45 分钟后关机（需确认）')
  await tick(10)
  assert.deepEqual(shutdownCalls, [{ force: false, timeout: 2700 }])
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '已设定 45 分钟后关机')
  assert.match(host.lastToast().message, /shutdown\.exe \/a/)
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('[故障] 定时关机执行失败时提示错误原因与取消已有计划指引', async () => {
  host.setConfirm(true)
  host.ipc.system_shutdown = async () => {
    throw Object.assign(new Error('已有正在进行的关机计划'), { code: 'PROCESS_ERROR' })
  }
  const view = await mount(commands['sys-shutdown-timer'])
  await view.run(view.item('shutdown-10m'), '10 分钟后关机（需确认）')
  await tick(10)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '10 分钟后关机失败')
  assert.match(host.lastToast().message, /已有正在进行的关机计划/)
  assert.match(host.lastToast().message, /shutdown\.exe \/a/)
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('复制等价命令与复制取消命令：成功写入剪贴板后才提示成功', async () => {
  const view = await mount(commands['sys-shutdown-timer'])

  await view.run(view.item('shutdown-30m'), '复制等价命令')
  await tick(10)
  assert.equal(host.clipboard.text, getShutdownCliCommand(1800))
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '已复制命令')
  assert.equal(host.ipcCalls.length, 0)

  await view.run(view.item('cancel-shutdown'), '复制取消命令')
  await tick(10)
  assert.equal(host.clipboard.text, CANCEL_SHUTDOWN_COMMAND)
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.equal(host.lastToast().title, '已复制取消命令')
  assert.equal(host.ipcCalls.length, 0)
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('[故障] 剪贴板写入失败时提示复制失败与真实原因，绝不伪造成功', async () => {
  const view = await mount(commands['sys-shutdown-timer'])
  host.clipboard.text = 'KEEP_OLD'
  host.toasts.length = 0

  const restoreError = failClipboard(Object.assign(new Error('剪贴板被其他程序占用'), { code: 'CLIPBOARD_BUSY' }))
  try {
    await view.run(view.item('shutdown-10m'), '复制等价命令')
    await tick(10)
  } finally {
    restoreError()
  }
  assert.equal(host.clipboard.text, 'KEEP_OLD')
  assert.equal(host.toasts.length, 1)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '复制失败')
  assert.equal(host.lastToast().message, '剪贴板被其他程序占用')

  const restoreString = failClipboard('IPC 管道已断开')
  try {
    await view.run(view.item('cancel-shutdown'), '复制取消命令')
    await tick(10)
  } finally {
    restoreString()
  }
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '复制失败')
  assert.equal(host.lastToast().message, 'IPC 管道已断开')
  assert.deepEqual(rejections, [])
  view.unmount()
})

test('sys-power 与 sys-misc 入口按特征分别筛选，且支持通过下拉框切回全部', async () => {
  const powerView = await mount(commands['sys-power'])
  assert.deepEqual(
    powerView.items().map((i) => i.props.id),
    ['lock-screen', 'sleep', 'hibernate', 'restart', 'shut-down', 'log-out']
  )
  await powerView.dropdown('all')
  assert.ok(powerView.items().some((i) => i.props.id === 'toggle-mute'))
  powerView.unmount()

  const miscView = await mount(commands['sys-misc'])
  assert.deepEqual(
    miscView.items().map((i) => i.props.id),
    ['toggle-mute', 'volume-up', 'volume-down', 'toggle-hidden-files', 'empty-trash', 'toggle-caffeinate', 'toggle-dark-mode']
  )
  assert.equal(miscView.items().some((i) => i.props.id === 'lock-screen' || i.props.id === 'shutdown-10m'), false)
  // 在 sys-misc 下输入数字不会插入定时关机；切回 all 后恢复全部操作
  await miscView.search('45')
  assert.equal(miscView.items().length, 0)
  await miscView.dropdown('all')
  assert.ok(miscView.items().some((i) => i.props.id === 'shutdown-custom-45m'))
  miscView.unmount()
})

test('无匹配结果时渲染 List.EmptyView，并通过 List.actions 支持清空搜索与重置分类', async () => {
  const view = await mount(commands['sys-misc'])
  await view.search('锁屏')
  assert.equal(view.items().length, 0)

  const empty = view.emptyView()
  assert.ok(empty, '无匹配项时应渲染 List.EmptyView')
  assert.equal(empty.props.title, '没有匹配的系统操作')
  assert.deepEqual(
    view.actions(null).map((a) => a.props.title),
    ['清空搜索', '显示全部类别']
  )

  // 重置分类为全部后，「锁屏」匹配出现
  await view.run(null, '显示全部类别')
  assert.deepEqual(view.items().map((i) => i.props.id), ['lock-screen'])
  assert.equal(view.emptyView(), null)

  // 再次搜不到任何内容 -> 点击「清空搜索」恢复全部操作
  await view.search('不存在的操作xyz')
  assert.equal(view.items().length, 0)
  assert.deepEqual(view.actions(null).map((a) => a.props.title), ['清空搜索'])
  await view.run(null, '清空搜索')
  assert.equal(view.tree().props.searchText, '')
  assert.ok(view.items().length > 5)
  assert.equal(view.emptyView(), null)
  view.unmount()
})
