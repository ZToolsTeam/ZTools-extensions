import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import * as mod from '../dist/index.js'

const Command = mod.default
const host = createHost()

const waitSearch = async (ms = mod.SEARCH_DEBOUNCE_MS + 30) => {
  await new Promise((r) => setTimeout(r, ms))
  await tick(10)
}

const resultItems = (view) => view.items().filter((i) => !String(i.props.id || '').startsWith('nav:'))

test.beforeEach(() => host.reset())

test('顶栏排序下拉切换排序方式并持久化到 LocalStorage，下次打开自动恢复', async () => {
  const received = []
  host.ipc.filesearch_query = async (params) => {
    received.push(params)
    return {
      files: [
        { name: 'small.txt', path: 'C:\\docs\\small.txt', is_dir: false, size: 100, mtime: 1700000000 },
        { name: 'big.txt', path: 'C:\\docs\\big.txt', is_dir: false, size: 5000, mtime: 1700000500 }
      ],
      total_matches: 2,
      elapsed_ms: 1.5
    }
  }

  const view = await mount(Command, host)
  await waitSearch(20)
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'sort:relevance')

  await view.dropdown('sort:size-desc')
  await waitSearch(20)
  assert.equal(received[received.length - 1].sortBy, 'size-desc')
  assert.deepEqual(resultItems(view).map((i) => i.props.title), ['big.txt', 'small.txt'])
  view.unmount()

  // 重新挂载，验证排序偏好从 LocalStorage 恢复
  received.length = 0
  const view2 = await mount(Command, host)
  await waitSearch(20)
  assert.equal(view2.tree().props.searchBarAccessory.props.value, 'sort:size-desc')
  assert.equal(received[0].sortBy, 'size-desc')
  view2.unmount()
})

test('动作面板支持反转排序方向，列表行展示修改时间与大小', async () => {
  const now = Date.now()
  host.ipc.filesearch_query = async () => ({
    files: [
      { name: 'alpha.ts', path: 'C:\\code\\alpha.ts', is_dir: false, size: 2048, mtime: now },
      { name: 'beta.ts', path: 'C:\\code\\beta.ts', is_dir: false, size: 512, mtime: now - 86400_000 }
    ]
  })
  const view = await mount(Command, host)
  await waitSearch(20)

  const row = view.item('C:\\code\\alpha.ts')
  assert.equal(row.props.accessories.length, 2)
  assert.match(row.props.accessories[0].text, /^今天 /)
  assert.equal(row.props.accessories[1].text, '2.0 KB')

  await view.run(row, '反转排序方向')
  await waitSearch(20)
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'sort:mtime-desc')
  await view.run(view.item('C:\\code\\alpha.ts'), '反转排序方向')
  await waitSearch(20)
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'sort:mtime-asc')
  view.unmount()
})

test('左侧精细筛选与快捷视图组合生效（kind / time / size / includeHidden / 盘符）', async () => {
  const received = []
  host.ipc.filesearch_query = async (params) => {
    received.push(params)
    return { files: [{ name: 'huge.zip', path: 'D:\\huge.zip', is_dir: false, size: 200 * 1024 * 1024, mtime: Date.now() }] }
  }
  host.ipc.system_get_disk_usage = async ({ drive }) => {
    if (drive === 'D:\\') return { total: 500e9, used: 100e9, available: 400e9, percent: 20 }
    return { success: false, error: 'not found' }
  }
  host.ipc.system_get_path = async ({ name }) => (name === 'desktop' ? 'C:\\Users\\demo\\Desktop' : '')

  const view = await mount(Command, host)
  await waitSearch(20)

  // 点击左侧「大文件 (>50 MB)」快捷视图
  await view.item('nav:preset:large').props.onSelect()
  await waitSearch(20)
  const last1 = received[received.length - 1]
  assert.equal(last1.kind, 'file')
  assert.equal(last1.sortBy, 'size-desc')
  assert.match(last1.query, /size:>10mb/)

  // 切换隐藏文件开关
  await view.item('nav:filter:hidden').props.onSelect()
  await waitSearch(20)
  assert.equal(received[received.length - 1].includeHidden, true)

  // 点击盘符 D:
  await view.item('nav:vol:D:\\').props.onSelect()
  await waitSearch(20)
  assert.equal(received[received.length - 1].pathPrefix, 'D:\\')
  view.unmount()
})

test('多选勾选与批量复制路径、批量移入回收站（自动跳过文件夹）', async () => {
  const trashed = []
  host.ipc.filesearch_query = async () => ({
    files: [
      { name: 'a.txt', path: 'C:\\tmp\\a.txt', is_dir: false, size: 100, mtime: 1700000000 },
      { name: 'b.txt', path: 'C:\\tmp\\b.txt', is_dir: false, size: 200, mtime: 1700000000 },
      { name: 'dir', path: 'C:\\tmp\\dir', is_dir: true, size: 0, mtime: 1700000000 }
    ]
  })
  host.ipc.shell_trash_item = async ({ fullPath }) => {
    trashed.push(fullPath)
    return { success: true }
  }

  const view = await mount(Command, host)
  await waitSearch(20)

  // 勾选两个文件和一个目录
  view.item('C:\\tmp\\a.txt').props.onCheckChange(true)
  view.item('C:\\tmp\\b.txt').props.onCheckChange(true)
  view.item('C:\\tmp\\dir').props.onCheckChange(true)
  await tick(5)

  assert.match(view.tree().props.subList.subtitle, /已勾选 3 项/)

  await view.run(view.item('C:\\tmp\\a.txt'), '批量复制文件路径 (3 项)')
  assert.equal(host.clipboard.text, 'C:\\tmp\\a.txt\nC:\\tmp\\b.txt\nC:\\tmp\\dir')

  host.setConfirm(true)
  await view.run(view.item('C:\\tmp\\a.txt'), '批量移入回收站 (2 个文件)')
  assert.deepEqual(trashed, ['C:\\tmp\\a.txt', 'C:\\tmp\\b.txt'])
  assert.deepEqual(resultItems(view).map((i) => i.props.id), ['C:\\tmp\\dir'])
  view.unmount()
})

test('搜索书签保存与回放、实时侧边预览开关与索引刷新', async () => {
  host.ipc.filesearch_query = async ({ query }) => ({
    files: [{ name: `${query || 'all'}.md`, path: `C:\\notes\\${query || 'all'}.md`, is_dir: false, size: 64, mtime: Date.now() }]
  })
  host.ipc.filesearch_stats = async () => ({
    total_indexed: 125000,
    index_type: 'ntfs_mft',
    indexing: false,
    indexed_drives: ['C:', 'D:']
  })
  host.ipc.filesearch_refresh = async ({ mode }) => ({
    ok: true,
    mode,
    total_indexed: 125100,
    changed: true,
    added_count: 100,
    removed_count: 0,
    elapsed_ms: 42
  })
  host.ipc.filesystem_read_file_chunk = async () => ({
    success: true,
    content: Buffer.from('# Hello\n').toString('base64'),
    totalSize: 8
  })

  const view = await mount(Command, host)
  await waitSearch(20)
  assert.match(view.tree().props.filterBar.summaryText, /已索引 12\.5 万 项/)

  // 搜索并保存书签
  await view.search('todo')
  await waitSearch()
  await view.run(view.item('C:\\notes\\todo.md'), '保存当前搜索为书签')
  assert.ok(view.items().some((i) => String(i.props.id).startsWith('nav:bm:')))

  // 开启实时侧边预览
  const previewBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'toggle-live-preview')
  assert.ok(previewBtn)
  previewBtn.onAction()
  await tick(20)
  assert.equal(view.tree().props.isShowingDetail, true)

  // 刷新索引
  const refreshBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'refresh-index')
  assert.ok(refreshBtn)
  await refreshBtn.onAction()
  await waitSearch(20)
  assert.match(host.lastToast().title, /已同步卷变化（\+100\/-0）/)
  view.unmount()
})
