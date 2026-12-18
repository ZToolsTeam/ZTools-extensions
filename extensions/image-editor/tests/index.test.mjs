import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import { createRealHost, HAS_REAL_ELECTRON_HOST, REAL_HOST_SKIP_REASON } from '../../shared/real-host-harness.mjs'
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

  // 默认精简字段 <= 5（避免挤占 previewCard），展开高级选项后调整：1:1 裁剪 + 水印 + 圆角
  const fields = view.tree().props.workbenchPanel.fields
  assert.ok(fields.length <= 5, `默认工作台字段应 <= 5，实际为 ${fields.length}`)
  assert.equal(fields.some((f) => f.id === 'watermarkText'), false)
  assert.equal(fields.some((f) => f.id === 'cornerRadius'), false)
  fields.find((f) => f.id === 'cropPreset').onChange('1:1')
  fields.find((f) => f.id === 'advancedOptions').onChange(true)
  await tick(20)
  const expandedFields = view.tree().props.workbenchPanel.fields
  expandedFields.find((f) => f.id === 'watermarkText').onChange('CONFIDENTIAL')
  expandedFields.find((f) => f.id === 'cornerRadius').onChange('12')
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

test('选择图片对话框异常时展示失败 Toast，用户主动取消时不提示错误', async () => {
  host.ipc.window_show_open_dialog = async () => {
    throw new Error('filters is invalid')
  }
  const view = await open()
  await view.tree().props.filterBar.actions.find((a) => a.id === 'add-images').onAction()
  await tick(20)
  assert.equal(host.lastToast()?.style, 'FAILURE')
  assert.equal(host.lastToast()?.title, '选择图片失败')
  assert.equal(host.lastToast()?.message, '无法打开图片选择对话框')

  const toastCountBeforeCancel = host.toasts.length
  host.ipc.window_show_open_dialog = async () => ({ canceled: true })
  await view.tree().props.filterBar.actions.find((a) => a.id === 'add-images').onAction()
  await tick(20)
  assert.equal(host.toasts.length, toastCountBeforeCancel, '用户取消选择不应弹出错误提示')
})

test(
  '真实宿主测试替身强制执行主进程契约校验并对齐单选/多选返回形态',
  { skip: REAL_HOST_SKIP_REASON },
  async () => {
    const realHost = createRealHost({ pluginId: 'image-editor' })
    try {
      const f1 = realHost.writeTempFile('photos/a.png', 'fake-png-1')
      const f2 = realHost.writeTempFile('photos/b.jpg', 'fake-jpg-2')
      const callOpen = globalThis.__ztoolsElectron.transport.methods.window_show_open_dialog

      // 1. 合法数组 filters + 单选 -> 真实返回 filePath
      realHost.queueOpenDialog([f1])
      const singleRes = await callOpen({
        messageId: 'm1',
        params: {
          title: '选择图片',
          filters: [{ name: '图片文件', extensions: ['png', 'jpg'] }],
          properties: ['openFile', 'multiSelections']
        }
      })
      assert.equal(singleRes.success, true)
      assert.equal(singleRes.data.canceled, false)
      assert.equal(singleRes.data.filePath, f1)

      // 2. 合法数组 filters + 多选 -> 真实返回 filePaths: [{ path, fileUrl? }]
      realHost.queueOpenDialog([f1, f2])
      const multiRes = await callOpen({
        messageId: 'm2',
        params: {
          title: '选择图片',
          filters: [{ name: '图片文件', extensions: ['png', 'jpg'] }],
          properties: ['openFile', 'multiSelections']
        }
      })
      assert.equal(multiRes.success, true)
      assert.equal(multiRes.data.canceled, false)
      assert.equal(Array.isArray(multiRes.data.filePaths), true)
      assert.deepEqual(
        multiRes.data.filePaths.map((entry) => entry.path),
        [f1, f2]
      )

      // 3. 非法 filters 必须被真实 validateMethodParams 拦截返回 INVALID_REQUEST
      const badRes = await callOpen({
        messageId: 'm3',
        params: { title: '非法', filters: 123 }
      })
      assert.equal(badRes.success, false)
      assert.equal(badRes.error?.code, 'INVALID_REQUEST')
      assert.equal(badRes.error?.details?.path, 'filters')
    } finally {
      await realHost.dispose()
      // 恢复全局测试宿主给后续同进程用例使用
      assert.equal(HAS_REAL_ELECTRON_HOST, true)
    }
  }
)
