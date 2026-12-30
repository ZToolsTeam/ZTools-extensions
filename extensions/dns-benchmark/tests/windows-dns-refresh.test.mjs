import test from 'node:test'
import assert from 'node:assert/strict'
import DnsCommand from '../dist/index.js'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'

const host = createHost(), views = []
async function settled() { for (let i = 0; i < 6; i++) await tick() }
const calls = action => host.ipcCalls.filter(([m, p]) => m === 'dns_benchmark' && p.action === action)
const isActive = item => item.props.accessories.some(a => a.tag === '当前生效')

/** Windows 专用 dns_benchmark 接口替身：adapterDns 为网卡当前真实 DNS，apply / reset 的结果可按用例替换 */
let adapterDns, applyDns, resetDhcp, adapterFault
test.beforeEach(() => {
  host.reset()
  adapterDns = ['223.5.5.5', '223.6.6.6']; adapterFault = null
  applyDns = async (params) => {
    adapterDns = [...params.servers]
    return { success: true, service: { name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: [...adapterDns], backup: null } }
  }
  resetDhcp = async () => {
    adapterDns = []
    return { success: true, service: { name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: [], backup: null } }
  }
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.dns_benchmark = async (params) => {
    if (params.action === 'list') {
      if (adapterFault) throw new Error(adapterFault)
      return { success: true, services: [{ name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: [...adapterDns], backup: null }] }
    }
    if (params.action === 'benchmark') {
      return {
        success: true,
        domain: 'example.com',
        results: params.servers.map((server, i) => ({ server, milliseconds: 10 + i, answers: ['192.0.2.9'], error: null }))
      }
    }
    if (params.action === 'apply') return applyDns(params)
    if (params.action === 'reset') return resetDhcp(params)
    if (params.action === 'flush') return { success: true }
    if (params.action === 'cancel') return { success: true, cancelled: true }
    throw new Error(`未预期的调用 ${params.action}`)
  }
})
test.afterEach(() => views.splice(0).forEach(v => v.unmount()))
async function open() { const v = await mount(() => DnsCommand({})); views.push(v); await settled(); return v }

test('备用 DNS 设置失败（主 DNS 已改）：提示失败后重新读取网卡，按真实 DNS 标记“当前生效”，不重新测速且不走 dllplugin_call', async () => {
  const v = await open()
  assert.equal(calls('list').length, 1); assert.equal(calls('benchmark').length, 1)
  assert.ok(!host.ipcCalls.some(([m]) => m === 'dllplugin_call'), 'Windows 端绝不可调用 dllplugin_call')
  assert.ok(isActive(v.item('alidns')))
  // 宿主：主 DNS 已写入，备用 DNS 失败
  applyDns = async () => { adapterDns = ['114.114.114.114']; throw new Error('SECONDARY_DNS_FAILED: 主 DNS 已修改，备用 DNS 设置失败') }
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title)
  await settled()
  assert.equal(calls('apply').length, 1)
  assert.equal(calls('list').length, 2, '失败后必须重新读取网卡')
  assert.equal(calls('benchmark').length, 1, '只重新读取 DNS，不重新测速')
  const failure = host.toasts.find(t => /SECONDARY_DNS_FAILED/.test(t.title))
  assert.ok(failure); assert.equal(failure.style, 'FAILURE'); assert.match(failure.message, /重新读取/)
  assert.ok(!host.toasts.some(t => String(t.style).toUpperCase() === 'SUCCESS'))
  assert.ok(!isActive(v.item('alidns')), '旧 DNS 不能继续显示为当前生效')
  assert.ok(isActive(v.item('114dns')))
  assert.match(v.tree().props.filterBar?.summaryText ?? v.text(), /114\.114\.114\.114/)
  // 延迟数据保留（没有被当成无结果或 0 ms）
  assert.match(v.text(), /\d+ ms/)
})

test('其他失败同样重新读取；重新读取也失败时不再标记任何“当前生效”，并如实提示状态未知', async () => {
  const v = await open()
  applyDns = async () => { adapterFault = 'DNS_ADAPTER_QUERY_FAILED: 无法枚举系统活动网卡'; throw new Error('APPLY_DNS_FAILED: 拒绝访问') }
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title)
  await settled()
  assert.equal(calls('list').length, 2)
  assert.ok(v.items().every(item => !isActive(item)))
  const last = host.lastToast()
  assert.equal(last.style, 'FAILURE')
  assert.match(last.title, /APPLY_DNS_FAILED: 拒绝访问，且重新读取网卡 DNS 失败/)
  assert.match(last.message, /状态未知.*无法枚举系统活动网卡/)
  assert.match(v.text(), /DNS 状态未知/)
  // 之后重新读取成功会清除“状态未知”
  adapterFault = null; adapterDns = ['223.5.5.5']
  applyDns = async () => { throw new Error('SECONDARY_DNS_FAILED: 备用失败') }
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title)
  await settled()
  assert.doesNotMatch(v.text(), /DNS 状态未知/)
  assert.ok(isActive(v.item('alidns')))
})

test('恢复 DHCP 失败后同样重新读取网卡 DNS', async () => {
  const v = await open()
  const resetTitle = '恢复自动获取'
  const before = calls('list').length
  resetDhcp = async () => { adapterDns = []; throw new Error('RESET_DHCP_FAILED: 部分完成') }
  await v.run(v.item('alidns'), resetTitle)
  await settled()
  assert.equal(calls('list').length, before + 1)
  assert.ok(v.items().every(item => !isActive(item)))
  assert.ok(host.toasts.some(t => /RESET_DHCP_FAILED/.test(t.title) && t.style === 'FAILURE'))
})

test('回归：Windows 端 dns-reset-dhcp 入口弹窗确认防误触，取消不执行、确认后恢复 DHCP', async () => {
  host.setConfirm(false)
  const vCancel = await mount(() => DnsCommand({ featureCode: 'dns-reset-dhcp' }))
  views.push(vCancel)
  await settled()
  assert.equal(host.confirms.length, 1)
  assert.match(host.confirms[0].title, /以太网/)
  assert.equal(calls('reset').length, 0, '取消确认后绝不能调用 reset')

  host.reset()
  adapterDns = ['223.5.5.5', '223.6.6.6']
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.dns_benchmark = async (params) => {
    if (params.action === 'list') {
      return { success: true, services: [{ name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: [...adapterDns], backup: null }] }
    }
    if (params.action === 'benchmark') {
      return { success: true, domain: 'example.com', results: params.servers.map((server, i) => ({ server, milliseconds: 10 + i, answers: ['192.0.2.9'], error: null })) }
    }
    if (params.action === 'reset') {
      adapterDns = []
      return { success: true, service: { name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: [], backup: null } }
    }
    if (params.action === 'flush') return { success: true }
    throw new Error(`未预期的调用 ${params.action}`)
  }
  host.setConfirm(true)
  const vConfirm = await mount(() => DnsCommand({ featureCode: 'dns-reset-dhcp' }))
  views.push(vConfirm)
  await settled()
  assert.equal(host.confirms.length, 1)
  assert.equal(calls('reset').length, 1, '确认后应调用 reset')
  assert.ok(!host.ipcCalls.some(([m]) => m === 'dllplugin_call'))
  assert.ok(host.toasts.some(t => t.style === 'SUCCESS' && /DHCP/.test(t.title)))
})

test('回归：Windows 端刷新缓存快捷键使用规范的 ctrl 修饰键而非 cmd，且底栏动作标题精简', async () => {
  const v = await open()
  const actionList = v.actions(v.item('alidns'))
  assert.deepEqual(
    actionList.map(a => a.props.title),
    ['应用此 DNS', '恢复自动获取', '刷新 DNS 缓存', '复制 DNS 地址']
  )
  const flushAction = actionList.find(a => a.props.title === '刷新 DNS 缓存')
  assert.ok(flushAction, '应存在刷新缓存动作')
  assert.deepEqual(flushAction.props.shortcut, { modifiers: ['ctrl'], key: 'r' })
})

test('回归 [P1-#1]：加载期顶栏显示检测中文案且不渲染空白下拉框，卸载时取消测速且绝不串台弹 Toast', async () => {
  let resolveAdapters
  let rejectBenchmark
  host.ipc.dns_benchmark = async (params) => {
    if (params.action === 'list') {
      return await new Promise(resolve => { resolveAdapters = resolve })
    }
    if (params.action === 'benchmark') {
      return await new Promise((_resolve, reject) => { rejectBenchmark = reject })
    }
    if (params.action === 'cancel') return { success: true, cancelled: true }
    return { success: true }
  }

  const v = await mount(() => DnsCommand({}))
  views.push(v)
  await tick(3)

  // 网卡尚未返回时：顶栏应显示检测文案，绝不闪现「未找到可修改的网卡」，且不渲染空白下拉框
  assert.match(v.tree().props.filterBar?.summaryText ?? '', /正在检测活动网卡并并发测速/)
  assert.doesNotMatch(v.tree().props.filterBar?.summaryText ?? '', /未找到可修改的网卡/)
  assert.equal(v.tree().props.searchBarAccessory, undefined, '加载期无网卡时不渲染空白下拉框')

  // 放行网卡枚举，进入测速阶段
  resolveAdapters({
    success: true,
    services: [{ name: '以太网', device: 'Intel', addresses: ['192.0.2.10'], servers: ['223.5.5.5'], backup: null }]
  })
  await tick(4)
  assert.equal(calls('benchmark').length, 1)
  const benchmarkOpId = calls('benchmark')[0][1].operationId

  // 测速尚未返回前卸载组件：必须发送 cancel 且迟到失败绝不弹 Toast
  const toastsBeforeUnmount = host.toasts.length
  v.unmount()
  views.length = 0
  await tick(2)
  assert.equal(calls('cancel').length, 1, '卸载时应取消进行中的测速')
  assert.equal(calls('cancel')[0][1].operationId, benchmarkOpId)

  rejectBenchmark(new Error('DNS benchmark cancelled by unmount'))
  await settled()
  assert.equal(host.toasts.length, toastsBeforeUnmount, '卸载后迟到的测速报错绝不能弹出串台 Toast')
})

test('Windows：Enter 应用 DNS 与恢复 DHCP（列表动作、底栏按钮）都必须先确认，取消不调用宿主写接口', async () => {
  const v = await open()
  host.setConfirm(false)
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title); await settled()
  assert.equal(calls('apply').length, 0, '取消后不得写入网卡 DNS')
  const applyConfirm = host.confirms.at(-1)
  assert.match(applyConfirm.title, /以太网/); assert.match(applyConfirm.message, /114\.114\.114\.114/)
  assert.match(applyConfirm.message, /223\.5\.5\.5/, '确认内容应列出当前 DNS'); assert.equal(applyConfirm.primaryAction.style, 'destructive')
  await v.run(v.item('alidns'), '恢复自动获取'); await settled()
  await v.tree().props.filterBar.actions.find(a => a.id === 'reset-dhcp').onAction(); await settled()
  assert.equal(calls('reset').length, 0, '取消后不得恢复 DHCP')
  assert.equal(host.confirms.length, 3)
  assert.ok(!host.toasts.some(t => String(t.style).toUpperCase() === 'SUCCESS'))
  host.setConfirm(true)
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title); await settled()
  assert.equal(calls('apply').length, 1); assert.deepEqual(calls('apply')[0][1].servers.slice(0, 1), ['114.114.114.114'])
})

test('Windows：超时节点直接拒绝应用，不弹确认也不写入', async () => {
  host.ipc.dns_benchmark = (orig => async params => params.action === 'benchmark'
    ? { success: true, domain: 'example.com', results: params.servers.map(server => ({ server, milliseconds: null, answers: [], error: 'ETIMEOUT' })) }
    : orig(params))(host.ipc.dns_benchmark)
  const v = await open()
  await v.run(v.item('114dns'), v.actions(v.item('114dns'))[0].props.title); await settled()
  assert.equal(host.confirms.length, 0); assert.equal(calls('apply').length, 0)
})
