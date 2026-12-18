/**
 * C 盘搬家（布局二：左侧目录分类 + 右侧可勾选目录明细）
 *
 * - 搜索框右侧下拉框选择目标分区（<盘符>\ZToolsMoved）
 * - 目录默认不勾选；迁移只作用于已勾选的目录，执行前确认，并在系统窗口里依次授权源目录与目标分区
 * - 左侧分类只用来筛选，不触发迁移
 */

import {
  Action,
  ActionPanel,
  Icon,
  List,
  Toast,
  confirmAlert,
  showToast,
  useEffect,
  useLocale,
  useRef,
  useState
} from "@ztools/declarative-ui";
import { isRealElectronHost } from "./native-ipc.js";
import { t } from "./i18n.js";
import {
  authorizeMoveSources,
  authorizeMoveTarget,
  authorizeRestoreSource,
  createEmptyMoverSnapshot,
  destinationPathFor,
  executeDirectoryMove,
  fetchMoverSnapshot,
  formatBytes,
  getMoverCategories,
  openMoverFolderLocation,
  pickAndScanCustomFolder,
  rescanCustomFolders,
  restoreMigratedFolder,
  validateMoveSelection,
  type MigratedFolderItem,
  type MovableFolderItem,
  type MoverCategory,
  type MoverSnapshot
} from "./logic.js";
import { resolveErrorMessage } from './error-i18n.js'

export function MoverCommand() {
  useLocale();
  const isRealHost = isRealElectronHost();
  const [snapshot, setSnapshot] = useState<MoverSnapshot>(() =>
    createEmptyMoverSnapshot(isRealHost ? undefined : t("notInClient"))
  );
  const [selectedCategory, setSelectedCategory] = useState<MoverCategory>("all");
  const [targetRoot, setTargetRoot] = useState<string>("");
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [searchText, setSearchText] = useState<string>("");
  const [statusBanner, setStatusBanner] = useState<string>("");
  const [customFolderPaths, setCustomFolderPaths] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(isRealHost);
  const customFolderPathsRef = useRef<string[]>([]);
  const busy = useRef(false);

  const reloadMoverSnapshot = async (customPathsOverride?: string[]) => {
    if (!isRealHost) return;
    setIsLoading(true);
    try {
      const data = await fetchMoverSnapshot();
      const customPaths = customPathsOverride ?? customFolderPathsRef.current;
      let mergedFolders = data.folders;
      if (customPaths.length > 0 && !data.error) {
        const rescanned = await rescanCustomFolders(customPaths, data.folders);
        if (rescanned.length > 0) {
          mergedFolders = [...data.folders, ...rescanned];
        }
        const survivingPaths = rescanned.map((item) => item.sourcePath);
        customFolderPathsRef.current = survivingPaths;
        setCustomFolderPaths(survivingPaths);
      }
      const nextSnapshot: MoverSnapshot = {
        ...data,
        folders: mergedFolders,
        totalMovableBytes: mergedFolders.reduce((acc, item) => acc + item.sizeBytes, 0)
      };
      setSnapshot(nextSnapshot);
      // 重新扫描后只保留仍然存在的勾选，不自动勾选任何目录
      const ids = new Set(mergedFolders.map((f) => f.id));
      setCheckedIds((prev) => prev.filter((id) => ids.has(id)));
      setTargetRoot((prev) =>
        data.targetDrives.some((d) => d.targetRoot === prev) ? prev : data.targetDrives[0]?.targetRoot || ""
      );
      if (data.error) setStatusBanner(data.error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddCustomFolder = async () => {
    if (!isRealHost) {
      await showToast({ style: Toast.Style.Failure, title: t("notInClient") });
      return;
    }
    if (busy.current) return;
    setIsLoading(true);
    try {
      const res = await pickAndScanCustomFolder(snapshot.folders);
      if (!res.ok) {
        if (!res.canceled && res.error) {
          await showToast({ style: Toast.Style.Failure, title: t("cannotAddFolderTitle"), message: res.error });
        }
        return;
      }
      const nextPaths = Array.from(new Set([...customFolderPathsRef.current, res.item.sourcePath]));
      customFolderPathsRef.current = nextPaths;
      setCustomFolderPaths(nextPaths);
      setSnapshot((prev) => {
        const folders = [...prev.folders, res.item];
        return {
          ...prev,
          folders,
          totalMovableBytes: folders.reduce((acc, item) => acc + item.sizeBytes, 0)
        };
      });
      setCheckedIds((prev) => Array.from(new Set([...prev, res.item.id])));
      setStatusBanner("");
      await showToast({ style: Toast.Style.Success, title: t("toastCustomAdded", { name: res.item.name }) });
    } finally {
      setIsLoading(false);
    }
  };

  // 保留 customFolderPaths 读取以供会话态响应式一致
  void customFolderPaths;

  useEffect(() => {
    void reloadMoverSnapshot();
  }, []);

  const keyword = searchText.trim().toLowerCase();
  const visibleFolders = snapshot.folders.filter((folder) => {
    if (selectedCategory !== "all" && folder.category !== selectedCategory) return false;
    if (keyword) {
      const hay = `${folder.name} ${folder.sourcePath} ${folder.categoryName}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  const checkedSet = new Set(checkedIds);
  const selectedFolders = snapshot.folders.filter((f) => checkedSet.has(f.id));
  const selectedBytes = selectedFolders.reduce((acc, item) => acc + item.sizeBytes, 0);
  const targetDrive = snapshot.targetDrives.find((d) => d.targetRoot === targetRoot);

  const toggleFolderCheck = (folder: MovableFolderItem) => {
    setCheckedIds((prev) =>
      prev.includes(folder.id) ? prev.filter((id) => id !== folder.id) : [...prev, folder.id]
    );
  };

  const toggleAllVisible = () => {
    const visibleIds = visibleFolders.map((f) => f.id);
    const allChecked = visibleIds.length > 0 && visibleIds.every((id) => checkedSet.has(id));
    if (allChecked) {
      const removeSet = new Set(visibleIds);
      setCheckedIds((prev) => prev.filter((id) => !removeSet.has(id)));
    } else {
      setCheckedIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  const handleBatchMove = async () => {
    if (!isRealHost) {
      await showToast({ style: Toast.Style.Failure, title: t("notInClient") });
      return;
    }
    if (busy.current) return;
    if (!targetRoot) {
      await showToast({ style: Toast.Style.Failure, title: t("noTargetDriveTitle"), message: t("noTargetDriveMessage") });
      return;
    }
    const folders = selectedFolders;
    const invalid = validateMoveSelection(folders, targetRoot, targetDrive?.freeBytes || 0);
    if (invalid) {
      await showToast({ style: Toast.Style.Failure, title: t("cannotMoveTitle"), message: invalid });
      return;
    }
    busy.current = true;
    try {
      const hasApproximate = folders.some((f) => f.isApproximate === true);
      const list = folders
        .map((f) =>
          t(f.isApproximate ? "confirmMoveItemApprox" : "confirmMoveItem", {
            name: f.name,
            sourcePath: f.sourcePath,
            size: formatBytes(f.sizeBytes)
          })
        )
        .join("\n");
      const confirmed = await confirmAlert({
        title: t("confirmMoveTitle", { count: folders.length, targetRoot }),
        message: `${t("confirmMoveMessage", { list })}${hasApproximate ? t("confirmMoveApproxWarning") : ""}`,
        primaryAction: { title: t("confirmMovePrimary"), style: "destructive" }
      });
      if (!confirmed) return;
      const sourceGrant = await authorizeMoveSources(folders);
      if (!sourceGrant.ok) {
        if (sourceGrant.canceled) {
          setStatusBanner(t("statusCanceled"));
        } else {
          await showToast({ style: Toast.Style.Failure, title: t("noSourceAuthTitle"), message: sourceGrant.error });
        }
        return;
      }
      const grant = await authorizeMoveTarget(targetRoot);
      if (!grant.ok) {
        if (grant.canceled) {
          setStatusBanner(t("statusCanceled"));
        } else {
          await showToast({ style: Toast.Style.Failure, title: t("noAuthTitle"), message: grant.error });
        }
        return;
      }
      setIsLoading(true);
      const res = await executeDirectoryMove(folders, targetRoot);
      setStatusBanner(res.message);
      const movedPaths = new Set(res.results.filter((r) => r.status === "moved").map((r) => r.sourcePath));
      setCheckedIds((prev) => prev.filter((id) => !folders.some((f) => f.id === id && movedPaths.has(f.sourcePath))));
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok ? t("movedCountToast", { count: res.movedCount }) : res.movedCount > 0 ? t("partialMoveToast") : t("moveFailedToast"),
        message: res.message
      });
      await reloadMoverSnapshot();
    } finally {
      busy.current = false;
      setIsLoading(false);
    }
  };

  const handleShowPathInFolder = async (folderPath: string) => {
    const ok = await openMoverFolderLocation(folderPath);
    if (!ok) await showToast({ style: Toast.Style.Failure, title: t("revealFailedTitle"), message: folderPath });
  };

  const handleRestoreFolder = async (item: MigratedFolderItem) => {
    if (!isRealHost) {
      await showToast({ style: Toast.Style.Failure, title: t("notInClient") });
      return;
    }
    if (busy.current) return;
    busy.current = true;
    try {
      const confirmed = await confirmAlert({
        title: t("confirmRestoreTitle", { name: item.name }),
        message: item.targetPath
          ? t("confirmRestoreMessageWithTarget", {
              name: item.name,
              sourcePath: item.sourcePath,
              targetPath: item.targetPath
            })
          : t("confirmRestoreMessage", {
              name: item.name,
              sourcePath: item.sourcePath
            }),
        primaryAction: { title: t("confirmRestorePrimary"), style: "destructive" }
      });
      if (!confirmed) return;

      const sourceGrant = await authorizeRestoreSource(item);
      if (!sourceGrant.ok) {
        if (sourceGrant.canceled) {
          setStatusBanner(t("statusRestoreCanceled"));
        } else {
          await showToast({
            style: Toast.Style.Failure,
            title: t("noRestoreAuthTitle"),
            message: sourceGrant.error
          });
        }
        return;
      }

      setIsLoading(true);
      const res = await restoreMigratedFolder(item);
      setStatusBanner(res.message);
      await showToast({
        style: res.ok ? Toast.Style.Success : Toast.Style.Failure,
        title: res.ok
          ? t("restoreSuccessToastTitle", { name: item.name })
          : t("restoreFailedToastTitle"),
        message: res.message
      });
      await reloadMoverSnapshot();
    } finally {
      busy.current = false;
      setIsLoading(false);
    }
  };

  const maxFolderBytes = Math.max(1, ...visibleFolders.map((f) => f.sizeBytes));

  const hasApproxSelected = selectedFolders.some((f) => f.isApproximate === true);
  const summaryText =
    statusBanner ||
    (snapshot.error
      ? snapshot.error
      : isLoading && snapshot.folders.length === 0
        ? t("scanningCDrive")
        : snapshot.targetDrives.length === 0
          ? t("noNonCDrive")
          : `${t("summaryDefault", {
              free: formatBytes(snapshot.cDriveFreeBytes),
              count: selectedFolders.length,
              selected: formatBytes(selectedBytes),
              target: targetRoot || t("targetUnselected")
            })}${hasApproxSelected ? t("summaryApproxHint") : ""}`);

  const categories = getMoverCategories();

  const leftNavNodes = [
    List.Item({
      id: "nav-mover-all",
      title: t("allDirsTitle"),
      subtitle: t("allDirsSubtitle", { count: snapshot.folders.length }),
      icon: Icon.HardDrive,
      onSelect: () => setSelectedCategory("all"),
      accessories: [{ text: formatBytes(snapshot.totalMovableBytes) }],
      actions: ActionPanel({
        children: [
          Action({
            title: t("viewAllDirsAction"),
            icon: Icon.Filter,
            onAction: () => setSelectedCategory("all")
          })
        ]
      })
    }),
    ...categories
      .filter((cat) => {
        if (cat.id !== "custom") return true;
        return selectedCategory === "custom" || snapshot.folders.some((f) => f.category === "custom");
      })
      .map((cat) => {
        const catFolders = snapshot.folders.filter((f) => f.category === cat.id);
        const catBytes = catFolders.reduce((s, f) => s + f.sizeBytes, 0);
        return List.Item({
          id: `nav-mover-${cat.id}`,
          title: cat.name,
          subtitle: t("catSubtitleWithCount", { subtitle: cat.subtitle, count: catFolders.length }),
          icon: Icon.Folder,
          onSelect: () => setSelectedCategory(cat.id),
          accessories: [{ text: formatBytes(catBytes) }],
          actions: ActionPanel({
            children: [
              Action({
                title: t("viewCategoryAction", { name: cat.name }),
                icon: Icon.Filter,
                onAction: () => setSelectedCategory(cat.id)
              })
            ]
          })
        });
      })
  ];

  const subListItems = visibleFolders.map((folder) => {
    const isChecked = checkedSet.has(folder.id);
    const checkActionItem = Action({
      title: isChecked ? t("uncheckAction") : t("checkAction"),
      icon: Icon.CheckCircle,
      onAction: () => toggleFolderCheck(folder)
    });
    const revealActionItem = Action({
      title: t("revealInExplorerAction"),
      icon: Icon.Folder,
      onAction: () => handleShowPathInFolder(folder.sourcePath)
    });
    const moveActionItem = Action({
      title: t("moveCheckedAction", { count: selectedFolders.length }),
      icon: Icon.ArrowRight,
      shortcut: { modifiers: ["ctrl"], key: "return" },
      onAction: handleBatchMove
    });

    return List.Item({
      id: `mover-item-${folder.id}`,
      title: folder.name,
      subtitle: targetRoot
        ? `${folder.sourcePath} → ${destinationPathFor(folder.sourcePath, targetRoot)}`
        : folder.sourcePath,
      icon: Icon.Folder,
      checkable: true,
      checked: isChecked,
      onCheckChange: () => toggleFolderCheck(folder),
      accessories: [
        { progress: Math.min(1, folder.sizeBytes / maxFolderBytes) },
        ...(selectedCategory === "all" ? [{ tag: { value: folder.categoryName } }] : []),
        ...(folder.isApproximate ? [{ tag: { value: t("tagApproximateEstimate") } }] : []),
        {
          text: folder.isApproximate
            ? t("approxSizeText", { size: formatBytes(folder.sizeBytes) })
            : formatBytes(folder.sizeBytes)
        }
      ],
      actions: ActionPanel({
        // 永远把「勾选/取消勾选」放在第 1 位（Enter 动作），防止误按 Enter 直接触发迁移；已勾选时用次动作或顶栏主按钮迁移
        children:
          selectedFolders.length === 0
            ? [checkActionItem, revealActionItem]
            : [checkActionItem, moveActionItem, revealActionItem]
      })
    });
  });

  const visibleMigratedFolders = snapshot.migratedFolders.filter((item) => {
    if (!keyword) return true;
    const hay = `${item.name} ${item.sourcePath} ${item.targetPath}`.toLowerCase();
    return hay.includes(keyword);
  });

  const migratedNodes = visibleMigratedFolders.map((item) =>
    List.Item({
      id: `mover-migrated-${item.id}`,
      title: item.name,
      subtitle: item.targetPath ? `${item.sourcePath} ← ${item.targetPath}` : item.sourcePath,
      icon: Icon.ArrowCounterClockwise,
      accessories: [
        { tag: { value: t("tagMigratedJunction") } },
        ...(item.sizeBytes > 0 ? [{ text: formatBytes(item.sizeBytes) }] : [])
      ],
      actions: ActionPanel({
        children: [
          Action({
            title: t("restoreFolderAction"),
            icon: Icon.ArrowCounterClockwise,
            style: Action.Style.Destructive,
            onAction: () => {
              void handleRestoreFolder(item);
            }
          }),
          Action({
            title: t("revealInExplorerAction"),
            icon: Icon.Folder,
            onAction: () => {
              void handleShowPathInFolder(item.sourcePath);
            }
          }),
          ...(item.targetPath
            ? [
                Action({
                  title: t("revealTargetInExplorerAction"),
                  icon: Icon.Folder,
                  onAction: () => {
                    void handleShowPathInFolder(item.targetPath);
                  }
                })
              ]
            : [])
        ]
      })
    })
  );

  const rescanFilterAction = {
    id: "rescan",
    title: t("rescanAction"),
    style: "secondary",
    onAction: () => {
      setStatusBanner("");
      void reloadMoverSnapshot();
    }
  };

  const filterBarActions = !isRealHost
    ? []
    : selectedFolders.length > 0
      ? [
          {
            id: "move-checked",
            title: t("moveCheckedAction", { count: selectedFolders.length }),
            style: "primary",
            onAction: () => {
              void handleBatchMove();
            }
          },
          rescanFilterAction
        ]
      : [
          {
            id: "add-custom-folder",
            title: t("addCustomFolderAction"),
            style: "secondary",
            onAction: () => {
              void handleAddCustomFolder();
            }
          },
          rescanFilterAction
        ];

  const allChecked = visibleFolders.length > 0 && visibleFolders.every((f) => checkedSet.has(f.id));
  const someChecked = visibleFolders.some((f) => checkedSet.has(f.id));

  return List({
    isLoading,
    searchBarPlaceholder: t("searchPlaceholder"),
    searchText,
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    actions: isRealHost
      ? ActionPanel({
          children: [
            Action({
              title: t("addCustomFolderAction"),
              icon: Icon.Plus,
              onAction: () => void handleAddCustomFolder()
            }),
            Action({
              title: t("rescanAction"),
              icon: Icon.ArrowClockwise,
              onAction: () => {
                setStatusBanner("");
                void reloadMoverSnapshot();
              }
            })
          ]
        })
      : undefined,
    searchBarAccessory:
      snapshot.targetDrives.length > 0
        ? List.Dropdown({
            tooltip: t("targetDropdownTooltip"),
            value: targetRoot,
            onChange: (val) => setTargetRoot(val),
            children: snapshot.targetDrives.map((d) =>
              List.Dropdown.Item({
                title: d.label,
                value: d.targetRoot
              })
            )
          })
        : undefined,
    filterBar: {
      summaryText,
      actions: filterBarActions
    },
    subList: {
      title: t("subListTitle", { count: visibleFolders.length }),
      subtitle: targetRoot,
      emptyText: resolveErrorMessage(snapshot, t("subListEmptyText")),
      checkable: visibleFolders.length > 0,
      checked: allChecked ? true : someChecked ? "indeterminate" : false,
      onCheckChange: () => toggleAllVisible(),
      items: subListItems
    },
    children: [
      List.Section({
        title: t("leftSectionTitle"),
        children: leftNavNodes
      }),
      ...(migratedNodes.length > 0
        ? [
            List.Section({
              id: "section-mover-migrated",
              title: t("migratedSectionTitle"),
              children: migratedNodes
            })
          ]
        : [])
    ]
  });
}

export default MoverCommand;
