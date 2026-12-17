import React from "@ztools/declarative-ui";
import { List, ActionPanel, Action, Icon, Clipboard, showHUD, showToast, Toast, useLocale } from "@ztools/declarative-ui";
import { useState, useMemo } from "@ztools/declarative-ui";
import {
  SystemActionItem,
  SystemCategory,
  filterSystemActions,
  executeSystemAction
} from "./system-actions.js";
import { t } from "./i18n.js";

export * from "./system-actions.js";

const CATEGORY_ORDER: SystemCategory[] = ["power", "schedule", "audio", "maintenance"];

const CATEGORY_KEYS: Record<SystemCategory, "catPower" | "catSchedule" | "catAudio" | "catMaintenance"> = {
  power: "catPower",
  schedule: "catSchedule",
  audio: "catAudio",
  maintenance: "catMaintenance"
};

export type SystemCategoryPreset = "all" | "misc" | SystemCategory;

export interface SystemCommandProps {
  initialCategory?: SystemCategoryPreset;
  initialCategories?: readonly SystemCategory[];
}

function resolveInitialCategory(props: SystemCommandProps): SystemCategoryPreset {
  if (props.initialCategory) return props.initialCategory;
  if (props.initialCategories && props.initialCategories.length > 0) {
    const unique = [...new Set(props.initialCategories)];
    if (unique.length === 1) return unique[0]!;
    if (unique.length === 2 && unique.includes("audio") && unique.includes("maintenance")) return "misc";
  }
  return "all";
}

/** 复制文本：等宿主确认写入剪贴板成功后才提示成功，失败如实报错，绝不伪造成功 */
async function copyWithToast(text: string, successTitle: string, successMessage?: string): Promise<void> {
  try {
    await Clipboard.copy(text);
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t("copyFailedTitle"),
      message: err instanceof Error ? err.message : String(err)
    });
    return;
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, message: successMessage });
}

/** 执行并提示结果：成功、失败、取消分别提示，失败带上客户端返回的原因与取消计划指引 */
async function runAction(item: SystemActionItem): Promise<void> {
  const title = item.title;
  const res = await executeSystemAction(item);
  if (res.canceled) {
    await showHUD(t("canceledTitle"));
    return;
  }
  await showToast(
    res.success
      ? { style: Toast.Style.Success, title: res.message, ...(res.detail ? { message: res.detail } : {}) }
      : {
          style: Toast.Style.Failure,
          title: t("failedTitle", { title }),
          message: res.detail ? t("detailJoin", { message: res.message, detail: res.detail }) : res.message
        }
  );
}

function renderAccessories(item: SystemActionItem): Array<{ tag: { value: string } }> {
  if (item.destructive) {
    return [{ tag: { value: t("confirmTag") } }];
  }
  if (item.invoke.kind === "copy-command") {
    return [{ tag: { value: t("copyCmdTag") } }];
  }
  return [];
}

function renderActionPanel(item: SystemActionItem, title: string) {
  if (item.invoke.kind === "copy-command") {
    const command = item.invoke.command;
    return (
      <ActionPanel title={title}>
        <Action
          title={t("copyCancelCmdAction")}
          icon={Icon.Clipboard}
          onAction={() => copyWithToast(command, t("copiedCancelCmdTitle"), t("copiedCancelCmdMessage"))}
        />
      </ActionPanel>
    );
  }

  if (item.equivalentCommand) {
    const cmd = item.equivalentCommand;
    const isCancel = item.id === "cancel-shutdown";
    return (
      <ActionPanel title={title}>
        <Action
          title={item.destructive || item.timeoutSeconds !== undefined ? t("actionConfirm", { title }) : title}
          icon={item.destructive || item.timeoutSeconds !== undefined ? Icon.ExclamationMark : Icon.Checkmark}
          onAction={() => runAction(item)}
        />
        <Action
          title={isCancel ? t("copyCancelCmdAction") : t("copyEquivalentCmdAction")}
          icon={Icon.Clipboard}
          shortcut={{ modifiers: ["ctrl"], key: "return" }}
          onAction={() =>
            copyWithToast(
              cmd,
              isCancel ? t("copiedCancelCmdTitle") : t("copiedCmdTitle"),
              isCancel ? t("copiedCancelCmdMessage") : cmd
            )
          }
        />
      </ActionPanel>
    );
  }

  return (
    <ActionPanel title={title}>
      <Action
        title={item.destructive ? t("actionConfirm", { title }) : title}
        icon={item.destructive ? Icon.ExclamationMark : Icon.Checkmark}
        onAction={() => runAction(item)}
      />
    </ActionPanel>
  );
}

export default function SystemCommand(props: SystemCommandProps = {}) {
  const locale = useLocale();
  const initialPreset = resolveInitialCategory(props);
  const [searchText, setSearchText] = useState("");
  const [category, setCategory] = useState<string>(initialPreset);

  const filtered = useMemo(() => filterSystemActions(searchText, category), [searchText, category, locale]);

  const sections = useMemo(
    () =>
      CATEGORY_ORDER.map((cat) => ({
        title: t(CATEGORY_KEYS[cat]),
        items: filtered.filter((item) => item.category === cat)
      })).filter((section) => section.items.length > 0),
    [filtered, locale]
  );

  const hasSearch = searchText.trim().length > 0;
  const hasCategoryFilter = category !== "all";
  const emptyActions =
    sections.length === 0 && (hasSearch || hasCategoryFilter) ? (
      <ActionPanel>
        {hasSearch && (
          <Action title={t("clearSearchAction")} icon={Icon.XMarkCircle} onAction={() => setSearchText("")} />
        )}
        {hasCategoryFilter && (
          <Action title={t("resetCategoryAction")} icon={Icon.ArrowClockwise} onAction={() => setCategory("all")} />
        )}
      </ActionPanel>
    ) : undefined;
  const emptyDescription =
    hasSearch && hasCategoryFilter
      ? t("emptyDescSearchAndCat")
      : hasCategoryFilter
        ? t("emptyDescCat")
        : t("emptyDescSearch");

  return (
    <List
      isShowingDetail={false}
      searchText={searchText}
      searchBarPlaceholder={t("searchPlaceholder")}
      onSearchTextChange={setSearchText}
      searchBarAccessory={
        <List.Dropdown tooltip={t("filterTooltip")} value={category} onChange={setCategory}>
          <List.Dropdown.Item title={t("allCategories")} value="all" />
          {initialPreset === "misc" && <List.Dropdown.Item title={t("catMisc")} value="misc" />}
          {CATEGORY_ORDER.map((cat) => (
            <List.Dropdown.Item key={cat} title={t(CATEGORY_KEYS[cat])} value={cat} />
          ))}
        </List.Dropdown>
      }
      actions={emptyActions}
    >
      {sections.length === 0 ? (
        <List.EmptyView title={t("emptyTitle")} description={emptyDescription} icon={Icon.MagnifyingGlass} />
      ) : (
        sections.map((section) => (
          <List.Section key={section.title} title={t("sectionTitle", { title: section.title, count: section.items.length })}>
            {section.items.map((item) => {
              const title = item.title;
              return (
                <List.Item
                  key={item.id}
                  id={item.id}
                  title={title}
                  subtitle={item.description}
                  icon={item.icon}
                  accessories={renderAccessories(item)}
                  actions={renderActionPanel(item, title)}
                />
              );
            })}
          </List.Section>
        ))
      )}
    </List>
  );
}

export const commands = {
  "sys-power": () => <SystemCommand initialCategory="power" />,
  "sys-shutdown-timer": () => <SystemCommand initialCategory="schedule" />,
  "sys-misc": () => <SystemCommand initialCategory="misc" />
};
