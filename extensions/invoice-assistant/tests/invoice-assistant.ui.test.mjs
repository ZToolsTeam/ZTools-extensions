import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import InvoiceAssistantCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

test('invoice-assistant UI: 挂载正常且零 dllplugin_call', async () => {
  const view = await mount(InvoiceAssistantCommand)
  try {
    await tick(10)
    assert.ok(view.tree())
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
  } finally {
    view.unmount()
  }
})

test('invoice-assistant UI: 空态 filterBar 主次按钮为导入发票与导入文件夹，导入 PDF 后切为合并报销单 PDF', async () => {
  host.ipc.tool_document_pdf_inspect = async () => ({
    pageCount: 1,
    encrypted: false,
    sizeBytes: 12000,
    pages: [],
    fullText: '发票号码：24312000000099887766\n开票日期：2026年10月12日\n销售方名称：如家酒店管理有限公司\n购买方名称：北京某某科技有限公司\n价税合计 ¥320.00\n税额：18.11'
  })
  host.ipc.filesystem_read_file = async () => ({
    content: `
      <EInvoice>
        <InvoiceNumber>24312000000048298921</InvoiceNumber>
        <IssueTime>2026-09-15</IssueTime>
        <SellerName>上海星巴克咖啡经营有限公司</SellerName>
        <BuyerName>北京某某科技有限公司</BuyerName>
        <TotalTax-includedAmount>68.00</TotalTax-includedAmount>
        <TotalTax>3.85</TotalTax>
      </EInvoice>
    `
  })

  const view = await mount(InvoiceAssistantCommand)
  try {
    await tick(10)
    const emptyActions = view.tree().props.filterBar.props.actions
    assert.deepEqual(emptyActions.map((a) => a.id), ['inv-pick-files', 'inv-pick-folder'])
    assert.equal(emptyActions[0].style, 'primary')
    assert.equal(emptyActions[1].style, 'secondary')

    // 仅导入 XML（不可合并 PDF）时，主按钮保持 inv-pick-files 且次按钮禁用 inv-merge-pdf，避免点击即报错
    await view.dropFiles(['D:\\Inv\\coffee.xml'])
    await tick(15)
    const xmlOnlyActions = view.tree().props.filterBar.props.actions
    assert.equal(xmlOnlyActions[0].id, 'inv-pick-files')
    assert.equal(xmlOnlyActions[0].style, 'primary')
    assert.equal(xmlOnlyActions[1].id, 'inv-merge-pdf')
    assert.equal(xmlOnlyActions[1].disabled, true)

    // 导入 PDF 并默认勾选后，主按钮切换为 inv-merge-pdf (1)
    await view.dropFiles(['D:\\Inv\\hotel.pdf'])
    await tick(15)
    const loadedActions = view.tree().props.filterBar.props.actions
    assert.deepEqual(loadedActions.map((a) => a.id), ['inv-merge-pdf', 'inv-pick-files'])
    assert.equal(loadedActions[0].style, 'primary')
    assert.match(loadedActions[0].label, /\(1\)/)
    assert.equal(loadedActions[1].style, 'secondary')
  } finally {
    view.unmount()
  }
})
