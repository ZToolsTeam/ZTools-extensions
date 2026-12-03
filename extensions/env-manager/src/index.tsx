import React, { Action, ActionPanel, Clipboard, Color, Form, Icon, List, Toast, confirmAlert, getLocale, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  applyEnvironment,
  buildCleanedAndDeduplicatedPath,
  cancelEnvironment,
  darwinPathProblem,
  deduplicatePathEntries,
  exportEnvSnapshot,
  findDuplicatePathKeys,
  getScopePathState,
  isPathKey,
  loadEnvironment,
  normalizePathEntry,
  pathSeparator,
  pickDirectory,
  prepareEnvironment
} from './env-service.js'
import type { EnvChange, EnvItem, EnvPath, EnvScope, EnvSnapshot } from './types.js'
export * from './types.js'
export * from './env-service.js'
const failure = (error: unknown) => error instanceof Error ? error.message : String(error)
const sourceName = (scope: EnvItem['scope'], platform: string) => scope === 'process' ? t('sourceProcess') : scope === 'system' ? t('sourceSystem') : platform === 'darwin' ? t('sourceDarwinShell') : t('sourceUser')
/**
 * 当前进程里由 shell 或系统自动维护、对用户没有意义的变量：`_`（上一条命令的参数）、SHLVL、OLDPWD，
 * 以及 macOS 以双下划线开头的系统私有变量（如 __CF_USER_TEXT_ENCODING、__CFBundleIdentifier）。
 * 只过滤当前进程；用户在配置里自己写的同名变量照常显示。
 */
export function isShellInternal(item: Pick<EnvItem, 'key' | 'scope'>): boolean {
  return item.scope === 'process' && (item.key === '_' || item.key === 'SHLVL' || item.key === 'OLDPWD' || item.key.startsWith('__'))
}
/**
 * 名字像密钥的变量（GITHUB_TOKEN、AWS_SECRET_ACCESS_KEY、OPENAI_API_KEY、DB_PASSWORD 等）：列表里默认遮住值，
 * 防止打开插件或共享屏幕时直接露出密钥；用户在操作面板里选「显示变量值」才显示，复制和编辑不受影响。
 */
export function isSensitiveKey(key: string): boolean {
  return /(^|_)(TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|PWD_?HASH|CREDENTIALS?|PRIVATE_?KEY|ACCESS_?KEY|API_?KEY|KEY|COOKIE)(_|$)/i.test(key) && key.toUpperCase() !== 'PWD'
}
/** 遮住后的显示：只说明有值和长度，不露出任何字符 */
export function maskedValue(value: string): string {
  return value ? t('maskedValueHidden', { count: value.length }) : t('emptyValueLabel')
}
const SCOPE_ORDER: EnvItem['scope'][] = ['user', 'system', 'process']
/** 变量按来源分组（用户/终端、系统、当前进程），组内按变量名排序（不区分大小写）；来源只在分组标题出现一次，不在每行重复。 */
export function groupVariables(items: EnvItem[], platform: string) {
  const locale = getLocale()
  return SCOPE_ORDER.map(scope => ({
    scope,
    title: scope === 'process' ? t('sourceProcessReadonly') : sourceName(scope, platform),
    items: items.filter(v => v.scope === scope).sort((a, b) => a.key.localeCompare(b.key, locale, { sensitivity: 'base' }) || a.key.localeCompare(b.key, locale))
  })).filter(group => group.items.length)
}

export function EnvVarForm({ item, snapshot, onSave }: { item?: EnvItem; snapshot: EnvSnapshot; onSave: (change: EnvChange, isCurrent: () => boolean) => Promise<boolean> }) {
  useLocale()
  const { pop } = useNavigation()
  const [key, setKey] = useState(item?.key || ''), [value, setValue] = useState(item?.value || '')
  const [source, setSource] = useState<EnvScope>(item?.scope === 'system' ? 'system' : 'user'), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const active = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (active.current) void cancelEnvironment().catch(e => console.warn('Cancel unconfirmed after form close', e)) } }, [])
  const submit = async () => {
    if (active.current) return
    active.current = true; setBusy(true); setError('')
    try {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key.trim())) throw new Error(t('invalidVarName'))
      const pathProblem = snapshot.platform === 'darwin' && key.trim() === 'PATH' ? darwinPathProblem(value) : ''
      if (pathProblem) throw new Error(pathProblem)
      if (await onSave({ kind: 'set', source, key: key.trim(), value }, () => alive.current) && alive.current) pop()
    } catch (e) { if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastNotSavedTitle'), failure(e)) } }
    finally { active.current = false; if (alive.current) setBusy(false) }
  }
  const pickDirForValue = async () => {
    if (active.current) return
    try {
      const dir = await pickDirectory(t('dialogPickDirTitle'))
      if (!dir || !alive.current) return
      if (isPathKey(key.trim(), snapshot.platform) && value.trim()) {
        const sep = pathSeparator(snapshot.platform)
        setValue(`${value}${value.endsWith(sep) ? '' : sep}${dir}`)
      } else {
        setValue(dir)
      }
    } catch (e) {
      if (alive.current) {
        setError(failure(e))
        await showToast(Toast.Style.Failure, t('toastOpFailedTitle'), failure(e))
      }
    }
  }
  return <Form navigationTitle={item?.scope === 'process' ? t('formTitlePersist') : item ? t('formTitleEdit') : t('formTitleNew')} isLoading={busy}
    actions={<ActionPanel><Action.SubmitForm title={t('actionPreviewSave')} onSubmit={submit} /><Action title={t('actionPickDirToValue')} icon={Icon.Folder} onAction={() => void pickDirForValue()} /><Action title={t('actionCancelBack')} onAction={pop} /></ActionPanel>}>
    {item ? <Form.Description title={t('fieldKeyTitle')} text={key} /> : <Form.TextField id="key" title={t('fieldKeyTitle')} value={key} onChange={setKey} placeholder={t('fieldKeyPlaceholder')} autoFocus={true} />}
    <Form.TextArea id="value" title={t('fieldValueTitle')} value={value} onChange={setValue} placeholder={t('fieldValuePlaceholder')} autoFocus={Boolean(item)} />
    <Form.Dropdown id="source" title={t('fieldSourceTitle')} value={source} onChange={v => setSource(v as EnvScope)}>
      {snapshot.sources.map(s => <Form.Dropdown.Item key={s.id} value={s.id} title={s.label} />)}
    </Form.Dropdown>
    <Form.Description title={t('fieldNoticeTitle')} text={snapshot.notice} />
    {snapshot.platform === 'darwin' && <Form.Description title={t('fieldLiteralTitle')} text={t('fieldLiteralText')} />}
    {snapshot.platform === 'darwin' && key.trim() === 'PATH' && <Form.Description title={t('fieldPathHintTitle')} text={t('darwinPathNotice')} />}
    {error && <Form.Description title={t('fieldNotSavedTitle')} text={error} />}
  </Form>
}

export function EnvManagerCommand({ featureCode = 'env-all', pickDirectoryFn = pickDirectory }: { featureCode?: string; pickDirectoryFn?: (title: string) => Promise<string | null> } = {}) {
  useLocale()
  const { push } = useNavigation()
  const [snapshot, setSnapshot] = useState<EnvSnapshot | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [revealed, setRevealed] = useState<string[]>([])
  const [category, setCategory] = useState(featureCode === 'env-backup' ? 'backups' : featureCode === 'env-path-clean' ? 'invalid' : 'all'), [query, setQuery] = useState('')
  const active = useRef(false), alive = useRef(true), current = useRef<EnvSnapshot | null>(null)
  const reload = async () => {
    current.current = null; setSnapshot(null)
    const result = await loadEnvironment()
    if (alive.current) { current.current = result; setSnapshot(result) }
  }
  const work = async (fn: () => Promise<void>) => {
    if (active.current) return
    active.current = true; setBusy(true); setError('')
    try { await fn() } catch (e) { if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastOpFailedTitle'), failure(e)) } }
    finally { active.current = false; if (alive.current) setBusy(false) }
  }
  const refresh = () => work(reload)
  useEffect(() => { alive.current = true; void refresh(); return () => { alive.current = false; if (active.current) void cancelEnvironment().catch(e => console.warn('Env cancellation unconfirmed', e)) } }, [])
  const mutate = async (change: EnvChange, isCurrent: () => boolean = () => true, detail?: { removed?: string[]; added?: string[] }): Promise<boolean> => {
    if (active.current) throw new Error(t('errOpBusy'))
    const loaded = current.current
    if (!loaded) throw new Error(t('errLoadEnvFirst'))
    active.current = true; setBusy(true); setError('')
    try {
      const plan = await prepareEnvironment(loaded.sessionId, change)
      if (!alive.current || !isCurrent()) return false
      const pathWarning = loaded.platform === 'darwin' && change.kind === 'set' && change.key === 'PATH' ? t('darwinPathNotice') + '\n' : ''
      const removedList = plan.removed.length ? plan.removed : (detail?.removed ?? [])
      const addedList = detail?.added ?? []
      const removedPart = removedList.length ? t('confirmRemovedHeader', { dirs: removedList.join('\n') }) : ''
      const addedPart = addedList.length ? t('confirmAddedHeader', { dirs: addedList.join('\n') }) : ''
      const confirmed = await confirmAlert({ title: plan.summary, message: `${t('confirmLocationLabel', { location: plan.location })}${pathWarning}${addedPart}${removedPart}${t('confirmBackupNote', { notice: plan.notice })}`, primaryAction: { title: t('confirmApplyBtn') }, dismissAction: { title: t('cancelBtn') } })
      if (!confirmed || !alive.current || !isCurrent()) { await cancelEnvironment(); return false }
      let result: { backupId: string; summary: string; recoveryPath?: string } | undefined, operationError = ''
      try { result = await applyEnvironment(plan.planId) } catch (e) { operationError = failure(e) }
      if (!alive.current) return false
      let refreshError = ''
      try { await reload() } catch (e) { refreshError = failure(e) }
      if (operationError) throw new Error(refreshError ? `${operationError}; ${t('refreshFailedPrefix', { error: refreshError })}` : operationError)
      if (refreshError) {
        // 写入已读回核验，只是列表没刷新成功：如实说明已保存，不报成“未修改成功”，以免用户重复提交
        if (alive.current) { setError(t('savedRefreshFailedErr', { error: refreshError })); await showToast(Toast.Style.Failure, t('savedRefreshFailedToastTitle'), t('savedRefreshFailedToastMsg', { error: refreshError })) }
        return isCurrent()
      }
      if (alive.current && isCurrent() && result) await showToast(Toast.Style.Success, t('toastSavedTitle'), result.recoveryPath ? t('toastSavedRecoveryMsg', { path: result.recoveryPath }) : t('toastSavedBackupMsg'))
      return isCurrent()
    } finally { active.current = false; if (alive.current) setBusy(false) }
  }
  const runChange = async (change: EnvChange, detail?: { removed?: string[]; added?: string[] }) => { try { await mutate(change, () => true, detail) } catch (e) { if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) } } }
  const validateDarwinPath = (loaded: EnvSnapshot, key: string, value: string) => {
    if (loaded.platform === 'darwin' && key === 'PATH') {
      const problem = darwinPathProblem(value)
      if (problem) throw new Error(problem)
    }
  }
  const removePathEntry = async (entry: EnvPath) => {
    if (entry.scope === 'process') return
    const loaded = current.current
    if (!loaded) return
    try {
      const state = getScopePathState(loaded, entry.scope)
      const nextEntries = state.entries.filter((_, idx) => idx !== entry.index)
      const nextValue = nextEntries.join(pathSeparator(loaded.platform))
      validateDarwinPath(loaded, state.key, nextValue)
      await mutate({ kind: 'set', source: entry.scope, key: state.key, value: nextValue }, () => true, { removed: [entry.value || t('emptyPathEntryLabel')] })
    } catch (e) {
      if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) }
    }
  }
  const movePathEntry = async (entry: EnvPath, delta: -1 | 1) => {
    if (entry.scope === 'process') return
    const loaded = current.current
    if (!loaded) return
    const state = getScopePathState(loaded, entry.scope)
    const targetIdx = entry.index + delta
    if (entry.index < 0 || entry.index >= state.entries.length || targetIdx < 0 || targetIdx >= state.entries.length) return
    try {
      const nextEntries = [...state.entries]
      const moved = nextEntries[entry.index]!
      nextEntries[entry.index] = nextEntries[targetIdx]!
      nextEntries[targetIdx] = moved
      const nextValue = nextEntries.join(pathSeparator(loaded.platform))
      validateDarwinPath(loaded, state.key, nextValue)
      await mutate({ kind: 'set', source: entry.scope, key: state.key, value: nextValue })
    } catch (e) {
      if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) }
    }
  }
  const appendPathDirectory = async (scope: EnvScope) => {
    const loaded = current.current
    if (!loaded || active.current) return
    try {
      const picked = await pickDirectoryFn(t('dialogPickDirTitle'))
      if (!picked || !alive.current) return
      const state = getScopePathState(loaded, scope)
      const normPicked = normalizePathEntry(picked, loaded.platform)
      if (state.entries.some(item => normalizePathEntry(item, loaded.platform) === normPicked)) {
        throw new Error(t('errDirAlreadyInPath', { scope: sourceName(scope, loaded.platform) }))
      }
      const nextEntries = [...state.entries, picked]
      const nextValue = nextEntries.join(pathSeparator(loaded.platform))
      validateDarwinPath(loaded, state.key, nextValue)
      await mutate({ kind: 'set', source: scope, key: state.key, value: nextValue }, () => true, { added: [picked] })
    } catch (e) {
      if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) }
    }
  }
  const deduplicatePath = async (scope: EnvScope) => {
    const loaded = current.current
    if (!loaded) return
    try {
      const state = getScopePathState(loaded, scope)
      const { kept, removed } = deduplicatePathEntries(state.entries, loaded.platform)
      if (!removed.length) throw new Error(t('errNoDuplicatePaths'))
      const nextValue = kept.join(pathSeparator(loaded.platform))
      validateDarwinPath(loaded, state.key, nextValue)
      await mutate({ kind: 'set', source: scope, key: state.key, value: nextValue }, () => true, { removed })
    } catch (e) {
      if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) }
    }
  }
  const cleanAndDeduplicatePath = async (scope: EnvScope) => {
    const loaded = current.current
    if (!loaded) return
    try {
      const { key, value, removed } = buildCleanedAndDeduplicatedPath(loaded, scope)
      if (!removed.length) throw new Error(t('errNoCleanablePaths'))
      validateDarwinPath(loaded, key, value)
      await mutate({ kind: 'set', source: scope, key, value }, () => true, { removed })
    } catch (e) {
      if (alive.current) { setError(failure(e)); await showToast(Toast.Style.Failure, t('toastChangeUnconfirmed'), failure(e)) }
    }
  }
  const edit = (item?: EnvItem) => { const loaded = current.current; if (loaded && !active.current) push(<EnvVarForm item={item} snapshot={loaded} onSave={mutate} />) }
  const exportBackup = () => work(async () => {
    if (!current.current) throw new Error(t('errLoadEnvFirst'))
    await Clipboard.copy(exportEnvSnapshot(current.current))
    if (alive.current) await showToast(Toast.Style.Success, t('toastSnapshotCopiedTitle'), t('toastSnapshotCopiedMsg'))
  })
  const cancel = async () => { try { await cancelEnvironment() } catch (e) { if (alive.current) setError(t('cancelUnconfirmed', { error: failure(e) })) } }
  const q = query.trim().toLowerCase(), platform = snapshot?.platform || ''
  const invalid = (scope: EnvItem['scope']) => snapshot?.paths.filter(p => p.scope === scope && p.status === 'missing').length || 0
  const duplicateKeys = snapshot ? findDuplicatePathKeys(snapshot.paths, platform) : new Set<string>()
  const duplicateCount = (scope: EnvItem['scope']) => snapshot?.paths.filter(p => p.scope === scope && duplicateKeys.has(`${p.scope}:${p.index}`)).length || 0
  const isPath = (item: EnvItem) => isPathKey(item.key, platform)
  // “含失效目录的 PATH”只列可清理的持久配置；当前进程只读，不能清理
  const items = snapshot?.variables.filter(v => !isShellInternal(v) && (category === 'all' || category === v.scope || (category === 'invalid' && v.scope !== 'process' && isPath(v) && invalid(v.scope) > 0)) && `${v.key} ${v.value}`.toLowerCase().includes(q)) || []
  const paths = category === 'path' ? snapshot?.paths.filter(p => p.value.toLowerCase().includes(q)) || [] : []
  const pathGroups = category === 'path'
    ? SCOPE_ORDER.map(scope => {
        const list = paths.filter(p => p.scope === scope)
        const totalInScope = snapshot?.paths.filter(p => p.scope === scope).length || 0
        const missingInScope = invalid(scope)
        const dupInScope = duplicateCount(scope)
        const label = sourceName(scope, platform)
        const title = (missingInScope > 0 || dupInScope > 0)
          ? t('pathSectionIssueTitle', { scope: label, count: list.length, missing: missingInScope, dup: dupInScope })
          : t('pathSectionTitle', { scope: label, count: list.length })
        return { scope, title, items: list, totalInScope, missingInScope, dupInScope }
      }).filter(group => group.items.length > 0)
    : []
  const totalMissingEditable = invalid('user') + invalid('system')
  const totalDuplicateEditable = duplicateCount('user') + duplicateCount('system')
  const cleanTargetScope: EnvScope = (invalid('user') + duplicateCount('user')) > 0 ? 'user' : 'system'
  const backups = category === 'backups' ? snapshot?.backups.filter(b => `${b.createdAt} ${b.summary}`.toLowerCase().includes(q)) || [] : []
  const noBackups = category === 'backups' && Boolean(snapshot) && !snapshot?.backups.length
  const count = category === 'path' ? paths.length : category === 'backups' ? backups.length : items.length
  const rowId = (item: EnvItem) => `${item.scope}:${item.key}`
  const hidden = (item: EnvItem) => Boolean(item.value) && isSensitiveKey(item.key) && !revealed.includes(rowId(item))
  const toggleReveal = (item: EnvItem) => setRevealed(list => list.includes(rowId(item)) ? list.filter(id => id !== rowId(item)) : [...list, rowId(item)])
  const rowActions = (item: EnvItem) => <ActionPanel>
    {item.scope === 'process' ? <Action.CopyToClipboard title={t('actionCopyValue')} content={item.value} shortcut={{ modifiers: ['ctrl'], key: 'c' }} /> : category === 'invalid' ? <Action title={t('actionPreviewCleanPath')} onAction={() => runChange({ kind: 'clean', source: item.scope as EnvScope })} /> : <Action title={t('actionEditVar')} icon={Icon.Pencil} shortcut={{ modifiers: ['ctrl'], key: 'e' }} onAction={() => edit(item)} />}
    {/* macOS 的当前进程变量来自启动 ZTools 的环境，写进终端配置不会改变它，也容易把临时值固化下来：只提供复制 */}
    {item.scope !== 'process' ? <Action.CopyToClipboard title={t('actionCopyValue')} content={item.value} shortcut={{ modifiers: ['ctrl'], key: 'c' }} /> : platform !== 'darwin' && <Action title={t('actionPersistVar')} icon={Icon.Pencil} onAction={() => edit(item)} />}
    {item.scope !== 'process' && isPath(item) && <Action title={t('actionManagePathEntries')} icon={Icon.Folder} onAction={() => setCategory('path')} />}
    {item.scope !== 'process' && isPath(item) && <Action title={t('actionAddPathDir')} icon={Icon.Plus} onAction={() => void appendPathDirectory(item.scope as EnvScope)} />}
    {item.scope !== 'process' && isPath(item) && duplicateCount(item.scope) > 0 && <Action title={t('actionDeduplicatePath')} onAction={() => void deduplicatePath(item.scope as EnvScope)} />}
    {item.scope !== 'process' && <Action title={t('actionRemoveVar')} icon={Icon.Trash} style={Action.Style.Destructive} shortcut={{ modifiers: ['ctrl'], key: 'backspace' }} onAction={() => runChange({ kind: 'delete', source: item.scope as EnvScope, key: item.key })} />}
    {item.scope !== 'process' && category !== 'invalid' && isPath(item) && invalid(item.scope) > 0 && <Action title={t('actionPreviewCleanPath')} onAction={() => runChange({ kind: 'clean', source: item.scope as EnvScope })} />}
    {Boolean(item.value) && isSensitiveKey(item.key) && <Action title={hidden(item) ? t('actionShowValue') : t('actionHideValue')} onAction={() => toggleReveal(item)} />}
  </ActionPanel>
  const pathRowActions = (p: EnvPath, scopeTotal: number) => {
    const editable = p.scope !== 'process'
    const scopeMissing = invalid(p.scope)
    const scopeDup = duplicateCount(p.scope)
    const isIssue = p.status === 'missing' || duplicateKeys.has(`${p.scope}:${p.index}`)
    if (!editable) {
      return <ActionPanel>
        <Action.CopyToClipboard title={t('actionCopyDir')} content={p.value} />
        {p.value && p.status !== 'missing' && <Action.ShowInFinder title={t('actionShowDirInFinder')} path={p.value} />}
      </ActionPanel>
    }
    const scope = p.scope as EnvScope
    const removeAction = <Action key="remove" title={t('actionRemovePathEntry')} icon={Icon.Trash} style={Action.Style.Destructive} shortcut={{ modifiers: ['ctrl'], key: 'backspace' }} onAction={() => removePathEntry(p)} />
    const copyAction = <Action.CopyToClipboard key="copy" title={t('actionCopyDir')} content={p.value} shortcut={{ modifiers: ['ctrl'], key: 'c' }} />
    return <ActionPanel>
      {isIssue ? removeAction : copyAction}
      {isIssue ? copyAction : (p.value && p.status !== 'missing' ? <Action.ShowInFinder title={t('actionShowDirInFinder')} path={p.value} /> : removeAction)}
      {!isIssue && p.value && p.status !== 'missing' && removeAction}
      {isIssue && p.value && p.status !== 'missing' && <Action.ShowInFinder title={t('actionShowDirInFinder')} path={p.value} />}
      {p.index > 0 && <Action title={t('actionMovePathUp')} icon={Icon.ArrowUp} shortcut={{ modifiers: ['alt'], key: 'arrowUp' }} onAction={() => movePathEntry(p, -1)} />}
      {p.index < scopeTotal - 1 && <Action title={t('actionMovePathDown')} icon={Icon.ArrowDown} shortcut={{ modifiers: ['alt'], key: 'arrowDown' }} onAction={() => movePathEntry(p, 1)} />}
      <Action title={t('actionAddPathDir')} icon={Icon.Plus} onAction={() => appendPathDirectory(scope)} />
      {scopeDup > 0 && <Action title={t('actionDeduplicatePath')} onAction={() => deduplicatePath(scope)} />}
      {scopeMissing > 0 && <Action title={t('actionPreviewCleanPath')} onAction={() => runChange({ kind: 'clean', source: scope })} />}
      {(scopeMissing > 0 || scopeDup > 0) && <Action title={t('actionCleanAndDeduplicatePath')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => cleanAndDeduplicatePath(scope)} />}
    </ActionPanel>
  }
  const filterActions = busy
    ? [{ id: 'cancel', title: t('cancelBtn'), style: 'secondary' as const, onAction: cancel }]
    : category === 'path' && snapshot
      ? [
          { id: 'add-path-dir', label: t('actionAddPathDir'), title: t('actionAddPathDir'), icon: Icon.Plus, style: 'primary' as const, onAction: () => appendPathDirectory('user') },
          (totalMissingEditable > 0 || totalDuplicateEditable > 0)
            ? { id: 'clean-dedup-path', label: t('actionCleanAndDeduplicatePath'), title: t('actionCleanAndDeduplicatePath'), icon: Icon.Trash, style: 'secondary' as const, onAction: () => cleanAndDeduplicatePath(cleanTargetScope) }
            : { id: 'refresh', label: t('actionRefresh'), title: t('actionRefresh'), icon: Icon.ArrowClockwise, style: 'secondary' as const, onAction: refresh }
        ]
      : [
          ...(snapshot ? [{ id: category === 'backups' ? 'export' : 'new', label: category === 'backups' ? t('actionCopySnapshot') : t('actionNewVar'), title: category === 'backups' ? t('actionCopySnapshot') : t('actionNewVar'), icon: category === 'backups' ? Icon.CopyClipboard : Icon.Plus, style: 'primary' as const, onAction: category === 'backups' ? exportBackup : () => edit() }] : []),
          { id: 'refresh', label: t('actionRefresh'), title: t('actionRefresh'), icon: Icon.ArrowClockwise, style: 'secondary' as const, onAction: refresh }
        ]
  const summaryText = error || (
    busy
      ? t('summaryBusy')
      : snapshot
        ? category === 'path'
          ? t('pathSummaryReady', { count, missing: totalMissingEditable, dup: totalDuplicateEditable })
          : t('summaryReady', { count, hint: platform === 'darwin' ? t('summaryHintDarwin') : t('summaryHintWin') })
        : t('summaryNotLoaded')
  )
  return <List navigationTitle={t('navTitle')} isLoading={busy} isShowingDetail={false} searchText={query} onSearchTextChange={setQuery} searchBarPlaceholder={t('searchPlaceholder')}
    searchBarAccessory={<List.Dropdown value={category} onChange={setCategory} tooltip={t('dropdownTooltip')}>
      <List.Dropdown.Item value="all" title={t('filterAll')} /><List.Dropdown.Item value="user" title={platform === 'darwin' ? t('sourceDarwinShell') : t('sourceUser')} />
      {snapshot?.sources.some(s => s.id === 'system') && <List.Dropdown.Item value="system" title={t('sourceSystem')} />}
      <List.Dropdown.Item value="process" title={t('sourceProcessReadonly')} /><List.Dropdown.Item value="path" title={t('filterPathDetails')} />
      <List.Dropdown.Item value="invalid" title={t('filterInvalidPath')} /><List.Dropdown.Item value="backups" title={t('filterBackups')} />
    </List.Dropdown>}
    filterBar={{ summaryText, actions: filterActions }}>
    {!count && <List.Item id="empty" title={error ? t('emptyLoadIncomplete') : busy ? t('emptyLoading') : noBackups ? t('emptyNoBackups') : t('emptyNoMatch')} subtitle={error || (noBackups ? t('emptyNoBackupsSub') : platform === 'darwin' && (category === 'user' || category === 'invalid') ? t('emptyDarwinSub') : t('emptyDefaultSub'))} icon={error ? Icon.ExclamationMark : Icon.Info} />}
    {groupVariables(items, platform).map(group => <List.Section key={group.scope} title={group.title}>
      {group.items.map(item => <List.Item key={`${item.scope}:${item.key}`} id={`${item.scope}:${item.key}`} title={item.key} subtitle={hidden(item) ? maskedValue(item.value) : item.value || t('emptyValueLabel')} icon={Icon.Key}
        accessories={[
          ...(isPath(item) && invalid(item.scope) > 0 ? [{ text: t('invalidDirCountTag', { count: invalid(item.scope) }) }] : []),
          ...(isPath(item) && duplicateCount(item.scope) > 0 ? [{ text: t('duplicateDirCountTag', { count: duplicateCount(item.scope) }) }] : [])
        ]} actions={rowActions(item)} />)}
    </List.Section>)}
    {pathGroups.map(group => <List.Section key={`path-group:${group.scope}`} title={group.title}>
      {group.items.map(p => {
        const isDup = duplicateKeys.has(`${p.scope}:${p.index}`)
        const isMissing = p.status === 'missing'
        return <List.Item key={`${p.scope}:${p.index}`} id={`${p.scope}:path:${p.index}`} title={p.value || t('emptyPathEntryLabel')} subtitle={`${String(p.index + 1).padStart(2, '0')} · ${p.reason}`} icon={Icon.Folder}
          accessories={[
            ...(isMissing ? [{ tag: { value: t('tagMissingDir'), color: Color.Red } }] : []),
            ...(isDup ? [{ tag: t('tagDuplicateDir') }] : [])
          ]}
          actions={pathRowActions(p, group.totalInScope)} />
      })}
    </List.Section>)}
    {backups.map(b => <List.Item key={b.id} id={`backup:${b.id}`} title={b.summary} subtitle={`${b.createdAt} · ${sourceName(b.source, platform)}`} icon={Icon.Document}
      actions={<ActionPanel><Action title={t('actionPreviewRestore')} onAction={() => runChange({ kind: 'restore', source: b.source, backupId: b.id })} /><Action.CopyToClipboard title={t('actionCopyBackupId')} content={b.id} /></ActionPanel>} />)}
  </List>
}
export const commands = {
  'env-all': () => EnvManagerCommand(),
  'env-path-clean': () => EnvManagerCommand({ featureCode: 'env-path-clean' }),
  'env-backup': () => EnvManagerCommand({ featureCode: 'env-backup' })
}
export default EnvManagerCommand
