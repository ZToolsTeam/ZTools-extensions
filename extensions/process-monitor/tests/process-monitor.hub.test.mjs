// 进程与端口监控中枢集成测试：覆盖 :port 直搜、命令行检索、右栏 Detail、系统关键进程保护、排序/暂停刷新与 kill-process 收敛
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ProcessMonitorCommand, {
  isPortQuery,
  matchPortRows,
  filterProcessesByPort,
  extractCommandSummary,
  getProcessListeningPorts,
  getLocalBrowsablePort
} from '../dist/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const host = createHost()

const PROCS = [
  {
    pid: 4,
    name: 'System',
    parentPid: 0,
    path: '',
    cpuPercent: 0.2,
    workingSetBytes: 8 * 1024 * 1024,
    isSystem: true
  },
  {
    pid: 18420,
    name: 'node.exe',
    parentPid: 9104,
    path: 'C:\\Program Files\\nodejs\\node.exe',
    commandLine: '"C:\\Program Files\\nodejs\\node.exe" scripts/dev-server.mjs --port 3000',
    cpuPercent: 12.5,
    workingSetBytes: 180 * 1024 * 1024,
    isSystem: false
  },
  {
    pid: 18421,
    name: 'node.exe',
    parentPid: 9104,
    path: 'C:\\Program Files\\nodejs\\node.exe',
    commandLine: '"C:\\Program Files\\nodejs\\node.exe" packages/worker/index.js',
    cpuPercent: 2.1,
    workingSetBytes: 320 * 1024 * 1024,
    isSystem: false
  },
  {
    pid: 9104,
    name: 'pwsh.exe',
    parentPid: 1200,
    path: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    commandLine: 'pwsh.exe -NoLogo',
    cpuPercent: 0.4,
    workingSetBytes: 64 * 1024 * 1024,
    isSystem: false
  }
]

const PORTS = [
  { pid: 18420, localPort: 3000, protocol: 'TCP', localAddress: '127.0.0.1', processName: 'node.exe', state: 'LISTENING' },
  { pid: 18420, localPort: 5173, protocol: 'TCP', localAddress: '127.0.0.1', processName: 'node.exe', state: 'LISTENING' },
  { pid: 18421, localPort: 8080, protocol: 'TCP', localAddress: '0.0.0.0', processName: 'node.exe', state: 'LISTENING' },
  { pid: 18421, localPort: 54321, protocol: 'TCP', localAddress: '127.0.0.1', processName: 'node.exe', state: 'ESTABLISHED' }
]

test.beforeEach(() => {
  host.reset()
  host.ipc.process_list = async () => PROCS
  host.ipc.process_list_ports = async () => ({ success: true, data: PORTS })
  host.ipc.system_get_memory_usage = async () => ({ total: 32e9, used: 16e9, available: 16e9, percent: 50 })
  host.ipc.system_get_hardware_summary = async () => ({ logicalCpuCount: 8, totalMemory: 32e9 })
  host.ipc.system_get_cpu_usage = async () => ({ total: 18 })
  host.ipc.process_info = async ({ pid }) => {
    const p = PROCS.find((x) => x.pid === pid)
    if (!p) throw Object.assign(new Error('not found'), { code: 'PROCESS_NOT_FOUND' })
    return { pid, name: p.name, path: p.path, cpuUsage: p.cpuPercent, memoryUsage: p.workingSetBytes }
  }
})

test('纯逻辑：:3000 / ：8080 / port:3000 直搜语法、命令行摘要与端口提取', () => {
  assert.equal(isPortQuery(':3000'), true)
  assert.equal(isPortQuery('：8080'), true)
  assert.equal(isPortQuery('port:3000'), true)
  assert.equal(isPortQuery(':'), true)
  assert.equal(isPortQuery('node'), false)

  assert.deepEqual(matchPortRows(PORTS, ':3000').map((r) => r.pid), [18420])
  assert.deepEqual(matchPortRows(PORTS, '：8080').map((r) => r.pid), [18421])
  assert.deepEqual(matchPortRows(PORTS, ':30').map((r) => r.localPort), [3000])
  assert.deepEqual(filterProcessesByPort(PROCS, PORTS, ':3000').map((p) => p.pid), [18420])
  assert.deepEqual(filterProcessesByPort(PROCS, PORTS, 'worker').map((p) => p.pid), [18421])

  assert.equal(extractCommandSummary('"C:\\Program Files\\nodejs\\node.exe" scripts/dev-server.mjs', 'node.exe'), 'scripts/dev-server.mjs')
  assert.equal(extractCommandSummary('', 'node.exe'), '')
  assert.equal(getLocalBrowsablePort(PORTS, 18420), 3000)
  assert.equal(getProcessListeningPorts(PORTS, 18421).length, 1)
})

test('UI 集成：左右分栏 Detail 展示命令行/路径/端口/安全保护，:3000 直搜与系统核心进程禁误杀', async () => {
  const view = await mount(ProcessMonitorCommand, host)
  await tick(25)

  assert.equal(view.tree().props.isShowingDetail, true, '必须启用右栏 Detail 分栏')

  // 系统关键进程 System (PID 4) 不得提供任何结束/强杀动作，并在 Detail 标明保护
  const sysItem = view.item('4')
  const sysActionTitles = view.actions(sysItem).map((a) => a.props.title)
  assert.ok(!sysActionTitles.some((title) => /结束|关闭|终止/.test(title)), '系统关键进程不得暴露结束动作')
  assert.match(sysItem.props.detail.props.markdown, /系统核心进程保护/)

  // node.exe (18420) 详情包含完整命令行、可执行路径、监听端口，并提供浏览器直开动作
  const nodeItem = view.item('18420')
  assert.match(nodeItem.props.detail.props.markdown, /scripts\/dev-server\.mjs --port 3000/)
  assert.match(nodeItem.props.detail.props.markdown, /C:\\Program Files\\nodejs\\node\.exe/)
  assert.match(nodeItem.props.detail.props.markdown, /127\.0\.0\.1:3000/)
  const nodeActions = view.actions(nodeItem)
  assert.equal(nodeActions[0].props.title, '平缓关闭进程 (Graceful)', 'Enter 主动作应为安全结束进程')
  assert.ok(nodeActions.some((a) => a.props.url === 'http://localhost:3000'), '应提供本地监听端口浏览器直开动作')

  // 搜索框输入 :3000 直搜端口
  view.tree().props.onSearchTextChange(':3000')
  await tick(25)
  assert.deepEqual(view.items().map((i) => i.props.id), ['18420'])

  // 搜索框输入命令行关键词 worker 区分同名 node.exe
  view.tree().props.onSearchTextChange('worker')
  await tick(25)
  assert.deepEqual(view.items().map((i) => i.props.id), ['18421'])

  // 排序切换至 CPU 降序
  view.tree().props.onSearchTextChange('')
  view.tree().props.searchBarAccessory.props.onChange('cpu')
  await tick(20)
  assert.equal(view.items()[0].props.id, '18420', '按 CPU 排序首项应为 CPU 最高的 18420')

  // 暂停与恢复自动刷新按钮
  const pauseBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'toggle-auto-refresh')
  assert.equal(pauseBtn.title, '暂停刷新')
  pauseBtn.onAction()
  await tick(10)
  const resumeBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'toggle-auto-refresh')
  assert.equal(resumeBtn.title, '恢复刷新')

  view.unmount()
})

test('清单收敛校验：kill-process 已标记 revoked，process-monitor 吸收核心触发词', () => {
  const pmManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../plugin.json'), 'utf8'))
  const kpManifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../kill-process/plugin.json'), 'utf8'))

  assert.equal(kpManifest.revoked, true)
  assert.match(kpManifest.revokedReason, /进程(?:与端口)?监控/)
  assert.match(kpManifest.i18n['en-US'].revokedReason, /Process(?: & Port)? Monitor/)

  for (const kw of ['kill', '杀进程', '结束进程', '端口占用', 'port']) {
    assert.ok(pmManifest.keywords.includes(kw), `process-monitor 应包含关键词 ${kw}`)
  }
})

test('UI 状态收敛：无匹配或加载失败时关闭右栏并支持 #load-error 重试与 List.actions 重置筛选', async () => {
  const view = await mount(ProcessMonitorCommand, host)
  await tick(25)
  assert.equal(view.tree().props.isShowingDetail, true)

  // 无匹配搜索词：isShowingDetail 关闭，List.actions 首项可重置筛选
  await view.search('NON_EXISTENT_PROCESS_XYZ')
  await tick(20)
  assert.equal(view.tree().props.isShowingDetail, false)
  assert.equal(view.items().length, 0)
  assert.ok(view.emptyView())
  assert.equal(view.actions(null)[0].props.title, '清除筛选与搜索词')
  await view.run(null, '清除筛选与搜索词')
  await tick(20)
  assert.equal(view.items().length, 4)
  assert.equal(view.tree().props.isShowingDetail, true)
  view.unmount()

  // 初始加载失败：isShowingDetail 关闭，#load-error 附带刷新重试动作，恢复后可重试成功
  host.ipc.process_list = async () => { throw new Error('进程服务不可用') }
  const errView = await mount(ProcessMonitorCommand, host)
  await tick(25)
  assert.equal(errView.tree().props.isShowingDetail, false)
  const errItem = errView.item('load-error')
  assert.ok(errView.actions(errItem).some((a) => a.props.title === '刷新列表'))
  assert.ok(errView.actions(null).some((a) => a.props.title === '刷新列表'))

  host.ipc.process_list = async () => PROCS
  await errView.run(errItem, '刷新列表')
  await tick(25)
  assert.equal(errView.items().length, 4)
  assert.equal(errView.tree().props.isShowingDetail, true)
  errView.unmount()
})
