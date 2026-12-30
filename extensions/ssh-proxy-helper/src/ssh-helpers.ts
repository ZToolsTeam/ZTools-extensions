import { LocalStorage } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import type { ProxyRow, ProxyTool, Snapshot, SshHost } from './mac-service.js'

export interface SshHostDraft {
  alias: string
  hostName: string
  user: string
  port: string
  identityFile: string
  proxyJump: string
  localForward: string
}

export interface ParsedLocalForward {
  raw: string
  bindAddress?: string
  localPort: number
  remoteHost: string
  remotePort: number
}

export type TunnelMode = 'local' | 'dynamic'

export interface TunnelPreset {
  id: string
  name: string
  alias: string
  mode: TunnelMode
  localPort: number
  remoteHost?: string
  remotePort?: number
}

const PINNED_KEY = 'ssh-proxy-helper:pinned-aliases:v1'
const PRESETS_KEY = 'ssh-proxy-helper:tunnel-presets:v1'
const LAST_PORT_KEY = 'ssh-proxy-helper:last-proxy-port:v1'
const DEFAULT_PROXY_PORT = 7890

const VALID_ALIAS_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,254}$/u
const VALID_REMOTE_HOST_RE = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}|\[[A-Fa-f0-9:]{2,45}\])$/
const CONTROL_CHAR_RE = /[\r\n\0\u0001-\u001f\u007f]/
const WHITESPACE_RE = /\s/

export function escapeMarkdownLiteral(value: string): string {
  return value.replace(/[\\`*_{}[\]()#+.!|><~:\-]/g, '\\$&')
}

export function sshConfigDisplayPath(windows: boolean): string {
  return windows ? '%USERPROFILE%\\.ssh\\config' : '~/.ssh/config'
}

export function buildConnectCommand(alias: string, windows: boolean): string {
  return windows ? `ssh ${alias}` : `ssh '${alias}'`
}

export function buildLocalTunnelCommand(
  alias: string,
  localPort: number,
  remoteHost: string,
  remotePort: number,
  windows: boolean
): string {
  const target = windows ? alias : `'${alias}'`
  return `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:${localPort}:${remoteHost}:${remotePort} ${target}`
}

export function buildDynamicSocksCommand(alias: string, localPort: number, windows: boolean): string {
  const target = windows ? alias : `'${alias}'`
  return `ssh -N -D 127.0.0.1:${localPort} ${target}`
}

export function parsePortNumber(raw: string): number {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) throw new Error(t('invalidPort'))
  const n = Number(trimmed)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(t('invalidPort'))
  return n
}

export function validateRemoteHost(raw: string): string {
  const trimmed = raw.trim()
  if (!VALID_REMOTE_HOST_RE.test(trimmed)) throw new Error(t('invalidRemoteHost'))
  return trimmed
}

/**
 * 解析 OpenSSH LocalForward 指令值，如：
 * - `13306 127.0.0.1:3306`
 * - `127.0.0.1:13306 db.internal:3306`
 * - `[::1]:13306 [::1]:3306`
 * 不合法或 Unix socket 形式返回 null（不抛错）。
 */
export function parseLocalForward(raw: string): ParsedLocalForward | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean)
  if (parts.length !== 2) return null
  const [left, right] = parts

  let bindAddress: string | undefined
  let localPortStr: string
  const leftBracket = left.match(/^\[([A-Fa-f0-9:]+)\]:(\d+)$/)
  if (leftBracket) {
    bindAddress = `[${leftBracket[1]}]`
    localPortStr = leftBracket[2]
  } else if (left.includes(':')) {
    const idx = left.lastIndexOf(':')
    bindAddress = left.slice(0, idx)
    localPortStr = left.slice(idx + 1)
  } else {
    localPortStr = left
  }

  let remoteHost: string
  let remotePortStr: string
  const rightBracket = right.match(/^(\[[A-Fa-f0-9:]+\]):(\d+)$/)
  if (rightBracket) {
    remoteHost = rightBracket[1]
    remotePortStr = rightBracket[2]
  } else {
    const idx = right.lastIndexOf(':')
    if (idx <= 0) return null
    remoteHost = right.slice(0, idx)
    remotePortStr = right.slice(idx + 1)
  }

  if (!/^\d+$/.test(localPortStr) || !/^\d+$/.test(remotePortStr)) return null
  const localPort = Number(localPortStr)
  const remotePort = Number(remotePortStr)
  if (localPort < 1 || localPort > 65535 || remotePort < 1 || remotePort > 65535) return null
  if (!VALID_REMOTE_HOST_RE.test(remoteHost)) return null

  return { raw: raw.trim(), bindAddress, localPort, remoteHost, remotePort }
}

function quoteIfNeeded(value: string): string {
  return WHITESPACE_RE.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value
}

export function validateAndFormatSshConfigBlock(draft: SshHostDraft): string {
  const alias = draft.alias.trim()
  const hostName = draft.hostName.trim()
  const user = draft.user.trim()
  const portRaw = draft.port.trim()
  const identityFile = draft.identityFile.trim()
  const proxyJump = draft.proxyJump.trim()
  const localForward = draft.localForward.trim()

  if (!VALID_ALIAS_RE.test(alias)) throw new Error(t('invalidAlias'))
  for (const field of [hostName, user, identityFile, proxyJump, localForward]) {
    if (CONTROL_CHAR_RE.test(field)) throw new Error(t('invalidFieldLineBreak'))
  }
  if (hostName && WHITESPACE_RE.test(hostName)) throw new Error(t('invalidHostName'))
  if (user && WHITESPACE_RE.test(user)) throw new Error(t('invalidFieldLineBreak'))
  if (proxyJump && WHITESPACE_RE.test(proxyJump)) throw new Error(t('invalidFieldLineBreak'))

  let portNum: number | undefined
  if (portRaw) portNum = parsePortNumber(portRaw)

  if (localForward && !parseLocalForward(localForward)) {
    throw new Error(t('invalidLocalForward'))
  }

  const lines: string[] = [`Host ${alias}`]
  if (hostName) lines.push(`  HostName ${hostName}`)
  if (user) lines.push(`  User ${user}`)
  if (portNum !== undefined) lines.push(`  Port ${portNum}`)
  if (identityFile) lines.push(`  IdentityFile ${quoteIfNeeded(identityFile)}`)
  if (proxyJump) lines.push(`  ProxyJump ${proxyJump}`)
  if (localForward) lines.push(`  LocalForward ${localForward}`)
  return lines.join('\n')
}

export function buildHostDetailMarkdown(host: SshHost, windows: boolean): string {
  const cmd = buildConnectCommand(host.alias, windows)
  const inlineCode = (value: string) => `\`${value.replace(/`/g, '')}\``
  const configItems = [
    `- **${t('metaHostName')}**: ${inlineCode(host.hostName || t('conditionalHostFallback'))}`,
    `- **${t('metaUser')}**: ${inlineCode(host.user || t('metaUnset'))}`,
    `- **${t('metaPort')}**: ${inlineCode(host.port ? String(host.port) : t('metaDefaultPort'))}`,
    `- **${t('metaIdentity')}**: ${inlineCode(host.identityFiles.length ? host.identityFiles.join(', ') : t('metaUnset'))}`,
    `- **${t('metaProxyJump')}**: ${inlineCode(host.proxyJump || t('metaNone'))}`,
    `- **${t('metaLocalForward')}**: ${host.localForwards.length ? t('metaLocalForwardCount', { count: host.localForwards.length }) : t('metaNone')}`,
    `- **${t('metaParseStatus')}**: ${host.previewComplete ? t('metaComplete') : t('metaPartial')}`
  ]
  const sections: string[] = [
    `### ${t('detailQuickConnect')}\n\n\`\`\`bash\n${cmd}\n\`\`\``,
    `### ${t('detailHostConfigTitle')}\n\n${configItems.join('\n')}`
  ]
  if (host.localForwards.length > 0) {
    const items = host.localForwards.map(spec => {
      const parsed = parseLocalForward(spec)
      if (!parsed) return `- \`${spec}\``
      return `- \`${spec}\` → \`${buildLocalTunnelCommand(host.alias, parsed.localPort, parsed.remoteHost, parsed.remotePort, windows)}\``
    })
    sections.push(`### ${t('detailLocalForwards')}\n\n${items.join('\n')}`)
  }
  if (host.notices.length > 0) {
    sections.push(`### ${t('detailNotices')}\n\n${host.notices.map(n => `- ${escapeMarkdownLiteral(n)}`).join('\n')}`)
  }
  sections.push(`### ${t('detailTransactionNoteTitle')}\n\n${t('detailHostReadonlyNote')}`)
  return sections.join('\n\n')
}

export function buildProxyDetailMarkdown(row: ProxyRow, toolLabel: string): string {
  if (row.status === 'error') {
    return `### ${toolLabel}\n\n${escapeMarkdownLiteral(row.error)}\n\n### ${t('detailTransactionNoteTitle')}\n\n${t('detailProxyTransactionNote')}`
  }
  const sections: string[] = [
    `### ${t('detailProxyConfigPath')}\n\n\`${row.location.replace(/`/g, '')}\``
  ]
  if (row.values.length > 0) {
    const lines = row.values.map(v => {
      const flags = [
        v.hasCredentials ? t('detailProxyCredentialWarn') : '',
        v.dynamic ? t('detailProxyDynamicWarn') : ''
      ].filter(Boolean)
      return `${v.key} = ${v.value}${flags.length ? `  # ${flags.join(', ')}` : ''}`
    })
    sections.push(`### ${t('detailProxyCurrentValues')}\n\n\`\`\`ini\n${lines.join('\n')}\n\`\`\``)
  } else {
    sections.push(`### ${t('detailProxyCurrentValues')}\n\n${t('detailProxyNoValues')}`)
  }
  if (row.notices.length > 0) {
    sections.push(`### ${t('detailNotices')}\n\n${row.notices.map(n => `- ${escapeMarkdownLiteral(n)}`).join('\n')}`)
  }
  sections.push(`### ${t('detailTransactionNoteTitle')}\n\n${t('detailProxyTransactionNote')}\n\n${t('detailProxySystemNote')}`)
  return sections.join('\n\n')
}

export function buildBatchProxyDetailMarkdown(proxies: ProxyRow[], lastPort: number): string {
  const rows = proxies.map(p => {
    const label = p.tool === 'git' ? 'Git' : 'NPM'
    if (p.status === 'error') {
      return `| ${label} | ${t('proxyErrorBadge')} | ${escapeMarkdownLiteral(p.error)} |`
    }
    const status = p.values.length > 0 ? t('proxyActiveBadge') : t('proxyUnsetBadge')
    const val = p.values.length > 0 ? p.values.map(v => `${v.key}=${v.value}`).join(', ') : t('metaNone')
    return `| ${label} | ${status} | \`${val.replace(/`/g, '')}\` |`
  })
  return [
    `### ${t('detailBatchSummaryTitle')}`,
    `| ${t('detailBatchColTool')} | ${t('detailBatchColStatus')} | ${t('detailBatchColValue')} |\n| --- | --- | --- |\n${rows.join('\n')}`,
    `### ${t('detailTransactionNoteTitle')}\n\n${t('detailBatchNote')}\n\n${t('detailProxySystemNote')}\n\n\`http://127.0.0.1:${lastPort}\``
  ].join('\n\n')
}

export function buildTerminalProxyDetailMarkdown(lastPort: number, windows: boolean): string {
  const url = `http://127.0.0.1:${lastPort}`
  const envBlock = windows
    ? `HTTP_PROXY=${url}\nHTTPS_PROXY=${url}\nALL_PROXY=${url}`
    : `http_proxy=${url}\nhttps_proxy=${url}\nall_proxy=${url}\nHTTP_PROXY=${url}\nHTTPS_PROXY=${url}\nALL_PROXY=${url}`
  return [
    `### ${t('detailTerminalEnvTitle')}\n\n\`\`\`env\n${envBlock}\n\`\`\``,
    `### ${t('detailTransactionNoteTitle')}\n\n${t('detailTerminalNote')}`
  ].join('\n\n')
}

export function buildTunnelDetailMarkdown(
  alias: string,
  mode: TunnelMode,
  localPort: number,
  remoteHost: string | undefined,
  remotePort: number | undefined,
  windows: boolean
): string {
  const cmd = mode === 'local' && remoteHost && remotePort
    ? buildLocalTunnelCommand(alias, localPort, remoteHost, remotePort, windows)
    : buildDynamicSocksCommand(alias, localPort, windows)
  const note = mode === 'local' ? t('detailTunnelLocalNote') : t('detailTunnelDynamicNote')
  return [
    `### ${t('detailTunnelCmdTitle')}\n\n\`\`\`bash\n${cmd}\n\`\`\``,
    `### ${t('descriptionLabel')}\n\n${note}`
  ].join('\n\n')
}

export function buildBackupDetailMarkdown(backup: Snapshot['backups'][number]): string {
  return [
    `### ${t('detailBackupTitle')}\n\n- **${t('metaTool')}**: ${backup.tool.toUpperCase()}\n- **${t('metaCreatedAt')}**: \`${backup.createdAt}\`\n- **ID**: \`${backup.id}\``,
    escapeMarkdownLiteral(backup.summary),
    `### ${t('detailTransactionNoteTitle')}\n\n${t('detailBackupNote')}`
  ].join('\n\n')
}

export function isToolAtPort(row: ProxyRow, port: number): boolean {
  if (row.status !== 'ready' || row.values.length === 0) return false
  const expected = `http://127.0.0.1:${port}`
  return row.values.every(v => v.value === expected)
}

export async function loadPinnedAliases(): Promise<string[]> {
  try {
    const raw = await LocalStorage.getItem<unknown>(PINNED_KEY)
    if (!Array.isArray(raw)) return []
    return raw.filter((item): item is string => typeof item === 'string' && VALID_ALIAS_RE.test(item))
  } catch (error) {
    console.warn('loadPinnedAliases failed', error)
    return []
  }
}

export async function savePinnedAliases(aliases: string[]): Promise<void> {
  try {
    await LocalStorage.setItem(PINNED_KEY, aliases)
  } catch (error) {
    console.warn('savePinnedAliases failed', error)
  }
}

export async function loadLastProxyPort(): Promise<number> {
  try {
    const raw = await LocalStorage.getItem<unknown>(LAST_PORT_KEY)
    if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 65535) return raw
    return DEFAULT_PROXY_PORT
  } catch (error) {
    console.warn('loadLastProxyPort failed', error)
    return DEFAULT_PROXY_PORT
  }
}

export async function saveLastProxyPort(port: number): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return
  try {
    await LocalStorage.setItem(LAST_PORT_KEY, port)
  } catch (error) {
    console.warn('saveLastProxyPort failed', error)
  }
}

function isValidPreset(value: unknown): value is TunnelPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const r = value as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !r.name) return false
  if (typeof r.alias !== 'string' || !VALID_ALIAS_RE.test(r.alias)) return false
  if (r.mode !== 'local' && r.mode !== 'dynamic') return false
  if (typeof r.localPort !== 'number' || !Number.isInteger(r.localPort) || r.localPort < 1 || r.localPort > 65535) return false
  if (r.mode === 'local') {
    if (typeof r.remoteHost !== 'string' || !VALID_REMOTE_HOST_RE.test(r.remoteHost)) return false
    if (typeof r.remotePort !== 'number' || !Number.isInteger(r.remotePort) || r.remotePort < 1 || r.remotePort > 65535) return false
  }
  return true
}

export async function loadTunnelPresets(): Promise<TunnelPreset[]> {
  try {
    const raw = await LocalStorage.getItem<unknown>(PRESETS_KEY)
    if (!Array.isArray(raw)) return []
    return raw.filter(isValidPreset)
  } catch (error) {
    console.warn('loadTunnelPresets failed', error)
    return []
  }
}

export async function saveTunnelPresets(presets: TunnelPreset[]): Promise<void> {
  try {
    await LocalStorage.setItem(PRESETS_KEY, presets)
  } catch (error) {
    console.warn('saveTunnelPresets failed', error)
  }
}

export function extractProxyPortFromSnapshot(snapshot: Snapshot | null): number | null {
  if (!snapshot) return null
  for (const row of snapshot.proxies) {
    if (row.status !== 'ready') continue
    for (const v of row.values) {
      const m = v.value.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})\/?$/i)
      if (m) {
        const port = Number(m[1])
        if (port >= 1 && port <= 65535) return port
      }
    }
  }
  return null
}

export function getProxyToolLabel(tool: ProxyTool): string {
  return tool === 'git' ? 'Git' : 'NPM'
}
