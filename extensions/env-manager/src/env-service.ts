import { t } from './i18n.js'
import type { EnvChange, EnvPath, EnvPlan, EnvScope, EnvSnapshot } from './types.js'
import { resolveErrorMessage } from './error-i18n.js'
interface Reply { success?: boolean; data?: unknown; error?: { message?: string } }
interface Bridge { transport?: { methods?: Record<string, (request: unknown) => Promise<Reply>> } }
let sequence = 0
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)
const scope = (v: unknown) => v === 'user' || v === 'system'
const text = (v: unknown): v is string => typeof v === 'string'
async function invoke(params: Record<string, unknown>) {
  const call = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.environment_manager
  if (!call) throw new Error(t('upgradeClient'))
  const result = await call({ messageId: `environment_${Date.now()}_${++sequence}`, params, timeoutMs: 90000 })
  if (result?.success !== true) throw new Error(resolveErrorMessage(result?.error, t('envRequestFailed')))
  if (!record(result.data) || result.data.success !== true) throw new Error(t('envUnconfirmed'))
  return result.data
}
export async function loadEnvironment(): Promise<EnvSnapshot> {
  const d = await invoke({ action: 'list' })
  if (!id(d.sessionId) || !text(d.platform) || !text(d.notice) || !Array.isArray(d.sources) || !d.sources.every(v => record(v) && scope(v.id) && text(v.label)) ||
      !Array.isArray(d.variables) || !d.variables.every(v => record(v) && text(v.key) && text(v.value) && (scope(v.scope) || v.scope === 'process')) ||
      !Array.isArray(d.paths) || !d.paths.every(v => record(v) && (scope(v.scope) || v.scope === 'process') && Number.isSafeInteger(v.index) && Number(v.index) >= 0 && text(v.value) && text(v.reason) && typeof v.status === 'string' && ['directory', 'missing', 'unknown'].includes(v.status)) ||
      !Array.isArray(d.backups) || !d.backups.every(v => record(v) && id(v.id) && scope(v.source) && text(v.createdAt) && text(v.summary))) throw new Error(t('envListIncomplete'))
  return d as unknown as EnvSnapshot
}
export async function prepareEnvironment(sessionId: string, change: EnvChange): Promise<EnvPlan> {
  const d = await invoke({ action: 'prepare', sessionId, change })
  if (!id(d.planId) || !text(d.summary) || !text(d.location) || !text(d.notice) || !Array.isArray(d.removed) || !d.removed.every(text)) throw new Error(t('planIncomplete'))
  return d as unknown as EnvPlan
}
export async function applyEnvironment(planId: string) {
  const d = await invoke({ action: 'apply', planId })
  if (d.verified !== true || !id(d.backupId) || !text(d.summary) || (d.recoveryPath !== undefined && !text(d.recoveryPath))) throw new Error(t('applyUnconfirmed'))
  return { backupId: d.backupId, summary: d.summary, recoveryPath: d.recoveryPath as string | undefined }
}
export async function cancelEnvironment() { await invoke({ action: 'cancel' }) }
/** PATH 变量名：Windows 注册表不区分大小写（常见为 Path），macOS shell 区分大小写，只认 PATH。 */
export function isPathKey(key: string, platform: string) { return platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH' }
/**
 * macOS 终端配置按字面量写入 export PATH='...'，会整体替换终端里的 PATH；
 * $PATH、$HOME、~ 不会展开，缺少 /usr/bin、/bin 时新终端连 ls 都找不到。返回拒绝原因，合格时返回空串。
 */
export function darwinPathProblem(value: string) {
  if (/[$`]/.test(value)) return t('darwinPathNoExpand')
  const parts = value.split(':')
  if (parts.some(p => p.startsWith('~'))) return t('darwinPathNoTilde')
  if (parts.some(p => p && !p.startsWith('/'))) return t('darwinPathMustAbs')
  if (!parts.includes('/usr/bin') || !parts.includes('/bin')) return t('darwinPathKeepSys')
  return ''
}
export function exportEnvSnapshot(snapshot: EnvSnapshot) {
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), platform: snapshot.platform, notice: snapshot.notice, sources: snapshot.sources, variables: snapshot.variables, paths: snapshot.paths }, null, 2)
}

export function pathSeparator(platform: string): string {
  return platform === 'win32' ? ';' : ':'
}

export function normalizePathEntry(entry: string, platform: string): string {
  const trimmed = entry.trim()
  if (!trimmed) return ''
  if (platform === 'win32') {
    const unified = trimmed.replace(/\//g, '\\')
    const stripped = /^[A-Za-z]:\\+$/.test(unified) ? `${unified.slice(0, 2)}\\` : unified.replace(/\\+$/, '')
    return stripped.toLowerCase()
  }
  return trimmed === '/' ? '/' : trimmed.replace(/\/+$/, '')
}

/** 按作用域检测重复的 PATH 条目（保留首次出现，后续重复项返回 `${scope}:${index}` 集合）。 */
export function findDuplicatePathKeys(paths: EnvPath[], platform: string): Set<string> {
  const seenByScope = new Map<string, Set<string>>()
  const duplicates = new Set<string>()
  for (const p of paths) {
    const norm = normalizePathEntry(p.value, platform)
    if (!norm) continue
    let seen = seenByScope.get(p.scope)
    if (!seen) {
      seen = new Set<string>()
      seenByScope.set(p.scope, seen)
    }
    if (seen.has(norm)) duplicates.add(`${p.scope}:${p.index}`)
    else seen.add(norm)
  }
  return duplicates
}

export function getScopePathState(snapshot: EnvSnapshot, scope: EnvScope): { key: string; entries: string[] } {
  const sep = pathSeparator(snapshot.platform)
  const found = snapshot.variables.find(v => v.scope === scope && isPathKey(v.key, snapshot.platform))
  if (found) {
    return {
      key: found.key,
      entries: found.value === '' ? [] : found.value.split(sep)
    }
  }
  const fromPaths = snapshot.paths.filter(p => p.scope === scope).sort((a, b) => a.index - b.index).map(p => p.value)
  return {
    key: snapshot.platform === 'win32' ? 'Path' : 'PATH',
    entries: fromPaths
  }
}

export function deduplicatePathEntries(entries: string[], platform: string): { kept: string[]; removed: string[] } {
  const seen = new Set<string>()
  const kept: string[] = []
  const removed: string[] = []
  for (const entry of entries) {
    const norm = normalizePathEntry(entry, platform)
    if (norm && seen.has(norm)) {
      removed.push(entry)
    } else {
      if (norm) seen.add(norm)
      kept.push(entry)
    }
  }
  return { kept, removed }
}

export function buildCleanedAndDeduplicatedPath(snapshot: EnvSnapshot, scope: EnvScope): { key: string; value: string; removed: string[] } {
  const sep = pathSeparator(snapshot.platform)
  const state = getScopePathState(snapshot, scope)
  const missingIndexSet = new Set(
    snapshot.paths.filter(p => p.scope === scope && p.status === 'missing').map(p => p.index)
  )
  const seen = new Set<string>()
  const kept: string[] = []
  const removed: string[] = []
  for (let i = 0; i < state.entries.length; i++) {
    const entry = state.entries[i]!
    const norm = normalizePathEntry(entry, snapshot.platform)
    if (missingIndexSet.has(i)) {
      removed.push(entry)
      continue
    }
    if (norm && seen.has(norm)) {
      removed.push(entry)
      continue
    }
    if (norm) seen.add(norm)
    kept.push(entry)
  }
  return { key: state.key, value: kept.join(sep), removed }
}

/** 显式调用宿主目录选择窗口，用户取消返回 null。 */
export async function pickDirectory(title: string): Promise<string | null> {
  const root = globalThis as unknown as {
    window?: { __ztoolsElectron?: Bridge }
    __ztoolsElectron?: Bridge
  }
  const methods = root.window?.__ztoolsElectron?.transport?.methods ?? root.__ztoolsElectron?.transport?.methods
  const selectFolder = methods?.window_show_select_folder_dialog
  if (typeof selectFolder === 'function') {
    const result = await selectFolder({ messageId: `env_dir_${Date.now()}_${++sequence}`, params: { title } })
    if (result?.success !== true) throw new Error(resolveErrorMessage(result?.error, t('envRequestFailed')))
    const data = record(result.data) ? result.data : {}
    if (data.canceled === true) return null
    const folderPath = typeof data.folderPath === 'string' ? data.folderPath : typeof data.filePath === 'string' ? data.filePath : ''
    return folderPath.trim() || null
  }
  const openDialog = methods?.window_show_open_dialog
  if (typeof openDialog === 'function') {
    const result = await openDialog({ messageId: `env_dir_${Date.now()}_${++sequence}`, params: { title, properties: ['openDirectory'] } })
    if (result?.success !== true) throw new Error(resolveErrorMessage(result?.error, t('envRequestFailed')))
    const data = record(result.data) ? result.data : {}
    if (data.canceled === true) return null
    const folderPath = typeof data.filePath === 'string' ? data.filePath : Array.isArray(data.filePaths) && typeof data.filePaths[0] === 'string' ? data.filePaths[0] : ''
    return folderPath.trim() || null
  }
  throw new Error(t('errDialogUnsupported'))
}
