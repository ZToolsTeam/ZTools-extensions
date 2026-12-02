/**
 * 数据恢复插件（布局二：左侧模式/分类/物理磁盘导航 + 右侧可勾选文件列表）
 *
 * 两级恢复模式：
 * 1. 快速回收站恢复：解析 Windows $Recycle.Bin\<SID>\$I* 二进制元数据（v1/v2），
 *    还原原始文件名、原始完整路径、大小与删除时间；跨用户目录权限受限时如实提示。
 * 2. 磁盘深度恢复（管理员）：对接 DataRecoveryPlugin 真实 12 个导出接口，
 *    扫描物理磁盘与分区，并硬校验恢复目标盘符严禁与源待恢复分区相同。
 */

import {
  Action,
  ActionPanel,
  Icon,
  List,
  Toast,
  showToast,
  useEffect,
  useLocale,
  useState
} from "@ztools/declarative-ui";
import { t } from "./i18n.js";
import { resolveErrorMessage } from "./error-i18n.js";
import { isRealElectronHost } from "./native-ipc.js";
import {
  createEmptyRecoverySnapshot,
  enumScanFiles,
  fetchRecoverableFiles,
  formatBytes,
  getDeviceList,
  getNotInClientMessage,
  getRecoveryCategories,
  getScanHistory,
  openRecoveryFolder,
  recoverDeepFiles,
  restoreRunFolderName,
  restoreSelectedFiles,
  showRecoveryItem,
  startDiskScan,
  stopDiskScan,
  type DataRecoverySnapshot,
  type DeepScannedFileItem,
  type PhysicalDiskDevice,
  type RecoveryCategory,
  type RecoveryMode
} from "./logic.js";

export * from "./logic.js";

export function DataRecoveryCommand() {
  useLocale();
  const [mode, setMode] = useState<RecoveryMode>("recycle-bin");
  const [snapshot, setSnapshot] = useState<DataRecoverySnapshot>(() =>
    isRealElectronHost() ? createEmptyRecoverySnapshot() : createEmptyRecoverySnapshot(getNotInClientMessage())
  );
  const [selectedCategory, setSelectedCategory] = useState<RecoveryCategory>("all");
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [searchText, setSearchText] = useState<string>("");
  const [statusBanner, setStatusBanner] = useState<string>("");
  const [lastOutputDir, setLastOutputDir] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(isRealElectronHost());

  // 磁盘深度恢复状态
  const [devices, setDevices] = useState<PhysicalDiskDevice[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [activeScanTaskId, setActiveScanTaskId] = useState<string>("");
  const [activeScanId, setActiveScanId] = useState<string>("");
  const [deepFiles, setDeepFiles] = useState<DeepScannedFileItem[]>([]);
  const [deepError, setDeepError] = useState<string>("");

  const reloadRecoveryList = async () => {
    setIsLoading(true);
    try {
      const data = await fetchRecoverableFiles();
      setSnapshot(data);
      const existing = new Set(data.items.map((i) => i.id));
      setCheckedIds((prev) => prev.filter((id) => existing.has(id)));
      setStatusBanner(data.permissionWarning || "");
    } finally {
      setIsLoading(false);
    }
  };

  const reloadDeepDevices = async () => {
    setIsLoading(true);
    try {
      const res = await getDeviceList();
      if (!res.ok) {
        setDeepError(resolveErrorMessage(res, t("deepNoDevicesText")));
        setDevices([]);
      } else {
        setDeepError("");
        setDevices(res.data || []);
        if ((res.data || []).length > 0 && !selectedDeviceId) {
          setSelectedDeviceId(res.data![0].deviceId);
        }
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void reloadRecoveryList();
  }, []);

  const switchMode = async (nextMode: RecoveryMode) => {
    setMode(nextMode);
    setCheckedIds([]);
    setStatusBanner("");
    if (nextMode === "deep-disk") {
      await reloadDeepDevices();
    } else {
      await reloadRecoveryList();
    }
  };

  const handleStartDeepScan = async (device: PhysicalDiskDevice) => {
    setSelectedDeviceId(device.deviceId);
    setIsLoading(true);
    try {
      const taskId = `scan_${Date.now()}`;
      const res = await startDiskScan({
        taskId,
        deviceId: device.deviceId,
        partitionNum: -1,
        scanType: "quick",
        scanScenario: "deleted"
      });
      if (!res.ok || !res.data) {
        const errMsg = resolveErrorMessage(res, t("deepScanFailed", { error: t("hostNoResult") }));
        setDeepError(errMsg);
        showToast({ style: Toast.Style.Failure, title: t("restoreFailedTitle"), message: errMsg });
        return;
      }
      setDeepError("");
      setActiveScanTaskId(taskId);
      setActiveScanId(res.data.scanId);
      showToast({
        style: Toast.Style.Success,
        title: t("deepScanStartedTitle"),
        message: t("deepScanStartedMsg", { scanId: res.data.scanId || taskId })
      });
      if (res.data.scanId) {
        const enumRes = await enumScanFiles({ scanId: res.data.scanId, pageIndex: 0, pageSize: 100 });
        if (enumRes.ok && enumRes.data) {
          setDeepFiles(enumRes.data.files);
        }
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleStopDeepScan = async () => {
    if (!activeScanTaskId) return;
    const res = await stopDiskScan(activeScanTaskId);
    if (res.ok) {
      setActiveScanTaskId("");
      showToast({ style: Toast.Style.Success, title: t("deepScanStoppedTitle") });
    } else {
      showToast({ style: Toast.Style.Failure, title: t("restoreFailedTitle"), message: res.error });
    }
  };

  const handleLoadScanHistory = async () => {
    setIsLoading(true);
    try {
      const histRes = await getScanHistory(20);
      if (!histRes.ok || !histRes.data || histRes.data.length === 0) {
        setDeepError(histRes.ok ? t("emptyText") : resolveErrorMessage(histRes, t("emptyText")));
        return;
      }
      const latest = histRes.data[0];
      setActiveScanId(latest.scanId);
      const enumRes = await enumScanFiles({ scanId: latest.scanId, pageIndex: 0, pageSize: 100 });
      if (enumRes.ok && enumRes.data) {
        setDeepFiles(enumRes.data.files);
        setDeepError("");
      } else {
        setDeepError(enumRes.error || "");
      }
    } finally {
      setIsLoading(false);
    }
  };

  const keyword = searchText.trim().toLowerCase();

  const visibleRecycleItems = snapshot.items.filter((item) => {
    if (selectedCategory !== "all" && item.category !== selectedCategory) return false;
    if (keyword) {
      const hay = `${item.name} ${item.originalPath || ""} ${item.cachePath} ${item.categoryName}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  const visibleDeepItems = deepFiles.filter((item) => {
    if (!keyword) return true;
    const hay = `${item.name} ${item.path} ${item.type}`.toLowerCase();
    return hay.includes(keyword);
  });

  const checkedSet = new Set(checkedIds);

  const selectedRecycleItems = snapshot.items.filter((item) => checkedSet.has(item.id));
  const selectedDeepItems = deepFiles.filter((item) => checkedSet.has(item.fileId));
  const selectedCount = mode === "recycle-bin" ? selectedRecycleItems.length : selectedDeepItems.length;
  const selectedBytes =
    mode === "recycle-bin"
      ? selectedRecycleItems.reduce((acc, item) => acc + item.sizeBytes, 0)
      : selectedDeepItems.reduce((acc, item) => acc + item.size, 0);

  const toggleItemCheck = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]));
  };

  const currentVisibleIds =
    mode === "recycle-bin" ? visibleRecycleItems.map((i) => i.id) : visibleDeepItems.map((i) => i.fileId);

  const toggleAllVisible = () => {
    const allChecked = currentVisibleIds.length > 0 && currentVisibleIds.every((id) => checkedSet.has(id));
    if (allChecked) {
      const removeSet = new Set(currentVisibleIds);
      setCheckedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setCheckedIds((prev) => Array.from(new Set([...prev, ...currentVisibleIds])));
    }
  };

  const handleBatchRestore = async () => {
    if (selectedCount === 0) {
      showToast({ style: Toast.Style.Failure, title: t("selectFilesFirst") });
      return;
    }
    setIsLoading(true);
    try {
      if (mode === "recycle-bin") {
        const res = await restoreSelectedFiles(selectedRecycleItems, snapshot.restoreTargetDir);
        if (res.outputDir) setLastOutputDir(res.outputDir);
        setStatusBanner(res.message);
        showToast({
          style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
          title: res.ok ? t("restoreSuccessTitle") : res.restoredCount > 0 ? t("restorePartialTitle") : t("restoreFailedTitle"),
          message: res.message
        });
      } else {
        const currentDevice = devices.find((d) => d.deviceId === selectedDeviceId);
        const sourceDrives = currentDevice ? currentDevice.volumes : [];
        const baseDir = snapshot.restoreTargetDir;
        const targetPath = baseDir ? `${baseDir}\\${restoreRunFolderName()}` : "";
        const res = await recoverDeepFiles({
          taskId: `recover_${Date.now()}`,
          scanId: activeScanId,
          fileIds: selectedDeepItems.map((i) => i.fileId),
          targetPath,
          sourceDrives
        });
        if (!res.ok) {
          setStatusBanner(res.error || "");
          showToast({ style: Toast.Style.Failure, title: t("restoreFailedTitle"), message: res.error });
        } else {
          setLastOutputDir(targetPath);
          const msg = t("deepRecoverStartedMsg", { count: selectedDeepItems.length, dir: targetPath });
          setStatusBanner(msg);
          showToast({ style: Toast.Style.Success, title: t("deepRecoverStartedTitle"), message: msg });
        }
      }
    } finally {
      setIsLoading(false);
    }
  };

  const openOutputFolder = async () => {
    const dir = lastOutputDir || snapshot.restoreTargetDir;
    const ok = await openRecoveryFolder(dir);
    if (!ok) {
      showToast({
        style: Toast.Style.Failure,
        title: t("openFolderFailedTitle"),
        message: dir ? t("openFolderMissingHint", { dir }) : t("desktopPathUnavailable")
      });
    }
  };

  const locateItem = async (path: string) => {
    const ok = await showRecoveryItem(path);
    if (!ok) {
      showToast({ style: Toast.Style.Failure, title: t("locateFailedTitle"), message: path });
    }
  };

  const selectionText = t("selectionSummary", {
    count: selectedCount,
    size: formatBytes(selectedBytes),
    dir: snapshot.restoreTargetDir || t("unknownTarget")
  });

  const summaryText =
    mode === "recycle-bin"
      ? snapshot.error
        ? snapshot.error
        : statusBanner
          ? `${statusBanner} · ${selectionText}`
          : t("recycleSummary", {
              count: snapshot.items.length,
              size: formatBytes(snapshot.totalSizeBytes),
              selection: selectionText
            })
      : deepError
        ? deepError
        : statusBanner
          ? `${statusBanner} · ${selectionText}`
          : t("deepSummary", {
              devices: devices.length,
              count: deepFiles.length,
              selection: selectionText
            });

  const restoreAction = () =>
    Action({
      title: t("copyCheckedAction", { count: selectedCount }),
      icon: Icon.CheckCircle,
      onAction: handleBatchRestore
    });

  const categories = getRecoveryCategories();

  const recycleNavNodes = [
    List.Item({
      id: "nav-rec-all",
      title: t("allRecycleFiles"),
      subtitle: t("itemCount", { count: snapshot.items.length }),
      icon: Icon.HardDrive,
      onSelect: () => {
        setMode("recycle-bin");
        setSelectedCategory("all");
      },
      accessories: [
        { tag: { value: t("itemCount", { count: snapshot.items.length }) } },
        { text: formatBytes(snapshot.totalSizeBytes) }
      ],
      actions: ActionPanel({
        children: [
          restoreAction(),
          Action({
            title: t("openRecoveryFolder"),
            icon: Icon.Folder,
            onAction: openOutputFolder
          })
        ]
      })
    }),
    ...categories.map((cat) => {
      const catItems = snapshot.items.filter((i) => i.category === cat.id);
      const catBytes = catItems.reduce((s, i) => s + i.sizeBytes, 0);
      const ratio = Math.min(1, catBytes / Math.max(1, snapshot.totalSizeBytes));

      return List.Item({
        id: `nav-rec-${cat.id}`,
        title: cat.name,
        subtitle: cat.subtitle,
        icon: Icon.Document,
        onSelect: () => {
          setMode("recycle-bin");
          setSelectedCategory(cat.id);
        },
        accessories: [
          { progress: ratio },
          { tag: { value: t("itemCount", { count: catItems.length }) } },
          { text: formatBytes(catBytes) }
        ],
        actions: ActionPanel({
          children: [
            Action({
              title: t("filterCategoryAction", { name: cat.name }),
              icon: Icon.Filter,
              onAction: () => {
                setMode("recycle-bin");
                setSelectedCategory(cat.id);
              }
            }),
            restoreAction()
          ]
        })
      });
    })
  ];

  const deepNavNodes =
    devices.length > 0
      ? devices.map((device) =>
          List.Item({
            id: `nav-disk-${device.deviceId}`,
            title: device.name,
            subtitle: t("deepDeviceSubtitle", {
              type: device.type,
              size: formatBytes(device.size),
              volumes: device.volumes.length > 0 ? device.volumes.map((v) => `${v}:`).join(", ") : t("deepVolumesUnknown")
            }),
            icon: Icon.HardDrive,
            onSelect: () => {
              setMode("deep-disk");
              setSelectedDeviceId(device.deviceId);
            },
            actions: ActionPanel({
              children: [
                Action({
                  title: t("deepStartScanAction"),
                  icon: Icon.MagnifyingGlass,
                  onAction: () => handleStartDeepScan(device)
                }),
                ...(activeScanTaskId
                  ? [
                      Action({
                        title: t("deepStopScanAction"),
                        icon: Icon.Stop,
                        onAction: handleStopDeepScan
                      })
                    ]
                  : []),
                Action({
                  title: t("deepLoadHistoryAction"),
                  icon: Icon.Clock,
                  onAction: handleLoadScanHistory
                })
              ]
            })
          })
        )
      : [
          List.Item({
            id: "nav-disk-empty",
            title: t("deepSectionTitle"),
            subtitle: deepError || t("deepNoDevicesText"),
            icon: Icon.HardDrive,
            onSelect: () => void switchMode("deep-disk"),
            actions: ActionPanel({
              children: [
                Action({
                  title: t("rescanAction"),
                  icon: Icon.ArrowClockwise,
                  onAction: () => void reloadDeepDevices()
                }),
                Action({
                  title: t("deepLoadHistoryAction"),
                  icon: Icon.Clock,
                  onAction: handleLoadScanHistory
                })
              ]
            })
          })
        ];

  const subListItems =
    mode === "recycle-bin"
      ? visibleRecycleItems.map((item) => {
          const isChecked = checkedSet.has(item.id);
          const subtitle =
            item.originalPath && item.deletedAtText
              ? t("deletedAtSubtitle", { path: item.originalPath, time: item.deletedAtText })
              : item.originalPath
                ? item.originalPath
                : item.modifiedText
                  ? t("modifiedSubtitle", { path: item.cachePath, time: item.modifiedText })
                  : item.cachePath;

          return List.Item({
            id: `rec-item-${item.id}`,
            title: item.name,
            subtitle,
            icon: Icon.Document,
            checkable: true,
            checked: isChecked,
            onCheckChange: () => toggleItemCheck(item.id),
            onToggleCheck: () => toggleItemCheck(item.id),
            accessories: [{ tag: { value: item.categoryName } }, { text: formatBytes(item.sizeBytes) }],
            actions: ActionPanel({
              children: [
                restoreAction(),
                Action({
                  title: t("locateInExplorer"),
                  icon: Icon.Folder,
                  onAction: () => locateItem(item.cachePath)
                }),
                Action({
                  title: isChecked ? t("uncheckFile") : t("checkFile"),
                  icon: Icon.CheckCircle,
                  onAction: () => toggleItemCheck(item.id)
                }),
                Action({
                  title: t("openRecoveryFolder"),
                  icon: Icon.Folder,
                  onAction: openOutputFolder
                })
              ]
            })
          });
        })
      : visibleDeepItems.map((item) => {
          const isChecked = checkedSet.has(item.fileId);
          return List.Item({
            id: `deep-item-${item.fileId}`,
            title: item.name,
            subtitle: item.path,
            icon: Icon.Document,
            checkable: true,
            checked: isChecked,
            onCheckChange: () => toggleItemCheck(item.fileId),
            onToggleCheck: () => toggleItemCheck(item.fileId),
            accessories: [{ tag: { value: item.type } }, { text: formatBytes(item.size) }],
            actions: ActionPanel({
              children: [
                restoreAction(),
                Action({
                  title: isChecked ? t("uncheckFile") : t("checkFile"),
                  icon: Icon.CheckCircle,
                  onAction: () => toggleItemCheck(item.fileId)
                }),
                Action({
                  title: t("openRecoveryFolder"),
                  icon: Icon.Folder,
                  onAction: openOutputFolder
                })
              ]
            })
          });
        });

  const allChecked = currentVisibleIds.length > 0 && currentVisibleIds.every((id) => checkedSet.has(id));
  const someChecked = currentVisibleIds.some((id) => checkedSet.has(id));

  return List({
    isLoading,
    searchBarPlaceholder: t("searchPlaceholder"),
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    filterBar: {
      summaryText,
      actions: [
        {
          id: "toggle-mode",
          title: mode === "recycle-bin" ? t("switchToDeepMode") : t("switchToRecycleMode"),
          style: "secondary",
          onAction: () => {
            void switchMode(mode === "recycle-bin" ? "deep-disk" : "recycle-bin");
          }
        },
        {
          id: "rescan",
          title: t("rescanAction"),
          style: "secondary",
          onAction: () => {
            if (mode === "recycle-bin") {
              void reloadRecoveryList();
            } else {
              void reloadDeepDevices();
            }
          }
        }
      ]
    },
    subList: {
      title: t("subListTitle", { count: currentVisibleIds.length, size: formatBytes(selectedBytes) }),
      subtitle: mode === "recycle-bin" ? t("subListSubtitleRecycle") : t("subListSubtitleDeep"),
      emptyText:
        (mode === "recycle-bin" ? snapshot.error : deepError) || (isLoading ? t("loadingText") : t("emptyText")),
      checkable: currentVisibleIds.length > 0,
      checked: allChecked ? true : someChecked ? "indeterminate" : false,
      onCheckChange: () => toggleAllVisible(),
      items: subListItems
    },
    children: [
      List.Section({
        title: t("sectionTitle"),
        subtitle: t("sectionSubtitle"),
        children: recycleNavNodes
      }),
      List.Section({
        title: t("deepSectionTitle"),
        subtitle: t("deepSectionSubtitle"),
        children: deepNavNodes
      })
    ]
  });
}

export default DataRecoveryCommand;
