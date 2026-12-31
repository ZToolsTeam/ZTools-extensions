import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, { computeAdaptiveWatermarkLayout, getPresetWatermarkTemplates, resolveTemplate } from '../dist/index.js'

test('水印密度与模板参数：疏/中/密对应不同 tileCount，自定义用途实时替换', () => {
  const sparse = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 320, colorMode: 'dark' })
  const medium = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 220, colorMode: 'dark' })
  const dense = computeAdaptiveWatermarkLayout(1200, 800, { text: '仅供宽带开户使用', opacityPercent: 25, rotateDegree: -30, gapPx: 140, colorMode: 'dark' })
  assert.ok(sparse.effectiveGapPx > medium.effectiveGapPx && medium.effectiveGapPx > dense.effectiveGapPx)
  assert.ok(dense.tileCount > medium.tileCount && medium.tileCount > sparse.tileCount)
  const templates = getPresetWatermarkTemplates('宽带开户', '2026.12.01')
  const resolved = resolveTemplate(templates[0].rawText, '宽带开户', '2026.12.01')
  assert.ok(resolved.includes('宽带开户') && resolved.includes('2026.12.01'))
})

test('工作台面板支持直接编辑自定义水印文案、切换透明度与平铺密度，提供显式选择图片入口', async () => {
  const host = createHost()
  const view = await mount(Command, host)
  try {
    const barActions = view.tree().props.filterBar.actions
    assert.equal(barActions[0].id, 'pick')
    assert.equal(barActions[0].title, '选择图片')
    assert.equal(barActions[1].id, 'clipboard')

    const fields = () => view.tree().props.workbenchPanel.fields
    const businessField = fields().find((f) => f.id === 'business')
    assert.equal(businessField.type, 'text', '自定义用途文案应为直接可编辑的 text 输入框')
    businessField.onChange('租房签约认证')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.title, /租房签约认证/)

    const opacityField = fields().find((f) => f.id === 'opacity')
    opacityField.onChange('35')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.subtitle, /35%/)

    const densityField = fields().find((f) => f.id === 'density')
    assert.ok(densityField, '应提供平铺密度调节')
    densityField.onChange('dense')
    await tick()
    assert.match(view.tree().props.workbenchPanel.previewCard.subtitle, /密/)
  } finally {
    view.unmount()
  }
})
