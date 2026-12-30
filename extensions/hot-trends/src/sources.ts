/**
 * 热搜榜插件 - 20 大主流平台注册表、网络抓取（支持并发限流）、缓存与筛选逻辑层
 */
import { t, type MessageKey } from "./i18n.js";
import {
  HotTrendsError,
  MAX_ITEMS_PER_PLATFORM,
  isRecord,
  parsePlatformPayload,
  sanitizeHttpUrl,
  type HotTrendsErrorCode,
  type PlatformId,
  type TrendItem
} from "./parsers.js";

export * from "./parsers.js";

export type FilterPlatform = "all" | PlatformId;
export type PlatformGroupId = "social" | "video-music" | "news" | "tech";
export type HotTrendsViewMode = "cards" | "list";

export interface PlatformGroup {
  readonly id: PlatformGroupId;
  readonly labelKey: MessageKey;
  readonly platforms: readonly PlatformId[];
}

export const PLATFORM_GROUPS: readonly PlatformGroup[] = Object.freeze([
  {
    id: "social",
    labelKey: "groupSocial",
    platforms: ["weibo", "zhihu", "baidu", "tieba", "douban", "v2ex"]
  },
  {
    id: "video-music",
    labelKey: "groupVideoMusic",
    platforms: ["douyin", "kuaishou", "bilibili", "bilibili-hot", "qqmusic"]
  },
  {
    id: "news",
    labelKey: "groupNews",
    platforms: ["toutiao", "tencent", "thepaper", "netease"]
  },
  {
    id: "tech",
    labelKey: "groupTech",
    platforms: ["kr36", "ithome", "juejin", "sspai", "csdn"]
  }
]);

export const PLATFORM_ORDER: readonly PlatformId[] = Object.freeze(
  PLATFORM_GROUPS.flatMap((group) => group.platforms)
);

/** 常用精选平台（快捷预设：8 个国民高频热搜） */
export const POPULAR_PLATFORMS: readonly PlatformId[] = Object.freeze([
  "weibo",
  "zhihu",
  "baidu",
  "tieba",
  "douyin",
  "kuaishou",
  "bilibili",
  "toutiao"
]);

const PLATFORM_SET: ReadonlySet<string> = new Set(PLATFORM_ORDER);

export const REFRESH_INTERVAL_OPTIONS = Object.freeze([
  60_000,
  300_000,
  600_000,
  900_000,
  1_800_000,
  0
] as const);

export type RefreshIntervalMs = (typeof REFRESH_INTERVAL_OPTIONS)[number];

export const DEFAULT_REFRESH_INTERVAL_MS: RefreshIntervalMs = 300_000;
export const SETTINGS_STORAGE_KEY = "hot-trends-settings-v1";
export const CACHE_STORAGE_KEY = "hot-trends-cache-v1";

export const NETWORK_CONFIG = Object.freeze({
  timeoutMs: 10_000,
  maxResponseBytes: 2 * 1024 * 1024,
  /** 缓存回退展示的最大保留时长：24 小时 */
  staleMaxAgeMs: 24 * 60 * 60 * 1000,
  /** 单平台最多保留条数 */
  maxItemsPerPlatform: MAX_ITEMS_PER_PLATFORM,
  /** 全部热榜列表模式下，每个平台未搜索时展示的前 N 条 */
  allViewPreviewLimit: 10,
  /** 全部热榜卡片模式下，单张卡片默认可见条数（超出部分可在卡片内滚动浏览） */
  cardViewVisibleItems: 10,
  /** 全部热榜卡片模式下，每个平台未搜索时加载供滚动查看的前 N 条 */
  cardViewPreviewLimit: 20,
  /** 多平台刷新时的最大并发请求数，避免同时触发过多连接导致排队超时 */
  maxConcurrency: 6
});

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const JSON_ACCEPT = "application/json, text/plain, */*";

const KUAISHOU_HOT_RANK_BODY = JSON.stringify({
  operationName: "visionHotRank",
  variables: { page: "home" },
  query:
    "query visionHotRank($page: String) { visionHotRank(page: $page) { result pcursor webPageArea items { rank id name hotValue iconUrl viewCount photoIds } } }"
});

const KR36_HOT_RANK_BODY = JSON.stringify({
  partner_id: "wap",
  param: { siteId: 1, platformId: 2 }
});

export interface PlatformMeta {
  readonly id: PlatformId;
  readonly group: PlatformGroupId;
  readonly nameKey: MessageKey;
  readonly shortNameKey: MessageKey;
  readonly method?: "GET" | "POST";
  readonly url: string;
  readonly body?: string;
  readonly fallbackUrl?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export const PLATFORM_META: Readonly<Record<PlatformId, PlatformMeta>> = Object.freeze({
  weibo: {
    id: "weibo",
    group: "social",
    nameKey: "platformWeibo",
    shortNameKey: "platformShortWeibo",
    url: "https://weibo.com/ajax/side/hotSearch",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://weibo.com/", Accept: JSON_ACCEPT }
  },
  zhihu: {
    id: "zhihu",
    group: "social",
    nameKey: "platformZhihu",
    shortNameKey: "platformShortZhihu",
    url: "https://api.zhihu.com/topstory/hot-list?limit=50",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Accept: JSON_ACCEPT }
  },
  baidu: {
    id: "baidu",
    group: "social",
    nameKey: "platformBaidu",
    shortNameKey: "platformShortBaidu",
    url: "https://top.baidu.com/api/board?platform=wise&tab=realtime",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://top.baidu.com/", Accept: JSON_ACCEPT }
  },
  tieba: {
    id: "tieba",
    group: "social",
    nameKey: "platformTieba",
    shortNameKey: "platformShortTieba",
    url: "https://tieba.baidu.com/hottopic/browse/topicList",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://tieba.baidu.com/", Accept: JSON_ACCEPT }
  },
  douban: {
    id: "douban",
    group: "social",
    nameKey: "platformDouban",
    shortNameKey: "platformShortDouban",
    url: "https://m.douban.com/rexxar/api/v2/subject_collection/subject_real_time_hotest/items?count=30",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://m.douban.com/", Accept: JSON_ACCEPT }
  },
  v2ex: {
    id: "v2ex",
    group: "social",
    nameKey: "platformV2ex",
    shortNameKey: "platformShortV2ex",
    url: "https://www.v2ex.com/api/topics/hot.json",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Accept: JSON_ACCEPT }
  },
  douyin: {
    id: "douyin",
    group: "video-music",
    nameKey: "platformDouyin",
    shortNameKey: "platformShortDouyin",
    url: "https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1",
    fallbackUrl: "https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.douyin.com/", Accept: JSON_ACCEPT }
  },
  kuaishou: {
    id: "kuaishou",
    group: "video-music",
    nameKey: "platformKuaishou",
    shortNameKey: "platformShortKuaishou",
    method: "POST",
    url: "https://www.kuaishou.com/graphql",
    body: KUAISHOU_HOT_RANK_BODY,
    headers: {
      "User-Agent": DESKTOP_USER_AGENT,
      "Content-Type": "application/json",
      Referer: "https://www.kuaishou.com/?isHome=1",
      Accept: JSON_ACCEPT
    }
  },
  bilibili: {
    id: "bilibili",
    group: "video-music",
    nameKey: "platformBilibili",
    shortNameKey: "platformShortBilibili",
    url: "https://s.search.bilibili.com/main/hotword?limit=30",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.bilibili.com/", Accept: JSON_ACCEPT }
  },
  "bilibili-hot": {
    id: "bilibili-hot",
    group: "video-music",
    nameKey: "platformBilibiliHot",
    shortNameKey: "platformShortBilibiliHot",
    url: "https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.bilibili.com/", Accept: JSON_ACCEPT }
  },
  qqmusic: {
    id: "qqmusic",
    group: "video-music",
    nameKey: "platformQqMusic",
    shortNameKey: "platformShortQqMusic",
    url: "https://u.y.qq.com/cgi-bin/musicu.fcg?data=%7B%22toplist%22%3A%7B%22module%22%3A%22musicToplist.ToplistInfoServer%22%2C%22method%22%3A%22GetDetail%22%2C%22param%22%3A%7B%22topId%22%3A26%2C%22num%22%3A30%7D%7D%7D",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://y.qq.com/", Accept: JSON_ACCEPT }
  },
  toutiao: {
    id: "toutiao",
    group: "news",
    nameKey: "platformToutiao",
    shortNameKey: "platformShortToutiao",
    url: "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.toutiao.com/", Accept: JSON_ACCEPT }
  },
  tencent: {
    id: "tencent",
    group: "news",
    nameKey: "platformTencent",
    shortNameKey: "platformShortTencent",
    url: "https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=50",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://news.qq.com/", Accept: JSON_ACCEPT }
  },
  thepaper: {
    id: "thepaper",
    group: "news",
    nameKey: "platformThepaper",
    shortNameKey: "platformShortThepaper",
    url: "https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.thepaper.cn/", Accept: JSON_ACCEPT }
  },
  netease: {
    id: "netease",
    group: "news",
    nameKey: "platformNetease",
    shortNameKey: "platformShortNetease",
    url: "https://m.163.com/fe/api/hot/news/flow",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.163.com/", Accept: JSON_ACCEPT }
  },
  kr36: {
    id: "kr36",
    group: "tech",
    nameKey: "platformKr36",
    shortNameKey: "platformShortKr36",
    method: "POST",
    url: "https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot",
    body: KR36_HOT_RANK_BODY,
    headers: {
      "User-Agent": DESKTOP_USER_AGENT,
      "Content-Type": "application/json",
      Referer: "https://36kr.com/",
      Accept: JSON_ACCEPT
    }
  },
  ithome: {
    id: "ithome",
    group: "tech",
    nameKey: "platformIthome",
    shortNameKey: "platformShortIthome",
    url: "https://api.ithome.com/json/newslist/news",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://www.ithome.com/", Accept: JSON_ACCEPT }
  },
  juejin: {
    id: "juejin",
    group: "tech",
    nameKey: "platformJuejin",
    shortNameKey: "platformShortJuejin",
    url: "https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://juejin.cn/", Accept: JSON_ACCEPT }
  },
  sspai: {
    id: "sspai",
    group: "tech",
    nameKey: "platformSspai",
    shortNameKey: "platformShortSspai",
    url: "https://sspai.com/api/v1/article/tag/page/get?limit=30&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://sspai.com/", Accept: JSON_ACCEPT }
  },
  csdn: {
    id: "csdn",
    group: "tech",
    nameKey: "platformCsdn",
    shortNameKey: "platformShortCsdn",
    url: "https://blog.csdn.net/phoenix/web/blog/hot-rank?page=0&pageSize=30",
    headers: { "User-Agent": DESKTOP_USER_AGENT, Referer: "https://blog.csdn.net/", Accept: JSON_ACCEPT }
  }
});

export interface PlatformSnapshot {
  readonly platform: PlatformId;
  readonly items: readonly TrendItem[];
  readonly fetchedAt: number;
  readonly error?: string;
  readonly errorCode?: HotTrendsErrorCode;
  readonly stale?: boolean;
}

export interface HotTrendsSettings {
  readonly refreshIntervalMs: RefreshIntervalMs;
  readonly autoRefreshEnabled: boolean;
  readonly selectedPlatform: FilterPlatform;
  /** 用户启用显示的平台列表（按 PLATFORM_ORDER 排序，至少保留 1 个） */
  readonly enabledPlatforms: readonly PlatformId[];
  /** 全部平台时的展示模式：默认 cards（一平台一卡片），可切换为 list（纵向分组列表） */
  readonly viewMode: HotTrendsViewMode;
}

export const DEFAULT_SETTINGS: HotTrendsSettings = Object.freeze({
  refreshIntervalMs: DEFAULT_REFRESH_INTERVAL_MS,
  autoRefreshEnabled: true,
  selectedPlatform: "all",
  enabledPlatforms: PLATFORM_ORDER,
  viewMode: "cards"
});

export interface HttpRequestOptions {
  readonly method?: "GET" | "POST";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly timeoutMs: number;
}

export type HttpRequester = (url: string, options: HttpRequestOptions) => Promise<unknown>;

export interface HostHttpResponse {
  readonly statusCode: number;
  readonly body: string;
}

export function isPlatformId(value: unknown): value is PlatformId {
  return typeof value === "string" && PLATFORM_SET.has(value);
}

export function isRefreshIntervalMs(value: unknown): value is RefreshIntervalMs {
  return typeof value === "number" && (REFRESH_INTERVAL_OPTIONS as readonly number[]).includes(value);
}

export function isViewMode(value: unknown): value is HotTrendsViewMode {
  return value === "cards" || value === "list";
}

/** 格式化更新时间 HH:mm:ss */
export function formatClockTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "--:--:--";
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 解析宿主 network_http_request 返回结构（兼容 0~2 层 { success: true, data } 包装） */
export function parseHostHttpResponse(raw: unknown, maxBytes = NETWORK_CONFIG.maxResponseBytes): HostHttpResponse {
  let current: unknown = raw;
  for (let depth = 0; depth < 2 && isRecord(current) && current.success === true && isRecord(current.data); depth++) {
    current = current.data;
  }
  if (!isRecord(current) || !Number.isInteger(current.statusCode) || typeof current.body !== "string") {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  const statusCode = current.statusCode as number;
  if (statusCode < 100 || statusCode > 599) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  if (current.body.length > maxBytes || new TextEncoder().encode(current.body).byteLength > maxBytes) {
    throw new HotTrendsError("INVALID_RESPONSE", undefined, t("errResponseTooLarge"));
  }
  return { statusCode, body: current.body };
}

function extractErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string") return error.code;
  return "";
}

/** 经宿主网络通道请求并解析 JSON（兼容顶层对象与顶层数组如 V2EX） */
export async function requestJson(
  requester: HttpRequester,
  url: string,
  options?: {
    method?: "GET" | "POST";
    headers?: Readonly<Record<string, string>>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
  }
): Promise<unknown> {
  const timeoutMs = options?.timeoutMs ?? NETWORK_CONFIG.timeoutMs;
  const maxBytes = options?.maxBytes ?? NETWORK_CONFIG.maxResponseBytes;
  let raw: unknown;
  try {
    raw = await requester(url, {
      method: options?.method ?? "GET",
      headers: options?.headers,
      ...(options?.body !== undefined ? { body: options.body } : {}),
      timeoutMs
    });
  } catch (error: unknown) {
    if (error instanceof HotTrendsError) throw error;
    const code = extractErrorCode(error);
    const msg = error instanceof Error ? error.message : String(error);
    if (/TIMEOUT/i.test(code) || /timed?\s*out/i.test(msg)) {
      throw new HotTrendsError("TIMEOUT");
    }
    throw new HotTrendsError("TRANSPORT_ERROR", undefined, code || undefined);
  }

  const response = parseHostHttpResponse(raw, maxBytes);
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new HotTrendsError("HTTP_ERROR", response.statusCode);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  if (!isRecord(parsed) && !Array.isArray(parsed)) {
    throw new HotTrendsError("INVALID_RESPONSE");
  }
  return parsed;
}

/** 抓取单个平台实时热搜（支持 GET/POST；存在同源官方备用接口时自动回退） */
export async function fetchSinglePlatform(
  platform: PlatformId,
  requester: HttpRequester,
  now = Date.now()
): Promise<PlatformSnapshot> {
  const meta = PLATFORM_META[platform];
  try {
    const payload = await requestJson(requester, meta.url, {
      method: meta.method ?? "GET",
      headers: meta.headers,
      body: meta.body
    });
    const items = parsePlatformPayload(platform, payload);
    return { platform, items, fetchedAt: now };
  } catch (primaryError: unknown) {
    let fallbackError: unknown;
    if (meta.fallbackUrl) {
      try {
        const fallbackPayload = await requestJson(requester, meta.fallbackUrl, {
          method: "GET",
          headers: meta.headers
        });
        const items = parsePlatformPayload(platform, fallbackPayload);
        return { platform, items, fetchedAt: now };
      } catch (err: unknown) {
        fallbackError = err;
      }
    }
    const chosenError =
      primaryError instanceof HotTrendsError
        ? primaryError
        : fallbackError instanceof HotTrendsError
          ? fallbackError
          : primaryError;
    const err =
      chosenError instanceof HotTrendsError
        ? chosenError
        : new HotTrendsError(
            "TRANSPORT_ERROR",
            undefined,
            chosenError instanceof Error ? chosenError.message : undefined
          );
    return {
      platform,
      items: [],
      fetchedAt: now,
      error: err.message,
      errorCode: err.code
    };
  }
}

/** 带并发上限的异步映射，防止 20 个平台同时建连引发拥塞 */
async function mapWithConcurrency<T, R>(
  list: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (list.length === 0) return [];
  const results = new Array<R>(list.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), list.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < list.length) {
        const current = nextIndex++;
        results[current] = await worker(list[current]);
      }
    })
  );
  return results;
}

/** 并发抓取指定平台列表，单平台异常不拖垮其余平台，并在存在有效旧缓存时按 stale 标记保留 */
export async function fetchPlatformsTrends(
  platforms: readonly PlatformId[],
  requester: HttpRequester,
  previousSnapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>> = {},
  now = Date.now()
): Promise<Record<PlatformId, PlatformSnapshot>> {
  const results = await mapWithConcurrency(platforms, NETWORK_CONFIG.maxConcurrency, (platform) =>
    fetchSinglePlatform(platform, requester, now)
  );
  const merged: Partial<Record<PlatformId, PlatformSnapshot>> = { ...previousSnapshots };

  for (const snap of results) {
    if (!snap.error && snap.items.length > 0) {
      merged[snap.platform] = snap;
      continue;
    }
    const prev = previousSnapshots[snap.platform];
    if (prev && prev.items.length > 0 && now - prev.fetchedAt <= NETWORK_CONFIG.staleMaxAgeMs) {
      merged[snap.platform] = {
        platform: snap.platform,
        items: prev.items,
        fetchedAt: prev.fetchedAt,
        error: snap.error,
        errorCode: snap.errorCode,
        stale: true
      };
    } else {
      merged[snap.platform] = snap;
    }
  }
  return merged as Record<PlatformId, PlatformSnapshot>;
}

/* ========================== 缓存、设置与筛选 ========================== */

/** 规范化用户启用的平台集合：按 PLATFORM_ORDER 去重排序，若非法或为空则回退全部平台 */
export function normalizeEnabledPlatforms(raw: unknown): readonly PlatformId[] {
  if (!Array.isArray(raw)) return PLATFORM_ORDER;
  const picked = new Set<PlatformId>();
  for (const item of raw) {
    if (isPlatformId(item)) picked.add(item);
  }
  if (picked.size === 0) return PLATFORM_ORDER;
  return PLATFORM_ORDER.filter((id) => picked.has(id));
}

export function parseStoredSettings(raw: unknown): HotTrendsSettings {
  if (!isRecord(raw)) return DEFAULT_SETTINGS;
  const refreshIntervalMs = isRefreshIntervalMs(raw.refreshIntervalMs)
    ? raw.refreshIntervalMs
    : DEFAULT_SETTINGS.refreshIntervalMs;
  const autoRefreshEnabled =
    typeof raw.autoRefreshEnabled === "boolean"
      ? raw.autoRefreshEnabled && refreshIntervalMs > 0
      : refreshIntervalMs > 0;
  const enabledPlatforms = normalizeEnabledPlatforms(raw.enabledPlatforms);
  const enabledSet = new Set<PlatformId>(enabledPlatforms);
  const selectedPlatform: FilterPlatform =
    raw.selectedPlatform === "all" || (isPlatformId(raw.selectedPlatform) && enabledSet.has(raw.selectedPlatform))
      ? raw.selectedPlatform
      : DEFAULT_SETTINGS.selectedPlatform;
  const viewMode: HotTrendsViewMode = isViewMode(raw.viewMode) ? raw.viewMode : DEFAULT_SETTINGS.viewMode;
  return { refreshIntervalMs, autoRefreshEnabled, selectedPlatform, enabledPlatforms, viewMode };
}

function isValidCachedItem(raw: unknown, expectedPlatform: PlatformId): raw is TrendItem {
  if (!isRecord(raw)) return false;
  if (typeof raw.id !== "string" || !raw.id) return false;
  if (raw.platform !== expectedPlatform) return false;
  if (typeof raw.rank !== "number" || !Number.isInteger(raw.rank) || raw.rank <= 0) return false;
  if (typeof raw.title !== "string" || !raw.title.trim()) return false;
  if (sanitizeHttpUrl(raw.url) === null) return false;
  return true;
}

/** 校验并读取本地持久化缓存（丢弃损坏、非法 URL 或超期快照） */
export function parseCachedSnapshots(
  raw: unknown,
  now = Date.now(),
  maxAgeMs = NETWORK_CONFIG.staleMaxAgeMs
): Partial<Record<PlatformId, PlatformSnapshot>> {
  if (!isRecord(raw)) return {};
  const out: Partial<Record<PlatformId, PlatformSnapshot>> = {};
  for (const platform of PLATFORM_ORDER) {
    const entry = raw[platform];
    if (!isRecord(entry)) continue;
    const fetchedAt = typeof entry.fetchedAt === "number" ? entry.fetchedAt : NaN;
    if (!Number.isFinite(fetchedAt) || fetchedAt <= 0 || now - fetchedAt > maxAgeMs || fetchedAt > now + 60_000) {
      continue;
    }
    if (!Array.isArray(entry.items)) continue;
    const validItems = entry.items.filter((item): item is TrendItem => isValidCachedItem(item, platform));
    if (validItems.length === 0) continue;
    out[platform] = {
      platform,
      items: validItems.slice(0, NETWORK_CONFIG.maxItemsPerPlatform),
      fetchedAt
    };
  }
  return out;
}

/** 序列化仅包含成功真实数据的缓存对象 */
export function serializeCacheSnapshots(
  snapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>>
): Partial<Record<PlatformId, { platform: PlatformId; items: readonly TrendItem[]; fetchedAt: number }>> {
  const payload: Partial<Record<PlatformId, { platform: PlatformId; items: readonly TrendItem[]; fetchedAt: number }>> =
    {};
  for (const platform of PLATFORM_ORDER) {
    const snap = snapshots[platform];
    if (!snap || snap.items.length === 0) continue;
    payload[platform] = {
      platform,
      items: snap.items,
      fetchedAt: snap.fetchedAt
    };
  }
  return payload;
}

/** 按关键词过滤热搜条目（匹配标题、摘要、标签及平台名称，支持空格多关键词 AND 匹配） */
export function filterTrendItems(items: readonly TrendItem[], query: string, platformLabel?: string): TrendItem[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [...items];

  const platformHaystack = (platformLabel ?? "").toLowerCase();
  return items.filter((item) => {
    const haystack = `${item.title} ${item.summary ?? ""} ${item.badge ?? ""} ${platformHaystack}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

/** 判断当前缓存是否全部在自动刷新周期内仍然新鲜 */
export function areSnapshotsFresh(
  platforms: readonly PlatformId[],
  snapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>>,
  ttlMs: number,
  now = Date.now()
): boolean {
  if (ttlMs <= 0) return false;
  return platforms.every((platform) => {
    const snap = snapshots[platform];
    return Boolean(snap && snap.items.length > 0 && !snap.error && now - snap.fetchedAt < ttlMs);
  });
}

/** 获取刷新间隔的本地化文案 */
export function formatScheduleLabel(settings: HotTrendsSettings): string {
  if (settings.refreshIntervalMs === 0) return t("scheduleManualOnly");
  if (!settings.autoRefreshEnabled) return t("schedulePaused");
  return t("scheduleEveryMinutes", { minutes: Math.round(settings.refreshIntervalMs / 60_000) });
}

export function intervalOptionLabel(intervalMs: RefreshIntervalMs): string {
  switch (intervalMs) {
    case 60_000:
      return t("interval1m");
    case 300_000:
      return t("interval5m");
    case 600_000:
      return t("interval10m");
    case 900_000:
      return t("interval15m");
    case 1_800_000:
      return t("interval30m");
    case 0:
      return t("intervalOff");
  }
}
