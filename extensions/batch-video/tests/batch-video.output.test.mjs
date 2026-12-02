// 批量视频输出防覆盖与界面特性降级测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import * as batchVideo from '../dist/logic.js'
import BatchVideoCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupVideoHost(host, { status = 'ready', extensions = [] } = {}) {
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

test('batch-video 输出路径: 已存在同名文件时自动递增后缀，永不覆盖源文件或已有文件', async () => {
  const existing = new Set(['d:\\videos\\demo_ztools.mp4', 'd:\\videos\\demo_ztools_2.mp4'])
  const host = {
    filesystem_file_exists: async ({ path: p }) => existing.has(p.toLowerCase())
  }
  const reserved = new Set()
  const out = await batchVideo.chooseOutputPath('D:\\Videos\\demo.mp4', 'mp4', reserved, '20261127120000', host)
  assert.equal(out, 'D:\\Videos\\demo_ztools_3.mp4')
  assert.equal(batchVideo.isDerivedOutputName('demo_ztools_3.mp4'), true)
})

test('batch-video UI: 旧宿主未上报 geometry/speed 时隐藏旋转/翻转/裁剪/变速字段', async () => {
  const host = createHost()
  setupVideoHost(host, { status: 'ready', extensions: [] })
  const view = await mount(BatchVideoCommand, host)
  await tick(25)

  try {
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-rotate'), false)
    assert.equal(ids.includes('wb-flip'), false)
    assert.equal(ids.includes('wb-crop'), false)
    assert.equal(ids.includes('wb-speed'), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)
  } finally {
    view.unmount()
  }
})

test('batch-video UI: 新宿主上报 geometry/speed 时动态展示字段，needs_provisioning 展示下载引擎引导', async () => {
  const host = createHost()
  setupVideoHost(host, { status: 'needs_provisioning', extensions: ['geometry', 'speed'] })
  const view = await mount(BatchVideoCommand, host)
  await tick(25)

  try {
    const ids = fieldIds(view)
    assert.equal(ids.includes('wb-rotate'), true)
    assert.equal(ids.includes('wb-flip'), true)
    assert.equal(ids.includes('wb-crop'), true)
    assert.equal(ids.includes('wb-speed'), true)

    const downloadBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'download-engine')
    assert.ok(downloadBtn, 'needs_provisioning 态应显示下载视频引擎按钮')
    await downloadBtn.onAction()
    await tick(25)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_ensure'))
  } finally {
    view.unmount()
  }
})
