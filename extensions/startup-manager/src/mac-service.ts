import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export type StartupScope =
  | 'user-agent'
  | 'system-agent'
  | 'daemon'
  | 'registry-hkcu'
  | 'registry-hklm'
  | 'startup-folder'
  | 'scheduled-task'
  | 'service'

const ALLOWED_SCOPES = new Set<string>([
  'user-agent',
  'system-agent',
  'daemon',
  'registry-hkcu',
  'registry-hklm',
  'startup-folder',
  'scheduled-task',
  'service'
])

export interface MacStartupItem {
  id: string; label: string; file: string; domain: string; scope: StartupScope
  program: string; args: string[]; scheduled: boolean; enabled: boolean; loaded: boolean; running: boolean
  pid: number | null; programState: 'available' | 'missing' | 'unknown'; requiresAdmin: boolean; blockedReason: string | null
  registryView?: '64' | '32'
  registryValueType?: 'REG_SZ' | 'REG_EXPAND_SZ'
  serviceStartType?: 'auto' | 'auto-delayed' | 'demand' | 'disabled' | 'unknown'
  legacyRunDisabled?: boolean
}
export interface StartupBackup { id: string; kind: 'toggle' | 'remove'; createdAt: string; label: string; beforeEnabled: boolean; afterEnabled: boolean }
export interface StartupReport { items: MacStartupItem[]; warnings: string[]; backups: StartupBackup[] }
interface Bridge { transport?: { methods?: Record<string, (value: unknown) => Promise<{ success?: boolean; data?: unknown; error?: { message?: string } }>> } }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
let nextId = 0
export const startupOperation = () => `startup_${Date.now()}_${++nextId}`
export async function startupInvoke(method: string, params: Record<string, unknown>) {
  const bridge = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron
  const invoke = bridge?.transport?.methods?.[method]
  if (!invoke) throw new Error(t('macErrUpgrade'))
  const writing = ['set-enabled', 'remove', 'restore'].includes(String(params.action))
  const reply = await invoke({ messageId: startupOperation(), params, timeoutMs: writing ? 120000 : 30000 })
  if (reply?.success !== true || !record(reply.data) || reply.data.success !== true) throw new Error(resolveErrorMessage(reply?.error, t('macErrUnconfirmed')))
  return reply.data
}
export async function scanStartup(operationId: string): Promise<StartupReport> {
  const data = await startupInvoke('startup_manager', { action: 'scan', operationId })
  if (!Array.isArray(data.items) || data.items.length > 4096 || !Array.isArray(data.warnings) || data.warnings.some(w => typeof w !== 'string') || !Array.isArray(data.backups)) throw new Error(t('macErrIncompleteList'))
  const ids = new Set<string>()
  for (const item of data.items) {
    if (!record(item) || typeof item.id !== 'string' || !/^[a-f0-9]{64}$/.test(item.id) || ids.has(item.id) ||
        !['label', 'file', 'domain', 'program'].every(k => typeof item[k] === 'string') ||
        typeof item.scope !== 'string' || !ALLOWED_SCOPES.has(item.scope) ||
        !['scheduled', 'enabled', 'loaded', 'running', 'requiresAdmin'].every(k => typeof item[k] === 'boolean') ||
        !Array.isArray(item.args) || item.args.some(a => typeof a !== 'string') ||
        (item.pid !== null && (!Number.isSafeInteger(item.pid) || Number(item.pid) <= 0)) ||
        (item.blockedReason !== null && typeof item.blockedReason !== 'string') ||
        typeof item.programState !== 'string' || !['available', 'missing', 'unknown'].includes(item.programState)) throw new Error(t('macErrInvalidState'))
    ids.add(item.id)
  }
  for (const backup of data.backups) {
    if (!record(backup) || !['id', 'createdAt', 'label'].every(k => typeof backup[k] === 'string') ||
        (backup.kind !== 'toggle' && backup.kind !== 'remove') ||
        !Number.isFinite(Date.parse(String(backup.createdAt))) || typeof backup.beforeEnabled !== 'boolean' || typeof backup.afterEnabled !== 'boolean') throw new Error(t('macErrInvalidBackup'))
  }
  return data as unknown as StartupReport
}
export function filterStartup(items: MacStartupItem[], query: string, filter: string) {
  const q = query.trim().toLocaleLowerCase()
  return items.filter(i => (
    filter === 'all' ||
    (filter === 'user' && (i.scope === 'user-agent' || i.scope === 'registry-hkcu' || i.scope === 'startup-folder')) ||
    (filter === 'service' && (i.scope === 'system-agent' || i.scope === 'daemon' || i.scope === 'service' || i.scope === 'registry-hklm')) ||
    (filter === 'task' && (i.scheduled || i.scope === 'scheduled-task')) ||
    (filter === 'disabled' && !i.enabled) ||
    (filter === 'broken' && i.programState === 'missing')
  ) && [i.label, i.program, i.file, ...i.args].some(text => text.toLocaleLowerCase().includes(q)))
}
