/**
 * 图片压缩与工具业务逻辑层（Wave 3 薄原语域：image.inspect / image.process / document.pdf.transform）
 *
 * - 合并吸收原 image-tool 单图深度检查能力：真实尺寸、色彩空间、格式、体积与完整 EXIF/GPS 标签
 * - 一键单图快捷动作：真实抹除隐私 EXIF（stripExif: true）、格式转换、转 Base64 Data URL 复制、生成 ICO/Favicon
 * - 多图批量模式：压缩画质、限宽缩放、格式转换、旋转/翻转、以及调用 tool_document_pdf_transform(images-to-pdf) 真实嵌图合并 PDF
 */

import {
  asRecord,
  callHostTransport,
  cancelRuntimeTask,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  nextMessageId,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  trashRealItem,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'
import {
  friendlyFileError,
  isDirWithinAuthorizedDirs,
  joinOutputDirAndName,
  normalizeDirForPrefix,
  pickAuthorizedOutputDir,
  probeFileExistsState
} from './file-import.js'
import type { FileImportRules, FileImportTransport, ImportedFile } from './file-import.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export {
  formatBytes,
  queryRuntimeCapabilities,
  findCapability,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export type ImageOutputFormat = 'png' | 'jpeg' | 'webp' | 'avif' | 'ico' | 'bmp'
export type TargetFormatOption = 'keep' | ImageOutputFormat
export type QualityTier = 'q70' | 'q85' | 'q95'
export type ResizePreset = 'source' | 'max1920' | 'max1280'
export type ImageRotateOption = 0 | 90 | 180 | 270
export type ImageFlipOption = 'none' | 'horizontal' | 'vertical' | 'both'

export interface ImageInspectMetadata {
  filePath: string
  displayName: string
  format: string
  width: number
  height: number
  sizeBytes: number
  colorSpace: string | null
  hasAlpha: boolean | null
  hasExif: boolean
  exif: Record<string, string | number | boolean>
}

export interface ImageWorkshopPreset {
  id: string
  title: string
  subtitle: string
  tag: string
  defaultFormat: TargetFormatOption
  defaultQuality: QualityTier
  defaultResize: ResizePreset
  stripExif: boolean
  sizeLimitBytes?: number
  outputMode?: 'image' | 'pdf'
}

export interface ImageProcessDone {
  status: 'done'
  outputPath: string
  originalBytes: number | null
  outputBytes: number
  width: number
  height: number
  format: string
  exifStripped: boolean
  base64DataUrl?: string
  overLimitBytes: number | null
}

export interface ImageProcessFailed {
  status: 'failed'
  error: string
}

export type ImageProcessOutcome = ImageProcessDone | ImageProcessFailed

export interface RealImageFileItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  sizeBytes: number | null
  metadata?: ImageInspectMetadata
  result?: ImageProcessOutcome
}

export interface ImageProcessSettings {
  outputFormat: TargetFormatOption
  qualityTier: QualityTier
  resizePreset: ResizePreset
  stripExif: boolean
  rotate?: ImageRotateOption
  flip?: ImageFlipOption
  sizeLimitBytes?: number
  /** 已通过目录选择框获取读写授权的自定义输出目录；未传时默认写回原图目录 */
  outputDir?: string
}

export interface MergeImagesToPdfResult {
  ok: boolean
  taskId: string
  outputPath: string
  outputBytes: number
  pageCount: number
  error?: string
}

export const FORBIDDEN_TARGET_PATTERN = new RegExp('\\\\Windows\\\\System32|\\.\\.\\\\|\\.\\./', 'i')
export const IMAGE_SIZE_LIMIT_300KB = 300 * 1024
export const OUTPUT_SUFFIX = '_opt'
const MAX_NAME_ATTEMPTS = 20

export const IMAGE_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|bmp|gif|tiff|avif)$/i
export const IMAGE_IMPORT_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff', '.avif'] as const
export const DERIVED_OUTPUT_REGEX = /_(?:opt|noexif|ico)(?:_\d+){0,2}\.(?:png|jpg|jpeg|webp|bmp|gif|tiff|avif|ico)$/i
export const IMAGE_IMPORT_SUPPORTED_TEXT = 'PNG / JPG / WebP / BMP / GIF / TIFF / AVIF'

export const IMAGE_IMPORT_RULES: FileImportRules = {
  extensions: IMAGE_IMPORT_EXTENSIONS,
  excludeFile: (name) => isDerivedOutputName(name),
  forbiddenPath: FORBIDDEN_TARGET_PATTERN
}

let activeImageTaskId = ''

export function getActiveImageTaskId(): string {
  return activeImageTaskId
}

export function resetImageRuntimeState(): void {
  activeImageTaskId = ''
}

export function isDerivedOutputName(name: string): boolean {
  return DERIVED_OUTPUT_REGEX.test(String(name || ''))
}

export function createImageImportTransport(hostOverride?: unknown): FileImportTransport {
  return (method, params) => callHostTransport<unknown>(method, params, hostOverride)
}

export function toImageItem(file: ImportedFile): RealImageFileItem {
  return {
    id: `img:${file.path.toLowerCase()}`,
    name: file.name,
    path: file.path,
    parentDir: file.parentDir,
    extension: file.extension.toLowerCase(),
    sizeBytes: file.sizeBytes
  }
}

export function getQualityOptions(): Array<{ label: string; value: QualityTier }> {
  return [
    { label: t('qualityMedium'), value: 'q85' },
    { label: t('qualityLow'), value: 'q70' },
    { label: t('qualityHigh'), value: 'q95' }
  ]
}

export function getResizeOptions(): Array<{ label: string; value: ResizePreset }> {
  return [
    { label: t('resizeSource'), value: 'source' },
    { label: t('resizeMax1920'), value: 'max1920' },
    { label: t('resizeMax1280'), value: 'max1280' }
  ]
}

export function getFormatOptions(): Array<{ label: string; value: TargetFormatOption }> {
  return [
    { label: t('formatKeep'), value: 'keep' },
    { label: 'JPEG', value: 'jpeg' },
    { label: 'PNG', value: 'png' },
    { label: 'WebP', value: 'webp' },
    { label: 'AVIF', value: 'avif' },
    { label: 'ICO', value: 'ico' },
    { label: 'BMP', value: 'bmp' }
  ]
}

export function getImageWorkshopPresets(): ImageWorkshopPreset[] {
  return [
    {
      id: 'preset-smart-lossless',
      title: t('presetLosslessTitle'),
      subtitle: t('presetLosslessSub'),
      tag: t('presetLosslessTag'),
      defaultFormat: 'keep',
      defaultQuality: 'q85',
      defaultResize: 'source',
      stripExif: true
    },
    {
      id: 'preset-extreme-300k',
      title: t('presetGovTitle'),
      subtitle: t('presetGovSub'),
      tag: t('presetGovTag'),
      defaultFormat: 'jpeg',
      defaultQuality: 'q70',
      defaultResize: 'max1280',
      stripExif: true,
      sizeLimitBytes: IMAGE_SIZE_LIMIT_300KB
    },
    {
      id: 'preset-to-jpg',
      title: t('presetJpgTitle'),
      subtitle: t('presetJpgSub'),
      tag: t('presetJpgTag'),
      defaultFormat: 'jpeg',
      defaultQuality: 'q85',
      defaultResize: 'source',
      stripExif: true
    },
    {
      id: 'preset-to-webp',
      title: t('presetWebpTitle'),
      subtitle: t('presetWebpSub'),
      tag: t('presetWebpTag'),
      defaultFormat: 'webp',
      defaultQuality: 'q85',
      defaultResize: 'source',
      stripExif: true
    },
    {
      id: 'preset-to-png',
      title: t('presetPngTitle'),
      subtitle: t('presetPngSub'),
      tag: t('presetPngTag'),
      defaultFormat: 'png',
      defaultQuality: 'q95',
      defaultResize: 'source',
      stripExif: true
    },
    {
      id: 'preset-to-ico',
      title: t('presetIcoTitle'),
      subtitle: t('presetIcoSub'),
      tag: t('presetIcoTag'),
      defaultFormat: 'ico',
      defaultQuality: 'q95',
      defaultResize: 'source',
      stripExif: true
    },
    {
      id: 'preset-merge-pdf',
      title: t('presetMergePdfTitle'),
      subtitle: t('presetMergePdfSub'),
      tag: t('presetMergePdfTag'),
      defaultFormat: 'keep',
      defaultQuality: 'q95',
      defaultResize: 'source',
      stripExif: true,
      outputMode: 'pdf'
    }
  ]
}

function qualityTierToNumber(tier: QualityTier): number {
  if (tier === 'q70') return 70
  if (tier === 'q95') return 95
  return 85
}

function resizePresetToWidth(preset: ResizePreset): number | undefined {
  if (preset === 'max1920') return 1920
  if (preset === 'max1280') return 1280
  return undefined
}

function splitPath(filePath: string): { dirWithSep: string; fileName: string; base: string; ext: string } {
  const sepIdx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'))
  const dirWithSep = sepIdx >= 0 ? filePath.slice(0, sepIdx + 1) : ''
  const fileName = sepIdx >= 0 ? filePath.slice(sepIdx + 1) : filePath
  const dot = fileName.lastIndexOf('.')
  const base = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : ''
  return { dirWithSep, fileName, base, ext }
}

export function resolveOutputFormat(sourcePath: string, option: TargetFormatOption): ImageOutputFormat | null {
  if (option !== 'keep') return option
  const { ext } = splitPath(sourcePath)
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg'
  if (ext === '.png') return 'png'
  if (ext === '.webp') return 'webp'
  if (ext === '.avif') return 'avif'
  if (ext === '.bmp') return 'bmp'
  if (ext === '.ico') return 'ico'
  return 'png'
}

export function formatToExtension(format: ImageOutputFormat): string {
  return format === 'jpeg' ? '.jpg' : `.${format}`
}

export function makeBatchTag(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 判断目标目录是否位于已授权目录列表（自身或其子目录）内 */
export function isImageDirAuthorized(targetDir: string, authorizedDirs: readonly string[]): boolean {
  return isDirWithinAuthorizedDirs(targetDir, authorizedDirs)
}

async function probeFileExists(filePath: string, hostOverride?: unknown): Promise<'exists' | 'missing' | 'denied' | 'unknown'> {
  return probeFileExistsState((method, params) => callHostTransport<unknown>(method, params, hostOverride), filePath)
}

export async function chooseOutputPath(
  sourcePath: string,
  targetExt: string,
  reserved: Set<string>,
  batchTag: string,
  suffixBase = OUTPUT_SUFFIX,
  hostOverride?: unknown,
  options: { outputDir?: string; skipExistsProbe?: boolean; deniedDirs?: Set<string> } = {}
): Promise<string> {
  const { dirWithSep, base } = splitPath(sourcePath)
  const fallbackSep = sourcePath.includes('/') && !sourcePath.includes('\\') ? '/' : '\\'
  const customOutDir = options.outputDir?.trim() || ''
  const targetDir = customOutDir || dirWithSep.replace(/[\\/]+$/, '')
  const dirKey = normalizeDirForPrefix(targetDir)
  const buildCandidate = (suffix: string) => {
    const fileName = `${base}${suffix}${targetExt}`
    return customOutDir ? joinOutputDirAndName(customOutDir, fileName, fallbackSep) : `${dirWithSep}${fileName}`
  }

  const key = (p: string) => p.toLowerCase()
  const sourceKey = key(sourcePath)
  const take = (candidate: string) => {
    reserved.add(key(candidate))
    return candidate
  }

  // 未授权目录或同批次已命中 PERMISSION_DENIED 的目录直接跳过存在性探测，避免刷权限错误日志
  const canProbe = !options.skipExistsProbe && !(dirKey && options.deniedDirs?.has(dirKey))
  if (canProbe) {
    for (let n = 1; n <= MAX_NAME_ATTEMPTS; n++) {
      const suffix = n === 1 ? suffixBase : `${suffixBase}_${n}`
      const candidate = buildCandidate(suffix)
      if (reserved.has(key(candidate)) || key(candidate) === sourceKey) continue
      const state = await probeFileExists(candidate, hostOverride)
      if (state === 'missing') return take(candidate)
      if (state === 'denied') {
        if (dirKey) options.deniedDirs?.add(dirKey)
        break
      }
      if (state === 'unknown') break
    }
  }
  for (let n = 1; n <= 1000; n++) {
    const suffix = n === 1 ? `${suffixBase}_${batchTag}` : `${suffixBase}_${batchTag}_${n}`
    const candidate = buildCandidate(suffix)
    if (!reserved.has(key(candidate)) && key(candidate) !== sourceKey) return take(candidate)
  }
  throw new Error(t('errCannotGenUniqueName'))
}

/** 通过 window_show_select_folder_dialog 引导用户选择具备递归读写授权的图片输出目录 */
export async function pickImageOutputDir(
  defaultPath?: string,
  hostOverride?: unknown
): Promise<{ canceled: boolean; directoryPath?: string; methodUnavailable?: boolean; error?: string }> {
  return pickAuthorizedOutputDir(
    (method, params) => callHostTransport<unknown>(method, params, hostOverride),
    {
      title: t('pickOutputDirDialogTitle'),
      defaultPath,
      forbiddenPattern: FORBIDDEN_TARGET_PATTERN,
      forbiddenReason: t('forbiddenReason'),
      fallbackError: t('errNoFolderPicked'),
      formatError: (res, fallback) => friendlyFileError(resolveErrorMessage(res, fallback))
    }
  )
}

/** 按需准备图像与 PDF 合成薄原语引擎 */
export async function ensureImageEngines(
  hostOverride?: unknown
): Promise<{ ok: boolean; provisioned: string[]; error?: string }> {
  const primitives = ['image.inspect', 'image.process', 'document.pdf.transform'] as const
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

/** 取消正在运行的图像处理或 PDF 合并任务 */
export async function cancelActiveImageTask(
  explicitTaskId?: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; taskId: string; cancelled: boolean; error?: string }> {
  const targetTaskId = String(explicitTaskId || activeImageTaskId || '').trim()
  if (!targetTaskId) {
    return { ok: false, taskId: '', cancelled: false, error: t('errNoTaskToCancel') }
  }
  const res = await cancelRuntimeTask(targetTaskId, hostOverride)
  if (!res.ok) {
    return { ok: false, taskId: targetTaskId, cancelled: false, error: resolveErrorMessage(res, t('toastCancelFail')) }
  }
  if (targetTaskId === activeImageTaskId) activeImageTaskId = ''
  return { ok: true, taskId: targetTaskId, cancelled: Boolean(res.data?.cancelled ?? true) }
}

/** 单图深度检查（合并自 image-tool）：调 tool_image_inspect 获取真实尺寸、色彩空间、格式与 EXIF/GPS 标签 */
export async function inspectImageMetadata(
  filePath: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; metadata?: ImageInspectMetadata; error?: string }> {
  const cleanPath = String(filePath || '').trim()
  if (!cleanPath || FORBIDDEN_TARGET_PATTERN.test(cleanPath)) {
    return { ok: false, error: t('forbiddenReason') }
  }
  const res = await callHostTransport<unknown>('tool_image_inspect', { inputs: [{ path: cleanPath }] }, hostOverride)
  if (!res.ok) {
    return { ok: false, error: friendlyFileError(resolveErrorMessage(res, t('errInspectFailed'))) }
  }
  const rec = asRecord(res.data)
  const items = Array.isArray(rec?.items) ? rec.items : []
  const first = asRecord(items[0])
  if (!first) {
    return { ok: false, error: t('errInspectFailed') }
  }
  const exifRecord: Record<string, string | number | boolean> = {}
  const rawExif = asRecord(first.exif) || asRecord(first.exifTags)
  if (rawExif) {
    for (const [k, v] of Object.entries(rawExif)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        exifRecord[k] = v
      }
    }
  }
  const width = Number(first.width ?? 0)
  const height = Number(first.height ?? 0)
  const sizeBytes = Number(first.sizeBytes ?? 0)
  return {
    ok: true,
    metadata: {
      filePath: cleanPath,
      displayName: typeof first.displayName === 'string' && first.displayName ? first.displayName : splitPath(cleanPath).fileName,
      format: typeof first.format === 'string' && first.format ? first.format.toUpperCase() : t('unknownValue'),
      width: Number.isFinite(width) && width >= 0 ? Math.round(width) : 0,
      height: Number.isFinite(height) && height >= 0 ? Math.round(height) : 0,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
      colorSpace: typeof first.colorSpace === 'string' && first.colorSpace ? first.colorSpace : null,
      hasAlpha: typeof first.hasAlpha === 'boolean' ? first.hasAlpha : null,
      hasExif: Boolean(first.hasExif) || Object.keys(exifRecord).length > 0,
      exif: exifRecord
    }
  }
}

/** 单张图像处理核心函数（调 tool_image_process，真实透传 stripExif、toBase64、format、quality、width 等） */
export async function processImageFile(
  file: Pick<RealImageFileItem, 'path' | 'sizeBytes'>,
  settings: ImageProcessSettings,
  reserved: Set<string>,
  batchTag: string,
  hostOverride?: unknown,
  extra: {
    suffix?: string
    width?: number
    height?: number
    toBase64?: boolean
    authorizedOutputDirs?: readonly string[]
    deniedDirs?: Set<string>
  } = {}
): Promise<ImageProcessOutcome> {
  if (!file.path || FORBIDDEN_TARGET_PATTERN.test(file.path)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }
  const customOutDir = settings.outputDir?.trim() || ''
  if (customOutDir && FORBIDDEN_TARGET_PATTERN.test(customOutDir)) {
    return { status: 'failed', error: t('forbiddenReason') }
  }
  const format = resolveOutputFormat(file.path, settings.outputFormat)
  if (!format) return { status: 'failed', error: t('errUnknownExt') }

  try {
    const targetExt = formatToExtension(format)
    const targetDir = customOutDir || splitPath(file.path).dirWithSep.replace(/[\\/]+$/, '')
    const skipExistsProbe =
      extra.authorizedOutputDirs !== undefined &&
      !customOutDir &&
      !isImageDirAuthorized(targetDir, extra.authorizedOutputDirs)
    const outputPath = await chooseOutputPath(
      file.path,
      targetExt,
      reserved,
      batchTag,
      extra.suffix || OUTPUT_SUFFIX,
      hostOverride,
      {
        ...(customOutDir ? { outputDir: customOutDir } : {}),
        skipExistsProbe,
        deniedDirs: extra.deniedDirs
      }
    )
    const taskId = nextMessageId('img_proc')
    const maxWidth = extra.width ?? resizePresetToWidth(settings.resizePreset)
    const params: Record<string, unknown> = {
      taskId,
      input: { path: file.path },
      output: { path: outputPath },
      overwrite: false,
      format,
      quality: qualityTierToNumber(settings.qualityTier),
      stripExif: Boolean(settings.stripExif)
    }
    if (typeof maxWidth === 'number' && maxWidth > 0) {
      params.width = maxWidth
      params.keepAspectRatio = true
    }
    if (typeof extra.height === 'number' && extra.height > 0) {
      params.height = extra.height
      params.keepAspectRatio = true
    }
    if (settings.rotate === 90 || settings.rotate === 180 || settings.rotate === 270) params.rotate = settings.rotate
    if (settings.flip && settings.flip !== 'none') params.flip = settings.flip
    if (extra.toBase64) params.toBase64 = true

    activeImageTaskId = taskId
    try {
      const res = await callHostTransport<unknown>('tool_image_process', params, hostOverride)
      if (!res.ok) {
        return { status: 'failed', error: friendlyFileError(resolveErrorMessage(res, t('errHostFailed'))) }
      }
      const data = asRecord(res.data)
      if (!data) return { status: 'failed', error: t('errHostFailed') }
      const outputBytes = Number(data.outputBytes)
      if (!Number.isFinite(outputBytes) || outputBytes <= 0) {
        return { status: 'failed', error: t('errHostFailed') }
      }
      const width = Number(data.width ?? 0)
      const height = Number(data.height ?? 0)
      const limit = typeof settings.sizeLimitBytes === 'number' && settings.sizeLimitBytes > 0 ? settings.sizeLimitBytes : null
      return {
        status: 'done',
        outputPath,
        originalBytes: file.sizeBytes,
        outputBytes,
        width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
        height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0,
        format: typeof data.format === 'string' && data.format ? data.format : format,
        exifStripped: Boolean(data.exifStripped),
        ...(typeof data.base64DataUrl === 'string' && data.base64DataUrl ? { base64DataUrl: data.base64DataUrl } : {}),
        overLimitBytes: limit !== null && outputBytes > limit ? limit : null
      }
    } finally {
      if (activeImageTaskId === taskId) activeImageTaskId = ''
    }
  } catch (err) {
    return { status: 'failed', error: friendlyFileError(err) }
  }
}

/** 单图一键抹除隐私 EXIF（真实传 stripExif: true） */
export async function stripImageExif(
  file: Pick<RealImageFileItem, 'path' | 'sizeBytes'>,
  hostOverride?: unknown,
  options: { outputDir?: string; authorizedOutputDirs?: readonly string[] } = {}
): Promise<ImageProcessOutcome> {
  return processImageFile(
    file,
    {
      outputFormat: 'keep',
      qualityTier: 'q95',
      resizePreset: 'source',
      stripExif: true,
      ...(options.outputDir ? { outputDir: options.outputDir } : {})
    },
    new Set(),
    makeBatchTag(),
    hostOverride,
    { suffix: '_noexif', authorizedOutputDirs: options.authorizedOutputDirs }
  )
}

/** 单图转 Base64 Data URL（调 tool_image_process 传 toBase64: true） */
export async function convertImageToBase64(
  file: Pick<RealImageFileItem, 'path' | 'sizeBytes'>,
  hostOverride?: unknown,
  options: { outputDir?: string; authorizedOutputDirs?: readonly string[] } = {}
): Promise<{ ok: boolean; dataUrl?: string; outputPath?: string; error?: string }> {
  const outcome = await processImageFile(
    file,
    {
      outputFormat: 'keep',
      qualityTier: 'q95',
      resizePreset: 'source',
      stripExif: true,
      ...(options.outputDir ? { outputDir: options.outputDir } : {})
    },
    new Set(),
    makeBatchTag(),
    hostOverride,
    { suffix: '_b64', toBase64: true, authorizedOutputDirs: options.authorizedOutputDirs }
  )
  if (outcome.status === 'failed') return { ok: false, error: outcome.error }
  if (!outcome.base64DataUrl) return { ok: false, error: t('errBase64Missing') }
  return { ok: true, dataUrl: outcome.base64DataUrl, outputPath: outcome.outputPath }
}

/** 单图生成 ICO / Favicon（256x256） */
export async function generateImageIco(
  file: Pick<RealImageFileItem, 'path' | 'sizeBytes'>,
  hostOverride?: unknown,
  options: { outputDir?: string; authorizedOutputDirs?: readonly string[] } = {}
): Promise<ImageProcessOutcome> {
  return processImageFile(
    file,
    {
      outputFormat: 'ico',
      qualityTier: 'q95',
      resizePreset: 'source',
      stripExif: true,
      ...(options.outputDir ? { outputDir: options.outputDir } : {})
    },
    new Set(),
    makeBatchTag(),
    hostOverride,
    { suffix: '_ico', width: 256, height: 256, authorizedOutputDirs: options.authorizedOutputDirs }
  )
}

/** 批量顺序处理多张图片 */
export async function processImageBatch(
  files: readonly RealImageFileItem[],
  settings: ImageProcessSettings,
  callbacks: {
    authorizedOutputDirs?: readonly string[]
    shouldSkip?: (id: string) => boolean
    onStart?: (id: string) => void
    onItem?: (id: string, outcome: ImageProcessOutcome) => void
  } = {},
  hostOverride?: unknown
): Promise<Map<string, ImageProcessOutcome>> {
  const reserved = new Set<string>()
  const deniedDirs = new Set<string>()
  const batchTag = makeBatchTag()
  const outcomes = new Map<string, ImageProcessOutcome>()
  for (const file of files) {
    if (callbacks.shouldSkip?.(file.id)) continue
    callbacks.onStart?.(file.id)
    const outcome = await processImageFile(file, settings, reserved, batchTag, hostOverride, {
      authorizedOutputDirs: callbacks.authorizedOutputDirs,
      deniedDirs
    })
    outcomes.set(file.id, outcome)
    callbacks.onItem?.(file.id, outcome)
  }
  return outcomes
}

/** 多图真实嵌图合并为 PDF（调 tool_document_pdf_transform operation: 'images-to-pdf'） */
export async function mergeImagesToPdf(
  files: readonly Pick<RealImageFileItem, 'path'>[],
  options: { outputPath?: string; outputDir?: string } = {},
  hostOverride?: unknown
): Promise<MergeImagesToPdfResult> {
  const paths = files
    .map((f) => String(f.path || '').trim())
    .filter((p) => p.length > 0 && !FORBIDDEN_TARGET_PATTERN.test(p))
  if (paths.length === 0) {
    return { ok: false, taskId: '', outputPath: '', outputBytes: 0, pageCount: 0, error: t('errSelectAtLeastOne') }
  }
  const first = splitPath(paths[0]!)
  const fallbackSep = paths[0]!.includes('/') && !paths[0]!.includes('\\') ? '/' : '\\'
  const mergedName = `${first.base}_merged_${makeBatchTag()}.pdf`
  const customOutDir = options.outputDir?.trim() || ''
  const outputPath =
    options.outputPath?.trim() ||
    (customOutDir ? joinOutputDirAndName(customOutDir, mergedName, fallbackSep) : `${first.dirWithSep}${mergedName}`)
  if (FORBIDDEN_TARGET_PATTERN.test(outputPath)) {
    return { ok: false, taskId: '', outputPath, outputBytes: 0, pageCount: 0, error: t('forbiddenReason') }
  }

  const taskId = nextMessageId('img_pdf')
  activeImageTaskId = taskId
  try {
    const res = await callHostTransport<unknown>(
      'tool_document_pdf_transform',
      {
        taskId,
        operation: 'images-to-pdf',
        inputs: paths.map((p) => ({ path: p })),
        output: { path: outputPath },
        overwrite: false
      },
      hostOverride
    )
    if (!res.ok) {
      return {
        ok: false,
        taskId,
        outputPath,
        outputBytes: 0,
        pageCount: 0,
        error: friendlyFileError(resolveErrorMessage(res, t('errMergePdfFailed')))
      }
    }
    const data = asRecord(res.data)
    const outputBytes = Number(data?.outputBytes ?? 0)
    const pageCount = Number(data?.pageCount ?? paths.length)
    return {
      ok: true,
      taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
      outputPath,
      outputBytes: Number.isFinite(outputBytes) && outputBytes >= 0 ? outputBytes : 0,
      pageCount: Number.isFinite(pageCount) && pageCount >= 0 ? pageCount : paths.length
    }
  } finally {
    if (activeImageTaskId === taskId) activeImageTaskId = ''
  }
}

export async function openImageFileLocation(targetPath: string, hostOverride?: unknown): Promise<boolean> {
  return showRealItemInFolder(targetPath, hostOverride)
}

export async function trashImageFileItem(targetPath: string, hostOverride?: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!targetPath || FORBIDDEN_TARGET_PATTERN.test(targetPath)) {
    return { ok: false, error: t('forbiddenReason') }
  }
  return trashRealItem(targetPath, hostOverride)
}
