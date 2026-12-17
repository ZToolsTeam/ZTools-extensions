import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import BatchImageCommand, { commands } from '../dist/index.js'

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
    assert.equal(view.actions()[0]?.props.title, '选择图片...')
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

test('batch-image UI: 查看完整 EXIF/GPS 详情推入 Detail 视图，展示全部标签而不截断', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: { contractVersion: 1, platform: 'windows', domains: ['image'], capabilities: [] }
  })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\SinglePics\\camera.jpg']
  })
  host.ipc.tool_image_inspect = async () => ({
    success: true,
    data: {
      items: [
        {
          displayName: 'camera.jpg',
          format: 'jpeg',
          width: 4032,
          height: 3024,
          sizeBytes: 2457600,
          colorSpace: 'Display P3',
          hasAlpha: false,
          hasExif: true,
          exifTags: {
            Make: 'Sony',
            Model: 'ILCE-7M4',
            LensModel: 'FE 35mm F1.4 GM',
            GPSLatitude: '31.2304 N',
            GPSLongitude: '121.4737 E',
            ISOSpeedRatings: 400
          }
        }
      ]
    }
  })

  const view = await mount(BatchImageCommand)
  try {
    await tick(15)
    await view.tree().props.filterBar.props.actions.find((a) => a.id === 'pick-files').onAction()
    await tick(20)

    const item = view.items().find((i) => i.props.title === 'camera.jpg')
    assert.ok(item)
    await view.run(item, '查看完整 EXIF/GPS 详情')
    await tick(15)

    assert.equal(host.pushed.length, 1, '应推入 Detail 视图')
    const detail = await mountPushed(host)
    try {
      const md = detail.tree().props.markdown
      assert.match(md, /4032 × 3024/)
      assert.match(md, /Display P3/)
      assert.match(md, /Sony/)
      assert.match(md, /ILCE-7M4/)
      assert.match(md, /FE 35mm F1\.4 GM/)
      assert.match(md, /31\.2304 N/)
      assert.match(md, /121\.4737 E/)
      assert.match(md, /400/)
    } finally {
      detail.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('batch-image UI: commands 入口与预设绑定，preset-merge-pdf 选定并真实触发嵌图合 PDF', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: { contractVersion: 1, platform: 'windows', domains: ['image', 'document'], capabilities: [] }
  })

  const mapping = [
    ['preset-lossless', 'preset-smart-lossless'],
    ['preset-gov-limit', 'preset-extreme-300k'],
    ['preset-to-jpg', 'preset-to-jpg'],
    ['preset-merge-pdf', 'preset-merge-pdf']
  ]
  for (const [featureCode, expectedPresetId] of mapping) {
    assert.equal(typeof commands[featureCode], 'function')
    const view = await mount(commands[featureCode])
    try {
      await tick(10)
      const presetField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'img-preset')
      assert.equal(presetField.value, expectedPresetId)
      assert.ok(presetField.options.some((o) => o.value === 'preset-merge-pdf'))
    } finally {
      view.unmount()
    }
  }

  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\PdfPics\\1.png', 'D:\\PdfPics\\2.jpg']
  })
  host.ipc.window_show_select_folder_dialog = async () => ({
    canceled: false,
    folderPath: 'D:\\PdfOut'
  })
  const pdfCalls = []
  host.ipc.tool_document_pdf_transform = async (params) => {
    pdfCalls.push(params)
    return {
      success: true,
      data: { taskId: params.taskId, outputBytes: 409600, pageCount: params.inputs.length }
    }
  }

  const pdfView = await mount(commands['preset-merge-pdf'])
  try {
    await tick(10)
    await pdfView.tree().props.filterBar.props.actions.find((a) => a.id === 'pick-files').onAction()
    await tick(20)
    await pdfView.tree().props.filterBar.props.actions.find((a) => a.id === 'run-batch').onAction()
    await tick(20)
    assert.equal(pdfCalls.length, 1)
    assert.equal(pdfCalls[0].operation, 'images-to-pdf')
    assert.equal(pdfCalls[0].inputs.length, 2)
  } finally {
    pdfView.unmount()
  }
})

test('batch-image UI: 添加图片后支持顶栏与条目面板一键清空处理列表', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: { contractVersion: 1, platform: 'windows', domains: ['image'], capabilities: [] }
  })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['D:\\Queue\\a.png', 'D:\\Queue\\b.jpg']
  })

  const view = await mount(BatchImageCommand)
  try {
    await tick(10)
    // 空态无清空按钮
    assert.equal(
      view.tree().props.filterBar.props.actions.some((a) => a.id === 'clear-list'),
      false
    )

    // 导入 2 张图片
    await view.tree().props.filterBar.props.actions.find((a) => a.id === 'pick-files').onAction()
    await tick(20)
    assert.equal(view.tree().props.subList.items.length, 2)

    // 顶栏直出「清空列表」，条目面板同时包含「从列表移除」与「清空列表」
    const clearTopBtn = view.tree().props.filterBar.props.actions.find((a) => a.id === 'clear-list')
    assert.ok(clearTopBtn, '队列非空时顶栏应直出清空列表按钮')
    const firstItem = view.tree().props.subList.items[0]
    const itemActions = view.actions(firstItem).map((a) => a.props.title)
    assert.ok(itemActions.includes('从列表移除'), '条目面板应包含从列表移除')
    assert.ok(itemActions.includes('清空列表'), '条目面板应包含清空列表')

    // 点击顶栏清空列表后回到空态
    await clearTopBtn.onAction()
    await tick(15)
    assert.equal(view.tree().props.subList.items.length, 0)
    assert.equal(
      view.tree().props.filterBar.props.actions.some((a) => a.id === 'clear-list'),
      false
    )
    assert.equal(view.actions()[0]?.props.title, '选择图片...')
  } finally {
    view.unmount()
  }
})
