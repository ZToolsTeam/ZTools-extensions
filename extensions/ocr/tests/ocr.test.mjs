import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import OcrCommand, {
  OCR_IMPORT_EXTENSIONS,
  countLines,
  mergeOcrParagraphs
} from '../dist/index.js'

const host = createHost()
test.beforeEach(() => host.reset())

test('OCR_IMPORT_EXTENSIONS 补齐 .heic 与 .tif，与客户端支持格式一致', () => {
  assert.ok(OCR_IMPORT_EXTENSIONS.includes('.heic'))
  assert.ok(OCR_IMPORT_EXTENSIONS.includes('.tif'))
  assert.ok(OCR_IMPORT_EXTENSIONS.includes('.tiff'))
})

test('mergeOcrParagraphs 智能合并中文/英文/断词连字符并保留空行分段', () => {
  assert.equal(mergeOcrParagraphs(''), '')
  assert.equal(mergeOcrParagraphs('   \n\n  '), '')
  assert.equal(
    mergeOcrParagraphs('本次重构将所有鉴权逻辑\n统一收口至网关层，\n取消散落兜底。\n\nNext step: run integra-\ntion tests before\nreleasing v2.4.'),
    '本次重构将所有鉴权逻辑统一收口至网关层，取消散落兜底。\n\nNext step: run integration tests before releasing v2.4.'
  )
  assert.equal(countLines('第一行\n第二行\n第三行'), 3)
  assert.equal(countLines(''), 0)
})

test('[集成] 顶栏收敛为截屏识别与选择图片两入口，读取剪贴板位于动作面板，右栏展示完整文本并支持合并段落与原文断行切换', async () => {
  host.ipc.image_ocr = async ({ action }) => {
    if (action === 'recognizeClipboard') {
      return {
        ok: true,
        text: '第一行中文段落\n第二行紧接着合并。\n\nHello\nworld!'
      }
    }
    return { ok: false, error: 'unexpected action' }
  }

  const view = await mount(OcrCommand)
  try {
    const barActions = view.tree().props.filterBar?.actions ?? []
    assert.equal(barActions.length, 2, `顶栏应收敛为 2 个入口: ${barActions.map((a) => a.id).join(', ')}`)
    assert.deepEqual(barActions.map((a) => a.id), ['ocr-region', 'ocr-add'])
    const barTitles = barActions.map((a) => a.title)
    assert.ok(barTitles.includes('截屏识别'), `缺少截屏识别入口: ${barTitles.join(', ')}`)
    assert.ok(barTitles.includes('选择图片'), `缺少选择图片入口: ${barTitles.join(', ')}`)
    assert.ok(!barTitles.includes('读取剪贴板'), '读取剪贴板不应留在顶栏')

    // 空态应展示 List.EmptyView 并提示按 Enter 截屏与动作面板读取剪贴板
    assert.equal(view.items().length, 0)
    assert.ok(view.text().includes('开始离线文字识别'))
    assert.ok(view.text().includes('Enter'))
    assert.ok(view.text().includes('动作面板'))

    // 通过动作面板触发「读取剪贴板」
    await view.run(null, '读取剪贴板')
    await tick(10)

    const items = view.items()
    assert.equal(items.length, 1)
    const entry = items[0]
    const rawDetail = entry.props.detail.props.markdown
    assert.ok(rawDetail.includes('第一行中文段落\n第二行紧接着合并。'))
    assert.ok(rawDetail.includes('Hello\nworld!'))

    // 切换为合并段落
    await view.run(entry, '切换为合并段落')
    await tick(5)

    const mergedItem = view.items()[0]
    const mergedDetail = mergedItem.props.detail.props.markdown
    assert.ok(mergedDetail.includes('第一行中文段落第二行紧接着合并。'))
    assert.ok(mergedDetail.includes('Hello world!'))

    // 主动作复制合并后文本
    const actions = view.actions(mergedItem)
    assert.equal(actions[0].props.title, '复制合并段落')
    assert.equal(actions[0].props.content, '第一行中文段落第二行紧接着合并。\n\nHello world!')

    // 再切回原文断行
    await view.run(mergedItem, '切换为原文断行')
    await tick(5)
    assert.ok(view.items()[0].props.detail.props.markdown.includes('第一行中文段落\n第二行紧接着合并。'))

    // 清空识别结果，恢复空态
    await view.run(view.items()[0], '清空识别结果')
    await tick(5)
    assert.equal(view.items().length, 0)
  } finally {
    view.unmount()
  }
})

test('[故障注入] 读取剪贴板无图片时如实提示失败且不写入空条目', async () => {
  host.ipc.image_ocr = async () => ({ ok: false, errorCode: 'CLIPBOARD_NO_IMAGE', error: '剪贴板里没有图片' })
  const view = await mount(OcrCommand)
  try {
    await view.run(null, '读取剪贴板')
    await tick(10)
    assert.equal(view.items().length, 0)
    assert.match(String(host.lastToast()?.title), /剪贴板里没有图片/)
  } finally {
    view.unmount()
  }
})
