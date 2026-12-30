/**
 * 定时电源调度逻辑（主进程 system_power_schedule 托管）
 * 支持关机、锁屏、睡眠、休眠、重启五类动作的自定义倒计时（1s~24h）与指定时刻（24 小时制），
 * 退出插件后仍由主进程继续倒计时，并支持实时查询剩余时间与一键取消。
 */

import { Icon } from "@ztools/declarative-ui";
import { callHostTransport } from "./native-ipc.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";
import {
  ZH_ACTION_KEYWORD_PATTERNS,
  ZH_CLOCK_FULLWIDTH_COLON_REGEX,
  ZH_CONNECTOR_WORD_REGEX,
  ZH_COUNTDOWN_UNIT_REGEX,
  ZH_HOURS_UNIT_REGEX,
  ZH_LEADING_PREFIX_REGEX,
  ZH_MINUTES_UNIT_REGEX,
  ZH_TRAILING_SUFFIX_REGEX,
  looksLikeClockText,
  normalizeZhCountdownText,
  parseZhClockParts,
  type ScheduledPowerActionKey
} from "./system-actions.zh-data.js";

export { looksLikeClockText };

export type ScheduledPowerAction = ScheduledPowerActionKey;
export type ScheduleTimeMode = "countdown" | "clock";

export interface PowerScheduleTask {
  id: number;
  action: ScheduledPowerAction;
  force: boolean;
  delaySeconds: number;
  scheduledAtMs: number;
  executeAtMs: number;
  remainingMs: number;
  backend: "host-timer";
  /** 设定时的定时方式（宿主回显，缺省视为倒计时） */
  timeMode: ScheduleTimeMode;
}

export interface PowerScheduleFailure {
  action: ScheduledPowerAction;
  message: string;
  occurredAtMs: number;
}

export interface PowerScheduleStatus {
  ok: boolean;
  active: boolean;
  task: PowerScheduleTask | null;
  canceled?: boolean;
  lastError: PowerScheduleFailure | null;
  error?: string;
}

export interface ParsedTimeInput {
  mode: ScheduleTimeMode;
  seconds: number;
  targetMs: number;
  isTomorrow: boolean;
  clockLabel?: string;
}

export interface ParsedQuickScheduleQuery {
  action: ScheduledPowerAction | null;
  time: ParsedTimeInput;
}

/** 宿主 system_power_schedule 允许的最长倒计时（秒，24 小时） */
export const MAX_SHUTDOWN_SECONDS = 86_400;
export const MAX_SCHEDULE_SECONDS = MAX_SHUTDOWN_SECONDS;
/** 自定义定时允许的最大分钟数（24 小时） */
export const MAX_SHUTDOWN_MINUTES = 1_440;

export const SCHEDULED_ACTIONS_ORDER: readonly ScheduledPowerAction[] = [
  "shutdown",
  "lock",
  "sleep",
  "hibernate",
  "restart"
];

export function isDestructivePowerAction(action: ScheduledPowerAction): boolean {
  return action === "shutdown" || action === "restart";
}

export function getPowerActionIcon(action: ScheduledPowerAction): Icon {
  switch (action) {
    case "shutdown":
      return Icon.Power;
    case "restart":
      return Icon.RotateClockwise;
    case "lock":
      return Icon.Lock;
    case "sleep":
      return Icon.Moon;
    case "hibernate":
      return Icon.HardDrive;
  }
}

export function getPowerActionLabel(action: ScheduledPowerAction): string {
  switch (action) {
    case "shutdown":
      return t("actionNameShutdown");
    case "restart":
      return t("actionNameRestart");
    case "lock":
      return t("actionNameLock");
    case "sleep":
      return t("actionNameSleep");
    case "hibernate":
      return t("actionNameHibernate");
  }
}

/** 返回可在命令提示符运行的等价定时关机/重启命令（其余动作无等价 CLI） */
export function getPowerScheduleCliCommand(
  action: ScheduledPowerAction,
  seconds: number,
  force: boolean = false
): string | undefined {
  if (action !== "shutdown" && action !== "restart") return undefined;
  const finite = Number.isFinite(seconds) ? seconds : 0;
  const safeSeconds = Math.min(MAX_SCHEDULE_SECONDS, Math.max(0, Math.floor(finite)));
  const flag = action === "restart" ? "/r" : "/s";
  return `shutdown.exe ${flag}${force ? " /f" : ""} /t ${safeSeconds}`;
}

/** 格式化倒计时剩余时间（HH:mm:ss） */
export function formatRemainingTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00:00";
  const whole = Math.ceil(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${h.toString().padStart(2, "0")}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

/** 格式化自然时长文案（如 "45 分钟"、"1 小时 30 分钟"、"90 秒"） */
export function formatDurationLabel(seconds: number): string {
  const safe = Math.max(1, Math.round(seconds));
  if (safe < 60) {
    return t("unitSeconds", { count: safe });
  }
  const hours = Math.floor(safe / 3600);
  const remAfterHours = safe % 3600;
  const minutes = Math.floor(remAfterHours / 60);
  const secs = remAfterHours % 60;
  if (hours > 0 && minutes === 0 && secs === 0) {
    return t("unitHours", { count: hours });
  }
  if (hours > 0 && secs === 0) {
    return t("unitHoursMinutes", { hours, minutes });
  }
  if (hours === 0 && secs === 0) {
    return t("unitMinutes", { count: minutes });
  }
  if (hours === 0) {
    return t("unitMinutesSeconds", { minutes, seconds: secs });
  }
  return t("unitHoursMinutes", { hours, minutes: Math.max(1, minutes) });
}

export function formatClockTime(timestampMs: number): string {
  const target = new Date(timestampMs);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(target.getHours())}:${pad(target.getMinutes())}:${pad(target.getSeconds())}`;
}

export function isDifferentCalendarDay(targetMs: number, now: number = Date.now()): boolean {
  const a = new Date(now);
  const b = new Date(targetMs);
  return a.getFullYear() !== b.getFullYear() || a.getMonth() !== b.getMonth() || a.getDate() !== b.getDate();
}

export function formatDayPrefix(isTomorrow: boolean): string {
  return isTomorrow ? t("dayTomorrow") : t("dayToday");
}

/** 时刻的 HH:mm 形式（用于表单初始值与计划描述） */
export function formatClockShort(timestampMs: number): string {
  return formatClockTime(timestampMs).slice(0, 5);
}

/** 计划的简短描述，如「今日 23:30 关机」 */
export function describeScheduleTask(task: Pick<PowerScheduleTask, "action" | "executeAtMs">, now: number = Date.now()): string {
  return t("taskLabel", {
    day: formatDayPrefix(isDifferentCalendarDay(task.executeAtMs, now)),
    targetTime: formatClockShort(task.executeAtMs),
    action: getPowerActionLabel(task.action)
  });
}

/**
 * 解析倒计时字符串：支持纯数字（默认分钟）、s/秒、m/分/分钟、h/小时 及组合（如 1h30m、1小时30分、1.5h）
 */
export function parseCountdownSeconds(input: string): number | null {
  if (typeof input !== "string") return null;
  // 先把中文口语（半小时、一个半小时、十分钟等）规整为数字 + 单位
  const normalized = normalizeZhCountdownText(input.trim().toLowerCase().replace(/\s+/g, ""));
  if (!normalized) return null;

  if (/^\d+(?:\.\d+)?$/.test(normalized)) {
    const minutes = Number(normalized);
    if (!Number.isFinite(minutes) || minutes <= 0) return null;
    const seconds = Math.round(minutes * 60);
    return seconds >= 1 && seconds <= MAX_SCHEDULE_SECONDS ? seconds : null;
  }

  const unitRe = new RegExp(ZH_COUNTDOWN_UNIT_REGEX.source, "gi");
  let totalSeconds = 0;
  let matchedLen = 0;
  const seenUnits = new Set<"h" | "m" | "s">();
  for (const match of normalized.matchAll(unitRe)) {
    const matchIndex = match.index ?? -1;
    if (matchIndex !== matchedLen) return null;
    matchedLen = matchIndex + match[0].length;
    const num = Number(match[1]);
    if (!Number.isFinite(num) || num < 0) return null;
    const unit = match[2].toLowerCase();
    if (ZH_HOURS_UNIT_REGEX.test(unit)) {
      if (seenUnits.has("h")) return null;
      seenUnits.add("h");
      totalSeconds += num * 3600;
    } else if (ZH_MINUTES_UNIT_REGEX.test(unit)) {
      if (seenUnits.has("m")) return null;
      seenUnits.add("m");
      totalSeconds += num * 60;
    } else {
      if (seenUnits.has("s")) return null;
      seenUnits.add("s");
      totalSeconds += num;
    }
  }

  if (matchedLen !== normalized.length || seenUnits.size === 0) return null;
  const rounded = Math.round(totalSeconds);
  if (!Number.isInteger(rounded) || rounded < 1 || rounded > MAX_SCHEDULE_SECONDS) return null;
  return rounded;
}

/**
 * 解析指定时刻（24 小时制）：支持 23:30、23:30:15、23：30、23点30分、23点30、23点，
 * 以及中文口语 11点半、晚上11点、下午3点、凌晨1点、明天8点、明晚10点 等。
 * 未写日期时若目标时刻 <= 当前时刻，自动顺延至明日同一时刻；写明“明天”时强制安排到次日，超过 24 小时上限返回 null
 */
export function parseClockTime(input: string, now: number = Date.now()): ParsedTimeInput | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().replace(ZH_CLOCK_FULLWIDTH_COLON_REGEX, ":");
  if (!trimmed) return null;

  let hours: number;
  let minutes: number;
  let seconds = 0;
  let forceTomorrow = false;

  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (colonMatch) {
    hours = Number(colonMatch[1]);
    minutes = Number(colonMatch[2]);
    seconds = colonMatch[3] !== undefined ? Number(colonMatch[3]) : 0;
  } else {
    const zhParts = parseZhClockParts(trimmed);
    if (!zhParts) return null;
    hours = zhParts.hours;
    minutes = zhParts.minutes;
    seconds = zhParts.seconds;
    forceTomorrow = zhParts.forceTomorrow;
  }

  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    !Number.isInteger(seconds) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    return null;
  }

  const target = new Date(now);
  target.setHours(hours, minutes, seconds, 0);
  let isTomorrow = false;
  if (forceTomorrow || target.getTime() <= now) {
    target.setDate(target.getDate() + 1);
    isTomorrow = true;
  }
  const delaySeconds = Math.ceil((target.getTime() - now) / 1000);
  if (delaySeconds < 1 || delaySeconds > MAX_SCHEDULE_SECONDS) return null;

  const pad = (n: number) => n.toString().padStart(2, "0");
  const clockLabel = seconds > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(hours)}:${pad(minutes)}`;

  return {
    mode: "clock",
    seconds: delaySeconds,
    targetMs: target.getTime(),
    isTomorrow,
    clockLabel
  };
}

export function parseTimeInput(mode: ScheduleTimeMode, raw: string, now: number = Date.now()): ParsedTimeInput | null {
  if (mode === "clock") {
    return parseClockTime(raw, now);
  }
  const seconds = parseCountdownSeconds(raw);
  if (seconds === null) return null;
  const targetMs = now + seconds * 1000;
  return {
    mode: "countdown",
    seconds,
    targetMs,
    isTomorrow: isDifferentCalendarDay(targetMs, now)
  };
}

/**
 * 解析搜索框自然定时查询，支持：
 * - 纯时间：45、30m、90s、1h30m、23:30、23点30分（action 为 null，后续按 5 类电源动作展开）
 * - 带动作：45 锁屏、锁屏 30m、23:30 睡眠、关机 1h30m、重启 23点、lock 15m、hibernate 60
 */
export function parseQuickScheduleQuery(query: string, now: number = Date.now()): ParsedQuickScheduleQuery | null {
  if (typeof query !== "string") return null;
  const trimmed = query.trim();
  if (!trimmed) return null;

  let detectedAction: ScheduledPowerAction | null = null;
  let remaining = trimmed;

  for (const entry of ZH_ACTION_KEYWORD_PATTERNS) {
    const match = remaining.match(entry.regex);
    if (match) {
      detectedAction = entry.action;
      remaining = `${remaining.slice(0, match.index ?? 0)} ${remaining.slice((match.index ?? 0) + match[0].length)}`;
      break;
    }
  }

  // 先去掉连接词并裁剪空白，再去掉前缀（在 / 于）与后缀（后 / 之后），保证“半小时后 休眠”之类也能识别
  const cleanedTime = remaining
    .replace(ZH_CONNECTOR_WORD_REGEX, " ")
    .trim()
    .replace(ZH_LEADING_PREFIX_REGEX, "")
    .replace(ZH_TRAILING_SUFFIX_REGEX, "")
    .trim();

  if (!cleanedTime) return null;

  const clock = parseClockTime(cleanedTime, now);
  if (clock) {
    return { action: detectedAction, time: clock };
  }

  const countdownSeconds = parseCountdownSeconds(cleanedTime);
  if (countdownSeconds !== null) {
    const targetMs = now + countdownSeconds * 1000;
    return {
      action: detectedAction,
      time: {
        mode: "countdown",
        seconds: countdownSeconds,
        targetMs,
        isTomorrow: isDifferentCalendarDay(targetMs, now)
      }
    };
  }

  return null;
}

export function buildScheduleConfirmMessage(
  action: ScheduledPowerAction,
  seconds: number,
  force: boolean = false,
  now: number = Date.now()
): string {
  const targetMs = now + seconds * 1000;
  const params = {
    action: getPowerActionLabel(action),
    duration: formatDurationLabel(seconds),
    day: formatDayPrefix(isDifferentCalendarDay(targetMs, now)),
    targetTime: formatClockTime(targetMs)
  };
  const base = force ? t("confirmScheduleForceMessage", params) : t("confirmScheduleMessage", params);
  // 宿主仅对超过 90 秒的关机 / 重启计划在执行前 60 秒发系统通知（契约 C2），文案如实区分
  const notice = seconds > 90 ? t("confirmPreNotice") : "";
  return `${base}${t("confirmKeepRunning")}${notice}`;
}

/** 已有活动计划时的替换说明，如「当前已有『今日 23:30 关机』，将替换为『15 分钟后锁屏』」 */
export function buildReplaceNotice(current: PowerScheduleTask, nextTitle: string, now: number = Date.now()): string {
  return t("replaceNotice", { current: describeScheduleTask(current, now), next: nextTitle });
}

function isHostUnavailableCode(error?: string, errorCode?: string): boolean {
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

export function parseScheduleStatusPayload(raw: unknown): PowerScheduleStatus {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawTask = data.task && typeof data.task === "object" && !Array.isArray(data.task)
    ? (data.task as Record<string, unknown>)
    : null;
  const task: PowerScheduleTask | null = rawTask
    ? {
        id: Number(rawTask.id ?? 0),
        action: rawTask.action as ScheduledPowerAction,
        force: rawTask.force === true,
        delaySeconds: Number(rawTask.delaySeconds ?? 0),
        scheduledAtMs: Number(rawTask.scheduledAtMs ?? 0),
        executeAtMs: Number(rawTask.executeAtMs ?? 0),
        remainingMs: Math.max(0, Number(rawTask.remainingMs ?? 0)),
        backend: "host-timer",
        timeMode: rawTask.timeMode === "clock" ? "clock" : "countdown"
      }
    : null;
  const rawLastError =
    data.lastError && typeof data.lastError === "object" && !Array.isArray(data.lastError)
      ? (data.lastError as Record<string, unknown>)
      : null;
  const lastError: PowerScheduleFailure | null = rawLastError
    ? {
        action: rawLastError.action as ScheduledPowerAction,
        message: String(rawLastError.message ?? ""),
        occurredAtMs: Number(rawLastError.occurredAtMs ?? 0)
      }
    : null;

  return {
    ok: true,
    active: data.active === true && task !== null,
    task,
    ...(typeof data.canceled === "boolean" ? { canceled: data.canceled } : {}),
    lastError
  };
}

/** 查询主进程当前活跃的定时电源计划 */
export async function fetchPowerScheduleStatus(
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<PowerScheduleStatus> {
  const res = await callHostTransport<Record<string, unknown>>(
    "system_power_schedule",
    { op: "status" },
    options.hostOverride
  );
  if (!res.ok) {
    return {
      ok: false,
      active: false,
      task: null,
      lastError: null,
      error: isHostUnavailableCode(res.error, res.errorCode)
        ? t("hostRequired")
        : resolveErrorMessage(res, t("hostRequired"))
    };
  }
  return parseScheduleStatusPayload(res.data);
}

/** 取消主进程当前活跃的定时电源计划 */
export async function cancelActivePowerSchedule(
  options: { hostOverride?: Record<string, unknown> } = {}
): Promise<{ success: boolean; executed: boolean; message: string; status?: PowerScheduleStatus }> {
  const res = await callHostTransport<Record<string, unknown>>(
    "system_power_schedule",
    { op: "cancel" },
    options.hostOverride
  );
  if (!res.ok) {
    return {
      success: false,
      executed: false,
      message: isHostUnavailableCode(res.error, res.errorCode)
        ? t("hostRequired")
        : resolveErrorMessage(res, t("execFailed", { title: t("cancelActivePlanAction") }))
    };
  }
  const status = parseScheduleStatusPayload(res.data);
  return {
    success: true,
    executed: true,
    message: status.canceled ? t("cancelActiveSuccessMsg") : t("cancelActiveNoneMsg"),
    status
  };
}

/** 延后的固定时长（秒） */
export const POSTPONE_SECONDS = 600;

/**
 * 把活动计划延后 10 分钟：按剩余时间 + 600 秒重新调度，保持原动作、force 与 timeMode。
 * 延后本身就是对同一计划的调整，不再弹替换确认；超过 24 小时上限时如实报错，不调用宿主。
 */
export async function postponeActivePowerSchedule(
  task: PowerScheduleTask,
  options: { hostOverride?: Record<string, unknown>; now?: number } = {}
): Promise<{ success: boolean; executed: boolean; message: string; detail?: string; status?: PowerScheduleStatus }> {
  const now = options.now ?? Date.now();
  const remainingSec = Math.max(0, Math.ceil((task.executeAtMs - now) / 1000));
  const delaySeconds = remainingSec + POSTPONE_SECONDS;
  if (!Number.isFinite(delaySeconds) || delaySeconds > MAX_SCHEDULE_SECONDS) {
    return { success: false, executed: false, message: t("postponeOverLimit") };
  }
  const params: Record<string, unknown> = {
    op: "schedule",
    action: task.action,
    delaySeconds,
    ...(isDestructivePowerAction(task.action) && task.force ? { force: true } : {}),
    timeMode: task.timeMode === "clock" ? "clock" : "countdown"
  };
  const res = await callHostTransport<Record<string, unknown>>("system_power_schedule", params, options.hostOverride);
  if (!res.ok) {
    return {
      success: false,
      executed: false,
      message: isHostUnavailableCode(res.error, res.errorCode)
        ? t("hostRequired")
        : resolveErrorMessage(res, t("execFailed", { title: t("postponeAction") }))
    };
  }
  const data = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : {};
  if (data.ok === false || data.success === false) {
    return { success: false, executed: false, message: resolveErrorMessage(data, t("execFailed", { title: t("postponeAction") })) };
  }
  const status = parseScheduleStatusPayload(data);
  const executeAtMs = status.task?.executeAtMs ?? now + delaySeconds * 1000;
  return {
    success: true,
    executed: true,
    message: t("postponeSuccess", { task: describeScheduleTask({ action: task.action, executeAtMs }, now) }),
    detail: t("scheduledDetail", {
      day: formatDayPrefix(isDifferentCalendarDay(executeAtMs, now)),
      targetTime: formatClockTime(executeAtMs)
    }),
    status
  };
}
