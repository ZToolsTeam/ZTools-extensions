// 批量视频输出防覆盖与界面特性降级测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import * as batchVideo from '../dist/logic.js'
import BatchVideoCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupVideoHost(host, { status = 'ready', extensions = [] } = {}) {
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

test('batch-video 输出路径: 已存在同名文件时自动递增后缀，永不覆盖源文件或已有文件', async () => {
  const existing = new Set(['d:\\videos\\demo_ztools.mp4', 'd:\\videos\\demo_ztools_2.mp4'])
  const host = {
    filesystem_file_exists: async ({ path: p }) => existing.has(p.toLowerCase())
  }
  const reserved = new Set()
  const out = await batchVideo.chooseOutputPath('D:\\Videos\\demo.mp4', 'mp4', reserved, '20261127120000', host)
  assert.equal(out, 'D:\\Videos\\demo_ztools_3.mp4')
  assert.equal(batchVideo.isDerivedOutputName('demo_ztools_3.mp4'), true)
})

test('batch-video UI: 旧宿主未上报 geometry/speed 时隐藏旋转/翻转/裁剪/变速字段', async () => {
  const host = createHost()
  setupVideoHost(host, { status: 'ready', extensions: [] })
  const view = await mount(BatchVideoCommand, host)
  await tick(25)

  try {
    view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-advanced').onChange(true)
    await tick(20)
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-rotate'), false)
    assert.equal(ids.includes('wb-flip'), false)
    assert.equal(ids.includes('wb-crop'), false)
    assert.equal(ids.includes('wb-speed'), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)
  } finally {
    view.unmount()
  }
})

test('batch-video UI: 默认收起高级参数保持 <= 6 字段、支持空队列选取水印与输出目录；展开后显示 geometry/speed', async () => {
  const host = createHost()
  setupVideoHost(host, { status: 'needs_provisioning', extensions: ['geometry', 'speed'] })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePath: 'D:\\Assets\\wm.png'
  })
  const view = await mount(BatchVideoCommand, host)
  await tick(25)

  try {
    const defaultFields = view.tree().props.workbenchPanel.fields
    const defaultIds = defaultFields.map((f) => f.id)
    assert.ok(defaultIds.length <= 6, `默认工作台字段应 <= 6，实际为 ${defaultIds.length}: ${defaultIds.join(', ')}`)
    assert.equal(defaultIds.includes('wb-engine'), false)
    assert.equal(defaultIds.includes('wb-advanced'), true)
    assert.equal(defaultIds.includes('wb-rotate'), false)
    assert.equal(typeof defaultFields.find((f) => f.id === 'wb-watermark-file')?.action?.onAction, 'function')
    assert.equal(typeof defaultFields.find((f) => f.id === 'wb-outdir')?.action?.onAction, 'function')

    const listActionTitles = view.actions(null).map((a) => a.props.title)
    assert.ok(listActionTitles.includes('选择图片水印…'))
    assert.ok(listActionTitles.includes('选择输出目录…'))

    await view.run(null, '选择图片水印…')
    await tick(20)
    assert.ok(view.actions(null).some((a) => a.props.title === '清除图片水印'))

    view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-advanced').onChange(true)
    await tick(20)

    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-rotate'), true)
    assert.equal(ids.includes('wb-flip'), true)
    assert.equal(ids.includes('wb-crop'), true)
    assert.equal(ids.includes('wb-speed'), true)
    assert.equal(ids.includes('wb-watermark-pos'), true)

    const downloadBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'download-engine')
    assert.ok(downloadBtn, 'needs_provisioning 态应显示下载视频引擎按钮')
    await downloadBtn.onAction()
    await tick(25)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_ensure'))
  } finally {
    view.unmount()
  }
})

test('batch-video: PERMISSION_DENIED 立即短路停止探测，未授权父目录跳过预探测，自定义输出目录正常探测与 UI 引导', async () => {
  // 1. 同目录命中 PERMISSION_DENIED 后立即短路（不进时间戳探测，也不再对同目录第二个文件发探测）
  const deniedCalls = []
  const deniedHost = {
    filesystem_file_exists: async ({ path: p }) => {
      deniedCalls.push(p)
      return { success: false, errorCode: 'PERMISSION_DENIED', error: 'Path is not authorized' }
    },
    tool_media_transcode_run: async (params) => ({
      taskId: params.taskId,
      outputBytes: 4096,
      durationMs: 200,
      container: params.container
    })
  }
  const outcomes = await batchVideo.processVideoBatch(
    [
      { id: 'v1', path: 'D:\\UnauthVid\\a.mp4' },
      { id: 'v2', path: 'D:\\UnauthVid\\b.mp4' }
    ],
    { taskId: 'convert-video', format: 'mp4' },
    { geometry: false, speed: false },
    { hostOverride: deniedHost, batchTag: '20261204120000' }
  )
  assert.equal(outcomes.get('v1').status, 'done')
  assert.equal(outcomes.get('v2').status, 'done')
  assert.equal(deniedCalls.length, 1, '命中 PERMISSION_DENIED 后应立即短路同目录所有后续探测')

  // 2. 传入 authorizedOutputDirs: [] 且无自定义 outputDir 时零探测
  const skipHost = {
    filesystem_file_exists: async () => {
      throw new Error('不应探测未授权父目录')
    },
    tool_media_transcode_run: async (params) => ({
      taskId: params.taskId,
      outputBytes: 4096,
      durationMs: 200,
      container: params.container
    })
  }
  const skipOutcomes = await batchVideo.processVideoBatch(
    [{ id: 'v3', path: 'D:\\SingleVid\\c.mp4' }],
    { taskId: 'convert-video', format: 'mp4' },
    { geometry: false, speed: false },
    { hostOverride: skipHost, batchTag: '20261204120000', authorizedOutputDirs: [] }
  )
  assert.equal(skipOutcomes.get('v3').status, 'done')

  // 3. UI 端单选文件执行前引导选择输出目录
  const host = createHost()
  setupVideoHost(host, { status: 'ready', extensions: [] })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\SingleVid\\demo.mp4']
  })
  host.ipc.tool_media_probe = async () => ({
    items: [{ displayName: 'demo.mp4', durationSec: 10, sizeBytes: 10000, streams: [] }]
  })
  const existsPaths = []
  host.ipc.filesystem_file_exists = async ({ path: p }) => {
    existsPaths.push(p)
    return false
  }
  const transcodeOutputs = []
  host.ipc.tool_media_transcode_run = async (params) => {
    transcodeOutputs.push(params.output.path)
    return { taskId: params.taskId, outputBytes: 8888, durationMs: 300, container: params.container }
  }

  const view = await mount(BatchVideoCommand, host)
  await tick(25)
  try {
    await view.run(undefined, '选择文件…')
    await tick(25)

    const dialogParams = []
    host.ipc.window_show_select_folder_dialog = async (params) => {
      dialogParams.push(params)
      return { canceled: true }
    }
    await view.tree().props.filterBar.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(25)
    assert.equal(dialogParams.length, 1)
    assert.equal(dialogParams[0].defaultPath, 'D:\\SingleVid')
    assert.equal(transcodeOutputs.length, 0)
    assert.equal(existsPaths.length, 0)

    host.ipc.window_show_select_folder_dialog = async () => ({
      canceled: false,
      folderPath: 'D:\\VideoOut'
    })
    await view.tree().props.filterBar.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(25)
    assert.equal(transcodeOutputs.length, 1)
    assert.equal(transcodeOutputs[0], 'D:\\VideoOut\\demo_ztools.mp4')
    assert.ok(existsPaths.every((p) => p.startsWith('D:\\VideoOut\\')))
  } finally {
    view.unmount()
  }
})
