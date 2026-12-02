// 公开视频下载薄原语逻辑测试：覆盖能力探测、流媒体解析、轨道选择下载、音频导出、取消、解析失败如实报错与合规检查
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalStorage, setRuntimeLocale } from '@ztools/declarative-ui'
import * as videoDownloader from '../dist/logic.js'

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

test('video-downloader: plugin.json 符合 download.stream 规范，零 dllloader/draft/去水印', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8')
  const manifest = JSON.parse(raw)
  assert.deepEqual(manifest.requiredCapabilities, ['download.stream'])
  assert.equal(manifest.minAppVersion, '1.3.0.0')
  assert.equal(manifest.draft, undefined)
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((item) => item.id), ['windows-electron-any'])
  assert.ok(manifest.permissions.includes('network'))
  assert.ok(manifest.permissions.includes('dialog'))
  assert.ok(manifest.permissions.includes('clipboard'))
  assert.doesNotMatch(raw, /dllloader|VideoDownloaderPlugin|去水印/i)
})

test('video-downloader: 能力探测识别 needs_provisioning 与 browser-sniff 标识位，并支持 tool_runtime_ensure', async () => {
  const host = createHostStub({
    tool_runtime_capabilities: () => ({
      contractVersion: 1,
      platform: 'windows',
      domains: ['download'],
      capabilities: [
        {
          primitiveId: 'download.stream',
          domain: 'download',
          summary: 'Public stream probe & download',
          ipcMethods: ['tool_download_stream_probe', 'tool_download_stream_run'],
          requiredPermissions: ['network'],
          status: 'needs_provisioning',
          optionalExtensions: ['browser-sniff']
        }
      ]
    }),
    tool_runtime_ensure: ({ primitiveId }) => ({ primitiveId, status: 'ready', provisioned: true })
  })

  const cap = await videoDownloader.probeStreamCapability(host)
  assert.equal(cap.status, 'needs_provisioning')
  assert.equal(cap.supportsBrowserSniff, true)

  const ensured = await videoDownloader.ensureStreamEngine(host)
  assert.equal(ensured.ok, true)
  assert.equal(ensured.data.provisioned, true)
  assert.equal(callsOf(host, 'tool_runtime_ensure')[0].params.primitiveId, 'download.stream')
})

test('video-downloader: 流媒体解析、轨道下载（容器+限速）、仅音频导出与任务取消', async () => {
  const host = createHostStub({
    tool_download_stream_probe: ({ url }) => ({
      title: 'ZTools 公开演示视频',
      uploader: 'ZTools Channel',
      thumbnail: 'https://cdn.example.com/thumb.jpg',
      webpageUrl: url,
      durationSec: 185,
      tracks: [
        { trackId: '137', kind: 'video', container: 'mp4', qualityLabel: '1080p', width: 1920, height: 1080, frameRate: 60, sizeBytes: 42_000_000 },
        { trackId: '140', kind: 'audio', container: 'm4a', qualityLabel: '128k', bitrateKbps: 128, sizeBytes: 3_000_000 }
      ]
    }),
    tool_download_stream_run: (params) => ({
      taskId: params.taskId,
      outputFileName: params.preferAudioOnly ? `demo.${params.audioFormat}` : `demo.${params.mergeContainer || 'mp4'}`,
      outputBytes: params.preferAudioOnly ? 3_200_000 : 45_000_000,
      durationMs: 3200
    }),
    tool_task_cancel: ({ taskId }) => ({ taskId, cancelled: true })
  })

  const probed = await videoDownloader.probeVideoStream('https://example.com/watch?v=demo123', {}, host)
  assert.equal(probed.ok, true)
  assert.equal(probed.data.title, 'ZTools 公开演示视频')
  assert.equal(probed.data.thumbnail, 'https://cdn.example.com/thumb.jpg')
  assert.equal(probed.data.durationSec, 185)
  assert.equal(probed.data.tracks.length, 2)

  // 视频指定轨道 + MKV 合并 + 限速下载
  const videoRun = await videoDownloader.runVideoStreamDownload(
    {
      taskId: 'stream_v1',
      url: 'https://example.com/watch?v=demo123',
      outputDir: 'D:\\Videos',
      trackId: '137',
      mergeContainer: 'mkv',
      maxRateBytesPerSec: 5 * 1024 * 1024,
      overwrite: true
    },
    host
  )
  assert.equal(videoRun.ok, true)
  assert.equal(videoRun.data.outputFileName, 'demo.mkv')
  assert.equal(videoRun.data.outputPath, 'D:\\Videos\\demo.mkv')
  assert.deepEqual(callsOf(host, 'tool_download_stream_run')[0].params, {
    taskId: 'stream_v1',
    url: 'https://example.com/watch?v=demo123',
    outputDir: { path: 'D:\\Videos' },
    trackId: '137',
    mergeContainer: 'mkv',
    maxRateBytesPerSec: 5 * 1024 * 1024,
    overwrite: true
  })

  // 仅音频导出 FLAC
  const audioRun = await videoDownloader.runVideoStreamDownload(
    {
      taskId: 'stream_a1',
      url: 'https://example.com/watch?v=demo123',
      outputDir: 'D:\\Videos',
      preferAudioOnly: true,
      audioFormat: 'flac'
    },
    host
  )
  assert.equal(audioRun.ok, true)
  assert.equal(audioRun.data.outputFileName, 'demo.flac')
  assert.equal(callsOf(host, 'tool_download_stream_run')[1].params.preferAudioOnly, true)
  assert.equal(callsOf(host, 'tool_download_stream_run')[1].params.audioFormat, 'flac')

  // 取消任务
  const cancelRes = await videoDownloader.cancelVideoStreamTask('stream_v1', host)
  assert.equal(cancelRes.ok, true)
  assert.equal(cancelRes.data.cancelled, true)
  assert.equal(callsOf(host, 'tool_task_cancel')[0].params.taskId, 'stream_v1')
})

test('video-downloader: 解析失败与无宿主环境均如实报错，绝不假成功', async () => {
  const failHost = createHostStub({
    tool_download_stream_probe: () => {
      throw Object.assign(new Error('目标链接不可访问或需要权限'), { code: 'TOOL_EXECUTION_FAILED' })
    }
  })

  const failedProbe = await videoDownloader.probeVideoStream('https://example.com/private', {}, failHost)
  assert.equal(failedProbe.ok, false)
  assert.match(failedProbe.message, /解析公开视频链接失败.*目标链接不可访问/)

  const noHostProbe = await videoDownloader.probeVideoStream('https://example.com/public')
  assert.equal(noHostProbe.ok, false)
  assert.equal(noHostProbe.errorCode, 'HOST_REQUIRED')

  await LocalStorage.clear()
  await videoDownloader.saveStreamHistory([
    {
      id: 'stream_hist_1',
      title: '演示视频',
      url: 'https://example.com/v/1',
      outputDir: 'D:\\Videos',
      outputFileName: 'demo.mp4',
      outputPath: 'D:\\Videos\\demo.mp4',
      outputBytes: 10_000,
      durationMs: 1200,
      audioOnly: false,
      createdAt: 1000
    }
  ])
  const loaded = await videoDownloader.loadStreamHistory()
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].outputPath, 'D:\\Videos\\demo.mp4')
  await LocalStorage.clear()
})
