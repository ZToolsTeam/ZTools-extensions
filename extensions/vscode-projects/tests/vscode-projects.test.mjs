import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import MacProjectsCommand from '../dist/mac-command.js'
import {
  addCustomScanDir,
  buildEditorCliCommand,
  CUSTOM_SCAN_DIRS_STORAGE_KEY,
  mergeProjectsWithCustom,
  normalizeCustomScanDirs,
  removeCustomScanDir,
  scanCustomScanDirs
} from '../dist/mac-service.js'
import { t } from '../dist/i18n.js'

const host = createHost()

function makeId(ch) {
  return ch.repeat(64)
}

function setupMockElectron(handlers) {
  const prev = globalThis.__ztoolsElectron
  globalThis.__ztoolsElectron = {
    transport: {
      methods: handlers
    }
  }
  return () => {
    if (prev === undefined) delete globalThis.__ztoolsElectron
    else globalThis.__ztoolsElectron = prev
  }
}

test.beforeEach(() => {
  host.reset()
  setRuntimeLocale('zh-CN')
})

test('自定义扫描目录纯函数：规范化、添加去重、移除与合并去重', () => {
  assert.deepEqual(
    normalizeCustomScanDirs(['D:\\work\\', 'd:/work', '', 'relative/path', '/Users/dev/repos']),
    ['D:\\work\\', '/Users/dev/repos']
  )
  const added1 = addCustomScanDir(['D:\\work'], 'D:\\work\\')
  assert.equal(added1.added, false)
  const added2 = addCustomScanDir(['D:\\work'], 'E:\\repos')
  assert.equal(added2.added, true)
  assert.deepEqual(added2.next, ['D:\\work', 'E:\\repos'])
  assert.deepEqual(removeCustomScanDir(added2.next, 'd:/work'), ['E:\\repos'])

  assert.equal(buildEditorCliCommand('cursor', 'D:\\work\\ZTools'), 'cursor "D:\\work\\ZTools"')
  assert.equal(buildEditorCliCommand('trae', '/Users/dev/my app'), 'trae "/Users/dev/my app"')

  const merged = mergeProjectsWithCustom(
    [{ id: makeId('a'), path: 'D:\\work\\ZTools', name: 'ZTools', editor: 'vscode', editorName: 'VS Code', family: 'vsc', kind: 'folder', lastOpenedMs: 1000, gitBranch: 'main', pathState: 'available', pathError: null }],
    [
      { id: 'custom:d:\\work\\ztools', path: 'D:\\work\\ZTools', name: 'ZTools', editor: 'vscode', editorName: '自定义目录', family: 'vsc', kind: 'folder', lastOpenedMs: null, gitBranch: null, pathState: 'available', pathError: null, isCustom: true },
      { id: 'custom:d:\\work\\new-repo', path: 'D:\\work\\new-repo', name: 'new-repo', editor: 'vscode', editorName: '自定义目录', family: 'vsc', kind: 'folder', lastOpenedMs: null, gitBranch: null, pathState: 'available', pathError: null, isCustom: true }
    ]
  )
  assert.deepEqual(merged.map(p => p.name), ['ZTools', 'new-repo'])
  assert.equal(merged[0].isCustom, undefined, 'IDE 历史记录优先保留')
  assert.equal(merged[1].isCustom, true)
})

test('用其他编辑器打开子菜单：命中同路径 Cursor 记录直启；未命中 Windsurf 复制 CLI 命令', async () => {
  const openedIds = []
  const vsId = makeId('1')
  const cursorId = makeId('2')
  const restore = setupMockElectron({
    recent_projects: async ({ params }) => {
      if (params.action === 'scan') {
        return {
          success: true,
          data: {
            success: true,
            sourcesRead: 2,
            skippedRemote: 0,
            warnings: [],
            projects: [
              { id: vsId, path: 'D:\\work\\ZTools', name: 'ZTools', editor: 'vscode', editorName: 'VS Code', family: 'vsc', kind: 'folder', lastOpenedMs: 2000, gitBranch: 'main', pathState: 'available', pathError: null },
              { id: cursorId, path: 'D:\\work\\ZTools', name: 'ZTools', editor: 'cursor', editorName: 'Cursor', family: 'vsc', kind: 'folder', lastOpenedMs: 1000, gitBranch: 'main', pathState: 'available', pathError: null }
            ]
          }
        }
      }
      if (params.action === 'open') {
        openedIds.push(params.id)
        return { success: true, data: { success: true, accepted: true, id: params.id, action: 'open' } }
      }
      return { success: true, data: { success: true } }
    }
  })

  try {
    const view = await mount(() => MacProjectsCommand({ platform: 'windows' }))
    await tick()
    const item = view.item(vsId)
    assert.ok(item)

    const actionTitles = view.actions(item).map(a => a.props.title)
    assert.ok(actionTitles.includes('用 Cursor 打开'))
    assert.ok(actionTitles.includes('用 Trae 打开'))
    assert.ok(actionTitles.includes('用 Windsurf 打开'))

    // 1. 用 Cursor 打开：命中真实 Cursor 记录 -> 直启 cursorId
    await view.run(item, '用 Cursor 打开')
    assert.deepEqual(openedIds, [cursorId])
    assert.match(String(host.lastToast().title), /Cursor/)

    // 2. 用 Windsurf 打开：无历史记录 -> 复制 CLI 启动命令
    await view.run(item, '用 Windsurf 打开')
    assert.equal(host.clipboard.text, 'windsurf "D:\\work\\ZTools"')
    assert.match(String(host.lastToast().title), /已复制 Windsurf 打开命令/)
    view.unmount()
  } finally {
    restore()
  }
})

test('自定义扫描目录：LocalStorage 持久化、自动扫描合并与管理页增删', async () => {
  host.storage.set(CUSTOM_SCAN_DIRS_STORAGE_KEY, JSON.stringify(['D:\\repos']))
  const restore = setupMockElectron({
    recent_projects: async ({ params }) => {
      if (params.action === 'scan') {
        return {
          success: true,
          data: { success: true, sourcesRead: 1, skippedRemote: 0, warnings: [], projects: [] }
        }
      }
      return { success: true, data: { success: true } }
    },
    filesystem_get_directory_contents: async ({ params }) => {
      if (params.path === 'D:\\repos') {
        return {
          success: true,
          data: {
            success: true,
            files: [
              { name: 'alpha-service', path: 'D:\\repos\\alpha-service', isDirectory: true, mtimeMs: 5000 },
              { name: 'node_modules', path: 'D:\\repos\\node_modules', isDirectory: true },
              { name: 'README.md', path: 'D:\\repos\\README.md', isDirectory: false }
            ]
          }
        }
      }
      return { success: false, error: { message: 'ENOENT' } }
    },
    window_show_select_folder_dialog: async () => ({
      success: true,
      data: { canceled: false, folderPath: 'E:\\more-repos' }
    })
  })

  try {
    const view = await mount(() => MacProjectsCommand({ platform: 'windows' }))
    await tick()
    assert.ok(view.items().some(i => i.props.title === 'alpha-service'), '应扫描出自定义目录下的项目')
    assert.ok(!view.items().some(i => i.props.title === 'node_modules'), '应忽略 node_modules')

    // 进入管理自定义扫描目录视图
    await view.run(null, '扫描目录 (1)')
    const dirView = await mountPushed(host)
    assert.equal(dirView.items().length, 1)
    assert.equal(dirView.items()[0].props.title, 'D:\\repos')

    // 通过目录选择器添加新目录
    await dirView.run(null, '选择文件夹添加')
    await tick()
    assert.deepEqual(JSON.parse(host.storage.get(CUSTOM_SCAN_DIRS_STORAGE_KEY)), ['D:\\repos', 'E:\\more-repos'])

    // 移除原目录
    await dirView.run(dirView.item('custom-dir:D:\\repos'), '移除此目录')
    await tick()
    assert.deepEqual(JSON.parse(host.storage.get(CUSTOM_SCAN_DIRS_STORAGE_KEY)), ['E:\\more-repos'])

    dirView.unmount()
    view.unmount()
  } finally {
    restore()
  }
})

test('自定义目录书签失效触发 PERMISSION_DENIED：记录 unauthorizedDirs 并在界面引导重新授权', async () => {
  host.storage.set(CUSTOM_SCAN_DIRS_STORAGE_KEY, JSON.stringify(['D:\\repos']))
  let authorized = false
  let dialogParams = null
  const restore = setupMockElectron({
    recent_projects: async ({ params }) => {
      if (params.action === 'scan') {
        return {
          success: true,
          data: { success: true, sourcesRead: 1, skippedRemote: 0, warnings: [], projects: [] }
        }
      }
      return { success: true, data: { success: true } }
    },
    filesystem_get_directory_contents: async ({ params }) => {
      if (!authorized) {
        return {
          success: false,
          error: { code: 'PERMISSION_DENIED', message: '路径未由当前窗口授权' }
        }
      }
      if (params.path === 'D:\\repos') {
        return {
          success: true,
          data: {
            success: true,
            files: [{ name: 'reauth-app', path: 'D:\\repos\\reauth-app', isDirectory: true, mtimeMs: 9000 }]
          }
        }
      }
      return { success: false, error: { message: 'ENOENT' } }
    },
    window_show_select_folder_dialog: async ({ params }) => {
      dialogParams = params
      authorized = true
      return { success: true, data: { canceled: false, folderPath: 'D:\\repos' } }
    }
  })

  try {
    // 1. 纯服务层：识别 PERMISSION_DENIED，不暴露原始底层错误到 warnings
    const firstScan = await scanCustomScanDirs(['D:\\repos'])
    assert.deepEqual(firstScan.unauthorizedDirs, ['D:\\repos'])
    assert.deepEqual(firstScan.warnings, [])
    assert.deepEqual(firstScan.projects, [])

    // 2. 界面层：展示重授权提示项，执行「重新授权目录」后恢复扫描并清除提示
    const view = await mount(() => MacProjectsCommand({ platform: 'windows' }))
    await tick()
    const unauthItem = view.item('unauthorized-dir-0')
    assert.ok(unauthItem, '界面应展示需要重新授权的目录项')
    assert.match(unauthItem.props.title, /需要重新授权目录：D:\\repos/)

    await view.run(unauthItem, '重新授权目录')
    await tick()
    assert.equal(dialogParams.defaultPath, 'D:\\repos')
    assert.equal(view.items().some(i => i.props.id === 'unauthorized-dir-0'), false, '重新授权成功后应移除未授权提示')
    assert.ok(view.items().some(i => i.props.title === 'reauth-app'), '重新授权后应自动扫描出项目')
    view.unmount()
  } finally {
    restore()
  }
})

test('i18n: 新增文案在 en-US 下无中文残留', () => {
  setRuntimeLocale('en-US')
  const keys = [
    'actionOpenWithOther', 'actionOpenWithSpecific', 'toastCopiedEditorCmdTitle',
    'actionManageScanDirs', 'scanDirsNavTitle', 'scanDirsAddPicker', 'scanDirsAddManual',
    'tagNeedsReauth', 'actionReauthorizeDir', 'scanDirsReauthDialogTitle',
    'scanDirsReauthItemTitle', 'scanDirsReauthItemSub', 'scanDirsReauthSuccess', 'scanDirsReauthFailed'
  ]
  for (const key of keys) {
    const text = t(key, { editor: 'Cursor', cmd: 'cursor "."', count: 2, dir: 'D:\\repos' })
    assert.ok(text.length > 0 && !/[\u4e00-\u9fa5]/.test(text), `en-US key ${key} 不应含中文: ${text}`)
  }
})
