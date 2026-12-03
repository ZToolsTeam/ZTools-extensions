import { t } from './i18n.js'
import type { FontFamilyGroup, FontFilter, FontPreview, InstalledFont, PreviewFontSize } from './types.js'

export const PREVIEW_FONT_SIZES: readonly PreviewFontSize[] = ['small', 'medium', 'large']

export function previewSizeLabel(size: PreviewFontSize): string {
  if (size === 'small') return t('sizeSmall')
  if (size === 'large') return t('sizeLarge')
  return t('sizeMedium')
}

export function nextPreviewSize(current: PreviewFontSize): PreviewFontSize {
  const index = PREVIEW_FONT_SIZES.indexOf(current)
  return PREVIEW_FONT_SIZES[(index + 1) % PREVIEW_FONT_SIZES.length]
}

export function getDefaultPreview(): string {
  return t('defaultPreviewText')
}
export function validatePreviewText(text: string) {
  if (!text.trim()) throw new Error(t('enterPreviewText'))
  if ([...text].length > 160) throw new Error(t('previewTooLong'))
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error(t('previewControlChars'))
  return text
}
export function filterFonts(
  fonts: InstalledFont[],
  filter: FontFilter,
  query: string,
  favorites?: ReadonlySet<string>
) {
  const search = query.trim().toLocaleLowerCase()
  const matched = fonts.filter(font => {
    const passFilter =
      filter === 'all'
        ? true
        : filter === 'favorites'
          ? Boolean(favorites?.has(font.id))
          : filter === 'system'
            ? font.system
            : filter === 'with-license'
              ? font.hasLicense
              : !font.hasLicense
    return passFilter && (!search || [font.family, font.style, font.id].some(value => value.toLocaleLowerCase().includes(search)))
  })
  if (!favorites || favorites.size === 0) return matched
  const pinned: InstalledFont[] = []
  const others: InstalledFont[] = []
  for (const font of matched) {
    if (favorites.has(font.id)) pinned.push(font)
    else others.push(font)
  }
  return [...pinned, ...others]
}

const REGULAR_STYLE_RE = /^(regular|normal|book|roman|standard|常规)$/i

/** 按字体家族聚合多个字重/样式，减少列表冗余，同时保留家族内全部字重切换能力 */
export function groupFontsByFamily(
  fonts: InstalledFont[],
  favorites?: ReadonlySet<string>,
  activeStyleByFamily?: Readonly<Record<string, string>>
): FontFamilyGroup[] {
  const byFamily = new Map<string, InstalledFont[]>()
  for (const font of fonts) {
    const key = font.isLocalFile ? `local:${font.id}` : font.family
    const existing = byFamily.get(key)
    if (existing) existing.push(font)
    else byFamily.set(key, [font])
  }
  const groups: FontFamilyGroup[] = []
  for (const styles of byFamily.values()) {
    const family = styles[0].family
    const preferredId = activeStyleByFamily?.[family]
    const primary =
      (preferredId ? styles.find(s => s.id === preferredId) : undefined) ??
      styles.find(s => REGULAR_STYLE_RE.test(s.style.trim())) ??
      styles[0]
    groups.push({
      id: primary.id,
      family,
      styles,
      primary,
      hasLicense: styles.some(s => s.hasLicense),
      system: styles.every(s => s.system),
      isLocalFile: styles.every(s => Boolean(s.isLocalFile))
    })
  }
  if (!favorites || favorites.size === 0) return groups
  const pinned: FontFamilyGroup[] = []
  const others: FontFamilyGroup[] = []
  for (const group of groups) {
    if (group.styles.some(s => favorites.has(s.id))) pinned.push(group)
    else others.push(group)
  }
  return [...pinned, ...others]
}

const LOCAL_FONT_EXT_RE = /\.(ttf|otf|ttc|woff|woff2)$/i

/** 将用户显式选入或拖入的本地字体文件路径构造为本地只读字体条目 */
export function createLocalFontEntry(filePath: string): InstalledFont | null {
  const normalized = filePath.trim()
  if (!normalized || !LOCAL_FONT_EXT_RE.test(normalized)) return null
  const segments = normalized.split(/[\\/]/)
  const fileName = segments[segments.length - 1] || normalized
  const dotIdx = fileName.lastIndexOf('.')
  const family = dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName
  const ext = dotIdx > 0 ? fileName.slice(dotIdx + 1).toUpperCase() : 'FONT'
  return {
    id: `local:${normalized}`,
    family,
    style: ext,
    filePath: normalized,
    hasLicense: false,
    system: false,
    isLocalFile: true
  }
}

export function cssFontFamily(family: string) {
  const escaped = family.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r\f]/g, char => `\\${char.charCodeAt(0).toString(16)} `)
  return `font-family: "${escaped}", sans-serif;`
}
export function licenseUrl(value: string) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined } catch { return undefined }
}
export function textMarkdown(value: string) { return value.replace(/[\\`*_[\]!#|]/g, '\\$&') }
/** macOS 在本机没有任何字体含该字形时用 LastResort 画占位方框；它不是可用的回退字体，要单独说明 */
const LAST_RESORT = 'LastResort'
export function previewMarkdown(
  preview: FontPreview,
  meta?: { group?: FontFamilyGroup; previewSize?: PreviewFontSize }
) {
  const fallbacks = preview.fallbacks.filter(name => name !== LAST_RESORT)
  const notes = preview.coverageWarning ? [textMarkdown(preview.coverageWarning)] : [
    ...(fallbacks.length ? [t('fallbackFontsNote', { fonts: fallbacks.map(textMarkdown).join(t('listSep')) })] : []),
    ...(preview.fallbacks.includes(LAST_RESORT) ? [t('lastResortNote')] : [])
  ]
  const note = notes.length ? notes.join('\n\n') : t('renderedBySelectedNote')
  const sections: string[] = [`![${t('previewImageAlt')}](data:image/png;base64,${preview.png})`, note]
  if (meta?.group || meta?.previewSize) {
    const infoLines: string[] = []
    if (meta.previewSize) {
      infoLines.push(`- **${t('previewSizeLabel')}**: ${previewSizeLabel(meta.previewSize)}`)
    }
    if (meta.group) {
      infoLines.push(`- **${t('activeStyleLabel')}**: ${textMarkdown(meta.group.primary.style)}`)
      if (meta.group.styles.length > 1) {
        const styleNames = meta.group.styles.map(s => textMarkdown(s.style)).join(t('listSep'))
        infoLines.push(`- **${t('familyStylesLabel', { count: meta.group.styles.length })}**: ${styleNames}`)
      }
      if (meta.group.primary.filePath) {
        infoLines.push(`- **${t('fontPathLabel')}**: \`${meta.group.primary.filePath}\``)
      }
    }
    if (infoLines.length > 0) sections.push(infoLines.join('\n'))
  }
  return sections.join('\n\n')
}

export function localFontMarkdown(group: FontFamilyGroup, previewSize: PreviewFontSize): string {
  return [
    `### ${textMarkdown(group.family)}`,
    `**${t('localFontDetailTitle')}**`,
    t('localFontDetailNote'),
    [
      `- **${t('activeStyleLabel')}**: ${textMarkdown(group.primary.style)}`,
      `- **${t('previewSizeLabel')}**: ${previewSizeLabel(previewSize)}`,
      `- **${t('fontPathLabel')}**: \`${group.primary.filePath}\``
    ].join('\n')
  ].join('\n\n')
}
