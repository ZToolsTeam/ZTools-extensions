/**
 * 贴图截图（PinShot）
 *
 * 一个轻量的 ZTools 声明式插件：框选截图后直接把截图钉在屏幕上（Snipaste 的贴图），
 * 复用宿主自带的截图遮罩（选区 / 标注 / 马赛克 / OCR / 贴图按钮）和贴图窗口
 * （拖动移动、滚轮缩放、Ctrl+滚轮调透明度、双击关闭、右键菜单）。
 */
import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  Screen,
  showHUD,
  showToast,
  Toast,
  useState,
  useLocale
} from '@ztools/declarative-ui'
import type { PinImageOptions } from '@ztools/declarative-ui'
import { CLIPBOARD_UNAVAILABLE, NO_IMAGE_DATA, captureAndPin, captureCopy, pinClipboardImage, closeAllPins } from './pinshot.js'
import type { CaptureOutcome, ClipboardImagePayload, PinshotEnv } from './pinshot.js'
import { t } from './i18n.js'

/* -------------------------------------------------------------------------- */
/* 宿主能力：全部走官方 SDK（plugin.json 已要求 ≥ 1.3.2.0，Screen/Clipboard 完备） */
/* -------------------------------------------------------------------------- */

const env: PinshotEnv = {
  captureRegion: (params) => Screen.captureRegion(params),
  pinImage: (options: PinImageOptions) => Screen.pinImage(options),
  readClipboardImage: async () => {
    const image = await Clipboard.readImage()
    return (image ?? null) as ClipboardImagePayload | null
  },
  closePinnedImages: () => Screen.closePinnedImages()
}

/* -------------------------------------------------------------------------- */
/* 提示                                                                        */
/* -------------------------------------------------------------------------- */

async function hud(message: string): Promise<void> {
  try {
    await showHUD(message)
  } catch {
    /* HUD 不可用时静默，不影响主流程 */
  }
}

async function toastFailure(title: string, message: string): Promise<void> {
  try {
    await showToast({ style: Toast.Style.Failure, title, message })
  } catch {
    await hud(`${title} ${message}`.trim())
  }
}

/** 把失败结果翻译成一句可直接给用户看的文案（含权限提示） */
function failureText(result: { error?: string; permission?: boolean; stage?: string }): string {
  const raw = String(result.error ?? '')
  if (raw === NO_IMAGE_DATA) return t('errNoImage')
  const reason = raw === CLIPBOARD_UNAVAILABLE ? t('errClipboardBusy') : result.permission ? t('errPermission') : raw || t('errUnknown')
  switch (result.stage) {
    case 'pin':
      return t('errPin', { reason })
    case 'clipboard-read':
      return t('errClipboard', { reason })
    case 'clipboard-copy':
      return t('errCopyFailed', { reason })
    case 'ocr':
      return t('errOcr', { reason })
    case 'close':
      return t('errClose', { reason })
    default:
      return t('errCapture', { reason })
  }
}

/** 钉到屏幕的统一提示 */
async function hudPinned(result: { width?: number; height?: number }): Promise<void> {
  await hud(result.width && result.height ? t('hudPinned', { w: result.width, h: result.height }) : t('hudPinnedShort'))
}

/* -------------------------------------------------------------------------- */
/* 命令实现（no-view 模式直接执行，不弹窗口；失败必须 throw 交给宿主统一提示）      */
/* -------------------------------------------------------------------------- */

/** 截图并贴图 */
export async function shotPinCommand(): Promise<CaptureOutcome> {
  const result = await captureAndPin(env)
  switch (result.status) {
    case 'pinned':
      await hudPinned(result)
      break
    case 'ocr':
      await hud(result.empty ? t('hudOcrEmpty') : t('hudOcrCopied'))
      break
    case 'saved':
      await hud(t('hudSaved', { path: result.path }))
      break
    case 'error':
      throw new Error(failureText(result))
    default:
      break
  }
  return result
}

/** 截图（复制 / 保存），不贴图 */
export async function shotCopyCommand(): Promise<CaptureOutcome> {
  const result = await captureCopy(env)
  switch (result.status) {
    case 'pinned':
      await hud(t('hudPinnedShort'))
      break
    case 'ocr':
      await hud(result.empty ? t('hudOcrEmpty') : t('hudOcrCopied'))
      break
    case 'saved':
      await hud(t('hudSaved', { path: result.path }))
      break
    case 'saved-only': {
      // 文件已落盘但写剪贴板失败：不能提示「已复制」，也不能在启动条/搜索框报绿色成功；
      // 直接抛错交给宿主统一失败态呈现，避免全局热键下 HUD 与 toast 弹两次。
      const reason = result.reason === CLIPBOARD_UNAVAILABLE ? t('errClipboardBusy') : result.reason
      throw new Error(t('hudSavedNoCopy', { path: result.path, reason }))
    }
      break
    case 'copied':
      await hud(t('hudCopied'))
      break
    case 'error':
      throw new Error(failureText(result))
    default:
      break
  }
  return result
}

/** 把剪贴板图片贴到屏幕 */
export async function pinClipboardCommand(): Promise<CaptureOutcome> {
  const result = await pinClipboardImage(env)
  if (result.status === 'pinned') {
    await hudPinned(result)
  } else if (result.status === 'empty') {
    await hud(t('hudClipboardEmpty'))
  } else if (result.status === 'error') {
    throw new Error(failureText(result))
  }
  return result
}

/** 关闭屏幕上所有贴图 */
export async function closePinsCommand(): Promise<CaptureOutcome> {
  const result = await closeAllPins(env)
  if (result.status === 'closed') {
    await hud(result.count > 0 ? t('hudClosed', { count: result.count }) : t('hudNoPins'))
  } else if (result.status === 'error') {
    throw new Error(failureText(result))
  }
  return result
}

/* -------------------------------------------------------------------------- */
/* 面板（view 模式）                                                           */
/* -------------------------------------------------------------------------- */

interface PanelEntryDef {
  id: string
  titleKey: 'itemShotCopyTitle' | 'itemShotPinTitle' | 'itemPinClipboardTitle' | 'itemClosePinsTitle'
  subtitleKey: 'itemShotCopySubtitle' | 'itemShotPinSubtitle' | 'itemPinClipboardSubtitle' | 'itemClosePinsSubtitle'
  actionKey: 'actionShotCopy' | 'actionShotPin' | 'actionPinClipboard' | 'actionClosePins'
  icon: Icon
  actionIcon: Icon
  /** 供面板搜索框匹配的补充关键词（中英文都放） */
  keywords: string[]
  run: () => Promise<CaptureOutcome>
}

const PANEL_ENTRIES: PanelEntryDef[] = [
  {
    id: 'shot-copy',
    titleKey: 'itemShotCopyTitle',
    subtitleKey: 'itemShotCopySubtitle',
    actionKey: 'actionShotCopy',
    icon: Icon.Image,
    actionIcon: Icon.Clipboard,
    keywords: ['截图', '捕捉', '复制', '保存', 'capture', 'screenshot', 'copy', 'save'],
    run: shotCopyCommand
  },
  {
    id: 'shot-pin',
    titleKey: 'itemShotPinTitle',
    subtitleKey: 'itemShotPinSubtitle',
    actionKey: 'actionShotPin',
    icon: Icon.Camera,
    actionIcon: Icon.Pin,
    keywords: ['截图', '贴图', '钉住', 'capture', 'pin', 'snipaste'],
    run: shotPinCommand
  },
  {
    id: 'pin-clipboard',
    titleKey: 'itemPinClipboardTitle',
    subtitleKey: 'itemPinClipboardSubtitle',
    actionKey: 'actionPinClipboard',
    icon: Icon.Clipboard,
    actionIcon: Icon.Pin,
    keywords: ['剪贴板', '贴图', 'clipboard', 'paste', 'pin'],
    run: pinClipboardCommand
  },
  {
    id: 'close-pins',
    titleKey: 'itemClosePinsTitle',
    subtitleKey: 'itemClosePinsSubtitle',
    actionKey: 'actionClosePins',
    icon: Icon.XMarkCircle,
    actionIcon: Icon.XMarkCircle,
    keywords: ['关闭', '清除', '全部', 'close', 'clear', 'all'],
    run: closePinsCommand
  }
]

function matchesQuery(entry: PanelEntryDef, needle: string): boolean {
  if (!needle) return true
  const haystack = [t(entry.titleKey), t(entry.subtitleKey), ...entry.keywords].map((text) => text.toLowerCase())
  return haystack.some((text) => text.includes(needle))
}

function makeActionItem(entry: PanelEntryDef, run: (fn: () => Promise<CaptureOutcome>) => void): ReturnType<typeof List.Item> {
  const title = t(entry.titleKey)
  return List.Item({
    id: entry.id,
    title,
    subtitle: t(entry.subtitleKey),
    icon: entry.icon,
    keywords: entry.keywords,
    actions: ActionPanel({
      title,
      children: [
        Action({
          title: t(entry.actionKey),
          icon: entry.actionIcon,
          onAction: () => run(entry.run)
        })
      ]
    })
  })
}

export function PinShotPanel(): ReturnType<typeof List> {
  useLocale()
  const [busy, setBusy] = useState<boolean>(false)
  const [searchText, setSearchText] = useState<string>('')

  const run = (fn: () => Promise<CaptureOutcome>): void => {
    if (busy) return
    setBusy(true)
    Promise.resolve()
      .then(fn)
      .catch(async (err: unknown) => {
        await toastFailure(t('panelTitle'), err instanceof Error ? err.message : String(err))
      })
      .finally(() => setBusy(false))
  }

  // 声明式 List 不会自动按搜索框过滤，这里自己做匹配，并给出空视图
  const needle = searchText.trim().toLowerCase()
  const visible = PANEL_ENTRIES.filter((entry) => matchesQuery(entry, needle))
  const items = visible.map((entry) => makeActionItem(entry, run))

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    searchText,
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: busy,
    children: items.length
      ? items
      : List.EmptyView({ title: t('emptyNoMatch'), description: t('emptyNoMatchDesc'), icon: Icon.MagnifyingGlass })
  })
}

/** 宿主按 features[].code 调用对应命令 */
export const commands = {
  'shot-pin': shotPinCommand,
  'shot-copy': shotCopyCommand,
  'pin-clipboard': pinClipboardCommand,
  'close-pins': closePinsCommand,
  'open-panel': PinShotPanel
}

export default PinShotPanel
