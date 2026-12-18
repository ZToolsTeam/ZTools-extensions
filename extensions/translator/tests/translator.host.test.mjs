import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'

setRuntimeLocale('zh-CN')
const translator = await import('../dist/index.js')

async function withRealElectronWindow(handlers, fn) {
  const prevWindow = globalThis.window
  const calls = []
  const transportMethods = {}

  for (const [channel, impl] of Object.entries(handlers)) {
    transportMethods[channel] = async (envelope) => {
      const actualParams =
        envelope && typeof envelope === 'object' && 'params' in envelope && 'messageId' in envelope
          ? envelope.params
          : envelope
      calls.push({ channel, payload: actualParams })
      return impl(actualParams)
    }
  }

  globalThis.window = {
    __ztoolsElectron: {
      transport: {
        methods: transportMethods
      }
    }
  }

  try {
    return await fn(calls)
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = prevWindow
    }
  }
}

test('语种方向：含中文译为英语，其余译为中文', () => {
  assert.deepEqual(translator.resolveLanguagePair('请查收附件'), { sourceLanguage: 'zh-CN', targetLanguage: 'en' })
  assert.deepEqual(translator.resolveLanguagePair('Please find attached'), { sourceLanguage: 'en', targetLanguage: 'zh-CN' })
  assert.deepEqual(translator.resolveLanguagePair('こんにちは'), { sourceLanguage: 'ja', targetLanguage: 'zh-CN' })
})

test('变量命名：英文转 camelCase / snake_case / CONSTANT_CASE，没有英文单词时返回空串', () => {
  assert.equal(translator.formatIdentifierCase('Quarterly Financial Report', 'camel'), 'quarterlyFinancialReport')
  assert.equal(translator.formatIdentifierCase('Quarterly Financial Report', 'snake'), 'quarterly_financial_report')
  assert.equal(translator.formatIdentifierCase('Quarterly Financial Report', 'constant'), 'QUARTERLY_FINANCIAL_REPORT')
  assert.equal(translator.formatIdentifierCase('季度报告', 'camel'), '')
  assert.equal(translator.formatIdentifierCase('', 'snake'), '')
})

test('翻译结果来自客户端接口：传中英方向，返回译文与来源', async () => {
  await withRealElectronWindow(
    {
      translator_translate: ({ text, sourceLanguage, targetLanguage }) => ({
        originalText: text,
        translatedText: 'Please find attached',
        sourceLanguage,
        targetLanguage,
        engine: 'offline'
      })
    },
    async (calls) => {
      const res = await translator.translateTextWithHost('  请查收附件 ')
      assert.equal(res.ok, true)
      assert.deepEqual(res.result, {
        originalText: '请查收附件',
        translatedText: 'Please find attached',
        sourceLanguage: 'zh-CN',
        targetLanguage: 'en',
        engineLabel: '客户端离线词库'
      })
      assert.deepEqual(calls[0], {
        channel: 'translator_translate',
        payload: { text: '请查收附件', sourceLanguage: 'zh-CN', targetLanguage: 'en' }
      })
    }
  )
})

test('[故障注入] 客户端翻译失败时如实返回失败，不用插件内置句子或原文冒充译文', async () => {
  await withRealElectronWindow(
    {
      translator_translate: () => {
        throw new Error('503 Service Unavailable')
      }
    },
    async () => {
      // zh-CN 对称规则：无结构化错误码的纯英文原文安全回退为中文提示，不裸露英文、不冒充译文
      const res = await translator.translateTextWithHost('期待您的回复')
      assert.equal(res.ok, false)
      assert.equal(res.error, '翻译接口调用失败')
      assert.equal('result' in res, false)

      // en-US 模式下透传英文原文，保留具体失败原因
      setRuntimeLocale('en-US')
      try {
        const enRes = await translator.translateTextWithHost('期待您的回复')
        assert.equal(enRes.ok, false)
        assert.match(enRes.error, /503/)
        assert.equal('result' in enRes, false)
      } finally {
        setRuntimeLocale('zh-CN')
      }
    }
  )

  // 客户端离线词库未收录时只返回通用内部错误
  await withRealElectronWindow(
    {
      translator_translate: () => ({ success: false, error: { code: 'INTERNAL_ERROR', message: '宿主内部错误' } })
    },
    async () => {
      const res = await translator.translateTextWithHost('Please find attached the quarterly financial report for your review.')
      assert.equal(res.ok, false)
      assert.equal(res.error, '宿主内部错误')
      assert.match(translator.describeTranslateError(res.error), /客户端返回：宿主内部错误/)
    }
  )
})

test('[故障注入] 客户端返回格式不对或译文为空时报格式错误', async () => {
  for (const reply of [{}, { translatedText: '' }, { translatedText: '   ' }, { translatedText: 42 }]) {
    await withRealElectronWindow({ translator_translate: () => reply }, async () => {
      const res = await translator.translateTextWithHost('你好')
      assert.equal(res.ok, false)
      assert.equal(res.error, '客户端返回的翻译结果格式无法识别')
    })
  }
})

test('[边界] 空输入拒绝；不在客户端里运行时直接提示需要客户端，不发请求', async () => {
  const emptyRes = await translator.translateTextWithHost('   ')
  assert.deepEqual(emptyRes, { ok: false, error: '翻译内容不能为空' })

  assert.equal(globalThis.window, undefined)
  const notInClient = translator.getNotInClientMessage()
  const noHost = await translator.translateTextWithHost('你好')
  assert.deepEqual(noHost, { ok: false, error: notInClient })
  assert.equal(translator.describeTranslateError(noHost.error), notInClient)

  const hist = await translator.fetchTranslationHistoryFromHost()
  assert.equal(hist.ok, false)
  assert.deepEqual(hist.items, [])
})

test('翻译记录：读取成功、读取失败、格式不对三种情况分开处理', async () => {
  await withRealElectronWindow(
    {
      translator_get_history: () => ({
        items: [
          { id: 'h1', originalText: 'hello', translatedText: '你好', sourceLanguage: 'en', targetLanguage: 'zh-CN', timestamp: 1728000000000 },
          { id: 'bad', originalText: 1, translatedText: null }
        ]
      })
    },
    async () => {
      const res = await translator.fetchTranslationHistoryFromHost()
      assert.equal(res.ok, true)
      assert.equal(res.items.length, 1)
      assert.equal(res.items[0].translatedText, '你好')
    }
  )
  await withRealElectronWindow(
    {
      translator_get_history: () => {
        throw Object.assign(new Error('database is locked'), { code: 'DATABASE_LOCKED' })
      }
    },
    async () => {
      const res = await translator.fetchTranslationHistoryFromHost()
      assert.equal(res.ok, false)
      assert.match(res.error, /本地数据库正被占用/)
    }
  )
  await withRealElectronWindow(
    {
      translator_get_history: () => {
        throw new Error('database is locked')
      }
    },
    async () => {
      const zhRes = await translator.fetchTranslationHistoryFromHost()
      assert.equal(zhRes.ok, false)
      assert.equal(zhRes.error, '读取翻译记录失败')

      setRuntimeLocale('en-US')
      try {
        const enRes = await translator.fetchTranslationHistoryFromHost()
        assert.equal(enRes.ok, false)
        assert.match(enRes.error, /database is locked/)
      } finally {
        setRuntimeLocale('zh-CN')
      }
    }
  )
  await withRealElectronWindow({ translator_get_history: () => ({ foo: 1 }) }, async () => {
    const res = await translator.fetchTranslationHistoryFromHost()
    assert.equal(res.ok, false)
    assert.equal(res.error, '客户端返回的翻译记录格式无法识别')
  })
})

test('变量命名：英文原文直接转换，不经过翻译；中文或无英文单词时不生成', () => {
  const direct = translator.buildDirectNamingResult(' user name ')
  assert.equal(direct.translatedText, 'user name')
  assert.equal(direct.sourceLanguage, 'en')
  assert.equal(direct.targetLanguage, 'en')
  assert.equal(translator.englishTextOf(direct), 'user name')
  assert.equal(translator.buildDirectNamingResult('用户名'), null)
  assert.equal(translator.buildDirectNamingResult('!!!'), null)
  assert.equal(translator.buildDirectNamingResult(''), null)

  assert.equal(
    translator.englishTextOf({ originalText: '季度报告', translatedText: 'Quarterly report', sourceLanguage: 'zh-CN', targetLanguage: 'en', engineLabel: '' }),
    'Quarterly report'
  )
  assert.equal(
    translator.englishTextOf({ originalText: 'meeting', translatedText: '会议', sourceLanguage: 'en', targetLanguage: 'zh-CN', engineLabel: '' }),
    'meeting'
  )
  assert.equal(
    translator.englishTextOf({ originalText: 'こんにちは', translatedText: '你好', sourceLanguage: 'ja', targetLanguage: 'zh-CN', engineLabel: '' }),
    ''
  )
})

test('i18n 热切换：切换 zh-CN 与 en-US 时未在客户端提示文案即时更新不冻结', async () => {
  try {
    setRuntimeLocale('zh-CN')
    const zhMsg = translator.getNotInClientMessage()
    assert.match(zhMsg, /[\u4e00-\u9fa5]/)
    const zhNoHost = await translator.translateTextWithHost('hello')
    assert.deepEqual(zhNoHost, { ok: false, error: zhMsg })

    setRuntimeLocale('en-US')
    const enMsg = translator.getNotInClientMessage()
    assert.notEqual(enMsg, zhMsg)
    assert.doesNotMatch(enMsg, /[\u4e00-\u9fa5]/)
    const enNoHost = await translator.translateTextWithHost('hello')
    assert.deepEqual(enNoHost, { ok: false, error: enMsg })
  } finally {
    setRuntimeLocale('zh-CN')
  }
})

test('引擎配置读写：getTranslatorConfigFromHost 与 setTranslatorConfigToHost 正确透传模式', async () => {
  await withRealElectronWindow(
    {
      translator_get_config: () => ({ mode: 'online', enableOnline: true }),
      translator_set_config: ({ mode }) => ({ mode })
    },
    async (calls) => {
      const cfg = await translator.getTranslatorConfigFromHost()
      assert.deepEqual(cfg, { mode: 'online', enableOnline: true })
      const updated = await translator.setTranslatorConfigToHost({ mode: 'offline' })
      assert.deepEqual(updated, { mode: 'offline' })
      assert.deepEqual(calls, [
        { channel: 'translator_get_config', payload: {} },
        { channel: 'translator_set_config', payload: { mode: 'offline' } }
      ])
    }
  )
})

test('客户端翻译失败带细分原因时显示具体可操作提示，不再是“宿主内部错误”', async () => {
  const cases = [
    { code: 'NOT_SUPPORTED', hostCode: 'TRANSLATOR_OFFLINE_NOT_FOUND', zh: /离线词库未收录/, en: /offline dictionary/i },
    { code: 'SERVICE_UNAVAILABLE', hostCode: 'TRANSLATOR_AI_NOT_CONFIGURED', zh: /尚未配置 AI 翻译模型/, en: /No AI translation model/ },
    { code: 'INVALID_REQUEST', hostCode: 'TRANSLATOR_ONLINE_TEXT_TOO_LONG', zh: /最多 500 字/, en: /500 characters/ },
    { code: 'SERVICE_UNAVAILABLE', hostCode: 'TRANSLATOR_NO_AVAILABLE_PROVIDER', zh: /开启在线翻译或配置 AI 模型/, en: /enable online translation/ }
  ]
  try {
    for (const locale of ['zh-CN', 'en-US']) {
      setRuntimeLocale(locale)
      for (const item of cases) {
        await withRealElectronWindow(
          {
            // 宿主消息语言与插件不一致时，也按细分码给出当前语言提示
            translator_translate: () => ({ success: false, error: { code: item.code, message: 'Host message in other language 宿主原文', details: { hostCode: item.hostCode } } })
          },
          async () => {
            const res = await translator.translateTextWithHost('computer')
            assert.equal(res.ok, false)
            assert.match(res.error, locale === 'zh-CN' ? item.zh : item.en)
            assert.doesNotMatch(res.error, /宿主内部错误|Internal host error/)
          }
        )
      }
    }
    setRuntimeLocale('zh-CN')
    // 未在插件映射里的细分原因（如在线接口 HTTP 错误）展示宿主已本地化的具体原文
    await withRealElectronWindow(
      {
        translator_translate: () => ({ success: false, error: { code: 'NETWORK_ERROR', message: '公共在线翻译请求失败（HTTP 503）', details: { hostCode: 'TRANSLATOR_ONLINE_HTTP_ERROR' } } })
      },
      async () => {
        const res = await translator.translateTextWithHost('hello there friend')
        assert.equal(res.error, '公共在线翻译请求失败（HTTP 503）')
      }
    )
  } finally {
    setRuntimeLocale('zh-CN')
  }
})
