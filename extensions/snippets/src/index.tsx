import React, {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  LocalStorage,
  showToast,
  Toast,
  confirmAlert,
  useNavigation,
  useLocale,
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef
} from '@ztools/declarative-ui'
import type { SnippetCategory, SnippetFormInput, SnippetItem } from './types.js'
import {
  SnippetStoreRepository,
  getSnippetCategoryLabel,
  resolveMacroTemplate,
  validateSnippetInput
} from './macro-engine.js'
import {
  SNIPPETS_STORAGE_KEY,
  assertSnippetUnchanged,
  exportSnippetsJson,
  importSnippetsJson,
  parseStoredSnippets,
  sortSnippets,
  updateSnippets
} from './snippets-storage.js'
import type { SnippetSortMode } from './snippets-storage.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './macro-engine.js'
export * from './snippets-storage.js'

const DYNAMIC_MACRO_RE = /\{(date|time|datetime|clipboard)\}/

function buildSnippetDetailMarkdown(content: string, clipboardPreview: string): string {
  if (!DYNAMIC_MACRO_RE.test(content)) {
    return fencedBlock(content)
  }
  const resolved = resolveMacroTemplate(content, clipboardPreview)
  return `#### ${t('detailTemplateHeading')}\n${fencedBlock(content)}\n\n#### ${t('detailPreviewHeading')}\n${fencedBlock(resolved.text)}`
}

function fencedBlock(content: string): string {
  const runs = String(content).match(/`+/g) || []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}text\n${content}\n${fence}`
}

function getCategoryIcon(category: SnippetCategory): Icon {
  switch (category) {
    case 'invoice':
      return Icon.Document
    case 'address':
      return Icon.Pin
    case 'customer_service':
      return Icon.Text
    case 'code':
      return Icon.Code
    default:
      return Icon.List
  }
}

export interface SnippetEditFormProps {
  initialData?: SnippetItem
  defaultCategory?: SnippetCategory
  onSave: (input: SnippetFormInput, expected?: SnippetItem) => Promise<void>
}

export function SnippetEditForm({ initialData, defaultCategory, onSave }: SnippetEditFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const [title, setTitle] = useState(initialData?.title || '')
  const [category, setCategory] = useState<SnippetCategory>(
    initialData?.category || defaultCategory || 'general'
  )
  const [keyword, setKeyword] = useState(initialData?.keyword || '')
  const [content, setContent] = useState(initialData?.content || '')

  const handleSubmit = useCallback(async () => {
    const payload: SnippetFormInput = {
      id: initialData?.id,
      title,
      category,
      keyword,
      content
    }
    const check = validateSnippetInput(payload)
    if (!check.valid) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('cannotSaveTitle'),
        message: check.error
      })
      return
    }
    try {
      await onSave(payload, initialData)
      pop()
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('cannotSaveTitle'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }, [initialData, title, category, keyword, content, onSave, pop])

  return (
    <Form
      navigationTitle={initialData ? t('editFormTitle') : t('newFormTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('saveAction')} icon={Icon.CheckCircle} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="title"
        title={t('fieldTitle')}
        value={title}
        onChange={setTitle}
        placeholder={t('fieldTitlePlaceholder')}
        autoFocus={true}
      />
      <Form.Dropdown
        id="category"
        title={t('fieldCategory')}
        value={category}
        onChange={(v: string) => setCategory(v as SnippetCategory)}
      >
        <Form.Dropdown.Item title={t('catGeneral')} value="general" />
        <Form.Dropdown.Item title={t('catInvoice')} value="invoice" />
        <Form.Dropdown.Item title={t('catAddress')} value="address" />
        <Form.Dropdown.Item title={t('catCustomerService')} value="customer_service" />
        <Form.Dropdown.Item title={t('catCode')} value="code" />
      </Form.Dropdown>
      <Form.TextField
        id="keyword"
        title={t('fieldKeyword')}
        value={keyword}
        onChange={setKeyword}
        placeholder={t('fieldKeywordPlaceholder')}
      />
      <Form.TextArea
        id="content"
        title={t('fieldContent')}
        value={content}
        onChange={setContent}
        placeholder={t('fieldContentPlaceholder')}
      />
      <Form.Description
        title={t('macroHintTitle')}
        text={t('macroHintText')}
      />
    </Form>
  )
}

export interface ImportSnippetsFormProps {
  onImport: (jsonText: string) => Promise<number>
}

export function ImportSnippetsForm({ onImport }: ImportSnippetsFormProps) {
  useLocale()
  const { pop } = useNavigation()
  const [jsonText, setJsonText] = useState('')

  const handleSubmit = useCallback(async () => {
    try {
      const count = await onImport(jsonText)
      await showToast({ style: Toast.Style.Success, title: t('importSuccessToast', { count }) })
      pop()
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('importFailedToast'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }, [jsonText, onImport, pop])

  return (
    <Form
      navigationTitle={t('importFormTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('importConfirmBtn')} icon={Icon.Upload} onSubmit={handleSubmit} />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="json"
        title={t('importJsonLabel')}
        placeholder={t('importJsonPlaceholder')}
        value={jsonText}
        onChange={setJsonText}
        autoFocus={true}
      />
    </Form>
  )
}

export interface SnippetsProps {
  featureCode?: string
  initialSnippets?: SnippetItem[]
}

export function Snippets({ featureCode = 'snippets-all', initialSnippets }: SnippetsProps = {}) {
  useLocale()
  const { push } = useNavigation()
  const [isLoading, setIsLoading] = useState<boolean>(!initialSnippets)
  const [snippets, setSnippets] = useState<SnippetItem[]>(initialSnippets || [])
  const [searchText, setSearchText] = useState<string>('')
  const [sortMode, setSortMode] = useState<SnippetSortMode>('frequent')
  const [clipboardPreview, setClipboardPreview] = useState<string>('')
  const [categoryFilter, setCategoryFilter] = useState<string>(() => {
    if (featureCode === 'snippets-invoice') return 'invoice'
    if (featureCode === 'snippets-address') return 'address'
    return 'all'
  })

  const readyRef = useRef(Boolean(initialSnippets))
  const savingRef = useRef(false)
  const openedNewRef = useRef(false)
  const [loadError, setLoadError] = useState('')
  const mountedRef = useRef<boolean>(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (initialSnippets) {
      return
    }
    let active = true
    ;(async () => {
      try {
        const raw = await LocalStorage.getItem(SNIPPETS_STORAGE_KEY)
        if (!active || !mountedRef.current) return
        setSnippets(parseStoredSnippets(raw))
        readyRef.current = true
      } catch (error) {
        if (active && mountedRef.current) setLoadError(error instanceof Error ? error.message : String(error))
      } finally {
        if (active && mountedRef.current) {
          setIsLoading(false)
        }
      }
    })()
    return () => {
      active = false
    }
  }, [initialSnippets])

  const persistSnippets = useCallback(async (update: (items: SnippetItem[]) => SnippetItem[]) => {
    if (!readyRef.current) throw new Error(t('notReadyError'))
    if (savingRef.current) throw new Error(t('savingBusyError'))
    savingRef.current = true
    try {
      const nextList = await updateSnippets(update)
      if (mountedRef.current) setSnippets(nextList)
    } finally {
      savingRef.current = false
    }
  }, [])

  const handleSaveSnippet = useCallback(async (input: SnippetFormInput, expected?: SnippetItem) => {
    await persistSnippets((items) => {
      if (input.id) {
        if (!expected || input.id !== expected.id) throw new Error(t('editStateChangedError'))
        assertSnippetUnchanged(items, expected)
      }
      const repository = new SnippetStoreRepository(items)
      repository.save(input)
      return repository.list()
    })
    await showToast({ style: Toast.Style.Success, title: t('savedToast'), message: input.title.trim() })
  }, [persistSnippets])

  const handleDeleteSnippet = useCallback(async (expected: SnippetItem) => {
    // 短语是用户自己写的内容，删除后无法恢复：先确认，取消或确认框打不开都不删
    const confirmed = await confirmAlert({
      title: t('deleteConfirmTitle'),
      message: t('deleteConfirmMessage', { title: expected.title }),
      primaryAction: { title: t('deleteConfirmBtn'), style: 'destructive' },
      dismissAction: { title: t('cancelBtn') }
    })
    if (!confirmed) return
    await persistSnippets((items) => {
      assertSnippetUnchanged(items, expected)
      return items.filter(item => item.id !== expected.id)
    })
    await showToast({ style: Toast.Style.Success, title: t('deletedToast') })
  }, [persistSnippets])

  const handleUseSnippet = useCallback(async (item: SnippetItem, paste: boolean) => {
    try {
      const clipboardText = item.content.includes('{clipboard}') ? await Clipboard.readText() : ''
      const resolved = resolveMacroTemplate(item.content, clipboardText)
      if (paste) await Clipboard.paste(resolved.text)
      else await Clipboard.copy(resolved.text)
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: paste ? t('pasteFailedToast') : t('copyFailedToast'), message: error instanceof Error ? error.message : String(error) })
      return
    }
    try {
      await persistSnippets((items) => items.map((current) => current.id === item.id ? { ...current, useCount: (current.useCount || 0) + 1 } : current))
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: paste ? t('pasteCountSaveFailed') : t('copyCountSaveFailed'), message: error instanceof Error ? error.message : String(error) })
      return
    }
    await showToast({ style: Toast.Style.Success, title: paste ? t('pastedToast') : t('copiedToast') })
  }, [persistSnippets])

  useEffect(() => {
    let active = true
    void Clipboard.readText()
      .then((text) => {
        if (active && mountedRef.current) setClipboardPreview(text || '')
      })
      .catch((err) => {
        console.warn('[snippets] clipboard preview read failed:', err instanceof Error ? err.message : String(err))
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (featureCode !== 'snippets-new' || isLoading || loadError || openedNewRef.current) return
    openedNewRef.current = true
    push(<SnippetEditForm onSave={handleSaveSnippet} />)
  }, [featureCode, isLoading, loadError, handleSaveSnippet, push])

  const handleExportJson = useCallback(async () => {
    try {
      await Clipboard.copy(exportSnippetsJson(snippets))
      await showToast({
        style: Toast.Style.Success,
        title: t('exportJsonSuccessToast', { count: snippets.length })
      })
    } catch (error) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('exportJsonFailedToast'),
        message: error instanceof Error ? error.message : String(error)
      })
    }
  }, [snippets])

  const handleImportJson = useCallback(async (jsonText: string): Promise<number> => {
    let importedCount = 0
    await persistSnippets((items) => {
      const res = importSnippetsJson(jsonText, items)
      if (!res.success) {
        throw new Error(res.error)
      }
      importedCount = res.importedCount
      return res.result
    })
    return importedCount
  }, [persistSnippets])

  const handleOpenImport = useCallback(() => {
    push(<ImportSnippetsForm onImport={handleImportJson} />)
  }, [push, handleImportJson])

  const handleToggleSortMode = useCallback(() => {
    setSortMode((prev) => (prev === 'frequent' ? 'recent' : 'frequent'))
  }, [])

  const filteredSnippets = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    const matched = snippets.filter((item: SnippetItem) => {
      if (categoryFilter !== 'all' && (item.category || 'general') !== categoryFilter) {
        return false
      }
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        (item.keyword || '').toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q)
      )
    })
    return sortSnippets(matched, sortMode)
  }, [snippets, searchText, categoryFilter, sortMode])

  if (isLoading || loadError) {
    return <List isLoading={isLoading}><List.Item id="load-state" title={loadError ? t('loadErrorTitle') : t('loadingTitle')} subtitle={loadError || undefined} /></List>
  }

  const newSnippetDefaultCategory: SnippetCategory =
    categoryFilter === 'all' ? 'general' : (categoryFilter as SnippetCategory)
  const openNewSnippetForm = () =>
    push(<SnippetEditForm defaultCategory={newSnippetDefaultCategory} onSave={handleSaveSnippet} />)

  const globalActions = (
    <>
      <Action
        title={t('newSnippetAction')}
        icon={Icon.Plus}
        shortcut={{ modifiers: ['ctrl'], key: 'n' }}
        onAction={openNewSnippetForm}
      />
      <Action
        title={t('importJsonAction')}
        icon={Icon.Upload}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'i' }}
        onAction={handleOpenImport}
      />
      <Action
        title={t('exportJsonAction')}
        icon={Icon.Download}
        shortcut={{ modifiers: ['ctrl', 'shift'], key: 'e' }}
        onAction={handleExportJson}
      />
      <Action
        title={sortMode === 'frequent' ? t('sortFrequentAction') : t('sortRecentAction')}
        icon={Icon.ArrowUp}
        onAction={handleToggleSortMode}
      />
    </>
  )

  return (
    <List
      isLoading={isLoading}
      isShowingDetail={true}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('searchPlaceholder')}
      actions={<ActionPanel>{globalActions}</ActionPanel>}
      searchBarAccessory={
        <List.Dropdown
          value={categoryFilter}
          onChange={(value) => setCategoryFilter(value)}
          tooltip={t('filterTooltip')}
        >
          <List.Dropdown.Item title={t('filterAll')} value="all" icon={Icon.List} />
          <List.Dropdown.Item title={t('catGeneral')} value="general" icon={Icon.List} />
          <List.Dropdown.Item title={t('catInvoice')} value="invoice" icon={Icon.Document} />
          <List.Dropdown.Item title={t('catAddress')} value="address" icon={Icon.Pin} />
          <List.Dropdown.Item
            title={t('catCustomerService')}
            value="customer_service"
            icon={Icon.Text}
          />
          <List.Dropdown.Item title={t('catCode')} value="code" icon={Icon.Code} />
        </List.Dropdown>
      }
      filterBar={{
        summaryText: t('summaryText', { count: filteredSnippets.length }),
        actions: [
          {
            id: 'new-snippet',
            title: t('newSnippetAction'),
            onAction: openNewSnippetForm
          }
        ]
      }}
    >
      {filteredSnippets.length === 0 ? (
        <List.Item
          id="empty-state"
          icon={Icon.Plus}
          title={snippets.length === 0 ? t('emptyNoSnippetsTitle') : t('emptyNoMatchTitle')}
          subtitle={snippets.length === 0 ? t('emptyNoSnippetsSubtitle') : t('emptyNoMatchSubtitle')}
          actions={
            <ActionPanel>
              <Action
                title={t('newSnippetAction')}
                icon={Icon.Plus}
                shortcut={{ modifiers: ['ctrl'], key: 'n' }}
                onAction={openNewSnippetForm}
              />
              <Action
                title={t('importJsonAction')}
                icon={Icon.Upload}
                shortcut={{ modifiers: ['ctrl', 'shift'], key: 'i' }}
                onAction={handleOpenImport}
              />
            </ActionPanel>
          }
        />
      ) : null}
      {filteredSnippets.map((item: SnippetItem) => (
        <List.Item
          key={item.id}
          id={item.id}
          title={item.title}
          subtitle={item.previewText}
          icon={getCategoryIcon(item.category)}
          accessories={[
            { tag: item.keyword ? t('keywordTag', { keyword: item.keyword }) : getSnippetCategoryLabel(item.category) },
            { text: t('useCountText', { count: item.useCount || 0 }) }
          ]}
          detail={
            <List.Item.Detail
              markdown={buildSnippetDetailMarkdown(item.content, clipboardPreview)}
              metadata={
                <List.Item.Detail.Metadata>
                  <List.Item.Detail.Metadata.Label
                    title={t('fieldCategory')}
                    text={getSnippetCategoryLabel(item.category)}
                  />
                  {item.keyword ? (
                    <List.Item.Detail.Metadata.Label title={t('fieldKeyword')} text={item.keyword} />
                  ) : null}
                  <List.Item.Detail.Metadata.Label
                    title={t('metaUseCount')}
                    text={t('useCountText', { count: item.useCount || 0 })}
                  />
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={
            <ActionPanel>
              <Action
                title={t('pasteAction')}
                icon={Icon.ArrowUp}
                onAction={() => handleUseSnippet(item, true)}
              />
              <Action
                title={t('copyAction')}
                onAction={() => handleUseSnippet(item, false)}
                shortcut={{ modifiers: ['ctrl'], key: 'return' }}
              />
              <Action
                title={t('editAction')}
                icon={Icon.Pencil}
                shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                onAction={() =>
                  push(<SnippetEditForm initialData={item} onSave={handleSaveSnippet} />)
                }
              />
              {globalActions}
              <Action
                title={t('deleteAction')}
                icon={Icon.Trash}
                style={Action.Style.Destructive}
                shortcut={{ modifiers: ['ctrl'], key: 'backspace' }}
                onAction={() => handleDeleteSnippet(item)}
              />
            </ActionPanel>
          }
        />
      ))}
    </List>
  )
}

export const SnippetsCommand = Snippets
export default Snippets

export const commands = {
  'snippets-all': Snippets,
  'snippets-invoice': () => <Snippets featureCode="snippets-invoice" />,
  'snippets-address': () => <Snippets featureCode="snippets-address" />,
  'snippets-new': () => <Snippets featureCode="snippets-new" />
}
