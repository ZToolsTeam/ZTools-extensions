import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Toast } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import WindowManagementCommand, { WINDOW_ACTIONS, commands } from '../dist/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'))

const host = createHost()
test.beforeEach(() => {
  host.reset()
  host.ipc.window_manage_list_actions = async () => WINDOW_ACTIONS.map(action => ({ name: action.id }))
})

test('窗口列表：宿主拒绝执行时显示失败原因，绝不静默报成功', async () => {
  host.ipc.window_manage_action = async () => ({ success: false, error: 'UIAccess sidecar is not running' })
  const view = await mount(WindowManagementCommand)
  try {
    await view.run(view.item('left-half'), '执行 左半屏 (Left Half)')
    assert.equal(host.lastToast().style, Toast.Style.Failure)
    assert.equal(host.lastToast().title, '窗口操作失败')
    assert.match(host.lastToast().message, /窗口操作未获宿主确认/)
    assert.deepEqual(host.ipcCalls.find(([m]) => m === 'window_manage_action')[1], { action: 'left-half' })
  } finally { view.unmount() }
})

test('窗口列表只展示宿主支持动作，包含 ASCII 布局比例标识与直达命令提示，不虚构不支持动作', async () => {
  host.ipc.window_manage_list_actions = async () => [{ name: 'left-half' }, { name: 'top-left' }, { name: 'next-display' }, { name: 'center-half' }]
  const view = await mount(WindowManagementCommand)
  try {
    assert.deepEqual(view.items().map(item => item.props.id), ['left-half', 'top-left', 'next-display'])
    assert.match(view.item('left-half').props.title, /^\[====\s+\]/)
    assert.match(view.item('next-display').props.title, /^\[-> SCR2 \]/)
    assert.equal(view.item('left-half').props.accessories[0].tag.value, 'no-view · win left')
    assert.equal(view.item('top-left').props.accessories[0].text, '未绑定全局热键')
    assert.doesNotMatch(JSON.stringify(view.tree()), /sixths|center-half/)
  } finally { view.unmount() }
})

test('间距与占比偏好持久化：通过 UI 表单修改并持久保存，重载后继续生效，声明 Win+macOS 双端', async () => {
  assert.ok(manifest.targets.some(t => t.id === 'windows-electron-any'))
  assert.ok(manifest.targets.some(t => t.id === 'macos-electron-any'))
  const view = await mount(WindowManagementCommand)
  try {
    assert.match(view.tree().props.filterBar.summaryText, /外边距 0px · 内间距 0px · 占比 90%/)
    const prefBtn = view.tree().props.filterBar.actions.find(a => a.id === 'preferences')
    assert.ok(prefBtn)
    prefBtn.onAction()
    await tick()
    const form = await mountPushed(host)
    try {
      await form.fill('outerGap', '12')
      await form.fill('innerGap', '8')
      await form.fill('percentage', '85')
      await form.fill('cycleMode', 'disabled')
      await form.run(null, '保存偏好')
      await tick()
    } finally { form.unmount() }
    assert.match(view.tree().props.filterBar.summaryText, /外边距 12px · 内间距 8px · 占比 85%/)
    const raw = host.storage.get('ztools-window-management-preferences-v1')
    assert.ok(raw)
    assert.deepEqual(JSON.parse(raw), { outerGap: 12, innerGap: 8, percentage: 0.85, cycleMode: 'disabled' })
  } finally { view.unmount() }
})

test('动作清单失败时不显示全部；重新读取成功后恢复列表', async () => {
  host.ipc.window_manage_list_actions = async () => { throw new Error('原生接口不可用') }
  const view = await mount(WindowManagementCommand)
  try {
    assert.deepEqual(view.items().map(item => item.props.id), ['no-actions'])
    assert.match(view.tree().props.filterBar.summaryText, /原生接口不可用/)
    host.ipc.window_manage_list_actions = async () => [{ name: 'right-half' }]
    await view.tree().props.filterBar.actions[0].onAction()
    await tick()
    assert.deepEqual(view.items().map(item => item.props.id), ['right-half'])
  } finally { view.unmount() }
})

test('高频直达命令：plugin.json 声明 5 个 no-view 入口并与 en-US 同步，执行成功返回 HUD 文案', async () => {
  const directCodes = [
    ['win-left-half', 'left-half'],
    ['win-right-half', 'right-half'],
    ['win-maximize', 'maximize'],
    ['win-center', 'center'],
    ['win-next-display', 'next-display']
  ]
  for (const [code, actionId] of directCodes) {
    const feature = manifest.features.find(f => f.code === code)
    assert.ok(feature, `缺少 feature: ${code}`)
    assert.equal(feature.mode, 'no-view')
    assert.ok(manifest.i18n['en-US'].features[code], `缺少 en-US 翻译: ${code}`)

    host.reset()
    host.ipc.window_manage_action = async (payload) => {
      assert.deepEqual(payload, { action: actionId })
      return { success: true }
    }
    const msg = await commands[code]()
    assert.match(msg, /已调整/)
  }
})

test('高频直达命令：宿主拒绝时抛错并弹失败 Toast，绝不静默报成功', async () => {
  host.ipc.window_manage_action = async () => ({ success: false, error: '当前无活动窗口' })
  await assert.rejects(commands['win-maximize'](), /当前无活动窗口/)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '窗口操作失败')
})

test('featureCode 视图兼容：win-display 默认筛选显示器，win-center 挂载时自动触发一次居中', async () => {
  const executed = []
  host.ipc.window_manage_action = async (payload) => {
    executed.push(payload.action)
    return { success: true }
  }
  const displayView = await mount(commands['win-display'])
  try {
    assert.deepEqual(displayView.items().map(item => item.props.id), ['next-display', 'previous-display'])
  } finally { displayView.unmount() }

  const directView = await mount(() => WindowManagementCommand({ featureCode: 'win-center' }))
  try {
    await tick()
    assert.deepEqual(executed, ['center'])
    assert.ok(directView.items().length > 1, '仍保留完整列表视图')
  } finally { directView.unmount() }
})
