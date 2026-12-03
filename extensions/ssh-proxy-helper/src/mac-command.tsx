import React, { Action, ActionPanel, Clipboard, Detail, Icon, List, Toast, confirmAlert, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
let fallbackIdSeq = 0
const randomUUID = (): string => (typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${++fallbackIdSeq}`)
import { t } from './i18n.js'
import { applyProxy, cancelSsh, openSshTerminal, prepareProxy, scanSsh, sourceMarkdown, type ProxyChange, type ProxyRow, type ProxyTool, type Snapshot, type SshHost } from './mac-service.js'
import { ConnectionForm, SshHostForm } from './mac-forms.js'
import { resolveErrorMessage } from './error-i18n.js'
import {
  buildBackupDetailMarkdown,
  buildBatchProxyDetailMarkdown,
  buildConnectCommand,
  buildDynamicSocksCommand,
  buildHostDetailMarkdown,
  buildLocalTunnelCommand,
  buildProxyDetailMarkdown,
  buildTerminalProxyDetailMarkdown,
  buildTunnelDetailMarkdown,
  extractProxyPortFromSnapshot,
  getProxyToolLabel,
  isToolAtPort,
  loadLastProxyPort,
  loadPinnedAliases,
  loadTunnelPresets,
  parseLocalForward,
  saveLastProxyPort,
  savePinnedAliases,
  saveTunnelPresets,
  sshConfigDisplayPath,
  type TunnelPreset
} from './ssh-helpers.js'

const failure = (error: unknown) => resolveErrorMessage(error, t('opIncomplete'))
const fileName = (location: string) => location.split(/[\\/]/).filter(Boolean).pop() || location

type ViewCategory = 'all' | 'hosts' | 'proxy' | 'tunnels' | 'backups'

function initialCategoryFor(featureCode: string): ViewCategory {
  if (featureCode === 'ssh-proxy-toggle') return 'proxy'
  if (featureCode === 'ssh-tunnel') return 'hosts'
  return 'all'
}

export default function MacSshCommand({ featureCode = 'ssh-all', platform = 'macos' }: { featureCode?: string; platform?: 'macos' | 'windows' } = {}) {
  useLocale()
  const windows = platform === 'windows'
  const configPath = sshConfigDisplayPath(windows)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<ViewCategory>(initialCategoryFor(featureCode))
  const [recoveryPath, setRecoveryPath] = useState('')
  const [pinnedAliases, setPinnedAliases] = useState<string[]>([])
  const [presets, setPresets] = useState<TunnelPreset[]>([])
  const [lastPort, setLastPort] = useState(7890)
  const alive = useRef(true)
  const guard = useRef(false)
  const current = useRef<Snapshot | null>(null)
  const { push } = useNavigation()

  const reload = async () => {
    current.current = null
    if (alive.current) setSnapshot(null)
    const next = await scanSsh()
    if (alive.current) {
      current.current = next
      setSnapshot(next)
      const detected = extractProxyPortFromSnapshot(next)
      if (detected) {
        setLastPort(detected)
        void saveLastProxyPort(detected)
      }
    }
  }

  const run = async (work: () => Promise<void>) => {
    if (guard.current || !alive.current) return false
    guard.current = true
    setBusy(true)
    setError('')
    try {
      await work()
      return true
    } catch (e) {
      if (alive.current) {
        setError(failure(e))
        await showToast(Toast.Style.Failure, t('opIncompleteTitle'), failure(e))
      }
      return false
    } finally {
      guard.current = false
      if (alive.current) setBusy(false)
    }
  }

  const stop = async () => {
    try {
      await cancelSsh()
    } catch (e) {
      if (alive.current) {
        setError(t('cancelUnconfirmedPrefix', { error: failure(e) }))
        await showToast(Toast.Style.Failure, t('cancelUnconfirmedTitle'), failure(e))
      }
    }
  }

  useEffect(() => {
    void Promise.all([loadPinnedAliases(), loadTunnelPresets(), loadLastProxyPort()]).then(([pins, savedPresets, port]) => {
      if (!alive.current) return
      setPinnedAliases(pins)
      setPresets(savedPresets)
      setLastPort(port)
    })
    void run(reload)
    return () => {
      alive.current = false
      if (guard.current) void cancelSsh().catch(e => console.warn(t('warnCancelUnconfirmed'), e))
    }
  }, [])

  const applySingleProxyStep = async (tool: ProxyTool, change: ProxyChange, active: () => boolean): Promise<boolean> => {
    const loaded = current.current
    if (!loaded || !active()) throw new Error(t('refreshBeforeMutate'))
    const plan = await prepareProxy(loaded.sessionId, tool, change)
    if (!alive.current || !active()) {
      await cancelSsh()
      return false
    }
    const format = (items: typeof plan.before) =>
      items.length
        ? items.map(p => t('confirmTitlePrefix', { key: p.key, value: p.value })).join('\n')
        : t('noGenericProxyInFile', { file: fileName(plan.location) })
    const confirmed = await confirmAlert({
      title: plan.summary,
      message: t('confirmMessage', {
        location: plan.location,
        before: format(plan.before),
        after: format(plan.after),
        notices: plan.notices.join('\n')
      }),
      primaryAction: { title: t('confirmAndVerify') },
      dismissAction: { title: t('cancel') }
    })
    if (!confirmed || !alive.current || !active()) {
      await cancelSsh()
      return false
    }
    let operationError = ''
    let retained = ''
    let applied = false
    try {
      const result = await applyProxy(plan.planId)
      retained = result.recoveryPath || ''
      applied = true
      if (alive.current && retained) setRecoveryPath(retained)
      if (change.kind === 'set' && alive.current) {
        setLastPort(change.port)
        void saveLastProxyPort(change.port)
      }
    } catch (e) {
      operationError = failure(e)
    }
    if (alive.current) {
      try {
        await reload()
      } catch (e) {
        operationError += `${operationError ? '；' : ''}${t('refreshFailed', { error: failure(e) })}`
      }
    }
    if (operationError) throw new Error(operationError)
    if (alive.current && active()) {
      await showToast(
        Toast.Style.Success,
        t('configWrittenTitle'),
        t('retainedHint', { retained: retained ? t('retainedPrefix', { path: retained }) : '' })
      )
    }
    return applied
  }

  const mutate = async (tool: ProxyTool, change: ProxyChange, active = () => true) => {
    let done = false
    const ok = await run(async () => {
      done = await applySingleProxyStep(tool, change, active)
    })
    return ok && done
  }

  const mutateBatchProxy = async (mode: 'set' | 'clear', port = lastPort, active = () => true) => {
    let appliedCount = 0
    const ok = await run(async () => {
      const loaded = current.current
      if (!loaded || !active()) throw new Error(t('refreshBeforeMutate'))
      const targets: ProxyTool[] = []
      for (const row of loaded.proxies) {
        if (row.status !== 'ready') continue
        if (mode === 'set' && !isToolAtPort(row, port)) targets.push(row.tool)
        if (mode === 'clear' && row.values.length > 0) targets.push(row.tool)
      }
      if (targets.length === 0) {
        await showToast(
          Toast.Style.Success,
          t('batchProxyItemTitle'),
          mode === 'set' ? t('batchAllAlreadySet', { port }) : t('batchNothingToClear')
        )
        return
      }
      for (const tool of targets) {
        if (!alive.current || !active()) break
        const change: ProxyChange = mode === 'set' ? { kind: 'set', port } : { kind: 'clear' }
        const stepOk = await applySingleProxyStep(tool, change, active)
        if (!stepOk) break
        appliedCount += 1
      }
      if (appliedCount > 0 && alive.current && active()) {
        await showToast(Toast.Style.Success, t('batchDoneTitle'), t('batchDoneMessage', { count: appliedCount }))
      }
    })
    return ok && appliedCount > 0
  }

  const terminal = (params: Record<string, unknown>, active = () => true) =>
    run(async () => {
      if (!active()) return
      const notice = await openSshTerminal(params)
      if (params.action === 'terminal-proxy' && typeof params.port === 'number' && alive.current) {
        setLastPort(params.port)
        void saveLastProxyPort(params.port)
      }
      if (alive.current && active()) {
        await showToast(Toast.Style.Success, t('terminalOpenedTitle'), notice)
      }
    })

  const connect = (host: SshHost) =>
    terminal({ action: 'connect', sessionId: current.current?.sessionId, alias: host.alias })

  const startLocalForward = (alias: string, localPort: number, remoteHost: string, remotePort: number) =>
    terminal({
      action: 'tunnel',
      sessionId: current.current?.sessionId,
      alias,
      tunnel: { localPort, remoteHost, remotePort }
    })

  const addPreset = async (preset: Omit<TunnelPreset, 'id'>) => {
    const next: TunnelPreset[] = [
      { ...preset, id: `preset_${randomUUID()}` },
      ...presets
    ]
    setPresets(next)
    await saveTunnelPresets(next)
    if (alive.current) await showToast(Toast.Style.Success, t('presetSavedTitle'), preset.name)
  }

  const removePreset = async (presetId: string) => {
    const next = presets.filter(p => p.id !== presetId)
    setPresets(next)
    await saveTunnelPresets(next)
    if (alive.current) await showToast(Toast.Style.Success, t('presetDeletedTitle'))
  }

  const togglePin = async (alias: string) => {
    const exists = pinnedAliases.includes(alias)
    const next = exists ? pinnedAliases.filter(a => a !== alias) : [alias, ...pinnedAliases]
    setPinnedAliases(next)
    await savePinnedAliases(next)
  }

  const openNewHostForm = (initialHost?: SshHost) => {
    if (guard.current) return
    push(
      <SshHostForm
        initialHost={initialHost}
        windows={windows}
        onRefreshRequested={() => {
          void run(reload)
        }}
      />
    )
  }

  const openTunnelForm = (host: SshHost) => {
    if (guard.current) return
    push(
      <ConnectionForm
        title={t('tunnelTitle', { alias: host.alias })}
        tunnel
        alias={host.alias}
        windows={windows}
        onSavePreset={addPreset}
        save={(v, active) =>
          terminal(
            {
              action: 'tunnel',
              sessionId: current.current?.sessionId,
              alias: host.alias,
              tunnel: { localPort: v.port, remoteHost: v.remoteHost, remotePort: v.remotePort }
            },
            active
          )
        }
      />
    )
  }

  const editProxy = (tool?: ProxyTool) => {
    if (guard.current) return
    push(
      <ConnectionForm
        title={tool ? t('editProxyTitle', { tool: getProxyToolLabel(tool) }) : t('newTerminalProxy')}
        defaultPort={lastPort}
        save={(v, active) =>
          tool
            ? mutate(tool, { kind: 'set', port: v.port }, active)
            : terminal({ action: 'terminal-proxy', port: v.port }, active)
        }
      />
    )
  }

  const editBatchProxy = () => {
    if (guard.current) return
    push(
      <ConnectionForm
        title={t('batchProxyTitle')}
        defaultPort={lastPort}
        save={(v, active) => mutateBatchProxy('set', v.port, active)}
      />
    )
  }

  const sources = (row: ProxyRow) => {
    if (row.status === 'ready') {
      push(<Detail navigationTitle={t('sourceTitle', { tool: getProxyToolLabel(row.tool) })} markdown={sourceMarkdown(row)} />)
    }
  }

  const q = query.trim().toLowerCase()
  const showHosts = category === 'all' || category === 'hosts'
  const showProxy = category === 'all' || category === 'proxy'
  const showTunnels = category === 'all' || category === 'tunnels'
  const showBackups = category === 'backups'

  const allHosts = snapshot?.ssh.hosts ?? []
  const sortedHosts = [...allHosts].sort((a, b) => {
    const aPinned = pinnedAliases.includes(a.alias) ? 0 : 1
    const bPinned = pinnedAliases.includes(b.alias) ? 0 : 1
    if (aPinned !== bPinned) return aPinned - bPinned
    return a.alias.localeCompare(b.alias)
  })
  const hosts = showHosts
    ? sortedHosts.filter(h =>
        `${h.alias} ${h.hostName || ''} ${h.user || ''} ${h.proxyJump || ''}`.toLowerCase().includes(q)
      )
    : []

  const proxies = showProxy
    ? (snapshot?.proxies ?? []).filter(
        p =>
          p.tool.includes(q) ||
          getProxyToolLabel(p.tool).toLowerCase().includes(q) ||
          (p.status === 'ready' && p.values.some(v => v.value.toLowerCase().includes(q)))
      )
    : []

  const activeProxyCount = (snapshot?.proxies ?? []).filter(p => p.status === 'ready' && p.values.length > 0).length
  const readyProxyCount = (snapshot?.proxies ?? []).filter(p => p.status === 'ready').length

  const configForwards = showTunnels
    ? allHosts.flatMap(h =>
        h.localForwards.map((spec, idx) => ({
          id: `cfgfwd:${h.alias}:${idx}`,
          alias: h.alias,
          spec,
          parsed: parseLocalForward(spec)
        }))
      ).filter(item => `${item.alias} ${item.spec}`.toLowerCase().includes(q))
    : []

  const filteredPresets = showTunnels
    ? presets.filter(p => `${p.name} ${p.alias} ${p.localPort} ${p.remoteHost || ''}`.toLowerCase().includes(q))
    : []

  const backups = showBackups
    ? (snapshot?.backups ?? []).filter(b => `${b.summary} ${b.createdAt} ${b.tool}`.toLowerCase().includes(q))
    : []

  const notices = snapshot ? [snapshot.ssh.error, ...snapshot.ssh.warnings, snapshot.backupError].filter(Boolean).join('；') : ''
  const showBatchProxyItem =
    Boolean(snapshot) &&
    showProxy &&
    readyProxyCount > 0 &&
    (!q || `${t('batchProxyItemTitle')} git npm proxy ${lastPort}`.toLowerCase().includes(q))
  const showTerminalProxyItem =
    Boolean(snapshot) &&
    showProxy &&
    (!q || `${t('newTerminalProxy')} terminal proxy ${lastPort}`.toLowerCase().includes(q))

  const hasAnyProxyItems = proxies.length > 0 || showBatchProxyItem || showTerminalProxyItem
  const hasAnyTunnelItems = configForwards.length > 0 || filteredPresets.length > 0
  const hasAnyBackupItems = Boolean(recoveryPath) || backups.length > 0

  const renderHostDetail = (h: SshHost) => (
    <Detail
      markdown={buildHostDetailMarkdown(h, windows)}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.Label title={t('metaHostName')} text={h.hostName || t('conditionalHostFallback')} />
          <Detail.Metadata.Label title={t('metaUser')} text={h.user || t('metaUnset')} />
          <Detail.Metadata.Label title={t('metaPort')} text={h.port ? String(h.port) : t('metaDefaultPort')} />
          <Detail.Metadata.Label
            title={t('metaIdentity')}
            text={h.identityFiles.length ? h.identityFiles.join(', ') : t('metaUnset')}
          />
          <Detail.Metadata.Label title={t('metaProxyJump')} text={h.proxyJump || t('metaNone')} />
          <Detail.Metadata.Label
            title={t('metaLocalForward')}
            text={h.localForwards.length ? t('metaLocalForwardCount', { count: h.localForwards.length }) : t('metaNone')}
          />
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label
            title={t('metaParseStatus')}
            text={h.previewComplete ? t('metaComplete') : t('metaPartial')}
          />
          <Detail.Metadata.Label
            title={t('metaBackups')}
            text={t('metaBackupCount', { count: snapshot?.backups.length ?? 0 })}
          />
        </Detail.Metadata>
      }
    />
  )

  const renderProxyDetail = (p: ProxyRow) => {
    const label = getProxyToolLabel(p.tool)
    const toolBackups = (snapshot?.backups ?? []).filter(b => b.tool === p.tool).length
    return (
      <Detail
        markdown={buildProxyDetailMarkdown(p, label)}
        metadata={
          <Detail.Metadata>
            <Detail.Metadata.Label title={t('metaTool')} text={label} />
            <Detail.Metadata.Label
              title={t('metaProxyStatus')}
              text={
                p.status === 'error'
                  ? t('proxyErrorBadge')
                  : p.values.length > 0
                    ? t('proxyActiveBadge')
                    : t('proxyUnsetBadge')
              }
            />
            {p.status === 'ready' && (
              <Detail.Metadata.Label
                title={t('metaFileExists')}
                text={p.exists ? t('metaExists') : t('metaNotCreated')}
              />
            )}
            {p.status === 'ready' && (
              <Detail.Metadata.Label title={t('metaValueCount')} text={String(p.values.length)} />
            )}
            <Detail.Metadata.Separator />
            <Detail.Metadata.Label title={t('metaBackups')} text={t('metaBackupCount', { count: toolBackups })} />
          </Detail.Metadata>
        }
      />
    )
  }

  return (
    <List
      navigationTitle={t('navTitle')}
      isShowingDetail={true}
      isLoading={busy}
      searchText={query}
      onSearchTextChange={setQuery}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchBarAccessory={
        <List.Dropdown
          value={category}
          onChange={v => setCategory(v as ViewCategory)}
          tooltip={t('viewDropdownTooltip')}
        >
          <List.Dropdown.Item value="all" title={t('catAll')} />
          <List.Dropdown.Item value="hosts" title={t('catHosts')} />
          <List.Dropdown.Item value="proxy" title={t('catProxy')} />
          <List.Dropdown.Item value="tunnels" title={t('catTunnels')} />
          <List.Dropdown.Item value="backups" title={t('catBackups')} />
        </List.Dropdown>
      }
      filterBar={{
        summaryText:
          error ||
          notices ||
          (busy
            ? t('readingOrVerifying')
            : snapshot
              ? t('summaryHosts', {
                  count: snapshot.ssh.hosts.length,
                  activeProxies: activeProxyCount,
                  backups: snapshot.backups.length
                })
              : t('notReadYet')),
        actions: busy
          ? [{ id: 'refresh', title: t('cancelOp'), onAction: () => void stop() }]
          : [
              { id: 'new-host', title: t('newHostAction'), icon: Icon.Plus, onAction: () => openNewHostForm() },
              { id: 'refresh', title: t('refresh'), icon: Icon.ArrowClockwise, onAction: () => void run(reload) }
            ]
      }}
      actions={
        <ActionPanel>
          <Action title={t('newHostConfig')} icon={Icon.Plus} onAction={() => openNewHostForm()} />
          <Action title={t('reread')} icon={Icon.ArrowClockwise} onAction={async () => { await run(reload) }} />
        </ActionPanel>
      }
    >
      {!snapshot && (
        <List.Item
          id="unread"
          icon={Icon.Document}
          title={error ? t('readIncompleteTitle') : t('readingConfigTitle')}
          subtitle={error || t('readingConfigSubtitle')}
          detail={<Detail markdown={error || t('readingConfigSubtitle')} />}
          actions={
            <ActionPanel>
              <Action title={t('reread')} onAction={async () => { await run(reload) }} />
            </ActionPanel>
          }
        />
      )}

      {snapshot && showHosts && hosts.length > 0 && (
        <List.Section title={t('sectionHosts')} subtitle={configPath}>
          {hosts.map(h => {
            const pinned = pinnedAliases.includes(h.alias)
            const firstForward = h.localForwards.map(parseLocalForward).find(f => f !== null) ?? null
            const accessories: Array<{ tag?: string; text?: string }> = []
            if (pinned) accessories.push({ tag: t('pinnedBadge') })
            if (h.proxyJump) accessories.push({ tag: t('jumpBadge') })
            if (!h.previewComplete) accessories.push({ text: t('hasConditionBadge') })

            const hostSubtitle = h.proxyJump
              ? `via ${h.proxyJump}${h.user ? ` · ${h.user}` : ''}`
              : `${h.hostName || t('conditionalHostFallback')}${h.port ? `:${h.port}` : ''}${h.user ? ` · ${h.user}` : ''}`

            return (
              <List.Item
                key={h.alias}
                id={`ssh:${h.alias}`}
                title={h.alias}
                icon={Icon.Terminal}
                subtitle={hostSubtitle}
                accessories={accessories}
                detail={renderHostDetail(h)}
                actions={
                  <ActionPanel>
                    <Action
                      title={featureCode === 'ssh-tunnel' ? t('createLocalTunnel') : t('connectInTerminal')}
                      icon={Icon.Terminal}
                      onAction={async () => {
                        if (featureCode === 'ssh-tunnel') openTunnelForm(h)
                        else await connect(h)
                      }}
                    />
                    <Action
                      title={featureCode === 'ssh-tunnel' ? t('connectInTerminal') : t('createLocalTunnel')}
                      icon={Icon.Globe}
                      onAction={async () => {
                        if (featureCode === 'ssh-tunnel') await connect(h)
                        else openTunnelForm(h)
                      }}
                    />
                    <Action.CopyToClipboard
                      title={t('copyConnectCmd')}
                      content={buildConnectCommand(h.alias, windows)}
                    />
                    {firstForward && (
                      <Action
                        title={t('startConfigForward', { spec: firstForward.raw })}
                        icon={Icon.ArrowRight}
                        onAction={async () => {
                          await startLocalForward(
                            h.alias,
                            firstForward.localPort,
                            firstForward.remoteHost,
                            firstForward.remotePort
                          )
                        }}
                      />
                    )}
                    <Action
                      title={pinned ? t('unpinHost') : t('pinHost')}
                      icon={Icon.Pin}
                      shortcut={{ modifiers: ['ctrl'], key: 'p' }}
                      onAction={async () => {
                        await togglePin(h.alias)
                      }}
                    />
                    <Action
                      title={t('editHostConfig')}
                      icon={Icon.Pencil}
                      shortcut={{ modifiers: ['ctrl'], key: 'e' }}
                      onAction={() => openNewHostForm(h)}
                    />
                    <Action
                      title={t('newHostConfig')}
                      icon={Icon.Plus}
                      shortcut={{ modifiers: ['ctrl'], key: 'n' }}
                      onAction={() => openNewHostForm()}
                    />
                  </ActionPanel>
                }
              />
            )
          })}
        </List.Section>
      )}

      {snapshot && showProxy && hasAnyProxyItems && (
        <List.Section title={t('sectionProxies')}>
          {proxies.map(p => {
            const toolLabel = getProxyToolLabel(p.tool)
            const badge =
              p.status === 'error'
                ? t('proxyErrorBadge')
                : p.values.length > 0
                  ? t('proxyActiveBadge')
                  : t('proxyUnsetBadge')
            return (
              <List.Item
                key={p.tool}
                id={`proxy:${p.tool}`}
                title={t('toolProxyTitle', { tool: toolLabel })}
                icon={Icon.Globe}
                subtitle={
                  p.status === 'error'
                    ? p.error
                    : p.values.length
                      ? p.values.map(v => `${v.key}: ${v.value}`).join(' · ')
                      : p.exists
                        ? t('proxyUnsetExists', { file: fileName(p.location) })
                        : t('proxyUnsetMissing', { file: fileName(p.location) })
                }
                accessories={[{ tag: badge }]}
                detail={renderProxyDetail(p)}
                actions={
                  <ActionPanel>
                    {p.status === 'error' && (
                      <Action title={t('reread')} onAction={async () => { await run(reload) }} />
                    )}
                    {p.status === 'ready' && (
                      <Action title={t('setLocalProxyPort')} onAction={() => editProxy(p.tool)} />
                    )}
                    {p.status === 'ready' && p.values.length > 0 && (
                      <Action
                        title={t('clearProxyInFile')}
                        onAction={async () => {
                          await mutate(p.tool, { kind: 'clear' })
                        }}
                      />
                    )}
                    {p.status === 'ready' && (
                      <Action title={t('viewConfigSource')} onAction={() => sources(p)} />
                    )}
                  </ActionPanel>
                }
              />
            )
          })}

          {showBatchProxyItem && (
            <List.Item
              id="proxy:batch"
              title={t('batchProxyItemTitle')}
              subtitle={
                activeProxyCount > 0
                  ? t('batchProxyActiveSubtitle', { active: activeProxyCount, port: lastPort })
                  : t('batchProxyIdleSubtitle', { port: lastPort })
              }
              icon={Icon.Gear}
              accessories={[{ tag: activeProxyCount > 0 ? t('proxyActiveBadge') : t('proxyUnsetBadge') }]}
              detail={
                <Detail
                  markdown={buildBatchProxyDetailMarkdown(snapshot.proxies, lastPort)}
                  metadata={
                    <Detail.Metadata>
                      <Detail.Metadata.Label
                        title={t('metaProxyStatus')}
                        text={`${activeProxyCount}/2`}
                      />
                      <Detail.Metadata.Label title={t('metaPort')} text={String(lastPort)} />
                      <Detail.Metadata.Label
                        title={t('metaBackups')}
                        text={t('metaBackupCount', { count: snapshot.backups.length })}
                      />
                    </Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  {activeProxyCount > 0 ? (
                    <Action
                      title={t('batchClearProxy')}
                      onAction={async () => {
                        await mutateBatchProxy('clear')
                      }}
                    />
                  ) : (
                    <Action
                      title={t('batchEnableProxy', { port: lastPort })}
                      onAction={async () => {
                        await mutateBatchProxy('set', lastPort)
                      }}
                    />
                  )}
                  <Action title={t('batchEditPort')} onAction={() => editBatchProxy()} />
                  {activeProxyCount > 0 && activeProxyCount < readyProxyCount && (
                    <Action
                      title={t('batchEnableProxy', { port: lastPort })}
                      onAction={async () => {
                        await mutateBatchProxy('set', lastPort)
                      }}
                    />
                  )}
                </ActionPanel>
              }
            />
          )}

          {showTerminalProxyItem && (
            <List.Item
              id="terminal-proxy"
              title={t('newTerminalProxy')}
              subtitle={t('terminalProxySubtitle')}
              icon={Icon.Terminal}
              detail={
                <Detail
                  markdown={buildTerminalProxyDetailMarkdown(lastPort, windows)}
                  metadata={
                    <Detail.Metadata>
                      <Detail.Metadata.Label title={t('metaPort')} text={String(lastPort)} />
                    </Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action title={t('openTerminalWithProxy')} onAction={() => editProxy()} />
                  <Action
                    title={t('openTerminalWithLastPort', { port: lastPort })}
                    onAction={async () => {
                      await terminal({ action: 'terminal-proxy', port: lastPort })
                    }}
                  />
                </ActionPanel>
              }
            />
          )}
        </List.Section>
      )}

      {snapshot && showTunnels && hasAnyTunnelItems && (
        <List.Section title={t('sectionTunnels')}>
          {configForwards.map(item => {
            const p = item.parsed
            const cmd = p
              ? buildLocalTunnelCommand(item.alias, p.localPort, p.remoteHost, p.remotePort, windows)
              : buildConnectCommand(item.alias, windows)
            return (
              <List.Item
                key={item.id}
                id={item.id}
                title={`${item.alias} · ${item.spec}`}
                subtitle={t('sectionConfigForwards')}
                icon={Icon.ArrowRight}
                accessories={[{ tag: t('configForwardBadge') }]}
                detail={
                  <Detail
                    markdown={
                      p
                        ? buildTunnelDetailMarkdown(item.alias, 'local', p.localPort, p.remoteHost, p.remotePort, windows)
                        : `### ${t('detailTunnelCmdTitle')}\n\n\`\`\`bash\n${cmd}\n\`\`\``
                    }
                    metadata={
                      <Detail.Metadata>
                        <Detail.Metadata.Label title={t('metaHostAlias')} text={item.alias} />
                        <Detail.Metadata.Label title={t('metaForwardMode')} text={t('presetLocalBadge')} />
                        <Detail.Metadata.Label
                          title={t('metaListenAddr')}
                          text={p ? `127.0.0.1:${p.localPort}` : item.spec}
                        />
                        {p && (
                          <Detail.Metadata.Label
                            title={t('metaRemoteTarget')}
                            text={`${p.remoteHost}:${p.remotePort}`}
                          />
                        )}
                      </Detail.Metadata>
                    }
                  />
                }
                actions={
                  <ActionPanel>
                    {p && (
                      <Action
                        title={t('startPresetTunnel')}
                        icon={Icon.Terminal}
                        onAction={async () => {
                          await startLocalForward(item.alias, p.localPort, p.remoteHost, p.remotePort)
                        }}
                      />
                    )}
                    <Action.CopyToClipboard title={t('copyTunnelCmd')} content={cmd} />
                  </ActionPanel>
                }
              />
            )
          })}

          {filteredPresets.map(preset => {
            const isLocal = preset.mode === 'local' && Boolean(preset.remoteHost) && Boolean(preset.remotePort)
            const cmd = isLocal
              ? buildLocalTunnelCommand(preset.alias, preset.localPort, preset.remoteHost!, preset.remotePort!, windows)
              : buildDynamicSocksCommand(preset.alias, preset.localPort, windows)
            return (
              <List.Item
                key={preset.id}
                id={`preset:${preset.id}`}
                title={preset.name}
                subtitle={
                  isLocal
                    ? `${preset.alias} · 127.0.0.1:${preset.localPort} -> ${preset.remoteHost}:${preset.remotePort}`
                    : `${preset.alias} · SOCKS5 127.0.0.1:${preset.localPort}`
                }
                icon={Icon.Terminal}
                accessories={[{ tag: isLocal ? t('presetLocalBadge') : t('presetDynamicBadge') }]}
                detail={
                  <Detail
                    markdown={buildTunnelDetailMarkdown(
                      preset.alias,
                      preset.mode,
                      preset.localPort,
                      preset.remoteHost,
                      preset.remotePort,
                      windows
                    )}
                    metadata={
                      <Detail.Metadata>
                        <Detail.Metadata.Label title={t('metaHostAlias')} text={preset.alias} />
                        <Detail.Metadata.Label
                          title={t('metaForwardMode')}
                          text={isLocal ? t('presetLocalBadge') : t('presetDynamicBadge')}
                        />
                        <Detail.Metadata.Label title={t('metaListenAddr')} text={`127.0.0.1:${preset.localPort}`} />
                        {isLocal && (
                          <Detail.Metadata.Label
                            title={t('metaRemoteTarget')}
                            text={`${preset.remoteHost}:${preset.remotePort}`}
                          />
                        )}
                      </Detail.Metadata>
                    }
                  />
                }
                actions={
                  <ActionPanel>
                    {isLocal ? (
                      <Action
                        title={t('startPresetTunnel')}
                        icon={Icon.Terminal}
                        onAction={async () => {
                          await startLocalForward(preset.alias, preset.localPort, preset.remoteHost!, preset.remotePort!)
                        }}
                      />
                    ) : (
                      <Action
                        title={t('copyDynamicTunnelCmd')}
                        icon={Icon.Clipboard}
                        onAction={async () => {
                          await Clipboard.copy(cmd)
                          if (alive.current) {
                            await showToast(Toast.Style.Success, t('dynamicCopiedTitle'), t('dynamicCopiedMsg'))
                          }
                        }}
                      />
                    )}
                    <Action.CopyToClipboard title={t('copyTunnelCmd')} content={cmd} />
                    <Action
                      title={t('deletePresetAction')}
                      style={Action.Style.Destructive}
                      icon={Icon.Trash}
                      onAction={async () => {
                        await removePreset(preset.id)
                      }}
                    />
                  </ActionPanel>
                }
              />
            )
          })}
        </List.Section>
      )}

      {snapshot && showHosts && hosts.length === 0 && category === 'all' && (
        <List.Section title={t('sectionHosts')} subtitle={configPath}>
          <List.Item
            id="hosts-empty"
            icon={Icon.Terminal}
            title={
              snapshot.ssh.status === 'error'
                ? t('sshReadFailedTitle')
                : q
                  ? t('sshNoMatchTitle')
                  : t('sshEmptyGuideTitle')
            }
            subtitle={
              snapshot.ssh.status === 'error'
                ? resolveErrorMessage(snapshot.ssh, t('sshEmptySubtitle', { path: configPath }))
                : q
                  ? t('sshEmptySubtitle', { path: configPath })
                  : t('sshEmptyGuideSubtitle', { path: configPath })
            }
            detail={
              <Detail
                markdown={
                  snapshot.ssh.status === 'error'
                    ? resolveErrorMessage(snapshot.ssh, t('sshEmptySubtitle', { path: configPath }))
                    : `${t('sshEmptySubtitle', { path: configPath })}\n\n${t('hostFormReadonlyNotice', { path: configPath })}`
                }
              />
            }
            actions={
              <ActionPanel>
                {q ? (
                  <Action title={t('clearSearch')} onAction={() => setQuery('')} />
                ) : snapshot.ssh.status === 'error' ? (
                  <Action title={t('reread')} onAction={async () => { await run(reload) }} />
                ) : (
                  <Action title={t('newHostConfig')} icon={Icon.Plus} onAction={() => openNewHostForm()} />
                )}
                {!q && snapshot.ssh.status !== 'error' && (
                  <Action title={t('reread')} onAction={async () => { await run(reload) }} />
                )}
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {snapshot && category === 'hosts' && hosts.length === 0 && (
        <List.EmptyView
          icon={Icon.Terminal}
          title={
            snapshot.ssh.status === 'error'
              ? t('sshReadFailedTitle')
              : q
                ? t('sshNoMatchTitle')
                : t('sshNoAliasTitle')
          }
          description={
            snapshot.ssh.status === 'error'
              ? resolveErrorMessage(snapshot.ssh, t('sshEmptySubtitle', { path: configPath }))
              : t('sshEmptySubtitle', { path: configPath })
          }
        />
      )}

      {snapshot && category === 'tunnels' && !hasAnyTunnelItems && (
        <List.EmptyView
          icon={Icon.ArrowRight}
          title={t('noTunnelsTitle')}
          description={t('noTunnelsDesc')}
        />
      )}

      {showBackups && hasAnyBackupItems && (
        <List.Section title={t('sectionBackups')}>
          {recoveryPath && (
            <List.Item
              id="retained-original"
              title={t('retainedOriginalTitle')}
              subtitle={recoveryPath}
              icon={Icon.Document}
              detail={<Detail markdown={`### ${t('retainedOriginalTitle')}\n\n\`${recoveryPath.replace(/`/g, '')}\``} />}
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard title={t('copyOriginalLocation')} content={recoveryPath} />
                </ActionPanel>
              }
            />
          )}
          {backups.map(b => (
            <List.Item
              key={b.id}
              id={`backup:${b.id}`}
              title={b.summary}
              subtitle={b.createdAt}
              icon={Icon.Document}
              accessories={[{ tag: getProxyToolLabel(b.tool) }]}
              detail={
                <Detail
                  markdown={buildBackupDetailMarkdown(b)}
                  metadata={
                    <Detail.Metadata>
                      <Detail.Metadata.Label title={t('metaTool')} text={getProxyToolLabel(b.tool)} />
                      <Detail.Metadata.Label title={t('metaCreatedAt')} text={b.createdAt} />
                    </Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action
                    title={t('previewRestore')}
                    onAction={async () => {
                      await mutate(b.tool, { kind: 'restore', backupId: b.id })
                    }}
                  />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}

      {showBackups && snapshot && !hasAnyBackupItems && (
        <List.EmptyView
          icon={Icon.Document}
          title={snapshot.backupError ? t('backupReadIncomplete') : t('noMatchingBackups')}
          description={snapshot.backupError || t('backupHint')}
        />
      )}
    </List>
  )
}
