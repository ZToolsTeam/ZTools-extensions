import { t } from "./i18n.js";

export type RecurrencePreset = "none" | "DAILY" | "WEEKDAYS" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface QuickEventDraft {
  readonly title: string;
  readonly date: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly isAllDay: boolean;
  readonly conferenceUrl?: string;
  readonly rrule?: string;
}

const DAY_MS = 24 * 3600 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatClockLocal(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * 计算新建表单默认起止时间：当前时间的下一个半点起，持续 1 小时。
 */
export function getNextHalfHourSlot(now = Date.now()): { date: string; startTime: string; endTime: string } {
  const base = new Date(now);
  base.setSeconds(0, 0);
  const mins = base.getMinutes();
  const addMins = mins < 30 ? 30 - mins : 60 - mins;
  const start = new Date(base.getTime() + addMins * 60_000);
  const end = new Date(start.getTime() + 60 * 60_000);
  const startDate = formatDateLocal(start);
  const endDate = formatDateLocal(end);
  return {
    date: startDate,
    startTime: formatClockLocal(start),
    endTime: startDate === endDate ? formatClockLocal(end) : `${endDate} ${formatClockLocal(end)}`
  };
}

// ---------------------------------------------------------------------------
// 会议平台识别与提取
// ---------------------------------------------------------------------------

const MEETING_PLATFORMS: ReadonlyArray<{
  readonly domains: readonly string[];
  readonly labelKey: "platformTencent" | "platformFeishu" | "platformDingtalk" | "platformZoom" | "platformTeams" | "platformGoogle" | "platformWebex";
  readonly path?: RegExp;
}> = [
  { domains: ["meeting.tencent.com", "voovmeeting.com"], labelKey: "platformTencent" },
  { domains: ["vc.feishu.cn", "meetings.feishu.cn", "vc.larksuite.com"], labelKey: "platformFeishu" },
  { domains: ["meeting.dingtalk.com"], labelKey: "platformDingtalk" },
  { domains: ["zoom.us", "zoom.com", "zoom.com.cn"], labelKey: "platformZoom", path: /^\/(?:j|my|s|w|wc)\/[^/]/i },
  { domains: ["teams.microsoft.com", "teams.live.com"], labelKey: "platformTeams" },
  { domains: ["meet.google.com"], labelKey: "platformGoogle", path: /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/i },
  { domains: ["webex.com"], labelKey: "platformWebex" }
];

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>()[\]{}（）【】「」『』《》，。；：！？、]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?*_~`'"]+$/;

export function detectMeetingPlatform(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase();
  for (const p of MEETING_PLATFORMS) {
    if (!p.domains.some((d) => host === d || host.endsWith(`.${d}`))) continue;
    if (p.path ? !p.path.test(parsed.pathname) : parsed.pathname.length <= 1) continue;
    return t(p.labelKey);
  }
  return null;
}

/** 从文本（备注/地点）中提取已知主流视频会议链接（忽略普通网页链接） */
export function extractKnownMeetingUrl(text?: string): string | undefined {
  if (!text) return undefined;
  const matches = text.match(URL_IN_TEXT_RE);
  if (!matches) return undefined;
  for (const raw of matches) {
    const clean = raw.replace(TRAILING_PUNCT_RE, "");
    if (detectMeetingPlatform(clean)) return clean;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 重复日程 RRULE 编解码与展示
// ---------------------------------------------------------------------------

const NOTES_RRULE_RE = /(?:^|\n)\[RRULE:([A-Z0-9;=,-]+)\]\s*$/i;

export function recurrencePresetToRrule(preset: RecurrencePreset): string | undefined {
  switch (preset) {
    case "DAILY":
      return "FREQ=DAILY";
    case "WEEKDAYS":
      return "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    case "WEEKLY":
      return "FREQ=WEEKLY";
    case "MONTHLY":
      return "FREQ=MONTHLY";
    case "YEARLY":
      return "FREQ=YEARLY";
    default:
      return undefined;
  }
}

export function rruleToRecurrencePreset(rrule?: string): RecurrencePreset {
  const upper = (rrule || "").trim().toUpperCase().replace(/^RRULE:/, "");
  if (!upper) return "none";
  if (/FREQ=WEEKLY/.test(upper) && /BYDAY=MO,TU,WE,TH,FR/.test(upper)) return "WEEKDAYS";
  if (/FREQ=DAILY/.test(upper)) return "DAILY";
  if (/FREQ=WEEKLY/.test(upper)) return "WEEKLY";
  if (/FREQ=MONTHLY/.test(upper)) return "MONTHLY";
  if (/FREQ=YEARLY/.test(upper)) return "YEARLY";
  return "none";
}

export function extractRecurrenceFromNotes(
  rawNotes: string,
  explicitRrule?: string
): { rrule?: string; cleanNotes: string } {
  const notes = rawNotes || "";
  const match = notes.match(NOTES_RRULE_RE);
  const embedded = match ? match[1].trim().toUpperCase() : undefined;
  const cleanNotes = match ? notes.slice(0, match.index).trimEnd() : notes;
  const rrule = (explicitRrule || "").trim().replace(/^RRULE:/i, "").toUpperCase() || embedded;
  return { ...(rrule ? { rrule } : {}), cleanNotes };
}

export function embedRecurrenceInNotes(notes: string, rrule?: string): string {
  const clean = extractRecurrenceFromNotes(notes).cleanNotes.trim();
  const normalizedRule = (rrule || "").trim().replace(/^RRULE:/i, "").toUpperCase();
  if (!normalizedRule) return clean;
  return clean ? `${clean}\n[RRULE:${normalizedRule}]` : `[RRULE:${normalizedRule}]`;
}

export function formatRecurrenceLabel(rrule?: string): string {
  const upper = (rrule || "").trim().toUpperCase().replace(/^RRULE:/, "");
  if (!upper) return "";
  const preset = rruleToRecurrencePreset(upper);
  if (preset === "DAILY") return t("recurrenceDaily");
  if (preset === "WEEKDAYS") return t("recurrenceWeekdays");
  if (preset === "WEEKLY") return t("recurrenceWeekly");
  if (preset === "MONTHLY") return t("recurrenceMonthly");
  if (preset === "YEARLY") return t("recurrenceYearly");
  return t("recurrenceCustom", { rule: upper });
}

// ---------------------------------------------------------------------------
// 搜索框自然语言快速建日程解析
// ---------------------------------------------------------------------------

const WEEKDAY_CN_RE: ReadonlyArray<{ re: RegExp; day: number }> = [
  { re: /^[日天]$/, day: 0 },
  { re: /^一$/, day: 1 },
  { re: /^二$/, day: 2 },
  { re: /^三$/, day: 3 },
  { re: /^四$/, day: 4 },
  { re: /^五$/, day: 5 },
  { re: /^六$/, day: 6 }
];

const REL_DAY_OFFSET_RE: ReadonlyArray<{ re: RegExp; offset: number }> = [
  { re: /^大后天$/, offset: 3 },
  { re: /^后天$/, offset: 2 },
  { re: /^(?:明天|明日|tomorrow)$/i, offset: 1 },
  { re: /^(?:今天|今日|today)$/i, offset: 0 }
];

function resolveWeekdayDate(now: number, targetDay: number, forceNextWeek: boolean): Date {
  const base = new Date(now);
  base.setHours(0, 0, 0, 0);
  const currentDay = base.getDay();
  let diff = targetDay - currentDay;
  if (forceNextWeek) {
    // 计算下一周（周一为一周开始）对应的星期几
    const curMonOffset = currentDay === 0 ? 6 : currentDay - 1;
    const targetMonOffset = targetDay === 0 ? 6 : targetDay - 1;
    diff = 7 - curMonOffset + targetMonOffset;
  } else if (diff < 0) {
    diff += 7;
  }
  return new Date(base.getTime() + diff * DAY_MS);
}

function extractDateFromText(
  input: string,
  now: number
): { text: string; targetDate: Date; hasDate: boolean } {
  let text = input;
  let targetDate = new Date(now);
  targetDate.setHours(0, 0, 0, 0);

  const fullDateMatch = text.match(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (fullDateMatch) {
    const y = Number(fullDateMatch[1]);
    const m = Number(fullDateMatch[2]);
    const d = Number(fullDateMatch[3]);
    const probe = new Date(y, m - 1, d);
    if (probe.getFullYear() === y && probe.getMonth() === m - 1 && probe.getDate() === d) {
      return { text: text.replace(fullDateMatch[0], " "), targetDate: probe, hasDate: true };
    }
  }

  const cnMonthDay = text.match(/(\d{1,2})月(\d{1,2})[日号]?/);
  if (cnMonthDay) {
    const m = Number(cnMonthDay[1]);
    const d = Number(cnMonthDay[2]);
    const year = new Date(now).getFullYear();
    const probe = new Date(year, m - 1, d);
    if (probe.getMonth() === m - 1 && probe.getDate() === d) {
      return { text: text.replace(cnMonthDay[0], " "), targetDate: probe, hasDate: true };
    }
  }

  const relMatch = text.match(/(大后天|后天|明天|明日|今天|今日|\btomorrow\b|\btoday\b)/i);
  if (relMatch) {
    const token = relMatch[1];
    const matched = REL_DAY_OFFSET_RE.find((item) => item.re.test(token));
    const offset = matched ? matched.offset : 0;
    targetDate = new Date(targetDate.getTime() + offset * DAY_MS);
    return { text: text.replace(relMatch[0], " "), targetDate, hasDate: true };
  }

  const wdMatch = text.match(/(下周|下星期|本周|这周|周|星期)([一二三四五六日天])/);
  if (wdMatch) {
    const wd = WEEKDAY_CN_RE.find((item) => item.re.test(wdMatch[2]));
    if (wd) {
      const isNextWeek = /^下/.test(wdMatch[1]);
      targetDate = resolveWeekdayDate(now, wd.day, isNextWeek);
      return { text: text.replace(wdMatch[0], " "), targetDate, hasDate: true };
    }
  }

  return { text, targetDate, hasDate: false };
}

function extractTimeFromText(input: string): {
  text: string;
  hasTime: boolean;
  startHour: number;
  startMin: number;
  endHour: number | null;
  endMin: number | null;
} {
  const text = input;

  // 1. 时间范围：14:00-15:30 / 14:00~15:30 / 14:00到15:30
  const rangeMatch = text.match(/(\d{1,2})[:：](\d{2})\s*[-~～到至]\s*(\d{1,2})[:：](\d{2})/);
  if (rangeMatch) {
    const sh = Number(rangeMatch[1]);
    const sm = Number(rangeMatch[2]);
    const eh = Number(rangeMatch[3]);
    const em = Number(rangeMatch[4]);
    if (sh <= 23 && sm <= 59 && eh <= 23 && em <= 59 && eh * 60 + em > sh * 60 + sm) {
      return { text: text.replace(rangeMatch[0], " "), hasTime: true, startHour: sh, startMin: sm, endHour: eh, endMin: em };
    }
  }

  // 2. 单个 24h 时刻：14:00 / 9:30 / 14：30
  const clockMatch = text.match(/(?:^|\s)(\d{1,2})[:：](\d{2})(?=\s|$)/);
  if (clockMatch) {
    const sh = Number(clockMatch[1]);
    const sm = Number(clockMatch[2]);
    if (sh <= 23 && sm <= 59) {
      return { text: text.replace(clockMatch[0], " "), hasTime: true, startHour: sh, startMin: sm, endHour: null, endMin: null };
    }
  }

  // 3. 中文口语时刻：下午2点半 / 上午9点 / 晚上8点15分 / 14点半 / 14点
  const cnTimeMatch = text.match(/(上午|早上|早晨|中午|下午|晚上|傍晚)?\s*(\d{1,2})\s*点(?:\s*(半)|(\d{1,2})\s*分?)?/);
  if (cnTimeMatch) {
    const period = cnTimeMatch[1] || "";
    let h = Number(cnTimeMatch[2]);
    const m = cnTimeMatch[3] ? 30 : cnTimeMatch[4] ? Number(cnTimeMatch[4]) : 0;
    if (/^(?:下午|晚上|傍晚)$/.test(period) && h >= 1 && h <= 11) {
      h += 12;
    } else if (/^中午$/.test(period) && h >= 1 && h <= 5) {
      h += 12;
    }
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { text: text.replace(cnTimeMatch[0], " "), hasTime: true, startHour: h, startMin: m, endHour: null, endMin: null };
    }
  }

  // 4. 英文 12h 时刻：2pm / 2:30pm / 9am
  const enTimeMatch = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (enTimeMatch) {
    let h = Number(enTimeMatch[1]);
    const m = enTimeMatch[2] ? Number(enTimeMatch[2]) : 0;
    const meridiem = enTimeMatch[3].toLowerCase();
    if (h >= 1 && h <= 12 && m <= 59) {
      if (meridiem === "pm" && h < 12) h += 12;
      if (meridiem === "am" && h === 12) h = 0;
      return { text: text.replace(enTimeMatch[0], " "), hasTime: true, startHour: h, startMin: m, endHour: null, endMin: null };
    }
  }

  return { text, hasTime: false, startHour: 9, startMin: 0, endHour: null, endMin: null };
}

/**
 * 解析搜索框中的自然语言日程，例如：
 * - `明天 14:00 评审`
 * - `后天 10:00-11:30 架构对齐会`
 * - `周五 下午3点半 产品周会 1.5h 每周`
 * - `2026-10-25 09:00 季度复盘 https://vc.feishu.cn/j/123456`
 *
 * 为避免误伤普通搜索词（如 `健身`、`V溢出`、`今天`），仅在同时识别出非空标题且包含明确时间或日期表达时返回候选。
 */
export function parseQuickEventInput(query: string, now = Date.now()): QuickEventDraft | null {
  let text = (query || "").trim();
  if (!text || text.length < 3) return null;

  // 1. 提取会议 URL
  let conferenceUrl: string | undefined;
  const urlMatch = text.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    const candidate = urlMatch[0].replace(TRAILING_PUNCT_RE, "");
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        conferenceUrl = candidate;
        text = text.replace(urlMatch[0], " ");
      }
    } catch {
      // ignore malformed URL
    }
  }

  // 2. 提取重复周期
  let rrule: string | undefined;
  const recurPatterns: ReadonlyArray<{ re: RegExp; rule: string }> = [
    { re: /(?:每个工作日|工作日|\bweekdays\b)/i, rule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" },
    { re: /(?:每天|每日|\bdaily\b)/i, rule: "FREQ=DAILY" },
    { re: /(?:每周|\bweekly\b)/i, rule: "FREQ=WEEKLY" },
    { re: /(?:每月|\bmonthly\b)/i, rule: "FREQ=MONTHLY" },
    { re: /(?:每年|\byearly\b)/i, rule: "FREQ=YEARLY" }
  ];
  for (const item of recurPatterns) {
    if (item.re.test(text)) {
      rrule = item.rule;
      text = text.replace(item.re, " ");
      break;
    }
  }

  // 3. 提取日期
  const dateParsed = extractDateFromText(text, now);
  text = dateParsed.text;

  // 4. 提取时长（可选）
  let durationMinutes = 60;
  const durPatterns: ReadonlyArray<{ re: RegExp; toMin: (m: RegExpMatchArray) => number }> = [
    { re: /半小时/, toMin: () => 30 },
    { re: /\b(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/i, toMin: (m) => Math.round(Number(m[1]) * 60) },
    { re: /(\d+(?:\.\d+)?)\s*小时/, toMin: (m) => Math.round(Number(m[1]) * 60) },
    { re: /\b(\d+)\s*(?:m|min|mins)\b/i, toMin: (m) => Number(m[1]) },
    { re: /(\d+)\s*分钟/, toMin: (m) => Number(m[1]) }
  ];
  for (const dp of durPatterns) {
    const dm = text.match(dp.re);
    if (dm) {
      const mins = dp.toMin(dm);
      if (Number.isFinite(mins) && mins >= 5 && mins <= 720) {
        durationMinutes = mins;
        text = text.replace(dm[0], " ");
        break;
      }
    }
  }

  // 5. 提取起止时刻
  const timeParsed = extractTimeFromText(text);
  const title = timeParsed.text.replace(/\s+/g, " ").trim();
  if (!title) return null;
  if (!timeParsed.hasTime && !dateParsed.hasDate) return null;

  const dateStr = formatDateLocal(dateParsed.targetDate);
  if (!timeParsed.hasTime) {
    return {
      title,
      date: dateStr,
      startTime: "09:00",
      endTime: "10:00",
      isAllDay: true,
      ...(conferenceUrl ? { conferenceUrl } : {}),
      ...(rrule ? { rrule } : {})
    };
  }

  const startMs = new Date(
    dateParsed.targetDate.getFullYear(),
    dateParsed.targetDate.getMonth(),
    dateParsed.targetDate.getDate(),
    timeParsed.startHour,
    timeParsed.startMin,
    0,
    0
  ).getTime();
  const endMs =
    timeParsed.endHour !== null && timeParsed.endMin !== null
      ? new Date(
          dateParsed.targetDate.getFullYear(),
          dateParsed.targetDate.getMonth(),
          dateParsed.targetDate.getDate(),
          timeParsed.endHour,
          timeParsed.endMin,
          0,
          0
        ).getTime()
      : startMs + durationMinutes * 60_000;
  const endObj = new Date(endMs);
  const endDateStr = formatDateLocal(endObj);

  return {
    title,
    date: dateStr,
    startTime: `${pad2(timeParsed.startHour)}:${pad2(timeParsed.startMin)}`,
    endTime: endDateStr === dateStr ? formatClockLocal(endObj) : `${endDateStr} ${formatClockLocal(endObj)}`,
    isAllDay: false,
    ...(conferenceUrl ? { conferenceUrl } : {}),
    ...(rrule ? { rrule } : {})
  };
}
