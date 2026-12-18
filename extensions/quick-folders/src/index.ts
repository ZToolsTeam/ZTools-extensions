import {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  LocalStorage,
  useState,
  useEffect,
  useLocale,
  useNavigation,
  showToast,
  Toast,
  confirmAlert
} from '@ztools/declarative-ui'
import {
  addCustomFolder,
  buildFolders,
  buildFoldersFromHost,
  buildTerminalCdCommand,
  CUSTOM_FOLDERS_STORAGE_KEY,
  normalizeCustomFolders,
  removeCustomFolder,
  toCustomFolderItem,
  togglePinCustomFolder,
  updateCustomFolder,
  type CustomFolderEntry,
  type FolderItem,
  type HostFolderPaths
} from './logic.js'
import { callHostTransport, getRealSystemPath } from './native-ipc.js'
import { extractErrorCode, extractHostCode, resolveErrorMessage } from './error-i18n.js'
import { t } from './i18n.js'

/**
 * 读取常用目录：优先用宿主的 system_list_common_folders（按平台生成、标明是否存在，并把存在的目录授权给本窗口打开）；
 * 旧宿主没有该方法（或返回结构不对）时回落到逐个 system_get_path 再按系统约定拼路径。
 */
async function loadFolders(): Promise<FolderItem[]> {
  const res = await callHostTransport<{ folders?: unknown }>('system_list_common_folders', {})
  if (res.ok) {
    const list = buildFoldersFromHost(res.data?.folders)
    if (list) return list
  }
  // 不读 'temp'：旧宿主返回的是 ZTools 自己的缓存目录，临时文件夹由 buildFolders 按系统约定生成
  const names = ['home', 'desktop', 'downloads', 'documents', 'pictures', 'videos', 'music', 'appData'] as const
  const values = await Promise.all(names.map((name) => getRealSystemPath(name)))
  const paths = Object.fromEntries(names.map((name, i) => [name, values[i] || ''])) as unknown as HostFolderPaths
  return buildFolders(paths)
}

async function loadCustomFolders(): Promise<{ list: CustomFolderEntry[]; error: string }> {
  try {
    const raw = await LocalStorage.getItem(CUSTOM_FOLDERS_STORAGE_KEY)
    return { list: normalizeCustomFolders(raw), error: '' }
  } catch (err) {
    return { list: [], error: err instanceof Error ? err.message : String(err) }
  }
}

async function mutateCustomFolders(
  updater: (current: CustomFolderEntry[]) => CustomFolderEntry[]
): Promise<CustomFolderEntry[]> {
  if (typeof LocalStorage.updateItem === 'function') {
    return LocalStorage.updateItem(CUSTOM_FOLDERS_STORAGE_KEY, (raw: unknown) => updater(normalizeCustomFolders(raw)))
  }
  const current = normalizeCustomFolders(await LocalStorage.getItem(CUSTOM_FOLDERS_STORAGE_KEY))
  const next = updater(current)
  await LocalStorage.setItem(CUSTOM_FOLDERS_STORAGE_KEY, next)
  return next
}

/**
 * 复制文本：等宿主确认写入成功后才提示成功；写入失败（内容为空、超过上限、剪贴板被占用等）时提示失败原因，不能假装已复制
 */
async function copyWithToast(text: string, successTitle: string, successMessage?: string): Promise<void> {
  try {
    await Clipboard.copy(text)
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t('copyFailedTitle'),
      message: err instanceof Error ? err.message : String(err)
    })
    return
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, message: successMessage })
}

/** 判断宿主调用失败是否属于路径未授权 / 权限不足 */
function isPermissionDeniedResult(res: { errorCode?: string; error?: string; errorDetails?: Record<string, unknown> }): boolean {
  const code = (extractErrorCode(res) || extractHostCode(res)).toUpperCase()
  if (code === 'PERMISSION_DENIED' || code === 'EACCES' || code === 'EPERM') return true
  const msg = String(res.error || '')
  return /\b(?:PERMISSION_DENIED|EACCES|EPERM)\b|not authorized|permission denied|access denied/i.test(msg)
}

/** 判断宿主调用失败是否属于目标目录不存在 */
function isFolderNotFoundResult(res: { errorCode?: string; error?: string; errorDetails?: Record<string, unknown> }): boolean {
  const code = (extractErrorCode(res) || extractHostCode(res)).toUpperCase()
  if (code === 'FILE_NOT_FOUND' || code === 'ENOENT' || code === 'ENOTDIR') return true
  const msg = String(res.error || '')
  // i18n-allow: legacy host fallback
  return /\b(?:FILE_NOT_FOUND|ENOENT|ENOTDIR)\b|no such file|not found|does not exist|cannot find the (?:file|path)/i.test(msg) || /不存在|找不到指定/.test(msg)
}

/** 将常见宿主错误映射为当前语言的友好提示，避免直接裸抛英文技术错误 */
function formatFolderHostError(
  res: { errorCode?: string; error?: string; errorDetails?: Record<string, unknown> },
  fallback: string
): string {
  if (isFolderNotFoundResult(res)) {
    return t('errFolderMissingOrMoved')
  }
  return resolveErrorMessage(res, fallback)
}

/** 通过宿主 filesystem_directory_exists 批量探测自定义收藏目录是否存在 */
async function probeCustomFoldersExistence(entries: readonly CustomFolderEntry[]): Promise<Record<string, boolean>> {
  if (entries.length === 0) return {}
  const results = await Promise.all(
    entries.map(async (entry) => {
      const res = await callHostTransport<{ exists?: boolean }>('filesystem_directory_exists', { path: entry.path })
      if (res.ok && typeof res.data?.exists === 'boolean') {
        return [entry.path, res.data.exists] as const
      }
      if (isFolderNotFoundResult(res)) {
        return [entry.path, false] as const
      }
      return null
    })
  )
  const map: Record<string, boolean> = {}
  for (const item of results) {
    if (item) map[item[0]] = item[1]
  }
  return map
}

function CustomFolderForm(props: {
  initial?: { path: string; name: string }
  onSave: (input: { path: string; name?: string }) => Promise<string | null>
}) {
  useLocale()
  const { pop } = useNavigation()
  const [folderPath, setFolderPath] = useState(props.initial?.path ?? '')
  const [folderName, setFolderName] = useState(props.initial?.name ?? '')
  const [pathError, setPathError] = useState('')

  async function handleSubmit() {
    const err = await props.onSave({ path: folderPath, name: folderName })
    if (err) {
      setPathError(err)
      return
    }
    pop()
  }

  async function handlePickFolderInForm() {
    const res = await callHostTransport<{ canceled?: boolean; folderPath?: string; filePaths?: string[] }>(
      'window_show_select_folder_dialog',
      { title: t('reauthorizeDialogTitle'), ...(folderPath.trim() ? { defaultPath: folderPath.trim() } : {}) }
    )
    if (!res.ok) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSelectDialogFailed'),
        message: res.error
      })
      return
    }
    if (res.data?.canceled) return
    const selectedPath = String(res.data?.folderPath || res.data?.filePaths?.[0] || '').trim()
    if (!selectedPath) return
    setFolderPath(selectedPath)
    if (pathError) setPathError('')
  }

  return Form({
    navigationTitle: props.initial ? t('editFormTitle') : t('formTitle'),
    actions: ActionPanel({
      children: [
        Action.SubmitForm({
          title: t('formSubmitAction'),
          icon: Icon.Checkmark,
          onSubmit: () => handleSubmit()
        }),
        Action({
          title: t('pickFolderInFormAction'),
          icon: Icon.Folder,
          onAction: () => handlePickFolderInForm()
        })
      ]
    }),
    children: [
      Form.TextField({
        id: 'path',
        title: t('formPathLabel'),
        placeholder: t('formPathPlaceholder'),
        value: folderPath,
        error: pathError || undefined,
        autoFocus: true,
        onChange: (value: string) => {
          setFolderPath(value)
          if (pathError) setPathError('')
        }
      }),
      Form.TextField({
        id: 'name',
        title: t('formNameLabel'),
        placeholder: t('formNamePlaceholder'),
        value: folderName,
        onChange: setFolderName
      })
    ]
  })
}

type CategoryFilter = 'all' | 'custom' | 'personal' | 'system' | 'temp'

export default function QuickFoldersCommand() {
  useLocale()
  const { push } = useNavigation()
  const [searchText, setSearchText] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all')
  const [folders, setFolders] = useState<FolderItem[]>([])
  const [customFolders, setCustomFolders] = useState<CustomFolderEntry[]>([])
  const [customExistenceMap, setCustomExistenceMap] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    // 从宿主读取当前用户的真实目录，不再写死 C:\Users\Default；读取失败时如实显示宿主给出的原因
    Promise.all([
      loadFolders().then(
        (list) => ({ list, error: list.length === 0 ? t('noFoldersError') : '' }),
        (err: unknown) => ({ list: [] as FolderItem[], error: err instanceof Error ? err.message : String(err) })
      ),
      loadCustomFolders()
    ]).then(async ([sysResult, customResult]) => {
      if (!alive) return
      setFolders(sysResult.list)
      setCustomFolders(customResult.list)
      const existsMap = await probeCustomFoldersExistence(customResult.list)
      if (!alive) return
      setCustomExistenceMap(existsMap)
      setLoading(false)
      if (sysResult.error) void showToast({ style: Toast.Style.Failure, title: t('loadFailedTitle'), message: sysResult.error })
      if (customResult.error) void showToast({ style: Toast.Style.Failure, title: t('loadCustomFailedTitle'), message: customResult.error })
    })
    return () => { alive = false }
  }, [])

  async function saveCustomFolder(input: { path: string; name?: string }): Promise<string | null> {
    let addedPath = ''
    let validationError: 'errPathEmpty' | 'errDuplicatePath' | null = null
    try {
      const next = await mutateCustomFolders((current) => {
        const result = addCustomFolder(current, input)
        if (!result.ok) {
          validationError = result.errorKey
          return current
        }
        addedPath = result.added.path
        return result.list
      })
      if (validationError) {
        const msg = t(validationError)
        await showToast({ style: Toast.Style.Failure, title: t('toastSaveFailed'), message: msg })
        return msg
      }
      setCustomFolders(next)
      void probeCustomFoldersExistence(next).then(setCustomExistenceMap)
      await showToast({ style: Toast.Style.Success, title: t('toastFolderAdded'), message: addedPath })
      return null
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await showToast({ style: Toast.Style.Failure, title: t('toastSaveFailed'), message })
      return message
    }
  }

  async function editCustomFolder(id: string, input: { path: string; name?: string }): Promise<string | null> {
    let updatedPath = ''
    let validationError: 'errPathEmpty' | 'errDuplicatePath' | 'errNotFound' | null = null
    try {
      const next = await mutateCustomFolders((current) => {
        const result = updateCustomFolder(current, id, input)
        if (!result.ok) {
          validationError = result.errorKey
          return current
        }
        updatedPath = result.updated.path
        return result.list
      })
      if (validationError) {
        const msg = t(validationError)
        await showToast({ style: Toast.Style.Failure, title: t('toastSaveFailed'), message: msg })
        return msg
      }
      setCustomFolders(next)
      void probeCustomFoldersExistence(next).then(setCustomExistenceMap)
      await showToast({ style: Toast.Style.Success, title: t('toastFolderUpdated'), message: updatedPath })
      return null
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await showToast({ style: Toast.Style.Failure, title: t('toastSaveFailed'), message })
      return message
    }
  }

  function openManualAddForm() {
    push(() => CustomFolderForm({ onSave: saveCustomFolder }))
  }

  function openEditCustomForm(folder: FolderItem) {
    push(() =>
      CustomFolderForm({
        initial: { path: folder.path, name: folder.name },
        onSave: (input) => editCustomFolder(folder.id, input)
      })
    )
  }

  async function pickAndAddFolder() {
    const res = await callHostTransport<{ canceled?: boolean; folderPath?: string; filePaths?: string[] }>(
      'window_show_select_folder_dialog',
      { title: t('addFolderAction') }
    )
    if (!res.ok) {
      if (res.errorCode === 'METHOD_NOT_AVAILABLE' || res.errorCode === 'NOT_SUPPORTED') {
        openManualAddForm()
        return
      }
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSelectDialogFailed'),
        message: res.error
      })
      return
    }
    if (res.data?.canceled) return
    const selectedPath = String(res.data?.folderPath || res.data?.filePaths?.[0] || '').trim()
    if (!selectedPath) return
    await saveCustomFolder({ path: selectedPath })
  }

  async function handleTogglePin(id: string) {
    try {
      let pinned = false
      const next = await mutateCustomFolders((current) => {
        const result = togglePinCustomFolder(current, id)
        pinned = result.pinned
        return result.list
      })
      setCustomFolders(next)
      await showToast({ style: Toast.Style.Success, title: pinned ? t('toastFolderPinned') : t('toastFolderUnpinned') })
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSaveFailed'),
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async function handleRemoveCustom(folder: FolderItem) {
    const confirmed = await confirmAlert({
      title: t('confirmRemoveTitle', { name: folder.name }),
      message: t('confirmRemoveMsg'),
      primaryAction: { title: t('removeFolderAction'), style: 'destructive' },
      dismissAction: { title: t('confirmCancel') }
    })
    if (!confirmed) return
    try {
      const next = await mutateCustomFolders((current) => removeCustomFolder(current, folder.id))
      setCustomFolders(next)
      await showToast({ style: Toast.Style.Success, title: t('toastFolderRemoved') })
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSaveFailed'),
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async function reauthorizeFolder(folder: FolderItem): Promise<string | null> {
    const res = await callHostTransport<{ canceled?: boolean; folderPath?: string; filePaths?: string[] }>(
      'window_show_select_folder_dialog',
      { title: t('reauthorizeDialogTitle'), ...(folder.path ? { defaultPath: folder.path } : {}) }
    )
    if (!res.ok) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastSelectDialogFailed'),
        message: res.error
      })
      return null
    }
    if (res.data?.canceled) return null
    const selectedPath = String(res.data?.folderPath || res.data?.filePaths?.[0] || '').trim()
    if (!selectedPath) return null

    if (folder.category === 'custom' && selectedPath !== folder.path) {
      const err = await editCustomFolder(folder.id, { path: selectedPath, name: folder.name })
      return err ? null : selectedPath
    }
    await showToast({ style: Toast.Style.Success, title: t('toastReauthorizedTitle'), message: selectedPath })
    return selectedPath
  }

  async function openFolder(folder: FolderItem) {
    const res = await callHostTransport('shell_open_path', { fullPath: folder.path })
    if (res.ok) {
      await showToast({ style: Toast.Style.Success, title: t('openedTitle'), message: folder.path })
      return
    }
    if (isPermissionDeniedResult(res)) {
      const confirmed = await confirmAlert({
        title: t('permissionDeniedConfirmTitle'),
        message: t('permissionDeniedConfirmMsg', { path: folder.path }),
        primaryAction: { title: t('reauthorizeFolderAction'), style: 'default' },
        dismissAction: { title: t('confirmCancel') }
      })
      if (confirmed) {
        const nextPath = await reauthorizeFolder(folder)
        if (nextPath) {
          const retry = await callHostTransport('shell_open_path', { fullPath: nextPath })
          await showToast(
            retry.ok
              ? { style: Toast.Style.Success, title: t('openedTitle'), message: nextPath }
              : {
                  style: Toast.Style.Failure,
                  title: t('openFailedTitle'),
                  message: `${nextPath}：${formatFolderHostError(retry, t('errOpenFolderGeneric'))}`
                }
          )
        }
        return
      }
      await showToast({
        style: Toast.Style.Failure,
        title: t('openFailedTitle'),
        message: t('permissionDeniedHint', { path: folder.path })
      })
      return
    }
    if (isFolderNotFoundResult(res) && folder.category === 'custom') {
      setCustomExistenceMap((prev) => ({ ...prev, [folder.path]: false }))
    }
    await showToast({
      style: Toast.Style.Failure,
      title: t('openFailedTitle'),
      message: `${folder.path}：${formatFolderHostError(res, t('errOpenFolderGeneric'))}`
    })
  }

  async function openInTerminal(folder: FolderItem) {
    const res = await callHostTransport('shell_open_terminal', { path: folder.path, cwd: folder.path })
    if (res.ok) {
      await showToast({ style: Toast.Style.Success, title: t('openedTerminalTitle'), message: folder.path })
      return
    }
    if (res.errorCode === 'METHOD_NOT_AVAILABLE' || res.errorCode === 'NOT_SUPPORTED' || res.errorCode === 'METHOD_NOT_FOUND') {
      const cdCommand = buildTerminalCdCommand(folder.path)
      await copyWithToast(
        cdCommand,
        t('openTerminalFallbackTitle'),
        t('openTerminalFallbackMsg', { cmd: cdCommand })
      )
      return
    }
    if (isPermissionDeniedResult(res)) {
      const confirmed = await confirmAlert({
        title: t('permissionDeniedConfirmTitle'),
        message: t('permissionDeniedConfirmMsg', { path: folder.path }),
        primaryAction: { title: t('reauthorizeFolderAction'), style: 'default' },
        dismissAction: { title: t('confirmCancel') }
      })
      if (confirmed) {
        const nextPath = await reauthorizeFolder(folder)
        if (nextPath) {
          const retry = await callHostTransport('shell_open_terminal', { path: nextPath, cwd: nextPath })
          if (retry.ok) {
            await showToast({ style: Toast.Style.Success, title: t('openedTerminalTitle'), message: nextPath })
          } else {
            await showToast({
              style: Toast.Style.Failure,
              title: t('openTerminalFailedTitle'),
              message: `${nextPath}：${formatFolderHostError(retry, t('errOpenTerminalGeneric'))}`
            })
          }
        }
        return
      }
      await showToast({
        style: Toast.Style.Failure,
        title: t('openTerminalFailedTitle'),
        message: t('permissionDeniedHint', { path: folder.path })
      })
      return
    }
    if (isFolderNotFoundResult(res) && folder.category === 'custom') {
      setCustomExistenceMap((prev) => ({ ...prev, [folder.path]: false }))
    }
    await showToast({
      style: Toast.Style.Failure,
      title: t('openTerminalFailedTitle'),
      message: `${folder.path}：${formatFolderHostError(res, t('errOpenTerminalGeneric'))}`
    })
  }

  const allFolders = [...customFolders.map((entry) => toCustomFolderItem(entry, customExistenceMap[entry.path])), ...folders]
  const query = searchText.trim().toLowerCase()
  const filtered = allFolders.filter(f => {
    if (categoryFilter !== 'all' && f.category !== categoryFilter) return false
    if (!query) return true
    return (
      f.name.toLowerCase().includes(query) ||
      f.path.toLowerCase().includes(query) ||
      f.description.toLowerCase().includes(query) ||
      (f.keywords || []).some(k => k.toLowerCase().includes(query))
    )
  })

  const custom = filtered.filter(f => f.category === 'custom')
  const personal = filtered.filter(f => f.category === 'personal')
  const system = filtered.filter(f => f.category === 'system')
  const temp = filtered.filter(f => f.category === 'temp')

  function renderFolderItem(f: FolderItem) {
    const isCustom = f.category === 'custom'
    const cdCommand = buildTerminalCdCommand(f.path)
    return List.Item({
      id: f.id,
      title: f.name,
      subtitle: f.path,
      icon: isCustom && f.pinned ? Icon.Pin : Icon.Folder,
      keywords: f.keywords,
      accessories: [
        ...(f.exists === false ? [{ tag: t('invalidFolderTag') }] : []),
        ...(isCustom && f.pinned ? [{ tag: t('pinnedTag') }] : []),
        {
          text: f.description
        }
      ],
      actions: ActionPanel({
        title: f.name,
        children: [
          Action({
            title: t('openAction'),
            icon: Icon.ArrowRight,
            onAction: () => openFolder(f)
          }),
          Action({
            title: t('openInTerminalAction'),
            icon: Icon.Terminal,
            shortcut: { modifiers: ['ctrl', 'shift'], key: 't' },
            onAction: () => openInTerminal(f)
          }),
          Action({
            title: t('copyPathAction'),
            icon: Icon.Clipboard,
            shortcut: { modifiers: ['ctrl'], key: 'c' },
            onAction: () => copyWithToast(f.path, t('copiedPathTitle'), f.path)
          }),
          Action.ShowInFinder({
            title: t('revealInFolderAction'),
            path: f.path
          }),
          Action({
            title: t('copyTerminalCdAction'),
            icon: Icon.Terminal,
            onAction: () => copyWithToast(cdCommand, t('copiedTerminalCdTitle'), cdCommand)
          }),
          ...(isCustom
            ? [
                Action({
                  title: t('reauthorizeFolderAction'),
                  icon: Icon.Checkmark,
                  onAction: async () => {
                    await reauthorizeFolder(f)
                  }
                }),
                Action({
                  title: t('editFolderAction'),
                  icon: Icon.Pencil,
                  shortcut: { modifiers: ['ctrl'], key: 'e' },
                  onAction: () => openEditCustomForm(f)
                }),
                Action({
                  title: f.pinned ? t('unpinFolderAction') : t('pinFolderAction'),
                  icon: Icon.Pin,
                  onAction: () => handleTogglePin(f.id)
                }),
                Action({
                  title: t('removeFolderAction'),
                  icon: Icon.Trash,
                  style: Action.Style.Destructive,
                  onAction: () => handleRemoveCustom(f)
                })
              ]
            : [])
        ]
      })
    })
  }

  const sections = [
    custom.length > 0 &&
      List.Section({
        title: t('sectionCustom', { count: custom.length }),
        children: custom.map(renderFolderItem)
      }),
    personal.length > 0 &&
      List.Section({
        title: t('sectionPersonal', { count: personal.length }),
        children: personal.map(renderFolderItem)
      }),
    system.length > 0 &&
      List.Section({
        title: t('sectionSystem', { count: system.length }),
        children: system.map(renderFolderItem)
      }),
    temp.length > 0 &&
      List.Section({
        title: t('sectionTemp', { count: temp.length }),
        children: temp.map(renderFolderItem)
      })
  ].filter(Boolean)

  return List({
    isLoading: loading,
    searchBarPlaceholder: t('searchPlaceholder'),
    onSearchTextChange: setSearchText,
    searchBarAccessory: List.Dropdown({
      tooltip: t('categoryTooltip'),
      value: categoryFilter,
      onChange: (value: string) =>
        setCategoryFilter(
          value === 'custom' || value === 'personal' || value === 'system' || value === 'temp' ? value : 'all'
        ),
      children: [
        List.Dropdown.Item({ title: t('categoryAll'), value: 'all' }),
        List.Dropdown.Item({ title: t('categoryCustom'), value: 'custom' }),
        List.Dropdown.Item({ title: t('categoryPersonal'), value: 'personal' }),
        List.Dropdown.Item({ title: t('categorySystem'), value: 'system' }),
        List.Dropdown.Item({ title: t('categoryTemp'), value: 'temp' })
      ]
    }),
    filterBar: {
      summaryText: t('summaryText', { systemCount: folders.length, customCount: customFolders.length }),
      actions: [
        { id: 'add-folder', title: t('addFolderAction'), icon: Icon.Plus, onAction: () => pickAndAddFolder() },
        { id: 'manual-add-folder', title: t('manualAddFolderAction'), icon: Icon.Pencil, onAction: () => openManualAddForm() }
      ]
    },
    actions: ActionPanel({
      children: [
        Action({
          title: t('addFolderAction'),
          icon: Icon.Plus,
          shortcut: { modifiers: ['ctrl'], key: 'n' },
          onAction: () => pickAndAddFolder()
        }),
        Action({
          title: t('manualAddFolderAction'),
          icon: Icon.Pencil,
          onAction: () => openManualAddForm()
        })
      ]
    }),
    children:
      sections.length > 0
        ? sections
        : [
            List.EmptyView({
              title: t('emptyTitle'),
              description: t('emptyDescription'),
              icon: Icon.Folder
            })
          ]
  })
}
