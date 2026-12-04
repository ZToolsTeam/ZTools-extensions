import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as batchImage from '../dist/index.js'

setRuntimeLocale('zh-CN')
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeImageHost() {
  const calls = []
  const host = {
    filesystem_file_exists: async () => ({ success: true, exists: false }),
    tool_image_inspect: async (params) => {
      calls.push({ method: 'tool_image_inspect', params })
      return {
        success: true,
        data: {
          items: [
            {
              displayName: 'photo.jpg',
              format: 'jpeg',
              width: 4032,
              height: 3024,
              sizeBytes: 1850000,
              colorSpace: 'sRGB',
              hasAlpha: false,
              hasExif: true,
              exif: { Make: 'Canon', GPSLatitude: '31.2304', DateTimeOriginal: '2026:10:01 10:00:00' }
            }
          ]
        }
      }
    },
    tool_image_process: async (params) => {
      calls.push({ method: 'tool_image_process', params })
      return {
        success: true,
        data: {
          taskId: params.taskId,
          outputBytes: 185000,
          width: params.width || 1920,
          height: params.height || 1080,
          format: params.format || 'jpeg',
          exifStripped: Boolean(params.stripExif),
          ...(params.toBase64 ? { base64DataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' } : {})
        }
      }
    },
    tool_document_pdf_transform: async (params) => {
      calls.push({ method: 'tool_document_pdf_transform', params })
      return {
        success: true,
        data: {
          taskId: params.taskId,
          outputBytes: 512000,
          pageCount: params.inputs.length,
          outputFiles: [params.output.path]
        }
      }
    },
    tool_runtime_ensure: async (params) => {
      calls.push({ method: 'tool_runtime_ensure', params })
      return { success: true, data: { primitiveId: params.primitiveId, status: 'ready', provisioned: true } }
    },
    tool_task_cancel: async (params) => {
      calls.push({ method: 'tool_task_cancel', params })
      return { success: true, data: { taskId: params.taskId, cancelled: true } }
    }
  }
  return { host, calls }
}

test('batch-image: 清单与源码彻底去 DLL 化，声明 image.* 与 document.pdf.transform 原语且一期仅 Windows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['image.inspect', 'image.process', 'document.pdf.transform'])
  assert.equal(manifest.minAppVersion, '1.3.0.4')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  for (const perm of ['media.read', 'media.process', 'fs', 'dialog', 'clipboard']) {
    assert.ok(manifest.permissions.includes(perm))
  }
  const logicSrc = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSrc.includes('dllplugin_call'), false)
  assert.equal(logicSrc.includes('BatchImagePlugin'), false)
})

test('batch-image: 单图深度检查（合并自 image-tool）、真实 stripExif、转 Base64 与生成 ICO', async () => {
  const { host, calls } = makeImageHost()
  const photo = { path: 'D:\\Photos\\photo.jpg', sizeBytes: 1850000 }

  // 1. 单图深度检查（含尺寸、色彩空间、EXIF/GPS 标签）
  const inspected = await batchImage.inspectImageMetadata(photo.path, host)
  assert.equal(inspected.ok, true)
  assert.equal(inspected.metadata.width, 4032)
  assert.equal(inspected.metadata.colorSpace, 'sRGB')
  assert.equal(inspected.metadata.hasExif, true)
  assert.equal(inspected.metadata.exif.GPSLatitude, '31.2304')

  // 2. 一键抹除隐私 EXIF（真实断言 tool_image_process 传入 stripExif: true 且返回 exifStripped: true）
  const stripped = await batchImage.stripImageExif(photo, host)
  assert.equal(stripped.status, 'done')
  assert.equal(stripped.exifStripped, true)
  const stripCall = calls.find((c) => c.method === 'tool_image_process')
  assert.equal(stripCall.params.stripExif, true)
  assert.equal(stripCall.params.overwrite, false)

  // 3. 转 Base64 Data URL
  const b64 = await batchImage.convertImageToBase64(photo, host)
  assert.equal(b64.ok, true)
  assert.match(b64.dataUrl, /^data:image\/jpeg;base64,/)
  const b64Call = calls.filter((c) => c.method === 'tool_image_process')[1]
  assert.equal(b64Call.params.toBase64, true)

  // 4. 生成 ICO / Favicon
  const ico = await batchImage.generateImageIco(photo, host)
  assert.equal(ico.status, 'done')
  const icoCall = calls.filter((c) => c.method === 'tool_image_process')[2]
  assert.equal(icoCall.params.format, 'ico')
  assert.equal(icoCall.params.width, 256)
  assert.equal(icoCall.params.height, 256)
})

test('batch-image: 多图批量处理与真实嵌图合并 PDF（调用 tool_document_pdf_transform images-to-pdf）', async () => {
  const { host, calls } = makeImageHost()
  const files = [
    { id: '1', name: 'a.png', path: 'D:\\Pics\\a.png', parentDir: 'D:\\Pics', extension: '.png', sizeBytes: 500000 },
    { id: '2', name: 'b.webp', path: 'D:\\Pics\\b.webp', parentDir: 'D:\\Pics', extension: '.webp', sizeBytes: 600000 }
  ]

  const outcomes = await batchImage.processImageBatch(
    files,
    { outputFormat: 'jpeg', qualityTier: 'q70', resizePreset: 'max1280', stripExif: true, rotate: 90, flip: 'horizontal' },
    {},
    host
  )
  assert.equal(outcomes.size, 2)
  const procCalls = calls.filter((c) => c.method === 'tool_image_process')
  assert.equal(procCalls.length, 2)
  assert.equal(procCalls[0].params.stripExif, true)
  assert.equal(procCalls[0].params.rotate, 90)
  assert.equal(procCalls[0].params.flip, 'horizontal')
  assert.equal(procCalls[0].params.width, 1280)

  // 真实嵌图合 PDF（根除历史仅写文件名的假实现）
  const pdfRes = await batchImage.mergeImagesToPdf(files, { outputPath: 'D:\\Pics\\album.pdf' }, host)
  assert.equal(pdfRes.ok, true)
  assert.equal(pdfRes.pageCount, 2)
  assert.equal(pdfRes.outputBytes, 512000)
  const pdfCall = calls.find((c) => c.method === 'tool_document_pdf_transform')
  assert.equal(pdfCall.params.operation, 'images-to-pdf')
  assert.deepEqual(pdfCall.params.inputs, [{ path: 'D:\\Pics\\a.png' }, { path: 'D:\\Pics\\b.webp' }])
  assert.deepEqual(pdfCall.params.output, { path: 'D:\\Pics\\album.pdf' })
})

test('batch-image: PERMISSION_DENIED 立即短路停止探测，未授权父目录跳过预探测，自定义输出目录正常避让重名', async () => {
  // 1. PERMISSION_DENIED 短路同目录所有后续探测
  const deniedExistsCalls = []
  const deniedHost = {
    filesystem_file_exists: async (params) => {
      deniedExistsCalls.push(params.path)
      return { success: false, errorCode: 'PERMISSION_DENIED', error: 'Path is not authorized' }
    },
    tool_image_process: async (params) => ({
      success: true,
      data: { taskId: params.taskId, outputBytes: 1000, width: 100, height: 100, format: 'jpeg', exifStripped: true }
    })
  }
  const files = [
    { id: '1', name: 'a.png', path: 'D:\\UnauthPics\\a.png', parentDir: 'D:\\UnauthPics', extension: '.png', sizeBytes: 100 },
    { id: '2', name: 'b.png', path: 'D:\\UnauthPics\\b.png', parentDir: 'D:\\UnauthPics', extension: '.png', sizeBytes: 100 }
  ]
  const deniedOutcomes = await batchImage.processImageBatch(
    files,
    { outputFormat: 'jpeg', qualityTier: 'q85', resizePreset: 'source', stripExif: true },
    {},
    deniedHost
  )
  assert.equal(deniedOutcomes.get('1').status, 'done')
  assert.equal(deniedOutcomes.get('2').status, 'done')
  assert.equal(deniedExistsCalls.length, 1, '命中 PERMISSION_DENIED 后同目录后续图片不应继续探测')

  // 2. 传入 authorizedOutputDirs: [] 且无自定义 outputDir 时零 filesystem_file_exists 调用
  const skipHost = {
    filesystem_file_exists: async () => {
      throw new Error('不应探测未授权父目录')
    },
    tool_image_process: async (params) => ({
      success: true,
      data: { taskId: params.taskId, outputBytes: 1000, width: 100, height: 100, format: 'jpeg', exifStripped: true }
    })
  }
  const skipOutcomes = await batchImage.processImageBatch(
    [files[0]],
    { outputFormat: 'jpeg', qualityTier: 'q85', resizePreset: 'source', stripExif: true },
    { authorizedOutputDirs: [] },
    skipHost
  )
  assert.equal(skipOutcomes.get('1').status, 'done')

  // 3. 提供自定义 outputDir 时正常执行重名避让
  const existing = new Set(['d:\\outpics\\a_opt.jpg'])
  const customExists = []
  const customHost = {
    filesystem_file_exists: async ({ path: p }) => {
      customExists.push(p)
      return { success: true, exists: existing.has(p.toLowerCase()) }
    },
    tool_image_process: async (params) => ({
      success: true,
      data: { taskId: params.taskId, outputBytes: 1000, width: 100, height: 100, format: 'jpeg', exifStripped: true }
    })
  }
  const customOutcomes = await batchImage.processImageBatch(
    [files[0]],
    { outputFormat: 'jpeg', qualityTier: 'q85', resizePreset: 'source', stripExif: true, outputDir: 'D:\\OutPics' },
    { authorizedOutputDirs: [] },
    customHost
  )
  assert.equal(customOutcomes.get('1').status, 'done')
  assert.equal(customOutcomes.get('1').outputPath, 'D:\\OutPics\\a_opt_2.jpg')
  assert.ok(customExists.length >= 2)
})
