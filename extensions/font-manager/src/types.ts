export type FontFilter = 'all' | 'favorites' | 'with-license' | 'without-license' | 'system'
export type PreviewFontSize = 'small' | 'medium' | 'large'
export interface InstalledFont {
  id: string
  family: string
  style: string
  filePath: string
  hasLicense: boolean
  system: boolean
  isLocalFile?: boolean
}
export interface FontFamilyGroup {
  id: string
  family: string
  styles: InstalledFont[]
  primary: InstalledFont
  hasLicense: boolean
  system: boolean
  isLocalFile: boolean
}
export interface FontPreview { id: string; png: string; fallbacks: string[]; coverageWarning?: string; license: string; licenseUrl: string; copyright: string; manufacturer: string }
