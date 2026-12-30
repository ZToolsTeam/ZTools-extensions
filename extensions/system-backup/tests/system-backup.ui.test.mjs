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

const titles = (view, row) => view.actions(row).map(a => a.props.title)
const refresh = '刷新冲突预览'
const execute = '安全恢复快照'

test('system-backup UI: 选择路径被拒绝时提示失败，取消选择不报错且不会启用无效动作', async () => {
  const view = await mount(SystemBackupCommand)
  try {
    host.ipc.window_show_select_folder_dialog = async () => { throw new Error('未授权目录访问') }
    host.ipc.window_show_open_dialog = async () => { throw new Error('未授权文件访问') }
    await view.run(null, '选择备份输出目录...')
    assert.equal(host.lastToast().message, '未授权目录访问')
    view.tree().props.workbenchPanel.fields.find(f => f.id === 'bak-mode').onChange('restore')
    await tick()
    await view.run(null, '选择快照 ZIP...')
    assert.equal(host.lastToast().message, '未授权文件访问')
    await view.run(null, '选择恢复目标目录...')
    assert.equal(host.lastToast().message, '未授权目录访问')
    host.ipc.window_show_open_dialog = async () => ({ canceled: true })
    await view.run(null, '选择快照 ZIP...')
    assert.equal(host.toasts.length, 3)
    assert.ok(!titles(view).includes(refresh))
    assert.ok(!titles(view).includes(execute))
  } finally {
    view.unmount()
  }
})

test('system-backup UI: 工作台保留路径选择，引导行和动作面板只提供当前步骤可用的操作', async () => {
  // 宿主的可选 7z 扩展尚未安装，普通 ZIP 快照仍由内置 worker 处理。
  host.ipc.tool_runtime_capabilities = async () => ({
    platform: 'macos',
    capabilities: ['archive.create', 'archive.list', 'archive.extract'].map(primitiveId => ({
      primitiveId, status: 'needs_provisioning', optionalExtensions: []
    }))
  })
  host.ipc.tool_runtime_ensure = async () => { throw new Error('不应安装可选扩展') }
  host.ipc.window_show_open_dialog = async ({ properties }) => {
    if (Array.isArray(properties) && properties.includes('openDirectory')) {
      return { canceled: false, filePaths: ['D:\\Config\\vscode'] }
    }
    return { canceled: false, filePaths: ['D:\\Backups\\ztools-config-snapshot-20261208.zip'] }
  }
  host.ipc.window_show_select_folder_dialog = async () => ({
    canceled: false,
    folderPath: 'D:\\Backups\\Out'
  })
  host.ipc.tool_archive_list = async () => ({
    entries: []
  })

  const view = await mount(SystemBackupCommand)
  try {
    await tick(10)

    let tree = view.tree()
    assert.equal(tree.props.filterBar.props.actions?.length ?? 0, 0)
    assert.deepEqual(titles(view), ['选择配置文件...', '选择配置目录...', '选择备份输出目录...'])

    const backupFields = tree.props.workbenchPanel.fields
    const sourcesField = backupFields.find((f) => f.id === 'bak-sources')
    const outputField = backupFields.find((f) => f.id === 'bak-output-dir')
    assert.equal(typeof sourcesField?.action?.onAction, 'function')
    assert.equal(sourcesField.action.icon, 'folder')
    assert.equal(typeof outputField?.action?.onAction, 'function')
    assert.equal(outputField.action.icon, 'folder')

    assert.deepEqual(
      tree.props.subList.items.map((it) => it.props.id),
      ['guide-add-dirs', 'guide-add-files', 'guide-choose-output']
    )

    await view.run(view.item('guide-add-dirs'), '选择配置目录...')
    tree = view.tree()
    assert.equal(titles(view, tree.props.subList.items[0])[0], '选择备份输出目录...')
    assert.ok(!titles(view).some(t => t.includes('生成 ZIP 快照')))

    await tree.props.workbenchPanel.fields.find((f) => f.id === 'bak-output-dir').action.onAction()
    await tick()
    tree = view.tree()
    assert.equal(titles(view)[0], '生成 ZIP 快照 (1)')
    assert.equal(titles(view, tree.props.subList.items[0])[0], '生成 ZIP 快照 (1)')
    assert.ok(!titles(view).includes(refresh))

    tree.props.workbenchPanel.fields.find((f) => f.id === 'bak-mode').onChange('restore')
    await tick()
    tree = view.tree()
    assert.equal(tree.props.filterBar.props.actions?.length ?? 0, 0)
    assert.deepEqual(titles(view), ['选择快照 ZIP...', '选择恢复目标目录...'])

    const restoreFields = tree.props.workbenchPanel.fields
    assert.equal(restoreFields.find((f) => f.id === 'bak-snapshot-zip')?.action?.icon, 'folder')
    assert.equal(restoreFields.find((f) => f.id === 'bak-restore-dir')?.action?.icon, 'folder')

    assert.deepEqual(
      tree.props.subList.items.map((it) => it.props.id),
      ['guide-pick-snapshot', 'guide-choose-restore-dir']
    )

    await view.run(view.item('guide-pick-snapshot'), '选择快照 ZIP...')
    assert.ok(!titles(view).includes(refresh))
    assert.ok(!titles(view).includes(execute))
    assert.equal(host.ipcCalls.filter(([method]) => method === 'tool_archive_list').length, 0)

    await view.run(view.item('guide-choose-restore-dir'), '选择恢复目标目录...')
    assert.deepEqual(view.tree().props.subList.items.map((it) => it.props.id),
      ['guide-restore-status', 'guide-pick-snapshot', 'guide-choose-restore-dir'])
    assert.ok(titles(view).includes(refresh))
    assert.ok(!titles(view).includes(execute))
    const retry = view.actions(view.item('guide-restore-status')).find(action => action.props.title === refresh)
    assert.deepEqual(retry.props.shortcut, { modifiers: ['ctrl'], key: 'r' })
    host.ipc.tool_archive_list = async () => { throw new Error('归档暂时不可读') }
    await view.run(view.item('guide-restore-status'), refresh)
    assert.equal(host.lastToast().title, '归档安全检查未通过')
    assert.ok(!titles(view).includes(execute))

    host.ipc.tool_archive_list = async () => ({ entries: [
      { path: 'ztools-snapshot-manifest.json', sizeBytes: 100 },
      { path: 'config.json', sizeBytes: 15 }
    ] })
    host.ipc.filesystem_file_exists = async () => ({ exists: true })
    await view.run(view.item('guide-restore-status'), refresh)
    assert.equal(host.lastToast().title, '冲突预览已更新')
    assert.deepEqual(titles(view, view.item('diff:config.json')), [execute, refresh, '打开输出目录'])
    assert.deepEqual(view.actions(view.item('diff:config.json'))[1].props.shortcut, { modifiers: ['ctrl'], key: 'r' })
    host.setConfirm(false)
    await view.run(view.item('diff:config.json'), execute)
    assert.equal(host.confirms.length, 1)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_capabilities'))
    assert.ok(!host.ipcCalls.some(([m]) => m === 'tool_runtime_ensure'))
    assert.ok(!host.ipcCalls.some(([m]) => m === 'tool_archive_extract' || m === 'filesystem_copy_file'))

    view.tree().props.workbenchPanel.fields.find((f) => f.id === 'bak-mode').onChange('backup')
    await tick()
    assert.ok(!titles(view).includes(refresh))
    assert.ok(!titles(view).includes(execute))
  } finally {
    view.unmount()
  }
})

test('system-backup UI: 切换快照时清除旧结果，迟到的预览不能重新放开恢复操作', async () => {
  let archive = '/qa/a.zip'
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: [archive] })
  host.ipc.window_show_select_folder_dialog = async () => ({ canceled: false, folderPath: '/qa/restore' })
  host.ipc.filesystem_file_exists = async () => ({ exists: false })
  const valid = { entries: [{ path: 'ztools-snapshot-manifest.json' }, { path: 'old.cfg' }] }
  host.ipc.tool_archive_list = async () => valid
  const view = await mount(SystemBackupCommand)
  try {
    view.tree().props.workbenchPanel.fields.find(f => f.id === 'bak-mode').onChange('restore')
    await tick()
    await view.run(null, '选择快照 ZIP...')
    await view.run(null, '选择恢复目标目录...')
    assert.ok(titles(view).includes(execute))
    let finish
    host.ipc.tool_archive_list = () => new Promise(resolve => { finish = resolve })
    const pending = view.run(null, refresh)
    await tick()
    assert.ok(!titles(view).includes(execute))
    assert.ok(!titles(view).includes(refresh))

    archive = '/qa/b.zip'
    host.ipc.tool_archive_list = async () => ({ entries: [{ path: '../outside' }] })
    await view.run(null, '选择快照 ZIP...')
    assert.ok(!titles(view).includes(execute))
    assert.ok(titles(view).includes(refresh))
    finish(valid)
    await pending
    assert.ok(!titles(view).includes(execute))
    assert.equal(host.lastToast().title, '归档安全检查未通过')
    assert.equal(view.tree().props.isLoading, false)
    assert.ok(!host.ipcCalls.some(([method]) => method === 'tool_archive_extract'))
  } finally {
    view.unmount()
  }
})

test('system-backup UI: 无冲突预览后目标出现同名文件，或确认期间冲突变化，禁止恢复并要求重新预览', async () => {
  const manifest = 'ztools-snapshot-manifest.json'
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: ['/qa/a.zip'] })
  host.ipc.window_show_select_folder_dialog = async () => ({ canceled: false, folderPath: '/qa/restore' })
  host.ipc.tool_archive_list = async () => ({ entries: [{ path: manifest }, { path: 'prefs.txt' }] })
  let conflict = ''
  host.ipc.filesystem_file_exists = async ({ path }) => ({ exists: path === conflict })
  const view = await mount(SystemBackupCommand)
  try {
    view.tree().props.workbenchPanel.fields.find(f => f.id === 'bak-mode').onChange('restore')
    await tick()
    await view.run(null, '选择快照 ZIP...')
    await view.run(null, '选择恢复目标目录...')
    assert.ok(titles(view).includes(execute))

    conflict = '/qa/restore/' + manifest
    await view.run(null, execute)
    assert.equal(host.confirms.length, 0)
    assert.match(host.lastToast().message, /刷新冲突预览/)
    assert.ok(!titles(view).includes(execute))
    assert.ok(titles(view).includes(refresh))

    await view.run(null, refresh)
    assert.equal(view.item('diff:' + manifest).props.subtitle, conflict)
    assert.match(host.lastToast().message, /共 2 项.*同名冲突 1 项/)
    conflict = '/qa/restore/prefs.txt'
    await view.run(null, execute)
    assert.equal(host.confirms.length, 1)
    assert.match(host.confirms[0].title, /1 个同名冲突/)
    assert.match(host.lastToast().message, /刷新冲突预览/)
    assert.ok(!titles(view).includes(execute))
    assert.ok(titles(view).includes(refresh))
    assert.ok(!host.ipcCalls.some(([method]) => method === 'tool_archive_extract' || method === 'filesystem_copy_file'))
  } finally {
    view.unmount()
  }
})
