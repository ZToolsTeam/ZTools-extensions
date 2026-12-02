/**
 * 中文数字与人民币大写转换核心算法（纯函数，不经浮点运算）：
 * 1. 数字 → 中文小写（一万二千三百四十五点六七）/ 中文大写（壹万贰仟叁佰肆拾伍点陆柒）；
 * 2. 数字 → 票据人民币大写（壹万贰仟叁佰肆拾伍元陆角柒分），支持前缀、元/圆、整/正、舍入方式与零元规则；
 * 3. 中文数字 → 阿拉伯数字（小写、大写、票据金额、负数、小数与“三百五”这类口语省略写法）。
 * 整数部分最多 16 位（到兆级），小数部分最多 16 位。
 */
import { t } from "./i18n.js";
import {
  LOWER_DIGITS,
  UPPER_DIGITS,
  LOWER_SMALL_UNITS,
  UPPER_SMALL_UNITS,
  GROUP_UNITS,
  CN_ZERO,
  CN_POINT,
  CN_NEGATIVE,
  CN_RMB_PREFIX,
  CN_YUAN,
  CN_YUAN_FORMAL,
  CN_JIAO,
  CN_FEN,
  CN_WHOLE,
  CN_WHOLE_ALT,
  CN_LEADING_ONE_TEN,
  PARSE_DIGITS,
  SMALL_UNIT_VALUES,
  LARGE_UNIT_VALUES,
  NORMALIZE_MAP,
  CN_INTEGER_RE,
  CN_HAS_UNIT_RE,
  CN_DIGITS_ONLY_RE,
  CN_TICKET_MARK_RE,
  CN_TICKET_RE
} from "./chinese-number.zh-data.js";

export type ChineseDigitStyle = "lower" | "upper";
/** exact：精确到分，超过两位的非零小数直接报错；half-up：四舍五入到分；truncate：直接截断到分 */
export type TicketRoundingMode = "exact" | "half-up" | "truncate";

export interface TicketRules {
  /** 前置“人民币” */
  readonly currencyPrefix: boolean;
  /** 用“圆”代替“元” */
  readonly formalYuan: boolean;
  /** 用“正”代替“整” */
  readonly wholeAlt: boolean;
  readonly roundingMode: TicketRoundingMode;
  /** 不足一元时是否写出“零元”（关闭时 0.05 写作“伍分”） */
  readonly showZeroYuan: boolean;
}

export const DEFAULT_TICKET_RULES: TicketRules = Object.freeze({
  currencyPrefix: false,
  formalYuan: false,
  wholeAlt: false,
  roundingMode: "exact",
  showZeroYuan: true
});

export const TICKET_ROUNDING_MODES: readonly TicketRoundingMode[] = Object.freeze(["exact", "half-up", "truncate"]);

const MAX_INTEGER_DIGITS = 16;
const MAX_FRACTION_DIGITS = 16;
const MAX_INPUT_LENGTH = 256;
/** 输入里出现中文字符（含〇）时按中文数字解析 */
const CHINESE_CHAR_RE = /[\u3007\u4e00-\u9fa5]/;

export class ConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversionError";
  }
}

interface ParsedDecimal {
  readonly negative: boolean;
  readonly integer: string;
  readonly fraction: string;
}

/** 全角数字与符号转半角 */
export function normalizeFullWidth(text: string): string {
  return text.replace(/[０-９．，＋－]/g, (char) => {
    if (char >= "０" && char <= "９") return String.fromCharCode(char.charCodeAt(0) - 0xfee0);
    return ({ "．": ".", "，": ",", "＋": "+", "－": "-" } as Record<string, string>)[char] ?? char;
  });
}

/** 按十进制原文解析数字（支持千位分隔符、正负号与全角字符），不经浮点 */
export function parseArabicDecimal(input: string): ParsedDecimal {
  const text = normalizeFullWidth(input).trim();
  if (!text) throw new ConversionError(t("cnErrEmptyNumber"));
  if (text.length > MAX_INPUT_LENGTH) throw new ConversionError(t("cnErrTooLong"));

  const signless = text.replace(/^[+-]/, "");
  const integerWithSeparators = signless.split(".")[0] ?? "";
  if (integerWithSeparators.includes(",") && !/^\d{1,3}(?:,\d{3})+$/.test(integerWithSeparators)) {
    throw new ConversionError(t("cnErrSeparator"));
  }

  const match = text.replace(/,/g, "").match(/^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/);
  if (!match) throw new ConversionError(t("cnErrInvalidDecimal"));

  const integer = (match[2] ?? "0").replace(/^0+(?=\d)/, "") || "0";
  const fraction = match[3] ?? match[4] ?? "";
  if (integer.length > MAX_INTEGER_DIGITS) throw new ConversionError(t("cnErrIntegerTooLong"));
  if (fraction.length > MAX_FRACTION_DIGITS) throw new ConversionError(t("cnErrFractionTooLong"));

  const isZero = integer === "0" && !/[1-9]/.test(fraction);
  return { negative: match[1] === "-" && !isZero, integer, fraction };
}

function convertGroup(groupText: string, style: ChineseDigitStyle): string {
  const digits = style === "upper" ? UPPER_DIGITS : LOWER_DIGITS;
  const units = style === "upper" ? UPPER_SMALL_UNITS : LOWER_SMALL_UNITS;
  const padded = groupText.padStart(4, "0");
  let output = "";
  let zeroPending = false;
  for (let index = 0; index < padded.length; index += 1) {
    const digit = Number(padded[index]);
    if (digit === 0) {
      if (output) zeroPending = true;
      continue;
    }
    if (zeroPending) {
      output += CN_ZERO;
      zeroPending = false;
    }
    output += `${digits[digit]}${units[padded.length - 1 - index] ?? ""}`;
  }
  return output;
}

function integerToChinese(integer: string, style: ChineseDigitStyle): string {
  if (integer === "0") return CN_ZERO;
  const groups: string[] = [];
  for (let end = integer.length; end > 0; end -= 4) {
    groups.unshift(integer.slice(Math.max(0, end - 4), end));
  }
  if (groups.length > GROUP_UNITS.length) throw new ConversionError(t("cnErrIntegerTooLong"));

  let output = "";
  let zeroBetweenGroups = false;
  groups.forEach((group, index) => {
    const value = Number(group);
    if (value === 0) {
      if (output) zeroBetweenGroups = true;
      return;
    }
    if (output && (zeroBetweenGroups || value < 1000) && !output.endsWith(CN_ZERO)) output += CN_ZERO;
    output += `${convertGroup(group, style)}${GROUP_UNITS[groups.length - 1 - index] ?? ""}`;
    zeroBetweenGroups = false;
  });

  if (style === "lower" && output.startsWith(CN_LEADING_ONE_TEN)) return output.slice(1);
  return output;
}

/** 数字转中文读法（lower：中文小写，upper：中文大写） */
export function numberToChinese(input: string, style: ChineseDigitStyle = "lower"): string {
  const parsed = parseArabicDecimal(input);
  const digits = style === "upper" ? UPPER_DIGITS : LOWER_DIGITS;
  const integerText = integerToChinese(parsed.integer, style);
  const fractionText = parsed.fraction
    ? `${CN_POINT}${[...parsed.fraction].map((digit) => digits[Number(digit)]).join("")}`
    : "";
  return `${parsed.negative ? CN_NEGATIVE : ""}${integerText}${fractionText}`;
}

function normalizeChineseInput(input: string): string {
  const compact = normalizeFullWidth(input).trim().replace(/[\s,，]/g, "");
  if (!compact) throw new ConversionError(t("cnErrEmptyChinese"));
  if (compact.length > MAX_INPUT_LENGTH) throw new ConversionError(t("cnErrTooLong"));
  return [...compact].map((char) => NORMALIZE_MAP[char] ?? char).join("");
}

interface ParsedChineseInteger {
  readonly value: bigint;
  /** 是否按口语省略写法（如“三百五”“一万五”）解析了末位数字 */
  readonly colloquial: boolean;
}

function parseChineseInteger(input: string): ParsedChineseInteger {
  if (!input) return { value: 0n, colloquial: false };
  if (!CN_INTEGER_RE.test(input)) throw new ConversionError(t("cnErrInvalidChars"));

  if (!CN_HAS_UNIT_RE.test(input)) {
    // 逐位写法：一二三 = 123
    const normalized = [...input].map((char) => PARSE_DIGITS[char]).join("").replace(/^0+(?=\d)/, "") || "0";
    if (normalized.length > MAX_INTEGER_DIGITS) throw new ConversionError(t("cnErrIntegerTooLong"));
    return { value: BigInt(normalized), colloquial: false };
  }

  const NO_SMALL_UNIT = 10000n;
  const NO_LARGE_UNIT = 10000000000000n;
  let total = 0n;
  let section = 0n;
  let pendingDigit: number | null = null;
  let pendingAfterZero = false;
  let lastSmallUnit = NO_SMALL_UNIT;
  let lastLargeUnit = NO_LARGE_UNIT;
  let lastWasZero = false;
  let colloquial = false;

  /**
   * 没有单位跟随的数字的位权：前面有“零”时是个位（三百零五 = 305）；
   * 紧跟在百、千后面且中间没有“零”时，按口语省略写法表示下一级单位（三百五 = 350，一千二百三 = 1230）；
   * allowLargeUnit 为真（数字位于末尾）且本节没有十百千时，紧跟在万、亿、兆后面的数字同理（一万五 = 15000）。
   */
  const pendingWeight = (allowLargeUnit: boolean): bigint => {
    if (pendingAfterZero) return 1n;
    if (lastSmallUnit !== NO_SMALL_UNIT) return lastSmallUnit / 10n;
    if (allowLargeUnit && section === 0n && lastLargeUnit !== NO_LARGE_UNIT) return lastLargeUnit / 10n;
    return 1n;
  };
  const flushPending = (allowLargeUnit: boolean) => {
    if (pendingDigit === null) return;
    const weight = pendingWeight(allowLargeUnit);
    if (weight > 1n) colloquial = true;
    section += BigInt(pendingDigit) * weight;
    pendingDigit = null;
  };

  for (const char of input) {
    const digit = PARSE_DIGITS[char];
    if (digit !== undefined) {
      if (digit === 0) {
        if (pendingDigit !== null) throw new ConversionError(t("cnErrDigitOrder"));
        lastWasZero = true;
        continue;
      }
      if (pendingDigit !== null) throw new ConversionError(t("cnErrConsecutiveDigits"));
      pendingDigit = digit;
      pendingAfterZero = lastWasZero;
      lastWasZero = false;
      continue;
    }

    const smallUnit = SMALL_UNIT_VALUES[char];
    if (smallUnit) {
      if (smallUnit >= lastSmallUnit || lastWasZero) throw new ConversionError(t("cnErrSmallUnitOrder"));
      section += BigInt(pendingDigit ?? 1) * smallUnit;
      pendingDigit = null;
      lastSmallUnit = smallUnit;
      lastWasZero = false;
      continue;
    }

    const largeUnit = LARGE_UNIT_VALUES[char];
    if (largeUnit) {
      // 数字紧挨在万、亿、兆前面时是该单位的系数，只按本节的十百千判断是否口语省略（一千二万 = 1200 万）
      flushPending(false);
      if (section === 0n || largeUnit >= lastLargeUnit) throw new ConversionError(t("cnErrLargeUnitOrder"));
      total += section * largeUnit;
      section = 0n;
      lastSmallUnit = NO_SMALL_UNIT;
      lastLargeUnit = largeUnit;
      lastWasZero = false;
      continue;
    }

    throw new ConversionError(t("cnErrUnknownChar", { char }));
  }

  if (lastWasZero) throw new ConversionError(t("cnErrTrailingZero"));
  flushPending(true);
  const result = total + section;
  if (result.toString().length > MAX_INTEGER_DIGITS) throw new ConversionError(t("cnErrIntegerTooLong"));
  return { value: result, colloquial };
}

function normalizeNumberOutput(integer: bigint, fraction: string, negative: boolean): string {
  const trimmedFraction = fraction.replace(/0+$/, "");
  const zero = integer === 0n && !trimmedFraction;
  return `${negative && !zero ? "-" : ""}${integer.toString()}${trimmedFraction ? `.${trimmedFraction}` : ""}`;
}

export interface ChineseNumberParseResult {
  /** 阿拉伯数字结果 */
  readonly value: string;
  /** 是否按口语省略写法解析（三百五 = 350、一万五 = 15000），界面据此提示用户核对 */
  readonly colloquial: boolean;
}

function parseTicketChinese(input: string, negative: boolean): ChineseNumberParseResult {
  const match = input.match(CN_TICKET_RE);
  if (!match) throw new ConversionError(t("cnErrTicketFormat"));

  const integerText = match[1] ?? "";
  const hasYuan = Boolean(match[2]);
  const jiaoText = match[3];
  const fenText = match[4];
  const hasWhole = Boolean(match[5]);
  if (!hasYuan && integerText) throw new ConversionError(t("cnErrMissingYuan"));
  if (!hasYuan && !jiaoText && !fenText) throw new ConversionError(t("cnErrMissingTicketUnit"));
  if (hasYuan && !integerText) throw new ConversionError(t("cnErrMissingAmountBeforeYuan"));
  if (hasWhole && (!hasYuan || jiaoText || fenText)) throw new ConversionError(t("cnErrWholeMisuse"));

  const integer = parseChineseInteger(integerText || CN_ZERO);
  const jiao = jiaoText ? PARSE_DIGITS[jiaoText] ?? 0 : 0;
  const fen = fenText ? PARSE_DIGITS[fenText] ?? 0 : 0;
  return { value: normalizeNumberOutput(integer.value, `${jiao}${fen}`, negative), colloquial: integer.colloquial };
}

/** 中文数字转阿拉伯数字，并返回是否使用了口语省略写法 */
export function parseChineseNumber(input: string): ChineseNumberParseResult {
  let normalized = normalizeChineseInput(input);
  let negative = false;
  if (normalized.startsWith(CN_NEGATIVE)) {
    negative = true;
    normalized = normalized.slice(CN_NEGATIVE.length);
  }
  if (normalized.startsWith(CN_RMB_PREFIX)) normalized = normalized.slice(CN_RMB_PREFIX.length);
  if (!normalized || normalized.includes(CN_NEGATIVE)) throw new ConversionError(t("cnErrNegativePosition"));

  if (CN_TICKET_MARK_RE.test(normalized)) return parseTicketChinese(normalized, negative);

  const parts = normalized.split(CN_POINT);
  if (parts.length > 2) throw new ConversionError(t("cnErrMultiplePoints"));
  const integerText = parts[0] || CN_ZERO;
  const fractionText = parts[1] ?? "";
  if (parts.length === 2 && !fractionText) throw new ConversionError(t("cnErrMissingFraction"));
  if (fractionText && !CN_DIGITS_ONLY_RE.test(fractionText)) throw new ConversionError(t("cnErrFractionDigits"));
  if (fractionText.length > MAX_FRACTION_DIGITS) throw new ConversionError(t("cnErrFractionTooLong"));

  const integer = parseChineseInteger(integerText);
  const fraction = [...fractionText].map((char) => PARSE_DIGITS[char]).join("");
  return { value: normalizeNumberOutput(integer.value, fraction, negative), colloquial: integer.colloquial };
}

/** 中文数字转阿拉伯数字（支持小写、大写、票据金额与小数） */
export function chineseToNumber(input: string): string {
  return parseChineseNumber(input).value;
}

/** 金额换算到分：exact 模式下分以后还有非零数字直接报错，不静默舍入 */
function decimalToFen(parsed: ParsedDecimal, roundingMode: TicketRoundingMode): bigint {
  const rest = parsed.fraction.slice(2);
  if (roundingMode === "exact" && /[1-9]/.test(rest)) throw new ConversionError(t("cnErrExactDecimals"));
  const cents = parsed.fraction.padEnd(2, "0").slice(0, 2);
  const shouldRound = roundingMode === "half-up" && Number(rest[0] ?? "0") >= 5;
  let value = BigInt(parsed.integer) * 100n + BigInt(cents) + (shouldRound ? 1n : 0n);
  if ((value / 100n).toString().length > MAX_INTEGER_DIGITS) throw new ConversionError(t("cnErrRoundOverflow"));
  if (parsed.negative) value = -value;
  return value;
}

/** 数字转票据人民币大写金额 */
export function numberToTicketUppercase(input: string, rules: TicketRules = DEFAULT_TICKET_RULES): string {
  const amountFen = decimalToFen(parseArabicDecimal(input), rules.roundingMode);
  const negative = amountFen < 0n;
  const absoluteFen = negative ? -amountFen : amountFen;
  const yuan = absoluteFen / 100n;
  const jiao = Number((absoluteFen / 10n) % 10n);
  const fen = Number(absoluteFen % 10n);
  const showYuan = rules.showZeroYuan || yuan > 0n || (jiao === 0 && fen === 0);

  let body = "";
  if (showYuan) body += `${integerToChinese(yuan.toString(), "upper")}${rules.formalYuan ? CN_YUAN_FORMAL : CN_YUAN}`;
  if (jiao === 0 && fen === 0) {
    body += rules.wholeAlt ? CN_WHOLE_ALT : CN_WHOLE;
  } else {
    if (jiao > 0) body += `${UPPER_DIGITS[jiao]}${CN_JIAO}`;
    if (fen > 0) {
      // 元与分之间缺角时补“零”（壹元零伍分）；不足一元时不补（零元伍分）
      if (jiao === 0 && yuan > 0n) body += CN_ZERO;
      body += `${UPPER_DIGITS[fen]}${CN_FEN}`;
    }
  }
  // 归零后的负数（-0.001 截断）不带负号
  const signed = negative && absoluteFen > 0n;
  return `${signed ? CN_NEGATIVE : ""}${rules.currencyPrefix ? CN_RMB_PREFIX : ""}${body}`;
}

/** 默认票据规则下的人民币大写（精确到分，不四舍五入） */
export function toChineseAmount(input: string): string {
  return numberToTicketUppercase(input, DEFAULT_TICKET_RULES);
}

export type ChineseNumberRowKind = "arabic" | "ticket" | "upper" | "lower";

export interface ChineseNumberRow {
  readonly kind: ChineseNumberRowKind;
  /** 成功时的结果 */
  readonly value?: string;
  /** 该行单独失败（如精确到分规则下小数超过两位）时的原因；其余行照常显示 */
  readonly error?: string;
  /** 阿拉伯数字行：是否按口语省略写法理解 */
  readonly colloquial?: boolean;
}

export interface ChineseNumberConversion {
  readonly source: "arabic" | "chinese";
  /** 规范化后的阿拉伯数字 */
  readonly arabic: string;
  readonly rows: readonly ChineseNumberRow[];
}

function ticketRow(arabic: string, rules: TicketRules): ChineseNumberRow {
  try {
    return { kind: "ticket", value: numberToTicketUppercase(arabic, rules) };
  } catch (error: unknown) {
    if (error instanceof ConversionError) return { kind: "ticket", error: error.message };
    throw error;
  }
}

/**
 * 大写金额视图的双向转换：输入含中文时按中文数字解析，否则按阿拉伯数字解析。
 * 输入本身无法解析时抛出 ConversionError。
 */
export function convertChineseNumberInput(input: string, rules: TicketRules = DEFAULT_TICKET_RULES): ChineseNumberConversion {
  if (CHINESE_CHAR_RE.test(input)) {
    const parsed = parseChineseNumber(input);
    return {
      source: "chinese",
      arabic: parsed.value,
      rows: [
        { kind: "arabic", value: parsed.value, colloquial: parsed.colloquial },
        ticketRow(parsed.value, rules),
        { kind: "upper", value: numberToChinese(parsed.value, "upper") },
        { kind: "lower", value: numberToChinese(parsed.value, "lower") }
      ]
    };
  }
  const parsed = parseArabicDecimal(input);
  const arabic = normalizeNumberOutput(BigInt(parsed.integer), parsed.fraction, parsed.negative);
  return {
    source: "arabic",
    arabic,
    rows: [
      ticketRow(input, rules),
      { kind: "upper", value: numberToChinese(input, "upper") },
      { kind: "lower", value: numberToChinese(input, "lower") }
    ]
  };
}
