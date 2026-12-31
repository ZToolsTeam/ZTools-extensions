import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as backup from '../dist/index.js'

setRuntimeLocale('zh-CN')
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('system-backup: 清单开放 Win/Mac 双端、零外部依赖且彻底去 DLL 化', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['archive.list', 'archive.extract', 'archive.create'])
  assert.equal(manifest.minAppVersion, '1.3.0.4')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any', 'macos-electron-any'])
  assert.ok(manifest.permissions.includes('fs'))
  assert.ok(manifest.permissions.includes('dialog'))
  const logicSrc = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSrc.includes('dllplugin_call'), false)
  assert.equal(logicSrc.includes('SystemBackupPlugin'), false)
})

test('system-backup: 默认硬排除私钥与敏感凭据，显式二次确认才纳入，并拦截 hosts 特权文件', async () => {
  const calls = []
  const host = {
    filesystem_read_file: async ({ path: p }) => ({ content: `content-of:${p}` }),
    tool_archive_create: async (params) => {
      calls.push({ method: 'tool_archive_create', params })
      return { success: true, data: { taskId: params.taskId, outputBytes: 4096, entryCount: params.inputs.length + 1, format: 'zip' } }
    }
  }

  // 1. hosts 特权文件必须硬拦截（Windows 与 macOS 路径）
  const winHostsBlocked = await backup.createExplicitBackupSnapshot(
    ['C:\\Windows\\System32\\drivers\\etc\\hosts'],
    'D:\\Backups',
    {},
    host
  )
  assert.equal(winHostsBlocked.ok, false)
  assert.match(winHostsBlocked.error, /hosts/i)

  const macHostsBlocked = await backup.createExplicitBackupSnapshot(
    ['/etc/hosts'],
    '/Users/tester/Backups',
    {},
    host
  )
  assert.equal(macHostsBlocked.ok, false)
  assert.equal(calls.length, 0)

  // 2. 私钥与凭据默认硬排除（~/.ssh/id_rsa, cert.pem, server.key, .env, aws_credentials.json, api_token.txt）
  const mixedPaths = [
    '/Users/tester/.gitconfig',
    '/Users/tester/.ssh/id_ed25519',
    '/Users/tester/ssl/server.pem',
    '/Users/tester/ssl/private.key',
    '/Users/tester/app/.env',
    '/Users/tester/.aws/credentials',
    '/Users/tester/auth_token.json'
  ]
  const safeBackup = await backup.createExplicitBackupSnapshot(mixedPaths, '/Users/tester/Backups', {}, host)
  assert.equal(safeBackup.ok, true)
  assert.deepEqual(safeBackup.includedPaths, ['/Users/tester/.gitconfig'])
  assert.equal(safeBackup.excludedSensitivePaths.length, 6)
  assert.equal(safeBackup.outputBytes, 4096)

  // 校验 ztools-snapshot-manifest.json 已传入 tool_archive_create 且含真实 SHA-256
  const createCall = calls[0]
  assert.equal(createCall.params.manifestJson.fileName, 'ztools-snapshot-manifest.json')
  const parsedManifest = JSON.parse(createCall.params.manifestJson.content)
  assert.equal(parsedManifest.files.length, 1)
  assert.equal(parsedManifest.files[0].sha256, backup.sha256Hex('content-of:/Users/tester/.gitconfig'))
  assert.equal(parsedManifest.excludedSensitivePaths.length, 6)

  // 3. 显式二次确认勾选才纳入敏感凭据
  const confirmedBackup = await backup.createExplicitBackupSnapshot(
    ['/Users/tester/.gitconfig', '/Users/tester/app/.env'],
    '/Users/tester/Backups',
    { includeSensitiveConfirmed: true },
    host
  )
  assert.equal(confirmedBackup.ok, true)
  assert.equal(confirmedBackup.includedPaths.length, 2)
  assert.equal(confirmedBackup.excludedSensitivePaths.length, 0)
})

test('system-backup: 拒绝缺少真实 outputBytes 的虚假成功回执', async () => {
  const host = {
    filesystem_read_file: async () => ({ content: 'hello' }),
    tool_archive_create: async (params) => ({ success: true, data: { taskId: params.taskId, outputBytes: 0, entryCount: 1, format: 'zip' } })
  }
  const res = await backup.createExplicitBackupSnapshot(['D:\\Config\\.gitconfig'], 'D:\\Backups', {}, host)
  assert.equal(res.ok, false)
  assert.match(res.error, /outputBytes/)
})

test('system-backup: 恢复前路径穿越拦截、同名冲突 diff 预览与解压失败自动回滚', async () => {
  // 1. 路径穿越（../ 与绝对路径）必须硬拦截
  const evilHost = {
    tool_archive_list: async () => ({
      success: true,
      data: {
        format: 'zip',
        encrypted: false,
        totalEntries: 2,
        totalUncompressedBytes: 200,
        entries: [
          { path: '../escape.txt', sizeBytes: 100, compressedBytes: 50, isDirectory: false, encrypted: false },
          { path: '/etc/passwd', sizeBytes: 100, compressedBytes: 50, isDirectory: false, encrypted: false }
        ]
      }
    })
  }
  const blocked = await backup.previewRestoreSnapshot('D:\\Backups\\evil.zip', 'D:\\Restore', evilHost)
  assert.equal(blocked.ok, false)
  assert.deepEqual(blocked.blockedEntries, ['../escape.txt', '/etc/passwd'])

  // 2. 冲突 diff 预览 + 覆盖前备份原文件 + 解压失败自动回滚
  const copyCalls = []
  const rollbackHost = {
    tool_archive_list: async () => ({
      success: true,
      data: {
        format: 'zip',
        encrypted: false,
        totalEntries: 3,
        totalUncompressedBytes: 300,
        entries: [
          { path: 'ztools-snapshot-manifest.json', sizeBytes: 100, compressedBytes: 50, isDirectory: false, encrypted: false },
          { path: '.gitconfig', sizeBytes: 120, compressedBytes: 60, isDirectory: false, encrypted: false },
          { path: '.npmrc', sizeBytes: 80, compressedBytes: 40, isDirectory: false, encrypted: false }
        ]
      }
    }),
    filesystem_file_exists: async ({ path: p }) => ({ exists: p.endsWith('.gitconfig') }),
    filesystem_copy_file: async (params) => {
      copyCalls.push(params)
      return { success: true }
    },
    tool_archive_extract: async () => ({ success: false, error: { code: 'DISK_FULL', message: '磁盘空间不足' } })
  }

  const preview = await backup.previewRestoreSnapshot('D:\\Backups\\snap.zip', 'D:\\Restore', rollbackHost)
  assert.equal(preview.ok, true)
  assert.equal(preview.entries.length, 2)
  assert.equal(preview.conflicts.length, 1)
  assert.equal(preview.conflicts[0].entryPath, '.gitconfig')
  assert.equal(preview.newFiles.length, 1)

  const restoreRes = await backup.restoreBackupSnapshot('D:\\Backups\\snap.zip', 'D:\\Restore', rollbackHost)
  assert.equal(restoreRes.ok, false)
  assert.equal(restoreRes.backedUpConflicts, 1)
  assert.equal(restoreRes.rolledBack, true)
  // 第 1 次复制：原文件 -> 回滚目录；第 2 次复制：回滚目录 -> 原文件（自动回滚）
  assert.equal(copyCalls.length, 2)
  assert.equal(copyCalls[0].sourcePath, 'D:\\Restore\\.gitconfig')
  assert.equal(typeof copyCalls[0].destPath, 'string')
  assert.equal('destinationPath' in copyCalls[0], false)
  assert.equal(copyCalls[1].destPath, 'D:\\Restore\\.gitconfig')
  assert.equal('destinationPath' in copyCalls[1], false)
})
