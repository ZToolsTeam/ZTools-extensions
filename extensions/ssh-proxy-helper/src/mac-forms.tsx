import React, { Action, ActionPanel, Clipboard, Detail, Form, Icon, Toast, showToast, useEffect, useLocale, useNavigation, useRef, useState } from '@ztools/declarative-ui'
import { t } from './i18n.js'
import { resolveErrorMessage } from './error-i18n.js'
import { cancelSsh, type SshHost } from './mac-service.js'
import {
  buildDynamicSocksCommand,
  parsePortNumber,
  sshConfigDisplayPath,
  validateAndFormatSshConfigBlock,
  validateRemoteHost,
  type SshHostDraft,
  type TunnelMode,
  type TunnelPreset
} from './ssh-helpers.js'

export interface ConnectionFormValues {
  mode: TunnelMode
  port: number
  remoteHost: string
  remotePort: number
  saveAsPreset: boolean
  presetName: string
}

export function ConnectionForm({
  title,
  tunnel = false,
  alias,
  windows = false,
  defaultPort = 7890,
  save,
  onSavePreset
}: {
  title: string
  tunnel?: boolean
  alias?: string
  windows?: boolean
  defaultPort?: number
  save: (values: ConnectionFormValues, alive: () => boolean) => Promise<boolean>
  onSavePreset?: (preset: Omit<TunnelPreset, 'id'>) => Promise<void>
}) {
  useLocale()
  const [mode, setMode] = useState<TunnelMode>('local')
  const [port, setPort] = useState(tunnel ? '' : String(defaultPort))
  const [remoteHost, setRemoteHost] = useState('localhost')
  const [remotePort, setRemotePort] = useState('')
  const [saveAsPreset, setSaveAsPreset] = useState(false)
  const [presetName, setPresetName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const guard = useRef(false)
  const { pop } = useNavigation()

  useEffect(() => () => {
    alive.current = false
    if (guard.current) void cancelSsh().catch(e => console.warn(t('warnFormCancelUnconfirmed'), e))
  }, [])

  const isDynamic = tunnel && mode === 'dynamic'

  const submit = async () => {
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError('')
    try {
      const local = parsePortNumber(port)
      const remote = tunnel && mode === 'local' ? parsePortNumber(remotePort) : 1
      const host = tunnel && mode === 'local' ? validateRemoteHost(remoteHost) : 'localhost'

      if (tunnel && saveAsPreset && alias && onSavePreset) {
        const defaultName = mode === 'local'
          ? `${alias} (-L ${local} -> ${host}:${remote})`
          : `${alias} (-D ${local})`
        await onSavePreset({
          name: presetName.trim() || defaultName,
          alias,
          mode,
          localPort: local,
          remoteHost: mode === 'local' ? host : undefined,
          remotePort: mode === 'local' ? remote : undefined
        })
      }

      if (isDynamic && alias) {
        const cmd = buildDynamicSocksCommand(alias, local, windows)
        await Clipboard.copy(cmd)
        if (alive.current) {
          await showToast(Toast.Style.Success, t('dynamicCopiedTitle'), t('dynamicCopiedMsg'))
          pop()
        }
        return
      }

      const ok = await save(
        {
          mode,
          port: local,
          remoteHost: host,
          remotePort: remote,
          saveAsPreset,
          presetName: presetName.trim()
        },
        () => alive.current
      )
      if (ok && alive.current) pop()
    } catch (e) {
      if (alive.current) setError(resolveErrorMessage(e, t('opFailed')))
    } finally {
      guard.current = false
      if (alive.current) setBusy(false)
    }
  }

  return (
    <Form
      navigationTitle={title}
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={
              !tunnel
                ? t('continueAction')
                : isDynamic
                  ? t('copyDynamicTunnelCmd')
                  : t('createTunnelInTerminal')
            }
            onSubmit={submit}
          />
        </ActionPanel>
      }
    >
      {tunnel && (
        <Form.Dropdown
          id="tunnelMode"
          title={t('tunnelModeLabel')}
          value={mode}
          onChange={v => setMode(v === 'dynamic' ? 'dynamic' : 'local')}
        >
          <Form.Dropdown.Item value="local" title={t('tunnelModeLocal')} />
          <Form.Dropdown.Item value="dynamic" title={t('tunnelModeDynamic')} />
        </Form.Dropdown>
      )}
      <Form.TextField
        id="localPort"
        title={tunnel ? t('localListenPort') : t('localHttpProxyPort')}
        value={port}
        onChange={setPort}
        placeholder={tunnel ? t('portExampleTunnel') : t('portExampleProxy')}
      />
      {tunnel && !isDynamic && (
        <Form.TextField
          id="remoteHost"
          title={t('remoteTargetHost')}
          value={remoteHost}
          onChange={setRemoteHost}
        />
      )}
      {tunnel && !isDynamic && (
        <Form.TextField
          id="remotePort"
          title={t('remoteTargetPort')}
          value={remotePort}
          onChange={setRemotePort}
          placeholder={t('remotePortExample')}
        />
      )}
      {tunnel && alias && onSavePreset && (
        <Form.Checkbox
          id="saveAsPreset"
          title={t('saveAsPresetLabel')}
          label={t('saveAsPresetCheckbox')}
          value={saveAsPreset}
          onChange={setSaveAsPreset}
        />
      )}
      {tunnel && alias && onSavePreset && saveAsPreset && (
        <Form.TextField
          id="presetName"
          title={t('presetNameLabel')}
          value={presetName}
          onChange={setPresetName}
          placeholder={t('presetNamePlaceholder')}
        />
      )}
      <Form.Description
        title={error ? t('incompleteLabel') : t('descriptionLabel')}
        text={error || (tunnel ? (isDynamic ? t('dynamicTunnelDesc') : t('tunnelDesc')) : t('proxyDesc'))}
      />
    </Form>
  )
}

function SshHostPreviewView({
  alias,
  configBlock,
  configPath,
  onDone
}: {
  alias: string
  configBlock: string
  configPath: string
  onDone: () => void
}) {
  useLocale()
  const { pop } = useNavigation()
  const markdown = [
    `### ${t('hostBlockPreviewTitle', { alias })}`,
    `\`\`\`sshconfig\n${configBlock}\n\`\`\``,
    t('hostFormReadonlyNotice', { path: configPath })
  ].join('\n\n')

  return (
    <Detail
      navigationTitle={t('hostBlockPreviewTitle', { alias })}
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard
            title={t('copyConfigBlockAgain')}
            content={configBlock}
            icon={Icon.Clipboard}
          />
          <Action
            title={t('backAndRefresh')}
            icon={Icon.ArrowClockwise}
            onAction={() => {
              pop()
              pop()
              onDone()
            }}
          />
        </ActionPanel>
      }
    />
  )
}

export function SshHostForm({
  initialHost,
  windows,
  onRefreshRequested
}: {
  initialHost?: SshHost
  windows: boolean
  onRefreshRequested: () => void
}) {
  useLocale()
  const [alias, setAlias] = useState(initialHost?.alias ?? '')
  const [hostName, setHostName] = useState(initialHost?.hostName ?? '')
  const [user, setUser] = useState(initialHost?.user ?? '')
  const [port, setPort] = useState(initialHost?.port ? String(initialHost.port) : '')
  const [identityFile, setIdentityFile] = useState(initialHost?.identityFiles?.[0] ?? '')
  const [proxyJump, setProxyJump] = useState(initialHost?.proxyJump ?? '')
  const [localForward, setLocalForward] = useState(initialHost?.localForwards?.[0] ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const guard = useRef(false)
  const { push } = useNavigation()

  useEffect(() => () => {
    alive.current = false
  }, [])

  const configPath = sshConfigDisplayPath(windows)
  const draft: SshHostDraft = { alias, hostName, user, port, identityFile, proxyJump, localForward }

  let livePreview = ''
  if (alias.trim()) {
    try {
      livePreview = `\`\`\`sshconfig\n${validateAndFormatSshConfigBlock(draft)}\n\`\`\``
    } catch {
      livePreview = ''
    }
  }

  const submit = async () => {
    if (guard.current) return
    guard.current = true
    setBusy(true)
    setError('')
    try {
      const configBlock = validateAndFormatSshConfigBlock(draft)
      await Clipboard.copy(configBlock)
      if (!alive.current) return
      await showToast(
        Toast.Style.Success,
        t('hostBlockCopiedTitle'),
        t('hostBlockCopiedMessage', { path: configPath })
      )
      push(
        <SshHostPreviewView
          alias={alias.trim()}
          configBlock={configBlock}
          configPath={configPath}
          onDone={onRefreshRequested}
        />
      )
    } catch (e) {
      if (alive.current) setError(resolveErrorMessage(e, t('opFailed')))
    } finally {
      guard.current = false
      if (alive.current) setBusy(false)
    }
  }

  return (
    <Form
      navigationTitle={
        initialHost
          ? t('hostFormEditTitle', { alias: initialHost.alias })
          : t('hostFormNewTitle')
      }
      isLoading={busy}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={t('hostFormSubmit')} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Description
        title={t('hostFormReadonlyTitle')}
        text={t('hostFormReadonlyNotice', { path: configPath })}
      />
      <Form.TextField
        id="alias"
        title={t('hostAliasLabel')}
        value={alias}
        onChange={setAlias}
        placeholder={t('hostAliasPlaceholder')}
      />
      <Form.TextField
        id="hostName"
        title={t('hostNameLabel')}
        value={hostName}
        onChange={setHostName}
        placeholder={t('hostNamePlaceholder')}
      />
      <Form.TextField
        id="user"
        title={t('hostUserLabel')}
        value={user}
        onChange={setUser}
        placeholder={t('hostUserPlaceholder')}
      />
      <Form.TextField
        id="port"
        title={t('hostPortLabel')}
        value={port}
        onChange={setPort}
        placeholder={t('hostPortPlaceholder')}
      />
      <Form.TextField
        id="identityFile"
        title={t('hostIdentityLabel')}
        value={identityFile}
        onChange={setIdentityFile}
        placeholder={t('hostIdentityPlaceholder')}
      />
      <Form.TextField
        id="proxyJump"
        title={t('hostProxyJumpLabel')}
        value={proxyJump}
        onChange={setProxyJump}
        placeholder={t('hostProxyJumpPlaceholder')}
      />
      <Form.TextField
        id="localForward"
        title={t('hostLocalForwardLabel')}
        value={localForward}
        onChange={setLocalForward}
        placeholder={t('hostLocalForwardPlaceholder')}
      />
      {(error || livePreview) && (
        <Form.Description
          title={error ? t('incompleteLabel') : t('hostFormLivePreviewTitle')}
          text={error || livePreview}
          markdown={!error && livePreview ? livePreview : undefined}
        />
      )}
    </Form>
  )
}
