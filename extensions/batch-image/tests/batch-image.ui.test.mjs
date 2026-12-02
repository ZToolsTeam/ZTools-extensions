import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import BatchImageCommand from '../dist/index.js'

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
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_capabilities'))
  } finally {
    view.unmount()
  }
})
