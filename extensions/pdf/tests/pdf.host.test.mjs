import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as pdf from '../dist/index.js'

setRuntimeLocale('zh-CN')

const pdfDoc = (name, dir = 'D:\\Docs') => ({
  id: `pdf:${dir}\\${name}`.toLowerCase(),
  name,
  path: `${dir}\\${name}`,
  parentDir: dir,
  extension: '.pdf',
  docType: 'pdf',
  sizeBytes: 20480
})

const imgDoc = (name, dir = 'D:\\Pics') => ({
  id: `pdf:${dir}\\${name}`.toLowerCase(),
  name,
  path: `${dir}\\${name}`,
  parentDir: dir,
  extension: '.png',
  docType: 'image',
  sizeBytes: 10240
})

function makePdfHost({ failMethod = '' } = {}) {
  const calls = []
  const host = {
    tool_runtime_capabilities: async () => ({
      success: true,
      data: {
        contractVersion: 1,
        platform: 'windows',
        domains: ['document'],
        capabilities: [
          {
            primitiveId: 'document.pdf.inspect',
            domain: 'document',
            summary: 'inspect',
            ipcMethods: ['tool_document_pdf_inspect'],
            requiredPermissions: ['fs'],
            status: 'ready',
            optionalExtensions: []
          },
          {
            primitiveId: 'document.pdf.transform',
            domain: 'document',
            summary: 'transform',
            ipcMethods: ['tool_document_pdf_transform'],
            requiredPermissions: ['fs'],
            status: 'ready',
            optionalExtensions: ['qpdf']
          },
          {
            primitiveId: 'document.pdf.render',
            domain: 'document',
            summary: 'render',
            ipcMethods: ['tool_document_pdf_render'],
            requiredPermissions: ['fs'],
            status: 'ready',
            optionalExtensions: []
          }
        ]
      }
    }),
    tool_runtime_ensure: async (params) => {
      calls.push({ method: 'tool_runtime_ensure', params })
      return { success: true, data: { primitiveId: params.primitiveId, status: 'ready', provisioned: true } }
    },
    tool_task_cancel: async (params) => {
      calls.push({ method: 'tool_task_cancel', params })
      return { success: true, data: { taskId: params.taskId, cancelled: true } }
    },
    tool_document_pdf_inspect: async (params) => {
      calls.push({ method: 'tool_document_pdf_inspect', params })
      if (failMethod === 'tool_document_pdf_inspect') return { success: false, error: { code: 'CORRUPT_PDF', message: 'PDF 已损坏' } }
      return {
        success: true,
        data: {
          pageCount: 3,
          encrypted: false,
          sizeBytes: 20480,
          title: 'Report',
          pages: [{ pageNumber: 1, widthPt: 595, heightPt: 842, text: '第一页内容' }],
          fullText: '第一页内容\n第二页内容'
        }
      }
    },
    tool_document_pdf_transform: async (params) => {
      calls.push({ method: 'tool_document_pdf_transform', params })
      if (failMethod === 'tool_document_pdf_transform') {
        return { success: false, error: { code: 'TRANSFORM_FAILED', message: '变换失败' } }
      }
      return {
        success: true,
        data: {
          taskId: params.taskId,
          outputBytes: 18432,
          pageCount: params.operation === 'merge' ? 6 : 3,
          outputFiles: [params.output.path]
        }
      }
    },
    tool_document_pdf_render: async (params) => {
      calls.push({ method: 'tool_document_pdf_render', params })
      if (failMethod === 'tool_document_pdf_render') {
        return { success: false, error: { code: 'RENDER_FAILED', message: '渲染失败' } }
      }
      return {
        success: true,
        data: {
          taskId: params.taskId,
          files: [`${params.outputDir.path}\\page-1.${params.format}`],
          pageCount: 1
        }
      }
    }
  }
  return { host, calls }
}

test('pdf: 全部 11 项纯 PDF 动作精准对接 document.pdf.* 薄原语', async () => {
  const { host, calls } = makePdfHost()
  const a = pdfDoc('a.pdf')
  const b = pdfDoc('b.pdf')
  const p1 = imgDoc('1.png')
  const p2 = imgDoc('2.png')

  // 1. inspect
  const inspectRes = await pdf.runPdfTool('pdf-inspect', [a], {}, host)
  assert.equal(inspectRes.ok, true)
  assert.equal(inspectRes.pageCount, 3)
  assert.match(inspectRes.extractedText, /第一页内容/)

  // 2. merge
  const mergeRes = await pdf.runPdfTool('pdf-merge', [a, b], {}, host)
  assert.equal(mergeRes.ok, true)
  assert.equal(mergeRes.pageCount, 6)

  // 3. split
  const splitRes = await pdf.runPdfTool('pdf-split', [a], { pageRangesText: '1-2,3' }, host)
  assert.equal(splitRes.ok, true)

  // 4. reorder
  const reorderRes = await pdf.runPdfTool('pdf-reorder', [a], { pageOrderText: '3,1,2' }, host)
  assert.equal(reorderRes.ok, true)

  // 5. rotate
  const rotateRes = await pdf.runPdfTool('pdf-rotate', [a], { rotateDegrees: 180 }, host)
  assert.equal(rotateRes.ok, true)

  // 6. compress
  const compressRes = await pdf.runPdfTool('pdf-compress', [a], {}, host)
  assert.equal(compressRes.ok, true)

  // 7. encrypt
  const encryptRes = await pdf.runPdfTool('pdf-encrypt', [a], { password: 'u123', ownerPassword: 'o456' }, host)
  assert.equal(encryptRes.ok, true)

  // 8. decrypt
  const decryptRes = await pdf.runPdfTool('pdf-decrypt', [a], { password: 'u123' }, host)
  assert.equal(decryptRes.ok, true)

  // 9. watermark
  const wmRes = await pdf.runPdfTool('pdf-watermark', [a], { watermarkText: 'DRAFT', watermarkOpacity: 0.25 }, host)
  assert.equal(wmRes.ok, true)

  // 10. render
  const renderRes = await pdf.runPdfTool('pdf-render', [a], { renderFormat: 'jpeg', renderDpi: 200 }, host)
  assert.equal(renderRes.ok, true)
  assert.equal(renderRes.outputFiles.length, 1)

  // 11. images-to-pdf
  const img2pdfRes = await pdf.runPdfTool('images-to-pdf', [p1, p2], {}, host)
  assert.equal(img2pdfRes.ok, true)

  const ops = calls.filter((c) => c.method === 'tool_document_pdf_transform').map((c) => c.params.operation)
  assert.deepEqual(ops, ['merge', 'split', 'reorder', 'rotate', 'compress', 'encrypt', 'decrypt', 'watermark', 'images-to-pdf'])
})

test('pdf: qpdf 按需下载引导、取消任务与宿主失败如实报错', async () => {
  const { host, calls } = makePdfHost({ failMethod: 'tool_document_pdf_transform' })
  const a = pdfDoc('a.pdf')

  // qpdf 缺失且需按需准备时明确拦截引导
  const pendingCaps = {
    contractVersion: 1,
    platform: 'windows',
    domains: ['document'],
    capabilities: [
      {
        primitiveId: 'document.pdf.transform',
        domain: 'document',
        summary: 'transform',
        ipcMethods: ['tool_document_pdf_transform'],
        requiredPermissions: ['fs'],
        status: 'needs_provisioning',
        optionalExtensions: []
      }
    ]
  }
  const blocked = await pdf.runPdfTool('pdf-compress', [a], { capabilities: pendingCaps }, host)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error, 'QPDF_PROVISIONING_REQUIRED')

  // 调用按需准备
  const ensured = await pdf.ensurePdfEngine(host)
  assert.equal(ensured.ok, true)
  assert.equal(calls.filter((c) => c.method === 'tool_runtime_ensure').length, 3)

  // 取消任务透传 tool_task_cancel
  const cancelled = await pdf.cancelActivePdfTask('pdf_task_99', host)
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.cancelled, true)

  // 宿主返回失败如实报错
  const failed = await pdf.runPdfTool('pdf-compress', [a], {}, host)
  assert.equal(failed.ok, false)
  assert.match(failed.message, /变换失败/)
})
