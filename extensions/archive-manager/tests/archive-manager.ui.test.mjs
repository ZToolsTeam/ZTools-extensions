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

test('archive-manager UI: 打开归档后顶栏显式展示关闭归档按钮、支持同名子目录/覆盖开关与先授权后确认删包', async () => {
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
    filePaths: ['D:\\Downloads\\sample.zip']
  })
  host.ipc.tool_archive_list = async () => ({
    success: true,
    data: {
      format: 'zip',
      encrypted: false,
      totalEntries: 1,
      totalUncompressedBytes: 128,
      entries: [{ path: '11111.txt', sizeBytes: 128, compressedBytes: 64, isDirectory: false, encrypted: false }]
    }
  })
  const dialogRequests = []
  host.ipc.window_show_select_folder_dialog = async (params) => {
    dialogRequests.push(params)
    return { canceled: false, folderPath: 'D:\\Target' }
  }
  const extractCalls = []
  host.ipc.tool_archive_extract = async (params) => {
    extractCalls.push(params)
    return {
      success: true,
      data: { taskId: params.taskId, extractedCount: 1, totalBytes: 128, outputDir: params.outputDir.path }
    }
  }
  const trashCalls = []
  host.ipc.shell_trash_item = async (params) => {
    trashCalls.push(params)
    return { success: true }
  }

  const view = await mount(ArchiveManagerCommand)
  try {
    await tick(10)
    const openBtn = (view.tree()?.props?.filterBar?.props?.actions || []).find((a) => a.id === 'pick-files')
    assert.ok(openBtn)
    await openBtn.onAction()
    await tick(20)

    const actions = view.tree()?.props?.filterBar?.props?.actions || []
    const closeBtn = actions.find((a) => a.id === 'close-archive')
    const extractBtn = actions.find((a) => a.id === 'extract-action')
    assert.ok(closeBtn, '打开归档后右上角应显式露出关闭归档按钮')
    assert.ok(extractBtn, '打开归档后右上角应保留解压主按钮')

    const fields = view.tree()?.props?.workbenchPanel?.fields || []
    const subdirField = fields.find((f) => f.id === 'arc-extract-subdir')
    const overwriteField = fields.find((f) => f.id === 'arc-overwrite')
    assert.equal(subdirField?.value, true)
    assert.equal(overwriteField?.value, false)

    overwriteField.onChange(true)
    await tick(10)
    const updatedExtractBtn = (view.tree()?.props?.filterBar?.props?.actions || []).find((a) => a.id === 'extract-action')
    await updatedExtractBtn.onAction()
    await tick(20)

    assert.equal(dialogRequests[0].defaultPath, 'D:\\Downloads')
    assert.equal(extractCalls[0].outputDir.path, 'D:\\Target\\sample')
    assert.equal(extractCalls[0].overwrite, true)

    // 测试关闭归档按钮：清空视图但不调用回收站
    await closeBtn.onAction()
    await tick(10)
    assert.equal(trashCalls.length, 0)
    assert.equal((view.tree()?.props?.subList?.items || []).length, 0)

    // 重新打开归档，验证移入回收站先授权父目录再确认再删除
    await openBtn.onAction()
    await tick(20)
    host.setConfirm(true)
    const rootActions = view.actions(view.tree())
    const trashAction = rootActions.find((a) => a?.props?.title === '移入回收站')
    assert.ok(trashAction)
    await trashAction.props.onAction()
    await tick(20)
    assert.equal(dialogRequests.length, 2)
    assert.equal(dialogRequests[1].defaultPath, 'D:\\Downloads')
    assert.equal(trashCalls.length, 1)
    assert.equal(trashCalls[0].fullPath, 'D:\\Downloads\\sample.zip')
  } finally {
    view.unmount()
  }
})

test('archive-manager UI: browse 模式下拖入压缩包触发 onFileInput 正常载入且不污染 workbenchFields', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: { contractVersion: 1, platform: 'windows', domains: ['archive'], capabilities: [] }
  })
  host.ipc.tool_archive_list = async () => ({
    success: true,
    data: {
      format: 'zip',
      encrypted: false,
      totalEntries: 1,
      totalUncompressedBytes: 64,
      entries: [{ path: 'dropped.txt', sizeBytes: 64, compressedBytes: 32, isDirectory: false, encrypted: false }]
    }
  })

  const view = await mount(ArchiveManagerCommand)
  try {
    await tick(10)
    const onFileInput = view.tree()?.props?.onFileInput
    assert.equal(typeof onFileInput, 'function')
    await onFileInput({ kind: 'file', paths: ['D:\\Downloads\\dropped.zip'] })
    await tick(20)
    const items = view.tree()?.props?.subList?.items || []
    assert.equal(items.length, 1)
    assert.equal(items[0].props.title, 'dropped.txt')
    const fields = view.tree()?.props?.workbenchPanel?.fields || []
    assert.equal(fields.filter((f) => f.id === 'arc-extract-subdir').length, 1)
  } finally {
    view.unmount()
  }
})
