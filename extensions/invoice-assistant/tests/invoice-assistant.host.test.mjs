import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as invoice from '../dist/index.js'

setRuntimeLocale('zh-CN')
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeInvoiceHost() {
  const calls = []
  const xmlBody = `
    <EInvoice>
      <InvoiceNumber>24312000000048298921</InvoiceNumber>
      <IssueTime>2026-09-15</IssueTime>
      <SellerName>上海星巴克咖啡经营有限公司</SellerName>
      <BuyerName>北京某某科技有限公司</BuyerName>
      <TotalTax-includedAmount>0.00</TotalTax-includedAmount>
      <TotalTax>0.00</TotalTax>
    </EInvoice>
  `
  const ofdXmlBody = `
    <EInvoice>
      <Fphm>12345678</Fphm>
      <Kprq>2026-08-20</Kprq>
      <Xsfmc>滴滴出行科技有限公司</Xsfmc>
      <Gmfmc>北京某某科技有限公司</Gmfmc>
      <Jshj>58.50</Jshj>
      <Se>1.70</Se>
    </EInvoice>
  `
  const host = {
    system_get_path: async () => ({ path: 'C:\\Temp' }),
    filesystem_read_file: async ({ path: p }) => {
      calls.push({ method: 'filesystem_read_file', path: p })
      if (p.endsWith('empty.xml')) return { content: '<EInvoice></EInvoice>' }
      if (p.includes('original_invoice.xml')) return { content: ofdXmlBody }
      return { content: xmlBody }
    },
    tool_archive_list: async (params) => {
      calls.push({ method: 'tool_archive_list', params })
      return {
        success: true,
        data: {
          format: 'zip',
          encrypted: false,
          totalEntries: 2,
          totalUncompressedBytes: 512,
          entries: [
            { path: 'Doc_0/Attachs/original_invoice.xml', sizeBytes: 400, compressedBytes: 200, isDirectory: false, encrypted: false }
          ]
        }
      }
    },
    tool_archive_extract: async (params) => {
      calls.push({ method: 'tool_archive_extract', params })
      return {
        success: true,
        data: { taskId: params.taskId, extractedCount: 1, totalBytes: 400, outputDir: params.outputDir.path }
      }
    },
    tool_document_pdf_inspect: async (params) => {
      calls.push({ method: 'tool_document_pdf_inspect', params })
      if (params.input.path.includes('blank.pdf')) {
        return { success: true, data: { pageCount: 1, encrypted: false, sizeBytes: 1000, pages: [], fullText: '模糊无法识别' } }
      }
      return {
        success: true,
        data: {
          pageCount: 1,
          encrypted: false,
          sizeBytes: 12000,
          pages: [],
          fullText: '发票号码：24312000000099887766\n开票日期：2026年10月12日\n销售方名称：如家酒店管理有限公司\n购买方名称：北京某某科技有限公司\n价税合计 ¥320.00\n税额：18.11'
        }
      }
    },
    image_ocr: async (params) => {
      calls.push({ method: 'image_ocr', params })
      return {
        success: true,
        data: {
          text: '发票号码: 87654321\n开票日期: 2026-10-18\n销售方: 京东世纪贸易有限公司\n购买方: 北京某某科技有限公司\n价税合计 199.00\n税额 22.89'
        }
      }
    },
    tool_document_pdf_transform: async (params) => {
      calls.push({ method: 'tool_document_pdf_transform', params })
      return {
        success: true,
        data: { taskId: params.taskId, outputBytes: 45000, pageCount: params.inputs.length }
      }
    }
  }
  return { host, calls }
}

test('invoice-assistant: 清单与源码彻底去 DLL 化，声明 document+archive 原语且一期仅 Windows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.deepEqual(manifest.requiredCapabilities, ['document.pdf.inspect', 'document.pdf.transform', 'archive.list', 'archive.extract'])
  assert.equal(manifest.minAppVersion, '1.3.0.4')
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  const logicSrc = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSrc.includes('dllplugin_call'), false)
  assert.equal(logicSrc.includes('InvoiceAssistantPlugin'), false)
})

test('invoice-assistant: 四类发票输入编排（XML/OFD/PDF/图片OCR）、金额 0 合法与合并报销单 PDF', async () => {
  const { host, calls } = makeInvoiceHost()

  const parsed = await invoice.parseInvoiceFiles(
    ['D:\\Inv\\zero.xml', 'D:\\Inv\\didi.ofd', 'D:\\Inv\\hotel.pdf', 'D:\\Inv\\scan.jpg'],
    '',
    host
  )
  assert.equal(parsed.ok, true)
  assert.equal(parsed.invoices.length, 4)

  // 1. XML 且验证金额 0 与税额 0 合法（不被 !amount 判空）
  const xmlInv = parsed.invoices[0]
  assert.equal(xmlInv.sourceKind, 'xml')
  assert.equal(xmlInv.invoiceNo, '24312000000048298921')
  assert.equal(xmlInv.totalAmount, 0)
  assert.equal(xmlInv.taxAmount, 0)
  assert.equal(invoice.isInvoiceComplete(xmlInv), true)

  // 2. OFD 经 tool_archive_list + tool_archive_extract 解析内部 XML
  const ofdInv = parsed.invoices[1]
  assert.equal(ofdInv.sourceKind, 'ofd')
  assert.equal(ofdInv.invoiceNo, '12345678')
  assert.equal(ofdInv.totalAmount, 58.5)
  assert.ok(calls.some((c) => c.method === 'tool_archive_list'))
  assert.ok(calls.some((c) => c.method === 'tool_archive_extract'))

  // 3. PDF 经 tool_document_pdf_inspect 提取文本并解析
  const pdfInv = parsed.invoices[2]
  assert.equal(pdfInv.sourceKind, 'pdf')
  assert.equal(pdfInv.issueDate, '2026-10-12')
  assert.equal(pdfInv.totalAmount, 320)
  assert.ok(calls.some((c) => c.method === 'tool_document_pdf_inspect'))

  // 4. 图片扫描件经 image_ocr 识别解析
  const imgInv = parsed.invoices[3]
  assert.equal(imgInv.sourceKind, 'image')
  assert.equal(imgInv.invoiceNo, '87654321')
  assert.equal(imgInv.totalAmount, 199)
  assert.ok(calls.some((c) => c.method === 'image_ocr' && c.params.action === 'recognizeImage'))

  // 5. 合并报销单 PDF（混合 PDF + 图片自动先 images-to-pdf 再 merge）
  const merged = await invoice.mergeInvoicesToPdf([pdfInv, imgInv], { outputPath: 'D:\\Inv\\reimburse.pdf' }, host)
  assert.equal(merged.ok, true)
  const ops = calls.filter((c) => c.method === 'tool_document_pdf_transform').map((c) => c.params.operation)
  assert.deepEqual(ops, ['images-to-pdf', 'merge'])
})

test('invoice-assistant: 零假默认值铁律（未识别字段严格为 null，绝不编造当天日期或未知销售商户）', async () => {
  const { host } = makeInvoiceHost()
  const res = await invoice.parseInvoiceFiles(['D:\\Inv\\empty.xml', 'D:\\Inv\\blank.pdf'], '', host)
  assert.equal(res.invoices.length, 2)

  for (const inv of res.invoices) {
    assert.equal(inv.invoiceNo, null)
    assert.equal(inv.issueDate, null)
    assert.equal(inv.sellerName, null)
    assert.equal(inv.buyerName, null)
    assert.equal(inv.totalAmount, null)
    assert.equal(inv.taxAmount, null)
    assert.equal(inv.netAmount, null)
    assert.equal(invoice.isInvoiceComplete(inv), false)
    assert.notEqual(inv.sellerName, '未知销售商户')
    assert.match(invoice.buildInvoiceSummaryText(inv), /未识别/)
  }

  // 人工补录金额 0 与税额 0 必须校验通过
  const validZero = invoice.validateInvoiceEdits({
    invoiceNo: '12345678',
    issueDate: '2026-10-01',
    sellerName: '免税商户',
    buyerName: '北京某某科技有限公司',
    totalAmount: '0',
    taxAmount: '0'
  })
  assert.equal(validZero.ok, true)
  if (validZero.ok) {
    assert.equal(validZero.values.totalAmount, 0)
    assert.equal(validZero.values.taxAmount, 0)
  }
})

test('invoice-assistant: 导出报销明细 CSV 经 window_show_save_dialog 选定路径并支持取消', async () => {
  const { host } = makeInvoiceHost()
  const parsed = await invoice.parseInvoiceFiles(['D:\\Inv\\zero.xml'], '', host)
  assert.equal(parsed.invoices.length, 1)

  const writeCalls = []
  const saveCalls = []

  // 1. 用户取消保存对话框：安全返回 canceled: true 且绝不触发写文件
  const cancelHost = {
    window_show_save_dialog: async (params) => {
      saveCalls.push(params)
      return { canceled: true }
    },
    filesystem_write_file: async (params) => {
      writeCalls.push(params)
      return { success: true }
    }
  }
  const canceledRes = await invoice.exportInvoicesCsv(parsed.invoices, 'tpl-standard', cancelHost)
  assert.equal(canceledRes.ok, false)
  assert.equal(canceledRes.canceled, true)
  assert.equal(saveCalls.length, 1)
  assert.match(saveCalls[0].defaultPath, /^D:\\Inv\\Reimbursement_Summary_\d{8}_\d{6}\.csv$/)
  assert.equal(writeCalls.length, 0)

  // 2. 用户确认保存路径：向选定路径写入 UTF-8 BOM CSV
  const saveHost = {
    window_show_save_dialog: async () => ({
      canceled: false,
      filePath: 'D:\\Exports\\报销汇总_2026.csv'
    }),
    filesystem_write_file: async (params) => {
      writeCalls.push(params)
      return { success: true }
    }
  }
  const okRes = await invoice.exportInvoicesCsv(parsed.invoices, 'tpl-standard', saveHost)
  assert.equal(okRes.ok, true)
  assert.equal(okRes.csvPath, 'D:\\Exports\\报销汇总_2026.csv')
  assert.equal(writeCalls.length, 1)
  assert.equal(writeCalls[0].path, 'D:\\Exports\\报销汇总_2026.csv')
  assert.equal(writeCalls[0].content.startsWith('\uFEFF'), true)
})
