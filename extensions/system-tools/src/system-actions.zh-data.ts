/**
 * 系统快捷操作中文检索关键词与中文时间/动作解析规则
 * （与业务源码分离以满足 check-i18n 零硬编码中文约束）
 */

export type ScheduledPowerActionKey = "shutdown" | "restart" | "lock" | "sleep" | "hibernate";

export const SYSTEM_ACTION_ZH_KEYWORDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "lock-screen": ["锁屏", "锁定", "锁定屏幕"],
  sleep: ["睡眠", "待机"],
  hibernate: ["休眠", "深度休眠"],
  restart: ["重启", "重新启动"],
  "shut-down": ["关机"],
  "log-out": ["注销", "登出"],
  "shutdown-30m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "30分钟后关机", "30分钟关机", "半小时后关机"],
  "shutdown-60m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "1小时后关机", "60分钟后关机", "一小时后关机"],
  "shutdown-120m": ["定时关机", "倒计时关机", "自动关机", "延迟关机", "延时关机", "2小时后关机", "120分钟后关机", "两小时后关机"],
  "lock-15m": ["定时锁屏", "延迟锁屏", "15分钟后锁屏", "15分钟锁屏"],
  "sleep-30m": ["定时睡眠", "延迟睡眠", "睡眠定时", "30分钟后睡眠", "半小时后睡眠"],
  "hibernate-60m": ["定时休眠", "延迟休眠", "1小时后休眠", "60分钟后休眠"],
  "restart-30m": ["定时重启", "延迟重启", "30分钟后重启", "半小时后重启"],
  "cancel-shutdown": [
    "取消定时",
    "取消关机",
    "取消定时关机",
    "停止关机",
    "撤销关机",
    "取消关机计划",
    "取消系统关机",
    "取消计划"
  ],
  "toggle-mute": ["静音", "恢复声音"],
  "volume-up": ["调高音量", "音量加", "大声"],
  "volume-down": ["调低音量", "音量减", "小声"],
  "toggle-hidden-files": ["隐藏文件", "显示隐藏文件", "不显示隐藏文件", "隐藏的项目"],
  "toggle-file-extensions": ["文件扩展名", "扩展名", "显示扩展名", "隐藏扩展名", "后缀名", "文件后缀"],
  "empty-trash": ["清空回收站"],
  "toggle-caffeinate": ["防休眠", "防止熄屏", "常亮", "开启防止熄屏", "关闭防止熄屏"],
  "toggle-dark-mode": ["暗黑模式", "深色模式", "浅色模式", "深浅色切换", "外观切换", "主题切换"]
});

export const ZH_COUNTDOWN_UNIT_REGEX =
  /(\d+(?:\.\d+)?)(hours?|hrs?|h|小时|钟头|minutes?|mins?|min|m|分钟|分|seconds?|secs?|sec|s|秒钟|秒)/gi;

export const ZH_HOURS_UNIT_REGEX = /^(hours?|hrs?|h|小时|钟头)$/;
export const ZH_MINUTES_UNIT_REGEX = /^(minutes?|mins?|min|m|分钟|分)$/;

export const ZH_CLOCK_FULLWIDTH_COLON_REGEX = /：/g;
export const ZH_CLOCK_HINT_REGEX = /[:：点]/;

export const ZH_ACTION_KEYWORD_PATTERNS: ReadonlyArray<{ action: ScheduledPowerActionKey; regex: RegExp }> = [
  { action: "hibernate", regex: /(?:定时休眠|延迟休眠|休眠|hibernate)/i },
  { action: "sleep", regex: /(?:定时睡眠|延迟睡眠|睡眠定时|睡眠|待机|sleep|suspend)/i },
  { action: "lock", regex: /(?:定时锁屏|延迟锁屏|锁定屏幕|锁屏|lock(?:\s*screen)?)/i },
  { action: "restart", regex: /(?:定时重启|延迟重启|重新启动|重启|restart|reboot)/i },
  { action: "shutdown", regex: /(?:定时关机|倒计时关机|自动关机|延迟关机|延时关机|关机|shutdown(?:\s+timer)?|power\s*off)/i }
];

export const ZH_CONNECTOR_WORD_REGEX = /(?:^|\s)(?:at|in|after|later|timer|schedule|后|之后|定时)(?=\s|$)/gi;
export const ZH_LEADING_PREFIX_REGEX = /^(?:在|于|到)/;
export const ZH_TRAILING_SUFFIX_REGEX = /(?:以后|之后|后)$/;

export const ZH_CUSTOM_SCHEDULE_ENTRY_KEYWORDS: readonly string[] = [
  "自定义定时",
  "自定义时间",
  "定时电源",
  "定时关机",
  "定时锁屏",
  "定时睡眠",
  "定时休眠",
  "定时重启",
  "指定时间",
  "倒计时"
];

/** 精确设置音量的搜索输入：音量 30、音量30%、volume 30、vol 30（数值范围由调用方校验） */
export const ZH_VOLUME_QUERY_REGEX = /^(?:系统音量|音量|volume|vol)\s*(?:设为|设置为|调到|调至|to|=)?\s*(\d{1,3})\s*[%％]?$/i;

/* ---------------- 中文数字与口语化时间解析 ---------------- */

const ZH_DIGITS: Readonly<Record<string, number>> = Object.freeze({
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
});

const ZH_NUMBER_CHARS = "零〇一二两三四五六七八九十";

/** 把 0~99 的中文数字（如 五、零五、十、十一、二十五、两）转换为整数；不支持的写法返回 null */
export function parseZhNumber(text: string): number | null {
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  if (text.length === 1 && text in ZH_DIGITS) return ZH_DIGITS[text]!;
  const zeroLead = text.match(/^[零〇]([一二三四五六七八九])$/);
  if (zeroLead) return ZH_DIGITS[zeroLead[1]!]!;
  const match = text.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/);
  if (!match) return null;
  const tens = match[1] ? ZH_DIGITS[match[1]]! : 1;
  const ones = match[2] ? ZH_DIGITS[match[2]]! : 0;
  return tens * 10 + ones;
}

// 中文数字后紧跟时间单位时才转换，避免单独的“十”等字被误当成时长
const ZH_NUMBER_BEFORE_UNIT_REGEX = new RegExp(`([${ZH_NUMBER_CHARS}]{1,3})(?=个|半|刻|小时|钟头|分|秒)`, "g");

/**
 * 把中文口语化倒计时规整为可被单位解析器识别的写法：
 * 半小时 / 半个小时 → 0.5小时，一个半小时 / 1个半小时 → 1.5小时，一刻钟 → 15分钟，十分钟 → 10分钟，两小时 → 2小时。
 * 无法规整的输入原样返回，由后续解析器判定为非法。
 */
export function normalizeZhCountdownText(text: string): string {
  let invalid = false;
  let out = text.replace(ZH_NUMBER_BEFORE_UNIT_REGEX, (raw: string) => {
    const value = parseZhNumber(raw);
    if (value === null) {
      invalid = true;
      return raw;
    }
    return String(value);
  });
  if (invalid) return text;
  out = out
    .replace(/(\d+)个(?=半|小时|钟头)/g, "$1")
    .replace(/半个(?=小时|钟头)/g, "半")
    .replace(/([123])刻钟?/g, (_m, n: string) => `${Number(n) * 15}分钟`)
    .replace(/(\d+)半(小时|钟头)/g, (_m, n: string, unit: string) => `${n}.5${unit}`)
    .replace(/(^|[^\d.])半(小时|钟头)/g, (_m, prefix: string, unit: string) => `${prefix}0.5${unit}`);
  return out;
}

export interface ZhClockParts {
  hours: number;
  minutes: number;
  seconds: number;
  /** 明确写了“明天 / 明早 / 明晚”：强制安排到次日 */
  forceTomorrow: boolean;
}

const ZH_CLOCK_NUMBER = `\\d{1,2}|[${ZH_NUMBER_CHARS}]{1,3}`;
const ZH_CLOCK_COLLOQUIAL_REGEX = new RegExp(
  `^(今天|今晚|明天|明早|明晚)?(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上)?(${ZH_CLOCK_NUMBER})点(?:(半)|(${ZH_CLOCK_NUMBER})(?:分(?:(\\d{1,2})秒?)?)?)?$`
);
const ZH_PM_PERIODS = new Set(["下午", "傍晚", "晚上", "今晚"]);

/**
 * 解析中文时刻写法（24 小时制或带时段）：23点、23点30分、11点半、十一点半、晚上11点、下午3点、
 * 上午9点、凌晨1点、中午12点、明天8点、明早8点、明晚10点。非法输入返回 null。
 * 时段规则：下午 / 傍晚 / 晚上 / 今晚的 1~11 点加 12 小时，晚上 12 点即 00:00，凌晨 12 点即 00:00。
 */
export function parseZhClockParts(text: string): ZhClockParts | null {
  if (typeof text !== "string") return null;
  const compact = text.replace(/\s+/g, "");
  const match = compact.match(ZH_CLOCK_COLLOQUIAL_REGEX);
  if (!match) return null;
  const dayWord = match[1] ?? "";
  let period = match[2] ?? "";
  if (!period && (dayWord === "今晚" || dayWord === "明晚")) period = "晚上";
  if (!period && dayWord === "明早") period = "早上";

  let hours = parseZhNumber(match[3]!);
  if (hours === null) return null;
  let minutes = 0;
  if (match[4]) {
    minutes = 30;
  } else if (match[5] !== undefined) {
    const parsedMinutes = parseZhNumber(match[5]);
    if (parsedMinutes === null) return null;
    minutes = parsedMinutes;
  }
  const seconds = match[6] !== undefined ? Number(match[6]) : 0;

  if (ZH_PM_PERIODS.has(period)) {
    if (hours >= 1 && hours <= 11) hours += 12;
    else if (hours === 12 && period !== "下午") hours = 0;
  } else if (period === "中午") {
    if (hours >= 1 && hours <= 5) hours += 12;
  } else if (period === "凌晨") {
    if (hours === 12) hours = 0;
    if (hours > 12) return null;
  } else if (period === "早上" || period === "早晨" || period === "上午") {
    if (hours > 12) return null;
  }

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) return null;
  return {
    hours,
    minutes,
    seconds,
    forceTomorrow: dayWord === "明天" || dayWord === "明早" || dayWord === "明晚"
  };
}

/** 生成动态或预设定时电源操作的中文检索词条 */
export function buildScheduledPowerZhKeywords(action: ScheduledPowerActionKey, minutes: number): readonly string[] {
  switch (action) {
    case "shutdown":
      return ["定时关机", "倒计时关机", "自动关机", "定时电源", `${minutes}分`, `${minutes}分钟`, `${minutes}分钟后关机`];
    case "lock":
      return ["定时锁屏", "延迟锁屏", "定时电源", `${minutes}分`, `${minutes}分钟`, `${minutes}分钟后锁屏`];
    case "sleep":
      return ["定时睡眠", "睡眠定时", "定时电源", `${minutes}分`, `${minutes}分钟`, `${minutes}分钟后睡眠`];
    case "hibernate":
      return ["定时休眠", "延迟休眠", "定时电源", `${minutes}分`, `${minutes}分钟`, `${minutes}分钟后休眠`];
    case "restart":
      return ["定时重启", "延迟重启", "定时电源", `${minutes}分`, `${minutes}分钟`, `${minutes}分钟后重启`];
  }
}

/** 兼容旧导出名：生成定时关机的中文检索词条 */
export function buildScheduledShutdownZhKeywords(minutes: number): readonly string[] {
  return buildScheduledPowerZhKeywords("shutdown", minutes);
}

export function looksLikeClockText(value: string): boolean {
  return ZH_CLOCK_HINT_REGEX.test(value);
}
