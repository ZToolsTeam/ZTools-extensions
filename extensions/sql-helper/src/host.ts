import { getHostTransport } from '@ztools/declarative-ui'
import { t } from './i18n.js'

interface SaveDialogData {
  canceled?: boolean
  filePath?: string
}

let callSeq = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractErrorMessage(envelope: unknown, fallback: string): string {
  if (!isRecord(envelope)) return fallback
  const err = envelope.error
  if (isRecord(err)) {
    const msg = err.message ?? err.code
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
  }
  if (typeof err === 'string' && err.trim()) return err.trim()
  return fallback
}

async function callHostMethod<T>(method: string, params: Record<string, unknown>, fallbackErr: string): Promise<T> {
  const transport = getHostTransport()
  if (transport) {
    return transport.call<T>(method, params)
  }
  const g = globalThis as {
    window?: { __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } } }
    __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } }
  }
  const methods = g.window?.__ztoolsElectron?.transport?.methods ?? g.__ztoolsElectron?.transport?.methods
  const fn = methods?.[method]
  if (typeof fn !== 'function') {
    throw new Error(fallbackErr)
  }
  callSeq = (callSeq + 1) % 1_000_000
  const envelope = await (fn as (req: Record<string, unknown>) => Promise<unknown>)({
    messageId: `sql_helper_${Date.now()}_${callSeq}`,
    params,
  })
  if (!isRecord(envelope) || envelope.success === false) {
    throw new Error(extractErrorMessage(envelope, fallbackErr))
  }
  return ('data' in envelope ? envelope.data : envelope) as T
}

/** 弹出系统保存对话框并将文本内容以 UTF-8 写入目标文件；用户取消时返回 null。 */
export async function saveTextToFile(
  content: string,
  defaultName: string,
  filters: string
): Promise<string | null> {
  if (!content) throw new Error(t('saveEmptyContentError'))
  const data = await callHostMethod<SaveDialogData>(
    'window_show_save_dialog',
    {
      title: t('saveDialogTitle'),
      defaultName,
      filters,
    },
    t('saveDialogFailed')
  )
  if (!data || data.canceled || typeof data.filePath !== 'string' || !data.filePath.trim()) {
    return null
  }
  const filePath = data.filePath.trim()
  await callHostMethod(
    'filesystem_write_file',
    {
      path: filePath,
      content,
      encoding: 'utf8',
    },
    t('saveWriteFailed')
  )
  return filePath
}

interface ReadFileData {
  content?: string
}

/** 以 UTF-8 读取用户拖入或显式选中的本地文本文件内容。 */
export async function readTextFile(filePath: string): Promise<string> {
  const normalized = filePath.trim()
  if (!normalized) throw new Error(t('readFileFailed'))
  const data = await callHostMethod<ReadFileData | string>(
    'filesystem_read_file',
    { path: normalized, encoding: 'utf8' },
    t('readFileFailed')
  )
  if (typeof data === 'string') return data
  if (isRecord(data) && typeof data.content === 'string') return data.content
  throw new Error(t('readFileFailed'))
}

interface OpenDialogData {
  canceled?: boolean
  filePath?: string
  filePaths?: string[]
}

/** 弹出系统选文件对话框并读取 UTF-8 文本文件内容；用户取消时返回 null。 */
export async function pickTextFile(): Promise<{ path: string; content: string } | null> {
  const data = await callHostMethod<OpenDialogData>(
    'window_show_open_dialog',
    {
      title: t('openDialogTitle'),
      filters: t('openDialogFilter'),
      properties: ['openFile'],
    },
    t('openDialogFailed')
  )
  if (!data || data.canceled) return null
  const picked =
    typeof data.filePath === 'string' && data.filePath.trim()
      ? data.filePath.trim()
      : Array.isArray(data.filePaths) && typeof data.filePaths[0] === 'string' && data.filePaths[0].trim()
      ? data.filePaths[0].trim()
      : ''
  if (!picked) return null
  const content = await readTextFile(picked)
  return { path: picked, content }
}
