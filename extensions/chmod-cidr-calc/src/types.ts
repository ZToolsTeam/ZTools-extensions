export type CalcMode = 'cidr' | 'chmod'

export type SubnetSplitCount = 2 | 4 | 8

export interface CidrCalculationResult {
  input: string
  ipAddress: string
  prefixLength: number
  netmask: string
  wildcardMask: string
  networkAddress: string
  hasBroadcast: boolean
  broadcastAddress: string
  firstUsableIp: string
  lastUsableIp: string
  totalHosts: number
  usableHosts: number
  netmaskBinary: string
  addressScope: string
  usageHint: string
}

export interface CidrSubnetSplitItem {
  index: number
  cidr: string
  networkAddress: string
  prefixLength: number
  netmask: string
  broadcastAddress: string
  firstUsableIp: string
  lastUsableIp: string
  totalHosts: number
  usableHosts: number
}

export interface CidrSubnetSplitResult {
  parentCidr: string
  parts: SubnetSplitCount
  childPrefixLength: number
  usableHostsPerSubnet: number
  subnets: CidrSubnetSplitItem[]
}

export interface IpMembershipResult {
  ipAddress: string
  cidr: string
  networkAddress: string
  prefixLength: number
  netmask: string
  firstUsableIp: string
  lastUsableIp: string
  broadcastAddress: string
  hasBroadcast: boolean
  isMember: boolean
  isNetworkAddress: boolean
  isBroadcastAddress: boolean
  offsetInSubnet?: number
  totalHosts: number
  usableHosts: number
  addressScope: string
}

export interface ChmodRoleBreakdown {
  role: 'Owner (u)' | 'Group (g)' | 'Others (o)'
  digit: number
  symbolic: string
  read: boolean
  write: boolean
  execute: boolean
}

export interface ChmodCalculationResult {
  octal: string
  symbolic: string
  specialBits: string[]
  lsSymbolic: string
  chmodCommand: string
  chmodRecursiveCommand: string
  isWorldWritable: boolean
  securityWarning?: string
  impliedDirUmask: string
  impliedFileUmask?: string
  roles: ChmodRoleBreakdown[]
}

export interface UmaskCalculationResult {
  umask: string
  umaskCommand: string
  dirOctal: string
  dirSymbolic: string
  fileOctal: string
  fileSymbolic: string
  dirRoles: ChmodRoleBreakdown[]
  fileRoles: ChmodRoleBreakdown[]
}
