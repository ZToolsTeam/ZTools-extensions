import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, * as record from '../dist/index.js'

setRuntimeLocale('zh-CN')

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const host = createHost()
const views = []
const open = async () => {
  const view = await mount(Command)
  views.push(view)
  await tick(10)
  return view
}

test.beforeEach(() => {
  host.reset()
  record.resetRecordRuntimeState()
})

test.afterEach(() => {
  while (views.length) views.pop().unmount()
})

const VIDEOS = 'D:\\Videos'
const SAVE_DIR = 'D:\\Videos\\ZTools_Recordings'
const hostError = (message, code = 'INTERNAL_ERROR') => Object.assign(new Error(message), { code })

function makeCapabilitiesSnapshot({
  captureStatus = 'ready',
  probeStatus = 'ready',
  transcodeStatus = 'ready',
  transcodeExtensions = ['geometry', 'speed', 'audio-filters']
} = {}) {
  return {
    contractVersion: 1,
    platform: 'windows',
    domains: ['media'],
    capabilities: [
      {
        primitiveId: 'media.capture',
        domain: 'media',
        summary: 'Capture screen or window',
        ipcMethods: ['tool_media_capture_sources', 'tool_media_capture_start', 'tool_media_capture_stop', 'tool_media_capture_status'],
        requiredPermissions: ['screen', 'media.process'],
        status: captureStatus,
        optionalExtensions: []
      },
      {
        primitiveId: 'media.probe',
        domain: 'media',
        summary: 'Probe media streams',
        ipcMethods: ['tool_media_probe'],
        requiredPermissions: ['media.read'],
        status: probeStatus,
        optionalExtensions: []
      },
      {
        primitiveId: 'media.transcode',
        domain: 'media',
        summary: 'Transcode media files',
        ipcMethods: ['tool_media_transcode_run'],
        requiredPermissions: ['media.process'],
        status: transcodeStatus,
        optionalExtensions: transcodeExtensions
      }
    ]
  }
}

function installRecordHost({
  folderExists = true,
  files = [],
  sources = [
    { id: 'screen:1:0', name: '主显示器', kind: 'screen', width: 2560, height: 1440, scaleFactor: 1.5 },
    { id: 'window:42:0', name: 'Visual Studio Code', kind: 'window', width: 1600, height: 900, scaleFactor: 1.5 }
  ],
  capabilities = makeCapabilitiesSnapshot(),
  startError = null,
  stopError = null,
  statusError = null,
  sessions: initialSessions = []
} = {}) {
  const sessions = new Map(initialSessions.map((s) => [s.sessionId || s.id, s]))
  const calls = []
  let seq = 0

  host.ipc.system_get_path = ({ name }) => {
    if (name !== 'videos') throw hostError(`未模拟 ${name}`)
    return { path: VIDEOS }
  }
  host.ipc.filesystem_get_directory_contents = ({ path: dir }) => {
    if (dir !== VIDEOS) throw hostError('路径未授权', 'PERMISSION_DENIED')
    return {
      success: true,
      files: folderExists ? [{ name: 'ZTools_Recordings', size: 0, isDirectory: true }] : []
    }
  }
  host.ipc.system_search_files = ({ query }) => {
    if (query !== `dir:${SAVE_DIR}` || !folderExists) throw hostError('目录读取失败')
    return { files, total_matches: files.length }
  }
  host.ipc.tool_runtime_capabilities = () => {
    calls.push({ method: 'tool_runtime_capabilities', params: {} })
    return { success: true, data: capabilities }
  }
  host.ipc.tool_runtime_ensure = (params) => {
    calls.push({ method: 'tool_runtime_ensure', params })
    return { success: true, data: { primitiveId: params.primitiveId, status: 'ready', provisioned: true } }
  }
  host.ipc.tool_media_capture_sources = (params) => {
    calls.push({ method: 'tool_media_capture_sources', params })
    assert.equal(params.includeScreens, true)
    assert.equal(params.includeWindows, true)
    return { success: true, data: { sources } }
  }
  host.ipc.tool_media_capture_status = (params) => {
    calls.push({ method: 'tool_media_capture_status', params })
    if (statusError) throw hostError(statusError)
    return { success: true, data: { sessions: [...sessions.values()] } }
  }
  host.ipc.tool_media_capture_start = (params) => {
    calls.push({ method: 'tool_media_capture_start', params })
    if (startError) return { success: false, error: { code: 'CAPTURE_FAILED', message: startError } }
    const taskId = params.taskId || `cap-${++seq}`
    const outputPath = params.output?.path || `${SAVE_DIR}\\rec_${seq}.${params.container}`
    sessions.set(taskId, {
      taskId,
      state: 'recording',
      mode: params.mode,
      durationMs: 0,
      bytesWritten: 0,
      outputPath,
      startedAt: 1700000000000
    })
    return { success: true, data: { taskId, state: 'recording', startedAt: 1700000000000 } }
  }
  host.ipc.tool_media_capture_stop = (params) => {
    calls.push({ method: 'tool_media_capture_stop', params })
    assert.equal(typeof params.taskId, 'string')
    const active = sessions.get(params.taskId)
    if (!active) return { success: false, error: { code: 'NO_ACTIVE_SESSION', message: '当前没有正在进行的录制' } }
    sessions.delete(active.taskId)
    if (stopError) return { success: false, error: { code: 'STOP_FAILED', message: stopError } }
    return {
      success: true,
      data: { taskId: active.taskId, outputBytes: 4096, durationMs: 8500, container: 'mp4' }
    }
  }
  host.ipc.tool_task_cancel = (params) => {
    calls.push({ method: 'tool_task_cancel', params })
    for (const [k, s] of sessions.entries()) {
      if (s.taskId === params.taskId || k === params.taskId) sessions.delete(k)
    }
    return { success: true, data: { taskId: params.taskId, cancelled: true } }
  }
  host.ipc.tool_media_probe = (params) => {
    calls.push({ method: 'tool_media_probe', params })
    return {
      success: true,
      data: {
        items: [
          {
            displayName: 'demo.mp4',
            container: 'mp4',
            durationSec: 12.5,
            sizeBytes: 102400,
            streams: [
              { index: 0, kind: 'video', codec: 'h264', width: 1920, height: 1080, frameRate: 60 },
              { index: 1, kind: 'audio', codec: 'aac', sampleRateHz: 48000, channels: 2 }
            ]
          }
        ]
      }
    }
  }
  host.ipc.tool_media_transcode_run = (params) => {
    calls.push({ method: 'tool_media_transcode_run', params })
    return {
      success: true,
      data: { taskId: params.taskId, outputBytes: 51200, durationMs: 1200, container: params.container }
    }
  }
  return { calls, sessions }
}

test('record: 清单与源码彻底去 DLL 化，声明薄原语能力且一期仅 Windows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['media.capture', 'media.probe', 'media.transcode'])
  assert.equal(manifest.minAppVersion, '1.3.1.0')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  for (const perm of ['screen', 'media.read', 'media.process', 'dialog', 'fs']) {
    assert.ok(manifest.permissions.includes(perm), `missing permission ${perm}`)
  }
  const logicSource = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSource.includes('dllplugin_call'), false)
  assert.equal(logicSource.includes('RecordPlugin'), false)
})

test('record: 三模式（全屏 / 窗口 / 区域选区含 scaleFactor）精准透传 sourceId 与 region，零全屏偷换', async () => {
  const { calls } = installRecordHost()

  // 1. 全屏模式（含系统音频回采 + 麦克风）
  const fullRes = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:1:0',
    fps: '60',
    format: 'mp4',
    includeSystemAudio: true,
    includeMicrophone: true,
    saveDir: SAVE_DIR
  })
  assert.equal(fullRes.ok, true)
  const fullCall = calls.find((c) => c.method === 'tool_media_capture_start')
  assert.equal(fullCall.params.mode, 'fullscreen')
  assert.equal(fullCall.params.sourceId, 'screen:1:0')
  assert.equal(fullCall.params.includeSystemAudio, true)
  assert.equal(fullCall.params.includeMicrophone, true)
  assert.equal(fullCall.params.region, undefined)

  const stopFull = await record.stopScreenRecording()
  assert.equal(stopFull.ok, true)
  assert.equal(stopFull.sizeBytes, 4096)

  // 2. 指定窗口模式（导出 WebM）
  const winRes = await record.startScreenRecording({
    mode: 'window',
    sourceId: 'window:42:0',
    fps: '30',
    format: 'webm',
    includeSystemAudio: true,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(winRes.ok, true)
  const winCall = calls.filter((c) => c.method === 'tool_media_capture_start')[1]
  assert.equal(winCall.params.mode, 'window')
  assert.equal(winCall.params.sourceId, 'window:42:0')
  assert.equal(winCall.params.container, 'webm')
  assert.equal(winCall.params.frameRate, 30)
  assert.equal(winCall.params.includeMicrophone, false)
  await record.stopScreenRecording()

  // 3. 区域选区模式（允许 x=0, y=0，精准透传 scaleFactor，导出 GIF）
  const parsedRegion = record.parseRegionInput('0,0,1280,720', 1.5)
  assert.deepEqual(parsedRegion, { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1.5 })
  const regRes = await record.startScreenRecording({
    mode: 'region',
    sourceId: 'screen:1:0',
    region: parsedRegion,
    fps: '15',
    format: 'gif',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(regRes.ok, true)
  const regCall = calls.filter((c) => c.method === 'tool_media_capture_start')[2]
  assert.equal(regCall.params.mode, 'region')
  assert.equal(regCall.params.sourceId, 'screen:1:0')
  assert.deepEqual(regCall.params.region, { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1.5 })

  // 4. 取消任务透传 tool_task_cancel
  const cancelRes = await record.cancelActiveRecordTask()
  assert.equal(cancelRes.ok, true)
  assert.equal(cancelRes.cancelled, true)
  assert.ok(calls.some((c) => c.method === 'tool_task_cancel' && c.params.taskId === regRes.taskId))
})

test('record: 后期探测与二次转码裁切调用 tool_media_probe / tool_media_transcode_run 且不覆盖原文件', async () => {
  const { calls } = installRecordHost()
  const inputPath = `${SAVE_DIR}\\clip.webm`

  const probe = await record.probeRecordedMedia(inputPath)
  assert.equal(probe.ok, true)
  assert.equal(probe.width, 1920)
  assert.equal(probe.height, 1080)
  assert.equal(probe.videoCodec, 'h264')
  assert.equal(probe.durationSec, 12.5)

  const caps = makeCapabilitiesSnapshot({ transcodeExtensions: ['geometry', 'speed'] })
  const trans = await record.transcodeRecording({
    inputPath,
    container: 'mp4',
    trimStartSec: 0,
    trimDurationSec: 5,
    crop: { x: 0, y: 0, width: 1280, height: 720 },
    speedFactor: 1.5,
    capabilities: caps
  })
  assert.equal(trans.ok, true)
  assert.notEqual(trans.outputPath, inputPath)
  const transCall = calls.find((c) => c.method === 'tool_media_transcode_run')
  assert.equal(transCall.params.overwrite, false)
  assert.deepEqual(transCall.params.input, { path: inputPath })
  assert.deepEqual(transCall.params.trim, { startSec: 0, durationSec: 5 })
  assert.deepEqual(transCall.params.crop, { x: 0, y: 0, width: 1280, height: 720 })
  assert.equal(transCall.params.speedFactor, 1.5)
})

test('record: 引擎按需下载引导与无宿主环境明确报错', async () => {
  const { calls } = installRecordHost({
    capabilities: makeCapabilitiesSnapshot({ captureStatus: 'needs_provisioning', transcodeStatus: 'needs_provisioning' })
  })
  const ws = await record.fetchRecordWorkspace()
  assert.equal(ws.captureStatus, 'needs_provisioning')

  const ensured = await record.ensureRecordEngines()
  assert.equal(ensured.ok, true)
  assert.deepEqual(
    calls.filter((c) => c.method === 'tool_runtime_ensure').map((c) => c.params.primitiveId),
    ['media.capture', 'media.probe', 'media.transcode']
  )

  // 无宿主通道时开始录制如实报错，不假装成功
  host.reset()
  const noHostStart = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:1:0',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(noHostStart.ok, false)
  assert.ok(noHostStart.error)
})

test('record: 渲染视图挂载并支持查看采集源与录制状态', async () => {
  installRecordHost({
    files: [{ name: 'rec_1.webm', path: `${SAVE_DIR}\\rec_1.webm`, is_dir: false, size: 8192, mtime: 1700000000000 }]
  })
  const view = await open()
  assert.ok(view.tree)
  assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
})

test('record: listRecordingFiles 传 mtime-desc 且安全解析空数值，空 saveDir 被拦截，stop 失败保留 activeTaskId', async () => {
  installRecordHost()
  let searchParams = null
  host.ipc.system_search_files = (params) => {
    searchParams = params
    return {
      files: [
        { name: 'null_size.mp4', path: `${SAVE_DIR}\\null_size.mp4`, is_dir: false, size: null, mtime: 1700000000000 },
        { name: 'empty_size.mp4', path: `${SAVE_DIR}\\empty_size.mp4`, is_dir: false, size: '', mtime: 1700000001000 },
        { name: 'zero_size.mp4', path: `${SAVE_DIR}\\zero_size.mp4`, is_dir: false, size: 0, mtime: 1700000002000 }
      ],
      total_matches: 3
    }
  }
  const listing = await record.listRecordingFiles(SAVE_DIR, VIDEOS)
  assert.equal(searchParams.sortBy, 'mtime-desc')
  assert.equal(listing.files.find((f) => f.name === 'null_size.mp4').sizeBytes, null)
  assert.equal(listing.files.find((f) => f.name === 'empty_size.mp4').sizeBytes, null)
  assert.equal(listing.files.find((f) => f.name === 'zero_size.mp4').sizeBytes, 0)

  // probeRecordedMedia 对 null / "" 返回 null 而非 0
  host.ipc.tool_media_probe = () => ({
    success: true,
    data: { items: [{ container: 'mp4', durationSec: null, sizeBytes: '', streams: [] }] }
  })
  const probe = await record.probeRecordedMedia(`${SAVE_DIR}\\null_size.mp4`)
  assert.equal(probe.ok, true)
  assert.equal(probe.durationSec, null)
  assert.equal(probe.sizeBytes, null)

  // 空 saveDir 拦截，不生成相对路径
  const emptyDirRes = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:1:0',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: '   '
  })
  assert.equal(emptyDirRes.ok, false)
  assert.equal(emptyDirRes.error, 'MISSING_SAVE_DIR')

  // stopScreenRecording 失败时保留 activeTaskId 以便重试或取消
  installRecordHost({ stopError: '编码器繁忙' })
  const started = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:1:0',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(started.ok, true)
  assert.equal(record.getActiveTaskId(), started.taskId)
  const failedStop = await record.stopScreenRecording()
  assert.equal(failedStop.ok, false)
  assert.equal(record.getActiveTaskId(), started.taskId, '停止失败后必须保留 activeTaskId 以便重试或取消')
})

test('record: 框选录制区域调用 screen_select_region，成功切 region 并回填坐标与 DPI，取消静默提示', async () => {
  installRecordHost()
  let selectParams = null
  host.ipc.screen_select_region = (params) => {
    selectParams = params
    return { ok: true, rect: { x: 100, y: 200, width: 800, height: 600 }, scaleFactor: 1.5, displayId: '1' }
  }

  const res = await record.selectRecordRegion()
  assert.equal(res.ok, true)
  assert.deepEqual(selectParams, { restoreWindow: true })
  assert.deepEqual(res.region, { x: 100, y: 200, width: 800, height: 600, scaleFactor: 1.5 })

  // UI 点击「框选录制区域」按钮自动切 region 并回填字段
  const view = await open()
  const fb = view.tree().props.filterBar
  const fbActions = fb?.props?.actions ?? fb?.actions ?? []
  const selectBtn = fbActions.find((a) => a.id === 'select-record-region')
  assert.ok(selectBtn, '工具栏应包含框选录制区域按钮')
  selectBtn.onAction()
  await tick(15)
  const fields = view.tree().props.workbenchPanel.fields
  assert.equal(fields.find((f) => f.id === 'wb-rec-mode').value, 'region')
  assert.equal(fields.find((f) => f.id === 'wb-rec-region').value, '100,200,800,600')
  assert.equal(fields.find((f) => f.id === 'wb-rec-scale').value, '1.5')
  assert.match(host.lastToast().message, /800×600/)

  // 用户取消框选时不报错，静默提示已取消
  host.ipc.screen_select_region = () => ({ ok: true, canceled: true })
  const canceled = await record.selectRecordRegion()
  assert.equal(canceled.ok, false)
  assert.equal(canceled.canceled, true)
  selectBtn.onAction()
  await tick(15)
  assert.match(host.lastToast().title, /已取消/)
})

test('record: listRecordingFiles 每次主动调用 system_get_path(videos) 续签授权；持续 PERMISSION_DENIED 时明确报错不吞错', async () => {
  installRecordHost({
    files: [{ name: 'after_renew.mp4', path: `${SAVE_DIR}\\after_renew.mp4`, is_dir: false, size: 4096, mtime: 1700000005000 }]
  })

  // 1. 模拟缓存了 videosDir 且 30 分钟结果授权已过期：只有先调用 system_get_path('videos') 续签后才允许列出目录
  let videosGrantRenewed = false
  let getPathCalls = 0
  host.ipc.system_get_path = ({ name }) => {
    if (name !== 'videos') throw hostError(`未模拟 ${name}`)
    getPathCalls += 1
    videosGrantRenewed = true
    return { path: VIDEOS }
  }
  host.ipc.filesystem_get_directory_contents = ({ path: dir }) => {
    if (dir !== VIDEOS || !videosGrantRenewed) {
      throw hostError('路径未授权', 'PERMISSION_DENIED')
    }
    return { success: true, files: [{ name: 'ZTools_Recordings', size: 0, isDirectory: true }] }
  }

  const renewedList = await record.listRecordingFiles(SAVE_DIR, VIDEOS)
  assert.equal(getPathCalls, 1, '列出录像前必须主动调用 system_get_path(videos) 续签授权')
  assert.equal(renewedList.error, undefined)
  assert.equal(renewedList.files.length, 1)
  assert.equal(renewedList.files[0].name, 'after_renew.mp4')

  // 2. 若续签后依然遇到 PERMISSION_DENIED，不得静默吞错继续调 system_search_files，应返回明确错误信息
  let searchCalled = false
  host.ipc.filesystem_get_directory_contents = () => {
    throw hostError('路径未由当前窗口授权', 'PERMISSION_DENIED')
  }
  host.ipc.system_search_files = () => {
    searchCalled = true
    return { files: [], total_matches: 0 }
  }

  const deniedList = await record.listRecordingFiles(SAVE_DIR, VIDEOS)
  assert.equal(searchCalled, false, '目录权限被拒绝时不应吞错继续扫描')
  assert.ok(deniedList.error, 'PERMISSION_DENIED 必须返回明确错误')
  assert.match(deniedList.error, /授权|权限/)
})
