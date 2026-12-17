import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import { getDeclarativeBridge } from '@ztools/declarative-ui'
import Command, {
  buildPreviewSvgDataUri,
  deriveComponentName,
  optimizeSvgSource,
  renderSvgToPng,
  roundPathData
} from '../dist/index.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'
const XLINK_NS = 'http://www.w3.org/1999/xlink'
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/'

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    if (ent === 'amp') return '&'
    if (ent === 'lt') return '<'
    if (ent === 'gt') return '>'
    if (ent === 'quot') return '"'
    if (ent === 'apos') return "'"
    if (ent.startsWith('#x')) return String.fromCodePoint(parseInt(ent.slice(2), 16))
    if (ent.startsWith('#')) return String.fromCodePoint(parseInt(ent.slice(1), 10))
    return m
  })
}

/**
 * 轻量 XML DOMParser（仅用于纯 Node 无 jsdom 环境的回归测试，真实 XML 节点/属性/命名空间/注释/PI 解析）
 */
class MiniDOMParser {
  parseFromString(source) {
    const makeParserError = (msg) => {
      const errEl = {
        nodeType: 1,
        localName: 'parsererror',
        tagName: 'parsererror',
        namespaceURI: 'http://www.mozilla.org/newlayout/xml/parsererror.xml',
        attributes: [],
        childNodes: [{ nodeType: 3, nodeValue: msg }]
      }
      return {
        documentElement: errEl,
        childNodes: [errEl],
        getElementsByTagNameNS: (_ns, name) => (name === 'parsererror' ? [errEl] : [])
      }
    }

    let i = 0
    const len = source.length
    const topNodes = []
    const stack = []
    let root = null

    const createElement = (tagName, rawAttrs, parentNsMap) => {
      const nsMap = { ...parentNsMap }
      const attrs = []
      const seenNames = new Set()
      const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
      let consumed = 0
      let match
      const attrPairs = []
      while ((match = attrRe.exec(rawAttrs)) !== null) {
        const between = rawAttrs.slice(consumed, match.index)
        if (between.trim()) return { error: 'Malformed attribute syntax' }
        consumed = match.index + match[0].length
        const name = match[1]
        if (seenNames.has(name)) return { error: `Duplicate attribute ${name}` }
        seenNames.add(name)
        const val = decodeXmlEntities(match[2] !== undefined ? match[2] : match[3])
        attrPairs.push([name, val])
        if (name === 'xmlns') nsMap[''] = val
        else if (name.startsWith('xmlns:')) nsMap[name.slice(6)] = val
      }
      if (rawAttrs.slice(consumed).trim()) return { error: 'Trailing invalid attribute text' }

      for (const [name, value] of attrPairs) {
        let namespaceURI = null
        let localName = name
        if (name === 'xmlns' || name.startsWith('xmlns:')) {
          namespaceURI = XMLNS_NS
          localName = name === 'xmlns' ? 'xmlns' : name.slice(6)
        } else if (name.includes(':')) {
          const [prefix, local] = name.split(':', 2)
          localName = local
          if (prefix === 'xml') namespaceURI = XML_NS
          else if (prefix === 'xlink') namespaceURI = nsMap.xlink || XLINK_NS
          else namespaceURI = nsMap[prefix] || `urn:unknown:${prefix}`
        }
        attrs.push({ name, localName, value, namespaceURI })
      }

      let elNs = nsMap[''] || null
      let localName = tagName
      if (tagName.includes(':')) {
        const [prefix, local] = tagName.split(':', 2)
        localName = local
        elNs = nsMap[prefix] || null
      }

      // 模拟最小 SVGElement style CSSOM 供 readStyle 测试
      const styleAttr = attrs.find(a => a.name === 'style')?.value || ''
      const styleMap = new Map()
      if (styleAttr) {
        for (const decl of styleAttr.split(';')) {
          const m = decl.match(/^\s*([a-z-]+)\s*:\s*(.+?)\s*$/i)
          if (m && m[2] !== 'not-a-color') {
            styleMap.set(m[1].toLowerCase(), m[2].trim())
          }
        }
      }

      return {
        element: {
          nodeType: 1,
          tagName,
          localName,
          namespaceURI: elNs,
          attributes: attrs,
          childNodes: [],
          _nsMap: nsMap,
          style: {
            getPropertyValue: (k) => styleMap.get(k) || '',
            cssText: [...styleMap.entries()].map(([k, v]) => `${k}: ${v};`).join(' ')
          }
        }
      }
    }

    while (i < len) {
      if (source.startsWith('<!--', i)) {
        const end = source.indexOf('-->', i + 4)
        if (end < 0) return makeParserError('Unclosed comment')
        const node = { nodeType: 8, nodeValue: source.slice(i + 4, end) }
        if (stack.length) stack[stack.length - 1].childNodes.push(node)
        else topNodes.push(node)
        i = end + 3
        continue
      }
      if (source.startsWith('<?', i)) {
        const end = source.indexOf('?>', i + 2)
        if (end < 0) return makeParserError('Unclosed PI')
        const body = source.slice(i + 2, end).trim()
        const nodeName = body.split(/\s+/)[0] || ''
        const node = { nodeType: 7, nodeName, nodeValue: body }
        if (stack.length) stack[stack.length - 1].childNodes.push(node)
        else topNodes.push(node)
        i = end + 2
        continue
      }
      if (source[i] === '<') {
        if (source[i + 1] === '/') {
          const end = source.indexOf('>', i + 2)
          if (end < 0) return makeParserError('Unclosed closing tag')
          const closeName = source.slice(i + 2, end).trim()
          const open = stack.pop()
          if (!open || open.tagName !== closeName) return makeParserError(`Mismatched closing tag </${closeName}>`)
          i = end + 1
          continue
        }
        const end = source.indexOf('>', i + 1)
        if (end < 0) return makeParserError('Unclosed start tag')
        let inner = source.slice(i + 1, end)
        const selfClosing = inner.endsWith('/')
        if (selfClosing) inner = inner.slice(0, -1)
        const nameMatch = inner.match(/^([A-Za-z_][\w:.-]*)([\s\S]*)$/)
        if (!nameMatch) return makeParserError('Invalid tag name')
        const tagName = nameMatch[1]
        const rawAttrs = nameMatch[2]
        const parentNs = stack.length ? stack[stack.length - 1]._nsMap : {}
        const built = createElement(tagName, rawAttrs, parentNs)
        if (built.error) return makeParserError(built.error)
        const el = built.element
        if (stack.length) {
          stack[stack.length - 1].childNodes.push(el)
        } else {
          if (root) return makeParserError('Multiple root elements')
          root = el
          topNodes.push(el)
        }
        if (!selfClosing) stack.push(el)
        i = end + 1
        continue
      }
      const nextTag = source.indexOf('<', i)
      const rawText = nextTag < 0 ? source.slice(i) : source.slice(i, nextTag)
      i = nextTag < 0 ? len : nextTag
      if (!stack.length) {
        if (rawText.trim()) return makeParserError('Unexpected text outside root')
        continue
      }
      if (/&[A-Za-z_][\w.-]*;/.test(rawText.replace(/&(amp|lt|gt|quot|apos);/g, ''))) {
        return makeParserError('Unknown XML entity')
      }
      stack[stack.length - 1].childNodes.push({ nodeType: 3, nodeValue: decodeXmlEntities(rawText) })
    }

    if (stack.length || !root) return makeParserError('Incomplete XML document')
    const hasParserError = (el) => {
      if (el.localName === 'parsererror') return true
      return el.childNodes.some(c => c.nodeType === 1 && hasParserError(c))
    }
    return {
      documentElement: root,
      childNodes: topNodes,
      getElementsByTagNameNS: (_ns, name) => (name === 'parsererror' && hasParserError(root) ? [root] : [])
    }
  }
}

globalThis.DOMParser = MiniDOMParser

const host = createHost()
const views = []

test.afterEach(() => {
  views.splice(0).forEach(view => view.unmount())
  host.reset()
  delete globalThis.__ztoolsElectron
  delete globalThis.window
  delete globalThis.Image
  delete globalThis.OffscreenCanvas
})

test('roundPathData 精确收敛浮点并保护 A/a 弧线标志位', () => {
  const simple = roundPathData('M 1.23456 2.34567 L 4.000 -5.6789 Z', 2)
  assert.equal(simple.value, 'M1.23 2.35L4-5.68Z')
  assert.equal(simple.rounded, 4)

  const arc = roundPathData('M10 10 a10.123 10.456 0 015.678 5.432', 2)
  assert.equal(arc.value, 'M10 10a10.12 10.46 0 0 1 5.68 5.43')
  assert.equal(arc.rounded, 4)
})

test('真实 SVGO 级压缩：移除注释/metadata/空组/默认属性/多余xmlns/空白并收敛路径精度', () => {
  const messySvg = `<?xml version="1.0" encoding="UTF-8"?>
  <!-- Exported from Design Tool -->
  <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" x="0" y="0" viewBox="0 0 24.000 24.000">
    <metadata><rdf>editor-info</rdf></metadata>
    <defs></defs>
    <g>
      <g></g>
    </g>
    <g stroke-width="2">
      <path d="M1.23456 2.34567 L20.000 20.999 Z" fill="#112233" fill-opacity="1" stroke-opacity="1" opacity="1" stroke-width="1" stroke-linecap="butt" stroke-linejoin="miter" stroke-miterlimit="4" fill-rule="nonzero" />
    </g>
    <path d="M0.000 0.000 L12.3456 12.6789" stroke="#ff0000" stroke-width="1" fill-opacity="1" />
  </svg>`

  const result = optimizeSvgSource(messySvg, { floatPrecision: 2 })
  assert.doesNotMatch(result.optimizedSvg, /Exported from Design Tool|metadata|xmlns:xlink|version=|fill-opacity|stroke-opacity|opacity="1"|stroke-linecap|stroke-linejoin|stroke-miterlimit|fill-rule|<defs|<g><\/g>/)
  // 继承保护：父级 <g stroke-width="2"> 内的子 path 显式 stroke-width="1" 必须保留！
  assert.match(result.optimizedSvg, /<g stroke-width="2"><path d="M1\.23 2\.35L20 21Z" fill="#112233" stroke-width="1"\/>/)
  // 非继承下的默认 stroke-width="1" 应被清理
  assert.match(result.optimizedSvg, /<path d="M0 0L12\.35 12\.68" stroke="#ff0000"\/>/)
  assert.ok(result.metrics.savedBytes > 0)
  assert.ok(result.metrics.savedPercentage > 30)
  assert.equal(result.metrics.viewBox, '0 0 24 24')
  assert.equal(result.metrics.width, 24)
  assert.equal(result.metrics.height, 24)
  assert.equal(result.metrics.pathCount, 2)
  assert.equal(result.metrics.stats.removedComments, 1)
  assert.equal(result.metrics.stats.removedMetadata, 1)
  assert.ok(result.metrics.stats.removedEmptyGroups >= 3)
  assert.ok(result.metrics.stats.removedDefaultAttrs >= 8)
  assert.ok(result.metrics.stats.removedUnusedXmlns >= 1)
  assert.ok(result.metrics.stats.roundedNumbers >= 6)

  // 验证保留原始精度选项
  const rawPrec = optimizeSvgSource(messySvg, { floatPrecision: null })
  assert.match(rawPrec.optimizedSvg, /M1\.23456 2\.34567/)
})

test('currentColor 开关与 React 标准 JSX / 组件名推导', () => {
  assert.equal(deriveComponentName('arrow-left.svg'), 'ArrowLeft')
  assert.equal(deriveComponentName('24-home_icon.svg'), 'Icon24HomeIcon')
  assert.equal(deriveComponentName(''), 'SvgIcon')

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><path fill="#111" stroke="none" d="M0 0h10"/><circle cx="5" cy="5" r="2" fill="url(#g)" stroke="#222"/></svg>'
  const result = optimizeSvgSource(svg, { useCurrentColor: true, componentName: 'arrow-left.svg' })

  assert.equal(result.componentName, 'ArrowLeft')
  assert.match(result.optimizedSvg, /fill="currentColor"/)
  assert.match(result.optimizedSvg, /stroke="none"/)
  assert.match(result.optimizedSvg, /fill="url\(#g\)"/)
  assert.match(result.optimizedSvg, /stroke="currentColor"/)
  assert.equal(result.metrics.stats.currentColorReplacements, 2)

  // React TSX 必须使用标准 JSX 而非 React.createElement
  assert.match(result.reactTsxCode, /export function ArrowLeft\(props: React\.SVGProps<SVGSVGElement>\)/)
  assert.match(result.reactTsxCode, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24" \{\.\.\.props\}>/)
  assert.doesNotMatch(result.reactTsxCode, /React\.createElement/)
})

test('安全净化：拒绝 DTD/畸形 XML/循环引用，移除脚本与外链', () => {
  assert.throws(() => optimizeSvgSource(''), /EMPTY_SVG_INPUT/)
  assert.throws(() => optimizeSvgSource('<!DOCTYPE svg><svg/>'), /UNSUPPORTED_DTD/)
  assert.throws(() => optimizeSvgSource('<svg><g></svg>'), /INVALID_SVG_DOCUMENT/)
  assert.throws(() => optimizeSvgSource('<svg xmlns="http://www.w3.org/2000/svg"><g id="a"><use href="#a"/></g></svg>'), /CYCLIC_SVG_REFERENCE/)
  assert.throws(() => optimizeSvgSource('<svg xmlns="http://www.w3.org/2000/svg"><use href="#missing"/></svg>'), /MISSING_SVG_REFERENCE/)

  const dirty = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><foreignObject/><path onload="alert(1)" d="M0 0h4"/></svg>'
  const res = optimizeSvgSource(dirty)
  assert.doesNotMatch(res.optimizedSvg, /script|foreignObject|onload/)
  assert.ok(res.metrics.removedItems >= 3)
  assert.ok(res.warnings.length >= 2)
})

test('buildPreviewSvgDataUri 支持棋盘格 / 浅色底 / 深色底三种安全背景', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>'
  const checker = Buffer.from(buildPreviewSvgDataUri(svg, 24, 24, 'checkerboard').split(',')[1], 'base64').toString('utf8')
  const light = Buffer.from(buildPreviewSvgDataUri(svg, 24, 24, 'light').split(',')[1], 'base64').toString('utf8')
  const dark = Buffer.from(buildPreviewSvgDataUri(svg, 24, 24, 'dark').split(',')[1], 'base64').toString('utf8')

  assert.match(checker, /<pattern id="__ztools_svg_checker__"/)
  assert.match(light, /fill="rgb\(255, 255, 255\)"/)
  assert.match(dark, /fill="rgb\(24, 24, 27\)"/)
})

test('renderSvgToPng：无 Canvas 环境诚实抛错；有 Canvas 时按 1x/2x/3x 真实渲染', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>'
  await assert.rejects(() => renderSvgToPng(svg, 24, 24, 2), /PNG_RENDERER_UNAVAILABLE/)
  await assert.rejects(() => renderSvgToPng(svg, 5000, 5000, 1), /PNG_INVALID_SIZE/)

  // 模拟浏览器渲染进程 Image + Canvas
  const drawCalls = []
  globalThis.Image = class FakeImage {
    set src(val) {
      this._src = val
      queueMicrotask(() => {
        if (typeof this.onload === 'function') this.onload()
      })
    }
    get src() { return this._src }
  }
  // 最小合法 1x1 透明 PNG base64
  const validPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  const validPngBytes = Buffer.from(validPngBase64, 'base64')
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(width, height) {
      this.width = width
      this.height = height
    }
    getContext(type) {
      assert.equal(type, '2d')
      return {
        clearRect(x, y, w, h) { drawCalls.push({ op: 'clear', x, y, w, h }) },
        drawImage(_img, x, y, w, h) { drawCalls.push({ op: 'draw', x, y, w, h }) }
      }
    }
    async convertToBlob({ type }) {
      assert.equal(type, 'image/png')
      return {
        arrayBuffer: async () => validPngBytes.buffer.slice(validPngBytes.byteOffset, validPngBytes.byteOffset + validPngBytes.byteLength)
      }
    }
  }

  const png2x = await renderSvgToPng(svg, 24, 24, 2)
  assert.equal(png2x.width, 48)
  assert.equal(png2x.height, 48)
  assert.equal(png2x.scale, 2)
  assert.equal(png2x.base64, validPngBase64)
  assert.equal(png2x.dataUrl, `data:image/png;base64,${validPngBase64}`)
  assert.ok(png2x.bytes > 0)
  assert.deepEqual(drawCalls, [
    { op: 'clear', x: 0, y: 0, w: 48, h: 48 },
    { op: 'draw', x: 0, y: 0, w: 48, h: 48 }
  ])
})

test('声明式 UI 完整链路：常驻两按钮、动作面板编辑源码、背景切换、压缩参数、PNG 导出与文件另存为', async () => {
  const hostCalls = []
  globalThis.__ztoolsElectron = {
    transport: {
      methods: {
        window_show_save_dialog: async ({ params }) => {
          hostCalls.push({ method: 'window_show_save_dialog', params })
          return { success: true, data: { canceled: false, filePath: `E:\\tmp\\${params.defaultName}` } }
        },
        filesystem_write_file: async ({ params }) => {
          hostCalls.push({ method: 'filesystem_write_file', params })
          return { success: true, data: { written: true } }
        },
        clipboard_copy_image: async ({ params }) => {
          hostCalls.push({ method: 'clipboard_copy_image', params })
          return { success: true, data: { copied: true } }
        }
      }
    }
  }
  globalThis.Image = class FakeImage {
    set src(val) {
      this._src = val
      queueMicrotask(() => { if (typeof this.onload === 'function') this.onload() })
    }
  }
  const validPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  const validPngBytes = Buffer.from(validPngBase64, 'base64')
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(width, height) { this.width = width; this.height = height }
    getContext() { return { clearRect() {}, drawImage() {} } }
    async convertToBlob() {
      return {
        arrayBuffer: async () => validPngBytes.buffer.slice(validPngBytes.byteOffset, validPngBytes.byteOffset + validPngBytes.byteLength)
      }
    }
  }

  const view = await mount(Command)
  views.push(view)

  // 1. 空态：零假数据，顶栏收敛为 2 按钮 + 右上角背景切换 Dropdown，编辑源码保留在 List.actions
  assert.equal(view.items().length, 0)
  const emptyActions = view.tree().props.filterBar.actions.map(a => a.id)
  assert.deepEqual(emptyActions, ['pick-file', 'load-clipboard'])
  const listEditAction = view.actions(null).find(a => a.props.title === '编辑源码')
  assert.ok(listEditAction)
  assert.deepEqual(listEditAction.props.shortcut, { modifiers: ['ctrl'], key: 'enter' })
  assert.ok(view.tree().props.searchBarAccessory)

  // 2. 读取剪贴板载入真实 SVG
  host.clipboard.text = '<!-- comment --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><metadata>x</metadata><g></g><path fill="#333" fill-opacity="1" d="M1.23456 2.34567L10 10"/></svg>'
  await view.tree().props.filterBar.actions[1].onAction()
  await tick()
  assert.match(host.lastToast().title, /已载入并完成压缩/)

  // 载入后顶栏仍保留 2 个按钮（解决原“加载后选文件按钮消失”的 P1 问题）
  assert.deepEqual(view.tree().props.filterBar.actions.map(a => a.id), ['pick-file', 'load-clipboard'])
  assert.match(view.tree().props.filterBar.summaryText, /->.*-/)

  // 列表应含 5 个导出产物 + 3 个压缩参数
  const ids = view.items().map(i => i.props.id)
  assert.deepEqual(ids, ['svg', 'react', 'vue', 'uri', 'png', 'opt-precision', 'opt-current-color', 'opt-png-scale'])

  // 3. 切换背景 Dropdown：checkerboard -> dark
  const beforeMd = view.item('svg').props.detail.props.markdown
  await view.tree().props.searchBarAccessory.props.onChange('dark')
  await tick()
  const afterMd = view.item('svg').props.detail.props.markdown
  assert.notEqual(beforeMd, afterMd)
  const darkPreviewB64 = afterMd.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/)[1]
  assert.match(Buffer.from(darkPreviewB64, 'base64').toString('utf8'), /rgb\(24, 24, 27\)/)

  // 4. 开启 currentColor 参数
  await view.run(view.item('opt-current-color'), view.actions(view.item('opt-current-color'))[0].props.title)
  assert.match(view.item('svg').props.detail.props.markdown, /fill="currentColor"/)

  // 5. 另存为优化后 SVG 文件
  await view.run(view.item('svg'), '另存为文件…')
  assert.ok(hostCalls.some(c => c.method === 'filesystem_write_file' && c.params.encoding === 'utf8' && c.params.path.endsWith('.min.svg')))

  // 6. 复制 PNG 图片到剪贴板 & 另存为 PNG 文件
  await view.run(view.item('png'), '复制 PNG 图片 (2x)')
  assert.ok(hostCalls.some(c => c.method === 'clipboard_copy_image' && c.params.image.startsWith('data:image/png;base64,')))
  await view.run(view.item('png'), '另存为 PNG 文件 (2x)…')
  assert.ok(hostCalls.some(c => c.method === 'filesystem_write_file' && c.params.encoding === 'base64' && c.params.path.endsWith('@2x.png')))

  // 7. 编辑源码表单（经 List.actions 触发）：非法输入不覆盖旧结果，合法输入可修改组件名
  await view.run(null, '编辑源码')
  const form = await mountPushed(host)
  views.push(form)
  await form.fill('source', '<svg><bad></svg>')
  await form.run(null, '校验并压缩')
  assert.match(host.lastToast().title, /校验未通过/)
  await form.fill('componentName', 'BrandLogo')
  await form.fill('source', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>')
  await form.run(null, '校验并压缩')
  assert.match(view.item('react').props.detail.props.markdown, /export function BrandLogo/)
})

test('延迟剪贴板读取不能覆盖新编辑；卸载丢弃回包', async () => {
  const bridge = getDeclarativeBridge()
  const originalRead = bridge.readClipboardText
  let resolveClip
  try {
    bridge.readClipboardText = () => new Promise(done => { resolveClip = done })
    const view = await mount(Command)
    views.push(view)
    void view.tree().props.filterBar.actions[1].onAction()
    await view.run(null, '编辑源码')
    const form = await mountPushed(host)
    views.push(form)
    await form.fill('source', '<svg xmlns="http://www.w3.org/2000/svg"><text>新的编辑</text></svg>')
    await form.run(null, '校验并压缩')
    resolveClip('<svg xmlns="http://www.w3.org/2000/svg"><text>过期剪贴板</text></svg>')
    await tick()
    assert.match(view.item('svg').props.detail.props.markdown, /新的编辑/)
    assert.doesNotMatch(view.item('svg').props.detail.props.markdown, /过期剪贴板/)
  } finally {
    bridge.readClipboardText = originalRead
  }
})

test('挂载静默探测剪贴板 SVG：合法自动载入、异常/非 SVG 静默忽略、revision 守卫防迟到覆盖', async () => {
  // 1. 合法 SVG 在挂载时静默自动载入
  host.clipboard.text = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'
  const autoView = await mount(Command)
  views.push(autoView)
  await tick()
  assert.equal(autoView.items().length, 8)
  assert.match(autoView.item('svg').props.detail.props.markdown, /<circle cx="8" cy="8" r="6"\/>/)
  assert.equal(host.toasts.length, 0)

  // 2. 非 SVG / 畸形 SVG / 读取失败均静默吞错，保持空态且不弹失败 Toast
  host.clipboard.text = 'plain text without svg'
  const textView = await mount(Command)
  views.push(textView)
  await tick()
  assert.equal(textView.items().length, 0)
  assert.equal(host.toasts.length, 0)

  host.clipboard.text = '<svg><broken></svg>'
  const brokenView = await mount(Command)
  views.push(brokenView)
  await tick()
  assert.equal(brokenView.items().length, 0)
  assert.equal(host.toasts.length, 0)

  const bridge = getDeclarativeBridge()
  const originalRead = bridge.readClipboardText
  try {
    bridge.readClipboardText = async () => { throw new Error('clipboard denied') }
    const errView = await mount(Command)
    views.push(errView)
    await tick()
    assert.equal(errView.items().length, 0)
    assert.equal(host.toasts.length, 0)

    // 3. revision 守卫：挂载探查未返回前用户已手动编辑保存，迟到的剪贴板结果不得覆盖
    let resolveMountClip
    bridge.readClipboardText = () => new Promise(done => { resolveMountClip = done })
    const guardedView = await mount(Command)
    views.push(guardedView)
    await guardedView.run(null, '编辑源码')
    const form = await mountPushed(host)
    views.push(form)
    await form.fill('source', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><text>用户优先</text></svg>')
    await form.run(null, '校验并压缩')
    resolveMountClip('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><text>迟到挂载剪贴板</text></svg>')
    await tick()
    assert.match(guardedView.item('svg').props.detail.props.markdown, /用户优先/)
    assert.doesNotMatch(guardedView.item('svg').props.detail.props.markdown, /迟到挂载剪贴板/)
  } finally {
    bridge.readClipboardText = originalRead
  }
})
