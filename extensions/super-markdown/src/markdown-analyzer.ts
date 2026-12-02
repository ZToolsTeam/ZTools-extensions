import type { MarkdownStats, OutlineHeading } from './types.js'

export const MAX_MARKDOWN_BYTES = 256 * 1024

interface RawHeading {
  readonly level: number
  readonly text: string
  readonly lineIndex: number
}

/** 校验 Markdown 文本体积与基本合法性（与宿主 256 KiB 上限一致） */
export function isValidMarkdownBytes(markdown: string): boolean {
  if (typeof markdown !== 'string' || !markdown.trim()) return false
  return new TextEncoder().encode(markdown).length <= MAX_MARKDOWN_BYTES
}

/** 剥离标题行内常见 Markdown 修饰符用于大纲展示 */
function cleanHeadingLabel(raw: string): string {
  return raw
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim()
}

/**
 * 提取 Markdown 标题大纲（兼容 ATX `#` 与 Setext `===`/`---` 标题，自动忽略围栏代码块），
 * 并为每个标题切分对应章节的 Markdown 正文片段以实现右侧精准跳转预览。
 */
export function extractOutline(markdown: string): OutlineHeading[] {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const rawHeadings: RawHeading[] = []

  let fenceChar = ''
  let fenceLen = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!fenceChar) {
        fenceChar = marker[0]!
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }
    if (fenceChar) continue

    const atxMatch = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/)
    if (atxMatch) {
      const level = atxMatch[1]!.length
      const text = cleanHeadingLabel(atxMatch[2]!)
      if (text) {
        rawHeadings.push({ level, text, lineIndex: i })
      }
      continue
    }

    if (i > 0) {
      const setextMatch = line.match(/^ {0,3}(=+|-+)[ \t]*$/)
      const prevLine = lines[i - 1] ?? ''
      if (
        setextMatch &&
        prevLine.trim() &&
        !/^ {0,3}(?:[-*+]|\d+[.)]|>|#)/.test(prevLine)
      ) {
        const level = setextMatch[1]!.startsWith('=') ? 1 : 2
        const text = cleanHeadingLabel(prevLine)
        if (text) {
          rawHeadings.push({ level, text, lineIndex: i - 1 })
        }
      }
    }
  }

  return rawHeadings.map((heading, idx) => {
    // 章节范围截止到下一个同级或更高级标题之前
    let endLine = lines.length
    for (let next = idx + 1; next < rawHeadings.length; next++) {
      if (rawHeadings[next]!.level <= heading.level) {
        endLine = rawHeadings[next]!.lineIndex
        break
      }
    }
    const sectionMarkdown = lines.slice(heading.lineIndex, endLine).join('\n').trim()
    return {
      id: `h-${heading.lineIndex + 1}-${idx}`,
      level: heading.level,
      text: heading.text,
      lineNumber: heading.lineIndex + 1,
      sectionMarkdown
    }
  })
}

/**
 * 统计 Markdown 文档的中英文字数、字符数、代码块数、数学公式块数与预计阅读时长。
 * 中文按单字计，英文/数字按单词计，避免英文被错误按字符拆分。
 */
export function analyzeMarkdownStats(markdown: string, outline?: readonly OutlineHeading[]): MarkdownStats {
  const normalized = markdown.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const headings = outline ? outline.length : extractOutline(normalized).length

  let codeBlocks = 0
  let fenceChar = ''
  let fenceLen = 0
  for (const line of lines) {
    const match = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (!match) continue
    const marker = match[1]!
    if (!fenceChar) {
      fenceChar = marker[0]!
      fenceLen = marker.length
      codeBlocks += 1
    } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
      fenceChar = ''
      fenceLen = 0
    }
  }

  // 统计块级公式（$$...$$）与行内公式（$...$，排除转义 \$）
  const withoutCode = normalized.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, '')
  const blockMathMatches = withoutCode.match(/\$\$[\s\S]+?\$\$/g) ?? []
  const withoutBlockMath = withoutCode.replace(/\$\$[\s\S]+?\$\$/g, '')
  const inlineMathMatches = withoutBlockMath.match(/(?<!\\)\$[^\s$][^$\n]*?(?<!\\)\$/g) ?? []
  const mathBlocks = blockMathMatches.length + inlineMathMatches.length

  const plain = markdownToPlainText(normalized)
  const cjkChars = (plain.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? []).length
  const latinWords = (plain.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []).length
  const words = cjkChars + latinWords
  const characters = normalized.replace(/\s+/g, '').length
  const readingMinutes = Math.max(1, Math.ceil(words / 260))

  return {
    words,
    characters,
    lines: lines.length,
    headings,
    codeBlocks,
    mathBlocks,
    readingMinutes
  }
}

/** 将 Markdown 转为适合直接粘贴的干净纯文本（剥离标记语法，保留文本与公式内容） */
export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, '\n')
    .replace(/^ {0,3}(?:`{3,}|~{3,})[^\n]*\n([\s\S]*?)^ {0,3}(?:`{3,}|~{3,})[ \t]*$/gm, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^ {0,3}>\s?/gm, '')
    .replace(/^ {0,3}(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_~`]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 为右侧安全声明式 Detail 预览准备 Markdown（将块级数学公式 `$$...$$` 格式化为安全 `math` 代码围栏或保留原块，
 * 避免原始 HTML 标签穿透并保证公式可读性）。
 */
export function prepareSafePreviewMarkdown(markdown: string): string {
  // 剔除潜在危险 HTML 原始标签（如 <script>/<iframe），保留纯净 Markdown 与公式排版
  const stripped = markdown.replace(/<\s*(?:script|iframe|object|embed|style)[^>]*>[\s\S]*?<\s*\/\s*(?:script|iframe|object|embed|style)\s*>/gi, '')
  return stripped.trim()
}

/** 从文件路径中提取安全文件名 */
export function fileNameOfPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

/** 构造安全的默认 .docx 导出文件名 */
export function buildDefaultDocxName(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^[\s.]+/, '')
    .trim()
    .slice(0, 80)
    .replace(/[\s.]+$/, '')
  return `${cleaned || fallback}.docx`
}
