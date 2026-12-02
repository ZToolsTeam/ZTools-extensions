import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import * as pdf from '../dist/index.js'

setRuntimeLocale('zh-CN')
const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('pdf: 清单移除草稿标记、声明 document.pdf.* 薄原语且一期仅 Windows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))
  assert.equal('draft' in manifest, false)
  assert.equal('draftReason' in manifest, false)
  assert.equal(manifest.minAppVersion, '1.3.0.4')
  assert.deepEqual(manifest.requiredCapabilities, ['document.pdf.inspect', 'document.pdf.transform', 'document.pdf.render'])
  assert.deepEqual(manifest.nativeComponents, [])
  assert.deepEqual(manifest.targets.map((t) => t.id), ['windows-electron-any'])
  for (const p of ['fs', 'dialog', 'clipboard']) {
    assert.ok(manifest.permissions.includes(p))
  }
  const logicSrc = fs.readFileSync(path.join(pluginDir, 'src/logic.ts'), 'utf8')
  assert.equal(logicSrc.includes('dllplugin_call'), false)
  assert.equal(logicSrc.includes('PdfPlugin'), false)
})

test('pdf: 纯 PDF 完整工具箱含 11 项动作且零 Office 互转假入口', () => {
  const tools = pdf.getPdfToolboxModes()
  const ids = tools.map((t) => t.id)
  assert.deepEqual(ids, [
    'pdf-inspect',
    'pdf-merge',
    'pdf-split',
    'pdf-reorder',
    'pdf-rotate',
    'pdf-compress',
    'pdf-encrypt',
    'pdf-decrypt',
    'pdf-watermark',
    'pdf-render',
    'images-to-pdf'
  ])
  for (const item of tools) {
    assert.doesNotMatch(item.id, /word|excel|ppt/i)
    assert.doesNotMatch(item.title, /word|excel|ppt/i)
  }
})

test('pdf: 页码区间与页面顺序解析校验正确拦截非法输入', () => {
  assert.deepEqual(pdf.parsePageRanges('1-3, 5, 7-9'), ['1-3', '5', '7-9'])
  assert.equal(pdf.parsePageRanges('3-1'), null)
  assert.equal(pdf.parsePageRanges('0-2'), null)
  assert.equal(pdf.parsePageRanges('abc'), null)

  assert.deepEqual(pdf.parsePageOrder('3, 1, 2'), [3, 1, 2])
  assert.equal(pdf.parsePageOrder('0,1'), null)
  assert.equal(pdf.parsePageOrder('1,a'), null)
})
