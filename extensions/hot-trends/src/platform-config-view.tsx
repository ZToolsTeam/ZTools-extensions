/**
 * 二级页面：配置显示平台（基于布局一单栏可勾选列表）
 *
 * 支持：
 * - 搜索过滤 20 大平台名称；
 * - 按 4 大类别分组展示与分组级一键全选 / 取消；
 * - Space / Enter 实时切换单平台显示状态并自动持久化；
 * - 顶部全局动作支持「全选全部」与「常用精选（8 个）」快捷预设；
 * - 至少保留 1 个启用平台防呆校验。
 */
import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  showToast,
  Toast,
  useState,
  useLocale
} from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import {
  PLATFORM_GROUPS,
  PLATFORM_META,
  PLATFORM_ORDER,
  POPULAR_PLATFORMS,
  type PlatformId
} from "./sources.js";

export interface PlatformConfigViewProps {
  readonly initialEnabled: readonly PlatformId[];
  readonly onUpdateEnabled: (next: readonly PlatformId[]) => Promise<void>;
}

export function PlatformConfigView(props: PlatformConfigViewProps) {
  useLocale();
  const { initialEnabled, onUpdateEnabled } = props;
  const [enabledList, setEnabledList] = useState<readonly PlatformId[]>(() => [...initialEnabled]);
  const [searchText, setSearchText] = useState<string>("");

  const enabledSet = new Set<PlatformId>(enabledList);
  const query = searchText.trim().toLowerCase();

  const applySelection = async (next: readonly PlatformId[], notifyPreset = false): Promise<void> => {
    const normalized = PLATFORM_ORDER.filter((id) => next.includes(id));
    if (normalized.length === 0) {
      await showToast(Toast.Style.Failure, t("toastKeepAtLeastOneTitle"), t("toastKeepAtLeastOneMsg"));
      return;
    }
    setEnabledList(normalized);
    await onUpdateEnabled(normalized);
    if (notifyPreset) {
      await showToast(
        Toast.Style.Success,
        t("toastPlatformsUpdatedTitle"),
        t("toastPlatformsUpdatedMsg", { count: normalized.length, total: PLATFORM_ORDER.length })
      );
    }
  };

  const toggleSingle = async (platform: PlatformId, targetChecked?: boolean): Promise<void> => {
    const currentlyEnabled = enabledSet.has(platform);
    const shouldEnable = targetChecked ?? !currentlyEnabled;
    if (shouldEnable === currentlyEnabled) return;
    if (!shouldEnable && enabledList.length <= 1) {
      await showToast(Toast.Style.Failure, t("toastKeepAtLeastOneTitle"), t("toastKeepAtLeastOneMsg"));
      return;
    }
    const next = shouldEnable ? [...enabledList, platform] : enabledList.filter((id) => id !== platform);
    await applySelection(next);
  };

  const toggleGroup = async (groupPlatforms: readonly PlatformId[], targetChecked: boolean): Promise<void> => {
    const nextSet = new Set<PlatformId>(enabledList);
    for (const id of groupPlatforms) {
      if (targetChecked) nextSet.add(id);
      else nextSet.delete(id);
    }
    if (nextSet.size === 0) {
      await showToast(Toast.Style.Failure, t("toastKeepAtLeastOneTitle"), t("toastKeepAtLeastOneMsg"));
      return;
    }
    await applySelection([...nextSet]);
  };

  const sections: Array<ReturnType<typeof List.Section>> = [];

  for (const group of PLATFORM_GROUPS) {
    const groupLabel = t(group.labelKey);
    const matched = group.platforms.filter((p) => {
      if (!query) return true;
      const fullName = t(PLATFORM_META[p].nameKey).toLowerCase();
      const shortName = t(PLATFORM_META[p].shortNameKey).toLowerCase();
      return fullName.includes(query) || shortName.includes(query) || p.includes(query) || groupLabel.toLowerCase().includes(query);
    });
    if (matched.length === 0) continue;

    const enabledInGroup = group.platforms.filter((p) => enabledSet.has(p)).length;
    const sectionChecked: boolean | "indeterminate" =
      enabledInGroup === 0 ? false : enabledInGroup === group.platforms.length ? true : "indeterminate";

    sections.push(
      <List.Section
        key={`cfg-group-${group.id}`}
        id={`cfg-group-${group.id}`}
        title={groupLabel}
        subtitle={`${enabledInGroup} / ${group.platforms.length}`}
        checkable
        checked={sectionChecked}
        onCheckChange={(checked) => {
          void toggleGroup(group.platforms, Boolean(checked));
        }}
      >
        {matched.map((p) => {
          const isEnabled = enabledSet.has(p);
          const name = t(PLATFORM_META[p].nameKey);
          return (
            <List.Item
              key={`cfg-${p}`}
              id={`cfg-${p}`}
              title={name}
              subtitle={groupLabel}
              icon={isEnabled ? Icon.CheckCircle : Icon.Circle}
              checkable
              checked={isEnabled}
              onCheckChange={(checked) => {
                void toggleSingle(p, checked);
              }}
              accessories={[{ tag: isEnabled ? t("configTagEnabled") : t("configTagHidden") }]}
              actions={
                <ActionPanel>
                  <Action
                    title={isEnabled ? t("configActionDisable") : t("configActionEnable")}
                    icon={isEnabled ? Icon.EyeSlash : Icon.Eye}
                    onAction={() => toggleSingle(p)}
                  />
                  <Action
                    title={t("configActionSelectPopular")}
                    icon={Icon.Star}
                    onAction={() => applySelection(POPULAR_PLATFORMS, true)}
                  />
                  <Action
                    title={t("configActionSelectAll")}
                    icon={Icon.CheckCircle}
                    onAction={() => applySelection(PLATFORM_ORDER, true)}
                  />
                </ActionPanel>
              }
            />
          );
        })}
      </List.Section>
    );
  }

  return (
    <List
      navigationTitle={t("configNavTitle")}
      isShowingDetail={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={t("configSearchPlaceholder")}
      filterBar={{
        summaryText: t("configSummary", { enabled: enabledList.length, total: PLATFORM_ORDER.length }),
        actions: [
          {
            id: "config-select-all",
            title: t("configSelectAllBtn"),
            icon: Icon.CheckCircle,
            disabled: enabledList.length === PLATFORM_ORDER.length,
            onAction: () => {
              void applySelection(PLATFORM_ORDER, true);
            }
          },
          {
            id: "config-select-popular",
            title: t("configSelectPopularBtn"),
            icon: Icon.Star,
            onAction: () => {
              void applySelection(POPULAR_PLATFORMS, true);
            }
          }
        ]
      }}
      actions={
        <ActionPanel>
          <Action
            title={t("configActionSelectAll")}
            icon={Icon.CheckCircle}
            onAction={() => applySelection(PLATFORM_ORDER, true)}
          />
          <Action
            title={t("configActionSelectPopular")}
            icon={Icon.Star}
            onAction={() => applySelection(POPULAR_PLATFORMS, true)}
          />
        </ActionPanel>
      }
    >
      {sections.length > 0 ? (
        sections
      ) : (
        <List.EmptyView
          title={t("configEmptyTitle")}
          description={t("configEmptyDesc")}
          icon={Icon.MagnifyingGlass}
        />
      )}
    </List>
  );
}
