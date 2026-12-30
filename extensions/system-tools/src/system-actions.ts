/**
 * Windows 系统操作集合
 * 收录客户端真实可执行的操作：电源与会话、定时电源（关机/锁屏/睡眠/休眠/重启，支持自定义倒计时与指定时刻）、
 * 系统声音（含精确设置音量）、深浅色模式、隐藏文件与文件扩展名、回收站、防止熄屏（与“防休眠常亮”插件共享状态）。
 * 每项写明调用的客户端接口，执行结果以客户端返回为准，失败如实报错。
 */

import { Icon, confirmAlert } from "@ztools/declarative-ui";
import { callHostTransport } from "./native-ipc.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";
import {
  SYSTEM_ACTION_ZH_KEYWORDS,
  ZH_VOLUME_QUERY_REGEX,
  buildScheduledPowerZhKeywords
} from "./system-actions.zh-data.js";
import {
  MAX_SCHEDULE_SECONDS,
  MAX_SHUTDOWN_MINUTES,
  SCHEDULED_ACTIONS_ORDER,
  buildReplaceNotice,
  buildScheduleConfirmMessage,
  cancelActivePowerSchedule,
  fetchPowerScheduleStatus,
  formatClockTime,
  formatDayPrefix,
  formatDurationLabel,
  getPowerActionIcon,
  getPowerActionLabel,
  getPowerScheduleCliCommand,
  isDestructivePowerAction,
  isDifferentCalendarDay,
  parseQuickScheduleQuery,
  parseScheduleStatusPayload,
  type ParsedQuickScheduleQuery,
  type PowerScheduleStatus,
  type ScheduleTimeMode,
  type ScheduledPowerAction
} from "./power-schedule.js";

export * from "./power-schedule.js";

export type SystemCategory = "power" | "schedule" | "audio" | "maintenance";

/**
 * 客户端执行方式：直接调用宿主方法 / 交给宿主内置系统操作处理器 / 走 system_execute_action /
 * 复制命令由用户手动运行 / 合并取消（ZTools 定时计划 + 系统关机计划）
 */
export type SystemActionInvoke =
  | { kind: "method"; method: string; params: Record<string, unknown> }
  | { kind: "system-actions"; func: string }
  | { kind: "execute-action"; actionKey: string; params?: Record<string, unknown> }
  | { kind: "copy-command"; command: string }
  | { kind: "cancel-all" };

export interface SystemActionItem {
  id: string;
  title: string;
  description: string;
  category: SystemCategory;
  icon: Icon | string;
  /** 支持的平台列表；缺省时由宿主能力决定 */
  readonly platforms?: readonly ("windows" | "macos")[];
  /** 会结束会话、关闭程序或永久删除数据的操作：执行前必须确认 */
  destructive?: boolean;
  confirmationMessage?: string;
  /** 立即电源项对应的可定时电源动作（用于动作面板「自定义定时...」） */
  readonly schedulableAction?: ScheduledPowerAction;
  /** 定时电源项对应的动作 */
  readonly scheduledAction?: ScheduledPowerAction;
  /** 定时秒数（1..86400） */
  readonly timeoutSeconds?: number;
  /** 定时关机/重启是否强制关闭未响应程序 */
  readonly force?: boolean;
  /** 是否为搜索框动态生成的自定义条目（定时或精确音量） */
  readonly custom?: boolean;
  /** 指定时刻模式下的原始时刻标签（如 23:30） */
  readonly clockLabel?: string;
  readonly isTomorrow?: boolean;
  readonly equivalentCommand?: string;
  keywords?: string[];
  invoke: SystemActionInvoke;
}

/** 开关类操作的当前状态；null 表示未知（读取失败或宿主不支持），界面退回中性标题 */
export interface SystemToggleStates {
  darkMode: boolean | null;
  showHiddenFiles: boolean | null;
  showExtensions: boolean | null;
  caffeinated: boolean | null;
  /** 防止熄屏限时会话的到期时刻；无限期或未开启时为 null */
  caffeinateExpiresAtMs: number | null;
}

export const UNKNOWN_TOGGLE_STATES: Readonly<SystemToggleStates> = Object.freeze({
  darkMode: null,
  showHiddenFiles: null,
  showExtensions: null,
  caffeinated: null,
  caffeinateExpiresAtMs: null
});

export interface SystemActionResult {
  success: boolean;
  executed: boolean;
  canceled?: boolean;
  message: string;
  detail?: string;
  status?: PowerScheduleStatus;
  /** 开关类操作执行成功后宿主返回的新状态（只包含宿主明确给出的字段） */
  toggleStates?: Partial<SystemToggleStates>;
}

export const SYSTEM_ACTIONS_PLUGIN = "SystemActionsPlugin";
export const CANCEL_SHUTDOWN_COMMAND = "shutdown.exe /a";
/** 开关类操作的 id（执行成功后需要刷新状态） */
export const TOGGLE_ACTION_IDS: readonly string[] = [
  "toggle-dark-mode",
  "toggle-hidden-files",
  "toggle-file-extensions",
  "toggle-caffeinate"
];

export function getHostRequiredMessage(): string {
  return t("hostRequired");
}

/** 返回可在命令提示符运行的等价定时关机命令 */
export function getShutdownCliCommand(seconds: number, force: boolean = false): string {
  return getPowerScheduleCliCommand("shutdown", seconds, force)!;
}

/** 计算倒计时结束时的预计时刻（HH:mm:ss） */
export function calculateTargetTime(seconds: number, now: number = Date.now()): string {
  return formatClockTime(now + seconds * 1000);
}

/** 生成含预计关机时刻与取消指引的确认提示文案 */
export function formatShutdownConfirmMessage(seconds: number, now: number = Date.now()): string {
  return t("shutdownConfirmMessage", {
    minutes: Math.max(1, Math.round(seconds / 60)),
    targetTime: calculateTargetTime(seconds, now),
    cmd: CANCEL_SHUTDOWN_COMMAND
  });
}

export interface CreateScheduledPowerActionOptions {
  action: ScheduledPowerAction;
  seconds: number;
  id?: string;
  force?: boolean;
  custom?: boolean;
  clockLabel?: string;
  isTomorrow?: boolean;
  now?: number;
}

/** 构造预设或自定义定时电源操作项（统一走主进程 system_power_schedule 托管） */
export function createScheduledPowerAction(options: CreateScheduledPowerActionOptions): SystemActionItem {
  const { action, seconds, force = false, custom = false, clockLabel, isTomorrow } = options;
  const minutes = Math.max(1, Math.round(seconds / 60));
  const actionId = options.id ?? `${action}-${minutes}m`;
  const zhKeywords = SYSTEM_ACTION_ZH_KEYWORDS[actionId] ?? [];
  const destructive = isDestructivePowerAction(action);
  const equivalentCommand = getPowerScheduleCliCommand(action, seconds, force);
  const timeMode: ScheduleTimeMode = clockLabel ? "clock" : "countdown";
  const params: Record<string, unknown> = {
    op: "schedule",
    action,
    delaySeconds: seconds,
    ...(destructive && force ? { force: true } : {}),
    timeMode
  };
  const fixedNow = options.now;
  const resolveNow = () => fixedNow ?? Date.now();

  return {
    id: actionId,
    category: "schedule",
    icon: getPowerActionIcon(action),
    ...(destructive ? { destructive: true } : {}),
    scheduledAction: action,
    timeoutSeconds: seconds,
    ...(destructive && force ? { force: true } : {}),
    ...(custom ? { custom: true } : {}),
    ...(clockLabel ? { clockLabel } : {}),
    ...(typeof isTomorrow === "boolean" ? { isTomorrow } : {}),
    ...(equivalentCommand ? { equivalentCommand } : {}),
    keywords: [
      action,
      "timer",
      "schedule",
      "power schedule",
      `${action} timer`,
      `${minutes}m`,
      `${minutes}min`,
      ...(clockLabel ? [clockLabel] : []),
      ...buildScheduledPowerZhKeywords(action, minutes),
      ...zhKeywords
    ],
    invoke: { kind: "method", method: "system_power_schedule", params },
    get title() {
      const actionLabel = getPowerActionLabel(action);
      if (clockLabel) {
        const targetNow = resolveNow();
        const tomorrowFlag = isTomorrow ?? isDifferentCalendarDay(targetNow + seconds * 1000, targetNow);
        return t("scheduledAtTitle", {
          day: formatDayPrefix(tomorrowFlag),
          targetTime: clockLabel,
          action: actionLabel
        });
      }
      return t("scheduledAfterTitle", {
        duration: formatDurationLabel(seconds),
        action: actionLabel
      });
    },
    get description() {
      const targetNow = resolveNow();
      const targetMs = targetNow + seconds * 1000;
      const day = formatDayPrefix(isTomorrow ?? isDifferentCalendarDay(targetMs, targetNow));
      const targetTime = formatClockTime(targetMs);
      const duration = formatDurationLabel(seconds);
      if (clockLabel) {
        return t("scheduledAtDesc", { duration, seconds });
      }
      return t("scheduledAfterDesc", {
        day,
        targetTime,
        action: getPowerActionLabel(action),
        seconds
      });
    },
    ...(destructive
      ? {
          get confirmationMessage() {
            return buildScheduleConfirmMessage(action, seconds, force, resolveNow());
          }
        }
      : {})
  };
}

/** 兼容旧 API：构造预设或自定义倒计时关机操作项 */
export function createScheduledShutdownAction(minutes: number, id?: string): SystemActionItem {
  return createScheduledPowerAction({
    action: "shutdown",
    seconds: minutes * 60,
    id: id ?? `shutdown-${minutes}m`
  });
}

/** 兼容旧 API：解析纯分钟定时关机输入（1..1440 分钟；非关机动作返回 null） */
export function parseCustomShutdownMinutes(query: string): number | null {
  const parsed = parseQuickScheduleQuery(query);
  if (!parsed) return null;
  if (parsed.action !== null && parsed.action !== "shutdown") return null;
  if (parsed.time.mode !== "countdown") return null;
  if (parsed.time.seconds % 60 !== 0) return null;
  const minutes = parsed.time.seconds / 60;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_SHUTDOWN_MINUTES) {
    return null;
  }
  return minutes;
}

/** 根据自然查询解析结果生成自定义定时电源条目 */
export function buildCustomScheduleItems(
  parsed: ParsedQuickScheduleQuery,
  now: number = Date.now()
): SystemActionItem[] {
  const actions: readonly ScheduledPowerAction[] = parsed.action ? [parsed.action] : SCHEDULED_ACTIONS_ORDER;
  const { time } = parsed;
  return actions.map((action) =>
    createScheduledPowerAction({
      action,
      seconds: time.seconds,
      id: `custom-${action}-${time.mode}-${time.seconds}`,
      custom: true,
      clockLabel: time.clockLabel,
      isTomorrow: time.isTomorrow,
      now
    })
  );
}

/** 解析“音量 30 / 音量30% / volume 30 / vol 30”，只接受 0~100 的整数，其余返回 null */
export function parseVolumeQuery(query: string): number | null {
  if (typeof query !== "string") return null;
  const match = query.trim().match(ZH_VOLUME_QUERY_REGEX);
  if (!match) return null;
  const volume = Number(match[1]);
  if (!Number.isInteger(volume) || volume < 0 || volume > 100) return null;
  return volume;
}

function isValidVolume(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

/** 构造“将系统音量设为 N%”条目（system_execute_action volume-set） */
export function createVolumeSetAction(volume: number): SystemActionItem {
  return {
    id: `volume-set-${volume}`,
    category: "audio",
    icon: Icon.SpeakerHigh,
    custom: true,
    platforms: ["windows", "macos"],
    keywords: ["volume", "vol", `${volume}`],
    invoke: { kind: "execute-action", actionKey: "volume-set", params: { volume } },
    get title() {
      return t("itemTitleVolumeSet", { volume });
    },
    get description() {
      return t("itemDescVolumeSet");
    }
  };
}

export const CATEGORY_TITLES: Record<SystemCategory, string> = {
  get power() {
    return t("catPower");
  },
  get schedule() {
    return t("catSchedule");
  },
  get audio() {
    return t("catAudio");
  },
  get maintenance() {
    return t("catMaintenance");
  }
};

type SystemActionSpec = Omit<SystemActionItem, "title" | "description" | "confirmationMessage"> & {
  titleKey: Parameters<typeof t>[0];
  descKey: Parameters<typeof t>[0];
  descParams?: Record<string, string | number>;
  confirmKey?: Parameters<typeof t>[0];
};

function createSystemAction(spec: SystemActionSpec): SystemActionItem {
  const { titleKey, descKey, descParams, confirmKey, keywords, ...rest } = spec;
  const zhKeywords = SYSTEM_ACTION_ZH_KEYWORDS[rest.id] ?? [];
  return {
    ...rest,
    keywords: [...(keywords ?? []), ...zhKeywords],
    get title() {
      return t(titleKey);
    },
    get description() {
      return t(descKey, descParams);
    },
    ...(confirmKey
      ? {
          get confirmationMessage() {
            return t(confirmKey);
          }
        }
      : {})
  };
}

export const SYSTEM_ACTIONS: readonly SystemActionItem[] = Object.freeze([
  createSystemAction({
    id: "lock-screen",
    titleKey: "itemTitleLockScreen",
    descKey: "itemDescLockScreen",
    category: "power",
    icon: Icon.Lock,
    schedulableAction: "lock",
    keywords: ["lock", "lock screen"],
    invoke: { kind: "method", method: "system_lock", params: {} }
  }),
  createSystemAction({
    id: "sleep",
    titleKey: "itemTitleSleep",
    descKey: "itemDescSleep",
    category: "power",
    icon: Icon.Moon,
    schedulableAction: "sleep",
    keywords: ["sleep", "suspend"],
    invoke: { kind: "method", method: "system_sleep", params: {} }
  }),
  createSystemAction({
    id: "hibernate",
    titleKey: "itemTitleHibernate",
    descKey: "itemDescHibernate",
    category: "power",
    icon: Icon.HardDrive,
    schedulableAction: "hibernate",
    keywords: ["hibernate"],
    invoke: { kind: "method", method: "system_hibernate", params: {} }
  }),
  createSystemAction({
    id: "restart",
    titleKey: "itemTitleRestart",
    descKey: "itemDescRestart",
    category: "power",
    icon: Icon.RotateClockwise,
    destructive: true,
    confirmKey: "confirmRestart",
    schedulableAction: "restart",
    keywords: ["restart", "reboot"],
    invoke: { kind: "method", method: "system_restart", params: { force: false } }
  }),
  createSystemAction({
    id: "shut-down",
    titleKey: "itemTitleShutDown",
    descKey: "itemDescShutDown",
    category: "power",
    icon: Icon.Power,
    destructive: true,
    confirmKey: "confirmShutDown",
    schedulableAction: "shutdown",
    keywords: ["shutdown", "power off"],
    invoke: { kind: "method", method: "system_shutdown", params: { force: false, timeout: 0 } }
  }),
  createSystemAction({
    id: "log-out",
    titleKey: "itemTitleLogOut",
    descKey: "itemDescLogOut",
    category: "power",
    icon: Icon.Person,
    destructive: true,
    confirmKey: "confirmLogOut",
    keywords: ["logout", "sign out"],
    invoke: { kind: "method", method: "system_logout", params: { force: false } }
  }),
  // 定时电源预设：每类动作只保留最常用的时长，其余靠搜索框输入或自定义表单生成
  createScheduledPowerAction({ action: "shutdown", seconds: 30 * 60, id: "shutdown-30m" }),
  createScheduledPowerAction({ action: "shutdown", seconds: 60 * 60, id: "shutdown-60m" }),
  createScheduledPowerAction({ action: "shutdown", seconds: 120 * 60, id: "shutdown-120m" }),
  createScheduledPowerAction({ action: "lock", seconds: 15 * 60, id: "lock-15m" }),
  createScheduledPowerAction({ action: "sleep", seconds: 30 * 60, id: "sleep-30m" }),
  createScheduledPowerAction({ action: "hibernate", seconds: 60 * 60, id: "hibernate-60m" }),
  createScheduledPowerAction({ action: "restart", seconds: 30 * 60, id: "restart-30m" }),
  createSystemAction({
    id: "cancel-shutdown",
    titleKey: "itemTitleCancelShutdown",
    descKey: "itemDescCancelShutdown",
    descParams: { cmd: CANCEL_SHUTDOWN_COMMAND },
    category: "schedule",
    icon: Icon.XMarkCircle,
    equivalentCommand: CANCEL_SHUTDOWN_COMMAND,
    keywords: ["cancel shutdown", "abort shutdown", "stop shutdown", "cancel timer", "shutdown /a", CANCEL_SHUTDOWN_COMMAND],
    invoke: { kind: "cancel-all" }
  }),
  createSystemAction({
    id: "toggle-mute",
    titleKey: "itemTitleToggleMute",
    descKey: "itemDescToggleMute",
    category: "audio",
    icon: Icon.SpeakerOff,
    platforms: ["windows", "macos"],
    keywords: ["mute", "unmute"],
    invoke: { kind: "execute-action", actionKey: "volume-mute" }
  }),
  createSystemAction({
    id: "volume-up",
    titleKey: "itemTitleVolumeUp",
    descKey: "itemDescVolumeUp",
    category: "audio",
    icon: Icon.ArrowUp,
    platforms: ["windows", "macos"],
    keywords: ["volume up"],
    invoke: { kind: "execute-action", actionKey: "volume-up" }
  }),
  createSystemAction({
    id: "volume-down",
    titleKey: "itemTitleVolumeDown",
    descKey: "itemDescVolumeDown",
    category: "audio",
    icon: Icon.ArrowDown,
    platforms: ["windows", "macos"],
    keywords: ["volume down"],
    invoke: { kind: "execute-action", actionKey: "volume-down" }
  }),
  createSystemAction({
    id: "toggle-dark-mode",
    titleKey: "itemTitleToggleDarkMode",
    descKey: "itemDescToggleDarkMode",
    category: "maintenance",
    icon: Icon.Brush,
    platforms: ["windows", "macos"],
    keywords: ["dark mode", "light mode", "appearance", "theme", "toggle dark mode"],
    invoke: { kind: "method", method: "system_toggle_dark_mode", params: {} }
  }),
  createSystemAction({
    id: "toggle-hidden-files",
    titleKey: "itemTitleToggleHiddenFiles",
    descKey: "itemDescToggleHiddenFiles",
    category: "maintenance",
    icon: Icon.Folder,
    keywords: ["hidden files", "show hidden files"],
    invoke: { kind: "system-actions", func: "toggleHiddenFiles" }
  }),
  createSystemAction({
    id: "toggle-file-extensions",
    titleKey: "itemTitleToggleFileExtensions",
    descKey: "itemDescToggleFileExtensions",
    category: "maintenance",
    icon: Icon.Document,
    keywords: ["file extensions", "show extensions", "hide extensions"],
    invoke: { kind: "system-actions", func: "toggleFileExtensions" }
  }),
  createSystemAction({
    id: "toggle-caffeinate",
    titleKey: "itemTitleToggleCaffeinate",
    descKey: "itemDescToggleCaffeinate",
    category: "maintenance",
    icon: Icon.Bolt,
    keywords: ["caffeinate", "keep awake", "prevent sleep"],
    invoke: {
      kind: "method",
      method: "system_power_session",
      params: { action: "toggle", scope: "global", mode: "display" }
    }
  }),
  createSystemAction({
    id: "empty-trash",
    titleKey: "itemTitleEmptyTrash",
    descKey: "itemDescEmptyTrash",
    category: "maintenance",
    icon: Icon.Trash,
    destructive: true,
    confirmKey: "confirmEmptyTrash",
    keywords: ["empty recycle bin", "empty trash"],
    invoke: { kind: "system-actions", func: "emptyTrash" }
  })
]);

/** 按开关当前状态给出列表标题（例如当前为深色时显示“切换为浅色模式”）；状态未知时退回中性标题 */
export function resolveActionTitle(item: SystemActionItem, states: Partial<SystemToggleStates> = UNKNOWN_TOGGLE_STATES): string {
  switch (item.id) {
    case "toggle-dark-mode":
      if (states.darkMode === true) return t("itemTitleDarkToLight");
      if (states.darkMode === false) return t("itemTitleLightToDark");
      return item.title;
    case "toggle-hidden-files":
      if (states.showHiddenFiles === true) return t("itemTitleHideHiddenFiles");
      if (states.showHiddenFiles === false) return t("itemTitleShowHiddenFiles");
      return item.title;
    case "toggle-file-extensions":
      if (states.showExtensions === true) return t("itemTitleHideExtensions");
      if (states.showExtensions === false) return t("itemTitleShowExtensions");
      return item.title;
    case "toggle-caffeinate":
      if (states.caffeinated === true) return t("itemTitleCaffeinateOff");
      if (states.caffeinated === false) return t("itemTitleCaffeinateOn");
      return item.title;
    default:
      return item.title;
  }
}

function categoryIncludes(category: string | readonly SystemCategory[] | undefined, targets: readonly string[]): boolean {
  if (!category || category === "all") return true;
  if (Array.isArray(category)) return category.length === 0 || category.some((c) => targets.includes(c));
  return targets.includes(category as string);
}

/**
 * 按关键字与分类过滤；在全部 / 电源 / 定时电源分类下输入自定义倒计时或指定时刻时，
 * 自动在顶部生成对应的自定义定时项（自动跳过与已命中预设完全重复的倒计时条目）；
 * 在全部 / 声音分类下输入“音量 30”时生成精确设置音量条目。
 */
export function filterSystemActions(
  query: string,
  category?: string | readonly SystemCategory[],
  now: number = Date.now()
): SystemActionItem[] {
  let list = [...SYSTEM_ACTIONS];
  if (Array.isArray(category)) {
    if (category.length > 0) {
      const allowed = new Set<SystemCategory>(category);
      list = list.filter((item) => allowed.has(item.category));
    }
  } else if (category === "misc") {
    list = list.filter((item) => item.category === "audio" || item.category === "maintenance");
  } else if (category && category !== "all") {
    list = list.filter((item) => item.category === category);
  }
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!q) return list;
  const matched = list.filter(
    (item) =>
      item.title.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.id.includes(q) ||
      Boolean(item.keywords?.some((k) => k.toLowerCase().includes(q)))
  );

  if (categoryIncludes(category, ["audio", "misc"])) {
    const volume = parseVolumeQuery(query);
    if (volume !== null) {
      return [createVolumeSetAction(volume), ...matched];
    }
  }

  if (categoryIncludes(category, ["schedule", "power"])) {
    const parsed = parseQuickScheduleQuery(query, now);
    if (parsed) {
      const matchedPresetKeys = new Set(
        matched
          .filter((item) => item.scheduledAction && typeof item.timeoutSeconds === "number" && !item.clockLabel)
          .map((item) => `${item.scheduledAction}:${item.timeoutSeconds}`)
      );
      const customItems = buildCustomScheduleItems(parsed, now).filter(
        (item) => Boolean(item.clockLabel) || !matchedPresetKeys.has(`${item.scheduledAction}:${item.timeoutSeconds}`)
      );
      if (customItems.length > 0) {
        return [...customItems, ...matched];
      }
    }
  }
  return matched;
}

function isHostMissing(error: string | undefined, errorCode?: string): boolean {
  if (
    errorCode === "NO_WINDOW_ENV" ||
    errorCode === "METHOD_NOT_AVAILABLE" ||
    errorCode === "METHOD_NOT_FOUND" ||
    errorCode === "HOST_FEATURE_UNAVAILABLE" ||
    errorCode === "HOST_METHOD_UNAVAILABLE"
  ) {
    return true;
  }
  return typeof error === "string" && (error === "NO_WINDOW_ENV" || error.startsWith("METHOD_NOT_AVAILABLE"));
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/* ---------------- 开关状态查询 ---------------- */

/**
 * 读取深浅色、隐藏文件、文件扩展名三项开关状态（dllplugin_call getToggleStates）。
 * 宿主不支持或读取失败时返回全 null，由界面退回中性标题，不打扰用户。
 */
export async function fetchToggleStates(
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<Pick<SystemToggleStates, "darkMode" | "showHiddenFiles" | "showExtensions">> {
  const unknown = { darkMode: null, showHiddenFiles: null, showExtensions: null };
  const res = await callHostTransport<Record<string, unknown>>(
    "dllplugin_call",
    { plugin: SYSTEM_ACTIONS_PLUGIN, func: "getToggleStates", params: {} },
    options.hostOverride
  );
  if (!res.ok) return unknown;
  const data = readRecord(res.data);
  if (data.ok === false || data.success === false) return unknown;
  return {
    darkMode: readBool(data.darkMode),
    showHiddenFiles: readBool(data.showHiddenFiles),
    showExtensions: readBool(data.showExtensions)
  };
}

/** 校验 system_power_session 返回体（与“防休眠常亮”插件同一套规则），非法时返回 null */
export function parsePowerSessionPayload(raw: unknown): { active: boolean; expiresAtMs: number | null } | null {
  const data = readRecord(raw);
  if (
    typeof data.active !== "boolean" ||
    !["display", "system"].includes(String(data.mode)) ||
    !Number.isInteger(data.durationMinutes) ||
    (data.durationMinutes as number) < 0 ||
    !Number.isInteger(data.sessionId) ||
    (data.active && (typeof data.startedAtMs !== "number" || !Number.isFinite(data.startedAtMs))) ||
    (data.expiresAtMs !== null && (typeof data.expiresAtMs !== "number" || !Number.isFinite(data.expiresAtMs)))
  ) {
    return null;
  }
  const expiresAtMs = data.active && typeof data.expiresAtMs === "number" ? data.expiresAtMs : null;
  return { active: data.active, expiresAtMs };
}

/** 查询全局共享的防止熄屏会话状态（system_power_session status, scope: global） */
export async function fetchCaffeinateStatus(
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<{ ok: true; caffeinated: boolean; expiresAtMs: number | null } | { ok: false; error: string }> {
  const res = await callHostTransport<Record<string, unknown>>(
    "system_power_session",
    { action: "status", scope: "global" },
    options.hostOverride
  );
  if (!res.ok) {
    return { ok: false, error: isHostMissing(res.error, res.errorCode) ? t("hostRequired") : resolveErrorMessage(res, t("caffeinateInvalidStatus")) };
  }
  const data = readRecord(res.data);
  if (data.ok === false || data.success === false) {
    return { ok: false, error: resolveErrorMessage(data, t("caffeinateInvalidStatus")) };
  }
  const parsed = parsePowerSessionPayload(data);
  if (!parsed) return { ok: false, error: t("caffeinateInvalidStatus") };
  return { ok: true, caffeinated: parsed.active, expiresAtMs: parsed.expiresAtMs };
}

/* ---------------- 成功提示 ---------------- */

function readDarkFlag(data: Record<string, unknown>): boolean | undefined {
  if (typeof data.darkMode === "boolean") return data.darkMode;
  if (typeof data.isDark === "boolean") return data.isDark;
  if (typeof data.dark === "boolean") return data.dark;
  if (typeof data.theme === "string") {
    const theme = data.theme.toLowerCase();
    if (theme === "dark") return true;
    if (theme === "light") return false;
  }
  return undefined;
}

/** 隐藏文件 / 扩展名切换：宿主确认已刷新资源管理器时不再提示“刷新后生效” */
function withRefreshHint(message: string, data: Record<string, unknown>): string {
  return data.refreshed === true ? message : `${message}${t("refreshHint")}`;
}

/** 宿主执行成功后的提示文字：有状态的操作按宿主返回的状态写，不能猜 */
function describeSuccess(item: SystemActionItem, data: Record<string, unknown>): string {
  switch (item.id) {
    case "lock-screen":
      return t("successLock");
    case "sleep":
      return t("successSleep");
    case "hibernate":
      return t("successHibernate");
    case "toggle-dark-mode": {
      const darkFlag = readDarkFlag(data);
      if (darkFlag === true) return t("successDarkModeOn");
      if (darkFlag === false) return t("successDarkModeOff");
      return t("successDarkModeToggled");
    }
    case "toggle-hidden-files":
      if (typeof data.showHiddenFiles !== "boolean") return withRefreshHint(t("successHiddenToggled"), data);
      return withRefreshHint(data.showHiddenFiles ? t("successHiddenShown") : t("successHiddenHidden"), data);
    case "toggle-file-extensions":
      if (typeof data.showExtensions !== "boolean") return withRefreshHint(t("successExtToggled"), data);
      return withRefreshHint(data.showExtensions ? t("successExtShown") : t("successExtHidden"), data);
    case "empty-trash":
      return data.alreadyEmpty === true ? t("successTrashAlreadyEmpty") : t("successTrashEmptied");
    case "toggle-caffeinate":
      return data.active === true ? t("successCaffeinateOn") : t("successCaffeinateOff");
    case "toggle-mute": {
      const state = readRecord(data.state);
      if (typeof state.muted !== "boolean") return t("successMuteToggled");
      return state.muted ? t("successMuteOn") : t("successMuteOff");
    }
    case "volume-up":
    case "volume-down": {
      const state = readRecord(data.state);
      if (typeof state.volume === "number" && Number.isFinite(state.volume)) {
        return t("successVolumeAdjusted", { volume: Math.round(state.volume) });
      }
      return t("successExecuted", { title: item.title });
    }
    default: {
      if (item.invoke.kind === "execute-action" && item.invoke.actionKey === "volume-set") {
        const state = readRecord(data.state);
        if (typeof state.volume === "number" && Number.isFinite(state.volume)) {
          return t("successVolumeSet", { volume: Math.round(state.volume) });
        }
      }
      return t("successExecuted", { title: item.title });
    }
  }
}

/** 从宿主返回值中提取开关新状态（只取宿主明确给出的字段） */
function extractToggleStates(item: SystemActionItem, data: Record<string, unknown>): Partial<SystemToggleStates> | undefined {
  switch (item.id) {
    case "toggle-dark-mode": {
      const darkFlag = readDarkFlag(data);
      return typeof darkFlag === "boolean" ? { darkMode: darkFlag } : undefined;
    }
    case "toggle-hidden-files":
      return typeof data.showHiddenFiles === "boolean" ? { showHiddenFiles: data.showHiddenFiles } : undefined;
    case "toggle-file-extensions":
      return typeof data.showExtensions === "boolean" ? { showExtensions: data.showExtensions } : undefined;
    case "toggle-caffeinate": {
      const parsed = parsePowerSessionPayload(data);
      return parsed ? { caffeinated: parsed.active, caffeinateExpiresAtMs: parsed.expiresAtMs } : undefined;
    }
    default:
      return undefined;
  }
}

async function callHost(
  item: SystemActionItem,
  hostOverride?: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; error?: string; errorCode?: string; errorDetails?: Record<string, unknown> }> {
  const invoke = item.invoke;
  if (invoke.kind === "method") {
    return callHostTransport(invoke.method, invoke.params, hostOverride);
  }
  if (invoke.kind === "execute-action") {
    return callHostTransport("system_execute_action", { actionKey: invoke.actionKey, ...(invoke.params ?? {}) }, hostOverride);
  }
  if (invoke.kind === "system-actions") {
    return callHostTransport(
      "dllplugin_call",
      { plugin: SYSTEM_ACTIONS_PLUGIN, func: invoke.func, params: {} },
      hostOverride
    );
  }
  if (invoke.kind === "copy-command") {
    return { ok: false, error: t("cannotCancelDirectly", { cmd: invoke.command }) };
  }
  return { ok: false, error: t("unknownAction", { id: item.id }) };
}

/* ---------------- 合并取消 ---------------- */

/**
 * 「取消定时」：依次取消 ZTools 托管的定时计划（system_power_schedule cancel）与系统关机计划
 * （system_cancel_shutdown），两步都会执行并汇总真实结果；任一步失败都如实报失败，并说明另一步的结果。
 */
export async function cancelAllSchedules(
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<SystemActionResult> {
  const ztools = await cancelActivePowerSchedule(options);
  const sysRes = await callHostTransport<Record<string, unknown>>("system_cancel_shutdown", {}, options.hostOverride);

  let sysOk = false;
  let sysCanceled = false;
  let sysError = "";
  if (!sysRes.ok) {
    sysError = isHostMissing(sysRes.error, sysRes.errorCode)
      ? t("hostRequired")
      : resolveErrorMessage(sysRes, t("execFailed", { title: t("cancelSystemShutdownLabel") }));
  } else {
    const data = readRecord(sysRes.data);
    if (data.ok === false || data.success === false) {
      sysError = resolveErrorMessage(data, t("execFailed", { title: t("cancelSystemShutdownLabel") }));
    } else {
      sysOk = true;
      sysCanceled = data.noPendingShutdown !== true && data.alreadyCanceled !== true;
    }
  }

  const ztoolsCanceled = ztools.success && ztools.status?.canceled === true;
  const statusField = ztools.success && ztools.status ? { status: ztools.status } : {};

  if (!ztools.success && !sysOk) {
    if (ztools.message === t("hostRequired") && sysError === t("hostRequired")) {
      return { success: false, executed: false, message: t("hostRequired") };
    }
    return {
      success: false,
      executed: false,
      message: t("cancelBothFailed", { ztoolsError: ztools.message, systemError: sysError })
    };
  }
  if (!ztools.success) {
    return {
      success: false,
      executed: sysCanceled,
      message: t("cancelZtoolsFailed", {
        error: ztools.message,
        other: sysCanceled ? t("cancelPartSystemDone") : t("cancelPartSystemNone")
      })
    };
  }
  if (!sysOk) {
    return {
      success: false,
      executed: ztoolsCanceled,
      message: t("cancelSystemFailed", {
        error: sysError,
        other: ztoolsCanceled ? t("cancelPartZtoolsDone") : t("cancelPartZtoolsNone")
      }),
      ...statusField
    };
  }

  let message: string;
  if (ztoolsCanceled && sysCanceled) message = t("cancelAllBoth");
  else if (ztoolsCanceled) message = t("cancelAllZtoolsOnly");
  else if (sysCanceled) message = t("cancelAllSystemOnly");
  else message = t("cancelAllNone");
  return { success: true, executed: true, message, ...statusField };
}

/* ---------------- 执行 ---------------- */

/**
 * 执行系统操作。会结束会话、关闭程序或永久删除数据的操作（含定时关机、定时重启）必须先经用户确认，
 * 取消或没有确认框时不执行。设定任何定时计划前先查询当前计划：已有活动计划时必须确认替换（关机 / 重启
 * 的替换说明合并进同一个确认框），状态查询失败时照常继续，由后续调度如实报错。
 */
export async function executeSystemAction(
  itemOrId: SystemActionItem | string,
  options: { hostOverride?: Record<string, unknown>; now?: number } = {}
): Promise<SystemActionResult> {
  const item =
    typeof itemOrId === "string" ? SYSTEM_ACTIONS.find((a) => a.id === itemOrId) : itemOrId;
  if (!item || typeof item !== "object" || !item.invoke) {
    return { success: false, executed: false, message: t("unknownAction", { id: String(itemOrId || "") }) };
  }

  if (item.invoke.kind === "copy-command") {
    return {
      success: false,
      executed: false,
      message: t("cannotCancelDirectly", { cmd: item.invoke.command })
    };
  }

  if (item.invoke.kind === "cancel-all") {
    return cancelAllSchedules({ hostOverride: options.hostOverride });
  }

  if (item.invoke.kind === "execute-action" && item.invoke.actionKey === "volume-set") {
    if (!isValidVolume(item.invoke.params?.volume)) {
      return { success: false, executed: false, message: t("volumeRangeError") };
    }
  }

  const now = options.now ?? Date.now();
  const isScheduledPower = item.scheduledAction !== undefined || item.timeoutSeconds !== undefined;
  if (isScheduledPower) {
    if (
      typeof item.timeoutSeconds !== "number" ||
      !Number.isInteger(item.timeoutSeconds) ||
      item.timeoutSeconds < 1 ||
      item.timeoutSeconds > MAX_SCHEDULE_SECONDS
    ) {
      return { success: false, executed: false, message: t("countdownRangeError") };
    }
  }

  // 替换计划前确认：主进程是全局单计划互斥，新计划会直接清掉旧计划
  let replaceNotice: string | undefined;
  if (isScheduledPower) {
    const current = await fetchPowerScheduleStatus({ hostOverride: options.hostOverride });
    if (current.ok && current.active && current.task) {
      replaceNotice = buildReplaceNotice(current.task, item.title, now);
    }
  }

  const destructive =
    item.destructive === true || (item.scheduledAction !== undefined && isDestructivePowerAction(item.scheduledAction));
  if (destructive || replaceNotice) {
    let confirmTitle: string;
    let confirmMessage: string;
    let primaryTitle: string;
    if (destructive && isScheduledPower && item.scheduledAction) {
      confirmTitle = t("confirmScheduleTitle", { action: getPowerActionLabel(item.scheduledAction) });
      const base = buildScheduleConfirmMessage(item.scheduledAction, item.timeoutSeconds!, item.force === true, now);
      confirmMessage = replaceNotice ? `${replaceNotice}\n${base}` : base;
      primaryTitle = replaceNotice ? t("confirmReplaceBtn") : t("confirmScheduleBtn");
    } else if (destructive) {
      confirmTitle = item.title;
      confirmMessage = item.confirmationMessage ?? t("confirmGeneric", { title: item.title });
      primaryTitle = t("confirmBtn");
    } else {
      confirmTitle = t("confirmReplaceTitle");
      confirmMessage = replaceNotice!;
      primaryTitle = t("confirmReplaceBtn");
    }
    const confirmed = await confirmAlert({
      title: confirmTitle,
      message: confirmMessage,
      primaryAction: { title: primaryTitle, style: "destructive" },
      dismissAction: { title: t("cancelBtn") }
    });
    if (!confirmed) {
      return { success: false, executed: false, canceled: true, message: t("canceledResult") };
    }
  }

  const res = await callHost(item, options.hostOverride);
  if (!res.ok) {
    if (isHostMissing(res.error, res.errorCode)) {
      return { success: false, executed: false, message: t("hostRequired") };
    }
    const message = resolveErrorMessage(res, t("execFailed", { title: item.title }));
    return {
      success: false,
      executed: false,
      message
    };
  }

  const data = readRecord(res.data);
  if (data.ok === false || data.success === false) {
    const message = resolveErrorMessage(data, t("execFailed", { title: item.title }));
    return {
      success: false,
      executed: false,
      message
    };
  }

  if (isScheduledPower) {
    const status = parseScheduleStatusPayload(data);
    const targetMs = status.task?.executeAtMs ?? now + item.timeoutSeconds! * 1000;
    return {
      success: true,
      executed: true,
      message: t("scheduledMsg", { title: item.title }),
      detail: t("scheduledDetail", {
        day: formatDayPrefix(isDifferentCalendarDay(targetMs, now)),
        targetTime: formatClockTime(targetMs)
      }),
      status
    };
  }

  // 防止熄屏走共享会话：返回体不合法时如实报错，不按成功处理
  if (item.id === "toggle-caffeinate" && !parsePowerSessionPayload(data)) {
    return { success: false, executed: false, message: t("caffeinateInvalidStatus") };
  }

  const toggleStates = extractToggleStates(item, data);
  return {
    success: true,
    executed: true,
    message: describeSuccess(item, data),
    ...(toggleStates ? { toggleStates } : {})
  };
}

/* ---------------- 无界面直达命令 ---------------- */

/** no-view feature code 与列表操作 id 的对应关系（破坏性动作不做 no-view） */
export const QUICK_COMMAND_ACTIONS: Readonly<Record<string, string>> = Object.freeze({
  "sys-lock": "lock-screen",
  "sys-sleep": "sleep",
  "sys-dark-mode": "toggle-dark-mode",
  "sys-hidden-files": "toggle-hidden-files"
});

/** 执行无界面命令：成功返回结果文案，失败抛出带宿主原因的 Error */
export async function runQuickCommand(
  featureCode: string,
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<string> {
  const actionId = QUICK_COMMAND_ACTIONS[featureCode];
  if (!actionId) throw new Error(t("unknownAction", { id: featureCode }));
  const res = await executeSystemAction(actionId, options);
  if (!res.success) throw new Error(res.message);
  return res.message;
}
