import { LocalStorage } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import { MAC_RESPONSE_LOCAL, type MacResponseLocal } from './mac-protocol.zh-data.js'
export { lookupOuiVendor, formatPortLabel } from './oui-vendor.js'
export interface MacInterface { id: string; name: string; ip: string; netmask: string; subnet: string; broadcast: string | null; prefix: number }
export interface MacDevice { ip: string; mac: string | null; hostname?: string | null; openPorts: number[]; response: 'ICMP' | 'TCP' | MacResponseLocal; latencyMs: number | null }
export interface MacScan { devices: MacDevice[]; warnings: string[]; range: string; scanned: number; durationMs: number; checkedAt: string }
export interface SavedDeviceMeta { name: string; lastIp?: string; interfaceId?: string; updatedAt: string }
export interface SavedWolDevice { mac: string; name: string; lastIp?: string; interfaceId?: string; updatedAt?: string }
interface Bridge { transport?: { methods?: Record<string, (request: unknown) => Promise<{ success?: boolean; data?: unknown; error?: { message?: string } }>> } }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const ip = (v: unknown): v is string => typeof v === 'string' && /^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(v) && v.split('.').every(n => Number(n) < 256)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
let sequence = 0
export const lanOperationId = () => `lan_${Date.now()}_${++sequence}`
export async function lanInvoke(method: string, params: Record<string, unknown>) {
  const invoke = (globalThis as unknown as { __ztoolsElectron?: Bridge }).__ztoolsElectron?.transport?.methods?.[method]
  if (!invoke) throw new Error(t('errUpgradeForLan'))
  const reply = await invoke({ messageId: lanOperationId(), params, timeoutMs: 30000 })
  if (reply?.success !== true || !record(reply.data) || reply.data.success !== true) throw new Error(resolveErrorMessage(reply?.error, t('errLanOpUnconfirmed')))
  return reply.data
}
export async function readMacInterfaces(): Promise<MacInterface[]> {
  const result = await lanInvoke('lan_network', { action: 'interfaces' })
  if (!Array.isArray(result.interfaces) || result.interfaces.some(v => !record(v) || typeof v.name !== 'string' || !ip(v.ip) || !ip(v.netmask) || v.id !== `${v.name}|${v.ip}|${v.netmask}` || typeof v.subnet !== 'string' || !Number.isInteger(v.prefix) || Number(v.prefix) < 1 || Number(v.prefix) > 32 || (v.broadcast !== null && !ip(v.broadcast)))) throw new Error(t('errInvalidInterfaces'))
  return result.interfaces as MacInterface[]
}
export async function scanMacNetwork(iface: MacInterface, address: string, operationId: string): Promise<MacScan> {
  const result = await lanInvoke('lan_network', { action: 'scan', interfaceId: iface.id, scanAddress: address, operationId })
  if (!Array.isArray(result.devices) || result.devices.length > 256 || result.devices.some(d => !record(d) || !ip(d.ip) || (d.mac !== null && (typeof d.mac !== 'string' || !/^[\dA-F]{2}(:[\dA-F]{2}){5}$/.test(d.mac))) || (d.hostname !== undefined && d.hostname !== null && typeof d.hostname !== 'string') || !Array.isArray(d.openPorts) || d.openPorts.some(p => ![22, 80, 443, 445, 3389, 5900, 8080, 8443].includes(Number(p)) || typeof p !== 'number') || (d.latencyMs !== null && !finite(d.latencyMs)) || typeof d.response !== 'string' || !['ICMP', 'TCP', MAC_RESPONSE_LOCAL].includes(d.response)) || !Array.isArray(result.warnings) || result.warnings.some(w => typeof w !== 'string') || typeof result.range !== 'string' || !Number.isInteger(result.scanned) || Number(result.scanned) < 1 || Number(result.scanned) > 256 || !finite(result.durationMs) || typeof result.checkedAt !== 'string' || !Number.isFinite(Date.parse(result.checkedAt))) throw new Error(t('errScanReceiptIncomplete'))
  if (new Set(result.devices.map(d => d.ip)).size !== result.devices.length) throw new Error(t('errScanDuplicateIp'))
  const numeric = (v: string) => v.split('.').reduce((n, part) => n * 256 + Number(part), 0)
  const mask = numeric(iface.netmask), first = (numeric(iface.ip) & mask) >>> 0, last = first + ((~mask) >>> 0)
  const block = Math.floor(numeric(address) / 256) * 256, start = Math.max(first, block), end = Math.min(last, block + 255)
  const firstIp = [24, 16, 8, 0].map(s => (start >>> s) & 255).join('.')
  const count = end - start + 1 - (iface.prefix < 31 && start === first ? 1 : 0) - (iface.prefix < 31 && end === last ? 1 : 0)
  if (result.range !== `${firstIp}/${Math.max(24, iface.prefix)}` || result.scanned !== count || result.devices.length > count || result.devices.some(d => numeric(d.ip) < start || numeric(d.ip) > end || (iface.prefix < 31 && [first, last].includes(numeric(d.ip))) || new Set(d.openPorts).size !== d.openPorts.length)) throw new Error(t('errScanRangeMismatch'))
  return result as unknown as MacScan
}
export function normalizeMacInput(value: string) {
  const raw = value.trim()
  if (!/^(?:[\da-f]{12}|[\da-f]{2}(?::[\da-f]{2}){5}|[\da-f]{2}(?:-[\da-f]{2}){5})$/i.test(raw)) throw new Error(t('errEnterValidMac'))
  const hex = raw.replace(/[:-]/g, '').toUpperCase()
  if (/^0+$/.test(hex) || (parseInt(hex.slice(0, 2), 16) & 1)) throw new Error(t('errEnterUnicastMac'))
  return hex.match(/../g)!.join(':')
}
export async function wakeMacDevice(iface: MacInterface, raw: string, operationId: string) {
  const mac = normalizeMacInput(raw)
  const result = await lanInvoke('lan_network', { action: 'wake', operationId, interfaceId: iface.id, mac })
  if (result.bytes !== 102 || result.mac !== mac || !iface.broadcast || result.broadcast !== iface.broadcast) throw new Error(t('errWakeUnconfirmed'))
}
const favoritesKey = 'lan.saved-macs.v1'
const deviceMetaKey = 'lan.device-meta.v1'
function savedMacs(value: unknown) {
  if (value === undefined) return [] as string[]
  if (!Array.isArray(value) || value.length > 100 || value.some(v => typeof v !== 'string' || normalizeMacInput(v) !== v)) throw new Error(t('errSavedMacsCorrupt'))
  return value as string[]
}
function parsedDeviceMeta(value: unknown): Record<string, SavedDeviceMeta> {
  if (value === undefined) return {}
  if (!record(value)) throw new Error(t('errDeviceMetaCorrupt'))
  const out: Record<string, SavedDeviceMeta> = {}
  for (const [k, v] of Object.entries(value)) {
    if (!record(v) || typeof v.name !== 'string' || typeof v.updatedAt !== 'string') throw new Error(t('errDeviceMetaCorrupt'))
    const mac = normalizeMacInput(k)
    if (mac !== k) throw new Error(t('errDeviceMetaCorrupt'))
    out[mac] = {
      name: v.name,
      ...(typeof v.lastIp === 'string' ? { lastIp: v.lastIp } : {}),
      ...(typeof v.interfaceId === 'string' ? { interfaceId: v.interfaceId } : {}),
      updatedAt: v.updatedAt
    }
  }
  return out
}
export async function readSavedMacs() { return savedMacs(await LocalStorage.getItem<unknown>(favoritesKey)) }
export async function saveMac(raw: string) {
  const mac = normalizeMacInput(raw)
  await LocalStorage.updateItem(favoritesKey, value => {
    const current = savedMacs(value)
    if (current.includes(mac)) return current
    if (current.length >= 100) throw new Error(t('errMaxSavedMacs'))
    return [...current, mac]
  })
}
export async function removeSavedMac(raw: string) {
  const mac = normalizeMacInput(raw)
  await LocalStorage.updateItem(favoritesKey, value => {
    const current = savedMacs(value)
    return current.filter(item => item !== mac)
  })
}
export async function readDeviceNotes(): Promise<Record<string, SavedDeviceMeta>> {
  return parsedDeviceMeta(await LocalStorage.getItem<unknown>(deviceMetaKey))
}
export async function saveDeviceNote(raw: string, name: string, meta?: { lastIp?: string; interfaceId?: string }) {
  const mac = normalizeMacInput(raw)
  const trimmed = name.trim()
  await LocalStorage.updateItem(deviceMetaKey, value => {
    const current = { ...parsedDeviceMeta(value) }
    if (!trimmed) {
      delete current[mac]
      return current
    }
    const prev = current[mac]
    current[mac] = {
      name: trimmed,
      ...(meta?.lastIp || prev?.lastIp ? { lastIp: meta?.lastIp ?? prev?.lastIp } : {}),
      ...(meta?.interfaceId || prev?.interfaceId ? { interfaceId: meta?.interfaceId ?? prev?.interfaceId } : {}),
      updatedAt: new Date().toISOString()
    }
    return current
  })
}
export async function readSavedDevices(): Promise<SavedWolDevice[]> {
  const [macs, notes] = await Promise.all([readSavedMacs(), readDeviceNotes()])
  return macs.map(mac => {
    const meta = notes[mac]
    return {
      mac,
      name: meta?.name ?? '',
      lastIp: meta?.lastIp,
      interfaceId: meta?.interfaceId,
      updatedAt: meta?.updatedAt
    }
  })
}
export async function cancelMacNetwork(operationId: string) { await lanInvoke('lan_network', { action: 'cancel', operationId }) }
