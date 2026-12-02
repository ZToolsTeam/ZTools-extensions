// 批量视频处理薄原语逻辑测试：覆盖探测、全参数转码、长任务取消、按需拉取引擎及旧宿主特性降级门禁
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as batchVideo from '../dist/logic.js'

setRuntimeLocale('zh-CN')

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function createHostStub(handlers = {}) {
  const calls = []
  const dispatch = async (method, params) => {
    calls.push({ method, params })
    if (typeof handlers[method] === 'function') {
      return await handlers[method](params)
    }
    if (method in handlers) {
      return handlers[method]
    }
    throw new Error(`CHANNEL_NOT_IMPLEMENTED: ${method}`)
  }
  const stub = { calls, transport: { call: dispatch } }
  for (const key of Object.keys(handlers)) {
    stub[key] = (params) => dispatch(key, params)
  }
  return stub
}

const callsOf = (host, method) => host.calls.filter((c) => c.method === method)

test('batch-video: plugin.json 移除 draft、声明 media.probe/media.transcode 且零 DLL/超时硬限制', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['media.probe', 'media.transcode'])
  assert.ok(manifest.permissions.includes('media.read'))
  assert.ok(manifest.permissions.includes('media.process'))
  assert.equal(manifest.minAppVersion, '1.3.0.0')
  assert.equal(manifest.draft, undefined)
  assert.equal(manifest.draftReason, undefined)
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((item) => item.id), ['windows-electron-any'])
  assert.equal('TRANSCODE_IPC_TIMEOUT_MS' in batchVideo, false)
})

test('batch-video: 探测能力并支持 tool_runtime_ensure 按需拉取视频引擎', async () => {
  const host = createHostStub({
    tool_runtime_capabilities: () => ({
      contractVersion: 1,
      platform: 'windows',
      domains: ['media'],
      capabilities: [
        { primitiveId: 'media.probe', domain: 'media', summary: '', ipcMethods: [], requiredPermissions: ['media.read'], status: 'needs_provisioning', optionalExtensions: [] },
        { primitiveId: 'media.transcode', domain: 'media', summary: '', ipcMethods: [], requiredPermissions: ['media.process'], status: 'needs_provisioning', optionalExtensions: ['geometry', 'speed'] }
      ]
    }),
    tool_runtime_ensure: ({ primitiveId }) => ({ primitiveId, status: 'ready', provisioned: true })
  })

  const cap = await batchVideo.probeVideoCapabilities(host)
  assert.equal(cap.overallStatus, 'needs_provisioning')
  assert.equal(cap.extensions.geometry, true)
  assert.equal(cap.extensions.speed, true)

  const ensured = await batchVideo.ensureVideoEngine(host)
  assert.equal(ensured.ok, true)
  assert.deepEqual(
    callsOf(host, 'tool_runtime_ensure').map((c) => c.params.primitiveId),
    ['media.probe', 'media.transcode']
  )
})

test('batch-video: 视频探测、全参数转码（含编码器/缩放/裁切/水印/geometry/speed）与取消', async () => {
  const host = createHostStub({
    filesystem_file_exists: () => false,
    tool_media_probe: () => ({
      items: [
        {
          displayName: 'clip.mov',
          container: 'mov',
          durationSec: 64.2,
          sizeBytes: 50_000_000,
          streams: [
            { index: 0, kind: 'video', codec: 'h264', width: 1920, height: 1080, frameRate: 30 },
            { index: 1, kind: 'audio', codec: 'aac', sampleRateHz: 48000, channels: 2 }
          ]
        }
      ]
    }),
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 18_000_000,
      durationMs: 4200,
      container: params.container
    }),
    tool_task_cancel: ({ taskId }) => ({ taskId, cancelled: true })
  })

  const probed = await batchVideo.probeVideoFiles(['D:\\Videos\\clip.mov'], host)
  assert.equal(probed.ok, true)
  assert.equal(probed.items[0].width, 1920)
  assert.equal(probed.items[0].height, 1080)

  const outcome = await batchVideo.processVideoFile(
    { path: 'D:\\Videos\\clip.mov' },
    {
      taskId: 'convert-video',
      format: 'mp4',
      videoCodec: 'hevc',
      videoBitrateKbps: 6000,
      frameRate: 30,
      scaleWidth: 1280,
      stripAudio: true,
      trimStartSec: 0,
      trimEndSec: 30,
      watermarkPath: 'D:\\Assets\\logo.png',
      watermarkPosition: 'top-right',
      rotate: 90,
      flip: 'horizontal',
      crop: { x: 10, y: 20, width: 800, height: 600 },
      speedFactor: 1.5
    },
    { geometry: true, speed: true },
    new Set(),
    '20261127120000',
    { taskId: 'vid_job_1', hostOverride: host }
  )
  assert.equal(outcome.status, 'done')
  assert.equal(outcome.outputBytes, 18_000_000)

  const sent = callsOf(host, 'tool_media_transcode_run')[0].params
  assert.equal(sent.videoCodec, 'hevc')
  assert.equal(sent.videoBitrateKbps, 6000)
  assert.equal(sent.frameRate, 30)
  assert.equal(sent.stripAudio, true)
  assert.deepEqual(sent.scale, { width: 1280, keepAspectRatio: true })
  assert.deepEqual(sent.trim, { startSec: 0, endSec: 30 })
  assert.deepEqual(sent.watermark, {
    imageSlot: { path: 'D:\\Assets\\logo.png' },
    position: 'top-right',
    opacity: 0.85,
    marginPx: 16
  })
  assert.equal(sent.rotate, 90)
  assert.equal(sent.flip, 'horizontal')
  assert.deepEqual(sent.crop, { x: 10, y: 20, width: 800, height: 600 })
  assert.equal(sent.speedFactor, 1.5)

  const cancelRes = await batchVideo.cancelVideoTask('vid_job_1', host)
  assert.equal(cancelRes.ok, true)
  assert.equal(cancelRes.cancelled, true)
})

test('batch-video 决策 7 降级: 旧宿主未上报 geometry 与 speed 时绝不发送 rotate/flip/crop/speedFactor', async () => {
  const host = createHostStub({
    filesystem_file_exists: () => false,
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 9_000_000,
      durationMs: 1500,
      container: params.container
    })
  })

  const outcome = await batchVideo.processVideoFile(
    { path: 'D:\\Videos\\legacy.mp4' },
    {
      taskId: 'convert-video',
      format: 'mp4',
      videoCodec: 'h264',
      rotate: 180,
      flip: 'vertical',
      crop: { x: 0, y: 0, width: 640, height: 360 },
      speedFactor: 2
    },
    { geometry: false, speed: false },
    new Set(),
    '20261127120000',
    { taskId: 'vid_legacy_1', hostOverride: host }
  )
  assert.equal(outcome.status, 'done')
  const sent = callsOf(host, 'tool_media_transcode_run')[0].params
  assert.equal(Object.hasOwn(sent, 'rotate'), false)
  assert.equal(Object.hasOwn(sent, 'flip'), false)
  assert.equal(Object.hasOwn(sent, 'crop'), false)
  assert.equal(Object.hasOwn(sent, 'speedFactor'), false)
  assert.equal(sent.videoCodec, 'h264')
})
