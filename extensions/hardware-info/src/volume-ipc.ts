import { getLocale } from '@ztools/declarative-ui'
import { callHostTransport } from './native-ipc.js'
import { hostUpgradeError, isHostMethodMissing } from './host-compat.js'

const VOLUME_IPC_MESSAGES: Record<string, {
  listVolumesFeature: string
  unableToReadVolumes: string
  incompleteVolumeList: (detail: string) => string
  errorSep: string
  capacityReadFailed: string
  invalidVolumeData: string
  unknownFs: string
  noMountedVolumes: string
}> = {
  'zh-CN': {
    listVolumesFeature: '读取磁盘卷列表',
    unableToReadVolumes: '无法读取挂载卷列表',
    incompleteVolumeList: (detail) => `挂载卷列表不完整：${detail}`,
    errorSep: '；',
    capacityReadFailed: '卷容量读取失败',
    invalidVolumeData: '挂载卷数据无效',
    unknownFs: '未知',
    noMountedVolumes: '没有读取到已挂载卷'
  },
  'en-US': {
    listVolumesFeature: 'Listing disk volumes',
    unableToReadVolumes: 'Unable to read mounted volumes',
    incompleteVolumeList: (detail) => `Incomplete volume list: ${detail}`,
    errorSep: '; ',
    capacityReadFailed: 'Failed to read volume capacity',
    invalidVolumeData: 'Invalid volume data',
    unknownFs: 'Unknown',
    noMountedVolumes: 'No mounted volumes found'
  }
}

function volumeIpcStrings() {
  const locale = getLocale()
  return VOLUME_IPC_MESSAGES[locale] ?? VOLUME_IPC_MESSAGES['en-US']
}

export interface RealDiskDriveInfo {
  label?: string
  fileSystem?: string
  capacityGroup?: string
  drive: string
  totalBytes: number
  usedBytes: number
  availableBytes: number
  usagePercent: number
}

export interface RealDiskDrivesProbeResult {
  drives: RealDiskDriveInfo[]
  partial: boolean
  warnings: string[]
}

/**
 * 读取宿主枚举的已挂载卷，并返回部分失败状态与告警；
 * 当 partial 为 true 且存在有效卷时保留有效卷并透传 warnings，仅在无任何有效卷时抛错。
 */
export async function probeRealDiskDrivesWithStatus(
  _letters: string[] = [],
  hostOverride?: unknown
): Promise<RealDiskDrivesProbeResult> {
  const s = volumeIpcStrings()
  const res = await callHostTransport<Record<string, unknown>>('system_list_volumes', {}, hostOverride)
  if (!res.ok && isHostMethodMissing(res.error)) throw hostUpgradeError(s.listVolumesFeature)
  if (!res.ok || !Array.isArray(res.data?.volumes)) throw new Error(res.error || s.unableToReadVolumes)

  const hostPartial = res.data.partial === true
  const warnings: string[] = Array.isArray(res.data.errors)
    ? res.data.errors.map(err => String(err ?? '').trim()).filter(Boolean)
    : []
  if (hostPartial && warnings.length === 0) {
    warnings.push(s.capacityReadFailed)
  }

  const drives: RealDiskDriveInfo[] = []
  let invalidCount = 0
  for (const value of res.data.volumes as unknown[]) {
    if (!value || typeof value !== 'object') {
      invalidCount += 1
      warnings.push(s.invalidVolumeData)
      continue
    }
    const v = value as Record<string, unknown>
    const total = Number(v.totalBytes)
    const used = Number(v.usedBytes)
    const available = Number(v.availableBytes)
    const valid =
      typeof v.path === 'string' &&
      v.path.length > 0 &&
      typeof v.totalBytes === 'number' &&
      typeof v.usedBytes === 'number' &&
      typeof v.availableBytes === 'number' &&
      Number.isFinite(total) &&
      total > 0 &&
      Number.isFinite(used) &&
      used >= 0 &&
      Number.isFinite(available) &&
      available >= 0
    if (!valid) {
      invalidCount += 1
      warnings.push(typeof v.path === 'string' && v.path ? `${v.path}: ${s.invalidVolumeData}` : s.invalidVolumeData)
      continue
    }
    const volumePath = v.path as string
    drives.push({
      drive: volumePath.replace(/^([A-Za-z]:)[\\/]$/, '$1'),
      label: String(v.label || volumePath),
      fileSystem: String(v.fileSystem || s.unknownFs),
      capacityGroup: String(v.capacityGroup || volumePath),
      totalBytes: total,
      usedBytes: used,
      availableBytes: available,
      usagePercent: Math.round((used / total) * 100)
    })
  }

  const partial = hostPartial || invalidCount > 0
  if (!drives.length) {
    if (hostPartial) {
      throw Object.assign(new Error(s.incompleteVolumeList(warnings.join(s.errorSep))), {
        code: 'VOLUME_PARTIAL_EMPTY',
        warnings
      })
    }
    if (invalidCount > 0) {
      throw new Error(s.invalidVolumeData)
    }
    throw new Error(s.noMountedVolumes)
  }

  return { drives, partial, warnings }
}

/**
 * 读取宿主枚举的已挂载卷，不猜测盘符或挂载点（仅在无有效卷时抛错）。
 */
export async function probeRealDiskDrives(_letters: string[] = [], hostOverride?: unknown): Promise<RealDiskDriveInfo[]> {
  const { drives } = await probeRealDiskDrivesWithStatus(_letters, hostOverride)
  return drives
}

/** APFS 同容器容量不叠加；每个容器取同批快照的保守值。 */
export function uniqueCapacityDrives(drives: RealDiskDriveInfo[]): RealDiskDriveInfo[] {
  const groups = new Map<string, RealDiskDriveInfo>()
  for (const drive of drives) {
    const key = drive.capacityGroup || drive.drive, previous = groups.get(key)
    groups.set(key, previous ? { ...previous, totalBytes: Math.max(previous.totalBytes, drive.totalBytes), usedBytes: Math.max(previous.usedBytes, drive.usedBytes), availableBytes: Math.min(previous.availableBytes, drive.availableBytes) } : drive)
  }
  return [...groups.values()]
}
