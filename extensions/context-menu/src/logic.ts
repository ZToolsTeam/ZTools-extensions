/**
 * 右键菜单管理逻辑：通过专用宿主 IPC `context_menu` 统一枚举与管理三类菜单来源
 * （静态 shell 动词、shellex 外壳扩展与 Win11 打包应用菜单），彻底剥离旧 DLL 调用。
 */

import { callHostTransport, isRealElectronHost } from './native-ipc.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export type ContextMenuScope = 'file' | 'directory' | 'background'
export type ContextMenuSourceKind = 'shell' | 'shellex' | 'packaged'
export type ContextMenuFilterMode =
  | 'all'
  | 'shell'
  | 'shellex'
  | 'packaged'
  | 'file'
  | 'directory'
  | 'background'
  | 'disabled'

export interface ContextMenuEntry {
  id: string
  title: string
  sourceKind: ContextMenuSourceKind
  sourceLabel: string
  /** null：宿主没有给出、也无法从注册表路径判断菜单所在位置 */
  scope: ContextMenuScope | null
  scopeLabel: string
  registryKey: string
  command: string
  clsid: string | null
  dllPath: string | null
  publisher: string | null
  description: string | null
  packageFamilyName: string | null
  requiresAdmin: boolean
  /** null：宿主没有返回启用状态，不能切换 */
  enabled: boolean | null
  canToggle: boolean
}

export interface ContextMenuSnapshot {
  ok: boolean
  /** 失败原因（ok 为 false 时） */
  error?: string
  entries: ContextMenuEntry[]
  /** 宿主没有返回 Win11 经典菜单状态时为 null（未识别） */
  win11ClassicEnabled: boolean | null
  enabledCount: number
  disabledCount: number
  unknownCount: number
  truncatedLocations: string[]
  isAdmin: boolean
  privilegedServiceReady: boolean
}

export const CONTEXT_MENU_IPC_METHOD = 'context_menu'
export const FORBIDDEN_TARGET_PATTERN = new RegExp('^(?:HKLM\\\\SAM|HKLM\\\\SECURITY|DELETE_ROOT_CLASSES)$', 'i')
export const HOST_SCAN_LIMIT_PER_LOCATION = 40

export function getForbiddenReason(): string {
  return t('forbidden.reason')
}

export function getNoHostError(): string {
  return t('error.noHost')
}

export const SCOPE_LABELS: Record<ContextMenuScope, string> = {
  get file() {
    return t('scope.file')
  },
  get directory() {
    return t('scope.directory')
  },
  get background() {
    return t('scope.background')
  }
}

export function getUnknownScopeLabel(): string {
  return t('scope.unknown')
}

export function getScopeLabel(scope: ContextMenuScope | null): string {
  if (scope === 'file') return t('scope.file')
  if (scope === 'directory') return t('scope.directory')
  if (scope === 'background') return t('scope.background')
  return t('scope.unknown')
}

export function getSourceLabel(sourceKind: ContextMenuSourceKind): string {
  if (sourceKind === 'shellex') return t('source.shellex')
  if (sourceKind === 'packaged') return t('source.packaged')
  return t('source.shell')
}

function hasHost(hostOverride?: unknown): boolean {
  return Boolean(hostOverride) || isRealElectronHost(hostOverride)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function nullableString(value: unknown): string | null {
  const s = nonEmptyString(value)
  return s ? s : null
}

function contextMenuErrorCodeMap(): Record<string, string> {
  return {
    PRIVILEGED_WRITE_UNAVAILABLE: t('summary.needElevation').replace(/^ · /, ''),
    ADMIN_PRIVILEGE_REQUIRED: t('summary.needElevation').replace(/^ · /, ''),
    ADMIN_REQUIRED: t('summary.needElevation').replace(/^ · /, '')
  }
}

function explicitFailure(data: unknown, fallback: string): string {
  const rec = asRecord(data)
  if (!rec) return ''
  if (rec.ok === false || rec.success === false) {
    return resolveErrorMessage(rec, fallback, contextMenuErrorCodeMap())
  }
  return ''
}

export function scopeFromRegistryKey(registryKey: string): ContextMenuScope | null {
  const key = registryKey.toLowerCase()
  if (key.includes('\\directory\\background\\')) return 'background'
  if (key.includes('\\directory\\')) return 'directory'
  if (key.includes('\\*\\')) return 'file'
  return null
}

function resolveScope(raw: Record<string, unknown>, registryKey: string): ContextMenuScope | null {
  const declared = nonEmptyString(raw.scope).toLowerCase()
  if (declared === 'file' || declared === 'directory' || declared === 'background') return declared
  return scopeFromRegistryKey(registryKey)
}

function resolveSourceKind(raw: Record<string, unknown>, registryKey: string): ContextMenuSourceKind {
  const declared = nonEmptyString(raw.sourceKind).toLowerCase()
  if (declared === 'shellex' || declared === 'packaged' || declared === 'shell') return declared
  const lowerKey = registryKey.toLowerCase()
  if (lowerKey.includes('\\shellex\\')) return 'shellex'
  if (lowerKey.startsWith('appxpackage\\')) return 'packaged'
  return 'shell'
}

function lastKeySegment(registryKey: string): string {
  const parts = registryKey.split('\\').filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : ''
}

export function mapRawContextMenuEntry(raw: unknown, i: number): ContextMenuEntry {
  const rec = asRecord(raw) ?? {}
  const registryKey = nonEmptyString(rec.registryKey) || nonEmptyString(rec.regPath) || nonEmptyString(rec.keyPath)
  const sourceKind = resolveSourceKind(rec, registryKey)
  const scope = resolveScope(rec, registryKey)
  const title =
    nonEmptyString(rec.title) ||
    nonEmptyString(rec.name) ||
    nonEmptyString(rec.keyName) ||
    lastKeySegment(registryKey) ||
    t('entry.unknownName')
  const enabled = typeof rec.enabled === 'boolean' ? rec.enabled : null
  const clsid = nullableString(rec.clsid)
  const canToggle =
    typeof rec.canToggle === 'boolean'
      ? rec.canToggle && enabled !== null
      : enabled !== null && (sourceKind === 'shell' ? Boolean(registryKey) : Boolean(clsid))
  return {
    id: nonEmptyString(rec.id) || registryKey || `ctx-entry-${i}`,
    title,
    sourceKind,
    sourceLabel: getSourceLabel(sourceKind),
    scope,
    scopeLabel: getScopeLabel(scope),
    registryKey,
    command: nonEmptyString(rec.command),
    clsid,
    dllPath: nullableString(rec.dllPath),
    publisher: nullableString(rec.publisher),
    description: nullableString(rec.description),
    packageFamilyName: nullableString(rec.packageFamilyName),
    requiresAdmin: typeof rec.requiresAdmin === 'boolean' ? rec.requiresAdmin : sourceKind !== 'shell' || registryKey.toUpperCase().startsWith('HKEY_LOCAL_MACHINE\\'),
    enabled,
    canToggle
  }
}

export function findTruncatedLocations(entries: ContextMenuEntry[], limit = HOST_SCAN_LIMIT_PER_LOCATION): string[] {
  const counts = new Map<string, { label: string; count: number }>()
  for (const e of entries) {
    if (e.sourceKind !== 'shell') continue
    const idx = e.registryKey.lastIndexOf('\\')
    if (idx <= 0) continue
    const parent = e.registryKey.slice(0, idx)
    const key = parent.toLowerCase()
    const cur = counts.get(key)
    if (cur) cur.count++
    else counts.set(key, { label: parent, count: 1 })
  }
  return [...counts.values()].filter((c) => c.count >= limit).map((c) => c.label)
}

function failedSnapshot(error: string): ContextMenuSnapshot {
  return {
    ok: false,
    error,
    entries: [],
    win11ClassicEnabled: null,
    enabledCount: 0,
    disabledCount: 0,
    unknownCount: 0,
    truncatedLocations: [],
    isAdmin: false,
    privilegedServiceReady: false
  }
}

export async function fetchContextMenuEntries(hostOverride?: unknown): Promise<ContextMenuSnapshot> {
  if (!hasHost(hostOverride)) return failedSnapshot(t('error.noHost'))

  let res: { ok: boolean; data?: unknown; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
  try {
    res = await callHostTransport<unknown>(CONTEXT_MENU_IPC_METHOD, { action: 'scan' }, hostOverride)
  } catch (err) {
    return failedSnapshot(`SCAN_FAILED: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (!res.ok) {
    return failedSnapshot(resolveErrorMessage(res, t('error.scanFailed')))
  }

  const rawData = res.data
  const failure = explicitFailure(rawData, t('error.scanFailed'))
  if (failure) return failedSnapshot(failure)

  const rec = asRecord(rawData)
  const list = Array.isArray(rawData)
    ? rawData
    : Array.isArray(rec?.entries)
      ? (rec!.entries as unknown[])
      : Array.isArray(rec?.items)
        ? (rec!.items as unknown[])
        : null
  if (!list) return failedSnapshot(t('error.scanFormatUnknown'))

  const entries = list.map(mapRawContextMenuEntry)
  const enabledCount = entries.filter((e) => e.enabled === true).length
  const disabledCount = entries.filter((e) => e.enabled === false).length
  return {
    ok: true,
    entries,
    win11ClassicEnabled: typeof rec?.win11ClassicEnabled === 'boolean' ? rec.win11ClassicEnabled : null,
    enabledCount,
    disabledCount,
    unknownCount: entries.length - enabledCount - disabledCount,
    truncatedLocations: findTruncatedLocations(entries),
    isAdmin: rec?.isAdmin === true,
    privilegedServiceReady: rec?.privilegedServiceReady === true
  }
}

export async function switchWin11ClassicMenu(
  useClassic: boolean,
  hostOverride?: unknown
): Promise<{ ok: boolean; classicMode: boolean | null; message: string }> {
  if (typeof useClassic !== 'boolean') {
    return { ok: false, classicMode: null, message: t('error.mustSpecifyMode') }
  }
  if (!hasHost(hostOverride)) {
    return { ok: false, classicMode: null, message: t('error.noHost') }
  }

  let svcRes: { ok: boolean; data?: unknown; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
  try {
    svcRes = await callHostTransport<unknown>(
      CONTEXT_MENU_IPC_METHOD,
      { action: 'switch-win11-classic', classic: useClassic },
      hostOverride
    )
  } catch (err) {
    return { ok: false, classicMode: null, message: err instanceof Error ? err.message : String(err) }
  }
  const fallbackError = useClassic ? t('error.writeClassicFailed') : t('error.restoreWin11Failed')
  if (!svcRes.ok) {
    return { ok: false, classicMode: null, message: resolveErrorMessage(svcRes, fallbackError) }
  }
  const failure = explicitFailure(svcRes.data, fallbackError)
  if (failure) return { ok: false, classicMode: null, message: failure }

  const returnedMode = asRecord(svcRes.data)?.classic
  if (typeof returnedMode === 'boolean' && returnedMode !== useClassic) {
    return { ok: false, classicMode: null, message: t('error.modeMismatch') }
  }

  return {
    ok: true,
    classicMode: useClassic,
    message: useClassic ? t('msg.classicEnabled') : t('msg.classicDisabled')
  }
}

export async function restartWindowsExplorer(
  hostOverride?: unknown
): Promise<{ ok: boolean; message: string }> {
  if (!hasHost(hostOverride)) {
    return { ok: false, message: t('error.noHost') }
  }
  try {
    const res = await callHostTransport<unknown>(
      CONTEXT_MENU_IPC_METHOD,
      { action: 'restart-explorer' },
      hostOverride
    )
    if (!res.ok) {
      return { ok: false, message: resolveErrorMessage(res, t('error.restartExplorerFailed')) }
    }
    const failure = explicitFailure(res.data, t('error.restartExplorerFailed'))
    if (failure) return { ok: false, message: failure }
    return { ok: true, message: t('msg.explorerRestarted') }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function toggleContextMenuEntry(
  id: string,
  enabled: boolean,
  hostOverride?: unknown,
  regPath?: string,
  title?: string
): Promise<{ ok: boolean; enabled: boolean; message: string }> {
  const normalizedId = typeof id === 'string' ? id.trim() : ''
  if (typeof enabled !== 'boolean') {
    return { ok: false, enabled: false, message: t('error.mustSpecifyToggle') }
  }
  const previous = !enabled
  if (!normalizedId) {
    return { ok: false, enabled: previous, message: t('error.emptyEntryId') }
  }
  const resolvedRegKey = (typeof regPath === 'string' && regPath.trim() ? regPath : normalizedId).trim()
  if (FORBIDDEN_TARGET_PATTERN.test(resolvedRegKey)) {
    return { ok: false, enabled: previous, message: t('forbidden.reason') }
  }
  if (!hasHost(hostOverride)) {
    return { ok: false, enabled: previous, message: t('error.noHost') }
  }

  const fallbackError = t('error.toggleEntryFailed', { key: resolvedRegKey })
  let svcRes: { ok: boolean; data?: unknown; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }
  try {
    svcRes = await callHostTransport<unknown>(
      CONTEXT_MENU_IPC_METHOD,
      { action: 'toggle', id: normalizedId, enabled },
      hostOverride
    )
  } catch (err) {
    return { ok: false, enabled: previous, message: err instanceof Error ? err.message : String(err) }
  }
  if (!svcRes.ok) {
    return { ok: false, enabled: previous, message: resolveErrorMessage(svcRes, fallbackError, contextMenuErrorCodeMap()) }
  }
  const failure = explicitFailure(svcRes.data, fallbackError)
  if (failure) return { ok: false, enabled: previous, message: failure }

  const returnedState = asRecord(svcRes.data)?.enabled
  if (typeof returnedState === 'boolean' && returnedState !== enabled) {
    return { ok: false, enabled: previous, message: t('error.stateMismatch') }
  }

  const name = (typeof title === 'string' && title.trim()) || resolvedRegKey
  return {
    ok: true,
    enabled,
    message: enabled ? t('msg.entryEnabled', { name }) : t('msg.entryDisabled', { name })
  }
}

export function win11ModeLabel(mode: boolean | null): string {
  return mode === null ? t('win11.unknown') : mode ? t('win11.classic') : t('win11.default')
}

export function buildSummaryText(input: {
  entries: ContextMenuEntry[]
  scanError: string
  isLoading: boolean
  truncatedLocations: string[]
  isAdmin?: boolean
  privilegedServiceReady?: boolean
}): string {
  const { entries, scanError, isLoading, truncatedLocations, isAdmin, privilegedServiceReady } = input
  if (scanError && entries.length === 0) return t('summary.initialScanFailed', { error: scanError })
  if (scanError) return t('summary.rescanFailed', { error: scanError })
  if (isLoading && entries.length === 0) return t('summary.scanning')
  const enabledCount = entries.filter((e) => e.enabled === true).length
  const disabledCount = entries.filter((e) => e.enabled === false).length
  const unknownCount = entries.length - enabledCount - disabledCount
  const elevationHint = isAdmin === false && privilegedServiceReady === false && entries.some((e) => e.requiresAdmin)
    ? t('summary.needElevation')
    : ''
  return (
    t('summary.counts', { total: entries.length, enabled: enabledCount, disabled: disabledCount }) +
    (unknownCount > 0 ? t('summary.unknownCount', { count: unknownCount }) : '') +
    (truncatedLocations.length > 0 ? t('summary.truncated', { count: truncatedLocations.length }) : '') +
    elevationHint
  )
}

export function filterContextMenuEntries(
  entries: ContextMenuEntry[],
  query: string,
  filterMode: ContextMenuFilterMode | string = 'all'
): ContextMenuEntry[] {
  if (!Array.isArray(entries)) return []
  let list = entries
  if (filterMode === 'shell' || filterMode === 'shellex' || filterMode === 'packaged') {
    list = list.filter((e) => e.sourceKind === filterMode)
  } else if (filterMode === 'file' || filterMode === 'directory' || filterMode === 'background') {
    list = list.filter((e) => e.scope === filterMode)
  } else if (filterMode === 'disabled') {
    list = list.filter((e) => e.enabled === false)
  }

  const q = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (!q) return list
  return list.filter(
    (e) =>
      e.title.toLowerCase().includes(q) ||
      e.registryKey.toLowerCase().includes(q) ||
      e.command.toLowerCase().includes(q) ||
      e.scopeLabel.toLowerCase().includes(q) ||
      e.sourceLabel.toLowerCase().includes(q) ||
      (e.publisher?.toLowerCase().includes(q) ?? false) ||
      (e.dllPath?.toLowerCase().includes(q) ?? false) ||
      (e.clsid?.toLowerCase().includes(q) ?? false)
  )
}
