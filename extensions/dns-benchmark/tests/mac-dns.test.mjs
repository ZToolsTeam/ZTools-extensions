import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import DnsCommand, { MacDnsCommand, commands } from '../dist/index.js'
import { probeServers, listServices, changeDns } from '../dist/mac-dns-service.js'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
const host = createHost(), views = []
const service = { name: 'Wi-Fi', device: 'en0', addresses: ['192.0.2.100'], servers: ['192.0.2.1'], backup: null }
const backup = { id: 'f020e704-d836-4e4d-9ef3-245346f7ef67', servers: ['192.0.2.1'], createdAt: '2026-01-01T00:00:00Z' }
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { resolve, reject, promise } }
const probes = servers => ({ success: true, domain: 'example.com', results: servers.map((server, i) => ({ server, milliseconds: i, answers: ['192.0.2.9'], error: null })) })
async function settled() { for (let i = 0; i < 5; i++) await tick() }
async function open(component = MacDnsCommand, props) { const view = await mount(() => component(props)); views.push(view); await settled(); return view }
test.beforeEach(() => {
  host.reset()
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'macos' })
  host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [structuredClone(service)] } : p.action === 'benchmark' ? probes(p.servers) :
    p.action === 'cancel' ? { success: true, cancelRequested: true } : p.action === 'flush' ? { success: true } :
      { success: true, service: { ...service, servers: p.action === 'reset' ? [] : p.action === 'restore' ? backup.servers : p.servers, backup } }
})
test.afterEach(() => views.splice(0).forEach(v => v.unmount()))
test('Mac 入口使用真实 DNS 接口，三条命令映射齐全，零延迟值有效', async () => {
  const v = await open(DnsCommand)
  assert.ok(v.items().length > 20); assert.match(v.text(), /0 ms/)
  assert.ok(host.ipcCalls.some(([m]) => m === 'system_get_platform')); assert.ok(host.ipcCalls.some(([m]) => m === 'dns_benchmark'))
  assert.ok(host.ipcCalls.every(([m]) => m !== 'dllplugin_call'))
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.deepEqual(Object.keys(commands).sort(), manifest.features.map(f => f.code).sort())
})
test('Enter 主动作应用所选单个地址，携带原 DNS 校验，成功后显示真实读回与备份', async () => {
  const v = await open(), row = v.items().find(v => v.props.id === '223.5.5.5')
  await row.props.actions.children[0].props.onAction(); await settled()
  const call = host.ipcCalls.find(([m, p]) => m === 'dns_benchmark' && p.action === 'apply')[1]
  assert.deepEqual(call.servers, ['223.5.5.5']); assert.deepEqual(call.expectedServers, service.servers); assert.equal(call.service, 'Wi-Fi')
  assert.match(v.text(), /当前使用/); assert.match(v.item('restore').props.subtitle, /192\.0\.2\.1/)
  assert.match(host.lastToast().title, /系统已确认/)
})
test('未测试或解析失败的地址禁止应用，失败不会标为 1500ms 或虚构备用值', async () => {
  host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [service] } : { success: true, domain: 'example.com', results: p.servers.map(server => ({ server, milliseconds: null, answers: [], error: 'ETIMEOUT' })) }
  const v = await open(); assert.match(v.text(), /解析失败/); assert.doesNotMatch(v.text(), /1500 ms/)
  await v.item('223.5.5.5').props.actions.children[0].props.onAction(); await settled()
  assert.match(v.text(), /选择成功返回解析结果/); assert.ok(!host.ipcCalls.some(([, p]) => p.action === 'apply'))
})
test('授权取消与配置冲突保留旧状态，不弹成功提示', async () => {
  const v = await open(); host.ipc.dns_benchmark = async () => { throw new Error('DNS 配置已被其他程序修改') }
  await v.item('automatic').props.actions.children[0].props.onAction(); await settled()
  assert.match(v.text(), /其他程序修改/); assert.doesNotMatch(v.text(), /当前 DNS：自动获取/); assert.doesNotMatch(host.lastToast().title, /已确认/)
})
test('取消测速和退出会通知宿主，迟到结果不能覆盖界面', async () => {
  const pending = deferred()
  host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [service] } : p.action === 'benchmark' ? pending.promise : { success: true, cancelled: true }
  const v = await open(); const request = host.ipcCalls.find(([, p]) => p.action === 'benchmark')[1]
  await v.tree().props.filterBar.actions[0].onAction(); pending.resolve(probes(request.servers)); await settled()
  assert.doesNotMatch(v.text(), /0 ms/); assert.equal(v.tree().props.isLoading, false)
  assert.ok(host.ipcCalls.some(([, p]) => p.action === 'cancel' && p.operationId === request.operationId))
  const again = deferred(); host.ipc.dns_benchmark = async p => p.action === 'list' ? again.promise : { success: true }
  const refresh = v.tree().props.filterBar.actions[0].onAction(); await tick(); v.unmount(); again.resolve({ success: true, services: [service] }); await refresh
  assert.equal(host.toasts.length, 0)
})
test('取消请求后事务若已提交，显示实际成功而非“已撤销”', async () => {
  const v = await open(), pending = deferred()
  host.ipc.dns_benchmark = async p => p.action === 'reset' ? pending.promise : { success: true, cancelRequested: true }
  const applying = v.item('automatic').props.actions.children[0].props.onAction(); await tick()
  await v.tree().props.filterBar.actions[0].onAction(); pending.resolve({ success: true, service: { ...service, servers: [], backup } }); await applying; await settled()
  assert.match(host.lastToast().title, /系统已确认/); assert.match(v.text(), /当前 DNS：自动获取/)
})
test('刷新缓存、恢复自动和备份入口指向实际操作，缓存授权失败不会报成功', async () => {
  const v = await open(MacDnsCommand, { featureCode: 'dns-flush-cache' }); assert.equal(v.tree().props.selectedItemId, 'flush')
  await v.item('flush').props.actions.children[0].props.onAction(); await settled(); assert.match(host.lastToast().title, /缓存已刷新/)
  host.ipc.dns_benchmark = async () => { throw new Error('用户取消授权') }
  await v.item('flush').props.actions.children[0].props.onAction(); await settled(); assert.match(v.text(), /用户取消授权/)
  const missing = await open(MacDnsCommand, { featureCode: 'dns-reset-dhcp' }); assert.equal(missing.tree().props.selectedItemId, 'automatic')
})
test('解析失败的地址在提示里给出系统返回的原因；处理中再次操作会明确提示而不是没有反应', async () => {
  host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [service] } : { success: true, domain: 'example.com', results: p.servers.map(server => ({ server, milliseconds: null, answers: [], error: 'queryA ETIMEOUT example.com' })) }
  const v = await open()
  const failed = v.item('223.5.5.5').props.accessories[0]
  assert.equal(failed.text, '解析失败')
  assert.match(failed.tooltip, /DNS 解析超时/)
  assert.match(failed.tooltip, /ETIMEOUT/)
  assert.notEqual(failed.tooltip, '未返回原因')
  const pending = deferred()
  host.ipc.dns_benchmark = async p => p.action === 'reset' ? pending.promise : { success: true }
  const resetting = v.item('automatic').props.actions.children[0].props.onAction(); await tick()
  await v.item('flush').props.actions.children[0].props.onAction(); await settled()
  assert.match(host.lastToast().title, /尚未完成/)
  assert.ok(!host.ipcCalls.some(([, p]) => p.action === 'flush'))
  pending.resolve({ success: true, service: { ...service, servers: [], backup } }); await resetting
})
test('解析失败提示区分空原因、已知错误码、未知英文与中英文双语模式', async () => {
  host.ipc.dns_benchmark = async p => p.action === 'list'
    ? { success: true, services: [service] }
    : {
        success: true,
        domain: 'example.com',
        results: p.servers.map(server => {
          if (server === '223.5.5.5') return { server, milliseconds: null, answers: [], error: '' }
          if (server === '119.29.29.29') return { server, milliseconds: null, answers: [], error: 'custom socket failure' }
          if (server === '114.114.114.114') return { server, milliseconds: null, answers: [], error: '上游服务器无响应' }
          return { server, milliseconds: null, answers: [], error: 'queryA ETIMEOUT example.com' }
        })
      }
  const vZh = await open()
  assert.equal(vZh.item('223.5.5.5').props.accessories[0].tooltip, '未返回原因')
  assert.equal(vZh.item('119.29.29.29').props.accessories[0].tooltip, 'DNS 解析失败')
  assert.equal(vZh.item('114.114.114.114').props.accessories[0].tooltip, '上游服务器无响应')
  assert.match(vZh.item('1.1.1.1').props.accessories[0].tooltip, /DNS 解析超时.*ETIMEOUT/)

  try {
    setRuntimeLocale('en-US')
    const vEn = await open()
    assert.equal(vEn.item('223.5.5.5').props.accessories[0].tooltip, 'No reason given')
    assert.equal(vEn.item('119.29.29.29').props.accessories[0].tooltip, 'custom socket failure')
    assert.equal(vEn.item('114.114.114.114').props.accessories[0].tooltip, 'DNS resolution failed')
    const enTimeoutTip = vEn.item('1.1.1.1').props.accessories[0].tooltip
    assert.match(enTimeoutTip, /ETIMEOUT/)
    assert.equal(/[\u4e00-\u9fa5]/.test(enTimeoutTip), false)
  } finally {
    setRuntimeLocale('zh-CN')
  }
})
// 下列确认用例必须排在「旧客户端」用例之前：该用例会清空模拟桥接方法
test('Mac：应用 / 恢复自动 / 恢复备份都必须先确认，确认前与取消后不调用宿主写接口', async () => {
  host.ipc.dns_benchmark = (orig => async p => p.action === 'list' ? { success: true, services: [{ ...service, backup }] } : orig(p))(host.ipc.dns_benchmark)
  const v = await open()
  const writes = () => host.ipcCalls.filter(([m, p]) => m === 'dns_benchmark' && ['apply', 'reset', 'restore'].includes(p.action))
  host.setConfirm(false)
  await v.item('223.5.5.5').props.actions.children[0].props.onAction(); await settled()
  const apply = host.confirms.at(-1)
  assert.match(apply.title, /Wi-Fi/); assert.match(apply.message, /223\.5\.5\.5/); assert.match(apply.message, /192\.0\.2\.1/)
  assert.equal(apply.primaryAction.style, 'destructive')
  await v.item('automatic').props.actions.children[0].props.onAction(); await settled()
  await v.item('restore').props.actions.children[0].props.onAction(); await settled()
  assert.match(host.confirms.at(-1).message, /192\.0\.2\.1/)
  assert.equal(host.confirms.length, 3); assert.equal(writes().length, 0, '取消后不得修改系统 DNS')
  assert.ok(!host.toasts.some(t => String(t.style).toUpperCase() === 'SUCCESS'))
  host.setConfirm(true)
  await v.item('223.5.5.5').props.actions.children[0].props.onAction(); await settled()
  assert.equal(writes().length, 1); assert.deepEqual(writes()[0][1].servers, ['223.5.5.5'])
})
test('Mac：未测速成功的地址直接报错，不弹确认也不写入；英文确认文案同步', async () => {
  host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [service] } : { success: true, domain: 'example.com', results: p.servers.map(server => ({ server, milliseconds: null, answers: [], error: 'ETIMEOUT' })) }
  const v = await open()
  await v.item('223.5.5.5').props.actions.children[0].props.onAction(); await settled()
  assert.equal(host.confirms.length, 0); assert.ok(!host.ipcCalls.some(([, p]) => p.action === 'apply'))
  host.setLocale('en-US'); host.ipc.dns_benchmark = async p => p.action === 'list' ? { success: true, services: [service] } : probes(p.servers)
  const en = await open(); host.setConfirm(false)
  await en.item('223.5.5.5').props.actions.children[0].props.onAction(); await settled()
  assert.match(host.confirms.at(-1).title, /^Change DNS of "Wi-Fi"/); assert.equal(host.confirms.at(-1).dismissAction.title, 'Cancel')
  assert.ok(!host.ipcCalls.some(([, p]) => p.action === 'apply'))
  host.setLocale('zh-CN')
})
test('空网络、旧客户端、无效协议均明确报错，不生成 WLAN 或默认地址', async () => {
  host.ipc.dns_benchmark = async () => ({ success: true, services: [] })
  const v = await open(); assert.match(v.text(), /未找到已连接/); assert.doesNotMatch(v.text(), /WLAN|192\.168\.1\.100/)
  host.ipc.dns_benchmark = async () => ({ success: true, services: [{}] }); await assert.rejects(listServices('x'))
  host.ipc.dns_benchmark = async () => ({ success: true, domain: 'example.com', results: [{ server: '1.1.1.1', milliseconds: 0, answers: [], error: null }] }); await assert.rejects(probeServers('x', ['1.1.1.1']))
  host.ipc.dns_benchmark = async () => ({ success: true, service: { ...service, name: 'Other' } }); await assert.rejects(changeDns('x', service, 'reset'))
  globalThis.__ztoolsElectron.transport.methods = {}; const old = await open(); assert.match(old.text(), /升级客户端/)
})
