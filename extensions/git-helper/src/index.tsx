import React, {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Form,
  Icon,
  List,
  Toast,
  showToast,
  useLocale,
  useMemo,
  useNavigation,
  useState
} from '@ztools/declarative-ui'
import {
  GITIGNORE_STACK_TEMPLATES,
  SCOPE_PATTERN,
  buildConventionalCommit,
  buildEmergencyGuide,
  detectDefaultShellSyntax,
  generateGitignoreContent,
  getCommitTypes,
  getGitignoreStackTemplates,
  getShellDisplayName,
  parseCommitInput,
  searchGitEmergencies
} from './git-helper-service.js'
import { writeGitignoreToProjectDir } from './host.js'
import { t } from './i18n.js'
import type {
  CommitTypeItem,
  GitEmergencyItem,
  GitHelperMode,
  GitignoreStackTemplate,
  ShellSyntax
} from './types.js'

export * from './types.js'
export * from './git-helper-service.js'
export * from './host.js'

export interface GitHelperCommandProps {
  featureCode?: string
  initialMode?: GitHelperMode
  initialSearchText?: string
  initialSelectedStacks?: string[]
  initialShellSyntax?: ShellSyntax
}

export interface CommitBuilderFormProps {
  initialType?: string
  initialScope?: string
  initialSubject?: string
  initialBreaking?: boolean
  initialShellSyntax?: ShellSyntax
  onShellSyntaxChange?: (syntax: ShellSyntax) => void
}

const isMacPlatform = (): boolean => {
  const nav = (globalThis as { navigator?: { platform?: string; userAgent?: string } }).navigator
  return /Mac/i.test(nav?.platform || nav?.userAgent || '')
}

/** .gitignore 默认勾选：只勾当前系统的隐藏文件模板，加上常用 IDE 配置目录 */
export const defaultGitignoreStacks = (): string[] => [isMacPlatform() ? 'macOS' : 'Windows', 'IDEs']

/** 把模板 ID（如 ReactVue）换成界面上显示的名称 */
const stackDisplayName = (id: string): string =>
  getGitignoreStackTemplates().find((tpl) => tpl.id === id)?.name ??
  GITIGNORE_STACK_TEMPLATES.find((tpl) => tpl.id === id)?.name ??
  id

const codeFenceLang = (shellSyntax: ShellSyntax): string =>
  shellSyntax === 'powershell' ? 'powershell' : 'bash'

/**
 * 规范提交生成器表单（支持类型 / 作用域 / 中英文摘要 / 详细正文 / 关联 Issue / 破坏性变更 / 终端语法）
 */
export function CommitBuilderForm(props: CommitBuilderFormProps = {}) {
  const locale = useLocale()
  const commitTypes = useMemo(() => getCommitTypes(), [locale])

  const [type, setType] = useState<string>(props.initialType || 'feat')
  const [scope, setScope] = useState<string>(props.initialScope || '')
  const [subject, setSubject] = useState<string>(props.initialSubject || '')
  const [body, setBody] = useState<string>('')
  const [footer, setFooter] = useState<string>('')
  const [breaking, setBreaking] = useState<boolean>(Boolean(props.initialBreaking))
  const [breakingDescription, setBreakingDescription] = useState<string>('')
  const [shellSyntax, setShellSyntax] = useState<ShellSyntax>(
    props.initialShellSyntax ?? detectDefaultShellSyntax()
  )
  const [submittedOnce, setSubmittedOnce] = useState<boolean>(false)

  const built = useMemo(
    () =>
      buildConventionalCommit({
        type,
        scope,
        subject,
        body,
        footer,
        breaking,
        breakingDescription,
        shellSyntax
      }),
    [type, scope, subject, body, footer, breaking, breakingDescription, shellSyntax, locale]
  )

  const scopeError = useMemo(() => {
    const clean = scope.trim()
    if (!clean) return undefined
    return SCOPE_PATTERN.test(clean) ? undefined : t('commitErrScopeInvalid')
  }, [scope, locale])

  const subjectError = useMemo(() => {
    if (!submittedOnce && !subject.trim()) return undefined
    if (built.isValid || scopeError) return undefined
    return built.validationHint
  }, [submittedOnce, subject, built, scopeError])

  const previewMarkdown = useMemo(() => {
    const fence = codeFenceLang(shellSyntax)
    const cmdText = built.isValid
      ? built.gitCommand
      : `# ${built.validationHint ?? t('commitInputHintDefault')}`
    return `${t('commitPreviewHeader', { shell: getShellDisplayName(shellSyntax) })}
\`\`\`${fence}
${cmdText}
\`\`\`

${t('commitMessageHeader')}
\`\`\`text
${built.message}
\`\`\``
  }, [built, shellSyntax, locale])

  const copyResult = async (target: 'command' | 'message') => {
    setSubmittedOnce(true)
    const text = target === 'command' ? built.gitCommand : built.message
    if (!built.isValid || !text) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('commitFormInvalidToast'),
        message: built.validationHint
      })
      return
    }
    await Clipboard.copy(text)
    await showToast({
      style: Toast.Style.Success,
      title:
        target === 'command' ? t('commitFormCopiedCommandToast') : t('commitFormCopiedMessageToast'),
      message: built.header
    })
  }

  const handleReset = () => {
    setType('feat')
    setScope('')
    setSubject('')
    setBody('')
    setFooter('')
    setBreaking(false)
    setBreakingDescription('')
    setSubmittedOnce(false)
  }

  return (
    <Form
      navigationTitle={t('commitFormNavTitle')}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={t('commitFormCopyCommand')}
            icon={Icon.Clipboard}
            onSubmit={() => copyResult('command')}
          />
          <Action
            title={t('commitFormCopyMessage')}
            icon={Icon.Text}
            shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }}
            onAction={() => copyResult('message')}
          />
          <Action
            title={t('commitFormReset')}
            icon={Icon.ArrowClockwise}
            shortcut={{ modifiers: ['ctrl'], key: 'r' }}
            onAction={handleReset}
          />
        </ActionPanel>
      }
    >
      <Form.Dropdown id="type" title={t('commitFormTypeLabel')} value={type} onChange={setType}>
        {commitTypes.map((ct) => (
          <Form.Dropdown.Item
            key={ct.type}
            value={ct.type}
            title={`${ct.type} — ${ct.chineseMeaning}`}
          />
        ))}
      </Form.Dropdown>

      <Form.TextField
        id="scope"
        title={t('commitFormScopeLabel')}
        placeholder={t('commitFormScopePlaceholder')}
        value={scope}
        onChange={setScope}
        error={scopeError}
      />

      <Form.TextField
        id="subject"
        title={t('commitFormSubjectLabel')}
        placeholder={t('commitFormSubjectPlaceholder')}
        value={subject}
        onChange={setSubject}
        error={subjectError}
        autoFocus={true}
      />

      <Form.TextArea
        id="body"
        title={t('commitFormBodyLabel')}
        placeholder={t('commitFormBodyPlaceholder')}
        value={body}
        onChange={setBody}
      />

      <Form.TextField
        id="footer"
        title={t('commitFormFooterLabel')}
        placeholder={t('commitFormFooterPlaceholder')}
        value={footer}
        onChange={setFooter}
      />

      <Form.Checkbox
        id="breaking"
        title={t('commitFormBreakingLabel')}
        label={t('commitFormBreakingCheckbox')}
        value={breaking}
        onChange={setBreaking}
      />

      {breaking && (
        <Form.TextField
          id="breakingDescription"
          title={t('commitFormBreakingDescLabel')}
          placeholder={t('commitFormBreakingDescPlaceholder')}
          value={breakingDescription}
          onChange={setBreakingDescription}
        />
      )}

      <Form.Dropdown
        id="shellSyntax"
        title={t('commitFormShellLabel')}
        value={shellSyntax}
        onChange={(v) => {
          const next = v === 'powershell' ? 'powershell' : 'posix'
          setShellSyntax(next)
          props.onShellSyntaxChange?.(next)
        }}
      >
        <Form.Dropdown.Item value="powershell" title={t('shellNamePowerShell')} />
        <Form.Dropdown.Item value="posix" title={t('shellNamePosix')} />
      </Form.Dropdown>

      <Form.Separator />

      <Form.Description title={t('commitFormPreviewTitle')} markdown={previewMarkdown} />
    </Form>
  )
}

function renderEmergencySection(options: {
  items: GitEmergencyItem[]
  shellSyntax: ShellSyntax
  shellDisplay: string
  fence: string
  onToggleShell: () => void
}) {
  const { items, shellSyntax, shellDisplay, fence, onToggleShell } = options
  if (items.length === 0) {
    return (
      <List.EmptyView
        icon={Icon.MagnifyingGlass}
        title={t('emptyEmergencyTitle')}
        description={t('emptyEmergencyDesc')}
      />
    )
  }

  return (
    <List.Section title={t('emergencySectionTitle', { count: items.length })}>
      {items.map((item) => {
        const primaryStep = item.steps.findIndex((s) => s.cmd === item.primaryCommand)
        const primarySection =
          primaryStep >= 0
            ? ''
            : `${t('primaryCommandHeader')}
\`\`\`${fence}
${item.primaryCommand}
\`\`\`

`
        const warningSection = item.dangerWarning
          ? `${t('dangerWarningHeader')}
> **${item.dangerWarning}**

`
          : ''

        return (
          <List.Item
            key={item.id}
            id={item.id}
            icon={Icon.Shield}
            title={item.title}
            subtitle={item.primaryCommand}
            accessories={[
              item.safetyKind === 'danger'
                ? { tag: { value: item.safetyLevel, color: Color.Red } }
                : { tag: item.safetyLevel }
            ]}
            detail={
              <List.Item.Detail
                markdown={`${t('incidentPrefix', { title: item.title })}

${primarySection}${t('stepsHeader', { shell: shellDisplay })}
${item.steps
  .map(
    (s, i) => `${i + 1}. **${t('stepLabel', { index: i + 1 })} · ${s.title}**${i === primaryStep ? t('enterToCopySuffix') : ''}
\`\`\`${fence}
${s.cmd}
\`\`\`
*${s.explain}*`
  )
  .join('\n\n')}

${warningSection}${t('principleHeader')}
> ${item.principle}
`}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label
                      title={t('metaCategoryTitle')}
                      text={item.categoryLabel}
                    />
                    <List.Item.Detail.Metadata.TagList title={t('metaSafetyTitle')}>
                      <List.Item.Detail.Metadata.TagList.Item
                        text={item.safetyLevel}
                        color={item.safetyKind === 'danger' ? Color.Red : undefined}
                      />
                    </List.Item.Detail.Metadata.TagList>
                    <List.Item.Detail.Metadata.Label
                      title={t('metaShellTitle')}
                      text={shellDisplay}
                    />
                    <List.Item.Detail.Metadata.Separator />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaDifficultyTitle')}
                      text={item.difficulty}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title={t('copyPrimaryCommand')}
                  content={item.primaryCommand}
                />
                <Action.CopyToClipboard
                  title={t('copyGuideWithNotes')}
                  content={buildEmergencyGuide(item, shellSyntax)}
                  shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                />
                <ActionPanel.Section title={t('stepsHeader', { shell: shellDisplay })}>
                  {item.steps.map((step, index) => (
                    <Action.CopyToClipboard
                      key={`${item.id}-step-${index + 1}`}
                      title={t('copyStepCommand', { index: index + 1 })}
                      content={step.cmd}
                      shortcut={
                        index < 9 ? { modifiers: ['ctrl'], key: String(index + 1) } : undefined
                      }
                    />
                  ))}
                </ActionPanel.Section>
                <Action
                  title={t('actionToggleShell')}
                  icon={Icon.Terminal}
                  shortcut={{ modifiers: ['ctrl'], key: 't' }}
                  onAction={onToggleShell}
                />
              </ActionPanel>
            }
          />
        )
      })}
    </List.Section>
  )
}

function renderCommitSection(options: {
  commitTypes: CommitTypeItem[]
  parsedInput: { scope: string; subject: string }
  isBreaking: boolean
  shellSyntax: ShellSyntax
  shellDisplay: string
  fence: string
  onToggleBreaking: () => void
  onToggleShell: () => void
  onOpenCommitForm: (type: string) => void
}) {
  const {
    commitTypes,
    parsedInput,
    isBreaking,
    shellSyntax,
    shellDisplay,
    fence,
    onToggleBreaking,
    onToggleShell,
    onOpenCommitForm
  } = options

  return (
    <List.Section title={isBreaking ? t('commitSectionTitleBreaking') : t('commitSectionTitle')}>
      {commitTypes.map((ct) => {
        const built = buildConventionalCommit({
          type: ct.type,
          scope: parsedInput.scope,
          subject: parsedInput.subject,
          breaking: isBreaking,
          shellSyntax
        })
        const prefixType = isBreaking ? `${ct.type}!` : ct.type

        return (
          <List.Item
            key={ct.type}
            id={ct.type}
            icon={Icon.Pencil}
            title={`${ct.type}: ${ct.chineseMeaning}`}
            subtitle={ct.description}
            accessories={
              isBreaking
                ? [{ tag: { value: t('commitBreakingBadge'), color: Color.Red } }]
                : undefined
            }
            detail={
              <List.Item.Detail
                markdown={`${t('commitPreviewHeader', { shell: shellDisplay })}
\`\`\`${fence}
${built.gitCommand || `# ${built.validationHint ?? t('commitInputHintDefault')}`}
\`\`\`

${t('commitMessageHeader')}
> **${built.message}**

${t('commitTypeInfoHeader', { type: ct.type })}
${t('commitMeaningLabel', { meaning: ct.chineseMeaning })}
${t('commitScopeLabel', { description: ct.description })}

${t('commitExamplesHeader')}
${ct.examples.map((ex) => `- \`${ex}\``).join('\n')}
`}
              />
            }
            actions={
              <ActionPanel>
                {built.isValid ? (
                  <Action.CopyToClipboard
                    title={t('copyFullGitCommit')}
                    content={built.gitCommand}
                  />
                ) : (
                  <Action.CopyToClipboard
                    title={t('copyTypePrefix', { type: prefixType })}
                    content={`${prefixType}: `}
                  />
                )}
                {built.isValid && (
                  <Action.CopyToClipboard
                    title={t('copyCommitMessageOnly')}
                    content={built.message}
                  />
                )}
                <Action
                  title={t('actionOpenCommitForm')}
                  icon={Icon.Pencil}
                  shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                  onAction={() => onOpenCommitForm(ct.type)}
                />
                <Action
                  title={isBreaking ? t('toggleBreakingOff') : t('toggleBreakingOn')}
                  icon={isBreaking ? Icon.CheckCircle : Icon.ExclamationMark}
                  shortcut={{ modifiers: ['ctrl'], key: 'b' }}
                  onAction={onToggleBreaking}
                />
                <Action
                  title={t('actionToggleShell')}
                  icon={Icon.Terminal}
                  shortcut={{ modifiers: ['ctrl'], key: 't' }}
                  onAction={onToggleShell}
                />
              </ActionPanel>
            }
          />
        )
      })}
    </List.Section>
  )
}

function renderGitignoreSection(options: {
  templates: GitignoreStackTemplate[]
  selectedStacks: string[]
  gitignoreOutput: { content: string; totalUniqueRules: number; selectedStacks: string[] }
  onToggleStack: (id: string) => void
  onWriteGitignore: () => Promise<void>
}) {
  const { templates, selectedStacks, gitignoreOutput, onToggleStack, onWriteGitignore } = options
  if (templates.length === 0) {
    return (
      <List.EmptyView
        icon={Icon.MagnifyingGlass}
        title={t('emptyGitignoreTitle')}
        description={t('emptyGitignoreDesc')}
      />
    )
  }

  return (
    <List.Section
      title={t('gitignoreSectionTitle', {
        stacks: selectedStacks.length,
        rules: gitignoreOutput.totalUniqueRules
      })}
    >
      {templates.map((tpl) => {
        const checked = selectedStacks.includes(tpl.id)
        return (
          <List.Item
            key={tpl.id}
            id={tpl.id}
            icon={checked ? Icon.CheckCircle : Icon.Circle}
            title={tpl.name}
            subtitle={t('gitignoreItemSubtitle', {
              category: tpl.category,
              count: tpl.rules.length
            })}
            accessories={[
              { tag: checked ? t('gitignoreTagChecked') : t('gitignoreTagUnchecked') }
            ]}
            detail={
              <List.Item.Detail
                markdown={`${t('gitignorePreviewHeader')}
\`\`\`gitignore
${gitignoreOutput.content}
\`\`\`
`}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label
                      title={t('metaSelectedStacksTitle')}
                      text={
                        gitignoreOutput.selectedStacks.map(stackDisplayName).join(', ') ||
                        t('metaNoneSelected')
                      }
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaTotalRulesTitle')}
                      text={t('metaTotalRulesText', { count: gitignoreOutput.totalUniqueRules })}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action
                  title={checked ? t('actionUncheck') : t('actionCheck')}
                  icon={checked ? Icon.XMarkCircle : Icon.CheckCircle}
                  onAction={() => onToggleStack(tpl.id)}
                />
                <Action.CopyToClipboard
                  title={t('copyMergedGitignore')}
                  content={gitignoreOutput.content}
                  shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
                />
                <Action
                  title={t('writeMergedGitignore')}
                  icon={Icon.Folder}
                  shortcut={{ modifiers: ['ctrl'], key: 'w' }}
                  onAction={onWriteGitignore}
                />
              </ActionPanel>
            }
          />
        )
      })}
    </List.Section>
  )
}

export function GitHelperCommand(props: GitHelperCommandProps = {}) {
  const locale = useLocale()
  const navigation = useNavigation()
  const defaultMode: GitHelperMode =
    props.initialMode ??
    (props.featureCode === 'git-commit-builder'
      ? 'commit'
      : props.featureCode === 'gitignore-generator'
        ? 'gitignore'
        : 'emergency')

  const [mode, setMode] = useState<GitHelperMode>(defaultMode)
  const [searchText, setSearchText] = useState<string>(props.initialSearchText ?? '')
  const [isBreaking, setIsBreaking] = useState<boolean>(false)
  const [selectedStacks, setSelectedStacks] = useState<string[]>(
    props.initialSelectedStacks ?? defaultGitignoreStacks
  )
  const [shellSyntax, setShellSyntax] = useState<ShellSyntax>(
    props.initialShellSyntax ?? detectDefaultShellSyntax
  )
  const [shellManuallyOverridden, setShellManuallyOverridden] = useState<boolean>(false)
  const [isWritingGitignore, setIsWritingGitignore] = useState<boolean>(false)

  const filteredEmergencies = useMemo(
    () => searchGitEmergencies(searchText, shellSyntax),
    [searchText, shellSyntax, locale]
  )
  const commitTypes = useMemo(() => getCommitTypes(), [locale])
  const stackTemplates = useMemo(() => getGitignoreStackTemplates(), [locale])
  const parsedCommitInput = useMemo(() => parseCommitInput(searchText), [searchText])

  const filteredStackTemplates = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    if (!q) return stackTemplates
    return stackTemplates.filter((tpl) => {
      const haystack = `${tpl.id} ${tpl.name} ${tpl.category} ${(tpl.keywords ?? []).join(' ')}`.toLowerCase()
      return haystack.includes(q)
    })
  }, [stackTemplates, searchText])

  const gitignoreOutput = useMemo(
    () => generateGitignoreContent(selectedStacks),
    [selectedStacks, locale]
  )

  const toggleStack = (stackId: string) => {
    setSelectedStacks((prev) =>
      prev.includes(stackId) ? prev.filter((id) => id !== stackId) : [...prev, stackId]
    )
  }

  const toggleShellSyntax = () => {
    setShellSyntax((prev) => (prev === 'powershell' ? 'posix' : 'powershell'))
    setShellManuallyOverridden(true)
  }

  const openCommitForm = (initialType?: string) => {
    navigation.push(
      <CommitBuilderForm
        initialType={initialType || 'feat'}
        initialScope={parsedCommitInput.scope}
        initialSubject={parsedCommitInput.subject}
        initialBreaking={isBreaking}
        initialShellSyntax={shellSyntax}
        onShellSyntaxChange={(next) => {
          setShellSyntax(next)
          setShellManuallyOverridden(true)
        }}
      />
    )
  }

  const handleWriteGitignore = async () => {
    if (isWritingGitignore) return
    if (selectedStacks.length === 0 || gitignoreOutput.totalUniqueRules === 0) {
      await showToast({ style: Toast.Style.Failure, title: t('gitignoreEmptyWriteWarn') })
      return
    }

    setIsWritingGitignore(true)
    try {
      const result = await writeGitignoreToProjectDir(gitignoreOutput.content)
      if (result.status === 'canceled') return
      if (result.status === 'created') {
        await showToast({
          style: Toast.Style.Success,
          title: t('gitignoreWriteCreatedTitle'),
          message: t('gitignoreWriteCreatedMsg', {
            added: result.addedRulesCount,
            path: result.filePath
          })
        })
      } else if (result.status === 'unchanged') {
        await showToast({
          style: Toast.Style.Success,
          title: t('gitignoreWriteUnchangedTitle'),
          message: t('gitignoreWriteUnchangedMsg', { skipped: result.skippedDuplicatesCount })
        })
      } else {
        await showToast({
          style: Toast.Style.Success,
          title: t('gitignoreWriteMergedTitle'),
          message: t('gitignoreWriteMergedMsg', {
            added: result.addedRulesCount,
            skipped: result.skippedDuplicatesCount,
            path: result.filePath
          })
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      await showToast({
        style: Toast.Style.Failure,
        title: t('gitignoreWriteFailedTitle'),
        message
      })
    } finally {
      setIsWritingGitignore(false)
    }
  }

  const shellDisplay = getShellDisplayName(shellSyntax)
  const fence = codeFenceLang(shellSyntax)

  const filterBar = useMemo(() => {
    if (mode === 'gitignore') {
      return {
        summaryText: t('filterGitignoreSummary', {
          stacks: selectedStacks.length,
          rules: gitignoreOutput.totalUniqueRules
        }),
        actions: [
          {
            id: 'write-gitignore-dir',
            title: t('actionWriteGitignoreToDir'),
            icon: Icon.Folder,
            disabled: selectedStacks.length === 0 || isWritingGitignore,
            onAction: () => {
              void handleWriteGitignore()
            }
          },
          selectedStacks.length > 0
            ? {
                id: 'clear-gitignore-stacks',
                title: t('actionClearStacks'),
                icon: Icon.XMarkCircle,
                onAction: () => setSelectedStacks([])
              }
            : {
                id: 'reset-gitignore-stacks',
                title: t('actionResetDefaultStacks'),
                icon: Icon.ArrowClockwise,
                onAction: () => setSelectedStacks(defaultGitignoreStacks())
              }
        ]
      }
    }
    return {
      summaryText:
        mode === 'emergency'
          ? t('filterEmergencySummary', {
              shell: shellDisplay,
              source: shellManuallyOverridden ? t('shellSourceManual') : t('shellSourceAuto')
            })
          : t('filterCommitSummary', { shell: shellDisplay }),
      actions: [
        {
          id: 'toggle-shell-syntax',
          title: t('actionToggleShell'),
          icon: Icon.Terminal,
          onAction: toggleShellSyntax
        },
        {
          id: 'open-commit-form',
          title: t('actionOpenCommitForm'),
          icon: Icon.Pencil,
          onAction: () => openCommitForm('feat')
        }
      ]
    }
  }, [
    mode,
    shellDisplay,
    shellManuallyOverridden,
    selectedStacks.length,
    gitignoreOutput.totalUniqueRules,
    isWritingGitignore,
    locale
  ])

  const listLevelActions = useMemo(() => {
    if (mode === 'gitignore') {
      return (
        <ActionPanel>
          <Action.CopyToClipboard
            title={t('copyMergedGitignore')}
            content={gitignoreOutput.content}
            shortcut={{ modifiers: ['ctrl'], key: 'enter' }}
          />
          <Action
            title={t('writeMergedGitignore')}
            icon={Icon.Folder}
            shortcut={{ modifiers: ['ctrl'], key: 'w' }}
            onAction={handleWriteGitignore}
          />
          {searchText.trim().length > 0 && (
            <Action
              title={t('actionClearSearch')}
              icon={Icon.XMarkCircle}
              onAction={() => setSearchText('')}
            />
          )}
        </ActionPanel>
      )
    }
    if (mode === 'emergency' && searchText.trim().length > 0) {
      return (
        <ActionPanel>
          <Action
            title={t('actionClearSearch')}
            icon={Icon.XMarkCircle}
            onAction={() => setSearchText('')}
          />
          <Action
            title={t('actionToggleShell')}
            icon={Icon.Terminal}
            shortcut={{ modifiers: ['ctrl'], key: 't' }}
            onAction={toggleShellSyntax}
          />
        </ActionPanel>
      )
    }
    return undefined
  }, [mode, gitignoreOutput.content, searchText, locale, shellSyntax])

  return (
    <List
      searchText={searchText}
      onSearchTextChange={setSearchText}
      isLoading={isWritingGitignore}
      searchBarPlaceholder={
        mode === 'emergency'
          ? t('searchEmergencyPlaceholder')
          : mode === 'commit'
            ? t('searchCommitPlaceholder')
            : t('searchGitignorePlaceholder')
      }
      searchBarAccessory={
        <List.Dropdown
          value={mode}
          onChange={(v) => setMode(v as GitHelperMode)}
          tooltip={t('dropdownTooltip')}
        >
          <List.Dropdown.Item title={t('modeEmergency')} value="emergency" icon={Icon.Shield} />
          <List.Dropdown.Item title={t('modeCommit')} value="commit" icon={Icon.Pencil} />
          <List.Dropdown.Item title={t('modeGitignore')} value="gitignore" icon={Icon.Document} />
        </List.Dropdown>
      }
      filterBar={filterBar}
      actions={listLevelActions}
      isShowingDetail={true}
    >
      {mode === 'emergency' &&
        renderEmergencySection({
          items: filteredEmergencies,
          shellSyntax,
          shellDisplay,
          fence,
          onToggleShell: toggleShellSyntax
        })}

      {mode === 'commit' &&
        renderCommitSection({
          commitTypes,
          parsedInput: parsedCommitInput,
          isBreaking,
          shellSyntax,
          shellDisplay,
          fence,
          onToggleBreaking: () => setIsBreaking((prev) => !prev),
          onToggleShell: toggleShellSyntax,
          onOpenCommitForm: openCommitForm
        })}

      {mode === 'gitignore' &&
        renderGitignoreSection({
          templates: filteredStackTemplates,
          selectedStacks,
          gitignoreOutput,
          onToggleStack: toggleStack,
          onWriteGitignore: handleWriteGitignore
        })}
    </List>
  )
}

export const commands = {
  'git-emergency': () => <GitHelperCommand initialMode="emergency" />,
  'git-commit-builder': () => <GitHelperCommand initialMode="commit" />,
  'gitignore-generator': () => <GitHelperCommand initialMode="gitignore" />
}

export default GitHelperCommand
