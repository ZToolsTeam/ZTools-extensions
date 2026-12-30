import React, { Action, ActionPanel, Form, Icon, List, Toast, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import { getPresetWatermarkTemplates, resolveTemplate } from './watermark-service.js'
import { pickImages, readClipboardImage, readDroppedImages, outputImage, batchOutputImages } from './image-io.js'
import { createCompatFileInputProps, isDeclarativeFileInputSupported } from './host-compat.js'
import { t } from './i18n.js'
import type { ImageMetadata, WatermarkOptions } from './types.js'
export * from './types.js'
export * from './watermark-service.js'
export * from './image-codec.js'
export * from './image-io.js'

const DENSITY_GAP_MAP: Record<string, number> = {
  sparse: 320,
  medium: 220,
  dense: 140
}

function imageKey(img: ImageMetadata, index: number): string {
  return img.path ? img.path.toLowerCase() : `${img.fileName}-${img.width}x${img.height}-${index}`
}

function mergeImageQueue(existing: ImageMetadata[], incoming: ImageMetadata[]): ImageMetadata[] {
  const next = [...existing]
  for (const item of incoming) {
    const idx = item.path
      ? next.findIndex(e => e.path && e.path.toLowerCase() === item.path!.toLowerCase())
      : -1
    if (idx >= 0) {
      next[idx] = item
    } else if (next.length < 20) {
      next.push(item)
    }
  }
  return next
}

export function BusinessForm({ initial, saved }: { initial: string; saved: (value: string) => void }) {
  useLocale()
  const [value, setValue] = useState(initial), [error, setError] = useState('')
  const { pop } = useNavigation()
  const submit = () => {
    const name = value.trim()
    if (!name || Array.from(name).length > 80) { setError(t('errBusinessLength')); return }
    saved(name); pop()
  }
  return <Form navigationTitle={t('formNavTitle')} actions={<ActionPanel><Action.SubmitForm title={t('formSaveAction')} onSubmit={submit} /></ActionPanel>}>
    <Form.TextField id="business" title={t('formFieldTitle')} value={value} onChange={setValue} error={error} placeholder={t('formFieldPlaceholder')} />
  </Form>
}

export function IdWatermarkCommand({ clipboardFirst = false }: { clipboardFirst?: boolean } = {}) {
  const locale = useLocale()
  const [images, setImages] = useState<ImageMetadata[]>([])
  const [customBusiness, setCustomBusiness] = useState('')
  const [templateId, setTemplateId] = useState('tpl-general')
  const [opacity, setOpacity] = useState('25')
  const [density, setDensity] = useState<'sparse' | 'medium' | 'dense'>('medium')
  const [color, setColor] = useState<'dark' | 'light'>('dark')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [statusOverride, setStatusOverride] = useState<string | null>(null)
  const pending = useRef<AbortController | null>(null), mounted = useRef(true), { push } = useNavigation()
  const business = customBusiness
  const effectiveBusiness = business.trim()
  const presets = getPresetWatermarkTemplates(effectiveBusiness)
  const activeTemplate = presets.find((p) => p.id === templateId)?.rawText ?? presets[0]?.rawText ?? t('tplGeneralRaw')
  const text = effectiveBusiness ? resolveTemplate(activeTemplate, effectiveBusiness) : ''
  const status = statusOverride ?? t('statusInitial')
  const gapPx = DENSITY_GAP_MAP[density] ?? 220
  const densityLabel = density === 'sparse' ? t('densitySparse') : density === 'dense' ? t('densityDense') : t('densityMedium')

  useEffect(() => {
    setStatusOverride(null)
  }, [locale])

  const buildOptions = (): WatermarkOptions => ({
    text,
    opacityPercent: Number(opacity),
    rotateDegree: -30,
    gapPx,
    colorMode: color
  })

  const run = async (job: (signal: AbortSignal) => Promise<void>) => {
    if (pending.current) return
    const controller = new AbortController(); pending.current = controller; setLoading(true)
    try { await job(controller.signal) }
    catch (error) {
      if (mounted.current && !controller.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error)
        setStatusOverride(message); await showToast({ style: Toast.Style.Failure, title: message })
      }
    } finally { if (pending.current === controller) pending.current = null; if (mounted.current) setLoading(false) }
  }

  const appendImages = (incoming: ImageMetadata[]) => {
    if (!incoming.length || !mounted.current) return
    setImages(prev => {
      const merged = mergeImageQueue(prev, incoming)
      setStatusOverride(
        merged.length > 1
          ? t('statusLoadedQueue', { count: merged.length })
          : t('statusLoadedImage')
      )
      return merged
    })
  }

  const load = (clipboard: boolean, { silentEmpty = false }: { silentEmpty?: boolean } = {}) => run(async signal => {
    if (clipboard) {
      const result = silentEmpty
        ? await readClipboardImage(signal, { allowEmpty: true })
        : await readClipboardImage(signal)
      signal.throwIfAborted()
      if (result) {
        appendImages([result])
      } else if (mounted.current) {
        setStatusOverride(t('statusClipboardEmpty'))
      }
      return
    }
    const results = await pickImages(signal)
    signal.throwIfAborted()
    if (results && results.length) appendImages(results)
  })

  const ensureBusinessSpecified = async (): Promise<boolean> => {
    if (effectiveBusiness) return true
    const message = t('errBusinessRequired')
    setStatusOverride(message)
    await showToast({ style: Toast.Style.Failure, title: message })
    return false
  }

  const outputSingle = (target: ImageMetadata, copy: boolean) => run(async signal => {
    if (!(await ensureBusinessSpecified())) return
    const result = await outputImage(target, buildOptions(), copy, signal)
    if (result && mounted.current) { setStatusOverride(result); await showToast({ style: Toast.Style.Success, title: result }) }
  })

  const outputBatch = () => run(async signal => {
    if (!images.length) throw new Error(t('errSelectImageFirst'))
    if (!(await ensureBusinessSpecified())) return
    if (images.length === 1) {
      const result = await outputImage(images[0]!, buildOptions(), clipboardFirst, signal)
      if (result && mounted.current) { setStatusOverride(result); await showToast({ style: Toast.Style.Success, title: result }) }
      return
    }
    const result = await batchOutputImages(images, buildOptions(), signal)
    if (result && mounted.current) { setStatusOverride(result); await showToast({ style: Toast.Style.Success, title: result }) }
  })

  const removeImageAt = (index: number) => {
    setImages(prev => {
      const target = prev[index]
      const next = prev.filter((_, i) => i !== index)
      if (target) {
        setStatusOverride(next.length ? t('statusRemovedImage', { name: target.fileName }) : t('statusClearedQueue'))
      }
      return next
    })
  }

  const clearQueue = () => {
    setImages([])
    setStatusOverride(t('statusClearedQueue'))
  }

  useEffect(() => {
    mounted.current = true
    if (clipboardFirst) void load(true, { silentEmpty: true })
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
    const handleFilesDropped = (envelopeOrPayload: unknown) => {
      void run(async signal => {
        const results = await readDroppedImages(envelopeOrPayload, signal)
        signal.throwIfAborted()
        appendImages(results)
      })
    }
    const dispose = !isDeclarativeFileInputSupported() && events && typeof events.on === 'function' ? events.on('plugin_files_dropped', handleFilesDropped) : undefined
    return () => {
      mounted.current = false
      pending.current?.abort()
      if (typeof dispose === 'function') dispose()
      else if (!isDeclarativeFileInputSupported() && events && typeof events.off === 'function') events.off('plugin_files_dropped', handleFilesDropped)
    }
  }, [])

  const fileInputProps = createCompatFileInputProps(
    (files) => {
      void run(async signal => {
        const results = await readDroppedImages({ files }, signal)
        signal.throwIfAborted()
        appendImages(results)
      })
    },
    {
      extensions: ['.png', '.jpg', '.jpeg', '.webp', '.bmp'],
      allowClipboardImage: true
    }
  )

  const q = search.trim().toLowerCase()
  const visibleImages = images
    .map((img, index) => ({ img, index }))
    .filter(({ img }) => !q || img.fileName.toLowerCase().includes(q))

  return <List {...fileInputProps} navigationTitle={t('navTitle')} isLoading={loading} isShowingDetail={false} searchText={search} onSearchTextChange={setSearch} searchBarPlaceholder={t('searchPlaceholder')}
    actions={<ActionPanel>
      {clipboardFirst ? <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={() => load(true)} /> : <Action title={t('actionPickImage')} icon={Icon.Folder} onAction={() => load(false)} />}
      {clipboardFirst ? <Action title={t('actionPickImage')} icon={Icon.Folder} onAction={() => load(false)} /> : <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={() => load(true)} />}
    </ActionPanel>}
    filterBar={{ summaryText: status, actions: images.length > 0 ? [
      { id: 'pick', title: t('barPickImage'), style: 'secondary', onAction: () => load(false) },
      {
        id: 'generate',
        title: images.length > 1
          ? t('barBatchExport', { count: images.length })
          : clipboardFirst ? t('barCopyWatermark') : t('barSaveWatermark'),
        style: 'primary',
        disabled: loading,
        onAction: () => outputBatch()
      }
    ] : [
      { id: 'pick', title: t('barPickImage'), style: 'secondary', onAction: () => load(false) },
      { id: 'clipboard', title: t('barReadClipboard'), style: 'secondary', onAction: () => load(true) }
    ] }}
    workbenchPanel={{ title: t('panelTitle'), fields: [
      {
        id: 'template',
        label: t('fieldTemplate'),
        type: 'select',
        value: templateId,
        options: presets.map(p => ({ label: p.scenarioTag, value: p.id })),
        onChange: (value: unknown) => {
          if (pending.current) return
          const matched = presets.find(p => p.id === value || p.rawText === value)
          if (matched) setTemplateId(matched.id)
        }
      },
      {
        id: 'business',
        label: t('fieldBusiness'),
        type: 'text',
        value: business,
        ...({ placeholder: t('fieldBusinessPlaceholder') } as object),
        onChange: (value: unknown) => {
          if (!pending.current) setCustomBusiness(String(value ?? ''))
        }
      },
      {
        id: 'opacity',
        label: t('fieldOpacity'),
        type: 'select',
        value: opacity,
        options: ['15', '25', '35', '45'].map(value => ({ label: value + '%', value })),
        onChange: (value: unknown) => {
          if (!pending.current && ['15', '25', '35', '45'].includes(String(value))) setOpacity(String(value))
        }
      },
      {
        id: 'density',
        label: t('fieldDensity'),
        type: 'select',
        value: density,
        options: [
          { label: t('densitySparse'), value: 'sparse' },
          { label: t('densityMedium'), value: 'medium' },
          { label: t('densityDense'), value: 'dense' }
        ],
        onChange: (value: unknown) => {
          if (!pending.current && (value === 'sparse' || value === 'medium' || value === 'dense')) setDensity(value)
        }
      },
      {
        id: 'color',
        label: t('fieldColor'),
        type: 'select',
        value: color,
        options: [{ label: t('colorDark'), value: 'dark' }, { label: t('colorLight'), value: 'light' }],
        onChange: (value: unknown) => {
          if (!pending.current && (value === 'dark' || value === 'light')) setColor(value)
        }
      }
    ], previewCard: effectiveBusiness
      ? { title: text, subtitle: t('previewSubtitle', { opacity, density: densityLabel }) }
      : { title: t('previewMissingPurposeTitle'), subtitle: t('previewMissingPurposeSub') } }}
    subList={{
      title: t('subListTitle', { count: images.length }),
      emptyText: images.length > 0 ? t('emptyMatched') : clipboardFirst ? t('emptyClipboardNoImage') : t('emptyNoImage'),
      items: visibleImages.map(({ img, index }) => (
        <List.Item
          key={imageKey(img, index)}
          id={images.length === 1 ? 'image' : `image-${index}`}
          title={img.fileName}
          subtitle={`${img.width} × ${img.height} · ${(img.rawBytes.length / 1024 / 1024).toFixed(2)} MiB`}
          icon={Icon.Image}
          accessories={images.length > 1 ? [{ tag: `${index + 1}/${images.length}` }] : undefined}
          actions={<ActionPanel>
            <Action title={clipboardFirst ? t('actionCopyWatermark') : t('actionSaveWatermark')} onAction={() => outputSingle(img, clipboardFirst)} />
            <Action title={clipboardFirst ? t('actionSaveWatermark') : t('actionCopyWatermark')} onAction={() => outputSingle(img, !clipboardFirst)} />
            <Action title={t('actionEditBusiness')} onAction={() => { if (!pending.current) push(<BusinessForm initial={effectiveBusiness} saved={(val) => setCustomBusiness(val)} />) }} />
            {images.length > 1 && (
              <Action title={t('actionBatchExport', { count: images.length })} icon={Icon.Folder} onAction={() => outputBatch()} />
            )}
            <Action title={t('actionRemoveImage')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => removeImageAt(index)} />
            {images.length > 1 && (
              <Action title={t('actionClearQueue')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={clearQueue} />
            )}
          </ActionPanel>}
        />
      ))
    }} />
}
export const commands = {
  'id-watermark-workbench': () => IdWatermarkCommand(),
  'id-watermark-clipboard-fast': () => IdWatermarkCommand({ clipboardFirst: true })
}
export default IdWatermarkCommand
