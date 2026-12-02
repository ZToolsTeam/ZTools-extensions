import { resolveErrorMessage } from './error-i18n.js'
import { t } from './i18n.js'
import {
  analyzeMarkdownStats,
  buildDefaultDocxName,
  extractOutline,
  fileNameOfPath,
  isValidMarkdownBytes
} from './markdown-analyzer.js'
import type { ExportedDocxInfo, LoadedMarkdownDoc, MarkdownExportOptions } from './types.js'

const MARKDOWN_EXT_PATTERN = /\.(?:md|markdown|txt)$/i

interface HostBridge {
  transport?: {
    methods?: Record<
      string,
      (req: {
        messageId: string
        params: Record<string, unknown>
        timeoutMs?: number
      }) => Promise<{ success?: boolean; data?: unknown; error?: { code?: string; message?: string } }>
    >
  }
}

let seq = 0
let lastLoadedAt = 0
function nextId(prefix = 'smd'): string {
  seq = (seq + 1) % 1_000_000
  return `${prefix}_${Date.now()}_${seq}`
}

function nextLoadedTimestamp(): number {
  const now = Date.now()
  lastLoadedAt = now > lastLoadedAt ? now : lastLoadedAt + 1
  return lastLoadedAt
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function extractDialogPaths(data: Record<string, unknown>): string[] {
  const paths: string[] = []
  if (typeof data.filePath === 'string' && data.filePath.trim()) {
    paths.push(data.filePath.trim())
  }
  if (typeof data.folderPath === 'string' && data.folderPath.trim()) {
    paths.push(data.folderPath.trim())
  }
  if (Array.isArray(data.filePaths)) {
    for (const item of data.filePaths) {
      if (typeof item === 'string' && item.trim()) {
        paths.push(item.trim())
      } else if (isObject(item) && typeof item.path === 'string' && item.path.trim()) {
        paths.push(item.path.trim())
      }
    }
  }
  return Array.from(new Set(paths))
}

export function buildLoadedDocument(filePath: string, markdown: string, hostName?: string): LoadedMarkdownDoc {
  const name = hostName && hostName.trim() ? hostName.trim() : fileNameOfPath(filePath)
  const outline = extractOutline(markdown)
  const stats = analyzeMarkdownStats(markdown, outline)
  const title = outline[0]?.text || name.replace(MARKDOWN_EXT_PATTERN, '') || t('defaultDocTitle')
  return {
    id: filePath,
    path: filePath,
    name,
    title,
    source: 'file',
    markdown,
    outline,
    stats,
    loadedAt: nextLoadedTimestamp()
  }
}

/** 构造来自剪贴板或手动输入的虚拟 Markdown 文档（标题优先取大纲首标题，自动忽略代码块内 `#`） */
export function buildVirtualDocument(
  source: 'clipboard' | 'manual',
  markdown: string,
  fallbackTitle: string,
  idOverride?: string
): LoadedMarkdownDoc {
  const outline = extractOutline(markdown)
  const stats = analyzeMarkdownStats(markdown, outline)
  const safeFallback = fallbackTitle.trim() || t('defaultDocTitle')
  const title = outline[0]?.text || safeFallback
  return {
    id: idOverride && idOverride.trim() ? idOverride.trim() : nextId(source),
    path: '',
    name: safeFallback,
    title,
    source,
    markdown,
    outline,
    stats,
    loadedAt: nextLoadedTimestamp()
  }
}

export class SuperMarkdownService {
  private activeOperationId: string | null = null

  async call(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    const fn = (globalThis as unknown as { __ztoolsElectron?: HostBridge }).__ztoolsElectron?.transport?.methods?.[method]
    if (typeof fn !== 'function') {
      throw new Error(t('errUpgradeClient'))
    }
    const isDialog = method === 'window_show_open_dialog' || method === 'window_show_save_dialog'
    const response = await fn({
      messageId: nextId(method.slice(0, 14)),
      params,
      ...(!isDialog ? { timeoutMs: timeoutMs ?? 60_000 } : {})
    })
    if (!isObject(response) || response.success !== true || !isObject(response.data)) {
      throw new Error(resolveErrorMessage(response?.error ?? response, t('errInvalidHostResult')))
    }
    if (response.data.success === false) {
      throw new Error(resolveErrorMessage(response.data, t('errOperationFailed')))
    }
    return response.data
  }

  async invokeDocument(action: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const operationId = nextId('mdop')
    this.activeOperationId = operationId
    try {
      const data = await this.call('markdown_document', { action, operationId, ...params }, 120_000)
      if (data.success !== true) {
        throw new Error(t('errInvalidHostResult'))
      }
      return data
    } finally {
      if (this.activeOperationId === operationId) {
        this.activeOperationId = null
      }
    }
  }

  async cancelActive(): Promise<void> {
    if (!this.activeOperationId) return
    const opId = this.activeOperationId
    await this.call('markdown_document', { action: 'cancel', operationId: opId }, 5000).catch(() => {
      // 取消回执异常不影响页面卸载
    })
  }

  /** 通过系统文件选择框显式授权并选取一个或多个 Markdown 文件 */
  async pickMarkdownFiles(): Promise<string[]> {
    const data = await this.call('window_show_open_dialog', {
      title: t('openFileDialogTitle'),
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
      properties: ['openFile', 'multiSelections']
    })
    if (data.canceled === true) return []
    return extractDialogPaths(data).filter((p) => MARKDOWN_EXT_PATTERN.test(p))
  }

  /** 通过系统目录选择框显式授权本地 Markdown 目录 */
  async pickMarkdownFolder(): Promise<string | null> {
    const data = await this.call('window_show_open_dialog', {
      title: t('openFolderDialogTitle'),
      properties: ['openDirectory']
    })
    if (data.canceled === true) return null
    return extractDialogPaths(data)[0] ?? null
  }

  /** 列出已授权目录中的 Markdown 文件（上限 50 个，避免一次读入过载） */
  async listMarkdownFilesInFolder(folderPath: string, limit = 50): Promise<string[]> {
    const data = await this.call('filesystem_get_directory_contents', { path: folderPath })
    const rawEntries = Array.isArray(data.files)
      ? data.files
      : Array.isArray(data.entries)
        ? data.entries
        : []
    const files: string[] = []
    for (const item of rawEntries) {
      if (typeof item === 'string') {
        if (MARKDOWN_EXT_PATTERN.test(item)) files.push(item)
        continue
      }
      if (!isObject(item)) continue
      const isDir = Boolean(item.isDirectory || item.isDir || item.is_dir)
      if (isDir) continue
      const fullPath =
        typeof item.path === 'string' && item.path.trim()
          ? item.path.trim()
          : typeof item.name === 'string' && item.name.trim()
            ? `${folderPath.replace(/[\\/]+$/, '')}${folderPath.includes('\\') ? '\\' : '/'}${item.name.trim()}`
            : ''
      if (fullPath && MARKDOWN_EXT_PATTERN.test(fullPath)) {
        files.push(fullPath)
      }
      if (files.length >= limit) break
    }
    return files
  }

  /** 通过宿主 `markdown_document` `read` 受控读取单个 Markdown 文件 */
  async readDocument(filePath: string): Promise<LoadedMarkdownDoc> {
    const data = await this.invokeDocument('read', { path: filePath })
    if (typeof data.markdown !== 'string' || !isValidMarkdownBytes(data.markdown)) {
      throw new Error(t('errInvalidMarkdown'))
    }
    return buildLoadedDocument(filePath, data.markdown, typeof data.name === 'string' ? data.name : undefined)
  }

  /** 通过宿主 `clipboard_read_text` 读取并校验剪贴板中的 Markdown 文本 */
  async readClipboardMarkdown(): Promise<string> {
    const data = await this.call('clipboard_read_text', {})
    if (typeof data.text !== 'string') {
      throw new Error(t('errInvalidClipboard'))
    }
    if (!isValidMarkdownBytes(data.text)) {
      throw new Error(t('errInvalidMarkdown'))
    }
    return data.text
  }

  /** 复用宿主 `markdown_document` `copy` 复制排版富文本 */
  async copyRichText(markdown: string, options: MarkdownExportOptions): Promise<void> {
    if (!isValidMarkdownBytes(markdown)) {
      throw new Error(t('errInvalidMarkdown'))
    }
    const data = await this.invokeDocument('copy', { markdown, options })
    if (data.copied !== true) {
      throw new Error(t('errInvalidHostResult'))
    }
  }

  /** 选择保存路径并复用宿主 `markdown_document` `export` 导出 Word (.docx) */
  async exportDocx(doc: LoadedMarkdownDoc, options: MarkdownExportOptions): Promise<ExportedDocxInfo | null> {
    if (!isValidMarkdownBytes(doc.markdown)) {
      throw new Error(t('errInvalidMarkdown'))
    }
    const saveDialog = await this.call('window_show_save_dialog', {
      title: t('saveDocxDialogTitle'),
      defaultName: buildDefaultDocxName(doc.title, t('defaultDocTitle')),
      filters: [{ name: 'Word Document', extensions: ['docx'] }]
    })
    if (saveDialog.canceled === true) return null
    const outputPath = extractDialogPaths(saveDialog)[0]
    if (!outputPath || !/\.docx$/i.test(outputPath)) {
      throw new Error(t('errRequireDocxExt'))
    }
    const exported = await this.invokeDocument('export', {
      markdown: doc.markdown,
      options,
      outputPath
    })
    if (
      exported.status !== 'committed' ||
      typeof exported.size !== 'number' ||
      !Number.isSafeInteger(exported.size) ||
      exported.size < 1 ||
      typeof exported.name !== 'string' ||
      !exported.name
    ) {
      throw new Error(t('errInvalidHostResult'))
    }
    return { path: outputPath, name: exported.name, size: exported.size }
  }
}
