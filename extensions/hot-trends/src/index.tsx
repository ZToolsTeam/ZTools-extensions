/**
 * 热搜榜（Hot Trends）声明式 UI 入口
 *
 * 布局选型：布局一（全部平台默认使用分组卡片看板 sectionLayout="cards"，单平台切回全宽列表）
 * - 第 1 层：搜索框 + 按四大类分组的平台切换下拉框（List.Dropdown，仅展示已启用平台）
 * - 第 2 层：单行状态条（加载进度/更新时间/定时刷新状态 + 手动刷新、显示平台 2 个全局动作）
 * - 第 3 层：按已启用平台分卡展示（单卡默认可见前 10 条、可滚动看前 20 条），可切换列表视图或查看单平台完整榜单
 * - 第 4 层：底部操作栏（Enter 打开网页、Ctrl/⌘+Enter 复制标题与链接、Ctrl/⌘+E 配置显示平台、Ctrl/⌘+K 动作面板）
 */
import React, {
  List,
  Detail,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  LocalStorage,
  showToast,
  Toast,
  getHostTransport,
  useState,
  useEffect,
  useRef,
  useLocale,
  useNavigation,
  type ListItemAccessory
} from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";
import { PlatformConfigView } from "./platform-config-view.js";
import {
  CACHE_STORAGE_KEY,
  DEFAULT_REFRESH_INTERVAL_MS,
  DEFAULT_SETTINGS,
  NETWORK_CONFIG,
  PLATFORM_GROUPS,
  PLATFORM_META,
  REFRESH_INTERVAL_OPTIONS,
  SETTINGS_STORAGE_KEY,
  HotTrendsError,
  areSnapshotsFresh,
  cleanSingleLine,
  fetchPlatformsTrends,
  filterTrendItems,
  formatClockTime,
  formatScheduleLabel,
  intervalOptionLabel,
  isPlatformId,
  normalizeEnabledPlatforms,
  parseCachedSnapshots,
  parseStoredSettings,
  resolveItemBadge,
  resolveItemHotText,
  serializeCacheSnapshots,
  type FilterPlatform,
  type HotTrendsSettings,
  type HttpRequester,
  type PlatformId,
  type PlatformSnapshot,
  type RefreshIntervalMs,
  type TrendItem
} from "./sources.js";

interface PreloadNetworkReply {
  success?: boolean;
  data?: unknown;
  error?: { code?: string; message?: string };
}

type PreloadNetworkMethod = (request: {
  messageId: string;
  timeoutMs: number;
  params: {
    method: string;
    url: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
    timeout: number;
  };
}) => Promise<PreloadNetworkReply>;

interface PreloadBridgeRoot {
  __ztoolsElectron?: {
    transport?: {
      methods?: {
        network_http_request?: PreloadNetworkMethod;
      };
    };
  };
  window?: {
    __ztoolsElectron?: {
      transport?: {
        methods?: {
          network_http_request?: PreloadNetworkMethod;
        };
      };
    };
  };
}

let preloadMessageSeq = 0;

/**
 * 创建宿主网络请求通道（支持 GET / POST 与请求体）：
 * 1. 优先使用声明式 SDK 标准通道 `getHostTransport().call("network_http_request", ...)`；
 * 2. 兼容仅暴露 preload `__ztoolsElectron.transport.methods.network_http_request` 的宿主或测试环境；
 * 3. 若宿主不支持网络能力，返回 null，由调用方如实报错。
 */
function createHostRequester(): HttpRequester | null {
  const transport = getHostTransport();
  if (transport) {
    return (url, options) =>
      transport.call(
        "network_http_request",
        {
          method: options.method ?? "GET",
          url,
          ...(options.headers ? { headers: options.headers } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          timeout: options.timeoutMs
        },
        { timeoutMs: options.timeoutMs + 3000 }
      );
  }

  const root = globalThis as unknown as PreloadBridgeRoot;
  const preloadMethod =
    root.window?.__ztoolsElectron?.transport?.methods?.network_http_request ??
    root.__ztoolsElectron?.transport?.methods?.network_http_request;
  if (typeof preloadMethod !== "function") return null;

  return async (url, options) => {
    const reply = await preloadMethod({
      messageId: `hot_trends_${Date.now()}_${++preloadMessageSeq}`,
      timeoutMs: options.timeoutMs + 3000,
      params: {
        method: options.method ?? "GET",
        url,
        ...(options.headers ? { headers: options.headers } : {}),
        ...(options.body !== undefined ? { body: options.body } : {}),
        timeout: options.timeoutMs
      }
    });
    if (!reply || reply.success !== true) {
      const code = reply?.error?.code;
      const err = new Error(resolveErrorMessage(reply?.error, t("errTransport")));
      if (code) Object.assign(err, { code });
      throw err;
    }
    return reply.data;
  };
}

/** 写入剪贴板并在确认成功后提示；写入失败时如实提示失败原因 */
async function copyTextWithFeedback(text: string, successTitle: string, successMessage?: string): Promise<void> {
  try {
    await Clipboard.copy(text);
  } catch (error: unknown) {
    await showToast(Toast.Style.Failure, t("toastCopyFailed"), resolveErrorMessage(error, t("toastCopyFailed")));
    return;
  }
  await showToast(Toast.Style.Success, successTitle, successMessage);
}

/** 二级详情页：查看完整标题、摘要与元信息 */
function TrendDetailView(props: {
  item: TrendItem;
  fetchedAt: number;
  onRefreshCurrent: () => Promise<void>;
}) {
  useLocale();
  const { item, fetchedAt, onRefreshCurrent } = props;
  const platformName = t(PLATFORM_META[item.platform].nameKey);
  const displayHotText = resolveItemHotText(item);
  const displayBadge = resolveItemBadge(item.badge);
  const body = item.summary ? item.summary : t("detailNoSummary");
  const markdown = `# ${item.rank}. ${item.title}\n\n${body}`;

  return (
    <Detail
      navigationTitle={t("detailNavTitle", { platform: platformName })}
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title={t("detailMetaPlatform")} text={platformName} icon={Icon.Globe} />
          <Detail.Metadata.Label title={t("detailMetaRank")} text={`#${item.rank}`} />
          {displayHotText ? <Detail.Metadata.Label title={t("detailMetaHeat")} text={displayHotText} /> : null}
          {displayBadge ? <Detail.Metadata.Label title={t("detailMetaBadge")} text={displayBadge} /> : null}
          <Detail.Metadata.Label title={t("detailMetaUpdatedAt")} text={formatClockTime(fetchedAt)} icon={Icon.Clock} />
          <Detail.Metadata.Separator />
          <Detail.Metadata.Link title={t("detailMetaLink")} target={item.url} text={t("detailMetaOpenLink")} />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <Action.OpenInBrowser title={t("actionOpenBrowser")} url={item.url} />
          <Action
            title={t("actionCopyTitleAndUrl")}
            icon={Icon.CopyClipboard}
            onAction={() => copyTextWithFeedback(`${item.title}\n${item.url}`, t("toastCopiedTitleAndUrl"), item.title)}
          />
          <Action
            title={t("actionCopyTitle")}
            icon={Icon.Clipboard}
            shortcut={{ modifiers: ["ctrl"], key: "c" }}
            onAction={() => copyTextWithFeedback(item.title, t("toastCopiedTitle"), item.title)}
          />
          <Action
            title={t("actionCopyUrl")}
            icon={Icon.Link}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "c" }}
            onAction={() => copyTextWithFeedback(item.url, t("toastCopiedUrl"), item.url)}
          />
          <Action
            title={t("actionRefreshPlatform", { platform: platformName })}
            icon={Icon.ArrowClockwise}
            shortcut={{ modifiers: ["ctrl"], key: "r" }}
            onAction={onRefreshCurrent}
          />
        </ActionPanel>
      }
    />
  );
}

function resolveLatestFetchedAt(
  platforms: readonly PlatformId[],
  snapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>>
): number {
  let latest = 0;
  for (const platform of platforms) {
    const snap = snapshots[platform];
    if (snap && snap.fetchedAt > latest && snap.items.length > 0) {
      latest = snap.fetchedAt;
    }
  }
  return latest;
}

/** 构建顶部单行状态摘要（严格按已启用平台统计） */
function buildSummaryText(params: {
  selectedPlatform: FilterPlatform;
  enabledPlatforms: readonly PlatformId[];
  globalError: string;
  loading: boolean;
  snapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>>;
  scheduleText: string;
}): string {
  const { selectedPlatform, enabledPlatforms, globalError, loading, snapshots, scheduleText } = params;
  if (globalError) {
    return selectedPlatform === "all"
      ? t("summaryAllError", { error: globalError })
      : t("summarySingleError", { platform: t(PLATFORM_META[selectedPlatform].nameKey), error: globalError });
  }
  if (loading && enabledPlatforms.every((p) => !snapshots[p])) {
    return t("summaryLoading");
  }

  if (selectedPlatform !== "all") {
    const snap = snapshots[selectedPlatform];
    const platformName = t(PLATFORM_META[selectedPlatform].nameKey);
    if (!snap) return t("summaryLoading");
    if (snap.error && snap.items.length === 0) {
      return t("summarySingleError", { platform: platformName, error: snap.error });
    }
    if (snap.stale && snap.error) {
      return t("summarySingleStale", {
        platform: platformName,
        time: formatClockTime(snap.fetchedAt),
        error: snap.error
      });
    }
    return t("summarySingleOk", {
      platform: platformName,
      count: snap.items.length,
      time: formatClockTime(snap.fetchedAt),
      schedule: scheduleText
    });
  }

  let loadedPlatforms = 0;
  let totalItems = 0;
  const failedShorts: string[] = [];
  for (const p of enabledPlatforms) {
    const snap = snapshots[p];
    if (snap && snap.items.length > 0 && !snap.stale) {
      loadedPlatforms += 1;
      totalItems += snap.items.length;
    } else if (snap && snap.items.length > 0 && snap.stale) {
      totalItems += snap.items.length;
      failedShorts.push(t(PLATFORM_META[p].shortNameKey));
    } else if (snap?.error) {
      failedShorts.push(t(PLATFORM_META[p].shortNameKey));
    }
  }
  const latestTime = formatClockTime(resolveLatestFetchedAt(enabledPlatforms, snapshots));
  if (failedShorts.length === enabledPlatforms.length && totalItems === 0) {
    const firstErr = resolveErrorMessage(snapshots[enabledPlatforms[0]]?.error, t("errTransport"));
    return t("summaryAllError", { error: firstErr });
  }
  if (failedShorts.length > 0) {
    const failedSummary =
      failedShorts.length <= 3 ? failedShorts.join(" / ") : `${failedShorts.slice(0, 3).join(" / ")} +${failedShorts.length - 3}`;
    return t("summaryAllPartial", {
      loaded: loadedPlatforms,
      total: enabledPlatforms.length,
      failed: failedSummary,
      count: totalItems,
      time: latestTime,
      schedule: scheduleText
    });
  }
  return t("summaryAllOk", {
    loaded: loadedPlatforms,
    total: enabledPlatforms.length,
    count: totalItems,
    time: latestTime,
    schedule: scheduleText
  });
}

interface ActionHandlers {
  readonly onPlatformChange: (value: string) => void;
  readonly onIntervalSelect: (intervalMs: RefreshIntervalMs) => Promise<void>;
  readonly onToggleAutoRefresh: () => Promise<void>;
  readonly onToggleViewMode: () => Promise<void>;
  readonly onManualRefresh: (singlePlatform?: PlatformId) => Promise<void>;
  readonly onOpenPlatformConfig: () => void;
  readonly onOpenTrendDetail: (item: TrendItem, fetchedAt: number) => void;
}

/** 构造共享动作：配置显示平台、切换卡片/列表视图、定时刷新启停与间隔、快速切榜 */
function renderSharedSettingsActions(settings: HotTrendsSettings, handlers: ActionHandlers) {
  const { selectedPlatform, enabledPlatforms, viewMode } = settings;
  const isAutoActive = settings.autoRefreshEnabled && settings.refreshIntervalMs > 0;
  const isCardsMode = selectedPlatform === "all" && viewMode === "cards";
  return (
    <>
      <Action
        title={t("actionManagePlatforms")}
        icon={Icon.Gear}
        shortcut={{ modifiers: ["ctrl"], key: "e" }}
        onAction={handlers.onOpenPlatformConfig}
      />
      <Action
        title={isCardsMode ? t("actionSwitchToListView") : t("actionSwitchToCardView")}
        icon={isCardsMode ? Icon.List : Icon.AppWindow}
        shortcut={{ modifiers: ["ctrl"], key: "l" }}
        onAction={handlers.onToggleViewMode}
      />
      <Action
        title={isAutoActive ? t("pauseAutoRefreshBtn") : t("resumeAutoRefreshBtn")}
        icon={isAutoActive ? Icon.Pause : Icon.Play}
        onAction={handlers.onToggleAutoRefresh}
      />
      <ActionPanel.Submenu title={t("submenuAutoRefresh")} icon={Icon.Clock}>
        {REFRESH_INTERVAL_OPTIONS.map((intervalMs) => {
          const isActive =
            intervalMs === 0
              ? !settings.autoRefreshEnabled || settings.refreshIntervalMs === 0
              : settings.autoRefreshEnabled && settings.refreshIntervalMs === intervalMs;
          return (
            <Action
              key={`interval-${intervalMs}`}
              title={intervalOptionLabel(intervalMs)}
              icon={isActive ? Icon.CheckCircle : Icon.Clock}
              onAction={() => handlers.onIntervalSelect(intervalMs)}
            />
          );
        })}
      </ActionPanel.Submenu>
      <ActionPanel.Submenu title={t("submenuSwitchPlatform")} icon={Icon.Filter}>
        <Action
          title={t("platformAll")}
          icon={selectedPlatform === "all" ? Icon.CheckCircle : Icon.Globe}
          onAction={() => handlers.onPlatformChange("all")}
        />
        {enabledPlatforms.map((p) => (
          <Action
            key={`switch-${p}`}
            title={t(PLATFORM_META[p].nameKey)}
            icon={selectedPlatform === p ? Icon.CheckCircle : Icon.List}
            onAction={() => handlers.onPlatformChange(p)}
          />
        ))}
      </ActionPanel.Submenu>
    </>
  );
}

/** 构建单条热搜行及其全键盘动作面板 */
function renderTrendRow(
  item: TrendItem,
  fetchedAt: number,
  settings: HotTrendsSettings,
  handlers: ActionHandlers,
  compactCardRow = false
) {
  const platformName = t(PLATFORM_META[item.platform].nameKey);
  const displayBadge = resolveItemBadge(item.badge);
  const displayHotText = resolveItemHotText(item);
  const accessories: ListItemAccessory[] = [];
  if (displayBadge) accessories.push({ tag: displayBadge });
  if (displayHotText) accessories.push({ text: displayHotText });
  // 卡片模式下保持单行紧凑排版（精确展示首屏前 10 条），完整摘要可在详情页或单平台列表查看
  const subtitle = !compactCardRow && item.summary ? cleanSingleLine(item.summary, 84) : undefined;

  return (
    <List.Item
      key={item.id}
      id={item.id}
      title={`${item.rank}. ${item.title}`}
      subtitle={subtitle}
      icon={compactCardRow ? undefined : Icon.Globe}
      accessories={accessories}
      keywords={[item.title, displayBadge ?? "", platformName]}
      actions={
        <ActionPanel>
          <Action.OpenInBrowser title={t("actionOpenBrowser")} url={item.url} />
          <Action
            title={t("actionCopyTitleAndUrl")}
            icon={Icon.CopyClipboard}
            onAction={() => copyTextWithFeedback(`${item.title}\n${item.url}`, t("toastCopiedTitleAndUrl"), item.title)}
          />
          <ActionPanel.Section>
            <Action
              title={t("actionViewDetail")}
              icon={Icon.Document}
              shortcut={{ modifiers: ["ctrl"], key: "i" }}
              onAction={() => handlers.onOpenTrendDetail(item, fetchedAt)}
            />
            <Action
              title={t("actionCopyTitle")}
              icon={Icon.Clipboard}
              shortcut={{ modifiers: ["ctrl"], key: "c" }}
              onAction={() => copyTextWithFeedback(item.title, t("toastCopiedTitle"), item.title)}
            />
            <Action
              title={t("actionCopyUrl")}
              icon={Icon.Link}
              shortcut={{ modifiers: ["ctrl", "shift"], key: "c" }}
              onAction={() => copyTextWithFeedback(item.url, t("toastCopiedUrl"), item.url)}
            />
          </ActionPanel.Section>
          <ActionPanel.Section>
            <Action
              title={
                settings.selectedPlatform === "all"
                  ? t("actionRefreshAll")
                  : t("actionRefreshPlatform", { platform: platformName })
              }
              icon={Icon.ArrowClockwise}
              shortcut={{ modifiers: ["ctrl"], key: "r" }}
              onAction={() => handlers.onManualRefresh()}
            />
            {settings.selectedPlatform === "all" ? (
              <Action
                title={t("actionSwitchToSingle", { platform: platformName })}
                icon={Icon.ArrowRight}
                onAction={() => handlers.onPlatformChange(item.platform)}
              />
            ) : (
              <Action
                title={t("actionBackToAll")}
                icon={Icon.ArrowLeft}
                onAction={() => handlers.onPlatformChange("all")}
              />
            )}
            {renderSharedSettingsActions(settings, handlers)}
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}

/** 按当前视图构建已启用平台的分组节点 */
function buildPlatformSections(params: {
  settings: HotTrendsSettings;
  snapshots: Readonly<Partial<Record<PlatformId, PlatformSnapshot>>>;
  queryTrimmed: string;
  collapsedPlatforms: Readonly<Record<string, boolean>>;
  onToggleCollapse: (platform: PlatformId, collapsed: boolean) => void;
  handlers: ActionHandlers;
}): Array<ReturnType<typeof List.Section>> {
  const { settings, snapshots, queryTrimmed, collapsedPlatforms, onToggleCollapse, handlers } = params;
  const sections: Array<ReturnType<typeof List.Section>> = [];

  if (settings.selectedPlatform === "all") {
    const isCardsMode = settings.viewMode === "cards";
    const previewLimit = isCardsMode ? NETWORK_CONFIG.cardViewPreviewLimit : NETWORK_CONFIG.allViewPreviewLimit;
    for (const p of settings.enabledPlatforms) {
      const snap = snapshots[p];
      if (!snap) continue;
      const platformName = t(PLATFORM_META[p].nameKey);
      const filtered = filterTrendItems(snap.items, queryTrimmed, platformName);
      const displayItems = queryTrimmed ? filtered : filtered.slice(0, previewLimit);

      if (displayItems.length === 0 && queryTrimmed) continue;
      if (displayItems.length === 0 && !snap.error) continue;

      const subtitle =
        snap.error && displayItems.length === 0
          ? t("sectionSubtitleFailed", { error: snap.error })
          : snap.stale
            ? t("sectionSubtitleStale", { count: snap.items.length, time: formatClockTime(snap.fetchedAt) })
            : !queryTrimmed && snap.items.length > displayItems.length
              ? t("sectionSubtitleCountPreview", {
                  shown: displayItems.length,
                  total: snap.items.length,
                  time: formatClockTime(snap.fetchedAt)
                })
              : t("sectionSubtitleCount", {
                  count: displayItems.length,
                  time: formatClockTime(snap.fetchedAt)
                });

      sections.push(
        <List.Section
          key={`section-${p}`}
          id={`section-${p}`}
          title={platformName}
          subtitle={subtitle}
          collapsible={!isCardsMode}
          collapsed={!isCardsMode && Boolean(collapsedPlatforms[p])}
          onCollapseChange={!isCardsMode ? (nextCollapsed) => onToggleCollapse(p, nextCollapsed) : undefined}
          keepWhenEmpty={Boolean(snap.error && !queryTrimmed)}
          headerActions={[
            {
              id: `view-${p}`,
              title: t("sectionActionViewAll"),
              icon: Icon.ArrowRight,
              onAction: () => handlers.onPlatformChange(p)
            },
            {
              id: `refresh-${p}`,
              title: t("sectionActionRefreshOne"),
              icon: Icon.ArrowClockwise,
              onAction: () => handlers.onManualRefresh(p)
            }
          ]}
        >
          {displayItems.map((item) => renderTrendRow(item, snap.fetchedAt, settings, handlers, isCardsMode))}
        </List.Section>
      );
    }
    return sections;
  }

  const snap = snapshots[settings.selectedPlatform];
  if (snap && snap.items.length > 0) {
    const platformName = t(PLATFORM_META[settings.selectedPlatform].nameKey);
    const filtered = filterTrendItems(snap.items, queryTrimmed, platformName);
    if (filtered.length > 0) {
      const subtitle = snap.stale
        ? t("sectionSubtitleStale", { count: filtered.length, time: formatClockTime(snap.fetchedAt) })
        : t("sectionSubtitleCount", { count: filtered.length, time: formatClockTime(snap.fetchedAt) });
      sections.push(
        <List.Section
          key={`single-${settings.selectedPlatform}`}
          id={`single-${settings.selectedPlatform}`}
          title={platformName}
          subtitle={subtitle}
        >
          {filtered.map((item) => renderTrendRow(item, snap.fetchedAt, settings, handlers))}
        </List.Section>
      );
    }
  }
  return sections;
}

/** 根据手动刷新结果弹出准确反馈提示 */
async function notifyManualRefreshOutcome(
  targetPlatforms: readonly PlatformId[],
  merged: Readonly<Record<PlatformId, PlatformSnapshot>>
): Promise<void> {
  const failedNames: string[] = [];
  let okCount = 0;
  let totalItems = 0;
  for (const p of targetPlatforms) {
    const snap = merged[p];
    if (snap && !snap.error && snap.items.length > 0) {
      okCount += 1;
      totalItems += snap.items.length;
    } else {
      failedNames.push(t(PLATFORM_META[p].shortNameKey));
    }
  }
  if (okCount === 0) {
    const firstErr = resolveErrorMessage(merged[targetPlatforms[0]]?.error, t("errTransport"));
    await showToast(Toast.Style.Failure, t("toastRefreshFailedTitle"), firstErr);
  } else if (failedNames.length > 0) {
    const failedSummary =
      failedNames.length <= 4 ? failedNames.join(" / ") : `${failedNames.slice(0, 4).join(" / ")} +${failedNames.length - 4}`;
    await showToast(
      Toast.Style.Failure,
      t("toastRefreshPartialTitle"),
      t("toastRefreshPartialMsg", { failed: failedSummary })
    );
  } else {
    await showToast(
      Toast.Style.Success,
      t("toastRefreshSuccessTitle"),
      t("toastRefreshSuccessMsg", {
        loaded: okCount,
        total: targetPlatforms.length,
        count: totalItems
      })
    );
  }
}

/** 读取本地持久化设置与缓存（异常时弹窗反馈但不阻断联网） */
async function loadPersistedState(
  shouldNotify: () => boolean
): Promise<{ settings: HotTrendsSettings; cached: Partial<Record<PlatformId, PlatformSnapshot>> }> {
  let loadedSettings = DEFAULT_SETTINGS;
  try {
    const rawSettings = await LocalStorage.getItem<unknown>(SETTINGS_STORAGE_KEY);
    loadedSettings = parseStoredSettings(rawSettings);
  } catch (error: unknown) {
    if (shouldNotify()) {
      await showToast(
        Toast.Style.Failure,
        t("toastSettingsReadFailed"),
        resolveErrorMessage(error, t("toastSettingsReadFailed"))
      );
    }
  }

  let cached: Partial<Record<PlatformId, PlatformSnapshot>> = {};
  try {
    const rawCache = await LocalStorage.getItem<unknown>(CACHE_STORAGE_KEY);
    cached = parseCachedSnapshots(rawCache, Date.now(), NETWORK_CONFIG.staleMaxAgeMs);
  } catch (error: unknown) {
    if (shouldNotify()) {
      await showToast(
        Toast.Style.Failure,
        t("toastCacheReadFailed"),
        resolveErrorMessage(error, t("toastCacheReadFailed"))
      );
    }
  }
  return { settings: loadedSettings, cached };
}

/** 状态与定时刷新控制器 Hook（仅拉取已启用平台，含防竞态与卸载清理） */
function useHotTrendsController() {
  const [settings, setSettings] = useState<HotTrendsSettings>(DEFAULT_SETTINGS);
  const [snapshots, setSnapshots] = useState<Partial<Record<PlatformId, PlatformSnapshot>>>({});
  const [loading, setLoading] = useState<boolean>(true);
  const [globalError, setGlobalError] = useState<string>("");
  const [initialized, setInitialized] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const requestSeqRef = useRef<number>(0);
  const snapshotsRef = useRef<Partial<Record<PlatformId, PlatformSnapshot>>>({});
  const settingsRef = useRef<HotTrendsSettings>(DEFAULT_SETTINGS);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persistSettings = async (next: HotTrendsSettings): Promise<void> => {
    settingsRef.current = next;
    setSettings(next);
    try {
      await LocalStorage.setItem(SETTINGS_STORAGE_KEY, next);
    } catch (error: unknown) {
      if (mountedRef.current) {
        await showToast(
          Toast.Style.Failure,
          t("toastSettingsSaveFailed"),
          resolveErrorMessage(error, t("toastSettingsSaveFailed"))
        );
      }
    }
  };

  const refreshPlatforms = async (
    targetPlatforms: readonly PlatformId[],
    options: { manual: boolean; showLoadingState?: boolean }
  ): Promise<void> => {
    if (targetPlatforms.length === 0) return;
    const seq = ++requestSeqRef.current;
    const isCurrent = () => mountedRef.current && seq === requestSeqRef.current;

    if (options.showLoadingState !== false) setLoading(true);
    setGlobalError("");

    const requester = createHostRequester();
    if (!requester) {
      const err = new HotTrendsError("HOST_UNSUPPORTED");
      if (isCurrent()) {
        setGlobalError(err.message);
        setLoading(false);
        if (options.manual) await showToast(Toast.Style.Failure, t("toastRefreshFailedTitle"), err.message);
      }
      return;
    }

    try {
      const merged = await fetchPlatformsTrends(targetPlatforms, requester, snapshotsRef.current, Date.now());
      if (!isCurrent()) return;

      snapshotsRef.current = merged;
      setSnapshots(merged);

      const serializedCache = serializeCacheSnapshots(merged);
      if (Object.keys(serializedCache).length > 0) {
        try {
          await LocalStorage.setItem(CACHE_STORAGE_KEY, serializedCache);
        } catch (error: unknown) {
          if (isCurrent() && options.manual) {
            await showToast(
              Toast.Style.Failure,
              t("toastCacheWriteFailed"),
              resolveErrorMessage(error, t("toastCacheWriteFailed"))
            );
          }
        }
      }

      if (options.manual && isCurrent()) {
        await notifyManualRefreshOutcome(targetPlatforms, merged);
      }
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const msg = resolveErrorMessage(error, t("errTransport"));
      setGlobalError(msg);
      if (options.manual) await showToast(Toast.Style.Failure, t("toastRefreshFailedTitle"), msg);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async (): Promise<void> => {
      const { settings: loadedSettings, cached } = await loadPersistedState(() => !cancelled && mountedRef.current);
      if (cancelled || !mountedRef.current) return;

      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);
      if (Object.keys(cached).length > 0) {
        snapshotsRef.current = cached;
        setSnapshots(cached);
      }

      const initialTargets: readonly PlatformId[] =
        loadedSettings.selectedPlatform === "all" ? loadedSettings.enabledPlatforms : [loadedSettings.selectedPlatform];
      const freshnessTtl =
        loadedSettings.refreshIntervalMs > 0 ? loadedSettings.refreshIntervalMs : DEFAULT_REFRESH_INTERVAL_MS;

      setInitialized(true);
      if (areSnapshotsFresh(initialTargets, cached, freshnessTtl, Date.now())) {
        setLoading(false);
        return;
      }

      await refreshPlatforms(initialTargets, {
        manual: false,
        showLoadingState: initialTargets.every((p) => !cached[p])
      });
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 定时自动刷新调度：仅刷新当前视图内已启用的平台，卸载或参数变更时清理句柄 */
  useEffect(() => {
    if (!initialized || !settings.autoRefreshEnabled || settings.refreshIntervalMs <= 0) return;

    const timer = setInterval(() => {
      if (!mountedRef.current) return;
      const current = settingsRef.current;
      const targets: readonly PlatformId[] =
        current.selectedPlatform === "all" ? current.enabledPlatforms : [current.selectedPlatform];
      void refreshPlatforms(targets, { manual: false, showLoadingState: false });
    }, settings.refreshIntervalMs);

    return () => {
      clearInterval(timer);
    };
  }, [initialized, settings.autoRefreshEnabled, settings.refreshIntervalMs]);

  const handlePlatformChange = (value: string): void => {
    const current = settingsRef.current;
    const nextPlatform: FilterPlatform =
      value === "all" || (isPlatformId(value) && current.enabledPlatforms.includes(value)) ? value : "all";
    if (nextPlatform === current.selectedPlatform) return;
    void persistSettings({ ...current, selectedPlatform: nextPlatform });

    const targets: readonly PlatformId[] = nextPlatform === "all" ? current.enabledPlatforms : [nextPlatform];
    const missingTargets = targets.filter((p) => !snapshotsRef.current[p]?.items.length);
    if (missingTargets.length > 0) {
      void refreshPlatforms(missingTargets, { manual: false, showLoadingState: true });
    }
  };

  const handleUpdateEnabledPlatforms = async (next: readonly PlatformId[]): Promise<void> => {
    const normalized = normalizeEnabledPlatforms(next);
    const current = settingsRef.current;
    const nextSelected: FilterPlatform =
      current.selectedPlatform === "all" || normalized.includes(current.selectedPlatform)
        ? current.selectedPlatform
        : "all";
    await persistSettings({
      ...current,
      enabledPlatforms: normalized,
      selectedPlatform: nextSelected
    });

    const missingNewlyEnabled = normalized.filter((p) => !snapshotsRef.current[p]?.items.length);
    if (missingNewlyEnabled.length > 0) {
      void refreshPlatforms(missingNewlyEnabled, { manual: false, showLoadingState: false });
    }
  };

  const handleIntervalSelect = async (intervalMs: RefreshIntervalMs): Promise<void> => {
    const nextSettings: HotTrendsSettings = {
      ...settingsRef.current,
      refreshIntervalMs: intervalMs,
      autoRefreshEnabled: intervalMs > 0
    };
    await persistSettings(nextSettings);
    await showToast(Toast.Style.Success, t("toastScheduleUpdated"), formatScheduleLabel(nextSettings));
  };

  const handleToggleAutoRefresh = async (): Promise<void> => {
    const current = settingsRef.current;
    if (current.autoRefreshEnabled && current.refreshIntervalMs > 0) {
      await persistSettings({ ...current, autoRefreshEnabled: false });
      await showToast(Toast.Style.Success, t("toastSchedulePaused"), t("toastSchedulePausedMsg"));
      return;
    }
    const effectiveInterval: RefreshIntervalMs =
      current.refreshIntervalMs > 0 ? current.refreshIntervalMs : DEFAULT_REFRESH_INTERVAL_MS;
    await persistSettings({ ...current, refreshIntervalMs: effectiveInterval, autoRefreshEnabled: true });
    await showToast(
      Toast.Style.Success,
      t("toastScheduleResumed"),
      t("toastScheduleResumedMsg", { minutes: Math.round(effectiveInterval / 60_000) })
    );
  };

  const handleToggleViewMode = async (): Promise<void> => {
    const current = settingsRef.current;
    const isCurrentlyCards = current.selectedPlatform === "all" && current.viewMode === "cards";
    const nextViewMode = isCurrentlyCards ? "list" : "cards";
    const nextSelected: FilterPlatform = nextViewMode === "cards" ? "all" : current.selectedPlatform;
    await persistSettings({
      ...current,
      viewMode: nextViewMode,
      selectedPlatform: nextSelected
    });
    if (nextSelected === "all") {
      const missingTargets = current.enabledPlatforms.filter((p) => !snapshotsRef.current[p]?.items.length);
      if (missingTargets.length > 0) {
        void refreshPlatforms(missingTargets, { manual: false, showLoadingState: false });
      }
    }
    await showToast(
      Toast.Style.Success,
      nextViewMode === "cards" ? t("toastSwitchedToCardView") : t("toastSwitchedToListView")
    );
  };

  const handleManualRefresh = async (singlePlatform?: PlatformId): Promise<void> => {
    const current = settingsRef.current;
    const targets: readonly PlatformId[] = singlePlatform
      ? [singlePlatform]
      : current.selectedPlatform === "all"
        ? current.enabledPlatforms
        : [current.selectedPlatform];
    await refreshPlatforms(targets, { manual: true, showLoadingState: true });
  };

  return {
    settings,
    snapshots,
    loading,
    globalError,
    handlePlatformChange,
    handleUpdateEnabledPlatforms,
    handleIntervalSelect,
    handleToggleAutoRefresh,
    handleToggleViewMode,
    handleManualRefresh
  };
}

export default function Command() {
  useLocale();
  const { push } = useNavigation();

  const [searchText, setSearchText] = useState<string>("");
  const [collapsedPlatforms, setCollapsedPlatforms] = useState<Record<string, boolean>>({});
  const {
    settings,
    snapshots,
    loading,
    globalError,
    handlePlatformChange,
    handleUpdateEnabledPlatforms,
    handleIntervalSelect,
    handleToggleAutoRefresh,
    handleToggleViewMode,
    handleManualRefresh
  } = useHotTrendsController();

  const handlers: ActionHandlers = {
    onPlatformChange: handlePlatformChange,
    onIntervalSelect: handleIntervalSelect,
    onToggleAutoRefresh: handleToggleAutoRefresh,
    onToggleViewMode: handleToggleViewMode,
    onManualRefresh: handleManualRefresh,
    onOpenPlatformConfig: () => {
      push(() => (
        <PlatformConfigView
          initialEnabled={settings.enabledPlatforms}
          onUpdateEnabled={handleUpdateEnabledPlatforms}
        />
      ));
    },
    onOpenTrendDetail: (item, fetchedAt) => {
      push(() => (
        <TrendDetailView
          item={item}
          fetchedAt={fetchedAt}
          onRefreshCurrent={() => handleManualRefresh(item.platform)}
        />
      ));
    }
  };

  const selectedPlatform = settings.selectedPlatform;
  const isCardsMode = selectedPlatform === "all" && settings.viewMode === "cards";
  const enabledSet = new Set<PlatformId>(settings.enabledPlatforms);
  const activePlatforms: readonly PlatformId[] =
    selectedPlatform === "all" ? settings.enabledPlatforms : [selectedPlatform];
  const queryTrimmed = searchText.trim();
  const summaryText = buildSummaryText({
    selectedPlatform,
    enabledPlatforms: settings.enabledPlatforms,
    globalError,
    loading,
    snapshots,
    scheduleText: formatScheduleLabel(settings)
  });

  const sections = buildPlatformSections({
    settings,
    snapshots,
    queryTrimmed,
    collapsedPlatforms,
    onToggleCollapse: (platform, collapsed) => setCollapsedPlatforms((prev) => ({ ...prev, [platform]: collapsed })),
    handlers
  });

  const firstActiveError =
    globalError || activePlatforms.map((p) => snapshots[p]?.error).find((msg): msg is string => Boolean(msg));
  const emptyView = loading ? (
    <List.EmptyView title={t("emptyLoadingTitle")} description={t("emptyLoadingDesc")} icon={Icon.Clock} />
  ) : queryTrimmed ? (
    <List.EmptyView title={t("emptySearchTitle")} description={t("emptySearchDesc")} icon={Icon.MagnifyingGlass} />
  ) : firstActiveError ? (
    <List.EmptyView
      title={t("emptyErrorTitle")}
      description={t("emptyErrorDesc", { error: firstActiveError })}
      icon={Icon.ExclamationMark}
    />
  ) : (
    <List.EmptyView title={t("emptyNoDataTitle")} description={t("emptyNoDataDesc")} icon={Icon.Globe} />
  );

  return (
    <List
      navigationTitle={t("navTitle")}
      isLoading={loading}
      isShowingDetail={false}
      sectionLayout={isCardsMode ? "cards" : "list"}
      sectionCardVisibleItems={isCardsMode ? NETWORK_CONFIG.cardViewVisibleItems : undefined}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={
        selectedPlatform === "all"
          ? t("searchPlaceholderAll")
          : t("searchPlaceholderSingle", { platform: t(PLATFORM_META[selectedPlatform].nameKey) })
      }
      searchBarAccessory={
        <List.Dropdown tooltip={t("platformDropdownTooltip")} value={selectedPlatform} onChange={handlePlatformChange}>
          <List.Dropdown.Item title={t("platformAll")} value="all" icon={Icon.Globe} />
          {PLATFORM_GROUPS.map((group) => {
            const visibleInGroup = group.platforms.filter((p) => enabledSet.has(p));
            if (visibleInGroup.length === 0) return null;
            return (
              <List.Dropdown.Section key={group.id} title={t(group.labelKey)}>
                {visibleInGroup.map((p) => (
                  <List.Dropdown.Item key={p} title={t(PLATFORM_META[p].nameKey)} value={p} icon={Icon.List} />
                ))}
              </List.Dropdown.Section>
            );
          })}
        </List.Dropdown>
      }
      filterBar={{
        summaryText,
        actions: [
          {
            id: "manual-refresh",
            title: t("refreshNowBtn"),
            icon: Icon.ArrowClockwise,
            disabled: loading,
            onAction: () => {
              void handleManualRefresh();
            }
          },
          {
            id: "manage-platforms",
            title: t("managePlatformsBtn"),
            icon: Icon.Gear,
            onAction: () => {
              handlers.onOpenPlatformConfig();
            }
          }
        ]
      }}
      actions={
        <ActionPanel>
          <Action
            title={t("refreshNowBtn")}
            icon={Icon.ArrowClockwise}
            shortcut={{ modifiers: ["ctrl"], key: "r" }}
            onAction={() => handleManualRefresh()}
          />
          {renderSharedSettingsActions(settings, handlers)}
        </ActionPanel>
      }
    >
      {sections.length > 0 ? sections : emptyView}
    </List>
  );
}
