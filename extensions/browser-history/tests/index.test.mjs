import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import BrowserHistoryCommand, {
  PRIVACY_CONSENT_STORAGE_KEY,
  commands,
  formatHistoryMarkdown,
  isSafeHttpUrl,
  validateHistoryResponse
} from '../dist/index.js'

const host = createHost()
const views = []

const sampleItem = (overrides = {}) => ({
  id: 'chrome:abc:1',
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

test.beforeEach(() => {
  host.reset()
  host.ipc.browser_history_query = async () => sampleReply()
  host.ipc.browser_history_cancel = async () => ({ success: true, cancelRequested: true })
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

test('首次使用必须显式展示隐私告知，确认后持久化 LocalStorage 并开始只读检索', async () => {
  const view = await open()
  // 未同意前展示 Detail 隐私告知，严禁提前发起 browser_history_query
  assert.equal(view.tree().type, 'Detail')
  assert.equal(host.ipcCalls.filter(([m]) => m === 'browser_history_query').length, 0)

  const acceptAction = view.actions(view.tree())[0]
  assert.match(acceptAction.props.title, /只读检索/)
  await acceptAction.props.onAction()
  await tick(40)

  assert.equal(host.storage.get(PRIVACY_CONSENT_STORAGE_KEY), JSON.stringify('accepted'))
  assert.equal(view.tree().type, 'List')
  assert.equal(view.tree().props.isShowingDetail, false)
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.title, 'ZTools 文档中心')
})

test('已授权后支持关键词搜索、浏览器筛选、时间范围切换、打开与复制动作', async () => {
  host.storage.set(PRIVACY_CONSENT_STORAGE_KEY, JSON.stringify('accepted'))
  const queries = []
  host.ipc.browser_history_query = async (params) => {
    queries.push(params)
    return sampleReply([
      sampleItem(),
      sampleItem({
        id: 'chrome:abc:2',
        title: '带凭据内网页',
        url: 'https://user:secret@intra.example.com/admin',
        hostname: 'intra.example.com'
      })
    ])
  }

  const view = await open()
  assert.equal(view.items().length, 2)

  // 普通链接主动作是 Action.OpenInBrowser，次动作是复制链接
  const normalActions = view.actions(view.item('chrome:abc:1'))
  assert.equal(normalActions[0].type, 'Action.OpenInBrowser')
  assert.equal(normalActions[1].props.title, '复制链接')
  await view.run(view.item('chrome:abc:1'), '复制链接')
  assert.equal(host.clipboard.text, 'https://docs.ztools.dev/guide')

  // 含凭据链接禁止直接 OpenInBrowser，只提供复制
  const credActions = view.actions(view.item('chrome:abc:2'))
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
  assert.ok(actions.some((a) => a.props.title.includes('Safari')))
})

test('宿主失败时如实报错且绝不生成示例假数据', async () => {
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
