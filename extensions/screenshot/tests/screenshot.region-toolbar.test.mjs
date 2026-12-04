// 区域截图交互式工具栏、宿主直出剪贴板零冗余 IPC、Fail-Fast、偏好持久化与 Screen SDK 回归测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { Screen, setDeclarativeBridge, getDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ScreenshotsCommand, {
  ScreenshotsManager,
  defaultScreenshotsManager,
  captureRegion,
  CAPTURE_PREFS_STORAGE_KEY,
  DEFAULT_SCREENSHOT_CAPTURE_PREFS,
  loadScreenshotCapturePrefs,
  saveScreenshotCapturePrefs
} from '../dist/index.js'

const host = createHost()
const calls = (method) => host.ipcCalls.filter(([m]) => m === method)

test.beforeEach(() => host.reset())

test('区域截图新参数透传 + 宿主直出剪贴板与 fileSize 零冗余 IPC + 标注/另存文案', async () => {
  const mgr = new ScreenshotsManager()
  const regionPath = '/data/Screenshots/region_annotated.png'
  const savedAsPath = '/Users/demo/Desktop/export.png'
  let capturedParams = null

  host.ipc.screen_capture_region = async (params) => {
    capturedParams = params
    return {
      ok: true,
      path: regionPath,
      savedAsPath,
      fileSize: 24576,
      rect: { x: 100, y: 80, width: 800, height: 600 },
      width: 1600,
      height: 1200,
      displayId: 1,
      scaleFactor: 2,
      copied: true,
      annotated: true
    }
  }
  host.ipc.filesystem_get_file_size = async () => {
    throw new Error('宿主已返回 fileSize，不应重复调用 filesystem_get_file_size')
  }
  host.ipc.filesystem_read_file = async () => {
    throw new Error('宿主已返回 copied: true，不应重复调用 filesystem_read_file')
  }
  host.ipc.clipboard_copy_image = async () => {
    throw new Error('宿主已返回 copied: true，不应重复调用 clipboard_copy_image')
  }
  host.ipc.clipboard_copy_file = async () => {
    throw new Error('宿主已返回 copied: true，不应重复调用 clipboard_copy_file')
  }

  const res = await mgr.captureRegionScreen({
    copyToClipboard: true,
    restoreWindow: true,
    showToolbar: true,
    autoFinishOnSelect: false,
    allowResize: true,
    allowAnnotate: true
  })

  assert.equal(res.ok, true)
  assert.equal(res.success, true)
  assert.deepEqual(capturedParams, {
    restoreWindow: true,
    saveToFile: true,
    copyToClipboard: true,
    showToolbar: true,
    autoFinishOnSelect: false,
    allowResize: true,
    allowAnnotate: true,
    returnDataUrl: false
  })
  assert.equal(res.screenshot.path, regionPath)
  assert.equal(res.screenshot.sizeBytes, 24576)
  assert.equal(res.screenshot.dimensions, '1600 x 1200')
  assert.match(res.message, /1600 x 1200/)
  assert.match(res.message, /含标注/)
  assert.match(res.message, /另存至 \/Users\/demo\/Desktop\/export\.png/)
  assert.equal(calls('filesystem_get_file_size').length, 0)
  assert.equal(calls('filesystem_read_file').length, 0)
  assert.equal(calls('clipboard_copy_image').length, 0)
  assert.equal(calls('clipboard_copy_file').length, 0)

  // 边界：fileSize === 0 也是合法值，不应触发额外 filesystem_get_file_size
  host.ipcCalls.length = 0
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: '/data/Screenshots/empty.png',
    fileSize: 0,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    width: 10,
    height: 10,
    copied: true
  })
  const zeroRes = await mgr.captureRegionScreen({ copyToClipboard: true })
  assert.equal(zeroRes.ok, true)
  assert.equal(zeroRes.screenshot.sizeBytes, 0)
  assert.equal(zeroRes.screenshot.formattedSize, '0 B')
  assert.equal(calls('filesystem_get_file_size').length, 0)

  // 英文文案下同样友好呈现标注与另存为信息且无中文残留
  host.setLocale('en-US')
  try {
    host.ipc.screen_capture_region = async () => ({
      ok: true,
      path: regionPath,
      savedAsPath,
      fileSize: 1024,
      rect: { x: 0, y: 0, width: 320, height: 240 },
      width: 320,
      height: 240,
      copied: true,
      annotated: true
    })
    const enRes = await mgr.captureRegionScreen({ copyToClipboard: true })
    assert.equal(enRes.ok, true)
    assert.match(enRes.message, /\(annotated\)/)
    assert.match(enRes.message, /saved to \/Users\/demo\/Desktop\/export\.png/)
    assert.doesNotMatch(enRes.message, /[\u4e00-\u9fff]/)
  } finally {
    host.setLocale('zh-CN')
  }
})

test('宿主返回 copied: false 时 Fail-Fast 报错，不重复调用插件侧剪贴板接口', async () => {
  const mgr = new ScreenshotsManager()
  const regionPath = '/data/Screenshots/clip_fail.png'

  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: regionPath,
    fileSize: 4096,
    rect: { x: 10, y: 10, width: 300, height: 200 },
    width: 300,
    height: 200,
    copied: false,
    clipboardError: '系统剪贴板被其他应用占用'
  })
  host.ipc.filesystem_read_file = async () => {
    throw new Error('宿主已明确返回 copied: false，不应再回退调用 filesystem_read_file')
  }
  host.ipc.clipboard_copy_image = async () => {
    throw new Error('宿主已明确返回 copied: false，不应再回退调用 clipboard_copy_image')
  }

  const failed = await mgr.captureRegionScreen({ copyToClipboard: true })
  assert.equal(failed.ok, false)
  assert.equal(failed.success, false)
  assert.equal(failed.error, 'CAPTURE_COPY_FAILED')
  assert.match(failed.message, /系统剪贴板被其他应用占用/)
  assert.equal(failed.screenshot.path, regionPath, '已落盘的截图仍应保留在历史列表')
  assert.equal(calls('filesystem_read_file').length, 0)
  assert.equal(calls('clipboard_copy_image').length, 0)

  // 未提供 clipboardError 时仍应 Fail-Fast 并给出默认剪贴板不可用文案
  host.ipc.screen_capture_region = async () => ({
    ok: true,
    path: regionPath,
    fileSize: 4096,
    rect: { x: 10, y: 10, width: 300, height: 200 },
    width: 300,
    height: 200,
    copied: false
  })
  const failedFallback = await mgr.captureRegionScreen({ copyToClipboard: true })
  assert.equal(failedFallback.ok, false)
  assert.equal(failedFallback.error, 'CAPTURE_COPY_FAILED')
  assert.match(failedFallback.message, /剪贴板不可用/)
})

test('老宿主兼容：未返回 copied 与 fileSize 时回退插件侧查询大小与写入剪贴板', async () => {
  const mgr = new ScreenshotsManager()
  const legacyPath = '/cache/legacy_region.png'
  const tinyPngBase64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0, 0, 0, 1, 0, 0, 0, 1
  ]).toString('base64')

  const legacyHost = {
    screen_capture_region: async (params) => {
      assert.equal(params.saveToFile, true)
      assert.equal(params.copyToClipboard, true)
      return { tempFile: legacyPath, width: 500, height: 300 }
    },
    filesystem_get_file_size: async () => ({ size: 8192 }),
    filesystem_read_file: async () => ({ success: true, content: tinyPngBase64 }),
    clipboard_copy_image: async () => ({ success: true })
  }

  let sizeCalls = 0
  let copyCalls = 0
  const wrappedHost = {
    ...legacyHost,
    filesystem_get_file_size: async (p) => {
      sizeCalls++
      return legacyHost.filesystem_get_file_size(p)
    },
    clipboard_copy_image: async (p) => {
      copyCalls++
      return legacyHost.clipboard_copy_image(p)
    }
  }

  const res = await mgr.captureRegionScreen({ copyToClipboard: true, showToolbar: false }, wrappedHost)
  assert.equal(res.ok, true)
  assert.equal(res.screenshot.sizeBytes, 8192)
  assert.equal(sizeCalls, 1)
  assert.equal(copyCalls, 1)
})

test('偏好读写辅助：正常持久化、局部更新、损坏数据与存储异常安全回退默认值', async () => {
  assert.deepEqual(await loadScreenshotCapturePrefs(), DEFAULT_SCREENSHOT_CAPTURE_PREFS)

  const saved = await saveScreenshotCapturePrefs({ toolbarMode: 'quick', copyAfterCapture: 'none' })
  assert.deepEqual(saved, { toolbarMode: 'quick', copyAfterCapture: 'none' })
  assert.deepEqual(await loadScreenshotCapturePrefs(), { toolbarMode: 'quick', copyAfterCapture: 'none' })

  // 局部更新保留另一项
  await saveScreenshotCapturePrefs({ toolbarMode: 'toolbar' })
  assert.deepEqual(await loadScreenshotCapturePrefs(), { toolbarMode: 'toolbar', copyAfterCapture: 'none' })

  // 损坏 JSON 或非法值安全回退
  host.storage.set(CAPTURE_PREFS_STORAGE_KEY, '{broken-json')
  assert.deepEqual(await loadScreenshotCapturePrefs(), DEFAULT_SCREENSHOT_CAPTURE_PREFS)

  host.storage.set(CAPTURE_PREFS_STORAGE_KEY, JSON.stringify({ toolbarMode: 'invalid', copyAfterCapture: 123 }))
  assert.deepEqual(await loadScreenshotCapturePrefs(), DEFAULT_SCREENSHOT_CAPTURE_PREFS)

  // LocalStorage 抛错时安全回退
  const prevBridge = getDeclarativeBridge()
  setDeclarativeBridge({
    ...prevBridge,
    storageGetItem: async () => {
      throw new Error('storage read failed')
    },
    storageSetItem: async () => {
      throw new Error('storage write failed')
    }
  })
  try {
    assert.deepEqual(await loadScreenshotCapturePrefs(), DEFAULT_SCREENSHOT_CAPTURE_PREFS)
    const written = await saveScreenshotCapturePrefs({ toolbarMode: 'quick', copyAfterCapture: 'none' })
    assert.deepEqual(written, { toolbarMode: 'quick', copyAfterCapture: 'none' })
  } finally {
    setDeclarativeBridge(prevBridge)
  }
})

test('工作台 wb-toolbar-mode 与 wb-post-action 联动持久化，且全局 no-view captureRegion 共享偏好', async () => {
  host.ipc.screenshots_scan = async () => []
  const regionCalls = []
  host.ipc.screen_capture_region = async (params) => {
    regionCalls.push(params)
    return {
      ok: true,
      path: '/data/Screenshots/wb_shot.png',
      fileSize: 2048,
      rect: { x: 0, y: 0, width: 400, height: 300 },
      width: 400,
      height: 300,
      copied: params.copyToClipboard === true
    }
  }

  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand, host)
  try {
    await tick(20)
    const findField = (id) => view.tree().props.workbenchPanel.fields.find((f) => f.id === id)
    const toolbarField = findField('wb-toolbar-mode')
    const postActionField = findField('wb-post-action')
    assert.ok(toolbarField, '工作台必须包含 wb-toolbar-mode 下拉项')
    assert.equal(toolbarField.value, 'toolbar')
    assert.equal(postActionField.value, 'copy')

    // 切换为隐藏工具栏（快速截图）+ 仅保存到历史
    toolbarField.onChange('quick')
    await tick(10)
    findField('wb-post-action').onChange('none')
    await tick(10)

    assert.equal(findField('wb-toolbar-mode').value, 'quick')
    assert.equal(findField('wb-post-action').value, 'none')
    assert.deepEqual(await loadScreenshotCapturePrefs(), { toolbarMode: 'quick', copyAfterCapture: 'none' })

    // 触发工作台区域截图按钮
    const regionBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'capture-region')
    regionBtn.onAction()
    await tick(20)
    assert.deepEqual(regionCalls[0], {
      restoreWindow: true,
      saveToFile: true,
      copyToClipboard: false,
      showToolbar: false,
      autoFinishOnSelect: true,
      returnDataUrl: false
    })

    // 全局 no-view captureRegion 自动读取持久化偏好
    const cmdRes = await captureRegion()
    assert.equal(cmdRes.success, true)
    assert.deepEqual(regionCalls[1], {
      restoreWindow: false,
      saveToFile: true,
      copyToClipboard: false,
      showToolbar: false,
      autoFinishOnSelect: true,
      returnDataUrl: false
    })
  } finally {
    view.unmount()
  }

  // 重新挂载工作台应自动恢复持久化偏好
  const remounted = await mount(ScreenshotsCommand, host)
  try {
    await tick(20)
    const fields = remounted.tree().props.workbenchPanel.fields
    assert.equal(fields.find((f) => f.id === 'wb-toolbar-mode').value, 'quick')
    assert.equal(fields.find((f) => f.id === 'wb-post-action').value, 'none')
  } finally {
    remounted.unmount()
  }
})

test('SDK Screen.captureRegion 与 Screen.selectRegion：优先走 Bridge、仅透传已定义键、取消返回 null、失败 Fail-Fast', async () => {
  const prevBridge = getDeclarativeBridge()
  try {
    // 1. Bridge 注入路径
    let receivedCaptureOpts = null
    let receivedSelectOpts = null
    setDeclarativeBridge({
      captureScreenRegion: async (opts) => {
        receivedCaptureOpts = opts
        return {
          path: '/tmp/sdk.png',
          fileSize: 512,
          rect: { x: 1, y: 2, width: 300, height: 200 },
          width: 300,
          height: 200,
          copied: true
        }
      },
      selectScreenRegion: async (opts) => {
        receivedSelectOpts = opts
        return {
          rect: { x: 10, y: 20, width: 100, height: 80 },
          scaleFactor: 2
        }
      }
    })

    const captured = await Screen.captureRegion({
      showToolbar: true,
      allowAnnotate: undefined,
      tools: ['rect', 'arrow'],
      copyToClipboard: true
    })
    assert.equal(captured.path, '/tmp/sdk.png')
    assert.deepEqual(receivedCaptureOpts, {
      showToolbar: true,
      tools: ['rect', 'arrow'],
      copyToClipboard: true
    })
    assert.equal('allowAnnotate' in receivedCaptureOpts, false, '未定义键不应传入宿主')

    const selected = await Screen.selectRegion({ restoreWindow: false, autoFinishOnSelect: true })
    assert.deepEqual(receivedSelectOpts, { restoreWindow: false, autoFinishOnSelect: true })
    assert.equal(selected.scaleFactor, 2)

    // 2. hostTransport 回退路径：正常、取消、失败
    let transportMethod = null
    let transportParams = null
    setDeclarativeBridge({
      hostTransport: {
        call: async (method, params) => {
          transportMethod = method
          transportParams = params
          return {
            ok: true,
            path: '/tmp/from_transport.png',
            fileSize: 100,
            rect: { x: 0, y: 0, width: 50, height: 40 },
            width: 50,
            height: 40,
            annotated: true
          }
        }
      }
    })

    const viaTransport = await Screen.captureRegion({ restoreWindow: false, saveToFile: true, returnDataUrl: false })
    assert.equal(transportMethod, 'screen_capture_region')
    assert.deepEqual(transportParams, { restoreWindow: false, saveToFile: true, returnDataUrl: false })
    assert.equal(viaTransport.annotated, true)

    // 取消返回 null
    setDeclarativeBridge({
      hostTransport: {
        call: async () => ({ ok: false, canceled: true })
      }
    })
    assert.equal(await Screen.captureRegion(), null)

    // 失败原样抛错
    setDeclarativeBridge({
      hostTransport: {
        call: async () => ({ ok: false, error: 'Screen permission denied' })
      }
    })
    await assert.rejects(() => Screen.captureRegion(), /Screen permission denied/)
  } finally {
    setDeclarativeBridge(prevBridge)
  }
})

test('截图历史页面发起区域截图后取消：走自动消散的 showHUD，绝不弹出常驻不关闭的 Animated Toast', async () => {
  const prevBridge = getDeclarativeBridge()
  const toastCalls = []
  const hudCalls = []
  host.ipc.screenshots_scan = async () => []
  host.ipc.screen_capture_region = async () => ({ canceled: true })

  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand, host)
  try {
    setDeclarativeBridge({
      ...(getDeclarativeBridge() || {}),
      showToast: (opts) => {
        toastCalls.push(opts)
        return { id: 't1', update() {}, hide() {} }
      },
      showHUD: async (title) => {
        hudCalls.push(title)
      }
    })
    await tick(20)
    const regionBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'capture-region')
    assert.ok(regionBtn, '工作台必须包含 capture-region 按钮')
    regionBtn.onAction()
    await tick(30)

    assert.equal(toastCalls.some((item) => item?.style === 'ANIMATED'), false, '取消截图禁止触发常驻转圈的 Animated Toast')
    assert.equal(toastCalls.length, 0, '取消截图不应弹出残留 Toast')
    assert.equal(hudCalls.length, 1, '取消截图应通过自动消散的 showHUD 提示用户')
    assert.match(String(hudCalls[0]), /已取消|cancel/i)
  } finally {
    view.unmount()
    setDeclarativeBridge(prevBridge)
  }
})
