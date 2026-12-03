#!/usr/bin/env node

/**
 * deploy-plugins-storage.mjs
 * 把插件发布产物上传到阿里云 OSS，并刷新阿里云 CDN 上的插件目录缓存。
 *
 * 线上实际使用：阿里云 OSS 存储桶（由环境变量 OSS_BUCKET / OSS_REGION 指定），目录 plugins-v2/，经阿里云 CDN 域名 cdn.ztools.cn 分发。
 * 1. 先上传插件包与图标（带版本号，长缓存），最后上传插件目录 catalog.json / plugins.json（短缓存），
 *    保证目录里引用的安装包一定已经在线；
 * 2. 刷新 CDN 上插件目录的缓存，让更新与下架尽快生效；
 * 3. 支持 --dry-run 演练模式；非演练模式缺少凭证时直接报错，不会假装成功。
 * 4. 已发布的安装包不可变（上传 .zip 时带 x-oss-forbid-overwrite，由 OSS 服务端兜底拒绝覆盖；源站已有相同内容的包直接跳过）：同一下载地址换内容（同版本号改代码）默认在上传前中止，必须升版本号，紧急原地修复需显式 --allow-overwrite；
 *    安装包上传后即使 CDN 刷新失败也会先把目录传完再报错，避免源站停在「新安装包 + 旧目录」的状态。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import https from 'node:https'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { isNativePluginManifest } from '../packages/ztools-plugins-spec/src/validator.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

/**
 * 极简零依赖 .env 文件解析器：本地手动发布时可把 OSS 凭据写在仓库根目录 .env（已被 .gitignore 忽略），
 * CI 里直接用环境变量，不需要这个文件
 */
export function loadEnvFile(envPath) {
  const target = envPath || path.join(rootDir, '.env')
  if (!fs.existsSync(target)) return {}
  const content = fs.readFileSync(target, 'utf8')
  const env = {}
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx === -1) continue
    const key = trimmed.slice(0, eqIdx).trim()
    let val = trimmed.slice(eqIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    env[key] = val
    if (typeof process.env[key] === 'undefined') {
      process.env[key] = val
    }
  }
  return env
}

// 自动预加载本地环境变量：优先级 外部显式环境变量 > .env.local > .env（避免被根目录 .env 占位符屏蔽）
loadEnvFile(path.join(rootDir, '.env.local'))
loadEnvFile(path.join(rootDir, '.env'))

// 存储桶与地域由环境变量 OSS_BUCKET / OSS_REGION 注入（演练模式未传时使用占位值）
export const DEFAULT_CDN_BASE_URL = 'https://cdn.ztools.cn'
export const DEFAULT_OSS_BUCKET = ''
export const DEFAULT_OSS_REGION = ''
export const DEFAULT_OSS_PREFIX = 'plugins-v2'

function normalizePrefix(prefix) {
  return String(prefix || '').replace(/^\/+|\/+$/g, '')
}

function encodeOssPath(objectPath) {
  return objectPath.split('/').map((seg) => encodeURIComponent(seg)).join('/')
}

/**
 * 阿里云 OSS 签名生成工具 (HMAC-SHA1 REST API 标准，零外部依赖)
 */
export function createOssHeaders({
  method,
  bucket,
  objectKey,
  accessKeyId,
  accessKeySecret,
  contentType = 'application/octet-stream',
  contentLength = 0,
  cacheControl,
  extraHeaders = {}
}) {
  const date = new Date().toUTCString()
  const cleanKey = objectKey.replace(/^\/+/, '')
  const canonicalResource = `/${bucket}/${cleanKey}`

  const allHeaders = {
    Date: date,
    'Content-Type': contentType,
    'Content-Length': String(contentLength),
    ...extraHeaders
  }

  if (cacheControl) {
    allHeaders['Cache-Control'] = cacheControl
  }

  const ossHeaders = {}
  for (const [k, v] of Object.entries(allHeaders)) {
    if (k.toLowerCase().startsWith('x-oss-')) {
      ossHeaders[k.toLowerCase()] = String(v).trim()
    }
  }
  const sortedOssKeys = Object.keys(ossHeaders).sort()
  const canonicalOssHeaders = sortedOssKeys.map(k => `${k}:${ossHeaders[k]}\n`).join('')

  const stringToSign = [
    method.toUpperCase(),
    '', // Content-MD5 (可选)
    contentType,
    date,
    canonicalOssHeaders + canonicalResource
  ].join('\n')

  const signature = crypto.createHmac('sha1', accessKeySecret).update(stringToSign).digest('base64')
  allHeaders['Authorization'] = `OSS ${accessKeyId}:${signature}`

  return allHeaders
}

/**
 * 收集待上传的发布文件列表
 */
function collectReleaseFiles(distDir) {
  const files = []

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        const relPath = path.relative(distDir, fullPath).replace(/\\/g, '/')
        files.push({
          relPath,
          fullPath,
          size: fs.statSync(fullPath).size
        })
      }
    }
  }

  walk(distDir)
  return files
}

/**
 * 获取对应文件的 MIME 类型
 */
function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case '.json': return 'application/json; charset=utf-8'
    case '.zip': return 'application/zip'
    case '.png': return 'image/png'
    case '.svg': return 'image/svg+xml'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    default: return 'application/octet-stream'
  }
}

/**
 * 发布脚本产出的截图路径（见 build-plugins-release.mjs）：
 * - 默认截图：screenshots/<版本>/<两位序号>-<8 位十六进制内容哈希>.png
 * - 多语言截图：screenshots/<版本>/<locale>/<两位序号>-<8 位十六进制内容哈希>.png
 */
const SCREENSHOT_OBJECT_PATTERN = /(^|\/)screenshots\/[0-9a-z.+-]+(?:\/[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-[0-9]{3})?)?\/\d{2}-[0-9a-f]{8}\.png$/

/**
 * 根据文件类型固化静态分发缓存策略
 * 1. 带版本号的发布包 (*.zip): 强缓存 30 天 (2592000s) + immutable
 * 2. 插件目录 catalog.json / plugins.json: 短缓存 5 分钟 (300s)，确保更新与下架尽快生效
 * 3. 插件截图 (<作者>/<id>/screenshots/<版本>/<序号>-<内容哈希>.png): 地址带版本号与内容哈希，与安装包同样强缓存 30 天 + immutable
 * 4. 其它静态资源 (如 icon 图标): 默认 7 天
 */
export function getCacheControl(relPath) {
  const normalized = relPath.replace(/\\/g, '/').toLowerCase()
  if (normalized.endsWith('.zip') || SCREENSHOT_OBJECT_PATTERN.test(normalized)) {
    return 'public, max-age=2592000, immutable'
  }
  if (normalized.endsWith('plugins.json') || normalized.endsWith('.json')) {
    return 'public, max-age=300'
  }
  return 'public, max-age=604800'
}

/**
 * 发送 HTTP/S 请求 (支持 Promise)
 */
function makeHttpRequest(options, body) {
  const { protocol = 'https:', ...requestOptions } = options
  const client = protocol === 'http:' ? http : https
  return new Promise((resolve, reject) => {
    const req = client.request(requestOptions, (res) => {
      // 先收齐字节再整体按 UTF-8 解码：逐块拼字符串会把跨块的中文等多字节字符解成乱码（U+FFFD）
      const chunks = []
      res.on('data', chunk => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: Buffer.concat(chunks).toString('utf8')
        })
      })
    })

    req.on('error', (err) => reject(err))
    if (body) {
      req.write(body)
    }
    req.end()
  })
}

/**
 * 上传文件至阿里云 OSS（支持直接传入内存 file.buffer，用于合并后的目录 JSON 上传）
 */
export async function uploadToOss({
  file,
  accessKeyId,
  accessKeySecret,
  bucket,
  region,
  prefix = DEFAULT_OSS_PREFIX,
  endpoint,
  dryRun = false,
  forbidOverwrite = false
}) {
  // endpoint 仅供测试指向本地模拟服务，例如 http://127.0.0.1:8080
  const target = endpoint ? new URL(endpoint) : null
  const host = target ? target.host : `${bucket}.${region}.aliyuncs.com`
  const cleanPrefix = normalizePrefix(prefix)
  const objectKey = cleanPrefix ? `${cleanPrefix}/${file.relPath}` : file.relPath
  const canonicalUri = `/${objectKey}`
  const fileBuffer = Buffer.isBuffer(file.buffer) ? file.buffer : fs.readFileSync(file.fullPath)
  const fileSize = fileBuffer.length
  const contentType = getMimeType(file.relPath)
  const cacheControl = getCacheControl(file.relPath)

  if (dryRun) {
    console.log(`   [OSS 仿真] PUT https://${host}${canonicalUri} (${(fileSize / 1024).toFixed(2)} KB, ${contentType}, Cache-Control: ${cacheControl}${forbidOverwrite ? ', 禁止覆盖' : ''})`)
    return { success: true, simulated: true }
  }

  const headers = createOssHeaders({
    method: 'PUT',
    bucket,
    objectKey,
    accessKeyId,
    accessKeySecret,
    contentType,
    contentLength: fileSize,
    cacheControl,
    // 由 OSS 服务端拒绝覆盖同名对象：本地脚本被绕过或改坏时，已发布的安装包也不会被换掉
    extraHeaders: forbidOverwrite ? { 'x-oss-forbid-overwrite': 'true' } : {}
  })

  const res = await makeHttpRequest({
    protocol: target ? target.protocol : 'https:',
    method: 'PUT',
    hostname: target ? target.hostname : host,
    port: target ? target.port : undefined,
    path: encodeOssPath(canonicalUri),
    headers
  }, fileBuffer)

  if (res.statusCode >= 200 && res.statusCode < 300) {
    return { success: true, statusCode: res.statusCode }
  } else if (forbidOverwrite && res.statusCode === 409) {
    throw new Error(`OSS 拒绝覆盖已存在的安装包 ${objectKey}（同版本号换内容必须升版本号；确需原地修复请显式使用 --allow-overwrite）: ${res.data}`)
  } else {
    throw new Error(`OSS 上传失败 [HTTP ${res.statusCode}]: ${res.data}`)
  }
}

/**
 * 从阿里云 OSS 读取对象（直接读源站，不经过 CDN 缓存）；对象不存在时返回 null
 */
export async function readOssObject({ objectKey, accessKeyId, accessKeySecret, bucket, region, endpoint }) {
  const target = endpoint ? new URL(endpoint) : null
  const host = target ? target.host : `${bucket}.${region}.aliyuncs.com`
  const headers = createOssHeaders({ method: 'GET', bucket, objectKey, accessKeyId, accessKeySecret })
  const res = await makeHttpRequest({
    protocol: target ? target.protocol : 'https:',
    method: 'GET',
    hostname: target ? target.hostname : host,
    port: target ? target.port : undefined,
    path: encodeOssPath(`/${objectKey}`),
    headers
  })
  if (res.statusCode === 404) return null
  if (res.statusCode < 200 || res.statusCode >= 300) {
    throw new Error(`OSS 读取失败 [HTTP ${res.statusCode}]: ${res.data}`)
  }
  return res.data
}

/**
 * 探测阿里云 OSS 对象元信息（HEAD 源站），用于识别是否覆盖已有历史安装包。
 * 返回 { exists: true, etag, contentLength } / { exists: false } / { exists: null, statusCode }（探测异常时由上层保守处理）。
 */
export async function headOssObject({ objectKey, accessKeyId, accessKeySecret, bucket, region, endpoint }) {
  const target = endpoint ? new URL(endpoint) : null
  const host = target ? target.host : `${bucket}.${region}.aliyuncs.com`
  const headers = createOssHeaders({ method: 'HEAD', bucket, objectKey, accessKeyId, accessKeySecret })
  const res = await makeHttpRequest({
    protocol: target ? target.protocol : 'https:',
    method: 'HEAD',
    hostname: target ? target.hostname : host,
    port: target ? target.port : undefined,
    path: encodeOssPath(`/${objectKey}`),
    headers
  })
  if (res.statusCode === 404) {
    return { exists: false, statusCode: 404, etag: '', contentLength: 0 }
  }
  if (res.statusCode >= 200 && res.statusCode < 300) {
    const rawEtag = String(res.headers?.etag || '').trim().replace(/^"|"$/g, '').toLowerCase()
    const rawLength = Number(res.headers?.['content-length'] || 0)
    return {
      exists: true,
      statusCode: res.statusCode,
      etag: rawEtag,
      contentLength: Number.isSafeInteger(rawLength) && rawLength >= 0 ? rawLength : 0
    }
  }
  return { exists: null, statusCode: res.statusCode, etag: '', contentLength: 0 }
}

const CATALOG_VERSION_REGEX = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * 比较两个目录插件版本号（支持点分数字段与 SemVer 预发布段）。
 * 返回 -1 (a < b) / 0 (a === b) / 1 (a > b)；任一方格式无法解析时返回 null。
 */
export function compareCatalogVersions(versionA, versionB) {
  const parse = (raw) => {
    if (typeof raw !== 'string') return null
    const match = raw.trim().match(CATALOG_VERSION_REGEX)
    if (!match) return null
    const core = match[1].split('.').map((seg) => Number.parseInt(seg, 10))
    if (core.some((n) => !Number.isSafeInteger(n))) return null
    const prerelease = match[2] ? match[2].split('.') : []
    return { core, prerelease }
  }
  const a = parse(versionA)
  const b = parse(versionB)
  if (!a || !b) return null

  const maxCore = Math.max(a.core.length, b.core.length)
  for (let i = 0; i < maxCore; i += 1) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }

  // 主版本段一致时：无预发布标签 > 有预发布标签
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1

  const maxPre = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < maxPre; i += 1) {
    if (i >= a.prerelease.length) return -1
    if (i >= b.prerelease.length) return 1
    const segA = a.prerelease[i]
    const segB = b.prerelease[i]
    if (segA === segB) continue
    const numA = /^\d+$/.test(segA)
    const numB = /^\d+$/.test(segB)
    if (numA && numB) {
      return Number.parseInt(segA, 10) < Number.parseInt(segB, 10) ? -1 : 1
    }
    if (numA !== numB) return numA ? -1 : 1
    return segA < segB ? -1 : 1
  }
  return 0
}

/**
 * 找出本次发布中版本号低于线上目录的插件（防旧分支/未同步工作区误回退线上目录）
 */
export function findVersionDowngrades(nextCatalog, previousCatalog) {
  if (!nextCatalog || !previousCatalog) return []
  const prevById = new Map()
  for (const item of catalogEntries(previousCatalog)) {
    const id = normalizeCatalogPluginId(item)
    if (id && typeof item?.version === 'string' && item.version.trim()) {
      prevById.set(id, item)
    }
  }
  const downgrades = []
  for (const item of catalogEntries(nextCatalog)) {
    const id = normalizeCatalogPluginId(item)
    if (!id || typeof item?.version !== 'string' || !item.version.trim()) continue
    const prev = prevById.get(id)
    if (!prev) continue
    const cmp = compareCatalogVersions(item.version, prev.version)
    if (cmp !== null && cmp < 0) {
      downgrades.push({
        id,
        previousVersion: String(prev.version).trim(),
        nextVersion: String(item.version).trim(),
        downloadUrl: String(item.downloadUrl || '')
      })
    }
  }
  return downgrades
}

function catalogEntries(catalog) {
  const list = catalog?.plugins || catalog?.list
  return Array.isArray(list) ? list : []
}

function normalizeCatalogPluginId(item) {
  return String(item?.id || item?.pluginId || '').trim().toLowerCase()
}

const SAFE_CATALOG_FILENAME_REGEX = /^[a-z0-9][a-z0-9._-]*\.json$/i

/**
 * 解析目标主目录文件名（支持显式指定，未指定时自动识别 catalog.json 或 native-catalog.json）
 */
export function resolveCatalogFileName(indexes = [], explicitCatalogFile = '') {
  const trimmed = String(explicitCatalogFile || '').trim()
  if (trimmed) {
    if (!SAFE_CATALOG_FILENAME_REGEX.test(trimmed)) {
      throw new Error(`非法的目录文件名（仅允许单层 .json 文件名）: ${trimmed}`)
    }
    return trimmed
  }
  const names = new Set(indexes.map((f) => f.relPath))
  if (names.has('catalog.json')) return 'catalog.json'
  if (names.has('native-catalog.json')) return 'native-catalog.json'
  return 'catalog.json'
}

/**
 * 按插件 ID 合并线上目录与本地增量目录：保留线上已有条目顺序，原地更新本次变更插件，新增条目追加在末尾
 */
export function mergeCatalogObjects(previousCatalog, nextCatalog) {
  if (!nextCatalog || typeof nextCatalog !== 'object') {
    throw new Error('合并目录失败：缺少有效的本地目录对象')
  }
  if (!previousCatalog || typeof previousCatalog !== 'object') {
    return nextCatalog
  }

  const mergedList = []
  const indexById = new Map()
  const upsert = (item) => {
    if (!item || typeof item !== 'object') return
    const id = normalizeCatalogPluginId(item)
    if (!id) return
    if (indexById.has(id)) {
      mergedList[indexById.get(id)] = item
    } else {
      indexById.set(id, mergedList.length)
      mergedList.push(item)
    }
  }

  for (const item of catalogEntries(previousCatalog)) upsert(item)
  for (const item of catalogEntries(nextCatalog)) upsert(item)

  return {
    ...previousCatalog,
    ...nextCatalog,
    total: mergedList.length,
    list: mergedList,
    plugins: mergedList
  }
}

/**
 * 找出「同一个下载地址、内容却变了」或「版本号回退到可能仍在 CDN 缓存中的历史地址」的安装包。
 * 安装包按带版本号的文件名强缓存 30 天，改了代码没升版本号或回退到历史版本时 CDN 仍可能返回旧包，
 * 客户端校验大小或 SHA-256 不通过就装不上，所以这些地址必须刷新。
 * 读不到上一版目录（previousCatalog 为 null）时无法判断，保守地全部刷新。
 */
export function findChangedPackageUrls(nextCatalog, previousCatalog, cdnBaseUrl) {
  const urls = catalogEntries(nextCatalog)
    .map((p) => ({
      id: normalizeCatalogPluginId(p),
      version: String(p?.version || '').trim(),
      url: String(p?.downloadUrl || ''),
      sha256: String(p?.sha256 || '')
    }))
    .filter((p) => p.url.startsWith(`${cdnBaseUrl}/`))
  if (!previousCatalog) return urls.map((p) => p.url)
  const beforeByUrl = new Map()
  const beforeById = new Map()
  for (const p of catalogEntries(previousCatalog)) {
    const url = String(p?.downloadUrl || '')
    const sha256 = String(p?.sha256 || '')
    const id = normalizeCatalogPluginId(p)
    const version = String(p?.version || '').trim()
    if (url) beforeByUrl.set(url, sha256)
    if (id) beforeById.set(id, { version, url, sha256 })
  }
  return urls
    .filter((p) => {
      if (beforeByUrl.has(p.url) && beforeByUrl.get(p.url) !== p.sha256) {
        return true
      }
      const prev = p.id ? beforeById.get(p.id) : null
      if (prev && compareCatalogVersions(p.version, prev.version) === -1) {
        return true
      }
      return false
    })
    .map((p) => p.url)
}

/**
 * 找出「下载地址与线上目录相同、SHA-256 却不同」的安装包（同版本号改内容）。
 * 安装包地址带版本号并按 immutable 强缓存，客户端按目录里的大小与 SHA-256 校验；
 * 同地址换内容会让目录与安装包在发布中途或 CDN 边缘节点上对不上，导致整批插件装不上，
 * 所以默认禁止，改了内容必须升版本号。
 */
export function findImmutablePackageOverwrites(nextCatalog, previousCatalog) {
  if (!nextCatalog || !previousCatalog) return []
  const beforeByUrl = new Map()
  for (const p of catalogEntries(previousCatalog)) {
    const url = String(p?.downloadUrl || '').trim()
    const sha256 = String(p?.sha256 || '').trim().toLowerCase()
    if (url && sha256) beforeByUrl.set(url, sha256)
  }
  const overwrites = []
  for (const p of catalogEntries(nextCatalog)) {
    const url = String(p?.downloadUrl || '').trim()
    const sha256 = String(p?.sha256 || '').trim().toLowerCase()
    const previousSha256 = beforeByUrl.get(url)
    if (url && sha256 && previousSha256 && previousSha256 !== sha256) {
      overwrites.push({
        id: normalizeCatalogPluginId(p),
        version: String(p?.version || '').trim(),
        downloadUrl: url,
        previousSha256,
        nextSha256: sha256
      })
    }
  }
  return overwrites
}

/**
 * 阿里云 RPC 接口要求的百分号编码（RFC 3986，空格编为 %20，! ' ( ) * 也要编码）
 */
export function aliyunPercentEncode(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  )
}

/**
 * 生成阿里云 RPC 风格接口（如 CDN）的签名查询串（SignatureVersion 1.0，HMAC-SHA1）
 */
export function signAliyunRpcQuery(params, accessKeySecret, method = 'GET') {
  const canonical = Object.keys(params)
    .sort()
    .map((k) => `${aliyunPercentEncode(k)}=${aliyunPercentEncode(params[k])}`)
    .join('&')
  const stringToSign = `${method}&${aliyunPercentEncode('/')}&${aliyunPercentEncode(canonical)}`
  const signature = crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign)
    .digest('base64')
  return `${canonical}&Signature=${aliyunPercentEncode(signature)}`
}

/**
 * 刷新阿里云 CDN 上指定文件的缓存（RefreshObjectCaches）
 */
export async function refreshAliyunCdnCache({
  accessKeyId,
  accessKeySecret,
  urls = [],
  endpoint,
  dryRun = false
}) {
  if (urls.length === 0) return { success: true, skipped: true }
  if (dryRun) {
    for (const url of urls) {
      console.log(`   [CDN 仿真刷新] ${url}`)
    }
    return { success: true, simulated: true }
  }

  const params = {
    Action: 'RefreshObjectCaches',
    Version: '2018-05-10',
    Format: 'JSON',
    AccessKeyId: accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    SignatureVersion: '1.0',
    SignatureNonce: crypto.randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    ObjectPath: urls.join('\n'),
    ObjectType: 'File'
  }
  const target = new URL(endpoint || 'https://cdn.aliyuncs.com')
  const res = await makeHttpRequest({
    protocol: target.protocol,
    method: 'GET',
    hostname: target.hostname,
    port: target.port || undefined,
    path: `/?${signAliyunRpcQuery(params, accessKeySecret)}`
  })

  let body = null
  try {
    body = JSON.parse(res.data)
  } catch {
    // 非 JSON 响应按失败处理
  }
  if (res.statusCode < 200 || res.statusCode >= 300 || !body || body.Code) {
    const reason = body?.Message || body?.Code || res.data || `HTTP ${res.statusCode}`
    throw new Error(`阿里云 CDN 缓存刷新失败 [HTTP ${res.statusCode}]: ${reason}`)
  }
  return { success: true, refreshTaskId: body.RefreshTaskId || null }
}

/**
 * 插件目录文件（catalog.json / plugins.json）必须最后上传，避免目录先引用到还没上传的安装包
 */
function isIndexFile(relPath) {
  return relPath.toLowerCase().endsWith('.json')
}

/**
 * 零依赖解析 ZIP 中央目录，用于部署前快速抽检安装包内容（不落盘解压）。
 * 非合法 ZIP 返回 { valid: false, entries: Map }。
 */
export function inspectZipEntries(zipBuffer) {
  const entries = new Map()
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    return { valid: false, entries }
  }
  let eocdOffset = -1
  const minOffset = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    return { valid: false, entries }
  }
  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10)
  let cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  for (let i = 0; i < totalEntries; i++) {
    if (cdOffset + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cdOffset) !== 0x02014b50) {
      return { valid: false, entries }
    }
    const compressionMethod = zipBuffer.readUInt16LE(cdOffset + 10)
    const compressedSize = zipBuffer.readUInt32LE(cdOffset + 20)
    const nameLen = zipBuffer.readUInt16LE(cdOffset + 28)
    const extraLen = zipBuffer.readUInt16LE(cdOffset + 30)
    const commentLen = zipBuffer.readUInt16LE(cdOffset + 32)
    const localHeaderOffset = zipBuffer.readUInt32LE(cdOffset + 42)
    if (cdOffset + 46 + nameLen > zipBuffer.length) {
      return { valid: false, entries }
    }
    const name = zipBuffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8').replaceAll('\\', '/')
    entries.set(name, { name, compressionMethod, compressedSize, localHeaderOffset })
    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return { valid: true, entries }
}

function readZipEntryUtf8(zipBuffer, meta) {
  if (!meta || meta.localHeaderOffset + 30 > zipBuffer.length) return null
  if (zipBuffer.readUInt32LE(meta.localHeaderOffset) !== 0x04034b50) return null
  const localNameLen = zipBuffer.readUInt16LE(meta.localHeaderOffset + 26)
  const localExtraLen = zipBuffer.readUInt16LE(meta.localHeaderOffset + 28)
  const dataStart = meta.localHeaderOffset + 30 + localNameLen + localExtraLen
  if (dataStart + meta.compressedSize > zipBuffer.length) return null
  const slice = zipBuffer.subarray(dataStart, dataStart + meta.compressedSize)
  if (meta.compressionMethod === 0) return slice.toString('utf8')
  if (meta.compressionMethod === 8) return zlib.inflateRawSync(slice).toString('utf8')
  return null
}

/**
 * 部署前终极通道防混与防空壳预检（零上传拦截，演练与正式模式均强制执行）：
 * 1. 公开目录（catalog.json / plugins.json）：严禁混入声明原生组件的活跃插件或含原生声明/签名/DLL 的安装包；
 * 2. 原生目录（native-catalog.json）：活跃插件必须声明原生组件，且对应本地待上传 ZIP 必须包含
 *    native-trust.json、native-trust.sig 以及清单声明的全部主 DLL 与 payload 二进制，彻底封死空壳包上传。
 */
export function validateDeployCatalogChannel({ catalog, catalogFile, packages = [], cdnBaseUrl, prefix = '' }) {
  const isNativeCatalog = catalogFile === 'native-catalog.json'
  const isPublicCatalog = catalogFile === 'catalog.json' || catalogFile === 'plugins.json'
  if (!isNativeCatalog && !isPublicCatalog) return

  const cleanPrefix = normalizePrefix(prefix)
  const localZipByUrl = new Map()
  for (const file of packages) {
    if (!file.relPath.toLowerCase().endsWith('.zip')) continue
    const objectKey = cleanPrefix ? `${cleanPrefix}/${file.relPath}` : file.relPath
    localZipByUrl.set(`${cdnBaseUrl}/${objectKey}`, file)
  }

  const readFileBuffer = (file) => (Buffer.isBuffer(file.buffer) ? file.buffer : fs.readFileSync(file.fullPath))
  const entries = catalog ? catalogEntries(catalog) : []

  if (isPublicCatalog) {
    const violations = []
    for (const item of entries) {
      if (!item || typeof item !== 'object' || item.revoked === true) continue
      if (isNativePluginManifest(item)) {
        violations.push(`目录条目 ${item.id || item.pluginId || '<unknown>'} 声明了原生组件（nativeComponents / dllloader）`)
      }
    }
    for (const file of packages) {
      if (!file.relPath.toLowerCase().endsWith('.zip')) continue
      const buf = readFileBuffer(file)
      const inspected = inspectZipEntries(buf)
      if (!inspected.valid) continue
      const names = [...inspected.entries.keys()]
      if (names.includes('native-trust.json') || names.includes('native-trust.sig')) {
        violations.push(`安装包 ${file.relPath} 包含原生信任签名文件，不能走公开声明式目录`)
      }
      if (inspected.entries.has('plugin.json')) {
        try {
          const manifestText = readZipEntryUtf8(buf, inspected.entries.get('plugin.json'))
          const manifest = manifestText ? JSON.parse(manifestText) : null
          if (manifest && manifest.revoked !== true && isNativePluginManifest(manifest)) {
            violations.push(`安装包 ${file.relPath} 内的 plugin.json 声明了原生组件，禁止上传至公开目录 ${catalogFile}`)
          }
        } catch (err) {
          violations.push(`安装包 ${file.relPath} 内的 plugin.json 解析失败: ${err.message}`)
        }
      }
    }
    if (violations.length > 0) {
      throw new Error(
        `公开目录 ${catalogFile} 渠道安全校验失败，已中止且未上传任何文件（原生插件须走原生签名通道发布至 native-catalog.json）：\n  - ${violations.join('\n  - ')}`
      )
    }
    return
  }

  // 原生目录 native-catalog.json 强制校验：禁止纯声明式插件混入，且待上传 ZIP 必须包含签名与全部声明二进制
  const violations = []
  for (const item of entries) {
    if (!item || typeof item !== 'object' || item.revoked === true) continue
    const id = item.id || item.pluginId || '<unknown>'
    if (!isNativePluginManifest(item)) {
      violations.push(`目录条目 ${id} 未声明 nativeComponents 或 dllloader，禁止将纯声明式插件写入 native-catalog.json`)
      continue
    }
    const downloadUrl = String(item.downloadUrl || '').trim()
    const zipFile = downloadUrl ? localZipByUrl.get(downloadUrl) : null
    if (!zipFile) continue

    const buf = readFileBuffer(zipFile)
    const inspected = inspectZipEntries(buf)
    if (!inspected.valid) {
      violations.push(`原生安装包 ${zipFile.relPath} 不是有效的 ZIP 压缩包，拒绝上传`)
      continue
    }
    if (!inspected.entries.has('native-trust.json') || !inspected.entries.has('native-trust.sig')) {
      violations.push(`原生安装包 ${zipFile.relPath} 缺少 native-trust.json 或 native-trust.sig 信任签名文件，拒绝上传空壳包`)
    }
    const requiredPaths = new Set()
    if (typeof item.dllloader === 'string' && item.dllloader.trim()) {
      requiredPaths.add(item.dllloader.trim().replaceAll('\\', '/'))
    }
    if (Array.isArray(item.nativeComponents)) {
      for (const comp of item.nativeComponents) {
        if (typeof comp?.entry === 'string' && comp.entry.trim()) {
          requiredPaths.add(comp.entry.trim().replaceAll('\\', '/'))
        }
        if (Array.isArray(comp?.payloadFiles)) {
          for (const pf of comp.payloadFiles) {
            if (typeof pf?.entry === 'string' && pf.entry.trim()) {
              requiredPaths.add(pf.entry.trim().replaceAll('\\', '/'))
            }
          }
        }
      }
    }
    for (const reqPath of requiredPaths) {
      if (!inspected.entries.has(reqPath)) {
        violations.push(`原生安装包 ${zipFile.relPath} 缺少声明的原生二进制文件 ${reqPath}，拒绝上传空壳包`)
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `原生目录 ${catalogFile} 防空壳安全校验失败，已中止且未上传任何文件：\n  - ${violations.join('\n  - ')}`
    )
  }
}

/**
 * 核心部署流程
 */
export async function deployPluginsStorage(options = {}) {
  const distDir = path.resolve(options.dir || path.join(rootDir, 'dist/plugins'))
  const dryRun = !!options.dryRun
  const mergeRemoteCatalog = !!options.mergeRemoteCatalog
  const replaceCatalog = !!options.replaceCatalog
  const allowDowngrade = !!options.allowDowngrade
  const allowOverwrite = !!options.allowOverwrite
  const cdnBaseUrl = (options.cdnBaseUrl || process.env.CDN_BASE_URL || DEFAULT_CDN_BASE_URL).replace(/\/$/, '')
  const prefix = normalizePrefix(options.ossPrefix ?? process.env.OSS_PREFIX ?? DEFAULT_OSS_PREFIX)

  if (mergeRemoteCatalog && replaceCatalog) {
    throw new Error('--merge-catalog 与 --replace-catalog 互斥，不能同时指定')
  }

  console.log('☁️  开始上传插件发布产物到阿里云 OSS')
  console.log(`📂 本地产物目录: ${distDir}`)
  console.log(`🚀 运行模式: ${dryRun ? '演练模式 (--dry-run)' : '正式上传'}`)

  if (!fs.existsSync(distDir)) {
    throw new Error(`发布产物目录不存在: ${distDir}`)
  }

  const files = collectReleaseFiles(distDir)
  if (files.length === 0) {
    console.warn(`⚠️ 目录 ${distDir} 为空，没有可上传的文件！`)
    return { success: true, uploadedCount: 0 }
  }

  const ossConfig = {
    accessKeyId: options.ossAccessKeyId || process.env.OSS_ACCESS_KEY_ID || (dryRun ? 'simulated_oss_key' : null),
    accessKeySecret: options.ossAccessKeySecret || process.env.OSS_ACCESS_KEY_SECRET || (dryRun ? 'simulated_oss_secret' : null),
    bucket: options.ossBucket || process.env.OSS_BUCKET || DEFAULT_OSS_BUCKET || (dryRun ? 'example-oss-bucket' : ''),
    region: options.ossRegion || process.env.OSS_REGION || DEFAULT_OSS_REGION || (dryRun ? 'oss-cn-hangzhou' : ''),
    endpoint: options.ossEndpoint
  }
  if (!ossConfig.accessKeyId || !ossConfig.accessKeySecret) {
    throw new Error('缺少阿里云 OSS 凭证 (OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET)，已停止上传。仅想演练请加 --dry-run')
  }
  if (!dryRun && (!/^[\x21-\x7E]+$/.test(ossConfig.accessKeyId) || !/^[\x21-\x7E]+$/.test(ossConfig.accessKeySecret))) {
    throw new Error('阿里云 OSS 凭证包含非法字符或未替换的占位文本，请检查 .env.local 或环境变量 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET')
  }
  if (!ossConfig.bucket || (!ossConfig.region && !ossConfig.endpoint)) {
    throw new Error('缺少阿里云 OSS 存储桶配置 (OSS_BUCKET / OSS_REGION)，已停止上传。仅想演练请加 --dry-run')
  }

  const cdnConfig = {
    accessKeyId: options.cdnAccessKeyId || process.env.CDN_ACCESS_KEY_ID || ossConfig.accessKeyId,
    accessKeySecret: options.cdnAccessKeySecret || process.env.CDN_ACCESS_KEY_SECRET || ossConfig.accessKeySecret
  }
  const packages = files.filter((f) => !isIndexFile(f.relPath))
  const indexes = files.filter((f) => isIndexFile(f.relPath))
  const catalogFile = resolveCatalogFileName(indexes, options.catalogFile)
  const catalogObjectKey = prefix ? `${prefix}/${catalogFile}` : catalogFile

  // 上传前先从源站读出线上正在用的目录，用来判断哪些安装包内容变了，并支撑增量目录合并与防误覆盖检查
  let previousCatalog
  if (options.previousCatalog !== undefined) {
    previousCatalog = options.previousCatalog
  } else if (dryRun) {
    previousCatalog = null
  } else {
    try {
      const raw = await readOssObject({ ...ossConfig, objectKey: catalogObjectKey })
      previousCatalog = raw ? JSON.parse(raw) : null
    } catch (err) {
      if (mergeRemoteCatalog || (!replaceCatalog && catalogFile === 'native-catalog.json')) {
        throw new Error(`读取线上 ${catalogObjectKey} 失败，已中止上传以防误覆盖线上目录: ${err.message}`)
      }
      console.warn(`⚠️ 读取线上插件目录（${catalogObjectKey}）失败，将刷新全部安装包的 CDN 缓存: ${err.message}`)
      previousCatalog = null
    }
  }
  const nextCatalogFile = indexes.find((f) => f.relPath === catalogFile)
  const nextCatalog = nextCatalogFile ? JSON.parse(fs.readFileSync(nextCatalogFile.fullPath, 'utf8')) : null

  // 渠道防混与防空壳终极预检（演练与正式模式均强制执行，任一不通过零上传）
  validateDeployCatalogChannel({
    catalog: nextCatalog,
    catalogFile,
    packages,
    cdnBaseUrl,
    prefix
  })

  // 防误覆盖保护：上传 native-catalog.json 且线上存在更多插件时，禁止在未显式声明合并或替换的情况下直接整份覆盖
  if (!mergeRemoteCatalog && !replaceCatalog && catalogFile === 'native-catalog.json' && previousCatalog && nextCatalog) {
    const nextIds = new Set(catalogEntries(nextCatalog).map(normalizeCatalogPluginId).filter(Boolean))
    const missingIds = catalogEntries(previousCatalog)
      .map(normalizeCatalogPluginId)
      .filter((id) => id && !nextIds.has(id))
    if (missingIds.length > 0) {
      throw new Error(
        `拒绝整份覆盖线上 ${catalogFile}：本地目录缺少线上已有的 ${missingIds.length} 个插件（${missingIds.join(', ')}）。` +
        '单插件增量发布请使用 --merge-catalog，确需全量替换请显式使用 --replace-catalog'
      )
    }
  }

  // 防版本回退保护：线上已存在更高版本号时，禁止在未显式声明 --allow-downgrade 的情况下回退覆盖
  const versionDowngrades = findVersionDowngrades(nextCatalog, previousCatalog)
  if (versionDowngrades.length > 0) {
    const summary = versionDowngrades
      .map((d) => `${d.id} (${d.previousVersion} -> ${d.nextVersion})`)
      .join(', ')
    if (!allowDowngrade) {
      throw new Error(
        `拒绝回退线上 ${catalogFile} 中的 ${versionDowngrades.length} 个插件版本：${summary}。` +
        '请先同步最新源码后重新构建发布；确需回滚版本请显式使用 --allow-downgrade'
      )
    }
    console.warn(`⚠️ 已启用 --allow-downgrade，允许回退 ${versionDowngrades.length} 个插件版本并强制刷新对应 CDN 缓存: ${summary}`)
  }

  let effectiveCatalog = nextCatalog
  let mergedCatalogBuffer = null
  let catalogMerged = false
  if (mergeRemoteCatalog && previousCatalog && nextCatalog) {
    effectiveCatalog = mergeCatalogObjects(previousCatalog, nextCatalog)
    mergedCatalogBuffer = Buffer.from(`${JSON.stringify(effectiveCatalog, null, 2)}\n`, 'utf8')
    catalogMerged = true
    console.log(`🔀 已将本次 ${catalogEntries(nextCatalog).length} 条插件记录增量合并至线上 ${catalogFile}（合并后共 ${catalogEntries(effectiveCatalog).length} 条）`)
  }

  const changedPackageUrlSet = new Set(findChangedPackageUrls(nextCatalog, previousCatalog, cdnBaseUrl))
  // --allow-downgrade 已显式放行的回滚地址，允许重新上传历史版本包
  const downgradeUrls = new Set(allowDowngrade ? versionDowngrades.map((d) => d.downloadUrl) : [])

  // 安装包不可变保护（上传前预检，任何一项不通过都零上传）：
  // 1. 目录层面：同一下载地址 SHA-256 变了；2. 源站层面：OSS 上已有同名 .zip 且字节不同（覆盖目录未记录的残留包，或目录与包已经对不上）
  const catalogOverwrites = findImmutablePackageOverwrites(nextCatalog, previousCatalog)
    .filter((o) => !downgradeUrls.has(o.downloadUrl))
  const flaggedUrls = new Set(catalogOverwrites.map((o) => o.downloadUrl))
  const overwriteProblems = catalogOverwrites
    .map((o) => `${o.id}@${o.version} 目录 SHA-256 ${o.previousSha256.slice(0, 8)}… -> ${o.nextSha256.slice(0, 8)}…`)
  // 源站已有且字节完全相同的安装包不再上传（全量发布时绝大多数包没变，带禁止覆盖头重传会被 OSS 拒绝）
  const identicalPackageKeys = new Set()
  if (!dryRun) {
    for (const file of packages) {
      if (!file.relPath.toLowerCase().endsWith('.zip')) continue
      const objectKey = prefix ? `${prefix}/${file.relPath}` : file.relPath
      const cdnUrl = `${cdnBaseUrl}/${objectKey}`
      let existing
      try {
        existing = await headOssObject({ ...ossConfig, objectKey })
      } catch (err) {
        existing = { exists: null, statusCode: 0, error: err.message }
      }
      if (existing.exists === false) continue
      if (existing.exists === null) {
        // 无法确认线上同名包是否会被换掉：未显式放行时中止，放行时保守刷新
        if (!allowOverwrite) {
          throw new Error(
            `探测 OSS 源站对象 ${objectKey} 失败（${existing.error || `HTTP ${existing.statusCode}`}），无法确认是否会覆盖线上安装包，已中止且未上传任何文件`
          )
        }
        console.warn(`⚠️ 探测 OSS 源站对象 ${objectKey} 失败，已启用 --allow-overwrite，上传后将保守刷新其 CDN 缓存`)
        changedPackageUrlSet.add(cdnUrl)
        continue
      }
      const fileBuffer = Buffer.isBuffer(file.buffer) ? file.buffer : fs.readFileSync(file.fullPath)
      const isStandardMd5Etag = /^[a-f0-9]{32}$/.test(existing.etag)
      let differs
      if (isStandardMd5Etag) {
        differs = existing.etag !== crypto.createHash('md5').update(fileBuffer).digest('hex')
      } else if (existing.contentLength !== fileBuffer.length) {
        differs = true
      } else {
        // 分片上传的 ETag 不是 MD5，大小一致时无法判断内容：未显式放行时中止，放行时覆盖并保守刷新
        if (!allowOverwrite) {
          throw new Error(
            `OSS 源站对象 ${objectKey} 的 ETag 不是 MD5，无法确认内容是否相同，已中止且未上传任何文件；确认要覆盖请显式使用 --allow-overwrite`
          )
        }
        console.warn(`⚠️ OSS 源站对象 ${objectKey} 的 ETag 不是 MD5，已启用 --allow-overwrite，覆盖后将保守刷新其 CDN 缓存`)
        changedPackageUrlSet.add(cdnUrl)
        continue
      }
      if (!differs) {
        identicalPackageKeys.add(objectKey)
        continue
      }
      changedPackageUrlSet.add(cdnUrl)
      if (!downgradeUrls.has(cdnUrl) && !flaggedUrls.has(cdnUrl)) {
        flaggedUrls.add(cdnUrl)
        overwriteProblems.push(`${objectKey} 源站已有不同内容的同名安装包`)
      }
    }
  }
  if (overwriteProblems.length > 0) {
    if (!allowOverwrite) {
      throw new Error(
        `拒绝覆盖 ${overwriteProblems.length} 个已发布的安装包（同版本号换内容会让目录与安装包对不上、客户端校验失败）：` +
        `${overwriteProblems.join('；')}。改了内容请升版本号后重新构建；确需原地修复请显式使用 --allow-overwrite`
      )
    }
    console.warn(`⚠️ 已启用 --allow-overwrite，允许覆盖 ${overwriteProblems.length} 个已发布安装包并强制刷新其 CDN 缓存: ${overwriteProblems.join('；')}`)
  }

  // 顺序：安装包与图标 → 刷新内容变了的安装包 → 插件目录 → 刷新插件目录
  console.log(`\n📤 上传到 OSS 存储桶 ${ossConfig.bucket} (${ossConfig.region})，目录 ${prefix || '/'}，共 ${files.length} 个文件`)
  for (const file of packages) {
    const objectKey = prefix ? `${prefix}/${file.relPath}` : file.relPath
    if (identicalPackageKeys.has(objectKey)) {
      console.log(`   ⏭️  源站已有相同内容，跳过: ${objectKey}`)
      continue
    }
    // .zip 安装包默认带禁止覆盖头；只有显式 --allow-overwrite（或 --allow-downgrade 放行的回滚地址）才允许覆盖
    const objectUrl = `${cdnBaseUrl}/${objectKey}`
    const forbidOverwrite = file.relPath.toLowerCase().endsWith('.zip') && !allowOverwrite && !downgradeUrls.has(objectUrl)
    await uploadToOss({ file, ...ossConfig, prefix, dryRun, forbidOverwrite })
  }

  const changedPackageUrls = [...changedPackageUrlSet]

  // 安装包已经传上源站，之后无论 CDN 刷新是否成功都必须把目录传上去，保证源站上目录与安装包一致；
  // 刷新失败在目录上传完成后再报错，让流水线标红并提示手动补刷
  const refreshTaskIds = []
  let packageRefreshError = null
  if (changedPackageUrls.length > 0) {
    console.log(`\n🔄 刷新内容有变化的安装包缓存（${changedPackageUrls.length} 个${previousCatalog ? '' : '，读不到上一版目录，全部刷新'}）`)
    try {
      // 阿里云单次最多提交 100 个地址
      for (let i = 0; i < changedPackageUrls.length; i += 100) {
        const r = await refreshAliyunCdnCache({ ...cdnConfig, urls: changedPackageUrls.slice(i, i + 100), endpoint: options.cdnEndpoint, dryRun })
        if (r.refreshTaskId) refreshTaskIds.push(r.refreshTaskId)
      }
    } catch (err) {
      packageRefreshError = err
      console.error(`❌ 安装包 CDN 缓存刷新失败，继续上传插件目录以保持源站一致: ${err.message}`)
    }
  }

  for (const file of indexes) {
    const uploadFile = mergedCatalogBuffer && file.relPath === catalogFile
      ? { ...file, buffer: mergedCatalogBuffer, size: mergedCatalogBuffer.length }
      : file
    try {
      await uploadToOss({ file: uploadFile, ...ossConfig, prefix, dryRun })
    } catch (err) {
      throw new Error(
        `插件目录 ${file.relPath} 上传失败，安装包已上传但目录未更新，线上目录与安装包可能对不上，请立即重试本次发布: ${err.message}`,
        { cause: err }
      )
    }
  }
  console.log('✅ OSS 上传完成')

  const indexUrls = indexes.map((f) => `${cdnBaseUrl}/${prefix ? prefix + '/' : ''}${f.relPath}`)
  console.log(`\n🔄 刷新阿里云 CDN 上的插件目录缓存（${indexUrls.length} 个文件）`)
  const refresh = await refreshAliyunCdnCache({
    ...cdnConfig,
    urls: indexUrls,
    endpoint: options.cdnEndpoint,
    dryRun
  })
  if (refresh.refreshTaskId) refreshTaskIds.push(refresh.refreshTaskId)
  if (packageRefreshError) {
    throw new Error(
      `插件目录已更新，但 ${changedPackageUrls.length} 个安装包的 CDN 缓存刷新失败，请手动刷新：${changedPackageUrls.join(', ')}（${packageRefreshError.message}）`,
      { cause: packageRefreshError }
    )
  }
  console.log(`✅ CDN 刷新已提交${refreshTaskIds.length ? `，任务 ID: ${refreshTaskIds.join(', ')}` : ''}`)
  const refreshUrls = [...changedPackageUrls, ...indexUrls]
  const ordered = [...packages, ...indexes]

  return {
    success: true,
    filesCount: files.length,
    catalogFile,
    catalogMerged,
    mergedCatalog: effectiveCatalog,
    uploadedKeys: ordered
      .map((f) => (prefix ? `${prefix}/${f.relPath}` : f.relPath))
      .filter((key) => !identicalPackageKeys.has(key)),
    skippedIdenticalKeys: [...identicalPackageKeys],
    refreshedUrls: refreshUrls,
    changedPackageUrls,
    dryRun
  }
}

async function runCli() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`
用法:
  node scripts/deploy-plugins-storage.mjs [选项]

选项:
  --dir <path>           待上传的产物目录 (默认: dist/plugins)
  --catalog-file <name>  主目录文件名 (默认自动探测 catalog.json 或 native-catalog.json)
  --merge-catalog        增量合并线上目录后再上传（适用于 --plugins 单插件原生发布）
  --replace-catalog      显式允许整份替换线上 native-catalog.json（与 --merge-catalog 互斥）
  --allow-downgrade      显式允许回退线上已有插件版本号（并自动刷新对应历史包 CDN 缓存）
  --allow-overwrite      显式允许同版本号覆盖已发布的安装包（仅用于紧急原地修复，并强制刷新其 CDN 缓存）
  --cdn-base-url <url>   CDN 域名 (默认: ${DEFAULT_CDN_BASE_URL})
  --oss-prefix <dir>     OSS 目录 (默认: ${DEFAULT_OSS_PREFIX})
  --dry-run              演练模式，只打印计划，不发起任何网络请求
  --help, -h             显示帮助信息

环境变量:
  OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET  阿里云 OSS 凭证（必填）
  OSS_BUCKET, OSS_REGION                    阿里云 OSS 存储桶与地域（正式上传必填），OSS_PREFIX
  CDN_ACCESS_KEY_ID, CDN_ACCESS_KEY_SECRET  阿里云 CDN 刷新凭证（不填则沿用 OSS 凭证）
    `.trim())
    process.exit(0)
  }

  function getArg(flag, fallback) {
    const idx = args.indexOf(flag)
    if (idx !== -1 && idx + 1 < args.length) return args[idx + 1]
    return fallback
  }

  await deployPluginsStorage({
    dir: getArg('--dir', path.join(rootDir, 'dist/plugins')),
    catalogFile: getArg('--catalog-file', ''),
    mergeRemoteCatalog: args.includes('--merge-catalog'),
    replaceCatalog: args.includes('--replace-catalog'),
    allowDowngrade: args.includes('--allow-downgrade'),
    allowOverwrite: args.includes('--allow-overwrite'),
    cdnBaseUrl: getArg('--cdn-base-url', process.env.CDN_BASE_URL || DEFAULT_CDN_BASE_URL),
    ossPrefix: getArg('--oss-prefix', process.env.OSS_PREFIX ?? DEFAULT_OSS_PREFIX),
    dryRun: args.includes('--dry-run')
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  runCli().catch(err => {
    console.error('部署执行异常:', err)
    process.exit(1)
  })
}
