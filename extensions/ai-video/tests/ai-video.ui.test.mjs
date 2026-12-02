import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHost, installDirectoryHost, mount, tick } from '../../shared/test-harness.mjs'
import AiVideoCommand from '../dist/index.js'

const COLORFUL_EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u

function makeTempDir(spec) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-ai-video-ui-'))
  for (const [rel, content] of Object.entries(spec)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return root
}

const summary = view => view.tree().props.filterBar.props.summaryText

test('ai-video UI: 挂载零扫描、无演示假数据、顶栏恰为 2 个导入按钮，无彩色 Emoji', async () => {
  const host = createHost()
  const view = await mount(AiVideoCommand, host)

  assert.equal(host.ipcCalls.length, 0, '挂载后不应调用任何系统路径或目录扫描 IPC')
  const tree = view.tree()
  assert.deepEqual(tree.props.subList.items, [])
  assert.equal(summary(view), '尚未添加文件 · 可选择文件、文件夹，或直接拖入')

  const topActions = tree.props.filterBar.props.actions
  assert.equal(topActions.length, 2)
  assert.deepEqual(
    topActions.map(a => a.title),
    ['选择文件', '选择文件夹']
  )
  assert.deepEqual(
    view.actions().map(a => a.props.title),
    ['选择文件…', '选择文件夹…']
  )
  assert.ok(!COLORFUL_EMOJI.test(view.text()), '界面不能包含彩色 Emoji')
  view.unmount()
})

test('ai-video UI: 选择文件支持取消、报错、13 种扩展名与大小未识别提示', async () => {
  const host = createHost()
  const view = await mount(AiVideoCommand, host)

  // 取消
  host.ipc.window_show_open_dialog = async () => ({ canceled: true })
  await view.run(undefined, '选择文件…')
  assert.equal(host.toasts.length, 0)

  // 报错
  host.ipc.window_show_open_dialog = async () => {
    throw new Error('当前窗口的文件 capability 数量超过上限')
  }
  await view.run(undefined, '选择文件…')
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.match(host.lastToast().message, /改用「选择文件夹」/)

  // 选入 mkv、webp（无 size 返回）并过滤掉不支持的 txt
  host.ipc.window_show_open_dialog = async params => {
    assert.equal(
      params.filters,
      '视频与参考图|png;jpg;jpeg;webp;mp4;mov;mkv;avi;flv;webm;wmv;ts;m4v'
    )
    return {
      canceled: false,
      filePaths: ['D:\\RealClips\\demo.mkv', 'D:\\RealClips\\ref.webp', 'D:\\RealClips\\readme.txt']
    }
  }
  await view.run(undefined, '选择文件…')
  await tick(10)
  const items = view.tree().props.subList.items
  assert.deepEqual(
    items.map(i => i.props.title),
    ['demo.mkv', 'ref.webp']
  )
  assert.ok(items[0].props.accessories.some(a => a.text === '大小未识别'))
  assert.match(summary(view), /清空列表 Ctrl\+Shift\+Backspace/)
  assert.match(host.lastToast().message, /忽略 1 个不支持的文件/)
  view.unmount()
})

test('ai-video UI: 选择文件夹支持递归过滤、排除输出文件、截断提示，以及拖入文件夹与去重', async () => {
  const tmpDir = makeTempDir({
    'clip.mp4': 'video1',
    'sub/movie.ts': 'video2',
    'sub/first_frame.png': 'img',
    'clip_60fps_4k_2160p.mp4': 'out',
    'skip.docx': 'doc'
  })
  const manyDir = makeTempDir(
    Object.fromEntries(Array.from({ length: 505 }, (_, i) => [`clip_${String(i + 1).padStart(3, '0')}.mp4`, 'v']))
  )

  try {
    const host = createHost()
    await installDirectoryHost(host, { authorized: [tmpDir, manyDir] })
    const view = await mount(AiVideoCommand, host)

    // 选择文件夹
    host.ipc.window_show_select_folder_dialog = async () => ({ canceled: false, folderPath: tmpDir })
    await view.tree().props.filterBar.props.actions[1].onAction()
    await tick(15)
    assert.equal(host.ipcCalls.some(([m]) => m === 'window_show_open_dialog'), false)
    assert.deepEqual(
      view.tree().props.subList.items.map(i => i.props.title),
      ['clip.mp4', 'first_frame.png', 'movie.ts']
    )
    assert.match(host.lastToast().message, /忽略 2 个不支持的文件/)

    // 重复拖入同一文件去重，拖入不带 directories 的旧版客户端文件夹也展开
    const subDir = path.join(tmpDir, 'sub')
    await view.dropFiles([path.join(tmpDir, 'clip.mp4').toUpperCase()], { directories: [] })
    await tick(10)
    assert.equal(view.tree().props.subList.items.length, 3)
    assert.equal(host.lastToast().title, '这些文件已在列表中')

    // 清空后测试旧版路径拖放（不传 directories）与新事件回退
    await view.run(view.item(`ai-vid-${path.join(tmpDir, 'clip.mp4')}`), '清空列表')
    host.ipc.filesystem_directory_exists = async ({ path: target }) => ({
      success: true,
      exists: fs.existsSync(target) && fs.statSync(target).isDirectory()
    })
    await view.dropFiles([subDir])
    await tick(15)
    assert.equal(host.ipcCalls.some(([m]) => m === 'filesystem_directory_exists'), true)
    assert.deepEqual(
      view.tree().props.subList.items.map(i => i.props.title),
      ['first_frame.png', 'movie.ts']
    )

    // 超过 500 个截断提示
    await view.run(view.item(`ai-vid-${path.join(subDir, 'movie.ts')}`), '清空列表')
    host.ipc.window_show_select_folder_dialog = async () => ({ canceled: false, folderPath: manyDir })
    await view.tree().props.filterBar.props.actions[1].onAction()
    await tick(20)
    assert.equal(view.tree().props.subList.items.length, 500)
    assert.match(host.lastToast().message, /文件较多，只导入了一部分/)
    view.unmount()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(manyDir, { recursive: true, force: true })
  }
})

test('ai-video UI: 从列表移除、清空列表、处理中清空被拒绝、处理中移除条目不被写回，以及导入中清空丢弃结果', async () => {
  const host = createHost()
  host.ipc.filesystem_get_file_size = async () => ({ success: true, size: 8000000 })
  const view = await mount(AiVideoCommand, host)

  await view.pasteFiles(['D:\\RealClips\\a.mp4', 'D:\\RealClips\\b.mov'])
  await tick(15)

  // 挂起处理 A
  let releaseEnhance
  host.ipc.dllplugin_call = ({ params }) =>
    new Promise(resolve => {
      releaseEnhance = () =>
        resolve({
          ok: true,
          outputPath: 'D:\\RealClips\\a_60fps_4k_2160p.mp4',
          sizeBytes: 12000000,
          inputPath: params.inputPath
        })
    })

  const runItemAction = (id, title) =>
    view.actions(view.item(id)).find(a => a.props.title === title).props.onAction()

  const enhancing = runItemAction('ai-vid-D:\\RealClips\\a.mp4', '仅对当前视频执行「RIFE v4.6 补帧」')
  await tick()

  assert.equal(
    view.actions(view.item('ai-vid-D:\\RealClips\\a.mp4')).some(a => a.props.title === '从列表移除'),
    false,
    '正在处理中的条目不提供从列表移除'
  )
  assert.equal(
    view.actions(view.item('ai-vid-D:\\RealClips\\b.mov')).some(a => a.props.title === '从列表移除'),
    true
  )

  // 处理中清空列表被拒绝
  await runItemAction('ai-vid-D:\\RealClips\\a.mp4', '清空列表')
  assert.equal(host.lastToast().title, '正在处理，完成后再清空')
  assert.equal(view.tree().props.subList.items.length, 2)

  // 处理中移除未锁定的 B（不碰磁盘），待 A 完成后 B 不会回到列表
  await runItemAction('ai-vid-D:\\RealClips\\b.mov', '从列表移除')
  assert.deepEqual(
    view.tree().props.subList.items.map(i => i.props.title),
    ['a.mp4']
  )
  assert.equal(host.ipcCalls.some(([m]) => m === 'shell_trash_item'), false)

  releaseEnhance()
  await enhancing
  await tick()
  assert.deepEqual(
    view.tree().props.subList.items.map(i => i.props.title),
    ['a.mp4']
  )
  assert.ok(view.item('ai-vid-D:\\RealClips\\a.mp4').props.accessories.some(a => a.tag?.value === '已输出 · 4K'))

  // 导入中清空后结果丢弃
  let releaseDir
  host.ipc.window_show_select_folder_dialog = async () => ({ canceled: false, folderPath: 'D:\\Clips' })
  host.ipc.filesystem_get_directory_contents = () =>
    new Promise(resolve => {
      releaseDir = () =>
        resolve({
          success: true,
          files: [{ name: 'late.mp4', size: 9999, isDirectory: false, lastModified: new Date().toISOString() }]
        })
    })
  const importing = view.tree().props.filterBar.props.actions[1].onAction()
  await tick()
  assert.match(summary(view), /正在导入/)

  host.toasts.length = 0
  await runItemAction('ai-vid-D:\\RealClips\\a.mp4', '清空列表')
  assert.equal(view.tree().props.subList.items.length, 0)

  releaseDir()
  await importing
  await tick(10)
  assert.equal(view.tree().props.subList.items.length, 0)
  assert.equal(host.toasts.length, 0)
  view.unmount()
})

test('ai-video UI: 非客户端环境下提示需要在 ZTools 客户端中使用', async () => {
  const host = createHost()
  delete globalThis.window
  const view = await mount(AiVideoCommand, host)
  assert.equal(view.tree().props.subList.emptyText, '需要在 ZTools 客户端中使用')
  await view.run(undefined, '选择文件…')
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.equal(host.lastToast().message, '需要在 ZTools 客户端中使用')
  view.unmount()
})

test('ai-video UI: 旧版客户端走 plugin_files_dropped 回退导入，组件卸载后处理回调不再写回', async () => {
  const host = createHost()
  globalThis.window.__ztoolsDeclarativeFeatures = {}
  const view = await mount(AiVideoCommand, host)
  host.emitEvent('plugin_files_dropped', { payload: { files: ['D:\\RealClips\\legacy.avi'] } })
  await tick(15)
  assert.deepEqual(
    view.tree().props.subList.items.map(i => i.props.title),
    ['legacy.avi']
  )

  let release
  host.ipc.dllplugin_call = () =>
    new Promise(resolve => {
      release = () => resolve({ ok: true, outputPath: 'D:\\RealClips\\legacy_60fps_4k_2160p.mp4', sizeBytes: 50000 })
    })
  const pending = view
    .actions(view.item('ai-vid-D:\\RealClips\\legacy.avi'))
    .find(a => a.props.title === '仅对当前视频执行「RIFE v4.6 补帧」')
    .props.onAction()
  await tick()
  host.toasts.length = 0
  view.unmount()
  release()
  await pending
  await tick()
  assert.equal(host.toasts.length, 0, '组件卸载后处理回调不得继续弹 Toast 或写回状态')
})
