/**
 * 配置快照备份业务逻辑层（Win / Mac 双端 · 零外部依赖 · Wave 3 archive 薄原语）
 *
 * - 显式路径授权工作流：经 window_show_open_dialog 由用户显式选定待备份配置文件/目录与备份输出目录
 * - 明确拒绝系统特权文件（如 hosts 及 Windows/macOS 系统保护目录）混入普通备份流
 * - 默认硬排除私钥与敏感凭据（~/.ssh/id_*、*.pem、*.key、.env、*credentials*、*token*），仅允许显式二次确认勾选才纳入
 * - 计算逐文件 SHA-256 生成 ztools-snapshot-manifest.json，经 tool_archive_create 生成真实 ZIP（体积严格以真实 outputBytes 为准）
 * - 恢复前经 tool_archive_list 校验路径穿越（拦截 .. 与绝对路径）并输出目标路径 diff 与同名冲突列表；覆盖前自动备份原文件至回滚目录，解压失败自动回滚
 */

import {
  asRecord,
  callHostTransport,
  ensureRuntimeCapability,
  findCapability,
  formatBytes,
  nextMessageId,
  openDialogSelectPaths,
  openRealPath,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  showRealItemInFolder,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
} from './tool-runtime.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export {
  formatBytes,
  openDialogSelectPaths,
  pickOutputDirectoryDialog,
  queryRuntimeCapabilities,
  ensureRuntimeCapability,
  type ToolCapabilityStatus,
  type ToolRuntimeCapabilitiesSnapshot
}

export const BACKUP_REQUIRED_PRIMITIVES = ['archive.create', 'archive.list', 'archive.extract'] as const

export interface BackupCapabilitiesProbeResult {
  status: ToolCapabilityStatus
  missingPrimitives: string[]
  snapshot: ToolRuntimeCapabilitiesSnapshot | null
  error?: string
}

/** 探测配置快照备份与恢复所需的宿主归档薄原语运行能力 */
export async function probeBackupCapabilities(
  hostOverride?: unknown
): Promise<BackupCapabilitiesProbeResult> {
  const res = await queryRuntimeCapabilities(hostOverride)
  if (!res.ok || !res.data) {
    return {
      status: 'ready',
      missingPrimitives: [],
      snapshot: null,
      ...(res.error ? { error: resolveErrorMessage(res, '') } : {})
    }
  }
  const missingPrimitives: string[] = []
  let hasUnsupported = false
  let hasNeedsProvisioning = false
  for (const primitiveId of BACKUP_REQUIRED_PRIMITIVES) {
    const cap = findCapability(res.data, primitiveId)
    if (!cap || cap.status === 'unsupported') {
      hasUnsupported = true
      missingPrimitives.push(primitiveId)
    } else if (cap.status === 'needs_provisioning') {
      hasNeedsProvisioning = true
      missingPrimitives.push(primitiveId)
    }
  }
  const status: ToolCapabilityStatus = hasUnsupported
    ? 'unsupported'
    : hasNeedsProvisioning
      ? 'needs_provisioning'
      : 'ready'
  return { status, missingPrimitives, snapshot: res.data }
}

/** 按需准备配置快照备份与恢复所需的宿主归档引擎 */
export async function ensureBackupEngines(
  hostOverride?: unknown
): Promise<{ ok: boolean; status: ToolCapabilityStatus; provisioned: string[]; error?: string }> {
  const provisioned: string[] = []
  for (const primitiveId of BACKUP_REQUIRED_PRIMITIVES) {
    const ensureResult = await ensureRuntimeCapability(primitiveId, hostOverride)
    if (!ensureResult.ok) {
      return { ok: false, status: 'needs_provisioning', provisioned, error: resolveErrorMessage(ensureResult, t('toastEnsureEnginesFail')) }
    }
    if (ensureResult.data?.status === 'unsupported') {
      return { ok: false, status: 'unsupported', provisioned, error: t('errEngineUnsupported') }
    }
    if (ensureResult.data?.provisioned) provisioned.push(primitiveId)
  }
  return { ok: true, status: 'ready', provisioned }
}

export const SNAPSHOT_MANIFEST_FILENAME = 'ztools-snapshot-manifest.json'
// 宿主 archive.extract 的条目筛选最多接收 4096 项，根清单占一项。
const MAX_SNAPSHOT_FILES = 4096 - 1

export interface AuthorizedBackupSource {
  id: string
  path: string
  name: string
  isSensitive: boolean
}

export interface SnapshotManifestFileEntry {
  path: string
  relativeName: string
  kind: 'file' | 'directory'
  sizeBytes: number | null
  sha256: string | null
}

const SENSITIVE_BASENAME_PATTERN = /(?:^|[\\/])(?:\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)|[^\\/]*\.(?:pem|key|p12|pfx)|[^\\/]*(?:credentials|token)[^\\/]*)$/i

function decodeFileContent(value: string): Uint8Array {
  if (/^[A-Za-z0-9+/]*={0,2}$/.test(value) && value.length % 4 === 0) {
    try {
      const binary = atob(value)
      return Uint8Array.from(binary, (char) => char.charCodeAt(0))
    } catch {
      // Compatibility with bridges that ignore the requested encoding.
    }
  }
  return new TextEncoder().encode(value)
}

function isSensitiveArchiveEntry(entryPath: string): boolean {
  return SENSITIVE_BASENAME_PATTERN.test(entryPath)
}

export interface SnapshotManifestPayload {
  schemaVersion: 1
  createdAt: string
  files: SnapshotManifestFileEntry[]
  excludedSensitivePaths: string[]
}

export interface CreateBackupSnapshotResult {
  ok: boolean
  taskId: string
  archivePath: string
  outputBytes: number
  entryCount: number
  includedPaths: string[]
  excludedSensitivePaths: string[]
  manifest: SnapshotManifestPayload | null
  message: string
  error?: string
}

export interface RestoreDiffItem {
  entryPath: string
  targetPath: string
  sizeBytes: number
  compressedBytes?: number
  mtimeMs?: number
  encrypted?: boolean
  isConflict: boolean
}

export interface RestorePreviewResult {
  ok: boolean
  archivePath: string
  targetDir: string
  entries: RestoreDiffItem[]
  conflicts: RestoreDiffItem[]
  newFiles: RestoreDiffItem[]
  blockedEntries: string[]
  manifestEntry?: RestoreDiffItem
  error?: string
}

export interface RestoreExecutionResult {
  ok: boolean
  taskId: string
  targetDir: string
  extractedCount: number
  rollbackDir: string
  backedUpConflicts: number
  rolledBack: boolean
  message: string
  error?: string
}

/** 跨平台纯 TS RFC 6234 SHA-256 计算（Win / Mac / 浏览器沙箱零外部依赖） */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export function sha256Hex(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('')
}

function normalizeSlash(p: string): string {
  return String(p || '').trim().replace(/\\/g, '/')
}

function baseNameOf(p: string): string {
  const norm = normalizeSlash(p).replace(/\/+$/, '')
  return norm.split('/').pop() || norm
}

function joinPath(dir: string, rel: string): string {
  const isWin = /^[A-Za-z]:/.test(dir) || dir.includes('\\')
  const sep = isWin ? '\\' : '/'
  const cleanDir = dir.replace(/[\\/]+$/, '')
  const cleanRel = rel.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep)
  return `${cleanDir}${sep}${cleanRel}`
}

/** 校验路径穿越或绝对归档条目（用于恢复前安全拦截） */
export function isPathTraversalEntry(entryPath: string): boolean {
  const raw = String(entryPath || '')
  if (!raw || raw.includes('\0')) return true
  const norm = raw.replace(/\\/g, '/')
  if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm)) return true
  return norm.split('/').some((seg) => seg === '..')
}

/** 校验系统特权文件与双端系统核心保护目录（明确拒绝 hosts 等系统特权文件混入普通备份流） */
export function isPrivilegedSystemFile(targetPath: string): boolean {
  const norm = normalizeSlash(targetPath).toLowerCase()
  if (!norm) return true
  // 任何 Windows/macOS 系统 hosts 文件均严禁混入普通备份流
  if (/(?:^|\/)(?:drivers\/etc\/hosts|private\/etc\/hosts|etc\/hosts|hosts)$/.test(norm)) {
    return true
  }
  // Windows 与 macOS 系统保护目录
  if (
    /^[a-z]:\/(?:windows|program files|program files \(x86\)|programdata)(?:\/|$)/.test(norm) ||
    /^\/(?:system|private\/etc|etc|usr\/bin|usr\/sbin|bin|sbin|library\/launchdaemons)(?:\/|$)/.test(norm)
  ) {
    return true
  }
  return false
}

/** 校验是否为私钥或敏感凭据文件（默认硬排除：~/.ssh/id_*、*.pem、*.key、.env、*credentials*、*token*） */
export function isSensitiveCredentialPath(filePath: string): boolean {
  const norm = normalizeSlash(filePath).toLowerCase()
  const name = baseNameOf(norm)
  if (!name) return false
  // SSH 私钥（保留 .pub 公钥，排除 id_rsa / id_ed25519 / id_ecdsa / id_dsa 等私钥）
  if (/(?:^|\/)\.ssh\/id_[^/]+$/.test(norm) && !name.endsWith('.pub')) return true
  if (/^id_(?:rsa|ed25519|ecdsa|dsa)$/.test(name)) return true
  // 私钥证书扩展名
  if (/\.(?:pem|key|p12|pfx)$/.test(name)) return true
  // .env 及其变体
  if (name === '.env' || name.startsWith('.env.')) return true
  // 凭据与令牌文件
  if (name.includes('credentials') || name.includes('token')) return true
  return false
}

export function buildAuthorizedSources(paths: readonly string[]): {
  accepted: AuthorizedBackupSource[]
  blockedPrivileged: string[]
} {
  const accepted: AuthorizedBackupSource[] = []
  const blockedPrivileged: string[] = []
  const seen = new Set<string>()
  for (const raw of paths) {
    // 去掉末尾分隔符（保留 / 与 C:\ 这类根），避免同一目录以 /a/b 与 /a/b/ 两种写法重复入选
    const clean = String(raw || '').trim().replace(/(?<=[^\\/:])[\\/]+$/, '')
    if (!clean) continue
    if (isPrivilegedSystemFile(clean) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(clean)) {
      blockedPrivileged.push(clean)
      continue
    }
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    accepted.push({
      id: `src:${key}`,
      path: clean,
      name: baseNameOf(clean),
      isSensitive: isSensitiveCredentialPath(clean)
    })
  }
  return { accepted, blockedPrivileged }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function buildSnapshotArchivePath(outputDir: string, now: Date = new Date()): string {
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  return joinPath(outputDir, `ztools-config-snapshot-${stamp}.zip`)
}

async function computeFileManifestEntry(
  filePath: string,
  relativeName: string,
  hostOverride?: unknown
): Promise<{ ok: true; entry: SnapshotManifestFileEntry } | { ok: false; error: string }> {
  const readRes = await callHostTransport<unknown>('filesystem_read_file', { path: filePath, encoding: 'base64' }, hostOverride)
  const content = asRecord(readRes.data)?.content
  // 目录已在计划阶段展开，读不到文件就无法生成可验证的快照。
  if (!readRes.ok || typeof content !== 'string') {
    return { ok: false, error: t('errReadSourceFileFailed', {
      path: filePath, error: resolveErrorMessage(readRes, t('errCreateSnapshotFailed'))
    }) }
  }
  const bytes = decodeFileContent(content)
  return {
    ok: true,
    entry: { path: filePath, relativeName, kind: 'file', sizeBytes: bytes.byteLength, sha256: sha256Hex(bytes) }
  }
}

/** 归档内一个文件：真实路径 + 以授权源为根的相对条目名（与宿主 tool_archive_create 的命名规则一致） */
export interface PlannedArchiveFile {
  path: string
  relativeName: string
}

/** 单个归档路径段是否安全：非空、非 . / ..、不含分隔符与 NUL、不是盘符 */
function isSafeArchiveSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment.includes('..')) return false
  if (/[\\/\0]/.test(segment)) return false
  return !/^[A-Za-z]:$/.test(segment)
}

/**
 * 以授权源为根拼出归档相对路径：根为源的文件/目录名，后接各级子名。
 * 宿主 tool_archive_create 按同一规则命名条目（目录输入保留 <源目录名>/<子路径>，文件输入为 <文件名>），
 * 这里任一段不安全（..、绝对路径、分隔符注入、盘符）即返回 null，由调用方如实报错。
 */
export function buildArchiveRelativeName(segments: readonly string[]): string | null {
  if (segments.length === 0) return null
  if (!segments.every(isSafeArchiveSegment)) return null
  const joined = segments.join('/')
  return isPathTraversalEntry(joined) ? null : joined
}

function archiveNameKey(name: string): string {
  // Windows / macOS 默认文件系统不区分大小写，macOS 可能返回 NFD 文件名：按宽松规则判重，避免恢复时互相覆盖
  return name.normalize('NFC').toLowerCase()
}

type ExpandOutcome =
  | { ok: true; isDirectory: boolean; files: PlannedArchiveFile[]; excluded: string[] }
  | { ok: false; error: string }

async function expandBackupPath(
  inputPath: string,
  segments: readonly string[],
  includeSensitiveConfirmed: boolean,
  hostOverride?: unknown
): Promise<ExpandOutcome> {
  const relativeName = buildArchiveRelativeName(segments)
  if (!relativeName) return { ok: false, error: t('errUnsafeEntryName', { path: inputPath }) }
  const directory = await callHostTransport<unknown>('filesystem_directory_exists', { path: inputPath }, hostOverride)
  if (directory.ok && asRecord(directory.data)?.exists === true) {
    const listing = await callHostTransport<unknown>('filesystem_get_directory_contents', { path: inputPath }, hostOverride)
    const entries = asRecord(listing.data)?.files
    if (!listing.ok || !Array.isArray(entries)) {
      // 读不到目录内容就无法生成逐文件校验清单：如实失败，不把目录当成单个文件糊过去
      return { ok: false, error: t('errReadSourceDirFailed', { path: inputPath, error: resolveErrorMessage(listing, t('errCreateSnapshotFailed')) }) }
    }
    const files: PlannedArchiveFile[] = []
    const excluded: string[] = []
    for (const item of entries) {
      const record = asRecord(item)
      const rawName = typeof record?.name === 'string' ? record.name : ''
      if (!rawName) continue
      const isAbsoluteName = /^[A-Za-z]:[\\/]|^\\\\|^\//.test(rawName)
      const childPath = isAbsoluteName ? rawName : joinPath(inputPath, rawName)
      const childName = isAbsoluteName ? baseNameOf(rawName) : rawName
      const childSegments = [...segments, childName]
      if (Boolean(record?.isDirectory)) {
        const nested = await expandBackupPath(childPath, childSegments, includeSensitiveConfirmed, hostOverride)
        if (!nested.ok) return nested
        files.push(...nested.files)
        excluded.push(...nested.excluded)
        continue
      }
      if (isPrivilegedSystemFile(childPath)) return { ok: false, error: t('errPrivilegedFileBlocked', { path: childPath }) }
      const childRelative = buildArchiveRelativeName(childSegments)
      if (!childRelative) return { ok: false, error: t('errUnsafeEntryName', { path: childPath }) }
      if (isSensitiveArchiveEntry(childRelative) && !includeSensitiveConfirmed) {
        excluded.push(childPath)
      } else if (!includeSensitiveConfirmed && isSensitiveCredentialPath(childPath)) {
        // 宿主按目录重新遍历，不能只从清单中移除它无法自行排除的自定义 SSH 私钥。
        return { ok: false, error: t('errSensitiveDirectory', { path: childPath }) }
      } else {
        files.push({ path: childPath, relativeName: childRelative })
      }
    }
    return { ok: true, isDirectory: true, files, excluded }
  }
  if (!directory.ok) return { ok: true, isDirectory: false, files: [{ path: inputPath, relativeName }], excluded: [] }
  const exists = await callHostTransport<unknown>('filesystem_file_exists', { path: inputPath }, hostOverride)
  if (!exists.ok) return { ok: true, isDirectory: false, files: [{ path: inputPath, relativeName }], excluded: [] }
  if (asRecord(exists.data)?.exists !== true) return { ok: true, isDirectory: false, files: [], excluded: [] }
  return isSensitiveArchiveEntry(relativeName) && !includeSensitiveConfirmed
    ? { ok: true, isDirectory: false, files: [], excluded: [inputPath] }
    : { ok: true, isDirectory: false, files: [{ path: inputPath, relativeName }], excluded: [] }
}

/** 规范化后判断 child 是否位于 parent 目录之内（不区分大小写） */
function isPathInsideDir(child: string, parent: string): boolean {
  const c = normalizeSlash(child).replace(/\/+$/, '').normalize('NFC').toLowerCase()
  const p = normalizeSlash(parent).replace(/\/+$/, '').normalize('NFC').toLowerCase()
  return Boolean(p) && c !== p && c.startsWith(`${p}/`)
}

/**
 * 创建配置快照 ZIP（零外部依赖，走 tool_archive_create）：
 * - 硬拒绝 hosts 等系统特权文件
 * - 默认硬排除私钥与敏感凭据（仅当 includeSensitiveConfirmed: true 才纳入）
 * - 计算逐文件 SHA-256 写入 ztools-snapshot-manifest.json
 * - 体积严格以宿主返回的真实 outputBytes 为准
 */
export async function createExplicitBackupSnapshot(
  sourcePaths: readonly string[],
  outputDir: string,
  options: { includeSensitiveConfirmed?: boolean; now?: Date } = {},
  hostOverride?: unknown
): Promise<CreateBackupSnapshotResult> {
  const fail = (error: string, excludedSensitivePaths: string[] = []): CreateBackupSnapshotResult => ({
    ok: false,
    taskId: '',
    archivePath: '',
    outputBytes: 0,
    entryCount: 0,
    includedPaths: [],
    excludedSensitivePaths,
    manifest: null,
    message: error,
    error
  })

  const cleanOutDir = String(outputDir || '').trim()
  if (!cleanOutDir) return fail(t('errNoOutputDir'))
  if (isPrivilegedSystemFile(cleanOutDir) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(cleanOutDir)) {
    return fail(t('forbiddenReason'))
  }
  if (!Array.isArray(sourcePaths) || sourcePaths.length === 0) {
    return fail(t('errNoSourcesSelected'))
  }

  for (const src of sourcePaths) {
    if (isPrivilegedSystemFile(src) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(src)) {
      return fail(t('errPrivilegedFileBlocked', { path: src }))
    }
  }

  const excludedSensitivePaths: string[] = []
  const expandedSources: Array<{ root: string; isDirectory: boolean; files: PlannedArchiveFile[] }> = []
  for (const raw of sourcePaths) {
    const clean = String(raw || '').trim()
    if (!clean) continue
    if (isSensitiveCredentialPath(clean) && options.includeSensitiveConfirmed !== true) {
      excludedSensitivePaths.push(clean)
      continue
    }
    const rootName = baseNameOf(clean)
    const expanded = await expandBackupPath(clean, [rootName], options.includeSensitiveConfirmed === true, hostOverride)
    if (!expanded.ok) return fail(expanded.error, excludedSensitivePaths)
    expandedSources.push({ root: clean, isDirectory: expanded.isDirectory, files: expanded.files })
    for (const excluded of expanded.excluded) {
      if (!excludedSensitivePaths.includes(excluded)) excludedSensitivePaths.push(excluded)
    }
  }

  // 已被另一个所选目录包含的来源不重复打包（目录内已按原层级保存）
  const directoryRoots = expandedSources.filter((s) => s.isDirectory).map((s) => s.root)
  const archiveSources = expandedSources.filter(
    (s) => s.files.length > 0 && !directoryRoots.some((dir) => isPathInsideDir(s.root, dir))
  )

  // 宿主按 <源名>/<相对路径> 命名条目；两个来源同名（或大小写/规范化后同名）会在归档里互相覆盖，提前明确拒绝
  const usedNames = new Map<string, PlannedArchiveFile>()
  for (const source of archiveSources) {
    for (const file of source.files) {
      const key = archiveNameKey(file.relativeName)
      if (key === SNAPSHOT_MANIFEST_FILENAME) {
        return fail(t('errReservedEntryName', { name: file.relativeName, path: file.path }), excludedSensitivePaths)
      }
      const previous = usedNames.get(key)
      if (previous) {
        return fail(
          t('errDuplicateEntryName', { name: file.relativeName, first: previous.path, second: file.path }),
          excludedSensitivePaths
        )
      }
      usedNames.set(key, file)
    }
  }
  const plannedFiles = archiveSources.flatMap((s) => s.files)
  if (plannedFiles.length > MAX_SNAPSHOT_FILES) {
    return fail(t('errTooManyFiles', { max: MAX_SNAPSHOT_FILES }), excludedSensitivePaths)
  }
  const includedPaths = plannedFiles.map((f) => f.path)

  if (includedPaths.length === 0) {
    return fail(
      excludedSensitivePaths.length > 0
        ? t('errAllExcludedSensitive', { count: excludedSensitivePaths.length })
        : t('errNoSourcesSelected'),
      excludedSensitivePaths
    )
  }

  const now = options.now ?? new Date()
  const manifestFiles: SnapshotManifestFileEntry[] = []
  for (const f of plannedFiles) {
    const result = await computeFileManifestEntry(f.path, f.relativeName, hostOverride)
    if (!result.ok) return fail(result.error, excludedSensitivePaths)
    manifestFiles.push(result.entry)
  }
  const manifest: SnapshotManifestPayload = {
    schemaVersion: 1,
    createdAt: now.toISOString(),
    files: manifestFiles,
    excludedSensitivePaths
  }

  const archivePath = buildSnapshotArchivePath(cleanOutDir, now)
  const taskId = nextMessageId('bak_create')
  const res = await callHostTransport<unknown>(
    'tool_archive_create',
    {
      taskId,
      // 传授权源根路径（而非展开后的单个文件），宿主才会保留 <源名>/<子目录>/<文件> 的层级
      inputs: archiveSources.map((s) => ({ path: s.root })),
      output: { path: archivePath },
      format: 'zip',
      compressionLevel: 5,
      overwrite: false,
      excludeSensitive: options.includeSensitiveConfirmed !== true,
      manifestJson: {
        fileName: SNAPSHOT_MANIFEST_FILENAME,
        content: JSON.stringify(manifest, null, 2)
      }
    },
    hostOverride
  )
  if (!res.ok) {
    const rawError = typeof res.error === 'string' ? res.error : ''
    const duplicate = rawError.match(/Duplicate archive entry name:\s*"([^"]*)"/i)
    if (duplicate) {
      return fail(t('errDuplicateEntryNameHost', { name: duplicate[1] ?? '' }), excludedSensitivePaths)
    }
    const symlink = rawError.match(/Symbolic link input is forbidden[^"]*"([^"]*)"/i)
    if (symlink) {
      return fail(t('errSymlinkNotSupported', { name: symlink[1] ?? '' }), excludedSensitivePaths)
    }
    return fail(resolveErrorMessage(res, t('errCreateSnapshotFailed')), excludedSensitivePaths)
  }

  const data = asRecord(res.data)
  const outputBytes = Number(data?.outputBytes)
  const entryCount = Number(data?.entryCount)
  if (!Number.isFinite(outputBytes) || outputBytes <= 0) {
    return fail(t('errInvalidArchiveOutput'), excludedSensitivePaths)
  }

  const count = Number.isFinite(entryCount) && entryCount > 0 ? entryCount : includedPaths.length
  return {
    ok: true,
    taskId: typeof data?.taskId === 'string' && data.taskId ? data.taskId : taskId,
    archivePath,
    outputBytes,
    entryCount: count,
    includedPaths,
    excludedSensitivePaths,
    manifest,
    message: t('toastCreatedMsg', { count, size: formatBytes(outputBytes), path: archivePath })
  }
}

/**
 * 恢复前安全预检与冲突 diff 预览（tool_archive_list）：
 * - 严格拦截 .. 与绝对路径穿越条目
 * - 严格拦截 hosts 等系统特权文件条目
 * - 逐项检测目标目录是否存在同名冲突文件
 */
export async function previewRestoreSnapshot(
  archivePath: string,
  targetDir: string,
  hostOverride?: unknown
): Promise<RestorePreviewResult> {
  const cleanArchive = String(archivePath || '').trim()
  const cleanTarget = String(targetDir || '').trim()
  const fail = (error: string, blockedEntries: string[] = []): RestorePreviewResult => ({
    ok: false,
    archivePath: cleanArchive,
    targetDir: cleanTarget,
    entries: [],
    conflicts: [],
    newFiles: [],
    blockedEntries,
    error
  })

  if (!cleanArchive) return fail(t('errNoSnapshotSelected'))
  if (!cleanTarget) return fail(t('errNoRestoreDir'))
  if (isPrivilegedSystemFile(cleanTarget) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(cleanTarget)) {
    return fail(t('forbiddenReason'))
  }

  const listRes = await callHostTransport<unknown>('tool_archive_list', { archive: { path: cleanArchive } }, hostOverride)
  if (!listRes.ok) {
    return fail(resolveErrorMessage(listRes, t('errListSnapshotFailed')))
  }
  const rec = asRecord(listRes.data)
  if (!Array.isArray(rec?.entries)) return fail(t('errListSnapshotFailed'))

  const traversalBlocked: string[] = []
  const privilegedBlocked: string[] = []
  const files: RestoreDiffItem[] = []
  let manifestEntry: RestoreDiffItem | undefined

  for (const raw of rec.entries) {
    const e = asRecord(raw)
    if (!e || typeof e.path !== 'string' || !e.path) return fail(t('errListSnapshotFailed'))
    const entryPath = e.path
    if (isPathTraversalEntry(entryPath)) {
      traversalBlocked.push(entryPath)
      continue
    }
    if (isPrivilegedSystemFile(entryPath)) {
      privilegedBlocked.push(entryPath)
      continue
    }
    if (Boolean(e.isDirectory)) continue
    if (entryPath.includes('..')) return fail(t('errUnsafeEntryName', { path: entryPath }), [entryPath])
    const sizeBytes = e.sizeBytes ?? 0
    if (typeof sizeBytes !== 'number' || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return fail(t('errListSnapshotFailed'))
    const item: RestoreDiffItem = {
      entryPath, targetPath: joinPath(cleanTarget, entryPath), sizeBytes, isConflict: false,
      ...(typeof e.compressedBytes === 'number' ? { compressedBytes: e.compressedBytes } : {}),
      ...(typeof e.mtimeMs === 'number' ? { mtimeMs: e.mtimeMs } : {}),
      ...(typeof e.encrypted === 'boolean' ? { encrypted: e.encrypted } : {})
    }
    // 根清单也会解压到目标目录，必须参与冲突确认与回滚。子目录中的同名文件仍按普通文件处理。
    if (normalizeSlash(entryPath).replace(/^\.\//, '').toLowerCase() === SNAPSHOT_MANIFEST_FILENAME) {
      if (manifestEntry) return fail(t('errListSnapshotFailed'))
      manifestEntry = item
    }
    files.push(item)
  }

  if (traversalBlocked.length > 0) {
    return fail(t('errTraversalBlocked', { entries: traversalBlocked.join(', ') }), traversalBlocked)
  }
  if (privilegedBlocked.length > 0) {
    return fail(t('errPrivilegedEntryBlocked', { entries: privilegedBlocked.join(', ') }), privilegedBlocked)
  }

  if (files.length > 0 && !manifestEntry) return fail(t('errManifestMissing'))
  const entries = files.filter(file => file !== manifestEntry)
  if (entries.length > MAX_SNAPSHOT_FILES) return fail(t('errTooManyFiles', { max: MAX_SNAPSHOT_FILES }))
  const conflicts: RestoreDiffItem[] = []
  const newFiles: RestoreDiffItem[] = []

  for (const file of files) {
    const probe = await callHostTransport<unknown>('filesystem_file_exists', { path: file.targetPath }, hostOverride)
    const exists = typeof probe.data === 'boolean' ? probe.data : asRecord(probe.data)?.exists
    if (!probe.ok || typeof exists !== 'boolean') {
      return fail(resolveErrorMessage(probe, t('errRestoreProbeFailed', { path: file.targetPath })))
    }
    file.isConflict = exists
    if (exists) conflicts.push(file)
    else if (file !== manifestEntry) newFiles.push(file)
  }

  return {
    ok: true,
    archivePath: cleanArchive,
    targetDir: cleanTarget,
    entries,
    conflicts,
    newFiles,
    blockedEntries: [],
    ...(manifestEntry ? { manifestEntry } : {})
  }
}

function sameRestoreEntry(a?: RestoreDiffItem, b?: RestoreDiffItem): boolean {
  return Boolean(a && b && a.entryPath === b.entryPath && a.targetPath === b.targetPath &&
    a.sizeBytes === b.sizeBytes && a.compressedBytes === b.compressedBytes && a.mtimeMs === b.mtimeMs &&
    a.encrypted === b.encrypted && a.isConflict === b.isConflict)
}

function sameRestoreEntries(current: RestoreDiffItem[], approved: RestoreDiffItem[]): boolean {
  return Array.isArray(approved) && current.length === approved.length &&
    current.every((item, index) => sameRestoreEntry(item, approved[index]))
}

// 仅比较宿主两次提供的条目元数据和目标冲突。这里不读取归档内容，也不跨进程锁定文件。
function matchesApprovedPreview(current: RestorePreviewResult, approved: RestorePreviewResult): boolean {
  return approved?.ok === true && current.archivePath === approved.archivePath && current.targetDir === approved.targetDir &&
    current.entries.length > 0 && sameRestoreEntry(current.manifestEntry, approved.manifestEntry) &&
    sameRestoreEntries(current.entries, approved.entries) && sameRestoreEntries(current.conflicts, approved.conflicts)
}

/** 清单只能校验本次归档中的文件，逐个匹配，避免漏项、重复项或额外的读取路径。 */
function verifiedManifestFiles(content: unknown, entries: RestoreDiffItem[]) {
  if (typeof content !== 'string') return null
  let manifest: Record<string, unknown> | null
  try {
    manifest = asRecord(JSON.parse(new TextDecoder().decode(decodeFileContent(content))))
  } catch {
    return null
  }
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.files) ||
      !entries.length || manifest.files.length !== entries.length) return null

  const key = (path: string) => path.replace(/\\/g, '/').replace(/^\.\//, '')
  const pending = new Map(entries.map(item => [key(item.entryPath), item]))
  const files: { targetPath: string; sha256: string }[] = []
  for (const value of manifest.files) {
    const file = asRecord(value)
    if (file?.kind !== 'file' || typeof file.relativeName !== 'string' ||
        typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) return null
    const name = key(file.relativeName)
    const entry = pending.get(name)
    if (!entry) return null
    pending.delete(name)
    files.push({ targetPath: entry.targetPath, sha256: file.sha256 })
  }
  return files
}

/**
 * 安全恢复快照（带回滚保护）：
 * 1. 先执行 previewRestoreSnapshot 复核路径穿越、特权文件与同名冲突
 * 2. 若有待覆盖冲突文件，先全部备份至回滚目录 <targetDir>/.ztools-rollback-<stamp>/
 * 3. 调用 tool_archive_extract 解压；若解压失败自动将回滚目录中的原文件逐一还原
 */
export async function restoreBackupSnapshot(
  archivePath: string,
  targetDir: string,
  approvedPreview: RestorePreviewResult,
  hostOverride?: unknown
): Promise<RestoreExecutionResult> {
  const preview = await previewRestoreSnapshot(archivePath, targetDir, hostOverride)
  if (!preview.ok || !matchesApprovedPreview(preview, approvedPreview)) {
    return {
      ok: false,
      taskId: '',
      targetDir,
      extractedCount: 0,
      rollbackDir: '',
      backedUpConflicts: 0,
      rolledBack: false,
      message: preview.ok ? t('errPreviewChanged') : resolveErrorMessage(preview, t('errListSnapshotFailed')),
      error: preview.ok ? 'RESTORE_PREVIEW_CHANGED' : preview.error
    }
  }

  const rollbackDir = preview.conflicts.length > 0 ? joinPath(preview.targetDir, `.ztools-rollback-${Date.now()}`) : ''
  const backedUpPairs: Array<{ originalPath: string; backupPath: string }> = []

  for (const conflict of preview.conflicts) {
    const backupPath = joinPath(rollbackDir, conflict.entryPath)
    const copyRes = await callHostTransport<unknown>(
      'filesystem_copy_file',
      { sourcePath: conflict.targetPath, destPath: backupPath },
      hostOverride
    )
    if (!copyRes.ok) {
      const msg = t('errRollbackBackupFailed', {
        path: conflict.targetPath,
        error: resolveErrorMessage(copyRes, 'COPY_FAILED')
      })
      return {
        ok: false,
        taskId: '',
        targetDir: preview.targetDir,
        extractedCount: 0,
        rollbackDir,
        backedUpConflicts: backedUpPairs.length,
        rolledBack: false,
        message: msg,
        error: msg
      }
    }
    backedUpPairs.push({ originalPath: conflict.targetPath, backupPath })
  }

  let taskId = nextMessageId('bak_restore')
  const rollbackAfterFailure = async (errReason: string, errorCode?: string): Promise<RestoreExecutionResult> => {
    let restoredCount = 0
    let failedRollback = 0
    for (const pair of backedUpPairs) {
      const rb = await callHostTransport<unknown>(
        'filesystem_copy_file',
        { sourcePath: pair.backupPath, destPath: pair.originalPath },
        hostOverride
      )
      if (rb.ok) restoredCount += 1
      else failedRollback += 1
    }
    const msg =
      backedUpPairs.length === 0
        ? t('errExtractFailed', { error: errReason })
        : failedRollback === 0
          ? t('errExtractFailedRolledBack', { error: errReason, count: restoredCount })
          : t('errExtractFailedPartialRollback', { error: errReason, restored: restoredCount, failed: failedRollback, dir: rollbackDir })

    return {
      ok: false,
      taskId,
      targetDir: preview.targetDir,
      extractedCount: 0,
      rollbackDir,
      backedUpConflicts: backedUpPairs.length,
      rolledBack: backedUpPairs.length > 0 && failedRollback === 0,
      message: msg,
      error: errorCode ?? msg
    }
  }
  const manifestEntry = preview.manifestEntry
  if (!manifestEntry) return rollbackAfterFailure(t('errManifestMissing'), 'MANIFEST_MISSING')

  // 覆盖权限只用于已确认并备份的冲突文件。新文件单独解压，宿主落盘前仍会拒绝同名写入。
  const filesToRestore = [...preview.entries, manifestEntry]
  let extractedCount = 0
  for (const overwrite of [true, false]) {
    const entries = filesToRestore.filter(file => file.isConflict === overwrite).map(file => file.entryPath)
    if (entries.length === 0) continue
    if (extractedCount > 0) taskId = nextMessageId('bak_restore')
    const result = await callHostTransport<unknown>(
      'tool_archive_extract',
      { taskId, archive: { path: preview.archivePath }, outputDir: { path: preview.targetDir }, entries, overwrite },
      hostOverride
    )
    if (!result.ok) return rollbackAfterFailure(resolveErrorMessage(result, 'EXTRACT_FAILED'))
    if (asRecord(result.data)?.extractedCount !== entries.length) {
      return rollbackAfterFailure(t('errRestoredContent'), 'RESTORE_VERIFY_FAILED')
    }
    extractedCount += entries.length
  }

  const manifestRes = await callHostTransport<unknown>(
    'filesystem_read_file',
    { path: manifestEntry.targetPath, encoding: 'base64' },
    hostOverride
  )
  const files = manifestRes.ok && verifiedManifestFiles(asRecord(manifestRes.data)?.content, preview.entries)
  if (!files) return rollbackAfterFailure(t('errManifestInvalid'), 'MANIFEST_INVALID')
  for (const file of files) {
    const fileRes = await callHostTransport<unknown>(
      'filesystem_read_file',
      { path: file.targetPath, encoding: 'base64' },
      hostOverride
    )
    const encoded = asRecord(fileRes.data)?.content
    // 0 字节文件的 Base64 是空字符串，仍须按清单校验 SHA-256。
    if (!fileRes.ok || typeof encoded !== 'string') {
      return rollbackAfterFailure(t('errRestoredContent'), 'RESTORE_VERIFY_FAILED')
    }
    const restoredBytes = decodeFileContent(encoded)
    if (sha256Hex(restoredBytes) !== file.sha256) {
      return rollbackAfterFailure(t('errRestoredContent'), 'RESTORE_VERIFY_FAILED')
    }
  }
  const rollbackNote = rollbackDir ? t('rollbackNoteSuffix', { dir: rollbackDir }) : ''
  return {
    ok: true,
    taskId,
    targetDir: preview.targetDir,
    extractedCount,
    rollbackDir,
    backedUpConflicts: backedUpPairs.length,
    rolledBack: false,
    message: t('toastRestoreMsg', {
      count: extractedCount,
      dir: preview.targetDir,
      rollbackNote
    })
  }
}

export async function openBackupLocation(targetPath: string, hostOverride?: unknown): Promise<boolean> {
  return targetPath ? showRealItemInFolder(targetPath, hostOverride) : false
}

export async function openDirectoryPath(targetPath: string, hostOverride?: unknown): Promise<boolean> {
  return targetPath ? openRealPath(targetPath, hostOverride) : false
}
