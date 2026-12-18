import React, {
  List,
  ActionPanel,
  Action,
  Icon,
  Color,
  useState,
  useMemo,
  useRef,
  useLocale,
  getLocale
} from '@ztools/declarative-ui'
import type { CalcMode, ChmodRoleBreakdown, SubnetSplitCount } from './types.js'
import {
  calculateIpv4Cidr,
  splitIpv4Cidr,
  isIpMembershipQuery,
  checkIpInCidr,
  convertChmod,
  isUmaskQuery,
  calculateUmask
} from './chmod-cidr-service.js'
import { t } from './i18n.js'

export * from './types.js'
export * from './chmod-cidr-service.js'

const PRESET_CIDRS = [
  '192.168.1.0/24',
  '10.244.0.0/16',
  '172.16.32.0/20',
  '192.168.10.128/26',
  '10.0.0.1/31',
  '203.0.113.42/32',
]

const SPLIT_OPTIONS: readonly SubnetSplitCount[] = [2, 4, 8]

function getPresetChmods() {
  return [
    { code: '755', desc: t('preset755Desc') },
    { code: '644', desc: t('preset644Desc') },
    { code: '600', desc: t('preset600Desc') },
    { code: '700', desc: t('preset700Desc') },
    { code: '777', desc: t('preset777Desc') },
  ]
}

function getPresetUmasks() {
  return [
    { code: '022', desc: t('presetUmask022Desc') },
    { code: '027', desc: t('presetUmask027Desc') },
    { code: '077', desc: t('presetUmask077Desc') },
  ]
}

function buildRoleMatrixTable(roles: ChmodRoleBreakdown[]): string {
  return `${t('chmodTableHeader')}\n| :--- | :---: | :---: | :---: | :---: | :---: |\n${roles
    .map(
      (r: ChmodRoleBreakdown) =>
        `| ${r.role} | \`${r.digit}\` | \`${r.symbolic}\` | ${
          r.read ? t('chmodAllow') : '-'
        } | ${r.write ? t('chmodAllow') : '-'} | ${r.execute ? t('chmodAllow') : '-'} |`,
    )
    .join('\n')}`
}

/** 常用网段排除与当前计算结果同一网段的项，避免第一行结果和下面的预设重复 */
export function presetCidrsExcluding(networkAddress?: string, prefixLength?: number): string[] {
  if (!networkAddress || prefixLength === undefined) return PRESET_CIDRS
  return PRESET_CIDRS.filter((preset) => {
    try {
      const r = calculateIpv4Cidr(preset)
      return !(r.networkAddress === networkAddress && r.prefixLength === prefixLength)
    } catch {
      return true
    }
  })
}

/** 常用权限排除与当前结果相同的项 */
export function presetChmodsExcluding(octal?: string): Array<{ code: string; desc: string }> {
  const presets = getPresetChmods()
  if (!octal) return presets
  return presets.filter((item) => {
    try {
      return convertChmod(item.code).octal !== octal
    } catch {
      return true
    }
  })
}

export function ChmodCidrCalcCommand() {
  const locale = useLocale()
  const [mode, setMode] = useState<CalcMode>('cidr')
  const [queryText, setQueryText] = useState<string>('192.168.1.0/24')
  const [splitParts, setSplitParts] = useState<SubnetSplitCount>(4)
  const lastQueryByMode = useRef<Record<CalcMode, string>>({
    cidr: '192.168.1.0/24',
    chmod: '755',
  })

  const updateQuery = (nextText: string, nextMode?: CalcMode) => {
    const targetMode = nextMode ?? mode
    setQueryText(nextText)
    lastQueryByMode.current[targetMode] = nextText
  }

  const membershipQuery = mode === 'cidr' && isIpMembershipQuery(queryText)
  const umaskQuery = mode === 'chmod' && isUmaskQuery(queryText)

  const membershipState = useMemo(() => {
    if (!membershipQuery) return null
    try {
      const result = checkIpInCidr(queryText)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [membershipQuery, queryText, locale])

  const cidrState = useMemo(() => {
    if (mode !== 'cidr' || membershipQuery) return null
    try {
      const result = calculateIpv4Cidr(queryText)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [mode, membershipQuery, queryText, locale])

  const splitState = useMemo(() => {
    if (!cidrState || !cidrState.ok) return null
    try {
      const result = splitIpv4Cidr(`${cidrState.result.networkAddress}/${cidrState.result.prefixLength}`, splitParts)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [cidrState, splitParts, locale])

  const umaskState = useMemo(() => {
    if (!umaskQuery) return null
    try {
      const result = calculateUmask(queryText)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [umaskQuery, queryText, locale])

  const chmodState = useMemo(() => {
    if (mode !== 'chmod' || umaskQuery) return null
    try {
      const result = convertChmod(queryText)
      return { ok: true as const, result }
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }, [mode, umaskQuery, queryText, locale])

  const filterBar = useMemo(() => {
    const groups: Array<{
      id: string
      label: string
      value: string
      options: Array<{ value: string; label: string }>
      onChange: (value: string) => void
    }> = [
      {
        id: 'calc-mode',
        label: t('dropdownTooltip'),
        value: mode,
        options: [
          { value: 'cidr', label: t('modeCidrTitle') },
          { value: 'chmod', label: t('modeChmodTitle') },
        ],
        onChange: (val: string) => {
          const nextMode = val as CalcMode
          lastQueryByMode.current[mode] = queryText
          setMode(nextMode)
          setQueryText(lastQueryByMode.current[nextMode] ?? (nextMode === 'cidr' ? '192.168.1.0/24' : '755'))
        },
      },
    ]
    if (mode === 'cidr' && cidrState?.ok) {
      groups.push({
        id: 'subnet-split',
        label: t('splitDropdownLabel'),
        value: String(splitParts),
        options: SPLIT_OPTIONS.map((p) => ({
          value: String(p),
          label: t('splitBtnLabel', { parts: p }),
        })),
        onChange: (val: string) => {
          const parsed = Number(val)
          if (parsed === 2 || parsed === 4 || parsed === 8) {
            setSplitParts(parsed)
          }
        },
      })
    }
    return { groups }
  }, [mode, queryText, cidrState, splitParts, locale])

  const hasDetailItem = Boolean(
    (mode === 'cidr' && (membershipState || cidrState)) ||
    (mode === 'chmod' && (umaskState || chmodState))
  )

  return (
    <List
      isShowingDetail={hasDetailItem}
      searchBarPlaceholder={
        mode === 'cidr'
          ? t('searchPlaceholderCidr')
          : t('searchPlaceholderChmod')
      }
      searchText={queryText}
      filterBar={filterBar}
      onSearchTextChange={(val: string) => {
        const trimmed = (val || '').trim()
        let resolvedMode = mode
        if (trimmed) {
          if (
            /^umask(?:\s+|$)/i.test(trimmed) ||
            /^chmod(?:[ \t]|$)/.test(trimmed) ||
            /^[0-7]{3,4}$/.test(trimmed) ||
            /^(?:[dlcbps-][rwxstST-]{9}[@+.]?|[rwxstST-]{9})$/.test(trimmed)
          ) {
            resolvedMode = 'chmod'
          } else if (trimmed.includes('.') || trimmed.includes('/') || isIpMembershipQuery(trimmed)) {
            resolvedMode = 'cidr'
          }
        }
        if (resolvedMode !== mode) {
          setMode(resolvedMode)
        }
        updateQuery(val, resolvedMode)
      }}
    >
      {mode === 'cidr' && membershipState && !membershipState.ok && (
        <List.Section title={t('sectionIpMembership')}>
          <List.Item
            id="cidr-error"
            title={t('cidrErrorTitle')}
            subtitle={membershipState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: t('tagInputError') }]}
            detail={
              <List.Item.Detail
                markdown={t('cidrErrorMd', { error: membershipState.error })}
              />
            }
          />
        </List.Section>
      )}

      {mode === 'cidr' && membershipState && membershipState.ok && (
        <List.Section title={t('sectionIpMembership')}>
          <List.Item
            id="ip-membership-main"
            title={`${membershipState.result.ipAddress} in ${membershipState.result.cidr}`}
            subtitle={
              membershipState.result.isMember
                ? t('ipMembershipInSub', { ip: membershipState.result.ipAddress, cidr: membershipState.result.cidr })
                : t('ipMembershipOutSub', { ip: membershipState.result.ipAddress, cidr: membershipState.result.cidr })
            }
            icon={membershipState.result.isMember ? Icon.Check : Icon.ExclamationMark}
            accessories={[
              membershipState.result.isMember
                ? { tag: t('tagInSubnet') }
                : { tag: { value: t('tagOutOfSubnet'), color: Color.Red } },
            ]}
            detail={
              <List.Item.Detail
                markdown={
                  membershipState.result.isMember
                    ? t('ipMembershipMdIn', {
                        ip: membershipState.result.ipAddress,
                        cidr: membershipState.result.cidr,
                        scope: membershipState.result.addressScope,
                      })
                    : t('ipMembershipMdOut', {
                        ip: membershipState.result.ipAddress,
                        cidr: membershipState.result.cidr,
                        scope: membershipState.result.addressScope,
                      })
                }
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label title={t('metaTargetIp')} text={membershipState.result.ipAddress} />
                    <List.Item.Detail.Metadata.Label title={t('metaTargetCidr')} text={membershipState.result.cidr} />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaIpRole')}
                      text={
                        !membershipState.result.isMember
                          ? t('ipRoleOutside')
                          : membershipState.result.isNetworkAddress
                            ? t('ipRoleNetwork')
                            : membershipState.result.isBroadcastAddress
                              ? t('ipRoleBroadcast')
                              : t('ipRoleHost', { offset: membershipState.result.offsetInSubnet ?? 0 })
                      }
                    />
                    <List.Item.Detail.Metadata.Separator />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaUsableRange')}
                      text={`${membershipState.result.firstUsableIp} ~ ${membershipState.result.lastUsableIp}`}
                    />
                    <List.Item.Detail.Metadata.Label title={t('metaNetmask')} text={membershipState.result.netmask} />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title={t('actionCopyMembership')}
                  content={
                    membershipState.result.isMember
                      ? t('ipMembershipInSub', { ip: membershipState.result.ipAddress, cidr: membershipState.result.cidr })
                      : t('ipMembershipOutSub', { ip: membershipState.result.ipAddress, cidr: membershipState.result.cidr })
                  }
                />
                <Action.CopyToClipboard
                  title={t('actionCopyCidr')}
                  content={membershipState.result.cidr}
                />
                <Action.Paste
                  title={t('actionPasteTerminal')}
                  content={membershipState.result.cidr}
                  shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                />
              </ActionPanel>
            }
          />
        </List.Section>
      )}

      {mode === 'cidr' && cidrState && !cidrState.ok && (
        <List.Section title={t('sectionCidrError')}>
          <List.Item
            id="cidr-error"
            title={t('cidrErrorTitle')}
            subtitle={cidrState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: t('tagInputError') }]}
            detail={
              <List.Item.Detail
                markdown={t('cidrErrorMd', { error: cidrState.error })}
              />
            }
            actions={
              !queryText.trim() ? (
                <ActionPanel>
                  <Action
                    title={t('actionRestoreExampleCidr')}
                    icon={Icon.ArrowCounterClockwise}
                    onAction={() => updateQuery('192.168.1.0/24', 'cidr')}
                  />
                </ActionPanel>
              ) : undefined
            }
          />
        </List.Section>
      )}

      {mode === 'cidr' && cidrState && cidrState.ok && (
        <List.Section title={t('sectionCidrResult')}>
          <List.Item
            id="cidr-main"
            title={`${cidrState.result.networkAddress}/${cidrState.result.prefixLength}`}
            subtitle={t('cidrUsableSub', { count: cidrState.result.usableHosts.toLocaleString(getLocale()) })}
            icon={Icon.Wifi}
            detail={
              <List.Item.Detail
                markdown={t('cidrDetailMd', {
                  scope: cidrState.result.addressScope,
                  hint: cidrState.result.usageHint,
                  binary: cidrState.result.netmaskBinary
                })}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label title={t('metaUsableRange')} text={`${cidrState.result.firstUsableIp} ~ ${cidrState.result.lastUsableIp}`} />
                    <List.Item.Detail.Metadata.Label title={t('metaNetmask')} text={cidrState.result.netmask} />
                    <List.Item.Detail.Metadata.Label title={t('metaWildcard')} text={cidrState.result.wildcardMask} />
                    <List.Item.Detail.Metadata.Label
                      title={cidrState.result.hasBroadcast ? t('metaBroadcast') : t('metaEndAddress')}
                      text={cidrState.result.broadcastAddress}
                    />
                    <List.Item.Detail.Metadata.Separator />
                    <List.Item.Detail.Metadata.Label title={t('metaTotalHosts')} text={t('metaTotalHostsVal', { count: cidrState.result.totalHosts.toLocaleString(getLocale()) })} />
                    <List.Item.Detail.Metadata.Label title={t('metaInputIp')} text={cidrState.result.ipAddress} />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title={t('actionCopyRange')}
                  content={`${cidrState.result.firstUsableIp} - ${cidrState.result.lastUsableIp}`}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyNetmask')}
                  content={cidrState.result.netmask}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyCidr')}
                  content={`${cidrState.result.networkAddress}/${cidrState.result.prefixLength}`}
                />
                <Action.Paste
                  title={t('actionPasteTerminal')}
                  content={`${cidrState.result.networkAddress}/${cidrState.result.prefixLength}`}
                  shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                />
              </ActionPanel>
            }
          />

          {splitState && (
            <List.Item
              id="cidr-subnet-split"
              title={
                splitState.ok
                  ? t('splitPreviewTitle', {
                      parts: splitState.result.parts,
                      prefix: splitState.result.childPrefixLength,
                    })
                  : t('splitPreviewTitle', {
                      parts: splitParts,
                      prefix: cidrState.result.prefixLength + (splitParts === 2 ? 1 : splitParts === 4 ? 2 : 3),
                    })
              }
              subtitle={
                splitState.ok
                  ? t('splitPreviewSub', {
                      usable: splitState.result.usableHostsPerSubnet.toLocaleString(getLocale()),
                    })
                  : t('splitPreviewCannotSub', {
                      prefix: cidrState.result.prefixLength,
                      parts: splitParts,
                    })
              }
              icon={Icon.List}
              detail={
                <List.Item.Detail
                  markdown={
                    splitState.ok
                      ? `${t('splitDetailMdHeader', {
                          parent: splitState.result.parentCidr,
                          parts: splitState.result.parts,
                          prefix: splitState.result.childPrefixLength,
                          usable: splitState.result.usableHostsPerSubnet.toLocaleString(getLocale()),
                        })}\n${splitState.result.subnets
                          .map(
                            (sub) =>
                              `| ${sub.index} | \`${sub.cidr}\` | \`${sub.firstUsableIp} ~ ${sub.lastUsableIp}\` | \`${sub.broadcastAddress}\` |`,
                          )
                          .join('\n')}`
                      : t('splitCannotMd', {
                          parent: `${cidrState.result.networkAddress}/${cidrState.result.prefixLength}`,
                          prefix: cidrState.result.prefixLength,
                          parts: splitParts,
                          needed: cidrState.result.prefixLength + (splitParts === 2 ? 1 : splitParts === 4 ? 2 : 3),
                        })
                  }
                />
              }
              actions={
                splitState.ok ? (
                  <ActionPanel>
                    <Action.CopyToClipboard
                      title={t('actionCopySplitList', { parts: splitState.result.parts })}
                      content={splitState.result.subnets.map((s) => s.cidr).join('\n')}
                    />
                    <Action.Paste
                      title={t('actionPasteTerminal')}
                      content={splitState.result.subnets.map((s) => s.cidr).join('\n')}
                      shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                    />
                    <ActionPanel.Submenu title={t('splitBtnLabel', { parts: splitParts })} icon={Icon.List}>
                      {SPLIT_OPTIONS.map((p) => (
                        <Action
                          key={`switch-split-${p}`}
                          title={t('splitBtnTitle', { parts: p })}
                          icon={Icon.List}
                          onAction={() => setSplitParts(p)}
                        />
                      ))}
                    </ActionPanel.Submenu>
                    {splitState.result.subnets.map((sub) => (
                      <Action
                        key={`load-sub-${sub.cidr}`}
                        title={t('actionLoadSubnet', { cidr: sub.cidr })}
                        icon={Icon.Play}
                        onAction={() => updateQuery(sub.cidr, 'cidr')}
                      />
                    ))}
                  </ActionPanel>
                ) : (
                  <ActionPanel>
                    <ActionPanel.Submenu title={t('splitBtnLabel', { parts: splitParts })} icon={Icon.List}>
                      {SPLIT_OPTIONS.map((p) => (
                        <Action
                          key={`switch-split-${p}`}
                          title={t('splitBtnTitle', { parts: p })}
                          icon={Icon.List}
                          onAction={() => setSplitParts(p)}
                        />
                      ))}
                    </ActionPanel.Submenu>
                  </ActionPanel>
                )
              }
            />
          )}

          {presetCidrsExcluding(cidrState.result.networkAddress, cidrState.result.prefixLength).map((preset: string) => (
            <List.Item
              key={preset}
              id={`preset-cidr-${preset}`}
              title={preset}
              subtitle={t('presetCidrSub')}
              icon={Icon.Globe}
              actions={
                <ActionPanel>
                  <Action
                    title={t('actionCalcPreset', { preset })}
                    icon={Icon.Play}
                    onAction={() => updateQuery(preset, 'cidr')}
                  />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}

      {mode === 'chmod' && umaskState && !umaskState.ok && (
        <List.Section title={t('sectionUmaskResult')}>
          <List.Item
            id="chmod-error"
            title={t('chmodErrorTitle')}
            subtitle={umaskState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: t('tagFormatError') }]}
            detail={
              <List.Item.Detail
                markdown={t('chmodErrorMd', { error: umaskState.error })}
              />
            }
          />
        </List.Section>
      )}

      {mode === 'chmod' && umaskState && umaskState.ok && (
        <List.Section title={t('sectionUmaskResult')}>
          <List.Item
            id="umask-main"
            title={t('umaskMainTitle', {
              umask: umaskState.result.umask,
              dir: umaskState.result.dirOctal,
              file: umaskState.result.fileOctal,
            })}
            subtitle={t('umaskMainSub', {
              dirSym: umaskState.result.dirSymbolic,
              fileSym: umaskState.result.fileSymbolic,
            })}
            icon={Icon.Shield}
            accessories={[{ tag: umaskState.result.umask }]}
            detail={
              <List.Item.Detail
                markdown={t('umaskDetailMd', {
                  umask: umaskState.result.umask,
                  dir: umaskState.result.dirOctal,
                  dirSym: umaskState.result.dirSymbolic,
                  file: umaskState.result.fileOctal,
                  fileSym: umaskState.result.fileSymbolic,
                  dirTable: buildRoleMatrixTable(umaskState.result.dirRoles),
                  fileTable: buildRoleMatrixTable(umaskState.result.fileRoles),
                  cmd: umaskState.result.umaskCommand,
                })}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label
                      title={t('metaDirDefault')}
                      text={`${umaskState.result.dirOctal} (${umaskState.result.dirSymbolic})`}
                    />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaFileDefault')}
                      text={`${umaskState.result.fileOctal} (${umaskState.result.fileSymbolic})`}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title={t('actionCopyUmaskCmd')}
                  content={umaskState.result.umaskCommand}
                />
                <Action.Paste
                  title={t('actionPasteTerminal')}
                  content={umaskState.result.umaskCommand}
                  shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyDirOctal', { octal: umaskState.result.dirOctal })}
                  content={umaskState.result.dirOctal}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyFileOctal', { octal: umaskState.result.fileOctal })}
                  content={umaskState.result.fileOctal}
                />
              </ActionPanel>
            }
          />

          {getPresetUmasks()
            .filter((item) => `0${item.code}` !== umaskState.result.umask)
            .map((item) => (
              <List.Item
                key={`preset-umask-${item.code}`}
                id={`preset-umask-${item.code}`}
                title={`umask ${item.code}`}
                subtitle={item.desc}
                icon={Icon.Key}
                actions={
                  <ActionPanel>
                    <Action
                      title={t('actionViewUmask', { code: item.code })}
                      icon={Icon.Play}
                      onAction={() => updateQuery(`umask ${item.code}`, 'chmod')}
                    />
                  </ActionPanel>
                }
              />
            ))}
        </List.Section>
      )}

      {mode === 'chmod' && chmodState && !chmodState.ok && (
        <List.Section title={t('sectionChmodError')}>
          <List.Item
            id="chmod-error"
            title={t('chmodErrorTitle')}
            subtitle={chmodState.error}
            icon={Icon.ExclamationMark}
            accessories={[{ tag: t('tagFormatError') }]}
            detail={
              <List.Item.Detail
                markdown={t('chmodErrorMd', { error: chmodState.error })}
              />
            }
            actions={
              !queryText.trim() ? (
                <ActionPanel>
                  <Action
                    title={t('actionRestoreExampleChmod')}
                    icon={Icon.ArrowCounterClockwise}
                    onAction={() => updateQuery('755', 'chmod')}
                  />
                </ActionPanel>
              ) : undefined
            }
          />
        </List.Section>
      )}

      {mode === 'chmod' && chmodState && chmodState.ok && (
        <List.Section title={t('sectionChmodResult')}>
          <List.Item
            id="chmod-main"
            title={`${chmodState.result.octal}  (${chmodState.result.lsSymbolic})`}
            subtitle={chmodState.result.chmodCommand}
            icon={chmodState.result.isWorldWritable ? Icon.ExclamationMark : Icon.Shield}
            accessories={[
              chmodState.result.isWorldWritable
                ? { tag: { value: t('tagWorldWritable'), color: Color.Red } }
                : { tag: chmodState.result.symbolic },
            ]}
            detail={
              <List.Item.Detail
                markdown={`${t('chmodMatrixHeader')}\n\n${
                  chmodState.result.securityWarning
                    ? `> **${chmodState.result.securityWarning}**\n\n`
                    : ''
                }${buildRoleMatrixTable(chmodState.result.roles)}\n\n${t('chmodCommandsTitle')}\n\`\`\`bash\n${
                  chmodState.result.chmodCommand
                }\n${chmodState.result.chmodRecursiveCommand}\n\`\`\``}
                metadata={
                  <List.Item.Detail.Metadata>
                    <List.Item.Detail.Metadata.Label title={t('metaSpecialBits')} text={chmodState.result.specialBits.join(' / ') || t('metaNone')} />
                    <List.Item.Detail.Metadata.Label title={t('metaImpliedDirUmask')} text={`0${chmodState.result.impliedDirUmask}`} />
                    <List.Item.Detail.Metadata.Label
                      title={t('metaImpliedFileUmask')}
                      text={chmodState.result.impliedFileUmask ? `0${chmodState.result.impliedFileUmask}` : t('metaFileUmaskNa')}
                    />
                  </List.Item.Detail.Metadata>
                }
              />
            }
            actions={
              <ActionPanel>
                <Action.CopyToClipboard
                  title={t('actionCopyChmodCmd')}
                  content={chmodState.result.chmodCommand}
                />
                <Action.Paste
                  title={t('actionPasteTerminal')}
                  content={chmodState.result.chmodCommand}
                  shortcut={{ modifiers: ['ctrl'], key: 'return' }}
                />
                <Action.CopyToClipboard
                  title={t('actionCopyOctal')}
                  content={chmodState.result.octal}
                />
                <Action.CopyToClipboard
                  title={t('actionCopySymbolic')}
                  content={chmodState.result.symbolic}
                />
                <Action
                  title={t('actionViewUmask', { code: chmodState.result.impliedDirUmask })}
                  icon={Icon.Key}
                  onAction={() => updateQuery(`umask ${chmodState.result.impliedDirUmask}`, 'chmod')}
                />
              </ActionPanel>
            }
          />

          {presetChmodsExcluding(chmodState.result.octal).map((item) => (
            <List.Item
              key={item.code}
              id={`preset-chmod-${item.code}`}
              title={`chmod ${item.code}`}
              subtitle={item.desc}
              icon={Icon.Key}
              // 预设列表保持灰阶，只给有风险的 777 标注；只有实际计算结果是全局可写时才用红色警示
              accessories={item.code === '777' ? [{ tag: t('tagWorldWritableShort') }] : []}
              actions={
                <ActionPanel>
                  <Action
                    title={t('actionViewChmodDetail', { code: item.code })}
                    icon={Icon.Play}
                    onAction={() => updateQuery(item.code, 'chmod')}
                  />
                  <Action.CopyToClipboard
                    title={t('actionCopyChmodCode', { code: item.code })}
                    content={`chmod ${item.code} `}
                  />
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
    </List>
  )
}

export default ChmodCidrCalcCommand
