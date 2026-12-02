export type ToolCapabilityStatus = 'ready' | 'needs_provisioning' | 'unsupported'

export type ImageOutputFormat = 'png' | 'jpeg' | 'webp'
export type ImageScaleMode = 'source' | '1920' | '1280' | '800' | 'custom'
export type ImageCropPreset = 'none' | '1:1' | '16:9' | '4:3' | 'free'
export type ImageRotateAngle = 0 | 90 | 180 | 270
export type ImageFlipMode = 'none' | 'horizontal' | 'vertical' | 'both'
export type WatermarkPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left' | 'center'
/** 预设语义背景色 Token（严禁硬编码 #hex，由宿主按主题 Token 渲染） */
export type FrameThemeToken = 'none' | 'surface' | 'ocean' | 'slate' | 'forest' | 'sunset'

export interface ImageCropRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ImageInspectMeta {
  readonly width: number
  readonly height: number
  readonly format: string
  readonly sizeBytes: number
  readonly hasAlpha?: boolean
}

export interface ImageEditorSettings {
  readonly format: ImageOutputFormat
  readonly scaleMode: ImageScaleMode
  readonly customWidth: string
  readonly cropPreset: ImageCropPreset
  readonly freeCropText: string
  readonly rotate: ImageRotateAngle
  readonly flip: ImageFlipMode
  readonly watermarkText: string
  readonly watermarkPosition: WatermarkPosition
  readonly watermarkOpacity: string
  readonly cornerRadius: string
  readonly framePadding: string
  readonly frameTheme: FrameThemeToken
}

export interface ImageQueueItem {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly meta: ImageInspectMeta | null
  readonly inspectError?: string
  readonly status: 'pending' | 'processing' | 'done' | 'failed'
  readonly outputPath?: string
  readonly outputBytes?: number
  readonly outputWidth?: number
  readonly outputHeight?: number
  readonly previewImageUrl?: string
  readonly durationMs?: number
  readonly error?: string
}

export interface ImageProcessResponse {
  readonly outputPath?: string
  readonly outputBytes: number
  readonly width?: number
  readonly height?: number
  readonly format?: string
  readonly durationMs?: number
  readonly previewDataUrl?: string
}

export interface ImageCapabilityState {
  readonly inspectStatus: ToolCapabilityStatus
  readonly processStatus: ToolCapabilityStatus
  readonly overallStatus: ToolCapabilityStatus
}
