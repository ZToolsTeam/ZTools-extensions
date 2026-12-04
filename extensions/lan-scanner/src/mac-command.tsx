import React, { Action, ActionPanel, Detail, Icon, List, Toast, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import {
  cancelMacNetwork,
  formatPortLabel,
  lanOperationId,
  lookupOuiVendor,
  readDeviceNotes,
  readMacInterfaces,
  readSavedDevices,
  removeSavedMac,
  saveMac,
  scanMacNetwork,
  wakeMacDevice,
  type MacInterface,
  type MacScan,
  type SavedDeviceMeta,
  type SavedWolDevice
} from './mac-service.js'
import { DeviceNoteForm, RangeForm, WakeForm, WolManagerView } from './mac-forms.js'
import { localizeScanWarning, t } from './i18n.js'
import { MAC_RESPONSE_LOCAL } from './mac-protocol.zh-data.js'

export { localizeScanWarning }

/** 生成列表右侧端口摘要：超过 3 个开放端口时折叠为前 3 个 + "+N"，完整列表放入 tooltip 防裁切 */
export function formatOpenPortsSummary(openPorts: readonly number[]): { text: string; tooltip?: string } {
  if (!openPorts.length) return { text: t('portsNoneText') }
  if (openPorts.length <= 3) return { text: t('portsOpenText', { ports: openPorts.join(', ') }) }
  return {
    text: t('portsOpenOverflowText', {
      ports: openPorts.slice(0, 3).join(', '),
      extra: openPorts.length - 3
    }),
    tooltip: t('portsOpenText', { ports: openPorts.join(', ') })
  }
}

export default function MacLanCommand() {
  useLocale()
  const [interfaces, setInterfaces] = useState<MacInterface[]>([]), [selected, setSelected] = useState(''), [address, setAddress] = useState('')
  const [report, setReport] = useState<MacScan | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [query, setQuery] = useState('')
  const [savedDevices, setSavedDevices] = useState<SavedWolDevice[]>([]), [notes, setNotes] = useState<Record<string, SavedDeviceMeta>>({})
  const pending = useRef<string | null>(null), alive = useRef(true), guard = useRef(false), cancelled = useRef(false), { push } = useNavigation()

  const loadFavorites = async () => {
    try {
      const [devices, noteMap] = await Promise.all([readSavedDevices(), readDeviceNotes()])
      if (alive.current) {
        setSavedDevices(devices)
        setNotes(noteMap)
      }
    } catch {
      // 收藏存储异常不阻断实时局域网扫描，用户执行收藏写操作时会严格校验并报错
    }
  }

  const fail = async (e: unknown) => { if (alive.current) { const message = e instanceof Error ? e.message : String(e); setError(message); await showToast({ style: Toast.Style.Failure, title: t('toastScanFailed'), message }) } }
  const scan = async (id = selected, target = address) => {
    if (guard.current) return
    guard.current = true; cancelled.current = false; setBusy(true); setError(''); setReport(null)
    const operationId = lanOperationId(); pending.current = operationId
    try {
      const next = await readMacInterfaces()
      if (!alive.current || cancelled.current) return
      setInterfaces(next)
      const iface = id ? next.find(v => v.id === id) : next[0]
      if (!iface) { setSelected(''); setAddress(''); throw new Error(next.length ? t('errNicDisconnected') : t('errNoNicConnected')) }
      setSelected(iface.id); setAddress(target || iface.ip)
      const result = await scanMacNetwork(iface, target || iface.ip, operationId)
      if (alive.current && !cancelled.current) setReport(result)
    } catch (e) { if (!cancelled.current) await fail(e) }
    finally { if (pending.current === operationId) pending.current = null; guard.current = false; if (alive.current) setBusy(false) }
  }
  const stop = async () => {
    cancelled.current = true; setReport(null)
    if (pending.current) { try { await cancelMacNetwork(pending.current); if (alive.current) setError(t('scanStoppedMsg')) } catch (e) { await fail(e) } }
  }
  useEffect(() => {
    alive.current = true
    void loadFavorites()
    void scan()
    return () => { alive.current = false; cancelled.current = true; if (pending.current) void cancelMacNetwork(pending.current).catch(e => console.error(t('errStopScanFailed'), e)) }
  }, [])
  const chooseRange = () => { if (!guard.current && selected) push(<RangeForm address={address} saved={value => { setAddress(value); void scan(selected, value) }} />) }

  const savedMacSet = new Set(savedDevices.map(item => item.mac))
  const normalizedQuery = query.trim().toLowerCase()
  const rows = (report?.devices ?? []).filter(d => {
    if (!normalizedQuery) return true
    const vendor = lookupOuiVendor(d.mac) ?? ''
    const noteName = d.mac ? (notes[d.mac]?.name ?? '') : ''
    const portLabels = d.openPorts.map(formatPortLabel).join(' ')
    return `${d.ip} ${d.hostname ?? ''} ${d.mac ?? ''} ${vendor} ${noteName} ${d.openPorts.join(' ')} ${portLabels}`.toLowerCase().includes(normalizedQuery)
  })
  const onlineMacs = new Set((report?.devices ?? []).map(d => d.mac).filter((m): m is string => Boolean(m)))
  const offlineSaved = savedDevices.filter(d => {
    if (onlineMacs.has(d.mac)) return false
    if (!normalizedQuery) return true
    const vendor = lookupOuiVendor(d.mac) ?? ''
    return `${d.name} ${d.mac} ${vendor} ${d.lastIp ?? ''}`.toLowerCase().includes(normalizedQuery)
  })
  const responseLabel = (r: MacScan['devices'][number]['response']) => (r === MAC_RESPONSE_LOCAL ? t('responseLocalhost') : r)

  const quickWake = async (mac: string, preferredInterfaceId?: string) => {
    const iface = interfaces.find(v => v.id === (selected || preferredInterfaceId)) ?? interfaces[0]
    if (!iface) {
      await showToast({ style: Toast.Style.Failure, title: t('wakeErrSelectNic') })
      return
    }
    try {
      await wakeMacDevice(iface, mac, lanOperationId())
      if (alive.current) await showToast({ style: Toast.Style.Success, title: t('wakeToastSent') })
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) })
    }
  }

  return <List navigationTitle={t('navTitle')} isShowingDetail={false} isLoading={busy} searchText={query} onSearchTextChange={setQuery} searchBarPlaceholder={t('searchPlaceholder')}
    searchBarAccessory={<List.Dropdown value={selected} tooltip={t('nicDropdownTooltip')} onChange={id => { if (guard.current) return; setSelected(id); setAddress(''); setReport(null); void scan(id, '') }}>{interfaces.map(v => <List.Dropdown.Item key={v.id} value={v.id} title={`${v.name} · ${v.subnet}`} />)}</List.Dropdown>}
    filterBar={{ summaryText: busy ? t('summaryBusy') : error || (report ? t('summaryReport', { range: report.range, scanned: report.scanned, found: report.devices.length, sec: (report.durationMs / 1000).toFixed(1) }) : t('summaryIdle')), actions: [
      { id: busy ? 'stop' : 'scan', title: busy ? t('btnStopScan') : t('btnRescan'), onAction: () => busy ? stop() : scan() },
      { id: 'range', title: t('btnChooseRange'), onAction: chooseRange }
    ] }}>
    {error && <List.Item id="error" title={error} icon={Icon.ExclamationMark} actions={<ActionPanel>
      <Action title={t('btnRescan')} icon={Icon.ArrowClockwise} onAction={() => scan()} />
      <Action.Push title={t('actionWakeDevice')} target={<WakeForm onChanged={loadFavorites} />} />
      <Action.Push title={t('actionManageWol')} icon={Icon.List} target={<WolManagerView onChanged={loadFavorites} />} />
    </ActionPanel>} />}
    {rows.map(d => {
      const vendor = lookupOuiVendor(d.mac)
      const noteName = d.mac ? (notes[d.mac]?.name ?? '') : ''
      const isSaved = Boolean(d.mac && savedMacSet.has(d.mac))
      const hostname = d.hostname?.trim() || ''
      const subtitleParts = [noteName, hostname, vendor, d.mac || t('macUnavailable')].filter(Boolean)
      const detailInfo = t('detailInfoSection', {
        ip: d.ip,
        hostname: hostname || t('hostnameUnavailable'),
        mac: d.mac || t('macUnavailable'),
        vendor: vendor || t('vendorUnknown'),
        noteLine: noteName ? t('detailNoteLine', { note: noteName }) : ''
      })
      const detailMarkdown = `${detailInfo}\n\n${t('detailMarkdown', {
        ports: d.openPorts.length ? d.openPorts.map(p => t('detailPortOpenLine', { port: formatPortLabel(p) })).join('\n') : t('detailNoPorts'),
        response: responseLabel(d.response),
        latency: d.latencyMs === null ? t('detailLatencyNone') : t('detailLatencyMs', { ms: d.latencyMs.toFixed(2) }),
        help: t('helpMarkdown')
      })}`

      const portSummary = formatOpenPortsSummary(d.openPorts)

      return <List.Item
        key={d.ip}
        id={`device-${d.ip}`}
        title={d.ip}
        subtitle={subtitleParts.join(' · ')}
        icon={Icon.Desktop}
        accessories={[
          { tag: responseLabel(d.response) },
          portSummary.tooltip ? { text: portSummary.text, tooltip: portSummary.tooltip } : { text: portSummary.text }
        ]}
        actions={<ActionPanel>
          <Action.CopyToClipboard title={t('actionCopyIp')} content={d.ip} />
          <Action.Push title={t('actionViewDetails')} target={<Detail markdown={detailMarkdown} />} />
          {d.openPorts.filter(p => [80, 443, 8080, 8443].includes(p)).map(p => <Action.OpenInBrowser key={p} title={t('actionOpenWeb', { port: p })} url={`${p === 443 || p === 8443 ? 'https' : 'http'}://${d.ip}:${p}`} />)}
          {d.openPorts.includes(22) && <Action.CopyToClipboard title={t('actionCopySsh')} content={`ssh ${d.ip}`} />}
          {d.openPorts.includes(3389) && <Action.CopyToClipboard title={t('actionCopyRdp')} content={`mstsc /v:${d.ip}`} />}
          {d.openPorts.includes(445) && <Action.CopyToClipboard title={t('actionCopySmb')} content={`\\\\${d.ip}`} />}
          {d.mac && <Action.CopyToClipboard title={t('actionCopyMac')} content={d.mac} />}
          {d.mac && <Action.Push title={t('actionEditNote')} icon={Icon.Pencil} target={<DeviceNoteForm mac={d.mac} initialName={noteName} lastIp={d.ip} interfaceId={selected || undefined} onSaved={loadFavorites} />} />}
          {d.mac && <Action.Push title={t('actionWakeThisMac')} target={<WakeForm initialMac={d.mac} initialNote={noteName} onChanged={loadFavorites} />} />}
          {d.mac && !isSaved && <Action title={t('actionSaveMac')} onAction={async () => { try { await saveMac(d.mac!); await loadFavorites(); await showToast({ style: Toast.Style.Success, title: t('wakeToastSavedMac') }) } catch (e) { await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) }) } }} />}
          {d.mac && isSaved && <Action title={t('actionRemoveSavedMac')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={async () => { try { await removeSavedMac(d.mac!); await loadFavorites(); await showToast({ style: Toast.Style.Success, title: t('wolToastRemoved') }) } catch (e) { await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) }) } }} />}
          <Action.Push title={t('actionManageWol')} icon={Icon.List} target={<WolManagerView onChanged={loadFavorites} />} />
          <Action.Push title={t('actionScanScope')} target={<Detail markdown={t('helpMarkdown')} />} />
        </ActionPanel>}
      />
    })}
    {!busy && !error && !rows.length && <List.Item id="empty" title={report?.devices.length ? t('emptyNoMatch') : t('emptyNoDevice')} subtitle={t('emptySubtitle')} actions={<ActionPanel>
      <Action.Push title={t('actionWakeDevice')} target={<WakeForm onChanged={loadFavorites} />} />
      <Action.Push title={t('actionManageWol')} icon={Icon.List} target={<WolManagerView onChanged={loadFavorites} />} />
      <Action.Push title={t('actionScanScope')} target={<Detail markdown={t('helpMarkdown')} />} />
    </ActionPanel>} />}
    {!busy && !error && offlineSaved.length > 0 && <List.Section title={t('wolSectionTitle')}>
      {offlineSaved.map(d => {
        const vendor = lookupOuiVendor(d.mac)
        const subtitleParts = [d.mac, vendor, d.lastIp].filter((v): v is string => Boolean(v))
        return <List.Item
          key={`saved-${d.mac}`}
          id={`saved-${d.mac}`}
          title={d.name || d.mac}
          subtitle={d.name ? subtitleParts.join(' · ') : [vendor, d.lastIp].filter((v): v is string => Boolean(v)).join(' · ')}
          icon={Icon.Desktop}
          accessories={[{ tag: t('wolOfflineTag') }]}
          actions={<ActionPanel>
            <Action title={t('wolWakeNowAction')} icon={Icon.Bolt} onAction={() => quickWake(d.mac, d.interfaceId)} />
            <Action.Push title={t('actionEditNote')} icon={Icon.Pencil} target={<DeviceNoteForm mac={d.mac} initialName={d.name} lastIp={d.lastIp} interfaceId={d.interfaceId} onSaved={loadFavorites} />} />
            <Action.CopyToClipboard title={t('actionCopyMac')} content={d.mac} />
            <Action title={t('actionRemoveSavedMac')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={async () => { try { await removeSavedMac(d.mac); await loadFavorites(); await showToast({ style: Toast.Style.Success, title: t('wolToastRemoved') }) } catch (e) { await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) }) } }} />
          </ActionPanel>}
        />
      })}
    </List.Section>}
    {report?.warnings.map((w, index) => <List.Item key={index} id={`warning-${index}`} title={t('warningPartialTitle')} subtitle={localizeScanWarning(w, t)} />)}
  </List>
}
