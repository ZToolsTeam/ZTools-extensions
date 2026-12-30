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

test('system-backup: 源文件超过读取限制或缺少内容时停止，不生成缺少摘要的快照', async () => {
  for (const reply of [{ success: false, error: 'File exceeds 16 MiB IPC limit' }, { success: true }]) {
    let created = false
    const host = {
      filesystem_directory_exists: async () => ({ exists: false }),
      filesystem_read_file: async () => reply,
      tool_archive_create: async () => {
        created = true
        return { outputBytes: 55, entryCount: 1 }
      }
    }
    const result = await backup.createExplicitBackupSnapshot(['/cfg/config.db'], '/B', {}, host)
    assert.equal(created, false)
    assert.equal(result.ok, false)
    assert.ok(result.message.includes('/cfg/config.db'))
  }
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

  const restoreRes = await backup.restoreBackupSnapshot('D:\\Backups\\snap.zip', 'D:\\Restore', preview, rollbackHost)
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
      { path: '/src/conf/sub/设置 文件.json', relativeName: 'conf/sub/设置 文件.json', kind: 'file', sizeBytes: 6, sha256: backup.sha256Hex('中文') },
      { path: '/src/conf/sub/ztools-snapshot-manifest.json', relativeName: 'conf/sub/ztools-snapshot-manifest.json', kind: 'file', sizeBytes: 2, sha256: backup.sha256Hex('{}') }
    ],
    excludedSensitivePaths: []
  }
  written.set('/R/ztools-snapshot-manifest.json', JSON.stringify(manifest))
  written.set('/R/conf/a/settings.json', 'A')
  written.set('/R/conf/sub/设置 文件.json', '中文')
  written.set('/R/conf/sub/ztools-snapshot-manifest.json', '{}')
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

  const restored = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', preview, host)
  assert.equal(restored.ok, true, restored.error)
  assert.equal(copyCalls.length, 1)
  assert.equal(copyCalls[0].sourcePath, '/R/conf/a/settings.json')
  assert.match(copyCalls[0].destPath, /^\/R\/\.ztools-rollback-\d+\/conf\/a\/settings\.json$/)
  assert.equal(restored.extractedCount, 4)
  assert.deepEqual(extractCalls[0].entries, ['conf/a/settings.json'])
  assert.equal(extractCalls[0].overwrite, true)
  assert.equal(extractCalls[1].overwrite, false)
  assert.notEqual(extractCalls[0].taskId, extractCalls[1].taskId)
  assert.deepEqual(extractCalls[1].entries, ['conf/sub/设置 文件.json', 'conf/sub/ztools-snapshot-manifest.json', backup.SNAPSHOT_MANIFEST_FILENAME])

  // 清单校验失败（内容被篡改）时自动回滚
  written.set('/R/conf/sub/设置 文件.json', 'tampered')
  const tampered = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', preview, host)
  assert.equal(tampered.ok, false)
  assert.equal(tampered.error, 'RESTORE_VERIFY_FAILED')

  // 同一组恢复输入覆盖大小写敏感卷、合法空文件与畸形清单。
  written.set('/R/conf/sub/设置 文件.json', '中文')
  const entries = (await host.tool_archive_list()).entries
  const filename = 'ZTools-Snapshot-Manifest.json'
  entries[0].path = filename
  entries.push({ path: 'conf/empty', sizeBytes: 0, isDirectory: false })
  host.tool_archive_list = async () => ({ entries })
  const approved = await backup.previewRestoreSnapshot('/B/snap.zip', '/R', host)
  written.delete('/R/ztools-snapshot-manifest.json')
  written.set('/R/conf/empty', '')
  const valid = [...manifest.files, {
    kind: 'file', relativeName: 'conf/empty', sizeBytes: 0, sha256: backup.sha256Hex('')
  }]
  written.set('/R/' + filename, JSON.stringify({ ...manifest, files: valid }))
  const withEmpty = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', approved, host)
  assert.equal(withEmpty.ok, true, withEmpty.error)
  for (const files of [[], [null, ...valid.slice(1)], valid.slice(1), [...valid, valid[0]],
    [valid[1], ...valid.slice(1)], [{ ...valid[0], relativeName: 'unlisted.txt' }, ...valid.slice(1)]]) {
    written.set('/R/' + filename, JSON.stringify({ ...manifest, files }))
    const invalid = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', approved, host)
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error, 'MANIFEST_INVALID')
    assert.equal(invalid.rolledBack, true)
  }

  host.filesystem_copy_file = async ({ sourcePath }) => {
    if (sourcePath.includes('.ztools-rollback-')) throw new Error('写入失败')
    return { success: true }
  }
  const partial = await backup.restoreBackupSnapshot('/B/snap.zip', '/R', approved, host)
  assert.equal(partial.ok, false)
  assert.equal(partial.rolledBack, false)
  assert.equal(partial.error, 'MANIFEST_INVALID')
  assert.ok(partial.rollbackDir && partial.message.includes(partial.rollbackDir))
  assert.match(partial.message, /手动核对/)
})

test('system-backup: 同一目录带/不带末尾分隔符只入选一次，根目录保持不变', async () => {
  const { buildAuthorizedSources } = await import('../dist/logic.js')
  const { accepted } = buildAuthorizedSources(['/tmp/conf', '/tmp/conf/', '/tmp/conf//'])
  assert.equal(accepted.length, 1)
  assert.equal(accepted[0].path, '/tmp/conf')
  assert.equal(buildAuthorizedSources(['/']).accepted[0]?.path ?? '/', '/')
})

test('system-backup: 复核归档、路径、条目元数据和冲突身份，任一变化都必须在首笔写入前中止', async () => {
  const manifest = { path: 'ztools-snapshot-manifest.json', sizeBytes: 9 }
  const settings = { path: 'settings.json', sizeBytes: 10, compressedBytes: 5, mtimeMs: 10 }
  const extra = { path: 'extra.cfg', sizeBytes: 0 }
  const original = [manifest, settings, extra]
  const writes = []
  let entries = original
  let conflict = '/out/settings.json'
  const host = {
    tool_archive_list: async () => ({ entries }),
    filesystem_file_exists: async ({ path }) => ({ exists: path === conflict }),
    filesystem_copy_file: async (params) => { writes.push(params) },
    tool_archive_extract: async (params) => { writes.push(params) }
  }
  const preview = await backup.previewRestoreSnapshot('/snap.zip', '/out', host)
  assert.equal(preview.ok, true)
  assert.equal(preview.conflicts.length, 1)

  const expectChanged = async (archive = '/snap.zip', destination = '/out', approved = preview) => {
    const result = await backup.restoreBackupSnapshot(archive, destination, approved, host)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'RESTORE_PREVIEW_CHANGED')
    assert.match(result.message, /刷新冲突预览/)
    assert.equal(result.backedUpConflicts, 0)
    assert.equal(result.rolledBack, false)
    assert.deepEqual(writes, [])
  }
  await expectChanged('/different.zip')
  await expectChanged('/snap.zip', '/other')
  await expectChanged('/snap.zip', '/out', { ...preview, conflicts: [] })
  await expectChanged('/snap.zip', '/out', null)
  for (entries of [
    [manifest, settings],
    [...original, { path: 'new.cfg', sizeBytes: 3 }],
    [manifest, { ...settings, path: 'renamed.cfg' }, extra],
    [manifest, { ...settings, sizeBytes: 11 }, extra],
    [manifest, { ...settings, compressedBytes: 6 }, extra],
    [manifest, { ...settings, mtimeMs: 12 }, extra],
    [{ ...manifest, sizeBytes: 10 }, settings, extra]
  ]) await expectChanged()
  entries = original
  conflict = '/out/extra.cfg'
  await expectChanged()
  conflict = ''
  await expectChanged()

  for (const probe of [{}, { exists: 'false' }, { success: false, error: { code: 'PERMISSION_DENIED', message: '禁止访问' } }]) {
    host.filesystem_file_exists = async () => probe
    const result = await backup.restoreBackupSnapshot('/snap.zip', '/out', preview, host)
    assert.equal(result.ok, false)
    assert.match(result.message, /无法检查目标文件|禁止访问/)
  }
  assert.deepEqual(writes, [])
})

test('system-backup: 已确认的根清单冲突与其他冲突共用回滚机制，缺失或重复根清单不能写入', async () => {
  const manifest = { path: 'ztools-snapshot-manifest.json', sizeBytes: 9 }
  const settings = { path: 'settings.json', sizeBytes: 10 }
  const copies = []
  const extracts = []
  let entries = [manifest, settings]
  const host = {
    tool_archive_list: async () => ({ entries }),
    filesystem_file_exists: async ({ path }) => ({ exists: path === '/out/' + manifest.path }),
    filesystem_copy_file: async params => { copies.push(params); return { success: true } },
    tool_archive_extract: async params => {
      extracts.push(params)
      throw new Error('磁盘空间不足')
    }
  }
  const preview = await backup.previewRestoreSnapshot('/snap.zip', '/out', host)
  assert.equal(preview.ok, true)
  assert.equal(preview.manifestEntry.isConflict, true)
  assert.deepEqual(preview.conflicts, [preview.manifestEntry])
  for (entries of [[settings], [manifest, manifest, settings]]) {
    const blocked = await backup.restoreBackupSnapshot('/snap.zip', '/out', preview, host)
    assert.equal(blocked.ok, false)
    assert.deepEqual(copies, [])
    assert.deepEqual(extracts, [])
  }
  entries = [manifest, settings]
  const failed = await backup.restoreBackupSnapshot('/snap.zip', '/out', preview, host)
  assert.equal(failed.ok, false)
  assert.equal(failed.rolledBack, true)
  assert.equal(failed.backedUpConflicts, 1)
  assert.equal(extracts.length, 1)
  assert.deepEqual(extracts[0].entries, [manifest.path])
  assert.equal(extracts[0].overwrite, true)
  assert.equal(copies.length, 2)
  assert.equal(copies[0].sourcePath, '/out/' + manifest.path)
  assert.equal(copies[0].destPath, copies[1].sourcePath)
  assert.equal(copies[1].destPath, copies[0].sourcePath)
})

test('system-backup: 目录中的受保护文件和宿主无法排除的自定义私钥不能随目录写入', async () => {
  const cfg = createFsHost({ cfg: { nested: { hosts: 'blocked' }, 'app.ini': 'hello' } })
  const blocked = await backup.createExplicitBackupSnapshot(['/cfg'], '/out', { includeSensitiveConfirmed: true }, cfg)
  assert.equal(blocked.ok, false)
  assert.match(blocked.error, /hosts/)
  assert.equal(cfg.calls.length, 0)
  const folder = createFsHost({ cfg: { hosts: { 'profile.json': '{}' } } })
  const nested = await backup.createExplicitBackupSnapshot(['/cfg'], '/out', {}, folder)
  assert.equal(nested.ok, true, nested.error)
  assert.deepEqual(nested.includedPaths, ['/cfg/hosts/profile.json'])
  const ssh = createFsHost({ '.ssh': { id_work: 'secret', 'id_work.pub': 'public', config: 'cfg' } })
  const refused = await backup.createExplicitBackupSnapshot(['/.ssh'], '/out', {}, ssh)
  assert.equal(refused.ok, false)
  assert.match(refused.error, /id_work/)
  assert.equal(ssh.calls.length, 0)
  const confirmed = await backup.createExplicitBackupSnapshot(['/.ssh'], '/out', { includeSensitiveConfirmed: true }, ssh)
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.manifest.files.length, 3)
  assert.equal(ssh.calls[0].excludeSensitive, false)
  const safe = createFsHost({ '.ssh': { id_rsa: 'secret', 'id_work.pub': 'public' } })
  const result = await backup.createExplicitBackupSnapshot(['/.ssh'], '/out', {}, safe)
  assert.equal(result.ok, true)
  assert.deepEqual(result.includedPaths, ['/.ssh/id_work.pub'])
})

test('system-backup: 创建与预览均遵守宿主解压筛选项上限（含根清单）以及连续两点限制', async () => {
  for (const names of [['foo..conf'], Array.from({ length: 4096 }, (_, i) => 'file' + i)]) {
    let reads = 0
    const host = createFsHost({ cfg: Object.fromEntries(names.map(name => [name, 'x'])) }, {
      filesystem_read_file: async () => { reads++; return { content: '' } },
      tool_archive_list: async () => ({ entries: [
        { path: backup.SNAPSHOT_MANIFEST_FILENAME },
        ...names.map(name => ({ path: 'cfg/' + name }))
      ] })
    })
    const created = await backup.createExplicitBackupSnapshot(['/cfg'], '/out', {}, host)
    assert.equal(created.ok, false)
    assert.equal(host.calls.length, 0)
    assert.equal(reads, 0)
    const preview = await backup.previewRestoreSnapshot('/B/a.zip', '/out', host)
    assert.equal(preview.ok, false)
    for (const error of [created.error, preview.error]) assert.match(error, names.length === 1 ? /foo\.\.conf/ : /4095/)
  }
})

test('system-backup: 复核后新增同名文件时禁止覆盖，混合冲突也只覆盖已经确认并备份的文件', async () => {
  for (const existing of [false, true]) {
    const disk = new Map(existing ? [['/out/old.ini', 'original']] : [])
    const groups = []
    const host = {
      tool_archive_list: async () => ({ entries: ['old.ini', 'new.ini', backup.SNAPSHOT_MANIFEST_FILENAME].map(path => ({ path })) }),
      filesystem_file_exists: async ({ path }) => ({ exists: disk.has(path) }),
      filesystem_copy_file: async ({ sourcePath, destPath }) => {
        disk.set(destPath, disk.get(sourcePath))
        return { success: true }
      },
      tool_archive_extract: async ({ entries, overwrite }) => {
        groups.push({ entries, overwrite })
        if (!disk.has('/out/new.ini')) disk.set('/out/new.ini', 'created-late')
        if (!overwrite && entries.some(name => disk.has('/out/' + name))) throw new Error('同名文件已存在')
        for (const name of entries) disk.set('/out/' + name, 'snapshot')
        return { extractedCount: entries.length }
      }
    }
    const preview = await backup.previewRestoreSnapshot('/snap.zip', '/out', host)
    const result = await backup.restoreBackupSnapshot('/snap.zip', '/out', preview, host)
    assert.equal(result.ok, false)
    assert.equal(disk.get('/out/new.ini'), 'created-late')
    assert.equal(groups.find(g => g.entries.includes('new.ini')).overwrite, false)
    assert.deepEqual(groups.filter(g => g.overwrite).flatMap(g => g.entries), existing ? ['old.ini'] : [])
    if (existing) {
      assert.equal(disk.get('/out/old.ini'), 'original')
      assert.equal(result.rolledBack, true)
    }
  }
})
