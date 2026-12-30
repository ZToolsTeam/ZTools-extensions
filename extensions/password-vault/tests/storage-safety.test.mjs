import test from 'node:test'
import assert from 'node:assert/strict'
import { getDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Vault, { encryptVaultEntries, decryptVaultEntries, createVaultEntry } from '../dist/index.js'

const key = 'ztools.password-vault.envelope.v1'
const password = 'audit-only-passphrase'
let host
test.beforeEach(() => { host = createHost() })

function findField(view, id) {
  function visit(value) {
    if (!value || typeof value !== 'object') return undefined
    if (value.props?.id === id) return value
    for (const child of Object.values(value)) {
      const found = visit(child)
      if (found) return found
    }
  }
  return visit(view.tree())
}

function field(view, id) {
  const found = findField(view, id)
  assert.ok(found, `缺少表单字段 ${id}`)
  return found
}

async function fillPassword(view, value = password, confirmValue = value) {
  field(view, 'masterPassword').props.onChange(value)
  const confirmField = findField(view, 'confirmMasterPassword')
  if (confirmField) confirmField.props.onChange(confirmValue)
  await tick()
}

function seed(value) {
  const stored = JSON.stringify(value)
  host.storage.set(key, stored)
  return stored
}

test('损坏、空值和未知版本一律保留原数据，不提供初始化动作', async () => {
  for (const raw of ['{broken', '', 'null', 'false', '0', '[]', '{}', null, false, 0,
    { version: 2, saltBase64: 'a', ivBase64: 'b', cipherTextBase64: 'c' }]) {
    const original = seed(raw)
    const view = await mount(Vault)
    try {
      assert.match(view.text(), /保险箱暂不可用|原数据未被修改/)
      assert.deepEqual(view.actions().map(a => a.props.title), ['重新读取保险箱'])
      await view.run(null, '重新读取保险箱')
      assert.equal(host.storage.get(key), original)
      assert.doesNotMatch(view.text(), /设置主密码并创建保险箱/)
    } finally { view.unmount() }
  }
})

test('存储暂时读取失败时可重试并解锁原保险箱，全程不重写密文', async () => {
  const entry = createVaultEntry({ title: '验收用假账号', category: 'login', secretPlain: 'not-a-real-secret' })
  const envelope = await encryptVaultEntries(password, [entry])
  const original = seed(JSON.stringify(envelope))
  host.faults.storageRead = new Error('临时读取失败')
  const view = await mount(Vault)
  try {
    assert.doesNotMatch(view.text(), /设置主密码并创建保险箱/)
    assert.equal(host.storage.get(key), original)
    host.faults.storageRead = null
    await view.run(null, '重新读取保险箱')
    await fillPassword(view)
    await view.run(null, '解锁保险箱')
    assert.match(view.text(), /验收用假账号/)
    assert.equal(host.storage.get(key), original)
  } finally { view.unmount() }
})

test('仅存储项不存在时创建加密保险箱，重复提交只创建一次', async () => {
  const view = await mount(Vault)
  try {
    await fillPassword(view)
    const submit = view.actions().find(a => a.props.title === '设置主密码并创建保险箱').props.onSubmit
    await Promise.all([submit({}), submit({})])
    await tick()
    const envelope = JSON.parse(JSON.parse(host.storage.get(key)))
    assert.deepEqual(await decryptVaultEntries(password, envelope), [])
    assert.equal(host.toasts.filter(t => t.title === '加密保险箱初始化完成').length, 1)
    assert.equal(host.storage.get(key).includes(password), false)
  } finally { view.unmount() }
})

test('读取后另一个窗口写入数据时，初始化原子拒绝覆盖并提供重试', async () => {
  const view = await mount(Vault)
  try {
    await fillPassword(view)
    const original = seed('另一个窗口刚写入的验收数据')
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.storage.get(key), original)
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(view.text(), /原数据未被覆盖/)
    assert.deepEqual(view.actions().map(a => a.props.title), ['重新读取保险箱'])
  } finally { view.unmount() }
})

test('写入失败不会解锁或宣称创建成功，重试读取后才能再次创建', async () => {
  const view = await mount(Vault)
  try {
    await fillPassword(view)
    host.faults.storageWrite = new Error('磁盘不可写')
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.storage.has(key), false)
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(view.text(), /磁盘不可写/)
    host.faults.storageWrite = null
    await view.run(null, '重新读取保险箱')
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.lastToast().title, '加密保险箱初始化完成')
  } finally { view.unmount() }
})

test('错误主密码与篡改密文只报解锁失败，不进入初始化或修改原文', async () => {
  const envelope = await encryptVaultEntries(password, [])
  const bytes = Buffer.from(envelope.cipherTextBase64, 'base64')
  bytes[0] ^= 1
  for (const [raw, pwd] of [[envelope, 'wrong-password'], [{ ...envelope, cipherTextBase64: bytes.toString('base64') }, password]]) {
    const original = seed(JSON.stringify(raw))
    const view = await mount(Vault)
    try {
      await fillPassword(view, pwd)
      await view.run(null, '解锁保险箱')
      assert.equal(host.lastToast().style, 'FAILURE')
      assert.equal(host.storage.get(key), original)
      assert.doesNotMatch(view.text(), /设置主密码并创建保险箱/)
    } finally { view.unmount() }
  }
})

test('读取期间不提供初始化；关闭页面后迟到结果不写入或弹成功提示', async () => {
  let resolveRead
  getDeclarativeBridge().storageGetItem = () => new Promise(resolve => { resolveRead = resolve })
  const view = await mount(Vault)
  assert.equal(view.tree().props.isLoading, true)
  assert.deepEqual(view.actions(), [])
  assert.doesNotMatch(view.text(), /设置主密码并创建保险箱/)
  view.unmount()
  resolveRead(undefined)
  await tick()
  assert.equal(host.storage.size, 0)
  assert.equal(host.toasts.length, 0)
})

test('兼容有效对象形式的旧加密信封，解锁时不改写存储格式', async () => {
  const envelope = await encryptVaultEntries(password, [])
  const original = seed(envelope)
  const view = await mount(Vault)
  try {
    await fillPassword(view)
    await view.run(null, '解锁保险箱')
    assert.equal(host.lastToast().title, '保险箱已解锁')
    assert.equal(host.storage.get(key), original)
  } finally { view.unmount() }
})

test('新建保险箱强制二次确认主密码：两次不一致直接阻断提交且不写入存储', async () => {
  const view = await mount(Vault)
  try {
    assert.ok(findField(view, 'confirmMasterPassword'), '新建表单必须包含确认主密码输入框')

    // 未填确认密码时阻断
    await fillPassword(view, password, '')
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.storage.has(key), false)
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().title, /两次主密码不一致/)
    assert.match(field(view, 'confirmMasterPassword').props.error || '', /不一致/)

    // 确认密码输错时阻断
    await fillPassword(view, password, `${password}-typo`)
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.storage.has(key), false)
    assert.equal(host.lastToast().style, 'FAILURE')

    // 两次一致时放行初始化
    await fillPassword(view, password, password)
    await view.run(null, '设置主密码并创建保险箱')
    assert.equal(host.storage.has(key), true)
    assert.equal(host.lastToast().title, '加密保险箱初始化完成')
  } finally { view.unmount() }
})

test('初始化表单显式提示主密码不可找回警告（中英双语且 en-US 零中文）', async () => {
  const zhView = await mount(Vault)
  try {
    assert.match(zhView.text(), /无法找回|永久无法恢复/)
  } finally { zhView.unmount() }

  host.setLocale('en-US')
  const enView = await mount(Vault)
  try {
    const enText = enView.text()
    assert.match(enText, /cannot be recovered or reset/i)
    assert.match(enText, /permanently unrecoverable/i)
    assert.doesNotMatch(enText, /[\u4e00-\u9fa5]/)
  } finally {
    enView.unmount()
    host.setLocale('zh-CN')
  }
})

test('60 万次 PBKDF2 解锁与列表变更期间设置 isLoading=true，完成后在 finally 恢复 false', async () => {
  const entry = createVaultEntry({ title: '加载态测试凭据', category: 'login', secretPlain: 'loading-secret' })
  const envelope = await encryptVaultEntries(password, [entry])
  seed(JSON.stringify(envelope))

  const subtle = globalThis.crypto.subtle
  const origDeriveKey = subtle.deriveKey.bind(subtle)
  let resolveDerive
  let markDeriveStarted
  const resetGate = () => new Promise(resolve => { markDeriveStarted = resolve })

  let deriveGate = resetGate()
  subtle.deriveKey = async (...args) => {
    markDeriveStarted()
    await new Promise(resolve => { resolveDerive = resolve })
    return origDeriveKey(...args)
  }

  const view = await mount(Vault)
  try {
    await fillPassword(view)
    const unlockPromise = view.run(null, '解锁保险箱')
    await deriveGate
    await tick()
    assert.equal(view.tree().props.isLoading, true, '解锁 PBKDF2 期间表单应处于 isLoading=true')
    assert.ok(findField(view, 'masterPassword'), '解锁 PBKDF2 期间应保留解锁表单而非切回读取页')
    resolveDerive()
    await unlockPromise
    await tick()
    assert.equal(view.tree().props.isLoading, false)
    assert.ok(view.item(entry.id))

    // 列表删除变更 PBKDF2 期间也应置 isLoading=true，完成后恢复 false
    deriveGate = resetGate()
    const deletePromise = view.run(view.item(entry.id), '删除此凭据')
    await deriveGate
    await tick()
    assert.equal(view.tree().props.isLoading, true, '列表变更 PBKDF2 期间应处于 isLoading=true')
    resolveDerive()
    await deletePromise
    await tick()
    assert.equal(view.tree().props.isLoading, false)
  } finally {
    subtle.deriveKey = origDeriveKey
    view.unmount()
  }
})
