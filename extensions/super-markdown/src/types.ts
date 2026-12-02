export type MarkdownPreset = 'official' | 'business' | 'academic'
export type MarkdownFontSize = 'size-3' | 'size-s4' | 'size-5'
export type MarkdownViewMode = 'documents' | 'outline'
export type MarkdownDocSource = 'file' | 'clipboard' | 'manual'

export interface MarkdownExportOptions {
  readonly preset: MarkdownPreset
  readonly fontSize: MarkdownFontSize
  readonly firstLineIndent: boolean
}

export interface ExportedDocxInfo {
  readonly path: string
  readonly name: string
  readonly size: number
}

export interface OutlineHeading {
  readonly id: string
  readonly level: number
  readonly text: string
  readonly lineNumber: number
  readonly sectionMarkdown: string
}

export interface MarkdownStats {
  readonly words: number
  readonly characters: number
  readonly lines: number
  readonly headings: number
  readonly codeBlocks: number
  readonly mathBlocks: number
  readonly readingMinutes: number
}

export interface LoadedMarkdownDoc {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly title: string
  readonly source: MarkdownDocSource
  readonly markdown: string
  readonly outline: readonly OutlineHeading[]
  readonly stats: MarkdownStats
  readonly loadedAt: number
}
