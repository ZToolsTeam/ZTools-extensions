/**
 * 真实宿主装配集成测试（system-tools <-> caffeine <-> electron-client/out/main 真实服务）
 *
 * 直接加载编译后的真实主进程服务：
 * - validateMethodParams（真实 IPC 参数契约校验）
 * - SystemService（真实 PowerSessionService + PowerScheduleService + executeSystemAction）
 * - BuiltinPluginHostService（真实 SystemActionsPlugin.getToggleStates 读本机注册表）
 * 全程不破坏用户系统状态（电源动作注入受控内存适配器，注册表仅执行只读查询）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setDeclarativeBridge, setRuntimeLocale } from '@ztools/declarative-ui'
import { HAS_REAL_ELECTRON_HOST, REAL_HOST_SKIP_REASON } from '../../shared/real-host-harness.mjs'
import {
  executeSystemAction,
  fetchCaffeinateStatus,
  fetchPowerScheduleStatus,
  fetchToggleStates,
  postponeActivePowerSchedule,
  createScheduledPowerAction,
  createVolumeSetAction
} from '../dist/system-actions.js'
import { getCaffeineStatus, startCaffeineSession, stopCaffeineSession } from '../../caffeine/dist/caffeine-service.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../../..')
const MAIN_OUT = path.join(REPO_ROOT, 'electron-client/out/main')
const CONTRACTS_OUT = path.join(REPO_ROOT, 'electron-client/out/contracts')

let validateMethodParams
let FileSystemService
let SystemService
let BuiltinPluginHostService

if (HAS_REAL_ELECTRON_HOST) {
  ;({ validateMethodParams } = await import(new URL(`file:///${path.join(CONTRACTS_OUT, 'method-params.js').replace(/\\/g, '/')}`)))
  ;({ FileSystemService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/file-system-service.js').replace(/\\/g, '/')}`)))
  ;({ SystemService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/system-service.js').replace(/\\/g, '/')}`)))
  ;({ BuiltinPluginHostService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/builtin-plugin-host-service.js').replace(/\\/g, '/')}`)))
}

function createRealSystemEnv() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-systools-real-'))
  const listeners = new Set()
  const registry = {
    onRemoved(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
  const files = new FileSystemService(registry, path.join(tempRoot, 'cache'))
  const activeBlockers = new Map()
  let nextBlockerId = 1
  const powerCalls = []
  const notifications = []

  const adapter = {
    appName: 'ZTools',
    appVersion: '1.3.4.0',
    isDev: true,
    paths: {
      app: tempRoot,
      home: tempRoot,
      appData: tempRoot,
      userData: tempRoot,
      desktop: tempRoot,
      documents: tempRoot,
      downloads: tempRoot,
      music: tempRoot,
      pictures: tempRoot,
      videos: tempRoot
    },
    isDarkMode: () => false,
    setDarkMode: () => {},
    async showNotification(params) {
      notifications.push(params)
    },
    async getFileIcon() {
      return ''
    },
    async getNativeId() {
      return '12345678'
    },
    startPreventSleep(mode = 'display') {
      const id = nextBlockerId++
      activeBlockers.set(id, mode)
      return id
    },
    stopPreventSleep(id) {
      activeBlockers.delete(id)
    }
  }
  const power = {
    async execute(action, options) {
      powerCalls.push({ action, options })
    }
  }

  const systemService = new SystemService(files, registry, adapter, process.platform, power)
  const builtinHost = new BuiltinPluginHostService({})

  const makeCaller = (pluginId, webContentsId) => ({
    type: 'main',
    webContentsId,
    attributedPlugin: {
      pluginId,
      sessionId: `sess-${pluginId}`,
      permissions: new Set(['system', 'clipboard']),
      source: 'installed'
    }
  })

  const makeBridgeFor = (pluginId, webContentsId) => {
    const caller = makeCaller(pluginId, webContentsId)
    return {
      system_power_session: async (params) => {
        validateMethodParams('system_power_session', params)
        return systemService.managePowerSession(params, caller)
      },
      system_power_schedule: async (params) => {
        validateMethodParams('system_power_schedule', params)
        return systemService.managePowerSchedule(params, caller)
      },
      system_execute_action: async (params) => {
        validateMethodParams('system_execute_action', params)
        const key = params?.actionKey ?? params?.action ?? ''
        return systemService.executeSystemAction(key, params?.params ?? params)
      },
      system_cancel_shutdown: async (params) => {
        validateMethodParams('system_cancel_shutdown', params)
        return { success: true, ok: true, noPendingShutdown: true }
      },
      dllplugin_call: async (params) => {
        return builtinHost.handlePluginCall(params.plugin, params.func, params.params ?? {}, undefined, caller)
      }
    }
  }

  return {
    systemService,
    activeBlockers,
    powerCalls,
    notifications,
    makeBridgeFor,
    cleanup() {
      systemService.stop()
      files.stop()
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}

test.afterEach(() => {
  setDeclarativeBridge(null)
  setRuntimeLocale('zh-CN')
})

test(
  '[真实宿主联调] system-tools 与 caffeine 共用主进程全局防止熄屏会话，状态双向实时同步',
  { skip: REAL_HOST_SKIP_REASON },
  async () => {
    const env = createRealSystemEnv()
    try {
      const sysHost = env.makeBridgeFor('system-tools', 101)
      const caffHost = env.makeBridgeFor('caffeine', 102)

      // 初始均未开启
      const initSys = await fetchCaffeinateStatus({ hostOverride: sysHost })
      const initCaff = await getCaffeineStatus(caffHost)
      assert.equal(initSys.ok, true)
      assert.equal(initSys.caffeinated, false)
      assert.equal(initCaff.ok, true)
      assert.equal(initCaff.status.active, false)

      // 1. 在 system-tools 中开启防止熄屏 -> caffeine 立即看到已开启
      const toggleOn = await executeSystemAction('toggle-caffeinate', { hostOverride: sysHost })
      assert.equal(toggleOn.success, true)
      assert.equal(env.activeBlockers.size, 1)

      const seenInCaff = await getCaffeineStatus(caffHost)
      assert.equal(seenInCaff.ok, true)
      assert.equal(seenInCaff.status.active, true)
      assert.equal(seenInCaff.status.mode, 'display')

      // 2. 在 caffeine 中改为 30 分钟 system 定时防休眠 -> system-tools 同步看到限时剩余时间且只有一个断言
      const timed = await startCaffeineSession(30, 'system', caffHost)
      assert.equal(timed.ok, true)
      assert.equal(env.activeBlockers.size, 1)

      const seenInSys = await fetchCaffeinateStatus({ hostOverride: sysHost })
      assert.equal(seenInSys.ok, true)
      assert.equal(seenInSys.caffeinated, true)
      assert.ok(typeof seenInSys.expiresAtMs === 'number' && seenInSys.expiresAtMs > Date.now())

      // 3. 在 caffeine 中关闭 -> system-tools 实时看到关闭且原生断言彻底释放
      const stopped = await stopCaffeineSession(caffHost)
      assert.equal(stopped.ok, true)
      assert.equal(env.activeBlockers.size, 0)

      const afterStopSys = await fetchCaffeinateStatus({ hostOverride: sysHost })
      assert.equal(afterStopSys.ok, true)
      assert.equal(afterStopSys.caffeinated, false)
    } finally {
      env.cleanup()
    }
  }
)

test(
  '[真实宿主联调] 定时电源调度透传 timeMode、延后 10 分钟、替换确认与统一取消经真实参数契约与服务全绿',
  { skip: REAL_HOST_SKIP_REASON },
  async () => {
    const env = createRealSystemEnv()
    try {
      const sysHost = env.makeBridgeFor('system-tools', 201)
      const now = Date.now()
      const confirms = []
      setDeclarativeBridge({
        confirmAlert: async (opts) => {
          confirms.push(opts)
          return true
        }
      })

      // 设定 clock 模式定时锁屏（无活动计划时不弹确认）
      const clockLock = createScheduledPowerAction({
        action: 'lock',
        seconds: 900,
        id: 'real-clock-lock',
        custom: true,
        clockLabel: '23:30',
        now
      })
      const r1 = await executeSystemAction(clockLock, { hostOverride: sysHost, now })
      assert.equal(r1.success, true)
      assert.equal(confirms.length, 0)
      assert.equal(r1.status?.active, true)
      assert.equal(r1.status?.task?.timeMode, 'clock')

      // 延后 10 分钟：保持 clock 模式与 lock 动作，不触发确认
      const snoozed = await postponeActivePowerSchedule(r1.status.task, { hostOverride: sysHost, now })
      assert.equal(snoozed.success, true)
      assert.equal(confirms.length, 0)
      assert.equal(snoozed.status?.task?.timeMode, 'clock')
      assert.ok(snoozed.status.task.delaySeconds >= 1495)

      // 用定时睡眠替换已有计划：必须弹出替换确认
      const r2 = await executeSystemAction('sleep-30m', { hostOverride: sysHost, now })
      assert.equal(r2.success, true)
      assert.equal(confirms.length, 1)
      assert.match(confirms[0].message, /替换|锁屏/)
      assert.equal(r2.status?.task?.action, 'sleep')

      // 合并取消入口清空计划
      const cancelRes = await executeSystemAction('cancel-shutdown', { hostOverride: sysHost })
      assert.equal(cancelRes.success, true)
      assert.match(cancelRes.message, /已取消 ZTools 定时计划/)

      const finalStatus = await fetchPowerScheduleStatus({ hostOverride: sysHost })
      assert.equal(finalStatus.ok, true)
      assert.equal(finalStatus.active, false)
    } finally {
      env.cleanup()
    }
  }
)

test(
  '[真实宿主联调] Windows 只读读取真实注册表开关状态，且非法音量越界被真实 SystemService 拒绝',
  { skip: REAL_HOST_SKIP_REASON },
  async () => {
    const env = createRealSystemEnv()
    try {
      const sysHost = env.makeBridgeFor('system-tools', 301)

      if (process.platform === 'win32') {
        const toggles = await fetchToggleStates({ hostOverride: sysHost })
        assert.equal(typeof toggles.darkMode, 'boolean')
        assert.equal(typeof toggles.showHiddenFiles, 'boolean')
        assert.equal(typeof toggles.showExtensions, 'boolean')
      }

      // 绕过插件层构造越界音量，验证真实 SystemService 拒绝（非假成功）
      const badVol = {
        ...createVolumeSetAction(50),
        invoke: { kind: 'execute-action', actionKey: 'volume-set', params: { volume: 105 } }
      }
      const badRes = await executeSystemAction(badVol, { hostOverride: sysHost })
      assert.equal(badRes.success, false)
    } finally {
      env.cleanup()
    }
  }
)
