/**
 * 二级页面：编辑与新增书签表单（基于 <Form>）
 *
 * - 编辑模式：展示来源（浏览器 / Profile / 文件夹），校验并修改标题与网址；
 * - 新增模式：基于已扫描的可写来源（availableSources）选择目标浏览器与 Profile，输入标题与网址；
 * - 提交经宿主 browser_bookmarks_mutate 真实写入，成功后提示、回调刷新并返回上级页面；
 * - 失败时清晰提示错误原因（如浏览器正在运行）并保留表单输入，不退出页面。
 */
import React, {
  Form,
  ActionPanel,
  Action,
  Icon,
  Toast,
  showToast,
  useState,
  useRef,
  useLocale,
  useNavigation
} from '@ztools/declarative-ui'
import { type BookmarkItem, type BookmarkSourceSummary, type BrowserType } from './types.js'
import { mutateBrowserBookmark, resolveBookmarkMutateError } from './bookmark-scanner.js'
import { t } from './i18n.js'

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/

export type BookmarkFormConfig =
  | {
      readonly mode: 'edit'
      readonly item: BookmarkItem
    }
  | {
      readonly mode: 'create'
      readonly sources: readonly BookmarkSourceSummary[]
      readonly defaultBrowser?: BrowserType
    }

export interface BookmarkEditFormProps {
  readonly config: BookmarkFormConfig
  readonly onSaved: () => Promise<void>
}

function encodeSourceKey(source: BookmarkSourceSummary): string {
  return `${source.browser}::${source.profile}`
}

function parseSourceKey(
  key: string,
  sources: readonly BookmarkSourceSummary[]
): BookmarkSourceSummary | undefined {
  return sources.find(source => encodeSourceKey(source) === key)
}

function validateTitleInput(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return t('formTitleRequired')
  if (trimmed.length > 4096 || CONTROL_CHAR_PATTERN.test(trimmed)) return t('formTitleInvalid')
  return undefined
}

function validateUrlInput(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return t('formUrlRequired')
  if (trimmed.length > 16384 || CONTROL_CHAR_PATTERN.test(trimmed)) return t('formUrlInvalid')
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return t('formUrlInvalid')
    }
  } catch {
    return t('formUrlInvalid')
  }
  return undefined
}

export function BookmarkEditForm(props: BookmarkEditFormProps) {
  useLocale()
  const { config, onSaved } = props
  const { pop } = useNavigation()
  const isEdit = config.mode === 'edit'

  const initialSource =
    config.mode === 'create'
      ? (config.defaultBrowser
          ? config.sources.find(source => source.browser === config.defaultBrowser)
          : undefined) ?? config.sources[0]
      : undefined

  const [targetKey, setTargetKey] = useState<string>(() => (initialSource ? encodeSourceKey(initialSource) : ''))
  const [title, setTitle] = useState<string>(() => (isEdit ? config.item.title : ''))
  const [url, setUrl] = useState<string>(() => (isEdit ? config.item.url : ''))
  const [targetError, setTargetError] = useState<string | undefined>(undefined)
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [urlError, setUrlError] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState<boolean>(false)
  const submittingRef = useRef<boolean>(false)

  const handleSubmit = async (values?: Record<string, unknown>): Promise<void> => {
    if (submittingRef.current) return

    const effectiveTitle = typeof values?.title === 'string' ? values.title : title
    const effectiveUrl = typeof values?.url === 'string' ? values.url : url
    const effectiveTargetKey = typeof values?.target === 'string' ? values.target : targetKey

    const nextTitleErr = validateTitleInput(effectiveTitle)
    const nextUrlErr = validateUrlInput(effectiveUrl)
    setTitleError(nextTitleErr)
    setUrlError(nextUrlErr)

    let selectedSource: BookmarkSourceSummary | undefined
    if (config.mode === 'create') {
      selectedSource = parseSourceKey(effectiveTargetKey, config.sources)
      if (!selectedSource) {
        setTargetError(t('formTargetRequired'))
        return
      }
      setTargetError(undefined)
    }

    if (nextTitleErr || nextUrlErr) return

    const cleanTitle = effectiveTitle.trim()
    const cleanUrl = effectiveUrl.trim()

    submittingRef.current = true
    setSubmitting(true)
    try {
      if (config.mode === 'edit') {
        const { item } = config
        await mutateBrowserBookmark({
          action: 'update',
          id: item.id,
          ...(item.nodeKey ? { nodeKey: item.nodeKey } : {}),
          expectedUrl: item.url,
          expectedTitle: item.title,
          browser: item.browser,
          profile: item.profile,
          title: cleanTitle,
          url: cleanUrl
        })
        await showToast(Toast.Style.Success, t('toastBookmarkUpdated'), cleanTitle)
      } else {
        await mutateBrowserBookmark({
          action: 'create',
          browser: selectedSource!.browser,
          profile: selectedSource!.profile,
          title: cleanTitle,
          url: cleanUrl
        })
        await showToast(Toast.Style.Success, t('toastBookmarkCreated'), cleanTitle)
      }
      await onSaved()
      pop()
    } catch (error: unknown) {
      await showToast(
        Toast.Style.Failure,
        isEdit ? t('toastUpdateFailed') : t('toastCreateFailed'),
        resolveBookmarkMutateError(error)
      )
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const editSourceSummary =
    config.mode === 'edit'
      ? [config.item.browserLabel, config.item.profile, config.item.folderBreadcrumb].filter(Boolean).join(' / ')
      : ''

  return (
    <Form
      navigationTitle={isEdit ? t('formEditNavTitle') : t('formCreateNavTitle')}
      isLoading={submitting}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={isEdit ? t('formSaveAction') : t('formCreateAction')}
            icon={Icon.Check}
            onSubmit={handleSubmit}
          />
        </ActionPanel>
      }
    >
      {config.mode === 'edit' ? (
        <Form.Description title={t('formSourceLabel')} text={editSourceSummary} />
      ) : (
        <Form.Dropdown
          id="target"
          title={t('formTargetLabel')}
          value={targetKey}
          error={targetError}
          onChange={value => {
            setTargetKey(value)
            if (targetError) setTargetError(undefined)
          }}
        >
          {config.sources.map(source => {
            const key = encodeSourceKey(source)
            return (
              <Form.Dropdown.Item
                key={key}
                value={key}
                title={`${source.browserLabel} / ${source.profile}`}
                icon={Icon.Globe}
              />
            )
          })}
        </Form.Dropdown>
      )}
      <Form.TextField
        id="title"
        title={t('formTitleLabel')}
        placeholder={t('formTitlePlaceholder')}
        value={title}
        error={titleError}
        autoFocus
        onChange={value => {
          setTitle(value)
          if (titleError) setTitleError(undefined)
        }}
      />
      <Form.TextField
        id="url"
        title={t('formUrlLabel')}
        placeholder={t('formUrlPlaceholder')}
        value={url}
        error={urlError}
        onChange={value => {
          setUrl(value)
          if (urlError) setUrlError(undefined)
        }}
      />
    </Form>
  )
}
