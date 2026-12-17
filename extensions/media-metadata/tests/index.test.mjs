import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, { commands } from '../dist/index.js'
const host = createHost(), views = []
const summary = { name: '照片.jpg', type: 'JPEG', size: 2048, digest: 'a'.repeat(64), canClean: true, hasLocation: true, fields: [{ key: 'GPS:GPSLatitude', value: '31.2' }] }
const result = { success: true, status: 'committed', name: '照片_clean.jpg', size: 1024 }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
async function open(command = Command) { const view = await mount(command); views.push(view); return view }
async function pick(view) { await view.tree().props.filterBar.actions.find(a => a.id === 'pick').onAction(); await tick() }
async function clean(view) { await view.actions(view.item('media'))[0].props.onAction(); await tick() }
const writes = () => host.ipcCalls.filter(([m, p]) => m === 'media_metadata' && p.action === 'clean')
test.beforeEach(() => {
  host.reset()
  host.ipc.window_show_open_dialog = async p => { assert.equal(typeof p.filters, 'string'); return { canceled: false, filePath: '/tmp/照片.jpg' } }
  host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: '/tmp/照片_clean.jpg' })
  host.ipc.media_metadata = async p => p.action === 'inspect' ? { success: true, summary } : result
  host.ipc.media_metadata_cancel = async () => ({ success: true, cancelRequested: true })
})
test.afterEach(() => { views.splice(0).forEach(v => v.unmount()) })
test('选择后显示真实定位状态与内联元数据详情，成功只在保存回执之后出现', async () => {
  const v = await open()
  assert.equal(v.tree().props.isShowingDetail, false)
  assert.ok(v.emptyView())
  assert.equal(v.tree().props.workbenchPanel, undefined)
  assert.equal(v.tree().props.subList, undefined)
  assert.doesNotMatch(v.text(), /非常安全|已清除|无定位|100%/)
  await pick(v)
  assert.equal(v.tree().props.isShowingDetail, true)
  assert.match(v.text(), /检测到定位标签/)
  const detail = v.item('media').props.detail
  assert.equal(detail.type, 'List.Item.Detail')
  assert.match(JSON.stringify(detail), /GPS:GPSLatitude/)
  assert.match(JSON.stringify(detail), /31\.2/)
  const wait = deferred(); host.ipc.media_metadata = () => wait.promise
  const pending = clean(v); await tick(); assert.equal(host.toasts.length, 0)
  wait.resolve(result); await pending; assert.match(host.lastToast().title, /副本已保存/)
  assert.equal(writes()[0][1].mode, 'location'); assert.equal(writes()[0][1].digest, summary.digest)
})
test('下拉清理策略实际传给宿主；副本另存不可关闭；ActionPanel 支持切换策略与清除', async () => {
  const v = await open(); await pick(v)
  assert.ok(v.tree().props.filterBar.actions.length <= 2)
  await v.dropdown('metadata'); await clean(v)
  assert.equal(writes()[0][1].mode, 'metadata')
  assert.equal(v.actions(v.item('media')).some(a => /keepBackup/i.test(a.props.title)), false)
  await v.run(v.item('media'), '清除已选文件')
  assert.equal(v.items().length, 0)
  assert.equal(v.tree().props.isShowingDetail, false)
  assert.ok(v.emptyView())
})
test('选择取消和保存取消都不清理，读取失败保留已选文件', async () => {
  const v = await open(); host.ipc.window_show_open_dialog = async () => ({ canceled: true }); await pick(v); assert.equal(v.items().length, 0)
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePath: '/tmp/照片.jpg' }); await pick(v)
  host.ipc.window_show_save_dialog = async () => ({ canceled: true }); await clean(v); assert.equal(writes().length, 0)
  host.ipc.media_metadata = async () => { throw new Error('照片损坏') }; await pick(v); assert.match(host.lastToast().title, /损坏/); assert.ok(v.item('media'))
})
test('写入失败、未校验回执不报告成功', async () => {
  const v = await open(); await pick(v)
  for (const value of [{ success: false }, { ...result, status: 'unknown' }, { ...result, size: 0 }]) { host.ipc.media_metadata = async () => value; await clean(v); assert.doesNotMatch(host.lastToast().title, /已保存/) }
  host.ipc.media_metadata = async () => { throw new Error('目标已存在') }; await clean(v); assert.match(host.lastToast().title, /已存在/)
})
test('重复 Enter 单次处理，卸载发出取消且迟到结果不显示成功', async () => {
  const v = await open(); await pick(v); const wait = deferred(); host.ipc.media_metadata = () => wait.promise
  const pending = clean(v); await tick(); await clean(v); assert.equal(writes().length, 1)
  v.unmount(); wait.resolve(result); await pending; assert.equal(host.toasts.length, 0); assert.equal(host.ipcCalls.filter(([m]) => m === 'media_metadata_cancel').length, 1)
})
test('选择对话框迟到回执不继续读取', async () => {
  const v = await open(), wait = deferred(); host.ipc.window_show_open_dialog = () => wait.promise
  const pending = pick(v); await tick(); v.unmount(); wait.resolve({ canceled: false, filePath: '/tmp/late.jpg' }); await pending
  assert.equal(host.ipcCalls.filter(([m]) => m === 'media_metadata').length, 0)
})
test('三个命令注册；媒体参数命令无清理动作且直接内联展示只读流参数', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.deepEqual(Object.keys(commands).sort(), manifest.features.map(f => f.code).sort())
  const streamSummary = { ...summary, canClean: false, hasLocation: false, type: 'MP4', fields: [{ key: 'Video:Codec', value: 'H.264' }, { key: 'Video:FPS', value: '60' }] }
  host.ipc.media_metadata = async p => p.action === 'inspect' ? { success: true, summary: streamSummary } : result
  const v = await open(commands['media-stream-info'])
  assert.equal(v.tree().props.searchBarAccessory, undefined)
  await pick(v)
  assert.equal(v.tree().props.isShowingDetail, true)
  assert.ok(!v.actions(v.item('media')).some(a => /清理/.test(a.props.title)))
  assert.match(JSON.stringify(v.item('media').props.detail), /H\.264/)
})
test('系统窗口不限时、处理仍限时；保存窗口按照片类型限定扩展名，扩展名不符时不清理', async () => {
  const methods = globalThis.__ztoolsElectron.transport.methods, requests = []
  globalThis.__ztoolsElectron.transport.methods = new Proxy(methods, { get(target, method) { return typeof target[method] === 'function' ? request => { requests.push([method, request]); return target[method](request) } : target[method] } })
  try {
    const v = await open(); await pick(v); await clean(v)
    const of = method => requests.filter(([m]) => m === method).map(([, r]) => r)
    assert.equal(Object.hasOwn(of('window_show_open_dialog')[0], 'timeoutMs'), false)
    assert.equal(Object.hasOwn(of('window_show_save_dialog')[0], 'timeoutMs'), false)
    assert.equal(of('media_metadata')[0].timeoutMs, 120000)
    assert.equal(of('window_show_save_dialog')[0].params.filters, 'JPEG 图片|*.jpg;*.jpeg')
    host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: '/tmp/照片_clean.png' })
    await clean(v); assert.match(host.lastToast().title, /扩展名/); assert.equal(writes().length, 1)
  } finally { globalThis.__ztoolsElectron.transport.methods = methods }
})
test('HEIF 照片默认另存为 .heif；媒体参数入口不显示清理说明', async () => {
  host.ipc.media_metadata = async p => p.action === 'inspect' ? { success: true, summary: { ...summary, name: '照片.HEIF', type: 'HEIF' } } : result
  const v = await open(); await pick(v); await clean(v)
  const dialog = host.ipcCalls.find(([m]) => m === 'window_show_save_dialog')[1]
  assert.equal(dialog.defaultName, '照片_clean.heif'); assert.equal(dialog.filters, 'HEIF 图片|*.heif;*.heic')
  const info = await open(commands['media-stream-info'])
  assert.equal(info.tree().props.searchBarAccessory, undefined)
  assert.doesNotMatch(info.text(), /清理说明|定位模式/)
})
test('支持范围按命令显示：只读音视频命令不再写照片清理，清理命令只写照片', async () => {
  const info = await open(commands['media-stream-info'])
  assert.match(info.emptyView().props.description, /MP4/); assert.doesNotMatch(info.emptyView().props.description, /JPEG|清理/)
  // 只读命令选中照片也不提供清理动作
  await pick(info)
  assert.ok(!info.actions(info.item('media')).some(a => /清理/.test(a.props.title)))
  const gps = await open(commands['media-clean-gps-fast'])
  assert.match(gps.emptyView().props.description, /JPEG \/ PNG \/ HEIC/); assert.doesNotMatch(gps.emptyView().props.description, /MP4|音视频/)
  assert.equal(gps.tree().props.navigationTitle, '照片定位清理')
  await pick(gps)
  assert.match(JSON.stringify(gps.item('media').props.detail), /GPS:GPSLatitude/)
  const bench = await open(commands['media-metadata-workbench'])
  assert.match(bench.emptyView().props.description, /JPEG/); assert.match(bench.emptyView().props.description, /音视频/)
})
test('未选文件时 Enter 主动作为“选择文件…”，执行后读取真实元数据；取消选择不读取', async () => {
  for (const code of Object.keys(commands)) {
    const v = await open(commands[code]); assert.equal(v.items().length, 0)
    assert.equal(v.actions(null)[0].props.title, '选择文件…'); views.pop(); v.unmount()
  }
  const v = await open(); host.ipc.window_show_open_dialog = async () => ({ canceled: true })
  await v.run(null, '选择文件…'); assert.equal(host.ipcCalls.filter(([m]) => m === 'media_metadata').length, 0); assert.equal(v.items().length, 0)
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePath: '/tmp/照片.jpg' })
  await v.run(null, '选择文件…'); assert.ok(v.item('media')); assert.match(v.text(), /检测到定位标签/)
})
test('旧宿主直接提示升级，不调用 DLL', async () => {
  const savedMethods = globalThis.__ztoolsElectron.transport.methods
  try {
    globalThis.__ztoolsElectron.transport.methods = {}; const v = await open(); await pick(v)
    assert.match(host.lastToast().title, /升级/); assert.equal(host.ipcCalls.length, 0)
  } finally { globalThis.__ztoolsElectron.transport.methods = savedMethods }
  assert.match(host.lastToast().title, /升级/); assert.equal(host.ipcCalls.length, 0)
})

test('支持通过 plugin_files_dropped 拖入媒体文件读取元数据，非支持格式提示错误', async () => {
  const listeners = new Map()
  const prevFeatures = globalThis.window.__ztoolsDeclarativeFeatures
  globalThis.window.__ztoolsDeclarativeFeatures = { fileInput: false }
  globalThis.window.ztools = {
    events: {
      on(event, cb) {
        listeners.set(event, cb)
        return () => listeners.delete(event)
      }
    }
  }
  try {
    const v = await open()
    assert.equal(typeof listeners.get('plugin_files_dropped'), 'function')
    listeners.get('plugin_files_dropped')({ payload: { files: ['/tmp/readme.pdf'] } })
    await tick()
    assert.match(host.lastToast().title, /照片或音视频/)
    assert.equal(v.items().length, 0)

    listeners.get('plugin_files_dropped')({ payload: { files: ['/tmp/照片.jpg'] } })
    await tick()
    assert.ok(v.item('media'))
    assert.match(v.text(), /检测到定位标签/)
  } finally {
    globalThis.window.__ztoolsDeclarativeFeatures = prevFeatures
    delete globalThis.window.ztools
  }
})

test('支持通过 pasteFiles 粘贴照片或音视频文件直接读取元数据', async () => {
  const v = await open()
  assert.equal(v.tree().props.fileInput.allowClipboardImage, true)
  await v.pasteFiles(['/tmp/readme.pdf'])
  assert.match(host.lastToast().title, /格式不匹配/)
  assert.equal(v.items().length, 0)

  await v.pasteFiles(['/tmp/照片.jpg'])
  assert.ok(v.item('media'))
  assert.match(v.text(), /检测到定位标签/)
})
