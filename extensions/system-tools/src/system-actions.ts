/**
 * Windows 系统操作集合
 * 只收录客户端确实能执行的操作：电源与会话、定时关机、系统声音、隐藏文件、回收站、防止熄屏。
 * 每项写明调用的客户端接口，执行结果以客户端的返回为准，失败如实报错。
 */

import { Icon, confirmAlert } from "@ztools/declarative-ui";
import { callHostTransport } from "./native-ipc.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";
import { SYSTEM_ACTION_ZH_KEYWORDS, buildScheduledShutdownZhKeywords } from "./system-actions.zh-data.js";

export type SystemCategory = "power" | "schedule" | "audio" | "maintenance";

/** 客户端执行方式：直接调用宿主方法 / 交给宿主内置系统操作处理器 / 走 system_execute_action / 复制命令由用户手动运行 */
export type SystemActionInvoke =
  | { kind: "method"; method: string; params: Record<string, unknown> }
  | { kind: "system-actions"; func: string }
  | { kind: "execute-action"; actionKey: string }
  | { kind: "copy-command"; command: string };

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
  readonly timeoutSeconds?: number;
  readonly equivalentCommand?: string;
  keywords?: string[];
  invoke: SystemActionInvoke;
}

export interface SystemActionResult {
  success: boolean;
  executed: boolean;
  canceled?: boolean;
  message: string;
  detail?: string;
}

export const SYSTEM_ACTIONS_PLUGIN = "SystemActionsPlugin";
export const CANCEL_SHUTDOWN_COMMAND = "shutdown.exe /a";
/** 客户端 system_shutdown 允许的最长倒计时（秒，24 小时） */
export const MAX_SHUTDOWN_SECONDS = 86_400;
/** 自定义定时关机允许的最大分钟数（24 小时） */
export const MAX_SHUTDOWN_MINUTES = 1_440;

const PRESET_SHUTDOWN_MINUTES = new Set<number>([10, 30, 60, 120]);
const CUSTOM_SHUTDOWN_RE =
  /^(?:(?:(?:定时关机|倒计时关机|自动关机|延迟关机|延时关机|关机)\s*)|(?:(?:shutdown(?:\s+timer)?|timer|schedule(?:\s+shutdown)?|power\s*off)\s+))?(\d+)(?:\s*(?:m|min|mins|minute|minutes|分|分钟)(?:\s*(?:后|后关机|关机|later)?)?|\s*(?:后关机|关机))?$/i;

export function getHostRequiredMessage(): string {
  return t("hostRequired");
}

/** 返回可在命令提示符运行的等价定时关机命令 */
export function getShutdownCliCommand(seconds: number): string {
  const finite = Number.isFinite(seconds) ? seconds : 0;
  const safeSeconds = Math.min(MAX_SHUTDOWN_SECONDS, Math.max(0, Math.floor(finite)));
  return `shutdown.exe /s /t ${safeSeconds}`;
}

/** 计算倒计时结束时的预计时刻（HH:mm:ss） */
export function calculateTargetTime(seconds: number, now: number = Date.now()): string {
  const target = new Date(now + seconds * 1000);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(target.getHours())}:${pad(target.getMinutes())}:${pad(target.getSeconds())}`;
}

/** 生成含预计关机时刻与取消命令的确认提示文案 */
export function formatShutdownConfirmMessage(seconds: number, now: number = Date.now()): string {
  return t("shutdownConfirmMessage", {
    minutes: Math.max(1, Math.round(seconds / 60)),
    targetTime: calculateTargetTime(seconds, now),
    cmd: CANCEL_SHUTDOWN_COMMAND
  });
}

function formatDurationLabel(minutes: number): string {
  return minutes > 0 && minutes % 60 === 0
    ? t("unitHours", { count: minutes / 60 })
    : t("unitMinutes", { count: minutes });
}

/** 构造预设或自定义倒计时关机操作项 */
export function createScheduledShutdownAction(minutes: number, id?: string): SystemActionItem {
  const actionId = id ?? `shutdown-${minutes}m`;
  const seconds = minutes * 60;
  const zhKeywords = SYSTEM_ACTION_ZH_KEYWORDS[actionId] ?? [];
  return {
    id: actionId,
    category: "schedule",
    icon: Icon.Clock,
    destructive: true,
    timeoutSeconds: seconds,
    equivalentCommand: getShutdownCliCommand(seconds),
    keywords: [
      "shutdown",
      "timer",
      "schedule",
      "auto shutdown",
      "delayed shutdown",
      `${minutes}m`,
      `${minutes}min`,
      ...buildScheduledShutdownZhKeywords(minutes),
      ...zhKeywords
    ],
    invoke: { kind: "method", method: "system_shutdown", params: { force: false, timeout: seconds } },
    get title() {
      return t("shutdownAfterTitle", { label: formatDurationLabel(minutes) });
    },
    get description() {
      return t("shutdownAfterDesc", { seconds });
    },
    get confirmationMessage() {
      return formatShutdownConfirmMessage(seconds);
    }
  };
}

/** 解析用户输入的自定义定时关机分钟数（支持 45、45m、45分钟、定时关机 45，限定 1..1440） */
export function parseCustomShutdownMinutes(query: string): number | null {
  if (typeof query !== "string") return null;
  const trimmed = query.trim();
  if (!trimmed) return null;
  const match = trimmed.match(CUSTOM_SHUTDOWN_RE);
  if (!match) return null;
  const minutes = Number(match[1]);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_SHUTDOWN_MINUTES) {
    return null;
  }
  return minutes;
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
  const item: SystemActionItem = {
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
  return item;
}

export const SYSTEM_ACTIONS: readonly SystemActionItem[] = Object.freeze([
  createSystemAction({
    id: "lock-screen",
    titleKey: "itemTitleLockScreen",
    descKey: "itemDescLockScreen",
    category: "power",
    icon: Icon.Lock,
    keywords: ["lock"],
    invoke: { kind: "method", method: "system_lock", params: {} }
  }),
  createSystemAction({
    id: "sleep",
    titleKey: "itemTitleSleep",
    descKey: "itemDescSleep",
    category: "power",
    icon: Icon.Moon,
    keywords: ["sleep", "suspend"],
    invoke: { kind: "method", method: "system_sleep", params: {} }
  }),
  createSystemAction({
    id: "hibernate",
    titleKey: "itemTitleHibernate",
    descKey: "itemDescHibernate",
    category: "power",
    icon: Icon.Power,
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
    keywords: ["shutdown", "power off"],
    invoke: { kind: "method", method: "system_shutdown", params: { force: false, timeout: 0 } }
  }),
  createSystemAction({
    id: "log-out",
    titleKey: "itemTitleLogOut",
    descKey: "itemDescLogOut",
    category: "power",
    icon: Icon.Circle,
    destructive: true,
    confirmKey: "confirmLogOut",
    keywords: ["logout", "sign out"],
    invoke: { kind: "method", method: "system_logout", params: { force: false } }
  }),
  createScheduledShutdownAction(10),
  createScheduledShutdownAction(30),
  createScheduledShutdownAction(60),
  createScheduledShutdownAction(120),
  createSystemAction({
    id: "cancel-shutdown",
    titleKey: "itemTitleCancelShutdown",
    descKey: "itemDescCancelShutdown",
    descParams: { cmd: CANCEL_SHUTDOWN_COMMAND },
    category: "schedule",
    icon: Icon.XMarkCircle,
    equivalentCommand: CANCEL_SHUTDOWN_COMMAND,
    keywords: ["cancel shutdown", "abort shutdown", "stop shutdown", "shutdown /a", CANCEL_SHUTDOWN_COMMAND],
    invoke: { kind: "method", method: "system_cancel_shutdown", params: {} }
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
    id: "toggle-hidden-files",
    titleKey: "itemTitleToggleHiddenFiles",
    descKey: "itemDescToggleHiddenFiles",
    category: "maintenance",
    icon: Icon.Folder,
    keywords: ["hidden files"],
    invoke: { kind: "system-actions", func: "toggleHiddenFiles" }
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
  }),
  createSystemAction({
    id: "toggle-caffeinate",
    titleKey: "itemTitleToggleCaffeinate",
    descKey: "itemDescToggleCaffeinate",
    category: "maintenance",
    icon: Icon.Bolt,
    keywords: ["caffeinate", "keep awake", "prevent sleep"],
    invoke: { kind: "execute-action", actionKey: "toggle-caffeinate" }
  }),
  createSystemAction({
    id: "toggle-dark-mode",
    titleKey: "itemTitleToggleDarkMode",
    descKey: "itemDescToggleDarkMode",
    category: "maintenance",
    icon: Icon.Moon,
    platforms: ["windows", "macos"],
    keywords: ["dark mode", "light mode", "appearance", "theme", "toggle dark mode"],
    invoke: { kind: "method", method: "system_toggle_dark_mode", params: {} }
  })
]);

/**
 * 按关键字与分类过滤；在全部或定时关机分类下输入非预设分钟数时，自动在顶部生成自定义定时关机项
 */
export function filterSystemActions(
  query: string,
  category?: string | readonly SystemCategory[]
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

  const includesSchedule =
    !category ||
    category === "all" ||
    category === "schedule" ||
    (Array.isArray(category) && category.includes("schedule"));
  if (includesSchedule) {
    const customMinutes = parseCustomShutdownMinutes(query);
    if (customMinutes !== null && !PRESET_SHUTDOWN_MINUTES.has(customMinutes)) {
      return [createScheduledShutdownAction(customMinutes, `shutdown-custom-${customMinutes}m`), ...matched];
    }
  }
  return matched;
}

function isHostMissing(error: string | undefined): boolean {
  return typeof error === "string" && (error === "NO_WINDOW_ENV" || error.startsWith("METHOD_NOT_AVAILABLE"));
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** 宿主执行成功后的提示文字：有状态的操作按宿主返回的状态写，不能猜 */
function describeSuccess(item: SystemActionItem, data: Record<string, unknown>): string {
  switch (item.id) {
    case "hibernate":
      return t("successHibernate");
    case "cancel-shutdown":
      if (data.noPendingShutdown === true || data.alreadyCanceled === true) {
        return t("successCancelShutdownNone");
      }
      return t("successCancelShutdown");
    case "toggle-dark-mode": {
      const darkFlag =
        typeof data.darkMode === "boolean"
          ? data.darkMode
          : typeof data.isDark === "boolean"
            ? data.isDark
            : typeof data.dark === "boolean"
              ? data.dark
              : typeof data.theme === "string"
                ? data.theme.toLowerCase() === "dark"
                  ? true
                  : data.theme.toLowerCase() === "light"
                    ? false
                    : undefined
                : undefined;
      if (darkFlag === true) return t("successDarkModeOn");
      if (darkFlag === false) return t("successDarkModeOff");
      return t("successDarkModeToggled");
    }
    case "toggle-hidden-files":
      if (typeof data.showHiddenFiles !== "boolean") return t("successHiddenToggled");
      return data.showHiddenFiles ? t("successHiddenShown") : t("successHiddenHidden");
    case "empty-trash":
      return data.alreadyEmpty === true ? t("successTrashAlreadyEmpty") : t("successTrashEmptied");
    case "toggle-caffeinate": {
      const state = readRecord(data.state);
      if (typeof state.caffeinated !== "boolean") return t("successCaffeinateToggled");
      return state.caffeinated ? t("successCaffeinateOn") : t("successCaffeinateOff");
    }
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
    default:
      return t("successExecuted", { title: item.title });
  }
}

async function callHost(
  item: SystemActionItem,
  hostOverride?: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const invoke = item.invoke;
  if (invoke.kind === "method") {
    return callHostTransport(invoke.method, invoke.params, hostOverride);
  }
  if (invoke.kind === "execute-action") {
    return callHostTransport("system_execute_action", { actionKey: invoke.actionKey }, hostOverride);
  }
  if (invoke.kind === "system-actions") {
    return callHostTransport(
      "dllplugin_call",
      { plugin: SYSTEM_ACTIONS_PLUGIN, func: invoke.func, params: {} },
      hostOverride
    );
  }
  return { ok: false, error: t("cannotCancelDirectly", { cmd: invoke.command }) };
}

/**
 * 执行系统操作。会结束会话、关闭程序或永久删除数据的操作必须先经用户确认，取消或没有确认框时不执行。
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

  const isScheduledShutdown = item.timeoutSeconds !== undefined;
  if (isScheduledShutdown) {
    if (
      !Number.isInteger(item.timeoutSeconds) ||
      item.timeoutSeconds < 1 ||
      item.timeoutSeconds > MAX_SHUTDOWN_SECONDS
    ) {
      return { success: false, executed: false, message: t("countdownRangeError") };
    }
  }

  if (item.destructive || isScheduledShutdown) {
    const confirmMessage = isScheduledShutdown
      ? formatShutdownConfirmMessage(item.timeoutSeconds!, options.now)
      : (item.confirmationMessage ?? t("confirmGeneric", { title: item.title }));
    const confirmed = await confirmAlert({
      title: item.title,
      message: confirmMessage,
      primaryAction: { title: t("confirmBtn"), style: "destructive" },
      dismissAction: { title: t("cancelBtn") }
    });
    if (!confirmed) {
      return { success: false, executed: false, canceled: true, message: t("canceledResult") };
    }
  }

  const res = await callHost(item, options.hostOverride);
  if (!res.ok) {
    if (isHostMissing(res.error)) {
      return { success: false, executed: false, message: t("hostRequired") };
    }
    const message = resolveErrorMessage(res, t("execFailed", { title: item.title }));
    return {
      success: false,
      executed: false,
      message,
      ...(isScheduledShutdown ? { detail: t("existingPlanHint", { cmd: CANCEL_SHUTDOWN_COMMAND }) } : {})
    };
  }
  const data = readRecord(res.data);
  if (data.ok === false || data.success === false) {
    const message = resolveErrorMessage(data, t("execFailed", { title: item.title }));
    return {
      success: false,
      executed: false,
      message,
      ...(isScheduledShutdown ? { detail: t("existingPlanHint", { cmd: CANCEL_SHUTDOWN_COMMAND }) } : {})
    };
  }
  if (isScheduledShutdown) {
    return {
      success: true,
      executed: true,
      message: t("scheduledMsg", { title: item.title }),
      detail: t("scheduledDetail", {
        targetTime: calculateTargetTime(item.timeoutSeconds!, options.now),
        cmd: CANCEL_SHUTDOWN_COMMAND
      })
    };
  }
  return { success: true, executed: true, message: describeSuccess(item, data) };
}
