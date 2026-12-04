import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { validatePluginManifest } from '../../../packages/ztools-plugins-spec/src/validator.js'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import HostsCommand from '../dist/index.js'
import { t } from '../dist/i18n.js'

let host

test.beforeEach(() => {
  host = createHost()
  setRuntimeLocale('zh-CN')
})

test('plugin.json: 具备 defaultLocale、categoryId、双端 targets 与完整的 en-US 元数据及 features 映射', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'))
  const validation = validatePluginManifest(manifest)
  assert.equal(validation.valid, true, `清单校验失败: ${validation.errors.join('; ')}`)
  assert.equal(manifest.defaultLocale, 'zh-CN')
  assert.equal(manifest.categoryId, 'network')
  assert.ok(manifest.targets.some((t) => t.id === 'windows-electron-any'))
  assert.ok(manifest.targets.some((t) => t.id === 'macos-electron-any'))

  const en = manifest.i18n?.['en-US']
  assert.ok(en && typeof en === 'object')
  assert.ok(en.name.trim().length > 0 && !/[\u4e00-\u9fa5]/.test(en.name))
  assert.ok(en.description.trim().length > 0 && !/[\u4e00-\u9fa5]/.test(en.description))

  const topCodes = manifest.features.map((f) => f.code).sort()
  const enCodes = Object.keys(en.features ?? {}).sort()
  assert.deepEqual(enCodes, topCodes)
  for (const code of topCodes) {
    const feat = en.features[code]
    assert.ok(typeof feat.explain === 'string' && feat.explain.trim().length > 0)
    assert.ok(!/[\u4e00-\u9fa5]/.test(feat.explain), `en-US feature explain 不应含中文: ${code}`)
    assert.ok(Array.isArray(feat.cmds) && feat.cmds.length > 0)
  }
})

test('i18n 词典: zh-CN 与 en-US 翻译及插值输出正确，无空串与键名回退', () => {
  setRuntimeLocale('zh-CN')
  assert.equal(t('macNavTitle'), 'Hosts 切换')
  assert.equal(t('errRuleInvalidLine', { line: 2 }), '第 2 行规则无效，请使用 IP 域名格式')

  setRuntimeLocale('en-US')
  assert.equal(t('macNavTitle'), 'Hosts Switcher')
  assert.equal(t('errRuleInvalidLine', { line: 2 }), 'Invalid rule on line 2; use "IP domain" format')
  assert.doesNotMatch(t('macSummaryText', { localCount: 2, activeCount: 1 }), /[\u4e00-\u9fa5]|\{localCount\}|\{activeCount\}/)
})

for (const platform of ['windows', 'macos']) {
  test(`i18n 运行时热切换 (${platform} 统一视图): zh-CN -> en-US -> zh-CN 实时更新且英文态无中文残留`, async () => {
    host.ipc.system_get_platform = async () => ({ success: true, platform })
    host.ipc.hosts_manager = async (p) => {
      if (p.action === 'read') {
        return {
          success: true,
          sessionId: '11111111-1111-4111-8111-111111111111',
          content: '127.0.0.1 localhost\r\n::1 localhost\r\n',
          path: platform === 'windows' ? 'C:\\Windows\\System32\\drivers\\etc\\hosts' : '/private/etc/hosts',
          backups: []
        }
      }
      if (p.action === 'cancel') return { success: true }
      throw new Error(`unexpected action: ${p.action}`)
    }

    const view = await mount(HostsCommand, host)
    try {
      await tick(3)
      assert.equal(view.tree().props.navigationTitle, 'Hosts 切换')
      assert.equal(view.item('system').props.title, '当前系统 Hosts')

      setRuntimeLocale('en-US')
      await tick(3)
      assert.equal(view.tree().props.navigationTitle, 'Hosts Switcher')
      assert.equal(view.item('system').props.title, 'Current System Hosts')
      assert.ok(!/[\u4e00-\u9fa5]/.test(view.text()), `en-US ${platform} 视图不应包含中文: ${view.text()}`)

      setRuntimeLocale('zh-CN')
      await tick(3)
      assert.equal(view.tree().props.navigationTitle, 'Hosts 切换')
      assert.equal(view.item('system').props.title, '当前系统 Hosts')
    } finally {
      view.unmount()
      await tick()
    }
  })
}
