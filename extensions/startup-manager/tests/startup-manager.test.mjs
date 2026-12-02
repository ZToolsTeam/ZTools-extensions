import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, { commands } from '../dist/index.js'

const winItem = (extra = {}) => ({
  id: '1'.repeat(64),
  label: 'DemoApp',
  file: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
  domain: 'HKCU:64',
  scope: 'registry-hkcu',
  program: 'C:\\Program Files\\Demo\\demo.exe',
  args: ['--minimized'],
  scheduled: false,
  enabled: true,
  loaded: true,
  running: false,
  pid: null,
  programState: 'available',
  requiresAdmin: false,
  blockedReason: null,
  ...extra
})

test('1. [Plugin Bundle] startup-manager 双端统一入口符合布局一规范与深链映射，零 dllplugin_call', async () => {
  const host = createHost()
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.startup_manager = async (p) => {
    if (p.action === 'scan') {
      return {
        success: true,
        items: [
          winItem(),
          winItem({ id: '2'.repeat(64), label: 'ThirdPartySvc', scope: 'service', requiresAdmin: true }),
          winItem({ id: '3'.repeat(64), label: 'BootUpdater', scope: 'scheduled-task', scheduled: true, requiresAdmin: true })
        ],
        warnings: [],
        backups: []
      }
    }
    return { success: true, cancelled: true }
  }

  const defaultView = await mount(Command, host)
  await tick()
  assert.equal(defaultView.tree().props.isShowingDetail, false)
  assert.equal(defaultView.tree().props.navigationTitle, '启动管理')
  assert.equal(defaultView.tree().props.searchBarAccessory.props.value, 'all')
  assert.equal(defaultView.tree().props.filterBar.actions.length, 2)
  assert.equal(defaultView.items().length, 3)
  assert.ok(!host.ipcCalls.some(([m]) => m === 'dllplugin_call'))
  defaultView.unmount()

  const servicesView = await mount(commands['startup-services'], host)
  await tick()
  assert.equal(servicesView.tree().props.searchBarAccessory.props.value, 'service')
  assert.equal(servicesView.items().length, 1)
  servicesView.unmount()

  const tasksView = await mount(commands['startup-tasks'], host)
  await tick()
  assert.equal(tasksView.tree().props.searchBarAccessory.props.value, 'task')
  assert.equal(tasksView.items().length, 1)
  tasksView.unmount()
  await tick()
})
