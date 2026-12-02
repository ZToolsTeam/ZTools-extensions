import test from 'node:test'
import assert from 'node:assert/strict'
import { Toast } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import WechatMultiCommand from '../dist/index.js'

const host = createHost()
const rejections = []
process.on('unhandledRejection', (reason) => rejections.push(reason))

test.beforeEach(() => {
  host.reset()
  rejections.length = 0
})

function installWechatHost({ installed = true, instances = [], accounts = [], launchRes, showRes } = {}) {
  host.ipc.dllplugin_call = async ({ plugin, func, params }) => {
    assert.equal(plugin, 'WeChatMultiPlugin')
    if (func === 'IsWeChatInstalled') {
      return installed
        ? { installed: true, path: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe', version: 4, versionName: '4.0.3.22' }
        : { installed: false }
    }
    if (func === 'GetInstances') {
      return { success: true, instances }
    }
    if (func === 'GetAccounts') {
      return { success: true, accounts }
    }
    if (func === 'LaunchWeChat') {
      if (typeof launchRes === 'function') return launchRes(params)
      return launchRes || { success: true, action: 'launched', pid: 5555 }
    }
    if (func === 'ShowInstance') {
      return showRes || { success: true, pid: params.pid, activated: true }
    }
    if (func === 'DeleteAccount') {
      return { success: true }
    }
    throw new Error(`未模拟方法 ${func}`)
  }
}

test('wechat-multi UI: 展示运行实例与激活窗口操作，严禁出现结束微信进程入口', async () => {
  installWechatHost({
    instances: [
      { pid: 4321, wxid: 'wxid_work01', state: 'logged_in', displayName: '工作微信号', remark: '工作微信号', nickname: '' }
    ],
    accounts: [
      { index: 1, wxid: 'wxid_work01', nickname: '', remark: '工作微信号', avatarPath: '', running: true }
    ]
  })
  const view = await mount(WechatMultiCommand, host)
  await tick(20)

  const text = view.text()
  assert.equal(/结束进程|杀掉|强制关闭/.test(text), false)
  assert.match(view.tree().props.filterBar.summaryText, /微信 4\.0\.3\.22 · 运行实例 1 个 · 已记录账号 1 个/)

  const row = view.item('wx-proc-4321')
  assert.equal(row.props.title, '工作微信号')
  await view.run(row, '切换到此窗口')
  await tick(10)
  assert.equal(host.lastToast().style, Toast.Style.Success)
  assert.match(host.lastToast().title, /已激活微信窗口 \(PID 4321\)/)
  view.unmount()
})

test('wechat-multi UI: 微信未安装时清晰提示并阻止无效启动', async () => {
  installWechatHost({ installed: false })
  const view = await mount(WechatMultiCommand, host)
  await tick(20)

  assert.match(view.tree().props.filterBar.summaryText, /未检测到本地微信安装/)
  await view.run(view.item('wx-launch'), '启动新的微信实例')
  await tick(10)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.match(host.lastToast().message, /未检测到本地微信/)
  assert.equal(host.ipcCalls.some(([m, p]) => m === 'dllplugin_call' && p.func === 'LaunchWeChat'), false)
  view.unmount()
})

test('wechat-multi UI: 启动已运行账号自动激活已有实例窗口；未知版本报错清晰提示', async () => {
  installWechatHost({
    installed: true,
    instances: [{ pid: 4321, wxid: 'wxid_work01', state: 'logged_in', displayName: '主号', remark: '主号', nickname: '' }],
    accounts: [{ index: 1, wxid: 'wxid_work01', nickname: '', remark: '主号', avatarPath: '', running: true }],
    launchRes: (params) => {
      if (params.wxid === 'wxid_work01') {
        return { success: true, action: 'already_running', pid: 4321 }
      }
      return { success: false, errorCode: 'UNSUPPORTED_OPTION', launchErrorCode: -8, error: 'Unsupported WeChat version' }
    }
  })

  const view = await mount(WechatMultiCommand, host)
  await tick(20)

  // 点击已运行账号应触发 LaunchWeChat -> ShowInstance
  await view.run(view.item('wx-acc-1'), '启动此账号')
  await tick(20)
  assert.equal(host.ipcCalls.some(([m, p]) => m === 'dllplugin_call' && p.func === 'ShowInstance' && p.params.pid === 4321), true)
  assert.equal(host.lastToast().style, Toast.Style.Success)

  // 点击新建多开遇到未知版本互斥体应清晰报错
  await view.run(view.item('wx-launch'), '启动新的微信实例')
  await tick(20)
  assert.equal(host.lastToast().style, Toast.Style.Failure)
  assert.match(host.lastToast().message, /白名单/)
  assert.deepEqual(rejections, [])
  view.unmount()
})
