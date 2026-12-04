// 批量音频转换薄原语逻辑测试：覆盖能力探测、按需拉取、媒体探测、转码、取消与旧宿主特性降级门禁
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as batchAudio from '../dist/logic.js'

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

test('batch-audio: plugin.json 符合薄原语规范且零 DLL 声明', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['media.probe', 'media.transcode'])
  assert.ok(manifest.permissions.includes('media.read'))
  assert.ok(manifest.permissions.includes('media.process'))
  assert.equal(manifest.minAppVersion, '1.3.0.0')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((item) => item.id), ['windows-electron-any'])
})

test('batch-audio: 探测到 needs_provisioning 后通过 tool_runtime_ensure 拉取音频引擎', async () => {
  const host = createHostStub({
    tool_runtime_capabilities: () => ({
      contractVersion: 1,
      platform: 'windows',
      domains: ['media'],
      capabilities: [
        { primitiveId: 'media.probe', domain: 'media', summary: '', ipcMethods: [], requiredPermissions: ['media.read'], status: 'needs_provisioning', optionalExtensions: [] },
        { primitiveId: 'media.transcode', domain: 'media', summary: '', ipcMethods: [], requiredPermissions: ['media.process'], status: 'needs_provisioning', optionalExtensions: ['audio-filters', 'speed'] }
      ]
    }),
    tool_runtime_ensure: ({ primitiveId }) => ({ primitiveId, status: 'ready', provisioned: true })
  })

  const cap = await batchAudio.probeAudioCapabilities(host)
  assert.equal(cap.overallStatus, 'needs_provisioning')
  assert.equal(cap.extensions.audioFilters, true)
  assert.equal(cap.extensions.speed, true)

  const ensured = await batchAudio.ensureAudioEngine(host)
  assert.equal(ensured.ok, true)
  assert.equal(ensured.provisioned, true)
  assert.deepEqual(
    callsOf(host, 'tool_runtime_ensure').map((c) => c.params.primitiveId),
    ['media.probe', 'media.transcode']
  )
})

test('batch-audio: 单文件探测 tool_media_probe、完整扩展转码 tool_media_transcode_run 与取消 tool_task_cancel', async () => {
  const host = createHostStub({
    filesystem_file_exists: () => false,
    tool_media_probe: ({ inputs }) => ({
      items: inputs.map((slot) => ({
        displayName: 'song.wav',
        container: 'wav',
        durationSec: 185.5,
        sizeBytes: 12_345_678,
        bitrateBps: 1_411_200,
        streams: [{ index: 0, kind: 'audio', codec: 'pcm_s16le', sampleRateHz: 44100, channels: 2 }]
      }))
    }),
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 4_567_890,
      durationMs: 2100,
      container: params.container
    }),
    tool_task_cancel: ({ taskId }) => ({ taskId, cancelled: true })
  })

  const probed = await batchAudio.probeAudioFiles(['D:\\Music\\song.wav'], host)
  assert.equal(probed.ok, true)
  assert.equal(probed.items[0].durationSec, 185.5)
  assert.equal(probed.items[0].sampleRateHz, 44100)
  assert.equal(probed.items[0].channels, 2)

  const outcome = await batchAudio.transcodeAudioFile(
    { path: 'D:\\Music\\song.wav', probe: probed.items[0] },
    {
      container: 'mp3',
      audioBitrateKbps: 320,
      audioSampleRateHz: 48000,
      audioChannels: 2,
      audioGainDb: 3,
      fadeSec: 2,
      speedFactor: 1.25
    },
    { audioFilters: true, speed: true },
    new Set(),
    { taskId: 'aud_task_1', hostOverride: host }
  )
  assert.equal(outcome.status, 'done')
  assert.equal(outcome.outputBytes, 4_567_890)
  const sent = callsOf(host, 'tool_media_transcode_run')[0].params
  assert.equal(sent.audioGainDb, 3)
  assert.deepEqual(sent.audioFade, { fadeInSec: 2, fadeOutSec: 2, totalDurationSec: 185.5 })
  assert.equal(sent.speedFactor, 1.25)

  const cancelled = await batchAudio.cancelAudioTask('aud_task_1', host)
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.cancelled, true)
  assert.equal(callsOf(host, 'tool_task_cancel')[0].params.taskId, 'aud_task_1')
})

test('batch-audio 决策 7 降级: 旧宿主未上报 audio-filters 与 speed 时绝不发送任何新字段', async () => {
  const host = createHostStub({
    filesystem_file_exists: () => false,
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 1_234_567,
      durationMs: 900,
      container: params.container
    })
  })

  const outcome = await batchAudio.transcodeAudioFile(
    { path: 'D:\\Music\\legacy.wav' },
    {
      container: 'flac',
      audioSampleRateHz: 44100,
      audioGainDb: 6,
      fadeSec: 3,
      speedFactor: 1.5
    },
    { audioFilters: false, speed: false },
    new Set(),
    { taskId: 'aud_legacy_1', hostOverride: host }
  )
  assert.equal(outcome.status, 'done')
  const sent = callsOf(host, 'tool_media_transcode_run')[0].params
  assert.equal(Object.hasOwn(sent, 'audioGainDb'), false, '旧宿主绝不能收到 audioGainDb')
  assert.equal(Object.hasOwn(sent, 'audioFade'), false, '旧宿主绝不能收到 audioFade')
  assert.equal(Object.hasOwn(sent, 'speedFactor'), false, '旧宿主绝不能收到 speedFactor')
  assert.equal(sent.container, 'flac')
  assert.equal(sent.audioCodec, 'flac')
})

test('batch-audio: PERMISSION_DENIED 立即短路停止重名探测循环，未授权父目录跳过预探测，自定义输出目录正常探测', async () => {
  // 1. 遇到 PERMISSION_DENIED 时只发 1 次 filesystem_file_exists 即短路（包括时间戳分支和同目录后续文件均不再重复调用）
  const deniedHost = createHostStub({
    filesystem_file_exists: () => ({
      success: false,
      errorCode: 'PERMISSION_DENIED',
      error: 'Path is not authorized'
    }),
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 1024,
      durationMs: 100,
      container: params.container
    })
  })
  const batchRes = await batchAudio.processAudioBatch(
    [
      { id: 'a1', name: 'one.wav', path: 'D:\\UnauthAudio\\one.wav', parentDir: 'D:\\UnauthAudio', extension: '.wav', sizeBytes: 100 },
      { id: 'a2', name: 'two.wav', path: 'D:\\UnauthAudio\\two.wav', parentDir: 'D:\\UnauthAudio', extension: '.wav', sizeBytes: 100 }
    ],
    { container: 'mp3' },
    { audioFilters: false, speed: false },
    { hostOverride: deniedHost }
  )
  assert.equal(batchRes.completed, 2)
  assert.equal(callsOf(deniedHost, 'filesystem_file_exists').length, 1, 'PERMISSION_DENIED 后应立即短路同目录所有后续探测')

  // 2. 传入 authorizedOutputDirs: [] 且未选自定义输出目录时，跳过对未授权父目录的预探测（0 次调用）
  const skipHost = createHostStub({
    filesystem_file_exists: () => {
      throw new Error('不应探测未授权父目录')
    },
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 2048,
      durationMs: 100,
      container: params.container
    })
  })
  const skipRes = await batchAudio.processAudioBatch(
    [{ id: 'a3', name: 'solo.wav', path: 'D:\\SingleAudio\\solo.wav', parentDir: 'D:\\SingleAudio', extension: '.wav', sizeBytes: 100 }],
    { container: 'mp3' },
    { audioFilters: false, speed: false },
    { hostOverride: skipHost, authorizedOutputDirs: [] }
  )
  assert.equal(skipRes.completed, 1)
  assert.equal(callsOf(skipHost, 'filesystem_file_exists').length, 0)

  // 3. 指定自定义输出目录时正常执行重名避让探测
  const existing = new Set(['d:\\outaudio\\solo_audio.mp3'])
  const customHost = createHostStub({
    filesystem_file_exists: ({ path: p }) => existing.has(p.toLowerCase()),
    tool_media_transcode_run: (params) => ({
      taskId: params.taskId,
      outputBytes: 2048,
      durationMs: 100,
      container: params.container
    })
  })
  const customRes = await batchAudio.processAudioBatch(
    [{ id: 'a4', name: 'solo.wav', path: 'D:\\SingleAudio\\solo.wav', parentDir: 'D:\\SingleAudio', extension: '.wav', sizeBytes: 100 }],
    { container: 'mp3', outputDir: 'D:\\OutAudio' },
    { audioFilters: false, speed: false },
    { hostOverride: customHost, authorizedOutputDirs: [] }
  )
  assert.equal(customRes.completed, 1)
  assert.equal(customRes.outputs[0], 'D:\\OutAudio\\solo_audio_2.mp3')
  assert.ok(callsOf(customHost, 'filesystem_file_exists').length >= 2)
})
