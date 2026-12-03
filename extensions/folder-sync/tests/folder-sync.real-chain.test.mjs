import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRealHost, REAL_HOST_SKIP_REASON } from '../../shared/real-host-harness.mjs'

test('folder-sync real-host chain: pick source/target, compare real trees, execute sync, and re-compare yields 0 diffs', { skip: REAL_HOST_SKIP_REASON }, async () => {
  const host = await createRealHost({ pluginId: 'folder-sync' })
  try {
    const srcDir = path.join(host.tempRoot, 'sync-src')
    const dstDir = path.join(host.tempRoot, 'sync-dst')
    fs.mkdirSync(srcDir, { recursive: true })
    fs.mkdirSync(dstDir, { recursive: true })

    host.writeTempFile('sync-src/hello.txt', 'hello-sync-world-v1')
    host.writeTempFile('sync-src/sub/nested.txt', 'nested-file-content')

    // 1. 必须先通过真实 window_show_select_folder_dialog 对源/目标目录签发读写权限
    host.queueSelectFolderDialog(srcDir)
    host.queueSelectFolderDialog(dstDir)
    const sPick = await globalThis.__ztoolsElectron.transport.methods.window_show_select_folder_dialog({
      messageId: 'fs-1',
      params: { title: '选择源文件夹' }
    })
    const tPick = await globalThis.__ztoolsElectron.transport.methods.window_show_select_folder_dialog({
      messageId: 'fs-2',
      params: { title: '选择目标文件夹' }
    })
    assert.equal(sPick.success, true)
    assert.equal(tPick.success, true)

    // 2. 真实 FolderSyncService + PathAccessBroker 执行比对
    const cmpRes = await globalThis.__ztoolsElectron.transport.methods.folder_sync({
      messageId: 'fs-3',
      params: { action: 'compare', sourceDir: srcDir, targetDir: dstDir, syncMode: 'incremental', ignoreDevJunk: true, operationId: 'op-1' }
    })
    assert.equal(cmpRes.success, true, `compare failed: ${JSON.stringify(cmpRes.error)}`)
    assert.equal(cmpRes.data.ok, true)
    assert.equal(cmpRes.data.diffs.length, 2, `expected 2 diffs, got ${JSON.stringify(cmpRes.data.diffs)}`)

    // 3. 真实执行同步并校验目标落盘内容
    const relPaths = cmpRes.data.diffs.map((d) => d.relPath)
    const execRes = await globalThis.__ztoolsElectron.transport.methods.folder_sync({
      messageId: 'fs-4',
      params: { action: 'execute', planId: cmpRes.data.planId, selectedRelPaths: relPaths, operationId: 'op-2' }
    })
    assert.equal(execRes.success, true, `execute failed: ${JSON.stringify(execRes.error)}`)
    assert.equal(execRes.data.ok, true)
    assert.equal(execRes.data.syncedCount, 2)
    assert.equal(fs.readFileSync(path.join(dstDir, 'hello.txt'), 'utf8'), 'hello-sync-world-v1')
    assert.equal(fs.readFileSync(path.join(dstDir, 'sub/nested.txt'), 'utf8'), 'nested-file-content')

    // 4. 同步后立即重新比对：必须返回 0 差异（对应 UI 自动重比对消除锁态旧清单）
    const cmpAfter = await globalThis.__ztoolsElectron.transport.methods.folder_sync({
      messageId: 'fs-5',
      params: { action: 'compare', sourceDir: srcDir, targetDir: dstDir, syncMode: 'incremental', ignoreDevJunk: true, operationId: 'op-3' }
    })
    assert.equal(cmpAfter.success, true)
    assert.equal(cmpAfter.data.diffs.length, 0)

    // 5. 校验编译产物可正常加载
    const mod = await import(`../dist/index.js?t=${Date.now()}`)
    assert.ok(typeof mod.default === 'function')
  } finally {
    await host.dispose()
  }
})
