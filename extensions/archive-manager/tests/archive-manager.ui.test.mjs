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

test('archive-manager UI: openDialogSelectPaths 正确解析宿主多选返回的对象数组 filePaths', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
      contractVersion: 1,
      platform: 'windows',
      domains: ['archive'],
      capabilities: []
    }
  })
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: [
      { path: 'E:\\pack\\dir-a', fileUrl: 'ztools-file://grant/1' },
      { path: 'E:\\pack\\dir-b', fileUrl: 'ztools-file://grant/2' }
    ]
  })
  const view = await mount(ArchiveManagerCommand)
  try {
    await tick(10)
    const filterBar = view.tree()?.props?.filterBar
    const actions = filterBar?.props?.actions || filterBar?.actions || []
    const pickFolderBtn = actions.find((a) => a.id === 'pick-folder')
    assert.ok(pickFolderBtn, '应存在添加待打包目录按钮')
    await pickFolderBtn.onAction()
    await tick(20)
    const items = view.tree()?.props?.subList?.items || []
    assert.equal(items.length, 2, '多选返回的对象数组 filePaths 必须完整解析，不得静默归零')
    assert.deepEqual(
      items.map((item) => item.props.subtitle),
      ['E:\\pack\\dir-a', 'E:\\pack\\dir-b']
    )
  } finally {
    view.unmount()
  }
})
