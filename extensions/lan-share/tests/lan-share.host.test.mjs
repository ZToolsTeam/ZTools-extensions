// 本插件与客户端局域网共享服务的对接测试（导入本插件的 dist/，用注入的客户端替身）
// 覆盖：参数名与客户端一致（id / paths）；下载地址与客户端共享网页一致；服务未运行时不给地址；
// 客户端失败、部分文件读不到、状态没有变化时如实报错；不在客户端里运行时不显示示例数据
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
setRuntimeLocale('zh-CN')
import {
  getHostRequiredMessage,
  addFilesToShare,
  addFilesToShareBatched,
  buildDownloadUrl,
  buildDownloadUrlForIp,
  buildPortalUrlForIp,
  clearAllSharedFiles,
  countDuplicateFileNames,
  fetchLanShareStatus,
  filterSharedFiles,
  formatInterfaceLabel,
  generateQrCodeSvgDataUri,
  generateRandomPin,
  parseLanShareStatus,
  pickFilesToShare,
  removeSharedFile,
  resolveActiveInterface,
  resolveActiveLanIp,
  setFileShared,
  startLanShare,
  stopLanShare,
  updateLanSharePin
} from '../dist/logic.js'

const IFACES = [
  { name: 'WLAN', address: '192.168.1.20', family: 'IPv4', internal: false },
  { name: 'Loopback', address: '127.0.0.1', family: 'IPv4', internal: true }
]
const FILE = { id: 'a1b2c3', name: '报告 v2.pdf', path: 'D:\\Share\\报告 v2.pdf', size: 1048576, sizeBytes: 1048576, shared: true, isDirectory: false }

/** 模拟客户端 LanSharePlugin：按函数名返回结果，记录调用 */
function lanHost(handlers) {
  const calls = []
  return {
    calls,
    dllplugin_call: async ({ plugin, func, params }) => {
      assert.equal(plugin, 'LanSharePlugin')
      calls.push([func, params])
      const handler = handlers[func]
      if (!handler) return { ok: false, success: false, error: `Unsupported LanSharePlugin function: ${func}` }
      return handler(params)
    }
  }
}

const status = (extra = {}) => ({
  ok: true, success: true, interfaces: IFACES, lanIp: '192.168.1.20', primaryIp: '192.168.1.20', port: 8765, running: true, files: [FILE], ...extra
})

test('解析共享状态：运行中时地址与客户端共享网页的下载链接一致', () => {
  const s = parseLanShareStatus(status())
  assert.equal(s.ok, true)
  assert.equal(s.portalUrl, 'http://192.168.1.20:8765')
  assert.deepEqual(s.interfaces, [{ name: 'WLAN', address: '192.168.1.20' }])
  assert.equal(s.files.length, 1)
  assert.equal(s.files[0].downloadUrl, 'http://192.168.1.20:8765/download/a1b2c3/%E6%8A%A5%E5%91%8A%20v2.pdf')
  assert.equal(s.files[0].downloadUrl, buildDownloadUrl(s.portalUrl, FILE.id, FILE.name))
  assert.equal(s.files[0].downloadUrl.includes('/dl/'), false, '不能用按序号的旧地址（会下载到别的文件）')
  assert.equal('downloadCount' in s.files[0], false, '客户端不统计单个文件的下载次数，不能显示')
})

test('[边界] 服务未运行、文件已暂停、文件夹时不给下载地址', () => {
  const stopped = parseLanShareStatus(status({ running: false }))
  assert.equal(stopped.portalUrl, '')
  assert.equal(stopped.files[0].downloadUrl, '')

  const paused = parseLanShareStatus(status({ files: [{ ...FILE, shared: false }, { ...FILE, id: 'dir1', isDirectory: true }] }))
  assert.equal(paused.files[0].shared, false)
  assert.equal(paused.files[0].downloadUrl, '')
  assert.equal(paused.files[1].downloadUrl, '')

  const noLan = parseLanShareStatus(status({ interfaces: [IFACES[1]], lanIp: '127.0.0.1' }))
  assert.deepEqual(noLan.interfaces, [])
})

test('[边界] 不在客户端里运行时读取状态、启动服务、加文件都如实失败，不返回示例文件', async () => {
  const s = await fetchLanShareStatus()
  assert.equal(s.ok, false)
  assert.equal(s.error, getHostRequiredMessage())
  assert.deepEqual(s.files, [])
  assert.equal((await startLanShare()).ok, false)
  assert.equal((await addFilesToShare(['D:\\a.txt'])).ok, false)
  assert.equal((await pickFilesToShare()).ok, false)
})

test('[故障] 客户端读取失败、启动失败、启动后仍未运行时如实报错', async () => {
  const thrown = await fetchLanShareStatus({ dllplugin_call: async () => { throw new Error('IPC 通道已关闭') } })
  assert.equal(thrown.ok, false)
  assert.equal(thrown.error, 'IPC 通道已关闭')

  const portBusy = await startLanShare(lanHost({ startShareServer: () => ({ success: false, error: { message: 'listen EADDRINUSE' } }) }))
  assert.equal(portBusy.ok, false)
  assert.match(portBusy.message, /调用局域网共享服务失败/)

  const notRunning = await startLanShare(lanHost({ startShareServer: () => status({ running: false }) }))
  assert.equal(notRunning.ok, false)

  const started = await startLanShare(lanHost({ startShareServer: () => status() }))
  assert.equal(started.ok, true)
  assert.equal(started.status.portalUrl, 'http://192.168.1.20:8765')

  const stopped = await stopLanShare(lanHost({ stopShareServer: () => status({ running: false }) }))
  assert.equal(stopped.ok, true)
  const stillRunning = await stopLanShare(lanHost({ stopShareServer: () => status() }))
  assert.equal(stillRunning.ok, false)
})

test('加入共享：用 addFiles 和 paths 调用客户端，读不到的文件如实列为跳过', async () => {
  const host = lanHost({
    addFiles: (params) => status({ added: [{ ...FILE, path: params.paths[0] }] })
  })
  const res = await addFilesToShare(['D:\\Share\\报告 v2.pdf', 'D:\\Share\\已删除.txt'], host)
  assert.deepEqual(host.calls, [['addFiles', { paths: ['D:\\Share\\报告 v2.pdf', 'D:\\Share\\已删除.txt'] }]])
  assert.equal(res.ok, true)
  assert.equal(res.addedCount, 1)
  assert.deepEqual(res.skipped, ['D:\\Share\\已删除.txt'])
  assert.match(res.message, /1 个文件无法读取已跳过/)

  const none = await addFilesToShare(['D:\\missing.txt'], lanHost({ addFiles: () => status({ added: [] }) }))
  assert.equal(none.ok, false)
  assert.equal(none.addedCount, 0)

  const empty = lanHost({})
  assert.equal((await addFilesToShare(['  '], empty)).ok, false)
  assert.equal(empty.calls.length, 0)
})

test('暂停 / 恢复共享：参数名是 id（客户端不认 itemId），以客户端返回的状态为准', async () => {
  const host = lanHost({ toggleFileShare: (p) => status({ files: [{ ...FILE, shared: p.shared }] }) })
  const res = await setFileShared('a1b2c3', false, host)
  assert.equal(res.ok, true)
  assert.deepEqual(host.calls[0], ['toggleFileShare', { id: 'a1b2c3', shared: false }])
  assert.equal('itemId' in host.calls[0][1], false)

  const notFound = await setFileShared('zzz', false, lanHost({
    toggleFileShare: (p) => ({ ok: false, success: false, error: `未找到待切换共享状态的文件: ${p.id}` })
  }))
  assert.equal(notFound.ok, false)
  assert.match(notFound.message, /未找到待切换共享状态的文件/)

  const unchanged = await setFileShared('a1b2c3', false, lanHost({ toggleFileShare: () => status() }))
  assert.equal(unchanged.ok, false)
})

test('移出共享列表：只移出列表，客户端仍列出时报失败', async () => {
  const ok = await removeSharedFile('a1b2c3', lanHost({ removeSharedFile: () => status({ files: [] }) }))
  assert.equal(ok.ok, true)
  assert.match(ok.message, /文件本身没有删除/)
  const still = await removeSharedFile('a1b2c3', lanHost({ removeSharedFile: () => status() }))
  assert.equal(still.ok, false)
})

test('选择文件：取消、单选、多选与选择框报错', async () => {
  const canceled = await pickFilesToShare({ window_show_open_dialog: async () => ({ canceled: true }) })
  assert.equal(canceled.canceled, true)
  assert.deepEqual(canceled.paths, [])

  let dialogParams = null
  const single = await pickFilesToShare({
    window_show_open_dialog: async (p) => { dialogParams = p; return { canceled: false, filePath: 'D:\\a.txt' } }
  })
  assert.deepEqual(single.paths, ['D:\\a.txt'])
  assert.deepEqual(dialogParams.properties, ['openFile', 'multiSelections'])

  const multi = await pickFilesToShare({
    window_show_open_dialog: async () => ({ canceled: false, filePaths: [{ path: 'D:\\a.txt' }, 'D:\\b.txt'] })
  })
  assert.deepEqual(multi.paths, ['D:\\a.txt', 'D:\\b.txt'])

  const failed = await pickFilesToShare({ window_show_open_dialog: async () => { throw new Error('对话框已打开') } })
  assert.equal(failed.ok, false)
  assert.equal(failed.error, '对话框已打开')
})

test('二维码：长地址完整编码，不截断', () => {
  const base = `http://192.168.1.20:8765/download/abc/${'%E6%96%87'.repeat(40)}`
  const a = generateQrCodeSvgDataUri(`${base}-a.pdf`)
  const b = generateQrCodeSvgDataUri(`${base}-b.pdf`)
  assert.ok(a.startsWith('data:image/svg+xml;utf8,'))
  assert.ok(`${base}-a.pdf`.length > 134)
  assert.notEqual(a, b, '只有末尾不同的长地址必须生成不同的二维码')
  assert.equal(generateQrCodeSvgDataUri(''), '')
  assert.equal(generateQrCodeSvgDataUri('x'.repeat(5000)), '', '超出二维码容量时返回空，由界面提示复制地址')
})

test('按文件名或路径搜索', () => {
  const files = parseLanShareStatus(status({ files: [FILE, { ...FILE, id: 'b', name: 'notes.txt', path: 'E:\\docs\\notes.txt' }] })).files
  assert.deepEqual(filterSharedFiles(files, 'notes').map((f) => f.id), ['b'])
  assert.deepEqual(filterSharedFiles(files, 'd:\\share').map((f) => f.id), ['a1b2c3'])
  assert.equal(filterSharedFiles(files, '').length, 2)
})

test('同名文件统计：只按不同路径统计同名数量，同路径去重', () => {
  assert.equal(
    countDuplicateFileNames([
      { name: 'readme.md', path: 'D:\\A\\readme.md' },
      { name: 'README.md', path: 'D:\\B\\README.md' },
      { name: 'readme.md', path: 'd:/a/readme.md' },
      { name: 'unique.txt', path: 'D:\\C\\unique.txt' }
    ]),
    2
  )
  assert.equal(countDuplicateFileNames([{ name: 'a.txt', path: 'D:\\a.txt' }]), 0)
})

test('分批共享：超过 100 个文件按每批最多 100 个调用 addFiles，汇总成功、跳过与同名提示', async () => {
  const batchSizes = []
  const currentFiles = []
  const host = lanHost({
    addFiles: (params) => {
      batchSizes.push(params.paths.length)
      const added = []
      for (const p of params.paths) {
        if (p.endsWith('skip.txt')) continue
        const item = { id: `id_${currentFiles.length + 1}`, name: p.split('\\').pop(), path: p, sizeBytes: 10, shared: true, isDirectory: false }
        currentFiles.push(item)
        added.push(item)
      }
      return status({ files: currentFiles, added })
    }
  })

  const paths = []
  for (let i = 0; i < 205; i++) {
    paths.push(`D:\\Share\\f${i}.txt`)
  }
  paths.push('D:\\Share\\Sub\\f0.txt')
  paths.push('D:\\Share\\skip.txt')

  const res = await addFilesToShareBatched(paths, host)
  assert.deepEqual(batchSizes, [100, 100, 7])
  assert.equal(res.ok, true)
  assert.equal(res.addedCount, 206)
  assert.deepEqual(res.skipped, ['D:\\Share\\skip.txt'])
  assert.equal(res.duplicateNameCount, 2)
})

test('清空共享列表：逐条移除，如实汇报全部成功或部分失败', async () => {
  const list = [
    { id: '1', name: 'a.txt', path: 'D:\\a.txt', sizeBytes: 10, shared: true, isDirectory: false, downloadUrl: '' },
    { id: '2', name: 'b.txt', path: 'D:\\b.txt', sizeBytes: 10, shared: true, isDirectory: false, downloadUrl: '' },
    { id: '3', name: 'c.txt', path: 'D:\\c.txt', sizeBytes: 10, shared: true, isDirectory: false, downloadUrl: '' }
  ]
  const remaining = new Map(list.map((f) => [f.id, f]))
  const host = lanHost({
    removeSharedFile: ({ id }) => {
      if (id === '2') return { ok: false, success: false, error: '文件句柄被占用' }
      remaining.delete(id)
      return status({ files: [...remaining.values()] })
    }
  })
  const partial = await clearAllSharedFiles(list, host)
  assert.equal(partial.ok, false)
  assert.equal(partial.removedCount, 2)
  assert.equal(partial.failedCount, 1)
  assert.equal(partial.message, '已移除 2 个，1 个失败')
  assert.match(partial.detail, /b\.txt.*文件句柄被占用/)

  const okAll = await clearAllSharedFiles(list.slice(0, 1), lanHost({ removeSharedFile: () => status({ files: [] }) }))
  assert.equal(okAll.ok, true)
  assert.match(okAll.message, /文件本身没有删除/)

  const empty = await clearAllSharedFiles([], host)
  assert.equal(empty.ok, false)
})

test('解析 PIN、requirePin 与累计访问数，并支持多网卡切换与 URL 拼接', () => {
  const multiIfaces = [
    { name: 'WLAN', address: '192.168.1.20', family: 'IPv4', internal: false },
    { name: 'vEthernet', address: '172.20.0.1', family: 'IPv4', internal: false },
    { name: 'Loopback', address: '127.0.0.1', family: 'IPv4', internal: true }
  ]
  const parsed = parseLanShareStatus(
    status({ interfaces: multiIfaces, pin: '4829', requirePin: true, totalClientRequests: 7 })
  )
  assert.equal(parsed.pin, '4829')
  assert.equal(parsed.requirePin, true)
  assert.equal(parsed.totalClientRequests, 7)
  assert.equal(parsed.interfaces.length, 2)

  assert.equal(resolveActiveLanIp(parsed, '172.20.0.1'), '172.20.0.1')
  assert.equal(resolveActiveLanIp(parsed, '10.0.0.99'), '192.168.1.20', '掉线网卡应回退到宿主主网卡')
  assert.equal(formatInterfaceLabel(resolveActiveInterface(parsed, '172.20.0.1')), 'vEthernet · 172.20.0.1')

  assert.equal(
    buildPortalUrlForIp('172.20.0.1', 8765, { pin: '4829', requirePin: true }),
    'http://172.20.0.1:8765/?pin=4829'
  )
  assert.equal(
    buildPortalUrlForIp('172.20.0.1', 8765, { pin: '4829', requirePin: false }),
    'http://172.20.0.1:8765'
  )
  assert.equal(
    buildDownloadUrlForIp('172.20.0.1', 8765, 'a1b2c3', '报告 v2.pdf', { pin: '4829', requirePin: true }),
    'http://172.20.0.1:8765/download/a1b2c3/%E6%8A%A5%E5%91%8A%20v2.pdf?pin=4829'
  )
  assert.equal(buildPortalUrlForIp('', 8765), '')
  assert.equal(buildPortalUrlForIp('192.168.1.20', 0), '')
  assert.match(generateRandomPin(), /^\d{4}$/)
})

test('PIN 保护开关与刷新：透传 requirePin / pin 参数并校验宿主回执确认', async () => {
  const host = lanHost({
    startShareServer: (params) =>
      status({
        requirePin: Boolean(params.requirePin),
        pin: params.pin || '4829'
      })
  })
  const startedWithPin = await startLanShare(host, { requirePin: true, pin: '2468' })
  assert.equal(startedWithPin.ok, true)
  assert.deepEqual(host.calls[0], ['startShareServer', { requirePin: true, pin: '2468' }])
  assert.equal(startedWithPin.status.requirePin, true)
  assert.equal(startedWithPin.status.pin, '2468')

  const refreshed = await updateLanSharePin(true, '9012', host)
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.status.pin, '9012')

  const disabled = await updateLanSharePin(false, undefined, host)
  assert.equal(disabled.ok, true)
  assert.equal(disabled.status.requirePin, false)

  const unconfirmed = await updateLanSharePin(
    true,
    '1357',
    lanHost({ startShareServer: () => status({ requirePin: false, pin: '9999' }) })
  )
  assert.equal(unconfirmed.ok, false)

  const noHost = await updateLanSharePin(true, '1357')
  assert.equal(noHost.ok, false)
})

test('回归 [SYS-04]：未手动选网卡时跳过 198.18.* / 169.254.* / 虚拟代理网卡，优先选用真实私网物理网卡', () => {
  // 场景 1：宿主默认 lanIp 落在 Mihomo 代理网卡 (198.18.0.1)，但列表中有真实 WLAN 物理网卡
  const proxyFirst = parseLanShareStatus(
    status({
      lanIp: '198.18.0.1',
      primaryIp: '198.18.0.1',
      interfaces: [
        { name: 'Mihomo', address: '198.18.0.1', family: 'IPv4', internal: false },
        { name: 'vEthernet (Default Switch)', address: '172.25.0.1', family: 'IPv4', internal: false },
        { name: 'WLAN', address: '192.168.1.20', family: 'IPv4', internal: false }
      ]
    })
  )
  assert.equal(resolveActiveLanIp(proxyFirst), '192.168.1.20', '应自动优先选用真实物理局域网网卡')
  assert.equal(resolveActiveLanIp(proxyFirst, '198.18.0.1'), '198.18.0.1', '用户主动选择虚拟网卡时应尊重用户选择')

  // 场景 2：宿主默认 lanIp 落在 APIPA (169.254.*) 或 Clash 虚拟网卡，列表中有 10.x 以太网
  const apipaFirst = parseLanShareStatus(
    status({
      lanIp: '169.254.12.34',
      primaryIp: '169.254.12.34',
      interfaces: [
        { name: '以太网 2', address: '169.254.12.34', family: 'IPv4', internal: false },
        { name: 'Clash', address: '10.0.0.2', family: 'IPv4', internal: false },
        { name: '以太网', address: '10.10.20.88', family: 'IPv4', internal: false }
      ]
    })
  )
  assert.equal(resolveActiveLanIp(apipaFirst), '10.10.20.88')

  // 场景 3：仅有虚拟网卡时安全回退到宿主默认地址
  const onlyVirtual = parseLanShareStatus(
    status({
      lanIp: '198.18.0.1',
      primaryIp: '198.18.0.1',
      interfaces: [{ name: 'Mihomo', address: '198.18.0.1', family: 'IPv4', internal: false }]
    })
  )
  assert.equal(resolveActiveLanIp(onlyVirtual), '198.18.0.1')
})
