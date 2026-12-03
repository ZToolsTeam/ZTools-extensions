import type { TargetAddress } from './types.js'
import { t } from './i18n.js'

const DOMAIN_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

/** 解析用户输入的目标地址，支持 domain、domain:port 以及 http/https URL（端口 1–65535，默认 443）。 */
export function parseTargetInput(raw: string): TargetAddress {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    throw new Error(t('errInvalidDomain'))
  }
  const value = raw.trim()
  if (/\s/.test(value)) {
    throw new Error(t('errDomainWhitespace'))
  }
  const hasScheme = value.includes('://')
  const candidate = hasScheme ? value : `https://${value}`
  // 检测显式非法端口（例如 domain:0、domain:99999、domain:abc），避免被 URL 构造器忽略或产生晦涩错误
  const authorityPart = candidate.slice(candidate.indexOf('://') + 3).split(/[/?#]/, 1)[0] ?? ''
  if (authorityPart.includes('@')) {
    throw new Error(t('errHttpHttpsOnly'))
  }
  const colonIndex = authorityPart.lastIndexOf(':')
  let explicitPort: number | undefined
  if (colonIndex !== -1 && !authorityPart.includes('[')) {
    const portText = authorityPart.slice(colonIndex + 1)
    if (!/^\d+$/.test(portText)) {
      throw new Error(t('errInvalidPort'))
    }
    const parsed = Number(portText)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error(t('errInvalidPort'))
    }
    explicitPort = parsed
  }

  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new Error(t('errUnrecognizedDomain'))
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(t('errHttpHttpsOnly'))
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  if (hostname.length > 253 || !DOMAIN_REGEX.test(hostname)) {
    throw new Error(t('errFullDomainRequired'))
  }
  const port = explicitPort ?? (url.port ? Number(url.port) : 443)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(t('errInvalidPort'))
  }
  return { domain: hostname, port }
}

/** 仅提取归一化后的域名（兼容已有导出）。 */
export function normalizeDomainInput(raw: string): string {
  return parseTargetInput(raw).domain
}

/** 格式化展示目标：443 端口省略后缀，非标准端口显式展示 domain:port。 */
export function formatTarget(domain: string, port = 443): string {
  return port === 443 ? domain : `${domain}:${port}`
}

/** 用长于内容的围栏保留原文，避免对端字段生成图片或链接。 */
export function markdownLiteral(value: string): string {
  const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map(run => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${value}\n${fence}`
}
