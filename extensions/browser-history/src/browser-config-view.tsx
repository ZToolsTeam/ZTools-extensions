/**
 * 二级页面：配置显示浏览器（基于可勾选单栏列表）
 *
 * 支持：
 * - 展示当前平台全部受支持浏览器及检测状态（已检测 · N 条 / 已检测 / 未检测到）；
 * - 实时勾选/取消并持久化至 LocalStorage，回调主界面刷新；
 * - 顶部快捷动作：全选全部、仅选已检测；
 * - 防呆保护：至少保留 1 个启用浏览器。
 */
import React, {
  Action,
  ActionPanel,
  Icon,
  List,
  Toast,
  showToast,
  useLocale,
  useState
} from '@ztools/declarative-ui'
import { normalizeEnabledBrowsers, supportedBrowsersForPlatform } from './browser-settings.js'
import { browserFilterOptions } from './history-client.js'
import { t } from './i18n.js'
import type { HistoryBrowser, HostPlatform } from './types.js'

export interface BrowserConfigViewProps {
  readonly platform: HostPlatform
  readonly initialEnabled: readonly HistoryBrowser[]
  readonly browsersDetected: readonly HistoryBrowser[]
  readonly itemCounts: Readonly<Partial<Record<HistoryBrowser, number>>>
  readonly onUpdateEnabled: (next: readonly HistoryBrowser[]) => Promise<void>
}

export function BrowserConfigView(props: BrowserConfigViewProps) {
  useLocale()
  const { platform, initialEnabled, browsersDetected, itemCounts, onUpdateEnabled } = props
  const supportedOptions = browserFilterOptions(platform)
  const supportedIds = supportedBrowsersForPlatform(platform)
  const detectedSet = new Set<HistoryBrowser>(browsersDetected.filter((b) => supportedIds.includes(b)))
  const detectedSupported = supportedIds.filter((b) => detectedSet.has(b))

  const [enabledList, setEnabledList] = useState<readonly HistoryBrowser[]>(() =>
    normalizeEnabledBrowsers(initialEnabled, platform)
  )
  const [searchText, setSearchText] = useState<string>('')

  const enabledSet = new Set<HistoryBrowser>(enabledList)
  const query = searchText.trim().toLowerCase()

  const applySelection = async (next: readonly HistoryBrowser[], notifyPreset = false): Promise<void> => {
    const filtered = supportedIds.filter((id) => next.includes(id))
    if (filtered.length === 0) {
      await showToast(Toast.Style.Failure, t('toastKeepAtLeastOneTitle'), t('toastKeepAtLeastOneMsg'))
      return
    }
    setEnabledList(filtered)
    await onUpdateEnabled(filtered)
    if (notifyPreset) {
      await showToast(
        Toast.Style.Success,
        t('toastBrowsersUpdatedTitle'),
        t('toastBrowsersUpdatedMsg', { count: filtered.length, total: supportedIds.length })
      )
    }
  }

  const toggleSingle = async (browserId: HistoryBrowser, targetChecked?: boolean): Promise<void> => {
    const currentlyEnabled = enabledSet.has(browserId)
    const shouldEnable = targetChecked ?? !currentlyEnabled
    if (shouldEnable === currentlyEnabled) return
    if (!shouldEnable && enabledList.length <= 1) {
      await showToast(Toast.Style.Failure, t('toastKeepAtLeastOneTitle'), t('toastKeepAtLeastOneMsg'))
      return
    }
    const next = shouldEnable
      ? [...enabledList, browserId]
      : enabledList.filter((id) => id !== browserId)
    await applySelection(next)
  }

  const selectDetectedOnly = async (): Promise<void> => {
    if (detectedSupported.length === 0) {
      await showToast(Toast.Style.Failure, t('toastNoDetectedBrowsersTitle'), t('toastNoDetectedBrowsersMsg'))
      return
    }
    await applySelection(detectedSupported, true)
  }

  const matchedOptions = supportedOptions.filter(([id, label]) => {
    if (!query) return true
    return id.includes(query) || label.toLowerCase().includes(query)
  })

  return (
    <List
      navigationTitle={t('configNavTitle')}
      isShowingDetail={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('configSearchPlaceholder')}
      filterBar={{
        summaryText: t('configSummary', { enabled: enabledList.length, total: supportedIds.length }),
        actions: [
          {
            id: 'config-select-all',
            title: t('configSelectAllBtn'),
            icon: Icon.CheckCircle,
            disabled: enabledList.length === supportedIds.length,
            onAction: () => {
              void applySelection(supportedIds, true)
            }
          },
          {
            id: 'config-select-detected',
            title: t('configSelectDetectedBtn'),
            icon: Icon.Filter,
            disabled: detectedSupported.length === 0,
            onAction: () => {
              void selectDetectedOnly()
            }
          }
        ]
      }}
      actions={
        <ActionPanel>
          <Action
            title={t('configActionSelectAll')}
            icon={Icon.CheckCircle}
            onAction={() => applySelection(supportedIds, true)}
          />
          <Action
            title={t('configActionSelectDetected')}
            icon={Icon.Filter}
            onAction={selectDetectedOnly}
          />
        </ActionPanel>
      }
    >
      {matchedOptions.length > 0 ? (
        matchedOptions.map(([id, label]) => {
          const isEnabled = enabledSet.has(id)
          const isDetected = detectedSet.has(id)
          const count = itemCounts[id] ?? 0
          const statusSubtitle = isDetected
            ? count > 0
              ? t('configStatusDetectedCount', { count })
              : t('configStatusDetected')
            : t('configStatusNotDetected')

          return (
            <List.Item
              key={`cfg-${id}`}
              id={`cfg-${id}`}
              title={label}
              subtitle={statusSubtitle}
              icon={isEnabled ? Icon.CheckCircle : Icon.Circle}
              checkable
              checked={isEnabled}
              onCheckChange={(checked) => {
                void toggleSingle(id, checked)
              }}
              accessories={[{ tag: isEnabled ? t('configTagEnabled') : t('configTagHidden') }]}
              actions={
                <ActionPanel>
                  <Action
                    title={isEnabled ? t('configActionDisable') : t('configActionEnable')}
                    icon={isEnabled ? Icon.EyeSlash : Icon.Eye}
                    onAction={() => toggleSingle(id)}
                  />
                  <Action
                    title={t('configActionSelectDetected')}
                    icon={Icon.Filter}
                    onAction={selectDetectedOnly}
                  />
                  <Action
                    title={t('configActionSelectAll')}
                    icon={Icon.CheckCircle}
                    onAction={() => applySelection(supportedIds, true)}
                  />
                </ActionPanel>
              }
            />
          )
        })
      ) : (
        <List.EmptyView
          title={t('configEmptyTitle')}
          description={t('configEmptyDesc')}
          icon={Icon.MagnifyingGlass}
        />
      )}
    </List>
  )
}
