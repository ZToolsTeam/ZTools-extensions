import test from 'node:test'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import Command, { genUuid, cipherAes } from '../dist/index.js'
import { encodeText, decodeText, generateUuids } from '../dist/codecs.js'
const host = createHost()
test.beforeEach(() => host.reset())

test('URL/Unicode/UTF-8 Hex 可往返中文与非 BMP；异常编码明确失败', () => {
  for (const mode of ['url', 'unicode', 'hex']) for (const text of ['hello', '中文😀', '', '\n\\u1234']) assert.equal(decodeText(encodeText(text, mode), mode), text)
  for (const [text, mode] of [['%FF', 'url'], ['%xx', 'url'], ['\\uXYZ1', 'unicode'], ['123', 'hex'], ['gg', 'hex'], ['ff', 'hex']]) assert.throws(() => decodeText(text, mode))
})

test('URL 深链进入编解码模式，UUID 子命令生成可复制的 v4 批量结果', async () => {
  globalThis.window.__ztoolsLaunchContext = { featureCode: 'codec-url' }
  const view = await mount(Command)
  try {
    await view.search('%E4%B8%AD')
    assert.equal(view.item('decode').props.title, '中')
    await view.run(view.item('decode'), '复制')
    assert.equal(host.clipboard.text, '中')
  } finally { view.unmount(); delete globalThis.window.__ztoolsLaunchContext }
  const uuidView = await mount(genUuid)
  try {
    await uuidView.search('10')
    await uuidView.run(uuidView.item('uuid-item-0'), '复制全部 UUID')
    const list = host.clipboard.text.split('\n')
    assert.equal(list.length, 10); assert.equal(new Set(list).size, 10)
    list.forEach(id => assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/))
    await uuidView.search('0'); await uuidView.run(uuidView.item('uuid-error'), '重新生成')
    assert.equal(uuidView.actions(uuidView.item('uuid-error')).some(a => a.props.title === '复制全部 UUID'), false)
    assert.match(host.lastToast().title, /失败/)
  } finally { uuidView.unmount() }
})

test('UUID 数量边界及随机源失败都不产生伪随机结果', () => {
  assert.equal(generateUuids('1000').length, 1000)
  for (const count of ['0', '-1', '1.5', '1001', '1e2', '']) assert.throws(() => generateUuids(count))
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  try { Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} }); assert.throws(() => generateUuids('1'), /安全随机数/) }
  finally { Object.defineProperty(globalThis, 'crypto', descriptor) }
})

test('AES 在途输入变化与卸载后不发布旧结果或成功提示', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  const real = webcrypto.subtle
  let release
  const gate = new Promise(resolve => { release = resolve })
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle: {
    importKey: (...args) => real.importKey(...args), encrypt: async (...args) => { await gate; return real.encrypt(...args) }, decrypt: (...args) => real.decrypt(...args)
  } } })
  host.pushed.push(cipherAes)
  const form = await mountPushed(host)
  try {
    await form.fill('text', '旧内容'); await form.fill('key', 'test-password')
    const pending = form.actions(null).find(a => a.props.onSubmit).props.onSubmit({})
    await form.fill('text', '新内容')
    release(); await pending; await tick()
    assert.ok(!form.actions(null).some(a => a.props.title === '复制结果'))
    assert.ok(!host.toasts.some(t => t.title === '加密完成'))
    await form.run(null, '加密')
    assert.ok(form.actions(null).some(a => a.props.title === '复制结果'))
    host.toasts.length = 0
    const second = form.actions(null).find(a => a.props.onSubmit).props.onSubmit({})
    form.unmount(); await second
    assert.equal(host.toasts.length, 0)
  } finally { release(); form.unmount(); Object.defineProperty(globalThis, 'crypto', descriptor) }
})

test('[异常] URL 解码失败给出中文原因；不成对代理项不静默编码或解码', () => {
  assert.throws(() => decodeText('%E4%B8', 'url'), /不是合法的 URL 编码/)
  assert.throws(() => decodeText('100%', 'url'), /不是合法的 URL 编码/)
  assert.throws(() => decodeText('\\ud83d', 'unicode'), /代理项不成对/)
  assert.throws(() => decodeText('\\ude00\\ud83d', 'unicode'), /代理项不成对/)
  assert.equal(decodeText('\\ud83d\\ude00', 'unicode'), '😀')
  assert.throws(() => encodeText('a\ud83d', 'url'), /代理项/)
  assert.throws(() => encodeText('a\ud83d', 'hex'), /代理项/)
  assert.equal(encodeText('\ud83d', 'unicode'), '\\ud83d')
})

test('[异常] 散列模式输入含不成对代理项时提示错误，不崩溃也不给出替换后文字的散列', async () => {
  const view = await mount(Command)
  try {
    await view.search('abc\ud800')
    assert.equal(view.item('invalid-text').props.title, '输入包含不成对的 Unicode 代理项')
    assert.throws(() => view.item('sha256'), /找不到列表项/)
    await view.run(view.item('invalid-text'), '清空输入')
    assert.equal(view.tree().props.searchText, '')
  } finally { view.unmount() }
})

test('hmac 命令直接打开 HMAC 表单，结果与 Node 标准实现一致', async () => {
  const { cipherHmac } = await import('../dist/index.js')
  const { createHmac } = await import('node:crypto')
  host.pushed.push(cipherHmac)
  const form = await mountPushed(host)
  try {
    assert.equal(form.tree().props.navigationTitle, 'HMAC 计算')
    await form.fill('text', '消息😀'); await form.fill('key', 'k')
    await form.run(null, '复制 HMAC')
    assert.equal(host.clipboard.text, createHmac('sha256', 'k').update('消息😀').digest('hex'))
  } finally { form.unmount() }
})

test('filterBar 显式 [选择文件] 与 [读剪贴板] 入口及本地文件哈希 + 剪贴板校验值自动比对', async () => {
  const { createHash } = await import('node:crypto')
  const { Color } = await import('@ztools/declarative-ui')
  const fileBytes = Buffer.from('hello-ztools-file-payload')
  const expectedSha256 = createHash('sha256').update(fileBytes).digest('hex')
  const expectedMd5 = createHash('md5').update(fileBytes).digest('hex')

  const origElectron = globalThis.window?.__ztoolsElectron
  globalThis.window = globalThis.window || {}
  globalThis.window.__ztoolsElectron = {
    transport: {
      methods: {
        window_show_open_dialog: async () => ({ success: true, data: { canceled: false, filePath: 'D:/downloads/demo.bin' } }),
        filesystem_read_file: async () => ({ success: true, data: { content: fileBytes.toString('base64') } })
      }
    }
  }

  const view = await mount(Command)
  try {
    const barActions = view.tree().props.filterBar?.actions || []
    assert.deepEqual(barActions.map((a) => a.id), ['pick-file', 'read-clipboard'])

    // 剪贴板预置官方 SHA-256（带 sha256: 前缀）-> 选择文件后自动比对命中
    host.clipboard.text = `sha256:${expectedSha256.toUpperCase()}`
    await barActions.find((a) => a.id === 'pick-file').onAction()
    await tick(20)

    const shaItem = view.item('file-sha256')
    assert.equal(shaItem.props.title, expectedSha256)
    assert.equal(view.item('file-md5-lower').props.title, expectedMd5)
    assert.equal(shaItem.props.accessories[0].tag, '与剪贴板一致')
    assert.match(shaItem.props.detail.props.markdown, /完全匹配/)

    // 剪贴板换为不匹配的 64 位哈希 -> filterBar 收敛为 [pick-file, verify-clipboard-hash]（共 2 个按钮）并提示不一致
    host.clipboard.text = '0'.repeat(64)
    const fileBarActions = view.tree().props.filterBar?.actions || []
    assert.deepEqual(fileBarActions.map((a) => a.id), ['pick-file', 'verify-clipboard-hash'])
    const verifyBtn = fileBarActions.find((a) => a.id === 'verify-clipboard-hash')
    assert.ok(verifyBtn)
    await verifyBtn.onAction()
    await tick(20)
    assert.equal(view.item('file-sha256').props.accessories[0].tag.value, '与剪贴板不一致')
    assert.equal(view.item('file-sha256').props.accessories[0].tag.color, Color.Red)

    // 剪贴板为非哈希文本 -> 比对提示格式不合法
    host.clipboard.text = 'not-a-hash'
    await verifyBtn.onAction()
    await tick(20)
    assert.match(host.lastToast().title, /十六进制哈希值/)
  } finally {
    view.unmount()
    if (origElectron === undefined) delete globalThis.window.__ztoolsElectron
    else globalThis.window.__ztoolsElectron = origElectron
  }
})
