// 进程监控联网连接视图与 flow-guard 收敛集成测试
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ProcessMonitorCommand, {
  networkConnections,
  classifyRemoteIpScope,
  resolveNetworkProcessName,
  buildProcessNetworkGroups,
  fetchProcessPortSnapshot,
  formatEndpointTuple,
  formatGroupAuditList
} from '../dist/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const host = createHost()

const PROCS = [
  {
    pid: 4,
    name: 'System',
    parentPid: 0,
    path: '',
    cpuPercent: 0.1,
    workingSetBytes: 8 * 1024 * 1024,
    isSystem: true
  },
  {
    pid: 2048,
    name: 'chrome.exe',
    parentPid: 1000,
    path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    cpuPercent: 8.5,
    workingSetBytes: 400 * 1024 * 1024,
    isSystem: false
  },
  {
    pid: 3096,
    name: 'node.exe',
    parentPid: 1200,
    path: 'C:\\Program Files\\nodejs\\node.exe',
    cpuPercent: 1.2,
    workingSetBytes: 120 * 1024 * 1024,
    isSystem: false
  }
]

const NET_PORTS = [
  { pid: 0, localPort: 54001, protocol: 'TCP', localAddress: '192.168.1.10', remoteAddress: '93.184.216.34', remotePort: 443, processName: '', state: 'TIME_WAIT' },
  { pid: 4, localPort: 445, protocol: 'TCP', localAddress: '0.0.0.0', remoteAddress: '0.0.0.0', remotePort: 0, processName: 'System', state: 'LISTENING' },
  { pid: 2048, localPort: 51200, protocol: 'TCP', localAddress: '192.168.1.10', remoteAddress: '142.250.190.78', remotePort: 443, processName: 'chrome.exe', state: 'ESTABLISHED' },
  { pid: 2048, localPort: 51201, protocol: 'TCP', localAddress: '192.168.1.10', remoteAddress: '192.168.1.1', remotePort: 80, processName: 'chrome.exe', state: 'ESTABLISHED' },
  { pid: 2048, localPort: 5353, protocol: 'UDP', localAddress: '0.0.0.0', remoteAddress: '*', remotePort: 0, processName: 'chrome.exe', state: 'BOUND' },
  { pid: 3096, localPort: 3000, protocol: 'TCP', localAddress: '127.0.0.1', remoteAddress: '0.0.0.0', remotePort: 0, processName: 'node.exe', state: 'LISTENING' },
  { pid: 3096, localPort: 52010, protocol: 'TCP', localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', remotePort: 5432, processName: 'node.exe', state: 'ESTABLISHED' }
]

test.beforeEach(() => {
  host.reset()
  host.ipc.process_list = async () => PROCS
  host.ipc.process_list_ports = async () => ({ success: true, data: NET_PORTS })
  host.ipc.system_get_memory_usage = async () => ({ total: 32e9, used: 16e9, available: 16e9, percent: 50 })
  host.ipc.system_get_hardware_summary = async () => ({ logicalCpuCount: 8, totalMemory: 32e9 })
  host.ipc.system_get_cpu_usage = async () => ({ total: 15 })
})

test('纯逻辑：网络域分类、PID 0/4 规范化、remoteAddress/remotePort 保留与进程聚合排序', async () => {
  assert.equal(classifyRemoteIpScope('142.250.190.78', 'ESTABLISHED', 'TCP'), 'public')
  assert.equal(classifyRemoteIpScope('192.168.1.1', 'ESTABLISHED', 'TCP'), 'lan')
  assert.equal(classifyRemoteIpScope('10.0.0.5', 'ESTABLISHED', 'TCP'), 'lan')
  assert.equal(classifyRemoteIpScope('172.20.1.2', 'ESTABLISHED', 'TCP'), 'lan')
  assert.equal(classifyRemoteIpScope('127.0.0.1', 'ESTABLISHED', 'TCP'), 'loopback')
  assert.equal(classifyRemoteIpScope('::1', 'ESTABLISHED', 'TCP'), 'loopback')
  assert.equal(classifyRemoteIpScope('0.0.0.0', 'LISTENING', 'TCP'), 'listening')
  assert.equal(classifyRemoteIpScope('*', 'BOUND', 'UDP'), 'listening')

  assert.equal(resolveNetworkProcessName(0, ''), 'System Idle Process')
  assert.equal(resolveNetworkProcessName(0, '[System Process]'), 'System Idle Process')
  assert.equal(resolveNetworkProcessName(4, ''), 'System')

  // fetchProcessPortSnapshot 保留 remoteAddress、remotePort 与 PID 0
  const snap = await fetchProcessPortSnapshot()
  assert.equal(snap.rows.length, NET_PORTS.length)
  const chromePublic = snap.rows.find((r) => r.pid === 2048 && r.remotePort === 443)
  assert.equal(chromePublic.remoteAddress, '142.250.190.78')
  assert.equal(chromePublic.remotePort, 443)
  assert.ok(snap.rows.some((r) => r.pid === 0), '应保留 PID 0 内核 TIME_WAIT 连接')

  // buildProcessNetworkGroups 聚合统计与排序（chrome 公网外联第一，PID 0 沉底）
  const grouped = buildProcessNetworkGroups(snap.rows, PROCS)
  assert.equal(grouped.activeProcessCount, 3)
  assert.equal(grouped.totalEndpoints, 7)
  assert.equal(grouped.totalPublic, 2)
  assert.equal(grouped.totalLan, 1)
  assert.equal(grouped.totalLoopback, 1)
  assert.equal(grouped.totalListening, 2)
  assert.equal(grouped.totalUdp, 1)
  assert.equal(grouped.groups[0].pid, 2048, '活跃公网外联进程应排第一')
  assert.equal(grouped.groups[grouped.groups.length - 1].pid, 0, 'PID 0 应始终沉底')
  assert.equal(grouped.groups[grouped.groups.length - 1].processName, 'System Idle Process')
  assert.equal(grouped.groups[grouped.groups.length - 1].isProtected, true)

  const sysGroup = grouped.groups.find((g) => g.pid === 4)
  assert.equal(sysGroup.processName, 'System')
  assert.equal(sysGroup.isProtected, true)

  assert.match(formatEndpointTuple(grouped.groups[0].endpoints[0]), /chrome\.exe \(PID:2048\) TCP 192\.168\.1\.10:51200 -> 142\.250\.190\.78:443 \[ESTABLISHED\]/)
  assert.match(formatGroupAuditList(grouped.groups[0]), /142\.250\.190\.78:443 \(ESTABLISHED\)/)
})

test('UI 集成：networkConnections 子命令、focusPid 进程聚焦、复制审计清单与复制单条四元组', async () => {
  const view = await mount(networkConnections, host)
  await tick(25)

  assert.match(view.tree().props.filterBar.summaryText, /公网 2 条/)
  const chromeGroupItem = view.item('net-proc-2048')
  assert.match(chromeGroupItem.props.title, /chrome\.exe \(PID: 2048\)/)

  // 复制该进程连接审计清单
  await view.run(chromeGroupItem, '复制该进程连接审计清单')
  await tick(10)
  assert.match(host.clipboard.text, /142\.250\.190\.78:443/)
  assert.match(host.clipboard.text, /192\.168\.1\.1:80/)

  // 聚焦单个进程连接（focusPid）
  await view.run(chromeGroupItem, '仅看该进程全部连接 (3)')
  await tick(15)
  assert.ok(view.tree().props.filterBar.actions.length <= 2, 'focusPid 时 filterBar.actions 应收敛至 <= 2 个按钮')
  assert.ok(view.tree().props.filterBar.actions.some((a) => a.id === 'clear-focus-pid'))
  assert.ok(view.tree().props.filterBar.actions.some((a) => a.id === 'refresh-list'))
  assert.ok(view.items().every((it) => it.props.id.startsWith('net-ep-')))
  assert.equal(view.items().length, 3)

  // 复制单条连接四元组与 ActionPanel 暂停刷新入口
  const firstEp = view.items()[0]
  assert.ok(view.actions(firstEp).some((a) => a.props.title === '暂停刷新'))
  await view.run(firstEp, '复制单条连接四元组')
  await tick(10)
  assert.match(host.clipboard.text, /chrome\.exe \(PID:2048\) TCP/)

  // 退出聚焦过滤恢复进程聚合列表
  const clearBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'clear-focus-pid')
  clearBtn.onAction()
  await tick(15)
  assert.ok(view.items().some((it) => it.props.id === 'net-proc-2048'))

  view.unmount()
})

test('联网视图异常与空状态：关闭右栏、#net-load-error 支持重试恢复', async () => {
  host.ipc.process_list_ports = async () => { throw new Error('端口快照读取失败') }
  const errView = await mount(networkConnections, host)
  await tick(25)
  assert.equal(errView.tree().props.isShowingDetail, false)
  const netErr = errView.item('net-load-error')
  assert.ok(errView.actions(netErr).some((a) => a.props.title === '刷新列表'))

  host.ipc.process_list_ports = async () => ({ success: true, data: NET_PORTS })
  await errView.run(netErr, '刷新列表')
  await tick(25)
  assert.equal(errView.tree().props.isShowingDetail, true)
  assert.ok(errView.items().some((it) => it.props.id === 'net-proc-2048'))

  await errView.search('NO_NET_MATCH_XYZ')
  await tick(15)
  assert.equal(errView.tree().props.isShowingDetail, false)
  assert.ok(errView.emptyView())
  errView.unmount()
})

test('清单收敛校验：flow-guard 已标记 revoked，process-monitor 新增 network-connections 且无虚假网速词', () => {
  const pmManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../plugin.json'), 'utf8'))
  const fgManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../flow-guard/plugin.json'), 'utf8'))

  assert.equal(fgManifest.revoked, true)
  assert.match(fgManifest.revokedReason, /进程与端口监控/)
  assert.match(fgManifest.i18n['en-US'].revokedReason, /Process & Port Monitor/)

  const netFeature = pmManifest.features.find((f) => f.code === 'network-connections')
  assert.ok(netFeature, 'process-monitor 应包含 network-connections feature')
  for (const cmd of ['进程联网', '网络连接', '联网监控', '外联审计', 'TCP连接', 'UDP连接', 'network connections', 'flow-guard']) {
    assert.ok(netFeature.cmds.includes(cmd), `network-connections 缺少触发词 ${cmd}`)
  }
  for (const bogus of ['看网速', '占带宽', '网速监控', '带宽监控']) {
    assert.equal(pmManifest.keywords.includes(bogus), false, `不应包含虚假网速关键词 ${bogus}`)
    assert.equal(netFeature.cmds.includes(bogus), false, `feature 不应包含虚假网速关键词 ${bogus}`)
  }
  assert.equal(typeof ProcessMonitorCommand, 'function')
  assert.equal(typeof networkConnections, 'function')
})
