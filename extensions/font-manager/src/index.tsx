import React, { Action, ActionPanel, Detail, Form, Icon, List, LocalStorage, Toast, showToast, useEffect, useLocale, useMemo, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import { FontClient } from './font-client.js'
import {
  createLocalFontEntry,
  cssFontFamily,
  filterFonts,
  getDefaultPreview,
  groupFontsByFamily,
  licenseUrl,
  localFontMarkdown,
  nextPreviewSize,
  previewMarkdown,
  previewSizeLabel,
  textMarkdown,
  validatePreviewText
} from './font-service.js'
import type { FontFamilyGroup, FontFilter, FontPreview, InstalledFont, PreviewFontSize } from './types.js'
const client = new FontClient()
const FAVORITES_STORAGE_KEY = 'font-manager-favorites-v1'
const errorText = (error: unknown) => resolveErrorMessage(error, t('fontReadFailed'))

function parseFavorites(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0) : []
  } catch {
    return []
  }
}

export function PreviewTextForm({
  initial,
  initialSize = 'medium',
  save
}: {
  initial: string
  initialSize?: PreviewFontSize
  save: (text: string, size?: PreviewFontSize) => void
}) {
  useLocale()
  const [text, setText] = useState(initial)
  const [size, setSize] = useState<PreviewFontSize>(initialSize)
  const [preset, setPreset] = useState('custom')
  const { pop } = useNavigation()
  const handlePresetChange = (value: string) => {
    setPreset(value)
    if (value === 'default') setText(getDefaultPreview())
    else if (value === 'headline') setText(t('presetHeadlineText'))
    else if (value === 'code') setText(t('presetCodeText'))
  }
  const submit = async () => {
    try {
      save(validatePreviewText(text), size)
      pop()
    } catch (error) {
      await showToast(Toast.Style.Failure, errorText(error))
    }
  }
  return <Form navigationTitle={t('formNavTitle')} actions={<ActionPanel><Action.SubmitForm title={t('formSubmitTitle')} onSubmit={submit} /></ActionPanel>}>
    <Form.TextArea id="sample" title={t('formFieldTitle')} value={text} autoFocus onChange={val => { setText(val); setPreset('custom') }} />
    <Form.Dropdown id="preset" title={t('formPresetTitle')} value={preset} onChange={handlePresetChange}>
      <Form.Dropdown.Item title={t('presetCustom')} value="custom" />
      <Form.Dropdown.Item title={t('presetDefault')} value="default" />
      <Form.Dropdown.Item title={t('presetHeadline')} value="headline" />
      <Form.Dropdown.Item title={t('presetCode')} value="code" />
    </Form.Dropdown>
    <Form.Dropdown id="size" title={t('formSizeTitle')} value={size} onChange={val => setSize(val as PreviewFontSize)}>
      <Form.Dropdown.Item title={t('sizeSmall')} value="small" />
      <Form.Dropdown.Item title={t('sizeMedium')} value="medium" />
      <Form.Dropdown.Item title={t('sizeLarge')} value="large" />
    </Form.Dropdown>
    <Form.Description text={t('formDescText')} />
  </Form>
}
function LicenseDetail({ preview }: { preview: FontPreview }) {
  useLocale()
  const url = licenseUrl(preview.licenseUrl)
  const markdown = t('licenseMarkdown', {
    license: textMarkdown(preview.license || t('licenseDefault')),
    copyright: textMarkdown(preview.copyright || t('notProvided')),
    manufacturer: textMarkdown(preview.manufacturer || t('notProvided'))
  })
  return <Detail navigationTitle={t('licenseNavTitle')} markdown={markdown} actions={url ? <ActionPanel><Action.OpenInBrowser title={t('openLicenseUrlAction')} url={url} /></ActionPanel> : undefined} />
}
export default function FontManager({ initialFilter = 'all' }: { initialFilter?: FontFilter } = {}) {
  useLocale()
  const [fonts, setFonts] = useState<InstalledFont[]>([]), [localFonts, setLocalFonts] = useState<InstalledFont[]>([])
  const [filter, setFilter] = useState<FontFilter>(initialFilter)
  const [favoriteIds, setFavoriteIds] = useState<string[]>([])
  const [activeStyles, setActiveStyles] = useState<Record<string, string>>({})
  const [query, setQuery] = useState(''), [selection, setSelection] = useState('')
  const [text, setText] = useState(() => getDefaultPreview()), [previewSize, setPreviewSize] = useState<PreviewFontSize>('medium')
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [revision, setRevision] = useState(0)
  const [preview, setPreview] = useState<FontPreview | null>(null), [previewError, setPreviewError] = useState('')
  const pending = useRef<AbortController | null>(null), mounted = useRef(true), otherJobs = useRef(new Set<AbortController>())
  const { push } = useNavigation()
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds])
  const allFonts = useMemo(() => [...localFonts, ...fonts], [localFonts, fonts])
  const filtered = useMemo(() => filterFonts(allFonts, filter, query, favoriteSet), [allFonts, filter, query, favoriteSet])
  const groups = useMemo(() => groupFontsByFamily(filtered, favoriteSet, activeStyles), [filtered, favoriteSet, activeStyles])
  const selectedGroup = groups.find(group => group.id === selection || group.styles.some(s => s.id === selection)) ?? groups[0]
  const selectedId = selectedGroup?.id ?? ''
  const selectedIsLocal = Boolean(selectedGroup?.isLocalFile)
  const load = async () => {
    if (pending.current) return
    const controller = new AbortController(); pending.current = controller
    setLoading(true); setError('')
    try {
      const list = await client.list(controller.signal)
      if (mounted.current) { setFonts(list); setRevision(value => value + 1) }
    } catch (failure) { if (mounted.current && !controller.signal.aborted) { setError(errorText(failure)); await showToast(Toast.Style.Failure, errorText(failure)) } }
    finally { pending.current = null; if (mounted.current) setLoading(false) }
  }
  useEffect(() => {
    mounted.current = true
    void load()
    void LocalStorage.getItem<string>(FAVORITES_STORAGE_KEY)
      .then(raw => { if (mounted.current) setFavoriteIds(parseFavorites(raw)) })
      .catch(() => { /* 存储不可用时保持空收藏，不阻断字体浏览 */ })
    return () => { mounted.current = false; pending.current?.abort(); for (const job of otherJobs.current) job.abort() }
  }, [])
  useEffect(() => {
    setPreview(null); setPreviewError('')
    if (!selectedId || selectedIsLocal) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void client.preview(selectedId, text, controller.signal).then(value => {
        if (!controller.signal.aborted) setPreview(value)
      }).catch(failure => { if (!controller.signal.aborted) setPreviewError(errorText(failure)) })
    }, 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [selectedId, selectedIsLocal, text, revision])
  const toggleFavorite = async (group: FontFamilyGroup) => {
    const isFavorited = group.styles.some(s => favoriteSet.has(s.id))
    const groupIds = new Set(group.styles.map(s => s.id))
    const next = isFavorited
      ? favoriteIds.filter(id => !groupIds.has(id))
      : [group.primary.id, ...favoriteIds.filter(id => !groupIds.has(id))]
    try {
      await LocalStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(next))
      if (mounted.current) {
        setFavoriteIds(next)
        await showToast(
          Toast.Style.Success,
          isFavorited ? t('toastUnfavorited', { family: group.family }) : t('toastFavorited', { family: group.family })
        )
      }
    } catch (failure) {
      if (mounted.current) {
        await showToast(Toast.Style.Failure, t('toastFavoriteFailed'), errorText(failure))
      }
    }
  }
  const importLocalFontPaths = async (paths: string[]) => {
    if (paths.length === 0) return
    const normalizedPaths = paths.map(p => p.trim()).filter(Boolean)
    const installedByPath = new Map(fonts.map(f => [f.filePath.toLowerCase(), f]))
    const matchedInstalled = normalizedPaths.map(p => installedByPath.get(p.toLowerCase())).find(Boolean)
    const added: InstalledFont[] = []
    for (const filePath of normalizedPaths) {
      if (installedByPath.has(filePath.toLowerCase())) continue
      const entry = createLocalFontEntry(filePath)
      if (entry) added.push(entry)
    }
    if (added.length > 0) {
      setLocalFonts(prev => {
        const existing = new Set(prev.map(item => item.id))
        const fresh = added.filter(item => !existing.has(item.id))
        return [...fresh, ...prev]
      })
      setFilter('all')
      setQuery('')
      setSelection(added[0].id)
      await showToast(Toast.Style.Success, t('toastLocalFontLoaded', { count: added.length }))
      return
    }
    if (matchedInstalled) {
      setFilter('all')
      setQuery('')
      setActiveStyles(prev => ({ ...prev, [matchedInstalled.family]: matchedInstalled.id }))
      setSelection(matchedInstalled.id)
      await showToast(Toast.Style.Success, t('toastLocalFontMatched', { family: matchedInstalled.family }))
      return
    }
    await showToast(Toast.Style.Failure, t('toastLocalFontUnsupported'))
  }
  const openLocalFont = async () => {
    try {
      const paths = await client.pickLocalFontFiles()
      if (mounted.current && paths.length > 0) await importLocalFontPaths(paths)
    } catch (failure) {
      if (mounted.current) await showToast(Toast.Style.Failure, errorText(failure))
    }
  }
  const openPreviewSettings = () => {
    push(
      <PreviewTextForm
        initial={text}
        initialSize={previewSize}
        save={(nextText, nextSize) => {
          setText(nextText)
          if (nextSize) setPreviewSize(nextSize)
        }}
      />
    )
  }
  const cycleSize = async () => {
    const next = nextPreviewSize(previewSize)
    setPreviewSize(next)
    await showToast(Toast.Style.Success, t('toastSizeChanged', { size: previewSizeLabel(next) }))
  }
  const switchFamilyStyle = async (group: FontFamilyGroup, styleFont: InstalledFont) => {
    setActiveStyles(prev => ({ ...prev, [group.family]: styleFont.id }))
    setSelection(styleFont.id)
    await showToast(Toast.Style.Success, t('toastStyleSwitched', { family: group.family, style: styleFont.style }))
  }
  const reveal = async (id: string) => {
    const controller = new AbortController(); otherJobs.current.add(controller)
    try { await client.reveal(id, controller.signal) }
    catch (failure) { if (mounted.current && !controller.signal.aborted) await showToast(Toast.Style.Failure, errorText(failure)) }
    finally { otherJobs.current.delete(controller) }
  }
  const currentPreview = preview?.id === selectedId ? preview : null
  const summaryText = error || (loading
    ? t('summaryLoading')
    : t('summaryLoadedFamilies', { families: groups.length, total: filtered.length, size: previewSizeLabel(previewSize) }))

  return <List navigationTitle={t('navTitle')} isLoading={loading} isShowingDetail={!loading && !error && groups.length > 0}
    searchText={query} onSearchTextChange={setQuery} searchBarPlaceholder={t('searchPlaceholder')}
    selectedItemId={selectedId} onSelectionChange={id => setSelection(id ?? '')}
    fileInput={{ extensions: ['.ttf', '.otf', '.ttc', '.woff', '.woff2'] }}
    onFileInput={({ files }) => { void importLocalFontPaths(files) }}
    searchBarAccessory={<List.Dropdown value={filter} onChange={value => setFilter(value as FontFilter)} tooltip={t('filterTooltip')}>
      <List.Dropdown.Item title={t('filterAll')} value="all" />
      <List.Dropdown.Item title={t('filterFavorites')} value="favorites" />
      <List.Dropdown.Item title={t('filterWithLicense')} value="with-license" />
      <List.Dropdown.Item title={t('filterWithoutLicense')} value="without-license" />
      <List.Dropdown.Item title={t('filterSystem')} value="system" />
    </List.Dropdown>}
    filterBar={{
      summaryText,
      actions: [
        { id: 'open-local-font', title: t('btnOpenLocalFont'), icon: Icon.Folder, onAction: () => { void openLocalFont() } },
        { id: 'refresh', title: t('btnRescan'), onAction: load }
      ]
    }}
    actions={<ActionPanel>
      {error && groups.length === 0 ? (
        <>
          <Action title={t('btnRescan')} icon={Icon.Repeat} onAction={load} />
          <Action title={t('btnPreviewText')} icon={Icon.Text} shortcut={{ modifiers: ['ctrl'], key: 't' }} onAction={openPreviewSettings} />
          <Action title={t('actionOpenLocalFont')} icon={Icon.Folder} shortcut={{ modifiers: ['ctrl'], key: 'o' }} onAction={() => { void openLocalFont() }} />
          <Action title={t('actionCycleSize', { size: previewSizeLabel(previewSize) })} icon={Icon.Text} shortcut={{ modifiers: ['ctrl', 'shift'], key: 's' }} onAction={() => { void cycleSize() }} />
        </>
      ) : (
        <>
          <Action title={t('actionOpenLocalFont')} icon={Icon.Folder} shortcut={{ modifiers: ['ctrl'], key: 'o' }} onAction={() => { void openLocalFont() }} />
          <Action title={t('btnPreviewText')} icon={Icon.Text} shortcut={{ modifiers: ['ctrl'], key: 't' }} onAction={openPreviewSettings} />
          <Action title={t('actionCycleSize', { size: previewSizeLabel(previewSize) })} icon={Icon.Text} shortcut={{ modifiers: ['ctrl', 'shift'], key: 's' }} onAction={() => { void cycleSize() }} />
          <Action title={t('btnRescan')} icon={Icon.Repeat} onAction={load} />
        </>
      )}
    </ActionPanel>}>
    {groups.map(group => {
      const font = group.primary
      const isFavorited = group.styles.some(s => favoriteSet.has(s.id))
      const subtitle = group.styles.length > 1
        ? t('stylesCount', { style: font.style, count: group.styles.length })
        : font.style
      const detailMd = group.id === selectedId
        ? group.isLocalFile
          ? localFontMarkdown(group, previewSize)
          : currentPreview
            ? `${previewMarkdown(currentPreview, { group, previewSize })}\n\n---\n\n${t('licenseDisclaimer')}`
            : textMarkdown(previewError || t('renderingPreview'))
        : ''
      return <List.Item key={group.id} id={group.id} title={group.family} subtitle={subtitle} icon={Icon.Text}
        accessories={[
          ...(isFavorited ? [{ icon: Icon.Star, tooltip: t('favoriteBadge') }] : []),
          { tag: group.isLocalFile ? t('localFontBadge') : group.hasLicense ? t('filterWithLicense') : t('filterWithoutLicense') }
        ]}
        detail={<List.Item.Detail markdown={detailMd} />}
        actions={<ActionPanel>
          {group.isLocalFile && font.filePath && <Action.Open title={t('actionOpenSystemFont')} target={font.filePath} icon={Icon.ArrowRight} />}
          <Action.CopyToClipboard title={t('actionCopyFamily')} content={group.family} />
          <Action title={t('btnPreviewText')} icon={Icon.Text} shortcut={{ modifiers: ['ctrl'], key: 't' }} onAction={openPreviewSettings} />
          <Action.CopyToClipboard title={t('actionCopyCss')} content={cssFontFamily(group.family)} />
          <Action title={t('actionCycleSize', { size: previewSizeLabel(previewSize) })} icon={Icon.Text} shortcut={{ modifiers: ['ctrl', 'shift'], key: 's' }} onAction={() => { void cycleSize() }} />
          {group.styles.length > 1 && (
            <ActionPanel.Submenu title={t('switchStyleSubmenu')} icon={Icon.List}>
              {group.styles.map(styleFont => (
                <Action
                  key={styleFont.id}
                  title={styleFont.style}
                  icon={styleFont.id === font.id ? Icon.Check : Icon.Text}
                  onAction={() => { void switchFamilyStyle(group, styleFont) }}
                />
              ))}
            </ActionPanel.Submenu>
          )}
          <Action title={isFavorited ? t('actionUnfavorite') : t('actionFavorite')} icon={isFavorited ? Icon.StarDisabled : Icon.Star} onAction={() => toggleFavorite(group)} />
          <Action title={t('actionOpenLocalFont')} icon={Icon.Folder} shortcut={{ modifiers: ['ctrl'], key: 'o' }} onAction={() => { void openLocalFont() }} />
          {group.isLocalFile && font.filePath
            ? <Action.ShowInFinder title={t('actionRevealFile')} path={font.filePath} />
            : font.filePath && <Action title={t('actionRevealFile')} icon={Icon.Folder} onAction={() => reveal(font.id)} />}
          {!group.isLocalFile && group.id === selectedId && currentPreview && <Action.Push title={t('actionViewLicense')} target={<LicenseDetail preview={currentPreview} />} />}
        </ActionPanel>} />
    })}
    {!loading && groups.length === 0 && (
      <List.EmptyView
        title={error ? t('emptyErrorTitle') : t('emptyNoMatchTitle')}
        description={error || t('emptyNoMatchDesc')}
        icon={error ? Icon.ExclamationMark : Icon.Text}
      />
    )}
  </List>
}
export const commands = {
  'font-manager-all': () => <FontManager />,
  'font-manager-with-license': () => <FontManager initialFilter="with-license" />,
  'font-manager-without-license': () => <FontManager initialFilter="without-license" />
}
