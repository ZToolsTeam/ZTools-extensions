// context-menu 界面集成测试：验证专用 context_menu IPC 与三类来源展示、无损启停与权限提示
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import { Toast } from '@ztools/declarative-ui'
import ContextMenuCommand from '../dist/index.js'

const host = createHost()
const HKCU_FILE = 'HKEY_CURRENT_USER\\Software\\Classes\\*\\shell'
const HKLM_DIR = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Classes\\Directory\\shell'

const ENTRIES = [
  {
    id: 'entry-vscode',
    sourceKind: 'shell',
    title: 'Open with Code',
    scope: 'file',
    registryKey: `${HKCU_FILE}\\VSCode`,
    command: '"Code.exe" "%1"',
    clsid: null,
    dllPath: null,
    publisher: null,
    description: null,
    packageFamilyName: null,
    requiresAdmin: false,
    enabled: true,
    canToggle: true
  },
  {
    id: 'entry-7zip',
    sourceKind: 'shellex',
    title: '7-Zip Shell Extension',
    scope: 'file',
    registryKey: 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Classes\\*\\shellex\\ContextMenuHandlers\\7-Zip',
    command: 'C:\\Program Files\\7-Zip\\7-zip.dll',
    clsid: '{23170F69-40C1-278A-1000-000100020000}',
    dllPath: 'C:\\Program Files\\7-Zip\\7-zip.dll',
    publisher: 'Igor Pavlov',
    description: '7-Zip Shell Extension',
    packageFamilyName: null,
    requiresAdmin: true,
    enabled: true,
    canToggle: true
  },
  {
    id: 'entry-wt',
    sourceKind: 'packaged',
    title: 'Windows Terminal',
    scope: 'directory',
    registryKey: 'AppxPackage\\Microsoft.WindowsTerminal\\{9F156763-7844-4DC4-B2B1-901F640F5155}',
    command: 'C:\\Program Files\\WindowsApps\\WT',
    clsid: '{9F156763-7844-4DC4-B2B1-901F640F5155}',
    dllPath: 'C:\\Program Files\\WindowsApps\\WT',
    publisher: 'Microsoft Corporation',
    description: 'Windows Terminal',
    packageFamilyName: 'Microsoft.WindowsTerminal',
    requiresAdmin: true,
    enabled: false,
    canToggle: true
  }
]

function installHost({ scan, toggleFailures = {}, classicFailure = null } = {}) {
  host.reset()
  const calls = { scan: 0, toggle: [], classic: [] }
  host.ipc.context_menu = async (params) => {
    if (params.action === 'scan') {
      calls.scan++
      return typeof scan === 'function' ? scan(calls.scan) : scan
    }
    if (params.action === 'toggle') {
      calls.toggle.push(params)
      const fail = toggleFailures[params.id]
      if (fail) return fail
      return { success: true, id: params.id, enabled: params.enabled }
    }
    if (params.action === 'switch-win11-classic') {
      calls.classic.push(params)
      if (classicFailure) return { success: false, error: classicFailure }
      return { success: true, classic: params.classic }
    }
    if (params.action === 'restart-explorer') {
      return { success: true, restarted: true }
    }
    throw new Error(`Unexpected context_menu action: ${params.action}`)
  }
  return calls
}

const okScan = (entries = ENTRIES, extra = {}) => ({
  success: true,
  entries,
  win11ClassicEnabled: null,
  warnings: [],
  isAdmin: false,
  privilegedServiceReady: false,
  ...extra
})

function accessoryText(item) {
  return item.props.accessories.map((a) => a.text ?? a.tag?.value).join('|')
}

test('展示三类菜单来源标签、真实 DLL/厂商与权限提示，且绝不调用 dllplugin_call', async () => {
  installHost({ scan: okScan() })
  const view = await mount(ContextMenuCommand)
  assert.ok(!host.ipcCalls.some(([m]) => m === 'dllplugin_call'))
  assert.match(accessoryText(view.item('entry-vscode')), /静态命令/)
  assert.match(accessoryText(view.item('entry-7zip')), /外壳扩展.*需提权/)
  assert.match(view.item('entry-7zip').props.subtitle, /Igor Pavlov.*7-zip\.dll/)
  assert.match(accessoryText(view.item('entry-wt')), /Win11 打包.*已禁用/)
  assert.match(view.tree().props.filterBar.summaryText, /需管理员或提权服务/)

  await view.dropdown('shellex')
  assert.deepEqual(view.items().map((i) => i.props.id), ['entry-7zip'])
  await view.dropdown('packaged')
  assert.deepEqual(view.items().map((i) => i.props.id), ['entry-wt'])
  view.unmount()
})

test('禁用 shellex 权限不足如实提示失败并保持启用；禁用 HKCU shell 成功后立即更新', async () => {
  const calls = installHost({
    scan: okScan(),
    toggleFailures: {
      'entry-7zip': {
        success: false,
        errorCode: 'ADMIN_PRIVILEGE_REQUIRED',
        error: 'ADMIN_PRIVILEGE_REQUIRED: 修改外壳扩展需要管理员权限或 ZTools 提权服务'
      }
    }
  })
  const view = await mount(ContextMenuCommand)
  await view.run(view.item('entry-7zip'), '禁用该菜单项')
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.match(host.lastToast().message, /管理员权限|提权服务/)
  assert.match(accessoryText(view.item('entry-7zip')), /已启用/)

  await view.run(view.item('entry-vscode'), '禁用该菜单项')
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.match(accessoryText(view.item('entry-vscode')), /已禁用/)
  assert.deepEqual(calls.toggle.map((c) => [c.id, c.enabled]), [
    ['entry-7zip', false],
    ['entry-vscode', false]
  ])
  view.unmount()
})

test('首次扫描失败显示错误行而非空列表，重扫成功后清除错误', async () => {
  const calls = installHost({
    scan: (n) => (n === 1 ? { success: false, errorCode: 'SCAN_FAILED', error: 'SCAN_FAILED: 枚举失败' } : okScan())
  })
  const view = await mount(ContextMenuCommand)
  assert.equal(view.item('ctx-scan-error').props.title, '读取右键菜单失败')
  await view.run(view.item('ctx-scan-error'), '重新扫描')
  assert.equal(calls.scan, 2)
  assert.equal(view.items().some((i) => i.props.id === 'ctx-scan-error'), false)
  view.unmount()
})
