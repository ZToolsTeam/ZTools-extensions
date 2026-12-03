import React, {
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  showToast,
  ToastStyle,
  useState,
  useLocale,
  useNavigation,
} from '@ztools/declarative-ui'
import type { CodecMode } from './types.js'
import { t } from './i18n.js'

export interface CodecInputFormProps {
  initialValue: string
  mode: CodecMode
  onApply: (text: string) => void
}

export function CodecInputForm({ initialValue, mode, onApply }: CodecInputFormProps) {
  useLocale()
  const [text, setText] = useState(initialValue)
  const [error, setError] = useState('')
  const { pop } = useNavigation()

  const handleSubmit = () => {
    const trimmed = text.trim()
    if (!trimmed) {
      setError(t('inputFormEmptyErr'))
      return
    }
    onApply(trimmed)
    pop()
  }

  const handlePasteFromClipboard = async () => {
    try {
      const clip = await Clipboard.readText()
      if (!clip || !clip.trim()) {
        await showToast({
          style: ToastStyle.Failure,
          title: t('toastClipboardEmpty'),
          message: t('toastClipboardEmptyMsg'),
        })
        return
      }
      setText(clip.trim())
      setError('')
    } catch (err) {
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastReadClipboardFailed'),
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return (
    <Form
      navigationTitle={t('inputFormNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('inputFormSubmitAction')} onSubmit={handleSubmit} />
          <Action
            title={t('actionReadClipboard')}
            icon={Icon.Clipboard}
            onAction={handlePasteFromClipboard}
          />
          <Action
            title={t('inputFormClearAction')}
            icon={Icon.Trash}
            onAction={() => {
              onApply('')
              pop()
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="rawInput"
        title={mode === 'jwt' ? t('inputFormFieldJwtTitle') : t('inputFormFieldUrlTitle')}
        value={text}
        onChange={(val: string) => {
          setText(val)
          if (error) setError('')
        }}
        error={error}
        placeholder={t('inputFormPlaceholder')}
        info={t('inputFormInfo')}
      />
    </Form>
  )
}
