import React, {
  List,
  Form,
  ActionPanel,
  Action,
  Icon,
  showToast,
  Toast,
  useState,
  useEffect,
  useRef,
  useLocale,
  useNavigation
} from "@ztools/declarative-ui";
import { WindowActionDefinition, WindowActionCategory, WindowManagementPreferences } from "./types.js";
import {
  DEFAULT_WINDOW_PREFERENCES,
  filterWindowActions,
  executeWindowAction,
  loadSupportedWindowActions,
  getWindowPreferences,
  saveWindowPreferences
} from "./window-actions.js";
import { resolveErrorMessage } from "./error-i18n.js";
import { t } from "./i18n.js";

export * from "./types.js";
export * from "./window-actions.js";

export interface WindowManagementCommandProps {
  featureCode?: string;
}

export interface DirectWindowCommandOptions {
  hostBridge?: Record<string, unknown>;
  hostOverride?: Record<string, unknown>;
}

export const FEATURE_DIRECT_ACTIONS: Readonly<Record<string, string>> = {
  "win-left-half": "left-half",
  "win-right-half": "right-half",
  "win-maximize": "maximize",
  "win-center": "center",
  "win-next-display": "next-display"
};

export const ACTION_LAYOUT_GLYPHS: Readonly<Record<string, string>> = {
  "left-half": "[====    ]",
  "right-half": "[    ====]",
  "top-half": "[^^^^^^^^]",
  "bottom-half": "[vvvvvvvv]",
  "first-third": "[===     ]",
  "center-third": "[  ====  ]",
  "last-third": "[     ===]",
  "first-two-thirds": "[======  ]",
  "last-two-thirds": "[  ======]",
  "top-left": "[==  /   ]",
  "top-right": "[  ==/   ]",
  "bottom-left": "[   /==  ]",
  "bottom-right": "[   /  ==]",
  maximize: "[========]",
  restore: "[<- UNDO ]",
  "reasonable-size": "[ ====== ]",
  center: "[  ====  ]",
  "next-display": "[-> SCR2 ]",
  "previous-display": "[<- SCR1 ]",
  "make-larger": "[+ GROW  ]",
  "make-smaller": "[- SHRINK]"
};

const DIRECT_COMMAND_HINTS: Readonly<Record<string, string>> = {
  "left-half": "win left",
  "right-half": "win right",
  maximize: "win max",
  center: "win center",
  "next-display": "win next display"
};

export async function runDirectWindowAction(
  actionId: string,
  options: DirectWindowCommandOptions = {}
): Promise<string> {
  const result = await executeWindowAction(actionId, options);
  if (!result.success) {
    const message = resolveErrorMessage(result, t("actionUnconfirmed"));
    try {
      await showToast({ style: Toast.Style.Failure, title: t("actionFailedTitle"), message });
    } catch {
      // 提示通道异常不掩盖真实失败原因
    }
    throw new Error(message);
  }
  return t("adjustedHud", { name: result.actionName });
}

export const WinLeftHalfCommand = (options?: DirectWindowCommandOptions) => runDirectWindowAction("left-half", options);
export const WinRightHalfCommand = (options?: DirectWindowCommandOptions) => runDirectWindowAction("right-half", options);
export const WinMaximizeCommand = (options?: DirectWindowCommandOptions) => runDirectWindowAction("maximize", options);
export const WinCenterCommand = (options?: DirectWindowCommandOptions) => runDirectWindowAction("center", options);
export const WinNextDisplayCommand = (options?: DirectWindowCommandOptions) => runDirectWindowAction("next-display", options);

const CATEGORIES: Array<{ id: WindowActionCategory; titleKey: "catHalves" | "catThirds" | "catQuarters" | "catCenterMax" | "catDisplays" | "catResize" }> = [
  { id: "halves", titleKey: "catHalves" },
  { id: "thirds", titleKey: "catThirds" },
  { id: "quarters", titleKey: "catQuarters" },
  { id: "center-max", titleKey: "catCenterMax" },
  { id: "displays", titleKey: "catDisplays" },
  { id: "resize", titleKey: "catResize" }
];

const ACTION_TEXT_KEYS: Record<string, { name: Parameters<typeof t>[0]; desc: Parameters<typeof t>[0] }> = {
  "left-half": { name: "actionNameLeftHalf", desc: "actionDescLeftHalf" },
  "right-half": { name: "actionNameRightHalf", desc: "actionDescRightHalf" },
  "top-half": { name: "actionNameTopHalf", desc: "actionDescTopHalf" },
  "bottom-half": { name: "actionNameBottomHalf", desc: "actionDescBottomHalf" },
  "first-third": { name: "actionNameFirstThird", desc: "actionDescFirstThird" },
  "center-third": { name: "actionNameCenterThird", desc: "actionDescCenterThird" },
  "last-third": { name: "actionNameLastThird", desc: "actionDescLastThird" },
  "first-two-thirds": { name: "actionNameFirstTwoThirds", desc: "actionDescFirstTwoThirds" },
  "last-two-thirds": { name: "actionNameLastTwoThirds", desc: "actionDescLastTwoThirds" },
  "top-left": { name: "actionNameTopLeft", desc: "actionDescTopLeft" },
  "top-right": { name: "actionNameTopRight", desc: "actionDescTopRight" },
  "bottom-left": { name: "actionNameBottomLeft", desc: "actionDescBottomLeft" },
  "bottom-right": { name: "actionNameBottomRight", desc: "actionDescBottomRight" },
  maximize: { name: "actionNameMaximize", desc: "actionDescMaximize" },
  restore: { name: "actionNameRestore", desc: "actionDescRestore" },
  "reasonable-size": { name: "actionNameReasonableSize", desc: "actionDescReasonableSize" },
  center: { name: "actionNameCenter", desc: "actionDescCenter" },
  "next-display": { name: "actionNameNextDisplay", desc: "actionDescNextDisplay" },
  "previous-display": { name: "actionNamePreviousDisplay", desc: "actionDescPreviousDisplay" },
  "make-larger": { name: "actionNameMakeLarger", desc: "actionDescMakeLarger" },
  "make-smaller": { name: "actionNameMakeSmaller", desc: "actionDescMakeSmaller" }
};

function parseGapInput(raw: unknown): number | null {
  const num = Number(String(raw ?? "").trim());
  if (!Number.isInteger(num) || num < 0 || num > 120) return null;
  return num;
}

function parsePercentageInput(raw: unknown): number | null {
  const num = Number(String(raw ?? "").trim());
  if (!Number.isInteger(num) || num < 50 || num > 100) return null;
  return num;
}

function WindowPreferencesForm(props: {
  initial: WindowManagementPreferences;
  onSaved: (next: WindowManagementPreferences) => void;
}) {
  useLocale();
  const { pop } = useNavigation();
  const [outerGapInput, setOuterGapInput] = useState(String(props.initial.outerGap));
  const [innerGapInput, setInnerGapInput] = useState(String(props.initial.innerGap));
  const [pctInput, setPctInput] = useState(String(Math.round(props.initial.percentage * 100)));
  const [cycleModeInput, setCycleModeInput] = useState<"sizes" | "disabled">(props.initial.cycleMode);
  const [outerGapError, setOuterGapError] = useState<string | undefined>(undefined);
  const [innerGapError, setInnerGapError] = useState<string | undefined>(undefined);
  const [pctError, setPctError] = useState<string | undefined>(undefined);

  const handleSubmit = async (values?: Record<string, unknown>) => {
    const outerGap = parseGapInput(values?.outerGap ?? outerGapInput);
    const innerGap = parseGapInput(values?.innerGap ?? innerGapInput);
    const pct = parsePercentageInput(values?.percentage ?? pctInput);
    setOuterGapError(outerGap === null ? t("preferencesInvalidGap") : undefined);
    setInnerGapError(innerGap === null ? t("preferencesInvalidGap") : undefined);
    setPctError(pct === null ? t("preferencesInvalidPercentage") : undefined);
    if (outerGap === null || innerGap === null || pct === null) return;
    const rawCycle = values?.cycleMode ?? cycleModeInput;
    const cycleMode = rawCycle === "disabled" ? "disabled" : "sizes";
    try {
      const saved = await saveWindowPreferences({
        outerGap,
        innerGap,
        percentage: Number((pct / 100).toFixed(2)),
        cycleMode
      });
      props.onSaved(saved);
      await showToast({
        style: Toast.Style.Success,
        title: t("preferencesSavedTitle"),
        message: t("preferencesSavedMessage", {
          outerGap: saved.outerGap,
          innerGap: saved.innerGap,
          pct: Math.round(saved.percentage * 100)
        })
      });
      pop();
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: t("preferencesSaveFailedTitle"),
        message: cause instanceof Error ? cause.message : String(cause)
      });
    }
  };

  const handleReset = async () => {
    try {
      const saved = await saveWindowPreferences({ ...DEFAULT_WINDOW_PREFERENCES });
      props.onSaved(saved);
      await showToast({
        style: Toast.Style.Success,
        title: t("preferencesSavedTitle"),
        message: t("preferencesResetMessage")
      });
      pop();
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: t("preferencesSaveFailedTitle"),
        message: cause instanceof Error ? cause.message : String(cause)
      });
    }
  };

  return (
    <Form
      navigationTitle={t("preferencesFormTitle")}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t("preferencesSaveAction")} icon={Icon.Checkmark} onSubmit={handleSubmit} />
          <Action title={t("preferencesResetAction")} icon={Icon.ArrowClockwise} onAction={handleReset} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="outerGap"
        title={t("preferencesOuterGapLabel")}
        value={outerGapInput}
        error={outerGapError}
        onChange={value => { setOuterGapInput(value); setOuterGapError(undefined); }}
      />
      <Form.TextField
        id="innerGap"
        title={t("preferencesInnerGapLabel")}
        value={innerGapInput}
        error={innerGapError}
        onChange={value => { setInnerGapInput(value); setInnerGapError(undefined); }}
      />
      <Form.TextField
        id="percentage"
        title={t("preferencesPercentageLabel")}
        value={pctInput}
        error={pctError}
        onChange={value => { setPctInput(value); setPctError(undefined); }}
      />
      <Form.Dropdown
        id="cycleMode"
        title={t("preferencesCycleModeLabel")}
        value={cycleModeInput}
        onChange={value => setCycleModeInput(value === "disabled" ? "disabled" : "sizes")}
      >
        <Form.Dropdown.Item value="sizes" title={t("preferencesCycleSizes")} />
        <Form.Dropdown.Item value="disabled" title={t("preferencesCycleDisabled")} />
      </Form.Dropdown>
      <Form.Description title={t("preferencesNoteLabel")} text={t("preferencesNoteText")} />
    </Form>
  );
}

/** 布局一：找到宿主支持的动作后直接执行；若通过直达 featureCode 进入则立即触发对应动作。 */
export default function WindowManagementCommand(props: WindowManagementCommandProps = {}) {
  useLocale();
  const { push } = useNavigation();
  const [searchText, setSearchText] = useState("");
  const [category, setCategory] = useState<WindowActionCategory | "all">(
    props.featureCode === "win-display" ? "displays" : "all"
  );
  const [actions, setActions] = useState<WindowActionDefinition[]>([]);
  const [preferences, setPreferences] = useState<WindowManagementPreferences>({ ...DEFAULT_WINDOW_PREFERENCES });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const directTriggered = useRef(false);

  const reload = async () => {
    setLoading(true);
    try {
      const [supported, savedPrefs] = await Promise.all([
        loadSupportedWindowActions(),
        getWindowPreferences()
      ]);
      setActions(supported);
      setPreferences(savedPrefs);
      setError("");
    } catch (cause) {
      setActions([]);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setLoading(false); }
  };

  useEffect(() => {
    void reload();
    const directActionId = props.featureCode ? FEATURE_DIRECT_ACTIONS[props.featureCode] : undefined;
    if (directActionId && !directTriggered.current) {
      directTriggered.current = true;
      void executeWindowAction(directActionId).then(result => {
        if (!result.success) {
          return showToast({ style: Toast.Style.Failure, title: t("actionFailedTitle"), message: result.error });
        }
        return undefined;
      });
    }
  }, [props.featureCode]);

  const openPreferences = () => {
    push(<WindowPreferencesForm initial={preferences} onSaved={setPreferences} />);
  };

  const filtered = filterWindowActions(actions, { category, query: searchText });
  const execute = async (item: WindowActionDefinition) => {
    const result = await executeWindowAction(item.id);
    if (!result.success) await showToast({ style: Toast.Style.Failure, title: t("actionFailedTitle"), message: result.error });
  };

  const getName = (item: WindowActionDefinition) => ACTION_TEXT_KEYS[item.id] ? t(ACTION_TEXT_KEYS[item.id].name) : item.name;
  const getDesc = (item: WindowActionDefinition) => ACTION_TEXT_KEYS[item.id] ? t(ACTION_TEXT_KEYS[item.id].desc) : item.description;
  const getDisplayTitle = (item: WindowActionDefinition) => {
    const glyph = ACTION_LAYOUT_GLYPHS[item.id];
    const name = getName(item);
    return glyph ? `${glyph} ${name}` : name;
  };
  const getAccessories = (item: WindowActionDefinition): Array<{ text?: string; tag?: { value: string } }> => {
    const directCmd = DIRECT_COMMAND_HINTS[item.id];
    if (directCmd) {
      return [{ tag: { value: t("directCommandTag", { cmd: directCmd }) } }];
    }
    return [{ text: t("unboundHotkeyHint") }];
  };

  const summaryText = error || (loading
    ? t("loadingSummary")
    : t("availableSummary", {
      count: actions.length,
      outerGap: preferences.outerGap,
      innerGap: preferences.innerGap,
      pct: Math.round(preferences.percentage * 100)
    }));

  return (
    <List isLoading={loading} searchBarPlaceholder={t("searchPlaceholder")}
      onSearchTextChange={setSearchText}
      filterBar={{
        summaryText,
        actions: [
          { id: "refresh", title: t("refreshTitle"), onAction: reload },
          { id: "preferences", title: t("preferencesTitle"), onAction: openPreferences }
        ]
      }}
      searchBarAccessory={
        <List.Dropdown tooltip={t("filterTooltip")} value={category} onChange={value => setCategory(value as WindowActionCategory | "all")}>
          <List.Dropdown.Item title={t("allActions")} value="all" />
          {CATEGORIES.filter(group => actions.some(item => item.category === group.id)).map(group =>
            <List.Dropdown.Item key={group.id} title={t(group.titleKey)} value={group.id} />)}
        </List.Dropdown>
      }>
      {CATEGORIES.map(group => {
        const items = filtered.filter(item => item.category === group.id);
        return items.length ? <List.Section key={group.id} title={t(group.titleKey)}>
          {items.map(item => {
            const name = getName(item);
            return <List.Item key={item.id} id={item.id} title={getDisplayTitle(item)} subtitle={getDesc(item)}
              icon={item.category === "displays" ? Icon.Monitor : Icon.AppWindow}
              accessories={getAccessories(item)}
              actions={
                <ActionPanel>
                  <Action title={t("executeAction", { name })} icon={Icon.Checkmark} onAction={() => execute(item)} />
                  <Action
                    title={t("preferencesTitle")}
                    icon={Icon.Gear}
                    shortcut={{ modifiers: ["ctrl", "shift"], key: "," }}
                    onAction={openPreferences}
                  />
                </ActionPanel>
              } />;
          })}
        </List.Section> : null;
      })}
      {!loading && filtered.length === 0 && <List.Item id="no-actions" title={error ? t("loadFailedTitle") : t("noMatchTitle")}
        subtitle={error || t("noMatchSubtitle")} />}
    </List>
  );
}

export const commands = {
  "win-snap-half": () => <WindowManagementCommand featureCode="win-snap-half" />,
  "win-display": () => <WindowManagementCommand featureCode="win-display" />,
  "win-left-half": WinLeftHalfCommand,
  "win-right-half": WinRightHalfCommand,
  "win-maximize": WinMaximizeCommand,
  "win-center": WinCenterCommand,
  "win-next-display": WinNextDisplayCommand
};
