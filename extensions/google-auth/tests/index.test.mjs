import test from 'node:test'
import assert from 'node:assert/strict'
import { Color } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import { installSecureStorage } from './secure-storage-double.mjs'
import GoogleAuthCommand from '../dist/index.js'
import { generateTOTP, generateNextTOTP, maskToken, isExpiringSoon, parseOTPAuthURL, extractOTPAuthURL, sanitizeStoredAccounts, createAccount, ACCOUNTS_STORAGE_KEY } from '../dist/logic.js'

const host = createHost()
let ss
test.beforeEach(() => {
  host.reset()
  ss = installSecureStorage(host)
})

const b32 = (ascii) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of Buffer.from(ascii)) bits += c.toString(2).padStart(8, '0')
  let o = ''
  for (let i = 0; i < bits.length; i += 5) o += A[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]
  return o
}

test('RFC 6238 附录 B 全部 18 组标准向量', () => {
  const keys = { SHA1: b32('12345678901234567890'), SHA256: b32('12345678901234567890123456789012'), SHA512: b32('1234567890123456789012345678901234567890123456789012345678901234') }
  const V = [[59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'], [1111111111, '14050471', '67062674', '99943326'], [1234567890, '89005924', '91819424', '93441116'], [2000000000, '69279037', '90698825', '38618901'], [20000000000, '65353130', '77737706', '47863826']]
  for (const [t, a, b, c] of V) {
    assert.equal(generateTOTP(keys.SHA1, { nowMs: t * 1000, digits: 8, algorithm: 'SHA1' }), a)
    assert.equal(generateTOTP(keys.SHA256, { nowMs: t * 1000, digits: 8, algorithm: 'SHA256' }), b)
    assert.equal(generateTOTP(keys.SHA512, { nowMs: t * 1000, digits: 8, algorithm: 'SHA512' }), c)
  }
})

test('首次打开没有示例账号，口令不显示 ERR，且使用 EmptyView 不包空分组', async () => {
  const view = await mount(GoogleAuthCommand)
  assert.ok(!view.text().includes('octocat'))
  assert.equal(view.items().length, 0)
  assert.equal(view.emptyView().props.title, '还没有 2FA 账号')
  assert.ok(!view.text().includes('List.Section'))
  view.unmount()
})

test('粘贴 otpauth 链接添加账号，写入存储；删除需要确认', async () => {
  const view = await mount(GoogleAuthCommand)
  await view.run(null, '添加 2FA 账号')
  const form = await mountPushed(host)
  await form.fill('secret', 'otpauth://totp/GitHub:me%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub')
  await form.run(null, '保存账号')
  await tick()
  const stored = ss.read(ACCOUNTS_STORAGE_KEY)
  assert.equal(stored.length, 1)
  assert.equal(stored[0].issuer, 'GitHub')
  const item = view.items().find((i) => i.props.title.startsWith('me@x.com'))
  assert.match(item.props.title, /\d{3} \d{3}$/)
  host.setConfirm(false)
  await view.run(item, '删除该账号')
  assert.equal(ss.read(ACCOUNTS_STORAGE_KEY).length, 1, '取消确认时不删除')
  host.setConfirm(true)
  await view.run(view.items().find((i) => i.props.title.startsWith('me@x.com')), '删除该账号')
  assert.equal(ss.read(ACCOUNTS_STORAGE_KEY).length, 0)
  view.unmount()
})

test('[故障注入] 保存失败时不关闭表单、不显示新账号', async () => {
  const view = await mount(GoogleAuthCommand)
  await view.run(null, '添加 2FA 账号')
  const form = await mountPushed(host)
  ss.faults.set = new Error('磁盘已满')
  await form.fill('name', 'a')
  await form.fill('secret', 'JBSWY3DPEHPK3PXP')
  await form.run(null, '保存账号')
  assert.equal(host.pushed.length, 1, '表单仍然打开')
  assert.equal(view.items().length, 0)
  assert.ok(view.emptyView())
  view.unmount()
})

test('[数据损坏] 存储里的坏条目被丢弃，非法密钥报错而不是显示假口令', () => {
  const good = createAccount({ name: 'ok', secret: 'JBSWY3DPEHPK3PXP' })
  const out = sanitizeStoredAccounts([good, null, { id: 'x', name: 'bad', secret: '1890!' }, 'str'])
  assert.deepEqual(out.map((a) => a.name), ['ok'])
  assert.throws(() => createAccount({ name: 'x', secret: '0189' }), /Base32/)
  assert.throws(() => parseOTPAuthURL('https://example.com'), /otpauth/)
  assert.throws(() => generateTOTP(''), /不能为空/)
})

test('空列表不渲染占位项，List 级主次动作依次为添加账号与从剪贴板导入', async () => {
  const view = await mount(GoogleAuthCommand)
  try {
    await tick()
    assert.equal(view.items().length, 0)
    assert.ok(view.emptyView())
    const globalTitles = view.actions(null).map(a => a.props.title)
    assert.deepEqual(globalTitles.slice(0, 2), ['添加 2FA 账号', '从剪贴板导入 otpauth 链接'])
    assert.ok(!view.text().includes('立即添加'))
  } finally { view.unmount() }
})

test('从剪贴板导入 otpauth 链接：成功写入加密存储；非链接、无效链接不写入并如实提示', async () => {
  const view = await mount(GoogleAuthCommand)
  try {
    await tick()
    host.clipboard.text = '只是普通文字'
    await view.run(null, '从剪贴板导入 otpauth 链接')
    assert.equal(host.lastToast().title, '剪贴板里没有 otpauth:// 链接')
    assert.equal(ss.read(ACCOUNTS_STORAGE_KEY), undefined)

    host.clipboard.text = 'otpauth://hotp/X:y?secret=JBSWY3DPEHPK3PXP&counter=1'
    await view.run(null, '从剪贴板导入 otpauth 链接')
    assert.equal(host.lastToast().title, '无法解析剪贴板里的链接')
    assert.equal(ss.read(ACCOUNTS_STORAGE_KEY), undefined)

    host.clipboard.text = '  otpauth://totp/GitHub:me%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub  '
    await view.run(null, '从剪贴板导入 otpauth 链接')
    const stored = ss.read(ACCOUNTS_STORAGE_KEY)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].issuer, 'GitHub')
    assert.equal(host.lastToast().title, '已添加账号 me@x.com')
    assert.ok(view.items().some(i => i.props.title.startsWith('me@x.com')))

    // 支持从多行文本 / OCR 文本中提取嵌入式 otpauth:// 链接
    const extracted = extractOTPAuthURL('Backup QR text:\notpauth://totp/GitLab:dev%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=GitLab\nKeep safe')
    assert.equal(extracted, 'otpauth://totp/GitLab:dev%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=GitLab')
    host.clipboard.text = 'Please save this URI:\notpauth://totp/GitLab:dev%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=GitLab\nThanks'
    await view.run(null, '从剪贴板导入 otpauth 链接')
    const storedAfterMulti = ss.read(ACCOUNTS_STORAGE_KEY)
    assert.equal(storedAfterMulti.length, 2)
    assert.ok(view.items().some(i => i.props.title.startsWith('dev@x.com')))
  } finally { view.unmount() }
})

test('编辑已有账号：预填原配置、留空保留原密钥、支持更新参数及密钥并持久化', async () => {
  const original = createAccount({
    name: 'old@example.com',
    issuer: 'GitHub',
    secret: 'JBSWY3DPEHPK3PXP',
    digits: 6,
    period: 30,
    algorithm: 'SHA1'
  })
  ss.put(ACCOUNTS_STORAGE_KEY, [original])

  const view = await mount(GoogleAuthCommand)
  try {
    await tick()
    const item = view.items().find(i => i.props.id === original.id)
    const editAction = view.actions(item).find(a => a.props.title === '编辑账号')
    assert.ok(editAction, '列表项 ActionPanel 应包含「编辑账号」动作')
    assert.equal(editAction.type, 'Action.Push')

    host.pushed.push(editAction.props.target)
    const editForm = await mountPushed(host)
    try {
      assert.equal(editForm.field('name').props.value, 'old@example.com')
      assert.equal(editForm.field('issuer').props.value, 'GitHub')
      assert.equal(editForm.field('digits').props.value, '6')
      assert.equal(editForm.field('period').props.value, '30')
      assert.equal(editForm.field('secret').props.value, '', '密钥框默认留空以保留原密钥')

      // 修改名称、服务商与周期，不填密钥 -> 保留原密钥
      await editForm.fill('name', 'new@example.com')
      await editForm.fill('issuer', 'GitHub Enterprise')
      await editForm.fill('period', '60')
      await editForm.run(null, '保存修改')
      await tick()

      assert.equal(host.pushed.length, 0, '保存成功后应自动关闭编辑表单')
      const savedList = ss.read(ACCOUNTS_STORAGE_KEY)
      assert.equal(savedList.length, 1)
      assert.equal(savedList[0].id, original.id)
      assert.equal(savedList[0].name, 'new@example.com')
      assert.equal(savedList[0].issuer, 'GitHub Enterprise')
      assert.equal(savedList[0].period, 60)
      assert.equal(savedList[0].secret, 'JBSWY3DPEHPK3PXP')
      assert.ok(view.items().some(i => i.props.title.startsWith('new@example.com')))
    } finally {
      editForm.unmount()
    }

    // 再次编辑并更新密钥与位数；先测试存储写入失败时不关闭表单
    const updatedItem = view.items().find(i => i.props.id === original.id)
    const secondEdit = view.actions(updatedItem).find(a => a.props.title === '编辑账号')
    host.pushed.push(secondEdit.props.target)
    const editForm2 = await mountPushed(host)
    try {
      ss.faults.set = new Error('写入受阻')
      await editForm2.fill('digits', '8')
      await editForm2.fill('secret', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
      await editForm2.run(null, '保存修改')
      await tick()
      assert.equal(host.pushed.length, 1, '写入失败时不应关闭编辑表单')

      ss.faults.set = null
      await editForm2.run(null, '保存修改')
      await tick()
      assert.equal(host.pushed.length, 0)
      const savedList2 = ss.read(ACCOUNTS_STORAGE_KEY)
      assert.equal(savedList2[0].digits, 8)
      assert.equal(savedList2[0].secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
    } finally {
      editForm2.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('[敏感剪贴板] 复制原始密钥走 clipboard_copy_text(sensitive: true)，取消不复制，TOTP 口令复制保持顺手', async () => {
  const acc = createAccount({ name: 'GitHub', secret: 'JBSWY3DPEHPK3PXP' })
  ss.put(ACCOUNTS_STORAGE_KEY, [acc])
  host.ipc.clipboard_copy_text = async () => ({ success: true, clearAfterMs: 30000 })

  const view = await mount(GoogleAuthCommand)
  try {
    await tick()
    const item = view.items().find((i) => i.props.title.startsWith('GitHub'))

    // 取消确认：不调用敏感剪贴板也不写普通剪贴板
    host.setConfirm(false)
    await view.run(item, '复制 Base32 密钥')
    assert.equal(host.ipcCalls.filter(([m]) => m === 'clipboard_copy_text').length, 0)
    assert.equal(host.clipboard.text, '')

    // 确认后走敏感剪贴板
    host.setConfirm(true)
    await view.run(item, '复制 Base32 密钥')
    const sensitiveCalls = host.ipcCalls.filter(([m]) => m === 'clipboard_copy_text')
    assert.equal(sensitiveCalls.length, 1)
    assert.deepEqual(sensitiveCalls[0][1], { text: 'JBSWY3DPEHPK3PXP', sensitive: true })
    assert.equal(host.clipboard.text, '', '走宿主敏感剪贴板时不写普通 Clipboard.copy')
    assert.equal(host.lastToast().title, '已复制密钥')
    assert.match(host.lastToast().message, /30 秒后自动清除/)

    // 切英文验证 i18n 提示
    host.setLocale('en-US')
    await tick()
    await view.run(view.items().find((i) => i.props.title.startsWith('GitHub')), 'Copy Base32 Secret')
    assert.equal(host.lastToast().title, 'Secret Copied')
    assert.match(host.lastToast().message, /30s/)
    host.setLocale('zh-CN')
    await tick()

    // TOTP 动态口令复制保持顺手（无需确认直接复制）
    const confirmsBefore = host.confirms.length
    await view.run(view.items().find((i) => i.props.title.startsWith('GitHub')), '复制动态口令')
    assert.equal(host.confirms.length, confirmsBefore)
    assert.match(host.clipboard.text, /^\d{6}$/)
  } finally { view.unmount() }
})

test('[敏感剪贴板降级与异常] 旧宿主优雅降级 Clipboard.copy，明确权限/写入失败不降级且如实报错', async () => {
  const acc = createAccount({ name: 'AWS', secret: 'JBSWY3DPEHPK3PXP' })
  ss.put(ACCOUNTS_STORAGE_KEY, [acc])
  const view = await mount(GoogleAuthCommand)
  try {
    await tick()
    const item = view.items().find((i) => i.props.title.startsWith('AWS'))

    // 1. 宿主未实现 clipboard_copy_text（NOT_SUPPORTED）-> 优雅降级到 Clipboard.copy
    await view.run(item, '复制 Base32 密钥')
    assert.equal(host.clipboard.text, 'JBSWY3DPEHPK3PXP')
    assert.equal(host.lastToast().title, '已复制密钥')
    assert.match(host.lastToast().message, /手动清空/)

    // 2. 旧宿主成功但未返回 clearAfterMs -> 不重复写 Clipboard.copy，按非敏感提示
    host.clipboard.text = ''
    host.ipc.clipboard_copy_text = async () => ({ success: true })
    await view.run(item, '复制 Base32 密钥')
    assert.equal(host.clipboard.text, '')
    assert.match(host.lastToast().message, /手动清空/)

    // 3. 宿主明确返回非不支持类失败（PERMISSION_DENIED）-> 不降级写普通剪贴板，弹失败提示
    host.clipboard.text = ''
    host.ipc.clipboard_copy_text = async () => {
      throw Object.assign(new Error('剪贴板写入被拒绝'), { code: 'PERMISSION_DENIED' })
    }
    await view.run(item, '复制 Base32 密钥')
    assert.equal(host.clipboard.text, '')
    assert.equal(host.lastToast().title, '复制失败')
    assert.match(host.lastToast().message, /剪贴板写入被拒绝/)
  } finally { view.unmount() }
})

test('<=5s 红标警示、脱敏切换、下一周期口令预告与显式添加/导入入口', async () => {
  assert.equal(isExpiringSoon(5), true)
  assert.equal(isExpiringSoon(1), true)
  assert.equal(isExpiringSoon(6), false)
  assert.equal(maskToken(6), '••• •••')
  assert.equal(maskToken(8), '•••• ••••')

  const acc = createAccount({ name: 'CorpVPN', issuer: 'Corp', secret: 'JBSWY3DPEHPK3PXP', period: 30, digits: 6 })
  ss.put(ACCOUNTS_STORAGE_KEY, [acc])

  const realNow = Date.now
  // 设定时间为周期第 27 秒（剩余 3 秒 <= 5 秒，触发红标警示）
  Date.now = () => 1700000007000 // 1700000007 % 30 = 27 => remaining = 3
  try {
    const view = await mount(GoogleAuthCommand)
    try {
      await tick()
      // 显式添加/导入入口
      const fbIds = view.tree().props.filterBar.actions.map(a => a.id)
      assert.deepEqual(fbIds, ['add-account', 'import-clipboard'])

      const item = view.items().find(i => i.props.id === acc.id)
      const expectedCur = generateTOTP(acc.secret, { nowMs: 1700000007000, period: 30, digits: 6, algorithm: 'SHA1' })
      const expectedNext = generateNextTOTP(acc.secret, { nowMs: 1700000007000, period: 30, digits: 6, algorithm: 'SHA1' })
      assert.notEqual(expectedCur, expectedNext)

      // 临期 <=5s 红标警示
      const countdownAcc = item.props.accessories[0]
      assert.ok(countdownAcc.tag, '剩余 <=5s 时应展示红标 tag')
      assert.equal(countdownAcc.tag.color, Color.Red)
      assert.match(countdownAcc.tag.value, /3 秒后刷新（即将过期）/)

      // 下一周期口令预告在副标题中
      assert.match(item.props.subtitle, new RegExp(`下周期 ${expectedNext.slice(0, 3)} ${expectedNext.slice(3)}`))

      // 开启脱敏显示：标题与下周期预告均隐藏明文，但复制仍写入真实口令
      await view.run(item, '开启脱敏显示')
      await tick()
      const maskedItem = view.items().find(i => i.props.id === acc.id)
      assert.match(maskedItem.props.title, /••• •••/)
      assert.match(maskedItem.props.subtitle, /下周期 ••• •••/)
      assert.ok(!maskedItem.props.title.includes(expectedCur.slice(0, 3)))

      // 脱敏状态下复制下周期验证码仍得到真实下一周期口令
      await view.run(maskedItem, '复制下周期验证码')
      assert.equal(host.clipboard.text, expectedNext)

      // 关闭脱敏恢复明文
      await view.run(maskedItem, '关闭脱敏显示')
      await tick()
      const unmaskedItem = view.items().find(i => i.props.id === acc.id)
      assert.match(unmaskedItem.props.title, new RegExp(`${expectedCur.slice(0, 3)} ${expectedCur.slice(3)}`))
    } finally {
      view.unmount()
    }
  } finally {
    Date.now = realNow
  }
})
