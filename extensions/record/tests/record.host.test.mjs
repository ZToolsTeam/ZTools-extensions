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

function getFilterBarActions(view) {
  const fb = view.tree().props.filterBar
  return fb?.props?.actions ?? fb?.actions ?? []
}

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
        ipcMethods: [
          'tool_media_capture_sources',
          'tool_media_capture_start',
          'tool_media_capture_stop',
          'tool_media_capture_pause',
          'tool_media_capture_resume',
          'tool_media_capture_status'
        ],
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
  startErrorCode = 'CAPTURE_FAILED',
  startState = null,
  stopError = null,
  statusError = null,
  sessions: initialSessions = []
} = {}) {
  const sessions = new Map(initialSessions.map((s) => [s.taskId || s.sessionId || s.id, s]))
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
  host.ipc.window_show_select_folder_dialog = (params) => {
    calls.push({ method: 'window_show_select_folder_dialog', params })
    return { success: true, data: { canceled: false, folderPath: SAVE_DIR } }
  }
  host.ipc.shell_open_path = (params) => {
    calls.push({ method: 'shell_open_path', params })
    return { success: true }
  }
  host.ipc.shell_show_item_in_folder = (params) => {
    calls.push({ method: 'shell_show_item_in_folder', params })
    return { success: true }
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
    if (startError) return { success: false, error: { code: startErrorCode, message: startError } }
    const taskId = params.taskId || `cap-${++seq}`
    const outputPath = params.output?.path || `${SAVE_DIR}\\rec_${seq}.${params.container}`
    const resolvedState =
      startState ||
      (params.controls?.interactive && params.mode === 'region'
        ? 'selecting'
        : params.controls?.interactive
          ? 'armed'
          : 'recording')
    sessions.set(taskId, {
      taskId,
      state: resolvedState,
      mode: params.mode,
      durationMs: 0,
      bytesWritten: 0,
      outputPath,
      startedAt: 1700000000000,
      includeSystemAudio: params.includeSystemAudio,
      includeMicrophone: params.includeMicrophone
    })
    return { success: true, data: { taskId, state: resolvedState, startedAt: 1700000000000 } }
  }
  host.ipc.tool_media_capture_pause = (params) => {
    calls.push({ method: 'tool_media_capture_pause', params })
    const active = sessions.get(params.taskId)
    if (!active) return { success: false, error: { code: 'TOOL_TASK_NOT_FOUND', message: 'not found' } }
    active.state = 'paused'
    active.durationMs = 4200
    return { success: true, data: { taskId: active.taskId, state: 'paused', durationMs: 4200 } }
  }
  host.ipc.tool_media_capture_resume = (params) => {
    calls.push({ method: 'tool_media_capture_resume', params })
    const active = sessions.get(params.taskId)
    if (!active) return { success: false, error: { code: 'TOOL_TASK_NOT_FOUND', message: 'not found' } }
    active.state = 'recording'
    active.durationMs = 4200
    return { success: true, data: { taskId: active.taskId, state: 'recording', durationMs: 4200 } }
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
      data: {
        taskId: active.taskId,
        outputPath: active.outputPath,
        outputBytes: 4096,
        durationMs: 8500,
        container: 'mp4'
      }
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

test('record: 清单升级至 2.2.0 / minAppVersion 1.3.2.0，彻底移除旧框选与手填坐标逻辑', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.equal(manifest.version, '2.2.0')
  assert.equal(manifest.minAppVersion, '1.3.2.0')
  assert.deepEqual(manifest.requiredCapabilities, ['media.capture', 'media.probe', 'media.transcode'])
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  for (const perm of ['screen', 'media.read', 'media.process', 'dialog', 'fs']) {
    assert.ok(manifest.permissions.includes(perm), `missing permission ${perm}`)
  }

  const logicSource = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  const indexSource = fs.readFileSync(path.join(pluginDir, 'src/index.ts'), 'utf8')
  assert.equal(logicSource.includes('dllplugin_call'), false)
  assert.equal(logicSource.includes('RecordPlugin'), false)
  assert.equal(logicSource.includes('screen_select_region'), false)
  assert.equal(logicSource.includes('parseRegionInput'), false)
  assert.equal(indexSource.includes('selectRecordRegion'), false)
  assert.equal('parseRegionInput' in record, false)
  assert.equal('selectRecordRegion' in record, false)
})

test('record: controls.interactive 与隐藏窗口/倒计时持久化联动，region 与 fullscreen 不强制 sourceId/region，window 必传 sourceId', async () => {
  const { calls } = installRecordHost()

  // 1. 持久化默认值与读写
  assert.equal(await record.loadHideWindowSetting(), true)
  assert.equal(await record.loadCountdownSetting(), 0)
  await record.persistHideWindowSetting(false)
  await record.persistCountdownSetting(5)
  assert.equal(await record.loadHideWindowSetting(), false)
  assert.equal(await record.loadCountdownSetting(), 5)
  assert.equal(record.normalizeCountdownSec(99), 0)

  // 2. 交互式 region 模式：省略 sourceId 和 region，返回 selecting
  const regRes = await record.startScreenRecording({
    mode: 'region',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: true,
    includeMicrophone: false,
    saveDir: SAVE_DIR,
    controls: { interactive: true, hideCallerWindow: false, countdownSec: 3 }
  })
  assert.equal(regRes.ok, true)
  assert.equal(regRes.state, 'selecting')
  const regCall = calls.find((c) => c.method === 'tool_media_capture_start')
  assert.equal(regCall.params.mode, 'region')
  assert.equal(regCall.params.sourceId, undefined)
  assert.equal(regCall.params.region, undefined)
  assert.deepEqual(regCall.params.controls, { interactive: true, hideCallerWindow: false, countdownSec: 3 })
  await record.cancelActiveRecordTask(regRes.taskId)

  // 3. 交互式 fullscreen 模式：省略 sourceId，返回 armed
  const fullRes = await record.startScreenRecording({
    mode: 'fullscreen',
    fps: '60',
    format: 'webm',
    includeSystemAudio: true,
    includeMicrophone: true,
    saveDir: SAVE_DIR,
    controls: { interactive: true, hideCallerWindow: true, countdownSec: 0 }
  })
  assert.equal(fullRes.ok, true)
  assert.equal(fullRes.state, 'armed')
  await record.stopScreenRecording()

  // 4. 交互式 window 模式：缺少 sourceId 必须拦截
  const badWinRes = await record.startScreenRecording({
    mode: 'window',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: SAVE_DIR,
    controls: { interactive: true, hideCallerWindow: true, countdownSec: 0 }
  })
  assert.equal(badWinRes.ok, false)
  assert.equal(badWinRes.error, 'MISSING_CAPTURE_SOURCE')

  // 5. UI 切换隐藏窗口与倒计时并立即持久化，再点击开始录制透传 controls
  await record.persistRecordDir(SAVE_DIR)
  const view = await open()
  const fields = view.tree().props.workbenchPanel.fields
  assert.equal(fields.find((f) => f.id === 'wb-rec-hide-window').value, false)
  assert.equal(fields.find((f) => f.id === 'wb-rec-countdown').value, '5')

  fields.find((f) => f.id === 'wb-rec-hide-window').onChange(true)
  fields.find((f) => f.id === 'wb-rec-countdown').onChange('3')
  fields.find((f) => f.id === 'wb-rec-mode').onChange('region')
  await tick(10)
  assert.equal(await record.loadHideWindowSetting(), true)
  assert.equal(await record.loadCountdownSetting(), 3)

  const startBtn = getFilterBarActions(view).find((a) => a.id === 'toggle-record-session')
  startBtn.onAction()
  await tick(15)
  const uiStartCall = calls.filter((c) => c.method === 'tool_media_capture_start').pop()
  assert.equal(uiStartCall.params.mode, 'region')
  assert.equal(uiStartCall.params.sourceId, undefined)
  assert.deepEqual(uiStartCall.params.controls, { interactive: true, hideCallerWindow: true, countdownSec: 3 })
})

test('record: 全入口前置 needsProvisioning 拦截（FilterBar 与 ActionPanel 均先准备引擎，绝不启动录制）', async () => {
  const { calls } = installRecordHost({
    capabilities: makeCapabilitiesSnapshot({ captureStatus: 'needs_provisioning', transcodeStatus: 'ready' })
  })
  await record.persistRecordDir(SAVE_DIR)
  const view = await open()

  // 入口 1：通过 ActionPanel 中的「开始录制」（同 Cmd+Shift+R 入口）触发，必须被前置拦截
  await view.run(null, '开始录制')
  await tick(15)
  assert.equal(calls.some((c) => c.method === 'tool_media_capture_start'), false, '引擎未就绪时严禁调用 tool_media_capture_start')
  assert.deepEqual(
    calls.filter((c) => c.method === 'tool_runtime_ensure').map((c) => c.params.primitiveId),
    ['media.capture', 'media.probe', 'media.transcode']
  )

  // 入口 2：FilterBar 主按钮在 transcodeStatus = needs_provisioning 时同样拦截
  const { calls: calls2 } = installRecordHost({
    capabilities: makeCapabilitiesSnapshot({ captureStatus: 'ready', transcodeStatus: 'needs_provisioning' })
  })
  const view2 = await open()
  const primaryBtn = getFilterBarActions(view2)[0]
  assert.equal(primaryBtn.label, '准备媒体引擎')
  primaryBtn.onAction()
  await tick(15)
  assert.equal(calls2.some((c) => c.method === 'tool_media_capture_start'), false)
  assert.equal(calls2.filter((c) => c.method === 'tool_runtime_ensure').length, 3)
})

test('record: window 模式自动刷新采集源且无窗口源时绝不静默回退屏幕源，点击开始录制明确阻断', async () => {
  const { calls } = installRecordHost({
    sources: [{ id: 'screen:1:0', name: '主显示器', kind: 'screen', width: 2560, height: 1440, scaleFactor: 1.5 }]
  })
  await record.persistRecordDir(SAVE_DIR)
  const view = await open()

  const initialSourceCalls = calls.filter((c) => c.method === 'tool_media_capture_sources').length
  view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-rec-mode').onChange('window')
  await tick(15)

  // 切换到 window 模式应自动触发一次采集源刷新
  const afterSourceCalls = calls.filter((c) => c.method === 'tool_media_capture_sources').length
  assert.equal(afterSourceCalls, initialSourceCalls + 1, '切到 window 模式时应自动刷新采集源列表')

  // 无窗口源时下拉严禁回退到 screen:1:0，必须显示空窗口提示
  const srcField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-rec-source')
  assert.equal(srcField.value, '')
  assert.equal(srcField.options.length, 1)
  assert.equal(srcField.options[0].value, '')
  assert.match(srcField.options[0].label, /暂无可用窗口/)

  // 点击开始录制应被阻断并给出明确失败提示，不发起 tool_media_capture_start
  getFilterBarActions(view)[0].onAction()
  await tick(15)
  assert.equal(calls.some((c) => c.method === 'tool_media_capture_start'), false)
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.match(host.lastToast().message, /窗口采集源/)
})

test('record: 全活动态会话解析（selecting/armed/countdown/recording/paused/finalizing）与 pause/resume 调用', async () => {
  const parsed = record.parseSessions([
    { taskId: 's1', state: 'selecting', mode: 'region', startedAt: 1700000001000, durationMs: 0, bytesWritten: 0, outputPath: `${SAVE_DIR}\\1.mp4` },
    { taskId: 's2', state: 'armed', mode: 'region', startedAt: 1700000002000, durationMs: 0, bytesWritten: 0, includeSystemAudio: false, includeMicrophone: true },
    { taskId: 's3', state: 'countdown', mode: 'fullscreen', startedAt: 1700000003000, durationMs: 0, bytesWritten: 0 },
    { taskId: 's4', state: 'recording', mode: 'window', startedAt: 1700000004000, durationMs: 5200, bytesWritten: 102400 },
    { taskId: 's5', state: 'paused', mode: 'fullscreen', startedAt: 1700000005000, durationMs: 8800, bytesWritten: 204800 },
    { taskId: 's6', state: 'finalizing', mode: 'fullscreen', startedAt: 1700000006000, durationMs: 9000, bytesWritten: 256000 },
    { taskId: 's7', state: 'completed', mode: 'fullscreen' },
    { taskId: 's8', state: 'cancelled', mode: 'fullscreen' },
    { taskId: 's9', state: 'failed', mode: 'fullscreen' }
  ])
  assert.deepEqual(parsed.map((s) => s.state), ['selecting', 'armed', 'countdown', 'recording', 'paused', 'finalizing'])
  assert.equal(parsed[1].includeSystemAudio, false)
  assert.equal(parsed[1].includeMicrophone, true)
  assert.equal(parsed[4].durationMs, 8800)
  assert.equal(parsed[4].bytesWritten, 204800)

  const { calls } = installRecordHost({ startState: 'recording' })
  const started = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:1:0',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: true,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(started.ok, true)

  const paused = await record.pauseScreenRecording(started.taskId)
  assert.equal(paused.ok, true)
  assert.equal(paused.state, 'paused')
  assert.equal(paused.durationMs, 4200)
  assert.ok(calls.some((c) => c.method === 'tool_media_capture_pause' && c.params.taskId === started.taskId))

  const resumed = await record.resumeScreenRecording(started.taskId)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.state, 'recording')
  assert.equal(resumed.durationMs, 4200)
  assert.ok(calls.some((c) => c.method === 'tool_media_capture_resume' && c.params.taskId === started.taskId))
})

test('record: subscribeRuntimeProgress 实时同步状态、音频回写、完成刷新并弹出带打开/显示动作的 Toast', async () => {
  const finishedFile = `${SAVE_DIR}\\overlay_done.mp4`
  const { calls } = installRecordHost({ files: [] })
  await record.persistRecordDir(SAVE_DIR)
  const view = await open()

  // 1. parseRecordProgressEvent 类型安全解析与非法拦截
  assert.equal(record.parseRecordProgressEvent(null), null)
  assert.equal(record.parseRecordProgressEvent({ taskId: 't1', phase: 'invalid_phase' }), null)
  const parsedEvt = record.parseRecordProgressEvent({
    taskId: 'cap-live-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'armed',
    durationMs: 0,
    includeSystemAudio: false,
    includeMicrophone: true
  })
  assert.equal(parsedEvt.captureState, 'armed')
  assert.equal(parsedEvt.includeSystemAudio, false)
  assert.equal(parsedEvt.includeMicrophone, true)

  // 2. 推送待命态且在遮罩上切换了音频开关 → 工作台开关回写，FilterBar 切换为「取消录制 + 重新扫描」
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'armed',
    includeSystemAudio: false,
    includeMicrophone: true,
    outputPath: finishedFile
  })
  await tick(10)
  const armedFields = view.tree().props.workbenchPanel.fields
  assert.equal(armedFields.find((f) => f.id === 'wb-rec-sys-audio').value, 'off')
  assert.equal(armedFields.find((f) => f.id === 'wb-rec-mic').value, 'on')
  assert.equal(view.tree().props.workbenchPanel.previewCard.badge, '待命')

  // 3. 推送录制中与暂停态
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'recording',
    durationMs: 6000
  })
  await tick(10)
  assert.equal(view.tree().props.workbenchPanel.previewCard.badge, '录制中')

  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'paused',
    durationMs: 6000
  })
  await tick(10)
  assert.equal(view.tree().props.workbenchPanel.previewCard.badge, '已暂停')

  // 4. 推送 completed 终态：刷新工作区列表，并弹出带主动作「打开」与次动作「在文件夹中显示」的 Toast
  host.ipc.system_search_files = () => ({
    files: [{ name: 'overlay_done.mp4', path: finishedFile, is_dir: false, size: 81920, mtime: 1700000010000 }],
    total_matches: 1
  })
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-1',
    primitiveId: 'media.capture',
    phase: 'completed',
    captureState: 'completed',
    outputPath: finishedFile,
    outputBytes: 81920
  })
  await tick(15)

  const toast = host.lastToast()
  assert.equal(toast.style, 'SUCCESS')
  assert.equal(toast.title, '录制已完成')
  assert.equal(toast.primaryAction?.title, '打开')
  assert.equal(toast.secondaryAction?.title, '在文件夹中显示')
  toast.primaryAction.onAction()
  toast.secondaryAction.onAction()
  await tick(10)
  assert.ok(calls.some((c) => c.method === 'shell_open_path' && c.params.fullPath === finishedFile))
  assert.ok(calls.some((c) => c.method === 'shell_show_item_in_folder' && c.params.fullPath === finishedFile))
  assert.equal(view.items().some((it) => it.props.title === 'overlay_done.mp4'), true)

  // 5. 推送 cancelled 与 failed 终态
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-2',
    primitiveId: 'media.capture',
    phase: 'cancelled',
    captureState: 'cancelled'
  })
  await tick(10)
  assert.equal(host.lastToast().title, '录制已取消')

  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-live-3',
    primitiveId: 'media.capture',
    phase: 'failed',
    captureState: 'failed',
    errorCode: 'TOOL_BUSY'
  })
  await tick(10)
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.equal(host.lastToast().title, '录制失败')
  assert.match(host.lastToast().message, /正在进行/)
})

test('record: FilterBar 任意状态下按钮数量 <= 2 且工作台字段精简快照符合预期', async () => {
  installRecordHost()
  await record.persistRecordDir(SAVE_DIR)
  const view = await open()

  // 1. 工作台字段快照校验（含隐藏窗口与倒计时，无坐标/缩放字段）
  const fieldIds = view.tree().props.workbenchPanel.fields.map((f) => f.id)
  assert.deepEqual(fieldIds, [
    'wb-rec-mode',
    'wb-rec-source',
    'wb-rec-fps',
    'wb-rec-format',
    'wb-rec-sys-audio',
    'wb-rec-mic',
    'wb-rec-hide-window',
    'wb-rec-countdown',
    'wb-rec-trim-start',
    'wb-rec-trim-duration'
  ])
  assert.equal(fieldIds.includes('wb-rec-region'), false)
  assert.equal(fieldIds.includes('wb-rec-scale'), false)
  assert.equal(view.actions(null).some((a) => /框选/.test(a.props.title)), false)

  // 2. 空闲态 FilterBar：<= 2 个按钮（开始录制 + 重新扫描）
  const idleActions = getFilterBarActions(view)
  assert.ok(idleActions.length <= 2)
  assert.deepEqual(idleActions.map((a) => a.id), ['toggle-record-session', 'rescan-record'])

  // 3. selecting / armed / countdown 态：<= 2 个按钮（取消录制 + 重新扫描）
  for (const preState of ['selecting', 'armed', 'countdown']) {
    host.emitEvent('tool_runtime_progress', {
      taskId: 'cap-fb-1',
      primitiveId: 'media.capture',
      phase: 'running',
      captureState: preState
    })
    await tick(5)
    const actions = getFilterBarActions(view)
    assert.ok(actions.length <= 2, `${preState} 态 FilterBar 按钮数超限`)
    assert.deepEqual(actions.map((a) => a.id), ['cancel-record-session', 'rescan-record'])
  }

  // 4. recording 态：<= 2 个按钮（完成并保存 + 暂停）
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-fb-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'recording'
  })
  await tick(5)
  const recActions = getFilterBarActions(view)
  assert.ok(recActions.length <= 2)
  assert.deepEqual(recActions.map((a) => a.label), ['完成并保存', '暂停'])

  // 5. paused 态：<= 2 个按钮（完成并保存 + 继续）
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-fb-1',
    primitiveId: 'media.capture',
    phase: 'running',
    captureState: 'paused'
  })
  await tick(5)
  const pausedActions = getFilterBarActions(view)
  assert.ok(pausedActions.length <= 2)
  assert.deepEqual(pausedActions.map((a) => a.label), ['完成并保存', '继续'])

  // 6. finalizing 态：<= 2 个按钮
  host.emitEvent('tool_runtime_progress', {
    taskId: 'cap-fb-1',
    primitiveId: 'media.capture',
    phase: 'finalizing',
    captureState: 'finalizing'
  })
  await tick(5)
  const finActions = getFilterBarActions(view)
  assert.ok(finActions.length <= 2)
  assert.equal(finActions[0].disabled, true)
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

test('record: listRecordingFiles 续签 videos 授权；TOOL_PATH_DENIED / PERMISSION_DENIED 识别与目录持久化', async () => {
  installRecordHost({
    files: [{ name: 'after_renew.mp4', path: `${SAVE_DIR}\\after_renew.mp4`, is_dir: false, size: 4096, mtime: 1700000005000 }]
  })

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
  assert.equal(getPathCalls, 1)
  assert.equal(renewedList.error, undefined)
  assert.equal(renewedList.files.length, 1)

  installRecordHost({ startError: 'path denied', startErrorCode: 'TOOL_PATH_DENIED' })
  const deniedStart = await record.startScreenRecording({
    mode: 'fullscreen',
    sourceId: 'screen:0:0',
    fps: '30',
    format: 'mp4',
    includeSystemAudio: false,
    includeMicrophone: false,
    saveDir: SAVE_DIR
  })
  assert.equal(deniedStart.ok, false)
  assert.equal(record.isPermissionDeniedResult(deniedStart), true)
  assert.match(deniedStart.message, /保存目录无写入权限/)

  await record.persistRecordDir(SAVE_DIR)
  assert.equal(await record.loadSavedRecordDir(), SAVE_DIR)
  await record.persistRecordDir('')
  assert.equal(await record.loadSavedRecordDir(), '')
})
