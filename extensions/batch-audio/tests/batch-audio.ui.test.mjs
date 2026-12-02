// 批量音频转换界面测试：验证按需下载引导、特性探测动态显隐（audio-filters/speed）、以及零 Emoji/DLL
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import BatchAudioCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupAudioHost(host, { status = 'ready', extensions = [] } = {}) {
  host.ipc.tool_runtime_capabilities = async () => ({
    contractVersion: 1,
    platform: 'windows',
    domains: ['media'],
    capabilities: [
      { primitiveId: 'media.probe', domain: 'media', summary: '', ipcMethods: ['tool_media_probe'], requiredPermissions: ['media.read'], status, optionalExtensions: [] },
      { primitiveId: 'media.transcode', domain: 'media', summary: '', ipcMethods: ['tool_media_transcode_run'], requiredPermissions: ['media.process'], status, optionalExtensions: extensions }
    ]
  })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'ready',
    provisioned: true
  })
}

const fieldIds = (view) => view.tree().props.workbenchPanel.fields.map((f) => f.id)

test('batch-audio UI: 旧宿主未上报 audio-filters 与 speed 时，高级参数控件必须隐藏', async () => {
  const host = createHost()
  setupAudioHost(host, { status: 'ready', extensions: [] })
  const view = await mount(BatchAudioCommand, host)
  await tick(25)

  try {
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-audio-gain'), false)
    assert.equal(ids.includes('wb-audio-fade'), false)
    assert.equal(ids.includes('wb-speed'), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)
  } finally {
    view.unmount()
  }
})

test('batch-audio UI: 新宿主上报 audio-filters 与 speed 时动态展示控件，needs_provisioning 展示下载引擎引导', async () => {
  const host = createHost()
  setupAudioHost(host, { status: 'needs_provisioning', extensions: ['audio-filters', 'speed'] })
  const view = await mount(BatchAudioCommand, host)
  await tick(25)

  try {
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-audio-gain'), true)
    assert.equal(ids.includes('wb-audio-fade'), true)
    assert.equal(ids.includes('wb-speed'), true)

    const downloadBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'download-engine')
    assert.ok(downloadBtn, 'needs_provisioning 态应显示下载音频引擎按钮')
    await downloadBtn.onAction()
    await tick(25)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_ensure'))
  } finally {
    view.unmount()
  }
})
