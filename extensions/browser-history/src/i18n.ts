import { createTranslator } from '@ztools/declarative-ui'

const MESSAGES = {
  'zh-CN': {
    navTitle: '浏览器历史记录',
    consentNavTitle: '隐私告知与只读访问说明',
    consentMarkdown:
      '# 本地浏览器历史记录只读访问告知\n\n' +
      '使用本插件前，请确认您了解以下隐私与安全边界：\n\n' +
      '- **读取范围**：仅在您主动打开或搜索时，只读查询本机已安装浏览器（Chrome、Edge、Brave、Arc、Firefox、macOS Safari）的历史访问记录数据库。\n' +
      '- **数据安全**：查询过程仅复制只读临时副本并立即销毁，**不会修改**任何浏览器数据文件。\n' +
      '- **本地运行**：全部检索与筛选均在本地完成，**不会上传**您的浏览历史至任何远程服务器。\n' +
      '- **随时撤销**：您可随时在动作面板中撤销本地同意状态。',
    consentAccept: '我已知晓并开启只读检索',
    consentMetaScopeLabel: '读取方式',
    consentMetaScopeValue: '仅本机只读临时副本',
    consentMetaUploadLabel: '数据上传',
    consentMetaUploadValue: '不上传、不持久化同步',
    consentMetaBrowsersLabel: '支持浏览器',
    consentMetaBrowsersValue: 'Chrome / Edge / Brave / Arc / Firefox / Safari',
    revokeConsent: '撤销隐私授权提示',
    consentRevokedToast: '已重置隐私告知状态',
    searchPlaceholder: '搜索标题、网址或输入 domain:example.com 限定域名…',
    browserFilterTooltip: '按浏览器筛选',
    allBrowsers: '全部浏览器',
    timeRangeLabel: '时间范围',
    range24h: '24 小时',
    range7d: '7 天',
    range30d: '30 天',
    rangeAll: '全部',
    refreshAction: '刷新',
    detailsAction: '告警详情',
    detailsNavTitle: '浏览器历史读取告警详情',
    summaryLoading: '正在只读检索本机浏览器历史…',
    summaryFailed: '读取失败',
    summaryPartial: '部分来源受限 · ',
    summaryResult: '{prefix}共 {total} 条匹配，显示 {visible} 条',
    openInBrowser: '打开网页',
    copyUrlWithCredentials: '复制链接（含登录凭据，禁止直接打开）',
    copyUrl: '复制链接',
    copyMarkdownLink: '复制 Markdown 链接',
    copyTitle: '复制标题',
    copySafariGuide: '复制 Safari 完全磁盘访问指引',
    safariGuideText:
      '打开“系统设置 > 隐私与安全性 > 完全磁盘访问权限”，为 ZTools 开启权限后重启 ZTools 再刷新历史记录。',
    safariWarningPrefix: 'Safari 权限提示：',
    visitCountSuffix: '次访问',
    timeUnknown: '时间未知',
    emptyLoadingTitle: '正在检索历史记录…',
    emptyFailedTitle: '无法读取浏览器历史记录',
    emptySafariTitle: 'Safari 历史记录需要“完全磁盘访问权限”',
    emptySafariSubtitle: '请在系统设置中为 ZTools 开启完全磁盘访问权限后重新打开客户端并刷新',
    emptyNoMatchTitle: '没有匹配的历史记录',
    emptyNoMatchSubtitle: '尝试更换关键词、放宽时间范围或切换为全部浏览器',
    emptyNoDataTitle: '未发现可读的浏览器历史记录',
    emptyNoDataSubtitle: '仅展示本机已安装浏览器中的 HTTP / HTTPS 网页访问记录',
    readFailedTitle: '历史记录读取失败',
    readFailedFallback: '读取本机浏览器历史记录失败',
    upgradeClientRequired: '当前客户端版本暂不支持浏览器历史记录接口，请升级 ZTools 客户端后重试',
    invalidHostResult: '客户端返回的历史记录数据格式无效',
    unsafeUrlBlocked: '已拦截非 HTTP/HTTPS 协议或非法链接',
    copiedTitle: '已复制到剪贴板'
  },
  'en-US': {
    navTitle: 'Browser History',
    consentNavTitle: 'Privacy Notice & Read-Only Access',
    consentMarkdown:
      '# Local Browser History Read-Only Notice\n\n' +
      'Before using this extension, please review the privacy and security boundaries:\n\n' +
      '- **Scope**: Reads browsing history databases only when you open or search locally installed browsers (Chrome, Edge, Brave, Arc, Firefox, and Safari on macOS).\n' +
      '- **Read-Only Isolation**: Queries run against temporary read-only snapshots that are removed immediately; browser files are **never modified**.\n' +
      '- **Local Only**: All searching and filtering run locally on your device; **nothing is uploaded**.\n' +
      '- **Revocable**: You can reset this notice at any time from the action panel.',
    consentAccept: 'Acknowledge & Enable Read-Only Search',
    consentMetaScopeLabel: 'Access Mode',
    consentMetaScopeValue: 'Local read-only temporary snapshot',
    consentMetaUploadLabel: 'Cloud Upload',
    consentMetaUploadValue: 'None (100% local)',
    consentMetaBrowsersLabel: 'Supported Browsers',
    consentMetaBrowsersValue: 'Chrome / Edge / Brave / Arc / Firefox / Safari',
    revokeConsent: 'Reset Privacy Notice',
    consentRevokedToast: 'Privacy notice has been reset',
    searchPlaceholder: 'Search title, URL, or use domain:example.com…',
    browserFilterTooltip: 'Filter by browser',
    allBrowsers: 'All Browsers',
    timeRangeLabel: 'Time Range',
    range24h: '24h',
    range7d: '7d',
    range30d: '30d',
    rangeAll: 'All',
    refreshAction: 'Refresh',
    detailsAction: 'Warnings',
    detailsNavTitle: 'History Read Warnings',
    summaryLoading: 'Querying local browser history…',
    summaryFailed: 'Query failed',
    summaryPartial: 'Some sources restricted · ',
    summaryResult: '{prefix}{total} matched, showing {visible}',
    openInBrowser: 'Open in Browser',
    copyUrlWithCredentials: 'Copy URL (contains credentials, cannot open directly)',
    copyUrl: 'Copy URL',
    copyMarkdownLink: 'Copy Markdown Link',
    copyTitle: 'Copy Title',
    copySafariGuide: 'Copy Safari Full Disk Access Guide',
    safariGuideText:
      'Open System Settings > Privacy & Security > Full Disk Access, enable ZTools, reopen ZTools, and refresh.',
    safariWarningPrefix: 'Safari Permission: ',
    visitCountSuffix: 'visits',
    timeUnknown: 'Unknown time',
    emptyLoadingTitle: 'Searching browser history…',
    emptyFailedTitle: 'Failed to Read Browser History',
    emptySafariTitle: 'Safari History Requires Full Disk Access',
    emptySafariSubtitle: 'Grant Full Disk Access to ZTools in System Settings, reopen ZTools, and refresh',
    emptyNoMatchTitle: 'No Matching History Entries',
    emptyNoMatchSubtitle: 'Try another keyword, widen the time range, or switch to All Browsers',
    emptyNoDataTitle: 'No Readable Browser History Found',
    emptyNoDataSubtitle: 'Only displays local HTTP / HTTPS history entries from detected browsers',
    readFailedTitle: 'History Query Failed',
    readFailedFallback: 'Failed to read local browser history',
    upgradeClientRequired: 'Your ZTools client does not support browser history queries yet. Please update ZTools.',
    invalidHostResult: 'Invalid browser history payload returned by host',
    unsafeUrlBlocked: 'Blocked non-HTTP/HTTPS or invalid URL',
    copiedTitle: 'Copied to Clipboard'
  }
} as const

export const DEFAULT_MESSAGES = MESSAGES['zh-CN']
export const t = createTranslator(MESSAGES, { defaultLocale: 'en-US' })
