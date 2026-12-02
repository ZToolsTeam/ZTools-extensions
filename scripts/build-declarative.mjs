#!/usr/bin/env node
/**
 * 构建声明式 2.0 插件：tsc 输出 ES 模块到各插件的 dist/
 *
 * 用法：node scripts/build-declarative.mjs <plugin-id | author/plugin-id> [...] [--ensure] [--concurrency <n>] [--quiet]
 *       node scripts/build-declarative.mjs --all [--ensure] [--concurrency <n>] [--quiet]
 *
 * - 插件源码以 <id>/src 为准，必须能在插件目录内独立编译（SDK 统一从 @ztools/declarative-ui 引入）
 * - 统一以 ES2022 模块输出（宿主加载器同时兼容 ESM 与 CommonJS，这里固定一种避免各插件 tsconfig 不一致）
 * - .tsx 默认按 React.createElement 输出（插件里 import React from '@ztools/declarative-ui'）
 * - 构建前清空 dist/，避免残留已删除源码的旧产物
 * - --ensure 模式下按 src/ 与 tsconfig.json 修改时间增量构建，产物已最新时直接跳过
 * - shared/ 下的公共源码以复制方式进入插件，构建前校验副本与源文件一致
 * - 同一份脚本在母仓插件目录与公开插件仓库（ZTools-extensions，插件位于 extensions/）都能直接运行
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const defaultScriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const SHARED_FILES = [
  'hash.ts',
  'native-ipc.ts',
  'volume-ipc.ts',
  'host-compat.ts',
  'qr-encoder.ts',
  'file-import.ts',
  'error-i18n.ts'
]

const PLUGIN_ID_RE = /^(?:[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9-]*$/
const IGNORED_TOP_DIRS = new Set(['shared', 'scripts', 'node_modules', 'packages'])

function firstExisting(candidates) {
  return candidates.find((p) => fs.existsSync(p))
}

/** 根据脚本根目录推导插件所在根目录（存在 extensions/ 时取 extensions/，否则取根目录本身） */
export function resolveDefaultPluginsRoot(scriptRoot = defaultScriptRoot) {
  return fs.existsSync(path.join(scriptRoot, 'extensions'))
    ? path.join(scriptRoot, 'extensions')
    : scriptRoot
}

/** 推导 shared/ 公共源码目录 */
export function resolveSharedRoot(pluginsRoot, scriptRoot = defaultScriptRoot) {
  return firstExisting([path.join(pluginsRoot, 'shared'), path.join(scriptRoot, 'shared')]) || null
}

/** 递归计算文件或目录的最新修改时间（毫秒）；目录包含自身 mtime 以感知新增/删除文件 */
export function newestMtime(target) {
  let stats
  try {
    stats = fs.statSync(target)
  } catch {
    return 0
  }
  if (!stats.isDirectory()) return stats.mtimeMs
  let newest = stats.mtimeMs
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
    newest = Math.max(newest, newestMtime(path.join(target, entry.name)))
  }
  return newest
}

/** 探测 TypeScript 编译器与 @types/node 类型声明 */
export function resolveToolchain(searchRoots) {
  const roots = Array.isArray(searchRoots) && searchRoots.length > 0
    ? searchRoots
    : [defaultScriptRoot, path.resolve(defaultScriptRoot, '..')]
  const tscJs = firstExisting(
    roots.flatMap((r) => [
      path.join(r, 'node_modules/typescript/bin/tsc'),
      path.join(r, 'electron-client/node_modules/typescript/bin/tsc'),
      path.join(r, 'packages/declarative-ui/node_modules/typescript/bin/tsc'),
      path.join(r, 'frontend/node_modules/typescript/bin/tsc')
    ])
  )
  const tsc = tscJs || firstExisting(roots.map((r) => path.join(r, 'node_modules/.bin/tsc')))
  const nodeTypes = firstExisting(
    roots.flatMap((r) => [
      path.join(r, 'node_modules/@types/node'),
      path.join(r, 'frontend/node_modules/@types/node'),
      path.join(r, 'electron-client/node_modules/@types/node')
    ])
  )
  return { tscJs: tscJs || null, tsc: tsc || null, nodeTypes: nodeTypes || null }
}

/** 列出全部可编译插件目录（<id> 或 <author>/<id>，需同时含 plugin.json 与 tsconfig.json） */
export function listAllPlugins(pluginsRoot = resolveDefaultPluginsRoot()) {
  if (!fs.existsSync(pluginsRoot)) return []
  const isPlugin = (rel) =>
    fs.existsSync(path.join(pluginsRoot, rel, 'plugin.json')) &&
    fs.existsSync(path.join(pluginsRoot, rel, 'tsconfig.json'))
  const out = []
  for (const d of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!d.isDirectory() || IGNORED_TOP_DIRS.has(d.name) || d.name.startsWith('.')) continue
    if (isPlugin(d.name)) {
      out.push(d.name)
      continue
    }
    for (const e of fs.readdirSync(path.join(pluginsRoot, d.name), { withFileTypes: true })) {
      if (e.isDirectory() && isPlugin(`${d.name}/${e.name}`)) out.push(`${d.name}/${e.name}`)
    }
  }
  return out.sort()
}

/** 判断单个插件是否需要（重新）编译 */
export function pluginNeedsBuild(pluginDir, manifest = null) {
  const resolvedManifest = manifest || JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  const entry = String(resolvedManifest.entry || 'dist/index.js')
  const entryPath = path.join(pluginDir, entry)
  const srcDir = path.join(pluginDir, 'src')
  const tsconfigPath = path.join(pluginDir, 'tsconfig.json')
  const sourceTime = Math.max(newestMtime(srcDir), newestMtime(tsconfigPath))
  if (!fs.existsSync(entryPath)) {
    return { build: true, reason: `missing entry ${entry}`, entry, entryPath, sourceTime }
  }
  const distTime = fs.statSync(entryPath).mtimeMs
  if (sourceTime > distTime) {
    return { build: true, reason: 'source or tsconfig is newer than dist', entry, entryPath, sourceTime }
  }
  return { build: false, reason: 'dist is up to date', entry, entryPath, sourceTime }
}

function isNodeScriptFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(64)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      const head = buf.subarray(0, n).toString('utf8')
      return head.startsWith('#!') && /\bnode\b/.test(head.split(/\r?\n/, 1)[0])
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

function checkSharedCopies(id, dir, sharedRoot, errorLog) {
  let staleCopy = false
  for (const name of SHARED_FILES) {
    const copy = path.join(dir, 'src', name)
    const origin = sharedRoot && path.join(sharedRoot, name)
    if (
      fs.existsSync(copy) &&
      origin &&
      fs.existsSync(origin) &&
      fs.readFileSync(copy, 'utf8') !== fs.readFileSync(origin, 'utf8')
    ) {
      errorLog(`[${id}] src/${name} differs from shared/${name}; copy the latest file before building`)
      staleCopy = true
    }
  }
  return !staleCopy
}

async function compileSinglePlugin({
  id,
  pluginsRoot,
  sharedRoot,
  toolchain,
  ensure,
  includeRevoked,
  quiet,
  log,
  errorLog
}) {
  const dir = path.join(pluginsRoot, id)
  const manifestPath = path.join(dir, 'plugin.json')
  if (!PLUGIN_ID_RE.test(id) || !fs.existsSync(manifestPath)) {
    errorLog(`[${id}] is not a valid plugin directory`)
    return { id, status: 'failed' }
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  if (manifest.revoked === true && !includeRevoked) {
    if (!quiet) log(`[${id}] revoked, skipping build`)
    return { id, status: 'skipped', reason: 'revoked' }
  }
  // 历史已下架插件源码可能早于 shared/ 冻结，仅对非下架插件强制校验 shared 副本一致性
  if (manifest.revoked !== true && !checkSharedCopies(id, dir, sharedRoot, errorLog)) {
    return { id, status: 'failed' }
  }
  const decision = pluginNeedsBuild(dir, manifest)
  if (ensure && !decision.build) {
    if (!quiet) log(`[${id}] dist is up to date, skipping build`)
    return { id, status: 'skipped', reason: 'up-to-date' }
  }
  const srcDir = path.join(dir, 'src')
  if (!fs.existsSync(srcDir) || !fs.existsSync(path.join(dir, 'tsconfig.json'))) {
    errorLog(`[${id}] missing src/ or tsconfig.json`)
    return { id, status: 'failed' }
  }
  const hasTsx = fs.readdirSync(srcDir, { recursive: true }).some((f) => String(f).endsWith('.tsx'))
  fs.rmSync(path.join(dir, 'dist'), { recursive: true, force: true })

  const tscArgs = [
    '-p', path.join(dir, 'tsconfig.json'),
    '--module', 'ES2022',
    '--moduleResolution', 'bundler',
    ...(hasTsx ? ['--jsx', 'react'] : []),
    '--typeRoots', path.dirname(toolchain.nodeTypes),
    '--types', 'node',
    '--outDir', path.join(dir, 'dist')
  ]
  try {
    if (toolchain.tscJs) {
      await execFileAsync(process.execPath, [toolchain.tscJs, ...tscArgs], {
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true
      })
    } else if (isNodeScriptFile(toolchain.tsc)) {
      await execFileAsync(process.execPath, [toolchain.tsc, ...tscArgs], {
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true
      })
    } else {
      await execFileAsync(toolchain.tsc, tscArgs, {
        maxBuffer: 10 * 1024 * 1024,
        shell: process.platform === 'win32',
        windowsHide: true
      })
    }
  } catch (err) {
    const out = [err?.stdout, err?.stderr].filter(Boolean).join('\n').trim()
    if (out) errorLog(out)
    errorLog(`[${id}] compilation failed`)
    return { id, status: 'failed' }
  }

  if (!fs.existsSync(decision.entryPath)) {
    errorLog(`[${id}] missing compiled entry ${decision.entry}`)
    return { id, status: 'failed' }
  }

  // 刷新入口时间戳至不早于最新源码 + 1ms，消除亚毫秒精度导致下次 --ensure 误判过期
  const latestSource = Math.max(newestMtime(srcDir), newestMtime(path.join(dir, 'tsconfig.json')))
  const stamp = new Date(Math.max(Date.now(), Math.ceil(latestSource) + 1))
  fs.utimesSync(decision.entryPath, stamp, stamp)

  if (!quiet) log(`[${id}] build succeeded`)
  return { id, status: 'built' }
}

/**
 * 批量（支持 --ensure 增量与并发）编译声明式插件
 * @returns {Promise<{ ok: boolean, total: number, built: string[], skipped: string[], failed: string[] }>}
 */
export async function buildDeclarativePlugins({
  ids = [],
  all = false,
  pluginsRoot = resolveDefaultPluginsRoot(),
  scriptRoot = defaultScriptRoot,
  sharedRoot = undefined,
  searchRoots = undefined,
  ensure = false,
  includeRevoked = false,
  concurrency = undefined,
  quiet = false,
  log = console.log,
  errorLog = console.error
} = {}) {
  const resolvedPluginsRoot = path.resolve(pluginsRoot)
  const resolvedSharedRoot = sharedRoot === undefined
    ? resolveSharedRoot(resolvedPluginsRoot, scriptRoot)
    : sharedRoot
  const targetIds = all ? listAllPlugins(resolvedPluginsRoot) : [...ids]

  if (targetIds.length === 0) {
    return { ok: true, total: 0, built: [], skipped: [], failed: [] }
  }

  const defaultRoots = [
    resolvedPluginsRoot,
    path.resolve(resolvedPluginsRoot, '..'),
    scriptRoot,
    path.resolve(scriptRoot, '..')
  ]
  const toolchain = resolveToolchain(searchRoots || defaultRoots)
  if (!toolchain.tsc) {
    throw new Error('TypeScript compiler (tsc) not found. Run npm install in the repository root first.')
  }
  if (!toolchain.nodeTypes) {
    throw new Error('@types/node not found. Run npm install in the repository root first.')
  }

  const defaultConcurrency = Math.min(Math.max(os.cpus().length, 2), 8)
  const maxWorkers = Math.max(1, Math.min(Number(concurrency) || defaultConcurrency, targetIds.length))

  const results = new Array(targetIds.length)
  let cursor = 0

  async function worker() {
    while (cursor < targetIds.length) {
      const idx = cursor++
      results[idx] = await compileSinglePlugin({
        id: targetIds[idx],
        pluginsRoot: resolvedPluginsRoot,
        sharedRoot: resolvedSharedRoot,
        toolchain,
        ensure,
        includeRevoked,
        quiet,
        log,
        errorLog
      })
    }
  }

  await Promise.all(Array.from({ length: maxWorkers }, () => worker()))

  const built = []
  const skipped = []
  const failed = []
  for (const r of results) {
    if (r.status === 'built') built.push(r.id)
    else if (r.status === 'skipped') skipped.push(r.id)
    else failed.push(r.id)
  }

  return {
    ok: failed.length === 0,
    total: targetIds.length,
    built,
    skipped,
    failed
  }
}

function parseCliArgs(argv) {
  const ids = []
  let all = false
  let ensure = false
  let includeRevoked = false
  let quiet = false
  let concurrency = undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--all') {
      all = true
    } else if (arg === '--ensure') {
      ensure = true
    } else if (arg === '--include-revoked') {
      includeRevoked = true
    } else if (arg === '--quiet' || arg === '-q') {
      quiet = true
    } else if (arg === '--concurrency') {
      const next = argv[++i]
      const n = Number.parseInt(next, 10)
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`Invalid --concurrency value: ${next ?? '(empty)'}`)
      }
      concurrency = n
    } else if (arg.startsWith('--concurrency=')) {
      const val = arg.slice('--concurrency='.length)
      const n = Number.parseInt(val, 10)
      if (!Number.isInteger(n) || n < 1) {
        throw new Error(`Invalid --concurrency value: ${val}`)
      }
      concurrency = n
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`)
    } else {
      ids.push(arg)
    }
  }
  return { ids, all, ensure, includeRevoked, quiet, concurrency }
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isMainModule) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2))
    if (!parsed.all && parsed.ids.length === 0) {
      console.error('Usage: node scripts/build-declarative.mjs <plugin-id> [...plugin-id] | --all [--ensure] [--include-revoked] [--concurrency <n>] [--quiet]')
      process.exit(2)
    }
    const summary = await buildDeclarativePlugins({
      ids: parsed.ids,
      all: parsed.all,
      ensure: parsed.ensure,
      includeRevoked: parsed.includeRevoked,
      concurrency: parsed.concurrency,
      quiet: parsed.quiet
    })
    if (summary.total > 1) {
      console.log(`\nTotal ${summary.total} plugins: built ${summary.built.length}, skipped ${summary.skipped.length}, failed ${summary.failed.length}`)
    }
    process.exit(summary.ok ? 0 : 1)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(2)
  }
}
