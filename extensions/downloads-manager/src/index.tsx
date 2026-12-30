import React, {
  Action,
  ActionPanel,
  Color,
  Detail,
  Form,
  Icon,
  List,
  LocalStorage,
  Toast,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useNavigation,
  useState,
  useRef
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  createCompatFileInputProps
} from './host-compat.js'
import {
  addCustomDownloadDirectory,
  checkDroppedDirectoryPath,
  cleanExpiredDownloads,
  cleanRedundantInstallers,
  computeDashboardSummary,
  copyDownloadFileEntity,
  copyDownloadFilePath,
  filterDownloadEntries,
  getDownloadCategoryLabel,
  getDownloadChannelLabel,
  getClientPlatform,
  getCustomDownloadDirectories,
  openDownloadItem,
  removeCustomDownloadDirectory,
  revealDownloadItem,
  scanDownloadsDirectory,
  selectDownloadDirectory,
  togglePinEntry,
  trashDownloadItem
} from './downloads-service.js'
import type {
  DownloadEntry,
  DownloadFileCategory,
  DownloadsDashboardSummary
} from './types.js'
import { resolveErrorMessage } from './error-i18n.js'

const coloredIconCache = new Map<string, string>()

function makeSvgDataUrl(key: string, svgBody: string): string {
  const cached = coloredIconCache.get(key)
  if (cached) return cached
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">${svgBody}</svg>`
  const url = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
  coloredIconCache.set(key, url)
  return url
}

function makeDocBadgeIcon(key: string, bg: string, foldBg: string, label: string, fontSize = 9.5): string {
  return makeSvgDataUrl(
    key,
    `<path d="M5 2.5h9l5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 21.5v-17.5A1.5 1.5 0 0 1 5 2.5z" fill="${bg}"/>` +
      `<path d="M14 2.5v3.5a1.5 1.5 0 0 0 1.5 1.5H19l-5-5z" fill="${foldBg}"/>` +
      `<text x="11.5" y="18.2" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="800" font-size="${fontSize}" fill="#FFFFFF">${label}</text>`
  )
}

const FALLBACK_BADGE_PALETTE: ReadonlyArray<readonly [string, string]> = [
  ['#2563EB', '#60A5FA'],
  ['#0891B2', '#67E8F9'],
  ['#0D9488', '#5EEAD4'],
  ['#16A34A', '#4ADE80'],
  ['#4F46E5', '#A5B4FC'],
  ['#7C3AED', '#C4B5FD'],
  ['#9333EA', '#D8B4FE'],
  ['#DB2777', '#F9A8D4'],
  ['#EA580C', '#FB923C'],
  ['#B45309', '#FCD34D'],
  ['#475569', '#94A3B8'],
  ['#0284C7', '#7DD3FC']
]

function makeDynamicExtBadge(ext: string): string {
  let hash = 0
  for (let i = 0; i < ext.length; i++) hash = (hash * 31 + ext.charCodeAt(i)) >>> 0
  const [bg, fold] = FALLBACK_BADGE_PALETTE[hash % FALLBACK_BADGE_PALETTE.length]
  const label = ext.toUpperCase()
  const fontSize = label.length <= 1 ? 11.2 : label.length === 2 ? 8.6 : label.length === 3 ? 7.2 : 5.8
  return makeDocBadgeIcon(`ext:${label}`, bg, fold, label, fontSize)
}

function getDownloadItemIcon(name: string, category: Exclude<DownloadFileCategory, 'all'>): string {
  const dot = name.lastIndexOf('.')
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'rtf', 'wps', 'wpt', 'odt', 'pages'].includes(ext)) {
    return makeDocBadgeIcon('word', '#2563EB', '#60A5FA', 'W', 11.2)
  }
  if (['xls', 'xlsx', 'xlsm', 'xlsb', 'xlt', 'xltx', 'csv', 'tsv', 'et', 'ett', 'ods', 'numbers'].includes(ext)) {
    return makeDocBadgeIcon('excel', '#16A34A', '#4ADE80', 'X', 11.2)
  }
  if (['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'pot', 'potx', 'dps', 'dpt', 'odp', 'key'].includes(ext)) {
    return makeDocBadgeIcon('ppt', '#EA580C', '#FB923C', 'P', 11.2)
  }
  if (ext === 'pdf') return makeDocBadgeIcon('pdf', '#DC2626', '#F87171', 'PDF', 7.2)
  if (['lnk', 'url', 'desktop', 'webloc'].includes(ext)) {
    return makeSvgDataUrl(
      'shortcut',
      `<rect x="2.5" y="3.5" width="19" height="17" rx="2.5" fill="#0EA5E9"/>` +
        `<path d="M8 15.5c0-3.2 2.4-5.2 6.2-5.2h1.6M13.2 7.5l3 2.8-3 2.8" stroke="#FFFFFF" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
    )
  }
  if (['md', 'markdown', 'mdx', 'rst', 'org', 'tex', 'latex', 'adoc'].includes(ext)) return makeDocBadgeIcon('md', '#334155', '#94A3B8', 'MD', 8.6)
  if (['txt', 'nfo', 'readme', 'license'].includes(ext)) return makeDocBadgeIcon('txt', '#475569', '#94A3B8', 'TXT', 7.2)
  if (['log', 'ini', 'conf', 'cfg', 'env', 'properties', 'toml', 'yaml', 'yml', 'lock'].includes(ext)) {
    return makeDocBadgeIcon('cfg', '#57534E', '#A8A29E', ext.length <= 3 ? ext.toUpperCase() : 'CFG', 7.2)
  }
  if (['epub', 'mobi', 'azw', 'azw3', 'fb2', 'djvu', 'chm', 'cbr', 'cbz'].includes(ext)) return makeDocBadgeIcon('ebook', '#92400E', '#FBBF24', 'BK', 8.6)
  if (['mid', 'midi', 'kar', 'rmi'].includes(ext)) return makeDocBadgeIcon('midi', '#0E7490', '#67E8F9', 'MID', 7.2)
  if (ext === 'exe') return makeDocBadgeIcon('exe', '#0D9488', '#5EEAD4', 'EXE', 7.2)
  if (['msi', 'msix', 'appx', 'appxbundle', 'pkg', 'deb', 'rpm', 'appimage'].includes(ext)) return makeDocBadgeIcon('msi', '#0F766E', '#5EEAD4', ['pkg', 'deb', 'rpm'].includes(ext) ? ext.toUpperCase() : 'MSI', 7.2)
  if (['apk', 'xapk', 'aab', 'ipa'].includes(ext)) return makeDocBadgeIcon('apk', '#15803D', '#4ADE80', ext === 'ipa' ? 'IPA' : 'APK', 7.2)
  if (['dll', 'sys', 'drv', 'so', 'dylib', 'ocx'].includes(ext)) return makeDocBadgeIcon('lib', '#334155', '#94A3B8', ext.length <= 3 ? ext.toUpperCase() : 'LIB', 7.2)
  if (['ttf', 'otf', 'woff', 'woff2', 'eot', 'fon', 'ttc'].includes(ext)) return makeDocBadgeIcon('font', '#BE185D', '#F472B6', 'Aa', 9.2)
  if (['pem', 'crt', 'cer', 'key', 'pfx', 'p12', 'jks', 'keystore', 'pub', 'gpg', 'asc'].includes(ext)) return makeDocBadgeIcon('key', '#047857', '#6EE7B7', 'KEY', 7.2)
  if (['obj', 'fbx', 'gltf', 'glb', 'stl', 'ply', 'blend', '3ds', 'dae', 'dwg', 'dxf', 'step', 'stp', 'iges'].includes(ext)) return makeDocBadgeIcon('3d', '#0369A1', '#7DD3FC', '3D', 8.6)
  if (['sql', 'db', 'sqlite', 'sqlite3', 'mdb', 'accdb', 'dbf', 'duck', 'duckdb', 'rdb', 'bak'].includes(ext)) return makeDocBadgeIcon('db', '#6366F1', '#A5B4FC', 'DB', 8.6)
  if (['iso', 'img', 'bin', 'cue', 'nrg', 'vhd', 'vhdx', 'vmdk', 'vdi', 'qcow2', 'dmg'].includes(ext)) return makeDocBadgeIcon('iso', '#0284C7', '#7DD3FC', 'ISO', 7.2)
  if (['psd', 'psb', 'ai', 'eps', 'sketch', 'fig', 'xd', 'cdr', 'xcf'].includes(ext)) return makeDynamicExtBadge(ext)
  if (category === 'installer') {
    return makeSvgDataUrl(
      'installer',
      `<rect x="2.5" y="4" width="19" height="16" rx="2.5" fill="#0D9488"/>` +
        `<path d="M12 8v6.2m0 0l-2.8-2.8M12 14.2l2.8-2.8M8 17h8" stroke="#FFFFFF" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
    )
  }
  if (category === 'archive') {
    return makeSvgDataUrl(
      'archive',
      `<rect x="3" y="3.5" width="18" height="17" rx="2.5" fill="#B45309"/>` +
        `<path d="M11 3.5h2v2.2h-2zM11 6.8h2V9h-2zM11 10.1h2v2.2h-2z" fill="#FEF3C7"/>` +
        `<rect x="10.2" y="13.2" width="3.6" height="4.2" rx="0.8" fill="#FFFFFF"/>`
    )
  }
  if (category === 'image') {
    return makeSvgDataUrl(
      'image',
      `<rect x="2.5" y="4" width="19" height="16" rx="2.5" fill="#9333EA"/>` +
        `<circle cx="8.2" cy="9.2" r="1.8" fill="#FDE68A"/>` +
        `<path d="M4.5 17.5l4.8-5.2 3.4 3.6 2.8-3 4 4.6H4.5z" fill="#E9D5FF"/>`
    )
  }
  if (category === 'media') {
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'oga', 'm4a', 'wma', 'ape', 'opus', 'aiff', 'aif', 'amr', 'alac', 'ac3', 'mka'].includes(ext)) {
      return makeSvgDataUrl(
        'audio',
        `<rect x="2.5" y="4" width="19" height="16" rx="2.5" fill="#0891B2"/>` +
          `<path d="M14.5 8v6.2a2.2 2.2 0 1 1-1.5-2.1V9.5l-4 1v5a2.2 2.2 0 1 1-1.5-2.1V9.2l7-1.2z" fill="#FFFFFF"/>`
      )
    }
    return makeSvgDataUrl(
      'video',
      `<rect x="2.5" y="4.5" width="19" height="15" rx="2.5" fill="#DB2777"/>` +
        `<path d="M10 8.6l6 3.4-6 3.4V8.6z" fill="#FFFFFF"/>`
    )
  }
  if (category === 'code') {
    return makeSvgDataUrl(
      'code',
      `<rect x="2.5" y="4" width="19" height="16" rx="2.5" fill="#4F46E5"/>` +
        `<path d="M9.2 9.2L6.2 12l3 2.8M14.8 9.2l3 2.8-3 2.8M12.8 8.4l-1.6 7.2" stroke="#FFFFFF" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
    )
  }
  if (category === 'document') {
    return makeSvgDataUrl(
      'document',
      `<path d="M5 2.5h9l5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 21.5v-17.5A1.5 1.5 0 0 1 5 2.5z" fill="#64748B"/>` +
        `<path d="M14 2.5v3.5a1.5 1.5 0 0 0 1.5 1.5H19l-5-5z" fill="#94A3B8"/>` +
        `<path d="M7.5 11.5h8M7.5 14.5h8M7.5 17.5h5" stroke="#FFFFFF" stroke-width="1.4" stroke-linecap="round"/>`
    )
  }
  if (/^[a-z0-9]{1,4}$/.test(ext)) return makeDynamicExtBadge(ext)
  return makeSvgDataUrl(
    'file',
    `<path d="M5 2.5h9l5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 21.5v-17.5A1.5 1.5 0 0 1 5 2.5z" fill="#94A3B8"/>` +
      `<path d="M14 2.5v3.5a1.5 1.5 0 0 0 1.5 1.5H19l-5-5z" fill="#CBD5E1"/>` +
      `<path d="M7.5 12.5h8M7.5 16h5" stroke="#FFFFFF" stroke-width="1.4" stroke-linecap="round"/>`
  )
}

function getCategoryIcon(category: Exclude<DownloadFileCategory, 'all'>): string {
  switch (category) {
    case 'installer':
      return Icon.Download
    case 'archive':
      return Icon.Layers
    case 'document':
      return Icon.Document
    case 'image':
      return Icon.Image
    case 'media':
      return Icon.Video
    case 'code':
      return Icon.Code
    case 'other':
      return Icon.Document
  }
}

/** 安装包筛选项只列当前平台用得上的扩展名；平台未知时全部列出。 */
export function installerExtensionsLabel(platform: string | undefined): string {
  if (platform === 'windows') return '.exe / .msi'
  if (platform === 'macos') return '.dmg / .pkg'
  if (platform === 'linux') return '.deb / .rpm / .AppImage'
  return '.exe / .msi / .dmg / .pkg'
}

/** 网盘与下载器筛选项只列当前平台上存在的客户端；IDM 只有 Windows 版。 */
export function netdiskFilterLabel(platform: string | undefined): string {
  return platform === 'windows' || platform === undefined
    ? t('netdiskLabelWin')
    : t('netdiskLabelOther')
}

/** 摘要按当前筛选结果计数；筛选后数量与总数不同时再补总数。 */
export function filteredSummaryText(shown: number, total: number, sourceCount: number, partial: boolean, issueCount: number): string {
  return t('summaryText', {
    shown,
    totalPart: shown !== total ? t('summaryTotalPart', { total }) : '',
    sources: sourceCount,
    partialPart: partial ? t('summaryPartialPart') : '',
    issuePart: issueCount ? t('summaryIssuePart', { count: issueCount }) : ''
  })
}

function resolveInitialFilterFromFeature(featureCode?: string): string {
  switch (featureCode) {
    case 'downloads-netdisk':
      return 'netdisk'
    case 'downloads-im':
      return 'im'
    case 'downloads-clean-installers':
      return 'type:installer'
    default:
      return 'all'
  }
}

export function AddCustomDownloadDirectoryForm(props: {
  customDirs: string[]
  onAdded: (dirPath: string) => void
  onRemoved: (dirPath: string) => void
}) {
  useLocale()
  const { pop } = useNavigation()
  const [selectedDir, setSelectedDir] = useState('')
  const busy = useRef(false)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  return (
    <Form
      navigationTitle={t('formNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t('formSubmitTitle')}
            icon={Icon.Plus}
            onSubmit={async () => {
              if (busy.current || !alive.current) return
              busy.current = true
              try {
                const selected = await selectDownloadDirectory()
                if (!selected || !alive.current) return
                setSelectedDir(selected)
                const res = await addCustomDownloadDirectory(selected, undefined, () => alive.current)
                if (!alive.current) return
                if (!res.ok || !res.path) throw new Error(resolveErrorMessage(res, t('errDirNotSaved')))
                await showToast({ style: Toast.Style.Success, title: t('toastDirAdded'), message: res.path })
                if (alive.current) { props.onAdded(res.path); pop() }
              } catch (error) {
                if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastDirAddFailed'), message: error instanceof Error ? error.message : String(error) })
              } finally { busy.current = false }
            }}
          />
          {props.customDirs.map((customDir) => (
            <Action
              key={`rm-${customDir}`}
              title={t('actionRemoveCustomDir', { dir: customDir })}
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              onAction={async () => {
                if (busy.current || !alive.current) return
                busy.current = true
                try {
                  await removeCustomDownloadDirectory(customDir)
                  if (!alive.current) return
                  props.onRemoved(customDir)
                  await showToast({ style: Toast.Style.Success, title: t('toastDirRemoved'), message: t('toastDirRemovedMsg') })
                  pop()
                } catch (error) {
                  if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastDirSaveFailed'), message: error instanceof Error ? error.message : String(error) })
                } finally { busy.current = false }

              }}
            />
          ))}
        </ActionPanel>
      }
    >
      <Form.Description title={t('formDescTitle')} text={t('formDescText')} />
      {selectedDir && <Form.Description title={t('formLastSelectedTitle')} text={selectedDir} />}
    </Form>
  )
}

export function DownloadFileDetailView({ entry }: { entry: DownloadEntry }) {
  useLocale()
  const content = t('detailContent', {
    name: entry.name,
    source: entry.sourceLabel,
    category: getDownloadCategoryLabel(entry.category),
    size: entry.sizeFormatted,
    modified: entry.modifiedAt,
    path: entry.path
  })
  let size = 3
  for (const run of content.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1)
  const fence = '`'.repeat(size)
  const markdown = `${fence}text\n${content.replace(/\r\n?/g, '\n')}\n${fence}`

  return <Detail navigationTitle={entry.name} markdown={markdown} />
}

const LAST_QUERY_KEY = 'dm:last-query:v1'
let dmQueryTimer: ReturnType<typeof setTimeout> | null = null
let dmPendingQuery: string | null = null
const flushLastQuery = () => {
  if (dmQueryTimer) { clearTimeout(dmQueryTimer); dmQueryTimer = null }
  if (dmPendingQuery === null) return
  const next = dmPendingQuery; dmPendingQuery = null
  void (next.trim() ? LocalStorage.setItem(LAST_QUERY_KEY, next) : LocalStorage.removeItem(LAST_QUERY_KEY)).catch(() => {})
}
const persistLastQuery = (value: string, immediate = false) => {
  dmPendingQuery = value.trim() ? value : ''
  if (immediate || !dmPendingQuery) { flushLastQuery(); return }
  if (dmQueryTimer) clearTimeout(dmQueryTimer)
  dmQueryTimer = setTimeout(flushLastQuery, 250)
}

export default function DownloadsManagerCommand(props?: {
  launchContext?: { featureCode?: string }
  featureCode?: string
}) {
  const locale = useLocale()
  const { push } = useNavigation()
  const activeFeatureCode = props?.launchContext?.featureCode || props?.featureCode
  const cleanInstallersMode = activeFeatureCode === 'downloads-clean-installers'
  const [summary, setSummary] = useState<DownloadsDashboardSummary>(() =>
    computeDashboardSummary('', [], [])
  )
  const [filterValue, setFilterValue] = useState<string>(() =>
    resolveInitialFilterFromFeature(activeFeatureCode)
  )
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [isLoading, setIsLoading] = useState<boolean>(true)
  const [customDirs, setCustomDirs] = useState<string[]>([])
  const [loadError, setLoadError] = useState('')
  // 只有确认是 Windows 才展示微信 / QQ / 企业微信等 IM 接收目录承诺（自动发现只按 Windows 目录布局实现）
  const [platform, setPlatform] = useState<string | undefined>(undefined)
  const imAutoDiscovery = platform === 'windows'
  // macOS 的回收站叫“废纸篓”
  const trashName = platform === 'macos' ? t('trashMac') : t('trashWin')
  const generation = useRef(0), alive = useRef(true), busy = useRef(false), userEditedQueryRef = useRef(false)
  useEffect(() => () => { alive.current = false; generation.current++; flushLastQuery() }, [])
  useEffect(() => {
    void getClientPlatform().then(
      (value) => { if (alive.current) setPlatform(value) },
      () => { if (alive.current) setPlatform(undefined) }
    )
    void LocalStorage.getItem<unknown>(LAST_QUERY_KEY).then(
      (saved) => {
        if (!alive.current || userEditedQueryRef.current || typeof saved !== 'string' || !saved.trim()) return
        setSearchQuery(prev => (prev === '' ? saved : prev))
      },
      () => {}
    )
  }, [])

  const reloadDownloads = async (nextCustomDirs?: string[]) => {
    if (busy.current) return
    const request = ++generation.current
    setIsLoading(true); setLoadError('')
    try {
      const directories = nextCustomDirs ?? await getCustomDownloadDirectories()
      const result = await scanDownloadsDirectory({ customDirs: directories, maxFilesPerSource: 100, shouldContinue: () => alive.current && request === generation.current })
      if (!alive.current || request !== generation.current) return
      setCustomDirs(directories); setSummary(result)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      await showToast({ style: Toast.Style.Failure, title: t('toastListNotUpdated'), message })
    } finally {
      if (alive.current && request === generation.current) setIsLoading(false)
    }
  }
  useEffect(() => { void reloadDownloads() }, [])
  useEffect(() => { setFilterValue(resolveInitialFilterFromFeature(activeFeatureCode)) }, [activeFeatureCode])

  const switchToDirectory = async (rawDir: string) => {
    if (busy.current) return
    const target = (rawDir || '').trim()
    if (!target) return
    const checked = await checkDroppedDirectoryPath(target)
    if (!alive.current) return
    if (!checked.ok || !checked.normalizedPath) {
      await showToast({
        style: Toast.Style.Failure,
        title: checked.errorCode === 'PERMISSION_DENIED' ? t('toastDropAuthRequiredTitle') : t('toastDropDirOnlyTitle'),
        message: resolveErrorMessage(checked, checked.errorCode === 'PERMISSION_DENIED' ? t('errDropNeedsDialogAuth') : t('errDropNotDirectory'))
      })
      return
    }
    const request = ++generation.current
    setIsLoading(true); setLoadError('')
    try {
      const result = await scanDownloadsDirectory(checked.normalizedPath)
      if (!alive.current || request !== generation.current) return
      setCustomDirs(prev => prev.includes(result.downloadDir) ? prev : [result.downloadDir, ...prev])
      setSummary(result)
    } catch (error) {
      if (!alive.current || request !== generation.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      await showToast({ style: Toast.Style.Failure, title: t('toastListNotUpdated'), message })
    } finally {
      if (alive.current && request === generation.current) setIsLoading(false)
    }
  }

  const fileInputProps = createCompatFileInputProps((files) => {
    if (files.length > 0) void switchToDirectory(files[0]!)
  }, { allowDirectories: true })

  const runMutation = async (operation: () => Promise<void>) => {
    if (busy.current || !alive.current) return
    busy.current = true; generation.current++; setIsLoading(true)
    try { await operation() }
    catch (error) { if (alive.current) await showToast({ style: Toast.Style.Failure, title: t('toastOpNotCompleted'), message: error instanceof Error ? error.message : String(error) }) }
    finally { busy.current = false; if (alive.current) setIsLoading(false) }
  }
  const isInstallerCleanMode = filterValue === 'type:installer'

  const filteredEntries = useMemo(
    () =>
      filterDownloadEntries(summary.entries, {
        filterValue,
        query: searchQuery,
        sortBy: isInstallerCleanMode ? 'size' : 'mtime'
      }),
    [summary.entries, filterValue, searchQuery, isInstallerCleanMode]
  )

  const groupedSections = useMemo(() => {
    if (isInstallerCleanMode) {
      return [
        {
          id: 'sec-installers',
          title: t('secInstallersTitle'),
          subtitle: t('secInstallersSub', { count: filteredEntries.length, size: summary.installerSizeFormatted }),
          items: filteredEntries
        }
      ]
    }
    const todayItems: DownloadEntry[] = []
    const weekItems: DownloadEntry[] = []
    const olderItems: DownloadEntry[] = []
    for (const item of filteredEntries) {
      if (item.ageDays !== null && item.ageDays <= 0) {
        todayItems.push(item)
      } else if (item.ageDays !== null && item.ageDays <= 7) {
        weekItems.push(item)
      } else {
        olderItems.push(item)
      }
    }
    const sections: Array<{ id: string; title: string; subtitle: string; items: DownloadEntry[] }> = []
    if (todayItems.length > 0) {
      sections.push({
        id: 'sec-today',
        title: t('secTodayTitle'),
        subtitle: t('itemCountSub', { count: todayItems.length }),
        items: todayItems
      })
    }
    if (weekItems.length > 0) {
      sections.push({
        id: 'sec-week',
        title: t('secWeekTitle'),
        subtitle: t('itemCountSub', { count: weekItems.length }),
        items: weekItems
      })
    }
    if (olderItems.length > 0 || sections.length === 0) {
      sections.push({
        id: 'sec-older',
        title: sections.length === 0 ? t('secAllRecordsTitle') : t('secOlderTitle'),
        subtitle: t('itemCountSub', { count: olderItems.length }),
        items: olderItems
      })
    }
    return sections
  }, [filteredEntries, isInstallerCleanMode, summary.installerSizeFormatted, locale])

  const cleanVisible = async (installers: boolean) => runMutation(async () => {
    const candidates = filteredEntries.filter(item => !item.isPinned && (installers ? item.category === 'installer' : item.ageDays !== null && item.ageDays >= 30 && item.sizeBytes >= 100 * 1024 * 1024))
    if (!candidates.length) {
      await showToast({ style: Toast.Style.Failure, title: t('toastNoUnprotectedMatch') }); return
    }
    const confirmed = await confirmAlert({ title: t('confirmCleanTitle', { count: candidates.length, trash: trashName }),
      message: t('confirmCleanMsg', { paths: candidates.map(item => item.path).join('\n'), trash: trashName }) })
    if (!confirmed || !alive.current) return
    const result = installers ? await cleanRedundantInstallers(candidates, undefined, () => alive.current) : await cleanExpiredDownloads(candidates, 30, 100 * 1024 * 1024, undefined, () => alive.current)
    const remaining = new Set(result.remainingEntries.map(item => item.id)), targets = new Set(candidates.map(item => item.id))
    if (!alive.current) return
    setSummary(current => computeDashboardSummary(current.downloadDir, current.entries.filter(item => !targets.has(item.id) || remaining.has(item.id)), current.sources, current))
    const failures = result.failedPaths?.length ?? 0
    await showToast({ style: failures || !result.cleanedCount ? Toast.Style.Failure : Toast.Style.Success,
      title: t('toastMovedSummary', { trash: trashName, okCount: result.cleanedCount, failPart: failures ? t('toastMovedFailPart', { failCount: failures }) : '' }),
      message: resolveErrorMessage(result, t('toastMovedMsg', { size: result.freedFormatted, trash: trashName })) })
  })
  const handleCleanInstallers = () => cleanVisible(true)
  const handleCleanLargeOldFiles = () => cleanVisible(false)

  const openCustomDirManager = () => {
    push(
      <AddCustomDownloadDirectoryForm
        customDirs={customDirs}
        onAdded={(added) => {
          if (alive.current) void reloadDownloads()
        }}
        onRemoved={(removed) => {
          if (alive.current) void reloadDownloads()
        }}
      />
    )
  }

  // 清理安装包入口的主动作是移入废纸篓/回收站（带确认），避免 Enter 直接运行 dmg / 安装包
  const renderItemActions = (item: DownloadEntry) => {
    const openAction = (
      <Action
        key="open"
        title={t('actionOpenFile')}
        icon={Icon.Document}
        onAction={async () => {
          const res = await openDownloadItem(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastOpened', { name: item.name }) : t('toastOpenFailed'),
            message: res.ok ? item.path : (res.error ? `${res.error} (${item.path})` : item.path)
          })
        }}
      />
    )
    const revealAction = (
      <Action
        key="reveal"
        title={t('actionRevealFolder')}
        icon={Icon.Folder}
        shortcut={{ modifiers: ['ctrl'], key: 'return' }}
        onAction={async () => {
          const res = await revealDownloadItem(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastRevealed') : t('toastRevealFailed'),
            message: res.ok ? item.path : (res.error ? `${res.error} (${item.path})` : item.path)
          })
        }}
      />
    )
    const copyEntityAction = (
      <Action
        key="copy-entity"
        title={t('actionCopyEntity')}
        icon={Icon.Clipboard}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }}
        onAction={async () => {
          const res = await copyDownloadFileEntity(item.path)
          await showToast({
            style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
            title: res.ok ? t('toastCopiedEntity', { name: item.name }) : t('toastCopyEntityFailed'),
            message: res.ok ? t('toastCopiedEntityHint') : res.error
          })
        }}
      />
    )
    const copyPathAction = (
      <Action
        key="copy-path"
        title={t('actionCopyPath')}
        icon={Icon.Clipboard}
        shortcut={{ modifiers: ['ctrl'], key: 'c' }}
        onAction={async () => {
          const ok = await copyDownloadFilePath(item.path)
          await showToast({
            style: ok ? Toast.Style.Success : Toast.Style.Failure,
            title: ok ? t('toastCopiedPath') : t('toastCopyPathFailed'),
            message: item.path
          })
        }}
      />
    )
    const pinAction = (
      <Action
        key="pin"
        title={item.isPinned ? t('actionUnpin') : t('actionPin')}
        icon={Icon.Pin}
        shortcut={{ modifiers: ['ctrl'], key: 'p' }}
        onAction={() => runMutation(async () => {
          const next = await togglePinEntry(summary.entries, item.id)
          if (alive.current) setSummary(current => computeDashboardSummary(current.downloadDir, next, current.sources, current))
        })}
      />
    )
    const trashAction = (
      <Action
        key="trash"
        title={t('actionMoveToTrash', { trash: trashName })}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={{ modifiers: ['ctrl'], key: 'backspace' }}
        onAction={() => runMutation(async () => {
          const confirmed = await confirmAlert({
            title: t('confirmTrashTitle', { name: item.name, trash: trashName }),
            message: t('confirmTrashMsg', { size: item.sizeFormatted, path: item.path })
          })
          if (!confirmed || !alive.current) return
          const res = await trashDownloadItem(summary.entries, item.id)
          if (!res.ok) {
            await showToast({
              style: Toast.Style.Failure,
              title: t('toastTrashFailed', { trash: trashName }),
              message: resolveErrorMessage(res, t('toastFileBusy'))
            })
            return
          }
          if (!alive.current) return
          setSummary(current => computeDashboardSummary(current.downloadDir, current.entries.filter(entry => entry.id !== item.id), current.sources, current))
          await showToast({
            style: Toast.Style.Success,
            title: t('toastTrashed', { trash: trashName, name: item.name }),
            message: t('toastTrashedMsg', { size: item.sizeFormatted, trash: trashName })
          })
        })}
      />
    )
    return cleanInstallersMode
      ? [trashAction, revealAction, openAction, copyEntityAction, copyPathAction, pinAction]
      : [openAction, revealAction, copyEntityAction, copyPathAction, pinAction, trashAction]
  }

  // 列表为空时没有可清理的文件，不提供清理动作
  const renderGlobalActions = (includeClean = true) => (
    <ActionPanel.Section title={includeClean ? t('secGlobalCleanAndConfig') : t('secGlobalConfig')}>
      {includeClean && <Action
        title={t('actionCleanInstallers')}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'backspace' }}
        onAction={handleCleanInstallers}
      />}
      {includeClean && <Action
        title={t('actionCleanOldLarge')}
        icon={Icon.Trash}
        style={Action.Style.Destructive}
        onAction={handleCleanLargeOldFiles}
      />}
      <Action
        title={t('actionManageDirs')}
        icon={Icon.Plus}
        onAction={openCustomDirManager}
      />
      <Action
        title={t('actionRefreshAll')}
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ['ctrl'], key: 'r' }}
        onAction={() => reloadDownloads(customDirs)}
      />
    </ActionPanel.Section>
  )

  return (
    <List
      {...fileInputProps}
      navigationTitle={t('navTitle')}
      searchBarPlaceholder={imAutoDiscovery ? t('searchPlaceholderWin') : t('searchPlaceholderOther')}
      isLoading={isLoading}
      isShowingDetail={false}
      searchText={searchQuery}
      onSearchTextChange={(q: string) => {
        userEditedQueryRef.current = true
        setSearchQuery(q)
        persistLastQuery(q)
      }}
      filterBar={{
        summaryText: loadError ? t('summaryLoadError') : filteredSummaryText(filteredEntries.length, summary.totalCount, summary.sources.length, summary.partial, summary.scanIssues.length),
        actions: [
          {
            id: 'open-download-dir',
            label: t('btnOpenDownloadDir'),
            title: t('btnOpenDownloadDir'),
            icon: Icon.Folder,
            style: 'primary',
            onAction: () => {
              const targetDir = summary.downloadDir || summary.sources[0]?.path || ''
              if (!targetDir) {
                void showToast({ style: Toast.Style.Failure, title: t('toastNoDownloadDir') })
                return
              }
              void openDownloadItem(targetDir).then((res) => {
                if (!res.ok) {
                  void showToast({
                    style: Toast.Style.Failure,
                    title: t('toastOpenFailed'),
                    message: res.error ? `${res.error} (${targetDir})` : targetDir
                  })
                }
              })
            }
          },
          {
            id: 'refresh-downloads',
            label: t('btnRefresh'),
            title: t('actionRefreshAll'),
            icon: Icon.ArrowClockwise,
            style: 'secondary',
            onAction: () => {
              void reloadDownloads(customDirs)
            }
          }
        ]
      }}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('filterTooltip')}
          value={filterValue}
          onChange={(val: string) => setFilterValue(val)}
        >
          <List.Dropdown.Section title={t('filterSecChannel')}>
            <List.Dropdown.Item title={t('chanAll')} value="all" />
            <List.Dropdown.Item
              title={imAutoDiscovery ? t('filterImWin') : t('filterImOther')}
              value="im"
            />
            <List.Dropdown.Item title={netdiskFilterLabel(platform)} value="netdisk" />
            <List.Dropdown.Item title={t('chanBrowser')} value="browser" />
            <List.Dropdown.Item title={t('chanCustom')} value="custom" />
          </List.Dropdown.Section>
          <List.Dropdown.Section title={t('filterSecType')}>
            <List.Dropdown.Item
              title={t('filterInstallerItem', { exts: installerExtensionsLabel(platform), count: summary.installerCount })}
              value="type:installer"
            />
            <List.Dropdown.Item title={t('filterDocumentItem')} value="type:document" />
            <List.Dropdown.Item title={t('filterArchiveItem')} value="type:archive" />
            <List.Dropdown.Item title={t('filterImageItem')} value="type:image" />
            <List.Dropdown.Item title={t('filterMediaItem')} value="type:media" />
            <List.Dropdown.Item title={t('filterCodeItem')} value="type:code" />
          </List.Dropdown.Section>
        </List.Dropdown>
      }
    >
      {filteredEntries.length === 0 ? (
        <List.Section title={t('emptySecTitle')}>
          <List.Item
            id="downloads-empty"
            icon={{ source: Icon.Folder, tintColor: Color.SecondaryText }}
            title={isLoading ? t('emptyScanningTitle') : loadError || summary.scanIssues.length ? t('emptyIncompleteTitle') : filterValue === 'im' && !imAutoDiscovery ? t('emptyNoImTitle') : t('emptyNoMatchTitle')}
            subtitle={filterValue === 'im' && !imAutoDiscovery ? t('emptyNoImSub') : t('emptyDefaultSub')}
            actions={
              <ActionPanel>
                {filterValue === 'im' && !imAutoDiscovery && <Action
                  title={t('actionAddCustomDir')}
                  icon={Icon.Plus}
                  onAction={openCustomDirManager}
                />}
                {(filterValue !== 'all' || searchQuery) && <Action
                  title={t('actionResetFilter')}
                  icon={Icon.ArrowClockwise}
                  onAction={() => {
                    setFilterValue('all')
                    setSearchQuery('')
                  }}
                />}
                {renderGlobalActions(false)}
              </ActionPanel>
            }
          />
        </List.Section>
      ) : (
        groupedSections.map((section) => (
          <List.Section key={section.id} title={section.title} subtitle={section.subtitle}>
            {section.items.map((item) => (
              <List.Item
                key={item.id}
                id={item.id}
                icon={getDownloadItemIcon(item.name, item.category)}
                title={item.name}
                subtitle={`${item.sourceLabel} · ${getDownloadCategoryLabel(item.category)}`}
                keywords={[
                  item.ext,
                  item.category,
                  item.channel,
                  item.sourceLabel,
                  item.appName,
                  getDownloadCategoryLabel(item.category)
                ]}
                accessories={[
                  ...(item.isPinned ? [{ tag: { value: t('tagPinned'), color: Color.SecondaryText } }] : []),
                  { text: item.sizeFormatted },
                  { text: item.ageDays === null ? t('unknownModifiedTime') : item.ageDays === 0 ? t('ageToday', { time: item.modifiedAt.slice(11) }) : t('ageDaysAgo', { days: item.ageDays }) }
                ]}
                actions={
                  <ActionPanel>
                    <ActionPanel.Section title={item.name}>
                      {renderItemActions(item)}
                    </ActionPanel.Section>
                    {renderGlobalActions()}
                  </ActionPanel>
                }
              />
            ))}
          </List.Section>
        ))
      )}
      {(loadError || summary.scanIssues.length > 0) && <List.Section title={t('secIssuesTitle')}>
        {loadError && <List.Item id="downloads-load-error" title={t('loadErrorItemTitle')} subtitle={loadError} actions={<ActionPanel>{renderGlobalActions()}</ActionPanel>} />}
        {summary.scanIssues.map((issue, index) => <List.Item key={index} id={`scan-issue-${index}`} title={issue.path} subtitle={issue.message} actions={<ActionPanel><Action title={t('actionRefreshList')} icon={Icon.ArrowClockwise} onAction={() => reloadDownloads()} /></ActionPanel>} />)}
      </List.Section>}
    </List>
  )
}

export const commands = {
  'downloads-all': DownloadsManagerCommand,
  'downloads-netdisk': () => DownloadsManagerCommand({ featureCode: 'downloads-netdisk' }),
  'downloads-im': () => DownloadsManagerCommand({ featureCode: 'downloads-im' }),
  'downloads-clean-installers': () => DownloadsManagerCommand({ featureCode: 'downloads-clean-installers' })
}
