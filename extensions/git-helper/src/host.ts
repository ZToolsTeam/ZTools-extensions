import { mergeGitignoreContent } from './git-helper-service.js'
import { t } from './i18n.js'
import type { GitignoreWriteResult } from './types.js'

let requestSeq = 0

export class GitHelperHostError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'GitHelperHostError'
    this.code = code
  }
}

type HostEnvelope = {
  success: boolean
  data?: unknown
  error?: { code?: string; message?: string }
}

type HostMethod = (request: {
  messageId: string
  params: Record<string, unknown>
}) => Promise<HostEnvelope>

interface HostGlobal {
  __ztoolsElectron?: {
    transport?: {
      methods?: Record<string, HostMethod>
    }
  }
  window?: HostGlobal
}

function resolveHostErrorMessage(code: string, method: string): string {
  const upper = code.toUpperCase()
  if (
    upper.includes('PERMISSION') ||
    upper.includes('DENIED') ||
    upper.includes('UNAUTHORIZED') ||
    upper === 'EACCES' ||
    upper === 'EPERM'
  ) {
    return t('errHostPermissionDenied', { code })
  }
  if (code && code !== 'HOST_FAILED') {
    return t('errHostWithCode', { code })
  }
  return t('errHostCallFailed', { method })
}

export async function callHost<T = unknown>(
  method: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  const root = globalThis as unknown as HostGlobal
  const methods =
    root.window?.__ztoolsElectron?.transport?.methods ??
    root.__ztoolsElectron?.transport?.methods
  const fn = methods?.[method]
  if (typeof fn !== 'function') {
    throw new GitHelperHostError('HOST_UNAVAILABLE', t('errHostUnsupported', { method }))
  }
  requestSeq = (requestSeq + 1) % 1_000_000
  const envelope = await fn({ messageId: `git_helper_${Date.now()}_${requestSeq}`, params })
  if (!envelope || typeof envelope !== 'object') {
    throw new GitHelperHostError('HOST_RESPONSE_INVALID', t('errHostResponseInvalid'))
  }
  if (!envelope.success) {
    const code = envelope.error?.code || 'HOST_FAILED'
    throw new GitHelperHostError(code, resolveHostErrorMessage(code, method))
  }
  return envelope.data as T
}

function joinFolderFile(folderPath: string, fileName: string): string {
  const sep = folderPath.includes('\\') && !folderPath.includes('/') ? '\\' : '/'
  const trimmed = folderPath.replace(/[\\/]+$/, '')
  return `${trimmed}${sep}${fileName}`
}

async function checkFileExists(filePath: string): Promise<boolean> {
  const res = await callHost<unknown>('filesystem_file_exists', { path: filePath })
  if (typeof res === 'boolean') return res
  if (res && typeof res === 'object' && typeof (res as { exists?: unknown }).exists === 'boolean') {
    return (res as { exists: boolean }).exists
  }
  throw new GitHelperHostError('HOST_RESPONSE_INVALID', t('errHostResponseInvalid'))
}

function extractReadContent(data: unknown): string {
  if (typeof data === 'string') return data
  if (data && typeof data === 'object' && typeof (data as { content?: unknown }).content === 'string') {
    return (data as { content: string }).content
  }
  throw new GitHelperHostError('HOST_RESPONSE_INVALID', t('errHostResponseInvalid'))
}

/**
 * 显式让用户选择项目根目录，并安全创建或去重合并追加 `.gitignore`（不覆盖用户已有规则）。
 */
export async function writeGitignoreToProjectDir(
  generatedContent: string
): Promise<GitignoreWriteResult> {
  const picked = await callHost<{ canceled?: boolean; folderPath?: string }>(
    'window_show_select_folder_dialog',
    { title: t('gitignoreSelectDirTitle') }
  )
  if (!picked || picked.canceled || !picked.folderPath) {
    return { status: 'canceled' }
  }

  const targetPath = joinFolderFile(picked.folderPath, '.gitignore')
  const exists = await checkFileExists(targetPath)

  if (!exists) {
    const freshMerge = mergeGitignoreContent('', generatedContent)
    await callHost('filesystem_write_file', {
      path: targetPath,
      content: generatedContent,
      encoding: 'utf8'
    })
    return {
      status: 'created',
      filePath: targetPath,
      addedRulesCount: freshMerge.addedRulesCount,
      skippedDuplicatesCount: 0
    }
  }

  const readData = await callHost<unknown>('filesystem_read_file', {
    path: targetPath,
    encoding: 'utf8'
  })
  const existingContent = extractReadContent(readData)
  const merged = mergeGitignoreContent(existingContent, generatedContent)

  if (!merged.changed) {
    return {
      status: 'unchanged',
      filePath: targetPath,
      addedRulesCount: 0,
      skippedDuplicatesCount: merged.skippedDuplicatesCount
    }
  }

  await callHost('filesystem_write_file', {
    path: targetPath,
    content: merged.mergedContent,
    encoding: 'utf8'
  })

  return {
    status: 'merged',
    filePath: targetPath,
    addedRulesCount: merged.addedRulesCount,
    skippedDuplicatesCount: merged.skippedDuplicatesCount
  }
}
