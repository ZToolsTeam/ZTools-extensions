export type PreviewBackground = 'checkerboard' | 'light' | 'dark'

export type PngScale = 1 | 2 | 3

export type FloatPrecision = 0 | 1 | 2 | 3 | null

export interface SvgOptimizeOptions {
  /** 路径与几何浮点小数精度；null 表示保留原始精度，默认 2 */
  floatPrecision?: FloatPrecision
  /** 是否将静态单色 fill/stroke 转为 currentColor，默认 false */
  useCurrentColor?: boolean
  /** 导出的 React/Vue 组件名称（默认 SvgIcon） */
  componentName?: string
}

export interface SvgOptimizationStats {
  removedComments: number
  removedMetadata: number
  removedEmptyGroups: number
  removedDefaultAttrs: number
  removedUnusedXmlns: number
  removedWhitespaceNodes: number
  roundedNumbers: number
  currentColorReplacements: number
}

export interface SvgOptimizeMetrics {
  originalBytes: number
  optimizedBytes: number
  savedBytes: number
  savedPercentage: number
  viewBox: string
  width: number
  height: number
  pathCount: number
  removedItems: number
  stats: SvgOptimizationStats
}

export interface SvgProcessResult {
  originalSvg: string
  optimizedSvg: string
  reactTsxCode: string
  vueSfcCode: string
  dataUri: string
  base64DataUri: string
  componentName: string
  warnings: string[]
  metrics: SvgOptimizeMetrics
}

export interface PngExportResult {
  dataUrl: string
  base64: string
  width: number
  height: number
  scale: PngScale
  bytes: number
}
