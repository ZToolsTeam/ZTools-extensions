import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'

setRuntimeLocale('zh-CN')
const dataRecovery = await import('../dist/logic.js')

const FILETIME_EPOCH_DIFF_100NS = 116444736000000000n

function unixMsToFiletime(ms) {
  return BigInt(ms) * 10000n + FILETIME_EPOCH_DIFF_100NS
}

/** 构造规范的 Windows $Recycle.Bin $I v1 (544 bytes: 24 字节头 + 520 字节固定 UTF-16LE 路径) */
function buildRecycleInfoV1({ originalSize, deletedAtMs, originalPath }) {
  const buf = new Uint8Array(544)
  const view = new DataView(buf.buffer)
  view.setBigUint64(0, 1n, true)
  view.setBigUint64(8, BigInt(originalSize), true)
  view.setBigUint64(16, unixMsToFiletime(deletedAtMs), true)
  for (let i = 0; i < originalPath.length && i < 259; i += 1) {
    view.setUint16(24 + i * 2, originalPath.charCodeAt(i), true)
  }
  return buf
}

/** 构造规范的 Windows $Recycle.Bin $I v2 (28 字节头 + 变长 UTF-16LE 路径 + 尾 NUL) */
function buildRecycleInfoV2({ originalSize, deletedAtMs, originalPath }) {
  const pathCharLen = originalPath.length + 1
  const buf = new Uint8Array(28 + pathCharLen * 2)
  const view = new DataView(buf.buffer)
  view.setBigUint64(0, 2n, true)
  view.setBigUint64(8, BigInt(originalSize), true)
  view.setBigUint64(16, unixMsToFiletime(deletedAtMs), true)
  view.setUint32(24, pathCharLen, true)
  for (let i = 0; i < originalPath.length; i += 1) {
    view.setUint16(28 + i * 2, originalPath.charCodeAt(i), true)
  }
  view.setUint16(28 + originalPath.length * 2, 0, true)
  return buf
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64')
}

function createRealHostStub(handlers = {}) {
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
    transport: { call: dispatch }
  }

  for (const key of Object.keys(handlers)) {
    stub[key] = (params) => dispatch(key, params)
  }

  return stub
}

test('data-recovery $I 二进制解析: 支持 Vista/Win7 v1 (24B 头 + 中文路径 + FILETIME)', () => {
  const deletedAtMs = Date.UTC(2026, 4, 15, 8, 30, 45)
  const originalPath = 'D:\\工作文档\\2026财务报表\\季度总结.xlsx'
  const raw = buildRecycleInfoV1({ originalSize: 123456, deletedAtMs, originalPath })

  const parsed = dataRecovery.parseRecycleBinInfoFile(raw)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.headerVersion, 1)
  assert.equal(parsed.originalSizeBytes, 123456)
  assert.equal(parsed.deletedAtMs, deletedAtMs)
  assert.equal(parsed.originalPath, originalPath)
  assert.equal(parsed.originalName, '季度总结.xlsx')
})

test('data-recovery $I 二进制解析: 支持 Win10/11 v2 (变长 UTF-16LE 中文路径与超长路径 >300 字符)', () => {
  const deletedAtMs = Date.UTC(2026, 10, 27, 10, 20, 30)
  const longDir = '归档目录_'.repeat(65)
  const originalPath = `E:\\项目资料\\${longDir}\\核心设计方案_最终版.docx`
  assert.ok(originalPath.length > 320, '路径应超过传统 MAX_PATH=260 限制')

  const raw = buildRecycleInfoV2({ originalSize: 987654321, deletedAtMs, originalPath })
  const parsed = dataRecovery.parseRecycleBinInfoFile(raw)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.headerVersion, 2)
  assert.equal(parsed.originalSizeBytes, 987654321)
  assert.equal(parsed.deletedAtMs, deletedAtMs)
  assert.equal(parsed.originalPath, originalPath)
  assert.equal(parsed.originalName, '核心设计方案_最终版.docx')
})

test('data-recovery $I 二进制解析: 严格拒绝截断头、未知版本、越界长度与空路径损坏头', () => {
  // 1. 截断过短
  const tooShort = new Uint8Array(16)
  const resShort = dataRecovery.parseRecycleBinInfoFile(tooShort)
  assert.equal(resShort.ok, false)
  assert.equal(resShort.errorCode, 'TRUNCATED_HEADER')

  // 2. 未知版本 (version = 99)
  const badVer = new Uint8Array(64)
  new DataView(badVer.buffer).setBigUint64(0, 99n, true)
  const resVer = dataRecovery.parseRecycleBinInfoFile(badVer)
  assert.equal(resVer.ok, false)
  assert.equal(resVer.errorCode, 'UNSUPPORTED_VERSION')

  // 3. v2 声称路径长度超出实际字节缓冲区（截断损坏）
  const truncatedV2 = new Uint8Array(40)
  const viewTrunc = new DataView(truncatedV2.buffer)
  viewTrunc.setBigUint64(0, 2n, true)
  viewTrunc.setBigUint64(8, 1024n, true)
  viewTrunc.setBigUint64(16, unixMsToFiletime(Date.UTC(2026, 0, 1)), true)
  viewTrunc.setUint32(24, 50, true) // 需要 28 + 100 = 128 bytes，但只有 40 bytes
  const resTruncV2 = dataRecovery.parseRecycleBinInfoFile(truncatedV2)
  assert.equal(resTruncV2.ok, false)
  assert.equal(resTruncV2.errorCode, 'TRUNCATED_HEADER')

  // 4. v2 路径长度为 0
  const zeroLenV2 = new Uint8Array(32)
  const viewZero = new DataView(zeroLenV2.buffer)
  viewZero.setBigUint64(0, 2n, true)
  viewZero.setUint32(24, 0, true)
  const resZero = dataRecovery.parseRecycleBinInfoFile(zeroLenV2)
  assert.equal(resZero.ok, false)
  assert.equal(resZero.errorCode, 'INVALID_PATH_LENGTH')

  // 5. v1 空路径
  const emptyPathV1 = new Uint8Array(544)
  new DataView(emptyPathV1.buffer).setBigUint64(0, 1n, true)
  const resEmptyPath = dataRecovery.parseRecycleBinInfoFile(emptyPathV1)
  assert.equal(resEmptyPath.ok, false)
  assert.equal(resEmptyPath.errorCode, 'CORRUPT_PATH')
})

test('data-recovery 快速回收站: 精确还原 $I 元数据，跨用户 SID 权限拒绝如实提示且不造假', async () => {
  const deletedMs = Date.UTC(2026, 8, 1, 12, 0, 0)
  const infoBytes = buildRecycleInfoV2({
    originalSize: 20480,
    deletedAtMs: deletedMs,
    originalPath: 'D:\\重要合同\\年度合作协议.pdf'
  })

  const host = createRealHostStub({
    system_get_path: ({ name }) => (name === 'desktop' ? 'E:\\Users\\Tester\\Desktop' : ''),
    system_get_disk_usage: ({ drive }) => {
      if (drive === 'D:\\') return { total: 1000, used: 500, available: 500 }
      throw new Error('DRIVE_NOT_READY')
    },
    filesystem_get_directory_contents: ({ path }) => {
      if (path === 'D:\\$Recycle.Bin') {
        return {
          entries: [
            { name: 'S-1-5-21-1000', path: 'D:\\$Recycle.Bin\\S-1-5-21-1000', isDirectory: true },
            { name: 'S-1-5-21-1001', path: 'D:\\$Recycle.Bin\\S-1-5-21-1001', isDirectory: true }
          ]
        }
      }
      if (path === 'D:\\$Recycle.Bin\\S-1-5-21-1000') {
        return {
          entries: [
            { name: '$IABC123.pdf', path: 'D:\\$Recycle.Bin\\S-1-5-21-1000\\$IABC123.pdf', isDirectory: false, size: infoBytes.byteLength },
            { name: '$RABC123.pdf', path: 'D:\\$Recycle.Bin\\S-1-5-21-1000\\$RABC123.pdf', isDirectory: false, size: 20480 }
          ]
        }
      }
      if (path === 'D:\\$Recycle.Bin\\S-1-5-21-1001') {
        return { success: false, errorCode: 'PERMISSION_DENIED', error: 'EACCES: 拒绝访问其他用户回收站目录' }
      }
      return { success: false, errorCode: 'FILE_NOT_FOUND', error: 'ENOENT' }
    },
    filesystem_read_file: ({ path, encoding }) => {
      assert.equal(encoding, 'base64')
      assert.equal(path, 'D:\\$Recycle.Bin\\S-1-5-21-1000\\$IABC123.pdf')
      return { content: toBase64(infoBytes) }
    }
  })

  const snap = await dataRecovery.scanRecycleBinFast(host, ['D'])
  assert.equal(snap.error, undefined)
  assert.equal(snap.items.length, 1)
  assert.equal(snap.items[0].name, '年度合作协议.pdf')
  assert.equal(snap.items[0].originalPath, 'D:\\重要合同\\年度合作协议.pdf')
  assert.equal(snap.items[0].sizeBytes, 20480)
  assert.equal(snap.items[0].deletedAtMs, deletedMs)
  assert.equal(snap.items[0].metadataStatus, 'parsed')
  assert.deepEqual(snap.inaccessibleSids, ['D:\\$Recycle.Bin\\S-1-5-21-1001'])
  assert.match(snap.permissionWarning, /管理员权限/)
})

test('data-recovery 安全硬拦截: 恢复目标盘符与源待恢复分区盘符相同时严格拒绝', async () => {
  // 1. 直接校验函数测试
  const sameDriveCheck = dataRecovery.validateRecoveryOutputTarget('D:\\$Recycle.Bin\\S-1\\$R1.docx', 'd:\\Recovered')
  assert.equal(sameDriveCheck.ok, false)
  assert.equal(sameDriveCheck.errorCode, 'SAME_SOURCE_DRIVE')
  assert.equal(sameDriveCheck.sourceDrive, 'D')
  assert.equal(sameDriveCheck.targetDrive, 'D')

  const diffDriveCheck = dataRecovery.validateRecoveryOutputTarget('D:\\$Recycle.Bin\\S-1\\$R1.docx', 'E:\\Recovered')
  assert.equal(diffDriveCheck.ok, true)

  // 2. 快速回收站恢复同盘拦截（严禁发起复制 IPC）
  const host = createRealHostStub({
    filesystem_create_directory: () => ({ ok: true }),
    filesystem_copy_file: () => {
      throw new Error('同盘恢复必须在前置硬拦截，严禁写入源分区')
    }
  })
  const itemsOnC = [
    {
      id: '1',
      name: 'report.docx',
      cachePath: 'C:\\$Recycle.Bin\\S-1-5-21-1000\\$R1.docx',
      sourceDrive: 'C',
      category: 'documents',
      categoryName: '文档',
      sizeBytes: 1024,
      modifiedText: '',
      metadataStatus: 'parsed'
    }
  ]
  const sameDriveRes = await dataRecovery.restoreSelectedFiles(itemsOnC, 'C:\\Users\\Tester\\Desktop\\ZToolsRecovered', host)
  assert.equal(sameDriveRes.ok, false)
  assert.equal(sameDriveRes.restoredCount, 0)
  assert.match(sameDriveRes.message, /源待恢复分区（C:\\）/)
  assert.equal(host.calls.some((c) => c.channel === 'filesystem_copy_file'), false)

  // 3. 磁盘深度恢复同盘拦截（严禁发起 RecoverFile DLL 调用）
  const deepHost = createRealHostStub({
    dllplugin_call_with_callback: () => {
      throw new Error('同盘深度恢复必须在前置硬拦截')
    }
  })
  const deepBlocked = await dataRecovery.recoverDeepFiles(
    {
      taskId: 't_recover_1',
      scanId: 'scan_001',
      fileIds: ['101'],
      targetPath: 'D:\\OutputFolder',
      sourceDrives: ['C', 'D']
    },
    deepHost
  )
  assert.equal(deepBlocked.ok, false)
  assert.equal(deepBlocked.errorCode, 'SAME_SOURCE_DRIVE')
  assert.equal(deepHost.calls.length, 0)
})

test('data-recovery 磁盘深度恢复: 完整验证 DataRecoveryPlugin 全部 12 个真实导出函数契约', async () => {
  const invoked = []
  const host = createRealHostStub({
    dllplugin_call: ({ plugin, func, params }) => {
      assert.equal(plugin, 'DataRecoveryPlugin')
      invoked.push({ channel: 'dllplugin_call', func, params })
      switch (func) {
        case 'GetDeviceList':
          return {
            success: true,
            devices: [
              {
                deviceId: '\\\\.\\PhysicalDrive0',
                name: 'NVMe SSD 1TB',
                size: 1000204886016,
                type: 'SSD',
                status: 'normal',
                fileSystem: 'NTFS',
                volumes: [{ letter: 'C' }, { letter: 'D' }]
              }
            ]
          }
        case 'GetPartitions':
          return {
            success: true,
            partitions: [
              {
                partitionNum: 0,
                start: 2048,
                length: 209715200,
                description: 'NTFS Primary',
                type: 'gpt',
                fileSystem: 'ntfs',
                allocated: true,
                driveLetter: 'D'
              }
            ]
          }
        case 'StopScan':
          return { success: true, message: 'Scan stopped' }
        case 'EnumFiles':
          return {
            success: true,
            totalCount: 1,
            files: [
              {
                fileId: '42',
                id: 42,
                name: 'photo.jpg',
                path: '/Photos',
                size: 409600,
                type: 'image',
                recoverable: true,
                integrity: 'good',
                isDeleted: true
              }
            ]
          }
        case 'GetFileMetadata':
          return {
            success: true,
            name: 'photo.jpg',
            path: '/Photos',
            size: 409600,
            type: 'image',
            recoverable: true,
            integrity: 'good',
            isDeleted: true
          }
        case 'PreviewFile':
          return {
            success: true,
            previewPath: 'C:\\ZTools\\Cache\\DataRecoveryPlugin\\preview_scan_001_42.jpg',
            fileType: 'image'
          }
        case 'GetScanStatus':
          return {
            success: true,
            scanning: true,
            scanId: 'scan_001',
            deviceId: '\\\\.\\PhysicalDrive0',
            scanType: 'deep'
          }
        case 'GetScanHistory':
          return {
            success: true,
            total: 1,
            history: [
              {
                scanId: 'scan_001',
                deviceId: '\\\\.\\PhysicalDrive0',
                deviceName: 'NVMe SSD 1TB',
                partitionNum: 0,
                scanType: 'deep',
                scanScenario: 'deleted',
                startTime: 1700000000,
                endTime: 1700000120,
                totalFiles: 128,
                totalSize: 52428800,
                status: 'completed',
                description: '',
                cacheAvailable: true
              }
            ]
          }
        default:
          throw new Error(`unexpected sync func: ${func}`)
      }
    },
    dllplugin_call_with_callback: ({ plugin, func, params }) => {
      assert.equal(plugin, 'DataRecoveryPlugin')
      invoked.push({ channel: 'dllplugin_call_with_callback', func, params })
      if (func === 'GetDeviceListAsync') return { success: true, devices: [] }
      if (func === 'StartScan') return { success: true, scanId: 'scan_001' }
      if (func === 'EnumFilesAsync') return { success: true, files: [], totalCount: 0 }
      if (func === 'RecoverFile') return { success: true, message: 'Recovery started' }
      throw new Error(`unexpected callback func: ${func}`)
    }
  })

  // 1. GetDeviceList
  const devRes = await dataRecovery.getDeviceList(host)
  assert.equal(devRes.ok, true)
  assert.equal(devRes.data.length, 1)
  assert.deepEqual(devRes.data[0].volumes, ['C', 'D'])

  // 2. GetDeviceListAsync
  const devAsyncRes = await dataRecovery.getDeviceListAsync('task_dev_1', host)
  assert.equal(devAsyncRes.ok, true)

  // 3. GetPartitions (允许 partitionNum === 0)
  const partRes = await dataRecovery.getPartitions('\\\\.\\PhysicalDrive0', host)
  assert.equal(partRes.ok, true)
  assert.equal(partRes.data[0].partitionNum, 0)
  assert.equal(partRes.data[0].driveLetter, 'D')

  // 4. StartScan (允许 partitionNum === 0)
  const scanRes = await dataRecovery.startDiskScan(
    { taskId: 'task_scan_1', deviceId: '\\\\.\\PhysicalDrive0', partitionNum: 0, scanType: 'deep' },
    host
  )
  assert.equal(scanRes.ok, true)
  assert.equal(scanRes.data.scanId, 'scan_001')

  // 5. GetScanStatus
  const statusRes = await dataRecovery.getScanStatus('task_scan_1', host)
  assert.equal(statusRes.ok, true)
  assert.equal(statusRes.data.scanning, true)

  // 6. StopScan
  const stopRes = await dataRecovery.stopDiskScan('task_scan_1', host)
  assert.equal(stopRes.ok, true)

  // 7. EnumFiles
  const enumRes = await dataRecovery.enumScanFiles({ scanId: 'scan_001', pageIndex: 0, pageSize: 50 }, host)
  assert.equal(enumRes.ok, true)
  assert.equal(enumRes.data.totalCount, 1)
  assert.equal(enumRes.data.files[0].fileId, '42')

  // 8. EnumFilesAsync
  const enumAsyncRes = await dataRecovery.enumScanFilesAsync({ taskId: 'task_enum_1', scanId: 'scan_001' }, host)
  assert.equal(enumAsyncRes.ok, true)

  // 9. GetFileMetadata
  const metaRes = await dataRecovery.getDeepFileMetadata('scan_001', '42', host)
  assert.equal(metaRes.ok, true)
  assert.equal(metaRes.data.name, 'photo.jpg')

  // 10. PreviewFile
  const prevRes = await dataRecovery.previewDeepFile('scan_001', '42', host)
  assert.equal(prevRes.ok, true)
  assert.match(prevRes.data.previewPath, /preview_scan_001_42\.jpg$/)

  // 11. RecoverFile（跨盘 D -> E，允许通过）
  const recRes = await dataRecovery.recoverDeepFiles(
    {
      taskId: 'task_rec_1',
      scanId: 'scan_001',
      fileIds: ['42'],
      targetPath: 'E:\\ZToolsRecovered\\20261127',
      sourceDrives: ['D']
    },
    host
  )
  assert.equal(recRes.ok, true)

  // 12. GetScanHistory
  const histRes = await dataRecovery.getScanHistory(10, host)
  assert.equal(histRes.ok, true)
  assert.equal(histRes.data[0].partitionNum, 0)

  // 确认全部 12 个真实方法都被完整覆盖调用
  const calledFuncs = new Set(invoked.map((x) => x.func))
  for (const fn of dataRecovery.DATA_RECOVERY_DLL_FUNCTIONS) {
    assert.ok(calledFuncs.has(fn), `缺少对真实导出函数 ${fn} 的调用校验`)
  }
  assert.equal(calledFuncs.size, 12)
})

test('data-recovery: 不在客户端环境中运行不返回假数据，且双语热切换正常', async () => {
  try {
    setRuntimeLocale('zh-CN')
    const snapZh = await dataRecovery.fetchRecoverableFiles()
    assert.equal(snapZh.items.length, 0)
    assert.match(snapZh.error, /客户端/)

    setRuntimeLocale('en-US')
    const snapEn = await dataRecovery.fetchRecoverableFiles()
    assert.equal(snapEn.items.length, 0)
    assert.doesNotMatch(snapEn.error, /[\u4e00-\u9fa5]/)
    const sameEn = dataRecovery.validateRecoveryOutputTarget('D:\\$Recycle.Bin\\S-1\\$R1', 'D:\\Recovered')
    assert.equal(sameEn.ok, false)
    assert.doesNotMatch(sameEn.error, /[\u4e00-\u9fa5]/)
  } finally {
    setRuntimeLocale('zh-CN')
  }
})
