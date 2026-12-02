import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import PdfCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

test('pdf UI: 挂载后仅请求薄原语能力探测，零 dllplugin_call', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
      contractVersion: 1,
      platform: 'windows',
      domains: ['document'],
      capabilities: [
        {
          primitiveId: 'document.pdf.transform',
          domain: 'document',
          summary: 'transform',
          ipcMethods: ['tool_document_pdf_transform'],
          requiredPermissions: ['fs'],
          status: 'ready',
          optionalExtensions: ['qpdf']
        }
      ]
    }
  })

  const view = await mount(PdfCommand)
  try {
    await tick(10)
    assert.ok(view.tree)
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_capabilities'))
  } finally {
    view.unmount()
  }
})
