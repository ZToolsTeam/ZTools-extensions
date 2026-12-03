import React, { Action, ActionPanel, Form, Icon, List, Toast, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import {
  cancelMacNetwork,
  lanOperationId,
  lookupOuiVendor,
  normalizeMacInput,
  readMacInterfaces,
  readSavedDevices,
  removeSavedMac,
  saveDeviceNote,
  saveMac,
  wakeMacDevice,
  type MacInterface,
  type SavedWolDevice
} from './mac-service.js'
import { t } from './i18n.js'

export function RangeForm({ address, saved }: { address: string; saved: (value: string) => void }) {
  useLocale()
  const [value, setValue] = useState(address), [error, setError] = useState(''), { pop } = useNavigation()
  return <Form navigationTitle={t('rangeNavTitle')} actions={<ActionPanel><Action.SubmitForm title={t('rangeSubmitAction')} onSubmit={() => {
    if (!/^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(value.trim()) || value.trim().split('.').some(v => Number(v) > 255)) { setError(t('rangeErrInvalidIp')); return }
    saved(value.trim()); pop()
  }} /></ActionPanel>}>
    <Form.TextField id="address" title={t('rangeFieldTitle')} value={value} autoFocus onChange={setValue} error={error} />
    <Form.Description text={t('rangeDesc')} />
  </Form>
}

export function DeviceNoteForm({
  mac,
  initialName = '',
  lastIp,
  interfaceId,
  onSaved
}: {
  mac: string
  initialName?: string
  lastIp?: string
  interfaceId?: string
  onSaved?: () => void | Promise<void>
}) {
  useLocale()
  const [name, setName] = useState(initialName)
  const [busy, setBusy] = useState(false)
  const { pop } = useNavigation()

  const handleSubmit = async () => {
    if (busy) return
    setBusy(true)
    try {
      await saveMac(mac)
      await saveDeviceNote(mac, name, { lastIp, interfaceId })
      await showToast({
        style: Toast.Style.Success,
        title: name.trim() ? t('noteToastSaved') : t('noteToastCleared')
      })
      await onSaved?.()
      pop()
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(false)
    }
  }

  return <Form navigationTitle={t('noteNavTitle')} isLoading={busy} actions={<ActionPanel>
    <Action.SubmitForm title={t('noteSubmitAction')} onSubmit={handleSubmit} />
  </ActionPanel>}>
    <Form.Description title={t('noteFieldMac')} text={mac} />
    <Form.TextField id="name" title={t('noteFieldName')} value={name} autoFocus onChange={setName} placeholder={t('noteFieldNamePlaceholder')} />
    <Form.Description text={t('noteFieldDesc')} />
  </Form>
}

export function WolManagerView({ onChanged }: { onChanged?: () => void | Promise<void> } = {}) {
  useLocale()
  const [devices, setDevices] = useState<SavedWolDevice[]>([])
  const [interfaces, setInterfaces] = useState<MacInterface[]>([])
  const [selectedNic, setSelectedNic] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const pending = useRef<string | null>(null)
  const { push } = useNavigation()

  const load = async () => {
    setBusy(true)
    try {
      const [stored, nics] = await Promise.all([readSavedDevices(), readMacInterfaces()])
      if (!alive.current) return
      setDevices(stored)
      setInterfaces(nics)
      setSelectedNic(prev => (prev && nics.some(v => v.id === prev) ? prev : (nics[0]?.id ?? '')))
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) })
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
      if (pending.current) void cancelMacNetwork(pending.current).catch(e => console.error(t('errStopWakeFailed'), e))
    }
  }, [])

  const sendWake = async (device: SavedWolDevice) => {
    const iface = interfaces.find(v => v.id === (selectedNic || device.interfaceId)) ?? interfaces[0]
    if (!iface) {
      await showToast({ style: Toast.Style.Failure, title: t('wakeErrSelectNic') })
      return
    }
    const operationId = lanOperationId()
    pending.current = operationId
    try {
      await wakeMacDevice(iface, device.mac, operationId)
      if (alive.current) await showToast({ style: Toast.Style.Success, title: t('wakeToastSent') })
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) })
    } finally {
      if (pending.current === operationId) pending.current = null
    }
  }

  const removeDevice = async (mac: string) => {
    try {
      await removeSavedMac(mac)
      if (alive.current) {
        setDevices(await readSavedDevices())
        await showToast({ style: Toast.Style.Success, title: t('wolToastRemoved') })
        await onChanged?.()
      }
    } catch (e) {
      if (alive.current) await showToast({ style: Toast.Style.Failure, title: e instanceof Error ? e.message : String(e) })
    }
  }

  const normalizedQuery = query.trim().toLowerCase()
  const filtered = devices.filter(d => {
    if (!normalizedQuery) return true
    const vendor = lookupOuiVendor(d.mac) ?? ''
    return `${d.name} ${d.mac} ${vendor} ${d.lastIp ?? ''}`.toLowerCase().includes(normalizedQuery)
  })

  return <List
    navigationTitle={t('wolManagerNavTitle')}
    isShowingDetail={false}
    isLoading={busy}
    searchText={query}
    onSearchTextChange={setQuery}
    searchBarPlaceholder={t('wolManagerSearchPlaceholder')}
    searchBarAccessory={interfaces.length > 0 ? <List.Dropdown value={selectedNic} tooltip={t('wakeFieldNic')} onChange={setSelectedNic}>
      {interfaces.map(v => <List.Dropdown.Item key={v.id} value={v.id} title={`${v.name} · ${v.subnet}`} />)}
    </List.Dropdown> : undefined}
    filterBar={{
      summaryText: t('wolManagerSummary', { count: devices.length }),
      actions: [
        { id: 'add-wol', title: t('wolAddNewAction'), onAction: () => push(<WakeForm onChanged={async () => { await load(); await onChanged?.() }} />) }
      ]
    }}
  >
    {filtered.map(d => {
      const vendor = lookupOuiVendor(d.mac)
      const subtitleParts = [d.mac, vendor, d.lastIp].filter((v): v is string => Boolean(v))
      return <List.Item
        key={d.mac}
        id={`wol-${d.mac}`}
        title={d.name || d.mac}
        subtitle={d.name ? subtitleParts.join(' · ') : [vendor, d.lastIp].filter((v): v is string => Boolean(v)).join(' · ')}
        icon={Icon.Desktop}
        actions={<ActionPanel>
          <Action title={t('wolWakeNowAction')} icon={Icon.Bolt} onAction={() => sendWake(d)} />
          <Action.Push title={t('actionEditNote')} icon={Icon.Pencil} target={<DeviceNoteForm mac={d.mac} initialName={d.name} lastIp={d.lastIp} interfaceId={d.interfaceId} onSaved={async () => { await load(); await onChanged?.() }} />} />
          <Action.CopyToClipboard title={t('actionCopyMac')} content={d.mac} />
          <Action title={t('actionRemoveSavedMac')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => removeDevice(d.mac)} />
        </ActionPanel>}
      />
    })}
    {!busy && filtered.length === 0 && <List.Item
      id="wol-empty"
      title={t('wolManagerEmptyTitle')}
      subtitle={t('wolManagerEmptySubtitle')}
      actions={<ActionPanel>
        <Action.Push title={t('wolAddNewAction')} target={<WakeForm onChanged={async () => { await load(); await onChanged?.() }} />} />
      </ActionPanel>}
    />}
  </List>
}

export function WakeForm({
  initialMac = '',
  initialNote = '',
  onChanged
}: {
  initialMac?: string
  initialNote?: string
  onChanged?: () => void | Promise<void>
} = {}) {
  const locale = useLocale()
  const [interfaces, setInterfaces] = useState<MacInterface[]>([])
  const [selected, setSelected] = useState('')
  const [mac, setMac] = useState(initialMac)
  const [note, setNote] = useState(initialNote)
  const [saved, setSaved] = useState<SavedWolDevice[]>([])
  const [statusOverride, setStatusOverride] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<string | null>(null), alive = useRef(true), guard = useRef(false)
  const { push } = useNavigation()
  const status = statusOverride ?? t('wakeStatusLoading')
  useEffect(() => { setStatusOverride(null) }, [locale])
  const fail = async (e: unknown) => { if (alive.current) { const message = e instanceof Error ? e.message : String(e); setStatusOverride(message); await showToast({ style: Toast.Style.Failure, title: message }) } }
  const load = async () => {
    try {
      const next = await readMacInterfaces()
      if (alive.current) { setInterfaces(next); setSelected(next[0]?.id ?? ''); setStatusOverride(next.length ? t('wakeStatusReady') : t('wakeStatusNoNic')) }
      const stored = await readSavedDevices()
      if (alive.current) {
        setSaved(stored)
        if (initialMac && !initialNote) {
          const hit = stored.find(item => item.mac === initialMac.toUpperCase())
          if (hit?.name) setNote(hit.name)
        }
      }
    } catch (e) { await fail(e) }
  }
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; if (pending.current) void cancelMacNetwork(pending.current).catch(e => console.error(t('errStopWakeFailed'), e)) } }, [])
  const send = async () => {
    if (guard.current) return
    guard.current = true; setBusy(true)
    try {
      const iface = interfaces.find(v => v.id === selected)
      if (!iface) throw new Error(t('wakeErrSelectNic'))
      const operationId = lanOperationId(); pending.current = operationId
      await wakeMacDevice(iface, mac, operationId)
      if (alive.current) { setStatusOverride(t('wakeStatusSent')); await showToast({ style: Toast.Style.Success, title: t('wakeToastSent') }) }
    } catch (e) { await fail(e) }
    finally { pending.current = null; guard.current = false; if (alive.current) setBusy(false) }
  }
  const handleSave = async () => {
    try {
      await saveMac(mac)
      if (note.trim()) await saveDeviceNote(mac, note, { interfaceId: selected || undefined })
      if (alive.current) {
        setSaved(await readSavedDevices())
        await showToast({ style: Toast.Style.Success, title: t('wakeToastSavedMac') })
        await onChanged?.()
      }
    } catch (e) { await fail(e) }
  }
  const handleDeleteCurrent = async () => {
    try {
      const normalized = normalizeMacInput(mac)
      await removeSavedMac(normalized)
      if (alive.current) {
        setSaved(await readSavedDevices())
        await showToast({ style: Toast.Style.Success, title: t('wolToastRemoved') })
        await onChanged?.()
      }
    } catch (e) { await fail(e) }
  }
  return <Form navigationTitle="Wake-on-LAN" isLoading={busy} actions={<ActionPanel>
    <Action.SubmitForm title={t('wakeSubmitAction')} onSubmit={send} />
    <Action title={t('wakeSaveMacAction')} onAction={handleSave} />
    <Action title={t('actionManageWol')} icon={Icon.List} onAction={() => push(<WolManagerView onChanged={async () => { await load(); await onChanged?.() }} />)} />
    {saved.length > 0 && <Action title={t('wolDeleteCurrentAction')} icon={Icon.Trash} style={Action.Style.Destructive} onAction={handleDeleteCurrent} />}
    <Action title={t('wakeReloadNicsAction')} onAction={load} />
  </ActionPanel>}>
    <Form.Dropdown id="interface" title={t('wakeFieldNic')} value={selected} onChange={setSelected}>{interfaces.map(v => <Form.Dropdown.Item key={v.id} value={v.id} title={`${v.name} · ${v.subnet}`} />)}</Form.Dropdown>
    <Form.TextField id="mac" title={t('wakeFieldMac')} value={mac} autoFocus onChange={setMac} placeholder={t('wakeFieldMacPlaceholder')} />
    <Form.TextField id="note" title={t('wolFieldNote')} value={note} onChange={setNote} placeholder={t('wolFieldNotePlaceholder')} />
    {saved.length > 0 && <Form.Dropdown id="saved" title={t('wakeFieldSaved')} value="" onChange={value => {
      if (!value) return
      setMac(value)
      const hit = saved.find(item => item.mac === value)
      setNote(hit?.name ?? '')
    }}>
      <Form.Dropdown.Item value="" title={t('wakeSavedPlaceholder')} />
      {saved.map(v => {
        const vendor = lookupOuiVendor(v.mac)
        const label = v.name ? `${v.name} · ${v.mac}` : (vendor ? `${v.mac} · ${vendor}` : v.mac)
        return <Form.Dropdown.Item key={v.mac} value={v.mac} title={label} />
      })}
    </Form.Dropdown>}
    <Form.Description text={status} />
  </Form>
}
