import { LocalStorage } from '@ztools/declarative-ui'
import { callHostTransport } from './native-ipc.js'
import { t } from './i18n.js'
import type {
  CaffeineActionResult,
  CaffeineMode,
  CaffeinePreset,
  CaffeineStatus,
  ParsedCaffeineInput
} from './types.js'
import { resolveErrorMessage } from './error-i18n.js'

export const CAFFEINE_MODE_STORAGE_KEY = 'caffeine.lastMode'

const CAFFEINE_PRESET_DEFS = [
  { id: 'caffeine-0', minutes: 0, titleKey: 'preset0Title', subtitleKey: 'preset0Subtitle' },
  { id: 'caffeine-15', minutes: 15, titleKey: 'preset15Title', subtitleKey: 'preset15Subtitle' },
  { id: 'caffeine-30', minutes: 30, titleKey: 'preset30Title', subtitleKey: 'preset30Subtitle' },
  { id: 'caffeine-60', minutes: 60, titleKey: 'preset60Title', subtitleKey: 'preset60Subtitle' },
  { id: 'caffeine-120', minutes: 120, titleKey: 'preset120Title', subtitleKey: 'preset120Subtitle' },
  { id: 'caffeine-240', minutes: 240, titleKey: 'preset240Title', subtitleKey: 'preset240Subtitle' }
] as const

export const CUSTOM_CAFFEINE_MIN_MINUTES = 5
export const CUSTOM_CAFFEINE_MAX_MINUTES = 720
export const MAX_UNTIL_MINUTES = 1440

export function parseCustomCaffeineMinutes(query: string): number | null {
  const trimmed = (query || '').trim()
  if (!/^\d+$/.test(trimmed)) return null
  const minutes = Number(trimmed)
  if (!Number.isSafeInteger(minutes) || minutes < CUSTOM_CAFFEINE_MIN_MINUTES || minutes > CUSTOM_CAFFEINE_MAX_MINUTES) {
    return null
  }
  return minutes
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatClockTime(ms: number): string {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatMinutesHuman(minutes: number): string {
  if (minutes < 60) return t('durationMin', { min: minutes })
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return mins > 0 ? t('durationHourMin', { hours, mins }) : t('durationHour', { hours })
}

/**
 * 解析搜索框自然时长或截止时刻：
 * - 纯整数分钟（5~720）：如 `45`
 * - 带单位分钟（1~720）：如 `45m`、`90min`、`90分钟`
 * - 小时/小数小时（1~720 分钟）：如 `1.5h`、`2hr`、`1.5小时`
 * - 复合时分（1~720 分钟）：如 `2h30m`、`1h 15m`、`1小时30分`
 * - 截止时刻（1~1440 分钟，已过今日时刻自动顺延至明日）：如 `18:30`、`9:00`、`至 18:30`、`until 18:30`
 */
export function parseCaffeineInput(query: string, now = Date.now()): ParsedCaffeineInput | null {
  const trimmed = (query || '').trim()
  if (!trimmed) return null

  // 1. 纯整数分钟（保持 5~720 边界）
  const bareMinutes = parseCustomCaffeineMinutes(trimmed)
  if (bareMinutes !== null) {
    return { minutes: bareMinutes, kind: 'minutes' }
  }

  // 2. 截止时刻：18:30 / 18：30 / 至 18:30 / 到 18:30 / until 18:30
  const untilMatch = trimmed.match(/^(?:(?:至|到|直到|until|to)\s*)?(\d{1,2})[:：](\d{2})$/i)
  if (untilMatch) {
    const hour = Number(untilMatch[1])
    const minute = Number(untilMatch[2])
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
    const target = new Date(now)
    target.setHours(hour, minute, 0, 0)
    let isNextDay = false
    if (target.getTime() <= now) {
      target.setDate(target.getDate() + 1)
      isNextDay = true
    }
    const diffMinutes = Math.ceil((target.getTime() - now) / 60_000)
    if (diffMinutes < 1 || diffMinutes > MAX_UNTIL_MINUTES) return null
    return {
      minutes: diffMinutes,
      kind: 'until',
      targetTimeText: `${pad2(hour)}:${pad2(minute)}`,
      isNextDay
    }
  }

  // 3. 复合时分：2h30m / 1h 15m / 1小时30分 / 2小时15分钟
  const compoundMatch = trimmed.match(/^(\d+)\s*(?:h|hr|hrs|hour|hours|小时|时)\s*(\d+)\s*(?:m|min|mins|minute|minutes|分钟|分)?$/i)
  if (compoundMatch) {
    const hours = Number(compoundMatch[1])
    const mins = Number(compoundMatch[2])
    const total = hours * 60 + mins
    if (!Number.isSafeInteger(total) || total < 1 || total > CUSTOM_CAFFEINE_MAX_MINUTES) return null
    return { minutes: total, kind: 'duration' }
  }

  // 4. 小时（支持小数）：1.5h / 2h / 0.5小时
  const hoursMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours|小时|时)$/i)
  if (hoursMatch) {
    const hours = Number(hoursMatch[1])
    if (!Number.isFinite(hours) || hours <= 0) return null
    const total = Math.round(hours * 60)
    if (!Number.isSafeInteger(total) || total < 1 || total > CUSTOM_CAFFEINE_MAX_MINUTES) return null
    return { minutes: total, kind: 'duration' }
  }

  // 5. 带单位分钟：45m / 90min / 90分钟 / 3m
  const minsMatch = trimmed.match(/^(\d+)\s*(?:m|min|mins|minute|minutes|分钟|分)$/i)
  if (minsMatch) {
    const total = Number(minsMatch[1])
    if (!Number.isSafeInteger(total) || total < 1 || total > CUSTOM_CAFFEINE_MAX_MINUTES) return null
    return { minutes: total, kind: 'duration' }
  }

  return null
}

export async function loadSavedCaffeineMode(): Promise<CaffeineMode> {
  try {
    const saved = await LocalStorage.getItem<string>(CAFFEINE_MODE_STORAGE_KEY)
    return saved === 'system' ? 'system' : 'display'
  } catch {
    return 'display'
  }
}

export async function saveCaffeineMode(mode: CaffeineMode): Promise<void> {
  if (mode !== 'display' && mode !== 'system') return
  try {
    await LocalStorage.setItem(CAFFEINE_MODE_STORAGE_KEY, mode)
  } catch {
    // 持久化失败不影响主流程
  }
}

export function getCaffeinePresets(): ReadonlyArray<CaffeinePreset> {
  return CAFFEINE_PRESET_DEFS.map(def => ({
    id: def.id,
    minutes: def.minutes,
    title: t(def.titleKey),
    subtitle: t(def.subtitleKey)
  }))
}

export function formatRemainingDuration(
  active: boolean,
  durationMinutes: number,
  remainingMs: number | null
): string {
  if (!active) return t('inactiveText')
  if (durationMinutes === 0 || remainingMs === null) {
    return t('untilManualStop')
  }
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000))
  if (totalSec < 60) {
    return t('durationSec', { sec: totalSec })
  }
  const totalMin = Math.floor(totalSec / 60)
  const remSec = totalSec % 60
  if (totalMin < 60) {
    return remSec > 0 ? t('durationMinSec', { min: totalMin, sec: remSec }) : t('durationMin', { min: totalMin })
  }
  const hours = Math.floor(totalMin / 60)
  const mins = totalMin % 60
  return mins > 0 ? t('durationHourMin', { hours, mins }) : t('durationHour', { hours })
}

export function normalizeCaffeineStatus(raw: Record<string, unknown>): CaffeineStatus {
  const active = Boolean(raw.active)
  const rawMode = String(raw.mode ?? 'display').trim().toLowerCase()
  const mode: CaffeineMode = rawMode === 'system' ? 'system' : 'display'
  const durationMinutes = Number.isFinite(Number(raw.durationMinutes))
    ? Math.max(0, Number(raw.durationMinutes))
    : 0
  const startedAtMs =
    typeof raw.startedAtMs === 'number' && Number.isFinite(raw.startedAtMs)
      ? raw.startedAtMs
      : null
  const expiresAtMs =
    typeof raw.expiresAtMs === 'number' && Number.isFinite(raw.expiresAtMs)
      ? raw.expiresAtMs
      : null
  const remainingMs =
    active && expiresAtMs !== null
      ? Math.max(0, typeof raw.remainingMs === 'number' ? raw.remainingMs : expiresAtMs - Date.now())
      : null

  return {
    active,
    mode,
    durationMinutes,
    startedAtMs,
    expiresAtMs,
    remainingMs,
    remainingText: formatRemainingDuration(active, durationMinutes, remainingMs),
    sessionId: Number(raw.sessionId ?? 0)
  }
}

export function getDefaultInactiveStatus(mode: CaffeineMode = 'display'): CaffeineStatus {
  return {
    active: false,
    mode,
    durationMinutes: 0,
    startedAtMs: null,
    expiresAtMs: null,
    remainingMs: null,
    remainingText: t('inactiveText'),
    sessionId: 0
  }
}

async function callPowerSession(
  action: 'status' | 'start' | 'stop' | 'toggle',
  hostOverride?: unknown,
  options: { durationMinutes?: number; mode?: CaffeineMode } = {}
): Promise<CaffeineActionResult> {
  const res = await callHostTransport<Record<string, unknown>>(
    'system_power_session', { action, scope: 'global', ...options }, hostOverride
  )
  if (!res.ok || !res.data) return { ok: false, error: resolveErrorMessage(res, t('errReadStatus')) }
  const raw = res.data
  if (typeof raw.active !== 'boolean' || !['display', 'system'].includes(String(raw.mode)) ||
      !Number.isInteger(raw.durationMinutes) || !Number.isInteger(raw.sessionId) ||
      (raw.active && (typeof raw.startedAtMs !== 'number' || !Number.isFinite(raw.startedAtMs))) ||
      (raw.expiresAtMs !== null && (typeof raw.expiresAtMs !== 'number' || !Number.isFinite(raw.expiresAtMs)))) {
    return { ok: false, error: t('errInvalidHostStatus') }
  }
  return { ok: true, status: normalizeCaffeineStatus(raw) }
}

export function getCaffeineStatus(hostOverride?: unknown): Promise<CaffeineActionResult> {
  return callPowerSession('status', hostOverride)
}

export async function startCaffeineSession(
  durationMinutes: number,
  mode: CaffeineMode = 'display',
  hostOverride?: unknown
): Promise<CaffeineActionResult> {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > 10080) {
    return { ok: false, errorCode: 'INVALID_DURATION', error: t('errInvalidDuration') }
  }
  if (mode !== 'display' && mode !== 'system') return { ok: false, errorCode: 'INVALID_MODE', error: t('errInvalidMode') }
  return callPowerSession('start', hostOverride, { durationMinutes, mode })
}

export function stopCaffeineSession(hostOverride?: unknown): Promise<CaffeineActionResult> {
  return callPowerSession('stop', hostOverride)
}

export function toggleCaffeineSession(mode: CaffeineMode = 'display', hostOverride?: unknown): Promise<CaffeineActionResult> {
  return callPowerSession('toggle', hostOverride, { mode })
}
