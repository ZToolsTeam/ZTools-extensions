// 真实宿主链路集成测试：真实声明式运行时 + createRealHost 装配真实 BuiltinPluginHostService(LanSharePlugin HTTP Server)
// 覆盖：空态引导、真实启动与分享临时文件、复制访问/下载地址与剪贴板失败报错、4 位 PIN 保护真实 HTTP 401/200 校验、停止服务清理无僵尸状态
import test from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge, Toast } from '@ztools/declarative-ui'
import { createRealHost, mount, REAL_HOST_SKIP_REASON, tick } from '../../shared/real-host-harness.mjs'
import LanShareCommand, { parseLanShareStatus, resolveActiveLanIp } from '../dist/index.js'

const rejections = []
process.on('unhandledRejection', (reason) => rejections.push(reason))

/** 接管剪贴板记录或注入失败（测试剪贴板写入契约） */
function interceptClipboard(impl) {
  const bridge = getDeclarativeBridge()
  const original = bridge.copyToClipboard
  bridge.copyToClipboard = impl
  return () => {
    bridge.copyToClipboard = original
  }
}

async function createRunningView() {
  const host = createRealHost({ pluginId: 'lan-share', locale: 'zh-CN' })
  const tempFile = host.writeTempFile('share/hello.txt', 'hello-ztools-lan-share')
  await host.services.files.grantOpenPath(tempFile, host.caller)

  // 通过真实 LanSharePlugin 添加文件（会自动启动真实本地 HTTP Server）
  const addRes = await host.services.builtinHost.handlePluginCall(
    'LanSharePlugin',
    'addFiles',
    { paths: [tempFile], port: 0 },
    undefined,
    host.caller
  )
  assert.equal(addRes.ok, true)
  assert.equal(addRes.running, true)
  const fileId = addRes.files[0].id

  const view = await mount(LanShareCommand)
  await tick(30)
  host.toasts.length = 0
  return { host, view, fileId, status: addRes }
}

async function cleanupRealView(host, view) {
  try {
    view?.unmount()
  } finally {
    try {
      await host.services.builtinHost.handlePluginCall('LanSharePlugin', 'stopShareServer', {}, undefined, host.caller)
    } finally {
      await host.dispose()
    }
  }
}

test('空态引导：未启动且无文件时不渲染空文件分组与占位项，保留服务项与顶栏操作引导，不提供复制地址', { skip: REAL_HOST_SKIP_REASON }, async () => {
  rejections.length = 0
  const host = createRealHost({ pluginId: 'lan-share', locale: 'zh-CN' })
  const view = await mount(LanShareCommand)
  try {
    await tick(30)
    const service = view.item('lan-service')
    const titles = view.actions(service).map((a) => a.props.title)
    assert.equal(titles[0], '启动共享服务')
    assert.equal(titles.includes('复制访问地址'), false)
    assert.equal(view.items().some((i) => i.props.id === 'lan-empty-files'), false, '无共享文件时不再渲染 lan-empty-files 占位项')
    assert.equal(view.items().length, 1, '无共享文件时仅渲染共享服务项')
    assert.equal(/已共享 \(0\)/.test(view.text()), false, '无共享文件时不渲染空分组标题')
    assert.equal(/http:\/\//.test(view.tree().props.filterBar.summaryText), false)
    assert.deepEqual(rejections, [])
  } finally {
    await cleanupRealView(host, view)
  }
})

test('复制访问地址与下载地址：真实宿主写入成功后才提示成功', { skip: REAL_HOST_SKIP_REASON }, async () => {
  rejections.length = 0
  const { host, view, fileId, status } = await createRunningView()
  const copied = []
  const restore = interceptClipboard(async (text) => {
    copied.push(String(text))
  })
  try {
    const expectedIp = resolveActiveLanIp(parseLanShareStatus(status))
    await view.run(view.item('lan-service'), '复制访问地址')
    await tick(15)
    assert.equal(copied[0], `http://${expectedIp}:${status.port}`)
    assert.equal(host.lastToast().style, Toast.Style.Success)
    assert.equal(host.lastToast().title, '已复制访问地址')

    await view.run(view.item(`lan-file-${fileId}`), '复制下载地址')
    await tick(15)
    assert.equal(copied[1], `http://${expectedIp}:${status.port}/download/${fileId}/hello.txt`)
    assert.equal(host.lastToast().title, '已复制下载地址')
    assert.deepEqual(rejections, [])
  } finally {
    restore()
    await cleanupRealView(host, view)
  }
})

test('[故障] 剪贴板写入失败（Error / 非 Error）：提示「复制失败」与原因且无未处理 rejection', { skip: REAL_HOST_SKIP_REASON }, async () => {
  rejections.length = 0
  const { host, view, fileId } = await createRunningView()
  const restoreErr = interceptClipboard(async () => {
    throw Object.assign(new Error('剪贴板被其他程序占用'), { name: 'HostMethodError', code: 'CLIPBOARD_BUSY' })
  })
  try {
    await view.run(view.item('lan-service'), '复制访问地址')
    await tick(15)
    assert.equal(host.toasts.length, 1)
    assert.equal(host.lastToast().style, Toast.Style.Failure)
    assert.equal(host.lastToast().title, '复制失败')
    assert.equal(host.lastToast().message, '剪贴板被其他程序占用')

    host.toasts.length = 0
    const restoreStr = interceptClipboard(async () => {
      throw 'IPC 管道已断开'
    })
    try {
      await view.run(view.item(`lan-file-${fileId}`), '复制下载地址')
      await tick(15)
      assert.equal(host.toasts.length, 1)
      assert.equal(host.lastToast().style, Toast.Style.Failure)
      assert.equal(host.lastToast().message, 'IPC 管道已断开')
    } finally {
      restoreStr()
    }
    assert.deepEqual(rejections, [])
  } finally {
    restoreErr()
    await cleanupRealView(host, view)
  }
})

test('4 位 PIN 保护与停止清理：真实 HTTP Server 验证 401/200，停止后清理 URL 不留僵尸展示', { skip: REAL_HOST_SKIP_REASON }, async () => {
  rejections.length = 0
  const { host, view, fileId, status } = await createRunningView()
  try {
    // 通过动作面板开启 4 位 PIN 保护
    await view.run(view.item('lan-service'), '开启 4 位 PIN 保护')
    await tick(30)

    const updatedStatus = await host.services.builtinHost.handlePluginCall(
      'LanSharePlugin',
      'getLanShareStatus',
      {},
      undefined,
      host.caller
    )
    assert.equal(updatedStatus.requirePin, true)
    assert.match(updatedStatus.pin, /^\d{4}$/)

    // 验证真实 HTTP Server 拦截无 PIN 请求（401），放行带正确 PIN 的文件下载（200）
    const baseUrl = `http://127.0.0.1:${status.port}`
    const unauthRes = await fetch(`${baseUrl}/download/${fileId}/hello.txt`)
    assert.equal(unauthRes.status, 401)
    const authRes = await fetch(`${baseUrl}/download/${fileId}/hello.txt?pin=${updatedStatus.pin}`)
    assert.equal(authRes.status, 200)
    assert.equal(await authRes.text(), 'hello-ztools-lan-share')

    // 停止服务后应立即清理 URL 与二维码，不再提供复制访问/下载地址
    await view.run(view.item('lan-service'), '停止共享服务')
    await tick(30)
    const stoppedTitles = view.actions(view.item('lan-service')).map((a) => a.props.title)
    assert.equal(stoppedTitles[0], '启动共享服务')
    assert.equal(stoppedTitles.includes('复制访问地址'), false)
    const fileTitles = view.actions(view.item(`lan-file-${fileId}`)).map((a) => a.props.title)
    assert.equal(fileTitles.includes('复制下载地址'), false)
    assert.equal(/http:\/\//.test(view.tree().props.filterBar.summaryText), false)
    assert.deepEqual(rejections, [])
  } finally {
    await cleanupRealView(host, view)
  }
})
