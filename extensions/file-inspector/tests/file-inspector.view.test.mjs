import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import { FileInspectorCommand, inspectFileFromBuffer } from '../dist/index.js'

const host = createHost()
test.beforeEach(() => host.reset())
const pick = async view => { view.tree().props.filterBar.actions[0].onAction(); await tick() }
const load = bytes => {
  host.ipc.window_show_open_dialog = () => ({ canceled: false, filePath: '/tmp/sample.fake' })
  host.ipc.filesystem_read_file = () => ({ success: true, size: bytes.length, content: Buffer.from(bytes).toString('base64') })
}

test('界面自动识别 GBK，手动选择 Big5 后按该字符集保存，取消保存无成功提示', async () => {
  load(Buffer.from('a4a4a4e5', 'hex'))
  const view = await mount(FileInspectorCommand)
  try {
    await pick(view)
    view.tree().props.workbenchPanel.fields.find(f => f.id === 'previewEncoding').onChange('Big5')
    await tick()
    assert.match(view.text(), /中文/)
    host.ipc.window_show_save_dialog = () => ({ filePath: '/tmp/out.txt', canceled: false })
    host.ipc.filesystem_write_file = p => {
      const bytes = Buffer.from(p.content, 'base64')
      assert.equal(bytes.toString(), '\ufeff中文')
      return { success: true, size: bytes.length }
    }
    await view.run(view.item('line-1'), '另存为 UTF-8-BOM')
    assert.equal(host.lastToast().title, '转码文件已保存')
    const count = host.toasts.length
    host.ipc.window_show_save_dialog = () => ({ canceled: true })
    await view.run(view.item('line-1'), '另存为 UTF-8-BOM')
    assert.equal(host.toasts.length, count)
    assert.equal(view.tree().props.isLoading, false)
  } finally { view.unmount() }
})

test('二进制文件不能转码，后缀修正成功更新当前路径并移除重复修正动作', async () => {
  load(Buffer.from('89504e470d0a1a0a', 'hex'))
  host.ipc.window_show_select_folder_dialog = params => ({ canceled: false, folderPath: params.defaultPath })
  host.ipc.filesystem_move_file_no_replace = () => ({ success: true })
  const view = await mount(FileInspectorCommand)
  try {
    await pick(view)
    assert.deepEqual(view.tree().props.filterBar.actions.map(a => a.id), ['pick-file', 'fix-ext'])
    assert.ok(!view.actions(view.item('line-1')).some(a => a.props.title.includes('UTF-8')))
    await view.run(view.item('line-1'), '修正扩展名为 .png')
    assert.match(view.text(), /sample.png/)
    assert.deepEqual(view.tree().props.filterBar.actions.map(a => a.id), ['pick-file'])
    assert.ok(!view.actions(view.item('line-1')).some(a => a.props.title.includes('修正')))
  } finally { view.unmount() }
})

test('转换错误正常显示并结束忙碌状态，不把预览的100行当成完整文件保存', async () => {
  const info = inspectFileFromBuffer(Buffer.from('test'), '/tmp/sample.txt')
  const view = await mount(() => FileInspectorCommand({ initialDiagnostic: info }))
  try {
    await view.run(view.item('line-1'), '另存为 UTF-8-BOM')
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.equal(host.ipcCalls.length, 0)
    assert.equal(view.tree().props.isLoading, false)
  } finally { view.unmount() }
})

test('选择文件等待期间拒绝重复动作，离开插件后迟到结果不显示成功提示', async () => {
  let resolve
  host.ipc.window_show_open_dialog = () => new Promise(r => { resolve = r })
  const view = await mount(FileInspectorCommand)
  await pick(view)
  await pick(view)
  assert.equal(host.ipcCalls.length, 1)
  assert.equal(view.tree().props.isLoading, true)
  view.unmount()
  resolve({ canceled: true })
  await tick()
  assert.equal(host.toasts.length, 0)
})

test('状态条写明编码判断依据，不显示编造的置信度；扩展名不符的标签不用红色', async () => {
  load(Buffer.from('d6d0cec4', 'hex'))
  const view = await mount(FileInspectorCommand)
  try {
    await pick(view)
    const summary = view.tree().props.filterBar.summaryText
    assert.match(summary, /GBK/)
    assert.match(summary, /按 GBK \/ GB18030 推测/)
    assert.doesNotMatch(view.text(), /置信度/)
  } finally { view.unmount() }
  host.reset()
  load(Buffer.from('89504e470d0a1a0a', 'hex'))
  const png = await mount(FileInspectorCommand)
  try {
    await pick(png)
    const tag = png.item('line-1').props.accessories[0].tag
    assert.equal(tag, '应为 .png')
    assert.doesNotMatch(png.text(), /"color"/)
  } finally { png.unmount() }
})

const withPlatform = async (platform, fn) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { platform, userAgent: '' }, configurable: true })
  try { return await fn() } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete globalThis.navigator
  }
}

test('三个命令各自预选目标：未选文件时主动作是选择文件，载入后转码命令与扩展名命令的主动作不同', async () => {
  const { commands } = await import('../dist/index.js')
  assert.deepEqual(Object.keys(commands).sort(), ['file-fix-csv-bom', 'file-fix-extension', 'file-inspector-workbench'])
  for (const code of Object.keys(commands)) {
    const view = await mount(commands[code])
    try {
      assert.equal(view.actions()[0].props.title, '选择文件…', code)
      assert.equal(view.tree().props.workbenchPanel.title, '未选择文件')
    } finally { view.unmount() }
  }
  load(Buffer.from('a,b\r\n1,2', 'utf8'))
  host.ipc.window_show_open_dialog = () => ({ canceled: false, filePath: '/tmp/data.png' })
  const bom = await mount(commands['file-fix-csv-bom'])
  try {
    await pick(bom)
    assert.equal(bom.actions()[0].props.title, '另存为 UTF-8-BOM')
    assert.equal(bom.actions(bom.item('line-1'))[0].props.title, '另存为 UTF-8-BOM')
    assert.equal(bom.actions().at(-1).props.title, '选择其他文件…')
  } finally { bom.unmount() }
  load(Buffer.from('89504e470d0a1a0a', 'hex'))
  host.ipc.window_show_open_dialog = () => ({ canceled: false, filePath: '/tmp/photo.jpg' })
  const ext = await mount(commands['file-fix-extension'])
  try {
    await pick(ext)
    assert.match(ext.actions()[0].props.title, /^修正扩展名为 \./)
    assert.match(ext.actions(ext.item('line-1'))[0].props.title, /^修正扩展名为 \./)
  } finally { ext.unmount() }
})

test('扩展名命令遇到扩展名一致的文件时不显示修正动作，主动作退回另存或选择文件', async () => {
  const { commands } = await import('../dist/index.js')
  load(Buffer.from('89504e470d0a1a0a', 'hex'))
  host.ipc.window_show_open_dialog = () => ({ canceled: false, filePath: '/tmp/ok.png' })
  const view = await mount(commands['file-fix-extension'])
  try {
    await pick(view)
    assert.ok(!view.actions().some(a => a.props.title.startsWith('修正扩展名')))
    assert.equal(view.actions()[0].props.title, '选择其他文件…')
  } finally { view.unmount() }
})

test('目标换行符默认跟随系统：macOS 为 LF，Windows 为 CRLF，标签不带英文括注', async () => {
  for (const [platform, expected] of [['MacIntel', 'LF'], ['Win32', 'CRLF']]) {
    await withPlatform(platform, async () => {
      const view = await mount(FileInspectorCommand)
      try {
        const field = view.tree().props.workbenchPanel.fields.find(f => f.id === 'lineEndingTarget')
        assert.equal(field.value, expected, platform)
        assert.ok(!/Magic Bytes/.test(view.text()))
      } finally { view.unmount() }
    })
  }
})


test('支持通过 plugin_files_dropped 拖入文件读取并透视真实格式与编码', async () => {
  const listeners = new Map()
  globalThis.window.__ztoolsDeclarativeFeatures = { fileInput: false }
  globalThis.window.ztools = {
    events: {
      on(event, cb) {
        listeners.set(event, cb)
        return () => listeners.delete(event)
      }
    }
  }
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  host.ipc.filesystem_read_file = () => ({ success: true, size: bytes.length, content: bytes.toString('base64') })
  const view = await mount(FileInspectorCommand)
  try {
    assert.equal(typeof listeners.get('plugin_files_dropped'), 'function')
    listeners.get('plugin_files_dropped')({ payload: { files: ['/tmp/dropped.jpg'] } })
    await tick()
    assert.equal(view.tree().props.workbenchPanel.title, 'dropped.jpg')
    assert.equal(view.item('line-1').props.accessories[0].tag, '应为 .png')
  } finally {
    view.unmount()
    globalThis.window.__ztoolsDeclarativeFeatures = { fileInput: true }
    delete globalThis.window.ztools
  }
})

test('支持通过 Ctrl+V 粘贴任意扩展名伪装文件立即触发文件头与编码检测', async () => {
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
  host.ipc.filesystem_read_file = () => ({ success: true, size: bytes.length, content: bytes.toString('base64') })
  const view = await mount(FileInspectorCommand)
  try {
    await view.pasteFiles(['/tmp/pasted_disguised.csv'])
    await tick()
    assert.equal(view.tree().props.workbenchPanel.title, 'pasted_disguised.csv')
    assert.equal(view.item('line-1').props.accessories[0].tag, '应为 .png')
    assert.match(view.tree().props.filterBar.summaryText, /image\/png/)
  } finally {
    view.unmount()
  }
})

test('修正扩展名前先弹 confirmAlert 说明改名与下一步文件夹授权，取消时中止且不触发目录选择窗口', async () => {
  load(Buffer.from('89504e470d0a1a0a', 'hex'))
  let folderDialogCalled = false
  host.ipc.window_show_select_folder_dialog = () => {
    folderDialogCalled = true
    return { canceled: false, folderPath: '/tmp' }
  }
  const view = await mount(FileInspectorCommand)
  try {
    await pick(view)
    host.setConfirm(false)
    await view.run(view.item('line-1'), '修正扩展名为 .png')
    assert.equal(host.confirms.length, 1)
    assert.match(host.confirms[0].title, /\.fake/)
    assert.match(host.confirms[0].title, /\.png/)
    assert.match(host.confirms[0].message, /下一步需在系统窗口中授权该文件所在文件夹/)
    assert.equal(folderDialogCalled, false)
    assert.equal(host.ipcCalls.some(([m]) => m === 'window_show_select_folder_dialog'), false)
    assert.equal(host.ipcCalls.some(([m]) => m === 'filesystem_move_file_no_replace'), false)
    assert.equal(view.tree().props.workbenchPanel.title, 'sample.fake')
    assert.equal(view.tree().props.isLoading, false)
  } finally {
    view.unmount()
  }
})
