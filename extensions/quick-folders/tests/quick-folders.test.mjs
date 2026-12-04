import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CUSTOM_FOLDERS_STORAGE_KEY,
  getDefaultFolders,
  expandEnvironmentVariables,
  buildFolders,
  buildTerminalCdCommand,
  addCustomFolder,
  updateCustomFolder
} from '../dist/logic.js'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import { createRealHost, REAL_HOST_SKIP_REASON } from '../../shared/real-host-harness.mjs'
import QuickFoldersCommand from '../dist/index.js'

test('QuickFolders 默认目录生成与分类测试', () => {
  const folders = getDefaultFolders({
    USERPROFILE: 'C:\\Users\\TestUser',
    APPDATA: 'C:\\Users\\TestUser\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\TestUser\\AppData\\Local',
    WINDIR: 'C:\\Windows',
    TEMP: 'C:\\Users\\TestUser\\AppData\\Local\\Temp'
  })

  assert.ok(folders.length >= 10, '应包含至少10个常用文件夹')

  const desktop = folders.find(f => f.id === 'desktop')
  assert.ok(desktop)
  assert.equal(desktop.path, 'C:\\Users\\TestUser\\Desktop')
  assert.equal(desktop.category, 'personal')

  const appdata = folders.find(f => f.id === 'appdata-roaming')
  assert.ok(appdata)
  assert.equal(appdata.path, 'C:\\Users\\TestUser\\AppData\\Roaming')
  assert.equal(appdata.category, 'system')

  const temp = folders.find(f => f.id === 'temp')
  assert.ok(temp)
  assert.equal(temp.category, 'temp')
})

test('QuickFolders 环境变量展开与边界测试', () => {
  const env = {
    USERPROFILE: 'C:\\Users\\Alice',
    SYSTEMROOT: 'C:\\Windows'
  }

  const expanded = expandEnvironmentVariables('%USERPROFILE%\\Documents', env)
  assert.equal(expanded, 'C:\\Users\\Alice\\Documents')

  const multiple = expandEnvironmentVariables('%SYSTEMROOT%\\Temp and %USERPROFILE%', env)
  assert.equal(multiple, 'C:\\Windows\\Temp and C:\\Users\\Alice')

  // 边界: 未定义变量置空
  const unknown = expandEnvironmentVariables('%NON_EXISTENT_VAR%\\test', env)
  assert.equal(unknown, '\\test')

  // 边界: 空输入与无百分号
  assert.equal(expandEnvironmentVariables('', env), '')
  assert.equal(expandEnvironmentVariables('D:\\regular\\path', env), 'D:\\regular\\path')
})

test('QuickFolders 按宿主真实目录生成：Windows 用户目录与被重定向的桌面', () => {
  const folders = buildFolders({
    home: 'D:\\Users\\alice',
    desktop: 'D:\\Users\\alice\\OneDrive\\桌面',
    downloads: '', documents: '', pictures: '', videos: '', music: '', appData: ''
  })
  const byId = Object.fromEntries(folders.map(f => [f.id, f]))
  assert.equal(byId.desktop.path, 'D:\\Users\\alice\\OneDrive\\桌面', '宿主给出的真实路径优先')
  assert.equal(byId.downloads.path, 'D:\\Users\\alice\\Downloads', '没读到的目录按主目录推断')
  assert.equal(byId['system-drive'].path, 'D:\\', '系统盘跟随主目录所在盘符')
  assert.equal(byId['appdata-roaming'].path, 'D:\\Users\\alice\\AppData\\Roaming')
  assert.ok(!folders.some(f => f.path.includes('Default')), '不能再出现 C:\\Users\\Default')
})

test('QuickFolders 按宿主真实目录生成：macOS 使用 POSIX 路径与 macOS 目录约定', () => {
  const folders = buildFolders({
    home: '/Users/bob', desktop: '/Users/bob/Desktop', downloads: '', documents: '', pictures: '',
    videos: '', music: '', appData: '/Users/bob/Library/Application Support'
  })
  const byId = Object.fromEntries(folders.map(f => [f.id, f]))
  assert.equal(byId.videos.path, '/Users/bob/Movies', 'macOS 的视频目录叫 Movies')
  assert.equal(byId.applications.path, '/Applications')
  assert.equal(byId.temp.path, '/tmp')
  assert.ok(folders.every(f => !f.path.includes('\\')), 'macOS 路径里不能混入反斜杠')
  assert.ok(!byId['system32'] && !byId['appdata-roaming'], 'macOS 上不出现 Windows 专属目录')
})

test('QuickFolders 宿主读不到主目录或返回脏数据时不编造路径', () => {
  assert.deepEqual(buildFolders({ home: '' }), [])
  assert.deepEqual(buildFolders(null), [])
  assert.deepEqual(buildFolders({ home: '   ' }), [])
})

test('QuickFolders 自定义收藏编辑：支持重命名与路径去重边界校验', () => {
  const added1 = addCustomFolder([], { path: 'E:\\work\\proj-a', name: '项目 A' }, 100)
  assert.equal(added1.ok, true)
  const added2 = addCustomFolder(added1.list, { path: 'E:\\work\\proj-b', name: '项目 B' }, 200)
  assert.equal(added2.ok, true)

  const renamed = updateCustomFolder(added2.list, added1.added.id, { path: 'E:\\work\\proj-a', name: '核心主仓' })
  assert.equal(renamed.ok, true)
  assert.equal(renamed.updated.name, '核心主仓')

  const dup = updateCustomFolder(renamed.list, added1.added.id, { path: 'e:\\WORK\\proj-b', name: '冲突' })
  assert.equal(dup.ok, false)
  assert.equal(dup.errorKey, 'errDuplicatePath')

  const empty = updateCustomFolder(renamed.list, added1.added.id, { path: '   ', name: '空' })
  assert.equal(empty.ok, false)
  assert.equal(empty.errorKey, 'errPathEmpty')

  const missing = updateCustomFolder(renamed.list, 'non-existent', { path: 'E:\\work\\x' })
  assert.equal(missing.ok, false)
  assert.equal(missing.errorKey, 'errNotFound')
})

test('[集成] 自定义收藏与系统常用目录分区清晰，支持打开目录/终端打开(含回退)/编辑收藏/分类筛选', { skip: REAL_HOST_SKIP_REASON }, async () => {
  const realHost = createRealHost({ pluginId: 'quick-folders' })
  try {
    const customDir = realHost.sandboxDirs.documents
    realHost.queueSelectFolderDialog(customDir)

    const view = await mount(QuickFoldersCommand)
    try {
      await tick(10)
      // 系统目录分区清晰呈现
      assert.ok(view.text().includes('个人常用目录'))
      assert.ok(view.text().includes('临时与缓存目录'))

      // 通过顶栏「添加收藏目录」真实走系统选目录 + 权限签发
      const addBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'add-folder')
      assert.ok(addBtn)
      await addBtn.onAction()
      await tick(10)
      assert.ok(view.text().includes('自定义收藏目录 (1)'))

      const customItem = view.items().find((it) => it.props.id.startsWith('custom-'))
      assert.ok(customItem)

      // 打开目录（走真实授权表检验）
      await view.run(customItem, '打开目录')
      await tick(5)
      assert.equal(realHost.shellCalls.opened.length, 1)

      // 终端打开：真实宿主无 shell_open_terminal 时优雅回退复制 cd 命令
      await view.run(customItem, '在终端中打开')
      await tick(5)
      assert.match(String(realHost.lastToast()?.title), /已复制终端进入命令/)

      // 分类下拉仅看自定义收藏
      await view.dropdown('custom')
      await tick(5)
      assert.equal(view.items().length, 1)
      assert.equal(view.items()[0].props.id, customItem.props.id)

      // 编辑自定义收藏名称
      await view.run(customItem, '编辑收藏…')
      const form = await mountPushed(realHost)
      try {
        await form.fill('name', '主仓库')
        await form.run(null, '保存到收藏')
        await tick(10)
      } finally {
        form.unmount()
      }
      assert.equal(view.item(customItem.props.id).props.title, '主仓库')
    } finally {
      view.unmount()
    }
  } finally {
    await realHost.dispose()
  }
})

test('buildTerminalCdCommand 跨平台终端切换命令转义边界测试', () => {
  assert.equal(buildTerminalCdCommand('E:\\work\\My Project'), 'cd /d "E:\\work\\My Project"')
  assert.equal(buildTerminalCdCommand('/Users/bob/My Dir'), "cd '/Users/bob/My Dir'")
  assert.equal(buildTerminalCdCommand("/Users/bob/O'Brien"), "cd '/Users/bob/O'\\''Brien'")
  assert.equal(buildTerminalCdCommand('   '), '')
})

test('QuickFolders 权限不足时引导重新选择目录授权并在授权后重试打开', async () => {
  const host = createHost()
  host.ipc.system_list_common_folders = async () => ({
    folders: [{ id: 'desktop', name: '桌面', path: 'D:\\Desktop', category: 'personal', exists: true }]
  })
  host.storage.set(
    CUSTOM_FOLDERS_STORAGE_KEY,
    JSON.stringify([{ id: 'custom-manual-1', name: '手填目录', path: 'D:\\ManualProj', pinned: false, createdAt: 1 }])
  )

  let authorized = false
  const openedPaths = []
  host.ipc.shell_open_path = async ({ fullPath }) => {
    if (!authorized) {
      throw Object.assign(new Error('Path is not authorized'), { code: 'PERMISSION_DENIED' })
    }
    openedPaths.push(fullPath)
    return { success: true }
  }
  host.ipc.window_show_select_folder_dialog = async (params) => {
    assert.equal(params.defaultPath, 'D:\\ManualProj')
    authorized = true
    return { canceled: false, folderPath: 'D:\\ManualProj' }
  }

  const view = await mount(QuickFoldersCommand, host)
  try {
    await tick(10)
    const item = view.item('custom-manual-1')
    assert.ok(item)
    assert.ok(view.actions(item).some((a) => a.props.title === '重新选择目录授权'))

    // 1. 权限不足且用户取消重新授权：给出清晰引导提示
    host.setConfirm(false)
    await view.run(item, '打开目录')
    await tick(10)
    assert.equal(openedPaths.length, 0)
    assert.match(String(host.lastToast()?.message), /重新选择目录授权/)

    // 2. 权限不足且用户确认重新授权：调用目录选择框授权并自动重试打开成功
    host.setConfirm(true)
    await view.run(item, '打开目录')
    await tick(15)
    assert.deepEqual(openedPaths, ['D:\\ManualProj'])
    assert.equal(host.lastToast()?.title, '已打开目录')
  } finally {
    view.unmount()
  }
})
