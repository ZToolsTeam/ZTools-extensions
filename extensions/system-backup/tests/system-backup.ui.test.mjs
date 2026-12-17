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

test('system-backup UI: 备份与恢复未配置态暴露工作台路径操作、filterBar 主按钮与引导列表项', async () => {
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

    // 1. 备份模式未配置态：workbenchPanel 含路径选择行内按钮，filterBar 主按钮为 add-dirs，subList 含 3 个交互引导项
    let tree = view.tree()
    assert.equal(tree.props.filterBar.props.actions.length <= 2, true)
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['add-dirs', 'add-files']
    )
    assert.equal(tree.props.filterBar.props.actions[0].style, 'primary')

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

    // 触发引导项选择目录后，尚未选输出目录时主按钮切换为 choose-output-dir
    await view.run(tree.props.subList.items[0], '选择配置目录...')
    await tick(10)
    tree = view.tree()
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['choose-output-dir', 'add-dirs']
    )
    assert.equal(tree.props.filterBar.props.actions[0].style, 'primary')

    // 选择输出目录后，主按钮切换为 create-backup
    await tree.props.workbenchPanel.fields.find((f) => f.id === 'bak-output-dir').action.onAction()
    await tick(10)
    tree = view.tree()
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['create-backup', 'open-output']
    )
    assert.equal(tree.props.filterBar.props.actions[0].style, 'primary')

    // 2. 切换至恢复模式：未配置态 filterBar 主按钮为 pick-snapshot，workbenchPanel 含快照与目标目录按钮，subList 含 2 个引导项
    tree.props.workbenchPanel.fields.find((f) => f.id === 'bak-mode').onChange('restore')
    await tick(10)
    tree = view.tree()
    assert.equal(tree.props.filterBar.props.actions.length <= 2, true)
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['pick-snapshot', 'choose-restore-dir']
    )
    assert.equal(tree.props.filterBar.props.actions[0].style, 'primary')

    const restoreFields = tree.props.workbenchPanel.fields
    assert.equal(restoreFields.find((f) => f.id === 'bak-snapshot-zip')?.action?.icon, 'folder')
    assert.equal(restoreFields.find((f) => f.id === 'bak-restore-dir')?.action?.icon, 'folder')

    assert.deepEqual(
      tree.props.subList.items.map((it) => it.props.id),
      ['guide-pick-snapshot', 'guide-choose-restore-dir']
    )

    // 选完快照 ZIP 后主按钮切换为 choose-restore-dir
    await view.run(tree.props.subList.items[0], '选择快照 ZIP...')
    await tick(10)
    tree = view.tree()
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['choose-restore-dir', 'pick-snapshot']
    )
    assert.equal(tree.props.filterBar.props.actions[0].style, 'primary')

    // 选完恢复目标目录但归档无条目时，主按钮为 execute-restore，且引导列表保留反馈与重选入口
    await view.run(tree.props.subList.items[1], '选择恢复目标目录...')
    await tick(10)
    tree = view.tree()
    assert.deepEqual(
      tree.props.filterBar.props.actions.map((a) => a.id),
      ['execute-restore', 'rescan']
    )
    assert.deepEqual(
      tree.props.subList.items.map((it) => it.props.id),
      ['guide-restore-status', 'guide-pick-snapshot', 'guide-choose-restore-dir']
    )
  } finally {
    view.unmount()
  }
})
