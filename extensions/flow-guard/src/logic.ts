type DynamicBridge = ReturnType<typeof JSON.parse>

/**
 * 网络连接查看：汇总本机各进程的 TCP / UDP 连接与监听端口，可结束正在联网的进程
 * 连接来自客户端的 process_list_ports，进程路径来自客户端的进程快照
 */

import { terminateProcess as hostTerminateProcess } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import {
  callHostTransport,
  isRealElectronHost,
  showRealItemInFolder
} from './native-ipc.js'
import { resolveErrorMessage } from './error-i18n.js'

export { formatBytes } from './native-ipc.js'

export function getNotInClientMessage(): string {
  return t('notInClientMessage')
}

export type RemoteIpScope = 'public' | 'lan' | 'loopback' | 'listening'

export interface PortEndpointItem {
  protocol: string
  localAddress: string
  localPort: number
  remoteAddress: string
  remotePort: number
  state: string
  pid: number
  processName: string
  remoteScope?: RemoteIpScope
}

export interface ProcessNetworkGroup {
  pid: number
  processName: string
  processPath: string
  tcpCount: number
  udpCount: number
  establishedCount: number
  listeningCount: number
  publicCount: number
  activePublicCount: number
  timeWaitCount: number
  lanCount: number
  loopbackCount: number
  endpoints: PortEndpointItem[]
  isProtected: boolean
}

export interface FlowGuardSnapshot {
  groups: ProcessNetworkGroup[]
  activeProcessCount: number
  totalEndpoints: number
  totalEstablished: number
  totalListening: number
  totalUdp: number
  totalPublic: number
  totalLan: number
  totalLoopback: number
  /** 读取连接失败或不在客户端里时的原因；有值时 groups 为空 */
  error?: string
}

const CLOSED_OR_WAIT_STATES = new Set(['TIME_WAIT', 'CLOSED', 'DELETE_TCB'])
const ACTIVE_CLOSING_STATES = new Set(['CLOSE_WAIT', 'FIN_WAIT_1', 'FIN_WAIT_2', 'CLOSING', 'LAST_ACK'])
const KERNEL_IDLE_RAW_NAMES = new Set(['[system process]', 'system idle process', 'idle'])

function isClosedOrWaitState(state: string): boolean {
  return CLOSED_OR_WAIT_STATES.has(state.toUpperCase())
}

function getEndpointStateRank(state: string): number {
  const st = state.toUpperCase()
  if (st === 'ESTABLISHED') return 0
  if (st === 'SYN_SENT' || st === 'SYN_RECV') return 1
  if (ACTIVE_CLOSING_STATES.has(st)) return 2
  if (st === 'LISTENING' || st === 'LISTEN') return 3
  if (st === 'BOUND') return 4
  if (CLOSED_OR_WAIT_STATES.has(st)) return 6
  return 5
}

function getScopeRank(scope?: RemoteIpScope): number {
  if (scope === 'public') return 0
  if (scope === 'lan') return 1
  if (scope === 'loopback') return 2
  return 3
}

function extractPathBasename(filePath: string): string {
  const trimmed = String(filePath || '').trim()
  if (!trimmed) return ''
  const parts = trimmed.split(/[\\/]/)
  return parts[parts.length - 1]?.trim() || ''
}

/**
 * 规范化进程显示名：
 * - PID 0（Windows 内核接管的 TIME_WAIT 待回收连接）统一显示为 System Idle Process
 * - PID 4 兜底显示为 System
 * - 真实进程名直接保留宿主/系统返回的准确名称，不再错误追加 .exe（避免污染 System/Registry 等内核进程名）
 */
export function resolveProcessName(
  pid: number,
  endpointName?: string,
  procInfo?: { name: string; path: string }
): string {
  const epName = String(endpointName || '').trim()
  const snapName = String(procInfo?.name || '').trim()
  const pathName = extractPathBasename(procInfo?.path || '')
  const candidate = epName || snapName || pathName

  if (pid === 0) {
    if (!candidate || KERNEL_IDLE_RAW_NAMES.has(candidate.toLowerCase())) {
      return 'System Idle Process'
    }
    return candidate
  }
  if (pid === 4) {
    return candidate || 'System'
  }
  if (candidate) {
    return candidate
  }
  return `PID-${pid}`
}

export const FORBIDDEN_TARGET_PATTERN = new RegExp('^(?:System|svchost\\.exe|lsass\\.exe|dns\\.exe|csrss\\.exe|services\\.exe)$', 'i')
export function getForbiddenReason(): string {
  return t('forbiddenReason')
}

/**
 * 识别远端地址所属网络域（公网外联 / 局域网 / 本机回环 / 监听）
 */
export function classifyRemoteIpScope(remoteAddress: string, state: string, protocol: string): RemoteIpScope {
  const addr = String(remoteAddress || '').trim().toLowerCase()
  const st = String(state || '').trim().toUpperCase()
  if (
    st === 'LISTENING' ||
    st === 'LISTEN' ||
    !addr ||
    addr === '*' ||
    addr === '0.0.0.0' ||
    addr === '::' ||
    addr === '[::]'
  ) {
    return 'listening'
  }
  if (
    addr === '127.0.0.1' ||
    addr.startsWith('127.') ||
    addr === '::1' ||
    addr === '[::1]' ||
    addr === 'localhost'
  ) {
    return 'loopback'
  }
  if (
    addr.startsWith('10.') ||
    addr.startsWith('192.168.') ||
    addr.startsWith('169.254.') ||
    addr.startsWith('fe80:') ||
    addr.startsWith('[fe80:') ||
    addr.startsWith('fc00:') ||
    addr.startsWith('fd00:') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr)
  ) {
    return 'lan'
  }
  if (protocol.toUpperCase() === 'UDP' && (addr === '*:*' || addr === '0.0.0.0')) {
    return 'listening'
  }
  return 'public'
}

function emptySnapshot(error: string): FlowGuardSnapshot {
  return {
    groups: [],
    activeProcessCount: 0,
    totalEndpoints: 0,
    totalEstablished: 0,
    totalListening: 0,
    totalUdp: 0,
    totalPublic: 0,
    totalLan: 0,
    totalLoopback: 0,
    error
  }
}

function extractRows(payload: unknown): DynamicBridge[] {
  const value = payload as DynamicBridge
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.processes)) return value.processes
  if (Array.isArray(value?.data)) return value.data
  return []
}

function mergeProcessRows(
  map: Map<number, { name: string; path: string }>,
  rows: DynamicBridge[]
): void {
  for (const p of rows) {
    const rawPid = p?.pid ?? p?.processId
    const pid = Number(rawPid)
    if (!Number.isInteger(pid) || pid < 0) continue
    const rawName = typeof p?.name === 'string'
      ? p.name.trim()
      : typeof p?.processName === 'string'
        ? p.processName.trim()
        : ''
    const rawPath = p?.fieldAvailability?.path === false
      ? ''
      : typeof p?.path === 'string'
        ? p.path.trim()
        : typeof p?.executablePath === 'string'
          ? p.executablePath.trim()
          : ''
    const existing = map.get(pid)
    if (!existing) {
      map.set(pid, { name: rawName, path: rawPath })
    } else {
      if (!existing.name && rawName) existing.name = rawName
      if (!existing.path && rawPath) existing.path = rawPath
    }
  }
}

/**
 * 读取进程名与程序路径：先读带路径的完整快照，读不到再用基础列表。
 * 进程信息只用于补充名称和路径，读取失败不影响连接列表。
 */
async function loadProcessInfo(
  hostOverride?: DynamicBridge
): Promise<{ map: Map<number, { name: string; path: string }>; usedBasicList: boolean }> {
  const map = new Map<number, { name: string; path: string }>()
  const snapshot = await callHostTransport<DynamicBridge>(
    'dllplugin_call',
    { plugin: 'ProcessMonitorPlugin', func: 'GetProcessList', params: {} },
    hostOverride
  )
  const snapshotRows = snapshot.ok && !snapshot.data?.error ? extractRows(snapshot.data) : []
  mergeProcessRows(map, snapshotRows)

  if (snapshotRows.length === 0) {
    const basic = await callHostTransport<DynamicBridge>('process_list', {}, hostOverride)
    const basicRows = basic.ok ? extractRows(basic.data) : []
    mergeProcessRows(map, basicRows)
    return { map, usedBasicList: true }
  }
  return { map, usedBasicList: false }
}

/**
 * 读取本机的连接与端口列表并按进程汇总；读取失败时如实返回错误
 */
export async function fetchFlowGuardSnapshot(hostOverride?: DynamicBridge): Promise<FlowGuardSnapshot> {
  if (!hostOverride && !isRealElectronHost()) {
    return emptySnapshot(getNotInClientMessage())
  }

  const [portsRes, procLoaded] = await Promise.all([
    callHostTransport<PortEndpointItem[]>('process_list_ports', {}, hostOverride),
    loadProcessInfo(hostOverride)
  ])

  if (!portsRes.ok || !Array.isArray(portsRes.data)) {
    return emptySnapshot(t('errLoadPortsFailed', { detail: portsRes.ok ? t('errInvalidHostData') : resolveErrorMessage(portsRes, t('errUnknown')) }))
  }

  const rawPorts = portsRes.data
  const procMap = procLoaded.map

  // 若完整快照漏掉了某些活跃 PID 的进程名，自动补充一次基础进程列表（tasklist / ps），确保尽量显示对应进程名
  if (!procLoaded.usedBasicList) {
    const hasUnresolvedActivePid = rawPorts.some((ep) => {
      const pid = Number(ep.pid ?? 0)
      if (!Number.isInteger(pid) || pid <= 0 || pid === 4) return false
      if (typeof ep.processName === 'string' && ep.processName.trim()) return false
      const info = procMap.get(pid)
      return !(info && (info.name || extractPathBasename(info.path)))
    })
    if (hasUnresolvedActivePid) {
      const basic = await callHostTransport<DynamicBridge>('process_list', {}, hostOverride)
      if (basic.ok) {
        mergeProcessRows(procMap, extractRows(basic.data))
      }
    }
  }

  const groupMap = new Map<number, ProcessNetworkGroup>()

  let totalEstablished = 0
  let totalListening = 0
  let totalUdp = 0
  let totalPublic = 0
  let totalLan = 0
  let totalLoopback = 0

  for (const ep of rawPorts) {
    const rawPid = Number(ep.pid ?? 0)
    const pid = Number.isInteger(rawPid) && rawPid >= 0 ? rawPid : 0
    const procInfo = procMap.get(pid)
    const processName = resolveProcessName(pid, ep.processName, procInfo)
    const proto = String(ep.protocol || 'TCP').toUpperCase()
    const state = String(ep.state || '').toUpperCase()
    const remoteAddress = String(ep.remoteAddress || '*')
    const remoteScope = classifyRemoteIpScope(remoteAddress, state, proto)
    const closedOrWait = isClosedOrWaitState(state)

    if (proto === 'UDP') totalUdp += 1
    if (state === 'ESTABLISHED') totalEstablished += 1
    if (state === 'LISTENING' || state === 'LISTEN') totalListening += 1
    if (remoteScope === 'public') totalPublic += 1
    else if (remoteScope === 'lan') totalLan += 1
    else if (remoteScope === 'loopback') totalLoopback += 1

    let group = groupMap.get(pid)
    if (!group) {
      group = {
        pid,
        processName,
        processPath: procInfo?.path || '',
        tcpCount: 0,
        udpCount: 0,
        establishedCount: 0,
        listeningCount: 0,
        publicCount: 0,
        activePublicCount: 0,
        timeWaitCount: 0,
        lanCount: 0,
        loopbackCount: 0,
        endpoints: [],
        isProtected: pid <= 4 || FORBIDDEN_TARGET_PATTERN.test(processName)
      }
      groupMap.set(pid, group)
    }

    if (proto === 'UDP') {
      group.udpCount += 1
    } else {
      group.tcpCount += 1
    }
    if (state === 'ESTABLISHED') group.establishedCount += 1
    if (state === 'LISTENING' || state === 'LISTEN') group.listeningCount += 1
    if (closedOrWait) group.timeWaitCount += 1
    if (remoteScope === 'public') {
      group.publicCount += 1
      if (!closedOrWait) group.activePublicCount += 1
    } else if (remoteScope === 'lan') {
      group.lanCount += 1
    } else if (remoteScope === 'loopback') {
      group.loopbackCount += 1
    }

    group.endpoints.push({
      protocol: proto,
      localAddress: String(ep.localAddress || '0.0.0.0'),
      localPort: Number(ep.localPort || 0),
      remoteAddress,
      remotePort: Number(ep.remotePort || 0),
      state: state || (proto === 'UDP' ? 'BOUND' : 'ACTIVE'),
      pid,
      processName,
      remoteScope
    })
  }

  for (const group of groupMap.values()) {
    group.endpoints.sort((a, b) => {
      const stateDiff = getEndpointStateRank(a.state) - getEndpointStateRank(b.state)
      if (stateDiff !== 0) return stateDiff
      const scopeDiff = getScopeRank(a.remoteScope) - getScopeRank(b.remoteScope)
      if (scopeDiff !== 0) return scopeDiff
      return a.localPort - b.localPort
    })
  }

  const groups = Array.from(groupMap.values()).sort((a, b) => {
    // PID 0（Windows 内核托管的 TIME_WAIT 待回收连接）始终沉底，避免挤占真实联网进程的首屏展示
    const aIsKernelZero = a.pid === 0 ? 1 : 0
    const bIsKernelZero = b.pid === 0 ? 1 : 0
    if (aIsKernelZero !== bIsKernelZero) return aIsKernelZero - bIsKernelZero
    if (b.activePublicCount !== a.activePublicCount) return b.activePublicCount - a.activePublicCount
    if (b.establishedCount !== a.establishedCount) return b.establishedCount - a.establishedCount
    if (b.publicCount !== a.publicCount) return b.publicCount - a.publicCount
    if (b.listeningCount !== a.listeningCount) return b.listeningCount - a.listeningCount
    if (b.endpoints.length !== a.endpoints.length) return b.endpoints.length - a.endpoints.length
    return a.pid - b.pid
  })

  const activeProcessCount = groups.filter((g) => g.pid > 0).length

  return {
    groups,
    activeProcessCount,
    totalEndpoints: rawPorts.length,
    totalEstablished,
    totalListening,
    totalUdp,
    totalPublic,
    totalLan,
    totalLoopback
  }
}

function describeTerminateFailure(code: string, rawMessage: string): string {
  switch (code) {
    case 'PROCESS_PROTECTED':
      return rawMessage || t('errProcessProtected')
    case 'PROCESS_ACCESS_DENIED':
      return t('errProcessAccessDenied')
    case 'PROCESS_IDENTITY_MISMATCH':
      return t('errProcessIdentityMismatch')
    case 'PROCESS_TERMINATE_TIMEOUT':
      return t('errProcessTerminateTimeout')
    case 'PLUGIN_PERMISSION_REQUIRED':
      return t('errPluginPermRequired')
    case 'PLUGIN_IDENTITY_REQUIRED':
      return t('errPluginIdentityRequired')
    default:
      return rawMessage || t('errTerminateFailed')
  }
}

/** 旧版客户端没有结束任意进程的接口时使用：只有客户端明确返回 terminated: true 才算成功 */
async function legacyTerminate(pid: number, hostOverride?: DynamicBridge): Promise<{ ok: boolean; error?: string }> {
  const res = await callHostTransport<DynamicBridge>(
    'dllplugin_call',
    { plugin: 'ProcessMonitorPlugin', func: 'TerminateProcessByPID', params: { pid, mode: 'force' } },
    hostOverride
  )
  if (!res.ok) {
    const notInClient = res.error === 'NO_WINDOW_ENV' || String(res.error || '').startsWith('METHOD_NOT_AVAILABLE')
    return { ok: false, error: notInClient ? getNotInClientMessage() : resolveErrorMessage(res, t('errCallClientFailed')) }
  }
  if (res.data?.error) return { ok: false, error: String(res.data.error) }
  if (res.data?.terminated === true) return { ok: true }
  return { ok: false, error: t('errTerminateUnconfirmed') }
}

/**
 * 强制结束整个联网进程（不是只断开某一条连接）。系统核心进程直接拒绝；
 * 经客户端结束并确认进程确实退出，失败时如实返回原因。
 */
export async function terminateNetworkProcess(
  pid: number,
  processName: string,
  hostOverride?: DynamicBridge
): Promise<{ ok: boolean; error?: string; alreadyExited?: boolean }> {
  const cleanName = String(processName || '').replace(/\.exe$/i, '')
  if (
    !Number.isInteger(pid) ||
    pid <= 4 ||
    FORBIDDEN_TARGET_PATTERN.test(processName) ||
    FORBIDDEN_TARGET_PATTERN.test(`${cleanName}.exe`)
  ) {
    return { ok: false, error: getForbiddenReason() }
  }

  if (typeof hostTerminateProcess === 'function') {
    // 列表里没拿到进程名时（显示为 PID-<pid>）不做名称校验，避免误拒
    const expectedName = processName && !processName.startsWith('PID-') ? processName : undefined
    try {
      await hostTerminateProcess(pid, { mode: 'force', ...(expectedName ? { expectedName } : {}) })
      return { ok: true }
    } catch (err) {
      const code = typeof (err as { code?: unknown } | null)?.code === 'string' ? String((err as { code: string }).code) : ''
      if (code === 'PROCESS_NOT_FOUND') return { ok: true, alreadyExited: true }
      if (code !== 'HOST_FEATURE_UNAVAILABLE') {
        return { ok: false, error: describeTerminateFailure(code, err instanceof Error ? err.message : String(err)) }
      }
    }
  }
  return legacyTerminate(pid, hostOverride)
}

export async function openNetworkProcessLocation(
  processPath: string,
  hostOverride?: DynamicBridge
): Promise<boolean> {
  if (!processPath) return false
  if (!hostOverride && !isRealElectronHost()) return false
  return showRealItemInFolder(processPath, hostOverride)
}
