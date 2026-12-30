/**
 * 二级表单页面：编辑单条浏览器历史记录（标题与网址）
 *
 * 提交时调用宿主 `browser_history_mutate`（action: 'update'），
 * 仅放行 http:// 与 https:// 协议，并在失败时清晰提示原因且保留用户输入。
 */
import React, {
  Action,
  ActionPanel,
  Form,
  Icon,
  Toast,
  showToast,
  useLocale,
  useNavigation,
  useState
} from '@ztools/declarative-ui'
import {
  formatVisitedAt,
  isSafeHttpUrl,
  isValidHistoryTitle,
  mutateBrowserHistory,
  resolveHistoryErrorMessage
} from './history-client.js'
import { t } from './i18n.js'
import type { HistoryItem } from './types.js'

export interface HistoryEditFormProps {
  readonly item: HistoryItem
  readonly onSaved: () => Promise<void>
}

export function HistoryEditForm(props: HistoryEditFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const { item, onSaved } = props

  const [title, setTitle] = useState<string>(item.title)
  const [url, setUrl] = useState<string>(item.url)
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [urlError, setUrlError] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState<boolean>(false)

  const handleSubmit = async (values?: Record<string, unknown>): Promise<void> => {
    if (submitting) return
    const rawTitle = typeof values?.title === 'string' ? values.title : title
    const rawUrl = typeof values?.url === 'string' ? values.url : url
    const trimmedTitle = rawTitle.trim()
    const trimmedUrl = rawUrl.trim()

    let hasInvalid = false
    if (!isValidHistoryTitle(rawTitle)) {
      setTitleError(t('editErrorTitleInvalid'))
      hasInvalid = true
    } else {
      setTitleError(undefined)
    }

    if (!isSafeHttpUrl(trimmedUrl)) {
      setUrlError(t('editErrorUrlInvalid'))
      hasInvalid = true
    } else {
      setUrlError(undefined)
    }

    if (hasInvalid) {
      await showToast(
        Toast.Style.Failure,
        t('toastEditFailedTitle'),
        !isSafeHttpUrl(trimmedUrl) ? t('editErrorUrlInvalid') : t('editErrorTitleInvalid')
      )
      return
    }

    setSubmitting(true)
    try {
      await mutateBrowserHistory({
        action: 'update',
        id: item.id,
        expectedUrl: item.url,
        title: trimmedTitle,
        url: trimmedUrl
      })
      await showToast(Toast.Style.Success, t('toastEditSuccessTitle'), trimmedTitle || trimmedUrl)
      await onSaved()
      pop()
    } catch (error: unknown) {
      const msg = resolveHistoryErrorMessage(error, t('toastEditFailedFallback'))
      await showToast(Toast.Style.Failure, t('toastEditFailedTitle'), msg)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Form
      navigationTitle={t('editNavTitle')}
      isLoading={submitting}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t('editSubmitAction')}
            icon={Icon.CheckCircle}
            onSubmit={(values) => {
              void handleSubmit(values)
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        title={t('editMetaSourceLabel')}
        text={`${item.browserLabel} / ${item.profile}`}
      />
      <Form.Description
        title={t('editMetaVisitLabel')}
        text={t('editMetaVisitValue', {
          time: formatVisitedAt(item.visitedAt),
          count: item.visitCount
        })}
      />
      <Form.Separator />
      <Form.TextField
        id="title"
        title={t('editFieldTitleLabel')}
        placeholder={t('editFieldTitlePlaceholder')}
        value={title}
        error={titleError}
        autoFocus
        onChange={(val) => {
          setTitle(val)
          if (titleError) setTitleError(undefined)
        }}
      />
      <Form.TextField
        id="url"
        title={t('editFieldUrlLabel')}
        placeholder={t('editFieldUrlPlaceholder')}
        value={url}
        error={urlError}
        info={t('editFieldUrlInfo')}
        onChange={(val) => {
          setUrl(val)
          if (urlError) setUrlError(undefined)
        }}
      />
    </Form>
  )
}
