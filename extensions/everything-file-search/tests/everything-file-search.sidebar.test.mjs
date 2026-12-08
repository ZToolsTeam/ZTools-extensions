import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, {
  DEFAULT_SECTION_ORDER,
  normalizeSidebarLayout,
  moveSectionByDelta,
  reorderSections,
  parseExtensionInput,
  formatExtensionsPreview,
  collectSelectedExtensions,
  composeEffectiveQuery,
  sortAndFilterFiles,
  pickCustomLocationFolder,
  createDefaultFileTypeCategories
} from '../dist/index.js'

const host = createHost()

test.beforeEach(() => host.reset())

function getSections(tree) {
  return (tree.children || []).filter((n) => n && n.type === 'List.Section')
}

function getSection(tree, id) {
  const sec = getSections(tree).find((s) => s.props?.id === id)
  if (!sec) {
    throw new Error(`找不到分组 ${id}；现有：${getSections(tree).map((s) => s.props?.id).join(', ')}`)
  }
  return sec
}

function findFormField(formTree, id) {
  const fields = (formTree.children || []).filter(Boolean)
  return fields.find((f) => f.props?.id === id)
}

function findActionByTitle(node, title) {
  const actions = []
  const walk = (n) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      n.forEach(walk)
      return
    }
    if (typeof n.type === 'string' && n.type.startsWith('Action') && n.type !== 'ActionPanel' && n.type !== 'ActionPanel.Section') {
      actions.push(n)
    }
    walk(n.children)
    if (n.props?.actions) walk(n.props.actions)
  }
  walk(node)
  return actions.find((a) => a.props?.title === title)
}

test('纯逻辑与抗毁边界：分组顺序归一化、上下移、拖拽重排与后缀输入注入拦截', () => {
  const restored = normalizeSidebarLayout({
    sectionOrder: ['history', 'invalid', 'types', 'history'],
    collapsedSections: { presets: true, bad: 'yes' }
  })
  assert.deepEqual(restored.sectionOrder, ['history', 'types', 'filters', 'presets'])
  assert.deepEqual(restored.collapsedSections, { presets: true })

  assert.deepEqual(moveSectionByDelta(DEFAULT_SECTION_ORDER, 'types', -1), DEFAULT_SECTION_ORDER)
  assert.deepEqual(moveSectionByDelta(DEFAULT_SECTION_ORDER, 'filters', -1), ['filters', 'types', 'presets', 'history'])
  assert.deepEqual(moveSectionByDelta(DEFAULT_SECTION_ORDER, 'presets', 1), ['types', 'filters', 'history', 'presets'])

  assert.deepEqual(
    reorderSections(DEFAULT_SECTION_ORDER, 'history', 'types', 'before'),
    ['history', 'types', 'filters', 'presets']
  )
  assert.deepEqual(
    reorderSections(DEFAULT_SECTION_ORDER, 'types', 'presets', 'after'),
    ['filters', 'presets', 'types', 'history']
  )
  assert.deepEqual(reorderSections(DEFAULT_SECTION_ORDER, 'types', 'types', 'before'), DEFAULT_SECTION_ORDER)

  const parsedOk = parseExtensionInput('.PSD, *.AI；fig ，sketch  psd')
  assert.deepEqual(parsedOk.extensions, ['psd', 'ai', 'fig', 'sketch'])
  assert.deepEqual(parsedOk.invalidTokens, [])
  assert.equal(formatExtensionsPreview(parsedOk.extensions), '.psd .ai .fig .sketch')

  // 非法运算符 / 路径分隔符必须拦截
  const parsedBad = parseExtensionInput('pdf, dm:today, a/b, *, bad?ext')
  assert.deepEqual(parsedBad.extensions, ['pdf'])
  assert.deepEqual(parsedBad.invalidTokens, ['dm:today', 'a/b', '*', 'bad?ext'])
})

test('composeEffectiveQuery 与 sortAndFilterFiles：支持 gt50mb、多后缀 ext: 及顶层 OR 分支', () => {
  assert.equal(
    composeEffectiveQuery('', 'any', 'gt50mb', '', ['xls', 'xlsx', 'csv']),
    'size:>50mb ext:xls;xlsx;csv'
  )
  assert.equal(
    composeEffectiveQuery('budget | report', 'today', 'any', '', ['doc', 'docx']),
    'budget dm:today ext:doc;docx | report dm:today ext:doc;docx'
  )
  // 引号内的 | 不应被当作 OR 拆分
  assert.equal(
    composeEffectiveQuery('"a|b"', 'any', 'any', '', ['txt']),
    '"a|b" ext:txt'
  )

  const sample = [
    { name: 'sheet.xlsx', path: 'D:\\sheet.xlsx', isDir: false, size: 100, mtime: 2 },
    { name: 'doc.pdf', path: 'D:\\doc.pdf', isDir: false, size: 200, mtime: 3 },
    { name: 'design.fig', path: 'D:\\design.fig', isDir: false, size: 300, mtime: 4 },
    { name: 'folder.fig', path: 'D:\\folder.fig', isDir: true, size: 0, mtime: 5 }
  ]
  const filtered = sortAndFilterFiles(sample, 'size-desc', 'all', 'all', ['fig', 'xlsx'])
  assert.deepEqual(filtered.map((f) => f.name), ['design.fig', 'sheet.xlsx'])

  const defaults = createDefaultFileTypeCategories()
  const merged = collectSelectedExtensions(defaults, ['builtin:document', 'builtin:spreadsheet'])
  assert.ok(merged.includes('pdf') && merged.includes('xlsx') && merged.includes('csv'))
})

test('pickCustomLocationFolder：正常选中、用户取消与不支持边界', async () => {
  const unsupported = await pickCustomLocationFolder()
  assert.equal(unsupported.canceled, false)
  assert.match(unsupported.error || '', /暂不支持|not supported/i)

  host.ipc.window_show_select_folder_dialog = () => ({ canceled: true })
  assert.deepEqual(await pickCustomLocationFolder(), { canceled: true })

  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'E:\\Workspace' })
  assert.deepEqual(await pickCustomLocationFolder('E:\\'), { canceled: false, folderPath: 'E:\\Workspace' })
})

test('集成：左侧四大分组可折叠与调序并持久化，且彻底移除「全部文件」与「全部文件与文件夹」项', async () => {
  host.ipc.filesearch_query = () => ({ files: [], total_matches: 0 })
  host.ipc.system_get_path = ({ name }) => `C:\\Users\\Demo\\${name}`
  host.ipc.system_list_volumes = () => ({
    volumes: [
      { path: 'C:\\', label: 'System', fileSystem: 'NTFS', totalBytes: 500e9, usedBytes: 200e9, availableBytes: 300e9 },
      { path: 'D:\\', label: 'Data', fileSystem: 'NTFS', totalBytes: 1000e9, usedBytes: 400e9, availableBytes: 600e9 }
    ]
  })

  const view = await mount(Command, host)
  try {
    await tick(10)
    const tree = view.tree()
    const secs = getSections(tree)
    assert.deepEqual(secs.map((s) => s.props.id), ['types', 'filters', 'presets', 'history'])
    for (const sec of secs) {
      assert.equal(sec.props.collapsible, true)
      assert.equal(sec.props.reorderable, true)
      assert.equal(sec.props.keepWhenEmpty, true)
    }

    // 确认已删除「全部文件」与「全部文件与文件夹」
    const allIds = view.items().map((it) => it.props.id)
    assert.ok(!allIds.includes('nav:preset:all'), '不应再存在「全部文件」项')
    assert.ok(!allIds.includes('nav:type:all'), '不应再存在「全部文件与文件夹」项')

    // 折叠 presets、用按钮下移 types、再用拖拽把 history 移到最前
    getSection(view.tree(), 'presets').props.onCollapseChange(true)
    await tick()
    assert.equal(getSection(view.tree(), 'presets').props.collapsed, true)

    getSection(view.tree(), 'types').props.onMoveDown()
    await tick()
    assert.deepEqual(getSections(view.tree()).map((s) => s.props.id), ['filters', 'types', 'presets', 'history'])

    view.tree().props.onSectionReorder('history', 'filters', 'before')
    await tick()
    assert.deepEqual(getSections(view.tree()).map((s) => s.props.id), ['history', 'filters', 'types', 'presets'])
  } finally {
    view.unmount()
  }

  // 重新挂载，验证折叠状态与相对位置顺序已持久化恢复
  const view2 = await mount(Command, host)
  try {
    await tick(10)
    assert.deepEqual(getSections(view2.tree()).map((s) => s.props.id), ['history', 'filters', 'types', 'presets'])
    assert.equal(getSection(view2.tree(), 'presets').props.collapsed, true)
  } finally {
    view2.unmount()
  }
})

test('集成：快捷视图与位置固定项、Toggle 取消、删除默认位置、恢复默认、自定义添加文件夹与独立分组清除', async () => {
  const queries = []
  host.ipc.filesearch_query = (params) => {
    queries.push(params)
    return { files: [], total_matches: 0 }
  }
  host.ipc.system_get_path = ({ name }) => `C:\\Users\\Demo\\${name}`
  host.ipc.system_list_volumes = () => ({
    volumes: [
      { path: 'C:\\', label: 'System', fileSystem: 'NTFS', totalBytes: 500e9, usedBytes: 200e9, availableBytes: 300e9 },
      { path: 'D:\\', label: 'Data', fileSystem: 'NTFS', totalBytes: 1000e9, usedBytes: 400e9, availableBytes: 600e9 }
    ]
  })
  host.ipc.window_show_select_folder_dialog = () => ({ canceled: false, folderPath: 'E:\\MyProjects' })

  const view = await mount(Command, host)
  try {
    await tick(10)
    // 1. 固定显示：今日修改、近 7 天修改、大文件 (>50 MB)
    const largeItem = view.item('nav:preset:large')
    largeItem.props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].query, 'size:>50mb')
    assert.equal(queries[queries.length - 1].kind, 'file')

    // 再次点击取消大文件选中
    view.item('nav:preset:large').props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].query, '')
    assert.equal(queries[queries.length - 1].kind, undefined)

    // 2. 删除默认位置（C 盘）：选中后删除应自动清除 pathPrefix 并从列表移除
    view.item('nav:vol:C:\\').props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].pathPrefix, 'C:\\')

    await view.run(view.item('nav:vol:C:\\'), '删除此位置')
    await tick(10)
    assert.ok(!view.items().some((i) => i.props.id === 'nav:vol:C:\\'))
    assert.equal(queries[queries.length - 1].pathPrefix, undefined)

    // 3. 恢复默认位置
    await view.run(view.item('nav:preset:today'), '恢复默认位置')
    await tick(10)
    assert.ok(view.items().some((i) => i.props.id === 'nav:vol:C:\\'))

    // 4. 添加自定义位置（经表单 + 原生选择文件夹自动填名）
    const addLocBtn = getSection(view.tree(), 'presets').props.headerActions.find((a) => a.id === 'add-location')
    assert.ok(addLocBtn)
    addLocBtn.onAction()
    await tick()
    assert.equal(host.pushed.length, 1)

    const formView = await mount(host.pushed[0], host)
    try {
      const pathField = findFormField(formView.tree(), 'path')
      assert.ok(pathField?.props?.action, '文件夹路径字段必须自带行内「选择文件夹」按钮')
      assert.equal(pathField.props.action.label, '选择文件夹')
      await pathField.props.action.onAction()
      await tick()
      assert.equal(findFormField(formView.tree(), 'path').props.value, 'E:\\MyProjects')
      assert.equal(findFormField(formView.tree(), 'name').props.value, 'MyProjects')

      const saveAction = findActionByTitle(formView.tree(), '保存位置')
      assert.ok(saveAction)
      await saveAction.props.onSubmit({ name: '工作目录', path: 'E:\\MyProjects' })
      await tick()
    } finally {
      formView.unmount()
    }

    const customLocItem = view.items().find((i) => i.props.title === '工作目录')
    assert.ok(customLocItem, '新添加的自定义位置应立即显示')
    customLocItem.props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].pathPrefix, 'E:\\MyProjects')

    // 同时选中一个文件类型（文档），再点 presets 分组头清除按钮 -> 仅清空快捷视图与位置，保留文件类型
    view.item('nav:type:builtin:document').props.onSelect()
    await tick(10)
    assert.match(queries[queries.length - 1].query, /ext:.*pdf/)

    const clearPresetsBtn = getSection(view.tree(), 'presets').props.headerActions.find((a) => a.id === 'clear-presets')
    assert.ok(clearPresetsBtn)
    clearPresetsBtn.onAction()
    await tick(10)
    assert.equal(queries[queries.length - 1].pathPrefix, undefined)
    assert.match(queries[queries.length - 1].query, /ext:.*pdf/, '清除快捷视图与位置分组不应清空文件类型选中')
  } finally {
    view.unmount()
  }
})

test('集成：文件类型拆分文档与表格、展示后缀、多选叠加、文件夹互斥、删除与自定义添加分类', async () => {
  const queries = []
  host.ipc.filesearch_query = (params) => {
    queries.push(params)
    return { files: [], total_matches: 0 }
  }

  const view = await mount(Command, host)
  try {
    await tick(10)
    // 验证固定项 + 5 个默认分类与后缀展示
    const typeSec = getSection(view.tree(), 'types')
    const typeItemIds = (typeSec.children || []).filter((c) => c.type === 'List.Item').map((c) => c.props.id)
    assert.deepEqual(typeItemIds, [
      'nav:type:folder',
      'nav:type:builtin:document',
      'nav:type:builtin:spreadsheet',
      'nav:type:builtin:image',
      'nav:type:builtin:video',
      'nav:type:builtin:audio'
    ])
    assert.match(view.item('nav:type:builtin:document').props.subtitle, /\.pdf/)
    assert.match(view.item('nav:type:builtin:spreadsheet').props.subtitle, /\.xlsx/)

    // 1. 多选叠加：文档 + 表格，两项均带 active: true 标志，且即使折叠分组头也常驻 active 取消按钮
    view.item('nav:type:builtin:document').props.onSelect()
    await tick(10)
    assert.match(queries[queries.length - 1].query, /^ext:/)
    assert.ok(queries[queries.length - 1].query.includes('pdf'))
    assert.ok(!queries[queries.length - 1].query.includes('xlsx'))
    assert.equal(view.item('nav:type:builtin:document').props.active, true)

    view.item('nav:type:builtin:spreadsheet').props.onSelect()
    await tick(10)
    const combinedQuery = queries[queries.length - 1].query
    assert.ok(combinedQuery.includes('pdf') && combinedQuery.includes('xlsx') && combinedQuery.includes('csv'))
    assert.equal(view.item('nav:type:builtin:document').props.active, true)
    assert.equal(view.item('nav:type:builtin:spreadsheet').props.active, true)

    // 折叠文件类型分组后，分组头仍常驻高亮的「取消 2」按钮
    getSection(view.tree(), 'types').props.onCollapseChange(true)
    await tick()
    const clearWhileCollapsed = getSection(view.tree(), 'types').props.headerActions.find((a) => a.id === 'clear-types')
    assert.ok(clearWhileCollapsed && clearWhileCollapsed.active === true)
    assert.equal(clearWhileCollapsed.label, '取消 2')
    getSection(view.tree(), 'types').props.onCollapseChange(false)
    await tick()

    // 精细筛选选中后也带 active 标志，并在分组头常驻高亮取消按钮
    view.item('nav:filter:kind').props.onSelect()
    await tick(10)
    assert.equal(view.item('nav:filter:kind').props.active, true)
    const clearFiltersBtn = getSection(view.tree(), 'filters').props.headerActions.find((a) => a.id === 'clear-filters')
    assert.ok(clearFiltersBtn && clearFiltersBtn.active === true)
    clearFiltersBtn.onAction()
    await tick(10)
    assert.equal(view.item('nav:filter:kind').props.active, false)

    // 再次点击文档取消文档，只保留表格
    view.item('nav:type:builtin:document').props.onSelect()
    await tick(10)
    assert.ok(!queries[queries.length - 1].query.includes('pdf'))
    assert.ok(queries[queries.length - 1].query.includes('xlsx'))

    // 2. 点击「文件夹目录」与后缀分类互斥
    view.item('nav:type:folder').props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].typeFilter, 'folder')
    assert.equal(queries[queries.length - 1].query, '')

    // 3. 点击文件类型分组头清除按钮
    const clearTypesBtn = getSection(view.tree(), 'types').props.headerActions.find((a) => a.id === 'clear-types')
    assert.ok(clearTypesBtn)
    clearTypesBtn.onAction()
    await tick(10)
    assert.equal(queries[queries.length - 1].typeFilter, undefined)
    assert.equal(queries[queries.length - 1].query, '')

    // 4. 删除默认分类（音频）
    await view.run(view.item('nav:type:builtin:audio'), '删除此分类')
    await tick(10)
    assert.ok(!view.items().some((i) => i.props.id === 'nav:type:builtin:audio'))

    // 5. 添加自定义分类（设计稿: psd, fig, sketch）
    const addTypeBtn = getSection(view.tree(), 'types').props.headerActions.find((a) => a.id === 'add-type')
    assert.ok(addTypeBtn)
    addTypeBtn.onAction()
    await tick()
    const formTarget = host.pushed[host.pushed.length - 1]
    const formView = await mount(formTarget, host)
    try {
      const saveBtn = findActionByTitle(formView.tree(), '保存分类')
      assert.ok(saveBtn)
      await saveBtn.props.onSubmit({ name: '设计稿', extensions: '.psd, fig；sketch' })
      await tick()
    } finally {
      formView.unmount()
    }

    const designItem = view.items().find((i) => i.props.title === '设计稿')
    assert.ok(designItem)
    assert.equal(designItem.props.subtitle, '.psd .fig .sketch')

    designItem.props.onSelect()
    await tick(10)
    assert.equal(queries[queries.length - 1].query, 'ext:psd;fig;sketch')
  } finally {
    view.unmount()
  }
})

test('集成：布局二固定 isShowingDetail=false、移除失效侧边预览开关，且保留即时预览 Detail 推入及异常提示', async () => {
  const readChunkCalls = []
  host.storage.set('efs:preferences:v1', { sortOption: 'relevance', includeHidden: false, livePreview: true })
  host.ipc.filesearch_query = () => ({
    files: [
      { name: 'notes.txt', path: 'D:\\Docs\\notes.txt', is_dir: false, size: 12, mtime: Date.now() },
      { name: 'locked.txt', path: 'D:\\Docs\\locked.txt', is_dir: false, size: 20, mtime: Date.now() }
    ],
    total_matches: 2
  })
  host.ipc.filesystem_read_file_chunk = ({ path }) => {
    readChunkCalls.push(path)
    if (path === 'D:\\Docs\\locked.txt') {
      return { ok: false, error: 'EACCES: permission denied' }
    }
    return { content: Buffer.from('hello ztools', 'utf8').toString('base64'), totalSize: 12 }
  }
  host.ipc.filesearch_sha256 = ({ path }) => {
    if (path === 'D:\\Docs\\locked.txt') {
      throw new Error('permission denied')
    }
    return { sha256: 'a'.repeat(64) }
  }

  const view = await mount(Command, host)
  try {
    await tick(10)
    const tree = view.tree()
    // 1. 即使历史 LocalStorage 残留 livePreview: true，布局二仍严格关闭 isShowingDetail 且不出现失效开关
    assert.equal(tree.props.isShowingDetail, false)
    const filterActionIds = (tree.props.filterBar?.actions || []).map((a) => a.id)
    assert.ok(!filterActionIds.includes('toggle-live-preview'), '顶栏不应再包含失效的开启预览按钮')
    assert.ok(filterActionIds.includes('refresh-index'), '顶栏应保留全局刷新索引动作')
    assert.equal(readChunkCalls.length, 0, '未进入即时预览页前不应后台空读文件内容')

    // 2. 右侧 subList 文件项不挂载无效 detail，动作面板无「切换实时侧边预览」，保留「即时预览」Action.Push
    const subItems = tree.props.subList?.items || []
    const noteItem = subItems.find((i) => i.props?.id === 'D:\\Docs\\notes.txt')
    assert.ok(noteItem)
    assert.equal(noteItem.props.detail, undefined)
    assert.equal(findActionByTitle(noteItem, '切换实时侧边预览'), undefined)

    const previewAction = findActionByTitle(noteItem, '即时预览')
    assert.ok(previewAction && previewAction.type === 'Action.Push')
    assert.deepEqual(previewAction.props.shortcut, { modifiers: ['ctrl', 'shift'], key: 'y' })

    // 3. 推入即时预览 Detail 视图：正常文本文件展示真实内容
    const detailView = await mount(previewAction.props.target, host)
    try {
      await tick(10)
      assert.equal(detailView.tree().type, 'Detail')
      assert.match(detailView.tree().props.markdown, /hello ztools/)
    } finally {
      detailView.unmount()
    }

    // 4. 破坏性异常分支：宿主拒绝读取文件时如实呈现读取异常，不伪造空内容
    const lockedItem = subItems.find((i) => i.props?.id === 'D:\\Docs\\locked.txt')
    const lockedPreviewAction = findActionByTitle(lockedItem, '即时预览')
    assert.ok(lockedPreviewAction)
    const errDetailView = await mount(lockedPreviewAction.props.target, host)
    try {
      await tick(10)
      assert.equal(errDetailView.tree().type, 'Detail')
      assert.match(errDetailView.tree().props.markdown, /读取异常/)
    } finally {
      errDetailView.unmount()
    }
  } finally {
    view.unmount()
  }
})
