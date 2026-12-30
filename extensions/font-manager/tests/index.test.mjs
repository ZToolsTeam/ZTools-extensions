import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import FontManager, { commands, PreviewTextForm } from '../dist/index.js'
import { cssFontFamily, filterFonts, licenseUrl, previewMarkdown, validatePreviewText } from '../dist/font-service.js'
const host = createHost(), views = []
const fonts = [
  { id: 'Winter', family: 'Winter', style: 'Regular', filePath: '/tmp/font.ttf', hasLicense: false, system: false },
  { id: 'Example', family: 'Example', style: 'Bold', filePath: '/tmp/font2.ttf', hasLicense: true, system: true }
]
const preview = id => ({ id, png: 'fixture', fallbacks: [], license: '仅测试许可元数据', licenseUrl: '', copyright: '', manufacturer: '' })
const delay = () => new Promise(resolve => setTimeout(resolve, 200))
async function open(command = FontManager, props) { const view = await mount(command, props); views.push(view); await tick(); return view }
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { resolve, promise } }
test.beforeEach(() => { host.reset(); host.ipc.font_manager = async p => p.action === 'list' ? { success: true, fonts } : p.action === 'preview' ? { success: true, preview: preview(p.id) } : { success: true, revealRequested: true }; host.ipc.font_manager_cancel = async () => ({ success: true, cancelRequested: true }) })
test.afterEach(() => views.splice(0).forEach(v => v.unmount()))
test('名称相似不推断免费商用；真实字体列表与三个入口一致', async () => {
  const view = await open(); assert.equal(view.items().length, 2); assert.doesNotMatch(view.text(), /免费商用|安全合规|侵权|0 款/)
  assert.equal(filterFonts(fonts, 'with-license', '').length, 1); assert.equal(filterFonts(fonts, 'without-license', '')[0].id, 'Winter')
  assert.equal(filterFonts(fonts, 'all', 'bold')[0].id, 'Example')
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.deepEqual(Object.keys(commands).sort(), manifest.features.map(f => f.code).sort())
})
test('刷新失败保留列表并显示失败，不清空成 0 字体', async () => {
  const v = await open(); host.ipc.font_manager = async () => { throw new Error('系统字体读取失败') }
  await v.tree().props.filterBar.actions[1].onAction(); await tick()
  assert.equal(v.items().length, 2); assert.match(v.text(), /系统字体读取失败/)
})
test('选中样式和自定义文字实际送往预览接口，过期结果不能覆盖新选择', async () => {
  const v = await open(), old = deferred(); host.ipc.font_manager = async p => p.id === 'Winter' ? old.promise : { success: true, preview: preview(p.id) }
  await delay(); v.tree().props.onSelectionChange('Example'); await tick(); await delay()
  old.resolve({ success: true, preview: preview('Winter') }); await tick()
  assert.equal(v.tree().props.selectedItemId, 'Example')
  assert.match(v.item('Example').props.detail.props.markdown, /data:image\/png/)
  assert.ok(host.ipcCalls.some(([method]) => method === 'font_manager_cancel'))
})
test('预览错误明确显示，卸载取消在途任务', async () => {
  const v = await open(); host.ipc.font_manager = async () => { throw new Error('字体已失效') }; await delay(); await tick()
  assert.match(v.item('Winter').props.detail.props.markdown, /字体已失效/)
  const pending = deferred(); host.ipc.font_manager = () => pending.promise
  v.tree().props.onSelectionChange('Example'); await tick(); await delay(); v.unmount(); pending.resolve({ success: true, preview: preview('Example') }); await tick()
  assert.ok(host.ipcCalls.some(([m]) => m === 'font_manager_cancel')); assert.equal(host.toasts.length, 0)
})
test('预览文案校验、CSS 转义、许可链接限制与缺字提示', () => {
  assert.equal(validatePreviewText('中文 ABC'), '中文 ABC'); assert.throws(() => validatePreviewText(' ')); assert.throws(() => validatePreviewText('a'.repeat(161)))
  assert.equal(cssFontFamily('A"B'), 'font-family: "A\\"B", sans-serif;')
  assert.equal(licenseUrl('javascript:alert(1)'), undefined); assert.equal(licenseUrl('file:///tmp/font'), undefined)
  assert.match(previewMarkdown({ ...preview('Winter'), fallbacks: ['PingFangSC-Regular'] }), /PingFangSC/)
  assert.match(previewMarkdown({ ...preview('Winter'), coverageWarning: '缺少字符，可能显示方框' }), /可能显示方框/)
  // macOS 用 LastResort 画缺字占位框：不当作回退字体列出，而是明确说明缺字
  const lastResort = previewMarkdown({ ...preview('Winter'), fallbacks: ['AppleColorEmoji', 'LastResort'] })
  assert.match(lastResort, /AppleColorEmoji/); assert.doesNotMatch(lastResort, /LastResort/); assert.match(lastResort, /占位方框/)
  assert.doesNotMatch(previewMarkdown({ ...preview('Winter'), fallbacks: ['LastResort'] }), /回退字体|由所选字体绘制/)
})
test('旧宿主提示升级，不调用 DLL 或伪造字体', async () => {
  const prevMethods = globalThis.__ztoolsElectron.transport.methods
  globalThis.__ztoolsElectron.transport.methods = {}
  try {
    const v = await open()
    assert.equal(v.items().length, 0); assert.match(v.text(), /升级/); assert.equal(host.ipcCalls.length, 0)
  } finally {
    globalThis.__ztoolsElectron.transport.methods = prevMethods
  }
})

test('自定义预览表单传回实际输入，并拒绝空白内容', async () => {
  let saved = ''
  const v = await open(() => PreviewTextForm({ initial: '初始文字', save: text => { saved = text } }))
  const field = () => v.tree().children.find(node => node.type === 'Form.TextArea')
  field().props.onChange(' '); await tick(); await v.actions()[0].props.onSubmit(); assert.equal(saved, ''); assert.match(host.lastToast().title, /请输入/)
  field().props.onChange('ZTools 字体 123'); await tick(); await v.actions()[0].props.onSubmit(); assert.equal(saved, 'ZTools 字体 123')
})

test('许可标签使用事实中性文案并在详情提示以官方授权协议为准；无商业误导特征词', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.doesNotMatch(JSON.stringify(manifest), /free-commercial|commercial-risk|commercial fonts|免费商用|商用风险/)
  const v = await open()
  await delay()
  await tick()
  assert.equal(v.item('Example').props.accessories.some(a => a.tag === '含内嵌许可信息'), true)
  assert.equal(v.item('Winter').props.accessories.some(a => a.tag === '未检出许可信息'), true)
  assert.match(v.item('Winter').props.detail.props.markdown, /仅反映字体文件内嵌元数据，商用前请以官方授权协议为准/)
})

test('收藏与取消收藏字体：LocalStorage 持久化、置顶展示与收藏筛选', async () => {
  const v = await open()
  // 初始顺序：Winter 在前，Example 在后
  assert.deepEqual(v.items().map(i => i.props.id), ['Winter', 'Example'])

  // 收藏 Example 后自动置顶并持久化到 LocalStorage
  await v.run(v.item('Example'), '收藏字体')
  await tick()
  assert.deepEqual(v.items().map(i => i.props.id), ['Example', 'Winter'])
  assert.equal(v.item('Example').props.accessories.some(a => a.tooltip === '已收藏'), true)

  // 切换到“已收藏字体”筛选仅展示 Example
  v.tree().props.searchBarAccessory.props.onChange('favorites')
  await tick()
  assert.deepEqual(v.items().map(i => i.props.id), ['Example'])

  // 重新挂载后仍保持持久化收藏状态
  v.unmount()
  const v2 = await open()
  await tick()
  assert.deepEqual(v2.items().map(i => i.props.id), ['Example', 'Winter'])

  // 取消收藏后恢复原顺序
  await v2.run(v2.item('Example'), '取消收藏')
  await tick()
  assert.deepEqual(v2.items().map(i => i.props.id), ['Winter', 'Example'])
})

test('按字体家族聚合多字重，并支持切换家族字重与预览字号', async () => {
  const familyFonts = [
    { id: 'SHS-Light', family: 'Source Han Sans CN', style: 'Light', filePath: '/tmp/shs-light.otf', hasLicense: true, system: false },
    { id: 'SHS-Regular', family: 'Source Han Sans CN', style: 'Regular', filePath: '/tmp/shs-reg.otf', hasLicense: true, system: false },
    { id: 'SHS-Bold', family: 'Source Han Sans CN', style: 'Bold', filePath: '/tmp/shs-bold.otf', hasLicense: true, system: false },
    { id: 'Mono-Reg', family: 'JetBrains Mono', style: 'Regular', filePath: '/tmp/jb.ttf', hasLicense: true, system: false }
  ]
  host.ipc.font_manager = async p => p.action === 'list' ? { success: true, fonts: familyFonts } : p.action === 'preview' ? { success: true, preview: preview(p.id) } : { success: true, revealRequested: true }
  const v = await open()
  // 4 个样式聚合成 2 个字体家族，优先选中 Regular
  assert.equal(v.items().length, 2)
  assert.equal(v.items()[0].props.id, 'SHS-Regular')
  assert.match(v.items()[0].props.subtitle, /Regular · 共 3 个字重/)
  await delay(); await tick()
  assert.match(v.item('SHS-Regular').props.detail.props.markdown, /家族字重（3）/)
  assert.match(v.item('SHS-Regular').props.detail.props.markdown, /中号 \(28px\)/)

  // 切换预览字号（中号 -> 大号）
  await v.run(v.item('SHS-Regular'), '切换预览字号（当前：中号 (28px)）')
  await tick()
  assert.match(v.item('SHS-Regular').props.detail.props.markdown, /大号 \(44px\)/)
})

test('显式「打开本地字体」入口存在，并支持拖入本地字体文件且拒绝非字体格式', async () => {
  const v = await open()
  const openBtn = v.tree().props.filterBar.actions.find(a => a.id === 'open-local-font')
  assert.ok(openBtn, 'filterBar 应包含显式「打开本地字体」按钮')
  assert.equal(openBtn.title, '打开本地字体')

  // 拖入本地 .otf 字体文件
  await v.tree().props.onFileInput({ files: ['/tmp/CustomBrand.otf'], source: 'drop' })
  await tick()
  const localItem = v.item('local:/tmp/CustomBrand.otf')
  assert.ok(localItem, '应载入本地字体条目')
  assert.equal(localItem.props.title, 'CustomBrand')
  assert.match(localItem.props.detail.props.markdown, /本地未安装字体文件/)

  // 拖入非字体文件应如实拒绝
  await v.tree().props.onFileInput({ files: ['/tmp/readme.txt'], source: 'drop' })
  await tick()
  assert.match(host.lastToast().title, /仅支持/)
})

test('空匹配与加载失败关闭右栏并渲染 EmptyView；条目操作次位提升设置预览文字；重试可恢复', async () => {
  const v = await open()
  assert.equal(v.tree().props.isShowingDetail, true)

  // 系统字体条目操作顺序：复制名称为首项 Enter，设置预览文字为第二项
  const actions = v.actions(v.item('Winter')).map(a => a.props.title)
  assert.equal(actions[0], '复制字体名称')
  assert.equal(actions[1], '设置预览文字')

  // 无匹配搜索词：isShowingDetail 关闭并渲染 List.EmptyView
  await v.search('NO_MATCH_FONT_XYZ')
  await tick()
  assert.equal(v.tree().props.isShowingDetail, false)
  assert.equal(v.items().length, 0)
  assert.ok(v.emptyView())
  v.unmount()

  // 初始加载失败：isShowingDetail 关闭、v.items().length === 0、List.EmptyView 显示错误、List.actions 支持重试恢复
  host.ipc.font_manager = async () => { throw new Error('字体服务超时') }
  const errView = await open()
  assert.equal(errView.tree().props.isShowingDetail, false)
  assert.equal(errView.items().length, 0)
  assert.ok(errView.emptyView())
  assert.match(errView.emptyView().props.description, /字体服务超时/)
  assert.ok(errView.actions(null).some(a => a.props.title === '重新扫描'))
  assert.ok(errView.actions(null).some(a => a.props.title === '设置预览文字'))

  host.ipc.font_manager = async p => p.action === 'list' ? { success: true, fonts } : p.action === 'preview' ? { success: true, preview: preview(p.id) } : { success: true, revealRequested: true }
  await errView.run(null, '重新扫描')
  await tick()
  assert.equal(errView.items().length, 2)
  assert.equal(errView.tree().props.isShowingDetail, true)
})

test('「打开本地字体」兼容宿主单选 filePath、多选对象数组与旧字符串数组；取消静默，无路径如实报错', async () => {
  const { extractOpenDialogPaths } = await import('../dist/font-client.js')
  assert.deepEqual(extractOpenDialogPaths({ canceled: false, filePath: ' /f/a.ttf ', fileUrl: 'ztools://file/x' }), ['/f/a.ttf'])
  assert.deepEqual(extractOpenDialogPaths({ canceled: false, filePaths: [{ path: '/f/a.ttf', fileUrl: 'u' }, { path: '/f/b.otf' }, { path: '' }, null, 3] }), ['/f/a.ttf', '/f/b.otf'])
  assert.deepEqual(extractOpenDialogPaths({ filePaths: ['/f/a.ttf', '/f/a.ttf', ' '] }), ['/f/a.ttf'])
  assert.deepEqual(extractOpenDialogPaths({ path: '/f/legacy.ttf' }), ['/f/legacy.ttf'])
  assert.deepEqual(extractOpenDialogPaths({}), [])

  const v = await open()
  const openBtn = () => v.tree().props.filterBar.actions.find(a => a.id === 'open-local-font')
  // 单选：宿主返回单数 filePath
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePath: '/fonts/单个 字体.ttf', fileUrl: 'ztools://file/1' })
  openBtn().onAction(); await delay(); await tick()
  assert.match(host.lastToast().title, /已载入 1 个本地字体文件/)
  // 多选：宿主返回对象数组
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: [{ path: '/fonts/a.otf', fileUrl: 'u1' }, { path: '/fonts/b.woff2' }] })
  openBtn().onAction(); await delay(); await tick()
  assert.match(host.lastToast().title, /已载入 2 个本地字体文件/)
  // 取消：不弹任何提示
  const before = host.toasts.length
  host.ipc.window_show_open_dialog = async () => ({ canceled: true })
  openBtn().onAction(); await delay(); await tick()
  assert.equal(host.toasts.length, before)
  // 未取消却没有路径：如实失败提示
  host.ipc.window_show_open_dialog = async () => ({ canceled: false, filePaths: [] })
  openBtn().onAction(); await delay(); await tick()
  assert.match(host.lastToast().title, /没有返回有效的字体文件路径/)
  // 宿主调用失败：原样提示失败
  host.ipc.window_show_open_dialog = async () => { throw new Error('对话框被系统拒绝') }
  openBtn().onAction(); await delay(); await tick()
  assert.match(host.lastToast().title, /对话框被系统拒绝/)
})
