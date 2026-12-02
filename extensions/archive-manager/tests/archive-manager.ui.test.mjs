import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ArchiveManagerCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

test('archive-manager UI: 挂载后探测能力，无 7z-family 时隐藏密码输入框，零 dllplugin_call', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
      contractVersion: 1,
      platform: 'windows',
      domains: ['archive'],
      capabilities: [
        { primitiveId: 'archive.create', domain: 'archive', summary: 'create', ipcMethods: ['tool_archive_create'], requiredPermissions: ['fs'], status: 'needs_provisioning', optionalExtensions: [] }
      ]
    }
  })
  const view = await mount(ArchiveManagerCommand)
  try {
    await tick(10)
    const fields = view.tree()?.props?.workbenchPanel?.fields || []
    assert.ok(Array.isArray(fields) && fields.length > 0)
    assert.equal(fields.some((f) => f.id === 'arc-password'), false)
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
  } finally {
    view.unmount()
  }
})
