import { extractKnownMeetingUrl } from "./quick-parse.js";

export interface ParsedIcsEvent {
  readonly title: string;
  readonly date: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly isAllDay: boolean;
  readonly location: string;
  readonly notes: string;
  readonly conferenceUrl?: string;
  readonly calendarName: string;
  readonly rrule?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDateLocal(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatClockLocal(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/** 展开 RFC 5545 折行（CRLF/LF 后紧跟空格或制表符） */
function unfoldIcsLines(icsText: string): string[] {
  const unfolded = (icsText || "").replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  return unfolded.split(/\r?\n/);
}

/** 解析 DTSTART / DTEND（支持 VALUE=DATE 全天、UTC Z、本地/TZID 时刻） */
function parseIcsDateValue(raw: string, params: string): { ms: number; isAllDay: boolean } | null {
  const val = raw.trim();
  const isDateOnly = /VALUE=DATE\b/i.test(params) || /^\d{8}$/.test(val);
  if (isDateOnly) {
    const m = val.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return { ms: dt.getTime(), isAllDay: true };
  }
  const m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const s = Number(m[6]);
  const isUtc = Boolean(m[7]);
  const ms = isUtc ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime();
  if (!Number.isFinite(ms)) return null;
  return { ms, isAllDay: false };
}

/** 解析 RFC 5545 DURATION（如 PT1H30M / P1D）为毫秒 */
function parseIcsDurationMs(raw: string): number | null {
  const m = raw.trim().match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return null;
  const weeks = Number(m[1] || 0);
  const days = Number(m[2] || 0);
  const hours = Number(m[3] || 0);
  const mins = Number(m[4] || 0);
  const secs = Number(m[5] || 0);
  const total = (((weeks * 7 + days) * 24 + hours) * 60 + mins) * 60 + secs;
  return total > 0 ? total * 1000 : null;
}

/**
 * 解析标准 RFC 5545 `.ics` 文本中的全部 VEVENT。
 * 忽略缺少有效 SUMMARY 或 DTSTART 的损坏条目。
 */
export function parseIcsContent(icsText: string): ParsedIcsEvent[] {
  if (!icsText || !icsText.includes("BEGIN:VEVENT")) return [];
  const lines = unfoldIcsLines(icsText);
  const events: ParsedIcsEvent[] = [];

  let calendarTitle = "ICS";
  let inEvent = false;
  let fields: Record<string, { value: string; params: string }> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper === "BEGIN:VEVENT") {
      inEvent = true;
      fields = {};
      continue;
    }
    if (upper === "END:VEVENT") {
      if (inEvent) {
        const parsed = buildParsedEvent(fields, calendarTitle);
        if (parsed) events.push(parsed);
      }
      inEvent = false;
      fields = {};
      continue;
    }

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const left = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const semiIdx = left.indexOf(";");
    const key = (semiIdx >= 0 ? left.slice(0, semiIdx) : left).trim().toUpperCase();
    const params = semiIdx >= 0 ? left.slice(semiIdx + 1) : "";

    if (!inEvent) {
      if (key === "X-WR-CALNAME" && value.trim()) {
        calendarTitle = unescapeIcsText(value.trim()).slice(0, 48);
      }
      continue;
    }

    if (!(key in fields)) {
      fields[key] = { value, params };
    }
  }

  return events;
}

function buildParsedEvent(
  fields: Record<string, { value: string; params: string }>,
  defaultCalendarName: string
): ParsedIcsEvent | null {
  const title = fields.SUMMARY ? unescapeIcsText(fields.SUMMARY.value).trim() : "";
  if (!title || !fields.DTSTART) return null;

  const start = parseIcsDateValue(fields.DTSTART.value, fields.DTSTART.params);
  if (!start) return null;

  const isAllDay = start.isAllDay;
  let endMs: number;
  if (fields.DTEND) {
    const end = parseIcsDateValue(fields.DTEND.value, fields.DTEND.params);
    endMs = end && end.ms > start.ms ? end.ms : start.ms + 3600_000;
  } else if (fields.DURATION) {
    const dur = parseIcsDurationMs(fields.DURATION.value);
    endMs = start.ms + (dur ?? 3600_000);
  } else {
    endMs = start.ms + 3600_000;
  }

  const startObj = new Date(start.ms);
  const endObj = new Date(endMs);
  const startDate = formatDateLocal(startObj);
  const endDate = formatDateLocal(endObj);

  const location = fields.LOCATION ? unescapeIcsText(fields.LOCATION.value).trim() : "";
  const notes = fields.DESCRIPTION ? unescapeIcsText(fields.DESCRIPTION.value).trim() : "";
  const rawUrl = fields.URL ? fields.URL.value.trim() : "";
  const conferenceUrl =
    (/^https?:\/\//i.test(rawUrl) ? rawUrl : undefined) ||
    extractKnownMeetingUrl(location) ||
    extractKnownMeetingUrl(notes);
  const rrule = fields.RRULE ? fields.RRULE.value.trim().toUpperCase() : undefined;
  const calendarName =
    (fields.CATEGORIES ? unescapeIcsText(fields.CATEGORIES.value).split(",")[0].trim() : "") ||
    defaultCalendarName ||
    "ICS";

  return {
    title,
    date: startDate,
    startTime: formatClockLocal(startObj),
    endTime: isAllDay
      ? "23:59"
      : endDate === startDate
        ? formatClockLocal(endObj)
        : `${endDate} ${formatClockLocal(endObj)}`,
    isAllDay,
    location,
    notes,
    ...(conferenceUrl ? { conferenceUrl } : {}),
    calendarName,
    ...(rrule ? { rrule } : {})
  };
}
