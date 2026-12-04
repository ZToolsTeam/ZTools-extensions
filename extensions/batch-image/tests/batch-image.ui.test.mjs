import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import BatchImageCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

test('batch-image UI: 挂载后探测能力，零 dllplugin_call', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
      contractVersion: 1,
      platform: 'windows',
      domains: ['image', 'document'],
      capabilities: [
        { primitiveId: 'image.inspect', domain: 'image', summary: 'inspect', ipcMethods: ['tool_image_inspect'], requiredPermissions: ['media.read'], status: 'ready', optionalExtensions: [] },
        { primitiveId: 'image.process', domain: 'image', summary: 'process', ipcMethods: ['tool_image_process'], requiredPermissions: ['media.process'], status: 'ready', optionalExtensions: [] }
      ]
    }
  })
  const view = await mount(BatchImageCommand)
  try {
    await tick(10)
    assert.ok(view.tree())
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_capabilities'))
  } finally {
    view.unmount()
  }
})

test('batch-image UI: 单选图片未设输出目录时引导选目录，取消中止，选定后写入已授权目录且不探测原未授权目录', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
      contractVersion: 1,
      platform: 'windows',
      domains: ['image', 'document'],
      capabilities: [
        { primitiveId: 'image.inspect', domain: 'image', summary: 'inspect', ipcMethods: ['tool_image_inspect'], requiredPermissions: ['media.read'], status: 'ready', optionalExtensions: [] },
        { primitiveId: 'image.process', domain: 'image', summary: 'process', ipcMethods: ['tool_image_process'], requiredPermissions: ['media.process'], status: 'ready', optionalExtensions: [] }
      ]
    }
  })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\SinglePics\\pic.png']
  })
  host.ipc.tool_image_inspect = async () => ({
    success: true,
    data: { items: [{ displayName: 'pic.png', format: 'png', width: 800, height: 600, sizeBytes: 12000, hasExif: false, exif: {} }] }
  })
  const existsPaths = []
  host.ipc.filesystem_file_exists = async ({ path: p }) => {
    existsPaths.push(p)
    return { success: true, exists: false }
  }
  const procOutputs = []
  host.ipc.tool_image_process = async (params) => {
    procOutputs.push(params.output.path)
    return { success: true, data: { taskId: params.taskId, outputBytes: 8000, width: 800, height: 600, format: 'png', exifStripped: true } }
  }

  const view = await mount(BatchImageCommand)
  await tick(15)
  try {
    await view.tree().props.filterBar.props.actions.find((a) => a.id === 'pick-files').onAction()
    await tick(20)

    const dialogParams = []
    host.ipc.window_show_select_folder_dialog = async (params) => {
      dialogParams.push(params)
      return { canceled: true }
    }
    await view.tree().props.filterBar.props.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(15)
    assert.equal(dialogParams.length, 1)
    assert.equal(dialogParams[0].defaultPath, 'D:\\SinglePics')
    assert.equal(procOutputs.length, 0)
    assert.equal(existsPaths.length, 0)

    host.ipc.window_show_select_folder_dialog = async () => ({
      canceled: false,
      folderPath: 'D:\\ImageOut'
    })
    await view.tree().props.filterBar.props.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(20)
    assert.equal(procOutputs.length, 1)
    assert.equal(procOutputs[0], 'D:\\ImageOut\\pic_opt.png')
    assert.ok(existsPaths.every((p) => p.startsWith('D:\\ImageOut\\')))
  } finally {
    view.unmount()
  }
})
