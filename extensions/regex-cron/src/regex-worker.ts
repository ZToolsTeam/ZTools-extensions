import { getRegexEngineMessages, runRegexMatchCore } from './regex-engine.js'
import type { RegexEngineMessages } from './regex-engine.js'
import type { RegexMatchResult } from './types.js'
import { t } from './i18n.js'

interface MatchWorker {
  onmessage: ((event: MessageEvent<RegexMatchResult>) => void) | null
  onerror: ((event: ErrorEvent) => void) | null
  postMessage(data: [string, string, string, RegexEngineMessages]): void
  terminate(): void
}
export interface RegexWorkerOptions {
  signal?: AbortSignal
  timeoutMs?: number
  createWorker?: (source: string) => { worker: MatchWorker; dispose: () => void }
}

function browserWorker(source: string) {
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
  try {
    const worker = new Worker(url)
    return { worker, dispose: () => URL.revokeObjectURL(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/** 带原因的失败文案：原因为空（如 CSP 拦截时 ErrorEvent.message 为空）时改用不含占位符的文案，避免界面露出 {message} */
function withDetail(
  key: 'workerErrThreadFailed' | 'workerErrStartFailed',
  fallbackKey: 'workerErrThreadFailedNoDetail' | 'workerErrStartFailedNoDetail',
  detail: unknown
): string {
  const message = typeof detail === 'string' ? detail.trim() : ''
  return message ? t(key, { message }) : t(fallbackKey)
}

/** 仅序列化本地固定算法，用户输入通过结构化消息传递，不作为代码拼接。 */
export function runRegexInWorker(pattern: string, text: string, options: RegexWorkerOptions = {}): Promise<RegexMatchResult> {
  return new Promise(resolve => {
    let handle: ReturnType<NonNullable<RegexWorkerOptions['createWorker']>> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const failure = (errorMessage: string): RegexMatchResult => ({ isValidRegex: false, errorMessage, totalMatches: 0, elapsedMs: 0, matches: [] })
    const finish = (result: RegexMatchResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', cancel)
      if (handle) {
        handle.worker.onmessage = null
        handle.worker.onerror = null
        handle.worker.terminate()
        handle.dispose()
      }
      resolve(result)
    }
    const cancel = () => finish(failure(t('workerErrCanceled')))
    if (options.signal?.aborted) { cancel(); return }
    if (pattern.length > 2000 || text.length > 50_000) {
      finish(failure(t('workerErrInputLimit')))
      return
    }
    // 编译后的函数没有外部依赖，浏览器与测试环境执行同一份算法。
    const source = `self.onmessage = ({ data }) => self.postMessage((${runRegexMatchCore.toString()})(...data));`
    try {
      handle = (options.createWorker ?? browserWorker)(source)
      handle.worker.onmessage = event => finish(event.data)
      handle.worker.onerror = event => finish(failure(withDetail('workerErrThreadFailed', 'workerErrThreadFailedNoDetail', event?.message)))
      options.signal?.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => finish(failure(t('workerErrTimeout'))), options.timeoutMs ?? 1000)
      handle.worker.postMessage([pattern, text, 'g', getRegexEngineMessages()])
    } catch (error) {
      finish(failure(withDetail('workerErrStartFailed', 'workerErrStartFailedNoDetail', error instanceof Error ? error.message : String(error ?? ''))))
    }
  })
}
