import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useLocale,
  useState,
  useEffect,
  showToast,
  Toast
} from "@ztools/declarative-ui";
import {
  type WechatAccountItem,
  type WechatInstanceItem,
  deleteWeChatAccount,
  fetchWechatInstances,
  filterWechatInstances,
  formatBytes,
  formatInstanceState,
  launchWeChat,
  showWeChatInstance
} from "./logic.js";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";

export * from "./logic.js";

async function copyWithToast(text: string, successTitle: string): Promise<void> {
  try {
    await Clipboard.copy(text);
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t("toastCopyFailed"),
      message: err instanceof Error ? err.message : String(err)
    });
    return;
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, message: text });
}

export function WechatMultiCommand() {
  useLocale();
  const [searchText, setSearchText] = useState("");
  const [instances, setInstances] = useState<WechatInstanceItem[]>([]);
  const [accounts, setAccounts] = useState<WechatAccountItem[]>([]);
  const [installed, setInstalled] = useState(false);
  const [installPath, setInstallPath] = useState("");
  const [versionName, setVersionName] = useState("");
  const [loadError, setLoadError] = useState("");
  const [warning, setWarning] = useState("");
  const [isLoading, setIsLoading] = useState(true);

  async function refreshInstances(showNotice = false) {
    setIsLoading(true);
    try {
      const snap = await fetchWechatInstances();
      setInstances(snap.instances);
      setAccounts(snap.accounts);
      setInstalled(snap.installed);
      setInstallPath(snap.installPath);
      setVersionName(snap.versionName);
      setLoadError(snap.ok ? "" : resolveErrorMessage(snap, t("errReadProcessesFailed")));
      setWarning(snap.warning || "");
      if (!snap.ok) {
        if (showNotice) {
          await showToast({
            style: Toast.Style.Failure,
            title: t("errReadProcessesFailed"),
            message: snap.error
          });
        }
      } else if (showNotice) {
        await showToast({
          style: Toast.Style.Success,
          title: t("toastRefreshedTitle"),
          message: t("toastRefreshedMsg", { count: snap.instances.length, accounts: snap.accounts.length })
        });
      }
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    void refreshInstances(false);
  }, []);

  async function handleLaunch(wxid = "") {
    if (!installed && !installPath) {
      await showToast({
        style: Toast.Style.Failure,
        title: t("errLaunchFailed"),
        message: t("errWeChatNotInstalled")
      });
      return;
    }
    const res = await launchWeChat(wxid);
    if (!res.ok) {
      await showToast({ style: Toast.Style.Failure, title: t("errLaunchFailed"), message: res.message });
      return;
    }
    if (res.action === "already_running" && res.pid > 0) {
      await showWeChatInstance(res.pid);
    }
    await showToast({ style: Toast.Style.Success, title: res.message, message: t("launchLimitNote") });
    await refreshInstances(false);
  }

  async function handleShowInstance(pid: number) {
    const res = await showWeChatInstance(pid);
    await showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? res.message : t("errShowInstanceFailed"),
      message: res.ok ? "" : res.message
    });
  }

  async function handleDeleteAccount(acc: WechatAccountItem) {
    const res = await deleteWeChatAccount({ accountIndex: acc.index, wxid: acc.wxid });
    await showToast({
      style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
      title: res.ok ? res.message : t("errDeleteAccountFailed"),
      message: res.ok ? acc.wxid : res.message
    });
    if (res.ok) {
      await refreshInstances(false);
    }
  }

  const filteredInstances = filterWechatInstances(instances, searchText);
  const query = searchText.trim().toLowerCase();
  const filteredAccounts = query
    ? accounts.filter(
        (acc) =>
          acc.remark.toLowerCase().includes(query) ||
          acc.nickname.toLowerCase().includes(query) ||
          acc.wxid.toLowerCase().includes(query)
      )
    : accounts;

  const launchTitle = t("actionLaunchAgain");
  const showLaunchRow =
    !loadError &&
    (!query ||
      launchTitle.toLowerCase().includes(query) ||
      t("kwLaunch").toLowerCase().includes(query));

  const launchRow = List.Item({
    id: "wx-launch",
    title: launchTitle,
    subtitle: installed && installPath ? `${installPath} · ${t("launchLimitNote")}` : t("launchMissingPathSub"),
    icon: Icon.Plus,
    actions: ActionPanel({
      title: launchTitle,
      children: [Action({ title: launchTitle, icon: Icon.Plus, onAction: () => handleLaunch("") })]
    })
  });

  const statusRow = List.Item({
    id: "wx-status",
    title: t("errReadProcessesFailed"),
    subtitle: loadError,
    icon: Icon.ExclamationMark,
    actions: ActionPanel({
      title: t("errReadProcessesFailed"),
      children: [Action({ title: t("actionRetryRead"), icon: Icon.ArrowClockwise, onAction: () => refreshInstances(true) })]
    })
  });

  const instanceRows = filteredInstances.map((item) =>
    List.Item({
      id: item.id,
      title: item.displayName,
      subtitle: t("instanceSubtitle", { pid: item.pid, state: formatInstanceState(item.state) }),
      icon: Icon.AppWindow,
      accessories: [
        ...(item.wxid ? [{ tag: { value: item.wxid } }] : []),
        ...(item.memoryBytes > 0 ? [{ text: formatBytes(item.memoryBytes) }] : [])
      ],
      actions: ActionPanel({
        title: `${item.displayName} (PID ${item.pid})`,
        children: [
          Action({
            title: t("actionShowInstance"),
            icon: Icon.AppWindow,
            onAction: () => handleShowInstance(item.pid)
          }),
          Action({
            title: t("actionCopyPid"),
            icon: Icon.Clipboard,
            onAction: () => copyWithToast(String(item.pid), t("toastCopiedPid"))
          })
        ]
      })
    })
  );

  const accountRows = filteredAccounts.map((acc) => {
    const title = acc.remark || acc.nickname || acc.wxid || `${t("defaultProcName")} #${acc.index}`;
    return List.Item({
      id: `wx-acc-${acc.index}`,
      title,
      subtitle: acc.running
        ? t("accountSubtitleRunning", { wxid: acc.wxid })
        : t("accountSubtitleIdle", { wxid: acc.wxid }),
      icon: Icon.Person,
      actions: ActionPanel({
        title,
        children: [
          Action({
            title: t("actionLaunchAccount"),
            icon: Icon.Plus,
            onAction: () => handleLaunch(acc.wxid)
          }),
          Action({
            title: t("actionDeleteAccount"),
            icon: Icon.Trash,
            onAction: () => handleDeleteAccount(acc)
          })
        ]
      })
    });
  });

  const summaryText = loadError
    ? t("summaryFailed", { error: loadError })
    : !installed
      ? t("summaryNotInstalled")
      : t("summaryRunning", {
          version: versionName || "3.x/4.x",
          count: instances.length,
          accounts: accounts.length,
          warning: warning ? ` · ${warning}` : ""
        });

  return List({
    navigationTitle: t("navTitle"),
    searchBarPlaceholder: t("searchPlaceholder"),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading,
    filterBar: {
      summaryText,
      actions: [
        {
          id: "refresh-wx",
          label: t("actionRefresh"),
          title: t("actionRefresh"),
          style: "secondary",
          onAction: () => void refreshInstances(true)
        }
      ]
    },
    children: [
      List.Section({
        title: t("sectionActions"),
        children: loadError ? [statusRow] : showLaunchRow ? [launchRow] : []
      }),
      List.Section({
        title: t("sectionRunning", { count: filteredInstances.length }),
        children: instanceRows
      }),
      ...(accountRows.length > 0
        ? [
            List.Section({
              title: t("sectionAccounts", { count: filteredAccounts.length }),
              children: accountRows
            })
          ]
        : [])
    ]
  });
}

export default WechatMultiCommand;
