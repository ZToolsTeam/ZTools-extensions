/**
 * AI 视频补帧 (RIFE 60/120fps) 与画质超分增强业务逻辑层 (AiVideo Logic)
 * 按导入规则接入视频与首帧参考图，校验参数并调用 AiVideoPlugin / 宿主增强接口
 */

import {
  FileImportOptions,
  FileImportResult,
  FileImportRules,
  FileImportTransport,
  ImportedFile,
  collectFolderFiles,
  expandInputPaths,
  friendlyFileError,
  pickFiles,
  pickFolder
} from './file-import.js'
import {
  callHostTransport,
  formatBytes,
  getRealFileSize,
  invokePluginService,
  isRealElectronHost,
  showRealItemInFolder
} from './native-ipc.js'

export { formatBytes }

export interface AiVideoModelPreset {
  id: string
  title: string
  subtitle: string
  tag: string
  modelEngine: string
  defaultFps: '60fps' | '120fps' | 'source'
}

export interface AiVideoFileItem {
  id: string
  name: string
  path: string
  parentDir: string
  extension: string
  /** 字节数；宿主未返回时为 null（界面显示「大小未识别」） */
  sizeBytes: number | null
  sourceFps: number | null
  sourceResolution: string
  outputSizeBytes?: number
  outputPath?: string
}

interface AiVideoHostOutput {
  ok?: boolean
  error?: string
  outputPath?: string
  path?: string
  filePath?: string
  outputBytes?: number
  sizeBytes?: number
  outputSizeBytes?: number
  size?: number
  results?: AiVideoHostOutput[]
}

export interface AiVideoBatchConfig {
  modelId: string
  targetFps: '60fps' | '120fps' | 'source'
  targetResolution: '4k_2160p' | '2k_1440p' | '1080p_fhd'
  videoEncoder: 'hevc_nvenc' | 'h264' | 'av1'
  sceneChangeProtection: boolean
  outputDir?: string
}

export interface AiVideoProcessedItemResult {
  inputPath: string
  outputPath: string
  sizeBytes: number
  ok: boolean
  error?: string
}

export interface AiVideoBatchResult {
  ok: boolean
  processedCount: number
  modelId: string
  targetFps: string
  targetResolution: string
  videoEncoder: string
  totalOutputBytes: number
  outputs: AiVideoProcessedItemResult[]
  error?: string
  fromFallback?: boolean
}

export type AiVideoHostOverride = Parameters<typeof callHostTransport>[2]

export function isAiVideoHostReady(hostOverride?: unknown): boolean {
  if (isRealElectronHost(hostOverride)) return true
  if (hostOverride !== undefined && hostOverride !== null) return true
  return false
}

export const HOST_UNAVAILABLE_ERROR = 'HOST_UNAVAILABLE: 需要在 ZTools 客户端中运行'

export const FORBIDDEN_VIDEO_PATH = /(?:^|[\\/])Windows[\\/]System32(?:[\\/]|$)|\.\.[\\/]/i

export const AI_VIDEO_MODELS: AiVideoModelPreset[] = [
  {
    id: 'rife-v4-6',
    title: 'RIFE v4.6 光流丝滑补帧 (24/30fps → 60/120fps)',
    subtitle: '实时双向光流运动估计，消除低帧率视频卡顿并开启转场防果冻保护',
    tag: 'RIFE v4.6 补帧',
    modelEngine: 'rife-v4.6-ncnn-vulkan',
    defaultFps: '60fps'
  },
  {
    id: 'real-cugan-pro',
    title: 'Real-CUGAN 视频超分与线条锐化',
    subtitle: '专为动漫番剧、游戏录屏与演示视频打造的 2x/4x 时域稳定超分辨率模型',
    tag: 'Real-CUGAN 超分',
    modelEngine: 'realcugan-se-up2x-denoise2x',
    defaultFps: '60fps'
  },
  {
    id: 'basicvsr-plusplus',
    title: 'BasicVSR++ 多帧时域细节重建',
    subtitle: '利用前后双向多帧上下文特征聚合，恢复老旧模糊视频高频纹理细节',
    tag: 'BasicVSR++ 重建',
    modelEngine: 'basicvsr-plusplus-fp16',
    defaultFps: 'source'
  },
  {
    id: 'lowlight-video-denoise',
    title: '暗光视频智能时域降噪与动态范围拓展',
    subtitle: '消除夜间拍摄高 ISO 彩色噪点与频闪，提升暗部层次感',
    tag: '暗光智能降噪',
    modelEngine: 'fastdvdnet-hdr-vulkan',
    defaultFps: 'source'
  }
]

export const AI_VIDEO_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.flv',
  '.webm',
  '.wmv',
  '.ts',
  '.m4v'
] as const

export const AI_VIDEO_SUPPORTED_TEXT = 'MP4 / MKV / MOV / AVI / WEBM 等视频与 PNG / JPG / WEBP 参考图'

export const AI_VIDEO_INPUT_EXT_REGEX = /\.(?:png|jpg|jpeg|webp|mp4|mov|mkv|avi|flv|webm|wmv|ts|m4v)$/i

/** 排除本插件按「原名_帧率_分辨率.mp4」规则生成的增强输出文件 */
export function isAiVideoOutputFile(name: string): boolean {
  return /_(?:60fps|120fps|source)_(?:4k_2160p|2k_1440p|1080p_fhd)\.mp4$/i.test(String(name || '').trim())
}

export const AI_VIDEO_IMPORT_RULES: FileImportRules = {
  extensions: AI_VIDEO_EXTENSIONS,
  forbiddenPath: FORBIDDEN_VIDEO_PATH,
  excludeFile: isAiVideoOutputFile
}

export function createAiVideoTransport(hostOverride?: AiVideoHostOverride): FileImportTransport {
  return (method, params) => callHostTransport(method, params, hostOverride)
}

export function formatAiVideoError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  if (/NO_WINDOW_ENV|HOST_UNAVAILABLE/i.test(raw)) {
    return '需要在 ZTools 客户端中使用'
  }
  return friendlyFileError(error)
}

export function importedFileToAiVideoItem(file: ImportedFile): AiVideoFileItem {
  return {
    id: `ai-vid-${file.path}`,
    name: file.name,
    path: file.path,
    parentDir: file.parentDir,
    extension: file.extension || '.mp4',
    sizeBytes: file.sizeBytes,
    sourceFps: null,
    sourceResolution: '分辨率未读取'
  }
}

export function validateAiVideoPayload(config: Partial<AiVideoBatchConfig>): { valid: boolean; error?: string } {
  if (!config || typeof config !== 'object') {
    return { valid: false, error: 'INVALID_CONFIG: 视频增强配置不能为空' }
  }
  if (!config.modelId || typeof config.modelId !== 'string') {
    return { valid: false, error: 'INVALID_MODEL: AI 视频模型标识不能为空' }
  }
  if (config.outputDir && FORBIDDEN_VIDEO_PATH.test(config.outputDir)) {
    return { valid: false, error: 'SECURITY_INTERCEPTED: 视频输出目录禁止指向系统核心目录或包含路径穿越' }
  }
  return { valid: true }
}

export async function executeAiVideoBatch(
  files: AiVideoFileItem[],
  config: AiVideoBatchConfig,
  hostOverride?: AiVideoHostOverride,
  options?: { shouldProcess?: (item: AiVideoFileItem) => boolean }
): Promise<AiVideoBatchResult> {
  const baseFail = (error: string): AiVideoBatchResult => ({
    ok: false,
    processedCount: 0,
    modelId: config?.modelId || '',
    targetFps: config?.targetFps || '60fps',
    targetResolution: config?.targetResolution || '4k_2160p',
    videoEncoder: config?.videoEncoder || 'hevc_nvenc',
    totalOutputBytes: 0,
    outputs: [],
    error,
    fromFallback: false
  })

  if (!Array.isArray(files) || files.length === 0) {
    return baseFail('EMPTY_QUEUE: 待增强视频队列不能为空')
  }

  const check = validateAiVideoPayload(config)
  if (!check.valid) {
    return baseFail(check.error || 'INVALID_CONFIG')
  }

  for (const f of files) {
    if (!f?.path || FORBIDDEN_VIDEO_PATH.test(f.path)) {
      return baseFail('SECURITY_INTERCEPTED: 视频路径不可包含系统受保护路径或路径穿越')
    }
    if (!AI_VIDEO_INPUT_EXT_REGEX.test(f.path)) {
      return baseFail(`UNSUPPORTED_INPUT: 不支持的文件格式 ${f.name || f.path}`)
    }
  }

  if (!isAiVideoHostReady(hostOverride)) {
    return baseFail(HOST_UNAVAILABLE_ERROR)
  }

  const activeTargets = options?.shouldProcess ? files.filter(options.shouldProcess) : files
  if (activeTargets.length === 0) {
    return baseFail('EMPTY_QUEUE: 待增强视频队列已清空')
  }

  const outputs: AiVideoProcessedItemResult[] = []
  let totalOutputBytes = 0
  let lastError = ''

  for (const f of activeTargets) {
    if (options?.shouldProcess && !options.shouldProcess(f)) {
      continue
    }
    const outputDir = config.outputDir || f.parentDir || ''
    const defaultOutputPath = f.path.replace(
      /(\.[^.\\/]+)?$/,
      `_${config.targetFps}_${config.targetResolution}.mp4`
    )

    const pluginRes = await invokePluginService<AiVideoHostOutput>(
      'AiVideoPlugin',
      'enhanceVideo',
      {
        inputPath: f.path,
        outputDir,
        modelId: config.modelId,
        targetFps: config.targetFps,
        targetResolution: config.targetResolution,
        videoEncoder: config.videoEncoder,
        sceneChangeProtection: config.sceneChangeProtection
      },
      hostOverride
    )

    if (pluginRes.ok && pluginRes.data?.ok !== false) {
      const data = pluginRes.data
      const itemRes =
        typeof data === 'object' && data !== null && Array.isArray(data.results) && data.results.length > 0
          ? data.results[0]
          : data
      const outPath =
        (typeof itemRes === 'object' && itemRes !== null
          ? itemRes.outputPath || itemRes.path || itemRes.filePath
          : '') ||
        (typeof data === 'object' && data !== null ? data.outputPath || data.path || data.filePath : '') ||
        defaultOutputPath
      let realSize = Number(
        typeof itemRes === 'object' && itemRes !== null
          ? itemRes.outputBytes ?? itemRes.sizeBytes ?? itemRes.outputSizeBytes ?? itemRes.size ?? 0
          : 0
      )
      if (!Number.isFinite(realSize) || realSize <= 0) {
        realSize = await getRealFileSize(outPath, hostOverride)
      }
      // 必须有真实产出文件大小，绝不在无文件产出时假报成功
      if (realSize > 0) {
        totalOutputBytes += realSize
        outputs.push({
          inputPath: f.path,
          outputPath: outPath,
          sizeBytes: realSize,
          ok: true
        })
        continue
      }
    }

    const rawErr = pluginRes.error || (pluginRes.data && pluginRes.data.error) || ''
    if (rawErr) lastError = formatAiVideoError(rawErr)
  }

  if (outputs.length > 0) {
    return {
      ok: true,
      processedCount: outputs.length,
      modelId: config.modelId,
      targetFps: config.targetFps,
      targetResolution: config.targetResolution,
      videoEncoder: config.videoEncoder,
      totalOutputBytes,
      outputs,
      fromFallback: false
    }
  }

  const remainingTargets = options?.shouldProcess ? activeTargets.filter(options.shouldProcess) : activeTargets
  if (remainingTargets.length === 0) {
    return baseFail('EMPTY_QUEUE: 待增强视频队列已清空')
  }

  // AiVideoPlugin 不可用或全部处理失败时直接返回真实失败原因，不再调用不存在的宿主兜底接口
  const errMsg =
    lastError ||
    'AI_VIDEO_ENHANCE_FAILED: AI 视频补帧/超分引擎未能生成有效输出文件'
  return baseFail(errMsg)
}

export const runAiVideoBatch = executeAiVideoBatch

export async function openAiVideoLocation(fullPath: string, hostOverride?: AiVideoHostOverride): Promise<boolean> {
  if (!fullPath) return false
  return showRealItemInFolder(fullPath, hostOverride)
}

function normalizeImportResult(result: FileImportResult): FileImportResult {
  if (!result.error) return result
  return { ...result, error: formatAiVideoError(result.error) }
}

export async function selectAiVideoFiles(hostOverride?: AiVideoHostOverride): Promise<FileImportResult> {
  const res = await pickFiles(createAiVideoTransport(hostOverride), AI_VIDEO_IMPORT_RULES, {
    title: '选择视频或参考图',
    filterName: '视频与参考图'
  })
  return normalizeImportResult(res)
}

export async function pickAiVideoFolder(hostOverride?: AiVideoHostOverride): Promise<{
  canceled: boolean
  folderPath?: string
  error?: string
}> {
  const res = await pickFolder(createAiVideoTransport(hostOverride), { title: '选择视频文件夹' })
  if (res.error) {
    return { ...res, error: formatAiVideoError(res.error) }
  }
  return res
}

export async function collectAiVideoFolderFiles(
  folderPath: string,
  options: FileImportOptions = {},
  hostOverride?: AiVideoHostOverride
): Promise<FileImportResult> {
  const res = await collectFolderFiles(createAiVideoTransport(hostOverride), folderPath, AI_VIDEO_IMPORT_RULES, options)
  return normalizeImportResult(res)
}

export async function expandAiVideoInputPaths(
  paths: readonly string[],
  options: FileImportOptions & { knownDirectories?: readonly string[] } = {},
  hostOverride?: AiVideoHostOverride
): Promise<FileImportResult> {
  const res = await expandInputPaths(createAiVideoTransport(hostOverride), paths, AI_VIDEO_IMPORT_RULES, options)
  return normalizeImportResult(res)
}
