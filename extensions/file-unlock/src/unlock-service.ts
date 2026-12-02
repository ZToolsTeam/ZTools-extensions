import { t } from './i18n.js'
import { HOST_SERVICE_LABEL_ZH } from './unlock-labels.zh-data.js'
import {
  callHostTransport,
  openRealPath,
  readRealClipboardText,
  showRealItemInFolder,
  writeRealClipboardText
} from './native-ipc.js'
import type {
  FileUnlockExecutionResult,
  FileUnlockInspectionResult,
  HandleKind,
  LockingProcessItem,
  RemovableDriveItem,
  ServiceTypeLabel,
  UnlockProcessFilter
} from './types.js'
import { resolveErrorMessage } from './error-i18n.js'

/** 缓存最近一次 file_unlock inspect 返回的会话 ID（按归一化目标路径索引） */
const activeSessionByPath = new Map<string, string>()

function sessionPathKey(targetPath: string): string {
  return sanitizeInputPath(targetPath).replace(/[\\/]+$/, '').toLowerCase()
}

function formatDriveBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx] ?? 'B'}`
}

export const CRITICAL_KERNEL_PROCESS_NAMES = new Set([
  'system',
  'idle',
  'registry',
  'smss',
  'smss.exe',
  'csrss',
  'csrss.exe',
  'wininit',
  'wininit.exe',
  'services',
  'services.exe',
  'lsass',
  'lsass.exe',
  'svchost',
  'svchost.exe',
  'winlogon',
  'winlogon.exe',
  'dwm',
  'dwm.exe',
  'fontdrvhost',
  'fontdrvhost.exe',
  'memory compression',
  'spoolsv',
  'spoolsv.exe',
  'launchd',
  'kernel_task',
  'windowserver',
  'loginwindow'
])

export function normalizeProcessBaseName(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, '')
}

export function isKernelProtectedProcess(pid: number, name: string): boolean {
  if (Number.isFinite(pid) && pid > 0 && pid <= 4) {
    return true
  }
  const lower = String(name ?? '').trim().toLowerCase()
  if (!lower) return false
  const base = normalizeProcessBaseName(lower)
  return CRITICAL_KERNEL_PROCESS_NAMES.has(lower) || CRITICAL_KERNEL_PROCESS_NAMES.has(base)
}

export function resolveServiceTypeLabel(
  pid: number,
  name: string,
  rawLabel?: string
): ServiceTypeLabel {
  if (isKernelProtectedProcess(pid, name)) {
    return t('svcKernel')
  }
  const base = normalizeProcessBaseName(name)
  if (base === 'explorer') {
    return t('svcExplorer')
  }
  const normalized = String(rawLabel ?? '').trim()
  if (normalized === HOST_SERVICE_LABEL_ZH || normalized.toLowerCase().includes('service') || normalized === '3') {
    return t('svcService')
  }
  return t('svcProcess')
}

export function sanitizeInputPath(rawInput: string): string {
  return String(rawInput ?? '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
}

export function looksLikeFilePath(rawInput: string): boolean {
  const cleaned = sanitizeInputPath(rawInput)
  if (!cleaned || cleaned.includes('\n') || cleaned.includes('\r')) return false
  return /^[a-zA-Z]:[\\/]/.test(cleaned) || /^\\\\[^\\]+\\[^\\]+/.test(cleaned) || cleaned.startsWith('/')
}

export function validateTargetPath(rawInput: string): {
  valid: boolean
  normalizedPath: string
  errorCode?: string
  error?: string
} {
  const cleaned = sanitizeInputPath(rawInput)
  if (!cleaned) {
    return {
      valid: false,
      normalizedPath: '',
      errorCode: 'INVALID_PATH',
      error: t('errInvalidPathEmpty')
    }
  }
  if (cleaned.includes('\0')) {
    return {
      valid: false,
      normalizedPath: cleaned,
      errorCode: 'INVALID_PATH',
      error: t('errInvalidPathNull')
    }
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(cleaned)) {
    return {
      valid: false,
      normalizedPath: cleaned,
      errorCode: 'INVALID_PATH',
      error: t('errInvalidPathTraversal')
    }
  }
  if (!looksLikeFilePath(cleaned)) {
    return {
      valid: false,
      normalizedPath: cleaned,
      errorCode: 'INVALID_PATH',
      error: t('errInvalidPathFormat')
    }
  }
  return {
    valid: true,
    normalizedPath: cleaned
  }
}

export function normalizeLockingProcess(
  raw: Record<string, unknown>,
  fallbackTargetPath: string
): LockingProcessItem {
  const pid = Number(raw.pid ?? 0)
  const name = String(raw.name ?? `PID-${pid}`).trim()
  const executablePath = String(raw.executablePath ?? name).trim()
  const rawPaths = Array.isArray(raw.paths) ? raw.paths.filter((p): p is string => typeof p === 'string' && Boolean(p.trim())) : []
  const lockedPath = String(raw.lockedPath ?? rawPaths[0] ?? fallbackTargetPath).trim()
  const isProtected = Boolean(raw.isProtected ?? raw.protected) || isKernelProtectedProcess(pid, name)
  const rawServiceType =
    typeof raw.serviceTypeLabel === 'string'
      ? raw.serviceTypeLabel
      : typeof raw.serviceType === 'string'
        ? raw.serviceType
        : undefined
  const serviceTypeLabel = resolveServiceTypeLabel(pid, name, rawServiceType)
  const rawHandle = String(raw.handleType ?? 'file').toLowerCase()
  const handleType: HandleKind =
    rawHandle === 'directory' || rawHandle === 'dll' || rawHandle === 'unknown'
      ? (rawHandle as HandleKind)
      : 'file'

  return {
    id: String(raw.id ?? `${pid}-${lockedPath}`),
    pid,
    name,
    executablePath,
    lockedPath,
    handleType,
    serviceTypeLabel,
    isProtected,
    user: String(raw.user ?? 'User')
  }
}

export async function detectClipboardCandidatePath(hostOverride?: unknown): Promise<string> {
  try {
    const clip = await readRealClipboardText(hostOverride)
    const validation = validateTargetPath(clip)
    return validation.valid ? validation.normalizedPath : ''
  } catch {
    return ''
  }
}

export async function listRemovableDrives(hostOverride?: unknown): Promise<RemovableDriveItem[]> {
  return (await loadRemovableDrives(hostOverride)).drives
}

/** 读取外接磁盘：统一经 file_unlock 专用 IPC 查询，失败或列表不完整时带上原因 */
export async function loadRemovableDrives(hostOverride?: unknown): Promise<{ drives: RemovableDriveItem[]; error?: string; warning?: string }> {
  const res = await callHostTransport<{ success?: boolean; drives?: Array<Record<string, unknown>>; error?: string; warning?: string }>(
    'file_unlock',
    { action: 'drives' },
    hostOverride
  )
  if (!res.ok || !res.data || res.data.success === false || !Array.isArray(res.data.drives)) {
    return { drives: [], error: resolveErrorMessage(res.data?.error ? res.data : res, t('errLoadDrivesFailed')) }
  }
  const warning = typeof res.data.warning === 'string' && res.data.warning ? res.data.warning : undefined
  return { drives: normalizeDrives(res.data.drives), ...(warning ? { warning } : {}) }
}

function normalizeDrives(list: Array<Record<string, unknown>>): RemovableDriveItem[] {
  return list
    .map((d) => {
      const mount = String(d.mount ?? d.path ?? '')
      const totalBytes = Number(d.totalBytes ?? 0)
      const freeBytes = Number(d.freeBytes ?? 0)
      return {
        mount,
        label: String(d.label || '') || t('removableDriveDefaultLabel'),
        totalBytes,
        freeBytes,
        totalText: typeof d.totalText === 'string' && d.totalText ? d.totalText : formatDriveBytes(totalBytes),
        freeText: typeof d.freeText === 'string' && d.freeText ? d.freeText : formatDriveBytes(freeBytes)
      }
    })
    .filter((d) => Boolean(d.mount))
}

function extractErrorCode(errorMsg?: string, rawCode?: unknown): string {
  if (typeof rawCode === 'string' && rawCode.trim()) {
    return rawCode.trim()
  }
  const msg = String(errorMsg ?? '').trim()
  const m = msg.match(/^([A-Z0-9_]+):/)
  return m?.[1] ?? 'UNLOCK_FAILED'
}

export async function inspectTargetLocks(
  rawTargetPath: string,
  hostOverride?: unknown
): Promise<FileUnlockInspectionResult> {
  const validation = validateTargetPath(rawTargetPath)
  if (!validation.valid) {
    return {
      ok: false,
      targetPath: validation.normalizedPath,
      isDirectory: false,
      isUnlocked: false,
      processes: [],
      errorCode: validation.errorCode ?? 'INVALID_PATH',
      error: resolveErrorMessage(validation, t('errInvalidPathShort'))
    }
  }

  const res = await callHostTransport<Record<string, unknown>>(
    'file_unlock',
    { action: 'inspect', targetPath: validation.normalizedPath },
    hostOverride
  )

  if (!res.ok || !res.data || res.data.success === false) {
    const rawErrText = String(res.data?.error ?? res.error ?? '')
    const errCode = extractErrorCode(rawErrText, res.data?.errorCode ?? res.errorCode)
    return {
      ok: false,
      targetPath: validation.normalizedPath,
      isDirectory: false,
      isUnlocked: false,
      processes: [],
      errorCode: errCode,
      error: resolveErrorMessage(res.data?.error ? res.data : res, t('errInspectLocksFailed'))
    }
  }

  const rawList = Array.isArray(res.data.processes) ? res.data.processes : []
  const resolvedTarget = String(res.data.targetPath ?? validation.normalizedPath)
  if (typeof res.data.sessionId === 'string' && res.data.sessionId) {
    activeSessionByPath.set(sessionPathKey(validation.normalizedPath), res.data.sessionId)
    activeSessionByPath.set(sessionPathKey(resolvedTarget), res.data.sessionId)
  }

  const processes = rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => normalizeLockingProcess(item, resolvedTarget))

  const partial = res.data.partial === true
  return {
    ok: true,
    targetPath: resolvedTarget,
    isDirectory: Boolean(res.data.isDirectory),
    isUnlocked: processes.length === 0 && !partial,
    processes,
    ...(partial ? { partial } : {})
  }
}

async function ensureSessionId(targetPath: string, hostOverride?: unknown): Promise<string | null> {
  const existing = activeSessionByPath.get(sessionPathKey(targetPath))
  if (existing) return existing
  const inspected = await inspectTargetLocks(targetPath, hostOverride)
  if (!inspected.ok) return null
  return activeSessionByPath.get(sessionPathKey(inspected.targetPath)) ?? activeSessionByPath.get(sessionPathKey(targetPath)) ?? null
}

async function performPostUnlockMutation(
  sessionId: string,
  targetPath: string,
  options: { trashAfterUnlock?: boolean; renameTo?: string },
  hostOverride?: unknown
): Promise<{ ok: true; trashed: boolean; renamedPath?: string } | { ok: false; errorCode: string; error: string }> {
  if (options.trashAfterUnlock) {
    const trashRes = await callHostTransport<Record<string, unknown>>(
      'file_unlock',
      { action: 'trash', sessionId },
      hostOverride
    )
    activeSessionByPath.delete(sessionPathKey(targetPath))
    if (!trashRes.ok || !trashRes.data || trashRes.data.success === false || trashRes.data.status !== 'trashed') {
      const rawErrText = String(trashRes.data?.error ?? trashRes.error ?? '')
      return {
        ok: false,
        errorCode: extractErrorCode(rawErrText, trashRes.data?.errorCode ?? trashRes.errorCode ?? 'TRASH_FAILED'),
        error: resolveErrorMessage(trashRes.data?.error ? trashRes.data : trashRes, t('errTrashFailed'))
      }
    }
    return { ok: true, trashed: true }
  }

  if (options.renameTo) {
    const renameRes = await callHostTransport<Record<string, unknown>>(
      'file_unlock',
      { action: 'rename', sessionId, name: options.renameTo },
      hostOverride
    )
    activeSessionByPath.delete(sessionPathKey(targetPath))
    if (!renameRes.ok || !renameRes.data || renameRes.data.success === false || renameRes.data.status !== 'renamed') {
      const rawErrText = String(renameRes.data?.error ?? renameRes.error ?? '')
      return {
        ok: false,
        errorCode: extractErrorCode(rawErrText, renameRes.data?.errorCode ?? renameRes.errorCode ?? 'RENAME_FAILED'),
        error: resolveErrorMessage(renameRes.data?.error ? renameRes.data : renameRes, t('errUnlockPathFailed'))
      }
    }
    return {
      ok: true,
      trashed: false,
      ...(typeof renameRes.data.targetPath === 'string' ? { renamedPath: renameRes.data.targetPath } : {})
    }
  }

  return { ok: true, trashed: false }
}

export async function unlockSingleProcess(
  proc: LockingProcessItem,
  targetPath: string,
  options: {
    trashAfterUnlock?: boolean
    renameTo?: string
    mode?: 'graceful' | 'force'
  } = {},
  hostOverride?: unknown
): Promise<FileUnlockExecutionResult> {
  if (!proc || !Number.isInteger(proc.pid) || proc.pid <= 0) {
    return {
      ok: false,
      unlockedCount: 0,
      skippedProtectedCount: 0,
      errorCode: 'INVALID_PID',
      error: t('errInvalidPid')
    }
  }

  if (proc.isProtected || isKernelProtectedProcess(proc.pid, proc.name)) {
    return {
      ok: false,
      pid: proc.pid,
      expectedName: proc.name,
      unlockedCount: 0,
      skippedProtectedCount: 1,
      errorCode: 'PROCESS_PROTECTED',
      error: t('errProcessProtectedSingle', { name: proc.name, pid: proc.pid })
    }
  }

  const normalizedTarget = sanitizeInputPath(targetPath || proc.lockedPath)
  const sessionId = await ensureSessionId(normalizedTarget, hostOverride)
  if (!sessionId) {
    return {
      ok: false,
      pid: proc.pid,
      expectedName: proc.name,
      unlockedCount: 0,
      skippedProtectedCount: 0,
      errorCode: 'LOCK_RECHECK_FAILED',
      error: t('errInspectLocksFailed')
    }
  }

  const res = await callHostTransport<Record<string, unknown>>(
    'file_unlock',
    {
      action: 'terminate',
      sessionId,
      pids: [proc.pid],
      mode: options.mode ?? 'force'
    },
    hostOverride
  )

  if (!res.ok || !res.data || res.data.success === false) {
    const failures = Array.isArray(res.data?.failures) ? (res.data.failures as Array<Record<string, unknown>>) : []
    const firstFailureMsg = typeof failures[0]?.message === 'string' ? failures[0].message : ''
    const rawErrText = firstFailureMsg || String(res.data?.refreshError ?? res.data?.error ?? res.error ?? '')
    const errCode = extractErrorCode(rawErrText, res.data?.errorCode ?? res.errorCode)
    return {
      ok: false,
      pid: proc.pid,
      expectedName: proc.name,
      unlockedCount: 0,
      skippedProtectedCount: errCode === 'PROCESS_PROTECTED' ? 1 : 0,
      errorCode: errCode,
      error: resolveErrorMessage(rawErrText ? { error: rawErrText, errorCode: errCode } : res, t('errUnlockPathFailed'))
    }
  }

  const explorerRestarted = Boolean(res.data.explorerRestarted)
  const post = await performPostUnlockMutation(sessionId, normalizedTarget, options, hostOverride)
  if (!post.ok) {
    return {
      ok: false,
      pid: proc.pid,
      expectedName: proc.name,
      unlockedCount: 1,
      skippedProtectedCount: 0,
      explorerRestarted,
      errorCode: post.errorCode,
      error: post.error
    }
  }

  return {
    ok: true,
    pid: proc.pid,
    expectedName: proc.name,
    unlockedCount: 1,
    skippedProtectedCount: 0,
    explorerRestarted,
    trashed: post.trashed,
    ...(post.renamedPath ? { renamedPath: post.renamedPath } : {})
  }
}

export async function unlockAllProcesses(
  processes: LockingProcessItem[],
  targetPath: string,
  options: {
    trashAfterUnlock?: boolean
    renameTo?: string
    mode?: 'graceful' | 'force'
  } = {},
  hostOverride?: unknown
): Promise<FileUnlockExecutionResult> {
  const validation = validateTargetPath(targetPath)
  if (!validation.valid) {
    return {
      ok: false,
      unlockedCount: 0,
      skippedProtectedCount: 0,
      errorCode: validation.errorCode ?? 'INVALID_PATH',
      error: resolveErrorMessage(validation, t('errTargetPathInvalid'))
    }
  }

  const killable = processes.filter((p) => !p.isProtected && !isKernelProtectedProcess(p.pid, p.name))
  const protectedCount = processes.length - killable.length

  if (processes.length > 0 && killable.length === 0) {
    return {
      ok: false,
      unlockedCount: 0,
      skippedProtectedCount: protectedCount,
      errorCode: 'PROCESS_PROTECTED',
      error: t('errProcessProtectedAll')
    }
  }

  const sessionId = await ensureSessionId(validation.normalizedPath, hostOverride)
  if (!sessionId) {
    return {
      ok: false,
      unlockedCount: 0,
      skippedProtectedCount: protectedCount,
      errorCode: 'LOCK_RECHECK_FAILED',
      error: t('errInspectLocksFailed')
    }
  }

  let unlockedCount = 0
  let explorerRestarted = false

  if (killable.length > 0) {
    const res = await callHostTransport<Record<string, unknown>>(
      'file_unlock',
      {
        action: 'terminate',
        sessionId,
        pids: killable.map((p) => p.pid),
        mode: options.mode ?? 'force'
      },
      hostOverride
    )
    const terminated = Array.isArray(res.data?.terminated) ? res.data.terminated.length : 0
    unlockedCount = terminated
    explorerRestarted = Boolean(res.data?.explorerRestarted)
    if (!res.ok || !res.data || res.data.success === false) {
      const failures = Array.isArray(res.data?.failures) ? (res.data.failures as Array<Record<string, unknown>>) : []
      const firstFailureMsg = typeof failures[0]?.message === 'string' ? failures[0].message : ''
      const rawErrText = firstFailureMsg || String(res.data?.refreshError ?? res.data?.error ?? res.error ?? '')
      const errCode = extractErrorCode(rawErrText, res.data?.errorCode ?? res.errorCode)
      return {
        ok: false,
        unlockedCount,
        skippedProtectedCount: protectedCount,
        explorerRestarted,
        errorCode: errCode,
        error: resolveErrorMessage(rawErrText ? { error: rawErrText, errorCode: errCode } : res, t('errUnlockPathFailed'))
      }
    }
  }

  let trashed = false
  let renamedPath: string | undefined
  if (protectedCount === 0 && (options.trashAfterUnlock || options.renameTo)) {
    const post = await performPostUnlockMutation(sessionId, validation.normalizedPath, options, hostOverride)
    if (!post.ok) {
      return {
        ok: false,
        unlockedCount,
        skippedProtectedCount: protectedCount,
        explorerRestarted,
        errorCode: post.errorCode,
        error: post.error
      }
    }
    trashed = post.trashed
    renamedPath = post.renamedPath
  }

  return {
    ok: true,
    unlockedCount,
    skippedProtectedCount: protectedCount,
    explorerRestarted,
    trashed,
    ...(renamedPath ? { renamedPath } : {})
  }
}

export async function unlockAndTrashTarget(
  processes: LockingProcessItem[],
  targetPath: string,
  hostOverride?: unknown
): Promise<FileUnlockExecutionResult> {
  return unlockAllProcesses(
    processes,
    targetPath,
    { trashAfterUnlock: true },
    hostOverride
  )
}

export async function ejectRemovableDrive(
  drive: string,
  hostOverride?: unknown
): Promise<{ ok: boolean; drive: string; ejected: boolean; error?: string }> {
  const res = await callHostTransport<Record<string, unknown>>(
    'file_unlock',
    { action: 'eject', drive: sanitizeInputPath(drive) },
    hostOverride
  )
  if (!res.ok || !res.data || res.data.success === false || res.data.ejected !== true) {
    return {
      ok: false,
      drive,
      ejected: false,
      error: resolveErrorMessage(res.data?.error ? res.data : res, t('errUnlockPathFailed'))
    }
  }
  return { ok: true, drive: String(res.data.drive ?? drive), ejected: true }
}

export async function finishWindowsUnlockSession(
  action: 'cancel' | 'close',
  hostOverride?: unknown
): Promise<void> {
  if (action === 'close') activeSessionByPath.clear()
  await callHostTransport('file_unlock', { action }, hostOverride)
}

export function filterLockingProcesses(
  processes: LockingProcessItem[],
  filter: UnlockProcessFilter,
  query: string
): LockingProcessItem[] {
  const q = sanitizeInputPath(query).toLowerCase()
  const isPathQuery = looksLikeFilePath(query)

  return processes.filter((proc) => {
    if (filter === 'killable' && proc.isProtected) return false
    if (filter === 'protected' && !proc.isProtected) return false
    if (!q || isPathQuery) return true
    return (
      proc.name.toLowerCase().includes(q) ||
      String(proc.pid).includes(q) ||
      proc.executablePath.toLowerCase().includes(q) ||
      proc.serviceTypeLabel.toLowerCase().includes(q)
    )
  })
}

export async function revealLockedTargetInFolder(
  targetPath: string,
  hostOverride?: unknown
): Promise<boolean> {
  return showRealItemInFolder(sanitizeInputPath(targetPath), hostOverride)
}

export async function revealProcessExecutableInFolder(
  executablePath: string,
  hostOverride?: unknown
): Promise<boolean> {
  return showRealItemInFolder(sanitizeInputPath(executablePath), hostOverride)
}

export async function openUnlockedTarget(
  targetPath: string,
  hostOverride?: unknown
): Promise<boolean> {
  return openRealPath(sanitizeInputPath(targetPath), hostOverride)
}

export async function copyProcessInfoToClipboard(
  text: string,
  hostOverride?: unknown
): Promise<boolean> {
  return writeRealClipboardText(text, hostOverride)
}

export function extractDroppedUnlockPath(envelopeOrPayload: unknown): string {
  const raw = envelopeOrPayload && typeof envelopeOrPayload === 'object'
    ? (envelopeOrPayload as { payload?: { files?: unknown }; files?: unknown })
    : {}
  const list = Array.isArray(raw.payload?.files) ? raw.payload!.files : Array.isArray(raw.files) ? raw.files : []
  for (const item of list) {
    if (typeof item === 'string') {
      const cleaned = sanitizeInputPath(item)
      if (cleaned) return cleaned
    }
  }
  return ''
}

export async function selectUnlockTarget(
  directory: boolean,
  hostOverride?: unknown
): Promise<{ canceled: boolean; path: string; error?: string }> {
  const res = await callHostTransport<Record<string, unknown>>(
    'window_show_open_dialog',
    {
      title: directory ? t('dialogSelectDir') : t('dialogSelectFile'),
      properties: [directory ? 'openDirectory' : 'openFile']
    },
    hostOverride
  )
  if (!res.ok) {
    return { canceled: false, path: '', error: resolveErrorMessage(res, t('errOpenSelectFailed')) }
  }
  const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>
  if (data.canceled === true) {
    return { canceled: true, path: '' }
  }
  const rawList = Array.isArray(data.filePaths) ? data.filePaths : []
  const firstFromList =
    typeof rawList[0] === 'string'
      ? rawList[0]
      : rawList[0] && typeof rawList[0] === 'object' && typeof (rawList[0] as { path?: unknown }).path === 'string'
        ? String((rawList[0] as { path: string }).path)
        : ''
  const rawPath =
    typeof data.filePath === 'string' && data.filePath.trim()
      ? data.filePath
      : typeof data.folderPath === 'string' && data.folderPath.trim()
        ? data.folderPath
        : firstFromList
  const cleaned = sanitizeInputPath(rawPath)
  if (!cleaned) {
    return { canceled: false, path: '', error: t('errSelectNoPath') }
  }
  return { canceled: false, path: cleaned }
}
