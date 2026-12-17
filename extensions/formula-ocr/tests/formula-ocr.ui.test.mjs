// 界面集成测试：覆盖 modelView 顶栏与 List.actions（未下载/下载中/下载失败/状态查询失败/非客户端）以及 ready 态 EmptyView（空闲态 vs 搜索无匹配）
import test from 'node:test'
import assert from 'node:assert/strict'
import { Cache } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import FormulaCommand from '../dist/index.js'

const host = createHost()
const cache = new Cache({ namespace: '@raycast/utils.useCachedPromise' })
const views = []
const savedElectron = () => globalThis.__ztoolsElectron

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u

test.beforeEach(() => {
  host.reset()
  cache.clear()
})

test.afterEach(() => {
  while (views.length > 0) {
    views.pop().unmount()
  }
})

async function openFormula() {
  const view = await mount(FormulaCommand, host)
  views.push(view)
  await tick(10)
  return view
}

test('modelView 各状态展示顶栏 filterBar（≤2 动作）与 List.actions，并真实触发宿主调用', async () => {
  // 1. missing -> 下载模型
  let currentState = { ok: true, state: 'missing', totalBytes: 80 * 1024 * 1024 }
  host.ipc.formula_ocr = async (params) => {
    if (params.action === 'modelStatus') return currentState
    if (params.action === 'downloadModel') {
      currentState = { ok: true, state: 'downloading', receivedBytes: 20 * 1024 * 1024, totalBytes: 80 * 1024 * 1024 }
      return currentState
    }
    if (params.action === 'cancelDownload') {
      currentState = { ok: true, state: 'missing', totalBytes: 80 * 1024 * 1024 }
      return currentState
    }
    return { ok: false, error: 'unexpected' }
  }

  const v1 = await openFormula()
  const fbMissing = v1.tree().props.filterBar
  assert.ok(fbMissing && typeof fbMissing.summaryText === 'string' && fbMissing.summaryText.length > 0)
  assert.equal(fbMissing.actions.length, 1)
  assert.equal(fbMissing.actions[0].title, '下载模型')
  assert.deepEqual(v1.actions().map(a => a.props.title), ['下载模型'])

  // 顶栏点击下载 -> 转入 downloading 状态，顶栏与 List.actions 切换为取消下载
  fbMissing.actions[0].onAction()
  await tick(10)
  const fbDownloading = v1.tree().props.filterBar
  assert.match(fbDownloading.summaryText, /25%/)
  assert.equal(fbDownloading.actions.length, 1)
  assert.equal(fbDownloading.actions[0].title, '取消下载')
  assert.deepEqual(v1.actions().map(a => a.props.title), ['取消下载'])

  // 通过 List.actions 取消下载 -> 回到 missing
  await v1.run(null, '取消下载')
  await tick(10)
  assert.equal(v1.tree().props.filterBar.actions[0].title, '下载模型')

  // 2. failed -> 重新下载
  currentState = { ok: true, state: 'failed', error: '网络超时', totalBytes: 80 * 1024 * 1024 }
  const v2 = await openFormula()
  const fbFailed = v2.tree().props.filterBar
  assert.ok(fbFailed.summaryText.length > 0)
  assert.equal(fbFailed.actions.length, 1)
  assert.equal(fbFailed.actions[0].title, '重新下载')
  assert.deepEqual(v2.actions().map(a => a.props.title), ['重新下载'])
  fbFailed.actions[0].onAction()
  await tick(10)
  assert.ok(host.ipcCalls.some(([m, p]) => m === 'formula_ocr' && p.action === 'downloadModel'))

  // 3. modelError -> 重试
  let statusChecks = 0
  host.ipc.formula_ocr = async (params) => {
    if (params.action === 'modelStatus') {
      statusChecks += 1
      if (statusChecks === 1) throw new Error('模型服务异常')
      return { ok: true, state: 'ready', totalBytes: 80 * 1024 * 1024 }
    }
    return { ok: true }
  }
  const v3 = await openFormula()
  const fbErr = v3.tree().props.filterBar
  assert.equal(fbErr.summaryText, '公式识别不可用')
  assert.equal(fbErr.actions.length, 1)
  assert.equal(fbErr.actions[0].title, '重试')
  assert.deepEqual(v3.actions().map(a => a.props.title), ['重试'])
  fbErr.actions[0].onAction()
  await tick(10)
  assert.equal(statusChecks, 2)
  assert.equal(v3.emptyView().props.title, '尚未识别公式')

  // 4. 非客户端环境 -> 提示且不报错，顶栏动作数为 0（≤2）
  const prevElectron = savedElectron()
  globalThis.__ztoolsElectron = undefined
  try {
    const v4 = await openFormula()
    const fbNoClient = v4.tree().props.filterBar
    assert.equal(fbNoClient.summaryText, '需要在 ZTools 客户端中使用')
    assert.equal(fbNoClient.actions.length, 0)
  } finally {
    globalThis.__ztoolsElectron = prevElectron
  }
})

test('ready 态列表为空时渲染 List.EmptyView，区分空闲态与搜索无匹配且零彩色 Emoji', async () => {
  host.ipc.formula_ocr = async (params) => {
    if (params.action === 'modelStatus') {
      return { ok: true, state: 'ready', totalBytes: 80 * 1024 * 1024 }
    }
    if (params.action === 'recognizeClipboard') {
      return { ok: true, latex: '\\frac{a}{b}', lowConfidence: false }
    }
    return { ok: false, error: 'unexpected' }
  }

  const view = await openFormula()
  assert.equal(view.items().length, 0)
  const idleEmpty = view.emptyView()
  assert.ok(idleEmpty, '空闲态必须渲染 List.EmptyView')
  assert.equal(idleEmpty.props.title, '尚未识别公式')
  assert.match(idleEmpty.props.description, /截图识别/)
  assert.equal(EMOJI_RE.test(idleEmpty.props.title + idleEmpty.props.description), false)
  assert.equal(view.tree().props.filterBar.actions.length, 2)

  // 识别一条剪贴板公式后，EmptyView 消失，列表显示结果
  await view.run(null, '识别剪贴板图片')
  await tick(10)
  assert.equal(view.items().length, 1)
  assert.equal(view.emptyView(), null)

  // 输入不匹配的搜索词后，展示「搜索无匹配」EmptyView（与空闲态明显区分）
  await view.search('nonexistent-formula-xyz')
  assert.equal(view.items().length, 0)
  const noMatchEmpty = view.emptyView()
  assert.ok(noMatchEmpty, '搜索无匹配时必须渲染 List.EmptyView')
  assert.equal(noMatchEmpty.props.title, '没有匹配的识别结果')
  assert.match(noMatchEmpty.props.description, /1 条结果/)
  assert.equal(EMOJI_RE.test(noMatchEmpty.props.title + noMatchEmpty.props.description), false)

  // 清空搜索词后恢复展示条目
  await view.search('')
  assert.equal(view.items().length, 1)
  assert.equal(view.emptyView(), null)

  // 英文 locale 下 EmptyView 文案正确本地化且零 Emoji
  host.setLocale('en-US')
  await view.search('unmatched-term')
  const enNoMatch = view.emptyView()
  assert.equal(enNoMatch.props.title, 'No matching results')
  assert.match(enNoMatch.props.description, /1 result\b/)
  assert.equal(EMOJI_RE.test(enNoMatch.props.title + enNoMatch.props.description), false)
})
