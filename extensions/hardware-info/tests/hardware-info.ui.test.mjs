// 硬件信息界面集成测试：覆盖加载抛错降级、空搜索状态、isShowingDetail 控制、List.EmptyView 与 Enter/Ctrl+K 重试动作
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import HardwareInfoCommand from '../dist/index.js'
import { fetchHardwareTelemetrySnapshot } from '../dist/logic.js'

const GB = 1024 ** 3

function makeWorkingHost(host) {
  host.ipc.system_get_hardware_summary = async () => ({
    platform: 'windows',
    cpuModels: ['AMD Ryzen 9 7950X'],
    logicalCpuCount: 32,
    totalMemory: 64 * GB
  })
  host.ipc.get_system_info = async () => ({
    success: true,
    platform: 'windows',
    osName: 'Windows 11 Pro',
    osVersion: '10.0.26100',
    osBuild: 26100,
    osArch: 'x64'
  })
  host.ipc.system_get_cpu_usage = async () => ({ total: 15, perCore: [15] })
  host.ipc.system_get_memory_usage = async () => ({
    total: 64 * GB,
    used: 16 * GB,
    available: 48 * GB,
    percent: 25
  })
  host.ipc.system_get_battery_status = async () => ({
    success: true,
    percent: 255,
    isCharging: true,
    batteryState: 'absent',
    powerSource: 'ac'
  })
  host.ipc.screen_get_all_displays = async () => [
    { id: 1, label: 'Primary 4K', bounds: { x: 0, y: 0, width: 3840, height: 2160 }, scaleFactor: 1.5, displayFrequency: 144, colorDepth: 30 }
  ]
  host.ipc.system_list_volumes = async () => ({
    volumes: [
      { path: 'C:\\', label: 'System', fileSystem: 'NTFS', totalBytes: 512 * GB, usedBytes: 128 * GB, availableBytes: 384 * GB, capacityGroup: 'c' }
    ],
    partial: false,
    errors: []
  })
}

test('hardware-info UI: fetchHardwareTelemetrySnapshot 抛错时 summary 不卡在加载中、关闭分栏并渲染 EmptyView 与重试动作', async () => {
  setRuntimeLocale('zh-CN')
  const host = createHost({ locale: 'zh-CN' })
  makeWorkingHost(host)

  let shouldFail = true
  const view = await mount(
    () =>
      HardwareInfoCommand({
        fetchSnapshot: async () => {
          if (shouldFail) {
            throw new Error('WMI telemetry bridge crashed')
          }
          return fetchHardwareTelemetrySnapshot(undefined, { cpuSampleIntervalMs: 0 })
        }
      }),
    host
  )
  await tick(30)

  try {
    const errTree = view.tree()
    assert.equal(errTree.props.isLoading, false)
    assert.equal(errTree.props.isShowingDetail, false)
    assert.doesNotMatch(errTree.props.filterBar.summaryText, /正在读取硬件信息/)
    assert.match(errTree.props.filterBar.summaryText, /硬件信息读取失败/)
    assert.ok(errTree.props.filterBar.actions.length <= 2)

    const empty = view.emptyView()
    assert.ok(empty, '加载抛错后应渲染 List.EmptyView')
    assert.equal(empty.props.title, '硬件信息读取失败')
    assert.match(empty.props.description, /WMI telemetry bridge crashed/)

    assert.equal(host.lastToast().style, 'FAILURE')
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)

    // 切换到导出报告视图在失败态下也应保持 isShowingDetail=false 且显示 EmptyView
    await view.dropdown('report')
    await tick(10)
    assert.equal(view.tree().props.isShowingDetail, false)
    assert.ok(view.emptyView())
    await view.dropdown('all')
    await tick(10)

    // 通过 List.actions 的「重新扫描」重试并恢复成功
    shouldFail = false
    const listActions = view.actions()
    assert.ok(listActions.some((a) => a.props.title === '重新扫描'))
    await view.run(undefined, '重新扫描')
    await tick(30)

    const okTree = view.tree()
    assert.equal(okTree.props.isLoading, false)
    assert.equal(okTree.props.isShowingDetail, true)
    assert.equal(view.emptyView(), null)
    assert.ok(view.items().length > 0)
  } finally {
    view.unmount()
  }
})

test('hardware-info UI: 搜索无匹配时关闭分栏并渲染搜索空状态（区别于读取失败），清空搜索后恢复', async () => {
  setRuntimeLocale('zh-CN')
  const host = createHost({ locale: 'zh-CN' })
  makeWorkingHost(host)

  const view = await mount(
    () =>
      HardwareInfoCommand({
        fetchSnapshot: () => fetchHardwareTelemetrySnapshot(undefined, { cpuSampleIntervalMs: 0 })
      }),
    host
  )
  await tick(30)

  try {
    assert.equal(view.tree().props.isShowingDetail, true)
    assert.equal(view.emptyView(), null)

    await view.search('nonexistent-hardware-xyz-999')
    await tick(15)

    assert.equal(view.tree().props.isShowingDetail, false)
    assert.equal(view.items().length, 0)
    const empty = view.emptyView()
    assert.ok(empty, '搜索无结果时应渲染 List.EmptyView')
    assert.equal(empty.props.title, '未找到匹配的硬件项')
    assert.match(empty.props.description, /nonexistent-hardware-xyz-999/)
    assert.ok(view.actions().some((a) => a.props.title === '重新扫描'))
    assert.ok(view.actions().some((a) => a.props.title === '清空搜索关键词'))

    // 点击清空搜索动作恢复列表与分栏
    await view.run(undefined, '清空搜索关键词')
    await tick(15)
    assert.equal(view.tree().props.isShowingDetail, true)
    assert.equal(view.emptyView(), null)
    assert.ok(view.items().length > 0)
  } finally {
    view.unmount()
  }
})

test('hardware-info UI: en-US 语言下空状态与失败摘要无中文且零 Emoji', async () => {
  const host = createHost({ locale: 'en-US' })
  setRuntimeLocale('en-US')
  makeWorkingHost(host)

  const view = await mount(
    () =>
      HardwareInfoCommand({
        fetchSnapshot: async () => {
          throw new Error('host unreachable')
        }
      }),
    host
  )
  await tick(30)

  try {
    const serialized = view.text()
    assert.equal(/[\u4e00-\u9fff]/.test(serialized), false, `en-US 不应出现中文: ${serialized}`)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(serialized), false)
    assert.equal(view.tree().props.isShowingDetail, false)
    assert.equal(view.emptyView().props.title, 'Failed to Read Hardware Info')
    assert.match(view.tree().props.filterBar.summaryText, /Rescan/)
    assert.ok(view.actions().some((a) => a.props.title === 'Rescan'))
  } finally {
    view.unmount()
    setRuntimeLocale('zh-CN')
  }
})
