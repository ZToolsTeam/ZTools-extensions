// Phase 2 多插件贴图 / OCR 能力与截图历史插件升级回归测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { Icon, Screen, getDeclarativeBridge, setDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ScreenshotsCommand, {
  ScreenshotDetailView,
  ScreenshotsManager,
  defaultScreenshotsManager
} from '../dist/index.js'

const host = createHost()
const calls = (method) => host.ipcCalls.filter(([m]) => m === method)

test.beforeEach(() => host.reset())

test('SDK Screen.captureRegion 透传 allowPin/allowOcr 并完整映射 Phase 2 返回字段', async () => {
  const prevBridge = getDeclarativeBridge()
  try {
    let bridgeOpts = null
    setDeclarativeBridge({
      captureScreenRegion: async (opts) => {
        bridgeOpts = opts
        return {
          path: '/data/Screenshots/pin_shot.png',
          fileSize: 4096,
          rect: { x: 10, y: 20, width: 320, height: 180 },
          width: 640,
          height: 360,
          action: 'pin',
          pinned: true,
          pinId: 'pin-bridge-1'
        }
      }
    })

    const viaBridge = await Screen.captureRegion({
      showToolbar: true,
      allowPin: true,
      allowOcr: false
    })
    assert.deepEqual(bridgeOpts, { showToolbar: true, allowPin: true, allowOcr: false })
    assert.equal(viaBridge.action, 'pin')
    assert.equal(viaBridge.pinned, true)
    assert.equal(viaBridge.pinId, 'pin-bridge-1')

    let transportMethod = null
    let transportParams = null
    setDeclarativeBridge({
      hostTransport: {
        call: async (method, params) => {
          transportMethod = method
          transportParams = params
          return {
            success: true,
            data: {
              ok: true,
              path: '/data/Screenshots/ocr_shot.png',
              fileSize: 2048,
              rect: { x: 0, y: 0, width: 200, height: 100 },
              width: 200,
              height: 100,
              copied: true,
              action: 'ocr',
              ocrText: 'Hello ZTools',
              ocrEmpty: false
            }
          }
        }
      }
    })

    const viaTransport = await Screen.captureRegion({
      allowPin: false,
      allowOcr: true,
      saveToFile: true
    })
    assert.equal(transportMethod, 'screen_capture_region')
    assert.deepEqual(transportParams, { allowPin: false, allowOcr: true, saveToFile: true })
    assert.equal(viaTransport.action, 'ocr')
    assert.equal(viaTransport.ocrText, 'Hello ZTools')
    assert.equal(viaTransport.ocrEmpty, false)
    assert.equal(viaTransport.copied, true)

    // ocrError 与 ocrEmpty 透传
    setDeclarativeBridge({
      hostTransport: {
        call: async () => ({
          ok: true,
          rect: { x: 0, y: 0, width: 100, height: 60 },
          width: 100,
          height: 60,
          action: 'ocr',
          ocrEmpty: true,
          ocrError: 'OCR engine unavailable'
        })
      }
    })
    const errRes = await Screen.captureRegion({ allowOcr: true })
    assert.equal(errRes.action, 'ocr')
    assert.equal(errRes.ocrEmpty, true)
    assert.equal(errRes.ocrError, 'OCR engine unavailable')
  } finally {
    setDeclarativeBridge(prevBridge)
  }
})

test('SDK Screen.pinImage 与 Screen.closePinnedImages：参数校验、Bridge/Transport 双路径与 Fail-Fast', async () => {
  const prevBridge = getDeclarativeBridge()
  try {
    // 1. 入参校验（path / dataUrl 二选一必填，rect / opacity 合法性）
    await assert.rejects(() => Screen.pinImage({}), /either path or dataUrl/)
    await assert.rejects(
      () => Screen.pinImage({ path: '/tmp/a.png', dataUrl: 'data:image/png;base64,AA==' }),
      /not both/
    )
    await assert.rejects(() => Screen.pinImage({ dataUrl: 'https://example.com/a.png' }), /data:image\//)
    await assert.rejects(
      () => Screen.pinImage({ path: '/tmp/a.png', rect: { x: 0, y: 0, width: 0, height: 100 } }),
      /rect/
    )
    await assert.rejects(() => Screen.pinImage({ path: '/tmp/a.png', opacity: 0 }), /opacity/)
    await assert.rejects(() => Screen.pinImage({ path: '/tmp/a.png', opacity: 1.5 }), /opacity/)
    await assert.rejects(() => Screen.closePinnedImages('   '), /non-empty string/)

    // 2. Bridge 优先路径
    let receivedPinOpts = null
    let receivedClosePinId = 'UNSET'
    setDeclarativeBridge({
      pinScreenImage: async (opts) => {
        receivedPinOpts = opts
        return { pinId: 'pin-001', width: 400, height: 300 }
      },
      closePinnedImages: async (pinId) => {
        receivedClosePinId = pinId
        return pinId ? 1 : 0
      }
    })

    const pinnedByPath = await Screen.pinImage({
      path: '  /tmp/ref.png  ',
      rect: { x: 20, y: 30, width: 400, height: 300 },
      opacity: 0.85
    })
    assert.deepEqual(receivedPinOpts, {
      path: '/tmp/ref.png',
      rect: { x: 20, y: 30, width: 400, height: 300 },
      opacity: 0.85
    })
    assert.deepEqual(pinnedByPath, { pinId: 'pin-001', width: 400, height: 300 })

    assert.equal(await Screen.closePinnedImages(' pin-001 '), 1)
    assert.equal(receivedClosePinId, 'pin-001')
    assert.equal(await Screen.closePinnedImages(), 0)
    assert.equal(receivedClosePinId, undefined)

    // 3. hostTransport 回退路径
    const transportLog = []
    setDeclarativeBridge({
      hostTransport: {
        call: async (method, params) => {
          transportLog.push([method, params])
          if (method === 'screen_pin_image') {
            return { success: true, data: { ok: true, pinId: 'pin-t-2', width: 120, height: 80 } }
          }
          if (method === 'screen_close_pinned_images') {
            return { ok: true, closedCount: params.pinId ? 1 : 3 }
          }
          throw new Error(`unexpected ${method}`)
        }
      }
    })

    const pinnedByDataUrl = await Screen.pinImage({ dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })
    assert.deepEqual(pinnedByDataUrl, { pinId: 'pin-t-2', width: 120, height: 80 })
    assert.equal(await Screen.closePinnedImages('pin-t-2'), 1)
    assert.equal(await Screen.closePinnedImages(), 3)
    assert.deepEqual(transportLog, [
      ['screen_pin_image', { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }],
      ['screen_close_pinned_images', { pinId: 'pin-t-2' }],
      ['screen_close_pinned_images', {}]
    ])

    // 4. Fail-Fast 报错
    setDeclarativeBridge({
      hostTransport: {
        call: async () => ({ ok: false, error: 'PERMISSION_DENIED: 路径未授权' })
      }
    })
    await assert.rejects(() => Screen.pinImage({ path: '/secret/a.png' }), /PERMISSION_DENIED/)
    await assert.rejects(() => Screen.closePinnedImages(), /PERMISSION_DENIED/)

    setDeclarativeBridge(null)
    await assert.rejects(() => Screen.pinImage({ path: '/tmp/a.png' }), /requires ZTools desktop host/)
    await assert.rejects(() => Screen.closePinnedImages(), /requires ZTools desktop host/)
  } finally {
    setDeclarativeBridge(prevBridge)
  }
})

test('screenshots-service: action=pin 直接入列并反馈「已贴图到屏幕」，不二次复制剪贴板', async () => {
  const mgr = new ScreenshotsManager()
  const pinPath = '/data/Screenshots/pinned_region.png'
  let capturedParams = null

  host.ipc.screen_capture_region = async (params) => {
    capturedParams = params
    return {
      ok: true,
      path: pinPath,
      fileSize: 12345,
      rect: { x: 50, y: 60, width: 400, height: 240 },
      width: 800,
      height: 480,
      action: 'pin',
      pinned: true,
      pinId: 'pin-42',
      annotated: true
    }
  }
  host.ipc.filesystem_read_file = async () => {
    throw new Error('action=pin 不应额外读取文件复制剪贴板')
  }
  host.ipc.clipboard_copy_image = async () => {
    throw new Error('action=pin 不应额外调用 clipboard_copy_image')
  }
  host.ipc.clipboard_copy_file = async () => {
    throw new Error('action=pin 不应额外调用 clipboard_copy_file')
  }

  const res = await mgr.captureRegionScreen({
    copyToClipboard: true,
    allowPin: true,
    allowOcr: true
  })

  assert.equal(res.ok, true)
  assert.equal(res.success, true)
  assert.equal(capturedParams.allowPin, true)
  assert.equal(capturedParams.allowOcr, true)
  assert.equal(res.screenshot.path, pinPath)
  assert.equal(res.screenshot.sizeBytes, 12345)
  assert.match(res.message, /已贴图到屏幕/)
  assert.equal(calls('filesystem_read_file').length, 0)
  assert.equal(calls('clipboard_copy_image').length, 0)
  assert.equal(calls('clipboard_copy_file').length, 0)

  // 英文环境检查
  host.setLocale('en-US')
  try {
    const enRes = await mgr.captureRegionScreen({ allowPin: true })
    assert.equal(enRes.success, true)
    assert.match(enRes.message, /Pinned to screen/)
    assert.doesNotMatch(enRes.message, /[\u4e00-\u9fff]/)
  } finally {
    host.setLocale('zh-CN')
  }

  // pinned: false 必须 Fail-Fast，不能伪造成功
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: pinPath,
    fileSize: 1000,
    rect: { x: 0, y: 0, width: 100, height: 100 },
    width: 100,
    height: 100,
    action: 'pin',
    pinned: false
  })
  const failedPin = await mgr.captureRegionScreen({ allowPin: true })
  assert.equal(failedPin.ok, false)
  assert.equal(failedPin.success, false)
  assert.equal(failedPin.error, 'CAPTURE_PIN_FAILED')
})

test('screenshots-service: action=ocr 全分支（识别复制成功、未识别到文字、识别失败、复制失败）', async () => {
  const mgr = new ScreenshotsManager()

  // 1. 成功：ocrText 非空且 copied === true
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: '/data/Screenshots/ocr_ok.png',
    fileSize: 3072,
    rect: { x: 0, y: 0, width: 300, height: 120 },
    width: 300,
    height: 120,
    action: 'ocr',
    ocrText: 'ZTools 区域识别',
    copied: true
  })
  const okRes = await mgr.captureRegionScreen({ allowOcr: true })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.success, true)
  assert.equal(okRes.ocrText, 'ZTools 区域识别')
  assert.equal(okRes.screenshot.ocrText, 'ZTools 区域识别')
  assert.equal(okRes.screenshot.ocrStatus, 'ready')
  assert.equal(okRes.message, `已识别并复制 ${'ZTools 区域识别'.length} 字`)

  // 2. 空结果：ocrEmpty === true
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: '/data/Screenshots/ocr_empty.png',
    fileSize: 1024,
    rect: { x: 0, y: 0, width: 200, height: 100 },
    width: 200,
    height: 100,
    action: 'ocr',
    ocrEmpty: true,
    copied: false
  })
  const emptyRes = await mgr.captureRegionScreen({ allowOcr: true })
  assert.equal(emptyRes.ok, false)
  assert.equal(emptyRes.success, false)
  assert.equal(emptyRes.error, 'OCR_EMPTY')
  assert.equal(emptyRes.screenshot.ocrStatus, 'empty')
  assert.equal(emptyRes.message, '未在选区内识别到文字')

  // 3. 识别失败：ocrError 非空（Fail-Fast，不伪造成功）
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: '/data/Screenshots/ocr_fail.png',
    fileSize: 1024,
    rect: { x: 0, y: 0, width: 200, height: 100 },
    width: 200,
    height: 100,
    action: 'ocr',
    ocrError: '未安装中文 OCR 语言包'
  })
  const failRes = await mgr.captureRegionScreen({ allowOcr: true })
  assert.equal(failRes.ok, false)
  assert.equal(failRes.success, false)
  assert.equal(failRes.error, 'CAPTURE_OCR_FAILED')
  assert.equal(failRes.screenshot.ocrStatus, 'failed')
  assert.match(failRes.message, /未安装中文 OCR 语言包/)

  // 4. 识别成功但写剪贴板失败：copied === false（不伪造已复制）
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: '/data/Screenshots/ocr_clip_fail.png',
    fileSize: 1024,
    rect: { x: 0, y: 0, width: 200, height: 100 },
    width: 200,
    height: 100,
    action: 'ocr',
    ocrText: 'hello',
    copied: false,
    clipboardError: '剪贴板锁定'
  })
  const clipFailRes = await mgr.captureRegionScreen({ allowOcr: true })
  assert.equal(clipFailRes.ok, false)
  assert.equal(clipFailRes.success, false)
  assert.equal(clipFailRes.error, 'CAPTURE_COPY_FAILED')
  assert.equal(clipFailRes.screenshot.ocrText, 'hello')
  assert.equal(clipFailRes.screenshot.ocrStatus, 'ready')
  assert.match(clipFailRes.message, /剪贴板锁定/)
})

test('screenshots-service: pinScreenshotToScreen 成功、Bridge 路由、权限失败提示授权目录与空条目拦截', async () => {
  const mgr = new ScreenshotsManager()
  const item = {
    id: 'shot-1',
    filename: 'demo.png',
    path: 'D:\\Shots\\demo.png',
    width: 800,
    height: 600,
    dimensions: '800 x 600',
    sizeBytes: 2048,
    formattedSize: '2 KB',
    createdAt: Date.now(),
    modifiedAt: Date.now(),
    formattedDate: '刚刚',
    pinned: false,
    ocrText: '',
    ocrStatus: 'pending'
  }

  // 1. 空条目
  const nullRes = await mgr.pinScreenshotToScreen(null)
  assert.equal(nullRes.success, false)
  assert.equal(nullRes.error, 'NULL_ITEM')

  // 2. 通过 host.ipc.screen_pin_image 成功
  let receivedPinPath = null
  host.ipc.screen_pin_image = async (params) => {
    receivedPinPath = params.path
    return { ok: true, pinId: 'pin-99', width: 800, height: 600 }
  }
  const okRes = await mgr.pinScreenshotToScreen(item)
  assert.equal(okRes.ok, true)
  assert.equal(okRes.success, true)
  assert.equal(receivedPinPath, 'D:\\Shots\\demo.png')
  assert.match(okRes.message, /已贴图到屏幕/)

  // 3. 权限失败：如实返回权限原因并提示先授权目录
  host.ipc.screen_pin_image = async () => {
    throw Object.assign(new Error('路径未由当前窗口授权'), { code: 'PERMISSION_DENIED' })
  }
  const permRes = await mgr.pinScreenshotToScreen(item)
  assert.equal(permRes.ok, false)
  assert.equal(permRes.success, false)
  assert.equal(permRes.error, 'PERMISSION_DENIED')
  assert.match(permRes.message, /授权访问截图目录/)

  // 4. 无 hostOverride 且存在 Bridge.pinScreenImage 时优先走 Screen.pinImage
  const prevBridge = getDeclarativeBridge()
  let bridgeCalled = false
  setDeclarativeBridge({
    ...prevBridge,
    pinScreenImage: async (opts) => {
      bridgeCalled = true
      assert.equal(opts.path, 'D:\\Shots\\demo.png')
      return { pinId: 'pin-from-bridge', width: 800, height: 600 }
    }
  })
  try {
    const bridgeOk = await mgr.pinScreenshotToScreen(item)
    assert.equal(bridgeCalled, true)
    assert.equal(bridgeOk.success, true)
    assert.match(bridgeOk.message, /已贴图到屏幕/)
  } finally {
    setDeclarativeBridge(prevBridge)
  }
})

test('UI 列表与详情动作面板均提供「贴图到屏幕」(Ctrl+Alt+P)，避让 Ctrl+Shift+P 并触发真实 IPC', async () => {
  const shot = {
    id: 'screenshot-pin-ui.png',
    filename: 'pin-ui.png',
    path: '/Users/demo/Desktop/pin-ui.png',
    width: 640,
    height: 480,
    size: 4096,
    modifiedAt: Date.now(),
    pinned: false
  }
  host.ipc.screenshots_scan = async () => [shot]
  host.ipc.screen_pin_image = async ({ path }) => ({ ok: true, pinId: `pin:${path}`, width: 640, height: 480 })
  host.ipc.filesystem_read_file = async () => ({
    success: true,
    content: Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0, 0, 0, 1, 0, 0, 0, 1
    ]).toString('base64')
  })

  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand, host)
  try {
    await tick(20)
    const row = view.item('screenshot-pin-ui.png')
    const actions = view.actions(row)
    assert.equal(actions[0].props.title, '粘贴到活动窗口')
    assert.equal(actions[1].props.title, '复制图片本身')

    const pinAction = actions.find((a) => a.props.title === '贴图到屏幕')
    assert.ok(pinAction, '单条截图动作面板必须包含「贴图到屏幕」')
    assert.equal(pinAction.props.icon, Icon.Window)
    assert.deepEqual(pinAction.props.shortcut, { modifiers: ['ctrl', 'alt'], key: 'p' })

    // 触发列表动作
    await view.run(row, '贴图到屏幕')
    await tick(10)
    assert.equal(calls('screen_pin_image').length, 1)
    assert.equal(calls('screen_pin_image')[0][1].path, '/Users/demo/Desktop/pin-ui.png')
    assert.match(host.lastToast().title, /已贴图到屏幕/)
  } finally {
    view.unmount()
  }

  // 验证 ScreenshotDetailView 动作面板同样包含「贴图到屏幕」与 Ctrl+Alt+P
  const loaded = await defaultScreenshotsManager.loadScreenshots(false)
  const detailView = await mount(() => ScreenshotDetailView({ item: loaded[0], manager: defaultScreenshotsManager }), host)
  try {
    await tick(20)
    const detailActions = detailView.actions()
    const detailPinAction = detailActions.find((a) => a.props.title === '贴图到屏幕')
    assert.ok(detailPinAction, 'ScreenshotDetailView 动作面板必须包含「贴图到屏幕」')
    assert.equal(detailPinAction.props.icon, Icon.Window)
    assert.deepEqual(detailPinAction.props.shortcut, { modifiers: ['ctrl', 'alt'], key: 'p' })

    await detailPinAction.props.onAction()
    await tick(10)
    assert.equal(calls('screen_pin_image').length, 2)
    assert.match(host.lastToast().title, /已贴图到屏幕/)
  } finally {
    detailView.unmount()
  }
})
