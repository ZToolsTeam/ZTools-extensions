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

/** 内存假文件系统：目录 -> 子项，文件 -> 内容；按宿主真实返回结构应答 */
function createFsHost(tree, extra = {}) {
  const calls = []
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const lookup = (p) => {
    let node = tree
    for (const seg of norm(p).split('/').filter(Boolean)) {
      if (!node || typeof node !== 'object' || !(seg in node)) return undefined
      node = node[seg]
    }
    return node
  }
  return {
    calls,
    filesystem_directory_exists: async ({ path: p }) => ({ exists: typeof lookup(p) === 'object' }),
    filesystem_file_exists: async ({ path: p }) => ({ exists: typeof lookup(p) === 'string' }),
    filesystem_get_directory_contents: async ({ path: p }) => ({
      files: Object.entries(lookup(p)).map(([name, v]) => ({ name, isDirectory: typeof v === 'object' }))
    }),
    filesystem_read_file: async ({ path: p }) => ({ content: Buffer.from(String(lookup(p))).toString('base64') }),
    tool_archive_create: async (params) => {
      calls.push(params)
      return { success: true, data: { taskId: params.taskId, outputBytes: 2048, entryCount: 3, format: 'zip' } }
    },
    ...extra
  }
}

test('system-backup: 备份保留以授权源为根的目录层级，同名不同目录不冲突，中文与空格路径正常', async () => {
  const host = createFsHost({
    Users: {
      tester: {
        conf: {
          a: { 'settings.json': 'A' },
          b: { 'settings.json': 'B' },
          sub: { '设置 文件.json': '中文' },
          'my_token.txt': 'secret'
        },
        'single.conf': 'S'
      }
    }
  })
  const res = await backup.createExplicitBackupSnapshot(
    ['/Users/tester/conf', '/Users/tester/single.conf', '/Users/tester/conf/sub/设置 文件.json'],
    '/Users/tester/out',
    {},
    host
  )
  assert.equal(res.ok, true, res.error)
  // 宿主收到的是授权源根路径（目录整体），而非拍平后的单个文件；被所选目录包含的来源不重复打包
  assert.deepEqual(host.calls[0].inputs, [{ path: '/Users/tester/conf' }, { path: '/Users/tester/single.conf' }])
  assert.equal(host.calls[0].excludeSensitive, true)
  const manifest = JSON.parse(host.calls[0].manifestJson.content)
  assert.deepEqual(
    manifest.files.map((f) => f.relativeName).sort(),
    ['conf/a/settings.json', 'conf/b/settings.json', 'conf/sub/设置 文件.json', 'single.conf'].sort()
  )
  const a = manifest.files.find((f) => f.relativeName === 'conf/a/settings.json')
  assert.equal(a.sha256, backup.sha256Hex('A'))
  assert.deepEqual(res.excludedSensitivePaths, ['/Users/tester/conf/my_token.txt'])
})

test('system-backup: 两个来源同名时提前明确拒绝；宿主同名/符号链接错误不再显示为“安全策略”', async () => {
  const host = createFsHost({ x: { 'settings.json': '1', cfg: { 'a.json': '1' } }, y: { 'settings.json': '2', CFG: { 'a.json': '2' } } })
  const dupFiles = await backup.createExplicitBackupSnapshot(['/x/settings.json', '/y/settings.json'], '/out', {}, host)
  assert.equal(dupFiles.ok, false)
  assert.match(dupFiles.error, /位置相同（settings\.json）/)
  assert.match(dupFiles.error, /\/x\/settings\.json/)
  assert.match(dupFiles.error, /\/y\/settings\.json/)
  // 目录名仅大小写不同也视为冲突（Windows/macOS 恢复时会互相覆盖）
  const dupDirs = await backup.createExplicitBackupSnapshot(['/x/cfg', '/y/CFG'], '/out', {}, host)
  assert.equal(dupDirs.ok, false)
  assert.match(dupDirs.error, /CFG\/a\.json/)
  assert.equal(host.calls.length, 0)

  const hostDup = createFsHost({ x: { 'k.json': '1' } }, {
    tool_archive_create: async () => ({ success: false, error: { code: 'POLICY_VIOLATION', message: 'Duplicate archive entry name: "k.json"' } })
  })
  const hostDupRes = await backup.createExplicitBackupSnapshot(['/x/k.json'], '/out', {}, hostDup)
  assert.equal(hostDupRes.ok, false)
  assert.match(hostDupRes.error, /同名条目（k\.json）/)
  assert.doesNotMatch(hostDupRes.error, /安全策略/)

  const hostLink = createFsHost({ x: { d: { 'k.json': '1' } } }, {
    tool_archive_create: async () => ({ success: false, error: { code: 'POLICY_VIOLATION', message: 'Symbolic link input is forbidden when creating archive: "link"' } })
  })
  const linkRes = await backup.createExplicitBackupSnapshot(['/x/d'], '/out', {}, hostLink)
  assert.equal(linkRes.ok, false)
  assert.match(linkRes.error, /符号链接（link）/)
})

test('system-backup: 恶意 .. / 绝对路径 / 分隔符注入的条目名被拒绝，读目录失败如实报错', async () => {
  assert.equal(backup.buildArchiveRelativeName(['conf', 'a', 'settings.json']), 'conf/a/settings.json')
  assert.equal(backup.buildArchiveRelativeName(['conf', '..', 'x']), null)
  assert.equal(backup.buildArchiveRelativeName(['..']), null)
  assert.equal(backup.buildArchiveRelativeName(['conf', 'a/../../etc']), null)
  assert.equal(backup.buildArchiveRelativeName(['conf', 'a\\..\\x']), null)
  assert.equal(backup.buildArchiveRelativeName(['C:', 'x']), null)
  assert.equal(backup.buildArchiveRelativeName(['conf', 'a\0b']), null)
  assert.equal(backup.buildArchiveRelativeName(['', 'x']), null)
  assert.equal(backup.buildArchiveRelativeName([]), null)
  assert.equal(backup.buildArchiveRelativeName(['中文 目录', '文件 1.json']), '中文 目录/文件 1.json')

  // 宿主列目录返回了带 .. 的子项名：整次拒绝，不调用归档
  const evil = createFsHost({ conf: { 'ok.json': '1' } }, {
    filesystem_get_directory_contents: async () => ({ files: [{ name: '../../etc/passwd', isDirectory: false }] })
  })
  const evilRes = await backup.createExplicitBackupSnapshot(['/conf'], '/out', {}, evil)
  assert.equal(evilRes.ok, false)
  assert.match(evilRes.error, /无法安全写入快照/)
  assert.equal(evil.calls.length, 0)

  // 宿主返回绝对路径子项名：按其文件名归档到源目录之下
  const absHost = createFsHost({ conf: { 'ok.json': '1' } }, {
    filesystem_get_directory_contents: async () => ({ files: [{ name: '/conf/ok.json', isDirectory: false }] })
  })
  const absRes = await backup.createExplicitBackupSnapshot(['/conf'], '/out', {}, absHost)
  assert.equal(absRes.ok, true, absRes.error)
  assert.deepEqual(JSON.parse(absHost.calls[0].manifestJson.content).files.map((f) => f.relativeName), ['conf/ok.json'])

  // 来源本身与清单文件同名
  const reserved = createFsHost({ d: { 'ztools-snapshot-manifest.json': '{}' } })
  const reservedRes = await backup.createExplicitBackupSnapshot(['/d/ztools-snapshot-manifest.json'], '/out', {}, reserved)
  assert.equal(reservedRes.ok, false)
  assert.match(reservedRes.error, /快照清单文件同名/)

  // 列目录失败：如实失败，不把目录当文件糊过去
  const listFail = createFsHost({ conf: {} }, {
    filesystem_get_directory_contents: async () => ({ success: false, error: { code: 'PERMISSION_DENIED', message: 'denied' } })
  })
  const listFailRes = await backup.createExplicitBackupSnapshot(['/conf'], '/out', {}, listFail)
  assert.equal(listFailRes.ok, false)
  assert.match(listFailRes.error, /读取备份目录失败：\/conf/)
})

test('system-backup: 恢复保留嵌套层级（预览、回滚备份、清单校验都按相对路径），子目录同名清单按普通文件处理', async () => {
  const written = new Map()
  const manifest = {
    schemaVersion: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    files: [
      { path: '/src/conf/a/settings.json', relativeName: 'conf/a/settings.json', kind: 'file', sizeBytes: 1, sha256: backup.sha256Hex('A') },
      { path: '/src/conf/sub/设置 文件.json', relativeName: 'conf/sub/设置 文件.json', kind: 'file', sizeBytes: 6, sha256: backup.sha256Hex('中文') }
    ],
    excludedSensitivePaths: []
  }
  written.set('/R/ztools-snapshot-manifest.json', JSON.stringify(manifest))
  written.set('/R/conf/a/settings.json', 'A')
  written.set('/R/conf/sub/设置 文件.json', '中文')
  const copyCalls = []
  const extractCalls = []
  const host = {
    tool_archive_list: async () => ({
      entries: [
        { path: 'ztools-snapshot-manifest.json', sizeBytes: 10, isDirectory: false },
        { path: 'conf/', sizeBytes: 0, isDirectory: true },
        { path: 'conf/a/settings.json', sizeBytes: 1, isDirectory: false },
        { path: 'conf/sub/设置 文件.json', sizeBytes: 6, isDirectory: false },
        { path: 'conf/sub/ztools-snapshot-manifest.json', sizeBytes: 2, isDirectory: false }
      ]
    }),
    filesystem_file_exists: async ({ path: p }) => ({ exists: p === '/R/conf/a/settings.json' }),
    filesystem_copy_file: async (params) => { copyCalls.push(params); return { success: true } },
    tool_archive_extract: async (params) => { extractCalls.push(params); return { extractedCount: params.entries.length } },
    filesystem_read_file: async ({ path: p }) => ({ content: Buffer.from(written.get(p) ?? '').toString('base64') })
  }
  const preview = await backup.previewRestoreSnapshot('/B/snap.zip', '/R', host)
  assert.equal(preview.ok, true)
  assert.deepEqual(preview.entries.map((e) => e.targetPath), ['/R/conf/a/settings.json', '/R/conf/sub/设置 文件.json', '/R/conf/sub/ztools-snapshot-manifest.json'])
  assert.equal(preview.manifestEntry.entryPath, 'ztools-snapshot-manifest.json')
  assert.deepEqual(preview.conflicts.map((c) => c.entryPath), ['conf/a/settings.json'])

  const restored = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', host)
  assert.equal(restored.ok, true, restored.error)
  assert.equal(copyCalls.length, 1)
  assert.equal(copyCalls[0].sourcePath, '/R/conf/a/settings.json')
  assert.match(copyCalls[0].destPath, /^\/R\/\.ztools-rollback-\d+\/conf\/a\/settings\.json$/)
  assert.ok(extractCalls[0].entries.includes('conf/sub/设置 文件.json'))

  // 清单校验失败（内容被篡改）时自动回滚
  written.set('/R/conf/sub/设置 文件.json', 'tampered')
  const tampered = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', host)
  assert.equal(tampered.ok, false)
  assert.equal(tampered.error, 'RESTORE_VERIFY_FAILED')
})

test('system-backup: 同一目录带/不带末尾分隔符只入选一次，根目录保持不变', async () => {
  const { buildAuthorizedSources } = await import('../dist/logic.js')
  const { accepted } = buildAuthorizedSources(['/tmp/conf', '/tmp/conf/', '/tmp/conf//'])
  assert.equal(accepted.length, 1)
  assert.equal(accepted[0].path, '/tmp/conf')
  assert.equal(buildAuthorizedSources(['/']).accepted[0]?.path ?? '/', '/')
})
