// 人民币大写与中文数字（原 chinese-number-converter 插件已合并进计算器）：算法与 calc-rmb 视图
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed } from '../../shared/test-harness.mjs'
import CalculatorCommand, { calcRmb } from '../dist/index.js'
import {
  DEFAULT_TICKET_RULES,
  chineseToNumber,
  convertChineseNumberInput,
  numberToChinese,
  numberToTicketUppercase,
  parseArabicDecimal,
  parseChineseNumber
} from '../dist/chinese-number.js'

const host = createHost()
test.beforeEach(() => {
  host.reset()
  setRuntimeLocale('zh-CN')
})

const rules = (patch) => ({ ...DEFAULT_TICKET_RULES, ...patch })

test('数字转中文小写 / 中文大写：零与跨级（亿、万、千）、负数与小数', () => {
  assert.equal(numberToChinese('12345.67', 'lower'), '一万二千三百四十五点六七')
  assert.equal(numberToChinese('12345.67', 'upper'), '壹万贰仟叁佰肆拾伍点陆柒')
  assert.equal(numberToChinese('100200300.5', 'lower'), '一亿零二十万零三百点五')
  assert.equal(numberToChinese('100200300.5', 'upper'), '壹亿零贰拾万零叁佰点伍')
  assert.equal(numberToChinese('10', 'lower'), '十')
  assert.equal(numberToChinese('10', 'upper'), '壹拾')
  assert.equal(numberToChinese('-0.00'), '零点零零')
  assert.equal(numberToChinese('-3.5'), '负三点五')
  assert.equal(numberToChinese('１，２３４'), '一千二百三十四')
  assert.equal(numberToChinese('9999999999999999', 'upper'), '玖仟玖佰玖拾玖兆玖仟玖佰玖拾玖亿玖仟玖佰玖拾玖万玖仟玖佰玖拾玖')
})

test('票据大写：默认规则、人民币前缀、圆、正、零元与三种分位处理', () => {
  assert.equal(numberToTicketUppercase('12345.67'), '壹万贰仟叁佰肆拾伍元陆角柒分')
  assert.equal(numberToTicketUppercase('500'), '伍佰元整')
  assert.equal(numberToTicketUppercase('10.05'), '壹拾元零伍分')
  assert.equal(numberToTicketUppercase('0.05'), '零元伍分')
  assert.equal(numberToTicketUppercase('0.05', rules({ showZeroYuan: false })), '伍分')
  assert.equal(numberToTicketUppercase('0', rules({ showZeroYuan: false })), '零元整')
  assert.equal(numberToTicketUppercase('500', rules({ currencyPrefix: true, formalYuan: true, wholeAlt: true })), '人民币伍佰圆正')
  assert.equal(numberToTicketUppercase('-1.2', rules({ currencyPrefix: true })), '负人民币壹元贰角')
  assert.equal(numberToTicketUppercase('10.555', rules({ roundingMode: 'half-up' })), '壹拾元伍角陆分')
  assert.equal(numberToTicketUppercase('10.555', rules({ roundingMode: 'truncate' })), '壹拾元伍角伍分')
  assert.equal(numberToTicketUppercase('0.995', rules({ roundingMode: 'half-up' })), '壹元整')
  assert.equal(numberToTicketUppercase('-0.001', rules({ roundingMode: 'truncate' })), '零元整')
  assert.throws(() => numberToTicketUppercase('10.555'), /精确到分/)
  assert.throws(() => numberToTicketUppercase('9999999999999999.995', rules({ roundingMode: 'half-up' })), /超过 16 位/)
})

test('中文数字转阿拉伯数字：小写、大写、票据金额、负数、逐位写法与人民币前缀', () => {
  assert.equal(chineseToNumber('壹万贰仟叁佰肆拾伍点陆柒'), '12345.67')
  assert.equal(chineseToNumber('一万二千三百四十五点六七'), '12345.67')
  assert.equal(chineseToNumber('壹万贰仟叁佰肆拾伍元陆角柒分'), '12345.67')
  assert.equal(chineseToNumber('伍佰元整'), '500')
  assert.equal(chineseToNumber('人民币伍佰圆正'), '500')
  assert.equal(chineseToNumber('负五万零三'), '-50003')
  assert.equal(chineseToNumber('一二三'), '123')
  assert.equal(chineseToNumber('零元伍分'), '0.05')
  assert.equal(chineseToNumber('伍分'), '0.05')
})

test('口语省略写法：单位后直接跟一位数字且中间没有“零”时按下一级单位计权', () => {
  const colloquial = {
    三百五: '350', 一千二: '1200', 一万五: '15000', 一百一: '110', 叁佰伍: '350', 两千五: '2500',
    一万二千五: '12500', 一千二百三: '1230', 一亿五: '150000000', 十万五: '105000', 一千二万: '12000000',
    负一万五: '-15000', 三百五元: '350'
  }
  for (const [input, expected] of Object.entries(colloquial)) {
    const parsed = parseChineseNumber(input)
    assert.equal(parsed.value, expected, input)
    assert.equal(parsed.colloquial, true, `${input} 应标记为口语省略写法`)
  }
  const standard = {
    三百零五: '305', 一千零二: '1002', 一万零五: '10005', 一亿零五: '100000005', 一万二千零五: '12005',
    二十五: '25', 十五: '15', 一万五千: '15000', 一亿五万: '100050000', 两千五百万: '25000000', 叁佰伍拾元: '350'
  }
  for (const [input, expected] of Object.entries(standard)) {
    const parsed = parseChineseNumber(input)
    assert.equal(parsed.value, expected, input)
    assert.equal(parsed.colloquial, false, `${input} 不应标记为口语省略写法`)
  }
})

test('[异常] 非法输入、位序错误、分隔符与 16 位上限给出明确错误', () => {
  assert.throws(() => parseArabicDecimal(''), /请输入有效数字/)
  assert.throws(() => chineseToNumber(''), /请输入中文数字/)
  assert.throws(() => parseArabicDecimal('abc123'), /不是有效的十进制数字格式/)
  assert.throws(() => chineseToNumber('一百块钱'), /包含无法识别的中文数字字符/)
  assert.throws(() => parseArabicDecimal('1,23,456'), /千位分隔符位置不正确/)
  assert.throws(() => parseArabicDecimal('12345678901234567'), /整数部分最多支持 16 位数字/)
  assert.throws(() => chineseToNumber('三百五五'), /不能连续出现多个数字/)
  assert.throws(() => chineseToNumber('三五百'), /不能连续出现多个数字/)
  assert.throws(() => chineseToNumber('三百零'), /无意义的零结尾/)
  assert.throws(() => chineseToNumber('一万五万'), /万、亿、兆的顺序不正确/)
  assert.throws(() => chineseToNumber('五负'), /负号位置不正确/)
  assert.throws(() => chineseToNumber('一点二点三'), /只能包含一个小数点/)
  assert.throws(() => chineseToNumber('伍佰元整伍分'), /票据金额格式|整或正/)
  assert.equal(chineseToNumber('九千九百九十九兆九千九百九十九亿九千九百九十九万九千九百九'), '9999999999999990')
  assert.throws(() => chineseToNumber('九万兆五'), /万、亿、兆的顺序不正确|16 位/)
  setRuntimeLocale('en-US')
  assert.throws(() => chineseToNumber('三百五五'), /Digits cannot appear consecutively/)
})

test('双向转换：票据大写单独失败（精确到分）时其余结果照常给出', () => {
  const fromArabic = convertChineseNumberInput('3.14159')
  assert.equal(fromArabic.source, 'arabic')
  assert.match(fromArabic.rows[0].error, /精确到分/)
  assert.equal(fromArabic.rows[1].value, '叁点壹肆壹伍玖')
  const fromChinese = convertChineseNumberInput('三百五')
  assert.equal(fromChinese.source, 'chinese')
  assert.deepEqual(fromChinese.rows.map((r) => r.value), ['350', '叁佰伍拾元整', '叁佰伍拾', '三百五十'])
  assert.equal(fromChinese.rows[0].colloquial, true)
})

test('calc-rmb 视图：数字输入给出票据大写、中文大写、中文小写，可复制、粘贴与复制对照', async () => {
  const view = await mount(calcRmb)
  try {
    await view.search('12345.67')
    assert.equal(view.item('rmb-result').props.title, '壹万贰仟叁佰肆拾伍元陆角柒分')
    assert.equal(view.item('rmb-upper').props.title, '壹万贰仟叁佰肆拾伍点陆柒')
    assert.equal(view.item('rmb-lower').props.title, '一万二千三百四十五点六七')
    await view.run(view.item('rmb-upper'), '复制中文大写')
    assert.equal(host.clipboard.text, '壹万贰仟叁佰肆拾伍点陆柒')
    await view.run(view.item('rmb-result'), '复制完整对照（输入 = 结果）')
    assert.equal(host.clipboard.text, '12345.67 = 壹万贰仟叁佰肆拾伍元陆角柒分')
    await view.run(view.item('rmb-lower'), '粘贴到前台应用')
    assert.deepEqual(host.clipboard.pasted.at(-1), '一万二千三百四十五点六七')
  } finally {
    view.unmount()
  }
})

test('calc-rmb 视图：中文输入首行为阿拉伯数字并提示口语省略，规范写法不提示', async () => {
  const view = await mount(calcRmb)
  try {
    await view.search('三百五')
    const arabic = view.item('rmb-arabic')
    assert.equal(arabic.props.title, '350')
    assert.match(arabic.props.subtitle, /口语省略写法.*三百五十/)
    assert.equal(view.item('rmb-result').props.title, '叁佰伍拾元整')
    await view.run(arabic, '复制阿拉伯数字')
    assert.equal(host.clipboard.text, '350')
    await view.search('一千零二')
    assert.equal(view.item('rmb-arabic').props.subtitle, '阿拉伯数字')
  } finally {
    view.unmount()
  }
})

test('calc-rmb 视图：票据规则在动作面板与规则区切换并立即生效', async () => {
  const view = await mount(calcRmb)
  try {
    await view.search('500')
    await view.run(view.item('rmb-result'), '币种前缀：无')
    assert.equal(view.item('rmb-result').props.title, '人民币伍佰元整')
    await view.run(view.item('rmb-rule-yuan'), '切换此规则')
    await view.run(view.item('rmb-rule-whole'), '切换此规则')
    assert.equal(view.item('rmb-result').props.title, '人民币伍佰圆正')
    assert.match(String(host.lastToast().title), /已切换：整额后缀：正/)

    await view.search('0.05')
    await view.run(view.item('rmb-rule-zero-yuan'), '切换此规则')
    assert.equal(view.item('rmb-result').props.title, '人民币伍分')

    // 精确到分：小数超过两位时票据大写行报错且不可复制，中文大写照常；切到四舍五入后恢复
    await view.search('10.555')
    const failed = view.item('rmb-result')
    assert.match(failed.props.title, /精确到分/)
    assert.ok(!view.actions(failed).some((a) => a.props.title === '复制大写金额'))
    assert.equal(view.item('rmb-upper').props.title, '壹拾点伍伍伍')
    await view.run(failed, '分位处理：精确到分（超过两位小数时报错）')
    assert.equal(view.item('rmb-result').props.title, '人民币壹拾圆伍角陆分')
    await view.run(view.item('rmb-rule-rounding'), '切换此规则')
    assert.equal(view.item('rmb-result').props.title, '人民币壹拾圆伍角伍分')
  } finally {
    view.unmount()
  }
})

test('[异常] calc-rmb 视图：无法解析的输入显示错误行且不出现结果行，清空后回到示例', async () => {
  const view = await mount(calcRmb)
  try {
    await view.search('三百五五')
    const err = view.item('rmb-error')
    assert.match(err.props.title, /不能连续出现多个数字/)
    assert.ok(!view.items().some((i) => i.props.id === 'rmb-result'))
    await view.search('1,23')
    assert.match(view.item('rmb-error').props.title, /千位分隔符/)
    await view.run(view.item('rmb-error'), '清空输入')
    assert.ok(view.item('rmb-input'))
    const examples = view.items().filter((i) => String(i.props.id).startsWith('rmb-eg-')).map((i) => i.props.title)
    assert.ok(examples.includes('12345.67'))
    assert.ok(examples.includes('三百五'))
    await view.run(view.item('rmb-eg-0'), '带入示例')
    assert.equal(view.item('rmb-result').props.title, '壹万贰仟叁佰肆拾伍元陆角柒分')
  } finally {
    view.unmount()
  }
})

test('i18n: 英文模式下大写金额视图的空闲态、示例与规则区无中文残留', async () => {
  setRuntimeLocale('en-US')
  const view = await mount(calcRmb)
  try {
    assert.ok(!/[\u4e00-\u9fa5]/.test(view.text()), `en-US rmb idle view should not contain CJK: ${view.text()}`)
    assert.ok(view.item('rmb-rule-rounding'))
    await view.search('abc')
    assert.equal(view.item('rmb-error').props.title, 'Not a valid decimal number')
  } finally {
    view.unmount()
  }
})

test('主计算器联动：普通数字结果可一键转为人民币大写，科学计数法结果不提供', async () => {
  const main = await mount(CalculatorCommand)
  try {
    await main.search('1200*3.5')
    await main.run(main.item('calc-success'), '转为人民币大写…')
    const rmb = await mountPushed(host)
    assert.equal(rmb.tree().props.searchText, '4200')
    assert.equal(rmb.item('rmb-result').props.title, '肆仟贰佰元整')
    rmb.unmount()
    await main.search('2^100')
    assert.ok(!main.actions(main.item('calc-success')).some((a) => a.props.title === '转为人民币大写…'))
  } finally {
    main.unmount()
  }
})
