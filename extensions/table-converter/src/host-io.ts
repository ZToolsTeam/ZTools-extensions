import { t } from './i18n.js'

let hostCallSeq = 0

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveHostMethod(method: string): ((req: Record<string, unknown>) => Promise<unknown>) | undefined {
  const g = globalThis as {
    window?: { __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } } }
    __ztoolsElectron?: { transport?: { methods?: Record<string, unknown> } }
  }
  const methods = g.window?.__ztoolsElectron?.transport?.methods ?? g.__ztoolsElectron?.transport?.methods
  const fn = methods?.[method]
  return typeof fn === 'function' ? (fn as (req: Record<string, unknown>) => Promise<unknown>) : undefined
}

async function callTableHost(method: string, params: Record<string, unknown>, missingErrorKey: 'errHostNoReadFile' | 'errHostNoWriteFile' | 'errHostNoOpenDialog' | 'errHostNoSaveDialog', fallbackErrorKey: 'errReadFileFailed' | 'errWriteFileFailed'): Promise<unknown> {
  const fn = resolveHostMethod(method)
  if (!fn) throw new Error(t(missingErrorKey))
  hostCallSeq = (hostCallSeq + 1) % 1_000_000
  const raw = await fn({
    messageId: `table_io_${Date.now()}_${hostCallSeq}`,
    params
  })
  if (isRecord(raw) && raw.success === false) {
    const err = raw.error
    const msg = isRecord(err)
      ? String(err.message || err.code || t(fallbackErrorKey))
      : String(err || t(fallbackErrorKey))
    throw new Error(msg)
  }
  return isRecord(raw) && 'data' in raw ? raw.data : raw
}

export async function pickTableFileFromHost(): Promise<{ canceled: boolean; filePath?: string }> {
  const data = await callTableHost(
    'window_show_open_dialog',
    {
      title: t('dialogPickTitle'),
      filters: t('dialogPickFilter'),
      properties: ['openFile']
    },
    'errHostNoOpenDialog',
    'errReadFileFailed'
  )
  if (!isRecord(data) || data.canceled) return { canceled: true }
  const firstFromList = Array.isArray(data.filePaths) && data.filePaths.length > 0
    ? (typeof data.filePaths[0] === 'string'
      ? data.filePaths[0]
      : isRecord(data.filePaths[0]) && typeof data.filePaths[0].path === 'string'
        ? data.filePaths[0].path
        : '')
    : ''
  const filePath = (typeof data.filePath === 'string' && data.filePath.trim()) || firstFromList.trim()
  if (!filePath) return { canceled: true }
  return { canceled: false, filePath }
}

export async function readTableFileFromHost(filePath: string): Promise<string> {
  const data = await callTableHost(
    'filesystem_read_file',
    { path: filePath, encoding: 'utf8' },
    'errHostNoReadFile',
    'errReadFileFailed'
  )
  if (typeof data === 'string') return data
  if (isRecord(data) && typeof data.content === 'string') return data.content
  throw new Error(t('errReadFileInvalid'))
}

export async function saveTableFileToHost(
  content: string,
  defaultName: string,
  filters: string
): Promise<{ canceled: boolean; filePath?: string }> {
  const dialogData = await callTableHost(
    'window_show_save_dialog',
    {
      title: t('dialogSaveTitle'),
      defaultName,
      filters
    },
    'errHostNoSaveDialog',
    'errWriteFileFailed'
  )
  if (!isRecord(dialogData) || dialogData.canceled) return { canceled: true }
  const filePath = typeof dialogData.filePath === 'string' ? dialogData.filePath.trim() : ''
  if (!filePath) return { canceled: true }
  await callTableHost(
    'filesystem_write_file',
    {
      path: filePath,
      content,
      encoding: 'utf8',
      overwrite: true
    },
    'errHostNoWriteFile',
    'errWriteFileFailed'
  )
  return { canceled: false, filePath }
}
