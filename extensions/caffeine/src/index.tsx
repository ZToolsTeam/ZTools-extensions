import React, {
  Action, ActionPanel, Icon, List, Toast, showHUD, showToast, useEffect, useLocale, useMemo, useRef, useState
} from '@ztools/declarative-ui'
import {
  formatClockTime, formatMinutesHuman, formatRemainingDuration, getCaffeinePresets, getCaffeineStatus,
  getDefaultInactiveStatus, loadSavedCaffeineMode, parseCaffeineInput, saveCaffeineMode,
  startCaffeineSession, stopCaffeineSession, toggleCaffeineSession
} from './caffeine-service.js'
import type { CaffeineActionResult, CaffeineMode, CaffeinePreset } from './types.js'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './types.js'
export * from './caffeine-service.js'

export function CaffeineCommand(props: { featureCode?: string; hostOverride?: unknown } = {}) {
  const locale = useLocale()
  const [mode, setMode] = useState<CaffeineMode>('display')
  const modeRef = useRef<CaffeineMode>('display')
  const [status, setStatus] = useState(() => getDefaultInactiveStatus())
  const [statusError, setStatusError] = useState('')
  const [searchText, setSearchText] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const mounted = useRef(false)
  const operationRunning = useRef(false)
  const queryRunning = useRef(false)
  const revision = useRef(0)

  const updateMode = (next: CaffeineMode, persist = false) => {
    modeRef.current = next
    setMode(next)
    if (persist) void saveCaffeineMode(next)
  }

  const applyResult = (result: CaffeineActionResult, syncMode = false) => {
    if (!result.ok || !result.status) {
      setStatusError(resolveErrorMessage(result, t('statusUnavailable')))
      return false
    }
    setStatusError('')
    setStatus(result.status)
    // 仅在活动态或显式操作结果时同步模式，避免空闲初始查询把用户记忆的 system 模式覆盖成默认 display
    if (syncMode && result.status.active) {
      updateMode(result.status.mode, true)
    }
    return true
  }

  const refresh = async (initial = false) => {
    if (operationRunning.current || queryRunning.current) return
    queryRunning.current = true
    const token = revision.current
    try {
      const result = await getCaffeineStatus(props.hostOverride)
      if (mounted.current && token === revision.current) applyResult(result, initial)
    } catch (error) {
      if (mounted.current && token === revision.current) setStatusError(error instanceof Error ? error.message : String(error))
    } finally {
      queryRunning.current = false
      if (mounted.current && token === revision.current) setIsLoading(false)
    }
  }

  const perform = async (request: () => Promise<CaffeineActionResult>) => {
    if (operationRunning.current) return
    operationRunning.current = true
    const token = ++revision.current
    setIsLoading(true)
    try {
      const result = await request()
      if (!mounted.current || token !== revision.current) return
      const success = applyResult(result, true)
      await showToast({
        style: success ? Toast.Style.Success : Toast.Style.Failure,
        title: success ? (result.status!.active ? t('toastStarted') : t('toastStopped')) : t('toastFailed'),
        message: success ? (result.status!.active ? result.status!.remainingText : t('toastReleased')) : result.error
      })
    } catch (error) {
      if (mounted.current && token === revision.current) {
        const message = error instanceof Error ? error.message : String(error)
        setStatusError(message)
        await showToast({ style: Toast.Style.Failure, title: t('toastFailed'), message })
      }
    } finally {
      operationRunning.current = false
      if (mounted.current && token === revision.current) setIsLoading(false)
    }
  }

  useEffect(() => {
    mounted.current = true
    void (async () => {
      const savedMode = await loadSavedCaffeineMode()
      if (!mounted.current) return
      modeRef.current = savedMode
      setMode(savedMode)
      if (props.featureCode === 'caffeine-toggle') {
        await perform(() => toggleCaffeineSession(savedMode, props.hostOverride))
      } else {
        await refresh(true)
      }
    })()
    return () => { mounted.current = false; revision.current += 1 }
  }, [props.featureCode, props.hostOverride])

  // 仅轮询状态；到期释放由主进程负责，离开页面和隐藏窗口不影响倒计时。
  useEffect(() => {
    if (!status.active) return
    const timer = setInterval(() => { void refresh() }, 1000)
    return () => clearInterval(timer)
  }, [status.active, props.hostOverride])

  const filteredPresets = useMemo<CaffeinePreset[]>(() => {
    const q = searchText.trim().toLowerCase()
    const presets = getCaffeinePresets()
    const parsed = parseCaffeineInput(searchText)
    const matched: CaffeinePreset[] = presets.filter((p) => {
      if (!q) return true
      const aliases = p.minutes > 0 ? `${p.minutes}m ${p.minutes / 60}h` : ''
      if (`${p.title} ${p.subtitle} ${p.minutes} ${aliases}`.toLowerCase().includes(q)) {
        return true
      }
      return parsed !== null && p.minutes === parsed.minutes
    })
    const modeLabel = mode === 'system' ? t('summaryModeSystem') : t('summaryModeDisplay')

    const customItems: CaffeinePreset[] = []

    if (parsed !== null) {
      const existsInPresets = presets.some(p => p.minutes === parsed.minutes)
      if (parsed.kind === 'until') {
        const duration = formatMinutesHuman(parsed.minutes)
        customItems.push({
          id: `caffeine-custom-${parsed.minutes}`,
          minutes: parsed.minutes,
          title: parsed.isNextDay
            ? t('customUntilNextDayTitle', { mode: modeLabel, time: parsed.targetTimeText ?? '' })
            : t('customUntilTitle', { mode: modeLabel, time: parsed.targetTimeText ?? '' }),
          subtitle: t('customUntilSubtitle', { duration, minutes: parsed.minutes }),
          isCustom: true
        })
      } else if (!existsInPresets) {
        if (parsed.kind === 'minutes') {
          customItems.push({
            id: `caffeine-custom-${parsed.minutes}`,
            minutes: parsed.minutes,
            title: mode === 'system'
              ? t('customSystemTitle', { minutes: parsed.minutes })
              : t('customPresetTitle', { minutes: parsed.minutes }),
            subtitle: t('customPresetSubtitle', { minutes: parsed.minutes }),
            isCustom: true
          })
        } else {
          const duration = formatMinutesHuman(parsed.minutes)
          const until = formatClockTime(Date.now() + parsed.minutes * 60_000)
          customItems.push({
            id: `caffeine-custom-${parsed.minutes}`,
            minutes: parsed.minutes,
            title: t('customDurationTitle', { mode: modeLabel, duration }),
            subtitle: t('customDurationSubtitle', { minutes: parsed.minutes, until }),
            isCustom: true
          })
        }
      }
    }

    // 开启自定义时长（不在预设档位中）后清空搜索框时，保留当前生效自定义会话置顶，方便直接回车停止或续时
    const activeIsCustom =
      status.active &&
      status.durationMinutes > 0 &&
      !presets.some(p => p.minutes === status.durationMinutes) &&
      !customItems.some(p => p.minutes === status.durationMinutes)
    if (activeIsCustom && !q) {
      const activeModeLabel = status.mode === 'system' ? t('summaryModeSystem') : t('summaryModeDisplay')
      const duration = formatMinutesHuman(status.durationMinutes)
      const until = status.expiresAtMs !== null ? formatClockTime(status.expiresAtMs) : ''
      customItems.unshift({
        id: `caffeine-custom-${status.durationMinutes}`,
        minutes: status.durationMinutes,
        title: t('activeCustomTitle', { mode: activeModeLabel, duration }),
        subtitle: until ? t('activeCustomSubtitle', { until }) : t('activeCustomSubtitleNoUntil'),
        isCustom: true
      })
    }

    return [...customItems, ...matched]
  }, [searchText, locale, mode, status.active, status.durationMinutes, status.mode, status.expiresAtMs])

  const remainingText = formatRemainingDuration(status.active, status.durationMinutes, status.remainingMs)

  // 生效中的那一档在列表里可见时，它的主动作就是“停止防休眠”，顶部不再重复；被搜索过滤掉时才在顶部提供
  const activePresetVisible = status.active && filteredPresets.some(p => p.minutes === status.durationMinutes)

  const handleExtend15 = () => {
    const baseMinutes = status.remainingMs !== null
      ? Math.max(1, Math.ceil(status.remainingMs / 60_000))
      : status.durationMinutes
    const nextMinutes = Math.min(10080, baseMinutes + 15)
    void perform(() => startCaffeineSession(nextMinutes, status.mode, props.hostOverride))
  }

  return (
    <List isLoading={isLoading} searchText={searchText} onSearchTextChange={setSearchText}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchBarAccessory={
        <List.Dropdown tooltip={t('modeTooltip')} value={mode} onChange={value => updateMode(value as CaffeineMode, true)}>
          <List.Dropdown.Item title={t('modeDisplay')} value="display" />
          <List.Dropdown.Item title={t('modeSystem')} value="system" />
        </List.Dropdown>
      }
      filterBar={{
        summaryText: statusError ? t('summaryError', { error: statusError }) : isLoading ? t('summaryLoading') : status.active
          ? t('summaryActive', {
              mode: status.mode === 'display' ? t('summaryModeDisplay') : t('summaryModeSystem'),
              remaining: status.durationMinutes === 0 || status.remainingMs === null ? remainingText : t('summaryRemaining', { text: remainingText })
            })
          : t('summaryInactive'),
        actions: [
          ...(status.active && !activePresetVisible ? [{ id: 'stop', title: t('stopAction'), onAction: () => perform(() => stopCaffeineSession(props.hostOverride)) }] : []),
          ...(statusError ? [{ id: 'retry', title: t('retryAction'), onAction: () => refresh() }] : [])
        ]
      }}
      actions={
        filteredPresets.length === 0 && searchText.trim().length > 0 ? (
          <ActionPanel>
            <Action
              title={t('clearSearchAction')}
              icon={Icon.XMarkCircle}
              onAction={() => setSearchText('')}
            />
          </ActionPanel>
        ) : undefined
      }>
      {filteredPresets.length === 0 ? (
        <List.EmptyView
          icon={Icon.Clock}
          title={t('emptySearchTitle')}
          description={t('emptySearchSubtitle')}
        />
      ) : (
      <List.Section title={t('sectionTitle')} subtitle={t('sectionSubtitle')}>
        {filteredPresets.map(preset => {
          const isCurrentActive = status.active && status.durationMinutes === preset.minutes
          return (
            <List.Item key={preset.id} id={preset.id} title={preset.title} subtitle={preset.subtitle}
              icon={isCurrentActive ? Icon.CheckCircle : Icon.Clock}
              // 剩余时间只在顶部状态栏显示一次；未生效的时长项不加重复的说明标签
              accessories={isCurrentActive ? [{ tag: t('activeTag') }] : []}
              actions={isCurrentActive
                // 正在生效的这一项：回车停止，定时会话额外提供 +15 分钟续时
                ? <ActionPanel>
                    <Action title={t('stopAction')} icon={Icon.Stop}
                      onAction={() => perform(() => stopCaffeineSession(props.hostOverride))} />
                    {status.durationMinutes > 0 ? (
                      <Action title={t('extend15Action')} icon={Icon.Plus}
                        shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                        onAction={handleExtend15} />
                    ) : null}
                  </ActionPanel>
                // 各档时长由条目标题区分，动作名保持简短，避免在底部操作栏被截断
                : <ActionPanel><Action title={status.active ? t('switchDurationAction') : t('startAction')} icon={Icon.Bolt}
                    onAction={() => perform(() => startCaffeineSession(preset.minutes, mode, props.hostOverride))} /></ActionPanel>}
            />
          )
        })}
      </List.Section>
      )}
    </List>
  )
}

let toggleCommandPending = false

export async function CaffeineToggleCommand(props?: { mode?: CaffeineMode; hostOverride?: unknown }): Promise<string> {
  if (toggleCommandPending) throw new Error(t('toggleBusyError'))
  toggleCommandPending = true
  try {
    const resolvedMode = props?.mode ?? (await loadSavedCaffeineMode())
    const result = await toggleCaffeineSession(resolvedMode, props?.hostOverride)
    if (!result.ok || !result.status) {
      const message = resolveErrorMessage(result, t('toastFailed'))
      await showToast({ style: Toast.Style.Failure, title: t('toastFailed'), message })
      throw new Error(message)
    }
    if (result.status.active) {
      await saveCaffeineMode(result.status.mode)
    }
    const feedback = result.status.active
      ? t('hudStarted', { remaining: result.status.remainingText })
      : t('hudStopped')
    await showHUD(feedback)
    return feedback
  } finally {
    toggleCommandPending = false
  }
}

export const commands = {
  'caffeine-panel': () => <CaffeineCommand />,
  'caffeine-toggle': CaffeineToggleCommand
}
export default CaffeineCommand
