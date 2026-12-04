// 截图历史列表缩略图加载、缺失/失败回退默认图标、分批缓存与强制刷新回归测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { Icon } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import ScreenshotsCommand, {
  ScreenshotsManager,
  defaultScreenshotsManager,
  resolveScreenshotRowIcon,
  normalizeThumbnailDataUrl,
  SCREENSHOT_THUMBNAIL_BATCH_SIZE
} from '../dist/index.js'

const host = createHost()
const DIR = 'C:\\Users\\tester\\Pictures\\Screenshots'
const SAMPLE_THUMB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0XQAAAAASUVORK5CYII='

const shot = (name, extra = {}) => ({
  id: `screenshot-${name}`,
  filename: name,
  path: `${DIR}\\${name}`,
  width: 1920,
  height: 1080,
  size: 4096,
  createdAt: 1700000000000,
  modifiedAt: 1700000000000,
  pinned: false,
  ...extra
})

test.beforeEach(() => {
  host.reset()
  defaultScreenshotsManager.clearThumbnailCache()
})

test('normalizeThumbnailDataUrl 与 resolveScreenshotRowIcon：只接受真实位图 DataURL，拒绝 SVG / 畸形值并回退默认图标', () => {
  assert.equal(normalizeThumbnailDataUrl(SAMPLE_THUMB), SAMPLE_THUMB)
  assert.equal(normalizeThumbnailDataUrl('data:image/jpeg;base64,/9j/4AAQ'), 'data:image/jpeg;base64,/9j/4AAQ')
  assert.equal(normalizeThumbnailDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), null)
  assert.equal(normalizeThumbnailDataUrl('https://example.com/a.png'), null)
  assert.equal(normalizeThumbnailDataUrl(''), null)
  assert.equal(normalizeThumbnailDataUrl(null), null)

  assert.deepEqual(resolveScreenshotRowIcon(SAMPLE_THUMB), {
    source: SAMPLE_THUMB,
    fallback: Icon.Image,
    variant: 'thumbnail'
  })
  for (const invalid of [null, undefined, '', 'data:image/svg+xml;base64,PHN2Zz4=', 'not-a-data-url']) {
    assert.deepEqual(resolveScreenshotRowIcon(invalid), {
      source: Icon.Image,
      variant: 'thumbnail'
    })
  }
})

test('界面：列表中成功截图显示缩略图；截图不存在或缩略图失败时显示默认图标', async () => {
  const okPath = `${DIR}\\ok.png`
  const missingPath = `${DIR}\\missing.png`
  const brokenPath = `${DIR}\\broken.png`

  host.ipc.screenshots_scan = async () => [
    shot('ok.png', { modifiedAt: 3000 }),
    shot('missing.png', { modifiedAt: 2000 }),
    shot('broken.png', { modifiedAt: 1000 })
  ]
  host.ipc.screenshots_thumbnail = async ({ filePaths, maxSize }) => {
    assert.ok(Array.isArray(filePaths))
    assert.equal(maxSize, 128)
    return {
      thumbnails: {
        [okPath]: SAMPLE_THUMB,
        [missingPath]: null,
        [brokenPath]: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
      }
    }
  }

  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand)
  try {
    await tick(20)
    const okRow = view.item('screenshot-ok.png')
    const missingRow = view.item('screenshot-missing.png')
    const brokenRow = view.item('screenshot-broken.png')

    assert.deepEqual(okRow.props.icon, {
      source: SAMPLE_THUMB,
      fallback: Icon.Image,
      variant: 'thumbnail'
    })
    assert.deepEqual(missingRow.props.icon, {
      source: Icon.Image,
      variant: 'thumbnail'
    })
    assert.deepEqual(brokenRow.props.icon, {
      source: Icon.Image,
      variant: 'thumbnail'
    })
    // 缩略图加载失败不应弹出错误 Toast 干扰浏览
    assert.equal(host.lastToast(), undefined)
  } finally {
    view.unmount()
  }
})

test('界面：宿主缩略图通道抛错或不存在时静默回退默认图标，不影响列表展示', async () => {
  host.ipc.screenshots_scan = async () => [shot('only.png')]
  host.ipc.screenshots_thumbnail = async () => {
    throw Object.assign(new Error('thumbnail generator crashed'), { code: 'INTERNAL_ERROR' })
  }

  await defaultScreenshotsManager.loadScreenshots(true)
  const view = await mount(ScreenshotsCommand)
  try {
    await tick(20)
    const row = view.item('screenshot-only.png')
    assert.deepEqual(row.props.icon, {
      source: Icon.Image,
      variant: 'thumbnail'
    })
    assert.equal(host.lastToast(), undefined)
  } finally {
    view.unmount()
  }
})

test('loadThumbnails：大数据量自动分批请求、命中缓存复用，强制刷新后感知截图已删除并回退默认图标', async () => {
  const count = SCREENSHOT_THUMBNAIL_BATCH_SIZE + 4
  const scanned = Array.from({ length: count }, (_, idx) => shot(`shot-${idx}.png`, { modifiedAt: 10000 - idx }))
  let deleted = false
  let batchCalls = 0

  host.ipc.screenshots_scan = async () => scanned
  host.ipc.screenshots_thumbnail = async ({ filePaths }) => {
    batchCalls += 1
    assert.ok(filePaths.length <= SCREENSHOT_THUMBNAIL_BATCH_SIZE)
    const thumbnails = {}
    for (const p of filePaths) {
      thumbnails[p] = deleted && p.endsWith('shot-0.png') ? null : SAMPLE_THUMB
    }
    return { thumbnails }
  }

  const mgr = new ScreenshotsManager()
  const items = await mgr.loadScreenshots(true)
  const first = await mgr.loadThumbnails(items)
  assert.equal(batchCalls, 2)
  assert.equal(first['screenshot-shot-0.png'], SAMPLE_THUMB)

  // 二次读取命中缓存，不再发 IPC
  const second = await mgr.loadThumbnails(items)
  assert.equal(batchCalls, 2)
  assert.equal(second['screenshot-shot-0.png'], SAMPLE_THUMB)

  // 文件被外部删除并强制重新扫描：清缓存重新查询，shot-0.png 回退为 null
  deleted = true
  const reloaded = await mgr.loadScreenshots(true)
  const afterDelete = await mgr.loadThumbnails(reloaded)
  assert.equal(batchCalls, 4)
  assert.equal(afterDelete['screenshot-shot-0.png'], null)
  assert.equal(afterDelete['screenshot-shot-1.png'], SAMPLE_THUMB)
})
