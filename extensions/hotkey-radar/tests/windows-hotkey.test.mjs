import test, { afterEach, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, { commands } from '../dist/index.js'

let host
let views

beforeEach(() => {
  host = createHost()
  views = []
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.hotkey_probe = async (p) => ({
    success: true,
    checkedAt: new Date().toISOString(),
    results: p.combos.map((combo) => ({ combo, status: 'registered' }))
  })
})

afterEach(async () => {
  for (const v of views) v.unmount()
  await tick()
})

async function openWin(command = Command) {
  const v = await mount(command, host)
  views.push(v)
  await tick()
  return v
}

test('Windows 冲突模式 EmptyView：区分无占用冲突与搜索无匹配，支持重扫与清空搜索', async () => {
  const v = await openWin()
  assert.ok(v.items().length > 0)
  assert.equal(v.emptyView(), null)

  // 仅看已占用时筛选无冲突的关键词（如 Alt），应展示“未发现已被占用的高频热键”空状态
  await v.dropdown('conflict:occupied')
  await v.search('Alt')
  assert.equal(v.items().length, 0)
  assert.ok(v.emptyView())
  assert.equal(v.emptyView().props.title, '未发现已被占用的高频热键')
  assert.deepEqual(
    v.actions().map((a) => a.props.title),
    ['清空搜索词', '重新扫描占用', '全局热键冲突侦测雷达']
  )

  // 在该模式下触发重新扫描且模拟发现 Control+Alt+A 被占用
  host.ipc.hotkey_probe = async (p) => ({
    success: true,
    checkedAt: new Date().toISOString(),
    results: p.combos.map((combo) => ({
      combo,
      status: combo === 'Control+Alt+A' ? 'occupied' : 'registered'
    }))
  })
  await v.run(undefined, '重新扫描占用')
  await tick()
  assert.equal(v.emptyView(), null)
  assert.ok(v.items().some((it) => it.props.id === 'hk-ctrl-alt-a'))

  // 切回全部并搜索不存在关键词，展示搜索无匹配 EmptyView（与无占用提示文案区分）
  await v.dropdown('conflict')
  await v.search('NO_SUCH_HOTKEY_KEYWORD')
  assert.equal(v.items().length, 0)
  assert.ok(v.emptyView())
  assert.equal(v.emptyView().props.title, '未找到匹配的探测热键')
  assert.deepEqual(
    v.actions().map((a) => a.props.title),
    ['清空搜索词', '重新扫描占用']
  )

  await v.run(undefined, '清空搜索词')
  assert.equal(v.tree().props.searchText, '')
  assert.ok(v.items().length > 0)
  assert.equal(v.emptyView(), null)
})

test('Windows 速查模式 0 匹配渲染 EmptyView 并提供清空搜索与切回全部动作', async () => {
  const v = await openWin(commands['hotkey-cheatsheet'])
  await v.dropdown('sheet:vscode')
  await v.search('NO_SUCH_SHORTCUT_XYZ')
  assert.equal(v.items().length, 0)
  assert.ok(v.emptyView())
  assert.equal(v.emptyView().props.title, '未找到匹配的快捷键')
  assert.deepEqual(
    v.actions().map((a) => a.props.title),
    ['清空搜索词', '全部高频快捷键速查']
  )

  await v.run(undefined, '清空搜索词')
  assert.equal(v.tree().props.searchText, '')
  assert.ok(v.items().length > 0)
  assert.equal(v.emptyView(), null)
})

test('Windows 探测副标题明确说明接口不返回真实进程名且常见软件仅作参考', async () => {
  host.ipc.hotkey_probe = async (p) => ({
    success: true,
    checkedAt: new Date().toISOString(),
    results: p.combos.map((combo) => ({
      combo,
      status: combo === 'Control+Alt+A' ? 'occupied' : 'registered'
    }))
  })
  const v = await openWin()
  const occupied = v.item('hk-ctrl-alt-a')
  const free = v.item('hk-ctrl-alt-s')
  assert.match(occupied.props.subtitle, /系统未提供占用程序/)
  assert.match(occupied.props.subtitle, /Windows 接口不返回真实进程名/)
  assert.match(free.props.subtitle, /常见冲突参考/)
  assert.doesNotMatch(free.props.subtitle, /常被「.*」抢占/)
})
