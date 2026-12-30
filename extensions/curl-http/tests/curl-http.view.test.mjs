import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import { CurlHttpCommand, HISTORY_STORAGE_KEY } from '../dist/index.js'

const host = createHost()
test.beforeEach(() => host.reset())
const reply = { success: true, data: { statusCode: 200, statusText: 'OK', body: '{"verified":true}' } }
const replyWithHeaders = {
  success: true,
  data: {
    statusCode: 200,
    statusText: 'OK',
    body: '{"code":0,"data":{"userId":42}}',
    responseHeaders: {
      'content-type': 'application/json; charset=utf-8',
      'x-trace-id': 'trace-xyz-99',
    },
  },
}
const send = (view) => view.run(view.item(n => n.props.id === 'curl-response-body'), '立即发起 HTTP 请求')

test('真实宿主初始请求为空，不预填或发送示例请求，顶栏提供编辑请求与读取剪贴板入口', async () => {
  const view = await mount(CurlHttpCommand)
  try {
    assert.equal(view.tree().props.searchText, '')
    assert.doesNotMatch(view.text(), /httpbin\.org/)
    assert.equal(host.ipcCalls.length, 0)
    const fbActions = view.tree().props.filterBar?.actions ?? []
    assert.ok(fbActions.some(a => a.id === 'edit-request-form'))
    assert.ok(fbActions.some(a => a.id === 'load-clipboard'))

    await view.search('http://localhost/audit')
    assert.deepEqual(
      (view.tree().props.filterBar?.actions ?? []).map(a => a.id),
      ['send-request', 'edit-request-form'],
    )
    assert.equal(view.item(n => n.props.id === 'curl-response-body').props.id, 'curl-response-body')
    assert.equal(view.item(n => n.props.id === 'curl-response-headers').props.id, 'curl-response-headers')
    assert.equal(view.item(n => n.props.id === 'curl-generated-code').props.id, 'curl-generated-code')
    assert.equal(view.item(n => n.props.id === 'curl-request-inspect').props.id, 'curl-request-inspect')
  } finally { view.unmount() }
})

test('修改请求后清除旧响应，下一次请求失败不保留旧成功结果', async () => {
  host.ipc.network_http_request = async () => reply
  const view = await mount(CurlHttpCommand)
  try {
    await view.search('http://localhost/audit')
    await send(view)
    assert.match(view.text(), /verified/)
    assert.equal(view.tree().props.selectedItemId, 'curl-response-body')
    await view.search('http://localhost/new')
    const bodyDetail = view.item(n => n.props.id === 'curl-response-body').props.detail.props.markdown
    assert.doesNotMatch(bodyDetail, /verified|HTTP 200/)
    host.ipc.network_http_request = async () => { throw new Error('连接被拒绝') }
    await send(view)
    assert.equal(host.lastToast().style, 'FAILURE')
    const afterFail = view.item(n => n.props.id === 'curl-response-body').props.detail.props.markdown
    assert.doesNotMatch(afterFail, /verified|HTTP 200/)
  } finally { view.unmount() }
})

test('请求途中修改输入或离开页面，迟到响应不覆盖新请求也不弹成功提示', async () => {
  for (const leave of [false, true]) {
    host.reset()
    let resolveRequest
    host.ipc.network_http_request = () => new Promise(resolve => { resolveRequest = resolve })
    const view = await mount(CurlHttpCommand)
    await view.search('http://localhost/audit')
    const sending = send(view)
    await tick()
    assert.equal(view.tree().props.isLoading, true)
    if (leave) view.unmount()
    else await view.search('http://localhost/changed')
    resolveRequest(reply)
    await sending
    await tick()
    assert.equal(host.toasts.length, 0)
    if (!leave) {
      assert.doesNotMatch(view.text(), /verified|HTTP 200/)
      assert.equal(view.tree().props.isLoading, false)
      view.unmount()
    }
  }
})

test('不在客户端里运行时同样不预填示例请求', async () => {
  const saved = globalThis.__ztoolsElectron
  delete globalThis.__ztoolsElectron
  try {
    const view = await mount(CurlHttpCommand)
    await tick()
    assert.doesNotMatch(view.text(), /httpbin\.org|declarative-ui/)
    // 空输入且无历史是引导状态，不显示红色解析错误与内部错误码
    assert.equal(view.items()[0].props.id, 'curl-empty')
    assert.doesNotMatch(view.text(), /EMPTY_CURL_INPUT|语法错误/)
    view.unmount()
  } finally {
    globalThis.__ztoolsElectron = saved
  }
})

test('DELETE / PUT 请求发送前必须确认，取消时不发请求；GET 不需要确认', async () => {
  host.ipc.network_http_request = async () => reply
  const view = await mount(CurlHttpCommand)
  await view.search('curl -X DELETE "https://example.test/items/1"')
  host.setConfirm(false)
  await send(view)
  await tick()
  assert.equal(host.confirms.length, 1)
  assert.match(host.confirms[0].title, /DELETE/)
  assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 0)
  host.setConfirm(true)
  await send(view)
  await tick()
  assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 1)
  await view.search('curl -X PUT "https://example.test/items/1" -d "a=1"')
  host.setConfirm(false)
  await send(view)
  await tick()
  assert.equal(host.confirms.length, 3)
  assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 1)
  await view.search('https://example.test/items')
  await send(view)
  await tick()
  assert.equal(host.confirms.length, 3)
  assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 2)
  view.unmount()
})

test('输入无法解析时显示解析错误，副标题不带内部错误码，详情提示 http:// 协议格式', async () => {
  const view = await mount(CurlHttpCommand)
  await tick()
  await view.search('curl')
  await tick()
  const item = view.items()[0]
  assert.equal(item.props.id, 'curl-parse-error')
  assert.doesNotMatch(String(item.props.subtitle), /^[A-Z_]+:/)
  assert.match(item.props.detail.props.markdown, /http:\/\//)

  await view.search('localhost:badport')
  await tick()
  const badUrlItem = view.items()[0]
  assert.equal(badUrlItem.props.id, 'curl-parse-error')
  assert.match(String(badUrlItem.props.subtitle), /http:\/\//)
  assert.match(badUrlItem.props.detail.props.markdown, /https:\/\//)
  view.unmount()
})

test('响应头视图诚实展示宿主返回的响应头，无响应头时不造假；切换代码语言实时更新', async () => {
  host.ipc.network_http_request = async () => replyWithHeaders
  const view = await mount(CurlHttpCommand)
  try {
    await view.search('curl -X POST "https://api.example.test/v2/users" -H "Authorization: Bearer tok" -d \'{"a":1}\'')
    await send(view)
    await tick()
    const headersItem = view.item(n => n.props.id === 'curl-response-headers')
    assert.match(headersItem.props.detail.props.markdown, /x-trace-id/)
    assert.match(headersItem.props.detail.props.markdown, /trace-xyz-99/)

    // 切换代码语言为 cURL 与 Python
    view.tree().props.searchBarAccessory.props.onChange('curl')
    await tick()
    const curlCode = view.item(n => n.props.id === 'curl-generated-code').props.detail.props.markdown
    assert.match(curlCode, /curl 'https:\/\/api\.example\.test\/v2\/users'/)

    view.tree().props.searchBarAccessory.props.onChange('python')
    await tick()
    const pyCode = view.item(n => n.props.id === 'curl-generated-code').props.detail.props.markdown
    assert.match(pyCode, /import requests/)

    // 宿主不返回响应头时如实提示，不伪造 Content-Type
    host.ipc.network_http_request = async () => reply
    await send(view)
    await tick()
    const noHeadersMd = view.item(n => n.props.id === 'curl-response-headers').props.detail.props.markdown
    assert.match(noHeadersMd, /未返回响应头/)
    assert.doesNotMatch(noHeadersMd, /trace-xyz-99/)
  } finally { view.unmount() }
})

test('Form 请求编辑器支持多行 Headers/JSON Body 保存并发送，异常输入拦截不跳转', async () => {
  host.ipc.network_http_request = async (params) => {
    assert.equal(params.method, 'POST')
    assert.equal(params.url, 'https://api.example.test/v1/submit')
    assert.equal(params.headers['Content-Type'], 'application/json')
    assert.equal(params.headers['X-Env'], 'staging')
    assert.equal(params.body, '{\n  "role": "maintainer"\n}')
    assert.equal(params.timeout, 15000)
    return replyWithHeaders
  }
  const view = await mount(CurlHttpCommand)
  try {
    const editBtn = view.tree().props.filterBar.actions.find(a => a.id === 'edit-request-form')
    editBtn.onAction()
    await tick()
    assert.equal(host.pushed.length, 1)

    const formView = await mountPushed(host)
    try {
      const submitAndSend = formView.tree().props.actions.children[0]
      // 非法空 URL 被拦截，不 pop 也不发请求
      await submitAndSend.props.onSubmit({ method: 'POST', url: '   ', headers: '', body: '', timeoutMs: '10000' })
      await tick()
      assert.equal(host.pushed.length, 1)
      assert.equal(host.lastToast().style, 'FAILURE')

      // 非法 Header 被拦截
      await submitAndSend.props.onSubmit({
        method: 'POST',
        url: 'https://api.example.test/v1/submit',
        headers: 'MalformedHeaderWithoutColon',
        body: '',
        timeoutMs: '10000',
      })
      await tick()
      assert.equal(host.pushed.length, 1)

      // 合法多行 Headers + JSON Body 提交并立即发送
      await submitAndSend.props.onSubmit({
        method: 'POST',
        url: 'https://api.example.test/v1/submit',
        headers: 'Content-Type: application/json\nX-Env: staging',
        body: '{\n  "role": "maintainer"\n}',
        timeoutMs: '15000',
      })
      await tick()
      assert.equal(host.pushed.length, 0)
    } finally { formView.unmount() }

    await tick()
    assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 1)
    assert.match(view.item(n => n.props.id === 'curl-response-body').props.detail.props.markdown, /"userId": 42/)
  } finally { view.unmount() }
})

test('LocalStorage 历史持久化：重开插件展示历史、支持关键词检索、一键重放、单条删除与清空确认', async () => {
  host.ipc.network_http_request = async () => replyWithHeaders
  const view1 = await mount(CurlHttpCommand)
  try {
    await view1.search('https://api.example.test/v2/health')
    await send(view1)
    await tick()
  } finally { view1.unmount() }

  // 重开插件，空输入直接展示本地历史而非空态
  const view2 = await mount(CurlHttpCommand)
  try {
    await tick()
    const historyItems = view2.items().filter(i => String(i.props.id).startsWith('history-'))
    assert.equal(historyItems.length, 1)
    assert.match(historyItems[0].props.title, /GET \/v2\/health/)

    // 关键词搜历史
    await view2.search('health')
    await tick()
    const filtered = view2.items().filter(i => String(i.props.id).startsWith('history-'))
    assert.equal(filtered.length, 1)

    // 一键重放
    await view2.run(filtered[0], '载入并立即重放')
    await tick()
    assert.equal(host.ipcCalls.filter(([m]) => m === 'network_http_request').length, 2)

    // 删除该条历史
    await view2.search('')
    await tick()
    const target = view2.items().find(i => String(i.props.id).startsWith('history-'))
    await view2.run(target, '删除该条历史')
    await tick()
    assert.equal(view2.items()[0].props.id, 'curl-empty')
    const stored = JSON.parse(host.storage.get(HISTORY_STORAGE_KEY) || '[]')
    assert.equal(stored.length, 0)
  } finally { view2.unmount() }
})

test('续行与复制格式说明按平台给：macOS 不提 cmd / PowerShell，Windows 保留，支持中英文切换', async () => {
  const { copyFormatHint } = await import('../dist/index.js')
  const mac = copyFormatHint(true)
  assert.doesNotMatch(mac, /cmd|PowerShell|\^/)
  assert.match(mac, /Copy as cURL/)
  assert.match(mac, /`\\`/)
  const win = copyFormatHint(false)
  assert.match(win, /Copy as cURL \(cmd\)/)
  assert.match(win, /PowerShell/)

  host.setLocale('en-US')
  try {
    const macEn = copyFormatHint(true)
    const winEn = copyFormatHint(false)
    assert.doesNotMatch(macEn, /cmd|PowerShell|\^|[\u4e00-\u9fa5]/)
    assert.match(macEn, /Copy as cURL/)
    assert.doesNotMatch(winEn, /[\u4e00-\u9fa5]/)
    assert.match(winEn, /Copy as cURL \(cmd\)/)
    assert.match(winEn, /PowerShell/)
  } finally {
    host.setLocale('zh-CN')
  }
})
