import React, {
  Form,
  ActionPanel,
  Action,
  Icon,
  showToast,
  ToastStyle,
  useNavigation,
  useState,
  useLocale,
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { HTTP_METHODS, type ParsedCurlRequest, type RequestFormDraft } from './types.js'
import { buildParsedRequestFromForm, formatHeadersText } from './curl-service.js'
import { DEFAULT_TIMEOUT_MS } from './history-service.js'

export interface RequestEditorFormProps {
  initialRequest?: ParsedCurlRequest | null
  initialTimeoutMs?: number
  onApply: (parsed: ParsedCurlRequest, timeoutMs: number, sendImmediately: boolean) => void
}

function createInitialDraft(
  initialRequest?: ParsedCurlRequest | null,
  initialTimeoutMs?: number,
): RequestFormDraft {
  const methodUpper = initialRequest?.method?.toUpperCase() || 'GET'
  const method = (HTTP_METHODS as readonly string[]).includes(methodUpper) ? methodUpper : 'GET'
  return {
    method,
    url: initialRequest?.url ?? '',
    headersText: initialRequest ? formatHeadersText(initialRequest.headers) : '',
    body: initialRequest?.body ?? '',
    timeoutMs: String(initialTimeoutMs ?? DEFAULT_TIMEOUT_MS),
  }
}

export function RequestEditorForm(props: RequestEditorFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const initial = createInitialDraft(props.initialRequest, props.initialTimeoutMs)
  const [method, setMethod] = useState<string>(initial.method)
  const [url, setUrl] = useState<string>(initial.url)
  const [headersText, setHeadersText] = useState<string>(initial.headersText)
  const [body, setBody] = useState<string>(initial.body)
  const [timeoutMs, setTimeoutMs] = useState<string>(initial.timeoutMs)
  const [urlError, setUrlError] = useState<string | undefined>(undefined)
  const [headersError, setHeadersError] = useState<string | undefined>(undefined)
  const [timeoutError, setTimeoutError] = useState<string | undefined>(undefined)

  const handleSubmit = async (
    values: Record<string, unknown>,
    sendImmediately: boolean,
  ): Promise<void> => {
    setUrlError(undefined)
    setHeadersError(undefined)
    setTimeoutError(undefined)

    const draft: RequestFormDraft = {
      method: typeof values.method === 'string' && values.method ? values.method : method,
      url: typeof values.url === 'string' ? values.url : url,
      headersText: typeof values.headers === 'string' ? values.headers : headersText,
      body: typeof values.body === 'string' ? values.body : body,
      timeoutMs: typeof values.timeoutMs === 'string' ? values.timeoutMs : timeoutMs,
    }

    try {
      const result = buildParsedRequestFromForm(draft)
      props.onApply(result.parsed, result.timeoutMs, sendImmediately)
      pop()
      if (!sendImmediately) {
        await showToast({
          style: ToastStyle.Success,
          title: t('toast.formSaved'),
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const cleanMsg = msg.replace(/^[A-Z_]+:\s*/, '')
      if (/INVALID_TARGET_URL|UNSUPPORTED_PROTOCOL/.test(msg) || !draft.url.trim()) {
        setUrlError(cleanMsg)
      } else if (/INVALID_CURL_HEADER/.test(msg) || /请求头|Header/i.test(cleanMsg)) {
        setHeadersError(cleanMsg)
      } else if (/超时|timeout/i.test(cleanMsg)) {
        setTimeoutError(cleanMsg)
      }
      await showToast({
        style: ToastStyle.Failure,
        title: t('error.parseTitle'),
        message: cleanMsg,
      })
    }
  }

  return (
    <Form
      navigationTitle={t('form.title')}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t('form.saveAndSend')}
            icon={Icon.Play}
            onSubmit={(values) => void handleSubmit(values, true)}
          />
          <Action.SubmitForm
            title={t('form.saveOnly')}
            icon={Icon.CheckCircle}
            onSubmit={(values) => void handleSubmit(values, false)}
          />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        id="method"
        title={t('form.methodLabel')}
        value={method}
        onChange={setMethod}
      >
        {HTTP_METHODS.map((m) => (
          <Form.Dropdown.Item key={m} title={m} value={m} />
        ))}
      </Form.Dropdown>

      <Form.TextField
        id="url"
        title={t('form.urlLabel')}
        placeholder={t('form.urlPlaceholder')}
        value={url}
        error={urlError}
        monospace={true}
        autoFocus={true}
        onChange={(val) => {
          setUrl(val)
          if (urlError) setUrlError(undefined)
        }}
      />

      <Form.TextArea
        id="headers"
        title={t('form.headersLabel')}
        placeholder={t('form.headersPlaceholder')}
        info={t('form.headersInfo')}
        value={headersText}
        error={headersError}
        monospace={true}
        onChange={(val) => {
          setHeadersText(val)
          if (headersError) setHeadersError(undefined)
        }}
      />

      <Form.TextArea
        id="body"
        title={t('form.bodyLabel')}
        placeholder={t('form.bodyPlaceholder')}
        info={t('form.bodyInfo')}
        value={body}
        monospace={true}
        onChange={setBody}
      />

      <Form.TextField
        id="timeoutMs"
        title={t('form.timeoutLabel')}
        placeholder={t('form.timeoutPlaceholder')}
        info={t('form.timeoutInfo')}
        value={timeoutMs}
        error={timeoutError}
        monospace={true}
        onChange={(val) => {
          setTimeoutMs(val)
          if (timeoutError) setTimeoutError(undefined)
        }}
      />
    </Form>
  )
}
