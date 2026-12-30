import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount } from '../../shared/test-harness.mjs'
import ChmodCidrCalcCommand from '../dist/index.js'

test('常用八进制和 ls 格式能自动切换权限模式并通过 SDK 复制', async () => {
  const host=createHost(), view=await mount(ChmodCidrCalcCommand,host)
  try {
    for(const [input,mode] of [['0755','755'],['chmod -R 4755','4755'],['drwxr-xr-x','755'],['rwxrwxrwt','1777']]) {
      await view.search(input)
      await view.run(view.item('chmod-main'),'复制八进制权限值')
      assert.equal(host.clipboard.text,mode)
    }
    await view.search('10.0.0.1/31')
    await view.run(view.item('cidr-main'),'复制可用 IP 范围')
    assert.equal(host.clipboard.text,'10.0.0.0 - 10.0.0.1')
    assert.match(view.text(),/无独立广播/)
    await view.search('1.2.3.4/24/anything')
    assert.equal(view.item('cidr-error').props.actions,undefined)
  } finally { view.unmount() }
})

test('配色：输入错误与预设列表保持灰阶，只有全局可写的计算结果用红色警示', async () => {
  const { Color } = await import('@ztools/declarative-ui')
  const host = createHost(), view = await mount(ChmodCidrCalcCommand, host)
  try {
    await view.search('300.1.1.1/24')
    assert.equal(view.item('cidr-error').props.accessories[0].tag, '输入错误')
    await view.search('chmod 999')
    assert.equal(view.item('chmod-error').props.accessories[0].tag, '格式错误')
    await view.search('777')
    assert.equal(view.item('chmod-main').props.accessories[0].tag.color, Color.Red)
    await view.search('755')
    assert.equal(view.item('preset-chmod-777').props.accessories[0].tag, '全局可写')
    assert.doesNotMatch(JSON.stringify(view.items().map((i) => i.props.accessories)), new RegExp(`"color":"${Color.Red}"`))
  } finally { view.unmount() }
})

test('次动作只复制结果，显式粘贴不抢占快捷键，子网掩码跟随拆分位数', async () => {
  const host = createHost()
  const view = await mount(ChmodCidrCalcCommand, host)
  try {
    for (const [input, id, expected] of [
      ['192.0.2.0/24', 'cidr-main', '255.255.255.0'],
      ['192.0.2.0/24', 'cidr-subnet-split', '255.255.255.192'],
      ['192.0.2.2 in 192.0.2.0/24', 'ip-membership-main', '192.0.2.0/24'],
      ['umask 022', 'umask-main', '755'],
      ['rwxr-xr-x', 'chmod-main', '755']
    ]) {
      await view.search(input)
      const item = view.item(id)
      const actions = view.actions(item)
      assert.equal(actions[1].type, 'Action.CopyToClipboard', id)
      const paste = actions.find((action) => action.type === 'Action.Paste')
      assert.equal(paste.props.shortcut, undefined, id)
      host.clipboard.text = ''
      await view.run(item, actions[1].props.title)
      assert.equal(host.clipboard.text, expected, id)
    }
    assert.deepEqual(host.clipboard.pasted, [])
    await view.run(view.item('chmod-main'), '粘贴到前台应用')
    assert.deepEqual(host.clipboard.pasted, ['chmod 755 <file>'])
  } finally { view.unmount() }
})

test('粘贴 macOS ls -l 权限（带 @）自动切到权限模式；地址加掩码自动按网段计算', async () => {
  const host = createHost(), view = await mount(ChmodCidrCalcCommand, host)
  try {
    await view.search('drwxr-xr-x@')
    await view.run(view.item('chmod-main'), '复制八进制权限值')
    assert.equal(host.clipboard.text, '755')
    await view.search('192.168.1.5 0xffffff00')
    await view.run(view.item('cidr-main'), '复制网络地址/CIDR')
    assert.equal(host.clipboard.text, '192.168.1.0/24')
  } finally { view.unmount() }
})

test('[macOS 审查] 网段结果：列表只放网段与可用主机数，掩码与范围只在详情出现一次；预设不挂噪音标签', async () => {
  const host = createHost(), view = await mount(ChmodCidrCalcCommand, host)
  try {
    await view.search('192.168.1.0/24')
    const main = view.item('cidr-main')
    assert.equal(main.props.subtitle, '可用 254 台主机')
    assert.equal(main.props.accessories, undefined, '掩码已在详情里，列表行不再重复')
    const detail = JSON.stringify(main.props.detail)
    assert.equal(detail.split('255.255.255.0').length - 1, 1, '子网掩码只出现一次')
    assert.equal(detail.split('192.168.1.1 ~ 192.168.1.254').length - 1, 1, '可用范围只出现一次')
    assert.doesNotMatch(detail, /\((Network|Netmask|Wildcard|Broadcast)\)/)
    // 说明文字完整（不再被挤到截断）
    assert.match(main.props.detail.props.markdown, /也不代表公网可达。/)
    const preset = view.item('preset-cidr-10.244.0.0/16')
    assert.equal(preset.props.subtitle, '常用网段 · 按回车载入')
    assert.equal(preset.props.accessories, undefined)
    await view.run(preset, '计算 10.244.0.0/16')
    assert.equal(view.item('cidr-main').props.title, '10.244.0.0/16')
    await view.search('755')
    assert.deepEqual(view.item('preset-chmod-644').props.accessories, [])
    assert.doesNotMatch(view.text(), /\((Octal|Symbolic)\)/)
  } finally { view.unmount() }
})

test('[异常] 错误提示不暴露内部错误码', async () => {
  const host = createHost(), view = await mount(ChmodCidrCalcCommand, host)
  try {
    await view.search('10.0.0.0/40')
    assert.doesNotMatch(view.item('cidr-error').props.subtitle, /[A-Z_]{6,}:/)
    assert.match(view.item('cidr-error').props.subtitle, /前缀必须是 0～32|\/0 ~ \/32/)
  } finally { view.unmount() }
})

test('常用网段与常用权限不重复第一行的当前结果', async () => {
  const { presetCidrsExcluding, presetChmodsExcluding } = await import('../dist/index.js')
  const host=createHost(), view=await mount(ChmodCidrCalcCommand,host)
  try {
    // 默认输入 192.168.1.0/24：第一行就是它，常用网段里不再列出
    const ids = () => view.items().map(i => i.props.id)
    assert.ok(ids().includes('cidr-main'))
    assert.equal(ids().includes('preset-cidr-192.168.1.0/24'), false)
    assert.ok(ids().includes('preset-cidr-10.244.0.0/16'))
    // 同一网段的不同写法（主机位不同）也算重复
    await view.search('10.0.0.0/31')
    assert.equal(ids().includes('preset-cidr-10.0.0.1/31'), false)
    await view.search('10.244.5.6/16')
    assert.equal(ids().includes('preset-cidr-10.244.0.0/16'), false)
    assert.ok(ids().includes('preset-cidr-192.168.1.0/24'))
    // 换成不在预设里的网段时预设全部保留
    await view.search('8.8.8.0/24')
    assert.equal(ids().filter(id => id.startsWith('preset-cidr-')).length, presetCidrsExcluding().length)
    await view.search('755')
    assert.equal(ids().includes('preset-chmod-755'), false)
    assert.ok(ids().includes('preset-chmod-644'))
    await view.search('rwxr-xr-x')
    assert.equal(ids().includes('preset-chmod-755'), false)
  } finally { view.unmount() }
  assert.equal(presetChmodsExcluding('').length, 5)
  assert.equal(presetCidrsExcluding(undefined, undefined).length, 6)
})

test('CIDR 子网拆分预览、IP 归属判断、umask 换算与模式记忆闭环', async () => {
  const { setRuntimeLocale } = await import('@ztools/declarative-ui')
  const { tick } = await import('../../shared/test-harness.mjs')
  setRuntimeLocale('zh-CN')
  const host = createHost(), view = await mount(ChmodCidrCalcCommand, host)
  try {
    // 1. 子网拆分预览与复制
    await view.search('10.244.0.0/16')
    const splitItem = view.item('cidr-subnet-split')
    assert.match(splitItem.props.title, /4 × \/18/)
    assert.match(splitItem.props.detail.props.markdown, /10\.244\.192\.0\/18/)
    await view.run(splitItem, '复制全部 4 个子网')
    assert.equal(
      host.clipboard.text,
      '10.244.0.0/18\n10.244.64.0/18\n10.244.128.0/18\n10.244.192.0/18'
    )

    // 2. IP 归属判断
    await view.search('192.168.1.50 in 192.168.1.0/26')
    const memHit = view.item('ip-membership-main')
    assert.equal(memHit.props.accessories[0].tag, '属于该网段')
    await view.search('192.168.1.100 in 192.168.1.0/26')
    assert.equal(view.item('ip-membership-main').props.accessories[0].tag.value, '不在网段内')

    // 3. umask 换算与直观 r/w/x 权限矩阵右栏 Detail
    await view.search('umask 022')
    const umaskItem = view.item('umask-main')
    assert.match(umaskItem.props.title, /755.*644/)
    assert.match(umaskItem.props.detail.props.markdown, /Owner \(u\).*rwx/)
    assert.match(umaskItem.props.detail.props.markdown, /rw-/)
    await view.run(umaskItem, '复制 umask 命令')
    assert.equal(host.clipboard.text, 'umask 0022')

    const selectFilterGroup = async (groupId, value) => {
      const group = (view.tree().props.filterBar?.groups ?? []).find((g) => g.id === groupId)
      assert.ok(group, `应存在顶栏下拉框 ${groupId}`)
      group.onChange(value)
      await tick()
    }

    // 4. 切换模式下拉框记忆上次输入
    await selectFilterGroup('calc-mode', 'cidr')
    assert.equal(view.tree().props.searchText, '192.168.1.100 in 192.168.1.0/26')
    await selectFilterGroup('calc-mode', 'chmod')
    assert.equal(view.tree().props.searchText, 'umask 022')

    // 5. en-US 无中文残留
    setRuntimeLocale('en-US')
    await tick()
    assert.ok(!/[\u4e00-\u9fa5]/.test(view.text()), `en-US 不应含中文: ${view.text()}`)
    setRuntimeLocale('zh-CN')
    await tick()

    // 6. 顶栏子网拆分改为带 2/4/8 选项的下拉框，且下方条目 ActionPanel 完整对齐 2/4/8 段
    await selectFilterGroup('calc-mode', 'cidr')
    await view.search('10.244.0.0/16')
    const groups = view.tree().props.filterBar?.groups ?? []
    const splitGroup = groups.find((g) => g.id === 'subnet-split')
    assert.ok(splitGroup, '应提供子网拆分下拉框')
    assert.deepEqual(
      splitGroup.options.map((o) => o.value),
      ['2', '4', '8']
    )
    assert.equal(splitGroup.value, '4')
    await selectFilterGroup('subnet-split', '8')
    assert.match(view.item('cidr-subnet-split').props.title, /8 × \/19/)
    await selectFilterGroup('subnet-split', '2')
    assert.match(view.item('cidr-subnet-split').props.title, /2 × \/17/)
    const splitPanelTitles = view.actions(view.item('cidr-subnet-split')).map((a) => a.props.title)
    assert.ok(splitPanelTitles.includes('拆分为 2 个子网'))
    assert.ok(splitPanelTitles.includes('拆分为 4 个子网'))
    assert.ok(splitPanelTitles.includes('拆分为 8 个子网'))

    // 7. 清空输入时提供「恢复示例」动作，非空无效输入保持无动作
    await view.search('')
    await view.run(view.item('cidr-error'), '恢复示例 (192.168.1.0/24)')
    assert.equal(view.item('cidr-main').props.title, '192.168.1.0/24')
    await selectFilterGroup('calc-mode', 'chmod')
    await view.search('')
    await view.run(view.item('chmod-error'), '恢复示例 (755)')
    assert.match(view.item('chmod-main').props.title, /^755/)
  } finally {
    view.unmount()
  }
})
