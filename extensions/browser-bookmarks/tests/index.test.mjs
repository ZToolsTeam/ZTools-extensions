import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import BrowserBookmarks, {
  commands,
  bookmarkMarkdown,
  formatBookmarkDate,
  searchAndFilterBookmarks,
  validateScan,
  normalizeEnabledBrowsers,
  parseStoredSettings,
  BROWSER_SETTINGS_STORAGE_KEY
} from '../dist/index.js'

const host = createHost()
const views = []

const item = (id = 'one', browser = 'chrome', extra = {}) => ({
  id,
  browser,
  browserLabel: extra.browserLabel ?? (browser === 'chrome' ? 'Chrome' : browser === 'edge' ? 'Edge' : browser === 'firefox' ? 'Firefox' : browser === 'safari' ? 'Safari' : browser === 'brave' ? 'Brave' : browser),
  profile: 'Default',
  title: '测试文档',
  url: 'https://example.com/a?x=a%20b#part',
  hostname: 'example.com',
  folderBreadcrumb: '资料 / 研发',
  dateAdded: null,
  pinyinFull: 'ceshiwendangziliaoyanfa',
  pinyinInitials: 'cswdzlyf',
  nodeKey: `node-${id}`,
  ...extra
})

const reply = (bookmarks = [item()], warnings = [], extra = {}) => ({
  success: true,
  bookmarks,
  warnings,
  sourcesRead: extra.sourcesRead ?? 1,
  ...(extra.availableSources ? { availableSources: extra.availableSources } : {})
})

function findSections(tree) {
  const out = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node.type === 'List.Section') out.push(node)
    walk(node.children)
  }
  walk(tree)
  return out
}

test.beforeEach(() => {
  host.reset()
  host.ipc.browser_bookmarks_scan = async () => reply()
  host.ipc.browser_bookmarks_cancel = async () => ({ success: true, cancelRequested: true })
  host.ipc.browser_bookmarks_mutate = async params => ({
    success: true,
    action: params.action,
    affectedBrowser: params.browser || 'chrome',
    affectedProfile: params.profile || 'Default'
  })
})

test.afterEach(() => views.splice(0).forEach(view => view.unmount()))

async function open(code = 'bookmarks-all', options = {}) {
  const factory =
    options.platform !== undefined
      ? () =>
          BrowserBookmarks({
            initialFilter:
              code === 'bookmarks-edge'
                ? 'edge'
                : code === 'bookmarks-chrome'
                  ? 'chrome'
                  : code === 'bookmarks-domestic'
                    ? 'domestic'
                    : code === 'bookmarks-firefox'
                      ? 'firefox'
                      : 'all',
            platform: options.platform
          })
      : commands[code]
  const view = await mount(factory)
  views.push(view)
  return view
}

test('五个命令分别筛选，卡片/列表布局与主次动作保持契约', async () => {
  const items = ['chrome', 'edge', 'firefox', 'qqbrowser', 'safari', 'brave'].map(browser => item(browser, browser))
  host.ipc.browser_bookmarks_scan = async () => reply(items)
  for (const [code, expected, expectedLayout] of [
    ['bookmarks-all', 6, 'cards'],
    ['bookmarks-edge', 1, 'list'],
    ['bookmarks-chrome', 1, 'list'],
    ['bookmarks-domestic', 1, 'list'],
    ['bookmarks-firefox', 1, 'list']
  ]) {
    const view = await open(code, { platform: 'unknown' })
    assert.equal(view.items().length, expected, code)
    assert.equal(view.tree().props.isShowingDetail, false)
    assert.equal(view.tree().props.sectionLayout, expectedLayout)
    if (expectedLayout === 'cards') {
      assert.equal(view.tree().props.sectionCardVisibleItems, 10)
    } else {
      assert.equal(view.tree().props.sectionCardVisibleItems, undefined)
    }
    const actions = view.actions(view.items()[0])
    assert.equal(actions[0].type, 'Action.OpenInBrowser')
    assert.equal(actions[1].props.title, '复制链接')
    assert.deepEqual(actions[1].props.shortcut, { modifiers: ['ctrl'], key: 'enter' })
    await view.run(view.items()[0], '复制链接')
    assert.equal(host.clipboard.text, items[0].url)
  }
  assert.ok(host.ipcCalls.every(([method]) => method !== 'dllplugin_call'))
})

test('卡片模式单卡上限30条且搜索覆盖全量，切列表/查看全部后分页显示至522条', async () => {
  const items = Array.from({ length: 522 }, (_, i) => ({
    ...item(`id-${i}`),
    title: `书签 ${i}`,
    url: `https://example.com/${i}`
  }))
  host.ipc.browser_bookmarks_scan = async () => reply(items)

  const view = await open('bookmarks-all', { platform: 'windows' })
  // 卡片模式下未搜索每张卡片最多展示 30 条供卡内滚动
  assert.equal(view.tree().props.sectionLayout, 'cards')
  assert.equal(view.items().length, 30)
  const sections = findSections(view.tree())
  assert.equal(sections.length, 1)
  assert.match(sections[0].props.subtitle, /30 \/ 522/)

  // 搜索时覆盖全部 522 条
  await view.search('书签 521')
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.id, 'id-521')

  await view.search('不存在')
  assert.equal(view.items()[0].props.id, 'empty')

  // 清空搜索并点击卡片「查看全部」进入单浏览器全宽列表模式，验证 200 -> 400 -> 522 分页
  await view.search('')
  const cardViewAll = findSections(view.tree())[0].props.headerActions.find(a => a.id === 'view-chrome')
  assert.ok(cardViewAll)
  cardViewAll.onAction()
  await tick()

  assert.equal(view.tree().props.sectionLayout, 'list')
  assert.equal(view.items().length, 201)
  assert.match(view.text(), /200 \/ 522/)
  await view.run(view.item('more'), '显示更多')
  assert.equal(view.items().length, 401)
  await view.run(view.item('more'), '显示更多')
  assert.equal(view.items().length, 522)
})

test('中文、全拼、首字母、文件夹、配置及domain检索', () => {
  for (const query of ['测试', 'ceshi', 'cswd', '研发', 'Default', 'domain:example.com']) {
    assert.equal(searchAndFilterBookmarks([item()], query).length, 1, query)
  }
  assert.equal(searchAndFilterBookmarks([item()], 'domain:else.example').length, 0)
  assert.equal(formatBookmarkDate(null), '日期未知')
  assert.equal(formatBookmarkDate(1730000000000).includes('2024'), true)
})

test('Markdown复制转义标题和URL边界，不改变普通链接的原始内容', async () => {
  const value = { ...item(), title: 'A [B] <tag>\nnext', url: 'https://example.com/a(b)?q=a>b' }
  assert.equal(bookmarkMarkdown(value), '[A \\[B\\] \\<tag\\> next](<https://example.com/a(b)?q=a%3Eb>)')
  host.ipc.browser_bookmarks_scan = async () => reply([value])
  const view = await open()
  await view.run(view.item('one'), '复制标题')
  assert.equal(host.clipboard.text, value.title)
  await view.run(view.item('one'), '复制 Markdown 链接')
  assert.equal(host.clipboard.text, bookmarkMarkdown(value))
})

test('顶栏动作严格<=2个，部分失败保留告警卡片并可在ActionPanel打开详情；刷新失败保留旧结果', async () => {
  host.ipc.browser_bookmarks_scan = async () => reply([item()], ['Safari：没有权限'])
  const view = await open('bookmarks-all', { platform: 'mac' })

  assert.match(view.text(), /部分来源未读取/)
  const barActions = view.tree().props.filterBar.actions
  assert.equal(barActions.length, 2)
  assert.deepEqual(barActions.map(a => a.id), ['config', 'refresh'])

  // 卡片模式下有告警的 Safari 即使无书签也保留告警卡片
  const sections = findSections(view.tree())
  assert.ok(sections.some(s => s.props.id === 'card-safari' && s.props.keepWhenEmpty === true))

  // 从条目 ActionPanel 打开读取详情
  await view.run(view.item('one'), '读取详情')
  assert.match(JSON.stringify(host.pushed), /Safari：没有权限/)

  // 刷新失败保留旧结果并明确标记未更新
  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error('IPC timeout')
  }
  await view.tree().props.filterBar.actions.find(a => a.id === 'refresh').onAction()
  await tick()
  assert.equal(view.item('one').props.title, '测试文档')
  assert.match(view.text(), /刷新失败，保留上次结果/)
  assert.equal(host.lastToast().title, '书签未更新')

  host.ipc.browser_bookmarks_scan = async () => ({
    success: true,
    bookmarks: [],
    warnings: ['全部来源没有权限'],
    sourcesRead: 0
  })
  await view.tree().props.filterBar.actions.find(a => a.id === 'refresh').onAction()
  await tick()
  assert.equal(view.item('one').props.title, '测试文档')
  assert.match(view.text(), /刷新失败，保留上次结果/)
  assert.match(host.lastToast().message, /全部来源没有权限/)
})

test('首次失败与合法空结果不混淆，不拼装示例数据，校验 availableSources 与 nodeKey', async () => {
  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error('读取失败')
  }
  const failed = await open()
  assert.match(failed.text(), /书签读取失败/)
  assert.equal(failed.items().length, 1)
  assert.doesNotMatch(failed.text(), /保留上次结果/)
  assert.match(failed.tree().props.filterBar.summaryText, /^读取失败/)

  host.ipc.browser_bookmarks_scan = async () => ({ success: true, bookmarks: [], warnings: [], sourcesRead: 0 })
  const empty = await open()
  assert.match(empty.text(), /未发现本机网页书签/)

  for (const value of [
    reply([item(), item()]),
    reply([{ ...item(), url: 'javascript:alert(1)' }]),
    reply([{ ...item(), dateAdded: 0 }]),
    reply([{ ...item(), nodeKey: '' }]),
    { ...reply(), availableSources: [{ browser: 'invalid', browserLabel: 'X', profile: 'Default' }] },
    { ...reply(), warnings: 'bad' },
    { success: true }
  ]) {
    assert.throws(() => validateScan(value))
  }
})

test('重复刷新互斥，离开页面发送取消，迟到结果不触发错误提示', async () => {
  let finish
  let count = 0
  host.ipc.browser_bookmarks_scan = async () => {
    count++
    return new Promise(resolve => {
      finish = resolve
    })
  }
  const view = await open()
  await view.tree().props.filterBar.actions.find(a => a.id === 'refresh').onAction()
  assert.equal(count, 1)
  view.unmount()
  views.splice(views.indexOf(view), 1)
  await tick()
  assert.equal(host.ipcCalls.filter(([method]) => method === 'browser_bookmarks_cancel').length, 1)
  finish(reply())
  await tick()
  assert.equal(host.toasts.length, 0)
})

test('筛选项按平台列出：macOS 不出现 360 安全浏览器，Windows 不出现 Safari，识别不出时全部列出', async () => {
  const { browserOptions, detectPlatform, domesticLabel } = await import('../dist/index.js')
  assert.equal(detectPlatform({ platform: 'MacIntel' }), 'mac')
  assert.equal(detectPlatform({ platform: 'Win32' }), 'windows')
  assert.equal(detectPlatform({}), 'unknown')
  const ids = platform => browserOptions(platform).map(([value]) => value)
  assert.ok(!ids('mac').includes('360se') && ids('mac').includes('safari'))
  assert.ok(!ids('windows').includes('safari') && ids('windows').includes('360se'))
  assert.equal(ids('unknown').length, 8)
  assert.equal(domesticLabel('mac'), '国内浏览器（QQ / 360极速）')
  for (const [platform, absent, present] of [
    ['mac', '360安全', '国内浏览器（QQ / 360极速）'],
    ['windows', 'Safari', '国内浏览器（360 / QQ）']
  ]) {
    const view = await mount(() => BrowserBookmarks({ initialFilter: 'domestic', platform }))
    views.push(view)
    const dropdown = JSON.stringify(view.tree().props.searchBarAccessory)
    assert.ok(!dropdown.includes(absent) && dropdown.includes(present), platform)
  }
})

test('空状态说明真实原因：所选浏览器没有书签、读取失败、平台不支持与搜索无结果各不相同', async () => {
  const { emptyState } = await import('../dist/index.js')
  const base = { items: [item()], warnings: [], sources: 1, error: '', query: '', filter: 'edge', platform: 'mac' }
  assert.equal(emptyState(base).title, '未发现 Edge 书签')
  assert.equal(emptyState({ ...base, warnings: ['Edge / Default：没有读取权限'] }).title, '未能读取 Edge 书签')
  assert.equal(emptyState({ ...base, warnings: ['Chrome / Default：没有读取权限'] }).title, '未发现 Edge 书签')
  assert.equal(emptyState({ ...base, filter: '360se' }).title, '360安全 只在 Windows 上读取')
  assert.equal(emptyState({ ...base, filter: 'safari', platform: 'windows' }).title, 'Safari 只在 macOS 上读取')
  assert.equal(emptyState({ ...base, filter: 'domestic' }).title, '未发现 QQ 浏览器与 360 极速浏览器 书签')
  assert.equal(
    emptyState({ ...base, filter: 'domestic', warnings: ['QQ浏览器 / Default：文件损坏'] }).title,
    '未能读取 QQ 浏览器与 360 极速浏览器 书签'
  )
  assert.equal(emptyState({ ...base, query: 'abc' }).title, '没有匹配的书签')
  assert.equal(emptyState({ ...base, items: [], error: 'IPC timeout' }).subtitle, 'IPC timeout')
  assert.equal(
    emptyState({ ...base, items: [], sources: 0, filter: 'all', warnings: ['Safari / 默认：没有读取权限'] }).title,
    '需要“完全磁盘访问权限”才能读取浏览器书签'
  )
  assert.equal(
    emptyState({
      ...base,
      items: [],
      sources: 0,
      filter: 'all',
      platform: 'windows',
      warnings: ['Chrome / Default: Permission denied; check file access permissions']
    }).title,
    '未能读取浏览器书签'
  )
  assert.equal(
    emptyState({ ...base, items: [], sources: 0, filter: 'all', warnings: ['Firefox / a：文件损坏'] }).title,
    '未能读取浏览器书签'
  )
  assert.equal(
    emptyState({
      ...base,
      items: [],
      sources: 0,
      filter: 'chrome',
      warnings: ['Chrome / Default: Permission denied; check file access permissions']
    }).subtitle,
    '需要给 ZTools 开启“完全磁盘访问权限”，开启后刷新'
  )
  const view = await open('bookmarks-edge')
  assert.equal(view.items()[0].props.id, 'empty')
  assert.equal(view.items()[0].props.title, '未发现 Edge 书签')
})

test('带用户名或密码的书签不提供“打开网页”（客户端会拒绝打开），只提供复制', async () => {
  const secret = { ...item('secret'), url: 'https://user:pw@example.com/x' }
  host.ipc.browser_bookmarks_scan = async () => reply([secret, item()])
  const view = await open()
  const actions = view.actions(view.item('secret'))
  assert.ok(actions.every(action => action.type !== 'Action.OpenInBrowser'))
  assert.match(actions[0].props.title, /含登录信息/)
  await view.run(view.item('secret'), actions[0].props.title)
  assert.equal(host.clipboard.text, secret.url)
  assert.equal(view.actions(view.item('one'))[0].type, 'Action.OpenInBrowser')
})

test('全部来源都读不了（只有 Safari 没权限）时，按浏览器筛选给出该浏览器自己的结论，Safari 原因放进读取详情', async () => {
  const { UnreadableSourcesError, getFullDiskAccessGuide } = await import('../dist/index.js')
  const safariOnly = { success: true, bookmarks: [], warnings: ['Safari / 默认：没有读取权限'], sourcesRead: 0 }
  assert.throws(
    () => validateScan(safariOnly),
    error => error instanceof UnreadableSourcesError && error.warnings[0].startsWith('Safari')
  )
  host.ipc.browser_bookmarks_scan = async () => structuredClone(safariOnly)
  for (const [code, title] of [
    ['bookmarks-chrome', '未发现 Chrome 书签'],
    ['bookmarks-edge', '未发现 Edge 书签'],
    ['bookmarks-firefox', '未发现 Firefox 书签']
  ]) {
    const view = await open(code, { platform: 'mac' })
    const empty = view.items()[0]
    assert.equal(empty.props.title, title)
    assert.doesNotMatch(JSON.stringify(empty.props), /Safari|书签读取失败/)
    assert.doesNotMatch(view.tree().props.filterBar.summaryText, /个配置|读取失败/)
    assert.equal(host.toasts?.length ?? 0, 0)
    assert.deepEqual(view.tree().props.filterBar.actions, [])
    const titles = view.actions(empty).map(a => a.props.title)
    assert.equal(titles[0], '刷新书签')
    assert.equal(titles[1], '读取详情')
    await view.run(empty, '读取详情')
    assert.match(JSON.stringify(host.pushed), /Safari \/ 默认：没有读取权限/)
    assert.match(JSON.stringify(host.pushed), /完全磁盘访问权限/)
  }
  const all = await open('bookmarks-all', { platform: 'mac' })
  const empty = all.items()[0]
  assert.equal(empty.props.title, '需要“完全磁盘访问权限”才能读取浏览器书签')
  assert.equal(empty.props.subtitle, getFullDiskAccessGuide())
  assert.match(all.tree().props.filterBar.summaryText, /^没有可读取的浏览器/)
  const titles = all.actions(empty).map(a => a.props.title)
  assert.deepEqual(titles, ['复制完全磁盘访问设置路径', '刷新书签', '读取详情'])
  assert.equal(all.actions(empty)[0].props.content, getFullDiskAccessGuide())

  host.ipc.browser_bookmarks_scan = async () => reply([item('s1', 'safari')])
  await all.run(empty, '刷新书签')
  await tick()
  assert.equal(all.item('s1').props.title, '测试文档')
  assert.ok(all.tree().props.filterBar.actions.some(a => a.id === 'refresh'))
  assert.match(all.tree().props.filterBar.summaryText, /^来自 1 个浏览器/)
})

test('客户端调用整体失败时，所选浏览器下也如实显示读取失败原因，不说成“未发现”', async () => {
  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error('IPC timeout')
  }
  const view = await open('bookmarks-chrome')
  assert.equal(view.items()[0].props.title, '未能读取 Chrome 书签')
  assert.equal(view.items()[0].props.subtitle, '读取浏览器书签失败')
  assert.ok(view.actions(view.items()[0]).some(a => a.props.title === '刷新书签'))
  assert.ok(!view.actions(view.items()[0]).some(a => a.props.title === '复制完全磁盘访问设置路径'))
})

test('国内浏览器命令说明如实写出平台差异，摘要不出现“配置”内部说法，manifest 版本已升级', async () => {
  const fs = await import('node:fs')
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.equal(manifest.version, '1.1.0')
  assert.equal(manifest.minAppVersion, '1.3.3.2')
  // 写回接口 macOS 宿主尚未提供：暂只发布 Windows 端
  assert.deepEqual(manifest.targets.map(target => target.platform), ['windows'])
  assert.ok(manifest.targets.every(target => target.minAppVersion === '1.3.3.2'))
  assert.match(manifest.features.find(f => f.code === 'bookmarks-domestic').explain, /Windows 上另含 360 安全浏览器/)
  const view = await open('bookmarks-all', { platform: 'windows' })
  assert.equal(view.tree().props.filterBar.summaryText, '来自 1 个浏览器 · 共 1 条 · 卡片视图')
})

test('客户端整体报错“未能读取任何浏览器书签：Safari …”时，筛选 Chrome 显示未发现，Safari 原因只在读取详情', async () => {
  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error('未能读取任何浏览器书签：Safari / 默认：没有读取权限')
  }
  const view = await open('bookmarks-chrome', { platform: 'mac' })
  const empty = view.items()[0]
  assert.equal(empty.props.title, '未发现 Chrome 书签')
  assert.match(empty.props.subtitle, /本机未安装该浏览器或没有书签文件/)
  assert.doesNotMatch(`${empty.props.title} ${empty.props.subtitle}`, /Safari|默认|未能读取任何/)
  assert.deepEqual(view.tree().props.filterBar.actions, [])
  await view.run(empty, '读取详情')
  assert.match(JSON.stringify(host.pushed), /Safari \/ 默认：没有读取权限/)

  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error('未能读取任何浏览器书签：Chrome / Default：文件损坏；Safari / 默认：没有读取权限')
  }
  const chrome = await open('bookmarks-chrome', { platform: 'mac' })
  assert.equal(chrome.items()[0].props.title, '未能读取 Chrome 书签')
})

test('整体错误里原因已满 5 条（可能被截断）时，不断言所选浏览器“未发现”', async () => {
  const { parseUnreadableSourcesError, emptyState } = await import('../dist/index.js')
  const five = [
    'Safari / 默认：没有读取权限',
    'Edge / Default：损坏',
    'Brave / Default：损坏',
    'Firefox / a：损坏',
    'QQ浏览器 / Default：损坏'
  ]
  const parsed = parseUnreadableSourcesError(`未能读取任何浏览器书签：${five.join('；')}`)
  assert.equal(parsed.partial, true)
  assert.deepEqual(parsed.warnings, five)
  assert.equal(parseUnreadableSourcesError('IPC timeout'), null)
  assert.equal(parseUnreadableSourcesError('未能读取任何浏览器书签：'), null)
  assert.equal(parseUnreadableSourcesError('未能读取任何浏览器书签：Safari / 默认：没有读取权限').partial, false)
  const state = emptyState({
    items: [],
    warnings: five,
    sources: 0,
    error: '',
    query: '',
    filter: 'chrome',
    platform: 'mac',
    warningsPartial: true
  })
  assert.equal(state.title, '未能确认 Chrome 书签')
  host.ipc.browser_bookmarks_scan = async () => {
    throw new Error(`未能读取任何浏览器书签：${five.join('；')}`)
  }
  const view = await open('bookmarks-chrome', { platform: 'mac' })
  assert.equal(view.items()[0].props.title, '未能确认 Chrome 书签')
})

test('卡片视图渲染、紧凑行项排版与 Ctrl+L 列表视图切换持久化', async () => {
  const c1 = item('c1', 'chrome', { profile: 'Default', title: '普通 Chrome', url: 'https://a.example.com/1', hostname: 'a.example.com' })
  const c2 = item('c2', 'chrome', { profile: 'Work', title: '置顶 Chrome', url: 'https://b.example.com/2', hostname: 'b.example.com' })
  const e1 = item('e1', 'edge', { profile: 'Default', title: 'Edge 文档', url: 'https://c.example.com/3', hostname: 'c.example.com' })
  host.ipc.browser_bookmarks_scan = async () =>
    reply([c1, c2, e1], [], {
      availableSources: [
        { browser: 'chrome', browserLabel: 'Chrome', profile: 'Default' },
        { browser: 'chrome', browserLabel: 'Chrome', profile: 'Work' },
        { browser: 'edge', browserLabel: 'Edge', profile: 'Default' }
      ]
    })

  const view = await open('bookmarks-all', { platform: 'windows' })
  assert.equal(view.tree().props.sectionLayout, 'cards')
  assert.equal(view.tree().props.sectionCardVisibleItems, 10)

  const sections = findSections(view.tree())
  assert.deepEqual(sections.map(s => s.props.id), ['card-chrome', 'card-edge'])
  // 卡片模式下紧凑排版：无 icon 与 subtitle；多 Profile 浏览器显示 Profile tag，单 Profile 显示域名
  assert.equal(view.item('c2').props.icon, undefined)
  assert.equal(view.item('c2').props.subtitle, undefined)
  assert.ok(view.item('c2').props.accessories.some(a => a.tag === 'Work'))
  assert.ok(view.item('e1').props.accessories.some(a => a.text === 'c.example.com'))

  // 卡片内将 c2 置顶后，c2 排到 Chrome 卡片首位并带置顶 tag
  await view.run(view.item('c2'), '置顶到常用')
  const chromeCardItems = findSections(view.tree())[0].children
  assert.equal(chromeCardItems[0].props.id, 'c2')
  assert.ok(chromeCardItems[0].props.accessories.some(a => a.tag === '置顶'))

  // 触发 Ctrl+L 切换为列表视图并持久化
  const switchAction = view.actions(view.item('c2')).find(a => a.props.title === '切换为列表视图')
  assert.deepEqual(switchAction.props.shortcut, { modifiers: ['ctrl'], key: 'l' })
  await view.run(view.item('c2'), '切换为列表视图')
  assert.equal(view.tree().props.sectionLayout, 'list')
  assert.equal(host.lastToast().title, '已切换为列表视图')
  assert.equal(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).viewMode, 'list')
  // 列表模式恢复完整双行排版（icon + subtitle）
  assert.ok(view.item('c2').props.icon)
  assert.match(view.item('c2').props.subtitle, /资料 \/ 研发/)

  // 卸载重开后保持列表视图，再切换回卡片视图
  view.unmount()
  views.splice(views.indexOf(view), 1)
  const reopened = await open('bookmarks-all', { platform: 'windows' })
  assert.equal(reopened.tree().props.sectionLayout, 'list')
  await reopened.run(reopened.item('c2'), '切换为卡片视图')
  assert.equal(reopened.tree().props.sectionLayout, 'cards')
  assert.equal(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).viewMode, 'cards')
})

test('自定义配置显示浏览器：归一化、持久化、仅选已检测、至少保留1款防呆及单浏览器关闭回退', async () => {
  // 纯函数归一化校验
  assert.deepEqual(normalizeEnabledBrowsers(['safari', 'chrome', 'chrome', 'unknown'], 'windows'), ['chrome'])
  assert.deepEqual(normalizeEnabledBrowsers(['360se', 'safari'], 'mac'), ['safari'])
  assert.equal(normalizeEnabledBrowsers([], 'windows').includes('safari'), false)
  assert.equal(normalizeEnabledBrowsers([], 'windows').length, 7)
  assert.equal(parseStoredSettings(null, 'windows').viewMode, 'cards')

  const c1 = item('c1', 'chrome', { title: 'Chrome 项' })
  const e1 = item('e1', 'edge', { title: 'Edge 项' })
  host.ipc.browser_bookmarks_scan = async () => reply([c1, e1])

  const view = await open('bookmarks-all', { platform: 'windows' })
  // 先切换到单浏览器 Edge
  await view.dropdown('edge')
  assert.deepEqual(view.items().map(i => i.props.id), ['e1'])

  // 打开「配置浏览器」二级页
  view.tree().props.filterBar.actions.find(a => a.id === 'config').onAction()
  await tick()
  const cfg = await mountPushed(host)
  views.push(cfg)

  // Windows 不包含 Safari，共 7 款；显示检测数量与启用状态
  assert.equal(cfg.items().length, 7)
  assert.equal(cfg.item('cfg-chrome').props.subtitle, '1 条')
  assert.equal(cfg.item('cfg-brave').props.subtitle, '未检测到')
  assert.equal(cfg.item('cfg-chrome').props.accessories[0].tag, '已启用')

  // 点击「仅选已检测」，仅保留 chrome 与 edge
  cfg.tree().props.filterBar.actions.find(a => a.id === 'config-select-detected').onAction()
  await tick()
  assert.equal(cfg.item('cfg-chrome').props.checked, true)
  assert.equal(cfg.item('cfg-edge').props.checked, true)
  assert.equal(cfg.item('cfg-brave').props.checked, false)
  assert.equal(cfg.item('cfg-brave').props.accessories[0].tag, '已隐藏')
  assert.deepEqual(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).enabledBrowsers, ['chrome', 'edge'])

  // 取消当前主界面选中的 Edge：主界面自动回退 filter 为 'all'，且下拉框隐藏 Edge
  await cfg.run(cfg.item('cfg-edge'), '隐藏此浏览器')
  assert.deepEqual(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).enabledBrowsers, ['chrome'])
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'all')
  assert.deepEqual(view.items().map(i => i.props.id), ['c1'])
  assert.doesNotMatch(JSON.stringify(view.tree().props.searchBarAccessory), /"value":"edge"/)

  // 试图关闭最后 1 款（Chrome）：防呆 Toast 拦截，Chrome 保持启用
  await cfg.run(cfg.item('cfg-chrome'), '隐藏此浏览器')
  assert.equal(host.lastToast().title, '至少保留 1 款浏览器')
  assert.equal(cfg.item('cfg-chrome').props.checked, true)

  // 卸载重开后配置持久化生效（仅展示 Chrome，不展示 Edge）
  cfg.unmount()
  views.splice(views.indexOf(cfg), 1)
  view.unmount()
  views.splice(views.indexOf(view), 1)

  const reopened = await open('bookmarks-all', { platform: 'windows' })
  assert.deepEqual(reopened.items().map(i => i.props.id), ['c1'])
})

test('无已检测浏览器时配置页「仅选已检测」按钮禁用且动作提示', async () => {
  host.ipc.browser_bookmarks_scan = async () => ({ success: true, bookmarks: [], warnings: [], sourcesRead: 0 })
  const view = await open('bookmarks-all', { platform: 'windows' })
  await view.run(view.item('empty'), '配置浏览器')
  const cfg = await mountPushed(host)
  views.push(cfg)

  const detectedBtn = cfg.tree().props.filterBar.actions.find(a => a.id === 'config-select-detected')
  assert.equal(detectedBtn.disabled, true)
  await cfg.run(cfg.item('cfg-chrome'), '仅选已检测到的浏览器')
  assert.equal(host.lastToast().title, '当前未检测到任何含书签的浏览器')
})

test('编辑与新增书签：校验表单、真实调用 browser_bookmarks_mutate、错误处理与 BROWSER_RUNNING 提示', async () => {
  const initialItem = item('b1', 'chrome', {
    profile: 'Work',
    title: '旧标题',
    url: 'https://old.example.com/page',
    hostname: 'old.example.com',
    nodeKey: 'guid-123'
  })
  const sources = [
    { browser: 'chrome', browserLabel: 'Chrome', profile: 'Work' },
    { browser: 'edge', browserLabel: 'Edge', profile: 'Default' }
  ]
  let currentBookmarks = [initialItem]
  host.ipc.browser_bookmarks_scan = async () => reply(currentBookmarks, [], { availableSources: sources })

  const view = await open('bookmarks-all', { platform: 'windows' })

  // 1) 编辑书签（Ctrl+M）
  const editAction = view.actions(view.item('b1')).find(a => a.props.title === '编辑书签')
  assert.deepEqual(editAction.props.shortcut, { modifiers: ['ctrl'], key: 'm' })
  await view.run(view.item('b1'), '编辑书签')

  const editForm = await mountPushed(host)
  views.push(editForm)
  assert.match(editForm.text(), /Chrome \/ Work \/ 资料 \/ 研发/)

  // 非法 URL 校验拦截，不发起 IPC
  await editForm.fill('url', 'ftp://invalid.example.com')
  await editForm.run(null, '保存修改')
  assert.equal(host.ipcCalls.filter(([m]) => m === 'browser_bookmarks_mutate').length, 0)
  assert.match(editForm.field('url').props.error, /http:\/\/ 或 https:\/\//)

  // 模拟 BROWSER_RUNNING 英文底层报错：中文界面提示明确中文原因，且保留表单内容不 pop
  await editForm.fill('title', '新标题')
  await editForm.fill('url', 'https://new.example.com/docs')
  host.ipc.browser_bookmarks_mutate = async () => {
    throw Object.assign(new Error('Chrome is running'), { code: 'BROWSER_RUNNING' })
  }
  const pushedBeforeFail = host.pushed.length
  await editForm.run(null, '保存修改')
  assert.equal(host.lastToast().title, '修改书签失败')
  assert.match(host.lastToast().message, /请先完全关闭浏览器后重试/)
  assert.equal(host.pushed.length, pushedBeforeFail)
  assert.equal(editForm.field('title').props.value, '新标题')

  // 修复后再次提交成功：验证 payload 完整、刷新列表并 pop
  host.ipc.browser_bookmarks_mutate = async params => {
    currentBookmarks = [
      {
        ...initialItem,
        title: params.title,
        url: params.url,
        hostname: new URL(params.url).hostname
      }
    ]
    return { success: true, action: 'update', affectedBrowser: 'chrome', affectedProfile: 'Work' }
  }
  await editForm.run(null, '保存修改')
  const mutateCalls = host.ipcCalls.filter(([m]) => m === 'browser_bookmarks_mutate')
  const lastUpdate = mutateCalls[mutateCalls.length - 1][1]
  assert.deepEqual(lastUpdate, {
    action: 'update',
    id: 'b1',
    nodeKey: 'guid-123',
    expectedUrl: 'https://old.example.com/page',
    expectedTitle: '旧标题',
    browser: 'chrome',
    profile: 'Work',
    title: '新标题',
    url: 'https://new.example.com/docs'
  })
  assert.equal(host.lastToast().title, '已更新书签')
  assert.equal(host.pushed.length, pushedBeforeFail - 1)
  assert.equal(view.item('b1').props.title, '新标题')

  // 2) 从卡片 headerActions「新增书签」进入并预选 Chrome
  const addHeaderAction = findSections(view.tree())[0].props.headerActions.find(a => a.id === 'add-chrome')
  assert.ok(addHeaderAction)
  addHeaderAction.onAction()
  await tick()
  const createForm = await mountPushed(host)
  views.push(createForm)
  assert.equal(createForm.field('target').props.value, 'chrome::Work')

  // 切到 Edge 并填写新书签
  await createForm.fill('target', 'edge::Default')
  await createForm.fill('title', 'ZTools 官网')
  await createForm.fill('url', 'https://ztools.example.com')
  host.ipc.browser_bookmarks_mutate = async params => {
    currentBookmarks = [
      ...currentBookmarks,
      item('b2', params.browser, {
        profile: params.profile,
        title: params.title,
        url: params.url,
        hostname: 'ztools.example.com'
      })
    ]
    return { success: true, action: 'create', affectedBrowser: params.browser, affectedProfile: params.profile }
  }
  await createForm.run(null, '确认新增')
  const lastCreate = host.ipcCalls.filter(([m]) => m === 'browser_bookmarks_mutate').at(-1)[1]
  assert.deepEqual(lastCreate, {
    action: 'create',
    browser: 'edge',
    profile: 'Default',
    title: 'ZTools 官网',
    url: 'https://ztools.example.com'
  })
  assert.equal(host.lastToast().title, '已新增书签')
  assert.equal(view.item('b2').props.title, 'ZTools 官网')
})

test('删除书签：必须二次确认，取消不发 IPC，确认后真实删除并刷新，支持精准错误提示', async () => {
  const b1 = item('del-1', 'chrome', {
    profile: 'Default',
    title: '待删书签',
    url: 'https://del.example.com',
    hostname: 'del.example.com',
    nodeKey: 'nk-del-1'
  })
  let currentBookmarks = [b1]
  host.ipc.browser_bookmarks_scan = async () => reply(currentBookmarks)

  const view = await open('bookmarks-all', { platform: 'windows' })
  const delAction = view.actions(view.item('del-1')).find(a => a.props.title === '删除书签')
  assert.equal(delAction.props.style, 'destructive')

  // 取消确认时不调用 IPC
  host.setConfirm(false)
  await view.run(view.item('del-1'), '删除书签')
  assert.equal(host.confirms.length, 1)
  assert.equal(host.confirms[0].primaryAction.style, 'destructive')
  assert.equal(host.ipcCalls.filter(([m]) => m === 'browser_bookmarks_mutate').length, 0)

  // 确认后遇宿主中文精准报错（如“请先关闭 Chrome 后重试”）原样提示
  host.setConfirm(true)
  host.ipc.browser_bookmarks_mutate = async () => {
    throw Object.assign(new Error('请先关闭 Chrome 后重试'), { code: 'BROWSER_RUNNING' })
  }
  await view.run(view.item('del-1'), '删除书签')
  assert.equal(host.lastToast().title, '删除书签失败')
  assert.equal(host.lastToast().message, '请先关闭 Chrome 后重试')

  // 关闭浏览器后再次确认删除成功并刷新列表
  host.ipc.browser_bookmarks_mutate = async () => {
    currentBookmarks = []
    return { success: true, action: 'delete', affectedBrowser: 'chrome', affectedProfile: 'Default' }
  }
  await view.run(view.item('del-1'), '删除书签')
  const delCall = host.ipcCalls.filter(([m]) => m === 'browser_bookmarks_mutate').at(-1)[1]
  assert.deepEqual(delCall, {
    action: 'delete',
    id: 'del-1',
    nodeKey: 'nk-del-1',
    expectedUrl: 'https://del.example.com',
    expectedTitle: '待删书签',
    browser: 'chrome',
    profile: 'Default'
  })
  assert.equal(host.lastToast().title, '已删除书签')
  assert.equal(view.items()[0].props.id, 'empty')
})

test('常用置顶、频次记忆（LocalStorage）持久化排序、来源浏览器直开提示与域名快捷筛选', async () => {
  const b1 = { ...item('b1', 'chrome'), title: '普通书签', url: 'https://alpha.example.com/1', hostname: 'alpha.example.com' }
  const b2 = { ...item('b2', 'edge'), browserLabel: 'Edge', profile: 'Work', title: '高频文档', url: 'https://beta.example.com/2', hostname: 'beta.example.com' }
  const b3 = { ...item('b3', 'firefox'), browserLabel: 'Firefox', profile: 'default-release', title: '置顶控制台', url: 'https://gamma.example.com/3', hostname: 'gamma.example.com' }
  host.ipc.browser_bookmarks_scan = async () => reply([b1, b2, b3])
  // 预设列表视图以验证跨浏览器常用置顶分区排序
  host.storage.set(BROWSER_SETTINGS_STORAGE_KEY, JSON.stringify({ enabledBrowsers: ['chrome', 'edge', 'firefox'], viewMode: 'list' }))

  const view = await open('bookmarks-all', { platform: 'windows' })
  assert.deepEqual(view.items().map(i => i.props.id), ['b1', 'b2', 'b3'])

  await view.run(view.item('b3'), '置顶到常用')
  assert.equal(host.lastToast().title, '已置顶到常用书签')
  assert.equal(view.items()[0].props.id, 'b3')
  assert.match(view.text(), /常用置顶/)
  assert.match(view.text(), /全部书签/)

  await view.run(view.item('b2'), '复制链接')
  assert.equal(host.clipboard.text, b2.url)
  assert.deepEqual(view.items().map(i => i.props.id), ['b3', 'b2', 'b1'])

  view.unmount()
  views.splice(views.indexOf(view), 1)
  const reopened = await open('bookmarks-all', { platform: 'windows' })
  assert.deepEqual(reopened.items().map(i => i.props.id), ['b3', 'b2', 'b1'])
  assert.match(JSON.stringify(reopened.item('b2').props.accessories), /已用 1 次/)

  await reopened.run(reopened.item('b2'), '在来源浏览器中打开（Edge）')
  assert.equal(host.clipboard.text, b2.url)
  assert.match(host.lastToast().title, /Edge（Work）/)

  await reopened.run(reopened.item('b2'), '仅看此域名（beta.example.com）')
  assert.deepEqual(reopened.items().map(i => i.props.id), ['b2'])

  await reopened.search('')
  await reopened.run(reopened.item('b3'), '取消常用置顶')
  assert.equal(host.lastToast().title, '已取消常用置顶')

  host.faults.storageWrite = new Error('disk full')
  await reopened.run(reopened.item('b1'), '置顶到常用')
  assert.equal(host.lastToast().title, '保存常用记录失败')
})

test('客户端按原因返回的结构化错误（权限被拒）：Chrome 与 Safari 逐个来源列出、给出完全磁盘访问引导', async () => {
  const warnings = [
    'Chrome / Default: Permission denied; check file access permissions for ZTools in system privacy settings',
    'Safari / Default: Permission denied; grant Full Disk Access to ZTools in System Settings > Privacy & Security, then reopen ZTools'
  ]
  const bridge = globalThis.__ztoolsElectron
  const realMethods = bridge.transport.methods
  const failure = {
    success: false,
    error: {
      code: 'PERMISSION_DENIED',
      message: 'Cannot read bookmarks from Chrome, Safari',
      details: { hostCode: 'FULL_DISK_ACCESS_REQUIRED', warnings: warnings.join('\n') }
    }
  }
  bridge.transport.methods = new Proxy(
    {},
    {
      get: (_target, method) =>
        method === 'browser_bookmarks_scan' ? async () => structuredClone(failure) : realMethods[method]
    }
  )
  try {
    const view = await open('bookmarks-all', { platform: 'mac' })
    const empty = view.items()[0]
    assert.equal(empty.props.title, '需要“完全磁盘访问权限”才能读取浏览器书签')
    assert.doesNotMatch(JSON.stringify(view.tree()), /原生宿主执行失败|宿主内部错误/)
    assert.equal(host.toasts?.length ?? 0, 0)
    assert.equal(view.actions(empty)[0].props.title, '复制完全磁盘访问设置路径')
    await view.run(empty, '读取详情')
    const detail = JSON.stringify(host.pushed)
    assert.match(detail, /Chrome \/ Default：没有读取权限/)
    assert.match(detail, /Safari \/ Default：没有读取权限/)
    assert.doesNotMatch(detail, /Permission denied/, '中文界面不露出英文原文')

    const chrome = await open('bookmarks-chrome', { platform: 'mac' })
    assert.equal(chrome.items()[0].props.title, '未能读取 Chrome 书签')
    assert.equal(chrome.items()[0].props.subtitle, '需要给 ZTools 开启“完全磁盘访问权限”，开启后刷新')
  } finally {
    bridge.transport.methods = realMethods
  }
})

test('结构化错误解析与书签写入错误码双语映射', async () => {
  const { unreadableFromHostError, localizeHostWarning, hasPermissionWarning, resolveBookmarkMutateError } =
    await import('../dist/index.js')
  assert.equal(unreadableFromHostError(undefined), null)
  assert.equal(unreadableFromHostError({ code: 'NATIVE_HOST_ERROR', details: { hostCode: 'OTHER', warnings: 'Chrome: x' } }), null)
  assert.equal(unreadableFromHostError({ code: 'PERMISSION_DENIED', details: { hostCode: 'FULL_DISK_ACCESS_REQUIRED' } }), null)
  assert.equal(unreadableFromHostError({ code: 'FILE_ERROR', details: { hostCode: 'BOOKMARK_SOURCES_UNREADABLE', warnings: '\n  \n' } }), null)
  const five = unreadableFromHostError({
    code: 'FILE_ERROR',
    details: {
      hostCode: 'BOOKMARK_SOURCES_UNREADABLE',
      warnings: ['Edge / A: x', 'Edge / B: x', 'Edge / C: x', 'Edge / D: x', 'Edge / E: x'].join('\n')
    }
  })
  assert.equal(five.partial, true)
  assert.equal(five.warnings.length, 5)
  assert.equal(localizeHostWarning('Firefox / a: Invalid Firefox moz_places table schema'), 'Firefox / a: Invalid Firefox moz_places table schema')
  assert.equal(localizeHostWarning('Chrome: Permission denied; check'), 'Chrome：没有读取权限')
  assert.equal(hasPermissionWarning(['Firefox / a: broken']), false)
  assert.equal(hasPermissionWarning(['Chrome / Default: Permission denied; x']), true)

  // 中英文书签写入错误码映射验证
  host.setLocale('zh-CN')
  assert.match(resolveBookmarkMutateError({ code: 'BROWSER_RUNNING', message: 'Chrome is running' }), /请先完全关闭浏览器后重试/)
  assert.match(resolveBookmarkMutateError({ code: 'BROWSER_DB_LOCKED' }), /数据库正被占用/)
  assert.match(resolveBookmarkMutateError({ code: 'BOOKMARK_CONFLICT' }), /已被其他操作修改/)
  assert.match(resolveBookmarkMutateError({ code: 'BOOKMARK_NOT_FOUND' }), /未找到目标书签/)
  assert.match(resolveBookmarkMutateError({ code: 'BOOKMARK_SOURCE_NOT_FOUND' }), /未找到对应的浏览器书签文件/)

  host.setLocale('en-US')
  assert.match(resolveBookmarkMutateError({ code: 'BROWSER_RUNNING', message: '请先关闭 Chrome' }), /Target browser is currently running/)
  assert.match(resolveBookmarkMutateError({ code: 'BOOKMARK_CONFLICT' }), /modified elsewhere/)
})
