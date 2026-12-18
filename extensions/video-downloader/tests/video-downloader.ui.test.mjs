// 公开视频下载界面集成测试：验证流媒体解析展示、轨道选择下载、取消、按需拉取引擎、解析失败提示及合规文案
import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalStorage, setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import VideoDownloaderCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')

function setupStreamHost(host, options = {}) {
  host.ipc.system_get_path = async ({ name }) => (name === 'videos' ? 'D:\\Videos' : `D:\\${name}`)
  host.ipc.clipboard_read_text = async () => options.clipboard ?? ''
  host.ipc.tool_runtime_capabilities = async () => ({
    contractVersion: 1,
    platform: 'windows',
    domains: ['download'],
    capabilities: [
      {
        primitiveId: 'download.stream',
        domain: 'download',
        summary: 'Public stream downloader',
        ipcMethods: ['tool_download_stream_probe', 'tool_download_stream_run'],
        requiredPermissions: ['network'],
        status: options.status ?? 'ready',
        optionalExtensions: options.extensions ?? []
      }
    ]
  })
  host.ipc.tool_runtime_ensure = async ({ primitiveId }) => ({
    primitiveId,
    status: 'ready',
    provisioned: true
  })
  host.ipc.tool_download_stream_probe = options.probeHandler ?? (async ({ url }) => ({
    title: '公开技术讲座',
    uploader: 'Open Tech',
    thumbnail: 'https://cdn.example.com/cover.png',
    webpageUrl: url,
    durationSec: 300,
    tracks: [
      { trackId: 't1080', kind: 'combined', container: 'mp4', qualityLabel: '1080p', width: 1920, height: 1080, sizeBytes: 25_000_000 },
      { trackId: 't720', kind: 'combined', container: 'mp4', qualityLabel: '720p', width: 1280, height: 720, sizeBytes: 12_000_000 }
    ]
  }))
  host.ipc.tool_download_stream_run = options.runHandler ?? (async (params) => ({
    taskId: params.taskId,
    outputFileName: 'open-tech.mp4',
    outputBytes: 25_000_000,
    durationMs: 2500
  }))
  host.ipc.tool_task_cancel = async ({ taskId }) => ({ taskId, cancelled: true })
}

const ipcCount = (host, method) => host.ipcCalls.filter(([m]) => m === method).length

test('video-downloader UI: 解析公开视频展示封面/时长/轨道，选择轨道下载并写入 LocalStorage 历史，无去水印与浏览器嗅探假入口', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupStreamHost(host, { clipboard: 'https://example.com/watch?v=public01' })
  const view = await mount(VideoDownloaderCommand, host)
  await tick(25)

  try {
    assert.equal(ipcCount(host, 'tool_runtime_capabilities'), 1)
    assert.equal(ipcCount(host, 'dllplugin_call'), 0)
    assert.equal(view.tree().props.searchBarAccessory, undefined)
    assert.equal(view.tree().props.workbenchPanel.fields.some((f) => f.id === 'wb-engine'), false)
    const renderedText = view.text()
    assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(renderedText), false)
    assert.doesNotMatch(renderedText, /去水印|浏览器嗅探/)

    // 剪贴板预填 HTTP/HTTPS 链接后挂载即自动解析一次
    assert.equal(ipcCount(host, 'tool_download_stream_probe'), 1)
    assert.equal(view.tree().props.workbenchPanel.previewCard.title, '公开技术讲座')
    assert.equal(view.tree().props.workbenchPanel.previewCard.imageUrl, 'https://cdn.example.com/cover.png')

    // 点击解析链接仍可手动重解析
    const probeBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'probe-link')
    assert.ok(probeBtn)
    await probeBtn.onAction()
    await tick(25)
    assert.equal(ipcCount(host, 'tool_download_stream_probe'), 2)

    // 左侧工作台单一格式选择器支持在视频与仅音频格式间切换
    const containerField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-container')
    assert.ok(containerField)
    containerField.onChange('audio:mp3')
    await tick(10)
    const audioField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-audio-format')
    assert.ok(audioField)
    audioField.onChange('video:mp4')
    await tick(10)
    assert.ok(view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-container'))

    // 选择 720p 轨道并点击开始下载
    const trackField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-track')
    assert.ok(trackField.options.some((o) => o.value === 't720'))
    trackField.onChange('t720')
    await tick(10)

    const downloadBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'start-download')
    assert.ok(downloadBtn)
    await downloadBtn.onAction()
    await tick(30)

    assert.equal(ipcCount(host, 'tool_download_stream_run'), 1)
    const runParams = host.ipcCalls.find(([m]) => m === 'tool_download_stream_run')[1]
    assert.equal(runParams.trackId, 't720')
    assert.equal(runParams.mergeContainer, 'mp4')

    const saved = await LocalStorage.getItem('video_downloader_history_v2')
    assert.equal(Array.isArray(saved) && saved.length, 1)
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('video-downloader UI: needs_provisioning 展示下载引擎引导，解析失败如实报错', async () => {
  await LocalStorage.clear()
  const host = createHost()
  setupStreamHost(host, {
    status: 'needs_provisioning',
    clipboard: 'https://example.com/broken',
    probeHandler: async () => {
      throw new Error('视频页面返回 404')
    }
  })
  const view = await mount(VideoDownloaderCommand, host)
  await tick(25)

  try {
    const provisionBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'download-engine')
    assert.ok(provisionBtn, 'needs_provisioning 应展示下载视频引擎按钮')
    await provisionBtn.onAction()
    await tick(25)
    assert.equal(ipcCount(host, 'tool_runtime_ensure'), 1)

    // 切换为就绪状态后尝试解析失败链接
    host.ipc.tool_runtime_capabilities = async () => ({
      contractVersion: 1,
      platform: 'windows',
      domains: ['download'],
      capabilities: [
        { primitiveId: 'download.stream', domain: 'download', summary: '', ipcMethods: [], requiredPermissions: ['network'], status: 'ready', optionalExtensions: [] }
      ]
    })
    await provisionBtn.onAction()
    await tick(25)

    const probeBtn = view.tree().props.filterBar.actions.find((a) => a.id === 'probe-link')
    assert.ok(probeBtn)
    await probeBtn.onAction()
    await tick(25)
    assert.equal(view.tree().props.workbenchPanel.previewCard.title, '链接解析失败')
    assert.match(String(host.lastToast().title), /404/)
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})

test('video-downloader UI: 输入/粘贴 HTTP/HTTPS 链接自动解析且按 URL 去重，普通检索词不触发解析', async () => {
  await LocalStorage.clear()
  const host = createHost()
  const probedUrls = []
  setupStreamHost(host, {
    clipboard: '',
    probeHandler: async ({ url }) => {
      probedUrls.push(url)
      return {
        title: `标题-${probedUrls.length}`,
        uploader: 'Open Tech',
        webpageUrl: url,
        durationSec: 120,
        tracks: [
          { trackId: 't1080', kind: 'combined', container: 'mp4', qualityLabel: '1080p', width: 1920, height: 1080 }
        ]
      }
    }
  })
  const view = await mount(VideoDownloaderCommand, host)
  await tick(25)

  try {
    assert.equal(ipcCount(host, 'tool_download_stream_probe'), 0)

    // 普通历史搜索关键词不触发解析
    await view.search('讲座')
    await tick(20)
    assert.equal(ipcCount(host, 'tool_download_stream_probe'), 0)

    // 粘贴 HTTPS 链接自动解析
    await view.search('https://example.com/watch?v=auto01')
    await tick(25)
    assert.deepEqual(probedUrls, ['https://example.com/watch?v=auto01'])
    assert.equal(view.tree().props.workbenchPanel.previewCard.title, '标题-1')

    // 触发无关重渲染，同一 URL 不重复自动解析（防死循环）
    const overwriteField = view.tree().props.workbenchPanel.fields.find((f) => f.id === 'wb-overwrite')
    overwriteField.onChange(true)
    await tick(20)
    assert.equal(ipcCount(host, 'tool_download_stream_probe'), 1)

    // 切换新 HTTP 链接自动再次解析
    await view.search('http://example.com/watch?v=auto02')
    await tick(25)
    assert.deepEqual(probedUrls, ['https://example.com/watch?v=auto01', 'http://example.com/watch?v=auto02'])
    assert.equal(view.tree().props.workbenchPanel.previewCard.title, '标题-2')
  } finally {
    view.unmount()
    await LocalStorage.clear()
  }
})
