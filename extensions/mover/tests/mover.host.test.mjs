// C 盘搬家：扫描只用真实数据；迁移前检查、确认与授权；失败时只在确认安全时回滚，并如实报告
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import * as mover from '../dist/logic.js'
import { MoverCommand } from '../dist/index.js'

const host = createHost()
test.beforeEach(() => host.reset())

const GB = 1024 ** 3
const lower = p => String(p).toLowerCase()
// 与客户端内置处理器的返回形状一致：结果对象再套一层 data
const hostOk = rec => ({ ...rec, data: { ...rec } })
const hostFail = error => hostOk({ ok: false, success: false, error })
const internalError = () => Object.assign(new Error('宿主内部错误'), { code: 'INTERNAL_ERROR' })

const folder = (id, sourcePath, sizeBytes = GB) => ({
  id,
  name: id,
  sourcePath,
  category: 'user_profile',
  categoryName: '个人文件夹',
  sizeBytes,
  fileCount: 10
})

/** 模拟客户端：原目录状态、目标位置已有内容、迁移行为与目录授权窗口 */
function installMoverHost({ sources = [], destDirs = [], destFiles = [], relocate, folderPick } = {}) {
  const state = {
    sources: new Map(sources.map(p => [lower(p), { isJunction: false }])),
    destDirs: new Set(destDirs.map(lower)),
    destFiles: new Set(destFiles.map(lower)),
    deleted: [],
    relocated: [],
    scanError: null,
    existsError: null,
    deleteError: null
  }
  host.ipc.dllplugin_call = ({ plugin, func, params }) => {
    assert.equal(plugin, 'MoverPlugin')
    if (func === 'scanCandidates') {
      if (state.scanError) throw state.scanError
      const items = params.customPaths
        .filter(p => state.sources.has(lower(p)))
        .map(p => ({ sourcePath: p, isJunction: state.sources.get(lower(p)).isJunction }))
      return hostOk({ ok: true, success: true, items, candidates: items })
    }
    if (func === 'relocateWithJunction') {
      state.relocated.push(params)
      const dest = mover.destinationPathFor(params.sourcePath, params.targetRoot)
      if (relocate) return relocate(params, dest, state)
      state.destDirs.add(lower(dest))
      state.sources.set(lower(params.sourcePath), { isJunction: true })
      return hostOk({ ok: true, success: true, targetPath: dest })
    }
    throw new Error(`unexpected ${func}`)
  }
  host.ipc.filesystem_directory_exists = ({ path }) => {
    if (state.existsError) throw state.existsError
    return { success: true, exists: state.destDirs.has(lower(path)) }
  }
  host.ipc.filesystem_file_exists = ({ path }) => ({ success: true, exists: state.destFiles.has(lower(path)) })
  host.ipc.filesystem_delete_directory = ({ path }) => {
    if (state.deleteError) throw state.deleteError
    state.deleted.push(path)
    state.destDirs.delete(lower(path))
    return { success: true }
  }
  host.ipc.window_show_select_folder_dialog = folderPick || (params => ({ canceled: false, folderPath: params.defaultPath }))
  return state
}

function installScanHost() {
  const paths = {
    home: 'C:\\Users\\U',
    documents: 'C:\\Users\\U\\Documents',
    downloads: 'C:\\Users\\U\\Downloads',
    videos: 'D:\\Videos',
    appData: 'C:\\Users\\U\\AppData\\Roaming',
    temp: 'C:\\Users\\U\\AppData\\Local\\Temp'
  }
  host.ipc.system_get_path = ({ name }) => paths[name] || ''
  host.ipc.system_get_disk_usage = ({ drive }) => {
    if (drive.startsWith('C:')) return { total: 256 * GB, used: 236 * GB, available: 20 * GB, percent: 92 }
    if (drive.startsWith('D:')) return { total: 1024 * GB, used: 424 * GB, available: 600 * GB, percent: 41 }
    return { total: 0, used: 0, available: 0, percent: 0 }
  }
  const tree = {
    'dir:C:\\Users\\U\\Downloads': 3 * GB,
    'dir:C:\\Users\\U\\Documents\\WeChat Files': 5 * GB,
    'dir:D:\\Videos': 9 * GB,
    'dir:C:\\Users\\U\\AppData\\Local\\Temp': 2 * GB,
    'dir:C:\\Users\\U\\AppData\\Local': 7 * GB
  }
  host.ipc.system_search_files = ({ query }) => {
    const size = tree[query]
    if (!size) return { files: [], total_matches: 0, total_bytes: 0 }
    const dir = query.slice(4)
    return {
      files: [{ name: 'big.bin', path: `${dir}\\big.bin`, is_dir: false, size, mtime: 1 }],
      subdirs: [{ name: 'Sub', path: `${dir}\\Sub`, file_count: 1, total_bytes: 1 }],
      total_matches: 1,
      total_bytes: size
    }
  }
}

test('扫描：只列 C 盘上真实存在的目录，不含示例数据、System32 占位、AppData 与 Temp', async () => {
  installScanHost()
  const snap = await mover.fetchMoverSnapshot()
  assert.equal(snap.error, undefined)
  assert.deepEqual(snap.folders.map(f => f.sourcePath).sort(), ['C:\\Users\\U\\Documents\\WeChat Files', 'C:\\Users\\U\\Downloads'])
  assert.equal(snap.folders.find(f => f.id === 'mover_downloads').sizeBytes, 3 * GB)
  assert.equal(snap.totalMovableBytes, 8 * GB)
  assert.deepEqual(snap.targetDrives.map(d => d.targetRoot), ['D:\\ZToolsMoved'])
  assert.equal(snap.targetDrives[0].freeBytes, 600 * GB)
  assert.equal(snap.cDriveFreeBytes, 20 * GB)
})

test('扫描：拿不到用户目录时报错，不退回默认用户目录；不在客户端时显示空状态', async () => {
  host.ipc.system_get_path = () => { throw new Error('不可用') }
  host.ipc.system_get_disk_usage = () => ({ total: 0 })
  const snap = await mover.fetchMoverSnapshot()
  assert.deepEqual(snap.folders, [])
  assert.match(snap.error, /无法获取用户目录/)
  assert.ok(!host.ipcCalls.some(([m, p]) => m === 'system_search_files' && String(p.query).includes('Default')))

  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const offline = await mover.fetchMoverSnapshot()
    assert.equal(offline.error, mover.getNotInClientMessage())
    assert.deepEqual(offline.folders, [])
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('迁移前检查：未勾选、目标在 C 盘、目录互相包含、迁移后重名、空间不足都拒绝', () => {
  const docs = folder('文档', 'C:\\Users\\U\\Documents', 2 * GB)
  const wechat = folder('微信', 'C:\\Users\\U\\Documents\\WeChat Files', GB)
  const cacheA = folder('缓存A', 'C:\\Users\\U\\AppData\\Local\\pip\\Cache')
  const cacheB = folder('缓存B', 'C:\\Users\\U\\Other\\Cache')
  assert.match(mover.validateMoveSelection([], 'D:\\ZToolsMoved'), /请先勾选/)
  assert.match(mover.validateMoveSelection([docs], 'C:\\Moved'), /不能在 C 盘/)
  assert.match(mover.validateMoveSelection([docs], 'D:'), /禁止/)
  assert.match(mover.validateMoveSelection([docs], 'D:\\Windows\\X'), /禁止/)
  assert.match(mover.validateMoveSelection([docs, wechat], 'D:\\ZToolsMoved'), /里面/)
  assert.match(mover.validateMoveSelection([cacheA, cacheB], 'D:\\ZToolsMoved'), /同名/)
  assert.match(mover.validateMoveSelection([docs], 'D:\\ZToolsMoved', GB), /超过目标分区可用空间/)
  assert.equal(mover.validateMoveSelection([docs], 'D:\\ZToolsMoved', 10 * GB), null)
  assert.equal(mover.validateMoveSelection([docs, cacheA], 'D:\\ZToolsMoved\\'), null)
})

test('目标授权：只接受目标分区根目录或目标文件夹本身', async () => {
  installMoverHost({ folderPick: () => ({ canceled: true }) })
  assert.deepEqual(await mover.authorizeMoveTarget('D:\\ZToolsMoved'), { ok: false, canceled: true })
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'E:\\' })
  assert.match((await mover.authorizeMoveTarget('D:\\ZToolsMoved')).error, /请选择 D:\\/)
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'D:\\ZToolsMoved\\Sub' })
  assert.equal((await mover.authorizeMoveTarget('D:\\ZToolsMoved')).ok, false)
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'd:\\ztoolsmoved\\' })
  assert.equal((await mover.authorizeMoveTarget('D:\\ZToolsMoved')).ok, true)
  host.ipc.window_show_select_folder_dialog = params => {
    assert.equal(params.defaultPath, 'D:\\')
    return { canceled: false, folderPath: 'D:\\' }
  }
  assert.equal((await mover.authorizeMoveTarget('D:\\ZToolsMoved')).ok, true)
  host.ipc.window_show_select_folder_dialog = () => { throw new Error('窗口不可用') }
  assert.match((await mover.authorizeMoveTarget('D:\\ZToolsMoved')).error, /窗口不可用/)
})

test('迁移成功：先查原目录状态和目标位置，再按目录调用客户端迁移', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads', 3 * GB)
  const b = folder('微信', 'C:\\Users\\U\\Documents\\WeChat Files', 2 * GB)
  const state = installMoverHost({ sources: [a.sourcePath, b.sourcePath] })
  const res = await mover.executeDirectoryMove([a, b], 'D:\\ZToolsMoved')
  assert.equal(res.ok, true)
  assert.equal(res.movedCount, 2)
  assert.equal(res.freedBytes, 5 * GB)
  assert.deepEqual(state.relocated, [
    { sourcePath: a.sourcePath, targetRoot: 'D:\\ZToolsMoved' },
    { sourcePath: b.sourcePath, targetRoot: 'D:\\ZToolsMoved' }
  ])
  assert.deepEqual(state.deleted, [])
  const checked = host.ipcCalls.filter(([m]) => m === 'filesystem_directory_exists').map(([, p]) => p.path)
  assert.deepEqual(checked, ['D:\\ZToolsMoved\\Downloads', 'D:\\ZToolsMoved\\WeChat Files'])
  assert.match(res.message, /已把 2 个目录迁移到 D:\\ZToolsMoved/)
})

test('目标位置已有同名文件夹或文件、原目录已是联接或不存在时跳过，不调用迁移', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  const b = folder('视频', 'C:\\Users\\U\\Videos')
  const c = folder('文档', 'C:\\Users\\U\\Documents')
  const d = folder('不存在', 'C:\\Users\\U\\Gone')
  const e = folder('缓存', 'C:\\Users\\U\\npm-cache')
  const state = installMoverHost({
    sources: [a.sourcePath, b.sourcePath, c.sourcePath, e.sourcePath],
    destDirs: ['D:\\ZToolsMoved\\Downloads'],
    destFiles: ['D:\\ZToolsMoved\\Videos']
  })
  state.sources.set(lower(c.sourcePath), { isJunction: true })
  const res = await mover.executeDirectoryMove([a, b, c, d, e], 'D:\\ZToolsMoved')
  assert.equal(res.ok, false)
  assert.deepEqual(res.results.map(r => r.status), ['skipped', 'skipped', 'skipped', 'skipped', 'moved'])
  assert.match(res.results[0].detail, /已有同名文件夹/)
  assert.match(res.results[1].detail, /已有同名文件/)
  assert.match(res.results[2].detail, /联接/)
  assert.match(res.results[3].detail, /不存在/)
  assert.deepEqual(state.relocated.map(p => p.sourcePath), [e.sourcePath])
  assert.deepEqual(state.deleted, [])
  assert.match(res.message, /跳过 4 个/)
})

test('无法读取原目录状态或无法确认目标位置时不迁移', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  const state = installMoverHost({ sources: [a.sourcePath] })
  state.scanError = internalError()
  const res = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
  assert.equal(res.ok, false)
  assert.match(res.message, /无法确认原目录状态/)
  assert.deepEqual(state.relocated, [])

  state.scanError = null
  state.existsError = Object.assign(new Error('路径未由当前窗口授权'), { code: 'PERMISSION_DENIED' })
  const denied = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
  assert.equal(denied.results[0].status, 'skipped')
  assert.match(denied.results[0].detail, /未由当前窗口授权/)
  assert.deepEqual(state.relocated, [])
})

test('迁移失败且原目录完好：删除本次复制到目标位置的内容，其余目录不再执行', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  const b = folder('文档', 'C:\\Users\\U\\Documents')
  const state = installMoverHost({
    sources: [a.sourcePath, b.sourcePath],
    relocate: (params, dest, s) => {
      s.destDirs.add(lower(dest)) // 复制了一部分后改名失败（目录正被占用）
      throw internalError()
    }
  })
  const res = await mover.executeDirectoryMove([a, b], 'D:\\ZToolsMoved')
  assert.equal(res.ok, false)
  assert.equal(res.movedCount, 0)
  assert.deepEqual(res.results.map(r => r.status), ['failed', 'not_attempted'])
  assert.deepEqual(state.deleted, ['D:\\ZToolsMoved\\Downloads'])
  assert.equal(state.relocated.length, 1)
  assert.match(res.results[0].detail, /宿主内部错误。已删除复制到 D:\\ZToolsMoved\\Downloads 的文件，原目录未改动/)
  assert.match(res.message, /其余 1 个没有执行/)
})

test('迁移失败且目标位置没有留下文件：不删除任何东西', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  const state = installMoverHost({ sources: [a.sourcePath], relocate: () => hostFail('源目录与目标目录均不能为空') })
  const res = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
  assert.equal(res.results[0].status, 'failed')
  assert.match(res.results[0].detail, /源目录与目标目录均不能为空。目标位置没有留下文件/)
  assert.deepEqual(state.deleted, [])
})

test('迁移失败但原位置已是联接、原目录不见了或状态读不到：不删除目标位置，提示手动检查', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  for (const [mutate, pattern] of [
    [(s, src) => s.sources.set(lower(src), { isJunction: true }), /已建立指向.*联接/],
    [(s, src) => s.sources.delete(lower(src)), /\.ztools-mover-bak-/],
    [s => { s.scanError = internalError() }, /无法确认原目录状态/]
  ]) {
    host.reset()
    const state = installMoverHost({
      sources: [a.sourcePath],
      relocate: (params, dest, s) => {
        s.destDirs.add(lower(dest))
        mutate(s, params.sourcePath)
        throw internalError()
      }
    })
    const res = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
    assert.equal(res.results[0].status, 'needs_check')
    assert.match(res.results[0].detail, pattern)
    assert.deepEqual(state.deleted, [])
    assert.ok(!host.ipcCalls.some(([m]) => m === 'filesystem_delete_directory'))
  }
})

test('回滚时删除失败或目标状态读不到：如实提示手动处理', async () => {
  const a = folder('下载', 'C:\\Users\\U\\Downloads')
  const state = installMoverHost({
    sources: [a.sourcePath],
    relocate: (params, dest, s) => {
      s.destDirs.add(lower(dest))
      throw internalError()
    }
  })
  state.deleteError = Object.assign(new Error('文件操作权限不足'), { code: 'PERMISSION_DENIED' })
  const res = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
  assert.equal(res.results[0].status, 'needs_check')
  assert.match(res.results[0].detail, /清理目标位置失败（文件操作权限不足），请手动删除 D:\\ZToolsMoved\\Downloads/)

  host.reset()
  const s2 = installMoverHost({
    sources: [a.sourcePath],
    relocate: (params, dest, s) => {
      s.existsError = internalError()
      throw internalError()
    }
  })
  const res2 = await mover.executeDirectoryMove([a], 'D:\\ZToolsMoved')
  assert.equal(res2.results[0].status, 'needs_check')
  assert.match(res2.results[0].detail, /无法确认目标位置/)
  assert.deepEqual(s2.deleted, [])
})

test('界面：默认不勾选；左侧分类按 Enter 只筛选，不迁移', async () => {
  installScanHost()
  installMoverHost()
  const view = await mount(MoverCommand)
  try {
    const rows = view.items().filter(i => i.props.id.startsWith('mover-item-'))
    assert.equal(rows.length, 2)
    assert.ok(rows.every(r => r.props.checked === false))
    for (const nav of view.items().filter(i => i.props.id.startsWith('nav-mover-'))) {
      const titles = view.actions(nav).map(a => a.props.title)
      assert.ok(titles.every(t => !t.includes('迁移')), titles.join(','))
    }
    await view.run(view.item('nav-mover-all'), '查看全部目录')
    assert.equal(host.confirms.length, 0)
    assert.ok(!host.ipcCalls.some(([, p]) => p?.func === 'relocateWithJunction'))
  } finally { view.unmount() }
})

test('界面：未勾选时按 Enter 只提示；勾选后需确认并授权，取消任一步都不迁移', async () => {
  installScanHost()
  const state = installMoverHost({ sources: ['C:\\Users\\U\\Downloads'] })
  const view = await mount(MoverCommand)
  try {
    const row = () => view.item('mover-item-mover_downloads')
    await view.run(row(), '迁移已勾选的 0 个目录')
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().message, /请先勾选/)
    assert.equal(host.confirms.length, 0)

    row().props.onCheckChange(true)
    await tick()
    host.setConfirm(false)
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(host.confirms.length, 1)
    assert.equal(host.confirms[0].primaryAction.style, 'destructive')
    assert.match(host.confirms[0].message, /C:\\Users\\U\\Downloads/)
    assert.ok(!host.ipcCalls.some(([m]) => m === 'window_show_select_folder_dialog'))
    assert.deepEqual(state.relocated, [])

    host.setConfirm(true)
    // 第一步（源目录授权）取消：不触发目标授权，也不迁移
    let dialogCalls = 0
    host.ipc.window_show_select_folder_dialog = () => {
      dialogCalls++
      return { canceled: true }
    }
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(dialogCalls, 1)
    assert.deepEqual(state.relocated, [])
    assert.match(view.tree().props.filterBar.summaryText, /已取消/)

    // 第一步（源目录授权）选了越界路径：提示未获源目录授权，不触发目标授权与迁移
    dialogCalls = 0
    host.ipc.window_show_select_folder_dialog = () => {
      dialogCalls++
      return { canceled: false, folderPath: 'D:\\' }
    }
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(dialogCalls, 1)
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().title, /源目录授权/)
    assert.deepEqual(state.relocated, [])

    // 第一步（源目录授权）通过、第二步（目标分区授权）取消：不迁移
    dialogCalls = 0
    host.ipc.window_show_select_folder_dialog = params => {
      dialogCalls++
      if (dialogCalls === 1) return { canceled: false, folderPath: params.defaultPath }
      return { canceled: true }
    }
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(dialogCalls, 2)
    assert.deepEqual(state.relocated, [])
    assert.match(view.tree().props.filterBar.summaryText, /已取消/)

    // 两次授权均通过（先源目录、再目标分区）：正常迁移
    const pickedDefaults = []
    host.ipc.window_show_select_folder_dialog = params => {
      pickedDefaults.push(params.defaultPath)
      return { canceled: false, folderPath: pickedDefaults.length === 1 ? 'C:\\Users\\U' : 'D:\\' }
    }
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.deepEqual(pickedDefaults, ['C:\\Users\\U', 'D:\\'])
    assert.deepEqual(state.relocated, [{ sourcePath: 'C:\\Users\\U\\Downloads', targetRoot: 'D:\\ZToolsMoved' }])
    assert.equal(host.lastToast().style, 'SUCCESS')
    assert.equal(host.lastToast().title, '已迁移 1 个目录')
    assert.equal(view.tree().props.isLoading, false)
  } finally { view.unmount() }
})

test('界面：迁移失败时提示失败与清理结果', async () => {
  installScanHost()
  const state = installMoverHost({
    sources: ['C:\\Users\\U\\Downloads'],
    relocate: (params, dest, s) => {
      s.destDirs.add(lower(dest))
      throw internalError()
    }
  })
  const view = await mount(MoverCommand)
  try {
    const row = () => view.item('mover-item-mover_downloads')
    row().props.onCheckChange(true)
    await tick()
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.equal(host.lastToast().title, '迁移失败')
    assert.match(host.lastToast().message, /已删除复制到/)
    assert.deepEqual(state.deleted, ['D:\\ZToolsMoved\\Downloads'])
  } finally { view.unmount() }
})

test('界面：不在客户端时显示空状态，不显示示例目录', async () => {
  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const view = await mount(MoverCommand)
    try {
      assert.equal(view.items().filter(i => i.props.id.startsWith('mover-item-')).length, 0)
      assert.match(view.text(), /需要在 ZTools 客户端中使用/)
      assert.doesNotMatch(view.text(), /C:\\\\Users\\\\Default|System32/)
    } finally { view.unmount() }
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('回归：放宽扫描上限至 maxDepth>=16 / maxFiles>=200；触达上限标记抽样估算并在空间预检保留安全冗余', async () => {
  assert.ok(mover.MOVER_SCAN_OPTIONS.maxDepth >= 16)
  assert.ok(mover.MOVER_SCAN_OPTIONS.maxFiles >= 200)

  installScanHost()
  host.ipc.system_search_files = ({ query, limit }) => {
    assert.equal(limit, 200, '应向宿主传递放宽后的文件上限 200')
    if (query === 'dir:C:\\Users\\U\\Documents\\WeChat Files') {
      return {
        files: [{ name: 'msg.db', path: 'C:\\Users\\U\\Documents\\WeChat Files\\msg.db', is_dir: false, size: 8 * GB, mtime: 1 }],
        subdirs: [],
        total_matches: 200,
        total_bytes: 8 * GB,
        truncated: true,
        approximate: true
      }
    }
    if (query === 'dir:C:\\Users\\U\\Downloads') {
      return {
        files: [{ name: 'a.iso', path: 'C:\\Users\\U\\Downloads\\a.iso', is_dir: false, size: 2 * GB, mtime: 1 }],
        subdirs: [],
        total_matches: 1,
        total_bytes: 2 * GB
      }
    }
    return { files: [], total_matches: 0, total_bytes: 0 }
  }

  const snap = await mover.fetchMoverSnapshot()
  const wechat = snap.folders.find(f => f.id === 'mover_wechat')
  const downloads = snap.folders.find(f => f.id === 'mover_downloads')
  assert.equal(wechat.isApproximate, true)
  assert.ok(!downloads.isApproximate)

  // 8 GB 抽样估算，按 1.25x 安全冗余需至少 10 GB：9 GB 应拒绝，12 GB 应放行
  assert.match(mover.validateMoveSelection([wechat], 'D:\\ZToolsMoved', 9 * GB), /抽样估算|安全冗余/)
  assert.equal(mover.validateMoveSelection([wechat], 'D:\\ZToolsMoved', 12 * GB), null)
  // 非抽样目录 2 GB 在 2.1 GB 可用空间下正常放行
  assert.equal(mover.validateMoveSelection([downloads], 'D:\\ZToolsMoved', Math.floor(2.1 * GB)), null)

  // 界面展示抽样估算标签并在确认弹窗附带空间风险提示
  installMoverHost({ sources: [wechat.sourcePath] })
  const view = await mount(MoverCommand)
  try {
    const row = () => view.item('mover-item-mover_wechat')
    assert.ok(row().props.accessories.some(a => a.tag?.value === '抽样估算'))
    assert.ok(row().props.accessories.some(a => typeof a.text === 'string' && a.text.includes('≥')))
    row().props.onCheckChange(true)
    await tick()
    assert.match(view.tree().props.filterBar.summaryText, /抽样估算/)
    host.setConfirm(false)
    await view.run(row(), '迁移已勾选的 1 个目录')
    assert.equal(host.confirms.length, 1)
    assert.match(host.confirms[0].message, /抽样估算.*实际可能更大/)
  } finally {
    view.unmount()
  }
})

test('回归：系统路径带尾分隔符或正斜杠时仍正确拼接并归入 C 盘可搬迁列表', async () => {
  installScanHost()
  host.ipc.system_get_path = ({ name }) => ({
    home: 'C:/Users/U/',
    documents: 'C:\\Users\\U\\Documents\\',
    downloads: 'C:/Users/U/Downloads/',
    videos: 'D:\\Videos\\',
    appData: 'C:\\Users\\U\\AppData\\Roaming\\'
  })[name] || ''
  const snap = await mover.fetchMoverSnapshot()
  assert.equal(snap.error, undefined)
  const wechat = snap.folders.find(f => f.id === 'mover_wechat')
  assert.equal(wechat?.sourcePath, 'C:\\Users\\U\\Documents\\WeChat Files')
  assert.equal(wechat?.sizeBytes, 5 * GB)
})

test('扫描：自动过滤已是目录联接（Junction）的目录，宿主不可用时不阻塞扫描', async () => {
  installScanHost()
  let receivedSkipSize = false
  const state = installMoverHost({
    sources: ['C:\\Users\\U\\Downloads', 'C:\\Users\\U\\Documents\\WeChat Files']
  })
  state.sources.set(lower('C:\\Users\\U\\Documents\\WeChat Files'), { isJunction: true })
  const origDll = host.ipc.dllplugin_call
  host.ipc.dllplugin_call = req => {
    if (req.func === 'scanCandidates' && req.params?.skipSize === true) {
      receivedSkipSize = true
    }
    return origDll(req)
  }

  const snap = await mover.fetchMoverSnapshot()
  assert.equal(snap.error, undefined)
  assert.equal(receivedSkipSize, true)
  assert.deepEqual(snap.folders.map(f => f.sourcePath), ['C:\\Users\\U\\Downloads'])
  assert.equal(snap.totalMovableBytes, 3 * GB)

  // 宿主 scanCandidates 报错时不阻塞扫描，保留已扫出目录
  state.scanError = internalError()
  const fallbackSnap = await mover.fetchMoverSnapshot()
  assert.equal(fallbackSnap.error, undefined)
  assert.deepEqual(
    fallbackSnap.folders.map(f => f.sourcePath).sort(),
    ['C:\\Users\\U\\Documents\\WeChat Files', 'C:\\Users\\U\\Downloads']
  )
  assert.equal(fallbackSnap.totalMovableBytes, 8 * GB)
})

test('源目录授权：按最深共同父目录弹框，支持取消、越界拦截与覆盖通过', async () => {
  const downloads = folder('下载', 'C:\\Users\\U\\Downloads', 3 * GB)
  const wechat = folder('微信', 'C:\\Users\\U\\Documents\\WeChat Files', 5 * GB)

  // 空列表拒绝
  assert.match((await mover.authorizeMoveSources([])).error, /请先勾选/)

  // 取消返回 canceled: true
  installMoverHost({ folderPick: () => ({ canceled: true }) })
  assert.deepEqual(await mover.authorizeMoveSources([downloads, wechat]), { ok: false, canceled: true })

  // 越界：只选其中一个子目录无法覆盖全部勾选源目录
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'C:\\Users\\U\\Downloads' })
  assert.match((await mover.authorizeMoveSources([downloads, wechat])).error, /请选择 C:\\Users\\U/)

  // 越界：选了非源盘符
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'D:\\' })
  assert.equal((await mover.authorizeMoveSources([downloads])).ok, false)

  // 多目录时 defaultPath 为最深共同父目录，选择该目录或盘符根均通过
  host.ipc.window_show_select_folder_dialog = params => {
    assert.equal(params.defaultPath, 'C:\\Users\\U')
    return { canceled: false, folderPath: 'c:\\users\\u\\' }
  }
  assert.equal((await mover.authorizeMoveSources([downloads, wechat])).ok, true)

  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'C:\\' })
  assert.equal((await mover.authorizeMoveSources([downloads, wechat])).ok, true)

  // 单目录时 defaultPath 为其父目录，选该目录本身同样通过
  host.ipc.window_show_select_folder_dialog = params => {
    assert.equal(params.defaultPath, 'C:\\Users\\U')
    return { canceled: false, folderPath: 'C:\\Users\\U\\Downloads' }
  }
  assert.equal((await mover.authorizeMoveSources([downloads])).ok, true)

  // 弹窗异常如实返回错误
  host.ipc.window_show_select_folder_dialog = () => { throw new Error('源目录窗口异常') }
  assert.match((await mover.authorizeMoveSources([downloads])).error, /源目录窗口异常/)
})

test('目标分区：支持全盘符（优先 system_list_volumes，不可用时回退探测 C~Z 识别高盘符 I:）', async () => {
  installScanHost()
  // 1) 优先通过 system_list_volumes 获取高盘符 I: 与 J:
  host.ipc.system_list_volumes = () => ({
    volumes: [
      { path: 'C:\\', totalBytes: 256 * GB, availableBytes: 30 * GB },
      { mount: 'I:\\', total: 2048 * GB, free: 1500 * GB }
    ]
  })
  const snapFromVolumes = await mover.fetchMoverSnapshot()
  assert.equal(snapFromVolumes.error, undefined)
  assert.equal(snapFromVolumes.cDriveFreeBytes, 30 * GB)
  assert.deepEqual(snapFromVolumes.targetDrives.map(d => d.targetRoot), ['I:\\ZToolsMoved'])
  assert.equal(snapFromVolumes.targetDrives[0].freeBytes, 1500 * GB)
  assert.ok(!host.ipcCalls.some(([m]) => m === 'system_get_disk_usage'))

  // 2) system_list_volumes 返回空数组时回退 C~Z 探测，识别 I: 分区
  host.reset()
  installScanHost()
  host.ipc.system_list_volumes = () => ({ volumes: [] })
  host.ipc.system_get_disk_usage = ({ drive }) => {
    if (drive.startsWith('C:')) return { total: 256 * GB, used: 236 * GB, available: 20 * GB, percent: 92 }
    if (drive.startsWith('I:')) return { total: 1024 * GB, used: 224 * GB, available: 800 * GB, percent: 22 }
    return { total: 0, used: 0, available: 0, percent: 0 }
  }
  const snapFallback = await mover.fetchMoverSnapshot()
  assert.equal(snapFallback.error, undefined)
  assert.deepEqual(snapFallback.targetDrives.map(d => d.targetRoot), ['I:\\ZToolsMoved'])
  assert.equal(snapFallback.targetDrives[0].freeBytes, 800 * GB)
})
