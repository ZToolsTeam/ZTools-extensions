// 清理范围与结果提示：只清理用户看得到并勾选的文件，失败如实提示，聊天图片、视频、语音默认不勾选
import test from 'node:test'
import assert from 'node:assert/strict'
import { Toast } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import QQCleanerCommand from '../dist/index.js'
import * as logic from '../dist/logic.js'

const HOME = 'C:\\Users\\tester'
const DOCS = `${HOME}\\Documents`
const TF = `${DOCS}\\Tencent Files`

function fileEntry(path, size) {
  return { name: path.split('\\').pop(), path, is_dir: false, size, mtime: 1725000000 }
}

// 70 个账号网页缓存（默认勾选分组）+ 体积最大的聊天视频、聊天图片、语音（默认不勾选）+ 聊天数据库
function buildFixture() {
  const files = []
  for (let i = 0; i < 70; i++) files.push(fileEntry(`${TF}\\10001\\AppWebCache\\cache_${i}.bin`, 10_000 + i))
  files.push(fileEntry(`${TF}\\10001\\Video\\v1.mp4`, 900_000))
  files.push(fileEntry(`${TF}\\10001\\Image\\Group\\pic.png`, 880_000))
  files.push(fileEntry(`${TF}\\10001\\Audio\\voice.amr`, 870_000))
  files.push(fileEntry(`${TF}\\10001\\Msg3.0.db`, 800_000))
  files.push(fileEntry(`${TF}\\10001\\SomeUnknownDir\\keep.bin`, 700_000))
  return files.sort((a, b) => b.size - a.size)
}

function installQQHost(host, files) {
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }
    if (!map[name]) throw new Error(`未知目录 ${name}`)
    return { path: map[name] }
  }
  host.ipc.system_search_files = async ({ query }) => {
    if (query === `dir:${TF}`) {
      return {
        files: files.slice(),
        subdirs: [{ name: '10001', path: `${TF}\\10001`, file_count: files.length, total_bytes: 0 }],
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

const subItems = view => view.tree().props.subList.items
const cleanAction = (view, item) => view.actions(item).find(a => a.props.title.startsWith('清理已勾选'))
const loaded = t => t.props.isLoading === false && t.props.subList.items.length > 0

test('默认勾选只覆盖显示出来的文件，聊天视频、图片、语音与数据库不勾选；清理只交给宿主这些文件', async () => {
  const host = createHost()
  const files = buildFixture()
  installQQHost(host, files)
  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)

  const items = subItems(view)
  assert.equal(items.length, logic.QQ_FILE_DISPLAY_LIMIT)
  const checked = items.filter(it => it.props.checked === true)
  assert.ok(checked.length > 0)
  for (const name of ['v1.mp4', 'pic.png', 'voice.amr', 'Msg3.0.db', 'keep.bin']) {
    const it = items.find(i => i.props.title === name)
    assert.notEqual(it.props.checked, true, `${name} 不应默认勾选`)
  }
  const db = items.find(i => i.props.title === 'Msg3.0.db')
  assert.equal(db.props.checkable, false)
  assert.match(db.props.subtitle, /受保护，不会被清理/)
  assert.doesNotMatch(view.text(), /硬件级/)
  assert.equal(items.find(i => i.props.title === 'keep.bin').props.accessories[1].tag.value, '用途未识别')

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
    assert.match(p, /AppWebCache/)
  }
  assert.equal(host.lastToast().style, Toast.Style.Success)
})

test('部分或全部文件移入回收站失败时提示失败，不显示“清理完成”', async () => {
  const host = createHost()
  installQQHost(host, buildFixture())
  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    if (fullPath.endsWith('cache_69.bin')) throw Object.assign(new Error('文件被占用'), { code: 'SHELL_ERROR' })
    return { success: true }
  }
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(20)
  const toast = host.toasts.find(t => t.style !== Toast.Style.Animated && /回收站|失败/.test(t.title))
  assert.equal(toast.style, Toast.Style.Failure)
  assert.match(toast.title, /1 个文件未能移入回收站/)
  assert.match(toast.message, /文件被占用/)

  // 全部失败
  host.ipc.shell_trash_item = async () => {
    throw Object.assign(new Error('拒绝访问'), { code: 'SHELL_ERROR' })
  }
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(20)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.equal(host.lastToast().title, '清理失败')
  assert.equal(host.toasts.some(t => /清理完成/.test(t.title)), false)
})

test('取消确认不删除任何文件；没有勾选时不弹确认也不调用宿主', async () => {
  const host = createHost()
  installQQHost(host, buildFixture())
  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)
  const trashed = []
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    trashed.push(fullPath)
    return { success: true }
  }
  host.setConfirm(false)
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(10)
  assert.deepEqual(trashed, [])

  view.tree().props.subList.onCheckChange(true)
  await tick(5)
  assert.equal(subItems(view).filter(it => it.props.checked === true).length, logic.QQ_FILE_DISPLAY_LIMIT - 1)
  view.tree().props.subList.onCheckChange(false)
  await tick(5)
  assert.equal(subItems(view).filter(it => it.props.checked === true).length, 0)
  const confirmsBefore = host.confirms.length
  await cleanAction(view, subItems(view)[0]).props.onAction()
  await tick(10)
  assert.equal(host.confirms.length, confirmsBefore)
  assert.equal(host.lastToast().title, '没有勾选任何文件')
  assert.deepEqual(trashed, [])
})

test('不在客户端中运行时只显示空状态，不显示示例数据', async () => {
  createHost()
  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const view = await mount(QQCleanerCommand)
    const text = view.text()
    assert.match(text, /需要在 ZTools 客户端中使用/)
    assert.doesNotMatch(text, /10086001|Msg3\.0\.db|GB/)
    assert.equal(view.items().length, 1)
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('在资源管理器定位、用默认程序打开失败时提示失败', async () => {
  const host = createHost()
  installQQHost(host, buildFixture())
  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)
  const item = subItems(view)[0]
  await view.run(item, '在资源管理器定位')
  assert.equal(host.lastToast().title, '无法在资源管理器中定位')
  await view.run(item, '使用默认程序打开文件')
  assert.equal(host.lastToast().title, '无法打开文件')
})

test('executeQQCleanup：只处理传入路径，空列表、受保护路径与宿主失败都如实返回', async () => {
  const calls = []
  const host = {
    shell_trash_item: async ({ fullPath }) => {
      calls.push(fullPath)
      if (fullPath.endsWith('bad.bin')) return { success: false, error: { code: 'SHELL_ERROR', message: '拒绝访问' } }
      return { success: true }
    }
  }
  const empty = await logic.executeQQCleanup([], [], host)
  assert.equal(empty.ok, false)
  assert.equal(empty.error, '没有勾选任何文件')
  assert.deepEqual(calls, [])

  const mixed = await logic.executeQQCleanup(
    [`${TF}\\1\\Temp\\good.bin`, `${TF}\\1\\Temp\\bad.bin`, `${TF}\\1\\Msg3.0.db`, `${TF}\\1\\nt_qq\\nt_db\\x.dat`],
    [{ path: `${TF}\\1\\Temp\\good.bin`, sizeBytes: 42 }],
    host
  )
  assert.equal(mixed.ok, false)
  assert.equal(mixed.deletedCount, 1)
  assert.equal(mixed.freedBytes, 42)
  assert.equal(mixed.failedCount, 1)
  assert.equal(mixed.skippedProtected, 2)
  assert.match(mixed.error, /1 个文件未能移入回收站：拒绝访问/)
  assert.equal(calls.some(p => /Msg3\.0\.db|nt_db/.test(p)), false)

  const summaryPartial = logic.summarizeQQCleanup(mixed)
  assert.equal(summaryPartial.success, false)
  const ok = await logic.executeQQCleanup([`${TF}\\1\\Temp\\good.bin`], [], host)
  assert.equal(ok.ok, true)
  assert.equal(logic.summarizeQQCleanup(ok).success, true)
})

test('pickDefaultCheckedPaths 与分组默认值：聊天媒体、收藏表情、接收文件、登录会话默认不勾选', () => {
  const rules = logic.getOfficialQQGroupRules()
  for (const id of [201, 204, 205, 206, 212, 213]) {
    assert.equal(rules.find(r => r.groupId === id).defaultChecked, false, `分组 ${id} 应默认不勾选`)
  }
  assert.equal(logic.getForbiddenReason().includes('硬件'), false)
  const categories = rules.map(r => ({ groupId: r.groupId, checked: r.defaultChecked }))
  const visible = [
    { path: 'log', groupId: 203, isProtected: false },
    { path: 'video', groupId: 205, isProtected: false },
    { path: 'db', groupId: 999, isProtected: true }
  ]
  assert.deepEqual(logic.pickDefaultCheckedPaths(visible, categories), ['log'])
})

test('classifyQQFilePath：无法识别用途的文件标记为未识别，不默认勾选', () => {
  const unknown = logic.classifyQQFilePath(`${TF}\\10001\\SomeUnknownDir\\keep.bin`)
  assert.equal(unknown.groupId, 202)
  assert.equal(unknown.unrecognized, true)
  const cache = logic.classifyQQFilePath(`${TF}\\10001\\AppWebCache\\a.bin`)
  assert.equal(cache.groupId, 202)
  assert.equal(cache.unrecognized, undefined)
  const categories = logic.getOfficialQQGroupRules().map(r => ({ groupId: r.groupId, checked: r.defaultChecked }))
  assert.deepEqual(
    logic.pickDefaultCheckedPaths([{ path: 'u', groupId: 202, isProtected: false, unrecognized: true }], categories),
    []
  )
})

test('安全红线：文件行 Enter 主动作定位文件，不误触全局批量清理', async () => {
  const host = createHost()
  installQQHost(host, buildFixture())
  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)
  const item = subItems(view)[0]
  const actions = view.actions(item)
  assert.equal(actions[0].props.title, '在资源管理器定位', '文件行第 1 项必须为安全定位')
  const batchAct = cleanAction(view, item)
  assert.ok(batchAct && batchAct.props.shortcut, '批量清理退至次动作并带快捷键')
  const topClean = view.tree().props.filterBar.actions.find(a => a.id === 'qq-act-clean')
  assert.ok(topClean && topClean.disabled === false)
})

test('回归：可选目录 ENOENT 不误报 error、documentsDir 为空不扫描 Default 假路径、PERMISSION_DENIED 仍报错', async () => {
  const host = createHost()
  const queriedDirs = []
  host.ipc.system_get_path = async ({ name }) => {
    if (name === 'documents') return { path: '' }
    if (name === 'home') return { path: '' }
    if (name === 'appData') return { path: `${HOME}\\AppData\\Roaming` }
    return { path: '' }
  }
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    queriedDirs.push(dir)
    if (dir === 'D:\\Tencent Files') {
      const f = fileEntry('D:\\Tencent Files\\10002\\AppWebCache\\a.bin', 2048)
      return {
        files: [f],
        subdirs: [{ name: '10002', path: 'D:\\Tencent Files\\10002', file_count: 1, total_bytes: 2048 }],
        total_matches: 1,
        total_bytes: 2048
      }
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }
  const snap = await logic.fetchQQCleanSnapshot()
  assert.equal(snap.error, undefined, '不存在盘符与可选目录 ENOENT 不应报错')
  assert.equal(queriedDirs.some(d => /Users\\Default\\Documents\\Tencent Files/i.test(d)), false, 'documentsDir 为空时不能扫描 Default 假路径')
  assert.deepEqual(snap.detectedAccounts, ['10002'])
  assert.equal(snap.accountStats.find(a => a.accountId === '10002')?.rootDir, 'D:\\Tencent Files\\10002')

  // 权限拒绝仍必须报错，且新版 native-ipc 严禁自动回落调用未授权的 filesystem_get_directory_contents
  let fsListCalls = 0
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    if (dir.endsWith('\\Tencent\\Logs')) {
      throw Object.assign(new Error('PERMISSION_DENIED: logs'), { code: 'PERMISSION_DENIED' })
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }
  host.ipc.filesystem_get_directory_contents = async () => {
    fsListCalls += 1
    throw Object.assign(new Error('PERMISSION_DENIED: logs'), { code: 'PERMISSION_DENIED' })
  }
  const denied = await logic.fetchQQCleanSnapshot()
  assert.match(denied.error || '', /PERMISSION_DENIED/)
  assert.equal(fsListCalls, 0, 'QQ 清理扫描链必须全走 system_search_files(dir:...)，禁止回落未授权 filesystem_get_directory_contents')
})

test('回归：Roaming 与 Local 下同名 Tencent 相对路径不误去重，且 extraGroupTotals 不重复累加已去重体积', async () => {
  const host = createHost()
  const ROAMING = `${HOME}\\AppData\\Roaming`
  const LOCAL = `${HOME}\\AppData\\Local`
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: ROAMING }
    return { path: map[name] || '' }
  }
  const roamingMiscFile = fileEntry(`${ROAMING}\\Tencent\\QQ\\Misc\\shared.bin`, 3000)
  const localMiscFile = fileEntry(`${LOCAL}\\Tencent\\Misc\\shared.bin`, 4000)
  // 模拟同一文件同时被 AppData\Roaming\Tencent\QQ 和 AppData\Roaming\Tencent\QQTempSys（符号链接/重叠返回）返回，
  // 且 QQTempSys 目录下还有 1 个未在样本中返回的额外文件（1000 字节）
  const dupFile = fileEntry(`${ROAMING}\\Tencent\\QQ\\dup.tmp`, 5000)
  host.ipc.system_search_files = async ({ query }) => {
    const dir = String(query).slice(4)
    if (dir === `${ROAMING}\\Tencent\\QQ`) {
      return {
        files: [roamingMiscFile, dupFile],
        subdirs: [],
        total_matches: 2,
        total_bytes: 8000
      }
    }
    if (dir === `${ROAMING}\\Tencent\\QQTempSys`) {
      return {
        files: [dupFile],
        subdirs: [],
        total_matches: 2,
        total_bytes: 6000
      }
    }
    if (dir === `${LOCAL}\\Tencent\\Misc`) {
      return {
        files: [localMiscFile],
        subdirs: [],
        total_matches: 1,
        total_bytes: 4000
      }
    }
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }

  const snap = await logic.fetchQQCleanSnapshot()
  assert.equal(snap.error, undefined)
  const paths = snap.allFiles.map(f => f.path)
  assert.ok(paths.includes(roamingMiscFile.path), '应保留 Roaming\\Tencent 文件')
  assert.ok(paths.includes(localMiscFile.path), '应保留 Local\\Tencent 文件，不能因截断到 \\tencent\\ 而误去重')

  const g209 = snap.categories.find(c => c.groupId === 209)
  assert.ok(g209)
  // 209 分类总计应为：roamingMiscFile(3000) + dupFile(5000) + QQTempSys 未采样差值(6000-5000=1000) = 9000（不含已被去重的 dupFile 再次累加）
  // 注意 localMiscFile 路径为 AppData\Local\Tencent\Misc\shared.bin，分类落在 202（未识别）
  assert.equal(g209.totalSizeBytes, 9000, 'extraGroupTotals 不应把已去重的 dupFile(5000) 重复加回 209 分组')
  assert.equal(g209.fileCount, 3, '209 分组文件数应为 2 个已入列 + 1 个未采样文件 = 3')
})

test('回归 [SYS-05]：QQ 大目录抽样截断不弹 Failure Toast，左栏隐藏空分类并在重扫变空时回退全部', async () => {
  const host = createHost()
  let hasVideo = true
  host.ipc.system_get_path = async ({ name }) => {
    const map = { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }
    return { path: map[name] || '' }
  }
  host.ipc.system_search_files = async ({ query }) => {
    if (query === `dir:${TF}`) {
      const files = [
        fileEntry(`${TF}\\10001\\AppWebCache\\c1.bin`, 2048),
        ...(hasVideo ? [fileEntry(`${TF}\\10001\\Video\\v1.mp4`, 8192)] : [])
      ]
      return {
        files,
        subdirs: [{ name: '10001', path: `${TF}\\10001`, file_count: files.length, total_bytes: 10240 }],
        total_matches: 60000,
        total_bytes: 10240,
        truncated: true
      }
    }
    return { files: [], subdirs: [], total_matches: 0, total_bytes: 0 }
  }

  const snap = await logic.fetchQQCleanSnapshot()
  assert.equal(snap.error, undefined)
  assert.equal(snap.truncatedDirCount, 1)

  const view = await mount(QQCleanerCommand)
  await waitFor(view, loaded)
  assert.equal(host.toasts.some(t => t.style === Toast.Style.Failure), false)
  assert.match(view.tree().props.filterBar.summaryText, /部分大目录已抽样/)

  // 仅显示有数据的分组 205 和 202，不显示其余 0 B 空分组
  const groupItemIds = view.items().map(i => i.props.id).filter(id => id.startsWith('qq-nav-group-'))
  assert.deepEqual(groupItemIds.sort(), ['qq-nav-group-202', 'qq-nav-group-205'])

  // 选中分组 205 后重扫且 205 变空，应自动回退到全部
  view.item('qq-nav-group-205').props.onSelect()
  await tick(5)
  assert.match(view.tree().props.subList.title, /聊天短视频/)

  hasVideo = false
  const rescanBtn = view.tree().props.filterBar.actions.find(a => a.id === 'qq-act-rescan')
  await rescanBtn.onAction()
  await waitFor(view, t => t.props.isLoading === false)
  await tick(5)
  assert.match(view.tree().props.subList.title, /全部 QQ/)
  const afterIds = view.items().map(i => i.props.id).filter(id => id.startsWith('qq-nav-group-'))
  assert.deepEqual(afterIds, ['qq-nav-group-202'])
})

test('rootsFound 区分未安装 QQ/TIM 与根目录存在但无缓存文件；cleaningRef 阻止并发重复清理', async () => {
  const { setRuntimeLocale } = await import('@ztools/declarative-ui')

  // 1. 全部候选目录 ENOENT：rootsFound 为 false、snap.error 为 undefined，提示未检测到安装/数据目录
  const missingHost = createHost()
  missingHost.ipc.system_get_path = async ({ name }) => ({ path: { home: HOME, documents: DOCS, appData: `${HOME}\\AppData\\Roaming` }[name] || '' })
  missingHost.ipc.system_search_files = async () => {
    throw Object.assign(new Error('Directory does not exist'), { code: 'ENOENT' })
  }
  const missingSnap = await logic.fetchQQCleanSnapshot()
  assert.equal(missingSnap.error, undefined)
  assert.equal(missingSnap.rootsFound, false)
  assert.equal(missingSnap.detectedAccounts.length, 0)

  const missingView = await mount(QQCleanerCommand)
  await waitFor(missingView, t => t.props.isLoading === false)
  assert.equal(missingView.tree().props.subList.emptyText, '未检测到本机 QQ / TIM 安装或本地数据目录')
  setRuntimeLocale('en-US')
  await tick(2)
  assert.equal(missingView.tree().props.subList.emptyText, 'QQ / TIM is not installed or no local data folder was found')
  setRuntimeLocale('zh-CN')
  missingView.unmount()

  // 2. 根目录存在但为空：rootsFound 为 true，提示当前 QQ 号与分组下没有找到缓存文件
  const emptyHost = createHost()
  installQQHost(emptyHost, [])
  const emptySnap = await logic.fetchQQCleanSnapshot()
  assert.equal(emptySnap.error, undefined)
  assert.equal(emptySnap.rootsFound, true)
  const emptyView = await mount(QQCleanerCommand)
  await waitFor(emptyView, t => t.props.isLoading === false)
  assert.equal(emptyView.tree().props.subList.emptyText, '当前 QQ 号与分组下没有找到缓存文件')
  emptyView.unmount()

  // 3. cleaningRef 并发清理锁：清理进行中再次触发不会重复弹确认或重复移入回收站
  const lockHost = createHost()
  installQQHost(lockHost, buildFixture())
  let resolveTrash
  let trashCalls = 0
  lockHost.ipc.shell_trash_item = async () => {
    trashCalls += 1
    if (trashCalls === 1) {
      await new Promise(r => { resolveTrash = r })
    }
    return { success: true }
  }
  const lockView = await mount(QQCleanerCommand)
  await waitFor(lockView, loaded)
  const act = cleanAction(lockView, subItems(lockView)[0])
  const p1 = act.props.onAction()
  await tick(5)
  const p2 = act.props.onAction()
  await tick(5)
  assert.equal(lockHost.confirms.length, 1, '并发触发不应重复弹出确认框')
  resolveTrash()
  await Promise.all([p1, p2])
  lockView.unmount()
})
