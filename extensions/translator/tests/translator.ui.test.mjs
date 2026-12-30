import test from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import TranslatorCommand, { TRANSLATE_DEBOUNCE_MS } from '../dist/index.js'

const host = createHost()
const waitTranslate = async () => {
  await new Promise((r) => setTimeout(r, TRANSLATE_DEBOUNCE_MS + 40))
  await tick(10)
}

function installTranslator(dict = { 请查收附件: 'Please find attached', meeting: '会议', 季度报告: 'Quarterly report' }) {
  host.ipc.translator_translate = async ({ text, sourceLanguage, targetLanguage }) => {
    if (!(text in dict)) {
      throw Object.assign(new Error('宿主内部错误'), { code: 'INTERNAL_ERROR' })
    }
    return { originalText: text, translatedText: dict[text], sourceLanguage, targetLanguage, engine: 'offline' }
  }
  host.ipc.translator_get_history = async () => ({
    items: [
      { id: 'h-1', originalText: 'hello world', translatedText: '你好，世界', sourceLanguage: 'en', targetLanguage: 'zh-CN', timestamp: 1728000000000 }
    ]
  })
}

const translateCalls = () => host.ipcCalls.filter(([m]) => m === 'translator_translate')

test.beforeEach(() => {
  host.reset()
  delete globalThis.__ztoolsLaunchContext
})

test('输入为空：显示输入提示，不去翻译任何内置句子；显示客户端的翻译记录，没有假的“清空记录”', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  await tick(10)

  const tree = view.tree()
  assert.equal(tree.type, 'List')
  assert.equal(tree.props.isShowingDetail, true)
  assert.equal(tree.props.searchBarAccessory?.type, 'List.Dropdown')
  assert.equal(tree.props.searchBarAccessory?.props?.value, 'auto')
  assert.deepEqual(
    tree.props.searchBarAccessory?.children?.map((c) => ({ title: c.props.title, value: c.props.value })),
    [
      { title: '自动', value: 'auto' },
      { title: '在线', value: 'online' },
      { title: 'AI', value: 'ai' },
      { title: '离线', value: 'offline' }
    ]
  )
  assert.match(tree.props.filterBar.props.summaryText, /自动/)
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)

  // 测试宿主每次取树都会重渲染，比较回调引用须从同一帧取顶栏、空态和历史行。
  const rows = tree.children.flatMap(section => section.children)
  const empty = rows.find(item => item.props.id === 'translation-empty')
  assert.match(empty.props.title, /输入中文或英文/)
  assert.match(empty.props.subtitle, /Enter 翻译剪贴板/)
  assert.doesNotMatch(empty.props.detail.props.markdown, /点击顶部/)
  const globalButtons = tree.props.filterBar.props.actions
  assert.deepEqual(globalButtons.map(a => a.title), ['开始划词', '翻译剪贴板'])
  for (const button of globalButtons) {
    assert.equal(button.onAction, view.actions(empty).find(a => a.props.title === button.title).props.onAction)
  }
  assert.deepEqual(view.actions(empty).slice(0, 3).map((a) => a.props.title), ['翻译剪贴板', '开始划词', '翻译选中文本'])
  assert.deepEqual(view.actions(empty)[1].props.shortcut, { modifiers: ['ctrl'], key: 'enter' })
  assert.equal(translateCalls().length, 0)
  assert.equal(view.text().includes('quarterly financial report'), false)

  const hist = rows.find(item => item.props.id === 'h-1')
  assert.equal(hist.props.title, '你好，世界')
  assert.deepEqual(view.actions(hist).map((a) => a.props.title), ['复制译文', '复制原文与译文'])
  assert.ok(globalButtons.every(button => view.actions(hist).every(a => a.props.onAction !== button.onAction)))
  assert.equal(view.text().includes('清空'), false)
  view.unmount()
})

test('翻译成功：一行译文，Enter 复制译文，次动作复制原文与译文，可复制英文变量名', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  await view.search('请查收附件')
  await waitTranslate()

  const item = view.item('translation-result')
  assert.equal(item.props.title, 'Please find attached')
  assert.equal(item.props.subtitle, '请查收附件')
  assert.equal(view.items().filter((i) => i.props.id.startsWith('variant-')).length, 0, '不再生成假的“商务润色”“术语精解”行')
  assert.deepEqual(view.actions(item).map((a) => a.props.title), [
    '复制译文',
    '复制原文与译文',
    '复制 camelCase 变量名',
    '复制 snake_case 变量名'
  ])
  assert.match(view.tree().props.filterBar.props.summaryText, /中文 → 英语 · 客户端离线词库/)

  await view.run(item, '复制译文')
  assert.equal(host.clipboard.text, 'Please find attached')
  await view.run(item, '复制原文与译文')
  assert.equal(host.clipboard.text, '请查收附件\nPlease find attached')
  await view.run(item, '复制 camelCase 变量名')
  assert.equal(host.clipboard.text, 'pleaseFindAttached')

  // 新的翻译进入最近记录
  assert.equal(view.items().some((i) => i.props.title === 'Please find attached' && i.props.id.startsWith('hist-')), true)
  view.unmount()
})

test('[故障注入] 未收录或接口失败：列表显示“未能翻译”与原因，旧译文被清掉，不显示假译文', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  await view.search('meeting')
  await waitTranslate()
  assert.equal(view.item('translation-result').props.title, '会议')

  await view.search('Please find attached the quarterly financial report for your review.')
  await waitTranslate()
  const failed = view.item('translation-failed')
  assert.equal(failed.props.title, '未能翻译')
  assert.match(failed.props.subtitle, /宿主内部错误/)
  assert.match(failed.props.subtitle, /客户端返回：/)
  assert.throws(() => view.item('translation-result'))
  assert.equal(view.tree().props.isLoading, false)

  // 清空输入回到提示
  await view.search('')
  await tick(5)
  assert.ok(view.item('translation-empty'))
  view.unmount()
})

test('[时序] 慢的旧请求晚于新请求返回时，不覆盖新输入的译文', async () => {
  installTranslator()
  let releaseSlow
  const slowGate = new Promise((r) => (releaseSlow = r))
  host.ipc.translator_translate = async ({ text, sourceLanguage, targetLanguage }) => {
    if (text === 'meeting') await slowGate
    const out = text === 'meeting' ? '会议' : 'Please find attached'
    return { originalText: text, translatedText: out, sourceLanguage, targetLanguage, engine: 'offline' }
  }
  const view = await mount(TranslatorCommand, host)
  await view.search('meeting')
  await waitTranslate()
  await view.search('请查收附件')
  await waitTranslate()
  assert.equal(view.item('translation-result').props.title, 'Please find attached')
  releaseSlow()
  await tick(10)
  assert.equal(view.item('translation-result').props.title, 'Please find attached')
  view.unmount()
})

test('翻译剪贴板：读取后填入搜索框并翻译；剪贴板为空或读取失败时如实提示，不发翻译请求', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  const paste = () => view.run(view.item('translation-empty'), '翻译剪贴板')

  host.clipboard.text = ''
  await paste()
  await tick(5)
  assert.equal(host.lastToast().title, '剪贴板里没有文字')
  assert.equal(translateCalls().length, 0)

  const bridge = getDeclarativeBridge()
  const realRead = bridge.readClipboardText
  bridge.readClipboardText = async () => {
    throw new Error('剪贴板被占用')
  }
  try {
    await paste()
    await tick(5)
    assert.equal(host.lastToast().title, '读取剪贴板失败')
    assert.match(host.lastToast().message, /剪贴板被占用/)
    assert.equal(translateCalls().length, 0)
  } finally {
    bridge.readClipboardText = realRead
  }

  host.clipboard.text = '  请查收附件  '
  await paste()
  await tick(10)
  assert.equal(view.tree().props.searchText, '请查收附件')
  assert.equal(view.item('translation-result').props.title, 'Please find attached')
  host.clipboard.text = 'meeting'
  await view.tree().props.filterBar.props.actions.find((a) => a.id === 'paste-translate-btn').onAction()
  await tick()
  assert.equal(view.item('translation-result').props.title, '会议')
  await view.search('')
  const cleared = view.tree()
  assert.equal(cleared.props.filterBar.props.actions[1].onAction, view.actions(cleared.children[0].children[0])[0].props.onAction)
  view.unmount()
})

test('[故障注入] 复制失败时提示失败，不提示“已复制”', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  await view.search('meeting')
  await waitTranslate()
  const bridge = getDeclarativeBridge()
  const realCopy = bridge.copyToClipboard
  bridge.copyToClipboard = async () => {
    throw new Error('剪贴板被占用')
  }
  try {
    await view.run(view.item('translation-result'), '复制译文')
    assert.equal(host.lastToast().title, '复制失败')
    assert.equal(host.toasts.some((t) => t.title === '已复制译文'), false)
  } finally {
    bridge.copyToClipboard = realCopy
  }
  view.unmount()
})

test('变量命名命令：中文经客户端翻译成英文后给出 camelCase，Enter 复制；英文原文直接转换不发请求', async () => {
  installTranslator()
  globalThis.__ztoolsLaunchContext = { pluginId: 'translator', featureCode: 'translate-naming' }
  const view = await mount(TranslatorCommand, host)
  assert.match(view.item('translation-empty').props.title, /英文变量名/)

  await view.search('季度报告')
  await waitTranslate()
  const item = view.item('translation-result')
  assert.equal(item.props.title, 'quarterlyReport')
  assert.deepEqual(view.actions(item).map((a) => a.props.title).slice(0, 3), [
    '复制 camelCase 变量名',
    '复制 snake_case 变量名',
    '复制 CONSTANT_CASE 常量名'
  ])
  await view.run(item, '复制 camelCase 变量名')
  assert.equal(host.clipboard.text, 'quarterlyReport')
  await view.run(item, '复制 snake_case 变量名')
  assert.equal(host.clipboard.text, 'quarterly_report')

  const before = translateCalls().length
  await view.search('user display name')
  await tick(10)
  assert.equal(translateCalls().length, before, '英文原文不需要翻译')
  const direct = view.item('translation-result')
  assert.equal(direct.props.title, 'userDisplayName')
  assert.equal(view.actions(direct).some((a) => a.props.title === '复制原文与译文'), false)
  view.unmount()
})

test('[故障注入] 读取翻译记录失败时显示失败原因，不影响翻译', async () => {
  installTranslator()
  host.ipc.translator_get_history = async () => {
    throw Object.assign(new Error('database is locked'), { code: 'DATABASE_LOCKED' })
  }
  const view = await mount(TranslatorCommand, host)
  await tick(10)
  const failed = view.item('history-failed')
  assert.match(failed.props.subtitle, /本地数据库正被占用/)
  await view.search('meeting')
  await waitTranslate()
  assert.equal(view.item('translation-result').props.title, '会议')
  view.unmount()

  // 无结构化错误码的纯英文错误：zh-CN 安全回退中文文案，en-US 透传原始错误
  host.ipc.translator_get_history = async () => {
    throw new Error('database is locked')
  }
  const zhView = await mount(TranslatorCommand, host)
  await tick(10)
  assert.equal(zhView.item('history-failed').props.subtitle, '读取翻译记录失败')
  zhView.unmount()

  host.setLocale('en-US')
  try {
    const enView = await mount(TranslatorCommand, host)
    await tick(10)
    assert.match(enView.item('history-failed').props.subtitle, /database is locked/)
    enView.unmount()
  } finally {
    host.setLocale('zh-CN')
  }
})

test('不在客户端里运行：只显示“需要在 ZTools 客户端中使用”，不显示示例译文或示例记录', async () => {
  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const view = await mount(TranslatorCommand, host)
    await tick(5)
    const items = view.items()
    assert.equal(items.length, 1)
    assert.equal(items[0].props.id, 'translator-client-required')
    assert.equal(items[0].props.title, '需要在 ZTools 客户端中使用')
    view.unmount()
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('在已有译文时可从顶栏开始划词，新译文写入历史且不重复发翻译请求', async () => {
  installTranslator()
  host.ipc.translator_translate_selected = async (params) => {
    assert.equal(params.interactive, true)
    return {
      originalText: 'pull request',
      translatedText: '拉取请求',
      sourceLanguage: 'en',
      targetLanguage: 'zh-CN',
      engine: 'offline'
    }
  }
  const view = await mount(TranslatorCommand, host)
  await view.search('meeting')
  await waitTranslate()

  const pickBtn = view.tree().props.filterBar.props.actions.find((a) => a.id === 'start-selection-btn')
  assert.ok(pickBtn, '顶栏必须提供「开始划词」按钮')
  assert.equal(pickBtn.label, '开始划词')
  assert.equal(pickBtn.style, 'primary')

  await pickBtn.onAction()
  await tick(10)

  assert.equal(view.tree().props.searchText, 'pull request')
  assert.equal(view.item('translation-result').props.title, '拉取请求')
  assert.deepEqual(translateCalls().map(([, p]) => p.text), ['meeting'])
  assert.equal(view.items().some((i) => i.props.title === '拉取请求' && i.props.id.startsWith('hist-')), true)
  view.unmount()
})

test('[异常与取消] 「开始划词」取消时静默恢复；超时/不支持/报错时给出明确提示且不伪造译文', async () => {
  installTranslator()
  const view = await mount(TranslatorCommand, host)
  const pick = () => view.run(view.item('translation-empty'), '开始划词')

  // 1) Esc / 右键主动取消：静默恢复，不弹错误 Toast
  host.ipc.translator_translate_selected = async () => ({ canceled: true, reason: 'escape' })
  const toastCountBefore = host.toasts.length
  await pick()
  await tick(5)
  assert.equal(host.toasts.length, toastCountBefore)
  assert.equal(view.tree().props.isLoading, false)

  // 2) 等待超时：明确提示超时
  host.ipc.translator_translate_selected = async () => ({ canceled: true, reason: 'timeout' })
  await pick()
  await tick(5)
  assert.equal(host.lastToast().title, '等待划词超时')

  // 3) 平台不支持：提示不支持
  host.ipc.translator_translate_selected = async () => ({ canceled: true, reason: 'unsupported', message: '当前平台暂不支持' })
  await pick()
  await tick(5)
  assert.equal(host.lastToast().title, '当前平台暂不支持交互式划词')

  // 4) IPC 报错：弹出失败提示，不伪造结果
  host.ipc.translator_translate_selected = async () => {
    throw Object.assign(new Error('sidecar unavailable'), { code: 'INTERNAL_ERROR' })
  }
  await pick()
  await tick(5)
  assert.equal(host.lastToast().title, '未检测到外部选中文本')
  assert.throws(() => view.item('translation-result'))
  view.unmount()
})

test('引擎切换下拉框：在空态、结果态、失败态持续可见；切换后同步宿主配置并重译当前文本（含 en-US 本地化）', async () => {
  installTranslator()
  let currentMode = 'auto'
  host.ipc.translator_get_config = async () => ({ mode: currentMode })
  host.ipc.translator_set_config = async ({ mode }) => {
    currentMode = mode
    return { mode: currentMode }
  }

  const view = await mount(TranslatorCommand, host)
  await tick(10)

  // 空态切换引擎不触发翻译，summaryIdle 动态反映当前模式
  const accessory = () => view.tree().props.searchBarAccessory
  assert.equal(accessory().type, 'List.Dropdown')
  await accessory().props.onChange('online')
  await tick(10)

  assert.equal(currentMode, 'online')
  assert.equal(accessory().props.value, 'online')
  assert.match(view.tree().props.filterBar.props.summaryText, /在线/)
  assert.equal(host.lastToast().title, '已切换翻译模式：在线')
  assert.equal(translateCalls().length, 0)

  // 有输入文本时切换引擎：先落盘模式，再重新翻译，结果态与失败态均保留下拉框与 ActionPanel
  await view.search('meeting')
  await waitTranslate()
  assert.equal(accessory().type, 'List.Dropdown')
  assert.ok(view.actions(view.item('translation-result')).length > 0)

  const callsBefore = translateCalls().length
  await accessory().props.onChange('ai')
  await tick(10)
  assert.equal(currentMode, 'ai')
  assert.equal(accessory().props.value, 'ai')
  assert.equal(host.lastToast().title, '已切换翻译模式：AI')
  assert.equal(translateCalls().length, callsBefore + 1)

  const setIdx = host.ipcCalls.findLastIndex(([m, p]) => m === 'translator_set_config' && p?.mode === 'ai')
  const transIdx = host.ipcCalls.findLastIndex(([m]) => m === 'translator_translate')
  assert.ok(setIdx >= 0 && transIdx > setIdx, 'translator_set_config 必须在重译前完成')

  // 失败态仍保留 searchBarAccessory 与 ActionPanel
  await view.search('unknown-failure-input')
  await waitTranslate()
  const failed = view.item('translation-failed')
  assert.equal(accessory().type, 'List.Dropdown')
  assert.deepEqual(view.actions(failed).map((a) => a.props.title), ['重新翻译', '复制原文'])

  // en-US 语言下零中文且无彩色 Emoji，summaryIdle 反映当前模式
  await view.search('')
  await tick(5)
  host.setLocale('en-US')
  try {
    await tick(5)
    const enTree = view.tree()
    assert.equal(enTree.props.searchBarAccessory.type, 'List.Dropdown')
    assert.deepEqual(
      enTree.props.searchBarAccessory.children.map((c) => c.props.title),
      ['Auto', 'Online', 'AI', 'Offline']
    )
    assert.match(enTree.props.filterBar.props.summaryText, /\(AI\)/)
    assert.match(view.item('translation-empty').props.subtitle, /Enter to translate the clipboard/)
    assert.deepEqual(view.actions(view.item('translation-empty')).slice(0, 2).map((a) => a.props.title), ['Translate Clipboard', 'Pick Text'])
    assert.equal(/[\u4e00-\u9fa5]/.test(enTree.props.filterBar.props.summaryText), false)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)
  } finally {
    host.setLocale('zh-CN')
  }
  view.unmount()
})
