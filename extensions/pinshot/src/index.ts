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
  useLocale,
  getDeclarativeBridge
} from '@ztools/declarative-ui'
import type { CaptureRegionOptions, CaptureRegionResult, PinImageOptions } from '@ztools/declarative-ui'
import { captureAndPin, captureCopy, pinClipboardImage, closeAllPins } from './pinshot.js'
import type { CaptureOutcome, ClipboardImagePayload, PinshotEnv } from './pinshot.js'
import { t } from './i18n.js'

let messageSeq = 0

/* -------------------------------------------------------------------------- */
/* 宿主能力适配层：优先用官方 Screen / Clipboard API，缺失时退回原始 IPC          */
/* -------------------------------------------------------------------------- */

type TransportMethod = (request: { messageId: string; params: Record<string, unknown> }) => Promise<unknown>
type TransportMethods = Record<string, TransportMethod | undefined>

function getTransportMethods(): TransportMethods | null {
  const root = globalThis as unknown as {
    __ztoolsElectron?: { transport?: { methods?: TransportMethods } }
    window?: { __ztoolsElectron?: { transport?: { methods?: TransportMethods } }; ztools?: { transport?: { methods?: TransportMethods } } }
    ztools?: { transport?: { methods?: TransportMethods } }
  }
  return (
    root?.window?.__ztoolsElectron?.transport?.methods ??
    root?.__ztoolsElectron?.transport?.methods ??
    root?.window?.ztools?.transport?.methods ??
    root?.ztools?.transport?.methods ??
    null
  )
}

async function callHost(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const methods = getTransportMethods()
  const fn = methods?.[method]
  if (typeof fn !== 'function') throw new Error(`HOST_METHOD_UNAVAILABLE:${method}`)
  messageSeq += 1
  const reply = await fn({ messageId: `pinshot_${Date.now()}_${messageSeq}`, params })
  if (reply && typeof reply === 'object') {
    const record = reply as Record<string, unknown>
    if (record.success === false) {
      throw new Error(typeof record.error === 'string' ? record.error : `HOST_CALL_FAILED:${method}`)
    }
    if ('data' in record && record.data !== undefined) return record.data
  }
  return reply
}

function hasScreenApi(name: string): boolean {
  const screen = Screen as unknown as Record<string, unknown> | undefined
  return Boolean(screen && typeof screen[name] === 'function')
}

async function captureRegion(params: Readonly<CaptureRegionOptions>): Promise<CaptureRegionResult | null> {
  const result = hasScreenApi('captureRegion')
    ? await Screen.captureRegion(params)
    : await callHost('screen_capture_region', { ...params })
  if (!result || typeof result !== 'object') return null
  const record = result as Record<string, unknown>
  if (record.canceled === true || record.cancelled === true) return null
  return record as unknown as CaptureRegionResult
}

async function pinImage(options: PinImageOptions): ReturnType<PinshotEnv['pinImage']> {
  if (hasScreenApi('pinImage')) {
    const pinned = await Screen.pinImage(options)
    return pinned ?? {}
  }
  const data = await callHost('screen_pin_image', { ...options })
  return data && typeof data === 'object' ? (data as { pinId?: string; width?: number; height?: number }) : {}
}

async function readClipboardImage(): Promise<ClipboardImagePayload | null> {
  if (Clipboard && typeof Clipboard.readImage === 'function') {
    const image = await Clipboard.readImage()
    return (image ?? null) as ClipboardImagePayload | null
  }
  const data = await callHost('clipboard_read_image')
  return data && typeof data === 'object' ? (data as ClipboardImagePayload) : null
}

async function closePinnedImages(): Promise<number> {
  if (hasScreenApi('closePinnedImages')) return Screen.closePinnedImages()
  const data = await callHost('screen_close_pinned_images', {})
  const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : null
  return typeof record?.closedCount === 'number' ? record.closedCount : 0
}

const env: PinshotEnv = { captureRegion, pinImage, readClipboardImage, closePinnedImages }

/* -------------------------------------------------------------------------- */
/* 提示                                                                        */
/* -------------------------------------------------------------------------- */

async function hud(message: string): Promise<void> {
  if (typeof showHUD !== 'function') return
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

function permissionHint(error: unknown): boolean {
  return /PERMISSION_DENIED|not authorized|未授权|没有权限|拒绝访问/i.test(String(error ?? ''))
}

async function reportError(prefixKey: 'errCapture' | 'errClipboard' | 'errClose', result: { error?: string }): Promise<void> {
  const reason = String(result?.error ?? '')
  const title = t(prefixKey, { reason: permissionHint(reason) ? t('errPermission') : reason || t('errUnknown') })
  await toastFailure(t('panelTitle'), title)
}

/* -------------------------------------------------------------------------- */
/* 收尾：动作开始前/结束后把插件页拨回搜索主页，下次呼出不再停在插件结果页            */
/* -------------------------------------------------------------------------- */

const LAUNCHER_HASH = '#/list'

function returnToLauncher(): void {
  try {
    getDeclarativeBridge()?.navigation?.pop()
  } catch {
    /* 旧宿主没有导航栈时静默，不影响主流程 */
  }

  /* 宿主是 hash 路由的应用：把 hash 拨回搜索主页（#/list），这样窗口被截图流程隐藏、
     或下次呼出时都不会停在插件结果页。只在插件页上生效，避免干扰用户自己的导航。 */
  try {
    const loc = (globalThis as { location?: { hash?: string } }).location
    if (loc && typeof loc.hash === 'string' && loc.hash.startsWith('#/declarative/')) {
      loc.hash = LAUNCHER_HASH
    }
  } catch {
    /* 沙箱里拿不到 location 时静默 */
  }
}

/* -------------------------------------------------------------------------- */
/* 命令实现（no-view 模式直接执行，不弹窗口）                                     */
/* -------------------------------------------------------------------------- */

export async function shotPinCommand(): Promise<CaptureOutcome> {
  // 截图会把 ZTools 窗口藏起来，先退回搜索主页，回来时就不会停在插件页
  returnToLauncher()
  try {
    const result = await captureAndPin(env)
    switch (result.status) {
      case 'pinned':
        await hud(
          result.width && result.height ? t('hudPinned', { w: result.width, h: result.height }) : t('hudPinnedShort')
        )
        break
      case 'ocr':
        await hud(result.empty ? t('hudOcrEmpty') : t('hudOcrCopied'))
        break
      case 'saved':
        await hud(t('hudSaved', { path: result.path }))
        break
      case 'error':
        await reportError('errCapture', result)
        break
      default:
        break
    }
    return result
  } catch (err) {
    const fallback = { error: err instanceof Error ? err.message : String(err) }
    await reportError('errCapture', fallback)
    return { status: 'error', error: fallback.error, permission: false }
  } finally {
    returnToLauncher()
  }
}

export async function shotCopyCommand(): Promise<CaptureOutcome> {
  // 截图会把 ZTools 窗口藏起来，先退回搜索主页，回来时就不会停在插件页
  returnToLauncher()
  try {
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
      case 'copied':
        await hud(t('hudCopied'))
        break
      case 'error':
        await reportError('errCapture', result)
        break
      default:
        break
    }
    return result
  } catch (err) {
    const fallback = { error: err instanceof Error ? err.message : String(err) }
    await reportError('errCapture', fallback)
    return { status: 'error', error: fallback.error, permission: false }
  } finally {
    returnToLauncher()
  }
}

export async function pinClipboardCommand(): Promise<CaptureOutcome> {
  try {
    const result = await pinClipboardImage(env)
    if (result.status === 'pinned') {
      await hud(
        result.width && result.height ? t('hudPinned', { w: result.width, h: result.height }) : t('hudPinnedShort')
      )
    } else if (result.status === 'empty') {
      await hud(t('hudClipboardEmpty'))
    } else if (result.status === 'error') {
      await reportError('errClipboard', result)
    }
    return result
  } catch (err) {
    const fallback = { error: err instanceof Error ? err.message : String(err) }
    await reportError('errClipboard', fallback)
    return { status: 'error', error: fallback.error, permission: false }
  } finally {
    returnToLauncher()
  }
}

export async function closePinsCommand(): Promise<CaptureOutcome> {
  try {
    const result = await closeAllPins(env)
    if (result.status === 'closed') {
      await hud(result.count > 0 ? t('hudClosed', { count: result.count }) : t('hudNoPins'))
    } else if (result.status === 'error') {
      await reportError('errClose', result)
    }
    return result
  } catch (err) {
    const fallback = { error: err instanceof Error ? err.message : String(err) }
    await reportError('errClose', fallback)
    return { status: 'error', error: fallback.error, permission: false }
  } finally {
    returnToLauncher()
  }
}

/* -------------------------------------------------------------------------- */
/* 面板（view 模式）                                                           */
/* -------------------------------------------------------------------------- */

interface ActionItemOptions {
  id: string
  title: string
  subtitle: string
  icon: string
  actionTitle: string
  actionIcon: string
  onAction: () => void
}

function makeActionItem(options: ActionItemOptions): ReturnType<typeof List.Item> {
  const { id, title, subtitle, icon, actionTitle, actionIcon, onAction } = options
  return List.Item({
    id,
    title,
    subtitle,
    icon,
    actions: ActionPanel({
      title,
      children: [
        Action({
          title: actionTitle,
          icon: actionIcon,
          onAction
        })
      ]
    })
  })
}

export function PinShotPanel(): ReturnType<typeof List> {
  useLocale()
  const [busy, setBusy] = useState<boolean>(false)

  // 动作结束后从面板退回，下次呼出就是搜索主页，不会停在插件结果页
  const run = (fn: () => Promise<unknown>): void => {
    if (busy) return
    setBusy(true)
    Promise.resolve()
      .then(fn)
      .catch(async (err: unknown) => {
        await reportError('errCapture', { error: err instanceof Error ? err.message : String(err) })
      })
      .finally(() => {
        setBusy(false)
        returnToLauncher()
      })
  }

  const items = [
    makeActionItem({
      id: 'shot-copy',
      title: t('itemShotCopyTitle'),
      subtitle: t('itemShotCopySubtitle'),
      icon: Icon.Image,
      actionTitle: t('actionShotCopy'),
      actionIcon: Icon.Clipboard,
      onAction: () => run(shotCopyCommand)
    }),
    makeActionItem({
      id: 'shot-pin',
      title: t('itemShotPinTitle'),
      subtitle: t('itemShotPinSubtitle'),
      icon: Icon.Camera,
      actionTitle: t('actionShotPin'),
      actionIcon: Icon.Pin,
      onAction: () => run(shotPinCommand)
    }),
    makeActionItem({
      id: 'pin-clipboard',
      title: t('itemPinClipboardTitle'),
      subtitle: t('itemPinClipboardSubtitle'),
      icon: Icon.Clipboard,
      actionTitle: t('actionPinClipboard'),
      actionIcon: Icon.Pin,
      onAction: () => run(pinClipboardCommand)
    }),
    makeActionItem({
      id: 'close-pins',
      title: t('itemClosePinsTitle'),
      subtitle: t('itemClosePinsSubtitle'),
      icon: Icon.XMarkCircle,
      actionTitle: t('actionClosePins'),
      actionIcon: Icon.XMarkCircle,
      onAction: () => run(closePinsCommand)
    })
  ]

  return List({
    searchBarPlaceholder: t('searchPlaceholder'),
    isShowingDetail: false,
    isLoading: busy,
    actions: ActionPanel({
      title: t('panelActionsTitle'),
      children: [
        Action({ title: t('actionShotCopy'), icon: Icon.Image, onAction: () => run(shotCopyCommand) }),
        Action({ title: t('actionShotPin'), icon: Icon.Camera, onAction: () => run(shotPinCommand) }),
        Action({ title: t('actionPinClipboard'), icon: Icon.Clipboard, onAction: () => run(pinClipboardCommand) }),
        Action({ title: t('actionClosePins'), icon: Icon.XMarkCircle, onAction: () => run(closePinsCommand) })
      ]
    }),
    children: items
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
