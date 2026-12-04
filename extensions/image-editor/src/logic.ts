import { resolveErrorMessage } from './error-i18n.js'
import { t } from './i18n.js'
import type {
  ImageCapabilityState,
  ImageCropRect,
  ImageEditorSettings,
  ImageInspectMeta,
  ImageOutputFormat,
  ImageProcessResponse,
  ImageQueueItem,
  ToolCapabilityStatus
} from './types.js'

export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff', '.tif'] as const
export const IMAGE_SUPPORTED_TEXT = 'PNG / JPG / WebP / BMP / GIF / TIFF'

export const DEFAULT_EDITOR_SETTINGS: ImageEditorSettings = {
  format: 'png',
  scaleMode: 'source',
  customWidth: '',
  cropPreset: 'none',
  freeCropText: '',
  rotate: 0,
  flip: 'none',
  watermarkText: '',
  watermarkPosition: 'bottom-right',
  watermarkOpacity: '0.6',
  cornerRadius: '0',
  framePadding: '0',
  frameTheme: 'none'
}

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

let reqSeq = 0
function nextId(prefix = 'imged'): string {
  reqSeq = (reqSeq + 1) % 1_000_000
  return `${prefix}_${Date.now()}_${reqSeq}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function fileNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

export function stripExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  return idx > 0 ? fileName.slice(0, idx) : fileName
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB']
  let val = bytes / 1024
  let i = 0
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024
    i += 1
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`
}

export function extensionForFormat(format: ImageOutputFormat): string {
  return format === 'jpeg' ? 'jpg' : format
}

export function buildEditedFileName(sourcePath: string, format: ImageOutputFormat): string {
  const stem = stripExtension(fileNameOf(sourcePath))
  return `${stem}_edited.${extensionForFormat(format)}`
}

export function joinOutputPath(dirPath: string, fileName: string): string {
  const sep = dirPath.includes('\\') || /^[A-Za-z]:/.test(dirPath) ? '\\' : '/'
  return `${dirPath.replace(/[\\/]+$/, '')}${sep}${fileName}`
}

/** 解析自由像素裁剪表达式 `x,y,width,height`（允许 x=0, y=0，严禁用 !val 误判 0） */
export function parseFreeCropExpression(raw: string): ImageCropRect | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parts = trimmed.split(/[\s,xX×]+/).filter(Boolean)
  if (parts.length !== 4) return null
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => !Number.isSafeInteger(n))) return null
  const [x, y, width, height] = nums as [number, number, number, number]
  if (x < 0 || y < 0 || width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

/** 根据原图尺寸与裁剪预设计算居中比例裁剪框或自由裁剪框 */
export function resolveCropRect(
  meta: Pick<ImageInspectMeta, 'width' | 'height'> | null,
  settings: Pick<ImageEditorSettings, 'cropPreset' | 'freeCropText'>
): ImageCropRect | null {
  if (settings.cropPreset === 'none') return null
  if (settings.cropPreset === 'free') {
    const rect = parseFreeCropExpression(settings.freeCropText)
    if (!rect) return null
    if (!meta) return rect
    const clampedX = Math.min(rect.x, Math.max(0, meta.width - 1))
    const clampedY = Math.min(rect.y, Math.max(0, meta.height - 1))
    const clampedW = Math.min(rect.width, Math.max(1, meta.width - clampedX))
    const clampedH = Math.min(rect.height, Math.max(1, meta.height - clampedY))
    return { x: clampedX, y: clampedY, width: clampedW, height: clampedH }
  }
  if (!meta || meta.width <= 0 || meta.height <= 0) return null
  const ratioMap: Record<'1:1' | '16:9' | '4:3', number> = {
    '1:1': 1,
    '16:9': 16 / 9,
    '4:3': 4 / 3
  }
  const targetRatio = ratioMap[settings.cropPreset]
  const currentRatio = meta.width / meta.height
  if (currentRatio > targetRatio) {
    const width = Math.max(1, Math.round(meta.height * targetRatio))
    const x = Math.max(0, Math.floor((meta.width - width) / 2))
    return { x, y: 0, width, height: meta.height }
  }
  const height = Math.max(1, Math.round(meta.width / targetRatio))
  const y = Math.max(0, Math.floor((meta.height - height) / 2))
  return { x: 0, y, width: meta.width, height }
}

/** 解析目标缩放宽度（像素）；不缩放时返回 undefined */
export function resolveTargetWidth(settings: Pick<ImageEditorSettings, 'scaleMode' | 'customWidth'>): number | undefined {
  if (settings.scaleMode === 'source') return undefined
  if (settings.scaleMode === 'custom') {
    const n = Number(settings.customWidth.trim())
    return Number.isSafeInteger(n) && n >= 16 && n <= 16384 ? n : undefined
  }
  return Number(settings.scaleMode)
}

/** 根据原图真实尺寸与当前参数推算预计输出分辨率 */
export function estimateOutputDimensions(
  meta: ImageInspectMeta | null,
  settings: ImageEditorSettings
): { width: number; height: number } | null {
  if (!meta || meta.width <= 0 || meta.height <= 0) return null
  const crop = resolveCropRect(meta, settings)
  let width = crop ? crop.width : meta.width
  let height = crop ? crop.height : meta.height

  const targetWidth = resolveTargetWidth(settings)
  if (targetWidth !== undefined && targetWidth !== width) {
    height = Math.max(1, Math.round((height * targetWidth) / width))
    width = targetWidth
  }

  if (settings.rotate === 90 || settings.rotate === 270) {
    const swapped = width
    width = height
    height = swapped
  }

  const padding = Number(settings.framePadding)
  if (settings.frameTheme !== 'none' && Number.isFinite(padding) && padding > 0) {
    width += Math.floor(padding) * 2
    height += Math.floor(padding) * 2
  }
  return { width, height }
}

/** 生成当前启用的编辑步骤摘要 */
export function summarizeActiveSteps(settings: ImageEditorSettings): string[] {
  const steps: string[] = []
  if (resolveTargetWidth(settings) !== undefined) steps.push(t('stepResize'))
  if (settings.cropPreset !== 'none') steps.push(t('stepCrop'))
  if (settings.rotate !== 0) steps.push(`${t('stepRotate')} ${settings.rotate}°`)
  if (settings.flip !== 'none') steps.push(t('stepFlip'))
  if (settings.watermarkText.trim()) steps.push(t('stepWatermark'))
  const radius = Number(settings.cornerRadius)
  if (Number.isFinite(radius) && radius > 0) steps.push(`${t('stepRadius')} ${Math.floor(radius)}px`)
  const padding = Number(settings.framePadding)
  if (settings.frameTheme !== 'none' && Number.isFinite(padding) && padding > 0) {
    steps.push(`${t('stepFrame')} +${Math.floor(padding)}px`)
  }
  return steps
}

/** 构造发往宿主 `tool_image_process` 的结构化请求载荷（与 `ToolPathSlot` 规范一致） */
export function buildImageProcessPayload(
  item: Pick<ImageQueueItem, 'path' | 'meta'>,
  outputPath: string,
  settings: ImageEditorSettings
): Record<string, unknown> {
  const crop = resolveCropRect(item.meta, settings)
  const targetWidth = resolveTargetWidth(settings)
  const radius = Number(settings.cornerRadius)
  const padding = Number(settings.framePadding)
  const opacity = Number(settings.watermarkOpacity)

  const payload: Record<string, unknown> = {
    taskId: nextId('imgjob'),
    input: { path: item.path },
    output: { path: outputPath },
    overwrite: true,
    format: settings.format
  }

  if (targetWidth !== undefined) {
    payload.width = targetWidth
    payload.keepAspectRatio = true
  }
  if (crop) {
    payload.crop = crop
  }
  if (settings.rotate !== 0) {
    payload.rotate = settings.rotate
  }
  if (settings.flip !== 'none') {
    payload.flip = settings.flip
  }
  if (settings.watermarkText.trim()) {
    payload.watermarkText = settings.watermarkText.trim().slice(0, 120)
    payload.watermarkOpacity = Number.isFinite(opacity) && opacity > 0 && opacity <= 1 ? opacity : 0.6
  }
  if (Number.isFinite(radius) && radius > 0) {
    payload.borderRadiusPx = Math.floor(radius)
  }
  if (settings.frameTheme !== 'none' && Number.isFinite(padding) && padding > 0) {
    payload.paddingPx = Math.floor(padding)
    payload.backgroundColor = settings.frameTheme
  }

  return payload
}

async function callHost(
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 60_000,
  fallbackError = t('errProcessFailed')
): Promise<{ ok: boolean; data?: unknown; error?: string; errorCode?: string }> {
  const fn = (globalThis as unknown as { __ztoolsElectron?: HostBridge }).__ztoolsElectron?.transport?.methods?.[method]
  if (typeof fn !== 'function') {
    return { ok: false, error: t('errUpgradeClient'), errorCode: 'METHOD_NOT_AVAILABLE' }
  }
  const isDialog = method === 'window_show_open_dialog' || method === 'window_show_save_dialog'
  try {
    const raw = await fn({
      messageId: nextId(method.slice(0, 16)),
      params,
      ...(!isDialog ? { timeoutMs } : {})
    })
    if (!isObject(raw) || raw.success !== true) {
      return {
        ok: false,
        error: resolveErrorMessage(raw?.error ?? raw, fallbackError),
        ...(isObject(raw?.error) && typeof raw.error.code === 'string' ? { errorCode: raw.error.code } : {})
      }
    }
    return { ok: true, data: raw.data }
  } catch (err) {
    return {
      ok: false,
      error: resolveErrorMessage(err, fallbackError)
    }
  }
}

/** 查询宿主 `image.inspect` 与 `image.process` 能力就绪状态 */
export async function probeImageCapabilities(): Promise<ImageCapabilityState> {
  const res = await callHost('tool_runtime_capabilities', {}, 10_000)
  if (!res.ok || !isObject(res.data) || !Array.isArray(res.data.capabilities)) {
    return { inspectStatus: 'unsupported', processStatus: 'unsupported', overallStatus: 'unsupported' }
  }
  const findStatus = (primitiveId: string): ToolCapabilityStatus => {
    const cap = (res.data as { capabilities: unknown[] }).capabilities.find(
      (item) => isObject(item) && item.primitiveId === primitiveId
    )
    if (!isObject(cap)) return 'unsupported'
    return cap.status === 'ready' || cap.status === 'needs_provisioning' ? cap.status : 'unsupported'
  }
  const inspectStatus = findStatus('image.inspect')
  const processStatus = findStatus('image.process')
  const overallStatus: ToolCapabilityStatus =
    inspectStatus === 'unsupported' || processStatus === 'unsupported'
      ? 'unsupported'
      : inspectStatus === 'ready' && processStatus === 'ready'
        ? 'ready'
        : 'needs_provisioning'
  return { inspectStatus, processStatus, overallStatus }
}

/** 按需准备图像能力引擎 */
export async function ensureImageCapabilities(): Promise<{ ok: boolean; error?: string }> {
  for (const primitiveId of ['image.inspect', 'image.process'] as const) {
    const res = await callHost('tool_runtime_ensure', { primitiveId }, 120_000)
    if (!res.ok) {
      return { ok: false, error: resolveErrorMessage(res, t('toastEngineFailed')) }
    }
  }
  return { ok: true }
}

/** 调用宿主 `tool_image_inspect` 读取图片真实尺寸与格式 */
export async function inspectImageFile(filePath: string): Promise<{ ok: boolean; meta?: ImageInspectMeta; error?: string }> {
  const res = await callHost('tool_image_inspect', { inputs: [{ path: filePath }] }, 20_000)
  if (!res.ok || !isObject(res.data)) {
    return { ok: false, error: resolveErrorMessage(res, t('inspectFailedText')) }
  }
  const items = Array.isArray(res.data.items) ? res.data.items : null
  const first = items && items.length > 0 && isObject(items[0]) ? items[0] : res.data
  const width = Number(first.width)
  const height = Number(first.height)
  const sizeBytes = Number(first.sizeBytes ?? first.size ?? 0)
  const format = typeof first.format === 'string' && first.format.trim() ? first.format.trim().toLowerCase() : ''
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 || !format) {
    return { ok: false, error: t('errInvalidHostResult') }
  }
  return {
    ok: true,
    meta: {
      width: Math.floor(width),
      height: Math.floor(height),
      format,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? Math.floor(sizeBytes) : 0,
      ...(typeof first.hasAlpha === 'boolean' ? { hasAlpha: first.hasAlpha } : {})
    }
  }
}

/** 调用宿主 `tool_image_process` 执行真实图像处理并落盘 */
export async function processImageFile(
  item: Pick<ImageQueueItem, 'path' | 'meta'>,
  outputPath: string,
  settings: ImageEditorSettings
): Promise<{ ok: boolean; result?: ImageProcessResponse; error?: string }> {
  const payload = buildImageProcessPayload(item, outputPath, settings)
  const res = await callHost('tool_image_process', payload, 120_000)
  if (!res.ok || !isObject(res.data)) {
    return { ok: false, error: resolveErrorMessage(res, t('errProcessFailed')) }
  }
  const d = res.data
  const outputBytes = Number(d.outputBytes ?? d.sizeBytes ?? d.size ?? 0)
  if (!Number.isFinite(outputBytes) || outputBytes < 0) {
    return { ok: false, error: t('errInvalidHostResult') }
  }
  const width = typeof d.width === 'number' && Number.isFinite(d.width) ? Math.floor(d.width) : undefined
  const height = typeof d.height === 'number' && Number.isFinite(d.height) ? Math.floor(d.height) : undefined
  const durationMs =
    typeof d.durationMs === 'number' && Number.isFinite(d.durationMs) && d.durationMs >= 0
      ? Math.floor(d.durationMs)
      : undefined
  return {
    ok: true,
    result: {
      outputPath: typeof d.outputPath === 'string' && d.outputPath ? d.outputPath : outputPath,
      outputBytes: Math.floor(outputBytes),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(typeof d.format === 'string' && d.format ? { format: d.format } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(typeof d.previewDataUrl === 'string' && d.previewDataUrl.startsWith('data:image/')
        ? { previewDataUrl: d.previewDataUrl }
        : {})
    }
  }
}

function extractDialogPaths(data: unknown): string[] {
  if (!isObject(data)) return []
  const out: string[] = []
  if (typeof data.filePath === 'string' && data.filePath.trim()) out.push(data.filePath.trim())
  if (typeof data.folderPath === 'string' && data.folderPath.trim()) out.push(data.folderPath.trim())
  if (Array.isArray(data.filePaths)) {
    for (const item of data.filePaths) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim())
      else if (isObject(item) && typeof item.path === 'string' && item.path.trim()) out.push(item.path.trim())
    }
  }
  return Array.from(new Set(out))
}

export function isSupportedImagePath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** 通过系统弹窗多选图片文件 */
export async function pickImageFiles(): Promise<{ paths: string[]; canceled?: boolean; error?: string }> {
  const res = await callHost(
    'window_show_open_dialog',
    {
      title: t('pickImagesTitle'),
      filters: [{ name: t('pickImagesFilterName'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tiff'] }],
      properties: ['openFile', 'multiSelections']
    },
    60_000,
    t('errPickImagesFailed')
  )
  if (!res.ok) {
    return { paths: [], error: resolveErrorMessage(res.error, t('errPickImagesFailed')) }
  }
  if (!isObject(res.data)) {
    return { paths: [], error: t('errInvalidHostResult') }
  }
  if (res.data.canceled === true) {
    return { paths: [], canceled: true }
  }
  return { paths: extractDialogPaths(res.data).filter(isSupportedImagePath) }
}

/** 选择批量导出目录 */
export async function pickExportDirectory(): Promise<string | null> {
  const res = await callHost('window_show_open_dialog', {
    title: t('pickOutputDirTitle'),
    properties: ['openDirectory', 'createDirectory']
  })
  if (!res.ok || !isObject(res.data) || res.data.canceled === true) return null
  return extractDialogPaths(res.data)[0] ?? null
}

/** 单张另存为弹窗 */
export async function pickSaveImagePath(sourcePath: string, format: ImageOutputFormat): Promise<string | null> {
  const ext = extensionForFormat(format)
  const res = await callHost('window_show_save_dialog', {
    title: t('saveImageTitle'),
    defaultName: buildEditedFileName(sourcePath, format),
    filters: [{ name: format.toUpperCase(), extensions: [ext] }]
  })
  if (!res.ok || !isObject(res.data) || res.data.canceled === true) return null
  return extractDialogPaths(res.data)[0] ?? null
}

/**
 * 读取剪贴板中的图片文件路径或临时落盘图片路径（不造假数据：剪贴板无有效图片路径时返回空数组）。
 */
export async function readClipboardImagePaths(): Promise<string[]> {
  // 1. 优先尝试读取剪贴板复制的图片文件列表
  const filesRes = await callHost('clipboard_read_files', {}, 5000)
  if (filesRes.ok) {
    const rawFiles = Array.isArray(filesRes.data)
      ? filesRes.data
      : isObject(filesRes.data) && Array.isArray(filesRes.data.files)
        ? filesRes.data.files
        : []
    const matched = rawFiles
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((p) => p.trim())
      .filter(isSupportedImagePath)
    if (matched.length > 0) return matched
  }

  // 2. 尝试读取剪贴板纯位图（宿主若支持返回临时文件路径 path 则直接导入）
  const imgRes = await callHost('clipboard_read_image', {}, 5000)
  if (imgRes.ok && isObject(imgRes.data) && typeof imgRes.data.path === 'string' && imgRes.data.path.trim()) {
    return [imgRes.data.path.trim()]
  }
  return []
}
