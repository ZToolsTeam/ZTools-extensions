import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ColorPickerCommand, {
  commands,
  generateColorScale,
  generateCssScaleVariables,
  pickScreenColor,
  saveColorHistory,
  suggestAccessibleColor
} from '../dist/index.js'
import { parseColor, rgbToOklch, calculateContrast } from '../dist/converter.js'

const host = createHost()
test.beforeEach(() => host.reset())

test('OKLCH 与 CSS Color 4 参考值一致', () => {
  const ref = { '#FF0000': 'oklch(62.8% 0.2577 29.23)', '#00FF00': 'oklch(86.64% 0.2948 142.5)', '#0000FF': 'oklch(45.2% 0.3132 264.05)', '#FFFFFF': 'oklch(100% 0 none)', '#808080': 'oklch(59.99% 0 none)' }
  for (const [hex, css] of Object.entries(ref)) assert.equal(rgbToOklch(parseColor(hex).rgb).css, css)
})

test('多种输入写法得到同一颜色；非法输入标记为无效', () => {
  for (const input of ['#0A84FF', '0a84ff', 'rgb(10, 132, 255)']) assert.equal(parseColor(input).hex, '#0A84FF')
  assert.equal(parseColor('#abc').hex, '#AABBCC')
  assert.equal(parseColor('orange').hex, '#FFA500')
  for (const bad of ['', 'nonsense', '#12345', 'rgb(300,0,0,0,0)']) assert.equal(parseColor(bad).isValid, false, bad)
  assert.equal(Math.round(calculateContrast({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })), 21)
})

test('界面：零示例假色板、提供屏幕取色与读剪贴板顶栏入口；输入颜色后可复制各种写法与 50-950 CSS 变量', async () => {
  const view = await mount(ColorPickerCommand)
  try {
    assert.ok(!view.text().includes('ZTools Accent Blue'))
    const filterActions = view.tree().props.filterBar?.actions || []
    assert.ok(filterActions.some((a) => a.id === 'pick-screen-color'), '顶栏应提供屏幕取色入口')
    assert.ok(filterActions.some((a) => a.id === 'read-clipboard'), '顶栏应提供读剪贴板入口')

    await view.search('#FF0000')
    await view.run(view.item('fmt-oklch'), '复制')
    assert.equal(host.clipboard.text, 'oklch(62.8% 0.2577 29.23)')

    const detailMd = view.item('fmt-hex').props.detail.props.markdown
    assert.match(detailMd, /50–950 色阶/)
    assert.match(detailMd, /--color-primary-500: #FF0000;/)

    await view.run(view.item('fmt-css-scale'), '复制')
    assert.match(host.clipboard.text, /--color-primary-50:/)
    assert.match(host.clipboard.text, /--color-primary-950:/)
  } finally {
    view.unmount()
  }
})

test('自动识别剪贴板色值并在挂载时回填', async () => {
  host.clipboard.text = '#3B82F6'
  const view = await mount(ColorPickerCommand)
  try {
    await tick(5)
    assert.equal(view.item('fmt-hex').props.title, '#3B82F6')
  } finally {
    view.unmount()
  }
})

test('50-950 色阶生成、CSS 变量导出与 WCAG AA 合规色推荐', () => {
  const parsed = parseColor('#3B82F6')
  const scale = generateColorScale(parsed.rgb)
  assert.equal(scale.length, 11)
  assert.equal(scale.find((s) => s.step === 500)?.hex, '#3B82F6')
  const cssVars = generateCssScaleVariables(parsed, scale)
  assert.match(cssVars, /^:root \{[\s\S]*--color-primary-50:[\s\S]*--color-primary-950:[\s\S]*\}$/)

  const suggested = suggestAccessibleColor(parsed.rgb, { r: 255, g: 255, b: 255 }, 4.5)
  assert.ok(suggested && suggested.ratio >= 4.5)
  assert.equal(suggestAccessibleColor({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, 4.5), null)
})

test('屏幕取色：真实宿主链路返回 native 色值；无宿主能力时诚实抛错绝不造假色值', async () => {
  assert.equal(typeof commands['quick-pick-color'], 'function')
  assert.equal(typeof commands['pick-screen-color'], 'function')

  // 1. 通过 hostOverride 走真实跨平台 screen_pick_color 协议
  const picked = await pickScreenColor({
    screen_pick_color: async (params) => {
      assert.equal(params.restoreWindow, true)
      return { ok: true, hex: '#30D158', rgb: { r: 48, g: 209, b: 88 }, x: 320, y: 240 }
    }
  })
  assert.equal(picked.source, 'native')
  assert.equal(picked.hex, '#30D158')
  assert.equal(picked.x, 320)
  assert.equal(picked.y, 240)

  // 2. 用户取消取色时抛出 AbortError
  await assert.rejects(
    () =>
      pickScreenColor({
        screen_pick_color: async () => ({ ok: false, canceled: true })
      }),
    (err) => err?.name === 'AbortError'
  )

  // 3. 宿主报 TCC 录屏权限错误时透传标准权限错误码
  await assert.rejects(
    () =>
      pickScreenColor({
        screen_pick_color: async () => ({ ok: false, permissionDenied: true, error: 'SCREEN_RECORDING_PERMISSION_DENIED' })
      }),
    (err) => err?.code === 'SCREEN_RECORDING_PERMISSION_DENIED'
  )

  // 4. 无屏幕取色接口时诚实抛出 SCREEN_PICKER_UNAVAILABLE，严禁模拟假色值
  await assert.rejects(
    () => pickScreenColor({}),
    (err) => err?.code === 'SCREEN_PICKER_UNAVAILABLE'
  )
})

test('取色历史持久化并在界面展示，支持清空历史二次确认', async () => {
  await saveColorHistory({
    hex: '#30D158',
    rgb: { r: 48, g: 209, b: 88 },
    hsl: { h: 135, s: 64, l: 50 },
    hsv: { h: 135, s: 77, v: 82 },
    x: 120,
    y: 240,
    source: 'native',
    pickedAt: Date.now()
  })
  const view = await mount(ColorPickerCommand)
  try {
    await tick(5)
    const histItem = view.items().find((i) => String(i.props.id).startsWith('hist-'))
    assert.ok(histItem, '左栏应展示取色历史')
    assert.equal(histItem.props.title, '#30D158')
    const filterActions = view.tree().props.filterBar?.actions || []
    assert.equal(filterActions.length, 2, '顶栏只应保留屏幕取色与读剪贴板两个按钮')
    assert.ok(!filterActions.some((a) => a.id === 'clear-history'), '清空历史不应出现在顶栏')
    assert.ok(view.actions(histItem).some((a) => a.props.title === '清空历史'), '清空历史保留在历史条目动作面板')

    host.setConfirm(false)
    await view.run(histItem, '清空历史')
    assert.equal(JSON.parse(host.storage.get('color_picker_history')).length, 1)

    host.setConfirm(true)
    await view.run(histItem, '清空历史')
    assert.equal(JSON.parse(host.storage.get('color_picker_history')).length, 0)
  } finally {
    view.unmount()
  }
})

test('收藏到调色板会持久化；清空需要确认', async () => {
  let view = await mount(ColorPickerCommand)
  await view.search('#0A84FF')
  await view.run(view.item('fmt-hex'), '收藏到调色板')
  view.unmount()
  view = await mount(ColorPickerCommand)
  const saved = view.items().find((i) => i.props.title === '#0A84FF' && i.props.icon === 'star')
  assert.ok(saved, '重新打开后仍在调色板里')
  host.setConfirm(false)
  await view.run(saved, '清空调色板')
  assert.equal(JSON.parse(host.storage.get('color_picker_palette')).length, 1)
})

test('[故障注入] 读取调色板失败时提示；此时收藏不会用空列表覆盖已有数据', async () => {
  host.storage.set('color_picker_palette', JSON.stringify([{ id: 'c1', name: '#111111', hex: '#111111', savedAt: '' }]))
  host.faults.storageRead = new Error('数据库被占用')
  const view = await mount(ColorPickerCommand)
  assert.ok(host.toasts.some((t) => /读取调色板失败/.test(String(t.title))))
  await view.search('#222222')
  await view.run(view.item('fmt-hex'), '收藏到调色板')
  assert.match(String(host.lastToast().title), /收藏失败/)
  assert.equal(JSON.parse(host.storage.get('color_picker_palette')).length, 1)
})

test('从调色板移除单个颜色需要确认：取消不删，确认后才删', async () => {
  host.storage.set('color_picker_palette', JSON.stringify([
    { id: 'c1', name: '#111111', hex: '#111111', savedAt: '' },
    { id: 'c2', name: '#222222', hex: '#222222', savedAt: '' }
  ]))
  const view = await mount(ColorPickerCommand)
  await tick(5)
  host.setConfirm(false)
  await view.run(view.item('c1'), '从调色板移除')
  assert.equal(host.confirms.at(-1).title, '从调色板移除 #111111？')
  assert.equal(JSON.parse(host.storage.get('color_picker_palette')).length, 2)
  host.setConfirm(true)
  await view.run(view.item('c1'), '从调色板移除')
  assert.deepEqual(JSON.parse(host.storage.get('color_picker_palette')).map((c) => c.id), ['c2'])
  assert.equal(host.lastToast().title, '已移除 #111111')
})

test('对比度检测支持从顶栏与动作面板直接屏幕取色填入前景色和背景色', async () => {
  const pickedQueue = [
    { ok: true, hex: '#112233', rgb: { r: 17, g: 34, b: 51 }, x: 10, y: 20 },
    { ok: true, hex: '#FFFFFF', rgb: { r: 255, g: 255, b: 255 }, x: 30, y: 40 },
    { ok: true, hex: '#445566', rgb: { r: 68, g: 85, b: 102 }, x: 50, y: 60 }
  ]
  host.ipc.screen_pick_color = async () => pickedQueue.shift()

  const view = await mount(commands['contrast-check'])
  try {
    // 初始空态：顶栏 1 个屏幕取色按钮，hint 动作面板也有屏幕取色
    let barActions = view.tree().props.filterBar?.actions || []
    assert.equal(barActions.length, 1)
    assert.equal(barActions[0].id, 'pick-screen-color')
    assert.ok(view.actions(view.item('hint')).some((a) => a.props.title === '屏幕取色'))

    // 第一次从顶栏取色：填入前景色，展示白底/黑底对比度
    await barActions[0].onAction()
    await tick(10)
    assert.equal(view.tree().props.searchText, '#112233')
    assert.ok(view.item('on-white'))
    barActions = view.tree().props.filterBar?.actions || []
    assert.equal(barActions.length, 1)

    // 第二次从动作面板取色：自动追加背景色，形成双色对比，顶栏出现交换按钮（共 2 个）
    await view.run(view.item('on-white'), '屏幕取色')
    await tick(10)
    assert.equal(view.tree().props.searchText, '#112233 #FFFFFF')
    assert.equal(view.item('pair').props.title, '#112233 在 #FFFFFF 上')
    barActions = view.tree().props.filterBar?.actions || []
    assert.equal(barActions.length, 2)
    assert.deepEqual(barActions.map((a) => a.id), ['pick-screen-color', 'swap-colors'])
    assert.ok(view.actions(view.item('pair')).some((a) => a.props.title === '屏幕取色'))

    // 第三次取色：开启新一轮比较
    await barActions[0].onAction()
    await tick(10)
    assert.equal(view.tree().props.searchText, '#445566')
  } finally {
    view.unmount()
  }
})

test('屏幕取色：宿主 IPC 失败信封按结构化错误码识别录屏权限，其他失败如实透传原因', async () => {
  // 宿主（screen_pick_color 权限预检）返回 PERMISSION_DENIED + 细分 hostCode，消息语言与插件无关
  for (const message of ['Screen Recording permission is required', '缺少系统屏幕录制权限', 'opaque']) {
    await assert.rejects(
      () => pickScreenColor({
        screen_pick_color: async () => ({ success: false, error: { code: 'PERMISSION_DENIED', message, details: { hostCode: 'SCREEN_RECORDING_PERMISSION_DENIED' } } })
      }),
      (err) => err?.code === 'SCREEN_RECORDING_PERMISSION_DENIED' && /屏幕录制|Screen Recording/.test(err.message)
    )
  }
  // 仅有细分 hostCode（标准码不是 PERMISSION_DENIED）同样识别
  await assert.rejects(
    () => pickScreenColor({
      screen_pick_color: async () => ({ success: false, error: { code: 'SCREEN_ERROR', message: 'x', details: { hostCode: 'SCREEN_RECORDING_PERMISSION_DENIED' } } })
    }),
    (err) => err?.code === 'SCREEN_RECORDING_PERMISSION_DENIED'
  )
  // 已授权但捕获失败（SCREEN_ERROR）不能误报为缺权限，原因原样透传
  await assert.rejects(
    () => pickScreenColor({
      screen_pick_color: async () => ({ success: false, error: { code: 'SCREEN_ERROR', message: '无法捕获屏幕画面', details: { hostCode: 'SCREEN_PICK_CAPTURE_FAILED' } } })
    }),
    (err) => err?.code !== 'SCREEN_RECORDING_PERMISSION_DENIED' && err?.message === '无法捕获屏幕画面'
  )
  const enCapture = 'Unable to capture screen; please check system Screen Recording permission'
  await assert.rejects(
    () => pickScreenColor({
      screen_pick_color: async () => ({ success: false, error: { code: 'SCREEN_ERROR', message: enCapture, details: { hostCode: 'SCREEN_PICK_CAPTURE_FAILED' } } })
    }),
    (err) => err?.code !== 'SCREEN_RECORDING_PERMISSION_DENIED' && err?.message === enCapture
  )
})
