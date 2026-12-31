/**
 * 贴图截图 · 纯逻辑层
 *
 * 本文件只在类型上依赖 @ztools/declarative-ui，不导入任何运行时模块，
 * 因此可以直接用 node --test 跑单元测试。所有宿主能力通过 env 注入：
 *   env.captureRegion(params)      唤起宿主框选截图遮罩，取消时返回 null
 *   env.pinImage({dataUrl|path})   把图片钉到屏幕上，返回 { pinId, width, height }
 *   env.readClipboardImage()       读取剪贴板图片，返回 { image } 或 { tempFile }
 *   env.closePinnedImages()        关闭全部贴图，返回关闭数量
 */
import type {
  CaptureRegionOptions,
  CaptureRegionResult,
  PinImageOptions,
  PinImageResult
} from '@ztools/declarative-ui'

/** 剪贴板图片读取结果的两种形态：Base64 Data URL 或宿主缓存文件路径 */
export interface ClipboardImagePayload {
  image?: string
  tempFile?: string
  path?: string
}

/** 贴图结果的宽松形态，兼容宿主只回部分字段的情况 */
export interface PinResultLike {
  pinId?: string
  width?: number
  height?: number
}

export interface PinshotEnv {
  captureRegion(params: CaptureRegionOptions): Promise<CaptureRegionResult | null>
  pinImage(options: PinImageOptions): Promise<PinImageResult | PinResultLike>
  readClipboardImage(): Promise<ClipboardImagePayload | null>
  closePinnedImages(): Promise<number>
}

/** 失败发生的阶段，用于给用户更准确的中文提示 */
export type FailureStage = 'capture' | 'pin' | 'clipboard-read' | 'clipboard-copy' | 'ocr' | 'close'

export type CaptureOutcome =
  | { status: 'canceled' }
  | { status: 'pinned'; byHost: boolean; pinId: string; width: number; height: number; path: string }
  | { status: 'ocr'; text: string; empty: boolean }
  | { status: 'saved'; path: string; copied: boolean }
  | { status: 'saved-only'; path: string; reason: string }
  | { status: 'copied'; copied: boolean; path: string }
  | { status: 'empty' }
  | { status: 'closed'; count: number }
  | { status: 'error'; error: string; permission: boolean; stage?: FailureStage }

/** 宿主没给 clipboardError 时用的兜底错误码 */
export const CLIPBOARD_UNAVAILABLE = 'CLIPBOARD_UNAVAILABLE'

/** 宿主没有回传图片数据 */
export const NO_IMAGE_DATA = 'NO_IMAGE_DATA'

/** 截图遮罩的通用参数：工具栏开启、可标注、可贴图、可 OCR */
export const CAPTURE_TOOLBAR_PARAMS: Readonly<CaptureRegionOptions> = Object.freeze({
  showToolbar: true,
  autoFinishOnSelect: false,
  allowResize: true,
  allowAnnotate: true,
  allowPin: true,
  allowOcr: true,
  restoreWindow: false
})

/**
 * 截图并贴图：不复制到剪贴板，遮罩里双击选区 / 回车 / 点「完成」都会直接贴图。
 * 宿主把「双击选区」和主按钮当成同一个提交动作，所以两者只能统一指向贴图。
 * returnDataUrl 用于拿回图片数据、由插件贴到选区位置。
 */
export const CAPTURE_PIN_PARAMS: Readonly<CaptureRegionOptions> = Object.freeze({
  ...CAPTURE_TOOLBAR_PARAMS,
  copyToClipboard: false,
  saveToFile: false,
  returnDataUrl: true
})

/** 只截图不贴图：复制 + 保存，不返回 base64，避免大图占用 IPC */
export const CAPTURE_COPY_PARAMS: Readonly<CaptureRegionOptions> = Object.freeze({
  ...CAPTURE_TOOLBAR_PARAMS,
  copyToClipboard: true,
  saveToFile: true,
  returnDataUrl: false
})

const PERMISSION_PATTERN =
  /PERMISSION_DENIED|PLUGIN_PERMISSION_REQUIRED|permission denied|not authorized|Path is not authorized|未授权|没有权限|拒绝访问/i

/** 把未知异常收敛成可展示的文案 */
export function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.error === 'string') return record.error
    if (typeof record.message === 'string') return record.message
    if (typeof record.code === 'string') return record.code
  }
  try {
    const serialized = JSON.stringify(value ?? '')
    return serialized && serialized !== '""' ? serialized : 'UNKNOWN_ERROR'
  } catch {
    return 'UNKNOWN_ERROR'
  }
}

/** 判断一个错误是否属于权限问题（用于给用户更明确的提示） */
export function isPermissionError(value: unknown): boolean {
  if (!value) return false
  if (typeof value === 'string') return PERMISSION_PATTERN.test(value)
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const code = typeof record.code === 'string' ? record.code : typeof record.errorCode === 'string' ? record.errorCode : ''
    const message = typeof record.message === 'string' ? record.message : typeof record.error === 'string' ? record.error : ''
    return PERMISSION_PATTERN.test(code) || PERMISSION_PATTERN.test(message)
  }
  return false
}

/** 把未知异常收敛成 { status:'error', error, permission, stage? } */
export function toErrorResult(err: unknown, stage?: FailureStage): CaptureOutcome {
  const message = errorMessage(err)
  const permission = isPermissionError(err) || PERMISSION_PATTERN.test(message)
  return stage ? { status: 'error', error: message, permission, stage } : { status: 'error', error: message, permission }
}

/** 宿主 clipboardError 为空时回落到统一错误码 */
function clipboardFailureReason(shot: RawShot): string {
  const reason = typeof shot.clipboardError === 'string' ? shot.clipboardError.trim() : ''
  return reason || CLIPBOARD_UNAVAILABLE
}

type RawShot = CaptureRegionResult & Record<string, unknown>

/**
 * 归一化宿主返回值：兼容包了一层 data 的旧回包，以及 canceled / ok:false 等写法。
 * 先判外层成功标记，避免 { success:false, data:{} } 被当成「用户取消」。
 */
function normalizeShot(raw: unknown): RawShot | null {
  if (!raw || typeof raw !== 'object') return null
  const outer = raw as Record<string, unknown>
  if (outer.canceled === true || outer.cancelled === true) return null
  if (outer.ok === false || outer.success === false) {
    throw new Error(errorMessage(outer.error ?? outer.message))
  }
  const innerRaw = outer.data
  const inner =
    innerRaw && typeof innerRaw === 'object' && !Array.isArray(innerRaw) ? (innerRaw as Record<string, unknown>) : outer
  const shot = inner as RawShot
  if (shot.canceled === true || shot.cancelled === true) return null
  if (shot.ok === false || shot.success === false) {
    throw new Error(errorMessage(shot.error ?? shot.message))
  }
  if (!shot.rect && !shot.dataUrl && !shot.path && !shot.tempFile && shot.pinned !== true && !shot.action) return null
  return shot
}

/** OCR 分支：识别失败、复制失败都要如实上报，不能提示「已识别文字并复制」 */
function ocrOutcome(shot: RawShot): CaptureOutcome | null {
  if (shot.action !== 'ocr') return null
  const ocrError = typeof shot.ocrError === 'string' ? shot.ocrError.trim() : ''
  if (ocrError) return { status: 'error', error: ocrError, permission: isPermissionError(ocrError), stage: 'ocr' }
  // 无文字可复制时宿主也会回 copied:false，先判 ocrEmpty，避免空结果被误报成复制失败
  if (shot.ocrEmpty === true) {
    return { status: 'ocr', text: '', empty: true }
  }
  if (shot.copied === false) {
    return { status: 'error', error: clipboardFailureReason(shot), permission: false, stage: 'clipboard-copy' }
  }
  return {
    status: 'ocr',
    text: typeof shot.ocrText === 'string' ? shot.ocrText : '',
    empty: false
  }
}

/** 截图遮罩里点「贴图」时宿主已经贴好了，插件不重复贴 */
function hostPinnedOutcome(shot: RawShot, path: string): CaptureOutcome {
  return {
    status: 'pinned',
    byHost: true,
    pinId: typeof shot.pinId === 'string' ? shot.pinId : '',
    width: toDimension(shot.width),
    height: toDimension(shot.height),
    path
  }
}

/**
 * 框选截图后贴到屏幕（Snipaste 式）
 * - 双击选区 / 回车 / 点「完成」：遮罩返回 confirm，用 dataUrl + 选区 rect 贴图
 * - 点「贴图」：宿主已经完成贴图，这里只做提示
 * - 「另存为」/ OCR：只给提示，不贴图
 */
export async function captureAndPin(
  env: PinshotEnv,
  params: Readonly<CaptureRegionOptions> = CAPTURE_PIN_PARAMS
): Promise<CaptureOutcome> {
  let shot: RawShot | null = null
  try {
    shot = normalizeShot(await env.captureRegion(params))
  } catch (err) {
    return toErrorResult(err, 'capture')
  }
  if (!shot) return { status: 'canceled' }

  if (shot.pinned === true || shot.action === 'pin') {
    return hostPinnedOutcome(shot, typeof shot.path === 'string' ? shot.path : '')
  }
  const ocr = ocrOutcome(shot)
  if (ocr) return ocr
  if (shot.action === 'save-as') {
    return { status: 'saved', path: typeof shot.savedAsPath === 'string' ? shot.savedAsPath : shot.path || '', copied: false }
  }

  const dataUrl = typeof shot.dataUrl === 'string' ? shot.dataUrl : ''
  if (!dataUrl) return { status: 'error', error: NO_IMAGE_DATA, permission: false, stage: 'capture' }

  try {
    const pinned = await env.pinImage({ dataUrl, ...(shot.rect ? { rect: shot.rect } : {}) })
    return {
      status: 'pinned',
      byHost: false,
      pinId: typeof pinned?.pinId === 'string' ? pinned.pinId : '',
      width: toDimension(pinned?.width ?? shot.width),
      height: toDimension(pinned?.height ?? shot.height),
      path: typeof shot.path === 'string' ? shot.path : ''
    }
  } catch (err) {
    return toErrorResult(err, 'pin')
  }
}

/** 只截图：复制到剪贴板并保存到 ZTools 截图目录，不自动贴图 */
export async function captureCopy(env: PinshotEnv): Promise<CaptureOutcome> {
  let shot: RawShot | null = null
  try {
    shot = normalizeShot(await env.captureRegion(CAPTURE_COPY_PARAMS))
  } catch (err) {
    return toErrorResult(err, 'capture')
  }
  if (!shot) return { status: 'canceled' }

  if (shot.pinned === true || shot.action === 'pin') return hostPinnedOutcome(shot, '')
  const ocr = ocrOutcome(shot)
  if (ocr) return ocr
  if (typeof shot.savedAsPath === 'string' && shot.savedAsPath) {
    return { status: 'saved', path: shot.savedAsPath, copied: shot.copied !== false }
  }

  const path = typeof shot.path === 'string' ? shot.path : ''
  // 只有宿主明确回 copied:false 才算复制失败（旧宿主不回该字段时保持「已复制」语义）
  if (shot.copied === false) {
    // 没有落盘路径时不能谎报「已保存」，直接走复制失败分支
    if (!path.trim()) {
      return { status: 'error', error: clipboardFailureReason(shot), permission: false, stage: 'clipboard-copy' }
    }
    return { status: 'saved-only', path, reason: clipboardFailureReason(shot) }
  }
  return { status: 'copied', copied: true, path }
}

/** 把剪贴板里的图片直接贴到屏幕 */
export async function pinClipboardImage(env: PinshotEnv): Promise<CaptureOutcome> {
  let raw: ClipboardImagePayload | null
  try {
    raw = await env.readClipboardImage()
  } catch (err) {
    return toErrorResult(err, 'clipboard-read')
  }
  const outer = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const image = outer?.data && typeof outer.data === 'object' ? (outer.data as ClipboardImagePayload) : (raw as ClipboardImagePayload | null)
  const dataUrl = typeof image?.image === 'string' ? image.image : ''
  const filePath = typeof image?.tempFile === 'string' ? image.tempFile : typeof image?.path === 'string' ? image.path : ''

  if (!dataUrl && !filePath) return { status: 'empty' }

  try {
    const pinned = dataUrl ? await env.pinImage({ dataUrl }) : await env.pinImage({ path: filePath })
    return {
      status: 'pinned',
      byHost: false,
      pinId: typeof pinned?.pinId === 'string' ? pinned.pinId : '',
      width: toDimension(pinned?.width),
      height: toDimension(pinned?.height),
      path: ''
    }
  } catch (err) {
    return toErrorResult(err, 'pin')
  }
}

/** 关闭屏幕上所有贴图 */
export async function closeAllPins(env: PinshotEnv): Promise<CaptureOutcome> {
  try {
    const count = await env.closePinnedImages()
    return { status: 'closed', count: Number.isFinite(count) ? count : 0 }
  } catch (err) {
    return toErrorResult(err, 'close')
  }
}

function toDimension(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}
