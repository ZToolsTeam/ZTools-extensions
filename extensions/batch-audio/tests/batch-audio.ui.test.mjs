// 批量音频转换界面测试：验证按需下载引导、特性探测动态显隐（audio-filters/speed）、以及零 Emoji/DLL
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import BatchAudioCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupAudioHost(host, { status = 'ready', extensions = [] } = {}) {
  host.ipc.tool_runtime_capabilities = async () => ({
    contractVersion: 1,
    platform: 'windows',
    domains: ['media'],
    capabilities: [
      { primitiveId: 'media.probe', domain: 'media', summary: '', ipcMethods: ['tool_media_probe'], requiredPermissions: ['media.read'], status, optionalExtensions: [] },
      { primitiveId: 'media.transcode', domain: 'media', summary: '', ipcMethods: ['tool_media_transcode_run'], requiredPermissions: ['media.process'], status, optionalExtensions: extensions }
    ]
  })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'ready',
    provisioned: true
  })
}

const fieldIds = (view) => view.tree().props.workbenchPanel.fields.map((f) => f.id)

test('batch-audio UI: 旧宿主未上报 audio-filters 与 speed 时，高级参数控件必须隐藏', async () => {
  const host = createHost()
  setupAudioHost(host, { status: 'ready', extensions: [] })
  const view = await mount(BatchAudioCommand, host)
  await tick(25)

  try {
    assert.equal(view.tree().props.searchBarAccessory, undefined)
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-output-format'), true)
    assert.equal(ids.includes('wb-engine'), false)
    assert.equal(ids.includes('wb-audio-gain'), false)
    assert.equal(ids.includes('wb-audio-fade'), false)
    assert.equal(ids.includes('wb-speed'), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)
  } finally {
    view.unmount()
  }
})

test('batch-audio UI: 新宿主上报 audio-filters 与 speed 时动态展示控件，needs_provisioning 展示下载引擎引导', async () => {
  const host = createHost()
  setupAudioHost(host, { status: 'needs_provisioning', extensions: ['audio-filters', 'speed'] })
  const view = await mount(BatchAudioCommand, host)
  await tick(25)

  try {
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-audio-gain'), true)
    assert.equal(ids.includes('wb-audio-fade'), true)
    assert.equal(ids.includes('wb-speed'), true)

    const downloadBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'download-engine')
    assert.ok(downloadBtn, 'needs_provisioning 态应显示下载音频引擎按钮')
    await downloadBtn.onAction()
    await tick(25)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_ensure'))
  } finally {
    view.unmount()
  }
})

test('batch-audio UI: 单选文件未选输出目录时引导选择输出目录，取消中止，确认后写入已授权目录且无未授权探测', async () => {
  const host = createHost()
  setupAudioHost(host, { status: 'ready', extensions: [] })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\SingleAudio\\track.wav']
  })
  host.ipc.tool_media_probe = async () => ({
    items: [{ displayName: 'track.wav', durationSec: 12, sizeBytes: 1024, streams: [] }]
  })
  const existsPaths = []
  host.ipc.filesystem_file_exists = async ({ path: p }) => {
    existsPaths.push(p)
    return false
  }
  const transcodeOutputs = []
  host.ipc.tool_media_transcode_run = async (params) => {
    transcodeOutputs.push(params.output.path)
    return { taskId: params.taskId, outputBytes: 4096, durationMs: 200, container: params.container }
  }

  const view = await mount(BatchAudioCommand, host)
  await tick(25)
  try {
    await view.run(undefined, '选择文件…')
    await tick(25)

    // 1. 取消输出目录选择：不发起转码，也不探测未授权原父目录
    const dialogParams = []
    host.ipc.window_show_select_folder_dialog = async (params) => {
      dialogParams.push(params)
      return { canceled: true }
    }
    const runBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'run-batch')
    await runBtn.onAction()
    await tick(25)
    assert.equal(dialogParams.length, 1)
    assert.equal(dialogParams[0].defaultPath, 'D:\\SingleAudio')
    assert.equal(transcodeOutputs.length, 0)
    assert.equal(existsPaths.length, 0)

    // 2. 选定输出目录后输出到已授权目录
    host.ipc.window_show_select_folder_dialog = async () => ({
      canceled: false,
      folderPath: 'D:\\AudioOut'
    })
    await view.tree().props.filterBar.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(25)
    assert.equal(transcodeOutputs.length, 1)
    assert.equal(transcodeOutputs[0], 'D:\\AudioOut\\track_audio.mp3')
    assert.ok(existsPaths.every((p) => p.startsWith('D:\\AudioOut\\')))
  } finally {
    view.unmount()
  }
})
