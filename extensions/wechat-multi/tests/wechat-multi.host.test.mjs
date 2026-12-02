// 微信多开插件与真实 WeChatMultiPlugin.dll 8 个导出方法契约单元测试
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'

setRuntimeLocale('zh-CN')
const wechat = await import('../dist/logic.js')

test('wechat-multi 全部 8 个真实 C++ 方法契约完整对齐', async () => {
  const called = []
  const host = {
    dllplugin_call: async ({ plugin, func, params }) => {
      assert.equal(plugin, 'WeChatMultiPlugin')
      called.push({ func, params })
      switch (func) {
        case 'IsWeChatInstalled':
          return {
            installed: true,
            path: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
            version: 4,
            versionName: '4.0.3.22'
          }
        case 'GetAccounts':
          return {
            success: true,
            accounts: [
              { index: 1, wxid: 'wxid_work01', nickname: '工作号', remark: '主工作微信', avatarPath: '', running: true },
              { index: 2, wxid: 'wxid_life02', nickname: '生活号', remark: '', avatarPath: '', running: false }
            ]
          }
        case 'GetInstances':
          return {
            success: true,
            instances: [
              {
                pid: 4321,
                wxid: 'wxid_work01',
                state: 'logged_in',
                displayName: '主工作微信',
                remark: '主工作微信',
                nickname: '工作号',
                avatarPath: ''
              }
            ]
          }
        case 'LaunchWeChat':
          if (params.wxid === 'wxid_work01') {
            return { success: true, action: 'already_running', pid: 4321, message: 'Account is already running' }
          }
          return { success: true, action: 'launched', pid: 8888 }
        case 'SetCallback':
          return { success: true, message: 'Callbacks disabled for stability' }
        case 'DeleteAccount':
          return { success: true }
        case 'SetAccountRemark':
          return { success: true }
        case 'ShowInstance':
          return { success: true, pid: params.pid, activated: true, message: 'Instance window activated' }
        default:
          throw new Error(`未预期的非白名单方法调用: ${func}`)
      }
    }
  }

  // 1. IsWeChatInstalled
  const installed = await wechat.checkWeChatInstalled(host)
  assert.equal(installed.ok, true)
  assert.equal(installed.installed, true)
  assert.equal(installed.version, 4)
  assert.equal(installed.versionName, '4.0.3.22')

  // 2. GetAccounts
  const accounts = await wechat.getWeChatAccounts(host)
  assert.equal(accounts.ok, true)
  assert.equal(accounts.accounts.length, 2)
  assert.equal(accounts.accounts[0].running, true)

  // 3. GetInstances
  const instances = await wechat.getWeChatInstances(host)
  assert.equal(instances.ok, true)
  assert.equal(instances.instances.length, 1)
  assert.equal(instances.instances[0].pid, 4321)
  assert.equal(instances.instances[0].displayName, '主工作微信')

  // 4. LaunchWeChat (新建实例 & 已运行实例)
  const launched = await wechat.launchWeChat('', host)
  assert.equal(launched.ok, true)
  assert.equal(launched.action, 'launched')
  assert.equal(launched.pid, 8888)

  const alreadyRunning = await wechat.launchWeChat('wxid_work01', host)
  assert.equal(alreadyRunning.ok, true)
  assert.equal(alreadyRunning.action, 'already_running')
  assert.equal(alreadyRunning.pid, 4321)
  assert.match(alreadyRunning.message, /已在运行中/)

  // 5. SetCallback
  const cbRes = await wechat.setWeChatCallback({}, host)
  assert.equal(cbRes.ok, true)

  // 6. SetAccountRemark
  const remarkRes = await wechat.setWeChatAccountRemark(2, '测试备注', host)
  assert.equal(remarkRes.ok, true)

  // 7. DeleteAccount
  const delRes = await wechat.deleteWeChatAccount({ accountIndex: 2 }, host)
  assert.equal(delRes.ok, true)

  // 8. ShowInstance（已运行实例激活）
  const showRes = await wechat.showWeChatInstance(4321, host)
  assert.equal(showRes.ok, true)
  assert.equal(showRes.activated, true)
  assert.match(showRes.message, /已激活微信窗口/)

  // 确认全部 8 个真实方法全部覆盖且无越界方法名
  const calledSet = new Set(called.map((c) => c.func))
  for (const fn of wechat.WECHAT_MULTI_DLL_FUNCTIONS) {
    assert.ok(calledSet.has(fn), `缺少对真实导出方法 ${fn} 的契约校验`)
  }
  assert.equal(calledSet.size, 8)
})

test('wechat-multi: 微信未安装时如实提示，不返回假路径或假进程', async () => {
  const host = {
    dllplugin_call: async ({ func }) => {
      if (func === 'IsWeChatInstalled') return { installed: false }
      if (func === 'GetInstances') return { success: true, instances: [] }
      if (func === 'GetAccounts') return { success: true, accounts: [] }
      if (func === 'LaunchWeChat') {
        return { success: false, errorCode: 'FILE_NOT_FOUND', launchErrorCode: -1, error: 'WeChat installation not found' }
      }
      throw new Error(`unexpected ${func}`)
    }
  }

  const snap = await wechat.fetchWeChatMultiSnapshot(host)
  assert.equal(snap.ok, true)
  assert.equal(snap.installed, false)
  assert.equal(snap.installPath, '')
  assert.deepEqual(snap.instances, [])

  const launch = await wechat.launchWeChat('', host)
  assert.equal(launch.ok, false)
  assert.equal(launch.errorCode, 'WECHAT_NOT_FOUND')
  assert.match(launch.message, /未检测到本地微信/)
})

test('wechat-multi: 未知微信版本互斥体未在白名单内时如实报错中止', async () => {
  const host = {
    dllplugin_call: async ({ func }) => {
      assert.equal(func, 'LaunchWeChat')
      return {
        success: false,
        errorCode: 'UNSUPPORTED_OPTION',
        launchErrorCode: -8,
        error: 'Unsupported WeChat version: instance identity mutex not in whitelist'
      }
    }
  }

  const res = await wechat.launchWeChat('', host)
  assert.equal(res.ok, false)
  assert.equal(res.errorCode, 'UNSUPPORTED_WECHAT_VERSION')
  assert.match(res.message, /白名单/)
})

test('wechat-multi: 目标微信以管理员权限运行时给出明确最小权限提示', async () => {
  const host = {
    dllplugin_call: async ({ func }) => {
      assert.equal(func, 'LaunchWeChat')
      return {
        success: false,
        errorCode: 'PERMISSION_DENIED',
        launchErrorCode: -9,
        error: 'Cannot access elevated WeChat process under standard user privileges'
      }
    }
  }

  const res = await wechat.launchWeChat('', host)
  assert.equal(res.ok, false)
  assert.equal(res.errorCode, 'PERMISSION_DENIED')
  assert.match(res.message, /管理员权限/)
})

test('wechat-multi: 不在客户端环境与双语热切换均表现正确', async () => {
  try {
    setRuntimeLocale('zh-CN')
    const snapZh = await wechat.fetchWeChatMultiSnapshot()
    assert.equal(snapZh.ok, false)
    assert.equal(snapZh.error, wechat.getHostRequiredMessage())
    assert.match(wechat.getLaunchLimitNote(), /不承诺绕过微信协议/)

    setRuntimeLocale('en-US')
    const snapEn = await wechat.fetchWeChatMultiSnapshot()
    assert.equal(snapEn.ok, false)
    assert.doesNotMatch(snapEn.error, /[\u4e00-\u9fa5]/)
    assert.doesNotMatch(wechat.getLaunchLimitNote(), /[\u4e00-\u9fa5]/)
    assert.match(wechat.getLaunchLimitNote(), /does not promise bypassing WeChat protocol/i)
  } finally {
    setRuntimeLocale('zh-CN')
  }
})
