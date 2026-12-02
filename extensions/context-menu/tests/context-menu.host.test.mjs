// context-menu 宿主逻辑单元测试（基于新专用 context_menu IPC，零 DLL）
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
setRuntimeLocale('zh-CN')

const {
  fetchContextMenuEntries,
  toggleContextMenuEntry,
  switchWin11ClassicMenu,
  filterContextMenuEntries,
  findTruncatedLocations,
  buildSummaryText,
  win11ModeLabel,
  HOST_SCAN_LIMIT_PER_LOCATION,
  SCOPE_LABELS,
  getScopeLabel,
  getSourceLabel,
  getForbiddenReason,
  getNoHostError,
  getUnknownScopeLabel
} = await import('../dist/logic.js')

const HKCU_FILE = 'HKEY_CURRENT_USER\\Software\\Classes\\*\\shell'
const HKLM_DIR = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Classes\\Directory\\shell'
const HKCU_BG = 'HKEY_CURRENT_USER\\Software\\Classes\\Directory\\Background\\shell'

function createHost(handlers) {
  const calls = []
  return {
    calls,
    async context_menu(params) {
      calls.push(params)
      const handler = handlers[params.action]
      if (!handler) return { success: false, error: { code: 'INVALID_REQUEST', message: `Unsupported action: ${params.action}` } }
      return handler(params)
    }
  }
}

test('扫描成功：覆盖静态 shell、shellex（含真实 DLL 与厂商）及 Win11 打包菜单，且不调用 dllplugin_call', async () => {
  const host = createHost({
    scan: () => ({
      success: true,
      data: {
        success: true,
        isAdmin: false,
        privilegedServiceReady: true,
        win11ClassicEnabled: false,
        entries: [
          {
            id: 'id-shell',
            sourceKind: 'shell',
            title: 'Open with Code',
            scope: 'file',
            registryKey: `${HKCU_FILE}\\VSCode`,
            command: '"Code.exe" "%1"',
            clsid: null,
            dllPath: null,
            publisher: null,
            requiresAdmin: false,
            enabled: true,
            canToggle: true
          },
          {
            id: 'id-shellex',
            sourceKind: 'shellex',
            title: '7-Zip Shell Extension',
            scope: 'file',
            registryKey: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Classes\\*\\shellex\\ContextMenuHandlers\\7-Zip',
            command: 'C:\\Program Files\\7-Zip\\7-zip.dll',
            clsid: '{23170F69-40C1-278A-1000-000100020000}',
            dllPath: 'C:\\Program Files\\7-Zip\\7-zip.dll',
            publisher: 'Igor Pavlov',
            requiresAdmin: true,
            enabled: false,
            canToggle: true
          },
          {
            id: 'id-packaged',
            sourceKind: 'packaged',
            title: 'Windows Terminal (OpenTerminalHere)',
            scope: 'directory',
            registryKey: 'AppxPackage\\Microsoft.WindowsTerminal\\{9F156763-7844-4DC4-B2B1-901F640F5155}',
            command: 'C:\\Program Files\\WindowsApps\\WT',
            clsid: '{9F156763-7844-4DC4-B2B1-901F640F5155}',
            dllPath: 'C:\\Program Files\\WindowsApps\\WT',
            publisher: 'Microsoft Corporation',
            requiresAdmin: true,
            enabled: true,
            canToggle: true
          }
        ]
      }
    })
  })
  const snap = await fetchContextMenuEntries(host)
  assert.equal(snap.ok, true)
  assert.equal(snap.entries.length, 3)
  assert.deepEqual(snap.entries.map((e) => [e.sourceKind, e.sourceLabel, e.publisher]), [
    ['shell', '静态命令', null],
    ['shellex', '外壳扩展', 'Igor Pavlov'],
    ['packaged', 'Win11 打包', 'Microsoft Corporation']
  ])
  assert.equal(snap.win11ClassicEnabled, false)
  assert.equal(snap.enabledCount, 2)
  assert.equal(snap.disabledCount, 1)
  assert.equal(filterContextMenuEntries(snap.entries, '', 'shellex').length, 1)
  assert.equal(filterContextMenuEntries(snap.entries, '', 'packaged').length, 1)
  assert.equal(filterContextMenuEntries(snap.entries, 'igor', 'all').length, 1)
  assert.deepEqual(host.calls, [{ action: 'scan' }])
})

test('扫描失败：宿主返回 SCAN_FAILED、平台不支持、畸形格式、调用抛错都如实返回失败', async () => {
  const failed = await fetchContextMenuEntries(createHost({
    scan: () => ({ success: false, error: { code: 'SCAN_FAILED', message: 'SCAN_FAILED: PowerShell 退出码 1' } })
  }))
  assert.equal(failed.ok, false)
  assert.match(failed.error, /SCAN_FAILED/)

  const malformed = await fetchContextMenuEntries(createHost({ scan: () => ({ success: true, data: { success: true } }) }))
  assert.equal(malformed.ok, false)
  assert.match(malformed.error, /格式无法识别/)

  const thrown = await fetchContextMenuEntries({ async context_menu() { throw new Error('IPC 通道已关闭') } })
  assert.equal(thrown.ok, false)
  assert.match(thrown.error, /IPC 通道已关闭/)
})

test('没有宿主：读取、启停、切换 Win11 均返回 NO_HOST，不造假', async () => {
  assert.equal(globalThis.window, undefined)
  const snap = await fetchContextMenuEntries()
  assert.equal(snap.ok, false)
  assert.match(snap.error, /NO_HOST/)

  const toggle = await toggleContextMenuEntry('id-1', false)
  assert.equal(toggle.ok, false)
  assert.equal(toggle.enabled, true)
  assert.match(toggle.message, /NO_HOST/)

  const classic = await switchWin11ClassicMenu(true)
  assert.equal(classic.ok, false)
  assert.match(classic.message, /NO_HOST/)
})

test('启停条目：走 context_menu toggle，ADMIN_PRIVILEGE_REQUIRED / VERIFY_FAILED 如实失败', async () => {
  const host = createHost({
    toggle: ({ id, enabled }) => {
      if (id === 'id-admin') {
        return { success: false, error: { code: 'PERMISSION_DENIED', details: { hostCode: 'ADMIN_PRIVILEGE_REQUIRED' }, message: 'ADMIN_PRIVILEGE_REQUIRED' } }
      }
      return { success: true, data: { success: true, id, enabled } }
    }
  })

  const ok = await toggleContextMenuEntry('id-hkcu', false, host, `${HKCU_FILE}\\VSCode`, 'Open with Code')
  assert.equal(ok.ok, true)
  assert.equal(ok.enabled, false)
  assert.match(ok.message, /已禁用.*Open with Code/)
  assert.deepEqual(host.calls[0], { action: 'toggle', id: 'id-hkcu', enabled: false })

  const denied = await toggleContextMenuEntry('id-admin', false, host, `${HKLM_DIR}\\git`)
  assert.equal(denied.ok, false)
  assert.equal(denied.enabled, true)
  assert.match(denied.message, /管理员权限|提权服务/)

  const sam = await toggleContextMenuEntry('HKLM\\SAM', false, host, 'HKLM\\SAM')
  assert.equal(sam.ok, false)
  assert.match(sam.message, /禁止/)
})

test('Win11 经典菜单切换：显式传 classic 并核验返回模式', async () => {
  const host = createHost({
    'switch-win11-classic': ({ classic }) => ({ success: true, data: { success: true, classic } })
  })
  const enable = await switchWin11ClassicMenu(true, host)
  assert.equal(enable.ok, true)
  assert.equal(enable.classicMode, true)
  assert.match(enable.message, /重启资源管理器/)

  const mismatch = await switchWin11ClassicMenu(true, createHost({
    'switch-win11-classic': () => ({ success: true, data: { success: true, classic: false } })
  }))
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.message, /STATE_MISMATCH/)
})

test('截断检测、状态条摘要与 i18n 热切换', () => {
  const full = Array.from({ length: HOST_SCAN_LIMIT_PER_LOCATION }, (_, i) => ({
    id: `i-${i}`, title: `T${i}`, sourceKind: 'shell', sourceLabel: '静态命令',
    scope: 'file', scopeLabel: '所有文件', registryKey: `${HKCU_FILE}\\item${i}`,
    command: '', clsid: null, dllPath: null, publisher: null, description: null,
    packageFamilyName: null, requiresAdmin: false, enabled: true, canToggle: true
  }))
  assert.deepEqual(findTruncatedLocations(full), [HKCU_FILE])
  assert.deepEqual([null, true, false].map(win11ModeLabel), ['未识别', '经典完整', '默认折叠'])
  assert.match(buildSummaryText({ entries: [], scanError: '', isLoading: false, truncatedLocations: [] }), /共 0 项/)

  try {
    setRuntimeLocale('en-US')
    assert.equal(getScopeLabel('file'), 'All Files')
    assert.equal(getSourceLabel('shellex'), 'Shell Extension')
    assert.equal(SCOPE_LABELS.background, 'Folder Background')
    assert.doesNotMatch(`${getForbiddenReason()} ${getNoHostError()} ${getUnknownScopeLabel()}`, /[\u4e00-\u9fa5]/)
  } finally {
    setRuntimeLocale('zh-CN')
  }
})
