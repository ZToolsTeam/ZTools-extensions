import { callHostTransport } from './native-ipc.js'
import { getCheatsheetShortcuts, getHighConflictPresets } from './cheatsheet-data.js'
import { hotkeyFingerprint } from './mac-service.js'
import { t } from './i18n.js'
import type {
  CheatsheetShortcutItem,
  HotkeyModeFilter,
  HotkeyProbePreset,
  HotkeyProbeResultItem,
  ParsedHotkeyCombo
} from './types.js'
import { resolveErrorMessage } from './error-i18n.js'

/** 把 Windows 侧组合键（如 Win+L、Ctrl+Alt+Del）转换为跨端 hotkey_probe IPC 规范格式 */
export function toHostHotkeyProbeCombo(combo: string): string {
  const parts = String(combo ?? '')
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  const mapped = parts.map((part) => {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control' || lower === 'ctl') return 'Control'
    if (lower === 'alt' || lower === 'option' || lower === 'opt') return 'Alt'
    if (lower === 'shift' || lower === 'shft') return 'Shift'
    if (lower === 'win' || lower === 'meta' || lower === 'super' || lower === 'cmd' || lower === 'command') return 'Command'
    if (lower === 'del' || lower === 'delete') return 'Delete'
    if (lower === 'esc' || lower === 'escape') return 'Escape'
    if (lower === 'enter' || lower === 'return') return 'Return'
    if (lower === 'space') return 'Space'
    if (lower === 'tab') return 'Tab'
    if (lower === 'backspace') return 'Backspace'
    if (lower === 'home') return 'Home'
    if (lower === 'end') return 'End'
    if (lower === 'pageup') return 'PageUp'
    if (lower === 'pagedown') return 'PageDown'
    if (lower === 'up') return 'Up'
    if (lower === 'down') return 'Down'
    if (lower === 'left') return 'Left'
    if (lower === 'right') return 'Right'
    if (lower === 'plus') return 'Plus'
    if (lower === 'minus') return '-'
    if (/^[a-z0-9]$/i.test(part) || /^f(?:[1-9]|1\d|20)$/i.test(part)) return part.toUpperCase()
    return part
  })
  return mapped.join('+')
}

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Win'] as const
const MODIFIER_MAP: Record<string, (typeof MODIFIER_ORDER)[number]> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  ctl: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  opt: 'Alt',
  shift: 'Shift',
  shft: 'Shift',
  win: 'Win',
  meta: 'Win',
  super: 'Win',
  cmd: 'Ctrl',
  command: 'Ctrl'
}

const VALID_MAIN_KEY_REGEX =
  /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|SPACE|TAB|ENTER|RETURN|ESC|ESCAPE|BACKSPACE|DELETE|DEL|INSERT|HOME|END|PAGEUP|PAGEDOWN|UP|DOWN|LEFT|RIGHT|PLUS|MINUS|[\\[\];',./`=-])$/i

export function parseAndNormalizeHotkeyCombo(rawInput: string): ParsedHotkeyCombo {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return {
      valid: false,
      normalized: '',
      modifiers: [],
      key: '',
      error: t('errEmptyHotkey')
    }
  }

  const trimmed = rawInput.trim()
  if (/\+\s*\+/.test(trimmed) || trimmed.endsWith('+')) {
    return {
      valid: false,
      normalized: '',
      modifiers: [],
      key: '',
      error: t('errMalformedHotkey', { expr: trimmed })
    }
  }

  const tokens = trimmed
    .split('+')
    .map((tok) => tok.trim())
    .filter(Boolean)

  if (tokens.length === 0) {
    return {
      valid: false,
      normalized: '',
      modifiers: [],
      key: '',
      error: 'EMPTY_HOTKEY_EXPRESSION'
    }
  }

  const modSet = new Set<(typeof MODIFIER_ORDER)[number]>()
  const mainKeys: string[] = []

  for (const token of tokens) {
    const lower = token.toLowerCase()
    const mappedMod = MODIFIER_MAP[lower]
    if (mappedMod) {
      modSet.add(mappedMod)
      continue
    }
    if (!VALID_MAIN_KEY_REGEX.test(token)) {
      return {
        valid: false,
        normalized: '',
        modifiers: [],
        key: '',
        error: t('errInvalidKeyToken', { token })
      }
    }
    const normalizedKey =
      token.length === 1
        ? token.toUpperCase()
        : token.charAt(0).toUpperCase() + token.slice(1).toLowerCase()
    mainKeys.push(normalizedKey)
  }

  if (mainKeys.length !== 1) {
    return {
      valid: false,
      normalized: '',
      modifiers: [],
      key: '',
      error:
        mainKeys.length === 0
          ? t('errMissingMainKey')
          : t('errMultipleMainKeys')
    }
  }

  const orderedMods = MODIFIER_ORDER.filter((m) => modSet.has(m))
  const mainKey = mainKeys[0]!
  const isFunctionKey = /^F(?:[1-9]|1[0-2])$/i.test(mainKey)

  if (orderedMods.length === 0 && !isFunctionKey) {
    return {
      valid: false,
      normalized: '',
      modifiers: [],
      key: mainKey,
      error: t('errMissingModifier')
    }
  }

  const normalized = [...orderedMods, mainKey].join('+')
  return {
    valid: true,
    normalized,
    modifiers: orderedMods,
    key: mainKey
  }
}

export async function probeGlobalHotkeys(
  presets: readonly HotkeyProbePreset[] = getHighConflictPresets(),
  customCombo?: string,
  hostOverride?: unknown
): Promise<HotkeyProbeResultItem[]> {
  const effectivePresets: HotkeyProbePreset[] = [...presets]
  if (customCombo && customCombo.trim()) {
    const parsed = parseAndNormalizeHotkeyCombo(customCombo)
    if (parsed.valid) {
      const exists = effectivePresets.some(
        (p) => p.keyCombo.toUpperCase() === parsed.normalized.toUpperCase()
      )
      if (!exists) {
        effectivePresets.unshift({
          id: `custom-${parsed.normalized.toLowerCase()}`,
          keyCombo: parsed.normalized,
          commonVictim: t('customPresetVictim'),
          typicalCulprit: t('customPresetCulprit'),
          modifyGuide: t('customPresetGuide')
        })
      }
    }
  }

  const hostCombos = effectivePresets.map((p) => toHostHotkeyProbeCombo(p.keyCombo))
  const uniqueHostCombos = [...new Set(hostCombos)]
  const hostMap = new Map<string, 'registered' | 'occupied' | 'system' | 'owned'>()

  // hotkey_probe 单次请求上限 32 组，超出时按批次顺序探测
  for (let offset = 0; offset < uniqueHostCombos.length; offset += 32) {
    const batch = uniqueHostCombos.slice(offset, offset + 32)
    const res = await callHostTransport<Record<string, unknown>>(
      'hotkey_probe',
      { combos: batch },
      hostOverride
    )
    // 探测失败不能把所有组合显示成“空闲”
    if (!res.ok || !res.data || res.data.success === false || !Array.isArray(res.data.results)) {
      throw new Error(resolveErrorMessage(res.data?.error ? res.data : res, t('errWinProbeIncomplete')))
    }
    for (const r of res.data.results as Array<Record<string, unknown>>) {
      const combo = typeof r?.combo === 'string' ? r.combo : ''
      const status = typeof r?.status === 'string' ? r.status : ''
      if (combo && (status === 'registered' || status === 'occupied' || status === 'system' || status === 'owned')) {
        hostMap.set(hotkeyFingerprint(combo), status)
      }
    }
  }

  const items: HotkeyProbeResultItem[] = effectivePresets.map((preset, idx) => {
    const hostCombo = hostCombos[idx]!
    const upper = preset.keyCombo.toUpperCase().replace(/\s+/g, '')
    const hostStatus = hostMap.get(hotkeyFingerprint(hostCombo))
    const isSystemReserved = hostStatus === 'system' || upper === 'WIN+L' || upper === 'CTRL+ALT+DEL'
    const probeStatus: 'reserved' | 'occupied' | 'free' | 'unsupported' =
      isSystemReserved
        ? 'reserved'
        : hostStatus === 'occupied' || hostStatus === 'owned'
          ? 'occupied'
          : hostStatus === 'registered'
            ? 'free'
            : 'unsupported'
    const isOccupied = probeStatus === 'reserved' || probeStatus === 'occupied'
    const suspectApp = isOccupied
      ? (isSystemReserved
          ? t('winSuspectReserved')
          : hostStatus === 'owned'
            ? 'ZTools'
            : t('winSuspectUnknown'))
      : null
    const modifyGuide = preset.modifyGuide

    return {
      id: preset.id,
      keyCombo: preset.keyCombo,
      title: preset.commonVictim,
      subtitle: isOccupied
        ? t('winSubOccupied', { app: suspectApp, guide: modifyGuide })
        : probeStatus === 'unsupported'
          ? t('winSubUnsupported')
          : t('winSubFree', { culprit: preset.typicalCulprit }),
      categoryLabel: isSystemReserved ? t('winCatReserved') : probeStatus === 'unsupported' ? t('winCatUnsupported') : isOccupied ? t('winCatOccupied') : t('winCatFree'),
      statusText: isOccupied ? t('winStatusOccupied') : probeStatus === 'unsupported' ? t('winCatUnsupported') : t('winStatusFree'),
      probeStatus,
      isOccupied,
      isSystemReserved,
      suspectApp,
      suspectProcess: null,
      suspectPid: null,
      modifyGuide
    }
  })

  items.sort((a, b) => {
    if (a.isOccupied !== b.isOccupied) return a.isOccupied ? -1 : 1
    return 0
  })

  return items
}

export function filterCheatsheetItems(
  modeFilter: HotkeyModeFilter,
  query = '',
  items: readonly CheatsheetShortcutItem[] = getCheatsheetShortcuts()
): CheatsheetShortcutItem[] {
  const category = modeFilter.startsWith('sheet:')
    ? modeFilter.slice('sheet:'.length)
    : 'all'
  const q = query.trim().toLowerCase()

  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) {
      return false
    }
    if (!q) return true
    const haystack = `${item.keyCombo} ${item.macKeyCombo ?? ''} ${item.title} ${item.subtitle} ${item.categoryLabel} ${item.keywords.join(' ')}`.toLowerCase()
    return haystack.includes(q)
  })
}
