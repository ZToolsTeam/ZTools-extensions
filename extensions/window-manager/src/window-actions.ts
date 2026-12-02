import {
  WindowActionDefinition,
  WindowFilterOptions,
  WindowManagementPreferences,
  WindowRect,
  WindowActionResult
} from "./types.js";
import { LocalStorage } from "@ztools/declarative-ui";
import { showHUD } from "@ztools/declarative-ui";
import { callHostTransport } from "./native-ipc.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from './error-i18n.js'
import { WINDOW_ACTION_ZH_KEYWORDS } from "./window-actions.zh-data.js";

export const DEFAULT_WINDOW_PREFERENCES: WindowManagementPreferences = {
  innerGap: 0,
  outerGap: 0,
  cycleMode: "sizes",
  percentage: 0.9
};

const PREFERENCES_STORAGE_KEY = "ztools-window-management-preferences-v1";

export async function getWindowPreferences(): Promise<WindowManagementPreferences> {
  try {
    const raw = await LocalStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      const prefs = raw as Record<string, unknown>;
      return {
        innerGap: typeof prefs.innerGap === "number" ? Math.max(0, prefs.innerGap) : DEFAULT_WINDOW_PREFERENCES.innerGap,
        outerGap: typeof prefs.outerGap === "number" ? Math.max(0, prefs.outerGap) : DEFAULT_WINDOW_PREFERENCES.outerGap,
        cycleMode: prefs.cycleMode === "disabled" ? "disabled" : "sizes",
        percentage: typeof prefs.percentage === "number" ? prefs.percentage : DEFAULT_WINDOW_PREFERENCES.percentage
      };
    }
  } catch {
    // fallback
  }
  return { ...DEFAULT_WINDOW_PREFERENCES };
}

export async function saveWindowPreferences(
  prefs: Partial<WindowManagementPreferences>
): Promise<WindowManagementPreferences> {
  const current = await getWindowPreferences();
  const updated: WindowManagementPreferences = {
    ...current,
    ...prefs
  };
  await LocalStorage.setItem(PREFERENCES_STORAGE_KEY, updated);
  return updated;
}

type WindowActionSpec = Omit<WindowActionDefinition, "name" | "description"> & {
  nameKey: Parameters<typeof t>[0];
  descKey: Parameters<typeof t>[0];
};

function createWindowAction(spec: WindowActionSpec): WindowActionDefinition {
  const { nameKey, descKey, keywords, ...rest } = spec;
  const zhKeywords = WINDOW_ACTION_ZH_KEYWORDS[rest.id] ?? [];
  return {
    ...rest,
    keywords: [...(keywords ?? []), ...zhKeywords],
    get name() {
      return t(nameKey);
    },
    get description() {
      return t(descKey);
    }
  };
}

export const WINDOW_ACTIONS: WindowActionDefinition[] = [
  createWindowAction({
    id: "left-half",
    nameKey: "actionNameLeftHalf",
    category: "halves",
    descKey: "actionDescLeftHalf",
    iconName: "sidebar-left",
    keywords: ["left", "50%", "half"]
  }),
  createWindowAction({
    id: "right-half",
    nameKey: "actionNameRightHalf",
    category: "halves",
    descKey: "actionDescRightHalf",
    iconName: "sidebar-right",
    keywords: ["right", "50%", "half"]
  }),
  createWindowAction({
    id: "top-half",
    nameKey: "actionNameTopHalf",
    category: "halves",
    descKey: "actionDescTopHalf",
    iconName: "arrow-up",
    keywords: ["top", "up", "50%", "half"]
  }),
  createWindowAction({
    id: "bottom-half",
    nameKey: "actionNameBottomHalf",
    category: "halves",
    descKey: "actionDescBottomHalf",
    iconName: "arrow-down",
    keywords: ["bottom", "down", "50%", "half"]
  }),
  createWindowAction({
    id: "first-third",
    nameKey: "actionNameFirstThird",
    category: "thirds",
    descKey: "actionDescFirstThird",
    iconName: "sidebar-left",
    keywords: ["first third", "left third", "1/3"]
  }),
  createWindowAction({
    id: "center-third",
    nameKey: "actionNameCenterThird",
    category: "thirds",
    descKey: "actionDescCenterThird",
    iconName: "columns",
    keywords: ["center third", "middle third", "1/3"]
  }),
  createWindowAction({
    id: "last-third",
    nameKey: "actionNameLastThird",
    category: "thirds",
    descKey: "actionDescLastThird",
    iconName: "sidebar-right",
    keywords: ["last third", "right third", "1/3"]
  }),
  createWindowAction({
    id: "first-two-thirds",
    nameKey: "actionNameFirstTwoThirds",
    category: "thirds",
    descKey: "actionDescFirstTwoThirds",
    iconName: "layout",
    keywords: ["first two thirds", "left 2/3", "2/3"]
  }),
  createWindowAction({
    id: "last-two-thirds",
    nameKey: "actionNameLastTwoThirds",
    category: "thirds",
    descKey: "actionDescLastTwoThirds",
    iconName: "layout",
    keywords: ["last two thirds", "right 2/3", "2/3"]
  }),
  createWindowAction({
    id: "top-left",
    nameKey: "actionNameTopLeft",
    category: "quarters",
    descKey: "actionDescTopLeft",
    iconName: "arrow-ne",
    keywords: ["top-left", "corner", "25%"]
  }),
  createWindowAction({
    id: "top-right",
    nameKey: "actionNameTopRight",
    category: "quarters",
    descKey: "actionDescTopRight",
    iconName: "arrow-ne",
    keywords: ["top-right", "corner", "25%"]
  }),
  createWindowAction({
    id: "bottom-left",
    nameKey: "actionNameBottomLeft",
    category: "quarters",
    descKey: "actionDescBottomLeft",
    iconName: "arrow-se",
    keywords: ["bottom-left", "corner", "25%"]
  }),
  createWindowAction({
    id: "bottom-right",
    nameKey: "actionNameBottomRight",
    category: "quarters",
    descKey: "actionDescBottomRight",
    iconName: "arrow-se",
    keywords: ["bottom-right", "corner", "25%"]
  }),
  createWindowAction({
    id: "maximize",
    nameKey: "actionNameMaximize",
    category: "center-max",
    descKey: "actionDescMaximize",
    iconName: "maximize",
    keywords: ["max", "fullscreen"]
  }),
  createWindowAction({
    id: "restore",
    nameKey: "actionNameRestore",
    category: "center-max",
    descKey: "actionDescRestore",
    iconName: "window",
    keywords: ["restore"]
  }),
  createWindowAction({
    id: "reasonable-size",
    nameKey: "actionNameReasonableSize",
    category: "center-max",
    descKey: "actionDescReasonableSize",
    iconName: "app-window",
    keywords: ["reasonable size", "default"]
  }),
  createWindowAction({
    id: "center",
    nameKey: "actionNameCenter",
    category: "center-max",
    descKey: "actionDescCenter",
    iconName: "center",
    keywords: ["center", "middle"]
  }),
  createWindowAction({
    id: "next-display",
    nameKey: "actionNameNextDisplay",
    category: "displays",
    descKey: "actionDescNextDisplay",
    iconName: "monitor",
    keywords: ["next display", "screen", "monitor"]
  }),
  createWindowAction({
    id: "previous-display",
    nameKey: "actionNamePreviousDisplay",
    category: "displays",
    descKey: "actionDescPreviousDisplay",
    iconName: "monitor",
    keywords: ["previous display", "screen", "monitor"]
  }),
  createWindowAction({
    id: "make-larger",
    nameKey: "actionNameMakeLarger",
    category: "resize",
    descKey: "actionDescMakeLarger",
    iconName: "plus",
    keywords: ["make larger", "grow", "zoom in"]
  }),
  createWindowAction({
    id: "make-smaller",
    nameKey: "actionNameMakeSmaller",
    category: "resize",
    descKey: "actionDescMakeSmaller",
    iconName: "minus",
    keywords: ["make smaller", "shrink", "zoom out"]
  })
];

/**
 * 过滤与搜索窗口动作
 */
export function filterWindowActions(
  actions: WindowActionDefinition[],
  options: WindowFilterOptions
): WindowActionDefinition[] {
  let result = [...actions];

  if (options.category && options.category !== "all") {
    result = result.filter(a => a.category === options.category);
  }

  if (options.query && options.query.trim()) {
    const q = options.query.trim().toLowerCase();
    result = result.filter(a => {
      const inId = a.id.toLowerCase().includes(q);
      const inName = a.name.toLowerCase().includes(q);
      const inDesc = a.description.toLowerCase().includes(q);
      const inShortcut = a.shortcut ? a.shortcut.toLowerCase().includes(q) : false;
      const inKeywords = a.keywords ? a.keywords.some(k => k.toLowerCase().includes(q)) : false;
      return inId || inName || inDesc || inShortcut || inKeywords;
    });
  }

  return result;
}

interface WindowHostResult {
  ok?: boolean;
  success?: boolean;
  rect?: WindowRect;
  error?: string;
  message?: string;
}
interface WindowActionHost { [key: string]: unknown }

function normalizeWindowActionName(action: string): string {
  return action.trim().toLowerCase().replace(/_/g, "-").replace(/^(top|bottom)-(left|right)-quarter$/, "$1-$2");
}

/** 宿主清单决定各平台可用动作；最低宿主版本由插件清单约束。 */
export async function loadSupportedWindowActions(hostBridge?: WindowActionHost): Promise<WindowActionDefinition[]> {
  const result = await callHostTransport<unknown>("window_manage_list_actions", {}, hostBridge);
  if (!result.ok || !Array.isArray(result.data)) {
    throw new Error(resolveErrorMessage(result, t("loadActionsFailed")));
  }
  const supported = new Set(result.data.flatMap(item =>
    item && typeof item === "object" && typeof item.name === "string" ? [normalizeWindowActionName(item.name)] : []));
  return WINDOW_ACTIONS.filter(action => supported.has(action.id));
}

/** 只提交规范动作名；窗口目标、几何与成功状态全部由宿主确认。 */
export async function executeWindowAction(
  actionId: string,
  options: {
    windowId?: string;
    isZToolsSelf?: boolean;
    curWin?: WindowRect;
    monRect?: WindowRect;
    preferences?: Partial<WindowManagementPreferences>;
    hostBridge?: WindowActionHost;
    hostOverride?: WindowActionHost;
  } = {}
): Promise<WindowActionResult> {
  const canonical = typeof actionId === "string" ? normalizeWindowActionName(actionId) : "";
  const definition = WINDOW_ACTIONS.find(action => action.id === canonical);
  if (!definition) return { success: false, actionId, actionName: "", error: t("unsupportedAction") };
  const result = await callHostTransport<WindowHostResult>("window_manage_action", { action: canonical }, options.hostBridge ?? options.hostOverride);
  const data = result.data;
  if (!result.ok || !data || data.success === false || data.ok === false || (data.success !== true && data.ok !== true)) {
    return { success: false, actionId: canonical, actionName: definition.name,
      error: resolveErrorMessage(result.error ? result : data, t("actionUnconfirmed")) };
  }
  const rect = data.rect;
  const actualRect = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0 ? rect : undefined;
  try { await showHUD(t("adjustedHud", { name: definition.name })); } catch { /* 提示失败不改变已完成的窗口操作。 */ }
  return { success: true, actionId: canonical, actionName: definition.name, ...(actualRect ? { rect: actualRect } : {}) };
}
