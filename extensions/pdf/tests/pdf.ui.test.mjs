import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import PdfCommand from '../dist/index.js'

setRuntimeLocale('zh-CN')
const host = createHost()

test.beforeEach(() => {
  host.reset()
})

function setupBasicPdfCapabilities() {
  host.ipc.tool_runtime_capabilities = () => ({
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
        }
      ]
    }
  })
}

test('pdf UI: 挂载后仅请求薄原语能力探测，零 dllplugin_call', async () => {
  host.ipc.tool_runtime_capabilities = () => ({
    success: true,
    data: {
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
          status: 'ready',
          optionalExtensions: ['qpdf']
        }
      ]
    }
  })

  const view = await mount(PdfCommand)
  try {
    await tick(10)
    assert.ok(view.tree)
    assert.equal(view.actions()[0]?.props.title, '选择文件...')
    assert.equal(host.ipcCalls.some(([m]) => m === 'dllplugin_call'), false)
    assert.ok(host.ipcCalls.some(([m]) => m === 'tool_runtime_capabilities'))
  } finally {
    view.unmount()
  }
})

test('pdf UI: 导入纯图片自动切换至 images-to-pdf 并提示；在 images-to-pdf 下导入纯 PDF 自动切回 pdf-inspect', async () => {
  setupBasicPdfCapabilities()
  host.ipc.filesystem_get_file_size = async () => ({ sizeBytes: 2048 })

  const view = await mount(PdfCommand)
  try {
    await tick(10)
    const toolField = () => view.tree().props.workbenchPanel.fields.find((f) => f.id === 'pdf-tool-select')
    assert.equal(toolField().value, 'pdf-inspect')

    // 拖入 2 张图片：自动切换至 images-to-pdf
    await view.dropFiles(['D:\\Pics\\a.png', 'D:\\Pics\\b.jpg'])
    await tick(15)
    assert.equal(toolField().value, 'images-to-pdf')
    assert.equal(host.lastToast().title, '已导入 2 张图片，已自动切换至「多图合成 PDF」')
    assert.equal(view.tree().props.subList.items.length, 2)

    // 在 images-to-pdf 下拖入 1 个 PDF：自动切回 pdf-inspect
    await view.dropFiles(['D:\\Docs\\report.pdf'])
    await tick(15)
    assert.equal(toolField().value, 'pdf-inspect')
    assert.equal(host.lastToast().title, '已导入 1 个 PDF，已自动切换至「检查与提取文本」')
    assert.equal(view.tree().props.subList.items.length, 1)
  } finally {
    view.unmount()
  }
})

test('pdf UI: pdf-inspect 使用“提取文本”文案，完成后 push Detail 文本预览页并支持复制', async () => {
  setupBasicPdfCapabilities()
  host.ipc.filesystem_get_file_size = async () => ({ sizeBytes: 4096 })
  host.ipc.tool_document_pdf_inspect = async () => ({
    success: true,
    data: {
      pageCount: 2,
      encrypted: false,
      sizeBytes: 4096,
      title: 'Annual Report',
      author: 'ZTools',
      fullText: 'First page text\nSecond page text'
    }
  })

  const view = await mount(PdfCommand)
  try {
    await tick(10)
    await view.dropFiles(['D:\\Docs\\annual.pdf'])
    await tick(15)

    const getFilterActions = () => {
      const fb = view.tree().props.filterBar
      return fb?.props?.actions ?? fb?.actions ?? []
    }
    const filterActions = getFilterActions()
    assert.ok(filterActions.length <= 2)
    const runBtn = filterActions.find((a) => a.id === 'run-export')
    assert.equal(runBtn.title, '提取文本 (1)')
    assert.equal(runBtn.label, '提取文本 (1)')
    assert.equal(view.actions()[0].props.title, '提取文本 (1)')

    // 触发提取并等待 push Detail
    await runBtn.onAction()
    await tick(15)
    assert.equal(host.pushed.length, 1)

    const detail = await mountPushed(host)
    try {
      assert.equal(detail.tree().type, 'Detail')
      assert.match(detail.tree().props.navigationTitle, /annual\.pdf/)
      assert.match(detail.tree().props.markdown, /First page text/)
      assert.match(detail.tree().props.markdown, /Second page text/)
      const detailActions = detail.actions()
      assert.equal(detailActions[0].type, 'Action.CopyToClipboard')
      assert.equal(detailActions[0].props.content, 'First page text\nSecond page text')
      await detail.run(undefined, detailActions[0].props.title)
      assert.equal(host.clipboard.text, 'First page text\nSecond page text')
    } finally {
      detail.unmount()
    }

    // 扫描件（0 字符）：push Detail 显示清晰空文本提示
    host.ipc.tool_document_pdf_inspect = async () => ({
      success: true,
      data: { pageCount: 5, encrypted: false, sizeBytes: 8192, fullText: '' }
    })
    await getFilterActions().find((a) => a.id === 'run-export').onAction()
    await tick(15)
    assert.equal(host.pushed.length, 2)
    const emptyDetail = await mountPushed(host)
    try {
      assert.match(emptyDetail.tree().props.markdown, /未从该 PDF 中提取到可复制的文本内容/)
      assert.match(emptyDetail.tree().props.markdown, /5 页/)
    } finally {
      emptyDetail.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('pdf UI: en-US 语言态下界面与 Detail 视图无中文残留', async () => {
  setRuntimeLocale('en-US')
  setupBasicPdfCapabilities()
  host.ipc.filesystem_get_file_size = async () => ({ sizeBytes: 1024 })
  host.ipc.tool_document_pdf_inspect = async () => ({
    success: true,
    data: { pageCount: 1, encrypted: false, sizeBytes: 1024, fullText: '' }
  })

  const view = await mount(PdfCommand)
  try {
    await tick(10)
    await view.dropFiles(['D:\\Docs\\sample.pdf'])
    await tick(15)
    const getFilterActions = () => {
      const fb = view.tree().props.filterBar
      return fb?.props?.actions ?? fb?.actions ?? []
    }
    assert.equal(getFilterActions().find((a) => a.id === 'run-export').title, 'Extract Text (1)')
    assert.doesNotMatch(view.text(), /[\u4e00-\u9fa5]/)

    await getFilterActions().find((a) => a.id === 'run-export').onAction()
    await tick(15)
    const detail = await mountPushed(host)
    try {
      assert.doesNotMatch(detail.text(), /[\u4e00-\u9fa5]/)
      assert.match(detail.tree().props.markdown, /No extractable text found/)
    } finally {
      detail.unmount()
    }
  } finally {
    view.unmount()
  }
})
