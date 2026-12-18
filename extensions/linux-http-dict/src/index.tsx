import React, {
  Action,
  ActionPanel,
  Color,
  Icon,
  List,
  LocalStorage,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useMemo,
  useState
} from '@ztools/declarative-ui'
import {
  portCheckCommands,
  searchCommonPorts,
  searchHttpStatus,
  searchLinuxCommands
} from './dict-service.js'
import { t } from './i18n.js'
import type { DictCategory, HttpStatusItem, LinuxCommandItem, PortItem } from './types'

export * from './types.js'
export * from './dict-service.js'

const FAVORITES_STORAGE_KEY = 'linux-http-dict.favorites.v1'

function parseFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() && !seen.has(item)) {
      seen.add(item)
      result.push(item)
    }
  }
  return result
}

export async function readFavorites(): Promise<string[]> {
  const raw = await LocalStorage.getItem<unknown>(FAVORITES_STORAGE_KEY)
  return parseFavorites(raw)
}

export async function toggleFavorite(favKey: string): Promise<{ favorites: string[]; added: boolean }> {
  let added = false
  let nextList: string[] = []
  await LocalStorage.updateItem(FAVORITES_STORAGE_KEY, (value) => {
    const current = parseFavorites(value)
    if (current.includes(favKey)) {
      added = false
      nextList = current.filter((item) => item !== favKey)
    } else {
      added = true
      nextList = [favKey, ...current]
    }
    return nextList
  })
  return { favorites: nextList, added }
}

export interface LinuxHttpDictCommandProps {
  featureCode?: string
  initialCategory?: DictCategory
  initialSearchText?: string
}

export function LinuxHttpDictCommand(props: LinuxHttpDictCommandProps = {}) {
  const defaultCategory: DictCategory =
    props.initialCategory ??
    (props.featureCode === 'http-status'
      ? 'http'
      : props.featureCode === 'port-dict'
        ? 'port'
        : 'linux')

  const locale = useLocale()
  const [category, setCategory] = useState<DictCategory>(defaultCategory)
  const [searchText, setSearchText] = useState<string>(props.initialSearchText ?? '')
  const [favorites, setFavorites] = useState<string[]>([])

  useEffect(() => {
    let alive = true
    void readFavorites()
      .then((list) => {
        if (alive) setFavorites(list)
      })
      .catch(() => {
        if (alive) setFavorites([])
      })
    return () => {
      alive = false
    }
  }, [])

  const favoriteSet = useMemo(() => new Set(favorites), [favorites])

  const handleToggleFavorite = async (favKey: string) => {
    try {
      const { favorites: next, added } = await toggleFavorite(favKey)
      setFavorites(next)
      await showToast({
        style: Toast.Style.Success,
        title: added ? t('toastFavorited') : t('toastUnfavorited')
      })
    } catch (err) {
      await showToast({
        style: Toast.Style.Failure,
        title: t('toastFavoriteFailed'),
        message: err instanceof Error ? err.message : String(err)
      })
    }
  }

  const filteredCommands = useMemo(() => searchLinuxCommands(searchText), [searchText, locale])
  const filteredHttpStatus = useMemo(() => searchHttpStatus(searchText), [searchText, locale])
  const filteredPorts = useMemo(() => searchCommonPorts(searchText), [searchText, locale])

  const hasQuery = searchText.trim().length > 0
  const showLinux =
    category === 'linux' ||
    (category === 'all' && filteredCommands.length > 0) ||
    (category !== 'favorites' && hasQuery && filteredCommands.length > 0)
  const showHttp =
    category === 'http' ||
    (category === 'all' && filteredHttpStatus.length > 0) ||
    (category !== 'favorites' && hasQuery && filteredHttpStatus.length > 0)
  const showPort =
    category === 'port' ||
    (category === 'all' && filteredPorts.length > 0) ||
    (category !== 'favorites' && hasQuery && filteredPorts.length > 0)

  const sectionOrder: Array<'linux' | 'http' | 'port'> =
    category === 'http'
      ? ['http', 'linux', 'port']
      : category === 'port'
        ? ['port', 'linux', 'http']
        : ['linux', 'http', 'port']

  const renderLinuxItem = (item: LinuxCommandItem) => {
    const favKey = `linux:${item.id}`
    const isFav = favoriteSet.has(favKey)
    return (
      <List.Item
        key={`linux-${item.id}`}
        id={item.id}
        icon={Icon.Terminal}
        title={item.name}
        subtitle={item.description}
        accessories={[{ tag: item.groupLabel }]}
        detail={
          <List.Item.Detail
            markdown={`${t('linuxExamplesHeader')}
${item.examples
  .map(
    (ex) => `##### ${ex.title}
\`\`\`bash
${ex.cmd}
\`\`\`
${ex.note ? `*${ex.note}*` : ''}`
  )
  .join('\n\n')}

${t('linuxParamsHeader')}
${item.params.map((p) => `| \`${p.flag}\` | ${p.desc} |`).join('\n')}
`}
            metadata={
              <List.Item.Detail.Metadata>
                <List.Item.Detail.Metadata.Label title={t('metaStarsTitle')} text={item.stars} />
                <List.Item.Detail.Metadata.Separator />
                <List.Item.Detail.Metadata.Label
                  title={t('metaPackageTitle')}
                  text={item.package || item.name}
                />
              </List.Item.Detail.Metadata>
            }
          />
        }
        actions={
          <ActionPanel>
            <Action.CopyToClipboard
              title={t('actionCopyPrimaryCmd')}
              content={item.examples[0]?.cmd || item.name}
            />
            {item.examples.slice(1).map((ex, idx) => (
              <Action.CopyToClipboard
                key={`${item.id}-ex-${idx + 2}`}
                title={t('actionCopyExampleN', { index: idx + 2, title: ex.title })}
                content={ex.cmd}
              />
            ))}
            <Action.CopyToClipboard
              title={t('actionCopyAllExamples')}
              content={item.examples.map((e) => `# ${e.title}\n${e.cmd}`).join('\n\n')}
              shortcut={{ modifiers: ['ctrl', 'shift'], key: 'c' }}
            />
            <Action
              title={isFav ? t('actionRemoveFavorite') : t('actionAddFavorite')}
              icon={isFav ? Icon.StarDisabled : Icon.Star}
              onAction={() => handleToggleFavorite(favKey)}
            />
          </ActionPanel>
        }
      />
    )
  }

  const renderHttpItem = (item: HttpStatusItem) => {
    const favKey = `http:${item.code}`
    const isFav = favoriteSet.has(favKey)
    return (
      <List.Item
        key={`http-${item.code}`}
        id={String(item.code)}
        icon={Icon.Globe}
        title={`${item.code} ${item.phrase}`}
        subtitle={item.meaning}
        accessories={[
          item.code >= 500
            ? { tag: { value: t('httpTag5xx'), color: Color.Red } }
            : item.code >= 400
              ? { tag: t('httpTag4xx') }
              : { tag: t('httpTagOther') }
        ]}
        detail={
          <List.Item.Detail
            markdown={`${t('httpCausesHeader')}
${item.causes.map((c) => `- ${c}`).join('\n')}

${t('httpStepsHeader')}
${item.troubleshooting.map((stepItem, i) => `${i + 1}. **${stepItem.step}**: ${stepItem.action}`).join('\n')}

${t('httpArchHeader')}
${item.architectureNotes}
`}
            metadata={
              <List.Item.Detail.Metadata>
                <List.Item.Detail.Metadata.Label title={t('metaRfcTitle')} text={item.rfc} />
                <List.Item.Detail.Metadata.Separator />
                <List.Item.Detail.Metadata.Label
                  title={t('metaRetryTitle')}
                  text={item.isRetryable ? t('retrySafeText') : t('retryUnsafeText')}
                />
              </List.Item.Detail.Metadata>
            }
          />
        }
        actions={
          <ActionPanel>
            <Action.CopyToClipboard
              title={t('actionCopyHttpSummary')}
              content={`HTTP ${item.code} ${item.phrase}: ${item.meaning}\n${item.troubleshooting.map((stepItem) => `- ${stepItem.step}: ${stepItem.action}`).join('\n')}`}
            />
            <Action.CopyToClipboard
              title={t('actionCopyHttpCode')}
              content={String(item.code)}
            />
            <Action
              title={isFav ? t('actionRemoveFavorite') : t('actionAddFavorite')}
              icon={isFav ? Icon.StarDisabled : Icon.Star}
              onAction={() => handleToggleFavorite(favKey)}
            />
          </ActionPanel>
        }
      />
    )
  }

  const renderPortItem = (item: PortItem) => {
    const favKey = `port:${item.port}`
    const isFav = favoriteSet.has(favKey)
    return (
      <List.Item
        key={`port-${item.port}`}
        id={String(item.port)}
        icon={Icon.Wifi}
        title={t('portTitlePrefix', { port: item.port, service: item.service })}
        subtitle={item.description}
        accessories={[{ tag: `${item.protocol} · ${item.category}` }]}
        detail={
          <List.Item.Detail
            markdown={`${t('portSecurityHeader')}
> ${item.securityNotice}

${t('portCheckHeader')}
Linux:
\`\`\`bash
${portCheckCommands(item).linux}
\`\`\`
macOS:
\`\`\`bash
${portCheckCommands(item).macos}
\`\`\`
Windows:
\`\`\`bat
${portCheckCommands(item).windows}
\`\`\`
`}
          />
        }
        actions={
          <ActionPanel>
            <Action.CopyToClipboard title={t('actionCopyPort')} content={String(item.port)} />
            <Action.CopyToClipboard
              title={t('actionCopyLinuxPort')}
              content={portCheckCommands(item).linux}
            />
            <Action.CopyToClipboard
              title={t('actionCopyMacPort')}
              content={portCheckCommands(item).macos}
            />
            <Action.CopyToClipboard
              title={t('actionCopyWinPort')}
              content={portCheckCommands(item).windows}
            />
            <Action
              title={isFav ? t('actionRemoveFavorite') : t('actionAddFavorite')}
              icon={isFav ? Icon.StarDisabled : Icon.Star}
              onAction={() => handleToggleFavorite(favKey)}
            />
          </ActionPanel>
        }
      />
    )
  }

  // 收集当前视图下需要置顶的收藏条目
  const favLinux =
    category === 'favorites' || showLinux
      ? filteredCommands.filter((item) => favoriteSet.has(`linux:${item.id}`))
      : []
  const favHttp =
    category === 'favorites' || showHttp
      ? filteredHttpStatus.filter((item) => favoriteSet.has(`http:${item.code}`))
      : []
  const favPort =
    category === 'favorites' || showPort
      ? filteredPorts.filter((item) => favoriteSet.has(`port:${item.port}`))
      : []
  const totalPinned = favLinux.length + favHttp.length + favPort.length

  const renderFavoritesSection = () =>
    totalPinned > 0 ? (
      <List.Section key="sec-favorites" title={t('secFavoritesTitle', { count: totalPinned })}>
        {favLinux.map(renderLinuxItem)}
        {favHttp.map(renderHttpItem)}
        {favPort.map(renderPortItem)}
      </List.Section>
    ) : null

  const nonFavCommands = filteredCommands.filter((item) => !favoriteSet.has(`linux:${item.id}`))
  const nonFavHttp = filteredHttpStatus.filter((item) => !favoriteSet.has(`http:${item.code}`))
  const nonFavPorts = filteredPorts.filter((item) => !favoriteSet.has(`port:${item.port}`))

  const visibleCount =
    category === 'favorites'
      ? totalPinned
      : totalPinned +
        (showLinux ? nonFavCommands.length : 0) +
        (showHttp ? nonFavHttp.length : 0) +
        (showPort ? nonFavPorts.length : 0)
  const hasVisibleResults = visibleCount > 0

  const renderLinuxSection = () =>
    showLinux && nonFavCommands.length > 0 ? (
      <List.Section key="sec-linux" title={t('secLinuxTitle', { count: nonFavCommands.length })}>
        {nonFavCommands.map(renderLinuxItem)}
      </List.Section>
    ) : null

  const renderHttpSection = () =>
    showHttp && nonFavHttp.length > 0 ? (
      <List.Section key="sec-http" title={t('secHttpTitle', { count: nonFavHttp.length })}>
        {nonFavHttp.map(renderHttpItem)}
      </List.Section>
    ) : null

  const renderPortSection = () =>
    showPort && nonFavPorts.length > 0 ? (
      <List.Section key="sec-port" title={t('secPortTitle', { count: nonFavPorts.length })}>
        {nonFavPorts.map(renderPortItem)}
      </List.Section>
    ) : null

  return (
    <List
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={
        category === 'all'
          ? t('searchAllPlaceholder')
          : category === 'favorites'
            ? t('searchFavoritesPlaceholder')
            : category === 'linux'
              ? t('searchLinuxPlaceholder')
              : category === 'http'
                ? t('searchHttpPlaceholder')
                : t('searchPortPlaceholder')
      }
      searchBarAccessory={
        <List.Dropdown
          value={category}
          onChange={(v) => {
            setCategory(v as DictCategory)
          }}
          tooltip={t('dropdownTooltip')}
        >
          <List.Dropdown.Item title={t('modeAllTitle')} value="all" icon={Icon.MagnifyingGlass} />
          <List.Dropdown.Item title={t('modeFavoritesTitle')} value="favorites" icon={Icon.Star} />
          <List.Dropdown.Item title={t('modeLinuxTitle')} value="linux" icon={Icon.Terminal} />
          <List.Dropdown.Item title={t('modeHttpTitle')} value="http" icon={Icon.Globe} />
          <List.Dropdown.Item title={t('modePortTitle')} value="port" icon={Icon.Wifi} />
        </List.Dropdown>
      }
      isShowingDetail={hasVisibleResults}
      actions={
        !hasVisibleResults && (hasQuery || category !== 'all') ? (
          <ActionPanel>
            {hasQuery && (
              <Action
                title={t('actionClearSearch')}
                icon={Icon.XMarkCircle}
                onAction={() => setSearchText('')}
              />
            )}
            {category !== 'all' && (
              <Action
                title={t('actionResetAllCategory')}
                icon={Icon.List}
                onAction={() => setCategory('all')}
              />
            )}
          </ActionPanel>
        ) : undefined
      }
    >
      {renderFavoritesSection()}
      {!hasVisibleResults &&
        (category === 'favorites' && !hasQuery ? (
          <List.EmptyView
            icon={Icon.Star}
            title={t('emptyFavoritesTitle')}
            description={t('emptyFavoritesSubtitle')}
          />
        ) : (
          <List.EmptyView
            icon={Icon.MagnifyingGlass}
            title={t('emptySearchTitle')}
            description={t('emptySearchSubtitle')}
          />
        ))}
      {category !== 'favorites' &&
        sectionOrder.map((sec) =>
          sec === 'linux' ? renderLinuxSection() : sec === 'http' ? renderHttpSection() : renderPortSection()
        )}
    </List>
  )
}

export default LinuxHttpDictCommand

export const commands = {
  'linux-commands': () => React.createElement(LinuxHttpDictCommand, { initialCategory: 'linux' }),
  'http-status': () => React.createElement(LinuxHttpDictCommand, { initialCategory: 'http' }),
  'port-dict': () => React.createElement(LinuxHttpDictCommand, { initialCategory: 'port' })
}
