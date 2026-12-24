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

export type CaptureOutcome =
  | { status: 'canceled' }
  | { status: 'pinned'; byHost: boolean; pinId: string; width: number; height: number; path: string }
  | { status: 'ocr'; text: string; empty: boolean }
  | { status: 'saved'; path: string; copied: boolean }
  | { status: 'copied'; copied: boolean; path: string }
  | { status: 'empty' }
  | { status: 'closed'; count: number }
  | { status: 'error'; error: string; permission: boolean }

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

const PERMISSION_PATTERN = /PERMISSION_DENIED|permission denied|not authorized|Path is not authorized|未授权|没有权限|拒绝访问/i

/** 把未知异常收敛成可展示的文案 */
export function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.error === 'string') return record.error
    if (typeof record.message === 'string') return record.message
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

/** 把未知异常收敛成 { status:'error', error, permission } */
export function toErrorResult(err: unknown): CaptureOutcome {
  const message = errorMessage(err)
  return { status: 'error', error: message, permission: isPermissionError(err) || PERMISSION_PATTERN.test(message) }
}

type RawShot = CaptureRegionResult & Record<string, unknown>

/** 归一化宿主返回值：兼容包了一层 data 的旧回包，以及 canceled / ok:false 等写法 */
function normalizeShot(raw: unknown): RawShot | null {
  if (!raw || typeof raw !== 'object') return null
  const outer = raw as Record<string, unknown>
  const inner = outer.data && typeof outer.data === 'object' && !Array.isArray(outer.data) ? outer.data : outer
  const shot = inner as RawShot
  if (shot.canceled === true || (shot as Record<string, unknown>).cancelled === true) return null
  if (shot.ok === false || (shot as Record<string, unknown>).success === false) {
    throw new Error(errorMessage(shot.error))
  }
  if (!shot.rect && !shot.dataUrl && !shot.path && !shot.tempFile && shot.pinned !== true && !shot.action) return null
  return shot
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
  let raw: CaptureRegionResult | null
  try {
    raw = await env.captureRegion(params)
  } catch (err) {
    return toErrorResult(err)
  }
  const shot = normalizeShot(raw)
  if (!shot) return { status: 'canceled' }

  if (shot.pinned === true || shot.action === 'pin') {
    return {
      status: 'pinned',
      byHost: true,
      pinId: typeof shot.pinId === 'string' ? shot.pinId : '',
      width: toDimension(shot.width),
      height: toDimension(shot.height),
      path: typeof shot.path === 'string' ? shot.path : ''
    }
  }
  if (shot.action === 'ocr') {
    return { status: 'ocr', text: typeof shot.ocrText === 'string' ? shot.ocrText : '', empty: shot.ocrEmpty === true }
  }
  if (shot.action === 'save-as') {
    return { status: 'saved', path: typeof shot.savedAsPath === 'string' ? shot.savedAsPath : shot.path || '', copied: false }
  }

  const dataUrl = typeof shot.dataUrl === 'string' ? shot.dataUrl : ''
  if (!dataUrl) return { status: 'error', error: 'NO_IMAGE_DATA', permission: false }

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
    return toErrorResult(err)
  }
}

/** 只截图：复制到剪贴板并保存到 ZTools 截图目录，不自动贴图 */
export async function captureCopy(env: PinshotEnv): Promise<CaptureOutcome> {
  let raw: CaptureRegionResult | null
  try {
    raw = await env.captureRegion(CAPTURE_COPY_PARAMS)
  } catch (err) {
    return toErrorResult(err)
  }
  const shot = normalizeShot(raw)
  if (!shot) return { status: 'canceled' }

  if (shot.pinned === true || shot.action === 'pin') {
    return {
      status: 'pinned',
      byHost: true,
      pinId: typeof shot.pinId === 'string' ? shot.pinId : '',
      width: toDimension(shot.width),
      height: toDimension(shot.height),
      path: ''
    }
  }
  if (shot.action === 'ocr') {
    return { status: 'ocr', text: typeof shot.ocrText === 'string' ? shot.ocrText : '', empty: shot.ocrEmpty === true }
  }
  if (typeof shot.savedAsPath === 'string' && shot.savedAsPath) {
    return { status: 'saved', path: shot.savedAsPath, copied: shot.copied === true }
  }
  return {
    status: 'copied',
    copied: shot.copied === true,
    path: typeof shot.path === 'string' ? shot.path : ''
  }
}

/** 把剪贴板里的图片直接贴到屏幕 */
export async function pinClipboardImage(env: PinshotEnv): Promise<CaptureOutcome> {
  let raw: ClipboardImagePayload | null
  try {
    raw = await env.readClipboardImage()
  } catch (err) {
    return toErrorResult(err)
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
    return toErrorResult(err)
  }
}

/** 关闭屏幕上所有贴图 */
export async function closeAllPins(env: PinshotEnv): Promise<CaptureOutcome> {
  try {
    const count = await env.closePinnedImages()
    return { status: 'closed', count: Number.isFinite(count) ? count : 0 }
  } catch (err) {
    return toErrorResult(err)
  }
}

function toDimension(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}
