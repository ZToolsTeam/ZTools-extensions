import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CAPTURE_PIN_PARAMS,
  CLIPBOARD_UNAVAILABLE,
  captureAndPin,
  captureCopy,
  pinClipboardImage,
  closeAllPins,
  isPermissionError
} from '../dist/pinshot.js'

function makeEnv(overrides = {}) {
  const calls = { capture: [], pin: [], clipboard: 0, close: 0 }
  const base = {
    captureRegion: async () => null,
    pinImage: async () => ({ pinId: 'pin-1', width: 320, height: 200 }),
    readClipboardImage: async () => null,
    closePinnedImages: async () => 0,
    ...overrides
  }
  const env = {
    captureRegion: async (params) => {
      calls.capture.push(params)
      return base.captureRegion(params)
    },
    pinImage: async (options) => {
      calls.pin.push(options)
      return base.pinImage(options)
    },
    readClipboardImage: async () => {
      calls.clipboard += 1
      return base.readClipboardImage()
    },
    closePinnedImages: async () => {
      calls.close += 1
      return base.closePinnedImages()
    }
  }
  return { env, calls }
}

test('captureAndPin：用户点工具栏「贴图」时宿主已完成贴图，不再重复贴', async () => {
  const { env, calls } = makeEnv({
    captureRegion: async () => ({ action: 'pin', pinned: true, pinId: 'host-pin', width: 800, height: 600, path: 'C:/shots/a.png' })
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'pinned')
  assert.equal(result.byHost, true)
  assert.equal(result.pinId, 'host-pin')
  assert.equal(result.width, 800)
  assert.equal(calls.pin.length, 0)
})

test('captureAndPin：回车确认后自动用 dataUrl 贴图，并沿用选区位置', async () => {
  const rect = { x: 100, y: 200, width: 320, height: 200 }
  const { env, calls } = makeEnv({
    captureRegion: async () => ({ action: 'confirm', dataUrl: 'data:image/png;base64,AAAA', rect, width: 320, height: 200 })
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'pinned')
  assert.equal(result.byHost, false)
  assert.equal(result.width, 320)
  assert.deepEqual(calls.pin[0], { dataUrl: 'data:image/png;base64,AAAA', rect })
})

test('captureAndPin：截图请求参数不复制到剪贴板，也不自动落盘，但会拿回 dataUrl', async () => {
  const { env, calls } = makeEnv({ captureRegion: async () => null })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'canceled')
  const params = calls.capture[0]
  assert.equal(params.showToolbar, true)
  assert.equal(params.allowAnnotate, true)
  assert.equal(params.allowPin, true)
  assert.equal(params.copyToClipboard, false)
  assert.equal(params.saveToFile, false)
  assert.equal(params.returnDataUrl, true)
  assert.equal(params.restoreWindow, false)
  assert.equal(CAPTURE_PIN_PARAMS.copyToClipboard, false)
})

test('captureAndPin：OCR 与另存为不会被强行贴图', async () => {
  const ocrEnv = makeEnv({ captureRegion: async () => ({ action: 'ocr', ocrText: 'hello' }) }).env
  const ocr = await captureAndPin(ocrEnv)
  assert.equal(ocr.status, 'ocr')
  assert.equal(ocr.text, 'hello')

  const saveEnv = makeEnv({ captureRegion: async () => ({ action: 'save-as', savedAsPath: 'D:/x.png' }) }).env
  const saved = await captureAndPin(saveEnv)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.path, 'D:/x.png')
})

test('captureAndPin：没有 dataUrl 时给出错误而不是假装成功', async () => {
  const { env } = makeEnv({ captureRegion: async () => ({ action: 'confirm' }) })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'error')
  assert.equal(result.error, 'NO_IMAGE_DATA')
})

test('captureAndPin：宿主报错（含权限）被如实返回', async () => {
  const { env } = makeEnv({
    captureRegion: async () => {
      throw new Error('PERMISSION_DENIED: screen')
    }
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'error')
  assert.equal(result.permission, true)
  assert.equal(isPermissionError(result.error), true)
})

test('captureAndPin：兼容 { data: {...} } 的 IPC 包装', async () => {
  const { env } = makeEnv({
    captureRegion: async () => ({ success: true, data: { action: 'pin', pinned: true, pinId: 'p2' } })
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'pinned')
  assert.equal(result.pinId, 'p2')
})

test('captureCopy：保存后返回路径与复制状态，不贴图', async () => {
  const { env, calls } = makeEnv({
    captureRegion: async () => ({ action: 'save', path: 'C:/shots/b.png', savedAsPath: '', copied: true })
  })
  const result = await captureCopy(env)
  assert.equal(result.status, 'copied')
  assert.equal(result.copied, true)
  assert.equal(calls.capture[0].returnDataUrl, false)
  assert.equal(calls.pin.length, 0)
})

test('pinClipboardImage：优先使用 dataUrl', async () => {
  const { env, calls } = makeEnv({
    readClipboardImage: async () => ({ image: 'data:image/png;base64,BBBB', useTempFile: false })
  })
  const result = await pinClipboardImage(env)
  assert.equal(result.status, 'pinned')
  assert.deepEqual(calls.pin[0], { dataUrl: 'data:image/png;base64,BBBB' })
})

test('pinClipboardImage：大图走缓存文件路径', async () => {
  const { env, calls } = makeEnv({
    readClipboardImage: async () => ({ image: '', useTempFile: true, tempFile: 'C:/cache/clip.png' })
  })
  const result = await pinClipboardImage(env)
  assert.equal(result.status, 'pinned')
  assert.deepEqual(calls.pin[0], { path: 'C:/cache/clip.png' })
})

test('pinClipboardImage：剪贴板没有图片', async () => {
  const { env, calls } = makeEnv({ readClipboardImage: async () => ({ success: true, image: '', useTempFile: false }) })
  const result = await pinClipboardImage(env)
  assert.equal(result.status, 'empty')
  assert.equal(calls.pin.length, 0)
})

test('closeAllPins：返回关闭数量', async () => {
  const { env } = makeEnv({ closePinnedImages: async () => 3 })
  const result = await closeAllPins(env)
  assert.equal(result.status, 'closed')
  assert.equal(result.count, 3)
})

test('captureCopy：宿主回 copied:false 时不能报「已复制」，要区分「只保存未复制」', async () => {
  const { env } = makeEnv({
    captureRegion: async () => ({
      action: 'copy',
      path: 'C:/shots/c.png',
      copied: false,
      clipboardError: 'CLIPBOARD_BUSY: 剪贴板被占用'
    })
  })
  const result = await captureCopy(env)
  assert.equal(result.status, 'saved-only')
  assert.equal(result.path, 'C:/shots/c.png')
  assert.equal(result.reason, 'CLIPBOARD_BUSY: 剪贴板被占用')
})

test('captureCopy：copied:false 且没有 clipboardError 时回落到统一错误码', async () => {
  const { env } = makeEnv({ captureRegion: async () => ({ action: 'copy', path: 'C:/shots/d.png', copied: false }) })
  const result = await captureCopy(env)
  assert.equal(result.status, 'saved-only')
  assert.equal(result.reason, CLIPBOARD_UNAVAILABLE)
})

test('captureAndPin：OCR 失败要如实上报，不能提示「已识别文字并复制」', async () => {
  const { env } = makeEnv({ captureRegion: async () => ({ action: 'ocr', ocrError: 'OCR_ENGINE_MISSING' }) })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'error')
  assert.equal(result.error, 'OCR_ENGINE_MISSING')
  assert.equal(result.stage, 'ocr')
})

test('captureAndPin：OCR 成功但写剪贴板失败时上报复制失败', async () => {
  const { env } = makeEnv({
    captureRegion: async () => ({ action: 'ocr', ocrText: 'hello', copied: false, clipboardError: 'CLIPBOARD_BUSY' })
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'error')
  assert.equal(result.error, 'CLIPBOARD_BUSY')
  assert.equal(result.stage, 'clipboard-copy')
})

test('captureAndPin：OCR 空结果（copied:false）不能误报成复制失败', async () => {
  const { env } = makeEnv({
    captureRegion: async () => ({ action: 'ocr', ocrText: '', ocrEmpty: true, copied: false })
  })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'ocr')
  assert.equal(result.empty, true)
  assert.equal(result.text, '')
})

test('captureCopy：复制失败且没有落盘路径时直接走错误，不谎报已保存', async () => {
  const { env } = makeEnv({
    captureRegion: async () => ({ action: 'copy', path: '', copied: false, clipboardError: 'CLIPBOARD_BUSY' })
  })
  const result = await captureCopy(env)
  assert.equal(result.status, 'error')
  assert.equal(result.stage, 'clipboard-copy')
  assert.equal(result.error, 'CLIPBOARD_BUSY')
})

test('pinClipboardImage：读取剪贴板失败标为 clipboard-read，而不是复制失败', async () => {
  const { env } = makeEnv({
    readClipboardImage: async () => { throw new Error('READ_FAILED: clipboard unavailable') }
  })
  const result = await pinClipboardImage(env)
  assert.equal(result.status, 'error')
  assert.equal(result.stage, 'clipboard-read')
  assert.equal(result.error, 'READ_FAILED: clipboard unavailable')
})

test('captureAndPin：宿主回 ok:false 时是错误而不是「用户取消」', async () => {
  const { env } = makeEnv({ captureRegion: async () => ({ ok: false, error: 'PERMISSION_DENIED: screen' }) })
  const result = await captureAndPin(env)
  assert.equal(result.status, 'error')
  assert.equal(result.error, 'PERMISSION_DENIED: screen')
  assert.equal(result.permission, true)
})

test('captureCopy：success:false 带 data:{} 时不能误判为取消', async () => {
  const { env } = makeEnv({ captureRegion: async () => ({ success: false, error: 'CAPTURE_FAILED', data: {} }) })
  const result = await captureCopy(env)
  assert.equal(result.status, 'error')
  assert.equal(result.error, 'CAPTURE_FAILED')
})

test('isPermissionError：认识宿主的 PLUGIN_PERMISSION_REQUIRED 错误码', () => {
  assert.equal(isPermissionError('PLUGIN_PERMISSION_REQUIRED: screen'), true)
  assert.equal(isPermissionError({ code: 'PLUGIN_PERMISSION_REQUIRED' }), true)
})
