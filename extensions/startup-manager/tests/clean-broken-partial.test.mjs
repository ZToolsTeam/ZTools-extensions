import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command from '../dist/index.js'

const brokenReg = {
  id: 'a'.repeat(64),
  label: 'GhostApp',
  file: 'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
  domain: 'HKCU:64',
  scope: 'registry-hkcu',
  program: 'C:\\gone\\ghost.exe',
  args: [],
  scheduled: false,
  enabled: true,
  loaded: true,
  running: false,
  pid: null,
  programState: 'missing',
  requiresAdmin: false,
  blockedReason: null
}

const validSvc = {
  id: 'b'.repeat(64),
  label: 'ValidService',
  file: 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\ValidService',
  domain: 'Win32Service',
  scope: 'service',
  program: 'C:\\Program Files\\Valid\\svc.exe',
  args: [],
  scheduled: false,
  enabled: true,
  loaded: true,
  running: true,
  pid: 456,
  programState: 'available',
  requiresAdmin: true,
  blockedReason: null
}

test('Windows：仅失效启动项允许移除且先二次确认，移除走 startup_manager IPC 并支持备份恢复', async () => {
  const host = createHost()
  let removed = false
  const backup = {
    id: '11111111-2222-4333-8444-555555555555',
    kind: 'remove',
    label: 'GhostApp',
    createdAt: new Date().toISOString(),
    beforeEnabled: true,
    afterEnabled: true
  }
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.startup_manager = async (p) => {
    if (p.action === 'scan') {
      return { success: true, items: removed ? [validSvc] : [validSvc, brokenReg], warnings: [], backups: removed ? [backup] : [] }
    }
    if (p.action === 'remove') {
      removed = true
      return { success: true, removed: true, backupId: backup.id, message: '已移入恢复记录' }
    }
    if (p.action === 'restore') {
      removed = false
      return { success: true, restored: true, backupId: p.id, enabled: true, message: '已恢复原注册表项' }
    }
    return { success: true, cancelled: true }
  }

  const view = await mount(Command, host)
  await tick()
  assert.ok(!host.ipcCalls.some(([m]) => m === 'dllplugin_call'))
  assert.ok(!view.actions(view.item(validSvc.id)).some((a) => a.props.title.includes('失效配置')))

  host.setConfirm(true)
  await view.run(view.item(brokenReg.id), '移除失效配置（可恢复）')
  await tick()
  assert.equal(removed, true)

  await view.dropdown('backups')
  await view.run(view.item(backup.id), '恢复启动配置')
  await tick()
  assert.equal(removed, false)
  view.unmount()
  await tick()
})

test('Windows：HKLM 或系统服务切换缺权限时原样报错并重新扫描，不谎报成功', async () => {
  const host = createHost()
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'windows' })
  host.ipc.startup_manager = async (p) => {
    if (p.action === 'scan') return { success: true, items: [validSvc], warnings: [], backups: [] }
    if (p.action === 'set-enabled') throw new Error('ADMIN_PRIVILEGE_REQUIRED: 修改系统服务需要管理员或提权服务')
    return { success: true, cancelled: true }
  }

  const view = await mount(Command, host)
  await tick()
  await view.run(view.item(validSvc.id), '禁止后续自启')
  await tick()
  assert.equal(host.toasts.filter((t) => t.style === 'success').length, 0)
  assert.match(host.lastToast().message, /ADMIN_PRIVILEGE_REQUIRED/)
  view.unmount()
  await tick()
})
