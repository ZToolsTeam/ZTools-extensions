import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount } from '../../shared/test-harness.mjs'
import DataRecoveryCommand from '../dist/index.js'

const FILETIME_EPOCH_DIFF_100NS = 116444736000000000n

function buildRecycleInfoV2(originalPath, originalSize, deletedAtMs) {
  const pathCharLen = originalPath.length + 1
  const buf = new Uint8Array(28 + pathCharLen * 2)
  const view = new DataView(buf.buffer)
  view.setBigUint64(0, 2n, true)
  view.setBigUint64(8, BigInt(originalSize), true)
  view.setBigUint64(16, BigInt(deletedAtMs) * 10000n + FILETIME_EPOCH_DIFF_100NS, true)
  view.setUint32(24, pathCharLen, true)
  for (let i = 0; i < originalPath.length; i += 1) {
    view.setUint16(28 + i * 2, originalPath.charCodeAt(i), true)
  }
  return Buffer.from(buf).toString('base64')
}

const DESKTOP_E = 'E:\\Users\\Tester\\Desktop'
const BIN_D = 'D:\\$Recycle.Bin\\S-1-5-21-1000'

function installHost(host, desktopDir = DESKTOP_E) {
  const copyCalls = []
  const infoA = buildRecycleInfoV2('D:\\Docs\\合同草案.docx', 2048, Date.UTC(2026, 4, 1, 9, 0, 0))
  const infoB = buildRecycleInfoV2('D:\\Pics\\封面图.png', 4096, Date.UTC(2026, 4, 2, 10, 0, 0))

  host.ipc.system_get_path = async ({ name }) => (name === 'desktop' ? desktopDir : '')
  host.ipc.system_get_disk_usage = async ({ drive }) => {
    if (drive === 'D:\\') return { total: 1000, used: 400, available: 600 }
    throw new Error('ENOENT')
  }
  host.ipc.filesystem_get_directory_contents = async ({ path }) => {
    if (path === 'D:\\$Recycle.Bin') {
      return { entries: [{ name: 'S-1-5-21-1000', path: BIN_D, isDirectory: true }] }
    }
    if (path === BIN_D) {
      return {
        entries: [
          { name: '$IAAA111.docx', path: `${BIN_D}\\$IAAA111.docx`, isDirectory: false, size: 128 },
          { name: '$RAAA111.docx', path: `${BIN_D}\\$RAAA111.docx`, isDirectory: false, size: 2048 },
          { name: '$IBBB222.png', path: `${BIN_D}\\$IBBB222.png`, isDirectory: false, size: 128 },
          { name: '$RBBB222.png', path: `${BIN_D}\\$RBBB222.png`, isDirectory: false, size: 4096 }
        ]
      }
    }
    return { success: false, errorCode: 'FILE_NOT_FOUND', error: 'ENOENT' }
  }
  host.ipc.filesystem_read_file = async ({ path }) => {
    if (path.endsWith('$IAAA111.docx')) return { content: infoA }
    if (path.endsWith('$IBBB222.png')) return { content: infoB }
    return { success: false, error: 'FILE_NOT_FOUND' }
  }
  host.ipc.filesystem_create_directory = async () => ({ ok: true })
  host.ipc.filesystem_copy_file = async (params) => {
    copyCalls.push(params)
    return { ok: true }
  }
  host.ipc.dllplugin_call = async ({ plugin, func }) => {
    assert.equal(plugin, 'DataRecoveryPlugin')
    if (func === 'GetDeviceList') {
      return {
        success: true,
        devices: [
          {
            deviceId: '\\\\.\\PhysicalDrive0',
            name: 'SSD 512GB',
            size: 512000000000,
            type: 'SSD',
            status: 'normal',
            volumes: [{ letter: 'D' }]
          }
        ]
      }
    }
    return { success: true }
  }
  return copyCalls
}

function fileRows(view) {
  return view.items().filter((it) => String(it.props.id).startsWith('rec-item-'))
}

test('data-recovery UI: 显示 $I 解析后的原始中文文件名与原路径，且默认不勾选', async () => {
  const host = createHost()
  const copyCalls = installHost(host)
  const view = await mount(DataRecoveryCommand, host)

  const rows = fileRows(view)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((r) => r.props.checked === false))
  assert.equal(rows[0].props.title, '合同草案.docx')
  assert.match(rows[0].props.subtitle, /D:\\Docs\\合同草案\.docx/)
  assert.equal(rows[1].props.title, '封面图.png')

  await view.run(rows[0], '恢复已勾选文件 (0 项)')
  assert.equal(copyCalls.length, 0)
  assert.equal(host.lastToast().title, '请先勾选要恢复的文件')
  view.unmount()
})

test('data-recovery UI: 跨盘（D -> E）恢复成功使用原始文件名，同盘（D -> D）恢复被硬拦截', async () => {
  const host = createHost()
  const copyCalls = installHost(host, DESKTOP_E)
  const view = await mount(DataRecoveryCommand, host)

  await view.run(fileRows(view)[1], '勾选此文件')
  await view.run(fileRows(view)[0], '恢复已勾选文件 (1 项)')
  assert.equal(copyCalls.length, 1)
  assert.equal(copyCalls[0].sourcePath, `${BIN_D}\\$RBBB222.png`)
  assert.match(copyCalls[0].destPath, /^E:\\Users\\Tester\\Desktop\\ZToolsRecovered\\\d{8}-\d{6}-\d{3}\\封面图\.png$/)
  assert.equal(host.lastToast().style, 'SUCCESS')
  view.unmount()

  // 同盘 D -> D 硬拦截测试
  const hostSame = createHost()
  const copyCallsSame = installHost(hostSame, 'D:\\Users\\Tester\\Desktop')
  const viewSame = await mount(DataRecoveryCommand, hostSame)
  await viewSame.run(fileRows(viewSame)[0], '勾选此文件')
  await viewSame.run(fileRows(viewSame)[0], '恢复已勾选文件 (1 项)')
  assert.equal(copyCallsSame.length, 0)
  assert.equal(hostSame.lastToast().style, 'FAILURE')
  assert.match(hostSame.lastToast().message, /源待恢复分区（D:\\）/)
  viewSame.unmount()
})
