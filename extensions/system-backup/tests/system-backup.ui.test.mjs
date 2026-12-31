import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import SystemBackupCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

test('system-backup UI: 启动不盲扫敏感路径，零 dllplugin_call', async () => {
  const view = await mount(SystemBackupCommand)
  try {
    await tick(10)
    assert.ok(view.tree())
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
    assert.equal(host.ipcCalls.some(([m]) => m === 'filesystem_get_file_size'), false)
  } finally {
    view.unmount()
  }
})
