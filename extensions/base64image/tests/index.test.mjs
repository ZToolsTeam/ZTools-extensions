import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Base64ImageCommand from '../dist/index.js'
import {
  parseBase64Image,
  encodeSvgOrTextToBase64,
  toUrlSafeBase64,
  normalizeBase64Input,
  parseImageDimensions,
  base64ToBytes,
  SAMPLE_PNG_DATA_URI,
  SAMPLE_SVG
} from '../dist/logic.js'

const host = createHost()
const views = []

test.beforeEach(() => {
  host.reset()
  host.ipc.clipboard_read_files = async () => ({ files: [] })
  host.ipc.clipboard_read_image = async () => ({ image: '' })
})

test.afterEach(() => {
  views.splice(0).forEach((v) => v.unmount())
})

async function openView() {
  const view = await mount(Base64ImageCommand)
  views.push(view)
  return view
}

test('纯函数：PNG 尺寸、膨胀比、URL-Safe 双向互转与异常输入拦截', () => {
  const parsed = parseBase64Image(SAMPLE_PNG_DATA_URI)
  assert.equal(parsed.valid, true)
  assert.equal(parsed.format, 'png')
  assert.equal(parsed.width, 1)
  assert.equal(parsed.height, 1)
  assert.equal(parsed.dimensionsText, '1 × 1 px')
  assert.ok(parsed.expansionRatio > 1.3)
  assert.match(parsed.expansionPercent, /^\+3\d\.\d%$/)
  assert.match(parsed.cssBackground, /^background-image: url\('data:image\/png;base64,/)
  assert.equal(parsed.urlSafeBase64, toUrlSafeBase64(parsed.encoded))
  assert.ok(!/[+/=]/.test(parsed.urlSafeBase64))

  // URL-Safe Base64 反向解码同样识别为合法 PNG
  const fromUrlSafe = parseBase64Image(parsed.urlSafeBase64)
  assert.equal(fromUrlSafe.valid, true)
  assert.equal(fromUrlSafe.format, 'png')
  assert.equal(fromUrlSafe.encoded, parsed.encoded)

  // GIF 与 BMP 头尺寸解析
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00])
  assert.deepEqual(parseImageDimensions(gifBytes, 'gif'), { width: 320, height: 240 })

  // SVG 编码含 UTF-8 Data URI 与尺寸解析
  const svgRes = encodeSvgOrTextToBase64(SAMPLE_SVG)
  assert.equal(svgRes.valid, true)
  assert.equal(svgRes.format, 'svg')
  assert.equal(svgRes.width, 100)
  assert.equal(svgRes.height, 100)
  assert.match(svgRes.svgUtf8DataUri, /^data:image\/svg\+xml;utf8,/)
  assert.ok(svgRes.formattedSvgUtf8Size)

  // 非法输入拦截
  assert.equal(parseBase64Image('').valid, false)
  assert.equal(parseBase64Image('你好世界').valid, false)
  assert.equal(parseBase64Image('data:text/plain;base64,SGVsbG8=').valid, false)
  assert.equal(normalizeBase64Input('abc+def-ghi'), null)
  assert.equal(parseBase64Image('SGVsbG8=').valid, false)

  // 字节头边界检查
  const pngBytes = base64ToBytes(parsed.encoded)
  assert.deepEqual(parseImageDimensions(pngBytes, 'png'), { width: 1, height: 1 })
})

test('界面集成：单行 filterBar 常驻入口、CSS 与 URL-Safe 复制、Detail 预览与膨胀比', async () => {
  const view = await openView()
  const initialFilterBar = view.tree().props.filterBar
  assert.ok(initialFilterBar)
  assert.deepEqual(
    initialFilterBar.actions.map((a) => a.title),
    ['选择图片', '读取剪贴板']
  )

  // 输入 PNG Data URL
  await view.search(SAMPLE_PNG_DATA_URI)
  const tree = view.tree()
  assert.equal(tree.props.isShowingDetail, true)
  assert.match(tree.props.filterBar.summaryText, /PNG/)
  assert.match(tree.props.filterBar.summaryText, /1 × 1 px/)
  assert.match(tree.props.filterBar.summaryText, /\+3\d\.\d%/)

  // 校验 CSS background-image 与 URL-Safe Base64 导出项及复制行为
  const cssItem = view.item('export-css')
  assert.equal(cssItem.props.title, 'CSS background-image')
  await view.run(cssItem, '复制 CSS background-image')
  assert.match(host.clipboard.text, /^background-image: url\('data:image\/png;base64,/)

  const urlSafeItem = view.item('export-urlsafe-base64')
  assert.equal(urlSafeItem.props.title, 'URL-Safe Base64')
  await view.run(urlSafeItem, '复制 URL-Safe Base64')
  assert.ok(host.clipboard.text.length > 0)
  assert.ok(!/[+/=]/.test(host.clipboard.text))

  // 校验右侧 Detail 包含真实图片预览与体积膨胀比
  const detailMd = cssItem.props.detail.props.markdown
  assert.match(detailMd, /!\[preview\]\(data:image\/png;base64,/)
  assert.match(detailMd, /像素尺寸：1 × 1 px/)
  assert.match(detailMd, /体积膨胀比：\d+\.\d{2}×（\+3\d\.\d%）/)
})

test('界面集成：filterBar 点击读取剪贴板可解析 SVG 并展示 UTF-8 优化项，空剪贴板正确报错', async () => {
  const view = await openView()
  const readClipboardBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'read-clipboard')
  assert.ok(readClipboardBtn)

  // 空剪贴板时提示失败
  await readClipboardBtn.onAction()
  await tick()
  assert.equal(host.lastToast().title, '剪贴板里没有图片或文字')

  // 写入 SVG 源码至剪贴板并点击读取
  host.clipboard.text = SAMPLE_SVG
  await readClipboardBtn.onAction()
  await tick()

  const svgUtf8Item = view.item('export-svg-utf8')
  await view.run(svgUtf8Item, '复制 SVG UTF-8 Data URL')
  assert.match(host.clipboard.text, /^data:image\/svg\+xml;utf8,/)
  assert.match(svgUtf8Item.props.detail.props.markdown, /SVG UTF-8 体积：/)
})

test('界面集成：载入图片后在搜索框输入短过滤词（如 css）只筛选导出项而不清空已载入图片', async () => {
  const view = await openView()
  // 通过示例入口载入图片（loaded 状态）
  await view.run(view.item('start-sample'), '载入示例')
  assert.equal(view.tree().props.isShowingDetail, true)
  assert.ok(view.items().length >= 7)

  // 输入短关键词 css，应仅保留 export-css，不清空图片也不报错
  await view.search('css')
  assert.equal(view.tree().props.isShowingDetail, true)
  assert.deepEqual(
    view.items().map((i) => i.props.id),
    ['export-css']
  )

  // 清空搜索词后恢复全部导出项
  await view.search('')
  assert.ok(view.items().length >= 7)

  // 通过粘贴 Data URL 载入后输入 html 同样只筛选导出项
  await view.search(SAMPLE_PNG_DATA_URI)
  await view.search('html')
  assert.deepEqual(
    view.items().map((i) => i.props.id),
    ['export-html']
  )
})
