// 清理范围与结果提示：只清理用户看得到并勾选的文件，失败如实提示，聊天媒体默认不勾选
import test from 'node:test'
import assert from 'node:assert/strict'
import { Toast } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import WechatCleanerCommand from '../dist/index.js'
import * as logic from '../dist/logic.js'

const HOME = 'C:\\Users\\tester'
const DOCS = `${HOME}\\Documents`
const XW = `${DOCS}\\xwechat_files`

function fileEntry(path, size) {
  return { name: path.split('\\').pop(), path, is_dir: false, size, mtime: 1725000000 }
}

// 70 个朋友圈缓存（默认勾选分类）+ 3 个聊天视频（体积最大，默认不勾选）+ 1 个聊天图片 + 1 个聊天数据库
function buildFixture() {
  const files = []
  for (let i = 0; i < 70; i++) files.push(fileEntry(`${XW}\\wxid_a\\cache\\sns_${i}.data`, 10_000 + i))
  for (let i = 0; i < 3; i++) files.push(fileEntry(`${XW}\\wxid_a\\msg\\video\\v${i}.mp4`, 900_000 + i))
  files.push(fileEntry(`${XW}\\wxid_a\\msg\\attach\\img.dat`, 50_000))
  files.push(fileEntry(`${XW}\\wxid_a\\db_storage\\message\\message_0.db`, 800_000))
  files.push(fileEntry(`${XW}\\wxid_a\\business\\favorite\\data\\fav1.bin`, 700_000))
  return files.sort((a, b) => b.size - a.size)
}

function installWechatHost(host, files) {
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }
    if (!map[name]) throw new Error(`未知目录 ${name}`)
    return { path: map[name] }
  }
  host.ipc.system_search_files = async ({ query }) => {
    if (query === `dir:${XW}`) {
      return {
        files: files.slice(),
        subdirs: [{ name: 'wxid_a', path: `${XW}\\wxid_a`, file_count: files.length, total_bytes: 0 }],
        total_matches: files.length,
        total_bytes: files.reduce((s, f) => s + f.size, 0)
      }
    }
    return { files: [], subdirs: [], total_matches: 0, total_bytes: 0 }
  }
}

async function waitFor(view, predicate, rounds = 200) {
  for (let i = 0; i < rounds; i++) {
    if (predicate(view.tree())) return
    await tick(2)
  }
  throw new Error('等待界面状态超时')
}

function subItems(view) {
  return view.tree().props.subList.items
}

function cleanAction(view, item) {
  return view.actions(item).find(a => a.props.title.startsWith('清理已勾选'))
}

test('默认勾选只覆盖显示出来的文件，聊天视频、聊天图片与数据库不勾选', async () => {
  const host = createHost()
  const files = buildFixture()
  installWechatHost(host, files)
  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)

  const items = subItems(view)
  assert.equal(items.length, logic.WECHAT_FILE_DISPLAY_LIMIT, '右侧最多显示 60 个文件')
  const checked = items.filter(it => it.props.checked === true)
  assert.ok(checked.length > 0)
  for (const it of items) {
    if (/\.(?:mp4|dat|db)$/.test(it.props.title) || it.props.title === 'fav1.bin') {
      assert.notEqual(it.props.checked, true, `${it.props.title} 不应默认勾选`)
    }
  }
  const db = items.find(it => it.props.title === 'message_0.db')
  assert.equal(db.props.checkable, false)
  assert.match(db.props.subtitle, /受保护，不会被清理/)
  assert.doesNotMatch(view.text(), /硬件级/)
  const fav = items.find(it => it.props.title === 'fav1.bin')
  assert.equal(fav.props.accessories[1].tag.value, '用途未识别')

  // 清理时只把显示出来且勾选的文件交给宿主
  const trashed = []
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    trashed.push(fullPath)
    return { success: true }
  }
  await cleanAction(view, items[0]).props.onAction()
  await tick(20)
  assert.equal(host.confirms.length, 1)
  assert.match(host.confirms[0].title, new RegExp(`把 ${checked.length} 个文件移入回收站`))
  const visiblePaths = new Set(items.map(it => files.find(f => f.name === it.props.title)?.path))
  assert.equal(trashed.length, checked.length)
  for (const p of trashed) {
    assert.ok(visiblePaths.has(p), `清理了没显示出来的文件：${p}`)
    assert.doesNotMatch(p, /\.mp4$|\.dat$|\.db$|fav1\.bin$/)
  }
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.match(host.lastToast().title, new RegExp(`已移入回收站 ${checked.length} 个文件`))
})

test('部分文件移入回收站失败时提示失败，不显示“清理完成”', async () => {
  const host = createHost()
  const files = buildFixture()
  installWechatHost(host, files)
  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)
  const failing = files.find(f => f.name === 'sns_69.data').path
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    if (fullPath === failing) throw Object.assign(new Error('文件被占用'), { code: 'SHELL_ERROR' })
    return { success: true }
  }
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(20)
  const toast = host.toasts.find(t => t.style !== Toast.Style.Animated && /回收站|失败/.test(t.title))
  assert.equal(toast.style, Toast.Style.Failure)
  assert.match(toast.title, /1 个文件未能移入回收站/)
  assert.match(toast.message, /文件被占用/)
  assert.equal(host.toasts.some(t => /清理完成/.test(t.title)), false)
})

test('取消确认不删除任何文件；没有勾选时不弹确认也不调用宿主', async () => {
  const host = createHost()
  const files = buildFixture()
  installWechatHost(host, files)
  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)
  const trashed = []
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    trashed.push(fullPath)
    return { success: true }
  }
  host.setConfirm(false)
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(10)
  assert.deepEqual(trashed, [])

  // 表头复选框：部分勾选时第一次点击勾选显示出来的全部可清理文件，第二次全部取消
  view.tree().props.subList.onCheckChange(true)
  await tick(5)
  assert.equal(subItems(view).filter(it => it.props.checked === true).length, logic.WECHAT_FILE_DISPLAY_LIMIT - 1)
  view.tree().props.subList.onCheckChange(false)
  await tick(5)
  assert.equal(subItems(view).filter(it => it.props.checked === true).length, 0)
  const confirmsBefore = host.confirms.length
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(10)
  assert.equal(host.confirms.length, confirmsBefore)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '没有勾选任何文件')
  assert.deepEqual(trashed, [])
})

test('不在客户端中运行时只显示空状态，不显示示例数据', async () => {
  createHost()
  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const view = await mount(WechatCleanerCommand)
    const text = view.text()
    assert.match(text, /需要在 ZTools 客户端中使用/)
    assert.doesNotMatch(text, /wxid_|message_0\.db|GB/)
    assert.equal(view.items().length, 1)
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('executeWechatCleanup：只处理传入路径，空列表、受保护路径与宿主失败都如实返回', async () => {
  const calls = []
  const host = {
    shell_trash_item: async ({ fullPath }) => {
      calls.push(fullPath)
      if (fullPath.endsWith('bad.data')) return { success: false, error: { code: 'SHELL_ERROR', message: '拒绝访问' } }
      return { success: true }
    }
  }
  const empty = await logic.executeWechatCleanup([], [], host)
  assert.equal(empty.ok, false)
  assert.equal(empty.error, '没有勾选任何文件')
  assert.deepEqual(calls, [])

  const ok = await logic.executeWechatCleanup(
    [`${XW}\\a\\cache\\x.data`, `${XW}\\a\\cache\\x.data`],
    [{ path: `${XW}\\a\\cache\\x.data`, sizeBytes: 100 }],
    host
  )
  assert.equal(ok.ok, true)
  assert.equal(ok.deletedCount, 1, '重复路径只处理一次')
  assert.equal(ok.freedBytes, 100)

  calls.length = 0
  const mixed = await logic.executeWechatCleanup(
    [`${XW}\\a\\cache\\good.data`, `${XW}\\a\\cache\\bad.data`, `${XW}\\a\\db_storage\\contact\\contact.db`, `${XW}\\a\\MicroMsg.db`],
    [],
    host
  )
  assert.equal(mixed.ok, false)
  assert.equal(mixed.deletedCount, 1)
  assert.equal(mixed.failedCount, 1)
  assert.equal(mixed.skippedProtected, 2)
  assert.match(mixed.error, /1 个文件未能移入回收站：拒绝访问/)
  assert.equal(calls.some(p => p.endsWith('.db')), false, '聊天数据库不能交给宿主')

  const onlyProtected = await logic.executeWechatCleanup([`${XW}\\a\\db_storage\\message\\message_0.db`], [], host)
  assert.equal(onlyProtected.ok, false)
  assert.match(onlyProtected.error, /受保护/)

  const allFail = await logic.executeWechatCleanup([`${XW}\\a\\cache\\bad.data`], [], host)
  const summary = logic.summarizeWechatCleanup(allFail)
  assert.equal(summary.success, false)
  assert.equal(summary.title, '清理失败')
})

test('pickDefaultCheckedPaths：只勾选显示出来的、默认勾选分类里的文件', () => {
  const rules = logic.getOfficialWechatOwnerRules()
  assert.equal(rules.find(r => r.ownerId === 109).defaultChecked, false, '聊天视频与语音默认不勾选')
  assert.equal(rules.find(r => r.ownerId === 108).defaultChecked, false)
  assert.equal(rules.find(r => r.ownerId === 110).defaultChecked, false)
  const categories = rules.map(r => ({ ownerId: r.ownerId, checked: r.defaultChecked }))
  const visible = [
    { path: 'a', ownerId: 107, isProtected: false },
    { path: 'b', ownerId: 109, isProtected: false },
    { path: 'c', ownerId: 999, isProtected: true },
    { path: 'd', ownerId: 113, isProtected: false }
  ]
  assert.deepEqual(logic.pickDefaultCheckedPaths(visible, categories), ['a', 'd'])
  assert.deepEqual(logic.pickDefaultCheckedPaths([], categories), [])
})

test('在资源管理器定位、用默认程序打开失败时提示失败', async () => {
  const host = createHost()
  installWechatHost(host, buildFixture())
  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)
  const item = subItems(view)[0]
  await view.run(item, '在资源管理器定位')
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '无法在资源管理器中定位')
  await view.run(item, '使用默认程序打开文件')
  assert.equal(host.lastToast().title, '无法打开文件')
  host.ipc.shell_show_item_in_folder = async () => ({ success: true })
  const before = host.toasts.length
  await view.run(item, '在资源管理器定位')
  assert.equal(host.toasts.length, before, '定位成功时不提示')
})

test('classifyWechatFilePath：无法识别用途的文件标记为未识别，不默认勾选', () => {
  const unknown = logic.classifyWechatFilePath(`${XW}\\wxid_a\\business\\favorite\\data\\x.bin`, [])
  assert.equal(unknown.ownerId, 107)
  assert.equal(unknown.unrecognized, true)
  const cache = logic.classifyWechatFilePath(`C:\\Users\\t\\AppData\\Roaming\\Tencent\\xwechat\\radium\\web\\a.data`, [])
  assert.equal(cache.ownerId, 107)
  assert.equal(cache.unrecognized, undefined)
  const categories = logic.getOfficialWechatOwnerRules().map(r => ({ ownerId: r.ownerId, checked: r.defaultChecked }))
  assert.deepEqual(
    logic.pickDefaultCheckedPaths([{ path: 'u', ownerId: 107, isProtected: false, unrecognized: true }], categories),
    []
  )
})

test('安全红线：文件行 Enter 主动作定位文件，不误触全局批量清理', async () => {
  const host = createHost()
  installWechatHost(host, buildFixture())
  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)
  const item = subItems(view)[0]
  const actions = view.actions(item)
  assert.equal(actions[0].props.title, '在资源管理器定位', '文件行第 1 项必须为安全定位')
  const batchAct = cleanAction(view, item)
  assert.ok(batchAct && batchAct.props.shortcut, '批量清理退至次动作并带快捷键')
  const topClean = view.tree().props.filterBar.actions.find(a => a.id === 'wx-act-clean')
  assert.ok(topClean && topClean.disabled === false)
})

test('回归：D:\\WeChat Files 账号探测保留真实 rootDir，不存在盘符 ENOENT 不误报 error，PERMISSION_DENIED 仍报错', async () => {
  const host = createHost()
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }
    return { path: map[name] || '' }
  }
  const dVideo = fileEntry('D:\\WeChat Files\\wxid_d_drive\\FileStorage\\Video\\clip.mp4', 8192)
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    if (dir === 'D:\\WeChat Files') {
      return {
        files: [dVideo],
        subdirs: [
          { name: 'wxid_d_drive', path: 'D:\\WeChat Files\\wxid_d_drive', file_count: 1, total_bytes: 8192 },
          { name: 'wxid_empty_sub', path: 'D:\\WeChat Files\\wxid_empty_sub', file_count: 0, total_bytes: 0 },
          { name: 'All Users', path: 'D:\\WeChat Files\\All Users', file_count: 0, total_bytes: 0 }
        ],
        total_matches: 1,
        total_bytes: 8192
      }
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }

  const snap = await logic.fetchWechatCleanSnapshot()
  assert.equal(snap.error, undefined, '不存在盘符与可选目录 ENOENT 不应触发 error')
  assert.ok(snap.detectedAccounts.includes('wxid_d_drive'), '应从 D:\\WeChat Files 探测到 wxid_d_drive')
  assert.ok(snap.detectedAccounts.includes('wxid_empty_sub'), '应从 D:\\WeChat Files subdirs 探测到账号目录')
  assert.equal(snap.detectedAccounts.includes('All Users'), false, '不应把 All Users 当成账号')
  assert.equal(
    snap.accountStats.find(a => a.accountId === 'wxid_d_drive')?.rootDir,
    'D:\\WeChat Files\\wxid_d_drive',
    'accountStats.rootDir 应保留真实扫描到的 D:\\WeChat Files\\wxid_d_drive，而非写死 Documents\\xwechat_files'
  )
  assert.equal(
    snap.accountStats.find(a => a.accountId === 'wxid_empty_sub')?.rootDir,
    'D:\\WeChat Files\\wxid_empty_sub'
  )

  // 权限拒绝仍必须报错，且新版 native-ipc 严禁自动回落调用未授权的 filesystem_get_directory_contents
  let fsListCalls = 0
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    if (dir.endsWith('\\xwechat\\log')) {
      throw Object.assign(new Error('PERMISSION_DENIED: xwechat log'), { code: 'PERMISSION_DENIED' })
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }
  host.ipc.filesystem_get_directory_contents = async () => {
    fsListCalls += 1
    throw Object.assign(new Error('PERMISSION_DENIED: xwechat log'), { code: 'PERMISSION_DENIED' })
  }
  const denied = await logic.fetchWechatCleanSnapshot()
  assert.match(denied.error || '', /PERMISSION_DENIED/)
  assert.equal(fsListCalls, 0, '微信清理扫描链必须全走 system_search_files(dir:...)，禁止回落未授权 filesystem_get_directory_contents')
})

test('回归：extraOwnerTotals 不重复累加已在其他扫描目标中去重的文件体积', async () => {
  const host = createHost()
  const ROAMING = `${HOME}\\AppData\\Roaming`
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: ROAMING }
    return { path: map[name] || '' }
  }
  const sharedLog = fileEntry(`${ROAMING}\\Tencent\\xwechat\\log\\app.xlog`, 4000)
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    if (dir === `${ROAMING}\\Tencent\\xwechat\\log`) {
      return {
        files: [sharedLog],
        subdirs: [],
        total_matches: 1,
        total_bytes: 4000
      }
    }
    if (dir === `${HOME}\\AppData\\LocalLow\\TENCENT\\WeType`) {
      // 模拟同路径文件被重复返回，并额外有 1 个未采样的 1500 字节文件
      return {
        files: [sharedLog],
        subdirs: [],
        total_matches: 2,
        total_bytes: 5500
      }
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }

  const snap = await logic.fetchWechatCleanSnapshot()
  assert.equal(snap.error, undefined)
  const owner113 = snap.categories.find(c => c.ownerId === 113)
  assert.ok(owner113)
  assert.equal(owner113.totalSizeBytes, 5500, '已去重文件体积不应被 extraOwnerTotals 重复累加')
  assert.equal(owner113.fileCount, 2, '文件数应为 1 个已入列 + 1 个未采样 = 2')
})

test('回归 [SYS-05]：微信大目录抽样截断不弹 Failure Toast，左栏隐藏空分类并在重扫变空时回退全部', async () => {
  const host = createHost()
  let hasVideo = true
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }
    return { path: map[name] || '' }
  }
  host.ipc.system_search_files = async ({ query }) => {
    if (query === `dir:${XW}`) {
      const files = [
        fileEntry(`${XW}\\wxid_a\\cache\\sns_1.data`, 2048),
        ...(hasVideo ? [fileEntry(`${XW}\\wxid_a\\msg\\video\\v1.mp4`, 8192)] : [])
      ]
      return {
        files,
        subdirs: [{ name: 'wxid_a', path: `${XW}\\wxid_a`, file_count: files.length, total_bytes: 10240 }],
        total_matches: 60000,
        total_bytes: 10240,
        truncated: true,
        approximate: true
      }
    }
    return { files: [], subdirs: [], total_matches: 0, total_bytes: 0 }
  }

  const snap = await logic.fetchWechatCleanSnapshot()
  assert.equal(snap.error, undefined)
  assert.equal(snap.truncatedDirCount, 1)

  const view = await mount(WechatCleanerCommand)
  await waitFor(view, t => t.props.isLoading === false && t.props.subList.items.length > 0)
  assert.equal(host.toasts.some(t => t.style === Toast.Style.Failure), false)
  assert.match(view.tree().props.filterBar.summaryText, /部分大目录已抽样/)

  // 仅显示非空分类 109 和 107，隐藏全部 0 B 空分类
  const ownerIds = view.items().map(i => i.props.id).filter(id => id.startsWith('wx-nav-owner-'))
  assert.deepEqual(ownerIds.sort(), ['wx-nav-owner-107', 'wx-nav-owner-109'])

  // 选中分类 109 后重扫且 109 变空，应自动回退到全部
  view.item('wx-nav-owner-109').props.onSelect()
  await tick(5)
  assert.match(view.tree().props.subList.title, /聊天视频与语音/)

  hasVideo = false
  const rescanBtn = view.tree().props.filterBar.actions.find(a => a.id === 'wx-act-rescan')
  await rescanBtn.onAction()
  await waitFor(view, t => t.props.isLoading === false)
  await tick(5)
  assert.match(view.tree().props.subList.title, /全部微信文件/)
  const afterIds = view.items().map(i => i.props.id).filter(id => id.startsWith('wx-nav-owner-'))
  assert.deepEqual(afterIds, ['wx-nav-owner-107'])
})

test('rootsFound 区分未安装微信与根目录存在但无缓存文件', async () => {
  const { setRuntimeLocale } = await import('@ztools/declarative-ui')

  // 1. 全部候选目录 ENOENT：rootsFound 为 false、snap.error 为 undefined
  const missingHost = createHost()
  missingHost.ipc.system_get_path = async ({ name }) => ({ path: { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }[name] || '' })
  missingHost.ipc.system_search_files = async () => {
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }
  const missingSnap = await logic.fetchWechatCleanSnapshot()
  assert.equal(missingSnap.error, undefined)
  assert.equal(missingSnap.rootsFound, false)
  assert.equal(missingSnap.detectedAccounts.length, 0)

  const missingView = await mount(WechatCleanerCommand)
  await waitFor(missingView, t => t.props.isLoading === false)
  assert.equal(missingView.tree().props.subList.emptyText, '未检测到本机微信安装或本地数据目录')
  setRuntimeLocale('en-US')
  await tick(2)
  assert.equal(missingView.tree().props.subList.emptyText, 'WeChat is not installed or no local data folder was found')
  setRuntimeLocale('zh-CN')
  missingView.unmount()

  // 2. 根目录存在但为空：rootsFound 为 true，提示当前账号与分类下没有找到微信缓存文件
  const emptyHost = createHost()
  installWechatHost(emptyHost, [])
  const emptySnap = await logic.fetchWechatCleanSnapshot()
  assert.equal(emptySnap.error, undefined)
  assert.equal(emptySnap.rootsFound, true)
  const emptyView = await mount(WechatCleanerCommand)
  await waitFor(emptyView, t => t.props.isLoading === false)
  assert.equal(emptyView.tree().props.subList.emptyText, '当前账号与分类下没有找到微信缓存文件')
  emptyView.unmount()
})
