import { LocalStorage } from '@ztools/declarative-ui'
import type { FocusState } from './focus-host.js'

export const DAILY_STATS_STORAGE_KEY = 'ztools:pomodoro-daily-stats-v1'

export interface DailyFocusStats {
  date: string
  completedSessions: number
  totalFocusMinutes: number
  recordedSessionIds: string[]
  sessionCycles: Record<string, number>
}

export function createEmptyDailyStats(date: string): DailyFocusStats {
  return {
    date,
    completedSessions: 0,
    totalFocusMinutes: 0,
    recordedSessionIds: [],
    sessionCycles: {}
  }
}

export function normalizeDailyStats(raw: unknown, today: string): DailyFocusStats {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyDailyStats(today)
  }
  const obj = raw as Record<string, unknown>
  if (obj.date !== today) {
    return createEmptyDailyStats(today)
  }
  const completedSessions =
    typeof obj.completedSessions === 'number' && Number.isSafeInteger(obj.completedSessions) && obj.completedSessions >= 0
      ? obj.completedSessions
      : 0
  const totalFocusMinutes =
    typeof obj.totalFocusMinutes === 'number' && Number.isSafeInteger(obj.totalFocusMinutes) && obj.totalFocusMinutes >= 0
      ? obj.totalFocusMinutes
      : 0
  const recordedSessionIds = Array.isArray(obj.recordedSessionIds)
    ? obj.recordedSessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-200)
    : []
  const sessionCycles: Record<string, number> = {}
  if (obj.sessionCycles && typeof obj.sessionCycles === 'object' && !Array.isArray(obj.sessionCycles)) {
    for (const [key, val] of Object.entries(obj.sessionCycles as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isSafeInteger(val) && val >= 0) {
        sessionCycles[key] = val
      }
    }
  }
  return {
    date: today,
    completedSessions,
    totalFocusMinutes,
    recordedSessionIds,
    sessionCycles
  }
}

/**
 * 基于宿主真实回执计算今日专注统计增量（严格去重，跨天自动归零，绝不造假）
 */
export function applyFocusStateToDailyStats(
  current: DailyFocusStats,
  state: FocusState | null,
  today: string
): { stats: DailyFocusStats; changed: boolean } {
  const base = current.date === today ? current : createEmptyDailyStats(today)
  if (!state || !state.id) {
    return { stats: base, changed: current.date !== today }
  }

  let completedSessions = base.completedSessions
  let totalFocusMinutes = base.totalFocusMinutes
  let recordedSessionIds = base.recordedSessionIds
  let sessionCycles = base.sessionCycles
  let changed = current.date !== today

  // 1. 番茄钟模式：宿主每完成一轮专注，completedCycles 会递增
  if (state.mode === 'pomodoro' && state.completedCycles > 0) {
    const prevCycles = sessionCycles[state.id] ?? 0
    if (state.completedCycles > prevCycles) {
      const delta = state.completedCycles - prevCycles
      const cycleMinutes =
        state.phase === 'focus' && state.totalDurationMs >= 60_000
          ? Math.max(1, Math.round(state.totalDurationMs / 60_000))
          : 25
      completedSessions += delta
      totalFocusMinutes += delta * cycleMinutes
      sessionCycles = { ...sessionCycles, [state.id]: state.completedCycles }
      changed = true
    }
  }

  // 2. 单次专注模式（如 45 分钟深度专注 / 自定义分钟）：status === 'completed' 且 phase === 'focus'
  if (
    state.mode === 'single' &&
    state.status === 'completed' &&
    state.phase === 'focus' &&
    !recordedSessionIds.includes(state.id)
  ) {
    const mins = Math.max(1, Math.round(state.totalDurationMs / 60_000))
    completedSessions += 1
    totalFocusMinutes += mins
    recordedSessionIds = [...recordedSessionIds, state.id].slice(-200)
    changed = true
  }

  if (!changed) {
    return { stats: base, changed: false }
  }

  return {
    stats: {
      date: today,
      completedSessions,
      totalFocusMinutes,
      recordedSessionIds,
      sessionCycles
    },
    changed: true
  }
}

export async function loadDailyFocusStats(today: string): Promise<DailyFocusStats> {
  try {
    const raw = await LocalStorage.getItem<unknown>(DAILY_STATS_STORAGE_KEY)
    return normalizeDailyStats(raw, today)
  } catch {
    return createEmptyDailyStats(today)
  }
}

export async function syncDailyFocusStats(state: FocusState | null, today: string): Promise<DailyFocusStats> {
  const existing = await loadDailyFocusStats(today)
  const preview = applyFocusStateToDailyStats(existing, state, today)
  if (!preview.changed || preview.stats.completedSessions === 0) {
    return preview.stats
  }
  try {
    return await LocalStorage.updateItem<DailyFocusStats>(DAILY_STATS_STORAGE_KEY, (raw) => {
      const current = normalizeDailyStats(raw, today)
      const { stats } = applyFocusStateToDailyStats(current, state, today)
      return stats
    })
  } catch {
    return preview.stats
  }
}
