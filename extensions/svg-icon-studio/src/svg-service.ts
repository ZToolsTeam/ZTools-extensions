import type {
  FloatPrecision,
  PngExportResult,
  PngScale,
  PreviewBackground,
  SvgOptimizationStats,
  SvgOptimizeOptions,
  SvgProcessResult
} from './types.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

const SVG_NS = 'http://www.w3.org/2000/svg'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'
const XLINK_NS = 'http://www.w3.org/1999/xlink'
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/'

const elements = new Set(('svg g a defs symbol use path rect circle ellipse line polyline polygon text tspan textPath title desc linearGradient radialGradient stop clipPath mask pattern marker filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence').split(' '))
const presentation = new Set(('alignment-baseline baseline-shift clip-path clip-rule color color-interpolation color-interpolation-filters direction display dominant-baseline fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-size-adjust font-stretch font-style font-variant font-weight image-rendering isolation letter-spacing lighting-color marker-end marker-mid marker-start mask opacity overflow paint-order pointer-events shape-rendering stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering unicode-bidi vector-effect visibility white-space word-spacing writing-mode').split(' '))
const attributes = new Set(('id class role tabindex focusable width height x y x1 y1 x2 y2 cx cy r rx ry d points pathLength dx dy rotate textLength lengthAdjust startOffset method spacing side viewBox preserveAspectRatio transform gradientUnits gradientTransform spreadMethod offset fx fy fr clipPathUnits maskUnits maskContentUnits patternUnits patternContentUnits patternTransform markerWidth markerHeight markerUnits refX refY orient filterUnits primitiveUnits in in2 result mode type values operator k1 k2 k3 k4 order kernelMatrix divisor bias targetX targetY edgeMode kernelUnitLength preserveAlpha surfaceScale diffuseConstant scale xChannelSelector yChannelSelector azimuth elevation stdDeviation tableValues slope intercept amplitude exponent radius specularConstant specularExponent limitingConeAngle pointsAtX pointsAtY pointsAtZ z baseFrequency numOctaves seed stitchTiles').split(' '))
const geometry = new Set('path rect circle ellipse line polyline polygon'.split(' '))
const textContainers = new Set(['text', 'tspan', 'textPath'])
const numericSingleAttrs = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'stroke-width', 'stroke-miterlimit', 'opacity', 'fill-opacity', 'stroke-opacity', 'offset', 'dx', 'dy'])
const numericListAttrs = new Set(['points', 'viewBox'])
const localId = /^[A-Za-z_][\w:.-]{0,255}$/
const camelName = (name: string) => name.replace(/[:-]([a-z])/g, (_, letter: string) => letter.toUpperCase())

function fail(code: string, message: string): never {
  throw new Error(`${code}: ${message}`)
}

interface SvgElement {
  name: string
  attrs: [string, string][]
  styleValues: Record<string, string>
  children: SvgNode[]
  references: string[]
}
type SvgNode = SvgElement | string

function escapeXml(text: string, attribute = false): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return attribute ? escaped.replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;') : escaped.replace(/\r/g, '&#13;')
}

function literal(value: string | Record<string, unknown>): string {
  const unsafe = typeof value === 'string' ? /[<>&{}\u2028\u2029]/g : /[<>&\u2028\u2029]/g
  return JSON.stringify(value).replace(unsafe, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function encodeBase64Utf8(text: string): string {
  const encoded = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of encoded) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/** 将文件名或自定义名称规范为合法的 PascalCase React 组件名 */
export function deriveComponentName(nameHint?: string): string {
  const raw = (nameHint || '').trim()
  if (!raw) return 'SvgIcon'
  const base = raw.split(/[\\/]/).pop() || ''
  const withoutExt = base.replace(/\.svg$/i, '')
  const tokens = withoutExt
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
  if (tokens.length === 0) return 'SvgIcon'
  let pascal = tokens.map(tok => tok.charAt(0).toUpperCase() + tok.slice(1)).join('')
  if (/^\d/.test(pascal)) pascal = `Icon${pascal}`
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(pascal)) return 'SvgIcon'
  return pascal
}

/** 将源文件路径或名称转为安全导出文件基名（不含扩展名） */
export function deriveFileBaseName(nameHint?: string): string {
  const raw = (nameHint || '').trim()
  if (!raw) return 'icon'
  const base = (raw.split(/[\\/]/).pop() || '').replace(/\.svg$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return base || 'icon'
}

/** 格式化数字到指定小数位数，去尾随零与 -0 */
function formatFloat(raw: string, precision: number): { text: string; changed: boolean } {
  const n = Number(raw)
  if (!Number.isFinite(n)) return { text: raw, changed: false }
  const rounded = Number(n.toFixed(precision))
  const normalized = Object.is(rounded, -0) ? 0 : rounded
  const out = String(normalized)
  return { text: out, changed: out !== raw }
}

const PATH_PARAM_COUNTS: Record<string, number> = {
  M: 2, m: 2, L: 2, l: 2, T: 2, t: 2,
  H: 1, h: 1, V: 1, v: 1,
  S: 4, s: 4, Q: 4, q: 4,
  C: 6, c: 6,
  A: 7, a: 7,
  Z: 0, z: 0
}

/**
 * 规范化并按指定浮点精度压缩 SVG path d 属性。
 * 严格遵循 SVG path 词法，特别保护弧线命令 A/a 的 large-arc-flag 与 sweep-flag。
 */
export function roundPathData(d: string, precision: number): { value: string; rounded: number } {
  const len = d.length
  let i = 0
  let cmd = ''
  let paramIdx = 0
  let roundedCount = 0
  const out: string[] = []
  let prevWasNumber = false

  const skipSep = () => {
    while (i < len && (d[i] === ' ' || d[i] === '\t' || d[i] === '\n' || d[i] === '\r' || d[i] === ',')) i++
  }

  while (i < len) {
    skipSep()
    if (i >= len) break
    const ch = d[i]
    if (ch in PATH_PARAM_COUNTS) {
      cmd = ch
      paramIdx = 0
      out.push(ch)
      prevWasNumber = false
      i++
      continue
    }
    if (!cmd || PATH_PARAM_COUNTS[cmd] === 0) {
      return { value: d.trim(), rounded: 0 }
    }
    const arity = PATH_PARAM_COUNTS[cmd]
    const slot = paramIdx % arity
    if ((cmd === 'A' || cmd === 'a') && (slot === 3 || slot === 4)) {
      if (ch !== '0' && ch !== '1') return { value: d.trim(), rounded: 0 }
      if (prevWasNumber) out.push(' ')
      out.push(ch)
      prevWasNumber = true
      paramIdx++
      i++
      continue
    }
    const numMatch = d.slice(i).match(/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/)
    if (!numMatch) return { value: d.trim(), rounded: 0 }
    const rawNum = numMatch[0]
    i += rawNum.length
    const { text, changed } = formatFloat(rawNum, precision)
    if (changed) roundedCount++
    if (prevWasNumber && !text.startsWith('-')) out.push(' ')
    out.push(text)
    prevWasNumber = true
    paramIdx++
  }

  return { value: out.join(''), rounded: roundedCount }
}

function roundNumericList(raw: string, precision: number): { value: string; rounded: number } {
  const parts = raw.trim().split(/[\s,]+/).filter(Boolean)
  if (parts.length === 0) return { value: raw.trim(), rounded: 0 }
  let rounded = 0
  const formatted = parts.map(part => {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(part)) return part
    const res = formatFloat(part, precision)
    if (res.changed) rounded++
    return res.text
  })
  return { value: formatted.join(' '), rounded }
}

function roundSingleNumeric(raw: string, precision: number): { value: string; rounded: number } {
  const trimmed = raw.trim()
  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(px|%)?$/)
  if (!match) return { value: trimmed, rounded: 0 }
  const res = formatFloat(match[1], precision)
  const unit = match[2] === 'px' ? '' : (match[2] || '')
  return {
    value: `${res.text}${unit}`,
    rounded: res.changed || (match[2] === 'px') ? 1 : 0
  }
}

function isNumericDefault(raw: string, expected: number): boolean {
  const trimmed = raw.trim()
  if (expected === 1 && trimmed === '100%') return true
  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/)
  if (!match) return false
  return Number(match[1]) === expected
}

function isDefaultAttribute(
  elementName: string,
  key: string,
  value: string,
  inheritedAttrs: ReadonlySet<string>
): boolean {
  const trimmed = value.trim()
  if (key === 'opacity' && isNumericDefault(trimmed, 1)) return true
  if (key === 'xml:space' && trimmed === 'default') return true
  if (elementName === 'svg') {
    if ((key === 'x' || key === 'y') && isNumericDefault(trimmed, 0)) return true
  }
  if (inheritedAttrs.has(key)) return false
  if (key === 'fill-opacity' && isNumericDefault(trimmed, 1)) return true
  if (key === 'stroke-opacity' && isNumericDefault(trimmed, 1)) return true
  if (key === 'stroke-width' && isNumericDefault(trimmed, 1)) return true
  if (key === 'stroke-dashoffset' && isNumericDefault(trimmed, 0)) return true
  if (key === 'stroke-miterlimit' && isNumericDefault(trimmed, 4)) return true
  if (key === 'stroke-linecap' && trimmed === 'butt') return true
  if (key === 'stroke-linejoin' && trimmed === 'miter') return true
  if (key === 'fill-rule' && trimmed === 'nonzero') return true
  if (key === 'clip-rule' && trimmed === 'nonzero') return true
  return false
}

const INHERITABLE_CHECK_ATTRS = new Set([
  'fill-opacity',
  'stroke-opacity',
  'stroke-width',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'stroke-linecap',
  'stroke-linejoin',
  'fill-rule',
  'clip-rule'
])

function shouldReplaceWithCurrentColor(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (lower === 'none' || lower === 'transparent' || lower === 'currentcolor' || lower === 'inherit') return false
  if (/^url\s*\(/i.test(trimmed)) return false
  return true
}

function parsePositiveDimension(raw: string | undefined): number | null {
  if (!raw) return null
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i)
  if (!match) return null
  const val = Number(match[1])
  return Number.isFinite(val) && val > 0 ? val : null
}

/** 从 SVG 根节点推导逻辑宽高（优先 width/height，次选 viewBox，兜底 256×256） */
function resolveSvgDimensions(root: SvgElement): { width: number; height: number; viewBox: string } {
  const widthAttr = root.attrs.find(([k]) => k === 'width')?.[1]
  const heightAttr = root.attrs.find(([k]) => k === 'height')?.[1]
  const viewBoxAttr = root.attrs.find(([k]) => k === 'viewBox')?.[1]
  let vbW: number | null = null
  let vbH: number | null = null
  if (viewBoxAttr) {
    const parts = viewBoxAttr.trim().split(/[\s,]+/).map(Number)
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      vbW = parts[2]
      vbH = parts[3]
    }
  }
  const attrW = parsePositiveDimension(widthAttr)
  const attrH = parsePositiveDimension(heightAttr)
  const width = Math.max(1, Math.round(attrW ?? vbW ?? 256))
  const height = Math.max(1, Math.round(attrH ?? vbH ?? 256))
  return { width, height, viewBox: viewBoxAttr || t('viewBoxUnset') }
}

function readStaticSvg(input: string, options: SvgOptimizeOptions = {}) {
  if (/<!DOCTYPE|<!ENTITY/i.test(input)) fail('UNSUPPORTED_DTD', t('errUnsupportedDtd'))
  if (typeof DOMParser === 'undefined') fail('XML_PARSER_UNAVAILABLE', t('errNoXmlParser'))
  const floatPrecision: FloatPrecision = options.floatPrecision === undefined ? 2 : options.floatPrecision
  const useCurrentColor = Boolean(options.useCurrentColor)

  // 只读取独立 XML 文档，绝不将输入节点插入客户端界面。
  const parsed = new DOMParser().parseFromString(input, 'image/svg+xml')
  const root = parsed.documentElement
  if (!root || root.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== SVG_NS) || parsed.getElementsByTagNameNS('*', 'parsererror').length) {
    fail('INVALID_SVG_DOCUMENT', t('errInvalidSvgDoc'))
  }
  const acceptedNamespace = root.namespaceURI
  const warnings = new Set<string>()
  const ids = new Map<string, SvgElement>()
  let nodeCount = 0
  let removedItems = 0
  let pathCount = 0
  const stats: SvgOptimizationStats = {
    removedComments: 0,
    removedMetadata: 0,
    removedEmptyGroups: 0,
    removedDefaultAttrs: 0,
    removedUnusedXmlns: 0,
    removedWhitespaceNodes: 0,
    roundedNumbers: 0,
    currentColorReplacements: 0
  }

  const removed = (reason: string) => {
    removedItems++
    if (warnings.size < 30) warnings.add(reason)
  }

  function safeValue(name: string, value: string, references: string[]): boolean {
    if (name === 'href') {
      if (!value.startsWith('#') || !localId.test(value.slice(1))) return false
      references.push(value.slice(1))
      return true
    }
    if (/[\\<>@{}]|\/\*|\*\//.test(value)) return false
    const rest = value.replace(/url\(\s*(?:"#([\w:.-]+)"|'#([\w:.-]+)'|#([\w:.-]+))\s*\)/gi, (_match, a: string, b: string, c: string) => {
      const id = a || b || c
      if (!localId.test(id)) return 'url('
      references.push(id)
      return ''
    })
    return !/url\s*\(/i.test(rest)
  }

  function readStyle(source: string, references: string[]) {
    const style: Record<string, string> = {}
    const names = new Set<string>()
    for (const declaration of source.split(';')) {
      if (!declaration.trim()) continue
      const match = declaration.match(/^\s*([a-z-]+)\s*:\s*(.+?)\s*$/i)
      if (!match || !presentation.has(match[1].toLowerCase()) || /!|[\\{}@]|\/\*|\*\//.test(match[2]) || !/^(?:[^'"]|'[^']*'|"[^"]*")*$/.test(match[2])) {
        fail('UNSUPPORTED_STYLE', t('errUnsupportedStyle'))
      }
      const name = match[1].toLowerCase()
      const value = match[2]
      const refs: string[] = []
      if (!safeValue(name, value, refs)) fail('UNSAFE_STYLE', t('errUnsafeStyle'))
      names.add(name)
      references.push(...refs)
    }
    const cssRoot = new DOMParser().parseFromString(`<svg xmlns="${SVG_NS}" style="${escapeXml(source, true)}"/>`, 'image/svg+xml').documentElement as unknown as SVGElement
    if (!cssRoot.style) fail('CSS_PARSER_UNAVAILABLE', t('errNoCssParser'))
    for (const name of names) {
      const value = cssRoot.style.getPropertyValue(name)
      if (!value) fail('UNSUPPORTED_STYLE', t('errInvalidStyleProp', { name }))
      style[camelName(name)] = value
    }
    return { values: style, cssText: cssRoot.style.cssText }
  }

  function read(
    node: Node,
    depth: number,
    preserveWhitespace: boolean,
    inheritedAttrs: ReadonlySet<string>
  ): SvgNode | null {
    if (++nodeCount > 5000 || depth > 64) fail('SVG_COMPLEXITY_LIMIT', t('errComplexityNodes'))
    if (node.nodeType === 8) {
      stats.removedComments++
      return null
    }
    if (node.nodeType === 3 || node.nodeType === 4) {
      const text = node.nodeValue || ''
      if (!preserveWhitespace && /^\s+$/.test(text)) {
        stats.removedWhitespaceNodes++
        return null
      }
      return text
    }
    if (node.nodeType !== 1) {
      if (node.nodeType === 7) removed(t('warnRemovedPi'))
      return null
    }
    const element = node as Element
    const name = element.localName
    if (name === 'metadata') {
      stats.removedMetadata++
      return null
    }
    if (element.namespaceURI !== acceptedNamespace || !elements.has(name)) {
      removed(t('warnRemovedNonStaticElement', { tag: element.tagName }))
      return null
    }
    const item: SvgElement = { name, attrs: [], styleValues: {}, children: [], references: [] }
    if (geometry.has(name)) pathCount++

    let xmlSpacePreserve = preserveWhitespace || textContainers.has(name)
    const nextInherited = new Set<string>(inheritedAttrs)

    for (const attr of Array.from(element.attributes)) {
      if (attr.namespaceURI === XMLNS_NS) {
        if (attr.name !== 'xmlns' || attr.value !== SVG_NS) {
          stats.removedUnusedXmlns++
        }
        continue
      }
      let key = attr.name
      let value = attr.value
      if (attr.namespaceURI === XLINK_NS && attr.localName === 'href') key = 'href'
      else if (attr.namespaceURI === XML_NS && ['space', 'lang'].includes(attr.localName)) key = `xml:${attr.localName}`
      else if (attr.namespaceURI) {
        removed(t('warnRemovedNsAttr', { key }))
        continue
      }
      if (key === 'version' && name === 'svg') {
        stats.removedDefaultAttrs++
        continue
      }
      if (key === 'xml:space' && value.trim() === 'preserve') {
        xmlSpacePreserve = true
      }
      if (key === 'style') {
        const style = readStyle(value, item.references)
        item.styleValues = style.values
        item.attrs.push(['style', style.cssText])
        continue
      }
      if (!(attributes.has(key) || presentation.has(key) || ['href', 'xml:space', 'xml:lang'].includes(key) || /^(?:aria|data)-[a-z][a-z0-9-]*$/.test(key))) {
        removed(t('warnRemovedAttr', { key }))
        continue
      }
      if (key === 'id') {
        if (!localId.test(value) || ids.has(value)) fail('INVALID_SVG_ID', t('errInvalidSvgId'))
        ids.set(value, item)
      }
      if (key === 'tabindex' && !/^[+-]?\d{1,6}$/.test(value)) fail('INVALID_SVG_ATTRIBUTE', t('errTabindexInt'))
      if (key === 'preserveAlpha' && !['true', 'false'].includes(value)) fail('INVALID_SVG_ATTRIBUTE', t('errPreserveAlphaBool'))
      if (presentation.has(key) || key === 'href') {
        const refs: string[] = []
        if (!safeValue(key, value, refs)) {
          removed(t('warnRemovedExternalOrUnsupportedAttr', { key }))
          continue
        }
        item.references.push(...refs)
      }
      if (item.attrs.some(([previous]) => previous === key)) fail('DUPLICATE_SVG_ATTRIBUTE', t('errDuplicateAttr', { key }))

      // 清理默认值属性（不破坏祖先继承覆盖）
      if (isDefaultAttribute(name, key, value, inheritedAttrs)) {
        stats.removedDefaultAttrs++
        continue
      }

      // 数值精度收敛
      if (floatPrecision !== null) {
        if (key === 'd' && name === 'path') {
          const res = roundPathData(value, floatPrecision)
          value = res.value
          stats.roundedNumbers += res.rounded
        } else if (numericListAttrs.has(key)) {
          const res = roundNumericList(value, floatPrecision)
          value = res.value
          stats.roundedNumbers += res.rounded
        } else if (numericSingleAttrs.has(key)) {
          const res = roundSingleNumeric(value, floatPrecision)
          value = res.value
          stats.roundedNumbers += res.rounded
        }
      }

      // currentColor 替换
      if (useCurrentColor && (key === 'fill' || key === 'stroke') && shouldReplaceWithCurrentColor(value)) {
        value = 'currentColor'
        stats.currentColorReplacements++
      }

      if (INHERITABLE_CHECK_ATTRS.has(key)) {
        nextInherited.add(key)
      }
      item.attrs.push([key, value])
    }

    for (const child of Array.from(element.childNodes)) {
      const result = read(child, depth + 1, xmlSpacePreserve, nextInherited)
      if (result !== null) item.children.push(result)
    }

    // 自底向上裁剪无 id 的空 <g> / <defs>
    if ((name === 'g' || name === 'defs') && item.children.length === 0) {
      const hasId = item.attrs.some(([k]) => k === 'id')
      if (!hasId) {
        stats.removedEmptyGroups++
        return null
      }
    }

    return item
  }

  for (const node of Array.from(parsed.childNodes)) {
    if (node.nodeType === 8) stats.removedComments++
    else if (node.nodeType === 7 && node.nodeName !== 'xml') removed(t('warnRemovedPi'))
  }

  const tree = read(root, 0, false, new Set<string>()) as SvgElement
  tree.attrs.unshift(['xmlns', SVG_NS])

  const visiting = new Set<SvgElement>()
  const sizes = new Map<SvgElement, { size: number; height: number }>()
  function expandedSize(item: SvgElement, depth = 0): { size: number; height: number } {
    if (depth > 128) fail('SVG_COMPLEXITY_LIMIT', t('errRefChainLimit'))
    if (visiting.has(item)) fail('CYCLIC_SVG_REFERENCE', t('errCyclicRef'))
    const cached = sizes.get(item)
    if (cached !== undefined) {
      if (depth + cached.height > 128) fail('SVG_COMPLEXITY_LIMIT', t('errRefChainLimit'))
      return cached
    }
    visiting.add(item)
    let size = 1
    let height = 0
    const targets = item.references.map(id => ids.get(id) || fail('MISSING_SVG_REFERENCE', t('errMissingRef', { id })))
    for (const child of [...item.children.filter((child): child is SvgElement => typeof child !== 'string'), ...targets]) {
      const expanded = expandedSize(child, depth + 1)
      size += expanded.size
      height = Math.max(height, expanded.height + 1)
      if (size > 20000) fail('SVG_COMPLEXITY_LIMIT', t('errExpandedNodesLimit'))
    }
    if (depth + height > 128) fail('SVG_COMPLEXITY_LIMIT', t('errRefChainLimit'))
    const measured = { size, height }
    visiting.delete(item)
    sizes.set(item, measured)
    return measured
  }
  expandedSize(tree)

  return { tree, warnings: [...warnings], removedItems, pathCount, stats }
}

const HTML_CONFLICT_TAGS: Record<string, string> = {
  a: 'React.SVGProps<SVGAElement>',
  title: 'React.SVGProps<SVGTitleElement>'
}

function serializeXml(node: SvgNode, forVue = false): string {
  if (typeof node === 'string') {
    return forVue ? `{{ ${literal(node)} }}` : escapeXml(node)
  }
  const children = node.children.map(child => serializeXml(child, forVue))
  const attrs = node.attrs.map(([key, value]) => ` ${key}="${escapeXml(value, true)}"`).join('')
  const opening = `<${node.name}${attrs}`
  return children.length ? `${opening}>${children.join('')}</${node.name}>` : `${opening}/>`
}

function serializeReactJsx(node: SvgNode, root = false, indent = 4): string {
  const pad = ' '.repeat(indent)
  if (typeof node === 'string') {
    return `{${literal(node)}}`
  }

  const jsxAttrs: string[] = []
  const conflictExtraProps: Record<string, unknown> = {}
  const conflictType = HTML_CONFLICT_TAGS[node.name]

  for (const [key, value] of node.attrs) {
    const prop = key === 'class' ? 'className' : key === 'tabindex' ? 'tabIndex' : /^(aria|data)-/.test(key) ? key : camelName(key)
    if (conflictType && prop !== 'id' && prop !== 'className' && prop !== 'href' && prop !== 'tabIndex' && prop !== 'role' && !/^(aria|data)-/.test(prop)) {
      conflictExtraProps[prop] = key === 'style' ? node.styleValues : value
      continue
    }
    if (key === 'style') {
      jsxAttrs.push(`style={${literal(node.styleValues)}}`)
    } else if (key === 'tabindex') {
      jsxAttrs.push(`tabIndex={${Number(value)}}`)
    } else if (key === 'preserveAlpha') {
      jsxAttrs.push(`preserveAlpha={${value === 'true'}}`)
    } else if (/["\n\r\t<>&{}]/.test(value)) {
      jsxAttrs.push(`${prop}={${literal(value)}}`)
    } else {
      jsxAttrs.push(`${prop}="${value}"`)
    }
  }

  if (conflictType && Object.keys(conflictExtraProps).length > 0) {
    jsxAttrs.push(`{...(${literal(conflictExtraProps)} as unknown as Record<string, unknown>)}`)
  }
  if (root) {
    jsxAttrs.push('{...props}')
  }

  const attrStr = jsxAttrs.length > 0 ? ' ' + jsxAttrs.join(' ') : ''
  if (node.children.length === 0) {
    return `${pad}<${node.name}${attrStr} />`
  }

  const hasElementChild = node.children.some(child => typeof child !== 'string')
  if (!hasElementChild) {
    const inlineText = node.children.map(child => serializeReactJsx(child, false, 0)).join('')
    return `${pad}<${node.name}${attrStr}>${inlineText}</${node.name}>`
  }

  const renderedChildren = node.children.map(child =>
    typeof child === 'string'
      ? `${' '.repeat(indent + 2)}{${literal(child)}}`
      : serializeReactJsx(child, false, indent + 2)
  )
  return `${pad}<${node.name}${attrStr}>\n${renderedChildren.join('\n')}\n${pad}</${node.name}>`
}

export function optimizeSvgSource(rawInput: string, options: SvgOptimizeOptions = {}): SvgProcessResult {
  if (typeof rawInput !== 'string' || !rawInput.trim()) fail('EMPTY_SVG_INPUT', t('errEmptySvg'))
  const originalBytes = new TextEncoder().encode(rawInput).length
  if (originalBytes > 256 * 1024) fail('SVG_SIZE_LIMIT', t('errSizeLimit'))

  const { tree, warnings, removedItems, pathCount, stats } = readStaticSvg(rawInput, options)
  const optimizedSvg = serializeXml(tree, false)
  const encoded = new TextEncoder().encode(optimizedSvg)
  const savedBytes = originalBytes - encoded.length
  const componentName = deriveComponentName(options.componentName)
  const dims = resolveSvgDimensions(tree)

  const reactTsxCode = [
    "import React from 'react'",
    '',
    `export function ${componentName}(props: React.SVGProps<SVGSVGElement>): React.ReactElement {`,
    '  return (',
    serializeReactJsx(tree, true, 4),
    '  )',
    '}',
    '',
    `export default ${componentName}`
  ].join('\n')

  const vueSfcCode = [
    '<script setup lang="ts">',
    t('vueSfcComment'),
    '</script>',
    '',
    '<template>',
    `  ${serializeXml(tree, true)}`,
    '</template>'
  ].join('\n')

  const base64DataUri = `data:image/svg+xml;base64,${encodeBase64Utf8(optimizedSvg)}`

  return {
    originalSvg: rawInput,
    optimizedSvg,
    reactTsxCode,
    vueSfcCode,
    dataUri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(optimizedSvg)}`,
    base64DataUri,
    componentName,
    warnings,
    metrics: {
      originalBytes,
      optimizedBytes: encoded.length,
      savedBytes,
      savedPercentage: Math.round((savedBytes / originalBytes) * 1000) / 10,
      viewBox: dims.viewBox,
      width: dims.width,
      height: dims.height,
      pathCount,
      removedItems,
      stats
    }
  }
}

/**
 * 为已净化的 SVG 包装带背景的居中安全预览图（棋盘格透明 / 浅色底 / 深色底）。
 * 全程采用 rgb() 色值与标准矢量嵌套，零 DOM 侵入。
 */
export function buildPreviewSvgDataUri(
  optimizedSvg: string,
  width: number,
  height: number,
  background: PreviewBackground
): string {
  const canvasW = 320
  const canvasH = 160
  const padX = 24
  const padY = 16
  const innerW = canvasW - padX * 2
  const innerH = canvasH - padY * 2

  let checkerId = '__ztools_svg_checker__'
  while (optimizedSvg.includes(checkerId)) {
    checkerId = `${checkerId}x`
  }

  let bgLayer = ''
  if (background === 'light') {
    bgLayer = `<rect x="0.5" y="0.5" width="${canvasW - 1}" height="${canvasH - 1}" rx="10" fill="rgb(255, 255, 255)" stroke="rgb(226, 232, 240)" stroke-width="1"/>`
  } else if (background === 'dark') {
    bgLayer = `<rect x="0.5" y="0.5" width="${canvasW - 1}" height="${canvasH - 1}" rx="10" fill="rgb(24, 24, 27)" stroke="rgb(63, 63, 70)" stroke-width="1"/>`
  } else {
    bgLayer = [
      `<defs><pattern id="${checkerId}" width="16" height="16" patternUnits="userSpaceOnUse">`,
      '<rect width="16" height="16" fill="rgb(248, 250, 252)"/>',
      '<rect width="8" height="8" fill="rgb(226, 232, 240)"/>',
      '<rect x="8" y="8" width="8" height="8" fill="rgb(226, 232, 240)"/>',
      '</pattern></defs>',
      `<rect x="0.5" y="0.5" width="${canvasW - 1}" height="${canvasH - 1}" rx="10" fill="url(#${checkerId})" stroke="rgb(203, 213, 225)" stroke-width="1"/>`
    ].join('')
  }

  // 将外层 <svg ...> 替换并注入居中定位与尺寸约束，保留原有 viewBox（无 viewBox 时按推导尺寸补齐）
  const wrappedInner = optimizedSvg.replace(/^<svg\b([^>]*)>/i, (_full, attrPart: string) => {
    const hasViewBox = /\bviewBox\s*=/i.test(attrPart)
    const cleaned = attrPart
      .replace(/\s+\b(?:x|y|width|height|preserveAspectRatio)\s*=\s*"[^"]*"/gi, '')
    const vbAttr = hasViewBox ? '' : ` viewBox="0 0 ${Math.max(1, width)} ${Math.max(1, height)}"`
    return `<svg${cleaned}${vbAttr} x="${padX}" y="${padY}" width="${innerW}" height="${innerH}" preserveAspectRatio="xMidYMid meet">`
  })

  const previewSvg = `<svg xmlns="${SVG_NS}" width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}">${bgLayer}${wrappedInner}</svg>`
  return `data:image/svg+xml;base64,${encodeBase64Utf8(previewSvg)}`
}

function withExplicitSvgSize(optimizedSvg: string, width: number, height: number): string {
  return optimizedSvg.replace(/^<svg\b([^>]*)>/i, (_full, attrPart: string) => {
    const cleaned = attrPart.replace(/\s+\b(?:width|height)\s*=\s*"[^"]*"/gi, '')
    return `<svg${cleaned} width="${width}" height="${height}">`
  })
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (const byte of buf) binary += String.fromCharCode(byte)
  return btoa(binary)
}

/**
 * 基于浏览器/Electron 渲染进程原生 Image + OffscreenCanvas 将净化后的 SVG 渲染为真实透明背景 PNG（零 DOM 侵入）。
 * 在无 OffscreenCanvas/Image 的纯 Node 环境下诚实抛出 PNG_RENDERER_UNAVAILABLE 错误，绝不造假。
 */
export async function renderSvgToPng(
  optimizedSvg: string,
  baseWidth: number,
  baseHeight: number,
  scale: PngScale = 2
): Promise<PngExportResult> {
  const targetWidth = Math.round(baseWidth * scale)
  const targetHeight = Math.round(baseHeight * scale)
  if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight) || targetWidth <= 0 || targetHeight <= 0 || targetWidth > 4096 || targetHeight > 4096) {
    fail('PNG_INVALID_SIZE', t('errPngInvalidSize'))
  }

  const ImageCtor = typeof Image === 'function' ? Image : undefined
  const OffscreenCtor = typeof OffscreenCanvas === 'function' ? OffscreenCanvas : undefined
  if (!ImageCtor || !OffscreenCtor) {
    fail('PNG_RENDERER_UNAVAILABLE', t('errPngRendererUnavailable'))
  }

  const sizedSvg = withExplicitSvgSize(optimizedSvg, targetWidth, targetHeight)
  const svgDataUrl = `data:image/svg+xml;base64,${encodeBase64Utf8(sizedSvg)}`

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new ImageCtor()
    const timer = setTimeout(() => {
      reject(new Error(`PNG_RENDER_FAILED: ${t('errPngRenderFailed')}`))
    }, 8000)
    image.onload = () => {
      clearTimeout(timer)
      resolve(image)
    }
    image.onerror = () => {
      clearTimeout(timer)
      reject(new Error(`PNG_RENDER_FAILED: ${t('errPngRenderFailed')}`))
    }
    image.src = svgDataUrl
  })

  const canvas = new OffscreenCtor(targetWidth, targetHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) fail('PNG_RENDERER_UNAVAILABLE', t('errPngRendererUnavailable'))
  ctx.clearRect(0, 0, targetWidth, targetHeight)
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight)
  const blob = await canvas.convertToBlob({ type: 'image/png' })
  const base64 = await blobToBase64(blob)
  if (!base64) fail('PNG_RENDER_FAILED', t('errPngRenderFailed'))
  const dataUrl = `data:image/png;base64,${base64}`

  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  const bytes = Math.max(0, Math.floor((base64.length * 3) / 4) - padding)

  return {
    dataUrl,
    base64,
    width: targetWidth,
    height: targetHeight,
    scale,
    bytes
  }
}

let svgHostSeq = 0

async function callSvgHost<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const g = globalThis as Record<string, unknown>
  const win = (g.window && typeof g.window === 'object' ? g.window : g) as Record<string, unknown>
  const methods = ((win.__ztoolsElectron as { transport?: { methods?: Record<string, (req: unknown) => Promise<unknown>> } } | undefined)?.transport?.methods)
    ?? ((g.__ztoolsElectron as { transport?: { methods?: Record<string, (req: unknown) => Promise<unknown>> } } | undefined)?.transport?.methods)
  const fn = methods?.[method]
  if (typeof fn !== 'function') fail('HOST_UNAVAILABLE', t('errHostUnavailable', { method }))
  svgHostSeq = (svgHostSeq + 1) % 1_000_000
  const envelope = (await fn({ messageId: `svg_${Date.now()}_${svgHostSeq}`, params })) as {
    success?: boolean
    data?: T
    error?: { message?: string; code?: string; details?: Record<string, unknown> } | string
    code?: string
    errorCode?: string
    details?: Record<string, unknown>
    errorDetails?: Record<string, unknown>
  } | null
  if (!envelope || typeof envelope !== 'object') fail('HOST_INVALID_RESPONSE', t('errHostInvalidResp'))
  if (envelope.success === false) {
    const msg = resolveErrorMessage(envelope, t('errHostCallFailed', { method }))
    throw new Error(msg)
  }
  return (envelope.data !== undefined ? envelope.data : (envelope as unknown as T))
}

export function extractDroppedSvgPath(envelopeOrPayload: unknown): string | null {
  if (!envelopeOrPayload || typeof envelopeOrPayload !== 'object') return null
  const obj = envelopeOrPayload as Record<string, unknown>
  const innerPayload = obj.payload && typeof obj.payload === 'object' ? (obj.payload as Record<string, unknown>) : obj
  const rawFiles = Array.isArray(innerPayload.files)
    ? innerPayload.files
    : Array.isArray(obj.files)
      ? obj.files
      : []
  for (const item of rawFiles) {
    const p = typeof item === 'string'
      ? item.trim()
      : item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string'
        ? (item as { path: string }).path.trim()
        : ''
    if (p && !/[\0\r\n"]/.test(p) && /\.svg$/i.test(p)) return p
  }
  return null
}

export async function pickSvgFilePath(): Promise<{ canceled: boolean; filePath?: string }> {
  const picked = await callSvgHost<{ canceled?: boolean; filePath?: string; filePaths?: Array<string | { path?: string }> }>(
    'window_show_open_dialog',
    {
      title: t('dialogPickTitle'),
      filters: t('dialogPickFilter'),
      properties: ['openFile']
    }
  )
  if (!picked || picked.canceled) return { canceled: true }
  const firstFromList = Array.isArray(picked.filePaths) && picked.filePaths.length > 0
    ? (typeof picked.filePaths[0] === 'string' ? picked.filePaths[0] : picked.filePaths[0]?.path)
    : undefined
  const filePath = (typeof picked.filePath === 'string' && picked.filePath.trim()) || (typeof firstFromList === 'string' && firstFromList.trim()) || ''
  if (!filePath) return { canceled: true }
  return { canceled: false, filePath }
}

export async function readSvgFileContent(filePath: string): Promise<string> {
  if (!/\.svg$/i.test(filePath.trim())) fail('INVALID_SVG_FILE', t('errInvalidSvgFile'))
  const sizeRes = await callSvgHost<{ size?: number }>('filesystem_get_file_size', { path: filePath })
  if (Number(sizeRes?.size) > 256 * 1024) fail('SVG_SIZE_LIMIT', t('errSizeLimit'))
  const read = await callSvgHost<{ content?: string }>('filesystem_read_file', { path: filePath, encoding: 'utf8' })
  return typeof read?.content === 'string' ? read.content : ''
}

export async function copyPngImageToClipboard(pngDataUrl: string): Promise<void> {
  await callSvgHost('clipboard_copy_image', { image: pngDataUrl })
}

export async function saveTextArtifactFile(
  content: string,
  defaultName: string,
  dialogTitle: string,
  dialogFilter: string
): Promise<string | null> {
  const picked = await callSvgHost<{ canceled?: boolean; filePath?: string }>('window_show_save_dialog', {
    title: dialogTitle,
    defaultName,
    filters: dialogFilter
  })
  if (!picked || picked.canceled || !picked.filePath) return null
  await callSvgHost('filesystem_write_file', { path: picked.filePath, content, encoding: 'utf8' })
  return picked.filePath
}

export async function savePngArtifactFile(pngBase64: string, defaultName: string): Promise<string | null> {
  const picked = await callSvgHost<{ canceled?: boolean; filePath?: string }>('window_show_save_dialog', {
    title: t('dialogSavePngTitle'),
    defaultName,
    filters: t('dialogSavePngFilter')
  })
  if (!picked || picked.canceled || !picked.filePath) return null
  await callSvgHost('filesystem_write_file', { path: picked.filePath, content: pngBase64, encoding: 'base64' })
  return picked.filePath
}
