import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, { commands, computeAdaptiveWatermarkLayout, getPresetWatermarkTemplates, resolveTemplate } from '../dist/index.js'

test('水印密度与模板参数：疏/中/密对应不同 tileCount，自定义用途实时替换', () => {
  const sparse = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 320, colorMode: 'dark' })
  const medium = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 220, colorMode: 'dark' })
  const dense = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 140, colorMode: 'dark' })
  assert.ok(sparse.effectiveGapPx > medium.effectiveGapPx && medium.effectiveGapPx > dense.effectiveGapPx)
  assert.ok(dense.tileCount > medium.tileCount && medium.tileCount > sparse.tileCount)
  const templates = getPresetWatermarkTemplates('宽带开户', '2026.12.01')
  const resolved = resolveTemplate(templates[0].rawText, '宽带开户', '2026.12.01')
  assert.ok(resolved.includes('宽带开户') && resolved.includes('2026.12.01'))
})

test('工作台面板支持直接编辑自定义水印文案、切换透明度与平铺密度，提供显式选择图片入口', async () => {
  const host = createHost()
  const view = await mount(Command, host)
  try {
    const barActions = view.tree().props.filterBar.actions
    assert.equal(barActions[0].id, 'pick')
    assert.equal(barActions[0].title, '选择图片')
    assert.equal(barActions[1].id, 'clipboard')

    const fields = () => view.tree().props.workbenchPanel.fields
    const businessField = fields().find((f) => f.id === 'business')
    assert.equal(businessField.type, 'text', '自定义用途文案应为直接可编辑的 text 输入框')
    assert.equal(businessField.value, '', '默认用途应为空而非预填“指定业务”')
    assert.equal(businessField.placeholder, '例如：仅供某平台实名认证使用')
    assert.ok(!view.text().includes('指定业务'), '界面不应包含硬编码“指定业务”')

    businessField.onChange('租房签约认证')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.title, /租房签约认证/)

    const opacityField = fields().find((f) => f.id === 'opacity')
    opacityField.onChange('35')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.subtitle, /35%/)

    const densityField = fields().find((f) => f.id === 'density')
    assert.ok(densityField, '应提供平铺密度调节')
    densityField.onChange('dense')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.subtitle, /密/)
  } finally {
    view.unmount()
  }
})

test('未填用途文案时拒绝导出并清晰提示；clipboard-fast 启动剪贴板无图时不弹红色失败 Toast，手动读取时才提示失败', async () => {
  const host = createHost()
  host.ipc.clipboard_read_image = async () => ({ success: true, useTempFile: false, image: '' })

  const fastView = await mount(commands['id-watermark-clipboard-fast'], host)
  try {
    await tick(15)
    assert.equal(
      host.toasts.some((t) => t.style === 'FAILURE'),
      false,
      '启动时剪贴板为空不应弹出红色失败 Toast'
    )
    assert.equal(
      fastView.tree().props.filterBar.summaryText,
      '剪贴板暂无图片，请复制图片或点击「选择图片」'
    )
    assert.equal(
      fastView.tree().props.subList.emptyText,
      '剪贴板暂无图片，请复制图片或点击「选择图片」'
    )

    // 用户显式手动点击「读取剪贴板」时仍按失败提示
    await fastView.tree().props.filterBar.actions.find((a) => a.id === 'clipboard').onAction()
    await tick(15)
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().title, /剪贴板中没有图片/)
  } finally {
    fastView.unmount()
  }

  // 加载一张有效 PNG 图片但保持用途为空 -> 导出时阻止并明确警告
  const png1x1Base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII='
  const pngBytes = Buffer.from(png1x1Base64, 'base64')
  host.reset()
  host.ipc.clipboard_read_image = async () => ({
    success: true,
    useTempFile: false,
    image: `data:image/png;base64,${png1x1Base64}`
  })
  const origCreateImageBitmap = globalThis.createImageBitmap
  const origOffscreenCanvas = globalThis.OffscreenCanvas
  globalThis.createImageBitmap = async () => ({ width: 100, height: 100, close() {} })
  globalThis.OffscreenCanvas = class {}
  try {
    const view = await mount(commands['id-watermark-clipboard-fast'], host)
    try {
      await tick(15)
      assert.equal(view.tree().props.subList.items.length, 1)
      await view.tree().props.filterBar.actions.find((a) => a.id === 'generate').onAction()
      await tick(15)
      assert.equal(host.lastToast().style, 'FAILURE')
      assert.match(host.lastToast().title, /请先填写具体水印用途/)
      assert.equal(
        host.ipcCalls.some(([m]) => m === 'clipboard_copy_image' || m === 'filesystem_write_file'),
        false,
        '未填写用途时不应渲染或写出带默认字样的图片'
      )
      assert.equal(pngBytes.length > 0, true)
    } finally {
      view.unmount()
    }
  } finally {
    globalThis.createImageBitmap = origCreateImageBitmap
    globalThis.OffscreenCanvas = origOffscreenCanvas
  }
})

test('选择图片对话框结果解析：单选 filePath、多选对象数组、旧字符串数组均可，多选不再报“文件选择结果无效”', async () => {
  const { extractOpenDialogPaths, pickImages } = await import('../dist/image-io.js')
  assert.deepEqual(extractOpenDialogPaths({ canceled: false, filePath: '/证件/身份证 正面.png', fileUrl: 'u' }), ['/证件/身份证 正面.png'])
  assert.deepEqual(
    extractOpenDialogPaths({ canceled: false, filePaths: [{ path: '/a.png', fileUrl: 'u1' }, { path: ' /b.jpg ' }, { path: '' }, null, 0] }),
    ['/a.png', '/b.jpg']
  )
  assert.deepEqual(extractOpenDialogPaths({ filePaths: ['/a.png', '/a.png', ''] }), ['/a.png'])
  assert.deepEqual(extractOpenDialogPaths({ canceled: false }), [])

  const host = createHost()
  const signal = new AbortController().signal
  // 取消返回 null，不读文件
  host.ipc.window_show_open_dialog = async () => ({ canceled: true })
  assert.equal(await pickImages(signal), null)
  // 多选对象数组：按顺序读取每个路径（读文件失败如实抛错，证明路径已被正确解析并送往宿主）
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: [{ path: '/a.png', fileUrl: 'u1' }, { path: '/b.png' }] })
  host.ipc.filesystem_read_file = async ({ path }) => { throw new Error(`读取失败:${path}`) }
  await assert.rejects(pickImages(signal), /读取失败:\/a\.png/)
  assert.ok(host.ipcCalls.some(([m, p]) => m === 'filesystem_read_file' && p.path === '/a.png'))
  // 未取消却无路径：报“文件选择结果无效”
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: [] })
  await assert.rejects(pickImages(signal), /文件选择结果无效/)
})
