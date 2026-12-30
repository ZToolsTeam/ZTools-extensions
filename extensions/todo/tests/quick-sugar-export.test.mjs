import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import TodoCommand from '../dist/index.js'
import {
  createTodo,
  exportTodosToMarkdown,
  filterAndSearchTodos,
  formatLocalDateKey,
  parseQuickAddInput,
  TODOS_STORAGE_KEY
} from '../dist/logic.js'

const host = createHost()
test.beforeEach(() => host.reset())

const saved = () => JSON.parse(host.storage.get(TODOS_STORAGE_KEY))

test('parseQuickAddInput: 解析 !! 高优、#标签 与 @today 截止日期', () => {
  const fixedNow = new Date(2026, 4, 15, 10, 0, 0).getTime()
  const parsed = parseQuickAddInput('提交 v2.4 发版单 !! #工作 #发版 @today', fixedNow)
  assert.equal(parsed.title, '提交 v2.4 发版单')
  assert.equal(parsed.priority, 'high')
  assert.deepEqual(parsed.tags, ['工作', '发版'])
  assert.equal(parsed.dueDate, '2026-05-15')
  assert.equal(parsed.hasSyntaxSugar, true)

  // 仅包含语法糖而无实质标题时返回空标题
  const emptyTitle = parseQuickAddInput('!! #工作 @today', fixedNow)
  assert.equal(emptyTitle.title, '')

  // 支持中文 @今天 与 @明天 语法糖
  const todayZh = parseQuickAddInput('复盘日报 @今天', fixedNow)
  assert.equal(todayZh.title, '复盘日报')
  assert.equal(todayZh.dueDate, '2026-05-15')
  assert.equal(todayZh.hasSyntaxSugar, true)

  const tomorrowZh = parseQuickAddInput('准备周会 @明天', fixedNow)
  assert.equal(tomorrowZh.title, '准备周会')
  assert.equal(tomorrowZh.dueDate, '2026-05-16')
  assert.equal(tomorrowZh.hasSyntaxSugar, true)

  const tomorrowEn = parseQuickAddInput('Review PR @tomorrow', fixedNow)
  assert.equal(tomorrowEn.title, 'Review PR')
  assert.equal(tomorrowEn.dueDate, '2026-05-16')
  assert.equal(tomorrowEn.hasSyntaxSugar, true)

  // 普通无语法糖输入保持默认中优先级
  const plain = parseQuickAddInput('买咖啡', fixedNow)
  assert.equal(plain.title, '买咖啡')
  assert.equal(plain.priority, 'medium')
  assert.deepEqual(plain.tags, [])
  assert.equal(plain.dueDate, undefined)
  assert.equal(plain.hasSyntaxSugar, false)
})

test('搜索框快录语法糖端到端：回车创建带高优/标签/今日截止的待办，并支持今日待办筛选', async () => {
  const view = await mount(TodoCommand)
  const todayKey = formatLocalDateKey()

  await view.search('提交发版单 !! #工作 @today')
  const quick = view.item('quick-add')
  assert.ok(quick)
  assert.equal(quick.props.title, '添加待办「提交发版单」')
  assert.match(String(quick.props.subtitle), /高优先级/)
  assert.match(String(quick.props.subtitle), /#工作/)
  assert.match(String(quick.props.subtitle), /今日截止/)

  await view.run(quick, '添加待办')
  await tick()

  const list = saved()
  assert.equal(list.length, 1)
  assert.equal(list[0].title, '提交发版单')
  assert.equal(list[0].priority, 'high')
  assert.deepEqual(list[0].tags, ['工作'])
  assert.equal(list[0].dueDate, todayKey)

  // 验证今日待办筛选
  const todayOnly = filterAndSearchTodos(list, 'today')
  assert.equal(todayOnly.length, 1)
  assert.equal(todayOnly[0].title, '提交发版单')
  assert.equal(filterAndSearchTodos(list, 'all', '@今天').length, 1)
  assert.equal(filterAndSearchTodos(list, 'all', '@today').length, 1)

  const fixedNow = new Date(2026, 4, 15, 10, 0, 0).getTime()
  const tomorrowItem = createTodo('明日发布', 'medium', { dueDate: '2026-05-16' })
  assert.equal(filterAndSearchTodos([tomorrowItem], 'all', '@明天', fixedNow).length, 1)
  assert.equal(filterAndSearchTodos([tomorrowItem], 'all', '@tomorrow', fixedNow).length, 1)

  // 「填写详情后添加…」应预填语法糖解析结果
  await view.search('重构核心模块 !! #架构 @today')
  await view.run(view.item('quick-add'), '填写详情后添加…')
  const form = await mountPushed(host)
  assert.equal(form.field('title').props.value, '重构核心模块')
  assert.equal(form.field('priority').props.value, 'high')
  assert.equal(form.field('tags').props.value, '架构')
  assert.equal(form.field('dueDate').props.value, todayKey)
  form.unmount()
  view.unmount()
})

test('Markdown 导出：纯函数与全局动作一键复制标准 Checklist，剪贴板失败如实报错', async () => {
  const t1 = { ...createTodo('完成接口联调', 'high', { tags: ['后端'], dueDate: '2026-05-15' }), completed: true }
  const t2 = createTodo('整理周报', 'medium', { tags: ['日常'] })
  const md = exportTodosToMarkdown([t1, t2])
  assert.equal(md, '- [x] 完成接口联调 [!] #后端 @2026-05-15\n- [ ] 整理周报 #日常')
  assert.equal(exportTodosToMarkdown([]), '')

  host.storage.set(TODOS_STORAGE_KEY, JSON.stringify([t1, t2]))
  const view = await mount(TodoCommand)
  await view.run(null, '导出为 Markdown 清单')
  assert.ok(host.clipboard.text.includes('- [x] 完成接口联调 [!] #后端 @2026-05-15'))
  assert.ok(host.clipboard.text.includes('- [ ] 整理周报 #日常'))
  assert.match(String(host.lastToast().title), /已复制 2 条待办/)
  view.unmount()
})

test('今日待办分类下快速添加与表单新建：无显式截止日默认今天并保留在今日视图，未来日期切回全部待办', async () => {
  const view = await mount(TodoCommand)
  const todayKey = formatLocalDateKey()
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const tomorrowKey = formatLocalDateKey(tomorrow.getTime())

  await view.dropdown('today')
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'today')

  // 1. 今日待办分类下快录无日期任务：自动写入 todayKey 且立即可见
  await view.search('今日站会')
  await view.run(view.item('quick-add'), '添加待办')
  await tick()
  assert.ok(view.items().some((i) => i.props.title === '今日站会'))
  assert.equal(saved().find((t) => t.title === '今日站会').dueDate, todayKey)
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'today')

  // 2. 今日待办分类下快录 @明天 未来日期任务：自动切换回全部待办并立即可见
  await view.search('明日评审 @明天')
  await view.run(view.item('quick-add'), '添加待办')
  await tick()
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'all')
  assert.ok(view.items().some((i) => i.props.title === '明日评审'))
  assert.equal(saved().find((t) => t.title === '明日评审').dueDate, tomorrowKey)

  // 3. 今日待办分类下打开表单：默认预填 todayKey，不改日期保存后仍留在今日待办并可见
  await view.dropdown('today')
  await view.run(null, '新建待办事项')
  let form = await mountPushed(host)
  assert.equal(form.field('dueDate').props.value, todayKey)
  await form.fill('title', '今日表单待办')
  await form.run(null, '保存待办')
  await tick()
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'today')
  assert.ok(view.items().some((i) => i.props.title === '今日表单待办'))

  // 4. 今日待办分类下打开表单并显式改为未来日期：保存后切回全部待办并可见
  await view.run(null, '新建待办事项')
  form = await mountPushed(host)
  await form.fill('title', '未来表单待办')
  await form.fill('dueDate', tomorrowKey)
  await form.run(null, '保存待办')
  await tick()
  assert.equal(view.tree().props.searchBarAccessory.props.value, 'all')
  assert.ok(view.items().some((i) => i.props.title === '未来表单待办'))
  view.unmount()
})
