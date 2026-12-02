import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import {
  DEFAULT_EDITOR_SETTINGS,
  buildImageProcessPayload,
  commands,
  estimateOutputDimensions,
  parseFreeCropExpression,
  resolveCropRect
} from '../dist/index.js'

const host = createHost()
const views = []

const readyCapabilities = () => ({
  contractVersion: 1,
  platform: 'windows',
  domains: ['image'],
  capabilities: [
    {
      primitiveId: 'image.inspect',
      domain: 'image',
      summary: 'Inspect image metadata',
      ipcMethods: ['tool_image_inspect'],
      requiredPermissions: ['media.read'],
      status: 'ready',
      optionalExtensions: []
    },
    {
      primitiveId: 'image.process',
      domain: 'image',
      summary: 'Process image transforms',
      ipcMethods: ['tool_image_process'],
      requiredPermissions: ['media.process'],
      status: 'ready',
      optionalExtensions: []
    }
  ]
})

test.beforeEach(() => {
  host.reset()
  host.ipc.tool_runtime_capabilities = async () => readyCapabilities()
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'ready',
    provisioned: true
  })
  host.ipc.tool_image_inspect = async () => ({
    items: [
      {
        displayName: 'sample.png',
        width: 2400,
        height: 1600,
        format: 'png',
        sizeBytes: 512000,
        hasAlpha: true,
        hasExif: false
      }
    ]
  })
  host.ipc.tool_image_process = async ({ taskId }) => ({
    taskId: taskId || 'imgjob_1',
    outputBytes: 184320,
    width: 1280,
    height: 720,
    format: 'webp',
    exifStripped: false
  })
})

test.afterEach(() => {
  views.splice(0).forEach((v) => v.unmount())
})

async function open() {
  const view = await mount(commands['image-editor-workbench'])
  views.push(view)
  await tick(30)
  return view
}

test('裁剪解析允许坐标 0，比例裁剪与旋转/美化背景框目标尺寸联动计算准确', () => {
  assert.deepEqual(parseFreeCropExpression('0,0,640,480'), { x: 0, y: 0, width: 640, height: 480 })
  assert.equal(parseFreeCropExpression('0,0,0,480'), null)
  assert.equal(parseFreeCropExpression('-1,0,100,100'), null)

  const crop169 = resolveCropRect({ width: 2400, height: 1600 }, { cropPreset: '16:9', freeCropText: '' })
  assert.deepEqual(crop169, { x: 0, y: 125, width: 2400, height: 1350 })

  const settings = {
    ...DEFAULT_EDITOR_SETTINGS,
    format: 'webp',
    scaleMode: '1280',
    cropPreset: '16:9',
    rotate: 90,
    flip: 'horizontal',
    watermarkText: 'ZTools',
    watermarkPosition: 'bottom-right',
    watermarkOpacity: '0.6',
    cornerRadius: '24',
    frameTheme: 'ocean',
    framePadding: '48'
  }
  const est = estimateOutputDimensions({ width: 2400, height: 1600, format: 'png', sizeBytes: 1000 }, settings)
  // 16:9 -> 2400x1350 -> scale width 1280 => 1280x720 -> rotate 90 => 720x1280 -> padding 48*2 => 816x1376
  assert.deepEqual(est, { width: 816, height: 1376 })

  const payload = buildImageProcessPayload(
    { path: 'E:\\photos\\demo.png', meta: { width: 2400, height: 1600, format: 'png', sizeBytes: 1000 } },
    'E:\\out\\demo_edited.webp',
    settings
  )
  assert.deepEqual(payload.input, { path: 'E:\\photos\\demo.png' })
  assert.deepEqual(payload.output, { path: 'E:\\out\\demo_edited.webp' })
  assert.equal(payload.width, 1280)
  assert.equal(payload.keepAspectRatio, true)
  assert.deepEqual(payload.crop, { x: 0, y: 125, width: 2400, height: 1350 })
  assert.equal(payload.rotate, 90)
  assert.equal(payload.flip, 'horizontal')
  assert.equal(payload.watermarkText, 'ZTools')
  assert.equal(payload.watermarkOpacity, 0.6)
  assert.equal(payload.borderRadiusPx, 24)
  assert.equal(payload.paddingPx, 48)
  assert.equal(payload.backgroundColor, 'ocean')
})

test('布局三工作台：导入图片自动调用 tool_image_inspect，调整参数并一键批量调用 tool_image_process', async () => {
  host.ipc.window_show_open_dialog = async (params) => {
    if (params.properties?.includes('openDirectory')) {
      return { canceled: false, filePaths: ['E:\\exports'] }
    }
    return { canceled: false, filePaths: ['E:\\photos\\sample.png'] }
  }

  const view = await open()
  assert.equal(view.tree().props.isShowingDetail, false)
  assert.ok(view.tree().props.workbenchPanel, '必须使用布局三 workbenchPanel')
  assert.ok(view.tree().props.subList, '必须使用布局三 subList')
  assert.equal(view.tree().props.subList.items.length, 0, '未导入图片时队列必须为空，严禁假数据')

  // 点击选择图片
  await view.tree().props.filterBar.actions.find((a) => a.id === 'add-images').onAction()
  await tick(30)

  assert.equal(host.ipcCalls.filter(([m]) => m === 'tool_image_inspect').length, 1)
  assert.equal(view.tree().props.subList.items.length, 1)
  assert.match(view.tree().props.workbenchPanel.previewCard.subtitle, /2400 × 1600/)

  // 左栏调整参数：1:1 裁剪 + 水印 + 圆角
  const fields = view.tree().props.workbenchPanel.fields
  fields.find((f) => f.id === 'cropPreset').onChange('1:1')
  fields.find((f) => f.id === 'watermarkText').onChange('CONFIDENTIAL')
  fields.find((f) => f.id === 'cornerRadius').onChange('12')
  await tick(20)

  assert.match(view.tree().props.workbenchPanel.previewCard.metrics[0].value, /1600 × 1600/)

  // 批量导出
  await view.tree().props.filterBar.actions.find((a) => a.id === 'batch-export').onAction()
  await tick(30)

  const processCall = host.ipcCalls.find(([m]) => m === 'tool_image_process')
  assert.ok(processCall, '必须调用真实 tool_image_process')
  assert.deepEqual(processCall[1].crop, { x: 400, y: 0, width: 1600, height: 1600 })
  assert.equal(processCall[1].watermarkText, 'CONFIDENTIAL')
  assert.equal(processCall[1].borderRadiusPx, 12)
  assert.equal(view.tree().props.subList.items[0].props.accessories[0].tag, '已完成')
})

test('支持读取剪贴板图片导入；处理失败时如实标记失败态不造假成功', async () => {
  host.ipc.clipboard_read_files = async () => ({ files: ['E:\\clip\\shot.png'] })
  host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: 'E:\\clip\\shot_edited.png' })
  host.ipc.tool_image_process = async () => {
    throw new Error('图像编码失败')
  }

  const view = await open()
  await view.tree().props.filterBar.actions.find((a) => a.id === 'paste-clipboard').onAction()
  await tick(30)
  assert.equal(view.tree().props.subList.items.length, 1)

  const queueItem = view.tree().props.subList.items[0]
  await view.run(queueItem, '另存为导出')
  await tick(20)

  const tag = view.tree().props.subList.items[0].props.accessories[0].tag
  assert.equal(tag.value, '失败')
})
