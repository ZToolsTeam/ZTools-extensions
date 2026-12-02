/**
 * 微信多开业务逻辑层 —— 全面对齐 WeChatMultiPlugin.dll 真实导出的 8 个 C++ 接口：
 * - IsWeChatInstalled
 * - GetAccounts
 * - GetInstances
 * - LaunchWeChat
 * - SetCallback
 * - DeleteAccount
 * - SetAccountRemark
 * - ShowInstance
 *
 * 安全与边界声明：
 * - 仅依赖同用户权限的白名单互斥体机制（requireAdmin: false），不注入/修改微信二进制；
 * - 遇到未在白名单内的未知微信版本或未安装微信时如实返回结构化错误，不盲目强启；
 * - 绝不提供终止用户微信进程的能力。
 */

import { invokePluginService, isRealElectronHost, formatBytes } from "./native-ipc.js";
import { t } from "./i18n.js";
import { extractErrorCode, resolveErrorMessage } from "./error-i18n.js";

type DynamicBridge = ReturnType<typeof JSON.parse>;

export { formatBytes };

export const DLL_PLUGIN_NAME = "WeChatMultiPlugin";

/** WeChatMultiPlugin.dll 真实导出的全部 8 个业务函数白名单 */
export const WECHAT_MULTI_DLL_FUNCTIONS = [
  "LaunchWeChat",
  "GetAccounts",
  "GetInstances",
  "SetCallback",
  "DeleteAccount",
  "SetAccountRemark",
  "IsWeChatInstalled",
  "ShowInstance"
] as const;

export type WeChatDllFunctionName = (typeof WECHAT_MULTI_DLL_FUNCTIONS)[number];

export function getHostRequiredMessage(): string {
  return t("hostRequired");
}

export function getLaunchLimitNote(): string {
  return t("launchLimitNote");
}

export type WeChatInstanceState = "starting" | "waiting_login" | "logged_in" | "exited" | "unknown";

export interface WechatInstallInfo {
  ok: boolean;
  installed: boolean;
  path: string;
  version: number;
  versionName: string;
  error?: string;
  errorCode?: string;
}

export interface WechatAccountItem {
  index: number;
  wxid: string;
  nickname: string;
  remark: string;
  avatarPath: string;
  running: boolean;
}

export interface WechatInstanceItem {
  id: string;
  pid: number;
  name: string;
  wxid: string;
  state: WeChatInstanceState;
  displayName: string;
  remark: string;
  nickname: string;
  avatarPath: string;
  memoryBytes: number;
  startTime: string;
}

export interface WechatMultiSnapshot {
  ok: boolean;
  error?: string;
  warning?: string;
  installed: boolean;
  installPath: string;
  version: number;
  versionName: string;
  instances: WechatInstanceItem[];
  accounts: WechatAccountItem[];
}

export interface WechatLaunchResult {
  ok: boolean;
  action?: "launched" | "already_running";
  pid: number;
  pids: number[];
  executablePath: string;
  message: string;
  errorCode?: string;
}

export interface WechatActionResult {
  ok: boolean;
  message: string;
  activated?: boolean;
  pid?: number;
  errorCode?: string;
}

function hostAvailable(hostOverride?: DynamicBridge): boolean {
  return Boolean(hostOverride) || isRealElectronHost(hostOverride);
}

function normalizeState(raw: unknown): WeChatInstanceState {
  switch (String(raw || "").toLowerCase()) {
    case "starting":
      return "starting";
    case "waiting_login":
      return "waiting_login";
    case "logged_in":
      return "logged_in";
    case "exited":
      return "exited";
    default:
      return "unknown";
  }
}

export function formatInstanceState(state: WeChatInstanceState): string {
  switch (state) {
    case "starting":
      return t("instanceStateStarting");
    case "waiting_login":
      return t("instanceStateWaitingLogin");
    case "logged_in":
      return t("instanceStateLoggedIn");
    case "exited":
      return t("instanceStateExited");
    default:
      return t("instanceStateUnknown");
  }
}

function toInstance(raw: DynamicBridge): WechatInstanceItem | null {
  if (!raw || typeof raw !== "object") return null;
  const pid = Number(raw.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const displayName = String(raw.displayName || raw.remark || raw.nickname || raw.name || t("defaultProcName"));
  const memoryBytes = Number(raw.workingSetBytes ?? raw.memoryBytes ?? 0);
  return {
    id: `wx-proc-${pid}`,
    pid,
    name: displayName,
    displayName,
    wxid: String(raw.wxid || ""),
    state: normalizeState(raw.state),
    remark: String(raw.remark || ""),
    nickname: String(raw.nickname || ""),
    avatarPath: String(raw.avatarPath || ""),
    memoryBytes: Number.isFinite(memoryBytes) && memoryBytes > 0 ? memoryBytes : 0,
    startTime: typeof raw.startTime === "string" ? raw.startTime : ""
  };
}

function toAccount(raw: DynamicBridge): WechatAccountItem | null {
  if (!raw || typeof raw !== "object") return null;
  const index = Number(raw.index);
  if (!Number.isInteger(index) || index < 0) return null;
  return {
    index,
    wxid: String(raw.wxid || ""),
    nickname: String(raw.nickname || ""),
    remark: String(raw.remark || ""),
    avatarPath: String(raw.avatarPath || ""),
    running: Boolean(raw.running)
  };
}

function mapLaunchErrorMessage(data: DynamicBridge, fallbackRes: DynamicBridge): { message: string; errorCode?: string } {
  const code = extractErrorCode(data) || extractErrorCode(fallbackRes);
  const rawErr = String(data?.error || fallbackRes?.error || "");
  if (
    code === "UNSUPPORTED_OPTION" ||
    code === "UNSUPPORTED_WECHAT_VERSION" ||
    data?.launchErrorCode === -8 ||
    /unsupported\s*wechat\s*version|whitelist/i.test(rawErr)
  ) {
    return { message: t("errUnsupportedVersion"), errorCode: "UNSUPPORTED_WECHAT_VERSION" };
  }
  if (
    code === "FILE_NOT_FOUND" ||
    code === "WECHAT_NOT_FOUND" ||
    data?.launchErrorCode === -1 ||
    /not\s*installed|installation\s*not\s*found/i.test(rawErr)
  ) {
    return { message: t("errWeChatNotInstalled"), errorCode: "WECHAT_NOT_FOUND" };
  }
  if (
    code === "PERMISSION_DENIED" ||
    data?.launchErrorCode === -9 ||
    /elevated\s*wechat|access\s*denied/i.test(rawErr)
  ) {
    return { message: t("errElevatedProcess"), errorCode: "PERMISSION_DENIED" };
  }
  return {
    message: resolveErrorMessage(data && typeof data === "object" && data.error ? data : fallbackRes, t("errLaunchFailed")),
    ...(code ? { errorCode: code } : {})
  };
}

/** 1/8: IsWeChatInstalled — 检测本机是否安装微信及版本/路径 */
export async function checkWeChatInstalled(hostOverride?: DynamicBridge): Promise<WechatInstallInfo> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, installed: false, path: "", version: 0, versionName: "", error: t("hostRequired") };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "IsWeChatInstalled", {}, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return {
      ok: false,
      installed: false,
      path: "",
      version: 0,
      versionName: "",
      error: resolveErrorMessage(errSource, t("errReadProcessesFailed")),
      ...(extractErrorCode(errSource) ? { errorCode: extractErrorCode(errSource) } : {})
    };
  }
  return {
    ok: true,
    installed: Boolean(data.installed),
    path: String(data.path || ""),
    version: typeof data.version === "number" && Number.isFinite(data.version) ? data.version : 0,
    versionName: String(data.versionName || "")
  };
}

/** 2/8: GetAccounts — 读取已保存的微信账号列表 */
export async function getWeChatAccounts(
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; accounts: WechatAccountItem[]; error?: string }> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, accounts: [], error: t("hostRequired") };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "GetAccounts", {}, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return { ok: false, accounts: [], error: resolveErrorMessage(errSource, t("errReadProcessesFailed")) };
  }
  const rawList = Array.isArray(data.accounts) ? data.accounts : [];
  const accounts = rawList
    .map(toAccount)
    .filter((item: WechatAccountItem | null): item is WechatAccountItem => item !== null);
  return { ok: true, accounts };
}

/** 3/8: GetInstances — 读取当前受监控的运行中微信实例列表 */
export async function getWeChatInstances(
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; instances: WechatInstanceItem[]; error?: string }> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, instances: [], error: t("hostRequired") };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "GetInstances", {}, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return { ok: false, instances: [], error: resolveErrorMessage(errSource, t("errReadProcessesFailed")) };
  }
  const rawList = Array.isArray(data.instances) ? data.instances : [];
  const instances = rawList
    .map(toInstance)
    .filter((item: WechatInstanceItem | null): item is WechatInstanceItem => item !== null);
  return { ok: true, instances };
}

/** 4/8: LaunchWeChat — 启动新微信实例或指定 wxid 账号（已运行时返回 already_running） */
export async function launchWeChat(wxid = "", hostOverride?: DynamicBridge): Promise<WechatLaunchResult> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, pid: 0, pids: [], executablePath: "", message: t("hostRequired") };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "LaunchWeChat", { wxid }, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.ok === false || data.success === false) {
    const mapped = mapLaunchErrorMessage(data, res);
    return {
      ok: false,
      pid: 0,
      pids: [],
      executablePath: "",
      message: mapped.message,
      ...(mapped.errorCode ? { errorCode: mapped.errorCode } : {})
    };
  }
  const pid = Number(data.pid ?? 0);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, pid: 0, pids: [], executablePath: "", message: t("errNoNewProcess") };
  }
  const action = data.action === "already_running" ? "already_running" : "launched";
  return {
    ok: true,
    action,
    pid,
    pids: [pid],
    executablePath: String(data.path || data.wechatPath || ""),
    message: action === "already_running" ? t("msgAlreadyRunning", { pid }) : t("msgLaunchedAgain", { pid })
  };
}

/** 5/8: SetCallback — 配置原生插件状态回调模式 */
export async function setWeChatCallback(
  params: Record<string, unknown> = {},
  hostOverride?: DynamicBridge
): Promise<WechatActionResult> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, message: t("hostRequired") };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "SetCallback", params, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return { ok: false, message: resolveErrorMessage(errSource, t("errSetCallbackFailed")) };
  }
  return { ok: true, message: String(data.message || "OK") };
}

/** 6/8: DeleteAccount — 删除已保存的本地账号记录（支持 accountIndex 或 wxid） */
export async function deleteWeChatAccount(
  target: { accountIndex?: number; wxid?: string },
  hostOverride?: DynamicBridge
): Promise<WechatActionResult> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, message: t("hostRequired") };
  }
  const params: Record<string, unknown> = {};
  if (typeof target.accountIndex === "number" && Number.isInteger(target.accountIndex) && target.accountIndex > 0) {
    params.accountIndex = target.accountIndex;
  }
  if (typeof target.wxid === "string" && target.wxid.trim()) {
    params.wxid = target.wxid.trim();
  }
  if (Object.keys(params).length === 0) {
    return { ok: false, message: t("errInvalidAccountIndex"), errorCode: "INVALID_PARAMS" };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "DeleteAccount", params, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return { ok: false, message: resolveErrorMessage(errSource, t("errDeleteAccountFailed")) };
  }
  return { ok: true, message: t("msgAccountDeleted") };
}

/** 7/8: SetAccountRemark — 修改已保存账号的本地备注名 */
export async function setWeChatAccountRemark(
  accountIndex: number,
  remark: string,
  hostOverride?: DynamicBridge
): Promise<WechatActionResult> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, message: t("hostRequired") };
  }
  if (!Number.isInteger(accountIndex) || accountIndex <= 0) {
    return { ok: false, message: t("errInvalidAccountIndex"), errorCode: "INVALID_PARAM_RANGE" };
  }
  const res = await invokePluginService<DynamicBridge>(
    DLL_PLUGIN_NAME,
    "SetAccountRemark",
    { accountIndex, remark: String(remark ?? "") },
    hostOverride
  );
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return { ok: false, message: resolveErrorMessage(errSource, t("errSetRemarkFailed")) };
  }
  return { ok: true, message: t("msgRemarkUpdated") };
}

/** 8/8: ShowInstance — 定位并激活指定 PID 的微信窗口 */
export async function showWeChatInstance(pid: number, hostOverride?: DynamicBridge): Promise<WechatActionResult> {
  if (!hostAvailable(hostOverride)) {
    return { ok: false, message: t("hostRequired") };
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, message: t("errShowInstanceFailed"), errorCode: "INVALID_PARAMS" };
  }
  const res = await invokePluginService<DynamicBridge>(DLL_PLUGIN_NAME, "ShowInstance", { pid }, hostOverride);
  const data = res.data;
  if (!res.ok || !data || typeof data !== "object" || data.success === false || data.ok === false) {
    const errSource = data && typeof data === "object" && data.error ? data : res;
    return {
      ok: false,
      message: resolveErrorMessage(errSource, t("errShowInstanceFailed")),
      ...(extractErrorCode(errSource) ? { errorCode: extractErrorCode(errSource) } : {})
    };
  }
  const activated = Boolean(data.activated);
  return {
    ok: true,
    pid,
    activated,
    message: activated ? t("msgInstanceActivated", { pid }) : t("msgInstanceFound", { pid })
  };
}

/**
 * 聚合拉取微信安装状态、运行中实例与已保存账号（全部走真实 C++ 导出接口）。
 */
export async function fetchWechatInstances(hostOverride?: DynamicBridge): Promise<WechatMultiSnapshot> {
  const empty: WechatMultiSnapshot = {
    ok: false,
    installed: false,
    installPath: "",
    version: 0,
    versionName: "",
    instances: [],
    accounts: []
  };
  if (!hostAvailable(hostOverride)) {
    return { ...empty, error: t("hostRequired") };
  }

  const [installInfo, instancesRes, accountsRes] = await Promise.all([
    checkWeChatInstalled(hostOverride),
    getWeChatInstances(hostOverride),
    getWeChatAccounts(hostOverride)
  ]);

  if (!installInfo.ok && !instancesRes.ok) {
    return {
      ...empty,
      error: installInfo.error || instancesRes.error || t("errReadProcessesFailed")
    };
  }

  const warnings: string[] = [];
  if (!installInfo.ok && installInfo.error) warnings.push(installInfo.error);
  if (!instancesRes.ok && instancesRes.error) warnings.push(instancesRes.error);
  if (!accountsRes.ok && accountsRes.error) warnings.push(accountsRes.error);

  return {
    ok: true,
    ...(warnings.length > 0 ? { warning: warnings.join(" · ") } : {}),
    installed: installInfo.installed,
    installPath: installInfo.path,
    version: installInfo.version,
    versionName: installInfo.versionName,
    instances: instancesRes.ok ? instancesRes.instances : [],
    accounts: accountsRes.ok ? accountsRes.accounts : []
  };
}

export const fetchWeChatMultiSnapshot = fetchWechatInstances;

export async function launchWechatAgain(hostOverride?: DynamicBridge): Promise<WechatLaunchResult> {
  return launchWeChat("", hostOverride);
}

export function filterWechatInstances(items: WechatInstanceItem[], query: string): WechatInstanceItem[] {
  if (!Array.isArray(items)) return [];
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!q) return items;
  return items.filter(
    (i) =>
      i.name.toLowerCase().includes(q) ||
      i.wxid.toLowerCase().includes(q) ||
      i.remark.toLowerCase().includes(q) ||
      String(i.pid).includes(q)
  );
}
