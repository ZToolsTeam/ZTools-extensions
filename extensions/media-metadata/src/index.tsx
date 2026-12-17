import React, { Action, ActionPanel, Icon, List, Toast, showToast, useEffect, useLocale, useMemo, useRef, useState } from '@ztools/declarative-ui'
import { createCompatFileInputProps, isDeclarativeFileInputSupported } from './host-compat.js'
import { t } from './i18n.js'
import { extractDroppedMediaPath, MediaClient, mediaSize, photoFormat } from './media-service.js'
import type { CleaningMode, MediaMetadataSummary, SavedMedia } from './types.js'
export * from './types.js'
export * from './media-service.js'

const MEDIA_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.heic', '.heif', '.mp4', '.mov', '.mp3', '.m4a', '.wav', '.flac']

/** 每个命令只说明自己处理的格式：只读命令写音视频，清理命令写照片 */
export function supportScope(featureCode: string): string {
  if (featureCode === 'media-stream-info') return t('scopeReadonly')
  if (featureCode === 'media-clean-gps-fast') return t('scopeCleanGps')
  return t('scopeWorkbench')
}

export function MediaMetadataCommand({ featureCode = 'media-metadata-workbench' }: { featureCode?: string } = {}) {
  useLocale()
  const client = useMemo(() => new MediaClient(), [])
  const active = useRef<AbortController | null>(null), alive = useRef(true), source = useRef('')
  const [summary, setSummary] = useState<MediaMetadataSummary | null>(null), [saved, setSaved] = useState<SavedMedia | null>(null)
  const [mode, setMode] = useState<CleaningMode>('location'), [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function operate(task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return
    const job = new AbortController(); active.current = job; setBusy(true); setError('')
    try { await task(job.signal) } catch (reason) {
      if (alive.current && !job.signal.aborted) {
        const message = reason instanceof Error ? reason.message : String(reason)
        setError(message); await showToast({ style: Toast.Style.Failure, title: message })
      }
    } finally { active.current = null; if (alive.current) setBusy(false) }
  }
  const handleFilesDropped = (envelopeOrPayload: unknown) => {
    void operate(async signal => {
      const selected = extractDroppedMediaPath(envelopeOrPayload)
      signal.throwIfAborted()
      const info = await client.inspect(selected, signal)
      if (alive.current && !signal.aborted) { source.current = selected; setSummary(info); setSaved(null) }
    })
  }
  const fileInputProps = createCompatFileInputProps(
    files => handleFilesDropped({ files }),
    { extensions: MEDIA_EXTENSIONS, allowClipboardImage: true }
  )
  useEffect(() => {
    alive.current = true
    if (isDeclarativeFileInputSupported()) {
      return () => {
        alive.current = false
        active.current?.abort()
        source.current = ''
      }
    }
    const events = (globalThis as {
      window?: {
        ztools?: {
          events?: {
            on?: (event: string, cb: (payload: unknown) => void) => (() => void) | void
            off?: (event: string, cb: (payload: unknown) => void) => void
          }
        }
      }
    }).window?.ztools?.events
    const dispose = events && typeof events.on === 'function' ? events.on('plugin_files_dropped', handleFilesDropped) : undefined
    return () => {
      alive.current = false
      active.current?.abort()
      source.current = ''
      if (typeof dispose === 'function') dispose()
      else if (events && typeof events.off === 'function') events.off('plugin_files_dropped', handleFilesDropped)
    }
  }, [])
  const pick = () => operate(async signal => {
    const selected = await client.choose(signal)
    if (!selected) return
    signal.throwIfAborted()
    const info = await client.inspect(selected, signal)
    if (alive.current && !signal.aborted) { source.current = selected; setSummary(info); setSaved(null) }
  })
  const clean = () => operate(async signal => {
    if (!summary?.canClean || !source.current) throw new Error(t('errChooseCleanablePhoto'))
    const format = photoFormat(summary.type)
    if (!format) throw new Error(t('errChooseCleanablePhoto'))
    const output = await client.choose(signal, summary.name.replace(/\.[^.]+$/, '') + `_clean.${format.extensions[0]}`, summary.type)
    if (!output) return
    signal.throwIfAborted()
    const result = await client.clean(source.current, summary, output, mode, signal)
    if (alive.current && !signal.aborted) {
      setSaved(result)
      await showToast({ style: Toast.Style.Success, title: t('toastCleanedTitle'), message: `${result.name} · ${mediaSize(result.size)}` })
    }
  })
  const readonly = featureCode === 'media-stream-info'
  const cleanGpsFast = featureCode === 'media-clean-gps-fast'
  const navTitle = readonly ? t('navTitleReadonly') : cleanGpsFast ? t('navTitleCleanGps') : t('navTitleClean')
  const visible = Boolean(summary && summary.name.toLowerCase().includes(query.trim().toLowerCase()))
  const clearSelected = () => {
    if (active.current) return
    source.current = ''
    setSummary(null)
    setSaved(null)
    setError('')
  }
  const switchMode = (next: unknown) => {
    if (!active.current && (next === 'location' || next === 'metadata')) {
      setMode(next)
    }
  }
  const detailNode = summary ? (
    <List.Item.Detail
      markdown={summary.fields.length > 0 ? t('detailMarkdown') : t('detailEmptyFields')}
      metadata={
        <List.Item.Detail.Metadata>
          {!readonly && (
            <List.Item.Detail.Metadata.Label
              title={t('fieldModeLabel')}
              text={mode === 'location' ? t('modeLocation') : t('modeMetadata')}
            />
          )}
          <List.Item.Detail.Metadata.Label title={t('fieldFormatsLabel')} text={supportScope(featureCode)} />
          {!readonly && (
            <List.Item.Detail.Metadata.Label title={t('fieldScopeLabel')} text={t('fieldScopeValue')} />
          )}
          {summary.fields.length > 0 && <List.Item.Detail.Metadata.Separator />}
          {summary.fields.map(field => (
            <List.Item.Detail.Metadata.Label key={field.key} title={field.key} text={field.value} />
          ))}
        </List.Item.Detail.Metadata>
      }
    />
  ) : undefined

  return (
    <List
      {...fileInputProps}
      navigationTitle={navTitle}
      isLoading={busy}
      isShowingDetail={Boolean(summary && visible)}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchBarAccessory={!readonly ? (
        <List.Dropdown tooltip={t('fieldModeLabel')} value={mode} onChange={switchMode}>
          <List.Dropdown.Item title={t('modeLocation')} value="location" />
          <List.Dropdown.Item title={t('modeMetadata')} value="metadata" />
        </List.Dropdown>
      ) : undefined}
      actions={
        <ActionPanel>
          <Action title={t('actionChooseFileEllipsis')} icon={Icon.Folder} onAction={pick} />
        </ActionPanel>
      }
      filterBar={{
        summaryText: error || (saved ? t('summarySaved', { name: saved.name, size: mediaSize(saved.size) }) : t('summaryLocalLimit')),
        actions: summary?.canClean && !readonly
          ? [
              { id: 'clean', title: t('actionCleanAndSave'), style: 'primary', onAction: clean },
              { id: 'pick', title: t('actionChooseFile'), onAction: pick }
            ]
          : [{ id: 'pick', title: t('actionChooseFile'), style: 'primary', onAction: pick }]
      }}
    >
      {summary && visible ? (
        <List.Item
          id="media"
          key="media"
          title={summary.name}
          subtitle={`${summary.type} · ${mediaSize(summary.size)} · ${summary.hasLocation ? t('statusHasLocation') : t('statusNoLocation')}`}
          icon={Icon.Document}
          detail={detailNode}
          actions={
            <ActionPanel>
              {summary.canClean && !readonly ? (
                <Action title={t('actionCleanAndSave')} icon={Icon.Download} onAction={clean} />
              ) : null}
              <Action title={t('actionChooseFileEllipsis')} icon={Icon.Folder} onAction={pick} />
              {!readonly && summary.canClean ? (
                <Action
                  title={mode === 'location' ? t('actionSwitchToMetadata') : t('actionSwitchToLocation')}
                  icon={Icon.Repeat}
                  onAction={() => switchMode(mode === 'location' ? 'metadata' : 'location')}
                />
              ) : null}
              <Action
                title={t('actionClearFile')}
                icon={Icon.Trash}
                style={Action.Style.Destructive}
                onAction={clearSelected}
              />
            </ActionPanel>
          }
        />
      ) : (
        <List.EmptyView
          title={summary ? t('emptyNoMatch') : t('emptyPickFirst')}
          description={supportScope(featureCode)}
          icon={Icon.Document}
        />
      )}
    </List>
  )
}
export const commands = {
  'media-metadata-workbench': () => <MediaMetadataCommand />,
  'media-clean-gps-fast': () => <MediaMetadataCommand featureCode="media-clean-gps-fast" />,
  'media-stream-info': () => <MediaMetadataCommand featureCode="media-stream-info" />
}
export default MediaMetadataCommand
