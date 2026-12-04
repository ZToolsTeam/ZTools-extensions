/**
 * ZTools 真实宿主链路测试底座 (Real Host Chain Test Harness)
 *
 * 彻底替代假宿主 Mock（createHost / createRealHostStub）：
 * - 直接装配 electron-client/out/main/services/ 编译出的真实主进程服务：
 *   1. FileSystemService（真实 #grants 读写授权表：grantOpenPath 只读、grantFolder 读写、grantResultPaths 结果授权）
 *   2. SidecarManager（真实 searchFiles -> extractDirectoryScanTarget -> scanDirectoryForSearch 磁盘扫描）
 *   3. BuiltinPluginHostService（真实 storage-host / media-ocr-host，严格注入 pathAuthority 鉴权）
 *   4. listSystemVolumes（真实系统挂载卷探测）
 * - 零假数据、零假 IPC 返回、零绕过权限；所有文件操作均在 os.tmpdir() 隔离临时目录真实落盘。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setDeclarativeBridge, setRuntimeLocale } from '@ztools/declarative-ui'
import { mount, tick } from './test-harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
const MAIN_OUT = path.join(REPO_ROOT, 'electron-client/out/main')
const CONTRACTS_OUT = path.join(REPO_ROOT, 'electron-client/out/contracts')

// 独立公开插件仓（ZTools-extensions）不含 electron-client 编译产物，仅主仓 monorepo 环境装配真实 Electron 主进程服务
export const HAS_REAL_ELECTRON_HOST =
  fs.existsSync(path.join(MAIN_OUT, 'services/file-system-service.js')) &&
  fs.existsSync(path.join(CONTRACTS_OUT, 'method-params.js'))
export const REAL_HOST_SKIP_REASON = HAS_REAL_ELECTRON_HOST
  ? false
  : 'Skipped outside monorepo: electron-client/out/main build output is not available'

let FileSystemService
let BuiltinPluginHostService
let SidecarManager
let extractDirectoryScanTarget
let expandHomeDir
let listSystemVolumes
let FolderSyncService
let NativePathAccessAdapter
let resolvePathAccessBroker
let validateMethodParams

if (HAS_REAL_ELECTRON_HOST) {
  ;({ validateMethodParams } = await import(new URL(`file:///${path.join(CONTRACTS_OUT, 'method-params.js').replace(/\\/g, '/')}`)))
  ;({ FileSystemService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/file-system-service.js').replace(/\\/g, '/')}`)))
  ;({ BuiltinPluginHostService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/builtin-plugin-host-service.js').replace(/\\/g, '/')}`)))
  ;({ SidecarManager } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/sidecar-manager.js').replace(/\\/g, '/')}`)))
  ;({ extractDirectoryScanTarget } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/file-search-query.js').replace(/\\/g, '/')}`)))
  ;({ expandHomeDir } = await import(new URL(`file:///${path.join(MAIN_OUT, 'platform/macos/file-indexer.js').replace(/\\/g, '/')}`)))
  ;({ listSystemVolumes } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/volume-service.js').replace(/\\/g, '/')}`)))
  ;({ FolderSyncService } = await import(new URL(`file:///${path.join(MAIN_OUT, 'services/folder-sync-service.js').replace(/\\/g, '/')}`)))
  ;({ NativePathAccessAdapter } = await import(new URL(`file:///${path.join(MAIN_OUT, 'platform/native-path-access.js').replace(/\\/g, '/')}`)))
  ;({ resolvePathAccessBroker } = await import(new URL(`file:///${path.join(MAIN_OUT, 'platform/path-access-broker.js').replace(/\\/g, '/')}`)))
}

export { mount, tick }

function createCallerRegistry() {
  const listeners = new Set()
  return {
    onRemoved(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    emitRemoved(id) {
      for (const fn of listeners) fn(id)
    }
  }
}

/**
 * 创建真实宿主链路测试环境（隔离临时根目录 + 真实权限表 + 真实服务实例）
 */
export function createRealHost(options = {}) {
  if (!HAS_REAL_ELECTRON_HOST) {
    throw new Error('electron-client/out/main build output is missing; run in monorepo or mark test with { skip: REAL_HOST_SKIP_REASON }')
  }
  const locale = options.locale || 'zh-CN'
  setRuntimeLocale(locale)

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ztools-real-host-'))
  const cacheRoot = path.join(tempRoot, '.cache')
  const dataRoot = path.join(tempRoot, '.data')
  const sandboxDirs = {
    home: path.join(tempRoot, 'home'),
    downloads: path.join(tempRoot, 'home', 'Downloads'),
    documents: path.join(tempRoot, 'home', 'Documents'),
    desktop: path.join(tempRoot, 'home', 'Desktop'),
    videos: path.join(tempRoot, 'home', 'Videos'),
    temp: path.join(tempRoot, 'home', 'Temp')
  }
  for (const d of [cacheRoot, dataRoot, ...Object.values(sandboxDirs)]) {
    fs.mkdirSync(d, { recursive: true })
  }

  const registry = createCallerRegistry()
  const pluginId = options.pluginId || 'test-plugin'
  let declaredPermissions = options.permissions
  if (!declaredPermissions) {
    const manifestPath = path.join(REPO_ROOT, 'plugins', pluginId, 'plugin.json')
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      declaredPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : []
    } else {
      declaredPermissions = ['fs', 'system', 'dialog']
    }
  }
  const caller = {
    webContentsId: 1001,
    type: 'main',
    attributedPlugin: {
      pluginId,
      permissions: new Set(declaredPermissions)
    }
  }
  const files = new FileSystemService(registry, cacheRoot, Date.now, undefined, {
    pathAccessBroker: {
      platform: process.platform,
      isPackaged: false,
      appPath: path.join(REPO_ROOT, 'electron-client'),
      resourcesPath: path.join(REPO_ROOT, 'electron-client')
    }
  })
  const sidecar = new SidecarManager({ isPackaged: false, appRoot: path.join(REPO_ROOT, 'electron-client') })
  const builtinHost = new BuiltinPluginHostService({
    pathAuthority: files,
    dataRoot,
    platform: process.platform
  })

  // 受控的系统对话框队列：仅模拟“用户在 OS 对话框点选了哪条真实临时路径”，选完 100% 走真实 FileSystemService 签发权限
  const dialogQueues = {
    openFiles: [],
    selectFolder: []
  }

  let folderSyncInstance = null
  const shellCalls = { opened: [], revealed: [], trashed: [] }
  const ipcCalls = []
  const toasts = []
  const confirms = []
  const storage = new Map()
  const pushed = []
  let confirmAnswer = true

  setDeclarativeBridge({
    showToast(opts) {
      toasts.push(opts)
      return { id: String(toasts.length), update() {}, hide() {} }
    },
    async copyToClipboard() {},
    async readClipboardText() { return '' },
    async readClipboardFiles() { return [] },
    async readClipboardImage() { return null },
    async pasteToActive() {},
    async storageGetItem(key) { return storage.has(key) ? JSON.parse(storage.get(key)) : undefined },
    async storageCompareAndSet(key, expected, value) {
      if (storage.get(key) !== JSON.stringify(expected)) return false
      storage.set(key, JSON.stringify(value))
      return true
    },
    async storageSetItem(key, value) { storage.set(key, JSON.stringify(value)) },
    async storageRemoveItem(key) { storage.delete(key) },
    async confirmAlert(opts) { confirms.push(opts); return confirmAnswer },
    navigation: {
      push(target) { pushed.push(target) },
      pop() { pushed.pop() }
    }
  })

  async function dispatchRealMethod(method, params = {}) {
    ipcCalls.push([method, params])
    // 严格复用主进程真实契约校验，防止测试替身绕过参数校验导致线上报错
    validateMethodParams(method, params)
    switch (method) {
      case 'system_list_volumes': {
        if (options.volumesOverride) {
          const snap = await options.volumesOverride()
          await files.grantResultPaths(caller, (snap.volumes || []).map((v) => ({ path: v.path, isDir: true })), 'volume-root')
          return snap
        }
        const snap = await listSystemVolumes()
        await files.grantResultPaths(caller, snap.volumes.map((v) => ({ path: v.path, isDir: true })), 'volume-root')
        return snap
      }
      case 'system_get_path': {
        const name = String(params?.name || '').toLowerCase()
        const target = sandboxDirs[name] || sandboxDirs.home
        return { success: true, path: target }
      }
      case 'system_list_common_folders': {
        return {
          folders: Object.entries(sandboxDirs).map(([id, p]) => ({ id, path: p, exists: fs.existsSync(p) }))
        }
      }
      case 'system_search_files': {
        const query = String(params?.query || '')
        const limit = Number(params?.limit) || 50
        const result = await sidecar.searchFiles(query, limit)
        const entries = []
        for (const f of result.files || []) {
          if (typeof f?.path === 'string') entries.push({ path: f.path, isDir: f.is_dir !== false })
        }
        for (const d of result.subdirs || []) {
          if (typeof d?.path === 'string') entries.push({ path: d.path, isDir: true })
        }
        const scanDir = extractDirectoryScanTarget(query)
        if (scanDir) {
          await files.grantResultPaths(caller, entries, 'dir-scan', { scanRoot: expandHomeDir(scanDir) })
        } else {
          await files.grantResultPaths(caller, entries, 'search')
        }
        return result
      }
      case 'window_show_open_dialog': {
        const next = dialogQueues.openFiles.shift()
        if (!next || next.canceled) return { canceled: true }
        const filePaths = Array.isArray(next.filePaths) ? next.filePaths : [next]
        // 100% 真实宿主行为：showOpenDialog 调用 grantOpenPath（只签发 read: true, write: false！）
        const fileUrls = await Promise.all(filePaths.map((p) => files.grantOpenPath(p, caller)))
        if (filePaths.length === 1) {
          return {
            canceled: false,
            filePath: filePaths[0],
            ...(fileUrls[0] ? { fileUrl: fileUrls[0] } : {})
          }
        }
        return {
          canceled: false,
          filePaths: filePaths.map((p, index) => ({
            path: p,
            ...(fileUrls[index] ? { fileUrl: fileUrls[index] } : {})
          }))
        }
      }
      case 'window_show_select_folder_dialog': {
        const next = dialogQueues.selectFolder.shift()
        if (!next || next.canceled) return { canceled: true, folderPath: '' }
        const folderPath = typeof next === 'string' ? next : next.folderPath
        // 100% 真实宿主行为：showSelectFolderDialog 调用 grantFolder（签发递归读写权限！）
        await files.grantFolder(folderPath, caller)
        return { canceled: false, folderPath }
      }
      case 'filesystem_file_exists': {
        return await files.fileExists(params, caller)
      }
      case 'filesystem_directory_exists': {
        return await files.directoryExists(params, caller)
      }
      case 'filesystem_get_directory_contents': {
        return await files.getDirectoryContents(params, caller)
      }
      case 'filesystem_get_file_size': {
        return await files.getFileSize(params, caller)
      }
      case 'filesystem_read_file': {
        return await files.readFile(params, caller)
      }
      case 'filesystem_write_file': {
        return await files.writeFile(params, caller)
      }
      case 'filesystem_move_file_no_replace': {
        return await files.moveFileNoReplace(params, caller, new AbortController().signal)
      }
      case 'folder_sync': {
        if (!folderSyncInstance) {
          folderSyncInstance = new FolderSyncService(files, () => {
            const broker = resolvePathAccessBroker({
              platform: process.platform,
              isPackaged: false,
              appPath: path.join(REPO_ROOT, 'electron-client'),
              resourcesPath: path.join(REPO_ROOT, 'electron-client')
            })
            if (!broker.available) throw new Error('PathAccessBroker unavailable')
            return new NativePathAccessAdapter(broker.executable, 30000)
          })
        }
        return await folderSyncInstance.execute(params, caller, new AbortController().signal)
      }
      case 'folder_sync_cancel': {
        return folderSyncInstance ? folderSyncInstance.cancel(String(params?.operationId || ''), caller) : { success: true, cancelRequested: false }
      }
      case 'downloads_manager': {
        const action = params?.action
        const funcName = action === 'discover' ? 'discoverSources' : 'validateCustomDir'
        const payload = action === 'discover' ? { customDirs: params?.customDirs } : { dirPath: params?.dirPath }
        const res = await builtinHost.handlePluginCall('DownloadsManagerPlugin', funcName, payload, undefined, caller)
        if (action === 'discover' && res && typeof res === 'object' && Array.isArray(res.sources)) {
          const dirEntries = res.sources
            .filter((s) => typeof s?.path === 'string' && s.path.length > 0 && s.channel !== 'custom')
            .map((s) => ({ path: s.path, isDir: true }))
          if (dirEntries.length > 0) {
            await files.grantResultPaths(caller, dirEntries, 'search')
          }
        }
        return res
      }
      case 'dllplugin_call': {
        const plugin = params.plugin ?? params.pluginName ?? params.name
        const func = params.func ?? params.functionName ?? params.method
        let rawPayload = params.payload ?? params.params ?? params.args ?? {}
        if (typeof rawPayload === 'string') {
          try { rawPayload = JSON.parse(rawPayload) } catch { rawPayload = {} }
        }
        const res = await builtinHost.handlePluginCall(plugin, func, rawPayload, undefined, caller)
        if (res && typeof res === 'object' && res.success === false) {
          throw Object.assign(new Error(String(res.error || res.message || 'Plugin call failed')), { code: res.code || 'PLUGIN_ERROR' })
        }
        return res
      }
      case 'shell_open_path': {
        const resolved = await files.resolveAuthorizedPath(params.fullPath, caller, 'read')
        shellCalls.opened.push(resolved)
        return { success: true }
      }
      case 'shell_show_item_in_folder': {
        const resolved = await files.resolveAuthorizedPath(params.fullPath, caller, 'read')
        shellCalls.revealed.push(resolved)
        return { success: true }
      }
      case 'shell_trash_item': {
        const resolved = await files.resolveAuthorizedPath(params.fullPath, caller, 'trash')
        // 仅允许真实删除位于 tempRoot 内的测试文件，严禁误删用户真实文件
        if (resolved.toLowerCase().startsWith(tempRoot.toLowerCase()) && fs.existsSync(resolved)) {
          fs.rmSync(resolved, { recursive: false, force: true })
        }
        shellCalls.trashed.push(resolved)
        return { success: true }
      }
      default:
        throw Object.assign(new Error(`REAL_HOST_METHOD_NOT_WIRED: ${method}`), { code: 'METHOD_NOT_FOUND' })
    }
  }

  globalThis.window = globalThis.window || globalThis
  globalThis.window.__ztoolsDeclarativeFeatures = { fileInput: true }
  globalThis.__ztoolsElectron = {
    setFileInputInterception() {},
    transport: {
      methods: new Proxy({}, {
        get(_t, method) {
          return async (req) => {
            try {
              const data = await dispatchRealMethod(String(method), req.params || {})
              return { messageId: req.messageId, success: true, data }
            } catch (err) {
              return {
                messageId: req.messageId,
                success: false,
                error: {
                  code: err?.code || 'FAILED',
                  message: err instanceof Error ? err.message : String(err),
                  ...(err?.details !== undefined ? { details: err.details } : {})
                }
              }
            }
          }
        }
      })
    }
  }

  return {
    tempRoot,
    sandboxDirs,
    caller,
    services: { files, sidecar, builtinHost },
    shellCalls,
    ipcCalls,
    toasts,
    confirms,
    storage,
    pushed,
    setConfirm(v) { confirmAnswer = v },
    lastToast() { return toasts[toasts.length - 1] },
    queueOpenDialog(filePaths) { dialogQueues.openFiles.push({ canceled: false, filePaths: Array.isArray(filePaths) ? filePaths : [filePaths] }) },
    queueSelectFolderDialog(folderPath) { dialogQueues.selectFolder.push({ canceled: false, folderPath }) },
    queueCancelFolderDialog() { dialogQueues.selectFolder.push({ canceled: true }) },
    /** 在隔离临时目录中创建真实测试文件 */
    writeTempFile(relPath, content) {
      const full = path.join(tempRoot, relPath)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content)
      return full
    },
    async dispose() {
      registry.emitRemoved(caller.webContentsId)
      if (folderSyncInstance) await folderSyncInstance.stop()
      await files.stop()
      fs.rmSync(tempRoot, { recursive: true, force: true })
    }
  }
}
