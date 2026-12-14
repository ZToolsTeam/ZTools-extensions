/**
 * 热搜榜插件 - 20 大主流平台响应解析与安全归一化纯函数层
 *
 * 严格遵循零假实现规范（ZTOOLS-STD-1）：
 * - 所有解析函数对上游字段做严格类型校验、大整数字符串提取与 URL 协议白名单校验；
 * - 自动过滤已知商业推广/广告词条；
 * - 结构异常或无有效条目时立即抛出 HotTrendsError，绝不伪造兜底数据。
 */
import { getLocale } from "@ztools/declarative-ui";
import { t, type MessageKey } from "./i18n.js";

export type PlatformId =
  | "weibo"
  | "zhihu"
  | "baidu"
  | "tieba"
  | "douban"
  | "v2ex"
  | "douyin"
  | "kuaishou"
  | "bilibili"
  | "bilibili-hot"
  | "qqmusic"
  | "toutiao"
  | "tencent"
  | "thepaper"
  | "netease"
  | "kr36"
  | "ithome"
  | "juejin"
  | "sspai"
  | "csdn";

export type HeatFormatKind = "number" | "rating" | "replies" | "views" | "likes";

export interface TrendItem {
  readonly id: string;
  readonly platform: PlatformId;
  readonly rank: number;
  readonly title: string;
  readonly url: string;
  readonly hotValue?: number;
  readonly hotKind?: HeatFormatKind;
  readonly hotText?: string;
  readonly badge?: string;
  readonly summary?: string;
}

export type HotTrendsErrorCode =
  | "HOST_UNSUPPORTED"
  | "TIMEOUT"
  | "TRANSPORT_ERROR"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE"
  | "EMPTY_LIST";

export class HotTrendsError extends Error {
  readonly code: HotTrendsErrorCode;
  readonly statusCode?: number;

  constructor(code: HotTrendsErrorCode, statusCode?: number, detail?: string) {
    let message: string;
    switch (code) {
      case "HOST_UNSUPPORTED":
        message = t("errHostUnsupported");
        break;
      case "TIMEOUT":
        message = t("errTimeout");
        break;
      case "TRANSPORT_ERROR":
        message = t("errTransport");
        break;
      case "HTTP_ERROR":
        message = t("errHttp", { status: statusCode ?? 0 });
        break;
      case "INVALID_RESPONSE":
        message = detail || t("errInvalidResponse");
        break;
      case "EMPTY_LIST":
        message = t("errEmptyList");
        break;
    }
    super(detail && code !== "INVALID_RESPONSE" ? `${message} (${detail})` : message);
    this.name = "HotTrendsError";
    this.code = code;
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

export const MAX_ITEMS_PER_PLATFORM = 50;

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 清理单行文本：折叠换行与多余空白，避免破坏列表展示 */
export function cleanSingleLine(value: unknown, maxLength = 240): string {
  if (typeof value !== "string") return "";
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1)}…` : normalized;
}

/** 校验外部打开链接：仅允许 http/https 协议，拦截 javascript:/data:/file: 等非法地址 */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 将正数热度按当前语言格式化为易读数值（中文：万/亿；英文：K/M/B）；非正数或非法值返回空字符串 */
export function formatHotNumber(value: unknown, locale = getLocale()): string {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isFinite(num) || num <= 0) return "";
  if (locale.toLowerCase().startsWith("zh")) {
    if (num >= 100_000_000) {
      return t("unitYi", { value: (num / 100_000_000).toFixed(1) });
    }
    if (num >= 10_000) {
      return t("unitWan", { value: (num / 10_000).toFixed(1) });
    }
    return String(Math.round(num));
  }
  if (num >= 1_000_000_000) {
    return t("unitB", { value: (num / 1_000_000_000).toFixed(1) });
  }
  if (num >= 1_000_000) {
    return t("unitM", { value: (num / 1_000_000).toFixed(1) });
  }
  if (num >= 1_000) {
    return t("unitK", { value: (num / 1_000).toFixed(1) });
  }
  return String(Math.round(num));
}

function parsePositiveNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

const BADGE_TOKEN_MAP: Readonly<Record<string, MessageKey>> = Object.freeze({
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u70ed": "badgeHot",
  hot: "badgeHot",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u65b0": "badgeNew",
  new: "badgeNew",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u6cb8": "badgeBoil",
  boil: "badgeBoil",
  top: "badgeBoil",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u7206": "badgeBoom",
  boom: "badgeBoom",
  viral: "badgeBoom",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u8350": "badgeRecommend",
  recommend: "badgeRecommend",
  pick: "badgeRecommend",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u9996\u53d1": "badgeFirst",
  first: "badgeFirst",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u72ec\u5bb6": "badgeExclusive",
  exclusive: "badgeExclusive",
  // i18n-allow: upstream Chinese platform hot-badge protocol tokens
  "\u89e3\u8bfb": "badgeInterpret",
  interpretation: "badgeInterpret",
  analysis: "badgeInterpret"
});

export function normalizeKnownBadge(raw: unknown): string | undefined {
  const clean = cleanSingleLine(raw, 16);
  if (!clean) return undefined;
  const key = BADGE_TOKEN_MAP[clean.toLowerCase()];
  return key ? t(key) : clean;
}

/** 渲染期动态格式化单条热搜的展示热度，支持客户端热切换语言 */
export function resolveItemHotText(item: TrendItem, locale = getLocale()): string | undefined {
  if (item.hotValue !== undefined && Number.isFinite(item.hotValue) && item.hotValue > 0) {
    if (item.hotKind === "rating") {
      return t("heatRating", { score: item.hotValue.toFixed(1) });
    }
    const formatted = formatHotNumber(item.hotValue, locale);
    if (!formatted) return item.hotText;
    if (item.hotKind === "replies") return t("heatReplies", { count: formatted });
    if (item.hotKind === "views") return t("heatViews", { count: formatted });
    if (item.hotKind === "likes") return t("heatLikes", { count: formatted });
    return formatted;
  }
  return item.hotText;
}

export function resolveItemBadge(badge: string | undefined): string | undefined {
  if (!badge) return undefined;
  return normalizeKnownBadge(badge);
}

function idString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/* ========================== 一、综合与社交 ========================== */

/** 1. 微博实时热搜（自动剔除广告词条） */
export function parseWeiboHotSearch(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.realtime)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data.realtime) {
    if (!isRecord(entry)) continue;
    if (entry.is_ad === 1 || entry.topic_ad === 1 || entry.is_fei === 1 || entry.ad_channel) continue;
    const title = cleanSingleLine(entry.note ?? entry.word, 160);
    if (!title) continue;
    const scheme = cleanSingleLine(entry.word_scheme, 200) || `#${title}#`;
    const url = `https://s.weibo.com/weibo?q=${encodeURIComponent(scheme)}`;
    const hotValue = parsePositiveNumber(entry.num);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const badge = normalizeKnownBadge(entry.label_name || entry.icon_desc);
    const rank = items.length + 1;
    items.push({
      id: `weibo-${rank}-${title.slice(0, 24)}`,
      platform: "weibo",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 2. 知乎热榜（从字符串 URL / card_id 提取精确 ID，规避大整数精度丢失） */
export function parseZhihuHotList(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || !isRecord(entry.target)) continue;
    const target = entry.target;
    const title = cleanSingleLine(target.title, 200);
    if (!title) continue;

    const apiUrl = typeof target.url === "string" ? target.url : "";
    const cardId = typeof entry.card_id === "string" ? entry.card_id : "";
    let resolvedUrl: string | null = null;
    const qMatch = apiUrl.match(/\/questions\/(\d+)/) ?? cardId.match(/^Q_(\d+)$/);
    const aMatch = apiUrl.match(/\/articles\/(\d+)/);
    if (qMatch) {
      resolvedUrl = `https://www.zhihu.com/question/${qMatch[1]}`;
    } else if (aMatch) {
      resolvedUrl = `https://zhuanlan.zhihu.com/p/${aMatch[1]}`;
    } else {
      const sanitized = sanitizeHttpUrl(apiUrl);
      if (sanitized && !sanitized.startsWith("https://api.zhihu.com/")) {
        resolvedUrl = sanitized;
      }
    }
    const url = resolvedUrl ?? `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(title)}`;
    const hotText = cleanSingleLine(entry.detail_text, 40) || undefined;
    const summary = cleanSingleLine(target.excerpt, 600) || undefined;
    const badge = entry.debut === true ? t("badgeNew") : undefined;
    const rank = items.length + 1;
    items.push({
      id: `zhihu-${qMatch?.[1] ?? aMatch?.[1] ?? rank}`,
      platform: "zhihu",
      rank,
      title,
      url,
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 3. 百度实时热搜（剔除商业推广，使用桌面端搜索链接） */
export function parseBaiduHotBoard(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.cards)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const firstCard = payload.data.cards[0];
  if (!isRecord(firstCard) || !Array.isArray(firstCard.content)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const firstBucket = firstCard.content[0];
  const rawList: unknown[] =
    isRecord(firstBucket) && Array.isArray(firstBucket.content) ? firstBucket.content : firstCard.content;

  const nonTopItems: TrendItem[] = [];
  const topFallbackItems: TrendItem[] = [];

  for (const entry of rawList) {
    if (!isRecord(entry)) continue;
    if (String(entry.hotTag ?? "") === "2") continue;
    const title = cleanSingleLine(entry.word ?? entry.query, 160);
    if (!title) continue;
    const url = `https://www.baidu.com/s?wd=${encodeURIComponent(title)}`;
    const hotValue = parsePositiveNumber(entry.hotScore);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const rawTag =
      entry.newHotName || (String(entry.hotTag) === "1" ? "new" : String(entry.hotTag) === "3" ? "hot" : "");
    const badge = normalizeKnownBadge(rawTag);
    const summary = cleanSingleLine(entry.desc, 400) || undefined;
    const bucket = entry.isTop === true ? topFallbackItems : nonTopItems;
    const rank = bucket.length + 1;
    bucket.push({
      id: `baidu-${rank}-${title.slice(0, 24)}`,
      platform: "baidu",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {}),
      ...(summary ? { summary } : {})
    });
    if (nonTopItems.length >= MAX_ITEMS_PER_PLATFORM) break;
  }

  const finalItems = nonTopItems.length > 0 ? nonTopItems : topFallbackItems;
  if (finalItems.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return finalItems;
}

/** 4. 百度贴吧热议榜 */
export function parseTiebaHotTopics(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.bang_topic)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const list = payload.data.bang_topic.topic_list;
  if (!Array.isArray(list)) throw new HotTrendsError("INVALID_RESPONSE");

  const items: TrendItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.topic_name, 160);
    if (!title) continue;
    const topicId = idString(entry.topic_id);
    const rawTopicUrl = typeof entry.topic_url === "string" ? entry.topic_url.replace(/&amp;/g, "&") : "";
    const url =
      sanitizeHttpUrl(rawTopicUrl) ??
      (topicId
        ? `https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=${encodeURIComponent(topicId)}`
        : `https://tieba.baidu.com/f/search/res?qw=${encodeURIComponent(title)}`);
    const hotValue = parsePositiveNumber(entry.discuss_num);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const tagNum = typeof entry.tag === "number" ? entry.tag : NaN;
    const badge = tagNum === 2 ? t("badgeHot") : tagNum === 1 ? t("badgeNew") : undefined;
    const summary = cleanSingleLine(entry.topic_desc ?? entry.abstract, 400) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `tieba-${topicId || rank}`,
      platform: "tieba",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 5. 豆瓣实时热门榜 */
export function parseDoubanHot(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.subject_collection_items)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.subject_collection_items) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 160);
    if (!title) continue;
    const subjectId = idString(entry.id);
    const rawUrl = typeof entry.url === "string" ? entry.url : "";
    const movieIdMatch = rawUrl.match(/\/(?:movie|subject|tv|book)\/(\d+)/);
    const resolvedId = subjectId || movieIdMatch?.[1] || "";
    const url = resolvedId
      ? `https://movie.douban.com/subject/${encodeURIComponent(resolvedId)}/`
      : sanitizeHttpUrl(rawUrl) ?? `https://search.douban.com/movie/subject_search?search_text=${encodeURIComponent(title)}`;
    const ratingVal = isRecord(entry.rating) ? parsePositiveNumber(entry.rating.value) : undefined;
    const summary = cleanSingleLine(entry.card_subtitle ?? entry.info, 300) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `douban-${resolvedId || rank}`,
      platform: "douban",
      rank,
      title,
      url,
      ...(ratingVal !== undefined ? { hotValue: ratingVal, hotKind: "rating" as const } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 6. V2EX 今日热议（顶层数组结构） */
export function parseV2exHotTopics(payload: unknown): TrendItem[] {
  if (!Array.isArray(payload)) throw new HotTrendsError("INVALID_RESPONSE");
  const items: TrendItem[] = [];
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 200);
    if (!title) continue;
    const topicId = idString(entry.id);
    const url =
      sanitizeHttpUrl(entry.url) ?? (topicId ? `https://www.v2ex.com/t/${encodeURIComponent(topicId)}` : null);
    if (!url) continue;
    const replies = parsePositiveNumber(entry.replies);
    const nodeTitle = isRecord(entry.node) ? cleanSingleLine(entry.node.title, 24) || undefined : undefined;
    const summary = cleanSingleLine(entry.content, 400) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `v2ex-${topicId || rank}`,
      platform: "v2ex",
      rank,
      title,
      url,
      ...(replies !== undefined ? { hotValue: replies, hotKind: "replies" as const } : {}),
      ...(nodeTitle ? { badge: nodeTitle } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/* ========================== 二、视频与音乐 ========================== */

const DOUYIN_LABEL_MAP: Readonly<Record<number, MessageKey>> = Object.freeze({
  1: "badgeNew",
  2: "badgeRecommend",
  3: "badgeHot",
  4: "badgeBoom",
  5: "badgeFirst",
  8: "badgeExclusive"
});

/** 7. 抖音热榜（兼容 Web 版 data.word_list 与 iesdouyin 顶层 word_list） */
export function parseDouyinHotSearch(payload: unknown): TrendItem[] {
  if (!isRecord(payload)) throw new HotTrendsError("INVALID_RESPONSE");
  const list =
    isRecord(payload.data) && Array.isArray(payload.data.word_list)
      ? payload.data.word_list
      : Array.isArray(payload.word_list)
        ? payload.word_list
        : null;
  if (!list) throw new HotTrendsError("INVALID_RESPONSE");

  const items: TrendItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.word, 160);
    if (!title) continue;
    const sentenceId = idString(entry.sentence_id);
    const url = sentenceId
      ? `https://www.douyin.com/hot/${encodeURIComponent(sentenceId)}/${encodeURIComponent(title)}`
      : `https://www.douyin.com/search/${encodeURIComponent(title)}`;
    const hotValue = parsePositiveNumber(entry.hot_value);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const labelNum = typeof entry.label === "number" ? entry.label : NaN;
    const badgeKey = Number.isInteger(labelNum) ? DOUYIN_LABEL_MAP[labelNum] : undefined;
    const badge = badgeKey ? t(badgeKey) : undefined;
    const rank = items.length + 1;
    items.push({
      id: `douyin-${sentenceId || rank}`,
      platform: "douyin",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 8. 快手热榜（GraphQL visionHotRank） */
export function parseKuaishouHotRank(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !isRecord(payload.data.visionHotRank)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const list = payload.data.visionHotRank.items;
  if (!Array.isArray(list)) throw new HotTrendsError("INVALID_RESPONSE");

  const items: TrendItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.name, 160);
    if (!title) continue;
    const firstPhotoId =
      Array.isArray(entry.photoIds) && typeof entry.photoIds[0] === "string" ? entry.photoIds[0].trim() : "";
    const url = firstPhotoId
      ? `https://www.kuaishou.com/short-video/${encodeURIComponent(firstPhotoId)}`
      : `https://www.kuaishou.com/search/video?searchKey=${encodeURIComponent(title)}`;
    const hotText = cleanSingleLine(entry.hotValue ?? entry.viewCount, 40) || undefined;
    const hotValue = parsePositiveNumber(entry.hotValue ?? entry.viewCount);
    const rank = items.length + 1;
    items.push({
      id: `kuaishou-${firstPhotoId || rank}`,
      platform: "kuaishou",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 9. B站热搜词（剔除商业推广词条） */
export function parseBilibiliHotword(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.list)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.list) {
    if (!isRecord(entry)) continue;
    if (isRecord(entry.stat_datas) && String(entry.stat_datas.is_commercial ?? "") === "1") continue;
    const keyword = cleanSingleLine(entry.keyword ?? entry.show_name, 160);
    const title = cleanSingleLine(entry.show_name ?? entry.keyword, 160);
    if (!title || !keyword) continue;
    const url = `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`;
    const hotValue = parsePositiveNumber(entry.heat_score);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const wordType = typeof entry.word_type === "number" ? entry.word_type : NaN;
    const badge = wordType === 4 ? t("badgeNew") : wordType === 5 ? t("badgeHot") : undefined;
    const rank = items.length + 1;
    const hotId = idString(entry.hot_id) || String(rank);
    items.push({
      id: `bilibili-${hotId}`,
      platform: "bilibili",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 10. B站全站热门视频榜 */
export function parseBilibiliPopularVideos(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.list)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data.list) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 180);
    const bvid = cleanSingleLine(entry.bvid, 32);
    if (!title || !bvid) continue;
    const url = `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`;
    const viewCount = isRecord(entry.stat) ? parsePositiveNumber(entry.stat.view) : undefined;
    const ownerName = isRecord(entry.owner) ? cleanSingleLine(entry.owner.name, 40) : "";
    const desc = cleanSingleLine(entry.desc, 260);
    const summary = [ownerName, desc].filter(Boolean).join(" · ") || undefined;
    const badge = cleanSingleLine(entry.tname, 16) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `bilibili-hot-${bvid}`,
      platform: "bilibili-hot",
      rank,
      title,
      url,
      ...(viewCount !== undefined ? { hotValue: viewCount, hotKind: "views" as const } : {}),
      ...(badge ? { badge } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 11. QQ音乐热歌榜 */
export function parseQqMusicHotSongs(payload: unknown): TrendItem[] {
  if (
    !isRecord(payload) ||
    !isRecord(payload.toplist) ||
    !isRecord(payload.toplist.data) ||
    !isRecord(payload.toplist.data.data) ||
    !Array.isArray(payload.toplist.data.data.song)
  ) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.toplist.data.data.song) {
    if (!isRecord(entry)) continue;
    const songTitle = cleanSingleLine(entry.title, 120);
    if (!songTitle) continue;
    const singer = cleanSingleLine(entry.singerName, 80);
    const title = singer ? `${songTitle} - ${singer}` : songTitle;
    const songId = idString(entry.songId);
    const url = songId
      ? `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(songId)}`
      : `https://y.qq.com/n/ryqq/search?w=${encodeURIComponent(title)}`;
    const rank = items.length + 1;
    items.push({
      id: `qqmusic-${songId || rank}`,
      platform: "qqmusic",
      rank,
      title,
      url,
      ...(singer ? { summary: singer } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/* ========================== 三、新闻与资讯 ========================== */

/** 12. 今日头条热榜（优先使用 ClusterIdStr 拼接干净链接） */
export function parseToutiaoHotBoard(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.Title, 180);
    if (!title) continue;
    const clusterIdStr = typeof entry.ClusterIdStr === "string" ? entry.ClusterIdStr.trim() : "";
    const rawUrl = sanitizeHttpUrl(entry.Url);
    const url = /^\d+$/.test(clusterIdStr)
      ? `https://www.toutiao.com/trending/${clusterIdStr}/`
      : rawUrl ?? `https://so.toutiao.com/search?keyword=${encodeURIComponent(title)}`;
    const hotValue = parsePositiveNumber(entry.HotValue);
    const hotText = hotValue ? formatHotNumber(hotValue) : undefined;
    const badge = normalizeKnownBadge(entry.LabelDesc || entry.Label);
    const rank = items.length + 1;
    items.push({
      id: `toutiao-${clusterIdStr || rank}`,
      platform: "toutiao",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(hotText ? { hotText } : {}),
      ...(badge ? { badge } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 13. 腾讯新闻热榜（自动跳过 articletype=560 提示横幅） */
export function parseTencentHotNews(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.idlist) || !isRecord(payload.idlist[0])) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const list = payload.idlist[0].newslist;
  if (!Array.isArray(list)) throw new HotTrendsError("INVALID_RESPONSE");

  const items: TrendItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    if (String(entry.articletype ?? "") === "560" || String(entry.id ?? "").startsWith("TIP")) continue;
    const title = cleanSingleLine(entry.title, 180);
    if (!title) continue;
    const articleId = idString(entry.id);
    const url =
      sanitizeHttpUrl(entry.url) ??
      (articleId ? `https://view.inews.qq.com/a/${encodeURIComponent(articleId)}` : null);
    if (!url) continue;
    const hotScore = isRecord(entry.hotEvent) ? parsePositiveNumber(entry.hotEvent.hotScore) : undefined;
    const hotValue = hotScore ?? parsePositiveNumber(entry.readCount);
    const summary = cleanSingleLine(entry.abstract, 400) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `tencent-${articleId || rank}`,
      platform: "tencent",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 14. 澎湃新闻热榜 */
export function parseThepaperHotNews(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.hotNews)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data.hotNews) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.name, 180);
    const contId = idString(entry.contId);
    if (!title || !contId) continue;
    const url = `https://www.thepaper.cn/newsDetail_forward_${encodeURIComponent(contId)}`;
    const praise = parsePositiveNumber(entry.praiseTimes);
    const badge = isRecord(entry.nodeInfo) ? cleanSingleLine(entry.nodeInfo.name, 20) || undefined : undefined;
    const rank = items.length + 1;
    items.push({
      id: `thepaper-${contId}`,
      platform: "thepaper",
      rank,
      title,
      url,
      ...(praise !== undefined ? { hotValue: praise, hotKind: "likes" as const } : {}),
      ...(badge ? { badge } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 15. 网易新闻热榜 */
export function parseNeteaseHotNews(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.list)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data.list) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 180);
    if (!title) continue;
    const docId = cleanSingleLine(entry.docid, 40);
    const url = docId
      ? `https://www.163.com/dy/article/${encodeURIComponent(docId)}.html`
      : sanitizeHttpUrl(entry.url);
    if (!url) continue;
    const source = cleanSingleLine(entry.source, 40) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `netease-${docId || rank}`,
      platform: "netease",
      rank,
      title,
      url,
      ...(source ? { badge: source } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/* ========================== 四、科技与开发 ========================== */

/** 16. 36氪热榜 */
export function parseKr36HotRank(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.hotRankList)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data.hotRankList) {
    if (!isRecord(entry) || !isRecord(entry.templateMaterial)) continue;
    const mat = entry.templateMaterial;
    const title = cleanSingleLine(mat.widgetTitle, 180);
    const itemId = idString(entry.itemId ?? mat.itemId);
    if (!title || !itemId) continue;
    const url = `https://36kr.com/p/${encodeURIComponent(itemId)}`;
    const statRead = parsePositiveNumber(mat.statRead);
    const author = cleanSingleLine(mat.authorName, 40) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `kr36-${itemId}`,
      platform: "kr36",
      rank,
      title,
      url,
      ...(statRead !== undefined ? { hotValue: statRead } : {}),
      ...(author ? { badge: author } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 17. IT之家热讯 */
export function parseIthomeNews(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.newslist)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.newslist) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 180);
    if (!title) continue;
    const rawUrl = typeof entry.url === "string" ? entry.url.trim() : "";
    const resolved = rawUrl.startsWith("/") ? `https://www.ithome.com${rawUrl}` : rawUrl;
    const url = sanitizeHttpUrl(resolved);
    if (!url) continue;
    const newsId = idString(entry.newsid);
    const summary = cleanSingleLine(entry.description, 320) || undefined;
    const comments = parsePositiveNumber(entry.commentcount);
    const rank = items.length + 1;
    items.push({
      id: `ithome-${newsId || rank}`,
      platform: "ithome",
      rank,
      title,
      url,
      ...(comments !== undefined ? { hotValue: comments, hotKind: "replies" as const } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 18. 稀土掘金文章热榜 */
export function parseJuejinHotArticles(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry) || !isRecord(entry.content)) continue;
    const content = entry.content;
    const title = cleanSingleLine(content.title, 180);
    const contentId = idString(content.content_id);
    if (!title || !contentId) continue;
    const url = `https://juejin.cn/post/${encodeURIComponent(contentId)}`;
    const counter = isRecord(entry.content_counter) ? entry.content_counter : null;
    const hotValue = counter ? parsePositiveNumber(counter.hot_rank ?? counter.view) : undefined;
    const author = isRecord(entry.author) ? cleanSingleLine(entry.author.name, 40) || undefined : undefined;
    const rank = items.length + 1;
    items.push({
      id: `juejin-${contentId}`,
      platform: "juejin",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {}),
      ...(author ? { badge: author } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 19. 少数派热门文章 */
export function parseSspaiHotArticles(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.title, 180);
    const postId = idString(entry.id);
    if (!title || !postId) continue;
    const url = `https://sspai.com/post/${encodeURIComponent(postId)}`;
    const likes = parsePositiveNumber(entry.like_count);
    const summary = cleanSingleLine(entry.summary, 320) || undefined;
    const rank = items.length + 1;
    items.push({
      id: `sspai-${postId}`,
      platform: "sspai",
      rank,
      title,
      url,
      ...(likes !== undefined ? { hotValue: likes, hotKind: "likes" as const } : {}),
      ...(summary ? { summary } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 20. CSDN 全站综合热榜 */
export function parseCsdnHotRank(payload: unknown): TrendItem[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const items: TrendItem[] = [];
  for (const entry of payload.data) {
    if (!isRecord(entry)) continue;
    const title = cleanSingleLine(entry.articleTitle, 180);
    const url = sanitizeHttpUrl(entry.articleDetailUrl);
    if (!title || !url) continue;
    const productId = idString(entry.productId);
    const hotValue = parsePositiveNumber(entry.hotRankScore ?? entry.viewCount);
    const rank = items.length + 1;
    items.push({
      id: `csdn-${productId || rank}`,
      platform: "csdn",
      rank,
      title,
      url,
      ...(hotValue !== undefined ? { hotValue } : {})
    });
    if (items.length >= MAX_ITEMS_PER_PLATFORM) break;
  }
  if (items.length === 0) throw new HotTrendsError("EMPTY_LIST");
  return items;
}

/** 按平台标识分发到对应解析器 */
export function parsePlatformPayload(platform: PlatformId, payload: unknown): TrendItem[] {
  switch (platform) {
    case "weibo":
      return parseWeiboHotSearch(payload);
    case "zhihu":
      return parseZhihuHotList(payload);
    case "baidu":
      return parseBaiduHotBoard(payload);
    case "tieba":
      return parseTiebaHotTopics(payload);
    case "douban":
      return parseDoubanHot(payload);
    case "v2ex":
      return parseV2exHotTopics(payload);
    case "douyin":
      return parseDouyinHotSearch(payload);
    case "kuaishou":
      return parseKuaishouHotRank(payload);
    case "bilibili":
      return parseBilibiliHotword(payload);
    case "bilibili-hot":
      return parseBilibiliPopularVideos(payload);
    case "qqmusic":
      return parseQqMusicHotSongs(payload);
    case "toutiao":
      return parseToutiaoHotBoard(payload);
    case "tencent":
      return parseTencentHotNews(payload);
    case "thepaper":
      return parseThepaperHotNews(payload);
    case "netease":
      return parseNeteaseHotNews(payload);
    case "kr36":
      return parseKr36HotRank(payload);
    case "ithome":
      return parseIthomeNews(payload);
    case "juejin":
      return parseJuejinHotArticles(payload);
    case "sspai":
      return parseSspaiHotArticles(payload);
    case "csdn":
      return parseCsdnHotRank(payload);
  }
}
