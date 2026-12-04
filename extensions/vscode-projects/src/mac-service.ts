import { Clipboard } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { extractErrorCode, extractHostCode, extractRawErrorText, resolveErrorMessage } from './error-i18n.js'
export interface MacProject { id: string; path: string; name: string; editor: string; editorName: string; family: 'vsc' | 'jetbrains'; kind: 'folder' | 'workspace'; lastOpenedMs: number | null; gitBranch: string | null; pathState: 'available' | 'missing' | 'unreadable'; pathError: string | null; isCustom?: boolean }
export interface MacProjectsReport { projects: MacProject[]; warnings: string[]; sourcesRead: number; skippedRemote: number }

export type OtherEditorId = 'vscode' | 'cursor' | 'trae' | 'windsurf'
export interface OtherEditorOption {
  id: OtherEditorId
  name: string
  cli: string
  matchEditors: readonly string[]
}
export const OTHER_EDITORS: readonly OtherEditorOption[] = [
  { id: 'vscode', name: 'VS Code', cli: 'code', matchEditors: ['vscode', 'vscode-insiders'] },
  { id: 'cursor', name: 'Cursor', cli: 'cursor', matchEditors: ['cursor'] },
  { id: 'trae', name: 'Trae', cli: 'trae', matchEditors: ['trae', 'trae-cn'] },
  { id: 'windsurf', name: 'Windsurf', cli: 'windsurf', matchEditors: ['windsurf'] }
]

interface Bridge { transport?: { methods?: Record<string, (request: unknown) => Promise<{ success?: boolean; data?: unknown; error?: { message?: string } }>> } }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
let sequence = 0
export const projectOperationId = () => `projects_${Date.now()}_${++sequence}`
export async function projectsInvoke(method: string, params: Record<string, unknown>) {
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.[method]
  if (!invoke) throw new Error(t('errUpgradeClient'))
  const result = await invoke({ messageId: projectOperationId(), params, timeoutMs: 25000 })
  if (result?.success !== true || !record(result.data) || result.data.success !== true) throw new Error(resolveErrorMessage(result?.error, t('errOperationUnconfirmed')))
  return result.data
}
export async function scanMacProjects(operationId: string): Promise<MacProjectsReport> {
  const data = await projectsInvoke('recent_projects', { action: 'scan', operationId })
  if (!Array.isArray(data.projects) || data.projects.length > 5000 || !Array.isArray(data.warnings) || data.warnings.some(w => typeof w !== 'string') ||
      !Number.isSafeInteger(data.sourcesRead) || Number(data.sourcesRead) < 0 || !Number.isSafeInteger(data.skippedRemote) || Number(data.skippedRemote) < 0) throw new Error(t('errIncompleteScan'))
  const ids = new Set<string>()
  for (const p of data.projects) {
    if (!record(p) || typeof p.id !== 'string' || !/^[a-f0-9]{64}$/.test(p.id) || ids.has(p.id) ||
        !['path', 'name', 'editor', 'editorName'].every(k => typeof p[k] === 'string') || !/^(\/|[A-Za-z]:\\|\\\\)/.test(String(p.path)) ||
        (typeof p.family !== 'string' || !['vsc', 'jetbrains'].includes(p.family)) || (typeof p.kind !== 'string' || !['folder', 'workspace'].includes(p.kind)) ||
        (typeof p.pathState !== 'string' || !['available', 'missing', 'unreadable'].includes(p.pathState)) ||
        (p.lastOpenedMs !== null && (!Number.isSafeInteger(p.lastOpenedMs) || Number(p.lastOpenedMs) <= 0)) ||
        (p.gitBranch !== null && typeof p.gitBranch !== 'string') || (p.pathError !== null && typeof p.pathError !== 'string')) throw new Error(t('errInvalidProjectEntry'))
    ids.add(p.id)
  }
  // 一份历史都没读到却有警告：把具体原因带出来，不用笼统的"检查权限"盖掉真实错误
  if (!data.sourcesRead && data.warnings.length) throw new Error(t('errScanHistoryFailed', { details: (data.warnings as string[]).slice(0, 3).join('; ') }))
  if (!data.sourcesRead && data.projects.length) throw new Error(t('errMissingSourceRecords'))
  return data as unknown as MacProjectsReport
}
export async function openMacProject(project: MacProject, action: 'open' | 'terminal') {
  const result = await projectsInvoke('recent_projects', { action, id: project.id })
  if (result.accepted !== true || result.id !== project.id || result.action !== action) throw new Error(t('errOpenUnconfirmed'))
}
/** 宿主打开失败时常带 Node 原始错误（ENOENT / EACCES），换成用户看得懂的中文说明，保留原文便于排查 */
export function describeOpenError(error: unknown, project: Pick<MacProject, 'path'>) {
  const raw = error instanceof Error ? error.message : String(error)
  // 只有报错指向项目路径本身才改写；编辑器程序缺失等其他 ENOENT 保留原文，避免误报成项目被删除
  if (!raw.includes(project.path)) return raw
  if (/\bENOENT\b|\bENOTDIR\b/.test(raw)) return t('errPathNotFound', { path: project.path })
  if (/\bEACCES\b|\bEPERM\b/.test(raw)) return t('errPathPermission', { path: project.path, raw })
  return raw
}
export const cancelMacProjects = (operationId: string) => projectsInvoke('recent_projects', { action: 'cancel', operationId })
export const PINNED_PROJECTS_STORAGE_KEY = 'ztools-vscode-projects-pinned-v1'
export function normalizePinnedProjectIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}
export function togglePinnedProjectId(pinnedIds: string[], id: string): { next: string[]; pinned: boolean } {
  if (pinnedIds.includes(id)) {
    return { next: pinnedIds.filter(item => item !== id), pinned: false }
  }
  return { next: [id, ...pinnedIds], pinned: true }
}
export function sortProjectsWithPinned(items: MacProject[], pinnedIds: string[]): MacProject[] {
  if (!pinnedIds.length) return items
  const rank = new Map(pinnedIds.map((id, index) => [id, index]))
  return [...items].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER
    return ra - rb
  })
}
export async function revealMacProjectInFolder(project: Pick<MacProject, 'path'>): Promise<void> {
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.shell_show_item_in_folder
  if (!invoke) throw new Error(t('errUpgradeClient'))
  const result = await invoke({ messageId: projectOperationId(), params: { fullPath: project.path }, timeoutMs: 25000 })
  if (result?.success !== true || (record(result.data) && result.data.success === false)) {
    throw new Error(resolveErrorMessage(result?.error ?? result?.data, t('errOperationUnconfirmed')))
  }
}
export function filterMacProjects(items: MacProject[], query: string, family: string, hideMissing: boolean) {
  const q = query.trim().toLocaleLowerCase()
  return items.filter(p => (family === 'all' || p.family === family) && (!hideMissing || p.pathState !== 'missing') &&
    [p.name, p.path, p.editorName, p.gitBranch || ''].some(v => v.toLocaleLowerCase().includes(q)))
}

export function normalizeProjectPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim()
  if (!trimmed) return ''
  // 去除末尾多余斜杠（保留盘符根目录如 C:\ 或 /）
  const stripped = trimmed.length > 1 && !/^[A-Za-z]:[\\/]$/.test(trimmed)
    ? trimmed.replace(/[\\/]+$/, '')
    : trimmed
  if (/^[A-Za-z]:[\\/]/.test(stripped)) {
    return stripped.replace(/\//g, '\\').toLowerCase()
  }
  return stripped.replace(/\\/g, '/')
}

export function buildEditorCliCommand(editorId: OtherEditorId, projectPath: string): string {
  const option = OTHER_EDITORS.find(e => e.id === editorId)
  const cli = option ? option.cli : editorId
  const escaped = projectPath.replace(/"/g, '\\"')
  return `${cli} "${escaped}"`
}

export function findMatchingEditorProject(
  allProjects: readonly MacProject[],
  targetPath: string,
  targetEditor: OtherEditorId
): MacProject | undefined {
  const option = OTHER_EDITORS.find(e => e.id === targetEditor)
  if (!option) return undefined
  const targetNorm = normalizeProjectPath(targetPath)
  if (!targetNorm) return undefined
  return allProjects.find(
    p => !p.isCustom && option.matchEditors.includes(p.editor) && normalizeProjectPath(p.path) === targetNorm
  )
}

export async function openProjectWithOtherEditor(
  project: MacProject,
  targetEditor: OtherEditorId,
  allProjects: readonly MacProject[]
): Promise<{ mode: 'launched'; editorName: string } | { mode: 'copied-cli'; editorName: string; command: string }> {
  const option = OTHER_EDITORS.find(e => e.id === targetEditor)
  const editorName = option?.name ?? targetEditor
  const matched = findMatchingEditorProject(allProjects, project.path, targetEditor)
  if (matched) {
    await openMacProject(matched, 'open')
    return { mode: 'launched', editorName }
  }
  const command = buildEditorCliCommand(targetEditor, project.path)
  await Clipboard.copy(command)
  return { mode: 'copied-cli', editorName, command }
}

export async function openPathInSystem(targetPath: string): Promise<void> {
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.shell_open_path
  if (!invoke) throw new Error(t('errUpgradeClient'))
  const result = await invoke({ messageId: projectOperationId(), params: { fullPath: targetPath }, timeoutMs: 25000 })
  if (result?.success !== true || (record(result.data) && result.data.success === false)) {
    throw new Error(resolveErrorMessage(result?.error ?? result?.data, t('errOperationUnconfirmed')))
  }
}

export const CUSTOM_SCAN_DIRS_STORAGE_KEY = 'ztools-vscode-projects-custom-dirs-v1'

export function normalizeCustomScanDirs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed)) continue
    const norm = normalizeProjectPath(trimmed)
    if (!norm || seen.has(norm)) continue
    seen.add(norm)
    out.push(trimmed)
  }
  return out
}

export function addCustomScanDir(dirs: readonly string[], dirPath: string): { next: string[]; added: boolean } {
  const trimmed = (dirPath || '').trim()
  if (!trimmed || !/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed)) {
    return { next: [...dirs], added: false }
  }
  const norm = normalizeProjectPath(trimmed)
  if (dirs.some(d => normalizeProjectPath(d) === norm)) {
    return { next: [...dirs], added: false }
  }
  return { next: [...dirs, trimmed], added: true }
}

export function removeCustomScanDir(dirs: readonly string[], dirPath: string): string[] {
  const norm = normalizeProjectPath(dirPath)
  return dirs.filter(d => normalizeProjectPath(d) !== norm)
}

export async function selectCustomScanFolder(title: string, defaultPath?: string): Promise<string | null> {
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.window_show_select_folder_dialog
  if (!invoke) throw new Error(t('scanDirsPickerUnavailable'))
  const params = defaultPath ? { title, defaultPath } : { title }
  const result = await invoke({ messageId: projectOperationId(), params, timeoutMs: 120000 })
  if (result?.success !== true || !record(result.data)) {
    throw new Error(resolveErrorMessage(result?.error ?? result?.data, t('scanDirsPickerUnavailable')))
  }
  if (result.data.canceled === true) return null
  const folderPath = typeof result.data.folderPath === 'string' ? result.data.folderPath.trim() : ''
  return folderPath || null
}

function isPermissionDeniedError(source: unknown): boolean {
  const code = extractErrorCode(source).toUpperCase()
  const hostCode = extractHostCode(source).toUpperCase()
  if (code === 'PERMISSION_DENIED' || code === 'EACCES' || code === 'EPERM' || hostCode === 'PERMISSION_DENIED' || hostCode === 'EACCES' || hostCode === 'EPERM') {
    return true
  }
  const raw = extractRawErrorText(source)
  // i18n-allow: legacy host fallback
  return /\b(?:PERMISSION_DENIED|EACCES|EPERM)\b|permission denied|access denied/i.test(raw) || /未由当前窗口授权|拒绝访问|未授权/.test(raw)
}

const IGNORED_CUSTOM_DIR_NAMES = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', '__pycache__', '.git', '.svn', '.hg', '.idea', '.vscode'
])

function joinChildPath(parent: string, name: string): string {
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/'
  if (parent.endsWith('/') || parent.endsWith('\\')) return `${parent}${name}`
  return `${parent}${sep}${name}`
}

export async function scanCustomScanDirs(
  dirs: readonly string[]
): Promise<{ projects: MacProject[]; warnings: string[]; unauthorizedDirs: string[] }> {
  if (!dirs.length) return { projects: [], warnings: [], unauthorizedDirs: [] }
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.filesystem_get_directory_contents
  if (!invoke) return { projects: [], warnings: [], unauthorizedDirs: [] }

  const projects: MacProject[] = []
  const warnings: string[] = []
  const unauthorizedDirs: string[] = []
  const seen = new Set<string>()
  const seenUnauthorized = new Set<string>()
  const recordUnauthorized = (dir: string) => {
    const norm = normalizeProjectPath(dir) || dir
    if (seenUnauthorized.has(norm)) return
    seenUnauthorized.add(norm)
    unauthorizedDirs.push(dir)
  }

  for (const dir of dirs) {
    try {
      const result = await invoke({ messageId: projectOperationId(), params: { path: dir }, timeoutMs: 15000 })
      if (result?.success !== true || !record(result.data) || !Array.isArray(result.data.files)) {
        const errSource = result?.error ?? result?.data ?? result
        if (isPermissionDeniedError(result) || isPermissionDeniedError(errSource)) {
          recordUnauthorized(dir)
        } else {
          warnings.push(t('scanDirsReadFailed', { dir, reason: resolveErrorMessage(errSource, t('errOperationUnconfirmed')) }))
        }
        continue
      }
      for (const rawEntry of result.data.files) {
        if (!record(rawEntry)) continue
        const isDirectory = rawEntry.isDirectory === true || rawEntry.type === 'directory'
        if (!isDirectory) continue
        const name = typeof rawEntry.name === 'string' ? rawEntry.name.trim() : ''
        if (!name || name.startsWith('.') || IGNORED_CUSTOM_DIR_NAMES.has(name.toLowerCase())) continue
        const fullPath = typeof rawEntry.path === 'string' && rawEntry.path.trim()
          ? rawEntry.path.trim()
          : joinChildPath(dir, name)
        const norm = normalizeProjectPath(fullPath)
        if (!norm || seen.has(norm)) continue
        seen.add(norm)
        const mtimeMs = typeof rawEntry.mtimeMs === 'number' && Number.isFinite(rawEntry.mtimeMs) && rawEntry.mtimeMs > 0
          ? Math.floor(rawEntry.mtimeMs)
          : null
        projects.push({
          id: `custom:${norm}`,
          path: fullPath,
          name,
          editor: 'vscode',
          editorName: t('tagCustomDir'),
          family: 'vsc',
          kind: 'folder',
          lastOpenedMs: mtimeMs,
          gitBranch: null,
          pathState: 'available',
          pathError: null,
          isCustom: true
        })
      }
    } catch (e) {
      if (isPermissionDeniedError(e)) {
        recordUnauthorized(dir)
      } else {
        warnings.push(t('scanDirsReadFailed', { dir, reason: e instanceof Error ? e.message : String(e) }))
      }
    }
  }

  return { projects, warnings, unauthorizedDirs }
}

export function mergeProjectsWithCustom(
  ideProjects: readonly MacProject[],
  customProjects: readonly MacProject[]
): MacProject[] {
  if (!customProjects.length) return [...ideProjects]
  const existing = new Set(ideProjects.map(p => normalizeProjectPath(p.path)))
  const extras = customProjects.filter(p => !existing.has(normalizeProjectPath(p.path)))
  return [...ideProjects, ...extras]
}
