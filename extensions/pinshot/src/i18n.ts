/**
 * 贴图截图 · 双语词典
 *
 * 用 SDK 的 createTranslator：宿主切语言时自动跟随，
 * 未翻译的键逐级回退（当前语言 → en-US → 默认语言 → 键名）。
 */
import { createTranslator } from '@ztools/declarative-ui'

export const MESSAGES = {
  'zh-CN': {
    panelTitle: '贴图截图',
    searchPlaceholder: '搜索操作…',
    itemShotPinTitle: '截图并贴图',
    itemShotPinSubtitle: '框选后双击选区即贴到屏幕（回车或点「完成」也行），位置与选区一致',
    itemShotCopyTitle: '截图（复制 / 保存）',
    itemShotCopySubtitle: '框选后复制到剪贴板，同时存一份到 ZTools 截图目录，不贴图',
    itemPinClipboardTitle: '剪贴板图片贴到屏幕',
    itemPinClipboardSubtitle: '把刚复制的图片直接钉在屏幕上',
    itemClosePinsTitle: '关闭所有贴图',
    itemClosePinsSubtitle: '一次性清掉屏幕上所有贴图窗口',
    actionShotPin: '开始截图并贴图',
    actionShotCopy: '开始截图',
    actionPinClipboard: '贴到屏幕',
    actionClosePins: '全部关闭',
    panelActionsTitle: '贴图截图',
    hudPinned: '已贴到屏幕 {w}×{h}',
    hudPinnedShort: '已贴到屏幕',
    hudCopied: '已复制到剪贴板',
    hudSaved: '已保存到 {path}',
    hudClosed: '已关闭 {count} 张贴图',
    hudNoPins: '屏幕上没有贴图',
    hudClipboardEmpty: '剪贴板里没有图片',
    hudOcrCopied: '已识别文字并复制到剪贴板',
    hudOcrEmpty: '没有识别到文字',
    errPermission: '缺少屏幕权限：请在 ZTools 的插件设置里允许「屏幕」权限后重试',
    errNoImage: '没有拿到截图数据，请重试',
    errCapture: '截图失败：{reason}',
    errPin: '贴图失败：{reason}',
    errClipboard: '读取剪贴板图片失败：{reason}',
    errClose: '关闭贴图失败：{reason}',
    errUnknown: '未知错误'
  },
  'en-US': {
    panelTitle: 'PinShot',
    searchPlaceholder: 'Search actions…',
    itemShotPinTitle: 'Capture & pin',
    itemShotPinSubtitle: 'Double-click inside the selection to pin it (Enter or "Done" works too), pinned at the same position',
    itemShotCopyTitle: 'Capture (copy / save)',
    itemShotCopySubtitle: 'Select a region, copy it to the clipboard and save it to the ZTools screenshots folder',
    itemPinClipboardTitle: 'Pin clipboard image',
    itemPinClipboardSubtitle: 'Pin the image currently in your clipboard on top of the screen',
    itemClosePinsTitle: 'Close all pinned images',
    itemClosePinsSubtitle: 'Remove every pinned image from the screen',
    actionShotPin: 'Capture & pin',
    actionShotCopy: 'Capture',
    actionPinClipboard: 'Pin to screen',
    actionClosePins: 'Close all',
    panelActionsTitle: 'PinShot',
    hudPinned: 'Pinned {w}×{h}',
    hudPinnedShort: 'Pinned to screen',
    hudCopied: 'Copied to clipboard',
    hudSaved: 'Saved to {path}',
    hudClosed: 'Closed {count} pinned image(s)',
    hudNoPins: 'No pinned images on screen',
    hudClipboardEmpty: 'No image in the clipboard',
    hudOcrCopied: 'Text recognized and copied',
    hudOcrEmpty: 'No text recognized',
    errPermission: 'Screen permission is missing. Allow "screen" for this plugin in ZTools and retry.',
    errNoImage: 'No screenshot data returned, please retry',
    errCapture: 'Capture failed: {reason}',
    errPin: 'Pinning failed: {reason}',
    errClipboard: 'Reading clipboard image failed: {reason}',
    errClose: 'Closing pinned images failed: {reason}',
    errUnknown: 'Unknown error'
  }
}

export const t = createTranslator(MESSAGES, { defaultLocale: 'zh-CN' })
