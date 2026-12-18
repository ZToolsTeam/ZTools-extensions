import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import Command, { commands } from '../dist/index.js'
import { scanSsh, applyProxy, openSshTerminal, sourceMarkdown } from '../dist/mac-service.js'
import {
  parseLocalForward,
  validateAndFormatSshConfigBlock,
  buildConnectCommand,
  buildLocalTunnelCommand,
  buildDynamicSocksCommand
} from '../dist/ssh-helpers.js'

const id = '11111111-1111-4111-8111-111111111111'
const id2 = '22222222-2222-4222-8222-222222222222'
const hostEntry = {
  alias: 'fixture',
  hostName: '10.20.30.40',
  user: 'ops',
  port: 2222,
  identityFiles: ['~/.ssh/id_ed25519'],
  proxyJump: 'bastion',
  localForwards: ['127.0.0.1:13306 127.0.0.1:3306'],
  previewComplete: true,
  notices: []
}

let host, views, state
const calls = action => host.ipcCalls.filter(([m, p]) => m === 'ssh_proxy' && p.action === action)
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }

beforeEach(() => {
  host = createHost()
  views = []
  state = {
    success: true,
    sessionId: id,
    ssh: { status: 'ready', hosts: [], warnings: [] },
    proxies: ['git', 'npm'].map(tool => ({
      tool,
      status: 'ready',
      location: `/fixture/.${tool}config`,
      exists: true,
      values: [],
      notices: ['项目配置可能覆盖此文件']
    })),
    backups: [],
    backupError: ''
  }
  host.ipc.system_get_platform = async () => ({ success: true, platform: 'macos' })
  host.ipc.ssh_proxy = async p => {
    if (p.action === 'scan') return structuredClone(state)
    if (p.action === 'prepare') {
      const targetRow = state.proxies.find(row => row.tool === p.tool)
      return {
        success: true,
        planId: id,
        summary: `修改 ${String(p.tool).toUpperCase()} 代理`,
        location: targetRow?.location || `/fixture/.${p.tool}rc`,
        before: targetRow?.values || [],
        after: p.change.kind === 'set'
          ? [{ key: 'http.proxy', value: `http://127.0.0.1:${p.change.port}`, hasCredentials: false, dynamic: false }]
          : [],
        notices: ['项目配置可能覆盖此文件']
      }
    }
    if (p.action === 'apply') {
      state.backups.push({ id, tool: 'npm', createdAt: '2026-10-26T00:00:00Z', summary: '修改 NPM 代理' })
      return {
        success: true,
        verified: true,
        summary: '已核验文件',
        backupId: id,
        recoveryPath: '/fixture/.ztools-env-recovery-test/original'
      }
    }
    if (p.action === 'cancel') return { success: true, cancelRequested: true }
    return { success: true, opened: true, notice: '连接状态以终端为准' }
  }
})

afterEach(async () => {
  for (const view of views) view.unmount()
  await tick()
})

async function open(command = Command) {
  const view = await mount(command, host)
  views.push(view)
  await tick()
  return view
}

async function form() {
  const view = await mountPushed(host)
  views.push(view)
  return view
}

const findFilterAction = (view, actionId) => view.tree().props.filterBar.actions.find(a => a.id === actionId)
const refresh = async view => {
  const act = findFilterAction(view, 'refresh')
  assert.ok(act, 'missing refresh action in filterBar')
  await act.onAction()
  await tick()
}

test('布局一开启右栏 Detail，默认无 SSH 时首项仍可 Enter，不显示假主机或假代理开关', async () => {
  const v = await open()
  assert.equal(v.tree().props.isShowingDetail, true)
  assert.equal(v.items()[0].props.id, 'proxy:git')
  assert.equal(v.actions(v.items()[0])[0].props.title, '设置本机代理端口…')
  assert.match(v.item('proxy:git').props.subtitle, /^\.gitconfig 未设置通用代理$/)
  assert.equal(v.item('proxy:git').props.title, 'Git 代理')
  assert.equal(v.item('proxy:npm').props.title, 'NPM 代理')
  assert.ok(!v.text().includes('加速中'))
  assert.ok(!host.ipcCalls.some(([method]) => method === 'dllplugin_call'))
  assert.deepEqual(v.tree().props.filterBar.actions.map(a => a.id), ['new-host', 'refresh'])
  assert.ok(v.item('proxy:git').props.detail, '代理项必须包含右栏 Detail')
})

test('主机右栏 Detail 完整呈现 HostName/User/Port/IdentityFile/ProxyJump/LocalForward，支持连接与配置内转发', async () => {
  state.ssh.hosts = [hostEntry]
  const v = await open()
  const item = v.item('ssh:fixture')
  assert.equal(item.props.detail.props.metadata, undefined, '主机 Detail 不应再堆叠重复 Metadata')
  const detailText = JSON.stringify(item.props.detail)
  assert.match(detailText, /10\.20\.30\.40/)
  assert.match(detailText, /ops/)
  assert.match(detailText, /2222/)
  assert.match(detailText, /id_ed25519/)
  assert.match(detailText, /bastion/)
  assert.match(detailText, /127\.0\.0\.1:13306 127\.0\.0\.1:3306/)
  assert.match(detailText, /ssh 'fixture'/)
  assert.equal(v.item('proxy:git').props.detail.props.metadata, undefined)
  assert.equal(v.item('proxy:batch').props.detail.props.metadata, undefined)
  assert.equal(v.item('terminal-proxy').props.detail.props.metadata, undefined)

  await v.run(item, '在终端连接')
  assert.equal(calls('connect').length, 1)
  assert.equal(host.clipboard.text, '')
  assert.match(host.lastToast().message, /终端/)

  await v.run(item, '启动配置内转发 (127.0.0.1:13306 127.0.0.1:3306)')
  assert.equal(calls('tunnel').length, 1)
  assert.deepEqual(calls('tunnel')[0][1].tunnel, { localPort: 13306, remoteHost: '127.0.0.1', remotePort: 3306 })

  const tunnel = await open(commands['ssh-tunnel'])
  assert.equal(tunnel.actions(tunnel.item('ssh:fixture'))[0].props.title, '建立端口转发…')
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url)))
  assert.deepEqual(Object.keys(commands).sort(), manifest.features.map(feature => feature.code).sort())
})

test('新建与编辑 SSH 主机表单严格校验并诚实复制配置块，不伪造写入 ~/.ssh/config', async () => {
  state.ssh.hosts = [hostEntry]
  const v = await open()
  const newHostAct = findFilterAction(v, 'new-host')
  assert.equal(newHostAct.title, '生成并复制 Host 配置')
  await newHostAct.onAction()
  await tick()
  const f = await form()
  const firstField = f.tree().children.find(Boolean)
  assert.equal(firstField?.type, 'Form.Description', 'SshHostForm 顶部应前置只读生成说明')
  assert.match(firstField?.props?.text || '', /只读解析/)

  // 非法别名与非法端口拦截
  await f.fill('alias', '-bad alias')
  await f.run(null, '校验并复制配置块')
  assert.equal(host.clipboard.text, '')
  assert.equal(host.pushed.length, 1)

  await f.fill('alias', 'prod-web')
  await f.fill('hostName', '192.168.10.8')
  await f.fill('user', 'deploy')
  await f.fill('port', '2222')
  await f.fill('identityFile', '~/.ssh/prod_ed25519')
  await f.fill('proxyJump', 'fixture')
  await f.fill('localForward', '127.0.0.1:15432 127.0.0.1:5432')
  await f.run(null, '校验并复制配置块')

  assert.match(host.clipboard.text, /^Host prod-web/m)
  assert.match(host.clipboard.text, /HostName 192\.168\.10\.8/)
  assert.match(host.clipboard.text, /User deploy/)
  assert.match(host.clipboard.text, /Port 2222/)
  assert.match(host.clipboard.text, /IdentityFile ~\/\.ssh\/prod_ed25519/)
  assert.match(host.clipboard.text, /ProxyJump fixture/)
  assert.match(host.clipboard.text, /LocalForward 127\.0\.0\.1:15432 127\.0\.0\.1:5432/)
  // 绝不伪造写入 IPC
  assert.equal(calls('apply').length, 0)
  // 推入预览 Detail
  assert.equal(host.pushed.length, 2)
})

test('主机置顶持久化生效，置顶项排序至最前', async () => {
  state.ssh.hosts = [
    { ...hostEntry, alias: 'alpha' },
    { ...hostEntry, alias: 'zebra' }
  ]
  const v = await open()
  assert.equal(v.items()[0].props.id, 'ssh:alpha')
  await v.run(v.item('ssh:zebra'), '置顶主机')
  await tick()
  assert.equal(v.items()[0].props.id, 'ssh:zebra')
  await v.run(v.item('ssh:zebra'), '取消置顶')
  await tick()
  assert.equal(v.items()[0].props.id, 'ssh:alpha')
})

test('平台、读取或单项错误均明确显示，不回退旧接口或冒充直连', async () => {
  state.ssh = { status: 'error', hosts: [], warnings: [], error: 'SSH 配置无法读取' }
  state.proxies[0] = { tool: 'git', status: 'error', error: 'Git 配置语法错误' }
  const v = await open()
  assert.match(v.text(), /SSH 配置无法读取/)
  assert.match(v.item('proxy:git').props.subtitle, /语法错误/)
  host.ipc.ssh_proxy = async () => { throw new Error('宿主不可用') }
  await refresh(v)
  assert.match(v.text(), /宿主不可用/)
  assert.equal(v.items().length, 1)
  host.ipc.system_get_platform = async () => { throw new Error('平台读取失败') }
  assert.match((await open()).text(), /平台读取失败/)
  assert.ok(!host.ipcCalls.some(([method]) => method === 'dllplugin_call'))
})

test('代理表单校验端口，预览、确认、写入核验和恢复位置形成完整链路', async () => {
  const v = await open()
  await v.run(v.item('proxy:npm'), '设置本机代理端口…')
  const f = await form()
  for (const port of ['', '-1', '0', '65536', '7890x']) {
    await f.fill('localPort', port)
    await f.run(null, '继续')
    assert.equal(calls('prepare').length, 0)
  }
  await f.fill('localPort', '7890')
  await f.run(null, '继续')
  assert.deepEqual(calls('prepare')[0][1], { action: 'prepare', sessionId: id, tool: 'npm', change: { kind: 'set', port: 7890 } })
  assert.equal(calls('apply').length, 1)
  assert.equal(host.pushed.length, 0)
  assert.match(host.confirms[0].message, /\/fixture\/\.npmconfig/)
  assert.match(host.lastToast().message, /recovery-test\/original/)
  await v.dropdown('backups')
  await v.run(v.item('retained-original'), '复制原文件位置')
  assert.equal(host.clipboard.text, '/fixture/.ztools-env-recovery-test/original')
  assert.equal(v.item(`backup:${id}`).props.detail.props.metadata, undefined)
  await v.run(v.item(`backup:${id}`), '预览恢复原配置')
  assert.equal(calls('prepare')[1][1].change.kind, 'restore')
})

test('一键批量开启 Git + NPM 代理严格逐项走 prepare -> confirm -> apply -> reload 事务', async () => {
  let scanCount = 0
  host.ipc.ssh_proxy = async p => {
    if (p.action === 'scan') {
      scanCount += 1
      return structuredClone({ ...state, sessionId: scanCount === 1 ? id : id2 })
    }
    if (p.action === 'prepare') {
      return {
        success: true,
        planId: p.tool === 'git' ? id : id2,
        summary: `设置 ${p.tool} 代理`,
        location: `/fixture/.${p.tool}config`,
        before: [],
        after: [{ key: 'proxy', value: `http://127.0.0.1:${p.change.port}`, hasCredentials: false, dynamic: false }],
        notices: []
      }
    }
    if (p.action === 'apply') {
      const target = p.planId === id ? 'git' : 'npm'
      const row = state.proxies.find(r => r.tool === target)
      row.values = [{ key: 'proxy', value: 'http://127.0.0.1:7890', hasCredentials: false, dynamic: false }]
      return { success: true, verified: true, summary: '已核验', backupId: id }
    }
    if (p.action === 'cancel') return { success: true, cancelRequested: true }
    return { success: true, opened: true, notice: 'ok' }
  }
  const v = await open()
  await v.run(v.item('proxy:batch'), '一键开启 Git + NPM (端口 7890)')
  await tick()
  assert.equal(calls('prepare').length, 2)
  assert.equal(calls('prepare')[0][1].sessionId, id)
  assert.equal(calls('prepare')[1][1].sessionId, id2)
  assert.equal(calls('apply').length, 2)
  assert.equal(host.confirms.length, 2)
})

test('取消预览不写配置，失败回执不能提示成功或关闭表单', async () => {
  host.setConfirm(false)
  const v = await open()
  await v.run(v.item('proxy:git'), '设置本机代理端口…')
  const f = await form()
  await f.run(null, '继续')
  assert.equal(calls('apply').length, 0)
  assert.equal(calls('cancel').length, 1)
  assert.equal(host.pushed.length, 1)
  host.setConfirm(true)
  const normal = host.ipc.ssh_proxy
  host.ipc.ssh_proxy = p => p.action === 'apply' ? { success: true, verified: false } : normal(p)
  await f.run(null, '继续')
  assert.equal(host.pushed.length, 1)
  assert.equal(host.lastToast().style, 'FAILURE')
})

test('隧道表单支持本地转发与动态 SOCKS5 命令复制及预设保存；终端代理只打开新窗口', async () => {
  state.ssh.hosts = [hostEntry]
  const v = await open()
  await v.run(v.item('ssh:fixture'), '建立端口转发…')
  const f = await form()
  await f.fill('localPort', '15432')
  await f.fill('remotePort', '5432')
  await f.fill('remoteHost', 'db;touch bad')
  await f.run(null, '在终端建立隧道')
  assert.equal(calls('tunnel').length, 0)

  await f.fill('remoteHost', 'db.internal')
  await f.fill('saveAsPreset', true)
  await f.fill('presetName', '测试库转发')
  await f.run(null, '在终端建立隧道')
  assert.deepEqual(calls('tunnel')[0][1].tunnel, { localPort: 15432, remoteHost: 'db.internal', remotePort: 5432 })

  // 切换到隧道预设视图可看到刚保存的预设和配置内转发，且均不重复 Detail.Metadata
  await v.dropdown('tunnels')
  await tick()
  assert.match(v.text(), /测试库转发/)
  assert.match(v.text(), /127\.0\.0\.1:13306 127\.0\.0\.1:3306/)
  for (const tunnelItem of v.items()) {
    assert.equal(tunnelItem.props.detail.props.metadata, undefined)
  }

  // 切回代理测试终端代理
  await v.dropdown('proxy')
  await tick()
  await v.run(v.item('terminal-proxy'), '打开带代理的新终端…')
  const proxy = await form()
  await proxy.fill('localPort', '10809')
  await proxy.run(null, '继续')
  assert.deepEqual(calls('terminal-proxy')[0][1], { action: 'terminal-proxy', port: 10809 })
  assert.equal(calls('apply').length, 0)
})

test('表单关闭取消在途预览，重复提交和迟到结果不能执行写入', async () => {
  const v = await open()
  await v.run(v.item('proxy:git'), '设置本机代理端口…')
  const f = await form()
  const pending = defer()
  const normal = host.ipc.ssh_proxy
  host.ipc.ssh_proxy = p => p.action === 'prepare' ? pending.promise : normal(p)
  const submit = f.actions(null)[0].props.onSubmit
  const first = submit()
  await submit()
  assert.equal(calls('prepare').length, 1)
  f.unmount()
  await tick()
  pending.resolve({ success: true, planId: id, summary: '旧结果', location: '/fixture/.gitconfig', before: [], after: [], notices: [] })
  await first
  assert.equal(calls('apply').length, 0)
  assert.ok(calls('cancel').length >= 1)
})

test('畸形响应、重复来源及未打开回执拒绝成功；配置路径按 Markdown 字面量显示', async () => {
  const valid = structuredClone(state)
  for (const bad of [
    { ...valid, sessionId: '' },
    { ...valid, proxies: [valid.proxies[0], valid.proxies[0]] },
    { ...valid, ssh: { status: 'error', hosts: [], warnings: [] } }
  ]) {
    host.ipc.ssh_proxy = async () => bad
    await assert.rejects(scanSsh())
  }
  host.ipc.ssh_proxy = async () => ({ success: true, opened: false, notice: 'no' })
  await assert.rejects(openSshTerminal({ action: 'connect' }))
  host.ipc.ssh_proxy = async () => ({ success: true, verified: true, backupId: id })
  await assert.rejects(applyProxy(id))
  const text = sourceMarkdown({ ...valid.proxies[0], location: '/fixture/![x](https://example.invalid/leak)' })
  assert.ok(text.includes('\\!\\[x\\]\\(https\\:'))
  assert.ok(!text.includes('![x]'))
})

test('取消请求失败时如实提示而不是抛出未处理异常；读取失败的代理行可直接重新读取', async () => {
  state.proxies[0] = { tool: 'git', status: 'error', error: '未找到 git 可执行文件' }
  const v = await open()
  assert.equal(v.actions(v.item('proxy:git'))[0].props.title, '重新读取')
  const pending = defer()
  host.ipc.ssh_proxy = async p => {
    if (p.action === 'scan') return pending.promise
    if (p.action === 'cancel') throw new Error('没有正在进行的操作')
    return { success: true }
  }
  const reading = v.run(v.item('proxy:git'), '重新读取')
  await tick()
  assert.equal(findFilterAction(v, 'refresh').title, '取消操作')
  await findFilterAction(v, 'refresh').onAction()
  await tick()
  assert.match(host.lastToast().title, /取消未确认/)
  pending.resolve(structuredClone(state))
  await reading
  await tick()
})

test('纯函数辅助逻辑：LocalForward 解析、SSH 配置块防注入与双平台命令生成', () => {
  assert.deepEqual(parseLocalForward('13306 127.0.0.1:3306'), {
    raw: '13306 127.0.0.1:3306',
    bindAddress: undefined,
    localPort: 13306,
    remoteHost: '127.0.0.1',
    remotePort: 3306
  })
  assert.deepEqual(parseLocalForward('[::1]:15432 [::1]:5432'), {
    raw: '[::1]:15432 [::1]:5432',
    bindAddress: '[::1]',
    localPort: 15432,
    remoteHost: '[::1]',
    remotePort: 5432
  })
  assert.equal(parseLocalForward('/var/run/docker.sock /var/run/docker.sock'), null)
  assert.equal(parseLocalForward('99999 127.0.0.1:80'), null)

  assert.throws(() => validateAndFormatSshConfigBlock({
    alias: 'prod',
    hostName: '10.0.0.1\nProxyCommand evil',
    user: '',
    port: '',
    identityFile: '',
    proxyJump: '',
    localForward: ''
  }))

  assert.equal(buildConnectCommand('prod', true), 'ssh prod')
  assert.equal(buildConnectCommand('prod', false), "ssh 'prod'")
  assert.equal(buildLocalTunnelCommand('prod', 13306, '127.0.0.1', 3306, true), 'ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13306:127.0.0.1:3306 prod')
  assert.equal(buildDynamicSocksCommand('prod', 1080, false), "ssh -N -D 127.0.0.1:1080 'prod'")
})

test('中英 i18n 词典键集合与占位符 100% 一致，无空值且无彩色 Emoji', () => {
  const src = fs.readFileSync(new URL('../src/i18n.ts', import.meta.url), 'utf8')
  const zhBlock = src.slice(src.indexOf('"zh-CN": {'), src.indexOf('"en-US": {'))
  const enBlock = src.slice(src.indexOf('"en-US": {'), src.indexOf('const rawT'))
  const extract = block => {
    const map = new Map()
    for (const m of block.matchAll(/^\s*([A-Za-z0-9_]+):\s*"((?:\\.|[^"\\])*)"/gm)) {
      map.set(m[1], m[2])
    }
    return map
  }
  const zh = extract(zhBlock)
  const en = extract(enBlock)
  assert.deepEqual([...zh.keys()].sort(), [...en.keys()].sort())
  const emojiRe = /\p{Extended_Pictographic}/u
  for (const [k, zv] of zh) {
    const ev = en.get(k)
    assert.ok(zv.length > 0, `zh-CN.${k} is empty`)
    assert.ok(ev && ev.length > 0, `en-US.${k} is empty`)
    assert.ok(!emojiRe.test(zv), `zh-CN.${k} contains emoji`)
    assert.ok(!emojiRe.test(ev), `en-US.${k} contains emoji`)
    const zhVars = [...new Set([...zv.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(m => m[1]))].sort()
    const enVars = [...new Set([...ev.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(m => m[1]))].sort()
    assert.deepEqual(zhVars, enVars, `placeholder mismatch on key ${k}`)
  }
})
