// 本插件现行代码的宿主集成测试（从 packages/declarative-ui/tests/real-layout2-plugins.test.mjs 按插件拆出，导入改为本插件的 dist/）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as diskAnalyzer from '../dist/logic.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
function createRealHostStub(handlers = {}) {
  handlers = { system_list_volumes: async () => ({ volumes: [{ path: '/', label: 'Macintosh HD', fileSystem: 'APFS', totalBytes: 500 * 1024 ** 3, usedBytes: 100 * 1024 ** 3, availableBytes: 400 * 1024 ** 3, capacityGroup: 'disk3' }], partial: false, errors: [] }), ...handlers }
  const calls = []
  const dispatch = async (method, params) => {
    calls.push({ channel: method, payload: params })
    if (typeof handlers[method] === 'function') {
      return await handlers[method](params)
    }
    if (method in handlers) {
      return handlers[method]
    }
    throw new Error(`CHANNEL_NOT_IMPLEMENTED: ${method}`)
  }

  const stub = {
    __isRealHost: true,
    calls,
    transport: {
      call: dispatch
    }
  }

  for (const key of Object.keys(handlers)) {
    stub[key] = (params) => dispatch(key, params)
  }

  return stub
}

test("disk-analyzer: 插件不再保留旧 AnalyzerPlugin DLL 调用入口", async () => {
  assert.equal(diskAnalyzer.DLL_PLUGIN_NAME, undefined)
  assert.equal(diskAnalyzer.invokeNativeCapability, undefined)
  assert.equal(diskAnalyzer.getCapabilityItems, undefined)
  assert.equal(diskAnalyzer.validateInvocationPayload, undefined)
  const dllHost = createRealHostStub({
    system_get_path: () => '/Users/tester/Downloads',
    system_search_files: () => ({ files: [], subdirs: [], total_matches: 0 }),
    dllplugin_call: () => {
      throw new Error('不应调用旧 DLL 接口')
    }
  })
  await diskAnalyzer.fetchDiskAnalysisSnapshot(dllHost)
  assert.equal(dllHost.calls.some((c) => c.channel === 'dllplugin_call'), false)
})

// ---- 宿主 dir: 扫描截断：如实标注抽样，不把抽样当全盘结果；macOS 额外扫描 ~/Library/Caches ----
function dirPayload(dir, { truncated = false, approximate = false, visited = 0 } = {}) {
  return {
    success: true,
    data: {
      query: `dir:${dir}`,
      files: [{ name: 'big.bin', path: `${dir}/big.bin`, size: 10 * 1024 * 1024, is_dir: false, mtime: 1 }],
      count: 1,
      total_matches: 1,
      total_bytes: 10 * 1024 * 1024,
      subdirs: [{ name: 'deep', path: `${dir}/deep`, file_count: 3, total_bytes: 40 * 1024 * 1024, ...(approximate ? { approximate: true } : {}) }],
      truncated,
      approximate,
      visited_entries: visited,
      max_entries: 2000
    }
  }
}

function macHost(scanned, options) {
  return createRealHostStub({
    system_get_path: ({ name }) => ({ success: true, data: name === 'home' ? '/Users/tester' : name === 'temp' ? '' : `/Users/tester/${name[0].toUpperCase()}${name.slice(1)}` }),
    system_search_files: ({ query }) => {
      const dir = query.slice(4)
      scanned.push(dir)
      return dirPayload(dir, options(dir))
    }
  })
}

test('disk-analyzer: 宿主扫描截断时快照标记 sampled 与已扫描条目数，子目录近似体积透传', async () => {
  const scanned = []
  const snap = await diskAnalyzer.fetchDiskAnalysisSnapshot(macHost(scanned, (dir) =>
    dir.endsWith('/Downloads') ? { truncated: true, approximate: true, visited: 2000 } : { visited: 12 }))
  assert.ok(scanned.includes('/Users/tester/Library/Caches'), `scanned: ${scanned.join(', ')}`)
  assert.equal(snap.sampled, true)
  assert.equal(snap.scannedEntries, 2000 + 12 * (scanned.length - 1))
  const downloadsDeep = snap.topDirectories.find((dir) => dir.path === '/Users/tester/Downloads/deep')
  assert.equal(downloadsDeep.approximate, true)
  const docsDeep = snap.topDirectories.find((dir) => dir.path === '/Users/tester/Documents/deep')
  assert.equal(docsDeep.approximate, undefined)
})

test('disk-analyzer: 宿主完整扫描（未截断）时不标抽样；畸形截断字段不被当成 true', async () => {
  const scanned = []
  const snap = await diskAnalyzer.fetchDiskAnalysisSnapshot(macHost(scanned, () => ({ visited: 5 })))
  assert.equal(snap.sampled, undefined)
  assert.equal(snap.scannedEntries, undefined)
  const garbage = createRealHostStub({
    system_get_path: () => ({ success: true, data: '/Users/tester/Downloads' }),
    system_search_files: ({ query }) => {
      const payload = dirPayload(query.slice(4))
      payload.data.truncated = 'yes'
      payload.data.visited_entries = 'many'
      return payload
    }
  })
  const garbageSnap = await diskAnalyzer.fetchDiskAnalysisSnapshot(garbage)
  assert.equal(garbageSnap.sampled, undefined)
})

test('disk-analyzer: scanRealDirectoryTree 透传 scan_error 与顶层 approximate，非系统盘截断保留有效大文件，清单含 shell 权限', async () => {
  const { scanRealDirectoryTree } = await import('../dist/directory-scan.js')
  const host = createRealHostStub({
    system_search_files: () => ({
      success: true,
      data: {
        files: [{ name: 'big.iso', path: 'D:\\Videos\\big.iso', is_dir: false, size: 512 * 1024 * 1024, mtime: 1700000000 }],
        subdirs: [],
        truncated: true,
        approximate: true,
        visited_entries: 2000,
        scan_error: '部分子目录无权限'
      }
    })
  })
  const tree = await scanRealDirectoryTree('D:\\', 100, host)
  assert.equal(tree.approximate, true)
  assert.equal(tree.error, '部分子目录无权限')

  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../plugin.json'), 'utf8'))
  assert.ok(manifest.permissions.includes('shell'), 'plugin.json 必须声明 shell 权限')

  // 验证真实宿主（无 hostOverride）下 Windows D:\ 截断仍保留非受保护大文件并标 sampled，且过滤受保护系统文件
  const { createHost } = await import('../../shared/test-harness.mjs')
  const realHost = createHost()
  try {
    realHost.ipc.system_list_volumes = async () => ({
      volumes: [
        { path: 'C:\\', label: 'OS', fileSystem: 'NTFS', totalBytes: 256e9, usedBytes: 120e9, availableBytes: 136e9 },
        { path: 'D:\\', label: 'Data', fileSystem: 'NTFS', totalBytes: 512e9, usedBytes: 200e9, availableBytes: 312e9 }
      ],
      partial: false,
      errors: []
    })
    realHost.ipc.system_get_path = async ({ name }) => ({ success: true, path: `C:\\Users\\Tester\\${name}` })
    realHost.ipc.system_list_common_folders = async () => ({ folders: [] })
    realHost.ipc.system_search_files = async ({ query }) => {
      if (query === 'dir:D:\\') {
        return {
          files: [{ name: 'movie.mkv', path: 'D:\\Media\\movie.mkv', is_dir: false, size: 900 * 1024 * 1024, mtime: 1700000000 }],
          subdirs: [],
          truncated: true,
          approximate: true,
          visited_entries: 2000
        }
      }
      if (query === 'dir:C:\\') {
        return {
          files: [{ name: 'kernel32.dll', path: 'C:\\Windows\\System32\\kernel32.dll', is_dir: false, size: 10 * 1024 * 1024, mtime: 1700000000 }],
          subdirs: [],
          truncated: true,
          visited_entries: 2000
        }
      }
      return { files: [], subdirs: [], truncated: false, visited_entries: 0 }
    }
    const snap = await diskAnalyzer.fetchDiskAnalysisSnapshot()
    assert.equal(snap.sampled, true)
    assert.ok(snap.files.some((f) => f.path === 'D:\\Media\\movie.mkv'), 'D:\\ 截断时应保留非受保护大文件')
    assert.equal(snap.files.some((f) => f.path === 'C:\\Windows\\System32\\kernel32.dll'), false, '截断系统盘根的受保护系统文件应跳过')
  } finally {
    realHost.reset()
  }
})
