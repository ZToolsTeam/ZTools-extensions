import { getLocale } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import type { Quicklink, QuicklinkCategory, QuicklinkItem, QuicklinkResolved } from './types'
import { resolveErrorMessage } from './error-i18n.js'

/** 根据当前运行时语言动态生成首次初始化默认预置书签，避免在模块顶层静态冻结 */
export function getDefaultQuicklinks(): Quicklink[] {
  const mdnUrl = getLocale().startsWith('en')
    ? 'https://developer.mozilla.org/en-US/'
    : 'https://developer.mozilla.org/zh-CN/'
  return [
    {
      id: 'ql-1',
      title: t('defQl1Title'),
      link: 'https://github.com/search?q={query}',
      urlPattern: 'https://github.com/search?q={query}',
      keyword: 'gh',
      alias: 'gh',
      category: 'search',
      isGroup: false,
      description: t('defQl1Desc'),
      icon: 'code',
      defaultArgument: 'ztools',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-2',
      title: t('defQl2Title'),
      link: 'https://www.zhihu.com/search?type=content&q={query}',
      urlPattern: 'https://www.zhihu.com/search?type=content&q={query}',
      keyword: 'zh',
      alias: 'zh',
      category: 'search',
      isGroup: false,
      description: t('defQl2Desc'),
      icon: 'globe',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-3',
      title: t('defQl3Title'),
      link: 'https://search.bilibili.com/all?keyword={query}',
      urlPattern: 'https://search.bilibili.com/all?keyword={query}',
      keyword: 'bili',
      alias: 'bili',
      category: 'search',
      isGroup: false,
      description: t('defQl3Desc'),
      icon: 'play',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-6',
      title: t('defQl6Title'),
      link: 'https://www.google.com/search?q={query}',
      urlPattern: 'https://www.google.com/search?q={query}',
      keyword: 'gg',
      alias: 'gg',
      category: 'search',
      isGroup: false,
      description: t('defQl6Desc'),
      icon: 'globe',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-7',
      title: t('defQl7Title'),
      link: 'https://www.xiaohongshu.com/search_result?keyword={query}',
      urlPattern: 'https://www.xiaohongshu.com/search_result?keyword={query}',
      keyword: 'xhs',
      alias: 'xhs',
      category: 'search',
      isGroup: false,
      description: t('defQl7Desc'),
      icon: 'globe',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-4',
      title: t('defQl4Title'),
      link: 'https://chat.deepseek.com',
      urlPattern: 'https://chat.deepseek.com',
      keyword: 'ds',
      alias: 'ds',
      category: 'direct',
      isGroup: false,
      description: t('defQl4Desc'),
      icon: 'globe',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    },
    {
      id: 'ql-5',
      title: t('defQl5Title'),
      link: mdnUrl,
      urlPattern: mdnUrl,
      keyword: 'docs',
      alias: 'docs',
      category: 'group',
      isGroup: true,
      urls: [
        mdnUrl,
        'https://stackoverflow.com/',
        'https://github.com/trending'
      ],
      description: t('defQl5Desc'),
      icon: 'window',
      openCount: 0,
      createdAt: 1700000000000,
      updatedAt: 1700000000000
    }
  ]
}

const STORAGE_KEY = 'ztools:quicklinks:data'

/** {query} / {argument} / {arg}，可带 name="…" default="…" 等属性 */
const PLACEHOLDER_SOURCE = String.raw`\{(query|argument|arg)(?:\s+[^}]*)?\}`
/** {clipboard} 占位符 */
const CLIPBOARD_PLACEHOLDER_SOURCE = String.raw`\{clipboard\}`
const ANY_PLACEHOLDER_SOURCE = String.raw`\{(?:query|argument|arg|clipboard)(?:\s+[^}]*)?\}`

export function hasQueryPlaceholder(url: string): boolean {
  return new RegExp(PLACEHOLDER_SOURCE, 'i').test(String(url ?? ''))
}

export function hasClipboardPlaceholder(url: string): boolean {
  return new RegExp(CLIPBOARD_PLACEHOLDER_SOURCE, 'i').test(String(url ?? ''))
}

/** 按网址重新推断类型：网址组为 group，带占位符为 search，否则 direct */
export function inferQuicklinkCategory(item: Pick<Quicklink, 'isGroup' | 'link' | 'urlPattern'>): QuicklinkCategory {
  if (item.isGroup) return 'group'
  const target = item.urlPattern || item.link
  return hasQueryPlaceholder(target) || hasClipboardPlaceholder(target) ? 'search' : 'direct'
}

export function validateQuicklinkUrlPattern(rawUrl: string): {
  valid: boolean
  normalizedUrl: string
  error?: string
} {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return { valid: false, normalizedUrl: '', error: t('errEmptyUrl') }
  }
  const lower = trimmed.toLowerCase()
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/html')
  ) {
    return {
      valid: false,
      normalizedUrl: '',
      error: t('errDangerousProto')
    }
  }
  let normalizedUrl = ''
  if (/^https?:\/\//i.test(trimmed)) {
    normalizedUrl = trimmed
  } else if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    normalizedUrl = `https://${trimmed}`
  } else {
    return {
      valid: false,
      normalizedUrl: '',
      error: t('errInvalidUrlOrDomain')
    }
  }
  // 与客户端打开网址的校验一致：必须能解析出主机名，且不能带账号密码，否则保存后也打不开
  let parsed: URL
  try {
    parsed = new URL(normalizedUrl.replace(new RegExp(ANY_PLACEHOLDER_SOURCE, 'gi'), 'q'))
  } catch {
    return { valid: false, normalizedUrl: '', error: t('errMalformedUrl') }
  }
  if (!parsed.hostname) {
    return { valid: false, normalizedUrl: '', error: t('errMissingHostname') }
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalizedUrl: '', error: t('errUrlCredentials') }
  }
  return { valid: true, normalizedUrl }
}

/** 别名用于"别名 + 空格 + 关键词"匹配：不能含空格，也不能与其他条目重复（否则后一个永远匹配不到） */
export function validateQuicklinkAlias(
  rawAlias: string,
  links: Quicklink[],
  selfId?: string
): { valid: boolean; alias?: string; error?: string } {
  const alias = String(rawAlias ?? '').trim()
  if (!alias) return { valid: true }
  if (/\s/.test(alias)) return { valid: false, error: t('errAliasWhitespace') }
  const lower = alias.toLowerCase()
  const clash = links.find((item) => item.id !== selfId && (item.alias || item.keyword || '').toLowerCase() === lower)
  if (clash) return { valid: false, error: t('errAliasConflict', { alias, title: clash.title }) }
  return { valid: true, alias }
}

/** 网址组：每行一个网址，全部合法才通过 */
export function parseGroupUrls(text: string): { valid: boolean; urls: string[]; error?: string } {
  const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  if (lines.length === 0) return { valid: false, urls: [], error: t('errGroupEmpty') }
  const urls: string[] = []
  for (const [index, line] of lines.entries()) {
    const check = validateQuicklinkUrlPattern(line)
    if (!check.valid) return { valid: false, urls: [], error: t('errGroupLine', { line: index + 1, error: check.error || '' }) }
    urls.push(check.normalizedUrl)
  }
  return { valid: true, urls }
}

/**
 * 构建目标访问 URL：
 * - 若模板含 {clipboard}，用 clipboardText 进行严格的 encodeURIComponent 替换；
 * - 若传入 queryText，进行严格的 encodeURIComponent 替换；
 * - 若未传入对应内容且模板带占位符，智能降级返回站点首页 origin
 */
export function buildTargetUrl(pattern: string, queryText?: string, clipboardText?: string): string {
  const check = validateQuicklinkUrlPattern(pattern)
  if (!check.valid) {
    throw new Error(check.error)
  }
  const normalized = check.normalizedUrl
  const hasQuery = hasQueryPlaceholder(normalized)
  const hasClipboard = hasClipboardPlaceholder(normalized)
  const cleanQuery = String(queryText ?? '').trim()
  const cleanClipboard = String(clipboardText ?? '').trim()

  if (!hasQuery && !hasClipboard) {
    return normalized
  }

  let current = normalized
  if (hasClipboard) {
    if (!cleanClipboard && !hasQuery) {
      try {
        const parsed = new URL(current.replace(new RegExp(ANY_PLACEHOLDER_SOURCE, 'gi'), ''))
        return parsed.origin
      } catch {
        return current.split('?')[0] || current
      }
    }
    current = current.replace(
      new RegExp(CLIPBOARD_PLACEHOLDER_SOURCE, 'gi'),
      encodeURIComponent(cleanClipboard)
    )
  }

  if (!hasQuery) {
    return current
  }

  if (cleanQuery) {
    return current.replace(
      /\{(query|argument|arg)(?:\s+[^}]*)?\}/gi,
      encodeURIComponent(cleanQuery)
    )
  }

  // 智能降级至站点主页
  try {
    const parsed = new URL(current.replace(/\{(query|argument|arg)(?:\s+[^}]*)?\}/gi, ''))
    return parsed.origin
  } catch {
    return current.split('?')[0] || current
  }
}

/** 通过宿主打开网址；宿主拒绝或不支持时抛错，不能当作已打开 */
async function openExternalUrl(targetUrl: string): Promise<void> {
  const g = globalThis as Record<string, unknown>
  const win = (typeof window !== 'undefined' ? window : g) as Record<string, unknown>
  const ztools = (win.ztools || g.ztools) as { shell?: { openExternal?: (u: string) => Promise<boolean | void> } } | undefined
  const electron = win.__ztoolsElectron as
    | { transport?: { methods?: Record<string, (request: Record<string, unknown>) => Promise<{ success?: boolean; error?: { message?: string } } | undefined>> } }
    | undefined
  if (typeof ztools?.shell?.openExternal === 'function') {
    if ((await ztools.shell.openExternal(targetUrl)) === false) throw new Error(t('errSystemOpenFailed', { url: targetUrl }))
    return
  }
  const method = electron?.transport?.methods?.shell_open_external
  if (typeof method === 'function') {
    const reply = await method({ params: { url: targetUrl } })
    if (reply?.success !== true) throw new Error(resolveErrorMessage(reply?.error, t('errSystemOpenFailed', { url: targetUrl })))
    return
  }
  throw new Error(t('errClientNoOpenExternal'))
}

export async function launchQuicklink(
  item: QuicklinkItem | Quicklink,
  queryText?: string,
  opener?: (url: string) => Promise<void> | void,
  clipboardText?: string
): Promise<string[]> {
  const openFn = opener ?? openExternalUrl

  if (item.isGroup && Array.isArray(item.urls) && item.urls.length > 0) {
    const launched: string[] = []
    for (const rawUrl of item.urls) {
      const target = buildTargetUrl(rawUrl, queryText, clipboardText)
      try {
        await openFn(target)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(launched.length ? t('errGroupPartialOpen', { opened: launched.length, next: launched.length + 1, reason }) : reason)
      }
      launched.push(target)
    }
    return launched
  }

  const pattern = item.urlPattern || ('link' in item ? item.link : '')
  const target = buildTargetUrl(pattern, queryText, clipboardText)
  await openFn(target)
  return [target]
}

function getStorage(): Storage {
  if (typeof localStorage === 'undefined') throw new Error(t('errNoStorage'))
  return localStorage
}

export async function getQuicklinks(): Promise<Quicklink[]> {
  const data = getStorage().getItem(STORAGE_KEY)
  if (data === null) return getDefaultQuicklinks()
  const parsed = JSON.parse(data) as Quicklink[]
  if (!Array.isArray(parsed) || parsed.some((item) => !item || typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.link !== 'string')) {
    throw new Error(t('errCorruptStorage'))
  }
  return parsed
}

export async function saveQuicklinks(quicklinks: Quicklink[]): Promise<void> {
  getStorage().setItem(STORAGE_KEY, JSON.stringify(quicklinks))
}

/** 按使用频次降序排序（频次相同按最近打开时间降序，均未使用保持原顺序） */
export function sortQuicklinksByUsage(quicklinks: Quicklink[]): Quicklink[] {
  return [...quicklinks].sort((a, b) => {
    const countDiff = (b.openCount || 0) - (a.openCount || 0)
    if (countDiff !== 0) return countDiff
    return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0)
  })
}

/** 记录一次真实打开并持久化递增 openCount 与 lastOpenedAt */
export async function recordQuicklinkOpen(id: string, nowMs = Date.now()): Promise<Quicklink[]> {
  const current = await getQuicklinks()
  const next = current.map((item) =>
    item.id === id
      ? {
          ...item,
          openCount: (item.openCount || 0) + 1,
          lastOpenedAt: nowMs
        }
      : item
  )
  await saveQuicklinks(next)
  return next
}

export function resolveQuicklinkUrl(
  linkTemplate: string,
  queryParam?: string,
  defaultParam?: string
): QuicklinkResolved {
  if (!linkTemplate || typeof linkTemplate !== 'string') {
    return { url: '', hasQuery: false, needsArgument: false }
  }
  const placeholderRegex =
    /\{(query|argument|arg)(?:\s+name="([^"]*)")?(?:\s+default="([^"]*)")?\}/gi
  const hasQuery = placeholderRegex.test(linkTemplate)
  if (!hasQuery) {
    return { url: linkTemplate.trim(), hasQuery: false, needsArgument: false }
  }
  placeholderRegex.lastIndex = 0
  const rawArg = queryParam !== undefined && queryParam !== null ? String(queryParam).trim() : ''
  let missingArgument = false
  const resolved = linkTemplate.replace(placeholderRegex, (_m, _t, _n, defaultAttr) => {
    if (rawArg) return encodeURIComponent(rawArg)
    if (defaultAttr !== undefined && defaultAttr !== null) return encodeURIComponent(defaultAttr)
    if (defaultParam) return encodeURIComponent(defaultParam)
    missingArgument = true
    return ''
  })
  return {
    url: resolved,
    hasQuery: true,
    queryParam: rawArg,
    needsArgument: missingArgument && !rawArg
  }
}

export function filterQuicklinks(
  quicklinks: Quicklink[],
  searchQuery: string,
  categoryFilter: 'all' | QuicklinkCategory = 'all'
): { matches: Quicklink[]; directMatch?: { quicklink: Quicklink; queryArg: string } } {
  const byCategory = quicklinks.filter((ql) => {
    if (categoryFilter === 'all') return true
    return (ql.category || inferQuicklinkCategory(ql)) === categoryFilter
  })

  if (!searchQuery || !searchQuery.trim()) {
    return { matches: sortQuicklinksByUsage(byCategory) }
  }

  const query = searchQuery.trim()
  const parts = query.split(/\s+/)
  const firstWord = (parts[0] || '').toLowerCase()
  const restArg = parts.slice(1).join(' ')

  const directQuicklink = byCategory.find(
    (ql) => (ql.alias || ql.keyword || '').toLowerCase() === firstWord
  )

  if (directQuicklink && restArg) {
    return {
      matches: [directQuicklink],
      directMatch: {
        quicklink: directQuicklink,
        queryArg: restArg
      }
    }
  }

  const qLower = query.toLowerCase()
  const matches = sortQuicklinksByUsage(byCategory.filter(
    (ql) =>
      ql.title.toLowerCase().includes(qLower) ||
      ql.link.toLowerCase().includes(qLower) ||
      (ql.keyword && ql.keyword.toLowerCase().includes(qLower)) ||
      (ql.alias && ql.alias.toLowerCase().includes(qLower)) ||
      (ql.description && ql.description.toLowerCase().includes(qLower))
  ))

  return { matches }
}

export function exportQuicklinksJson(quicklinks: Quicklink[]): string {
  return JSON.stringify(quicklinks, null, 2)
}

export function importQuicklinksJson(
  jsonStr: string,
  existing: Quicklink[]
): { success: boolean; importedCount: number; result: Quicklink[]; error?: string } {
  try {
    const parsed = JSON.parse(jsonStr)
    if (!Array.isArray(parsed)) {
      return {
        success: false,
        importedCount: 0,
        result: existing,
        error: t('errImportNotArray')
      }
    }
    const existingMap = new Map<string, Quicklink>()
    existing.forEach((item) => existingMap.set(item.id, item))
    let importedCount = 0
    const merged = [...existing]

    for (const item of parsed) {
      if (item && typeof item === 'object' && item.title && item.link) {
        const check = validateQuicklinkUrlPattern(String(item.link))
        if (!check.valid) continue
        const rawUrls = item.isGroup && Array.isArray(item.urls)
          ? (item.urls as unknown[])
              .map((u) => validateQuicklinkUrlPattern(String(u)))
              .filter((c) => c.valid)
              .map((c) => c.normalizedUrl)
          : undefined
        const isGroup = Boolean(rawUrls && rawUrls.length > 0)
        const id = item.id ? String(item.id) : `ql-import-${Date.now()}-${importedCount + 1}`
        if (!existingMap.has(id)) {
          importedCount++
          const nextItem: Quicklink = {
            id,
            title: String(item.title).trim(),
            link: isGroup ? rawUrls![0]! : check.normalizedUrl,
            urlPattern: isGroup ? rawUrls![0]! : check.normalizedUrl,
            ...(isGroup ? { isGroup: true, urls: rawUrls } : { isGroup: false }),
            keyword: item.keyword ? String(item.keyword).trim() : undefined,
            alias: item.alias ? String(item.alias).trim() : undefined,
            description: item.description ? String(item.description).trim() : undefined,
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
          nextItem.category = inferQuicklinkCategory(nextItem)
          merged.push(nextItem)
          existingMap.set(id, nextItem)
        }
      }
    }
    return { success: true, importedCount, result: merged }
  } catch (err) {
    return {
      success: false,
      importedCount: 0,
      result: existing,
      error: resolveErrorMessage(err, t('errJsonParse'))
    }
  }
}
