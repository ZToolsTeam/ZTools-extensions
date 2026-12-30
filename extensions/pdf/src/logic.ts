/**
 * PDF 工具箱业务逻辑层（Wave 3 薄原语域：document.pdf.inspect / document.pdf.transform / document.pdf.render）
 *
 * - 完整纯 PDF 工具箱：检查/提文本、合并、拆分、重排、旋转、压缩、加密、解密、文字水印、PDF 转图片、多图合成 PDF
 * - 零 Word/Excel/PPT 互转假入口，零原生扩展依赖
 * - 支持按 optionalExtensions 探测 qpdf 并在需要时经 tool_runtime_ensure 按需准备引擎，支持 tool_task_cancel 取消长任务
 */

import {
  asRecord,
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  hasCapabilityExtension,
  nextMessageId,
  openRealPath,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'
import {
  friendlyFileError,
  type FileImportRules,
  type FileImportTransport,
  type ImportedFile
} from './file-import.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export {
  formatBytes,
  queryRuntimeCapabilities,
  findCapability,
  hasCapabilityExtension,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export type PdfOperationId =
  | 'pdf-inspect'
  | 'pdf-merge'
  | 'pdf-split'
  | 'pdf-reorder'
  | 'pdf-rotate'
  | 'pdf-compress'
  | 'pdf-encrypt'
  | 'pdf-decrypt'
  | 'pdf-watermark'
  | 'pdf-render'
  | 'images-to-pdf'

export type DocumentPdfTransformOperation =
  | 'merge'
  | 'split'
  | 'reorder'
  | 'rotate'
  | 'compress'
  | 'encrypt'
  | 'decrypt'
  | 'watermark'
  | 'images-to-pdf'

export type PdfInputKind = 'pdf' | 'image'
export type PdfRotateDegrees = 90 | 180 | 270
export type PdfRenderFormat = 'png' | 'jpeg'

export interface PdfToolDefinition {
  readonly id: PdfOperationId
  readonly title: string
  readonly subtitle: string
  readonly tag: string
  readonly inputKind: PdfInputKind
  readonly requiresMultiPdf?: boolean
  readonly requiresQpdf?: boolean
  readonly transformOperation?: DocumentPdfTransformOperation
}

export interface RealPdfDocItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  docType: 'pdf' | 'image'
  sizeBytes: number | null
}

export interface PdfInspectResult {
  ok: boolean
  filePath: string
  pageCount: number
  encrypted: boolean
  sizeBytes: number
  title?: string
  author?: string
  fullText: string
  error?: string
}

export interface PdfRenderResult {
  ok: boolean
  taskId: string
  outputDir: string
  files: string[]
  pageCount: number
  error?: string
}

export interface PdfTransformResult {
  ok: boolean
  taskId: string
  operation: DocumentPdfTransformOperation
  outputPath: string
  outputBytes: number
  pageCount: number
  outputFiles: string[]
  error?: string
}

export interface PdfRunOptions {
  pageRangesText?: string
  pageOrderText?: string
  rotateDegrees?: PdfRotateDegrees
  password?: string
  ownerPassword?: string
  watermarkText?: string
  watermarkOpacity?: number
  renderFormat?: PdfRenderFormat
  renderDpi?: number
  renderPagesText?: string
  capabilities?: ToolRuntimeCapabilitiesSnapshot | null
}

export interface PdfRunResult {
  ok: boolean
  toolId: PdfOperationId
  taskId?: string
  outputPath?: string
  outputFiles?: string[]
  outputBytes?: number
  pageCount?: number
  extractedText?: string
  encrypted?: boolean
  fileName?: string
  title?: string
  author?: string
  message: string
  error?: string
}

export const FORBIDDEN_TARGET_PATTERN = new RegExp('\\\\Windows\\\\System32|\\.\\.\\\\|\\.\\./', 'i')

export const INPUT_PDF_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.bmp'] as const
export const PDF_IMPORT_SUPPORTED_TEXT = 'PDF / PNG / JPG / WebP / BMP'

export const PDF_IMPORT_RULES: FileImportRules = {
  extensions: INPUT_PDF_EXTENSIONS,
  forbiddenPath: FORBIDDEN_TARGET_PATTERN
}

let activePdfTaskId = ''

export function getActivePdfTaskId(): string {
  return activePdfTaskId
}

export function resetPdfRuntimeState(): void {
  activePdfTaskId = ''
}

export function getForbiddenReason(): string {
  return t('forbiddenReason')
}

export function createPdfImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

/** 全部可用的纯 PDF 工具箱动作（无任何 Word/Excel/PPT 互转假入口） */
export function getPdfToolboxModes(): PdfToolDefinition[] {
  return [
    {
      id: 'pdf-inspect',
      title: t('toolInspectTitle'),
      subtitle: t('toolInspectSub'),
      tag: t('toolInspectTag'),
      inputKind: 'pdf'
    },
    {
      id: 'pdf-merge',
      title: t('toolMergeTitle'),
      subtitle: t('toolMergeSub'),
      tag: t('toolMergeTag'),
      inputKind: 'pdf',
      requiresMultiPdf: true,
      requiresQpdf: true,
      transformOperation: 'merge'
    },
    {
      id: 'pdf-split',
      title: t('toolSplitTitle'),
      subtitle: t('toolSplitSub'),
      tag: t('toolSplitTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'split'
    },
    {
      id: 'pdf-reorder',
      title: t('toolReorderTitle'),
      subtitle: t('toolReorderSub'),
      tag: t('toolReorderTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'reorder'
    },
    {
      id: 'pdf-rotate',
      title: t('toolRotateTitle'),
      subtitle: t('toolRotateSub'),
      tag: t('toolRotateTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'rotate'
    },
    {
      id: 'pdf-compress',
      title: t('toolCompressTitle'),
      subtitle: t('toolCompressSub'),
      tag: t('toolCompressTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'compress'
    },
    {
      id: 'pdf-encrypt',
      title: t('toolEncryptTitle'),
      subtitle: t('toolEncryptSub'),
      tag: t('toolEncryptTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'encrypt'
    },
    {
      id: 'pdf-decrypt',
      title: t('toolDecryptTitle'),
      subtitle: t('toolDecryptSub'),
      tag: t('toolDecryptTag'),
      inputKind: 'pdf',
      requiresQpdf: true,
      transformOperation: 'decrypt'
    },
    {
      id: 'pdf-watermark',
      title: t('toolWatermarkTitle'),
      subtitle: t('toolWatermarkSub'),
      tag: t('toolWatermarkTag'),
      inputKind: 'pdf',
      transformOperation: 'watermark'
    },
    {
      id: 'pdf-render',
      title: t('toolRenderTitle'),
      subtitle: t('toolRenderSub'),
      tag: t('toolRenderTag'),
      inputKind: 'pdf'
    },
    {
      id: 'images-to-pdf',
      title: t('toolImagesToPdfTitle'),
      subtitle: t('toolImagesToPdfSub'),
      tag: t('toolImagesToPdfTag'),
      inputKind: 'image',
      transformOperation: 'images-to-pdf'
    }
  ]
}

export function getAvailableTools(): PdfToolDefinition[] {
  return getPdfToolboxModes()
}

export function hasQpdfExtension(snapshot: ToolRuntimeCapabilitiesSnapshot | null | undefined): boolean {
  return hasCapabilityExtension(snapshot, 'document.pdf.transform', 'qpdf')
}

export function toPdfDocItem(file: ImportedFile): RealPdfDocItem {
  const ext = file.extension.toLowerCase()
  return {
    id: `pdf:${file.path.toLowerCase()}`,
    name: file.name,
    path: file.path,
    parentDir: file.parentDir,
    extension: ext,
    docType: ext === '.pdf' ? 'pdf' : 'image',
    sizeBytes: file.sizeBytes
  }
}

export function splitFilePath(fullPath: string): {
  dirWithSep: string
  dir: string
  stem: string
  ext: string
} | null {
  if (typeof fullPath !== 'string') return null
  const trimmed = fullPath.trim()
  const lastSep = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
  if (lastSep < 0 || lastSep === trimmed.length - 1) return null
  const name = trimmed.slice(lastSep + 1)
  const dot = name.lastIndexOf('.')
  const dirWithSep = trimmed.slice(0, lastSep + 1)
  return {
    dirWithSep,
    dir: lastSep === 0 || /^[A-Za-z]:[\\/]$/.test(dirWithSep) ? dirWithSep : trimmed.slice(0, lastSep),
    stem: dot > 0 ? name.slice(0, dot) : name,
    ext: dot > 0 ? name.slice(dot) : ''
  }
}

export function parsePageRanges(raw: string): string[] | null {
  const parts = String(raw || '')
    .split(/[,，;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) return null
  for (const part of parts) {
    if (!/^\d+(?:-\d+)?$/.test(part)) return null
    const [a, b] = part.split('-').map(Number)
    if (!Number.isInteger(a) || a <= 0) return null
    if (b !== undefined && (!Number.isInteger(b) || b < a)) return null
  }
  return parts
}

export function parsePageOrder(raw: string): number[] | null {
  const parts = String(raw || '')
    .split(/[,，;\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    const n = Number(part)
    if (!Number.isInteger(n) || n <= 0) return null
    nums.push(n)
  }
  return nums
}

function makeOutputPath(baseFilePath: string, suffix: string, ext = '.pdf', now: Date = new Date()): string {
  const parts = splitFilePath(baseFilePath)
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  if (!parts) return `${suffix}_${stamp}${ext}`
  return `${parts.dirWithSep}${parts.stem}_${suffix}_${stamp}${ext}`
}

function makeRenderOutputDir(baseFilePath: string, now: Date = new Date()): string {
  const parts = splitFilePath(baseFilePath)
  const pad2 = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  if (!parts) return `pdf_pages_${stamp}`
  return `${parts.dirWithSep}${parts.stem}_pages_${stamp}`
}

function validateSafePaths(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.every((p) => typeof p === 'string' && p.trim().length > 0 && !FORBIDDEN_TARGET_PATTERN.test(p))
}

/** 按需准备 PDF 文档引擎（优先准备 document.pdf.transform 以拉取 qpdf） */
export async function ensurePdfEngine(
  hostOverride?: unknown
): Promise<{ ok: boolean; provisioned: string[]; error?: string }> {
  const primitives = ['document.pdf.inspect', 'document.pdf.transform', 'document.pdf.render'] as const
  const provisioned: string[] = []
  for (const primitiveId of primitives) {
    const res = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!res.ok) {
      return { ok: false, provisioned, error: resolveErrorMessage(res, t('errEnsureFailed')) }
    }
    if (res.data?.status === 'unsupported') {
      return { ok: false, provisioned, error: t('errUnsupportedEngine') }
    }
    if (res.data?.provisioned) provisioned.push(primitiveId)
  }
  return { ok: true, provisioned }
}

/** 取消正在执行的 PDF 变换或渲染任务 */
export async function cancelActivePdfTask(
  explicitTaskId?: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; taskId: string; cancelled: boolean; error?: string }> {
  const targetTaskId = String(explicitTaskId || activePdfTaskId || '').trim()
  if (!targetTaskId) {
    return { ok: false, taskId: '', cancelled: false, error: t('errNoTaskToCancel') }
  }
  const res = await cancelRuntimeTask(targetTaskId, hostOverride)
  if (!res.ok) {
    return { ok: false, taskId: targetTaskId, cancelled: false, error: resolveErrorMessage(res, t('toastCancelFail')) }
  }
  if (targetTaskId === activePdfTaskId) activePdfTaskId = ''
  return { ok: true, taskId: targetTaskId, cancelled: Boolean(res.data?.cancelled ?? true) }
}

/** 检查 PDF 元数据并提取全文文本（tool_document_pdf_inspect） */
export async function inspectPdfDocument(
  filePath: string,
  options: { password?: string; extractText?: boolean; maxTextPages?: number } = {},
  hostOverride?: unknown
): Promise<PdfInspectResult> {
  if (!validateSafePaths([filePath])) {
    return { ok: false, filePath, pageCount: 0, encrypted: false, sizeBytes: 0, fullText: '', error: t('errInvalidPath') }
  }
  const params: Record<string, unknown> = {
    input: { path: filePath.trim() },
    extractText: options.extractText !== false
  }
  if (options.password) params.password = options.password
  if (typeof options.maxTextPages === 'number' && Number.isInteger(options.maxTextPages) && options.maxTextPages > 0) {
    params.maxTextPages = options.maxTextPages
  }

  const res = await callHostTransport<unknown>('tool_document_pdf_inspect', params, hostOverride)
  if (!res.ok) {
    return {
      ok: false,
      filePath,
      pageCount: 0,
      encrypted: false,
      sizeBytes: 0,
      fullText: '',
      error: friendlyFileError(resolveErrorMessage(res, t('errInspectFailed')))
    }
  }
  const data = asRecord(res.data)
  if (!data) {
    return { ok: false, filePath, pageCount: 0, encrypted: false, sizeBytes: 0, fullText: '', error: t('errInspectFailed') }
  }
  const pages = Array.isArray(data.pages) ? data.pages.map(asRecord).filter((p): p is Record<string, unknown> => Boolean(p)) : []
  const pageCount = Number(data.pageCount ?? pages.length)
  const sizeBytes = Number(data.sizeBytes ?? 0)
  const joinedText =
    typeof data.fullText === 'string'
      ? data.fullText
      : pages.map((p) => (typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n\n')
  return {
    ok: true,
    filePath,
    pageCount: Number.isFinite(pageCount) && pageCount >= 0 ? pageCount : 0,
    encrypted: Boolean(data.encrypted),
    sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
    ...(typeof data.title === 'string' && data.title ? { title: data.title } : {}),
    ...(typeof data.author === 'string' && data.author ? { author: data.author } : {}),
    fullText: joinedText
  }
}

/** 渲染 PDF 页面为 PNG / JPEG 图片（tool_document_pdf_render） */
export async function renderPdfToImages(
  filePath: string,
  options: { outputDir?: string; format?: PdfRenderFormat; dpi?: number; pages?: number[]; password?: string } = {},
  hostOverride?: unknown
): Promise<PdfRenderResult> {
  if (!validateSafePaths([filePath])) {
    return { ok: false, taskId: '', outputDir: '', files: [], pageCount: 0, error: t('errInvalidPath') }
  }
  const outputDir = options.outputDir?.trim() || makeRenderOutputDir(filePath)
  if (FORBIDDEN_TARGET_PATTERN.test(outputDir)) {
    return { ok: false, taskId: '', outputDir, files: [], pageCount: 0, error: t('forbiddenReason') }
  }
  const taskId = nextMessageId('pdf_render')
  const params: Record<string, unknown> = {
    taskId,
    input: { path: filePath.trim() },
    outputDir: { path: outputDir },
    format: options.format === 'jpeg' ? 'jpeg' : 'png',
    dpi: typeof options.dpi === 'number' && options.dpi >= 72 && options.dpi <= 600 ? Math.round(options.dpi) : 150
  }
  if (options.pages && options.pages.length > 0) params.pages = options.pages
  if (options.password) params.password = options.password

  activePdfTaskId = taskId
  try {
    const res = await callHostTransport<unknown>('tool_document_pdf_render', params, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        taskId,
        outputDir,
        files: [],
        pageCount: 0,
        error: friendlyFileError(resolveErrorMessage(res, t('errRenderFailed')))
      }
    }
    const data = asRecord(res.data)
    const files = Array.isArray(data?.files) ? data.files.filter((f): f is string => typeof f === 'string') : []
    const pageCount = Number(data?.pageCount ?? files.length)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      outputDir,
      files,
      pageCount: Number.isFinite(pageCount) && pageCount >= 0 ? pageCount : files.length
    }
  } finally {
    if (activePdfTaskId === taskId) activePdfTaskId = ''
  }
}

/** 执行 PDF 结构化变换（tool_document_pdf_transform） */
export async function transformPdfDocuments(
  operation: DocumentPdfTransformOperation,
  inputPaths: readonly string[],
  options: {
    outputPath?: string
    pageRanges?: string[]
    pageOrder?: number[]
    rotateDegrees?: PdfRotateDegrees
    userPassword?: string
    ownerPassword?: string
    password?: string
    watermarkText?: string
    watermarkOpacity?: number
  } = {},
  hostOverride?: unknown
): Promise<PdfTransformResult> {
  if (!validateSafePaths(inputPaths)) {
    return { ok: false, taskId: '', operation, outputPath: '', outputBytes: 0, pageCount: 0, outputFiles: [], error: t('errInvalidPath') }
  }
  const outputPath = options.outputPath?.trim() || makeOutputPath(inputPaths[0]!, operation)
  if (FORBIDDEN_TARGET_PATTERN.test(outputPath)) {
    return { ok: false, taskId: '', operation, outputPath, outputBytes: 0, pageCount: 0, outputFiles: [], error: t('forbiddenReason') }
  }
  const taskId = nextMessageId(`pdf_${operation}`)
  const params: Record<string, unknown> = {
    taskId,
    operation,
    inputs: inputPaths.map((p) => ({ path: p.trim() })),
    output: { path: outputPath },
    overwrite: false
  }
  if (options.pageRanges && options.pageRanges.length > 0) params.pageRanges = options.pageRanges
  if (options.pageOrder && options.pageOrder.length > 0) params.pageOrder = options.pageOrder
  if (options.rotateDegrees) params.rotateDegrees = options.rotateDegrees
  if (options.userPassword) params.userPassword = options.userPassword
  if (options.ownerPassword) params.ownerPassword = options.ownerPassword
  if (options.password) params.password = options.password
  if (options.watermarkText) params.watermarkText = options.watermarkText
  if (typeof options.watermarkOpacity === 'number' && Number.isFinite(options.watermarkOpacity)) {
    params.watermarkOpacity = Math.max(0.05, Math.min(1, options.watermarkOpacity))
  }

  activePdfTaskId = taskId
  try {
    const res = await callHostTransport<unknown>('tool_document_pdf_transform', params, hostOverride)
    if (!res.ok) {
      return {
        ok: false,
        taskId,
        operation,
        outputPath,
        outputBytes: 0,
        pageCount: 0,
        outputFiles: [],
        error: friendlyFileError(resolveErrorMessage(res, t('errTransformFailed')))
      }
    }
    const data = asRecord(res.data)
    const outputBytes = Number(data?.outputBytes ?? 0)
    const pageCount = Number(data?.pageCount ?? 0)
    const outputFiles = Array.isArray(data?.outputFiles)
      ? data.outputFiles.filter((f): f is string => typeof f === 'string')
      : [outputPath]
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      operation,
      outputPath,
      outputBytes: Number.isFinite(outputBytes) && outputBytes >= 0 ? outputBytes : 0,
      pageCount: Number.isFinite(pageCount) && pageCount >= 0 ? pageCount : 0,
      outputFiles
    }
  } finally {
    if (activePdfTaskId === taskId) activePdfTaskId = ''
  }
}

/** 统一运行任意纯 PDF 工具箱动作，包含输入校验与 qpdf 按需检查 */
export async function runPdfTool(
  toolId: PdfOperationId,
  files: readonly RealPdfDocItem[],
  options: PdfRunOptions = {},
  hostOverride?: unknown
): Promise<PdfRunResult> {
  const tool = getPdfToolboxModes().find((m) => m.id === toolId)
  if (!tool) {
    return { ok: false, toolId, message: t('toastNoToolAvailable'), error: 'UNKNOWN_PDF_TOOL' }
  }

  const matched = files.filter((f) => f.docType === tool.inputKind)
  if (tool.inputKind === 'image' && matched.length === 0) {
    return { ok: false, toolId, message: t('errNeedAtLeastOneImage'), error: 'NO_IMAGE_SELECTED' }
  }
  if (tool.inputKind === 'pdf' && matched.length === 0) {
    return { ok: false, toolId, message: t('errNeedAtLeastOnePdf'), error: 'NO_PDF_SELECTED' }
  }
  if (tool.requiresMultiPdf && matched.length < 2) {
    return { ok: false, toolId, message: t('errNeedAtLeastTwoPdf'), error: 'NEED_AT_LEAST_TWO_PDF' }
  }

  if (tool.requiresQpdf && options.capabilities) {
    const transformCap = findCapability(options.capabilities, 'document.pdf.transform')
    if (transformCap && transformCap.status === 'needs_provisioning' && !hasQpdfExtension(options.capabilities)) {
      return { ok: false, toolId, message: t('errQpdfRequired'), error: 'QPDF_PROVISIONING_REQUIRED' }
    }
  }

  if (toolId === 'pdf-inspect') {
    const targetFile = matched[0]!
    const res = await inspectPdfDocument(targetFile.path, { password: options.password, extractText: true }, hostOverride)
    if (!res.ok) return { ok: false, toolId, message: resolveErrorMessage(res, t('errInspectFailed')), error: res.error }
    return {
      ok: true,
      toolId,
      pageCount: res.pageCount,
      outputBytes: res.sizeBytes,
      extractedText: res.fullText,
      encrypted: res.encrypted,
      fileName: targetFile.name,
      ...(res.title ? { title: res.title } : {}),
      ...(res.author ? { author: res.author } : {}),
      message: t('inspectResultMsg', {
        pages: res.pageCount,
        enc: res.encrypted ? t('encryptedYes') : t('encryptedNo'),
        chars: res.fullText.length
      })
    }
  }

  if (toolId === 'pdf-render') {
    const pages = options.renderPagesText?.trim() ? parsePageOrder(options.renderPagesText) : undefined
    if (options.renderPagesText?.trim() && !pages) {
      return { ok: false, toolId, message: t('errInvalidPageOrder'), error: 'INVALID_PAGE_ORDER' }
    }
    const res = await renderPdfToImages(
      matched[0]!.path,
      {
        format: options.renderFormat ?? 'png',
        dpi: options.renderDpi ?? 150,
        ...(pages ? { pages } : {}),
        ...(options.password ? { password: options.password } : {})
      },
      hostOverride
    )
    if (!res.ok) return { ok: false, toolId, taskId: res.taskId, message: resolveErrorMessage(res, t('errRenderFailed')), error: res.error }
    return {
      ok: true,
      toolId,
      taskId: res.taskId,
      outputPath: res.outputDir,
      outputFiles: res.files,
      pageCount: res.pageCount,
      message: t('renderResultMsg', { pages: res.pageCount, count: res.files.length })
    }
  }

  const operation = tool.transformOperation!
  const transformOpts: Parameters<typeof transformPdfDocuments>[2] = {}
  const targetInputs = operation === 'merge' || operation === 'images-to-pdf'
    ? matched.map((f) => f.path)
    : [matched[0]!.path]

  if (operation === 'split') {
    const ranges = parsePageRanges(options.pageRangesText || '')
    if (!ranges) return { ok: false, toolId, message: t('errInvalidPageRanges'), error: 'INVALID_PAGE_RANGES' }
    transformOpts.pageRanges = ranges
  } else if (operation === 'reorder') {
    const order = parsePageOrder(options.pageOrderText || '')
    if (!order) return { ok: false, toolId, message: t('errInvalidPageOrder'), error: 'INVALID_PAGE_ORDER' }
    transformOpts.pageOrder = order
  } else if (operation === 'rotate') {
    transformOpts.rotateDegrees = options.rotateDegrees === 180 || options.rotateDegrees === 270 ? options.rotateDegrees : 90
  } else if (operation === 'encrypt') {
    const pwd = String(options.password || '').trim()
    if (!pwd) return { ok: false, toolId, message: t('errPasswordRequired'), error: 'PASSWORD_REQUIRED' }
    transformOpts.userPassword = pwd
    if (options.ownerPassword?.trim()) transformOpts.ownerPassword = options.ownerPassword.trim()
  } else if (operation === 'decrypt') {
    const pwd = String(options.password || '').trim()
    if (!pwd) return { ok: false, toolId, message: t('errPasswordRequired'), error: 'PASSWORD_REQUIRED' }
    transformOpts.password = pwd
  } else if (operation === 'watermark') {
    const wm = String(options.watermarkText || '').trim()
    if (!wm) return { ok: false, toolId, message: t('errWatermarkRequired'), error: 'WATERMARK_REQUIRED' }
    transformOpts.watermarkText = wm
    transformOpts.watermarkOpacity = options.watermarkOpacity ?? 0.3
  }

  const res = await transformPdfDocuments(operation, targetInputs, transformOpts, hostOverride)
  if (!res.ok) return { ok: false, toolId, taskId: res.taskId, message: resolveErrorMessage(res, t('errTransformFailed')), error: res.error }
  return {
    ok: true,
    toolId,
    taskId: res.taskId,
    outputPath: res.outputPath,
    outputFiles: res.outputFiles,
    outputBytes: res.outputBytes,
    pageCount: res.pageCount,
    message: t('transformResultMsg', {
      pages: res.pageCount,
      size: formatBytes(res.outputBytes),
      path: res.outputPath
    })
  }
}

export async function openPdfDocument(fullPath: string, hostOverride?: unknown): Promise<boolean> {
  return openRealPath(fullPath, hostOverride)
}

export async function openPdfFileLocation(fullPath: string, hostOverride?: unknown): Promise<boolean> {
  return showRealItemInFolder(fullPath, hostOverride)
}
