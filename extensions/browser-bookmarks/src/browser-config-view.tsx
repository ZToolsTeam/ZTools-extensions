/**
 * 二级页面：配置显示浏览器（对齐热搜榜 PlatformConfigView 交互）
 *
 * 支持：
 * - 搜索过滤当前平台受支持的浏览器；
 * - 展示各浏览器已检测到的书签数量与「已启用 / 已隐藏」状态；
 * - Space / Enter 实时切换单浏览器显示状态并自动持久化；
 * - 顶部全局动作提供「全选全部」与「仅选已检测」；
 * - 至少保留 1 款启用浏览器防呆校验。
 */
import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  showToast,
  Toast,
  useState,
  useLocale
} from '@ztools/declarative-ui'
import { BROWSERS, type BrowserType } from './types.js'
import { type HostPlatform } from './bookmark-scanner.js'
import { getSupportedBrowsers } from './browser-settings.js'
import { t } from './i18n.js'

export interface BrowserConfigViewProps {
  readonly platform: HostPlatform
  readonly initialEnabled: readonly BrowserType[]
  readonly countByBrowser: Readonly<Partial<Record<BrowserType, number>>>
  readonly onUpdateEnabled: (next: readonly BrowserType[]) => Promise<void>
}

export function BrowserConfigView(props: BrowserConfigViewProps) {
  useLocale()
  const { platform, initialEnabled, countByBrowser, onUpdateEnabled } = props
  const supportedBrowsers = getSupportedBrowsers(platform)
  const detectedBrowsers = supportedBrowsers.filter(browser => (countByBrowser[browser] ?? 0) > 0)

  const [enabledList, setEnabledList] = useState<readonly BrowserType[]>(() => {
    const initialSet = new Set(initialEnabled)
    const filtered = supportedBrowsers.filter(browser => initialSet.has(browser))
    return filtered.length > 0 ? filtered : [...supportedBrowsers]
  })
  const [searchText, setSearchText] = useState<string>('')

  const enabledSet = new Set<BrowserType>(enabledList)
  const query = searchText.trim().toLowerCase()

  const applySelection = async (next: readonly BrowserType[], notifyPreset = false): Promise<void> => {
    const nextSet = new Set(next)
    const normalized = supportedBrowsers.filter(browser => nextSet.has(browser))
    if (normalized.length === 0) {
      await showToast(Toast.Style.Failure, t('toastKeepAtLeastOneTitle'), t('toastKeepAtLeastOneMsg'))
      return
    }
    setEnabledList(normalized)
    await onUpdateEnabled(normalized)
    if (notifyPreset) {
      await showToast(
        Toast.Style.Success,
        t('toastBrowsersUpdatedTitle'),
        t('toastBrowsersUpdatedMsg', { count: normalized.length, total: supportedBrowsers.length })
      )
    }
  }

  const toggleSingle = async (browser: BrowserType, targetChecked?: boolean): Promise<void> => {
    const currentlyEnabled = enabledSet.has(browser)
    const shouldEnable = targetChecked ?? !currentlyEnabled
    if (shouldEnable === currentlyEnabled) return
    if (!shouldEnable && enabledList.length <= 1) {
      await showToast(Toast.Style.Failure, t('toastKeepAtLeastOneTitle'), t('toastKeepAtLeastOneMsg'))
      return
    }
    const next = shouldEnable ? [...enabledList, browser] : enabledList.filter(id => id !== browser)
    await applySelection(next)
  }

  const selectDetectedOnly = async (): Promise<void> => {
    if (detectedBrowsers.length === 0) {
      await showToast(Toast.Style.Failure, t('configNoDetectedToast'))
      return
    }
    await applySelection(detectedBrowsers, true)
  }

  const matchedBrowsers = supportedBrowsers.filter(browser => {
    if (!query) return true
    const label = BROWSERS[browser].toLowerCase()
    return label.includes(query) || browser.toLowerCase().includes(query)
  })

  return (
    <List
      navigationTitle={t('configNavTitle')}
      isShowingDetail={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('configSearchPlaceholder')}
      filterBar={{
        summaryText: t('configSummary', { enabled: enabledList.length, total: supportedBrowsers.length }),
        actions: [
          {
            id: 'config-select-all',
            title: t('configSelectAllBtn'),
            icon: Icon.CheckCircle,
            disabled: enabledList.length === supportedBrowsers.length,
            onAction: () => {
              void applySelection(supportedBrowsers, true)
            }
          },
          {
            id: 'config-select-detected',
            title: t('configSelectDetectedBtn'),
            icon: Icon.Filter,
            disabled: detectedBrowsers.length === 0,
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
            onAction={() => applySelection(supportedBrowsers, true)}
          />
          <Action
            title={t('configActionSelectDetected')}
            icon={Icon.Filter}
            onAction={selectDetectedOnly}
          />
        </ActionPanel>
      }
    >
      {matchedBrowsers.length > 0 ? (
        matchedBrowsers.map(browser => {
          const isEnabled = enabledSet.has(browser)
          const count = countByBrowser[browser] ?? 0
          const countText = count > 0 ? t('configDetectedCount', { count }) : t('configNotDetected')
          return (
            <List.Item
              key={`cfg-${browser}`}
              id={`cfg-${browser}`}
              title={BROWSERS[browser]}
              subtitle={countText}
              icon={isEnabled ? Icon.CheckCircle : Icon.Circle}
              checkable
              checked={isEnabled}
              onCheckChange={checked => {
                void toggleSingle(browser, checked)
              }}
              accessories={[{ tag: isEnabled ? t('configTagEnabled') : t('configTagHidden') }]}
              actions={
                <ActionPanel>
                  <Action
                    title={isEnabled ? t('configActionDisable') : t('configActionEnable')}
                    icon={isEnabled ? Icon.EyeSlash : Icon.Eye}
                    onAction={() => toggleSingle(browser)}
                  />
                  <Action
                    title={t('configActionSelectDetected')}
                    icon={Icon.Filter}
                    onAction={selectDetectedOnly}
                  />
                  <Action
                    title={t('configActionSelectAll')}
                    icon={Icon.CheckCircle}
                    onAction={() => applySelection(supportedBrowsers, true)}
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
