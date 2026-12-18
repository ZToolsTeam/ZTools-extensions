import test from 'node:test'
import assert from 'node:assert/strict'
import {createHost,mount,tick} from '../../shared/test-harness.mjs'
import ScreenshotsCommand from '../dist/index.js'
import {ScreenshotsManager} from '../dist/screenshots-service.js'

test('真实截图正常显示；成功空扫描保持空集，不把照片当截图',async()=>{
 const host=createHost();host.ipc.screenshots_scan=()=>[{path:'/tmp/Screenshot.png',filename:'Screenshot.png',width:10,height:20}]
 const manager=new ScreenshotsManager();assert.equal((await manager.loadScreenshots(true)).length,1)
 host.ipc.screenshots_scan=()=>[]
 host.ipc.system_search_files=()=>({files:[{path:'/Users/test/Pictures/photo.jpg',name:'photo.jpg'}]})
 assert.deepEqual(await manager.loadScreenshots(true),[])
 assert.ok(!host.ipcCalls.some(([m])=>m==='system_search_files'))
})
test('扫描失败或载荷损坏不能回退普通照片、不能伪装成功空列表',async()=>{
 const host=createHost();const manager=new ScreenshotsManager()
 // 宿主带标准权限错误码时，zh-CN 返回中文标准原因，不能被回退调用或载荷无效文案覆盖
 host.ipc.screenshots_scan=()=>{throw Object.assign(new Error('permission denied'),{code:'PERMISSION_DENIED'})}
 await assert.rejects(manager.loadScreenshots(true),/权限不足/)
 assert.ok(!host.ipcCalls.some(([m])=>m==='screenshots_search'))
 // 无结构化错误码的纯英文异常：zh-CN 拦截纯英文裸露并回退“截图扫描失败”（而非误报“结果无效”），en-US 透传原文
 host.ipc.screenshots_scan=()=>{throw new Error('permission denied')}
 await assert.rejects(manager.loadScreenshots(true),/截图扫描失败/)
 assert.ok(!host.ipcCalls.some(([m])=>m==='screenshots_search'))
 host.setLocale('en-US')
 try{
  await assert.rejects(manager.loadScreenshots(true),/permission denied/)
 }finally{
  host.setLocale('zh-CN')
 }
 host.ipc.screenshots_scan=()=>({unexpected:[]})
 await assert.rejects(manager.loadScreenshots(true),/结果无效/)
 assert.ok(!host.ipcCalls.some(([m])=>m==='system_search_files'))
})
test('截图列表界面显示扫描失败的真实原因',async()=>{
 const host=createHost();host.ipc.screenshots_scan=()=>{throw new Error('截图目录读取失败: EACCES')}
 const view=await mount(ScreenshotsCommand,host)
 try {
  await tick(20)
  const summary=view.tree().props.filterBar.summaryText
  assert.match(summary,/截图目录读取失败: EACCES/)
  assert.doesNotMatch(summary,/screenshots_search/)
 }finally{view.unmount()}
})

test('部分目录失败保留真实截图，缓存保留原因，成功重扫清除原因', async () => {
  const host = createHost(), manager = new ScreenshotsManager()
  const failure = { path: '/Users/example/Desktop', code: 'PERMISSION_DENIED', message: '没有访问桌面的权限' }
  const screenshot = { path: '/tmp/Screenshot.png', filename: 'Screenshot.png', width: 10, height: 20 }
  host.ipc.screenshots_scan = () => ({ screenshots: [screenshot], failedDirs: [failure] })
  const items = await manager.loadScreenshots(true)
  assert.equal(items.length, 1)
  assert.deepEqual(manager.getScanFailures(), [{ path: failure.path, message: failure.message }])
  const detached = manager.getScanFailures(); detached[0].message = '不能改坏缓存'
  assert.equal((await manager.loadScreenshots()).length, 1)
  assert.equal(manager.getScanFailures()[0].message, failure.message)
  host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs: [] })
  assert.deepEqual(await manager.loadScreenshots(true), [])
  assert.deepEqual(manager.getScanFailures(), [])
})

test('部分扫描失败的界面展示不可勾选原因，刷新成功后恢复真正空状态', async () => {
  const { defaultScreenshotsManager } = await import('../dist/screenshots-service.js')
  const host = createHost()
  host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs: [{ path: '/Users/example/Desktop', message: 'EACCES: 请允许访问桌面' }] })
  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand, host)
  try {
    await tick(20)
    assert.match(view.tree().props.filterBar.summaryText, /1 个目录未能读取，列表不完整/)
    const row = view.tree().props.subList.items.find(item => item.props.id === 'scan-failure-0')
    assert.match(row.props.title, /Desktop/); assert.match(row.props.subtitle, /EACCES/)
    assert.equal(row.props.checkable, false)
    const failureActions = view.actions(row).map(a => a.props.title)
    assert.deepEqual(failureActions, ['授权访问截图目录', '重新扫描截图目录'])

    // 失败行可直接触发目录授权（默认路径指向失败目录）
    let authDialogParams = null
    host.ipc.window_show_select_folder_dialog = async (params) => {
      authDialogParams = params
      return { canceled: false, folderPath: '/Users/example/Desktop' }
    }
    host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs: [] })
    await view.run(row, '授权访问截图目录'); await tick(20)
    assert.equal(authDialogParams?.defaultPath, '/Users/example/Desktop')

    assert.doesNotMatch(view.tree().props.filterBar.summaryText, /未能读取|不完整/)
    assert.deepEqual(view.tree().props.subList.items, [])
    assert.match(view.tree().props.subList.emptyText, /暂无匹配/)
    assert.match(view.tree().props.subList.emptyText, /授权|截屏/)
    assert.ok(view.actions(null).some(a => a.props.title === '授权访问截图目录'))
  } finally { view.unmount() }
})

test('顶栏收敛为两个截屏入口，回贴最新截图与授权目录均在根动作面板可用', async () => {
  const host = createHost()
  host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs: [] })
  let pastedLatestCalled = 0
  host.ipc.screenshots_paste_latest = async () => {
    pastedLatestCalled += 1
    return { success: true, pasted: true }
  }
  const view = await mount(ScreenshotsCommand, host)
  try {
    await tick(20)
    const barActions = view.tree().props.filterBar?.actions ?? []
    assert.ok(barActions.length <= 2, `顶栏按钮应不超过 2 个，实际 ${barActions.length}`)
    assert.deepEqual(barActions.map((a) => a.id), ['capture-region', 'capture-now'])
    const rootActionTitles = view.actions(null).map((a) => a.props.title)
    assert.ok(rootActionTitles.includes('回贴最新一张截图'), '根动作面板应包含回贴最新一张截图')
    assert.ok(rootActionTitles.includes('授权访问截图目录'), '根动作面板应包含授权访问截图目录')
    await view.run(null, '回贴最新一张截图')
    await tick(10)
    assert.equal(pastedLatestCalled, 1)
  } finally {
    view.unmount()
  }
})

test('畸形失败目录字段不能伪装完整扫描，失败后保留原有效结果', async () => {
  const host = createHost(), manager = new ScreenshotsManager()
  host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs: [{ path: '/tmp/denied', message: 'EACCES' }] })
  await manager.loadScreenshots(true)
  for (const failedDirs of [null, {}, [null], [{ path: '/tmp' }], [{ path: '', message: 'EACCES' }]]) {
    host.ipc.screenshots_scan = () => ({ screenshots: [], failedDirs })
    await assert.rejects(manager.loadScreenshots(true), /目录错误信息无效/)
    assert.deepEqual(manager.getScanFailures(), [{ path: '/tmp/denied', message: 'EACCES' }])
  }
})
