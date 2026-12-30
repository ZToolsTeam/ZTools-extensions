import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  Color,
  Clipboard,
  showToast,
  ToastStyle,
  useState,
  useMemo,
  useRef,
  useEffect,
  useLocale,
  useNavigation,
} from '@ztools/declarative-ui'
import type { CodecMode, JwtVerificationResult, UrlQueryParamItem } from './types.js'
import { isRealElectronHost } from './native-ipc.js'
import { CodecInputForm } from './input-form.js'
import { JwtSignForm } from './sign-form.js'
import { JwtVerifyForm } from './verify-form.js'
import { UrlParamForm } from './url-param-form.js'
import {
  decodeJwtToken,
  verifyJwtHmac,
  parseAndInspectUrl,
  queryParamsToJson,
  rebuildUrlWithQueryParams,
  fencedBlock,
  displayError,
} from './jwt-url-service.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './jwt-url-service.js'

const DEFAULT_JWT_SAMPLE =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEwMjQiLCJuYW1lIjoiWlRvb2xzIERldmVsb3BlciIsInJvbGUiOiJhZG1pbiIsImlhdCI6MTczNTY4OTYwMCwiZXhwIjoxOTg4MTUwNDAwfQ.4f-8h_l7mN3vR2kX9pQ1wZ5yB6cT0dG8jL4sA2eF6uI'

const DEFAULT_URL_SAMPLE =
  'https://api.example.com/v1/oauth/callback?code=demo_42&scope=read%20write&redirect_uri=https%3A%2F%2Fapp.example.com%2Fdashboard%3Ftab%3Doverview#section'

function isLikelyJwtInput(text: string): boolean {
  const cleaned = text.trim().replace(/^Bearer\s+/i, '').trim()
  if (!cleaned || /\s/.test(cleaned)) return false
  const parts = cleaned.split('.')
  return parts.length === 3 && parts[0]!.length >= 4 && parts[1]!.length >= 2 && /^eyJ/.test(cleaned)
}

function isLikelyUrlInput(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || /\s/.test(trimmed)) return false
  return /^(?:https?:\/\/|\/\/)/i.test(trimmed) || (trimmed.includes('?') && trimmed.includes('='))
}

function formatClaimTimestamp(val: unknown): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > 1e11) return null
  const date = new Date(val * 1000)
  if (Number.isNaN(date.getTime())) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function getClaimSemanticLabel(key: string): string | null {
  switch (key) {
    case 'iss': return t('claimSemanticIss')
    case 'sub': return t('claimSemanticSub')
    case 'aud': return t('claimSemanticAud')
    case 'exp': return t('claimSemanticExp')
    case 'nbf': return t('claimSemanticNbf')
    case 'iat': return t('claimSemanticIat')
    case 'jti': return t('claimSemanticJti')
    case 'role': return t('claimSemanticRole')
    case 'scope': return t('claimSemanticScope')
    default: return null
  }
}

function escapeMarkdownCell(text: string, maxLen = 64): string {
  const flat = text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|')
  return flat.length > maxLen ? `${flat.slice(0, maxLen)}…` : flat
}

function buildUrlParamsTable(params: UrlQueryParamItem[]): string {
  const rows = params.map((p) => {
    const kind = p.isNestedUrl ? t('tagNestedUrl') : p.isJsonLike ? t('tagJsonPayload') : 'Query'
    return `| \`${escapeMarkdownCell(p.key, 32)}\` | ${escapeMarkdownCell(p.decodedValue, 64)} | ${kind} |`
  })
  return `${t('urlParamTableHeader')}\n${rows.join('\n')}`
}

function tryFormatJson(raw: string): string | null {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return null
  }
}

export function JwtUrlCodecCommand() {
  const locale = useLocale()
  const [mode, setMode] = useState<CodecMode>('jwt')
  const [rawInput, setRawInput] = useState<string>(isRealElectronHost() ? '' : DEFAULT_JWT_SAMPLE)
  const [filterQuery, setFilterQuery] = useState<string>('')
  const [parentUrlStack, setParentUrlStack] = useState<string[]>([])
  const [verifyMsgOverride, setVerifyMsgOverride] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(Date.now())
  const requestVersion = useRef(0)
  const { push } = useNavigation()
  const verifyMsg = verifyMsgOverride ?? t('verifyInitial')

  function updateInput(text: string, autoDetectMode = false) {
    requestVersion.current++
    const trimmed = text.trim()
    setRawInput(trimmed)
    setFilterQuery('')
    setVerifyMsgOverride(null)
    if (autoDetectMode && trimmed) {
      if (isLikelyJwtInput(trimmed)) {
        setMode('jwt')
        setParentUrlStack([])
      } else if (isLikelyUrlInput(trimmed)) {
        setMode('url')
      }
    }
  }

  function handleSearchTextChange(nextText: string) {
    const trimmed = nextText.trim()
    if (!trimmed) {
      if (filterQuery) {
        setFilterQuery('')
      } else {
        updateInput('')
      }
      return
    }
    if (isLikelyJwtInput(trimmed)) {
      updateInput(trimmed, true)
      return
    }
    if (isLikelyUrlInput(trimmed)) {
      updateInput(trimmed, true)
      return
    }
    if (!rawInput.trim()) {
      updateInput(trimmed)
      return
    }
    setFilterQuery(nextText)
  }

  useEffect(() => {
    setVerifyMsgOverride(null)
  }, [locale])

  useEffect(() => {
    if (mode !== 'jwt') return () => { requestVersion.current++ }
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => { clearInterval(timer); requestVersion.current++ }
  }, [mode])

  const jwtState = useMemo(() => {
    if (mode !== 'jwt') return null
    if (!rawInput.trim()) return { ok: false as const, empty: true as const, error: '' }
    try {
      const result = decodeJwtToken(rawInput, nowMs)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        empty: false as const,
        error: displayError(err instanceof Error ? err.message : String(err)),
      }
    }
  }, [mode, rawInput, nowMs, locale])

  const urlState = useMemo(() => {
    if (mode !== 'url') return null
    if (!rawInput.trim()) return { ok: false as const, empty: true as const, error: '' }
    try {
      const result = parseAndInspectUrl(rawInput)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        empty: false as const,
        error: displayError(err instanceof Error ? err.message : String(err)),
      }
    }
  }, [mode, rawInput, locale])

  const openEditInputForm = () => {
    push(
      <CodecInputForm
        initialValue={rawInput}
        mode={mode}
        onApply={(text) => {
          setParentUrlStack([])
          updateInput(text, true)
        }}
      />,
    )
  }

  const handleLoadFromClipboard = async (): Promise<void> => {
    const request = ++requestVersion.current
    try {
      const text = await Clipboard.readText()
      if (request !== requestVersion.current) return
      if (!text || !text.trim()) {
        await showToast({
          style: ToastStyle.Failure,
          title: t('toastClipboardEmpty'),
          message: t('toastClipboardEmptyMsg'),
        })
        return
      }
      const trimmed = text.trim()
      setParentUrlStack([])
      updateInput(trimmed, true)
      await showToast({
        style: ToastStyle.Success,
        title: t('toastLoadedFromClipboard'),
      })
    } catch (err) {
      if (request !== requestVersion.current) return
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastReadClipboardFailed'),
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const handleVerifyFromClipboardSecret = async (): Promise<void> => {
    const request = ++requestVersion.current
    setVerifyMsgOverride(t('verifyChecking'))
    try {
      const clipSecret = await Clipboard.readText()
      if (request !== requestVersion.current) return
      if (!clipSecret) {
        setVerifyMsgOverride(t('verifyMissingSecret'))
        await showToast({
          style: ToastStyle.Failure,
          title: t('toastMissingSecretTitle'),
          message: t('toastMissingSecretMsg'),
        })
        return
      }
      const res = await verifyJwtHmac(rawInput, clipSecret)
      if (request !== requestVersion.current) return
      setVerifyMsgOverride(res.verified ? t('verifyPassedStatus', { alg: res.algorithm }) : t('verifyFailedStatus', { reason: res.reason ?? '' }))
      await showToast({
        style: res.verified ? ToastStyle.Success : ToastStyle.Failure,
        title: res.verified ? t('toastVerifyPassedAlg', { alg: res.algorithm }) : t('toastVerifyFailedAlg', { alg: res.algorithm }),
        message: res.reason,
      })
    } catch (err) {
      if (request !== requestVersion.current) return
      setVerifyMsgOverride(t('verifyExceptionStatus'))
      await showToast({
        style: ToastStyle.Failure,
        title: t('toastVerifyException'),
        message: displayError(err instanceof Error ? err.message : String(err)),
      })
    }
  }

  const handleFormVerified = (res: JwtVerificationResult) => {
    setVerifyMsgOverride(
      res.verified
        ? t('verifyPassedStatus', { alg: res.algorithm })
        : t('verifyFailedStatus', { reason: res.reason ?? '' }),
    )
  }

  const openVerifyForm = () => {
    if (!jwtState?.ok) return
    push(
      <JwtVerifyForm
        rawToken={rawInput}
        algorithm={jwtState.result.algorithm}
        onVerified={handleFormVerified}
      />,
    )
  }

  const openSignForm = () => {
    push(
      <JwtSignForm
        initialPayload={jwtState?.ok ? JSON.stringify(jwtState.result.payload, null, 2) : '{}'}
        onCreated={(signed) => updateInput(signed)}
      />,
    )
  }

  const applyRebuiltQueryParams = async (
    nextParams: Array<{ key: string; value: string }>,
    toastTitle: string,
  ) => {
    if (!urlState?.ok) return
    const rebuilt = rebuildUrlWithQueryParams(urlState.result, nextParams)
    updateInput(rebuilt)
    await Clipboard.copy(rebuilt)
    await showToast({
      style: ToastStyle.Success,
      title: toastTitle,
    })
  }

  const openAddQueryParamForm = () => {
    if (!urlState?.ok) return
    const currentParams = urlState.result.queryParams.map((p) => ({ key: p.key, value: p.decodedValue }))
    push(
      <UrlParamForm
        onSave={async (key, value) => {
          await applyRebuiltQueryParams([...currentParams, { key, value }], t('toastQueryUpdated'))
        }}
      />,
    )
  }

  const openEditQueryParamForm = (idx: number, param: UrlQueryParamItem) => {
    if (!urlState?.ok) return
    const currentParams = urlState.result.queryParams.map((p) => ({ key: p.key, value: p.decodedValue }))
    push(
      <UrlParamForm
        isEdit={true}
        initialKey={param.key}
        initialValue={param.decodedValue}
        onSave={async (key, value) => {
          const next = currentParams.map((item, i) => (i === idx ? { key, value } : item))
          await applyRebuiltQueryParams(next, t('toastQueryUpdated'))
        }}
      />,
    )
  }

  const handleDeleteQueryParam = async (idx: number, key: string) => {
    if (!urlState?.ok) return
    const next = urlState.result.queryParams
      .filter((_, i) => i !== idx)
      .map((p) => ({ key: p.key, value: p.decodedValue }))
    await applyRebuiltQueryParams(next, t('toastQueryDeleted', { key }))
  }

  const handleInspectNestedUrl = async (nestedUrl: string) => {
    setParentUrlStack((prev) => [...prev, rawInput])
    updateInput(nestedUrl)
    await showToast({ style: ToastStyle.Success, title: t('toastNestedUrlOpened') })
  }

  const handleReturnParentUrl = async () => {
    if (!parentUrlStack.length) return
    const parent = parentUrlStack[parentUrlStack.length - 1]!
    setParentUrlStack((prev) => prev.slice(0, -1))
    updateInput(parent)
    await showToast({ style: ToastStyle.Success, title: t('toastReturnedParentUrl') })
  }

  const normalizedFilter = filterQuery.trim().toLowerCase()

  const filteredJwtClaims = useMemo(() => {
    if (!jwtState?.ok) return []
    const entries = Object.entries(jwtState.result.payload)
    if (!normalizedFilter) return entries
    return entries.filter(([k, v]) => {
      const semantic = getClaimSemanticLabel(k) ?? ''
      const valText = typeof v === 'object' ? JSON.stringify(v) : String(v)
      return `${k} ${semantic} ${valText}`.toLowerCase().includes(normalizedFilter)
    })
  }, [jwtState, normalizedFilter, locale])

  const filteredUrlParams = useMemo(() => {
    if (!urlState?.ok) return []
    const indexed = urlState.result.queryParams.map((param, idx) => ({ param, idx }))
    if (!normalizedFilter) return indexed
    return indexed.filter(({ param }) =>
      `${param.key} ${param.decodedValue} ${param.rawValue}`.toLowerCase().includes(normalizedFilter),
    )
  }, [urlState, normalizedFilter])

  const handleLoadSample = () => {
    setParentUrlStack([])
    updateInput(mode === 'jwt' ? DEFAULT_JWT_SAMPLE : DEFAULT_URL_SAMPLE)
  }

  const emptySection = (
    <List.Section title={t('emptySectionTitle')}>
      <List.Item
        id="empty"
        title={mode === 'jwt' ? t('emptyJwtTitle') : t('emptyUrlTitle')}
        subtitle={mode === 'jwt' ? t('emptyJwtSub') : t('emptyUrlSub')}
        icon={mode === 'jwt' ? Icon.Key : Icon.Globe}
        actions={
          <ActionPanel>
            <Action title={t('btnEditInput')} icon={Icon.Pencil} onAction={openEditInputForm} />
            <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={handleLoadFromClipboard} />
            <Action title={t('actionLoadSample')} icon={Icon.LightBulb} onAction={handleLoadSample} />
            {mode === 'jwt' && (
              <Action title={t('btnSignJwt')} icon={Icon.Key} onAction={openSignForm} />
            )}
          </ActionPanel>
        }
      />
    </List.Section>
  )
  const activeState = mode === 'jwt' ? jwtState : urlState
  const isEmpty = Boolean(activeState && !activeState.ok && activeState.empty)

  const summaryText = useMemo(() => {
    if (mode === 'jwt') {
      if (!jwtState?.ok) return t('summaryJwtEmpty')
      const total = Object.keys(jwtState.result.payload).length
      const filterHint = normalizedFilter ? t('summaryFilterHint', { matched: filteredJwtClaims.length }) : ''
      return t('summaryJwtTool', { count: total, filterHint })
    }
    if (!urlState?.ok) return t('summaryUrlEmpty')
    const total = urlState.result.queryParams.length
    const filterHint = normalizedFilter ? t('summaryFilterHint', { matched: filteredUrlParams.length }) : ''
    return t('summaryUrlTool', { count: total, filterHint })
  }, [mode, jwtState, urlState, normalizedFilter, filteredJwtClaims.length, filteredUrlParams.length, locale])

  const filterBarActions = [
    { id: 'edit-input', title: t('btnEditInput'), onAction: openEditInputForm },
    { id: 'read-clipboard', title: t('btnReadClipboard'), onAction: handleLoadFromClipboard },
  ]

  return (
    <List
      isShowingDetail={!isEmpty}
      searchBarPlaceholder={t('searchPlaceholder')}
      searchText={filterQuery}
      onSearchTextChange={handleSearchTextChange}
      filterBar={{
        summaryText,
        actions: filterBarActions,
      }}
      searchBarAccessory={
        <List.Dropdown
          tooltip={t('dropdownTooltip')}
          value={mode}
          onChange={(val: string) => {
            requestVersion.current++
            setMode(val as CodecMode)
            setFilterQuery('')
            setVerifyMsgOverride(t('verifySimple'))
          }}
        >
          <List.Dropdown.Item title={t('modeJwtTitle')} value="jwt" />
          <List.Dropdown.Item title={t('modeUrlTitle')} value="url" />
        </List.Dropdown>
      }
    >
      {isEmpty && emptySection}

      {mode === 'jwt' && jwtState && !jwtState.ok && !jwtState.empty && (
        <List.Section title={t('jwtErrSecTitle')}>
          <List.Item
            id="jwt-error"
            title={t('jwtErrItemTitle')}
            subtitle={jwtState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: { value: t('jwtErrTag'), color: Color.Red } }]}
            detail={
              <List.Item.Detail
                markdown={t('jwtErrDetailMd', { block: fencedBlock(jwtState.error) })}
              />
            }
            actions={
              <ActionPanel>
                <Action title={t('btnEditInput')} icon={Icon.Pencil} onAction={openEditInputForm} />
                <Action
                  title={t('actionLoadTokenFromClipboard')}
                  icon={Icon.Clipboard}
                  onAction={handleLoadFromClipboard}
                />
                <Action title={t('btnSignJwt')} icon={Icon.Key} onAction={openSignForm} />
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {mode === 'jwt' && jwtState && jwtState.ok && (
        <List.Section title={t('jwtSecTitle')}>
          {!normalizedFilter && (
            <List.Item
              id="jwt-overview"
              title={t('jwtOverviewTitle', { alg: jwtState.result.algorithm, count: Object.keys(jwtState.result.payload).length })}
              subtitle={jwtState.result.expiryCountdownText}
              icon={Icon.Key}
              accessories={[
                jwtState.result.timeStatusWarning
                  ? { tag: { value: jwtState.result.timeStatus, color: Color.Red } }
                  : { tag: jwtState.result.timeStatus },
              ]}
              detail={
                <List.Item.Detail
                  markdown={`### Payload JSON\n${fencedBlock(JSON.stringify(jwtState.result.payload, null, 2), 'json')}\n\n### Header JSON\n${fencedBlock(JSON.stringify(jwtState.result.header, null, 2), 'json')}`}
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label
                        title={t('metaAlgTitle')}
                        text={jwtState.result.algorithm}
                      />
                      <List.Item.Detail.Metadata.Label
                        title={t('metaIatTitle')}
                        text={jwtState.result.issuedAtText || t('metaUndeclared')}
                      />
                      <List.Item.Detail.Metadata.Label
                        title={t('metaNbfTitle')}
                        text={jwtState.result.notBeforeText || t('metaUndeclared')}
                      />
                      <List.Item.Detail.Metadata.Label
                        title={t('metaExpTitle')}
                        text={jwtState.result.expiresAtText || t('metaUndeclared')}
                      />
                      <List.Item.Detail.Metadata.Separator />
                      <List.Item.Detail.Metadata.Label
                        title={t('metaLifecycleTitle')}
                        text={jwtState.result.expiryCountdownText}
                      />
                      <List.Item.Detail.Metadata.Label title={t('metaVerifyTitle')} text={verifyMsg} />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard
                    title={t('actionCopyPayload')}
                    content={JSON.stringify(jwtState.result.payload, null, 2)}
                  />
                  <Action.CopyToClipboard
                    title={t('actionCopyHeader')}
                    content={JSON.stringify(jwtState.result.header, null, 2)}
                  />
                  <Action
                    title={t('actionVerifyWithForm')}
                    icon={Icon.Key}
                    onAction={openVerifyForm}
                  />
                  <Action
                    title={t('actionVerifyClipboard')}
                    icon={Icon.Shield}
                    onAction={handleVerifyFromClipboardSecret}
                  />
                  <Action
                    title={t('btnEditInput')}
                    icon={Icon.Pencil}
                    onAction={openEditInputForm}
                  />
                  <Action
                    title={t('actionReloadToken')}
                    icon={Icon.Clipboard}
                    onAction={handleLoadFromClipboard}
                  />
                  <Action title={t('btnSignJwt')} icon={Icon.Key} onAction={openSignForm} />
                </ActionPanel>
              }
            />
          )}
          {filteredJwtClaims.map(([claimKey, claimVal]) => {
            const isTimeClaim = claimKey === 'exp' || claimKey === 'iat' || claimKey === 'nbf' || claimKey === 'auth_time'
            const formattedTime = isTimeClaim ? formatClaimTimestamp(claimVal) : null
            const semantic = getClaimSemanticLabel(claimKey)
            const rawStr = typeof claimVal === 'object' ? JSON.stringify(claimVal) : String(claimVal)
            const subtitle = formattedTime
              ? claimKey === 'exp'
                ? `${formattedTime} · ${jwtState.result.expiryCountdownText}`
                : formattedTime
              : rawStr
            const extraLines: string[] = []
            if (semantic) extraLines.push(`- **${semantic}**`)
            if (formattedTime) extraLines.push(`- ${t('claimTimeExplain', { time: formattedTime, raw: rawStr })}`)
            if (claimKey === 'exp') extraLines.push(`- **${t('metaLifecycleTitle')}**：${jwtState.result.expiryCountdownText}`)
            const detailMd = extraLines.length > 0
              ? t('claimDetailWithMetaMd', {
                  keyBlock: fencedBlock(claimKey),
                  extra: extraLines.join('\n'),
                  valBlock: fencedBlock(JSON.stringify(claimVal, null, 2), 'json'),
                })
              : t('claimDetailMd', {
                  keyBlock: fencedBlock(claimKey),
                  valBlock: fencedBlock(JSON.stringify(claimVal, null, 2), 'json'),
                })
            return (
              <List.Item
                key={claimKey}
                id={`claim-${claimKey}`}
                title={claimKey}
                subtitle={subtitle}
                icon={Icon.Code}
                accessories={[
                  claimKey === 'exp' && jwtState.result.timeStatusWarning
                    ? { tag: { value: jwtState.result.timeStatus, color: Color.Red } }
                    : formattedTime
                      ? { tag: 'Time' }
                      : { tag: typeof claimVal },
                ]}
                detail={<List.Item.Detail markdown={detailMd} />}
                actions={
                  <ActionPanel>
                    <Action.CopyToClipboard
                      title={t('actionCopyClaim', { key: claimKey })}
                      content={rawStr}
                    />
                    <Action title={t('btnEditInput')} icon={Icon.Pencil} onAction={openEditInputForm} />
                  </ActionPanel>
                }
              />
            )
          })}
          {normalizedFilter && filteredJwtClaims.length === 0 && (
            <List.Item
              id="jwt-filter-empty"
              title={t('filterNoMatchTitle')}
              subtitle={t('filterNoMatchSub', { query: filterQuery })}
              icon={Icon.MagnifyingGlass}
              actions={
                <ActionPanel>
                  <Action title={t('actionClearFilter')} onAction={() => setFilterQuery('')} />
                </ActionPanel>
              }
            />
          )}
        </List.Section>
      )}

      {mode === 'url' && urlState && !urlState.ok && !urlState.empty && (
        <List.Section title={t('urlErrSecTitle')}>
          <List.Item
            id="url-error"
            title={t('urlErrItemTitle')}
            subtitle={urlState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: { value: t('urlErrTag'), color: Color.Red } }]}
            detail={<List.Item.Detail markdown={t('urlErrDetailMd', { block: fencedBlock(urlState.error) })} />}
            actions={
              <ActionPanel>
                <Action title={t('btnEditInput')} icon={Icon.Pencil} onAction={openEditInputForm} />
                <Action title={t('actionReadClipboard')} icon={Icon.Clipboard} onAction={handleLoadFromClipboard} />
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {mode === 'url' && urlState && urlState.ok && (
        <List.Section title={t('urlSecTitle', { count: urlState.result.queryParams.length })}>
          {!normalizedFilter && (
            <List.Item
              id="url-overview"
              title={urlState.result.host !== '-' ? `${urlState.result.host}${urlState.result.pathname}` : t('urlQueryCollectionTitle')}
              subtitle={urlState.result.decodedFullUrl}
              icon={Icon.Globe}
              accessories={[{ tag: urlState.result.protocol.toUpperCase() }]}
              detail={
                <List.Item.Detail
                  markdown={
                    urlState.result.queryParams.length > 0
                      ? t('urlOverviewWithTableMd', {
                          decodedBlock: fencedBlock(urlState.result.decodedFullUrl),
                          count: urlState.result.queryParams.length,
                          table: buildUrlParamsTable(urlState.result.queryParams),
                          jsonBlock: fencedBlock(queryParamsToJson(urlState.result.queryParams), 'json'),
                        })
                      : t('urlOverviewNoParamsMd', {
                          decodedBlock: fencedBlock(urlState.result.decodedFullUrl),
                        })
                  }
                  metadata={
                    <List.Item.Detail.Metadata>
                      <List.Item.Detail.Metadata.Label title={t('metaProtocol')} text={urlState.result.protocol} />
                      <List.Item.Detail.Metadata.Label title={t('metaHost')} text={urlState.result.host} />
                      <List.Item.Detail.Metadata.Label title={t('metaPort')} text={urlState.result.port} />
                      <List.Item.Detail.Metadata.Label title={t('metaPathname')} text={urlState.result.pathname} />
                      <List.Item.Detail.Metadata.Label title={t('metaHash')} text={urlState.result.hash || t('metaNone')} />
                    </List.Item.Detail.Metadata>
                  }
                />
              }
              actions={
                <ActionPanel>
                  <Action.CopyToClipboard
                    title={t('actionCopyEncodedUrl')}
                    content={urlState.result.encodedFullUrl}
                  />
                  <Action.CopyToClipboard
                    title={t('actionCopyQueryJson')}
                    content={queryParamsToJson(urlState.result.queryParams)}
                  />
                  <Action
                    title={t('actionAddQueryParam')}
                    icon={Icon.Plus}
                    onAction={openAddQueryParamForm}
                  />
                  <Action.CopyToClipboard title={t('actionCopyDecodedUrl')} content={urlState.result.decodedFullUrl} />
                  {parentUrlStack.length > 0 && (
                    <Action
                      title={t('actionReturnParentUrl')}
                      icon={Icon.ArrowLeft}
                      onAction={handleReturnParentUrl}
                    />
                  )}
                  <Action title={t('btnEditInput')} icon={Icon.Pencil} onAction={openEditInputForm} />
                </ActionPanel>
              }
            />
          )}
          {filteredUrlParams.map(({ param, idx }) => {
            const prettyJson = param.isJsonLike ? tryFormatJson(param.decodedValue) : null
            const baseDetail = t('paramDetailMd', {
              keyBlock: fencedBlock(param.key),
              valBlock: fencedBlock(param.decodedValue),
              rawBlock: fencedBlock(param.rawValue),
            })
            const fullDetail = prettyJson
              ? `${baseDetail}${t('paramJsonPrettySection', { jsonBlock: fencedBlock(prettyJson, 'json') })}`
              : baseDetail
            return (
              <List.Item
                key={`${param.key}-${idx}`}
                id={`param-${param.key}-${idx}`}
                title={param.key}
                subtitle={param.decodedValue}
                icon={Icon.Document}
                accessories={[
                  param.isNestedUrl
                    ? { tag: t('tagNestedUrl') }
                    : param.isJsonLike
                      ? { tag: t('tagJsonPayload') }
                      : { tag: 'Query' },
                ]}
                detail={<List.Item.Detail markdown={fullDetail} />}
                actions={
                  <ActionPanel>
                    <Action.CopyToClipboard title={t('actionCopyDecodedVal')} content={param.decodedValue} />
                    {param.isNestedUrl && (
                      <Action
                        title={t('actionInspectNestedUrl')}
                        icon={Icon.Globe}
                        onAction={() => handleInspectNestedUrl(param.decodedValue)}
                      />
                    )}
                    <Action
                      title={t('actionEditQueryParam')}
                      icon={Icon.Pencil}
                      onAction={() => openEditQueryParamForm(idx, param)}
                    />
                    <Action
                      title={t('actionDeleteQueryParam')}
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      onAction={() => handleDeleteQueryParam(idx, param.key)}
                    />
                    <Action
                      title={t('actionAddQueryParam')}
                      icon={Icon.Plus}
                      onAction={openAddQueryParamForm}
                    />
                    {parentUrlStack.length > 0 && (
                      <Action
                        title={t('actionReturnParentUrl')}
                        icon={Icon.ArrowLeft}
                        onAction={handleReturnParentUrl}
                      />
                    )}
                    <Action.CopyToClipboard
                      title={t('actionCopyRawPair')}
                      content={`${param.rawKey}=${param.rawValue}`}
                    />
                  </ActionPanel>
                }
              />
            )
          })}
          {normalizedFilter && filteredUrlParams.length === 0 && (
            <List.Item
              id="url-filter-empty"
              title={t('filterNoMatchTitle')}
              subtitle={t('filterNoMatchSub', { query: filterQuery })}
              icon={Icon.MagnifyingGlass}
              actions={
                <ActionPanel>
                  <Action title={t('actionClearFilter')} onAction={() => setFilterQuery('')} />
                </ActionPanel>
              }
            />
          )}
        </List.Section>
      )}
    </List>
  )
}

export default JwtUrlCodecCommand
