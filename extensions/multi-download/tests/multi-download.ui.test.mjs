// 多线程下载界面集成测试：验证布局三渲染、download.transfer 队列同步、暂停/恢复/取消、不支持协议提示与无宿主环境状态
import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalStorage, setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import MultiDownloadCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupDownloadHost(host, options = {}) {
  const tasks = new Map(options.initialTasks ?? [])
  host.ipc.system_get_path = async ({ name }) => (name === 'downloads' ? 'D:\\Downloads' : `D:\\${name}`)
  host.ipc.clipboard_read_text = async () => options.clipboard ?? ''
  host.ipc.tool_runtime_capabilities = async () => ({
    contractVersion: 1,
    platform: 'windows',
    domains: ['download'],
    capabilities: [
      {
        primitiveId: 'download.transfer',
        domain: 'download',
        summary: 'HTTP/HTTPS chunked transfer',
        ipcMethods: [
          'tool_download_transfer_add',
          'tool_download_transfer_pause',
          'tool_download_transfer_resume',
          'tool_download_transfer_cancel',
          'tool_download_transfer_status'
        ],
        requiredPermissions: ['network'],
        status: options.status ?? 'ready',
        optionalExtensions: options.extensions ?? ['resumable-persist']
      }
    ]
  })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'ready',
    provisioned: true
  })
  host.ipc.window_show_select_folder_dialog = async () => ({
    canceled: false,
    folderPath: 'D:\\CustomDownloads'
  })
  host.ipc.tool_download_transfer_add = async (params) => {
    const rec = {
      taskId: 'dl_ui_1',
      url: params.url,
      fileName: params.fileName || 'archive.zip',
      state: 'running',
      downloadedBytes: 512,
      totalBytes: 4096,
      speedBytesPerSec: 1024,
      connections: params.maxConnections ?? 8,
      createdAt: 1000,
      updatedAt: 1001
    }
    tasks.set(rec.taskId, rec)
    return rec
  }
  host.ipc.tool_download_transfer_pause = async ({ taskId }) => {
    const next = { ...tasks.get(taskId), state: 'paused', speedBytesPerSec: 0, updatedAt: 1002 }
    tasks.set(taskId, next)
    return next
  }
  host.ipc.tool_download_transfer_resume = async ({ taskId }) => {
    const next = { ...tasks.get(taskId), state: 'running', speedBytesPerSec: 2048, updatedAt: 1003 }
    tasks.set(taskId, next)
    return next
  }
  host.ipc.tool_download_transfer_cancel = async ({ taskId }) => {
    const next = { ...tasks.get(taskId), state: 'cancelled', speedBytesPerSec: 0, updatedAt: 1004 }
    tasks.set(taskId, next)
    return next
  }
  host.ipc.tool_download_transfer_status = async () => ({
    tasks: Array.from(tasks.values())
  })
  return { tasks }
}

const ipcCount = (host, method) => host.ipcCalls.filter(([m]) => m === method).length

test('multi-download UI: 启动探测能力并同步活跃任务，支持下载、暂停、恢复与取消，且零 Emoji/DLL', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupDownloadHost(host, { clipboard: 'https://example.com/archive.zip' })
  const view = await mount(MultiDownloadCommand, host)
  await tick(30)

  try {
    assert.equal(ipcCount(host, 'tool_runtime_capabilities'), 1)
    assert.equal(ipcCount(host, 'tool_download_transfer_status'), 1)
    assert.equal(ipcCount(host, 'dllplugin_call'), 0)
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(view.text()), false)

    // 选择输出目录（走 window_show_select_folder_dialog 获取递归读写授权）
    const chooseDirBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'choose-dir')
    assert.ok(chooseDirBtn)
    await chooseDirBtn.onAction()
    await tick(20)
    assert.equal(ipcCount(host, 'window_show_select_folder_dialog'), 1)

    // 点击开始下载
    const startBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'start-download')
    assert.ok(startBtn)
    await startBtn.onAction()
    await tick(30)
    assert.equal(ipcCount(host, 'tool_download_transfer_add'), 1)
    assert.ok(view.item('transfer-task-dl_ui_1'))

    // 暂停 -> 恢复 -> 取消
    await view.run(view.item('transfer-task-dl_ui_1'), '暂停任务')
    await tick(25)
    assert.equal(ipcCount(host, 'tool_download_transfer_pause'), 1)

    await view.run(view.item('transfer-task-dl_ui_1'), '恢复下载')
    await tick(25)
    assert.equal(ipcCount(host, 'tool_download_transfer_resume'), 1)

    await view.run(view.item('transfer-task-dl_ui_1'), '取消任务')
    await tick(25)
    assert.equal(ipcCount(host, 'tool_download_transfer_cancel'), 1)
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('multi-download UI: 输入 magnet 链接时明确提示暂不支持且不调用下载接口', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupDownloadHost(host)
  const view = await mount(MultiDownloadCommand, host)
  await tick(25)

  try {
    view.tree().props.onSearchTextChange('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567')
    await tick(10)
    const startBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'start-download')
    await startBtn.onAction()
    await tick(20)
    assert.equal(ipcCount(host, 'tool_download_transfer_add'), 0)
    assert.match(String(host.lastToast().title), /一期仅支持 HTTP\/HTTPS/)
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('multi-download UI: 无宿主环境时显示明确客户端提示并阻止下载', async () => {
  await LocalStorage.clear()
  const host = createHost()
  const prevElectron = globalThis.window?.__ztoolsElectron
  const prevZtools = globalThis.window?.ztools
  if (globalThis.window) {
    delete globalThis.window.__ztoolsElectron
    delete globalThis.window.ztools
  }
  const view = await mount(MultiDownloadCommand, host)
  await tick(20)

  try {
    assert.match(view.tree().props.filterBar.summaryText, /需要在 ZTools 客户端中使用/)
    assert.equal(ipcCount(host, 'tool_runtime_capabilities'), 0)
  } finally {
    view.unmount()
    if (globalThis.window) {
      globalThis.window.__ztoolsElectron = prevElectron
      globalThis.window.ztools = prevZtools
    }
    await LocalStorage.clear()
  }
})

test('multi-download UI: wb-sha256 具备占位符且粘贴 URL 时优先生效，不会被旧历史项抢占 Enter', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupDownloadHost(host)
  await LocalStorage.setItem('multi_download_history_v1', [
    {
      taskId: 'hist_old_1',
      url: 'https://old.example.com/legacy.zip',
      fileName: 'legacy.zip',
      outputDir: 'D:\\Downloads',
      outputPath: 'D:\\Downloads\\legacy.zip',
      totalBytes: 2048,
      state: 'completed',
      updatedAt: 500
    }
  ])

  const view = await mount(MultiDownloadCommand, host)
  await tick(30)

  try {
    const wbShaField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-sha256')
    assert.ok(wbShaField)
    assert.match(String(wbShaField.placeholder), /64 位 Hex/)
    assert.ok(view.tree().props.filterBar.actions.length <= 2)

    await view.search('https://cdn.example.com/fresh-release.tar.gz')
    await tick(15)

    const tree = view.tree()
    assert.equal(tree.props.selectedItemId, 'transfer-url-candidate')
    const subItems = tree.props.subList.items
    assert.ok(subItems.length >= 2)
    assert.equal(subItems[0].props.id, 'transfer-url-candidate')

    // 对首个条目执行主动作（Enter），应下载粘贴的新 URL，而非旧历史 legacy.zip
    await view.run(subItems[0], '开始下载当前链接')
    await tick(30)

    const addCalls = host.ipcCalls.filter(([m]) => m === 'tool_download_transfer_add')
    assert.equal(addCalls.length, 1)
    assert.equal(addCalls[0][1].url, 'https://cdn.example.com/fresh-release.tar.gz')
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('multi-download UI: Ctrl+N 打开新建下载表单并校验后发起下载', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupDownloadHost(host)
  const view = await mount(MultiDownloadCommand, host)
  await tick(30)

  let formView
  try {
    const newAction = view
      .actions()
      .find((a) => a.props.shortcut?.key === 'n' && a.props.shortcut?.modifiers?.includes('ctrl'))
    assert.ok(newAction, 'List.actions 应包含 Ctrl+N 新建下载动作')

    await view.run(undefined, newAction.props.title)
    assert.equal(host.pushed.length, 1)

    formView = await mountPushed(host)
    // 非法 SHA-256 应阻止提交并保留在表单页
    await formView.fill('url', 'https://example.com/app-v2.zip')
    await formView.fill('sha256', 'not-a-valid-sha')
    await formView.run(undefined, '开始下载')
    await tick(20)
    assert.equal(ipcCount(host, 'tool_download_transfer_add'), 0)
    assert.ok(formView.field('sha256').props.error)
    assert.equal(host.pushed.length, 1)

    // 修正为合法 64 位 SHA-256 后提交，应触发下载并 pop 返回
    const validSha = 'a'.repeat(64)
    await formView.fill('sha256', validSha)
    await formView.run(undefined, '开始下载')
    await tick(30)

    const addCalls = host.ipcCalls.filter(([m]) => m === 'tool_download_transfer_add')
    assert.equal(addCalls.length, 1)
    assert.equal(addCalls[0][1].url, 'https://example.com/app-v2.zip')
    assert.equal(addCalls[0][1].expectedSha256, validSha)
    assert.equal(host.pushed.length, 0)
  } finally {
    formView?.unmount()
    view.unmount()
    await LocalStorage.clear()
  }
})

test('multi-download UI: 引擎需首次准备时，点击下载自动准备并在就绪后立即续接发起下载', async () => {
  await LocalStorage.clear()
  const host = createHost()
  let engineReady = false
  setupDownloadHost(host, { status: 'needs_provisioning' })
  host.ipc.tool_runtime_capabilities = async () => ({
    contractVersion: 1,
    platform: 'windows',
    domains: ['download'],
    capabilities: [
      {
        primitiveId: 'download.transfer',
        domain: 'download',
        summary: 'HTTP/HTTPS chunked transfer',
        ipcMethods: [
          'tool_download_transfer_add',
          'tool_download_transfer_pause',
          'tool_download_transfer_resume',
          'tool_download_transfer_cancel',
          'tool_download_transfer_status'
        ],
        requiredPermissions: ['network'],
        status: engineReady ? 'ready' : 'needs_provisioning',
        optionalExtensions: ['resumable-persist']
      }
    ]
  })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => {
    engineReady = true
    return { primitiveId, status: 'ready', provisioned: true }
  }

  const view = await mount(MultiDownloadCommand, host)
  await tick(30)

  try {
    await view.search('https://example.com/auto-resume.iso')
    await tick(15)
    const candidate = view.tree().props.subList.items[0]
    assert.equal(candidate.props.id, 'transfer-url-candidate')

    await view.run(candidate, '开始下载当前链接')
    await tick(35)

    assert.equal(ipcCount(host, 'tool_runtime_ensure'), 1)
    assert.equal(ipcCount(host, 'tool_runtime_capabilities'), 2)
    const addCalls = host.ipcCalls.filter(([m]) => m === 'tool_download_transfer_add')
    assert.equal(addCalls.length, 1)
    assert.equal(addCalls[0][1].url, 'https://example.com/auto-resume.iso')
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('multi-download UI: 引擎准备后仍未就绪时不自动触发下载请求', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupDownloadHost(host, { status: 'needs_provisioning' })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'needs_provisioning',
    provisioned: false
  })

  const view = await mount(MultiDownloadCommand, host)
  await tick(30)

  try {
    await view.search('https://example.com/blocked.iso')
    await tick(15)
    const candidate = view.tree().props.subList.items[0]
    await view.run(candidate, '开始下载当前链接')
    await tick(30)

    assert.equal(ipcCount(host, 'tool_runtime_ensure'), 1)
    assert.equal(ipcCount(host, 'tool_download_transfer_add'), 0)
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})
