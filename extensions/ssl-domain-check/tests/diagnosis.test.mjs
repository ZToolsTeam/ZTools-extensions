import test, { beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, tick } from '../../shared/test-harness.mjs'
import Command, {
  ALL_DNS_RECORD_TYPES,
  DOH_PROVIDERS,
  DOH_PROVIDER_STORAGE_KEY,
  WATCHLIST_STORAGE_KEY,
  certificateMarkdown,
  evaluateSslCertInfo,
  formatFullDiagnosticReport,
  formatTarget,
  inspectDomainSslCert,
  normalizeDomainInput,
  parseTargetInput,
  resolveDomainDoh,
  resolveDomainDohDetailed
} from '../dist/index.js'

const fingerprint = Array(32).fill('AB').join(':')
const leaf = {
  subjectCN: 'example.com',
  issuerName: 'Fixture CA',
  validFrom: '2020-01-01T00:00:00Z',
  validTo: '2099-01-01T00:00:00Z',
  serialNumber: '01',
  fingerprint256: fingerprint
}
const certificate = (domain, port = 443, overrides = {}) => ({
  ...leaf,
  domain,
  port,
  protocol: 'TLSv1.3',
  cipher: 'TLS_AES_256_GCM_SHA384',
  subjectAltName: `DNS:${domain}`,
  authorized: true,
  authorizationError: '',
  hostnameMatches: true,
  chain: [leaf],
  chainTruncated: false,
  ...overrides
})
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/dns-json' } })
const defer = () => {
  let resolve
  const promise = new Promise(r => {
    resolve = r
  })
  return { promise, resolve }
}

const DNS_TYPE_CODES = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, CAA: 257 }

let host, views, requests, originalFetch

beforeEach(() => {
  host = createHost()
  views = []
  requests = []
  originalFetch = globalThis.fetch
  host.ipc.tls_inspect = async p =>
    p.action === 'cancel'
      ? { success: true, cancelled: true }
      : { success: true, cert: certificate(p.domain, p.port ?? 443) }
  globalThis.fetch = async url => {
    const parsed = new URL(url)
    const type = parsed.searchParams.get('type')
    requests.push({ host: parsed.host, type, url: String(url) })
    if (type === 'TXT') {
      return json({
        Status: 0,
        Answer: [{ name: 'example.com.', type: 16, TTL: 0, data: '"v=spf1 include:_spf.example.com ~all"' }]
      })
    }
    if (type === 'NS') {
      return json({
        Status: 0,
        Answer: [{ name: 'example.com.', type: 2, TTL: 300, data: 'ns1.example.com.' }]
      })
    }
    if (type === 'CAA') {
      return json({
        Status: 0,
        Answer: [{ name: 'example.com.', type: 257, TTL: 600, data: '0 issue "letsencrypt.org"' }]
      })
    }
    return json({ Status: 0, Answer: [] })
  }
})

afterEach(async () => {
  for (const view of views) view.unmount()
  await tick()
  globalThis.fetch = originalFetch
})

async function open() {
  const v = await mount(Command, host)
  await tick()
  views.push(v)
  return v
}

const calls = action => host.ipcCalls.filter(([m, p]) => m === 'tls_inspect' && p.action === action)
const run = v => v.run(v.item('ssl-probe-trigger'), '执行诊断')

test('打开不联网；输入域名与自定义端口后并发查询 8 类 DNS 与 TLS，筛选不重复联网并保留 TXT 引号', async () => {
  const v = await open()
  assert.equal(requests.length, 0)
  assert.equal(calls('inspect').length, 0)
  assert.equal(v.item('ssl-probe-trigger').props.title, '输入域名或 domain:port 后回车诊断')
  assert.equal(v.tree().props.filterBar.summaryText, '')
  assert.equal(v.tree().props.isShowingDetail, false)

  await run(v)
  assert.equal(host.lastToast().style, 'SUCCESS')
  assert.match(host.lastToast().title, /请先输入要诊断的域名/)
  assert.equal(calls('inspect').length, 0)
  assert.equal(requests.length, 0)

  // 非空但非法输入仍给出明确错误提示；空输入时提供示例域名快捷入口
  assert.ok(v.actions(v.item('ssl-probe-trigger')).some(a => a.props.title === '诊断示例域名 (example.com)'))
  await v.search('bad host')
  await run(v)
  assert.equal(host.lastToast().style, 'FAILURE')
  assert.equal(calls('inspect').length, 0)

  await v.search('api.example.com:8443')
  assert.equal(v.item('ssl-probe-trigger').props.title, '诊断 api.example.com:8443')
  await run(v)

  assert.match(v.text(), /并发探测完成/)
  assert.equal(calls('inspect')[0][1].domain, 'api.example.com')
  assert.equal(calls('inspect')[0][1].port, 8443)
  assert.equal(v.item('ssl-certificate').props.title, 'api.example.com:8443')
  assert.match(v.item('ssl-certificate').props.subtitle, /TLS_AES_256_GCM_SHA384/)
  assert.equal(v.tree().props.isShowingDetail, true)

  // 默认使用阿里 DoH 并发查询全部 8 种记录类型
  assert.deepEqual(
    requests.map(r => r.type),
    [...ALL_DNS_RECORD_TYPES]
  )
  assert.ok(requests.every(r => r.host === DOH_PROVIDERS.alidns.host))

  // 复制单条 TXT 保留原始引号，且全量 DNS 记录（TXT/NS/CAA）直接展示
  await v.run(v.item('dns-TXT-0'), '复制记录值')
  assert.equal(host.clipboard.text, '"v=spf1 include:_spf.example.com ~all"')
  assert.ok(v.item('dns-NS-1'))
  assert.ok(v.item('dns-CAA-2'))
  assert.equal(requests.length, ALL_DNS_RECORD_TYPES.length)

  // 复制完整诊断报告与复制证书诊断
  await v.run(v.item('ssl-certificate'), '复制完整诊断报告')
  assert.match(host.clipboard.text, /api\.example\.com:8443/)
  assert.match(host.clipboard.text, /\[TLS 证书\]/)
  assert.match(host.clipboard.text, /\[DNS 记录\]/)
  assert.match(host.clipboard.text, /ns1\.example\.com\./)

  await v.run(v.item('ssl-certificate'), '复制证书诊断')
  assert.match(host.clipboard.text, /证书可信：true/)
  assert.ok(!host.ipcCalls.some(([method]) => method === 'dllplugin_call'))
})

test('DoH 源支持切换（阿里/腾讯/Cloudflare）并持久化至 LocalStorage', async () => {
  const v = await open()
  await v.dropdown('dnspod')
  await tick()
  assert.equal(JSON.parse(host.storage.get(DOH_PROVIDER_STORAGE_KEY)), 'dnspod')

  await v.search('example.com')
  await run(v)
  assert.ok(requests.length === ALL_DNS_RECORD_TYPES.length)
  assert.ok(requests.every(r => r.host === DOH_PROVIDERS.dnspod.host))

  // 切到 Cloudflare 并重新挂载，确认持久化恢复且打开不联网
  await v.dropdown('cloudflare')
  await tick()
  assert.equal(JSON.parse(host.storage.get(DOH_PROVIDER_STORAGE_KEY)), 'cloudflare')

  requests = []
  const v2 = await open()
  assert.equal(requests.length, 0)
  assert.equal(v2.tree().props.searchBarAccessory.props.value, 'cloudflare')
  await v2.search('example.com')
  await run(v2)
  assert.ok(requests.every(r => r.host === DOH_PROVIDERS.cloudflare.host))
})

test('并发 DoH 查询使用 Promise.allSettled，真正并发发起请求且部分失败不丢弃已成功记录', async () => {
  let inflight = 0
  let maxInflight = 0
  const gates = []
  const concurrentFetch = async url => {
    const type = new URL(url).searchParams.get('type')
    inflight++
    maxInflight = Math.max(maxInflight, inflight)
    const gate = defer()
    gates.push({ type, gate })
    if (gates.length === 3) {
      for (const item of gates) item.gate.resolve()
    }
    await gate.promise
    inflight--
    if (type === 'CAA') return new Response('unsupported', { status: 502 })
    return json({
      Status: 0,
      Answer: [{ name: 'example.com.', type: DNS_TYPE_CODES[type], TTL: 60, data: `val-${type}` }]
    })
  }

  const res = await resolveDomainDohDetailed('example.com', ['A', 'TXT', 'CAA'], {
    fetchImpl: concurrentFetch,
    provider: 'alidns'
  })
  assert.equal(maxInflight, 3, '3 类 DNS 必须同时并发发起而非串行')
  assert.equal(res.records.length, 2)
  assert.equal(res.errors.length, 1)
  assert.equal(res.errors[0].type, 'CAA')
  assert.match(res.errors[0].message, /HTTP 502/)
})

test('关注域名到期盯盘：持久化至 LocalStorage，按过期/临期/正常标注与排序，并支持刷新', async () => {
  const now = Date.now()
  const isoInDays = days => new Date(now + days * 86400000).toISOString()

  host.ipc.tls_inspect = async p => {
    if (p.action === 'cancel') return { success: true, cancelled: true }
    if (p.domain === 'expired.example.com') {
      return { success: true, cert: certificate(p.domain, p.port ?? 443, { validTo: isoInDays(-5) }) }
    }
    if (p.domain === 'soon.example.com') {
      return { success: true, cert: certificate(p.domain, p.port ?? 443, { validTo: isoInDays(12) }) }
    }
    if (p.domain === 'warn25.example.com') {
      return { success: true, cert: certificate(p.domain, p.port ?? 443, { validTo: isoInDays(25) }) }
    }
    return { success: true, cert: certificate(p.domain, p.port ?? 443, { validTo: isoInDays(120) }) }
  }

  const v = await open()
  for (const target of ['healthy.example.com', 'soon.example.com:8443', 'expired.example.com', 'warn25.example.com']) {
    await v.search(target)
    await run(v)
    await v.run(v.item('ssl-certificate'), '加入关注')
    await tick()
  }

  const stored = JSON.parse(host.storage.get(WATCHLIST_STORAGE_KEY))
  assert.equal(stored.length, 4)

  // 重新打开插件：不发起任何联网请求，直接从 LocalStorage 渲染关注列表并按紧迫度排序
  requests = []
  const inspectBefore = calls('inspect').length
  const v2 = await open()
  assert.equal(requests.length, 0)
  assert.equal(calls('inspect').length, inspectBefore)
  assert.equal(v2.tree().props.isShowingDetail, true)

  const watchItems = v2.items().filter(i => i.props.id.startsWith('watch-'))
  assert.deepEqual(
    watchItems.map(i => i.props.title),
    ['expired.example.com', 'soon.example.com:8443', 'warn25.example.com', 'healthy.example.com']
  )
  // 已过期红色高亮
  assert.equal(watchItems[0].props.accessories[0].tag.value, '已过期')
  assert.equal(watchItems[0].props.accessories[0].tag.color, 'rgb(255, 69, 58)')
  // ≤30 天临期红色警示（遵守 90% 灰阶单色原则，高危告警用 Color.Red）
  assert.match(watchItems[1].props.accessories[0].tag.value, /临期/)
  assert.equal(watchItems[1].props.accessories[0].tag.color, 'rgb(255, 69, 58)')
  assert.match(watchItems[2].props.accessories[0].tag.value, /临期/)
  assert.equal(watchItems[2].props.accessories[0].tag.color, 'rgb(255, 69, 58)')
  // >30 天正常使用中性灰阶标签
  assert.match(watchItems[3].props.accessories[0].tag, /正常/)

  // 移出关注
  await v2.run(v2.item('watch-warn25.example.com'), '移出关注')
  await tick()
  assert.equal(JSON.parse(host.storage.get(WATCHLIST_STORAGE_KEY)).length, 3)

  // 批量刷新关注域名
  await v2.run(v2.item('watch-expired.example.com'), '刷新关注列表')
  await tick()
  assert.equal(calls('inspect').length, inspectBefore + 3)
})

test('TLS 失败但 DNS 成功时右侧 Detail 依然开启，完整呈现原始错误与长 TXT 记录', async () => {
  const v = await open()
  host.ipc.tls_inspect = async () => {
    throw new Error('证书握手失败：ECONNREFUSED')
  }
  await v.search('example.com')
  await run(v)

  assert.equal(v.tree().props.isShowingDetail, true, '即使 TLS 失败，右侧 Detail 也必须开启以展示错误和长 TXT')
  assert.match(v.text(), /部分失败/)
  assert.match(v.item('tls-error').props.subtitle, /握手失败/)
  assert.match(v.item('tls-error').props.detail.props.markdown, /ECONNREFUSED/)
  assert.ok(!v.items().some(i => i.props.id === 'ssl-certificate'))
  assert.ok(v.item('dns-TXT-0'))
  assert.match(v.item('dns-TXT-0').props.detail.props.markdown, /v=spf1 include:_spf\.example\.com ~all/)

  globalThis.fetch = async () => json({ Status: 2 })
  await run(v)
  assert.match(v.tree().props.filterBar.summaryText, /查询失败/)
  assert.equal(v.tree().props.isShowingDetail, true)
  assert.ok(v.item('dns-error'))

  host.ipc.tls_inspect = async p => ({ success: true, cert: certificate(p.domain, p.port ?? 443) })
  await run(v)
  assert.ok(v.item('ssl-certificate'))
  assert.match(v.text(), /部分失败/)
})

test('切换域名立即清空证书和 DNS，取消旧操作，迟到结果不能覆盖新结果', async () => {
  const v = await open()
  await v.search('example.com')
  await run(v)

  const pending = defer()
  const normal = host.ipc.tls_inspect
  host.ipc.tls_inspect = p => (p.action === 'inspect' && p.domain === 'old.example.com' ? pending.promise : normal(p))

  await v.search('old.example.com')
  const older = run(v)
  await tick()
  await run(v)
  assert.equal(calls('inspect').length, 2)

  await v.search('new.example.com')
  assert.ok(!v.items().some(i => i.props.id === 'ssl-certificate'))
  assert.equal(v.tree().props.isLoading, false)

  await run(v)
  pending.resolve({ success: true, cert: certificate('old.example.com') })
  await older
  assert.equal(v.item('ssl-certificate').props.title, 'new.example.com')
  assert.equal(calls('cancel').length, 1)
  assert.equal(v.tree().props.isLoading, false)
})

test('手动取消和卸载均取消 TLS，在途结果不回写、不报成功', async () => {
  const pending = defer()
  host.ipc.tls_inspect = p => (p.action === 'inspect' ? pending.promise : { success: true, cancelled: true })
  const v = await open()
  await v.search('example.com')
  const work = run(v)
  await tick()
  v.tree().props.filterBar.actions[0].onAction()
  await tick()
  assert.match(v.text(), /查询已取消/)

  const second = run(v)
  await tick()
  v.unmount()
  pending.resolve({ success: true, cert: certificate('example.com') })
  await Promise.all([work, second])
  assert.equal(calls('cancel').length, 2)
  assert.equal(host.toasts.length, 0)
})

test('真实状态评价：不可信、名称不符、过期和未来证书不能标为健康，≤30 天标为即将到期', async () => {
  const clean = certificate('example.com')
  const now = Date.parse('2026-01-01T00:00:00Z')
  for (const cert of [
    { ...clean, authorized: false, authorizationError: 'SELF_SIGNED_CERT' },
    { ...clean, authorized: false, hostnameMatches: false, authorizationError: 'NAME_MISMATCH' },
    { ...clean, validTo: '2021-01-01T00:00:00Z' },
    { ...clean, validFrom: '2027-01-01T00:00:00Z' }
  ]) {
    assert.equal(evaluateSslCertInfo(cert, now).isHealthy, false)
  }

  const expiring25 = evaluateSslCertInfo({ ...clean, validTo: '2026-01-26T00:00:00Z' }, now)
  assert.equal(expiring25.isHealthy, true)
  assert.equal(expiring25.isExpiringSoon, true)
  assert.equal(expiring25.daysRemaining, 25)

  const healthy60 = evaluateSslCertInfo({ ...clean, validTo: '2026-03-02T00:00:00Z' }, now)
  assert.equal(healthy60.isHealthy, true)
  assert.equal(healthy60.isExpiringSoon, false)

  host.ipc.tls_inspect = async () => ({
    success: true,
    cert: { ...clean, authorized: false, authorizationError: 'SELF_SIGNED_CERT' }
  })
  const v = await open()
  await v.search('example.com')
  await run(v)
  assert.match(v.text(), /不可信/)
  assert.ok(!v.text().includes('"value":"验证通过"'))

  const markdown = certificateMarkdown(
    evaluateSslCertInfo({ ...clean, issuerName: '```\n![bad](https://example.invalid/leak)' }, now)
  )
  assert.ok(markdown.startsWith('````text\n'))
  assert.ok(markdown.endsWith('\n````'))
  assert.ok(markdown.includes('![bad]'))
})

test('输入解析支持 domain:port，缺接口、失败回执、错目标以及畸形证书字段全部拒绝', async () => {
  assert.deepEqual(parseTargetInput('example.com'), { domain: 'example.com', port: 443 })
  assert.deepEqual(parseTargetInput('api.example.com:8443'), { domain: 'api.example.com', port: 8443 })
  assert.deepEqual(parseTargetInput('https://EXAMPLE.com:465/path'), { domain: 'example.com', port: 465 })
  assert.deepEqual(parseTargetInput('https://例子.测试:8443/'), {
    domain: 'xn--fsqu00a.xn--0zwm56d',
    port: 8443
  })
  assert.equal(formatTarget('example.com', 443), 'example.com')
  assert.equal(formatTarget('example.com', 8443), 'example.com:8443')

  for (const bad of [
    '',
    'bad host',
    'https://u:p@example.com',
    'file:///tmp/a',
    '-bad.example.com',
    'example.com:0',
    'example.com:65536',
    'example.com:abc'
  ]) {
    assert.throws(() => parseTargetInput(bad), `应拒绝非法目标: ${bad}`)
  }
  assert.equal(normalizeDomainInput('https://例子.测试/'), 'xn--fsqu00a.xn--0zwm56d')

  const good = certificate('example.com')
  for (const change of [
    { protocol: '' },
    { validTo: 'invalid' },
    { chain: [] },
    { fingerprint256: '' },
    { authorized: true, authorizationError: 'ERROR' },
    { hostnameMatches: undefined },
    { port: 0 }
  ]) {
    assert.throws(() => evaluateSslCertInfo({ ...good, ...change }))
  }

  host.ipc.tls_inspect = async () => ({ success: true, cert: certificate('different.example.com') })
  await assert.rejects(inspectDomainSslCert('example.com'), /其他目标/)
  host.ipc.tls_inspect = async () => ({ success: false })
  await assert.rejects(inspectDomainSslCert('example.com'), /未确认/)
  globalThis.__ztoolsElectron = {}
  await assert.rejects(inspectDomainSslCert('example.com'), /升级客户端/)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(inspectDomainSslCert('example.com', { signal: abort.signal }))
})

test('DNS 真空结果与 NXDOMAIN、服务错误、畸形字段及过大内容区别处理', async () => {
  assert.deepEqual(await resolveDomainDoh('example.com', ['A'], { fetchImpl: async () => json({ Status: 0 }) }), [])
  for (const payload of [
    { Status: 3 },
    { Status: 2 },
    {},
    { Status: 0, Answer: {} },
    { Status: 0, Answer: [{ name: 'example.com', type: 1, TTL: -1, data: '127.0.0.1' }] }
  ]) {
    await assert.rejects(resolveDomainDoh('example.com', ['A'], { fetchImpl: async () => json(payload) }))
  }
  await assert.rejects(resolveDomainDoh('example.com', ['toString']), /参数无效/)
  await assert.rejects(resolveDomainDoh('example.com', ['A'], { provider: 'invalid' }), /参数无效/)
  for (const Answer of [undefined, [{ name: 'example.com.', type: 1, TTL: 60, data: '127.0.0.1' }]]) {
    await assert.rejects(
      resolveDomainDoh('example.com', ['A'], { fetchImpl: async () => json({ Status: 0, TC: true, Answer }) }),
      /截断/
    )
  }
  await assert.rejects(
    resolveDomainDoh('example.com', ['A'], { fetchImpl: async () => new Response('x'.repeat(262145)) }),
    /大小限制/
  )
  await assert.rejects(
    resolveDomainDoh('example.com', ['A'], { fetchImpl: async () => new Response('no', { status: 500 }) }),
    /HTTP 500/
  )
})

test('DNS 超时与取消会中止网络请求', async () => {
  const abortable = async (_url, { signal }) =>
    new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  await assert.rejects(resolveDomainDoh('example.com', ['A'], { fetchImpl: abortable, timeoutMs: 1000 }), /超时/)
  const controller = new AbortController()
  const pending = resolveDomainDoh('example.com', ['A'], { fetchImpl: abortable, signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, /取消/)
})

test('失败行回车即重新查询，可复制失败原因；重试成功后失败行消失', async () => {
  host.ipc.tls_inspect = async p => {
    if (p.action === 'cancel') return { success: true }
    throw new Error('TLS 连接失败：ECONNREFUSED')
  }
  const v = await open()
  await v.search('example.com')
  await run(v)
  assert.equal(v.actions(v.item('tls-error'))[0].props.title, '重新诊断')
  await v.run(v.item('tls-error'), '复制失败原因')
  assert.match(host.clipboard.text, /ECONNREFUSED/)

  host.ipc.tls_inspect = async p =>
    p.action === 'cancel' ? { success: true } : { success: true, cert: certificate(p.domain, p.port ?? 443) }
  await v.run(v.item('tls-error'), '重新诊断')
  await tick()
  assert.ok(v.item('ssl-certificate'))
  assert.ok(!v.items().some(i => i.props.id === 'tls-error'))
})

test('查询完成后改输入：清掉旧结果与摘要，不回填重复的回车提示', async () => {
  const v = await open()
  await v.search('example.com')
  await run(v)
  assert.match(v.tree().props.filterBar.summaryText, /并发探测完成/)
  await v.search('example.org:8443')
  assert.equal(v.tree().props.filterBar.summaryText, '')
  assert.deepEqual(
    v.items().map(i => i.props.id),
    ['ssl-probe-trigger']
  )
  assert.equal(v.item('ssl-probe-trigger').props.title, '诊断 example.org:8443')
})

test('formatFullDiagnosticReport 输出完整 TLS 与 DNS 报告', () => {
  const report = formatFullDiagnosticReport({
    target: 'api.example.com:8443',
    provider: 'alidns',
    durationMs: 215,
    cert: evaluateSslCertInfo(certificate('api.example.com', 8443), Date.parse('2026-01-01T00:00:00Z')),
    certError: '',
    records: [{ name: 'api.example.com', type: 'A', ttl: 120, data: '93.184.216.34' }],
    dnsError: '',
    dnsPartialErrors: [{ type: 'CAA', message: 'HTTP 502' }]
  })
  assert.match(report, /api\.example\.com:8443/)
  assert.match(report, /215ms/)
  assert.match(report, /93\.184\.216\.34/)
  assert.match(report, /\[DNS CAA\] HTTP 502/)
})
