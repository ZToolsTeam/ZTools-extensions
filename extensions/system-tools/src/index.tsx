import React from "@ztools/declarative-ui";
import {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  showHUD,
  showToast,
  Toast,
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useLocale,
  useNavigation
} from "@ztools/declarative-ui";
import {
  SCHEDULED_ACTIONS_ORDER,
  UNKNOWN_TOGGLE_STATES,
  cancelActivePowerSchedule,
  createScheduledPowerAction,
  executeSystemAction,
  fetchCaffeinateStatus,
  fetchPowerScheduleStatus,
  fetchToggleStates,
  filterSystemActions,
  formatClockShort,
  formatClockTime,
  formatDayPrefix,
  formatDurationLabel,
  formatRemainingTime,
  getPowerActionIcon,
  getPowerActionLabel,
  isDestructivePowerAction,
  isDifferentCalendarDay,
  looksLikeClockText,
  parseTimeInput,
  postponeActivePowerSchedule,
  resolveActionTitle,
  runQuickCommand,
  type PowerScheduleFailure,
  type PowerScheduleTask,
  type ScheduleTimeMode,
  type ScheduledPowerAction,
  type SystemActionItem,
  type SystemCategory,
  type SystemToggleStates
} from "./system-actions.js";
import { ZH_CUSTOM_SCHEDULE_ENTRY_KEYWORDS } from "./system-actions.zh-data.js";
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

interface CustomScheduleFormProps {
  initialAction?: ScheduledPowerAction;
  initialMode?: ScheduleTimeMode;
  initialTimeValue?: string;
  initialForce?: boolean;
  onScheduled?: (task: PowerScheduleTask | null) => void;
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

function CustomScheduleForm(props: CustomScheduleFormProps) {
  useLocale();
  const { pop } = useNavigation();
  const [action, setAction] = useState<ScheduledPowerAction>(props.initialAction ?? "shutdown");
  const [mode, setMode] = useState<ScheduleTimeMode>(props.initialMode ?? "countdown");
  const [timeValue, setTimeValue] = useState<string>(
    props.initialTimeValue ?? (props.initialMode === "clock" ? "23:30" : "30")
  );
  const [force, setForce] = useState<boolean>(props.initialForce ?? false);
  const [submittedError, setSubmittedError] = useState<string | undefined>(undefined);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const parsed = useMemo(() => parseTimeInput(mode, timeValue, nowMs), [mode, timeValue, nowMs]);
  const showForceOption = isDestructivePowerAction(action);

  const liveError = useMemo(() => {
    if (!timeValue.trim()) return submittedError;
    if (!parsed) {
      return mode === "clock" ? t("invalidClockFormat") : t("invalidCountdownFormat");
    }
    return undefined;
  }, [mode, parsed, submittedError, timeValue]);

  const previewText = useMemo(() => {
    if (!parsed) return t("formPreviewInvalid");
    const day = formatDayPrefix(parsed.isTomorrow);
    const targetTime = formatClockTime(parsed.targetMs);
    const remaining = formatRemainingTime(parsed.seconds);
    return t("formPreviewValid", {
      day,
      targetTime,
      action: getPowerActionLabel(action),
      remaining
    });
  }, [action, parsed]);

  const handleSubmit = useCallback(async () => {
    const currentNow = Date.now();
    const resolved = parseTimeInput(mode, timeValue, currentNow);
    if (!resolved) {
      const errMsg = mode === "clock" ? t("invalidClockFormat") : t("invalidCountdownFormat");
      setSubmittedError(errMsg);
      await showToast({ style: Toast.Style.Failure, title: errMsg });
      return;
    }
    setSubmittedError(undefined);
    const item = createScheduledPowerAction({
      action,
      seconds: resolved.seconds,
      id: `form-${action}-${resolved.mode}-${resolved.seconds}`,
      force: showForceOption && force,
      custom: true,
      clockLabel: resolved.clockLabel,
      isTomorrow: resolved.isTomorrow,
      now: currentNow
    });
    const res = await executeSystemAction(item, { now: currentNow });
    if (res.canceled) {
      await showHUD(t("canceledTitle"));
      return;
    }
    if (!res.success) {
      await showToast({
        style: Toast.Style.Failure,
        title: t("failedTitle", { title: item.title }),
        message: res.detail ? t("detailJoin", { message: res.message, detail: res.detail }) : res.message
      });
      return;
    }
    await showToast({
      style: Toast.Style.Success,
      title: res.message,
      ...(res.detail ? { message: res.detail } : {})
    });
    props.onScheduled?.(res.status?.task ?? null);
    pop();
  }, [action, force, mode, pop, props, showForceOption, timeValue]);

  return (
    <Form
      navigationTitle={t("formNavTitle")}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t("formSubmitBtn")} icon={Icon.CheckCircle} onSubmit={() => handleSubmit()} />
          <Action title={t("formBackBtn")} icon={Icon.ArrowLeft} onAction={() => pop()} />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        id="action"
        title={t("formActionTitle")}
        value={action}
        onChange={(val: string) => {
          if (SCHEDULED_ACTIONS_ORDER.includes(val as ScheduledPowerAction)) {
            setAction(val as ScheduledPowerAction);
          }
        }}
      >
        {SCHEDULED_ACTIONS_ORDER.map((act) => (
          <Form.Dropdown.Item key={act} value={act} title={getPowerActionLabel(act)} icon={getPowerActionIcon(act)} />
        ))}
      </Form.Dropdown>

      <Form.Dropdown
        id="mode"
        title={t("formModeTitle")}
        value={mode}
        onChange={(val: string) => {
          const nextMode: ScheduleTimeMode = val === "clock" ? "clock" : "countdown";
          setMode(nextMode);
          setSubmittedError(undefined);
          if (nextMode === "clock" && !looksLikeClockText(timeValue)) {
            setTimeValue("23:30");
          } else if (nextMode === "countdown" && looksLikeClockText(timeValue)) {
            setTimeValue("30");
          }
        }}
      >
        <Form.Dropdown.Item value="countdown" title={t("formModeCountdown")} icon={Icon.Clock} />
        <Form.Dropdown.Item value="clock" title={t("formModeClock")} icon={Icon.Calendar} />
      </Form.Dropdown>

      <Form.TextField
        id="timeValue"
        title={mode === "clock" ? t("formTimeTitleClock") : t("formTimeTitleCountdown")}
        placeholder={mode === "clock" ? t("formTimePlaceholderClock") : t("formTimePlaceholderCountdown")}
        info={mode === "clock" ? t("formTimeInfoClock") : t("formTimeInfoCountdown")}
        value={timeValue}
        error={liveError}
        autoFocus={true}
        onChange={(val: string) => {
          setTimeValue(val);
          setSubmittedError(undefined);
        }}
      />

      {showForceOption && (
        <Form.Checkbox
          id="force"
          title={t("formForceTitle")}
          label={t("formForceLabel")}
          value={force}
          onChange={setForce}
        />
      )}

      <Form.Separator />
      <Form.Description title={t("formPreviewTitle")} text={previewText} />
    </Form>
  );
}

/** 格式化防止熄屏限时会话的剩余时长（>= 1 分钟按分钟/小时展示，< 1 分钟按秒展示） */
function formatCaffeinateRemaining(expiresAtMs: number, nowMs: number): string {
  const remSec = Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000));
  if (remSec < 60) return formatDurationLabel(remSec);
  const remMinutes = Math.ceil(remSec / 60);
  return formatDurationLabel(remMinutes * 60);
}

/** 生成列表行右侧灰阶标签（严禁传 color） */
function renderAccessories(
  item: SystemActionItem,
  toggleStates: SystemToggleStates,
  nowMs: number
): Array<{ tag: { value: string } }> {
  const tags: Array<{ tag: { value: string } }> = [];
  if (item.custom) {
    tags.push({ tag: { value: t("customTag") } });
  }
  if (item.destructive) {
    tags.push({ tag: { value: t("confirmTag") } });
  } else if (item.invoke.kind === "copy-command") {
    tags.push({ tag: { value: t("copyCmdTag") } });
  }

  switch (item.id) {
    case "toggle-dark-mode":
      if (toggleStates.darkMode === true) tags.push({ tag: { value: t("stateDark") } });
      else if (toggleStates.darkMode === false) tags.push({ tag: { value: t("stateLight") } });
      break;
    case "toggle-hidden-files":
      if (toggleStates.showHiddenFiles === true) tags.push({ tag: { value: t("stateShown") } });
      else if (toggleStates.showHiddenFiles === false) tags.push({ tag: { value: t("stateHidden") } });
      break;
    case "toggle-file-extensions":
      if (toggleStates.showExtensions === true) tags.push({ tag: { value: t("stateShown") } });
      else if (toggleStates.showExtensions === false) tags.push({ tag: { value: t("stateHidden") } });
      break;
    case "toggle-caffeinate":
      if (toggleStates.caffeinated === true) {
        if (toggleStates.caffeinateExpiresAtMs !== null && toggleStates.caffeinateExpiresAtMs > nowMs) {
          tags.push({
            tag: {
              value: t("stateActiveRemaining", {
                remaining: formatCaffeinateRemaining(toggleStates.caffeinateExpiresAtMs, nowMs)
              })
            }
          });
        } else {
          tags.push({ tag: { value: t("stateActive") } });
        }
      }
      break;
    default:
      break;
  }

  return tags;
}

function buildItemActionPanel(
  item: SystemActionItem,
  title: string,
  runAction: (target: SystemActionItem) => Promise<void>,
  openCustomForm: (init?: Partial<CustomScheduleFormProps>) => void
) {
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

  const isCancel = item.id === "cancel-shutdown";
  const cmd = item.equivalentCommand;

  return (
    <ActionPanel title={title}>
      <Action
        title={item.destructive ? t("actionConfirm", { title }) : title}
        icon={item.destructive ? Icon.ExclamationMark : Icon.Checkmark}
        {...(item.destructive ? { style: Action.Style.Destructive } : {})}
        onAction={() => runAction(item)}
      />
      {cmd && (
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
      )}
      {item.schedulableAction && (
        <Action
          title={t("scheduleCustomAction")}
          icon={Icon.Clock}
          shortcut={{ modifiers: ["ctrl"], key: "t" }}
          onAction={() => openCustomForm({ initialAction: item.schedulableAction })}
        />
      )}
      {item.scheduledAction && typeof item.timeoutSeconds === "number" && (
        <Action
          title={t("editInFormAction")}
          icon={Icon.Clock}
          shortcut={{ modifiers: ["ctrl"], key: "e" }}
          onAction={() =>
            openCustomForm({
              initialAction: item.scheduledAction,
              initialMode: item.clockLabel ? "clock" : "countdown",
              initialTimeValue: item.clockLabel ?? String(Math.max(1, Math.round(item.timeoutSeconds! / 60))),
              initialForce: item.force === true
            })
          }
        />
      )}
    </ActionPanel>
  );
}

interface ActiveScheduleSectionProps {
  task: PowerScheduleTask;
  day: string;
  targetClock: string;
  remainingSec: number;
  onCancel: () => Promise<void>;
  onPostpone: () => Promise<void>;
  onEdit: (init: Partial<CustomScheduleFormProps>) => void;
  onRefresh: () => Promise<void>;
}

function renderActiveScheduleSection(props: ActiveScheduleSectionProps) {
  const { task, day, targetClock, remainingSec, onCancel, onPostpone, onEdit, onRefresh } = props;
  const editInit: Partial<CustomScheduleFormProps> =
    task.timeMode === "clock"
      ? {
          initialAction: task.action,
          initialMode: "clock",
          initialTimeValue: formatClockShort(task.executeAtMs),
          initialForce: task.force
        }
      : {
          initialAction: task.action,
          initialMode: "countdown",
          initialTimeValue: String(Math.max(1, Math.ceil(remainingSec / 60))),
          initialForce: task.force
        };

  return (
    <List.Section key="active-schedule" title={t("sectionActive")}>
      <List.Item
        key={`active-plan-${task.id}`}
        id={`active-plan-${task.id}`}
        title={t("activeTaskTitle", {
          action: getPowerActionLabel(task.action),
          day,
          targetTime: targetClock
        })}
        subtitle={t("activeTaskSub", { remaining: formatRemainingTime(remainingSec) })}
        icon={getPowerActionIcon(task.action)}
        accessories={[
          ...(task.force ? [{ tag: { value: t("forceTag") } }] : []),
          { tag: { value: t("activeTaskTag") } }
        ]}
        actions={
          <ActionPanel title={t("sectionActive")}>
            <Action
              title={t("cancelActivePlanAction")}
              icon={Icon.XMarkCircle}
              style={Action.Style.Destructive}
              onAction={() => onCancel()}
            />
            <Action
              title={t("postponeAction")}
              icon={Icon.Plus}
              shortcut={{ modifiers: ["ctrl"], key: "return" }}
              onAction={() => onPostpone()}
            />
            <Action
              title={t("editInFormAction")}
              icon={Icon.Clock}
              shortcut={{ modifiers: ["ctrl"], key: "e" }}
              onAction={() => onEdit(editInit)}
            />
            <Action
              title={t("refreshStatusAction")}
              icon={Icon.ArrowClockwise}
              shortcut={{ modifiers: ["ctrl"], key: "r" }}
              onAction={() => onRefresh()}
            />
          </ActionPanel>
        }
      />
    </List.Section>
  );
}

/** 集中管理定时电源状态、三项系统开关状态、共享防熄屏状态与秒级倒计时 */
function useSystemStatuses() {
  const [activeTask, setActiveTask] = useState<PowerScheduleTask | null>(null);
  const [lastScheduleError, setLastScheduleError] = useState<PowerScheduleFailure | null>(null);
  const [toggleStates, setToggleStates] = useState<SystemToggleStates>(() => ({ ...UNKNOWN_TOGGLE_STATES }));
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const mountedRef = useRef(true);
  const toggleStatesRef = useRef(toggleStates);
  toggleStatesRef.current = toggleStates;

  const refreshScheduleStatus = useCallback(async () => {
    const status = await fetchPowerScheduleStatus();
    if (!mountedRef.current) return;
    if (status.ok) {
      setActiveTask(status.active ? status.task : null);
      setLastScheduleError(status.lastError);
    }
  }, []);

  /** 加载三项注册表开关状态：失败或宿主不支持时静默退回中性标题，不弹失败 Toast */
  const refreshToggleStates = useCallback(async () => {
    const states = await fetchToggleStates();
    if (!mountedRef.current) return;
    setToggleStates((prev) => ({
      ...prev,
      darkMode: states.darkMode,
      showHiddenFiles: states.showHiddenFiles,
      showExtensions: states.showExtensions
    }));
  }, []);

  /** 加载全局共享的防止熄屏状态：与 caffeine 插件一致，失败时静默保持未知态不打扰 */
  const refreshCaffeinateStatus = useCallback(async () => {
    const status = await fetchCaffeinateStatus();
    if (!mountedRef.current) return;
    if (status.ok) {
      setToggleStates((prev) => ({
        ...prev,
        caffeinated: status.caffeinated,
        caffeinateExpiresAtMs: status.expiresAtMs
      }));
    }
  }, []);

  const refreshAllStatuses = useCallback(async () => {
    await Promise.all([refreshScheduleStatus(), refreshToggleStates(), refreshCaffeinateStatus()]);
  }, [refreshCaffeinateStatus, refreshScheduleStatus, refreshToggleStates]);

  useEffect(() => {
    mountedRef.current = true;
    void refreshAllStatuses();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshAllStatuses]);

  const hasTimedCaffeinate = toggleStates.caffeinated === true && toggleStates.caffeinateExpiresAtMs !== null;
  useEffect(() => {
    if (!activeTask && !hasTimedCaffeinate) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (activeTask && current >= activeTask.executeAtMs) {
        void refreshScheduleStatus();
      }
      const cafExp = toggleStatesRef.current.caffeinateExpiresAtMs;
      if (toggleStatesRef.current.caffeinated === true && cafExp !== null && current >= cafExp) {
        void refreshCaffeinateStatus();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeTask, hasTimedCaffeinate, refreshCaffeinateStatus, refreshScheduleStatus]);

  return {
    activeTask,
    setActiveTask,
    lastScheduleError,
    setLastScheduleError,
    toggleStates,
    setToggleStates,
    toggleStatesRef,
    nowMs,
    setNowMs,
    mountedRef,
    refreshScheduleStatus,
    refreshAllStatuses
  };
}

export default function SystemCommand(props: SystemCommandProps = {}) {
  const locale = useLocale();
  const { push } = useNavigation();
  const initialPreset = resolveInitialCategory(props);
  const [searchText, setSearchText] = useState("");
  const [category, setCategory] = useState<string>(initialPreset);
  const [selectedItemId, setSelectedItemId] = useState<string>("");
  const {
    activeTask,
    setActiveTask,
    lastScheduleError,
    setLastScheduleError,
    toggleStates,
    setToggleStates,
    toggleStatesRef,
    nowMs,
    setNowMs,
    mountedRef,
    refreshScheduleStatus,
    refreshAllStatuses
  } = useSystemStatuses();

  const openCustomForm = useCallback(
    (init?: Partial<CustomScheduleFormProps>) => {
      push(() => (
        <CustomScheduleForm
          {...init}
          onScheduled={(task) => {
            if (!mountedRef.current) return;
            setActiveTask(task);
            setLastScheduleError(null);
            setNowMs(Date.now());
            void refreshScheduleStatus();
          }}
        />
      ));
    },
    [push, refreshScheduleStatus]
  );

  /** 执行并提示结果：成功、失败、取消分别提示；同步更新定时计划与开关状态 */
  const runAction = useCallback(async (item: SystemActionItem): Promise<void> => {
    const title = resolveActionTitle(item, toggleStatesRef.current);
    const res = await executeSystemAction(item);
    if (res.canceled) {
      await showHUD(t("canceledTitle"));
      return;
    }
    if (res.status && mountedRef.current) {
      setActiveTask(res.status.active ? res.status.task : null);
      setLastScheduleError(res.status.lastError);
      setNowMs(Date.now());
    }
    if (res.success && res.toggleStates && mountedRef.current) {
      setToggleStates((prev) => ({ ...prev, ...res.toggleStates }));
      setNowMs(Date.now());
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
  }, []);

  const handleCancelActive = useCallback(async () => {
    const res = await cancelActivePowerSchedule();
    if (res.success && res.status && mountedRef.current) {
      setActiveTask(res.status.active ? res.status.task : null);
      setLastScheduleError(res.status.lastError);
    }
    await showToast(
      res.success
        ? { style: Toast.Style.Success, title: res.message }
        : {
            style: Toast.Style.Failure,
            title: t("failedTitle", { title: t("cancelActivePlanAction") }),
            message: res.message
          }
    );
  }, []);

  const handlePostponeActive = useCallback(async () => {
    if (!activeTask) return;
    const res = await postponeActivePowerSchedule(activeTask);
    if (res.success && res.status && mountedRef.current) {
      setActiveTask(res.status.active ? res.status.task : null);
      setLastScheduleError(res.status.lastError);
      setNowMs(Date.now());
    }
    await showToast(
      res.success
        ? { style: Toast.Style.Success, title: res.message, ...(res.detail ? { message: res.detail } : {}) }
        : {
            style: Toast.Style.Failure,
            title: t("failedTitle", { title: t("postponeAction") }),
            message: res.message
          }
    );
  }, [activeTask]);

  const renderActionPanel = useCallback(
    (item: SystemActionItem, title: string) => buildItemActionPanel(item, title, runAction, openCustomForm),
    [openCustomForm, runAction]
  );

  const minuteBucket = Math.floor(nowMs / 60_000);
  const filtered = useMemo(() => filterSystemActions(searchText, category, nowMs), [searchText, category, locale, minuteBucket]);
  const customItems = useMemo(() => filtered.filter((item) => item.custom === true), [filtered]);
  const regularItems = useMemo(() => filtered.filter((item) => item.custom !== true), [filtered]);

  const trimmedQuery = searchText.trim().toLowerCase();
  const showCustomFormEntry = useMemo(() => {
    if (category !== "all" && category !== "schedule") return false;
    if (!trimmedQuery) return true;
    const haystacks = [
      t("customEntryTitle").toLowerCase(),
      t("customEntrySub").toLowerCase(),
      "custom",
      "custom timer",
      "schedule",
      "countdown",
      ...ZH_CUSTOM_SCHEDULE_ENTRY_KEYWORDS
    ];
    return haystacks.some((h) => h.includes(trimmedQuery));
  }, [category, trimmedQuery, locale]);

  const sections = useMemo(
    () =>
      CATEGORY_ORDER.map((cat) => ({
        category: cat,
        title: t(CATEGORY_KEYS[cat]),
        items: regularItems.filter((item) => item.category === cat)
      })).filter((section) => section.items.length > 0 || (section.category === "schedule" && showCustomFormEntry)),
    [regularItems, showCustomFormEntry, locale]
  );

  const activeRemainingSec = activeTask ? Math.max(0, Math.ceil((activeTask.executeAtMs - nowMs) / 1000)) : 0;
  const activeDay = activeTask ? formatDayPrefix(isDifferentCalendarDay(activeTask.executeAtMs, nowMs)) : "";
  const activeTargetClock = activeTask ? formatClockTime(activeTask.executeAtMs) : "";

  const supportsScheduleInView = category === "all" || category === "power" || category === "schedule";
  const summaryText = useMemo(() => {
    if (activeTask) {
      return t("summaryActive", {
        day: activeDay,
        targetTime: activeTargetClock,
        action: getPowerActionLabel(activeTask.action),
        remaining: formatRemainingTime(activeRemainingSec)
      });
    }
    if (lastScheduleError && supportsScheduleInView) {
      return t("summaryLastError", {
        action: getPowerActionLabel(lastScheduleError.action),
        message: lastScheduleError.message
      });
    }
    return undefined;
  }, [activeDay, activeRemainingSec, activeTargetClock, activeTask, lastScheduleError, supportsScheduleInView, locale]);

  const hasContent = Boolean(activeTask) || customItems.length > 0 || sections.length > 0;
  const hasSearch = searchText.trim().length > 0;
  const hasCategoryFilter = category !== "all";
  const emptyActions =
    !hasContent && (hasSearch || hasCategoryFilter || supportsScheduleInView) ? (
      <ActionPanel>
        {hasSearch && (
          <Action title={t("clearSearchAction")} icon={Icon.XMarkCircle} onAction={() => setSearchText("")} />
        )}
        {hasCategoryFilter && (
          <Action title={t("resetCategoryAction")} icon={Icon.ArrowClockwise} onAction={() => setCategory("all")} />
        )}
        {supportsScheduleInView && (
          <Action title={t("openCustomFormAction")} icon={Icon.Clock} onAction={() => openCustomForm()} />
        )}
      </ActionPanel>
    ) : undefined;

  const emptyDescription =
    hasSearch && hasCategoryFilter
      ? t("emptyDescSearchAndCat")
      : hasCategoryFilter
        ? t("emptyDescCat")
        : t("emptyDescSearch");

  const customSectionLabel =
    customItems.length > 0 && customItems.every((item) => item.category === "audio")
      ? t("sectionCustomVolume")
      : t("sectionCustomInput");

  return (
    <List
      isShowingDetail={false}
      searchText={searchText}
      searchBarPlaceholder={t("searchPlaceholder")}
      onSearchTextChange={setSearchText}
      onSelectionChange={(id) => setSelectedItemId(id ? String(id) : "")}
      searchBarAccessory={
        <List.Dropdown tooltip={t("filterTooltip")} value={category} onChange={setCategory}>
          <List.Dropdown.Item title={t("allCategories")} value="all" />
          {initialPreset === "misc" && <List.Dropdown.Item title={t("catMisc")} value="misc" />}
          {CATEGORY_ORDER.map((cat) => (
            <List.Dropdown.Item key={cat} title={t(CATEGORY_KEYS[cat])} value={cat} />
          ))}
        </List.Dropdown>
      }
      {...(summaryText ? { filterBar: { summaryText } } : {})}
      actions={emptyActions}
    >
      {!hasContent ? (
        <List.EmptyView title={t("emptyTitle")} description={emptyDescription} icon={Icon.MagnifyingGlass} />
      ) : (
        <>
          {customItems.length > 0 && (
            <List.Section
              key="custom-schedule"
              title={t("sectionTitle", { title: customSectionLabel, count: customItems.length })}
            >
              {customItems.map((item) => {
                const title = resolveActionTitle(item, toggleStates);
                return (
                  <List.Item
                    key={item.id}
                    id={item.id}
                    title={title}
                    subtitle={item.description}
                    icon={item.icon}
                    accessories={renderAccessories(item, toggleStates, nowMs)}
                    actions={renderActionPanel(item, title)}
                  />
                );
              })}
            </List.Section>
          )}

          {sections.map((section) => {
            const includeFormEntry = section.category === "schedule" && showCustomFormEntry;
            const totalCount = section.items.length + (includeFormEntry ? 1 : 0);
            return (
              <List.Section
                key={section.category}
                title={t("sectionTitle", { title: section.title, count: totalCount })}
              >
                {includeFormEntry && (
                  <List.Item
                    key="open-custom-schedule"
                    id="open-custom-schedule"
                    title={t("customEntryTitle")}
                    subtitle={t("customEntrySub")}
                    icon={Icon.Clock}
                    accessories={[{ tag: { value: t("formEntryTag") } }]}
                    actions={
                      <ActionPanel title={t("customEntryTitle")}>
                        <Action
                          title={t("openCustomFormAction")}
                          icon={Icon.Clock}
                          onAction={() => openCustomForm({ initialAction: "shutdown" })}
                        />
                      </ActionPanel>
                    }
                  />
                )}
                {section.items.map((item) => {
                  const title = resolveActionTitle(item, toggleStates);
                  const isStaticCountdownPreset =
                    item.category === "schedule" &&
                    typeof item.timeoutSeconds === "number" &&
                    !item.clockLabel &&
                    !item.custom;
                  const subtitle =
                    isStaticCountdownPreset && selectedItemId !== item.id
                      ? t("scheduledAfterDescStatic", { seconds: item.timeoutSeconds! })
                      : item.description;
                  return (
                    <List.Item
                      key={item.id}
                      id={item.id}
                      title={title}
                      subtitle={subtitle}
                      icon={item.icon}
                      accessories={renderAccessories(item, toggleStates, nowMs)}
                      actions={renderActionPanel(item, title)}
                    />
                  );
                })}
              </List.Section>
            );
          })}
        </>
      )}
    </List>
  );
}

export const commands = {
  "sys-power": () => <SystemCommand initialCategory="power" />,
  "sys-shutdown-timer": () => <SystemCommand initialCategory="schedule" />,
  "sys-misc": () => <SystemCommand initialCategory="misc" />,
  "sys-lock": () => runQuickCommand("sys-lock"),
  "sys-sleep": () => runQuickCommand("sys-sleep"),
  "sys-dark-mode": () => runQuickCommand("sys-dark-mode"),
  "sys-hidden-files": () => runQuickCommand("sys-hidden-files")
};
