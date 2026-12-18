import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import BrowserHistoryCommand, {
  BROWSER_SETTINGS_STORAGE_KEY,
  PRIVACY_CONSENT_STORAGE_KEY,
  commands,
  formatHistoryMarkdown,
  isSafeHttpUrl,
  normalizeEnabledBrowsers,
  resolveHistoryErrorMessage,
  validateHistoryResponse
} from '../dist/index.js'

const host = createHost()
const views = []

const sampleItem = (overrides = {}) => ({
  id: 'chrome:abcdef0123456789:1',
  title: 'ZTools 文档中心',
  url: 'https://docs.ztools.dev/guide',
  hostname: 'docs.ztools.dev',
  browser: 'chrome',
  browserLabel: 'Chrome',
  profile: 'Default',
  visitedAt: Date.UTC(2026, 4, 20, 9, 30, 0),
  visitCount: 6,
  ...overrides
})

const sampleReply = (items = [sampleItem()], extra = {}) => ({
  success: true,
  items,
  totalMatched: items.length,
  sourcesRead: 1,
  browsersDetected: ['chrome'],
  warnings: [],
  permissionWarnings: [],
  ...extra
})

function findSections(tree) {
  const out = []
  const walk = (node) => {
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
  host.ipc.browser_history_query = async () => sampleReply()
  host.ipc.browser_history_cancel = async () => ({ success: true, cancelRequested: true })
  host.ipc.browser_history_mutate = async (params) => ({
    success: true,
    action: params.action,
    affectedCount: 1,
    affectedBrowser: params.browser || 'chrome',
    affectedProfile: params.profile || 'Default'
  })
})

test.afterEach(() => {
  views.splice(0).forEach((v) => v.unmount())
})

async function open(factory = commands['history-all']) {
  const view = await mount(factory)
  views.push(view)
  await tick(30)
  return view
}

test('首次使用必须显式展示更新后的隐私告知（含受控写回说明），确认后持久化并开始检索', async () => {
  const view = await open()
  // 未同意前展示 Detail 隐私告知，严禁提前发起 browser_history_query
  assert.equal(view.tree().type, 'Detail')
  assert.equal(host.ipcCalls.filter(([m]) => m === 'browser_history_query').length, 0)
  assert.match(view.tree().props.markdown, /只读临时快照/)
  assert.match(view.tree().props.markdown, /仅在您主动编辑或删除并确认时，才会修改对应浏览器的本地历史数据库文件/)
  assert.match(view.tree().props.markdown, /不会上传/)

  const acceptAction = view.actions(view.tree())[0]
  assert.match(acceptAction.props.title, /我已知晓/)
  await acceptAction.props.onAction()
  await tick(40)

  assert.equal(host.storage.get(PRIVACY_CONSENT_STORAGE_KEY), JSON.stringify('accepted'))
  assert.equal(view.tree().type, 'List')
  assert.equal(view.tree().props.isShowingDetail, false)
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.title, 'ZTools 文档中心')
})

test('卡片视图默认启用：透传 browsers / perBrowserLimit=30 / limit=300，一浏览器一卡片且无 searchBarAccessory', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const queries = []
  host.ipc.browser_history_query = async (params) => {
    queries.push(params)
    return sampleReply(
      [
        sampleItem({ id: 'chrome:1111111111111111:1', title: 'Chrome 首页', browser: 'chrome', browserLabel: 'Chrome', profile: 'Default' }),
        sampleItem({ id: 'chrome:1111111111111111:2', title: 'Chrome 工作区', browser: 'chrome', browserLabel: 'Chrome', profile: 'Work' }),
        sampleItem({ id: 'edge:2222222222222222:1', title: 'Edge 首页', browser: 'edge', browserLabel: 'Edge', profile: 'Default', url: 'https://edge.example.com', hostname: 'edge.example.com' })
      ],
      {
        browsersDetected: ['chrome', 'edge'],
        permissionWarnings: [
          {
            browser: 'firefox',
            browserLabel: 'Firefox',
            profile: 'default-release',
            code: 'DATABASE_BUSY',
            message: 'locked'
          }
        ]
      }
    )
  }

  const view = await open(() => BrowserHistoryCommand({ platform: 'windows' }))
  const tree = view.tree()

  // 红线校验：不传 searchBarAccessory；顶栏动作 <= 2 个
  assert.equal(tree.props.searchBarAccessory, undefined)
  assert.equal(tree.props.sectionLayout, 'cards')
  assert.equal(tree.props.sectionCardVisibleItems, 10)
  assert.ok(tree.props.filterBar.actions.length <= 2)

  // 查询参数校验：Windows 排除 safari，携带 perBrowserLimit=30、limit=300
  const firstQuery = queries[0]
  assert.equal(firstQuery.browser, 'all')
  assert.deepEqual(firstQuery.browsers, ['chrome', 'edge', 'brave', 'arc', 'firefox'])
  assert.equal(firstQuery.perBrowserLimit, 30)
  assert.equal(firstQuery.limit, 300)

  // 卡片分区：Chrome、Edge（有数据） + Firefox（有告警且未搜索保留卡片）
  const sections = findSections(tree)
  assert.deepEqual(
    sections.map((s) => s.props.id),
    ['card-chrome', 'card-edge', 'card-firefox']
  )
  assert.equal(sections[2].props.keepWhenEmpty, true)
  assert.match(sections[2].props.subtitle, /正被浏览器占用/)

  // 卡片 headerActions 最多 2 个
  for (const s of sections) {
    assert.ok(s.props.headerActions.length <= 2)
  }

  // 卡片紧凑排版：隐藏 icon 和 subtitle；多 Profile 时带 profile tag，单 Profile 不带
  const chromeItem = view.item('chrome:1111111111111111:1')
  assert.equal(chromeItem.props.icon, undefined)
  assert.equal(chromeItem.props.subtitle, undefined)
  assert.equal(chromeItem.props.accessories.length, 2)
  assert.equal(chromeItem.props.accessories[0].tag, 'Default')

  const edgeItem = view.item('edge:2222222222222222:1')
  assert.equal(edgeItem.props.icon, undefined)
  assert.equal(edgeItem.props.subtitle, undefined)
  assert.equal(edgeItem.props.accessories.length, 1)

  // 点击 Chrome 卡片的「查看全部」进入单浏览器全宽列表视图（limit=200，无 perBrowserLimit）
  const viewAllChrome = sections[0].props.headerActions.find((a) => a.id === 'view-chrome')
  viewAllChrome.onAction()
  await tick(40)
  assert.equal(view.tree().props.sectionLayout, 'list')
  const singleQuery = queries[queries.length - 1]
  assert.equal(singleQuery.browser, 'chrome')
  assert.equal(singleQuery.limit, 200)
  assert.equal(singleQuery.perBrowserLimit, undefined)
  assert.equal(singleQuery.browsers, undefined)
  assert.ok(view.item('chrome:1111111111111111:1').props.subtitle)
})

test('支持切换卡片视图与列表视图并持久化到 LocalStorage，列表模式下不传 perBrowserLimit', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const queries = []
  host.ipc.browser_history_query = async (params) => {
    queries.push(params)
    return sampleReply()
  }

  const view = await open(() => BrowserHistoryCommand({ platform: 'windows' }))
  assert.equal(view.tree().props.sectionLayout, 'cards')

  await view.run(view.tree(), '切换为列表视图')
  await tick(40)

  assert.equal(view.tree().props.sectionLayout, 'list')
  const saved = JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY))
  assert.equal(saved.viewMode, 'list')
  const listQuery = queries[queries.length - 1]
  assert.equal(listQuery.browser, 'all')
  assert.equal(listQuery.limit, 200)
  assert.equal(listQuery.perBrowserLimit, undefined)
  assert.deepEqual(listQuery.browsers, ['chrome', 'edge', 'brave', 'arc', 'firefox'])

  // 切回卡片视图
  await view.run(view.tree(), '切换为卡片视图')
  await tick(40)
  assert.equal(view.tree().props.sectionLayout, 'cards')
  assert.equal(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).viewMode, 'cards')
})

test('自定义配置显示浏览器：支持检测状态显示、防呆拦截最后一项、持久化与关闭当前单浏览器自动回退 all', async () => {
  assert.deepEqual(normalizeEnabledBrowsers(['safari', 'invalid'], 'windows'), ['chrome', 'edge', 'brave', 'arc', 'firefox'])
  assert.deepEqual(normalizeEnabledBrowsers(['edge', 'edge', 'chrome'], 'windows'), ['chrome', 'edge'])

  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const queries = []
  host.ipc.browser_history_query = async (params) => {
    queries.push(params)
    return sampleReply(
      [
        sampleItem({ id: 'chrome:1111111111111111:1', browser: 'chrome', browserLabel: 'Chrome' }),
        sampleItem({ id: 'edge:2222222222222222:1', browser: 'edge', browserLabel: 'Edge', url: 'https://edge.dev', hostname: 'edge.dev' })
      ],
      { browsersDetected: ['chrome', 'edge', 'firefox'] }
    )
  }

  const view = await open(() => BrowserHistoryCommand({ platform: 'windows', initialBrowser: 'edge' }))
  assert.equal(view.tree().props.filterBar.groups.find((g) => g.id === 'browser').value, 'edge')

  // 点击顶栏「配置浏览器」打开 BrowserConfigView
  const cfgBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'configure-browsers')
  assert.ok(cfgBtn)
  cfgBtn.onAction()
  await tick(10)

  const cfgView = await mountPushed(host)
  views.push(cfgView)
  // Windows 展示 5 款浏览器（无 safari）
  assert.equal(cfgView.items().length, 5)
  assert.match(cfgView.item('cfg-chrome').props.subtitle, /已检测 · 1 条/)
  assert.equal(cfgView.item('cfg-firefox').props.subtitle, '已检测')
  assert.equal(cfgView.item('cfg-brave').props.subtitle, '未检测到')

  // 点击「仅选已检测」-> 仅保留 chrome, edge, firefox
  const detectedBtn = cfgView.tree().props.filterBar.actions.find((a) => a.id === 'config-select-detected')
  detectedBtn.onAction()
  await tick(30)
  assert.deepEqual(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).enabledBrowsers, [
    'chrome',
    'edge',
    'firefox'
  ])

  // 取消勾选 edge 与 firefox，仅留 chrome
  cfgView.item('cfg-edge').props.onCheckChange(false)
  await tick(20)
  cfgView.item('cfg-firefox').props.onCheckChange(false)
  await tick(30)

  assert.deepEqual(JSON.parse(host.storage.get(BROWSER_SETTINGS_STORAGE_KEY)).enabledBrowsers, ['chrome'])
  // 因为之前选中的 edge 被关闭，主界面应自动回退为 all
  const browserGroup = view.tree().props.filterBar.groups.find((g) => g.id === 'browser')
  assert.equal(browserGroup.value, 'all')
  assert.deepEqual(
    browserGroup.options.map((o) => o.value),
    ['all', 'chrome']
  )

  // 尝试取消最后 1 个启用项（chrome）-> Toast 拦截且保持启用
  cfgView.item('cfg-chrome').props.onCheckChange(false)
  await tick(20)
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.match(host.lastToast().title, /至少保留一个浏览器/)
  assert.equal(cfgView.item('cfg-chrome').props.checked, true)
})

test('编辑历史记录表单：校验协议、真实调用 browser_history_mutate 更新并刷新，遇到 BROWSER_RUNNING 时保留表单不关闭', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const mutateCalls = []
  let failOnce = true
  let queryCount = 0

  host.ipc.browser_history_query = async () => {
    queryCount++
    return sampleReply([sampleItem()])
  }
  host.ipc.browser_history_mutate = async (params) => {
    mutateCalls.push(params)
    if (failOnce) {
      failOnce = false
      const err = new Error('Chrome is running')
      err.code = 'BROWSER_RUNNING'
      throw err
    }
    return {
      success: true,
      action: 'update',
      affectedCount: 1,
      affectedBrowser: 'chrome',
      affectedProfile: 'Default'
    }
  }

  const view = await open()
  const itemNode = view.item('chrome:abcdef0123456789:1')

  // 快捷键合规检查：全部使用 ctrl，无 cmd
  const actions = view.actions(itemNode)
  const copyUrlAction = actions.find((a) => a.props.title === '复制链接')
  assert.deepEqual(copyUrlAction.props.shortcut, { modifiers: ['ctrl'], key: 'enter' })
  const editAction = actions.find((a) => a.props.title === '编辑历史记录')
  assert.deepEqual(editAction.props.shortcut, { modifiers: ['ctrl'], key: 'm' })

  await view.run(itemNode, '编辑历史记录')
  const editView = await mountPushed(host)
  views.push(editView)
  assert.equal(editView.tree().type, 'Form')

  // 非法协议拦截，不发起 IPC
  await editView.fill('url', 'javascript:alert(1)')
  await editView.run(editView.tree(), '保存修改')
  assert.equal(mutateCalls.length, 0)
  assert.match(editView.field('url').props.error, /http:\/\/ 或 https:\/\//)

  // 填写合法内容，首次提交触发 BROWSER_RUNNING -> Toast 提示且不 pop，输入保留
  await editView.fill('title', 'ZTools 新文档')
  await editView.fill('url', 'https://docs.ztools.dev/v2')
  const pushedBefore = host.pushed.length
  await editView.run(editView.tree(), '保存修改')
  assert.equal(mutateCalls.length, 1)
  assert.equal(host.pushed.length, pushedBefore)
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.match(host.lastToast().message, /关闭对应浏览器/)
  assert.equal(editView.field('title').props.value, 'ZTools 新文档')
  assert.equal(editView.field('url').props.value, 'https://docs.ztools.dev/v2')

  // 再次提交成功 -> 调用 update、刷新主列表并 pop
  const queryBefore = queryCount
  await editView.run(editView.tree(), '保存修改')
  await tick(30)
  assert.equal(mutateCalls.length, 2)
  assert.deepEqual(mutateCalls[1], {
    action: 'update',
    id: 'chrome:abcdef0123456789:1',
    expectedUrl: 'https://docs.ztools.dev/guide',
    title: 'ZTools 新文档',
    url: 'https://docs.ztools.dev/v2'
  })
  assert.ok(queryCount > queryBefore)
  assert.equal(host.pushed.length, pushedBefore - 1)
  assert.equal(host.lastToast().style, 'SUCCESS')
})

test('删除单条历史与按域名批量删除：必须 confirmAlert 二次确认并真实调用 browser_history_mutate', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const mutateCalls = []
  host.ipc.browser_history_mutate = async (params) => {
    mutateCalls.push(params)
    return {
      success: true,
      action: params.action,
      affectedCount: params.action === 'deleteByDomain' ? 12 : 1,
      affectedBrowser: 'chrome',
      affectedProfile: 'Default'
    }
  }

  const view = await open()
  const itemNode = view.item('chrome:abcdef0123456789:1')

  // 取消确认时不调用 IPC
  host.setConfirm(false)
  await view.run(itemNode, '删除此条历史记录')
  assert.equal(host.confirms.length, 1)
  assert.equal(host.confirms[0].primaryAction.style, 'destructive')
  assert.equal(mutateCalls.length, 0)

  // 确认删除单条
  host.setConfirm(true)
  await view.run(itemNode, '删除此条历史记录')
  assert.equal(mutateCalls.length, 1)
  assert.deepEqual(mutateCalls[0], {
    action: 'delete',
    id: 'chrome:abcdef0123456789:1',
    expectedUrl: 'https://docs.ztools.dev/guide'
  })
  assert.equal(host.lastToast().style, 'SUCCESS')

  // 按域名批量删除：确认文案包含浏览器名、Profile 与域名，Toast 包含实际删除条数
  await view.run(view.item('chrome:abcdef0123456789:1'), '删除该浏览器下 docs.ztools.dev 的全部历史')
  const domainConfirm = host.confirms[host.confirms.length - 1]
  assert.match(domainConfirm.message, /Chrome/)
  assert.match(domainConfirm.message, /Default/)
  assert.match(domainConfirm.message, /docs\.ztools\.dev/)
  assert.equal(domainConfirm.primaryAction.style, 'destructive')
  assert.deepEqual(mutateCalls[1], {
    action: 'deleteByDomain',
    browser: 'chrome',
    profile: 'Default',
    hostname: 'docs.ztools.dev'
  })
  assert.match(host.lastToast().message, /12 条/)
})

test('已授权后支持关键词搜索、时间范围切换、打开与复制动作，含凭据链接禁止直接打开', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const queries = []
  host.ipc.browser_history_query = async (params) => {
    queries.push(params)
    return sampleReply([
      sampleItem(),
      sampleItem({
        id: 'chrome:abcdef0123456789:2',
        title: '带凭据内网页',
        url: 'https://user:secret@intra.example.com/admin',
        hostname: 'intra.example.com'
      })
    ])
  }

  const view = await open()
  assert.equal(view.items().length, 2)

  // 普通链接主动作是 Action.OpenInBrowser，次动作是复制链接
  const normalActions = view.actions(view.item('chrome:abcdef0123456789:1'))
  assert.equal(normalActions[0].type, 'Action.OpenInBrowser')
  assert.equal(normalActions[1].props.title, '复制链接')
  await view.run(view.item('chrome:abcdef0123456789:1'), '复制链接')
  assert.equal(host.clipboard.text, 'https://docs.ztools.dev/guide')

  // 含凭据链接禁止直接 OpenInBrowser，只提供复制
  const credActions = view.actions(view.item('chrome:abcdef0123456789:2'))
  assert.ok(credActions.every((a) => a.type !== 'Action.OpenInBrowser'))
  assert.match(credActions[0].props.title, /含登录凭据/)

  // 切换时间范围为 30d 并搜索关键词
  const rangeGroup = view.tree().props.filterBar.groups.find((g) => g.id === 'timeRange')
  rangeGroup.onChange('30d')
  await view.search('ztools')
  await tick(180)
  assert.ok(queries.some((q) => q.timeRange === '30d' && q.query === 'ztools'))
})

test('协议白名单过滤非法 URL，Safari 权限告警展示完全磁盘访问引导且无假数据', async () => {
  assert.equal(isSafeHttpUrl('https://example.com'), true)
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false)
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false)
  assert.equal(
    formatHistoryMarkdown({ title: 'A [B]', url: 'https://example.com/x>y' }),
    '[A \\[B\\]](<https://example.com/x%3Ey>)'
  )

  const validated = validateHistoryResponse(
    sampleReply([
      sampleItem(),
      sampleItem({ id: 'bad-proto', url: 'javascript:alert(1)' })
    ])
  )
  assert.equal(validated.items.length, 1)

  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  host.ipc.browser_history_query = async () =>
    sampleReply([], {
      sourcesRead: 0,
      browsersDetected: [],
      warnings: ['Safari / Default: Safari history requires Full Disk Access permission on macOS.'],
      permissionWarnings: [
        {
          browser: 'safari',
          browserLabel: 'Safari',
          profile: 'Default',
          code: 'FULL_DISK_ACCESS_REQUIRED',
          message: 'Safari history requires Full Disk Access permission on macOS.',
          guidance: 'System Settings > Privacy & Security > Full Disk Access'
        }
      ]
    })

  const view = await open(() => BrowserHistoryCommand({ platform: 'mac', initialBrowser: 'safari' }))
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.id, 'empty')
  assert.match(view.items()[0].props.title, /完全磁盘访问权限/)
  const actions = view.actions(view.item('empty'))
  assert.match(view.items()[0].props.title, /^Safari 历史记录/)
  assert.ok(actions.some((a) => a.props.title === '复制完全磁盘访问设置路径'))
})

test('Chrome 被拒同样给出完全磁盘访问引导（不只 Safari），告警详情按结构化原因本地化且无转义符外露', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const chromeMsg = 'Reading this browser history requires Full Disk Access permission on macOS.'
  const safariMsg = 'Safari history requires Full Disk Access permission on macOS.'
  host.ipc.browser_history_query = async () =>
    sampleReply([], {
      sourcesRead: 0,
      browsersDetected: [],
      warnings: [`Chrome / Default: ${chromeMsg}`, `Safari / Default: ${safariMsg}`, 'Firefox / a: History database is corrupted or has an unsupported schema: no such table'],
      permissionWarnings: [
        { browser: 'chrome', browserLabel: 'Chrome', profile: 'Default', code: 'FULL_DISK_ACCESS_REQUIRED', message: chromeMsg, guidance: 'System Settings > Privacy & Security > Full Disk Access' },
        { browser: 'safari', browserLabel: 'Safari', profile: 'Default', code: 'FULL_DISK_ACCESS_REQUIRED', message: safariMsg, guidance: 'System Settings > Privacy & Security > Full Disk Access' },
        { browser: 'firefox', browserLabel: 'Firefox', profile: 'a', code: 'DATABASE_CORRUPT', message: 'History database is corrupted or has an unsupported schema: no such table' }
      ]
    })

  const all = await open(() => BrowserHistoryCommand({ platform: 'mac', initialBrowser: 'all' }))
  assert.equal(all.items()[0].props.title, 'Chrome / Safari 历史记录需要“完全磁盘访问权限”')
  assert.match(all.items()[0].props.subtitle, /系统设置 > 隐私与安全性 > 完全磁盘访问权限/)
  assert.ok(all.actions(all.item('empty')).some((a) => a.props.title === '复制完全磁盘访问设置路径'))

  const chrome = await open(() => BrowserHistoryCommand({ platform: 'mac', initialBrowser: 'chrome' }))
  assert.equal(chrome.items()[0].props.title, 'Chrome 历史记录需要“完全磁盘访问权限”')

  // 只有 Firefox 损坏、选 Firefox 时不能套用权限引导
  const firefox = await open(() => BrowserHistoryCommand({ platform: 'mac', initialBrowser: 'firefox' }))
  assert.doesNotMatch(firefox.items()[0].props.title, /完全磁盘访问权限/)

  await all.run(all.item('empty'), '告警详情')
  const detailView = await mountPushed(host)
  views.push(detailView)
  const markdown = detailView.tree().props.markdown
  assert.match(markdown, /Chrome \/ Default：需要“完全磁盘访问权限”才能读取/)
  assert.match(markdown, /Safari \/ Default：需要“完全磁盘访问权限”才能读取/)
  assert.match(markdown, /Firefox \/ a：历史数据库损坏或格式不受支持/)
  assert.doesNotMatch(markdown, /\\[()>]/, '不出现 \\( \\) \\> 等转义符')
  assert.doesNotMatch(markdown, /requires Full Disk Access permission/, '中文界面不展示宿主英文原文')
})

test('写回错误码双语解析与宿主失败零假数据', async () => {
  host.setLocale('zh-CN')
  assert.match(resolveHistoryErrorMessage({ code: 'BROWSER_RUNNING', message: 'Chrome is running' }, 'fallback'), /关闭对应浏览器/)
  assert.match(resolveHistoryErrorMessage({ code: 'BROWSER_DB_LOCKED', message: 'db locked' }, 'fallback'), /锁定/)
  assert.match(resolveHistoryErrorMessage({ code: 'HISTORY_CONFLICT', message: 'conflict' }, 'fallback'), /状态不一致/)
  assert.match(resolveHistoryErrorMessage({ code: 'HISTORY_NOT_FOUND', message: 'not found' }, 'fallback'), /未找到该条历史记录/)
  assert.match(resolveHistoryErrorMessage({ code: 'HISTORY_URL_CONFLICT', message: 'dup url' }, 'fallback'), /重复网址/)
  assert.match(resolveHistoryErrorMessage({ code: 'HISTORY_SOURCE_NOT_FOUND', message: 'no db' }, 'fallback'), /未找到对应的浏览器历史数据库文件/)
  // 宿主返回具体中文消息时保留更具体提示
  assert.equal(
    resolveHistoryErrorMessage({ code: 'BROWSER_RUNNING', message: '请先关闭 Chrome 后重试' }, 'fallback'),
    '请先关闭 Chrome 后重试'
  )

  host.setLocale('en-US')
  assert.match(resolveHistoryErrorMessage({ code: 'BROWSER_RUNNING', message: '请先关闭 Chrome' }, 'fallback'), /close it and try again/i)
  assert.match(resolveHistoryErrorMessage({ code: 'HISTORY_URL_CONFLICT', message: '重复网址' }, 'fallback'), /already exists/i)

  host.setLocale('zh-CN')
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  host.ipc.browser_history_query = async () => {
    throw new Error('历史库读取超时')
  }
  const view = await open()
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.id, 'empty')
  assert.match(view.items()[0].props.title, /无法读取浏览器历史记录/)
  assert.match(view.items()[0].props.subtitle, /历史库读取超时/)
})
