import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as archive from '../dist/index.js'

setRuntimeLocale('zh-CN')
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeCaps(with7z) {
  const exts = with7z ? ['7z-family'] : []
  return {
    contractVersion: 1,
    platform: 'windows',
    domains: ['archive'],
    capabilities: [
      { primitiveId: 'archive.list', domain: 'archive', summary: 'list', ipcMethods: ['tool_archive_list'], requiredPermissions: ['fs'], status: 'ready', optionalExtensions: exts },
      { primitiveId: 'archive.extract', domain: 'archive', summary: 'extract', ipcMethods: ['tool_archive_extract'], requiredPermissions: ['fs'], status: 'ready', optionalExtensions: exts },
      { primitiveId: 'archive.create', domain: 'archive', summary: 'create', ipcMethods: ['tool_archive_create'], requiredPermissions: ['fs'], status: with7z ? 'ready' : 'needs_provisioning', optionalExtensions: exts }
    ]
  }
}

function makeArchiveHost() {
  const calls = []
  const host = {
    tool_archive_list: async (params) => {
      calls.push({ method: 'tool_archive_list', params })
      return {
        success: true,
        data: {
          format: 'zip',
          encrypted: false,
          totalEntries: 2,
          totalUncompressedBytes: 3000,
          entries: [
            { path: 'docs/readme.md', sizeBytes: 1000, compressedBytes: 400, isDirectory: false, encrypted: false },
            { path: '../evil.txt', sizeBytes: 2000, compressedBytes: 800, isDirectory: false, encrypted: false }
          ]
        }
      }
    },
    tool_archive_extract: async (params) => {
      calls.push({ method: 'tool_archive_extract', params })
      return {
        success: true,
        data: { taskId: params.taskId, extractedCount: 1, totalBytes: 1000, outputDir: params.outputDir.path }
      }
    },
    tool_archive_create: async (params) => {
      calls.push({ method: 'tool_archive_create', params })
      return {
        success: true,
        data: { taskId: params.taskId, outputBytes: 2450, entryCount: params.inputs.length, format: params.format }
      }
    },
    tool_runtime_ensure: async (params) => {
      calls.push({ method: 'tool_runtime_ensure', params })
      return { success: true, data: { primitiveId: params.primitiveId, status: 'ready', provisioned: true } }
    },
    tool_task_cancel: async (params) => {
      calls.push({ method: 'tool_task_cancel', params })
      return { success: true, data: { taskId: params.taskId, cancelled: true } }
    }
  }
  return { host, calls }
}

test('archive-manager: 清单与源码彻底去 DLL 化，声明 archive.* 原语且一期仅 Windows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['archive.list', 'archive.extract', 'archive.create'])
  assert.equal(manifest.minAppVersion, '1.3.0.4')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  assert.ok(manifest.permissions.includes('fs'))
  assert.ok(manifest.permissions.includes('dialog'))
  const logicSrc = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSrc.includes('dllplugin_call'), false)
  assert.equal(logicSrc.includes('ArchiveManagerPlugin'), false)
})

test('archive-manager: 列表、路径穿越拦截、解压与全新压缩打包工作流', async () => {
  const { host, calls } = makeArchiveHost()

  const inspected = await archive.inspectArchiveEntries('D:\\Work\\bundle.zip', {}, host)
  assert.equal(inspected.ok, true)
  assert.equal(inspected.traversalRiskCount, 1)
  assert.equal(inspected.entries[1].hasPathTraversalRisk, true)

  // 越界条目解压必须直接拦截，绝不发给宿主
  const blockedExtract = await archive.extractArchiveEntries('D:\\Work\\bundle.zip', { entries: ['../evil.txt'] }, host)
  assert.equal(blockedExtract.ok, false)
  assert.deepEqual(blockedExtract.blockedEntries, ['../evil.txt'])
  assert.equal(calls.some((c) => c.method === 'tool_archive_extract'), false)

  // 正常勾选条目解压
  const okExtract = await archive.extractArchiveEntries(
    'D:\\Work\\bundle.zip',
    { entries: ['docs/readme.md'], outputDir: 'D:\\Work\\out', password: 'secret' },
    host
  )
  assert.equal(okExtract.ok, true)
  assert.equal(okExtract.extractedCount, 1)

  // 全新压缩打包工作流（含 compressionLevel、7z 与密码）
  const created = await archive.createArchivePackage(
    ['D:\\Work\\a.txt', 'D:\\Work\\dir'],
    { outputPath: 'D:\\Work\\pack.7z', format: '7z', compressionLevel: 9, password: 'pw', capabilities: makeCaps(true) },
    host
  )
  assert.equal(created.ok, true)
  assert.equal(created.outputBytes, 2450)
  const createCall = calls.find((c) => c.method === 'tool_archive_create')
  assert.equal(createCall.params.format, '7z')
  assert.equal(createCall.params.compressionLevel, 9)
  assert.equal(createCall.params.password, 'pw')
})

test('archive-manager: 无 7z-family 特性时降级隐藏 7z/加密选项，并支持按需准备 7zz 与取消任务', async () => {
  const { host, calls } = makeArchiveHost()
  const zipOnlyCaps = makeCaps(false)

  assert.equal(archive.has7zFamilyExtension(zipOnlyCaps), false)
  assert.deepEqual(archive.getAvailableCreateFormats(zipOnlyCaps).map((f) => f.value), ['zip'])
  assert.deepEqual(archive.getSupportedArchiveExtensions(zipOnlyCaps), ['.zip'])

  // 无 7z-family 时拒绝创建 7z 与加密归档
  const blocked7z = await archive.createArchivePackage(['D:\\Work\\a.txt'], { format: '7z', capabilities: zipOnlyCaps }, host)
  assert.equal(blocked7z.ok, false)
  const blockedPwd = await archive.createArchivePackage(['D:\\Work\\a.txt'], { format: 'zip', password: '123', capabilities: zipOnlyCaps }, host)
  assert.equal(blockedPwd.ok, false)

  // 按需准备与取消任务
  const ensured = await archive.ensureArchiveExtensionEngine(host)
  assert.equal(ensured.ok, true)
  assert.equal(calls.filter((c) => c.method === 'tool_runtime_ensure').length, 3)

  const cancelled = await archive.cancelActiveArchiveTask('arc_task_7', host)
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.cancelled, true)
})

test('archive-manager: 拼接同名子目录与目标已存在友好错误提示', async () => {
  assert.equal(
    archive.resolveExtractOutputDir('C:\\Users\\Demo\\Desktop', 'D:\\Downloads\\bundle.zip', true),
    'C:\\Users\\Demo\\Desktop\\bundle'
  )
  assert.equal(
    archive.resolveExtractOutputDir('C:\\Users\\Demo\\Desktop\\bundle', 'D:\\Downloads\\bundle.zip', true),
    'C:\\Users\\Demo\\Desktop\\bundle'
  )
  assert.equal(
    archive.resolveExtractOutputDir('C:\\Users\\Demo\\Desktop', 'D:\\Downloads\\bundle.zip', false),
    'C:\\Users\\Demo\\Desktop'
  )

  const conflictHost = {
    tool_archive_extract: async () => ({
      success: false,
      error: '操作不符合宿主安全策略，已拒绝执行',
      errorCode: 'INVALID_REQUEST',
      errorDetails: { reason: 'FILE_ALREADY_EXISTS' }
    })
  }
  const res = await archive.extractArchiveEntries('D:\\Work\\bundle.zip', { outputDir: 'D:\\Work\\out' }, conflictHost)
  assert.equal(res.ok, false)
  assert.match(res.error, /已存在同名文件/)
})
