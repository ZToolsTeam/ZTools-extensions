import {
  List,
  Detail,
  ActionPanel,
  Action,
  Icon,
  Color,
  Clipboard,
  useState,
  useEffect,
  useRef,
  useLocale,
  showToast,
  Toast,
  confirmAlert,
  useNavigation
} from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  getNotInClientMessage,
  type ProcessItem,
  type SystemInfoData,
  type ProcessDetailInfo,
  type ProcessServiceInfo,
  type ProcessSortKey,
  type ProcessTerminateMode,
  getForbiddenReason,
  getTerminationRisk,
  resolveCpuLoadPercent,
  describeProcessProfile,
  formatBytes,
  fetchProcesses,
  fetchSystemInfo,
  fetchProcessDetail,
  fetchServicesByPID,
  terminateProcess,
  openFileLocation,
  getResourceFocus,
  filterProcesses,
  fetchProcessPortSnapshot,
  filterProcessesByPort,
  matchPortRows,
  isPortQuery,
  getProcessListeningPorts,
  getLocalBrowsablePort,
  extractCommandSummary,
  buildProcessNetworkGroups,
  formatEndpointTuple,
  formatGroupAuditList,
  type ProcessPort,
  type PortEndpointItem,
  type ProcessNetworkGroup,
  type RemoteIpScope
} from './logic.js'

import { isRealElectronHost } from './native-ipc.js'
import { resolveErrorMessage } from './error-i18n.js'

export * from './logic.js'

type ProcessViewFilter = 'memory' | 'cpu' | 'name' | 'port' | 'network' | 'high-load' | 'user' | 'system' | 'pid'

/** 系统文件管理器名称：Windows 路径为资源管理器，其余（macOS）为访达 */
function fileManagerName(samplePath: string): string {
  return /^[a-zA-Z]:[\\/]|^\\\\/.test(samplePath) ? t('fileMgrExplorer') : t('fileMgrFinder')
}

/**
 * 复制文本：等宿主确认写入成功后才提示成功；写入失败（内容为空、超过上限、剪贴板被占用等）时提示失败原因，不能假装已复制
 */
async function copyWithToast(text: string, successTitle: string, successMessage?: string): Promise<void> {
  try {
    await Clipboard.copy(text)
  } catch (err) {
    await showToast({
      style: Toast.Style.Failure,
      title: t('copyFailedToast'),
      message: err instanceof Error ? err.message : String(err)
    })
    return
  }
  await showToast({ style: Toast.Style.Success, title: successTitle, message: successMessage })
}

/** 安全包裹 Markdown 代码块，避免路径或命令行中的反引号破坏渲染 */
function formatCodeBlock(text: string): string {
  const safe = text.replace(/```/g, '\\`\\`\\`')
  return `\`\`\`text\n${safe}\n\`\`\``
}

/** 构建右侧 Detail 面板（严格基于宿主实时数据，无真实数据时如实说明） */
function buildProcessDetail(
  proc: ProcessItem,
  detailInfo: ProcessDetailInfo | undefined,
  procServices: ProcessServiceInfo[],
  listeningPorts: ProcessPort[],
  parentName: string | undefined
) {
  const risk = getTerminationRisk(proc.pid, proc.name)
  const memVal = proc.workingSetBytes ?? proc.memoryBytes ?? 0
  const privateMem = detailInfo?.privateBytes ?? (proc.privateBytes > 0 ? proc.privateBytes : null)
  const execPath = detailInfo?.path || proc.path || ''
  const cmdLine = detailInfo?.commandLine || proc.commandLine || ''
  const threads = detailInfo?.threadCount ?? proc.threadCount
  const handles = detailInfo?.handleCount ?? (proc.handleCount && proc.handleCount > 0 ? proc.handleCount : null)
  const parentPid = detailInfo?.parentPid ?? (proc.parentPid > 0 ? proc.parentPid : null)
  const isHighLoad = proc.cpuPercent >= 25 || memVal >= 1024 * 1024 * 1024

  const sections: string[] = [`# ${proc.name}`]
  if (risk === 'forbidden') {
    sections.push(t('detailCriticalBanner'))
  } else if (risk === 'high-risk') {
    sections.push(t('detailHighRiskBanner'))
  }

  sections.push(
    `### ${t('detailSectionCmdLine')}\n${cmdLine ? formatCodeBlock(cmdLine) : `_${t('detailNoCmdLine')}_`}`
  )
  sections.push(
    `### ${t('detailSectionExecPath')}\n${execPath ? formatCodeBlock(execPath) : `_${t('detailNoPath')}_`}`
  )

  if (listeningPorts.length > 0) {
    const portLines = listeningPorts
      .slice(0, 12)
      .map((p) => {
        const proto = p.protocol ? p.protocol.toUpperCase() : 'TCP'
        const addr = p.localAddress || '127.0.0.1'
        const state = p.state ? ` (${p.state})` : ''
        return `- \`${proto}\` \`${addr}:${p.localPort}\`${state}`
      })
      .join('\n')
    sections.push(`### ${t('detailSectionPorts')}\n${portLines}`)
  }

  const profileFields = describeProcessProfile(proc, detailInfo, procServices)
  const portText = listeningPorts.length > 0
    ? [...new Set(listeningPorts.map((p) => `:${p.localPort}`))].join(', ')
    : ''

  const metaItems = [
    Detail.Metadata.Label({ title: t('detailMetaPid'), text: String(proc.pid) }),
    ...(parentPid !== null && parentPid > 0
      ? [
          Detail.Metadata.Label({
            title: t('detailMetaParentPid'),
            text: parentName ? `${parentName} (${parentPid})` : String(parentPid)
          })
        ]
      : []),
    Detail.Metadata.Label({ title: t('detailMetaCpu'), text: `${proc.cpuPercent.toFixed(1)}%` }),
    Detail.Metadata.Label({ title: t('detailMetaMemory'), text: formatBytes(memVal) }),
    ...(privateMem !== null && privateMem > 0 && privateMem !== memVal
      ? [Detail.Metadata.Label({ title: t('detailMetaPrivateMem'), text: formatBytes(privateMem) })]
      : []),
    ...(threads !== undefined && threads !== null && threads > 0
      ? [Detail.Metadata.Label({ title: t('detailMetaThreads'), text: String(threads) })]
      : []),
    ...(handles !== null && handles > 0
      ? [Detail.Metadata.Label({ title: t('detailMetaHandles'), text: String(handles) })]
      : []),
    ...(portText ? [Detail.Metadata.Label({ title: t('detailMetaPorts'), text: portText })] : []),
    Detail.Metadata.Separator(),
    Detail.Metadata.TagList(
      { title: t('detailMetaProtection') },
      Detail.Metadata.TagList.Item({
        text:
          risk === 'forbidden'
            ? t('detailMetaProtectedLocked')
            : risk === 'high-risk'
              ? t('detailMetaHighRisk')
              : t('detailMetaNormal'),
        color: risk === 'forbidden' || risk === 'high-risk' ? Color.Red : Color.SecondaryText
      }),
      ...(isHighLoad
        ? [Detail.Metadata.TagList.Item({ text: t('tagHighLoad'), color: Color.Red })]
        : [])
    ),
    ...(profileFields.length > 0
      ? [
          Detail.Metadata.Separator(),
          ...profileFields.map((f) => Detail.Metadata.Label({ title: f.title, text: f.text }))
        ]
      : [])
  ]

  return Detail({
    markdown: sections.join('\n\n'),
    metadata: Detail.Metadata({}, ...metaItems)
  })
}

function getNetScopeLabel(scope: RemoteIpScope): string {
  if (scope === 'public') return t('netScopePublic')
  if (scope === 'lan') return t('netScopeLan')
  if (scope === 'loopback') return t('netScopeLoopback')
  return t('netScopeListening')
}

/** 构建联网进程聚合项的右侧 Detail 面板 */
function buildNetworkGroupDetail(group: ProcessNetworkGroup) {
  const sections: string[] = [`# ${group.processName} (PID: ${group.pid})`]
  if (group.pid === 0) {
    sections.push(`> ${t('netKernelTimeWaitHint')}`)
  } else if (group.isProtected) {
    sections.push(t('detailCriticalBanner'))
  }
  if (group.processPath) {
    sections.push(`### ${t('detailSectionExecPath')}\n${formatCodeBlock(group.processPath)}`)
  }
  const lines = group.endpoints
    .slice(0, 24)
    .map((e) => `- \`${e.protocol}\` \`${e.localAddress}:${e.localPort}\` -> \`${e.remoteAddress}:${e.remotePort}\` (${e.state} · ${getNetScopeLabel(e.remoteScope)})`)
    .join('\n')
  if (lines) {
    sections.push(`### ${t('netDetailSectionConns')}\n${lines}`)
  }
  return Detail({
    markdown: sections.join('\n\n'),
    metadata: Detail.Metadata(
      {},
      Detail.Metadata.Label({ title: t('detailMetaPid'), text: String(group.pid) }),
      Detail.Metadata.Label({ title: t('netDetailMetaTotal'), text: String(group.endpoints.length) }),
      Detail.Metadata.Label({ title: t('netDetailMetaProtocol'), text: `TCP ${group.tcpCount} / UDP ${group.udpCount}` }),
      Detail.Metadata.Label({
        title: t('netDetailMetaScope'),
        text: `${t('netScopePublic')} ${group.publicCount} / ${t('netScopeLan')} ${group.lanCount} / ${t('netScopeLoopback')} ${group.loopbackCount} / ${t('netScopeListening')} ${group.listeningCount}`
      }),
      Detail.Metadata.Label({ title: t('netDetailMetaState'), text: `ESTABLISHED ${group.establishedCount} / LISTEN ${group.listeningCount}` })
    )
  })
}

/** 构建单条联网连接明细的右侧 Detail 面板 */
function buildEndpointDetail(ep: PortEndpointItem, group: ProcessNetworkGroup) {
  const scopeText = getNetScopeLabel(ep.remoteScope)
  const sections: string[] = [
    `# ${ep.processName} (PID: ${ep.pid})`,
    formatCodeBlock(formatEndpointTuple(ep))
  ]
  if (ep.pid === 0) {
    sections.push(`> ${t('netKernelTimeWaitHint')}`)
  } else if (group.isProtected) {
    sections.push(t('detailCriticalBanner'))
  }
  if (group.processPath) {
    sections.push(`### ${t('detailSectionExecPath')}\n${formatCodeBlock(group.processPath)}`)
  }
  return Detail({
    markdown: sections.join('\n\n'),
    metadata: Detail.Metadata(
      {},
      Detail.Metadata.Label({ title: t('detailMetaPid'), text: String(ep.pid) }),
      Detail.Metadata.Label({ title: t('netDetailMetaLocal'), text: `${ep.localAddress}:${ep.localPort}` }),
      Detail.Metadata.Label({ title: t('netDetailMetaRemote'), text: `${ep.remoteAddress}:${ep.remotePort}` }),
      Detail.Metadata.Label({ title: t('netDetailMetaState'), text: `${ep.protocol} · ${ep.state}` }),
      Detail.Metadata.Label({ title: t('netDetailMetaDomain'), text: scopeText })
    )
  })
}

export default function ProcessMonitorCommand({ initialView = 'memory' }: { initialView?: ProcessViewFilter } = {}) {
  useLocale()
  const { push } = useNavigation()
  const inRealHost = isRealElectronHost()
  const notInClientMsg = getNotInClientMessage()
  const [searchText, setSearchText] = useState('')
  const [viewFilter, setViewFilter] = useState<ProcessViewFilter>(initialView)
  const [focusPid, setFocusPid] = useState<number | null>(null)
  const [autoRefresh, setAutoRefresh] = useState<boolean>(true)
  // 不在客户端里运行时列表保持为空并提示，不显示任何示例进程
  const [processes, setProcesses] = useState<ProcessItem[]>([])
  const [systemInfo, setSystemInfo] = useState<SystemInfoData>({
    cpuUsagePercent: 0,
    cpuCoreCount: 0,
    totalMemoryBytes: 0,
    usedMemoryBytes: 0,
    availableMemoryBytes: 0,
    totalMemory: 0,
    availableMemory: 0,
    memoryUsagePercent: 0,
    processCount: 0,
    threadCount: 0
  })
  const [loadError, setLoadError] = useState(inRealHost ? '' : notInClientMsg)
  const [portsError, setPortsError] = useState('')
  const [ports, setPorts] = useState<ProcessPort[]>([])
  // macOS 宿主改用 lsof 兜底时只能看到当前用户进程的端口，系统服务占用的端口查不到，需要如实提示
  const [portsPartial, setPortsPartial] = useState(false)
  const [isLoading, setIsLoading] = useState(inRealHost)
  const [details, setDetails] = useState<Record<number, ProcessDetailInfo>>({})
  const [services, setServices] = useState<Record<number, ProcessServiceInfo[]>>({})
  const refreshingRef = useRef(false)
  const refreshSequenceRef = useRef(0)
  const refreshPortsRef = useRef<(() => Promise<void>) | null>(null)
  const portsQueryRef = useRef<string | null>(null)
  const terminatingRef = useRef(false)
  const detailLoadedRef = useRef<Record<number, boolean>>({})

  async function loadProcessExtra(proc: ProcessItem) {
    if (!proc || proc.pid <= 0) return
    try {
      const isSvchost = proc.name.toLowerCase() === 'svchost.exe'
      const [detailRes, svcRes] = await Promise.all([
        fetchProcessDetail(proc.pid),
        isSvchost || proc.isSystem ? fetchServicesByPID(proc.pid) : Promise.resolve([])
      ])
      if (detailRes) {
        setDetails((prev) => ({ ...prev, [proc.pid]: detailRes }))
      }
      if (Array.isArray(svcRes) && svcRes.length > 0) {
        setServices((prev) => ({ ...prev, [proc.pid]: svcRes }))
      }
      detailLoadedRef.current[proc.pid] = true
    } catch (err) {
      console.warn('[process-monitor] loadProcessExtra failed:', err)
    }
  }

  // ⌘I：读取真实的签名 / 发布者 / 版本 / 托管服务并在详情页展示；宿主一项都没给时明确提示，不弹假成功
  async function handleShowProfile(proc: ProcessItem) {
    if (!proc || proc.pid <= 0) return
    let detailRes: ProcessDetailInfo | null = null
    let svcRes: ProcessServiceInfo[] = []
    try {
      ;[detailRes, svcRes] = await Promise.all([fetchProcessDetail(proc.pid), fetchServicesByPID(proc.pid)])
    } catch (err) {
      showToast({
        style: Toast.Style.Failure,
        title: t('profileFetchFailed'),
        message: err instanceof Error ? err.message : String(err)
      })
      return
    }
    if (detailRes) setDetails((prev) => ({ ...prev, [proc.pid]: detailRes as ProcessDetailInfo }))
    if (svcRes.length > 0) setServices((prev) => ({ ...prev, [proc.pid]: svcRes }))

    const fields = describeProcessProfile(proc, detailRes, svcRes)
    if (fields.length === 0) {
      showToast({
        style: Toast.Style.Failure,
        title: t('profileEmptyTitle'),
        message: t('profileEmptyMsg', { name: proc.name, pid: proc.pid })
      })
      return
    }
    const execPath = detailRes?.path || proc.path
    push(() =>
      Detail({
        navigationTitle: `${proc.name} (PID: ${proc.pid})`,
        markdown: `# ${proc.name}\n\nPID ${proc.pid}${execPath ? `\n\n\`${execPath}\`` : ''}`,
        metadata: Detail.Metadata(
          {},
          ...fields.map((f) => Detail.Metadata.Label({ title: f.title, text: f.text }))
        )
      })
    )
  }

  async function refreshData(showIndicator = false) {
    if (refreshingRef.current) return
    refreshingRef.current = true
    const request = ++refreshSequenceRef.current
    if (showIndicator) setIsLoading(true)
    try {
      const [newProcs, newSys] = await Promise.all([fetchProcesses(), fetchSystemInfo()])
      if (request !== refreshSequenceRef.current) return
      setLoadError('')
      setProcesses(newProcs)
      if (newProcs.length > 0) {
        const focus = getResourceFocus(newProcs)
        const candidates: ProcessItem[] = []
        if (focus.topCpu) candidates.push(focus.topCpu)
        if (focus.topMemory && focus.topMemory.pid !== focus.topCpu?.pid) {
          candidates.push(focus.topMemory)
        }
        const svchostProc = newProcs.find((p) => p.name.toLowerCase() === 'svchost.exe')
        if (svchostProc && !candidates.some((c) => c.pid === svchostProc.pid)) {
          candidates.push(svchostProc)
        }
        for (const cand of candidates.slice(0, 3)) {
          if (!detailLoadedRef.current[cand.pid]) {
            detailLoadedRef.current[cand.pid] = true
            void loadProcessExtra(cand)
          }
        }
      }
      if (newSys) setSystemInfo(newSys)
    } catch (error) {
      if (request !== refreshSequenceRef.current) return
      const message = error instanceof Error ? error.message : String(error)
      setLoadError(message)
      if (showIndicator) await showToast({ style: Toast.Style.Failure, title: t('refreshFailedToast'), message })
    } finally {
      if (request === refreshSequenceRef.current) {
        refreshingRef.current = false
        setIsLoading(false)
      }
    }
  }

  async function handleRefresh() {
    await Promise.all([refreshData(true), refreshPortsRef.current?.()])
  }

  useEffect(() => {
    // 不在客户端里没有可读取的数据，不启动刷新
    if (!inRealHost) return
    if (autoRefresh) void refreshData(false)
    const timer = autoRefresh ? setInterval(() => { void refreshData(false) }, 2000) : undefined
    const backgroundTimer = timer as unknown as { unref?: () => void } | undefined
    backgroundTimer?.unref?.()
    return () => {
      clearInterval(timer)
      refreshSequenceRef.current++
      refreshingRef.current = false
    }
  }, [autoRefresh])

  useEffect(() => {
    if (!inRealHost) return
    const portMode = viewFilter === 'port' || viewFilter === 'network' || isPortQuery(searchText)
    const query = portMode ? JSON.stringify([viewFilter, searchText]) : 'background'
    const queryChanged = query !== portsQueryRef.current
    portsQueryRef.current = query
    let active = true
    let sequence = 0
    let inFlight = false
    const load = async (manual = false) => {
      if (inFlight && !manual) return
      const request = ++sequence
      inFlight = true
      try {
        const snapshot = await fetchProcessPortSnapshot()
        if (active && request === sequence) {
          setPorts(snapshot.rows)
          setPortsPartial(snapshot.partial)
          setPortsError('')
        }
      } catch (error) {
        if (active && request === sequence) {
          setPorts([])
          setPortsPartial(false)
          if (portMode) {
            setPortsError(error instanceof Error ? error.message : String(error))
          }
        }
      } finally {
        if (request === sequence) inFlight = false
      }
    }
    refreshPortsRef.current = () => load(true)
    // 暂停仅冻结定时更新；首次进入或查询变化仍读取一次。
    if (autoRefresh || queryChanged) void load()
    const intervalMs = portMode ? 2000 : 6000
    const timer = autoRefresh ? setInterval(() => { void load() }, intervalMs) : undefined
    const backgroundTimer = timer as unknown as { unref?: () => void } | undefined
    backgroundTimer?.unref?.()
    return () => {
      active = false
      refreshPortsRef.current = null
      clearInterval(timer)
    }
  }, [viewFilter, searchText, autoRefresh])

  function handleToggleAutoRefresh() {
    const next = !autoRefresh
    setAutoRefresh(next)
    if (!next) setIsLoading(false)
    showToast({
      style: Toast.Style.Success,
      title: next ? t('autoRefreshOnTitle') : t('autoRefreshOffTitle'),
      message: next ? t('autoRefreshOnMsg') : t('autoRefreshOffMsg')
    })
  }

  async function handleTerminate(proc: ProcessItem, mode: ProcessTerminateMode = 'force') {
    // 同一时间只允许一个结束流程，防止连按重复弹确认或重复结束
    if (terminatingRef.current) return
    terminatingRef.current = true
    try {
      await runTerminate(proc, mode)
    } finally {
      terminatingRef.current = false
    }
  }

  async function runTerminate(proc: ProcessItem, mode: ProcessTerminateMode) {
    const risk = getTerminationRisk(proc.pid, proc.name)
    if (risk === 'forbidden') {
      showToast({
        style: Toast.Style.Failure,
        title: t('blockedCriticalTitle', { name: proc.name }),
        message: getForbiddenReason()
      })
      return
    }
    const modeLabel = mode === 'tree' ? t('modeTree') : mode === 'graceful' ? t('modeGraceful') : t('modeForce')

    if (risk === 'high-risk') {
      const confirmed = await confirmAlert({
        title: t('highRiskTitle', { name: proc.name }),
        message: t('highRiskMsg', { pid: proc.pid, mode: modeLabel }),
        primaryAction: {
          title: t('stillEndBtn'),
          style: 'destructive'
        }
      })
      if (!confirmed) return
    } else {
      const confirmed = await confirmAlert({
        title: t('confirmEndTitle', { mode: modeLabel, name: proc.name }),
        message: t('confirmEndMsg', { pid: proc.pid }),
        primaryAction: {
          title: t('confirmEndBtn'),
          style: 'destructive'
        }
      })
      if (!confirmed) return
    }

    showToast({
      style: Toast.Style.Animated,
      title: t('executingModeToast', { mode: modeLabel }),
      message: `${proc.name} (PID: ${proc.pid})`
    })

    let res = await terminateProcess(proc.pid, proc.name, mode)
    if (!res.ok && res.canForce) {
      // 平缓关闭超时：宿主不自动升级，强制结束必须由用户再次确认
      const force = await confirmAlert({
        title: t('gracefulTimeoutTitle', { name: proc.name, pid: proc.pid }),
        message: t('gracefulTimeoutMsg', { error: res.error || '' }),
        primaryAction: {
          title: t('forceEndBtn'),
          style: 'destructive'
        }
      })
      if (!force) {
        showToast({
          style: Toast.Style.Failure,
          title: t('stillRunningTitle'),
          message: t('cancelledForceMsg', { name: proc.name, pid: proc.pid })
        })
        return
      }
      res = await terminateProcess(proc.pid, proc.name, 'force')
    }
    if (!res.ok) {
      showToast({
        style: Toast.Style.Failure,
        title: t('terminateFailedTitle'),
        message: resolveErrorMessage(res, t('terminateFailedFallback'))
      })
      return
    }

    showToast({
      style: Toast.Style.Success,
      title: res.alreadyExited ? t('processExitedTitle') : t('processTerminatedTitle'),
      message: `${proc.name} (PID: ${proc.pid})`
    })

    setProcesses((prev) => prev.filter((p) => p.pid !== proc.pid))
    void refreshData(false)
    void refreshPortsRef.current?.()
  }

  async function handleOpenLocation(proc: ProcessItem) {
    // 优先用进程列表里的原始路径：宿主只把 process_list / GetProcessList 返回的可执行文件路径授权给本窗口定位，
    // 详情接口（process_info 等）给的路径没有授权，只在列表没有路径时才用
    const targetPath = proc.path || details[proc.pid]?.path
    if (!targetPath) {
      showToast({
        style: Toast.Style.Failure,
        title: t('locateFailedTitle'),
        message: t('locateFailedNoPath')
      })
      return
    }
    const ok = await openFileLocation(targetPath)
    if (ok) {
      showToast({
        style: Toast.Style.Success,
        title: t('locatedInFileMgr', { mgr: fileManagerName(targetPath) }),
        message: targetPath
      })
    } else {
      showToast({
        style: Toast.Style.Failure,
        title: t('openPathFailedTitle'),
        // 宿主拒绝（列表刷新后授权过期、文件已不在）时说明怎么办，不只回显路径
        message: t('openPathFailedMsg', { path: targetPath })
      })
    }
  }

  const tab: 'all' | 'user' | 'system' =
    viewFilter === 'system' ? 'system' : viewFilter === 'user' ? 'user' : 'all'
  const sortBy: ProcessSortKey =
    viewFilter === 'cpu' || viewFilter === 'high-load'
      ? 'cpu'
      : viewFilter === 'name'
      ? 'name'
      : viewFilter === 'pid'
      ? 'pid'
      : 'memory'

  const networkMode = viewFilter === 'network'
  const portMode = !networkMode && (viewFilter === 'port' || isPortQuery(searchText))
  const portRows = portMode ? matchPortRows(ports, searchText) : []
  const baseFiltered = portMode
    ? filterProcessesByPort(processes, ports, searchText)
    : filterProcesses(processes, searchText, tab, sortBy)
  const filtered =
    viewFilter === 'high-load'
      ? baseFiltered.filter(
          (p) => p.cpuPercent >= 5 || (p.workingSetBytes ?? p.memoryBytes ?? 0) >= 250 * 1024 * 1024
        )
      : baseFiltered

  const procByPid = new Map<number, ProcessItem>()
  const procNameByPid = new Map<number, string>()
  for (const p of processes) {
    procByPid.set(p.pid, p)
    procNameByPid.set(p.pid, p.name)
  }

  const netSnapshot = networkMode ? buildProcessNetworkGroups(ports, processes, portsPartial) : null
  const netQuery = searchText.trim().toLowerCase()
  const filteredNetGroups = netSnapshot
    ? netSnapshot.groups.filter((g) => {
        if (focusPid !== null && g.pid !== focusPid) return false
        if (!netQuery) return true
        if (
          g.processName.toLowerCase().includes(netQuery) ||
          String(g.pid).includes(netQuery) ||
          g.processPath.toLowerCase().includes(netQuery)
        ) {
          return true
        }
        return g.endpoints.some(
          (ep) =>
            String(ep.localPort).includes(netQuery) ||
            String(ep.remotePort).includes(netQuery) ||
            ep.remoteAddress.toLowerCase().includes(netQuery) ||
            ep.localAddress.toLowerCase().includes(netQuery) ||
            ep.protocol.toLowerCase().includes(netQuery) ||
            ep.state.toLowerCase().includes(netQuery)
        )
      })
    : []
  const filteredNetEndpoints = filteredNetGroups.flatMap((g) =>
    g.endpoints
      .filter((ep) => {
        if (!netQuery) return true
        if (
          g.processName.toLowerCase().includes(netQuery) ||
          String(g.pid).includes(netQuery) ||
          g.processPath.toLowerCase().includes(netQuery)
        ) {
          return true
        }
        return (
          String(ep.localPort).includes(netQuery) ||
          String(ep.remotePort).includes(netQuery) ||
          ep.remoteAddress.toLowerCase().includes(netQuery) ||
          ep.localAddress.toLowerCase().includes(netQuery) ||
          ep.protocol.toLowerCase().includes(netQuery) ||
          ep.state.toLowerCase().includes(netQuery)
        )
      })
      .map((ep) => ({ ep, group: g }))
  )

  function buildSyntheticProcess(group: ProcessNetworkGroup): ProcessItem {
    const existing = procByPid.get(group.pid)
    if (existing) return existing
    return {
      pid: group.pid,
      name: group.processName,
      parentPid: 0,
      path: group.processPath,
      workingSetBytes: 0,
      memoryBytes: 0,
      privateBytes: 0,
      cpuPercent: 0,
      isSystem: group.isProtected
    }
  }

  function renderNetworkChildren() {
    if (portsError && ports.length === 0) {
      return [
        List.Item({
          id: 'net-load-error',
          title: t('summaryNetworkError', { error: portsError }),
          subtitle: t('emptyNetDesc'),
          icon: Icon.ExclamationMark,
          actions: ActionPanel({
            children: [
              Action({
                title: t('refreshListBtn'),
                icon: Icon.ArrowClockwise,
                shortcut: { modifiers: ['ctrl'], key: 'r' },
                onAction: handleRefresh
              })
            ]
          })
        })
      ]
    }
    if (filteredNetGroups.length === 0 && !isLoading) {
      return [
        List.EmptyView({
          title: t('emptyNetTitle'),
          description: t('emptyNetDesc'),
          icon: Icon.Globe
        })
      ]
    }

    const sections: ReturnType<typeof List.Section>[] = []

    if (focusPid === null) {
      sections.push(
        List.Section({
          title: t('sectionNetProcsTitle', { count: filteredNetGroups.length }),
          children: filteredNetGroups.map((g) => {
            const firstEp = g.endpoints[0]
            const epSummary = firstEp
              ? `${firstEp.protocol} ${firstEp.localAddress}:${firstEp.localPort} -> ${firstEp.remoteAddress}:${firstEp.remotePort}`
              : g.processPath || t('netLocalService')
            const scopeTag =
              g.publicCount > 0
                ? t('netScopePublic')
                : g.listeningCount > 0
                  ? t('netScopeListening')
                  : g.lanCount > 0
                    ? t('netScopeLan')
                    : t('netScopeLoopback')
            const subBase = t('netProcSubtitle', {
              summary: epSummary,
              pub: g.publicCount,
              lan: g.lanCount,
              listen: g.listeningCount
            })
            const procSub = g.pid === 0 ? `${t('netKernelTimeWaitHint')} · ${subBase}` : subBase
            const targetProc = buildSyntheticProcess(g)

            return List.Item({
              id: `net-proc-${g.pid}`,
              title: `${g.processName} (PID: ${g.pid})`,
              subtitle: procSub,
              icon: g.isProtected ? Icon.Shield : Icon.Globe,
              accessories: [
                {
                  tag: {
                    value: scopeTag,
                    ...(g.pid > 0 && g.activePublicCount > 25 ? { color: Color.Red } : {})
                  }
                },
                { text: `ESTABLISHED ${g.establishedCount} / LISTEN ${g.listeningCount}` }
              ],
              detail: buildNetworkGroupDetail(g),
              actions: ActionPanel({
                title: `${g.processName} (PID: ${g.pid})`,
                children: [
                  Action({
                    title: t('netActionViewProcConns', { count: g.endpoints.length }),
                    icon: Icon.MagnifyingGlass,
                    onAction: () => {
                      setFocusPid(g.pid)
                    }
                  }),
                  Action({
                    title: t('netActionCopyAudit'),
                    icon: Icon.Clipboard,
                    shortcut: { modifiers: ['ctrl'], key: 'c' },
                    onAction: () =>
                      copyWithToast(
                        formatGroupAuditList(g),
                        t('netToastCopiedAudit'),
                        t('netToastCopiedAuditMsg', { name: g.processName, count: g.endpoints.length })
                      )
                  }),
                  ...(g.pid > 0 && !g.isProtected
                    ? [
                        Action({
                          title: t('actionEndProcess'),
                          icon: Icon.XMarkCircle,
                          style: 'destructive',
                          shortcut: { modifiers: ['ctrl'], key: 'return' },
                          onAction: () => handleTerminate(targetProc, 'force')
                        })
                      ]
                    : []),
                  ...(g.processPath
                    ? [
                        Action({
                          title: t('actionLocateDir'),
                          icon: Icon.Folder,
                          shortcut: { modifiers: ['ctrl'], key: 'o' },
                          onAction: () => handleOpenLocation(targetProc)
                        })
                      ]
                    : []),
                  Action({
                    title: t('refreshListBtn'),
                    icon: Icon.ArrowClockwise,
                    shortcut: { modifiers: ['ctrl'], key: 'r' },
                    onAction: handleRefresh
                  })
                ]
              })
            })
          })
        })
      )
    }

    sections.push(
      List.Section({
        title: t('sectionNetEndpointsTitle', { count: filteredNetEndpoints.length }),
        children: filteredNetEndpoints.slice(0, 200).map(({ ep, group }, idx) => {
          const scopeLabel = getNetScopeLabel(ep.remoteScope)
          const epSubtitle =
            ep.pid === 0
              ? `${ep.protocol} ${ep.localAddress}:${ep.localPort} -> ${ep.remoteAddress}:${ep.remotePort} (${scopeLabel} · ${t('netKernelTimeWaitHint')})`
              : `${ep.protocol} ${ep.localAddress}:${ep.localPort} -> ${ep.remoteAddress}:${ep.remotePort} (${scopeLabel})`
          const targetProc = buildSyntheticProcess(group)

          return List.Item({
            id: `net-ep-${idx}-${ep.pid}-${ep.localPort}-${ep.remotePort}`,
            title: `${ep.processName} (PID: ${ep.pid})`,
            subtitle: epSubtitle,
            icon: group.isProtected ? Icon.Shield : Icon.Globe,
            accessories: [
              { tag: { value: scopeLabel } },
              { text: ep.state === 'LISTENING' ? 'LISTEN' : ep.state }
            ],
            detail: buildEndpointDetail(ep, group),
            actions: ActionPanel({
              title: `${ep.processName} (:${ep.localPort})`,
              children: [
                Action({
                  title: t('netActionCopyTuple'),
                  icon: Icon.Clipboard,
                  shortcut: { modifiers: ['ctrl'], key: 'c' },
                  onAction: () => copyWithToast(formatEndpointTuple(ep), t('netToastCopiedTuple'))
                }),
                Action({
                  title: t('netActionCopyAudit'),
                  icon: Icon.Document,
                  shortcut: { modifiers: ['ctrl', 'shift'], key: 'c' },
                  onAction: () =>
                    copyWithToast(
                      formatGroupAuditList(group),
                      t('netToastCopiedAudit'),
                      t('netToastCopiedAuditMsg', { name: group.processName, count: group.endpoints.length })
                    )
                }),
                ...(focusPid !== ep.pid
                  ? [
                      Action({
                        title: t('netActionFocusProc'),
                        icon: Icon.MagnifyingGlass,
                        onAction: () => {
                          setFocusPid(ep.pid)
                        }
                      })
                    ]
                  : [
                      Action({
                        title: t('netBtnExitFocusPid', { pid: ep.pid }),
                        icon: Icon.XMarkCircle,
                        onAction: () => {
                          setFocusPid(null)
                        }
                      })
                    ]),
                ...(ep.pid > 0 && !group.isProtected
                  ? [
                      Action({
                        title: t('actionEndProcess'),
                        icon: Icon.XMarkCircle,
                        style: 'destructive',
                        shortcut: { modifiers: ['ctrl'], key: 'return' },
                        onAction: () => handleTerminate(targetProc, 'force')
                      })
                    ]
                  : []),
                ...(group.processPath
                  ? [
                      Action({
                        title: t('actionLocateDir'),
                        icon: Icon.Folder,
                        shortcut: { modifiers: ['ctrl'], key: 'o' },
                        onAction: () => handleOpenLocation(targetProc)
                      })
                    ]
                  : []),
                Action({
                  title: t('refreshListBtn'),
                  icon: Icon.ArrowClockwise,
                  shortcut: { modifiers: ['ctrl'], key: 'r' },
                  onAction: handleRefresh
                }),
                ...(focusPid !== null
                  ? [
                      Action({
                        title: autoRefresh ? t('pauseAutoRefreshBtn') : t('resumeAutoRefreshBtn'),
                        icon: autoRefresh ? Icon.Pause : Icon.Play,
                        onAction: handleToggleAutoRefresh
                      })
                    ]
                  : [])
              ]
            })
          })
        })
      })
    )

    return sections
  }

  const totalMem = systemInfo.totalMemoryBytes || systemInfo.totalMemory || 0
  const availMem = systemInfo.availableMemoryBytes || systemInfo.availableMemory || 0
  const usedMem = systemInfo.usedMemoryBytes || Math.max(0, totalMem - availMem)
  const memPercent =
    systemInfo.memoryUsagePercent || (totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0)
  const totalCpuPercent = resolveCpuLoadPercent(systemInfo, processes)

  function handleSelectionChange(id: string | null) {
    if (!id) return
    const pid = Number(id)
    if (!Number.isInteger(pid) || pid <= 0 || detailLoadedRef.current[pid]) return
    const target = processes.find((p) => p.pid === pid)
    if (target) {
      detailLoadedRef.current[pid] = true
      void loadProcessExtra(target)
    }
  }

  const showDetail = networkMode
    ? inRealHost && !portsError && filteredNetGroups.length > 0
    : inRealHost && !loadError && filtered.length > 0

  return List({
    navigationTitle: t('navTitle'),
    searchBarPlaceholder: networkMode
      ? t('searchNetworkPlaceholder')
      : portMode
        ? t('searchPortPlaceholder')
        : t('searchDefaultPlaceholder'),
    onSearchTextChange: setSearchText,
    onSelectionChange: handleSelectionChange,
    isShowingDetail: showDetail,
    isLoading,
    actions: ActionPanel({
      children: [
        ...(networkMode && focusPid !== null
          ? [
              Action({
                title: t('netBtnExitFocusPid', { pid: focusPid }),
                icon: Icon.XMarkCircle,
                onAction: () => {
                  setFocusPid(null)
                }
              })
            ]
          : []),
        ...(!networkMode && (searchText.trim().length > 0 || viewFilter !== 'memory') && filtered.length === 0 && !isLoading && !loadError
          ? [
              Action({
                title: t('actionResetFilter'),
                icon: Icon.RotateClockwise,
                onAction: () => {
                  setSearchText('')
                  setViewFilter('memory')
                }
              })
            ]
          : []),
        ...(networkMode && (searchText.trim().length > 0 || focusPid !== null) && filteredNetGroups.length === 0 && !isLoading && !portsError
          ? [
              Action({
                title: t('actionResetFilter'),
                icon: Icon.RotateClockwise,
                onAction: () => {
                  setSearchText('')
                  setFocusPid(null)
                }
              })
            ]
          : []),
        Action({
          title: t('refreshListBtn'),
          icon: Icon.ArrowClockwise,
          shortcut: { modifiers: ['ctrl'], key: 'r' },
          onAction: handleRefresh
        }),
        Action({
          title: autoRefresh ? t('pauseAutoRefreshBtn') : t('resumeAutoRefreshBtn'),
          icon: autoRefresh ? Icon.Pause : Icon.Play,
          onAction: handleToggleAutoRefresh
        })
      ]
    }),
    searchBarAccessory: List.Dropdown({
      tooltip: t('viewDropdownTooltip'),
      value: viewFilter,
      onChange: (val: string) => {
        const next = val as ProcessViewFilter
        setViewFilter(next)
        if (next !== 'network') setFocusPid(null)
      },
      children: [
        List.Dropdown.Item({ title: t('viewMemory'), value: 'memory' }),
        List.Dropdown.Item({ title: t('viewCpu'), value: 'cpu' }),
        List.Dropdown.Item({ title: t('viewName'), value: 'name' }),
        List.Dropdown.Item({ title: t('viewPort'), value: 'port' }),
        List.Dropdown.Item({ title: t('viewNetwork'), value: 'network' }),
        List.Dropdown.Item({ title: t('viewHighLoad'), value: 'high-load' }),
        List.Dropdown.Item({ title: t('viewUser'), value: 'user' }),
        List.Dropdown.Item({ title: t('viewSystem'), value: 'system' }),
        List.Dropdown.Item({ title: t('viewPid'), value: 'pid' })
      ]
    }),
    filterBar: {
      summaryText: !inRealHost
        ? notInClientMsg
        : networkMode
          ? portsError
            ? t('summaryNetworkError', { error: portsError })
            : t('summaryNetwork', {
                total: netSnapshot?.totalEndpoints ?? 0,
                tcp: (netSnapshot?.totalEndpoints ?? 0) - (netSnapshot?.totalUdp ?? 0),
                udp: netSnapshot?.totalUdp ?? 0,
                publicCount: netSnapshot?.totalPublic ?? 0,
                established: netSnapshot?.totalEstablished ?? 0,
                listening: netSnapshot?.totalListening ?? 0,
                lan: netSnapshot?.totalLan ?? 0,
                loopback: netSnapshot?.totalLoopback ?? 0,
                procs: netSnapshot?.activeProcessCount ?? 0,
                partial: portsPartial ? t('portsPartialNote') : ''
              })
          : loadError
            ? t('summaryError', { error: loadError })
            : portMode
              ? portsError
                ? t('summaryPortsError', { error: portsError })
                : t('summaryPorts', { count: filtered.length, partial: portsPartial ? t('portsPartialNote') : '' })
              : t('summaryStats', {
                  cpu: totalCpuPercent,
                  used: formatBytes(usedMem),
                  total: formatBytes(totalMem),
                  pct: memPercent,
                  count: filtered.length
                }),
      actions: [
        ...(networkMode && focusPid !== null
          ? [
              {
                id: 'clear-focus-pid',
                label: t('netBtnExitFocusPid', { pid: focusPid }),
                title: t('netBtnExitFocusPid', { pid: focusPid }),
                style: 'secondary' as const,
                onAction: () => {
                  setFocusPid(null)
                }
              }
            ]
          : [
              {
                id: 'toggle-auto-refresh',
                label: autoRefresh ? t('pauseAutoRefreshBtn') : t('resumeAutoRefreshBtn'),
                title: autoRefresh ? t('pauseAutoRefreshBtn') : t('resumeAutoRefreshBtn'),
                style: 'secondary' as const,
                onAction: () => {
                  handleToggleAutoRefresh()
                }
              }
            ]),
        {
          id: 'refresh-list',
          label: t('refreshListBtn'),
          title: t('refreshListBtn'),
          style: 'secondary',
          onAction: () => {
            void handleRefresh()
          }
        }
      ]
    },
    children: [
      ...(loadError && processes.length === 0 && !networkMode
        ? [
            List.Item({
              id: 'load-error',
              title: !inRealHost ? notInClientMsg : t('cannotReadProcessList'),
              subtitle: !inRealHost ? t('openInClientHint') : loadError,
              icon: Icon.ExclamationMark,
              actions: ActionPanel({
                children: [
                  Action({
                    title: t('refreshListBtn'),
                    icon: Icon.ArrowClockwise,
                    shortcut: { modifiers: ['ctrl'], key: 'r' },
                    onAction: handleRefresh
                  })
                ]
              })
            })
          ]
        : networkMode
          ? !inRealHost
            ? [
                List.Item({
                  id: 'load-error',
                  title: notInClientMsg,
                  subtitle: t('openInClientHint'),
                  icon: Icon.ExclamationMark,
                  actions: ActionPanel({
                    children: [
                      Action({
                        title: t('refreshListBtn'),
                        icon: Icon.ArrowClockwise,
                        shortcut: { modifiers: ['ctrl'], key: 'r' },
                        onAction: handleRefresh
                      })
                    ]
                  })
                })
              ]
            : renderNetworkChildren()
          : filtered.length === 0 && !isLoading
          ? [
              List.EmptyView({
                title: portMode ? t('emptyPortTitle') : t('emptyTitle'),
                description: t('emptyDesc'),
                icon: Icon.MagnifyingGlass
              })
            ]
          : [
              List.Section({
                title: portMode
                  ? t('sectionPortsTitle', { count: filtered.length })
                  : t('sectionProcsTitle', { count: filtered.length }),
                children: filtered.map((proc) => {
                  const risk = getTerminationRisk(proc.pid, proc.name)
                  const isCrit = risk === 'forbidden'
                  const isHighRisk = risk === 'high-risk'
                  const memVal = proc.workingSetBytes ?? proc.memoryBytes ?? 0
                  const isHighLoad = proc.cpuPercent >= 25 || memVal >= 1024 * 1024 * 1024
                  const detailInfo = details[proc.pid]
                  const procServices = services[proc.pid] || []
                  const listeningPorts = getProcessListeningPorts(portMode ? portRows : ports, proc.pid)
                  const browsablePort = getLocalBrowsablePort(portMode ? portRows : ports, proc.pid)
                  const portBadge = listeningPorts.length > 0
                    ? [...new Set(listeningPorts.map((p) => `:${p.localPort}`))].slice(0, 2).join(' ')
                    : ''
                  const cmdSummary = extractCommandSummary(detailInfo?.commandLine || proc.commandLine || '', proc.name)
                  const parentPid = detailInfo?.parentPid ?? (proc.parentPid > 0 ? proc.parentPid : null)
                  const parentName = parentPid ? procNameByPid.get(parentPid) : undefined

                  const openPortAction = browsablePort !== null
                    ? [
                        Action.OpenInBrowser({
                          title: t('actionOpenLocalPort', { port: browsablePort }),
                          url: `http://localhost:${browsablePort}`,
                          icon: Icon.Globe,
                          shortcut: { modifiers: ['ctrl', 'shift'], key: 'o' }
                        })
                      ]
                    : []
                  const viewProfileAction = Action({
                    title: t('actionViewProfile'),
                    icon: Icon.MagnifyingGlass,
                    shortcut: { modifiers: ['ctrl'], key: 'i' },
                    onAction: () => handleShowProfile(proc)
                  })
                  const locateDirAction = Action({
                    title: t('actionLocateDir'),
                    icon: Icon.Folder,
                    shortcut: { modifiers: ['ctrl'], key: 'o' },
                    onAction: () => handleOpenLocation(proc)
                  })
                  const copyActions = [
                    Action({
                      title: t('actionCopyPid'),
                      icon: Icon.Key,
                      shortcut: { modifiers: ['ctrl'], key: 'c' },
                      onAction: () => copyWithToast(String(proc.pid), t('copiedPidTitle'), String(proc.pid))
                    }),
                    Action({
                      title: t('actionCopyExecPath'),
                      icon: Icon.Document,
                      shortcut: { modifiers: ['ctrl', 'shift'], key: 'c' },
                      onAction: () => {
                        const targetPath = details[proc.pid]?.path || proc.path
                        if (targetPath) {
                          return copyWithToast(targetPath, t('copiedExecPathTitle'), targetPath)
                        }
                        showToast({
                          style: Toast.Style.Failure,
                          title: t('pathUnavailableTitle'),
                          message: t('pathUnavailableMsg')
                        })
                      }
                    }),
                    Action({
                      title: t('actionCopyCmdLine'),
                      icon: Icon.Terminal,
                      onAction: () => {
                        // 只复制系统真实给出的命令行；没有时如实提示，不拿路径或进程名冒充
                        const cmdLine = details[proc.pid]?.commandLine || proc.commandLine
                        if (cmdLine) return copyWithToast(cmdLine, t('copiedCmdLineTitle'), cmdLine)
                        showToast({
                          style: Toast.Style.Failure,
                          title: t('noCmdLineTitle'),
                          message: t('noCmdLineMsg', { name: proc.name, pid: proc.pid })
                        })
                      }
                    }),
                    Action({
                      title: t('refreshListBtn'),
                      icon: Icon.ArrowClockwise,
                      shortcut: { modifiers: ['ctrl'], key: 'r' },
                      onAction: handleRefresh
                    })
                  ]

                  return List.Item({
                    id: String(proc.pid),
                    title: proc.name,
                    subtitle: [
                      ...(portBadge ? [portBadge] : []),
                      `PID ${proc.pid}`,
                      ...(cmdSummary ? [cmdSummary] : [])
                    ].join(' · '),
                    icon: isCrit ? Icon.Shield : isHighLoad ? Icon.ExclamationMark : Icon.Terminal,
                    accessories: [
                      ...(isCrit
                        ? [{ tag: { value: t('tagCritical'), color: Color.Red } }]
                        : isHighRisk
                          ? [{ tag: { value: t('tagHighRisk'), color: Color.Red } }]
                          : isHighLoad
                            ? [{ tag: { value: t('tagHighLoad'), color: Color.Red } }]
                            : []),
                      { text: `${proc.cpuPercent.toFixed(1)}%` },
                      { text: formatBytes(memVal) }
                    ],
                    detail: buildProcessDetail(proc, detailInfo, procServices, listeningPorts, parentName),
                    actions: ActionPanel({
                      title: `${proc.name} (PID: ${proc.pid})`,
                      children: isCrit
                        ? [...openPortAction, locateDirAction, viewProfileAction, ...copyActions]
                        : [
                            Action({
                              title: t('actionGracefulClose'),
                              icon: Icon.Stop,
                              onAction: () => handleTerminate(proc, 'graceful')
                            }),
                            Action({
                              title: t('actionEndProcess'),
                              icon: Icon.XMarkCircle,
                              style: 'destructive',
                              onAction: () => handleTerminate(proc, 'force')
                            }),
                            Action({
                              title: t('actionForceEndTree'),
                              icon: Icon.Trash,
                              style: 'destructive',
                              shortcut: { modifiers: ['ctrl'], key: 'return' },
                              onAction: () => handleTerminate(proc, 'tree')
                            }),
                            ...openPortAction,
                            locateDirAction,
                            viewProfileAction,
                            ...copyActions
                          ]
                    })
                  })
                })
              })
            ])
    ]
  })
}

/** 插件清单 port-lookup 子命令由宿主按导出名选择。 */
export function portLookup() { return ProcessMonitorCommand({ initialView: 'port' }) }

/** 插件清单 network-connections 子命令由宿主按导出名选择。 */
export function networkConnections() { return ProcessMonitorCommand({ initialView: 'network' }) }
