import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import {
  analyzeMarkdownStats,
  buildVirtualDocument,
  commands,
  extractOutline,
  markdownToPlainText,
  prepareSafePreviewMarkdown
} from '../dist/index.js'

const host = createHost()
const views = []

const SAMPLE_MD = [
  '# 架构设计说明',
  '',
  '这是第一段中文介绍，包含 inline math $E = mc^2$ 与 English words。',
  '',
  '```ts',
  '# 这不是标题（围栏代码块内）',
  'const answer = 42',
  '```',
  '',
  '## 数学模型',
  '',
  '$$',
  '\\int_0^1 x^2 dx = \\frac{1}{3}',
  '$$',
  '',
  '### 性能指标',
  '延迟低于 10ms。'
].join('\n')

test.beforeEach(() => {
  host.reset()
})

test.afterEach(() => {
  views.splice(0).forEach((v) => v.unmount())
})

async function open() {
  const view = await mount(commands['markdown-workbench'])
  views.push(view)
  await tick(20)
  return view
}

test('大纲提取忽略围栏代码块，精准切分章节并统计字数、代码块与公式数', () => {
  const outline = extractOutline(SAMPLE_MD)
  assert.equal(outline.length, 3)
  assert.deepEqual(
    outline.map((h) => [h.level, h.text]),
    [
      [1, '架构设计说明'],
      [2, '数学模型'],
      [3, '性能指标']
    ]
  )
  assert.match(outline[1].sectionMarkdown, /\\int_0\^1/)
  assert.doesNotMatch(outline[1].sectionMarkdown, /第一段中文介绍/)

  const stats = analyzeMarkdownStats(SAMPLE_MD, outline)
  assert.equal(stats.headings, 3)
  assert.equal(stats.codeBlocks, 1)
  assert.equal(stats.mathBlocks, 2)
  assert.ok(stats.words > 15)
  assert.ok(stats.readingMinutes >= 1)

  assert.doesNotMatch(markdownToPlainText(SAMPLE_MD), /^## /m)
  assert.doesNotMatch(prepareSafePreviewMarkdown('# OK\n<script>alert(1)</script>'), /<script>/i)
})

test('初始状态零假数据；通过 dialog 打开单文件后展示真实 Markdown 预览与大纲跳转', async () => {
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['E:\\docs\\design.md']
  })
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'read') {
      return { success: true, markdown: SAMPLE_MD, name: 'design.md' }
    }
    if (params.action === 'copy') {
      return { success: true, copied: true, summary: { title: '架构设计说明', characters: 100, blocks: 4, warnings: [] } }
    }
    if (params.action === 'export') {
      return { success: true, status: 'committed', size: 12345, name: '架构设计说明.docx', summary: { title: '架构设计说明', characters: 100, blocks: 4, warnings: [] } }
    }
    return { success: true, cancelRequested: true }
  }
  host.ipc.window_show_save_dialog = async () => ({
    canceled: false,
    filePath: 'E:\\docs\\架构设计说明.docx'
  })

  const view = await open()
  // 未打开文件时无假数据，显示空引导
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.id, 'empty-docs')
  assert.equal(view.tree().props.isShowingDetail, false)

  // 点击打开文件
  await view.tree().props.filterBar.actions.find((a) => a.id === 'open-file').onAction()
  await tick(30)

  assert.equal(view.tree().props.isShowingDetail, true)
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.title, '架构设计说明')
  assert.match(view.items()[0].props.detail.props.markdown, /E = mc\^2/)

  // 复制纯文本
  await view.run(view.items()[0], '复制纯文本')
  assert.match(host.clipboard.text, /架构设计说明/)

  // 复制富文本（走 markdown_document copy）
  await view.run(view.items()[0], '复制富文本（可粘贴至 Word）')
  assert.ok(host.ipcCalls.some(([m, p]) => m === 'markdown_document' && p.action === 'copy'))

  // 导出 DOCX（走 window_show_save_dialog + markdown_document export）
  await view.run(view.items()[0], '导出 Word (.docx)')
  assert.ok(host.ipcCalls.some(([m, p]) => m === 'markdown_document' && p.action === 'export'))

  // 切换大纲模式并验证章节跳转本体
  await view.run(view.items()[0], '查看标题大纲并跳转')
  await tick(20)
  assert.equal(view.items().length, 3)
  assert.match(view.items()[1].props.title, /H2 数学模型/)
  assert.match(view.items()[1].props.detail.props.markdown, /\\int_0\^1/)
})

test('授权目录读取目录内 Markdown 文件列表并逐一通过受控 read 加载', async () => {
  const listCalls = []
  const readPaths = []
  host.ipc.window_show_open_dialog = async () => ({
    canceled: false,
    filePaths: ['E:\\notes']
  })
  host.ipc.filesystem_get_directory_contents = async (params) => {
    listCalls.push(params)
    return {
      success: true,
      files: [
        { name: 'a.md', isDirectory: false, size: 16, lastModified: 0, attributes: 0 },
        { name: 'ignore.png', isDirectory: false, size: 10, lastModified: 0, attributes: 0 },
        { name: 'sub-folder', isDirectory: true, size: 0, lastModified: 0, attributes: 0 },
        { name: 'b.markdown', isDirectory: false, size: 16, lastModified: 0, attributes: 0 }
      ],
      writeAuthorized: false
    }
  }
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'read') {
      readPaths.push(params.path)
      return {
        success: true,
        markdown: params.path.endsWith('a.md') ? '# 文档 A\n正文 A' : '# 文档 B\n正文 B',
        name: params.path.endsWith('a.md') ? 'a.md' : 'b.markdown'
      }
    }
    return { success: true, cancelRequested: true }
  }

  const view = await open()
  await view.tree().props.filterBar.actions.find((a) => a.id === 'open-folder').onAction()
  await tick(30)

  assert.deepEqual(listCalls, [{ path: 'E:\\notes' }])
  assert.deepEqual(readPaths, ['E:\\notes\\a.md', 'E:\\notes\\b.markdown'])
  assert.equal(view.items().length, 2)
  assert.ok(view.items().some((item) => item.props.title === '文档 A'))
  assert.ok(view.items().some((item) => item.props.title === '文档 B'))
})

test('markdown-workbench 启动不自动读取剪贴板且 filterBar 动作不超过 2 项', async () => {
  const view = await open()
  assert.equal(host.ipcCalls.some(([m]) => m === 'clipboard_read_text'), false)
  assert.ok(view.tree().props.filterBar.actions.length <= 2)
  assert.equal(view.tree().props.isShowingDetail, false)
})

test('markdown-clipboard-fast 自动读取剪贴板并按公文预设复制富文本；失败时绝不报成功', async () => {
  const mdWithCodeHeading = [
    '```bash',
    '# 代码块内注释不是标题',
    'echo hi',
    '```',
    '',
    '# 季度工作汇报',
    '核心指标达成率 100%。'
  ].join('\n')

  host.ipc.clipboard_read_text = async () => ({ text: mdWithCodeHeading })
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'copy') {
      return { success: true, copied: true }
    }
    return { success: true, cancelRequested: true }
  }

  const fastView = await mount(commands['markdown-clipboard-fast'])
  views.push(fastView)
  await tick(30)

  const clipCalls = host.ipcCalls.filter(([m]) => m === 'clipboard_read_text')
  assert.equal(clipCalls.length, 1)
  const copyCall = host.ipcCalls.find(([m, p]) => m === 'markdown_document' && p.action === 'copy')
  assert.ok(copyCall)
  assert.deepEqual(copyCall[1].options, {
    preset: 'official',
    fontSize: 'size-3',
    firstLineIndent: true
  })
  assert.equal(fastView.items().length, 1)
  assert.equal(fastView.items()[0].props.title, '季度工作汇报')
  assert.equal(host.lastToast()?.style, 'SUCCESS')
  assert.match(host.lastToast()?.title ?? '', /公文排版/)

  // 失败场景 1：剪贴板为空，不得调用 copy，且弹失败提示
  host.reset()
  host.ipc.clipboard_read_text = async () => ({ text: '   ' })
  const emptyFastView = await mount(commands['markdown-clipboard-fast'])
  views.push(emptyFastView)
  await tick(30)

  assert.equal(host.ipcCalls.some(([m, p]) => m === 'markdown_document' && p.action === 'copy'), false)
  assert.equal(emptyFastView.items()[0].props.id, 'empty-docs')
  assert.equal(host.lastToast()?.style, 'FAILURE')

  // 失败场景 2：宿主 copy 未确认成功，绝不弹成功提示
  host.reset()
  host.ipc.clipboard_read_text = async () => ({ text: '# 测试失败保护\n正文' })
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'copy') return { success: true, copied: false }
    return { success: true, cancelRequested: true }
  }
  const failCopyView = await mount(commands['markdown-clipboard-fast'])
  views.push(failCopyView)
  await tick(30)

  assert.equal(host.toasts.some((toast) => toast.style === 'SUCCESS'), false)
  assert.equal(host.lastToast()?.style, 'FAILURE')
})

test('支持读取剪贴板、直接粘贴 Markdown 文本以及内联表单新建与原位编辑', async () => {
  // 无标题时回退 fallbackTitle，忽略代码块内的 #
  const untitledDoc = buildVirtualDocument('clipboard', '```sh\n# not title\n```\n纯正文段落', '剪贴板内容')
  assert.equal(untitledDoc.title, '剪贴板内容')
  assert.equal(untitledDoc.source, 'clipboard')

  host.ipc.clipboard_read_text = async () => ({ text: '# 剪贴板方案\n这是一段正文。' })
  const view = await open()

  // 1. 空态通过动作面板读取剪贴板
  await view.run(view.items()[0], '读取剪贴板 Markdown')
  await tick(20)
  assert.equal(view.items().length, 1)
  assert.equal(view.items()[0].props.title, '剪贴板方案')
  assert.equal(view.tree().props.isShowingDetail, true)

  // 2. 直接粘贴 Markdown 文本（fileInput.onTextPaste）
  await view.pasteText('# 粘贴导入文档\n通过 Ctrl+V 直接载入。')
  await tick(20)
  assert.equal(view.items().length, 2)
  assert.equal(view.items()[0].props.title, '粘贴导入文档')

  // 空白粘贴拒绝并提示失败
  await view.pasteText('   ')
  await tick(10)
  assert.equal(host.lastToast()?.style, 'FAILURE')

  // 3. 通过内联表单新建 Markdown 文档（先验证空内容拦截，再验证成功载入）
  await view.run(view.items()[0], '输入 Markdown 文本')
  assert.equal(host.pushed.length, 1)
  const formView = await mountPushed(host)
  views.push(formView)

  await formView.fill('markdown', '   ')
  await formView.run(null, '载入工作台')
  assert.equal(host.pushed.length, 1)
  assert.match(formView.text(), /不能为空/)

  await formView.fill('markdown', '# 手写纪要\n第一版正文。')
  await formView.run(null, '载入工作台')
  await tick(20)
  assert.equal(host.pushed.length, 0)
  assert.equal(view.items().length, 3)
  assert.equal(view.items()[0].props.title, '手写纪要')

  // 4. 对手动文档执行「编辑 Markdown 原文」，验证原位更新不产生重复条目
  await view.run(view.items()[0], '编辑 Markdown 原文')
  assert.equal(host.pushed.length, 1)
  const editFormView = await mountPushed(host)
  views.push(editFormView)
  assert.equal(editFormView.field('markdown').props.value, '# 手写纪要\n第一版正文。')

  await editFormView.fill('markdown', '# 手写纪要（修订）\n第二版正文。')
  await editFormView.run(null, '载入工作台')
  await tick(20)
  assert.equal(host.pushed.length, 0)
  assert.equal(view.items().length, 3)
  assert.equal(view.items()[0].props.title, '手写纪要（修订）')
  assert.match(view.items()[0].props.detail.props.markdown, /第二版正文/)
})

test('独立字号与首行缩进切换精准透传至宿主，预设切换联动默认排版并实时更新 Metadata', async () => {
  const capturedOptions = []
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'copy') {
      capturedOptions.push(params.options)
      return { success: true, copied: true }
    }
    if (params.action === 'export') {
      capturedOptions.push(params.options)
      return { success: true, status: 'committed', size: 10240, name: '排班测试.docx' }
    }
    return { success: true, cancelRequested: true }
  }
  host.ipc.window_show_save_dialog = async () => ({
    canceled: false,
    filePath: 'E:\\docs\\排班测试.docx'
  })

  const view = await open()
  await view.pasteText('# 排版参数测试\n正文内容。')
  await tick(20)

  // 默认：business + size-s4 + false
  assert.match(view.text(), /小四 12pt/)
  assert.match(view.text(), /关闭/)

  // 独立切字号：size-s4 -> size-5 -> size-3
  await view.run(view.items()[0], '切换正文字号（当前：小四 12pt）')
  await view.run(view.items()[0], '切换正文字号（当前：五号 10.5pt）')
  // 独立切首行缩进：false -> true
  await view.run(view.items()[0], '切换首行缩进（当前：关闭）')

  await view.run(view.items()[0], '复制富文本（可粘贴至 Word）')
  await view.run(view.items()[0], '导出 Word (.docx)')
  assert.deepEqual(capturedOptions, [
    { preset: 'business', fontSize: 'size-3', firstLineIndent: true },
    { preset: 'business', fontSize: 'size-3', firstLineIndent: true }
  ])

  // 切换排版预设：business -> official (size-3, true) -> academic (size-5, false)
  await view.run(view.items()[0], '切换导出排版（当前：商务）')
  await view.run(view.items()[0], '切换导出排版（当前：公文）')
  await view.run(view.items()[0], '复制富文本（可粘贴至 Word）')
  assert.deepEqual(capturedOptions[2], {
    preset: 'academic',
    fontSize: 'size-5',
    firstLineIndent: false
  })
  assert.match(view.text(), /五号 10.5pt/)
})

test('导出成功后显示打开 Word、定位文件与复制导出路径动作；取消或失败时不污染导出状态', async () => {
  let exportMode = 'cancel'
  host.ipc.window_show_save_dialog = async () => {
    if (exportMode === 'cancel') return { canceled: true }
    return { canceled: false, filePath: 'E:\\exports\\报告.docx' }
  }
  host.ipc.markdown_document = async (params) => {
    if (params.action === 'export') {
      if (exportMode === 'fail') {
        throw new Error('磁盘空间不足')
      }
      return { success: true, status: 'committed', size: 20480, name: '报告.docx' }
    }
    return { success: true, cancelRequested: true }
  }

  const view = await open()
  await view.pasteText('# 导出测试报告\n正文。')
  await tick(20)

  const hasExportedActions = () =>
    view.actions(view.items()[0]).some((a) => a.props.title === '直接打开 Word 文档')

  // 初始未导出，无导出后快捷动作
  assert.equal(hasExportedActions(), false)

  // 1. 取消保存不污染
  await view.run(view.items()[0], '导出 Word (.docx)')
  assert.equal(hasExportedActions(), false)

  // 2. 导出失败不污染且弹失败 Toast
  exportMode = 'fail'
  await view.run(view.items()[0], '导出 Word (.docx)')
  assert.equal(hasExportedActions(), false)
  assert.equal(host.lastToast()?.style, 'FAILURE')

  // 3. 导出成功后渲染 Action.Open / Action.ShowInFinder / Action.CopyToClipboard 及 Metadata
  exportMode = 'ok'
  await view.run(view.items()[0], '导出 Word (.docx)')
  assert.equal(hasExportedActions(), true)
  const actions = view.actions(view.items()[0])
  const openAction = actions.find((a) => a.type === 'Action.Open' && a.props.title === '直接打开 Word 文档')
  const revealAction = actions.find((a) => a.type === 'Action.ShowInFinder' && a.props.title === '在文件管理器中定位')
  const copyPathAction = actions.find((a) => a.type === 'Action.CopyToClipboard' && a.props.title === '复制导出路径')
  assert.equal(openAction?.props.target, 'E:\\exports\\报告.docx')
  assert.equal(revealAction?.props.path, 'E:\\exports\\报告.docx')
  assert.equal(copyPathAction?.props.content, 'E:\\exports\\报告.docx')
  assert.match(view.text(), /报告\.docx \(20\.0 KB\)/)

  await view.run(view.items()[0], '复制导出路径')
  assert.equal(host.clipboard.text, 'E:\\exports\\报告.docx')
})
