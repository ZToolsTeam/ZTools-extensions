// 多线程下载宿主薄原语逻辑测试：覆盖多线程下载、暂停/恢复/取消、不支持协议拒绝、目录选择与无宿主报错
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalStorage, setRuntimeLocale } from '@ztools/declarative-ui'
import * as multiDownload from '../dist/logic.js'

setRuntimeLocale('zh-CN')

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function createHostStub(handlers = {}) {
  const calls = []
  const dispatch = async (method, params) => {
    calls.push({ method, params })
    if (typeof handlers[method] === 'function') {
      return await handlers[method](params)
    }
    if (method in handlers) {
      return handlers[method]
    }
    throw new Error(`CHANNEL_NOT_IMPLEMENTED: ${method}`)
  }
  const stub = {
    calls,
    transport: { call: dispatch }
  }
  for (const key of Object.keys(handlers)) {
    stub[key] = (params) => dispatch(key, params)
  }
  return stub
}

const callsOf = (host, method) => host.calls.filter((c) => c.method === method)

test('multi-download: plugin.json 符合双端薄原语规范且无 draft/dllloader 遗留', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['download.transfer'])
  assert.equal(manifest.minAppVersion, '1.3.0.0')
  assert.equal(manifest.draft, undefined)
  assert.equal(manifest.draftReason, undefined)
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(
    manifest.targets.map((item) => item.id).sort(),
    ['macos-electron-any', 'windows-electron-any']
  )
})

test('multi-download: 正常多线程 HTTP/HTTPS 下载、暂停、恢复、取消与状态查询真相源', async () => {
  const tasks = new Map()
  const host = createHostStub({
    tool_runtime_capabilities: () => ({
      contractVersion: 1,
      platform: 'windows',
      domains: ['download'],
      capabilities: [
        {
          primitiveId: 'download.transfer',
          domain: 'download',
          summary: 'Multi-connection transfer',
          ipcMethods: [
            'tool_download_transfer_add',
            'tool_download_transfer_pause',
            'tool_download_transfer_resume',
            'tool_download_transfer_cancel',
            'tool_download_transfer_status'
          ],
          requiredPermissions: ['network'],
          status: 'ready',
          optionalExtensions: ['resumable-persist']
        }
      ]
    }),
    tool_download_transfer_add: (params) => {
      const record = {
        taskId: params.taskId || 'dl_1',
        url: params.url,
        fileName: params.fileName || 'ubuntu.iso',
        state: 'running',
        downloadedBytes: 1024,
        totalBytes: 1048576,
        speedBytesPerSec: 524288,
        connections: params.maxConnections,
        createdAt: 1000,
        updatedAt: 1001
      }
      tasks.set(record.taskId, record)
      return record
    },
    tool_download_transfer_pause: ({ taskId }) => {
      const next = { ...tasks.get(taskId), state: 'paused', speedBytesPerSec: 0, updatedAt: 1002 }
      tasks.set(taskId, next)
      return next
    },
    tool_download_transfer_resume: ({ taskId }) => {
      const next = { ...tasks.get(taskId), state: 'running', speedBytesPerSec: 262144, updatedAt: 1003 }
      tasks.set(taskId, next)
      return next
    },
    tool_download_transfer_cancel: ({ taskId }) => {
      const next = { ...tasks.get(taskId), state: 'cancelled', speedBytesPerSec: 0, updatedAt: 1004 }
      tasks.set(taskId, next)
      return next
    },
    tool_download_transfer_status: ({ taskId } = {}) => ({
      tasks: taskId ? [tasks.get(taskId)].filter(Boolean) : Array.from(tasks.values())
    })
  })

  const cap = await multiDownload.probeDownloadTransferCapability(host)
  assert.equal(cap.status, 'ready')
  assert.equal(cap.resumablePersist, true)

  const added = await multiDownload.addDownloadTransfer(
    {
      url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.iso',
      outputDir: 'D:\\Downloads',
      fileName: 'ubuntu-24.04.iso',
      maxConnections: 16,
      maxRateBytesPerSec: 5 * 1024 * 1024,
      overwrite: true
    },
    host
  )
  assert.equal(added.ok, true)
  assert.equal(added.data.taskId, 'dl_1')
  assert.equal(added.data.connections, 16)
  assert.deepEqual(callsOf(host, 'tool_download_transfer_add')[0].params, {
    url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.iso',
    outputDir: { path: 'D:\\Downloads' },
    fileName: 'ubuntu-24.04.iso',
    maxConnections: 16,
    maxRateBytesPerSec: 5 * 1024 * 1024,
    overwrite: true
  })

  const paused = await multiDownload.pauseDownloadTransfer('dl_1', host)
  assert.equal(paused.ok, true)
  assert.equal(paused.data.state, 'paused')

  const resumed = await multiDownload.resumeDownloadTransfer('dl_1', host)
  assert.equal(resumed.ok, true)
  assert.equal(resumed.data.state, 'running')

  const status = await multiDownload.fetchDownloadTransferStatus(undefined, host)
  assert.equal(status.ok, true)
  assert.equal(status.data.length, 1)
  assert.equal(status.data[0].state, 'running')

  const cancelled = await multiDownload.cancelDownloadTransfer('dl_1', host)
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.data.state, 'cancelled')
})

test('multi-download: magnet 与 ftp 链接明确拒绝并提示一期仅支持 HTTP/HTTPS，绝不调用下载 IPC', async () => {
  const host = createHostStub({
    tool_download_transfer_add: () => {
      throw new Error('不应调用下载接口')
    }
  })

  const magnetRes = await multiDownload.addDownloadTransfer(
    {
      url: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      outputDir: 'D:\\Downloads',
      maxConnections: 8
    },
    host
  )
  assert.equal(magnetRes.ok, false)
  assert.equal(magnetRes.errorCode, 'UNSUPPORTED_PROTOCOL')
  assert.match(magnetRes.message, /一期仅支持 HTTP\/HTTPS.*磁力/)

  const ftpRes = await multiDownload.addDownloadTransfer(
    {
      url: 'ftp://mirror.example.com/archive.tar.gz',
      outputDir: 'D:\\Downloads',
      maxConnections: 8
    },
    host
  )
  assert.equal(ftpRes.ok, false)
  assert.equal(ftpRes.errorCode, 'UNSUPPORTED_PROTOCOL')
  assert.match(ftpRes.message, /一期仅支持 HTTP\/HTTPS.*FTP/)
  assert.equal(host.calls.length, 0)
})

test('multi-download: 通过 window_show_select_folder_dialog 选择目录并拦截受保护系统目录', async () => {
  const host = createHostStub({
    window_show_select_folder_dialog: (params) => {
      assert.equal(params.defaultPath, '/Users/demo')
      return { canceled: false, folderPath: '/Users/demo/Downloads' }
    }
  })
  const picked = await multiDownload.selectDownloadOutputDir('/Users/demo', host)
  assert.equal(picked.ok, true)
  assert.equal(picked.data.directoryPath, '/Users/demo/Downloads')

  const sysHost = createHostStub({
    window_show_select_folder_dialog: () => ({ canceled: false, folderPath: 'C:\\Windows\\System32' })
  })
  const blocked = await multiDownload.selectDownloadOutputDir('', sysHost)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.errorCode, 'FORBIDDEN_TARGET')
})

test('multi-download: 无宿主环境时所有薄原语操作明确报错，不返回假成功', async () => {
  const cap = await multiDownload.probeDownloadTransferCapability()
  assert.equal(cap.status, 'unsupported')
  assert.match(cap.error, /未连接到 ZTools 宿主环境/)

  const add = await multiDownload.addDownloadTransfer({
    url: 'https://example.com/file.zip',
    outputDir: 'D:\\Downloads',
    maxConnections: 4
  })
  assert.equal(add.ok, false)
  assert.equal(add.errorCode, 'HOST_REQUIRED')

  const status = await multiDownload.fetchDownloadTransferStatus()
  assert.equal(status.ok, false)
  assert.equal(status.errorCode, 'HOST_REQUIRED')

  const pause = await multiDownload.pauseDownloadTransfer('dl_1')
  assert.equal(pause.ok, false)
  assert.equal(pause.errorCode, 'HOST_REQUIRED')
})

test('multi-download: LocalStorage 持久化下载历史，写入与读取保持完整', async () => {
  await LocalStorage.clear()
  const entry = multiDownload.buildHistoryEntryFromTask(
    {
      taskId: 'dl_hist_1',
      url: 'https://example.com/pkg.zip',
      fileName: 'pkg.zip',
      state: 'completed',
      downloadedBytes: 2048,
      totalBytes: 2048,
      speedBytesPerSec: 0,
      connections: 8,
      createdAt: 1000,
      updatedAt: 2000
    },
    'D:\\Downloads'
  )
  await multiDownload.saveDownloadHistory([entry])
  const loaded = await multiDownload.loadDownloadHistory()
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].taskId, 'dl_hist_1')
  assert.equal(loaded[0].outputPath, 'D:\\Downloads\\pkg.zip')
  await LocalStorage.clear()
})
