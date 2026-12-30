import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import Vault, { encryptVaultEntries, decryptVaultEntries, createVaultEntry, commands, resolveOpenableUrl } from '../dist/index.js'
const key = 'ztools.password-vault.envelope.v1', password = 'audit-only-passphrase'
let host, views, originalEntry
beforeEach(async () => {
  host = createHost(); views = []; originalEntry = createVaultEntry({ title: '原有假凭据', category: 'login', username: 'fixture-user', secretPlain: 'not-a-real-secret' })
  await store([originalEntry])
  host.ipc.clipboard_copy_text = async params => { host.clipboard.text = params.text; return { success: true, clearAfterMs: 30000 } }
})
afterEach(async () => { for (const view of views) view.unmount(); await tick() })
async function store(entries) { host.storage.set(key, JSON.stringify(JSON.stringify(await encryptVaultEntries(password, entries)))) }
const read = () => decryptVaultEntries(password, JSON.parse(JSON.parse(host.storage.get(key))))
function field(value, id) {
  if (!value || typeof value !== 'object') return
  if (value.props?.id === id) return value
  for (const child of Object.values(value)) { const found = field(child, id); if (found) return found }
}
async function open(Command = Vault) {
  const v = await mount(Command, host); views.push(v)
  field(v.tree(), 'masterPassword').props.onChange(password); await tick(); await v.run(null, '解锁保险箱'); return v
}
async function form() { const f = await mountPushed(host); views.push(f); return f }
const globalAction = (v, id) => v.tree().props.filterBar.actions.find(a => a.id === id).onAction()
const save = f => f.run(null, '加密保存至保险箱')
async function editEntry(view, id) {
  const action = view.actions(view.item(id)).find(a => a.props.title === '编辑此凭据')
  assert.equal(action.type, 'Action.Push')
  host.pushed.push(action.props.target); await tick(); return form()
}
test('新建、编辑、锁定重开、删除使用真实加密和CAS，保留其他条目', async () => {
  const v = await open(); await globalAction(v, 'new-entry'); const f = await form()
  await f.fill('title', '新增假账号'); await f.fill('secretPlain', 'new-dummy-secret'); await save(f)
  assert.equal((await read()).length, 2); assert.ok(!host.storage.get(key).includes('new-dummy-secret'))
  const created = (await read()).find(e => e.title === '新增假账号')
  const edit = await editEntry(v, created.id)
  assert.equal(edit.field('secretPlain').props.value, 'new-dummy-secret')
  await edit.fill('title', '改名假账号'); await edit.fill('secretPlain', 'updated-dummy-secret'); await save(edit)
  const saved = await read(); assert.equal(saved.find(e => e.id === created.id).secretPlain, 'updated-dummy-secret'); assert.deepEqual(saved.find(e => e.id === originalEntry.id), originalEntry)
  await globalAction(v, 'lock-vault'); assert.match(v.text(), /解锁密码保险箱/)
  const reopened = await open(); assert.ok(reopened.item(created.id)); await reopened.run(reopened.item(created.id), '删除此凭据')
  assert.deepEqual(await read(), [originalEntry])
})
test('另一窗口修改后，旧窗口删除或保存不得覆盖新密文，必须重新读取', async () => {
  const v = await open(), added = createVaultEntry({ title: '另一窗口新增', category: 'apikey', secretPlain: 'new-foreign-fixture' })
  await store([originalEntry, added]); const before = host.storage.get(key)
  await v.run(v.item(originalEntry.id), '删除此凭据')
  assert.equal(host.storage.get(key), before); assert.equal(host.lastToast().style, 'FAILURE'); assert.match(v.text(), /重新读取/)
  await v.run(null, '重新读取保险箱'); field(v.tree(), 'masterPassword').props.onChange(password); await tick(); await v.run(null, '解锁保险箱')
  assert.ok(v.item(added.id)); const edit = await editEntry(v, originalEntry.id)
  await edit.fill('secretPlain', 'my-edit'); await store([added]); const changed = host.storage.get(key); await save(edit)
  assert.equal(host.storage.get(key), changed); assert.equal(host.pushed.length, 1); assert.equal(host.lastToast().style, 'FAILURE')
})
test('延迟CAS期间拒绝锁定与重复保存，写完再解锁读取完整结果', async () => {
  const v = await open(); await globalAction(v, 'new-entry'); const f = await form()
  await f.fill('title', '延迟提交'); await f.fill('secretPlain', 'delayed-fixture')
  const original = getDeclarativeBridge().storageCompareAndSet; let resume, markStarted, started = false, writes = 0
  const casStarted = new Promise(r => { markStarted = r })
  getDeclarativeBridge().storageCompareAndSet = async (...args) => { writes++; started = true; markStarted(); await new Promise(r => { resume = r }); return original(...args) }
  const pending = save(f)
  let timer
  try {
    await Promise.race([
      casStarted,
      pending.then(() => { if (!started) throw new Error('保存已完成但未进入 CAS') }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待进入 CAS 超时')), 15000) })
    ])
  } finally { clearTimeout(timer) }
  assert.ok(started); await save(f); await globalAction(v, 'lock-vault'); assert.match(host.lastToast().title, /正在保存/)
  resume(); await pending; assert.equal(writes, 1); assert.equal((await read()).length, 2)
  await globalAction(v, 'lock-vault'); const reopened = await open(); assert.equal(reopened.items().length, 2)
})
test('表单提交遇到写入失败保留输入且不成功退出，退出父页面后不提交迟到的加密结果', async () => {
  const v = await open(); await globalAction(v, 'new-entry'); const f = await form()
  await f.fill('title', '未保存数据'); await f.fill('secretPlain', 'unsaved-fixture')
  const before = host.storage.get(key); host.faults.storageWrite = Error('磁盘不可写'); await save(f)
  assert.equal(host.storage.get(key), before); assert.equal(host.pushed.length, 1); assert.equal(f.field('secretPlain').props.value, 'unsaved-fixture')
  host.faults.storageWrite = null; const pending = save(f); v.unmount(); await pending
  assert.equal(host.storage.get(key), before); assert.equal(host.lastToast().style, 'FAILURE')
})
test('复制与生成只走宿主敏感接口，退出页面不取消任务，缺失到期回执不得报成功', async () => {
  const v = await open(); await v.run(v.item(originalEntry.id), '复制密码 / Secret（30秒后自动清剪贴板）')
  const request = host.ipcCalls.at(-1); assert.equal(request[0], 'clipboard_copy_text'); assert.deepEqual(request[1], { text: originalEntry.secretPlain, sensitive: true })
  assert.equal(host.clipboard.text, originalEntry.secretPlain); v.unmount(); assert.equal(host.ipcCalls.length, 1)
  const another = await open(); await another.run(another.item(originalEntry.id), '立即生成 20 位高强度随机密码并复制')
  assert.equal(host.ipcCalls.at(-1)[1].sensitive, true); assert.equal(host.clipboard.text.length, 20)
  host.ipc.clipboard_copy_text = async () => ({ success: true }); const before = host.toasts.length
  await assert.rejects(another.run(another.item(originalEntry.id), '复制密码 / Secret（30秒后自动清剪贴板）'), /未确认自动清除/)
  assert.equal(host.toasts.length, before)
})
test('删除前必须确认：取消时不改密文、条目保留；确认框标明删除后无法恢复', async () => {
  const v = await open(); const before = host.storage.get(key)
  host.setConfirm(false)
  await v.run(v.item(originalEntry.id), '删除此凭据')
  assert.equal(host.storage.get(key), before); assert.ok(v.item(originalEntry.id))
  assert.equal(host.confirms.length, 1); assert.match(host.confirms[0].title, /原有假凭据/); assert.match(host.confirms[0].message, /无法恢复/)
  assert.equal(host.confirms[0].primaryAction.style, 'destructive')
  host.setConfirm(true)
  await v.run(v.item(originalEntry.id), '删除此凭据')
  assert.deepEqual(await read(), [])
})
test('「随机密码」入口不要求解锁：直接列出可复制的随机密码，走宿主敏感复制', async () => {
  assert.equal(typeof commands['vault-list'], 'function'); assert.equal(typeof commands['vault-generator'], 'function')
  const gen = await mount(commands['vault-generator'], host); views.push(gen)
  assert.equal(field(gen.tree(), 'masterPassword'), undefined); assert.doesNotMatch(gen.text(), /主密码/)
  const items = gen.items(); assert.equal(items.length, 4)
  const first = gen.item('strong-20'); assert.equal(first.props.title.length, 20)
  assert.equal(gen.item('strong-32').props.title.length, 32)
  assert.equal(gen.actions(first)[0].props.title, '复制密码')
  await gen.run(first, '复制密码')
  assert.deepEqual(host.ipcCalls.at(-1), ['clipboard_copy_text', { text: first.props.title, sensitive: true }])
  assert.equal(host.lastToast().style, 'SUCCESS')
  await gen.run(first, '重新生成'); assert.notEqual(gen.item('strong-20').props.title, first.props.title)
  assert.equal((await read()).length, 1)
})
test('[破坏性] 生成器复制时宿主未确认自动清除，提示失败而不是成功', async () => {
  const gen = await mount(commands['vault-generator'], host); views.push(gen)
  host.ipc.clipboard_copy_text = async () => ({ success: true })
  await gen.run(gen.item('plain-16'), '复制密码')
  assert.equal(host.lastToast().style, 'FAILURE'); assert.match(host.lastToast().message, /未确认自动清除/)
})
test('[破坏性] 系统随机源不可用时生成器显示错误与重新生成，不退回弱随机', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true })
  let gen
  try { gen = await mount(commands['vault-generator'], host); views.push(gen) }
  finally { Object.defineProperty(globalThis, 'crypto', original) }
  assert.equal(gen.items().length, 1); assert.match(gen.item('generate-error').props.subtitle, /VAULT_CRYPTO_UNAVAILABLE/)
  await gen.run(gen.item('generate-error'), '重新生成'); assert.equal(gen.items().length, 4)
})
test('生成器「存入保险箱」解锁后新建凭据预填所选密码；列表入口新建不预填', async () => {
  const gen = await mount(commands['vault-generator'], host); views.push(gen)
  const chosen = gen.item('plain-20'); const push = gen.actions(chosen).find(a => a.props.title === '存入保险箱…')
  assert.equal(push.type, 'Action.Push'); host.pushed.push(push.props.target)
  const vault = await form(); field(vault.tree(), 'masterPassword').props.onChange(password); await tick(); await vault.run(null, '解锁保险箱')
  await globalAction(vault, 'new-entry'); const genForm = await form()
  assert.equal(genForm.field('secretPlain').props.value, chosen.props.title)
  host.pushed.length = 0
  const list = await open(commands['vault-list']); await globalAction(list, 'new-entry'); const listForm = await form()
  assert.equal(listForm.field('secretPlain').props.value, '')
})
test('备注默认不在列表明文显示，显示明文后才出现；显示快捷键避开 macOS ⌘H 隐藏应用', async () => {
  const withNote = createVaultEntry({ title: '带备注', category: 'login', secretPlain: 'note-secret-fixture', note: 'recovery-code-fixture' })
  await store([withNote])
  const v = await open(); views.push(v)
  const shown = () => JSON.stringify([v.item(withNote.id).props.subtitle, v.item(withNote.id).props.accessories])
  assert.ok(!shown().includes('recovery-code-fixture')); assert.ok(!shown().includes('note-secret-fixture'))
  assert.match(v.item(withNote.id).props.subtitle, /有加密备注/)
  const reveal = v.actions(v.item(withNote.id)).find(a => /显示明文/.test(a.props.title))
  assert.notEqual(reveal.props.shortcut.key.toLowerCase(), 'h')
  await reveal.props.onAction(); await tick()
  assert.ok(shown().includes('recovery-code-fixture')); assert.ok(shown().includes('note-secret-fixture'))
  await v.search('recovery'); assert.equal(v.items().length, 1)
})

test('导出加密备份 JSON：仅导出加密信封密文，绝不含明文，且可正常解密还原', async () => {
  const v = await open()
  await v.run(v.item(originalEntry.id), '导出加密备份 JSON')
  assert.equal(host.lastToast().style, 'SUCCESS')
  assert.match(host.lastToast().title, /已复制加密备份 JSON/)

  const exportedText = host.clipboard.text
  assert.ok(!exportedText.includes(originalEntry.secretPlain), '备份 JSON 严禁包含明文密码')
  assert.ok(!exportedText.includes(originalEntry.username), '备份 JSON 严禁包含明文用户名')
  assert.ok(!exportedText.includes(password), '备份 JSON 严禁包含主密码')

  const parsed = JSON.parse(exportedText)
  assert.deepEqual(Object.keys(parsed).sort(), ['cipherTextBase64', 'ivBase64', 'kdfIterations', 'saltBase64', 'version'])
  const restored = await decryptVaultEntries(password, parsed)
  assert.deepEqual(restored, [originalEntry])

  // 锁定后的解锁界面也支持导出密文备份
  await globalAction(v, 'lock-vault')
  host.clipboard.text = ''
  await v.run(null, '导出加密备份 JSON')
  assert.equal(host.lastToast().style, 'SUCCESS')
  const lockedParsed = JSON.parse(host.clipboard.text)
  assert.deepEqual(await decryptVaultEntries(password, lockedParsed), [originalEntry])
})

test('锁定态支持加密备份恢复：校验密码失败不覆写，确认替换后原子恢复并解锁', async () => {
  const backupEntry = createVaultEntry({
    title: 'GitHub 恢复账号',
    category: 'login',
    username: 'restored-user',
    endpoint: 'github.com/settings',
    secretPlain: 'restored-secret-999',
    note: 'restored-note'
  })
  const backupPassword = 'backup-master-passphrase'
  const backupJson = JSON.stringify(await encryptVaultEntries(backupPassword, [backupEntry]))

  const v = await mount(Vault, host); views.push(v)
  const importAction = v.actions().find(a => a.props.title === '导入加密备份恢复')
  assert.equal(importAction.type, 'Action.Push')
  host.pushed.push(importAction.props.target); await tick()
  const importForm = await form()

  // 1. 密码错误时拒绝恢复，原库不变
  const before = host.storage.get(key)
  await importForm.fill('backupJson', backupJson)
  await importForm.fill('backupPassword', 'wrong-backup-password')
  await importForm.run(null, '解密验证并恢复保险箱')
  assert.equal(host.storage.get(key), before)
  assert.equal(host.lastToast().style, 'FAILURE')

  // 2. 已有保险箱时取消二次确认，原库不变
  host.setConfirm(false)
  await importForm.fill('backupPassword', backupPassword)
  await importForm.run(null, '解密验证并恢复保险箱')
  assert.equal(host.storage.get(key), before)
  assert.equal(host.confirms.length, 1)

  // 3. 确认替换后成功恢复并解锁
  host.setConfirm(true)
  await importForm.run(null, '解密验证并恢复保险箱')
  assert.equal(host.lastToast().style, 'SUCCESS')
  assert.ok(v.item(backupEntry.id))
  assert.equal(v.tree().props.isShowingDetail, true)
  const restored = await decryptVaultEntries(backupPassword, JSON.parse(JSON.parse(host.storage.get(key))))
  assert.deepEqual(restored, [backupEntry])
})

test('解锁态支持网址直开安全校验、掩码 Detail、修改主密码与空库零假数据', async () => {
  assert.equal(resolveOpenableUrl('https://github.com/login'), 'https://github.com/login')
  assert.equal(resolveOpenableUrl('github.com'), 'https://github.com/')
  assert.equal(resolveOpenableUrl('javascript:alert(1)'), null)
  assert.equal(resolveOpenableUrl('file:///etc/passwd'), null)

  const webEntry = createVaultEntry({
    title: 'Web 控制台',
    category: 'login',
    username: 'admin@example.com',
    endpoint: 'console.example.com/login',
    secretPlain: 'web-console-secret',
    note: 'secret-note'
  })
  const unsafeEntry = createVaultEntry({
    title: '危险协议条目',
    category: 'server',
    endpoint: 'javascript:alert(1)',
    secretPlain: 'server-secret'
  })
  await store([webEntry, unsafeEntry])
  const v = await open()

  // 掩码 Detail 未显明文前绝不泄露密码和备注
  const webItem = v.item(webEntry.id)
  const detailText = JSON.stringify(webItem.props.detail)
  assert.ok(!detailText.includes('web-console-secret'))
  assert.ok(!detailText.includes('secret-note'))
  assert.match(detailText, /••••••••••••/)
  assert.equal(webItem.props.detail.props.metadata, undefined)

  // 合法网址提供 OpenInBrowser，危险协议不提供
  const openAction = v.actions(webItem).find(a => a.props.title === '在浏览器中打开网址')
  assert.equal(openAction.type, 'Action.OpenInBrowser')
  assert.equal(openAction.props.url, 'https://console.example.com/login')
  const unsafeOpenAction = v.actions(v.item(unsafeEntry.id)).find(a => a.props.title === '在浏览器中打开网址')
  assert.equal(unsafeOpenAction, undefined)

  // 修改主密码：原密码解锁失败，新密码解锁成功
  const changeAction = v.actions(webItem).find(a => a.props.title === '修改主密码')
  assert.equal(changeAction.type, 'Action.Push')
  host.pushed.push(changeAction.props.target); await tick()
  const changeForm = await form()
  const nextPwd = 'new-strong-master-2026'
  await changeForm.fill('currentMasterPassword', password)
  await changeForm.fill('newMasterPassword', nextPwd)
  await changeForm.fill('confirmNewMasterPassword', nextPwd)
  await changeForm.run(null, '验证并重新加密保险箱')
  assert.equal(host.lastToast().style, 'SUCCESS')
  const envelopeAfter = JSON.parse(JSON.parse(host.storage.get(key)))
  await assert.rejects(decryptVaultEntries(password, envelopeAfter))
  assert.equal((await decryptVaultEntries(nextPwd, envelopeAfter)).length, 2)

  // 空库解锁零假数据
  await store([])
  const emptyView = await open()
  assert.equal(emptyView.tree().props.isShowingDetail, false)
  assert.ok(emptyView.item('empty-vault'))
  assert.equal(emptyView.items().length, 1)
})

test('保存加密备份文件…：调用保存对话框与写文件 IPC 写入纯密文，支持取消与写入失败处理', async () => {
  const writtenFiles = []
  host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: '/tmp/vault-backup.json' })
  host.ipc.filesystem_write_file = async (params) => {
    writtenFiles.push(params)
    return { success: true }
  }

  const v = await open()
  await v.run(v.item(originalEntry.id), '保存加密备份文件…')
  assert.equal(host.lastToast().style, 'SUCCESS')
  assert.match(host.lastToast().title, /已保存加密备份文件/)
  assert.equal(writtenFiles.length, 1)
  assert.equal(writtenFiles[0].path, '/tmp/vault-backup.json')
  assert.equal(writtenFiles[0].encoding, 'utf8')
  assert.ok(!writtenFiles[0].content.includes(originalEntry.secretPlain))
  assert.ok(!writtenFiles[0].content.includes(password))
  assert.deepEqual(await decryptVaultEntries(password, JSON.parse(writtenFiles[0].content)), [originalEntry])

  // 取消保存对话框时不写文件、不弹失败提示
  const toastCountBeforeCancel = host.toasts.length
  host.ipc.window_show_save_dialog = async () => ({ canceled: true })
  await v.run(v.item(originalEntry.id), '保存加密备份文件…')
  assert.equal(writtenFiles.length, 1)
  assert.equal(host.toasts.length, toastCountBeforeCancel)

  // 写文件失败时提示失败
  host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: '/tmp/fail.json' })
  host.ipc.filesystem_write_file = async () => { throw new Error('disk full') }
  await v.run(v.item(originalEntry.id), '保存加密备份文件…')
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.match(host.lastToast().title, /导出加密备份失败/)

  // 锁定态同样支持保存到文件
  await globalAction(v, 'lock-vault')
  host.ipc.window_show_save_dialog = async () => ({ canceled: false, filePath: '/tmp/locked-backup.json' })
  host.ipc.filesystem_write_file = async (params) => {
    writtenFiles.push(params)
    return { success: true }
  }
  await v.run(null, '保存加密备份文件…')
  assert.equal(host.lastToast().style, 'SUCCESS')
  assert.equal(writtenFiles.length, 2)
  assert.deepEqual(await decryptVaultEntries(password, JSON.parse(writtenFiles[1].content)), [originalEntry])
})
