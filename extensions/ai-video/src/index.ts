import {
  List,
  ActionPanel,
  Action,
  Icon,
  Clipboard,
  useState,
  useEffect,
  useRef,
  showToast,
  Toast,
  confirmAlert,
  FilterBar
} from '@ztools/declarative-ui'
import type { ListItemAccessory } from '@ztools/declarative-ui'
import {
  FileImportResult,
  NormalizedFileInput,
  createImportInputProps,
  isVolumeRoot,
  mergeByPath,
  normalizeFileInput,
  summarizeImport
} from './file-import.js'
import { isDeclarativeFileInputSupported } from './host-compat.js'
import {
  AI_VIDEO_MODELS,
  AI_VIDEO_SUPPORTED_TEXT,
  AiVideoBatchResult,
  AiVideoFileItem,
  collectAiVideoFolderFiles,
  executeAiVideoBatch,
  expandAiVideoInputPaths,
  formatAiVideoError,
  formatBytes,
  importedFileToAiVideoItem,
  isAiVideoHostReady,
  openAiVideoLocation,
  pickAiVideoFolder,
  selectAiVideoFiles
} from './logic.js'

export * from './logic.js'

const RES_LABEL_MAP: Record<string, string> = {
  '4k_2160p': '4K UHD (3840×2160)',
  '2k_1440p': '2K QHD (2560×1440)',
  '1080p_fhd': '1080P FHD (1920×1080)'
}

const FPS_LABEL_MAP: Record<string, string> = {
  '60fps': '60 FPS 丝滑',
  '120fps': '120 FPS 电竞高刷',
  source: '保持原帧率'
}

interface LegacyEventBridge {
  ztools?: {
    events?: {
      on?: (eventName: string, handler: (raw: unknown) => void) => (() => void) | void
    }
  }
}

interface ImportProgressState {
  active: boolean
  visitedDirs: number
  matchedFiles: number
}

const IDLE_IMPORT_STATE: ImportProgressState = { active: false, visitedDirs: 0, matchedFiles: 0 }

function renderVideoSize(sizeBytes: number | null): string {
  return sizeBytes === null ? '大小未识别' : formatBytes(sizeBytes)
}

function summarizeSelectedVideoSize(selected: readonly AiVideoFileItem[]): string {
  if (selected.length === 0) return '0 B'
  let sum = 0
  let known = false
  for (const item of selected) {
    if (item.sizeBytes !== null) {
      sum += item.sizeBytes
      known = true
    }
  }
  return known ? formatBytes(sum) : '大小未识别'
}

export function AiVideoCommand() {
  const [searchText, setSearchText] = useState('')
  const [activeModelId, setActiveModelId] = useState<string>(AI_VIDEO_MODELS[0].id)
  const [targetFps, setTargetFps] = useState<'60fps' | '120fps' | 'source'>('60fps')
  const [targetResolution, setTargetResolution] = useState<'4k_2160p' | '2k_1440p' | '1080p_fhd'>('4k_2160p')
  const [videoEncoder, setVideoEncoder] = useState<'hevc_nvenc' | 'h264' | 'av1'>('hevc_nvenc')
  const [sceneChangeProtection, setSceneChangeProtection] = useState<boolean>(true)
  const [files, setFiles] = useState<AiVideoFileItem[]>([])
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [importState, setImportState] = useState<ImportProgressState>(IDLE_IMPORT_STATE)
  const [isProcessing, setIsProcessing] = useState(false)
  const [processingIds, setProcessingIds] = useState<string[]>([])

  const filesRef = useRef<AiVideoFileItem[]>([])
  const mountedRef = useRef(true)
  const processingRef = useRef(false)
  const processingSetRef = useRef<Set<string>>(new Set())
  const batchTokenRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const syncFiles = (compute: (current: AiVideoFileItem[]) => AiVideoFileItem[]) => {
    const updated = compute(filesRef.current)
    filesRef.current = updated
    setFiles(updated)
    return updated
  }

  const runImportPipeline = async (
    task: (ctx: { token: number; signal: AbortSignal; report: (p: { visitedDirs: number; matchedFiles: number }) => void }) => Promise<FileImportResult | null>,
    markBusyImmediately: boolean
  ) => {
    if (!isAiVideoHostReady()) {
      showToast({ style: Toast.Style.Failure, title: '导入失败', message: '需要在 ZTools 客户端中使用' })
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const token = ++batchTokenRef.current
    if (markBusyImmediately) {
      setImportState({ active: true, visitedDirs: 0, matchedFiles: 0 })
    }
    const report = (p: { visitedDirs: number; matchedFiles: number }) => {
      if (mountedRef.current && batchTokenRef.current === token) {
        setImportState({ active: true, visitedDirs: p.visitedDirs, matchedFiles: p.matchedFiles })
      }
    }
    try {
      const result = await task({ token, signal: controller.signal, report })
      if (!result || !mountedRef.current || batchTokenRef.current !== token) return
      if (result.canceled) return
      if (result.error) {
        const failed = summarizeImport(result, { added: 0 }, AI_VIDEO_SUPPORTED_TEXT)
        if (failed) showToast({ style: Toast.Style.Failure, title: failed.title, message: failed.message })
        return
      }
      const incoming = result.files.map(importedFileToAiVideoItem)
      const { merged, added, duplicates } = mergeByPath(filesRef.current, incoming, item => item.path)
      if (added.length > 0) {
        filesRef.current = merged
        setFiles(merged)
        setCheckedIds(prev => Array.from(new Set([...prev, ...added.map(item => item.id)])))
      }
      const summary = summarizeImport(result, { added: added.length, duplicates }, AI_VIDEO_SUPPORTED_TEXT)
      if (summary) {
        showToast({
          style: summary.ok ? Toast.Style.Success : Toast.Style.Failure,
          title: summary.title,
          message: summary.message
        })
      }
    } catch (err) {
      if (mountedRef.current && batchTokenRef.current === token) {
        showToast({ style: Toast.Style.Failure, title: '导入失败', message: formatAiVideoError(err) })
      }
    } finally {
      if (mountedRef.current && batchTokenRef.current === token) {
        setImportState(IDLE_IMPORT_STATE)
      }
    }
  }

  const onPickVideoFiles = () =>
    runImportPipeline(async () => selectAiVideoFiles(), false)

  const onPickVideoFolder = () =>
    runImportPipeline(async ({ token, signal, report }) => {
      const picked = await pickAiVideoFolder()
      if (!mountedRef.current || batchTokenRef.current !== token) return null
      if (picked.canceled) return null
      if (picked.error || !picked.folderPath) {
        return {
          files: [],
          ignored: 0,
          truncated: false,
          failedDirs: [],
          canceled: false,
          error: picked.error || '没有选择文件夹'
        }
      }
      if (isVolumeRoot(picked.folderPath)) {
        const ok = await confirmAlert({
          title: `确认导入整个磁盘「${picked.folderPath}」？`,
          message: '磁盘根目录文件数量较多，将递归最多 5 层导入前 500 个支持的视频与参考图。',
          primaryAction: { title: '继续导入', style: 'default' }
        })
        if (!ok || !mountedRef.current || batchTokenRef.current !== token) return null
      }
      setImportState({ active: true, visitedDirs: 0, matchedFiles: 0 })
      return collectAiVideoFolderFiles(picked.folderPath, { signal, onProgress: report })
    }, false)

  const onInputDropOrPaste = (input: NormalizedFileInput) =>
    runImportPipeline(
      async ({ signal, report }) =>
        expandAiVideoInputPaths(input.paths, { knownDirectories: input.directories, signal, onProgress: report }),
      true
    )

  useEffect(() => {
    mountedRef.current = true
    const win = typeof window !== 'undefined' ? (window as unknown as LegacyEventBridge) : undefined
    const unsubscribe = !isDeclarativeFileInputSupported()
      ? win?.ztools?.events?.on?.('plugin_files_dropped', raw => {
          const normalized = normalizeFileInput(raw)
          if (normalized.paths.length > 0) void onInputDropOrPaste(normalized)
        })
      : undefined
    return () => {
      mountedRef.current = false
      batchTokenRef.current += 1
      abortRef.current?.abort()
      abortRef.current = null
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, [])

  const fileInputProps = createImportInputProps(
    input => {
      void onInputDropOrPaste(input)
    },
    {
      allowClipboardImage: true,
      dropTitle: '拖入或粘贴视频 / 参考图 / 文件夹',
      dropSubtitle: '支持 MP4、MKV、MOV、AVI、WEBM 等视频与参考图，文件夹自动递归导入'
    }
  )

  const activeModel = AI_VIDEO_MODELS.find(m => m.id === activeModelId) || AI_VIDEO_MODELS[0]

  const removeSingleItem = (itemId: string) => {
    if (processingSetRef.current.has(itemId)) return
    syncFiles(prev => prev.filter(item => item.id !== itemId))
    setCheckedIds(prev => prev.filter(id => id !== itemId))
  }

  const clearVideoQueue = () => {
    if (processingRef.current) {
      showToast({ style: Toast.Style.Failure, title: '正在处理，完成后再清空' })
      return
    }
    batchTokenRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setImportState(IDLE_IMPORT_STATE)
    syncFiles(() => [])
    setCheckedIds([])
  }

  const applyBatchOutputs = (res: AiVideoBatchResult) => {
    if (!mountedRef.current || res.outputs.length === 0) return
    const byInputPath = new Map(res.outputs.map(o => [o.inputPath, o]))
    syncFiles(prev =>
      prev.map(item => {
        const hit = byInputPath.get(item.path)
        return hit ? { ...item, outputPath: hit.outputPath, outputSizeBytes: hit.sizeBytes } : item
      })
    )
  }

  const executeTargets = async (targets: AiVideoFileItem[], askConfirm: boolean) => {
    if (processingRef.current) {
      showToast({ style: Toast.Style.Failure, title: '正在处理，请等当前任务完成' })
      return
    }
    if (targets.length === 0) {
      showToast({ style: Toast.Style.Failure, title: '请先勾选待增强的视频文件' })
      return
    }
    if (askConfirm) {
      const ok = await confirmAlert({
        title: `确认对 ${targets.length} 个视频执行「${activeModel.title}」？`,
        message: `引擎: ${activeModel.modelEngine} · 帧率: ${FPS_LABEL_MAP[targetFps]} · 分辨率: ${RES_LABEL_MAP[targetResolution]}`,
        primaryAction: { title: '开始批量 AI 视频增强', style: 'default' }
      })
      if (!ok) return
    }

    const ids = targets.map(t => t.id)
    processingRef.current = true
    processingSetRef.current = new Set(ids)
    setIsProcessing(true)
    setProcessingIds(ids)

    let res: AiVideoBatchResult
    try {
      res = await executeAiVideoBatch(
        targets,
        {
          modelId: activeModel.id,
          targetFps,
          targetResolution,
          videoEncoder,
          sceneChangeProtection
        },
        undefined,
        {
          shouldProcess: item => mountedRef.current && filesRef.current.some(cur => cur.id === item.id)
        }
      )
    } catch (err) {
      if (mountedRef.current) {
        showToast({ style: Toast.Style.Failure, title: 'AI 视频增强失败', message: formatAiVideoError(err) })
      }
      return
    } finally {
      processingRef.current = false
      processingSetRef.current = new Set()
      if (mountedRef.current) {
        setIsProcessing(false)
        setProcessingIds([])
      }
    }

    if (!mountedRef.current) return
    applyBatchOutputs(res)

    if (!res.ok) {
      showToast({
        style: Toast.Style.Failure,
        title: targets.length === 1 ? `增强 ${targets[0].name} 失败` : 'AI 视频增强失败',
        message: res.error || '推理引擎返回错误'
      })
      return
    }

    if (targets.length === 1) {
      const outRes = targetResolution === '4k_2160p' ? '4K' : targetResolution === '2k_1440p' ? '2K' : '1080P'
      const outFps = targetFps === 'source' ? '原帧率' : targetFps.toUpperCase()
      showToast({
        style: Toast.Style.Success,
        title: `已启动 ${targets[0].name} AI 补帧与超分`,
        message: `${activeModel.tag} (${outRes} ${outFps})`
      })
    } else {
      showToast({
        style: Toast.Style.Success,
        title: `已提交 ${res.processedCount} 个 AI 视频增强任务`,
        message: `${activeModel.tag} · ${FPS_LABEL_MAP[targetFps]} · ${RES_LABEL_MAP[targetResolution]}`
      })
    }
  }

  const selectedFiles = files.filter(f => checkedIds.includes(f.id))
  const totalSizeText = summarizeSelectedVideoSize(selectedFiles)
  const q = searchText.trim().toLowerCase()
  const filteredFiles = files.filter(
    f => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
  )
  const allFilteredChecked = filteredFiles.length > 0 && filteredFiles.every(f => checkedIds.includes(f.id))
  const someFilteredChecked = filteredFiles.some(f => checkedIds.includes(f.id))

  const toggleSelectAll = () => {
    if (filteredFiles.length === 0) return
    const visibleIds = filteredFiles.map(f => f.id)
    if (allFilteredChecked) {
      const drop = new Set(visibleIds)
      setCheckedIds(prev => prev.filter(id => !drop.has(id)))
    } else {
      setCheckedIds(prev => Array.from(new Set([...prev, ...visibleIds])))
    }
  }

  let summaryText = `队列已选 ${selectedFiles.length}/${files.length} 个视频 (${totalSizeText}) · 模型: ${activeModel.tag} · 输出 ${RES_LABEL_MAP[targetResolution]} @ ${FPS_LABEL_MAP[targetFps]} · 清空列表 Ctrl+Shift+Backspace`
  if (importState.active) {
    summaryText = `正在导入：已读取 ${importState.visitedDirs} 个文件夹，找到 ${importState.matchedFiles} 个文件`
  } else if (isProcessing) {
    summaryText = '正在处理视频…'
  } else if (files.length === 0) {
    summaryText = '尚未添加文件 · 可选择文件、文件夹，或直接拖入'
  }

  const emptyText = !isAiVideoHostReady()
    ? '需要在 ZTools 客户端中使用'
    : importState.active
      ? '正在导入视频…'
      : q
        ? '当前队列暂无匹配视频'
        : '尚未添加文件 · 可选择文件、文件夹，或直接拖入 / 粘贴视频或参考图'

  const maxKnownBytes = filteredFiles.reduce((max, f) => Math.max(max, f.sizeBytes ?? 0), 0)
  const rightQueueItems = filteredFiles.map(f => {
    const isChecked = checkedIds.includes(f.id)
    const isItemRunning = processingIds.includes(f.id)
    const sourceFpsStr = f.sourceFps === null ? '帧率未读取' : `${f.sourceFps}fps`
    const outFpsStr = targetFps === 'source' ? '原帧率' : targetFps.toUpperCase()
    const outResShort = targetResolution === '4k_2160p' ? '4K' : targetResolution === '2k_1440p' ? '2K' : '1080P'

    const accessories: ListItemAccessory[] = []
    if (f.sizeBytes !== null && maxKnownBytes > 0) {
      const volRatio = Math.max(10, Math.min(100, Math.round((f.sizeBytes / maxKnownBytes) * 100)))
      accessories.push({ progress: { value: volRatio } })
    }
    accessories.push({
      tag: {
        value: f.outputPath ? `已输出 · ${outResShort}` : `→ ${outResShort} · ${outFpsStr}`
      }
    })
    accessories.push({ text: renderVideoSize(f.sizeBytes) })

    return List.Item({
      id: f.id,
      title: f.name,
      subtitle: `${f.parentDir} · ${f.sourceResolution} ${sourceFpsStr} → ${outResShort} ${outFpsStr}`,
      checkable: true,
      checked: isChecked,
      onCheckChange: c => {
        setCheckedIds(c ? Array.from(new Set([...checkedIds, f.id])) : checkedIds.filter(id => id !== f.id))
      },
      icon: {
        source: Icon.Video
      },
      accessories,
      actions: ActionPanel({
        title: f.name,
        children: [
          Action({
            title: `开始批量 AI 视频增强 (${selectedFiles.length}项)`,
            icon: Icon.Bolt,
            onAction: () => {
              void executeTargets(selectedFiles, true)
            }
          }),
          Action({
            title: '在资源管理器定位',
            icon: Icon.Folder,
            onAction: async () => {
              const target = f.outputPath || f.path
              const ok = await openAiVideoLocation(target)
              if (!ok) {
                showToast({ style: Toast.Style.Failure, title: '无法在资源管理器定位', message: target })
              }
            }
          }),
          Action({
            title: `仅对当前视频执行「${activeModel.tag}」`,
            icon: Icon.Play,
            onAction: () => {
              void executeTargets([f], false)
            }
          }),
          Action({
            title: '复制等效 RIFE / FFmpeg 管线命令',
            icon: Icon.Terminal,
            onAction: async () => {
              const cmd = `rife-ncnn-vulkan -i "${f.path}" -m ${activeModel.modelEngine} -c ${videoEncoder}`
              await Clipboard.copy(cmd)
              showToast({ style: Toast.Style.Success, title: '已复制 AI 视频推理命令' })
            }
          }),
          ActionPanel.Section({
            title: '列表',
            children: [
              ...(isItemRunning
                ? []
                : [
                    Action({
                      title: '从列表移除',
                      icon: Icon.Minus,
                      shortcut: { modifiers: ['ctrl'], key: 'backspace' },
                      onAction: () => removeSingleItem(f.id)
                    })
                  ]),
              Action({
                title: '选择文件…',
                icon: Icon.Document,
                shortcut: { modifiers: ['ctrl'], key: 'o' },
                onAction: () => {
                  void onPickVideoFiles()
                }
              }),
              Action({
                title: '选择文件夹…',
                icon: Icon.Folder,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' },
                onAction: () => {
                  void onPickVideoFolder()
                }
              }),
              Action({
                title: allFilteredChecked ? '取消全选' : '全选',
                icon: Icon.Checkmark,
                shortcut: { modifiers: ['ctrl'], key: 'a' },
                onAction: toggleSelectAll
              }),
              Action({
                title: '清空列表',
                icon: Icon.Trash,
                style: Action.Style.Destructive,
                shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                onAction: clearVideoQueue
              })
            ]
          })
        ]
      })
    })
  })

  return List({
    ...fileInputProps,
    searchBarPlaceholder: '搜索待增强视频、目录或 AI 视频模型 (RIFE 60fps / 120fps / Real-CUGAN 4K)...',
    onSearchTextChange: setSearchText,
    isShowingDetail: false,
    isLoading: importState.active || isProcessing,
    actions: ActionPanel({
      children: [
        Action({
          title: '选择文件…',
          icon: Icon.Document,
          shortcut: { modifiers: ['ctrl'], key: 'o' },
          onAction: () => {
            void onPickVideoFiles()
          }
        }),
        Action({
          title: '选择文件夹…',
          icon: Icon.Folder,
          shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' },
          onAction: () => {
            void onPickVideoFolder()
          }
        }),
        ...(files.length > 0
          ? [
              ActionPanel.Section({
                title: '列表',
                children: [
                  Action({
                    title: '清空列表',
                    icon: Icon.Trash,
                    style: Action.Style.Destructive,
                    shortcut: { modifiers: ['ctrl', 'shift'], key: 'backspace' },
                    onAction: clearVideoQueue
                  })
                ]
              })
            ]
          : [])
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: '选择 4 大 AI 视频模型',
      value: activeModelId,
      onChange: val => setActiveModelId(val),
      children: AI_VIDEO_MODELS.map(m =>
        List.Dropdown.Item({
          title: `模型: ${m.tag}`,
          value: m.id
        })
      )
    }),
    filterBar: FilterBar({
      summaryText,
      actions: [
        {
          id: 'pick-files',
          label: '选择文件',
          title: '选择文件',
          icon: Icon.Document,
          style: 'secondary',
          onAction: () => {
            void onPickVideoFiles()
          }
        },
        {
          id: 'pick-folder',
          label: '选择文件夹',
          title: '选择文件夹',
          icon: Icon.Folder,
          style: 'secondary',
          onAction: () => {
            void onPickVideoFolder()
          }
        }
      ]
    }),
    workbenchPanel: {
      title: 'AI 视频补帧与超分工作台',
      subtitle: `${activeModel.modelEngine} · ${videoEncoder.toUpperCase()}`,
      fields: [
        {
          id: 'wb-target-fps',
          label: '目标帧率',
          type: 'select',
          value: targetFps,
          onChange: val => setTargetFps(val as '60fps' | '120fps' | 'source'),
          options: [
            { label: '60 FPS 丝滑 (2x 光流补帧)', value: '60fps' },
            { label: '120 FPS 电竞高刷 (4x 补帧)', value: '120fps' },
            { label: '保持原帧率 (仅超分降噪)', value: 'source' }
          ]
        },
        {
          id: 'wb-target-res',
          label: '目标分辨率',
          type: 'select',
          value: targetResolution,
          onChange: val => setTargetResolution(val as '4k_2160p' | '2k_1440p' | '1080p_fhd'),
          options: [
            { label: '4K UHD 2160P (3840×2160)', value: '4k_2160p' },
            { label: '2K 1440P (2560×1440)', value: '2k_1440p' },
            { label: '1080P FHD (1920×1080)', value: '1080p_fhd' }
          ]
        },
        {
          id: 'wb-encoder',
          label: '视频编码器',
          type: 'select',
          value: videoEncoder,
          onChange: val => setVideoEncoder(val as 'hevc_nvenc' | 'h264' | 'av1'),
          options: [
            { label: 'HEVC NVENC (H.265 显卡硬编)', value: 'hevc_nvenc' },
            { label: 'H.264 全平台高兼容', value: 'h264' },
            { label: 'AV1 新一代超清编码', value: 'av1' }
          ]
        },
        {
          id: 'wb-scene-protect',
          label: '场景切换防伪影保护',
          type: 'toggle',
          value: sceneChangeProtection,
          onChange: val => setSceneChangeProtection(Boolean(val))
        },
        {
          id: 'wb-outdir',
          label: '输出位置',
          type: 'info',
          value: `源同级目录 (*_${targetFps}_${targetResolution}.mp4)`
        }
      ],
      previewCard: {
        title: '光流补帧与超分产出预估',
        badge: FPS_LABEL_MAP[targetFps] || '60 FPS',
        subtitle: `当前管线: ${activeModel.title}`,
        metrics: [
          { label: '目标帧率', value: FPS_LABEL_MAP[targetFps] || '60 FPS' },
          { label: '目标分辨率', value: RES_LABEL_MAP[targetResolution] || '4K UHD' },
          { label: '硬件编码器', value: videoEncoder.toUpperCase() },
          { label: '已选队列', value: `${selectedFiles.length} / ${files.length} 项` }
        ]
      }
    },
    subList: {
      title: '待增强视频文件队列 (勾选或按 ↵ 立即开始 AI 补帧与超分)',
      subtitle: `${filteredFiles.length} 项 · 原始 ${totalSizeText} · 目标 ${RES_LABEL_MAP[targetResolution]} @ ${FPS_LABEL_MAP[targetFps]}`,
      checkable: filteredFiles.length > 0,
      checked: allFilteredChecked ? true : someFilteredChecked ? 'indeterminate' : false,
      onCheckChange: checked => {
        const visibleIds = filteredFiles.map(f => f.id)
        if (checked) {
          setCheckedIds(prev => Array.from(new Set([...prev, ...visibleIds])))
        } else {
          const drop = new Set(visibleIds)
          setCheckedIds(prev => prev.filter(id => !drop.has(id)))
        }
      },
      emptyText,
      items: rightQueueItems
    },
    children: [
      List.Section({
        title: `待增强视频队列 (${filteredFiles.length})`,
        children: rightQueueItems
      })
    ]
  })
}

export default AiVideoCommand
