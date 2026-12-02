// 单位换算（原 unit-converter 插件已合并进计算器）：注册表、内联换算、单位看板与主计算器联动
import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed } from '../../shared/test-harness.mjs'
import CalculatorCommand, { calcUnit } from '../dist/index.js'
import UnitBoardCommand from '../dist/unit-board.js'
import {
  UNIT_CATEGORIES,
  convertUnitValue,
  evaluateCalculatorQuery,
  formatUnitValue,
  resolveUnitAlias
} from '../dist/calculator-engine.js'
import { CURRENCIES } from '../dist/currency-rates.js'

const host = createHost()
test.beforeEach(() => {
  host.reset()
  setRuntimeLocale('zh-CN')
})

const convert = (value, category, from, to) => {
  const r = convertUnitValue(value, category, from, to)
  assert.equal(r.ok, true, `${value} ${from} -> ${to}`)
  return r.value
}

test('注册表：覆盖原单位换算插件的 9 大分类与全部单位，别名全小写且不重复', () => {
  const expected = {
    length: ['millimeter', 'centimeter', 'meter', 'kilometer', 'inch', 'foot', 'yard', 'mile', 'nautical-mile'],
    mass: ['milligram', 'gram', 'kilogram', 'tonne', 'ounce', 'pound', 'jin', 'liang'],
    area: ['square-millimeter', 'square-centimeter', 'square-meter', 'square-kilometer', 'hectare', 'mu', 'square-inch', 'square-foot', 'square-yard', 'square-mile', 'acre'],
    volume: ['milliliter', 'liter', 'cubic-centimeter', 'cubic-meter', 'teaspoon', 'tablespoon', 'fluid-ounce', 'cup', 'us-pint', 'us-quart', 'gallon', 'imperial-gallon'],
    speed: ['meter-per-second', 'kilometer-per-hour', 'mile-per-hour', 'foot-per-second', 'knot', 'mach'],
    angle: ['degree', 'circle', 'right-angle', 'gradian', 'arcminute', 'arcsecond', 'radian', 'milliradian'],
    digital: ['bit', 'byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'kibibyte', 'mebibyte', 'gibibyte', 'tebibyte'],
    energy: ['joule', 'kilojoule', 'megajoule', 'watt-hour', 'kilowatt-hour', 'calorie', 'kilocalorie', 'british-thermal-unit', 'foot-pound-force'],
    temp: ['celsius', 'fahrenheit', 'kelvin', 'rankine']
  }
  for (const [categoryId, ids] of Object.entries(expected)) {
    const category = UNIT_CATEGORIES.find((c) => c.id === categoryId)
    assert.ok(category, categoryId)
    const present = new Set(category.units.map((u) => u.id))
    for (const id of ids) assert.ok(present.has(id), `${categoryId} 缺少 ${id}`)
    assert.ok(present.has(category.defaultFrom), `${categoryId} 默认单位不存在`)
  }
  const seen = new Map()
  for (const category of UNIT_CATEGORIES) {
    for (const unit of category.units) {
      assert.ok(unit.names['zh-CN'] && unit.names['en-US'], `${unit.id} 缺少双语名称`)
      assert.ok(!/[\u4e00-\u9fa5]/.test(unit.names['en-US']), `${unit.id} 英文名称不能含中文`)
      for (const alias of [...unit.aliases['zh-CN'], ...unit.aliases['en-US']]) {
        assert.equal(alias, alias.toLowerCase(), `${alias} 必须是小写`)
        assert.ok(!seen.has(alias), `别名 ${alias} 同时属于 ${seen.get(alias)} 与 ${unit.id}`)
        seen.set(alias, unit.id)
      }
    }
  }
})

test('注册表：货币代码不会被当成单位，汇率换算不受影响（pound 为旧版既有的质量单位别名）', () => {
  for (const currency of CURRENCIES) {
    assert.equal(resolveUnitAlias(currency.code), null, currency.code)
  }
  assert.equal(evaluateCalculatorQuery('100 usd to cny').type, 'none')
  assert.equal(evaluateCalculatorQuery('100 pound to usd').type, 'none')
  assert.equal(evaluateCalculatorQuery('1 pound to oz').type, 'unit')
})

test('换算精度与原单位换算插件一致（长度、质量、数据、温度、面积、体积、速度、角度、能量）', () => {
  assert.equal(convert(1, 'length', 'meter', 'millimeter'), 1000)
  assert.equal(convert(1, 'length', 'meter', 'kilometer'), 0.001)
  assert.equal(convert(1, 'length', 'inch', 'meter'), 0.0254)
  assert.equal(convert(1, 'length', 'nautical-mile', 'meter'), 1852)
  assert.equal(convert(1, 'mass', 'kilogram', 'gram'), 1000)
  assert.equal(convert(1, 'mass', 'kilogram', 'jin'), 2)
  assert.equal(convert(1, 'mass', 'jin', 'liang'), 10)
  assert.equal(convert(1, 'digital', 'mebibyte', 'kibibyte'), 1024)
  assert.equal(convert(1, 'digital', 'megabyte', 'kilobyte'), 1000)
  assert.equal(convert(1, 'digital', 'byte', 'bit'), 8)
  assert.equal(convert(100, 'temp', 'celsius', 'fahrenheit'), 212)
  assert.equal(convert(0, 'temp', 'celsius', 'kelvin'), 273.15)
  assert.ok(Math.abs(convert(491.67, 'temp', 'rankine', 'celsius')) < 1e-9)
  assert.equal(formatUnitValue(convert(1, 'area', 'mu', 'square-meter'), 4), '666.6667')
  assert.equal(convert(1, 'area', 'hectare', 'mu'), 15)
  assert.equal(formatUnitValue(convert(1, 'volume', 'gallon', 'liter'), 4), '3.7854')
  assert.equal(formatUnitValue(convert(100, 'speed', 'kilometer-per-hour', 'meter-per-second'), 4), '27.7778')
  assert.equal(convert(1, 'speed', 'knot', 'kilometer-per-hour'), 1.852)
  assert.ok(Math.abs(convert(180, 'angle', 'degree', 'radian') - Math.PI) < 1e-12)
  assert.equal(convert(1, 'angle', 'circle', 'degree'), 360)
  assert.equal(convert(1, 'energy', 'kilowatt-hour', 'joule'), 3600000)
  assert.equal(formatUnitValue(convert(1, 'energy', 'kilocalorie', 'calorie'), 6), '1000')
})

test('[异常] 看板换算：未知分类或单位、非有限数、低于绝对零度、上溢与下溢都不返回数值', () => {
  assert.deepEqual(convertUnitValue(1, 'length', 'meter', 'gram'), { ok: false, reason: 'invalid' })
  assert.deepEqual(convertUnitValue(1, 'nope', 'meter', 'meter'), { ok: false, reason: 'invalid' })
  assert.deepEqual(convertUnitValue(Number.NaN, 'length', 'meter', 'meter'), { ok: false, reason: 'invalid' })
  assert.deepEqual(convertUnitValue(Infinity, 'length', 'meter', 'meter'), { ok: false, reason: 'invalid' })
  assert.deepEqual(convertUnitValue(-1, 'temp', 'kelvin', 'celsius'), { ok: false, reason: 'belowAbsoluteZero' })
  assert.deepEqual(convertUnitValue(-500, 'temp', 'fahrenheit', 'kelvin'), { ok: false, reason: 'belowAbsoluteZero' })
  assert.deepEqual(convertUnitValue(1e308, 'length', 'kilometer', 'millimeter'), { ok: false, reason: 'overflow' })
  assert.deepEqual(convertUnitValue(1e-320, 'length', 'millimeter', 'kilometer'), { ok: false, reason: 'overflow' })
  // 0 可以换算（不能用 !value 判空）
  assert.deepEqual(convertUnitValue(0, 'length', 'meter', 'kilometer'), { ok: true, value: 0 })
})

test('formatUnitValue：按小数位舍入，极小值改用科学计数法，-0 显示为 0', () => {
  assert.equal(formatUnitValue(1 / 3, 2), '0.33')
  assert.equal(formatUnitValue(1 / 3, 6), '0.333333')
  assert.equal(formatUnitValue(0.000001, 4), '0.000001')
  assert.equal(formatUnitValue(-0.00001, 2), '-0.00001')
  assert.equal(formatUnitValue(-0.0000001, 0), '0')
  assert.equal(formatUnitValue(12, 99), '12')
  assert.equal(formatUnitValue(Number.NaN, 4), '')
})

test('内联换算：新增分类、中文单位、中文连接词、科学计数法与旧写法保持兼容', () => {
  const cases = {
    '1 acre to m2': '4046.8564 m2',
    '100 km/h to mph': '62.1371 mph',
    '3斤 to kg': '1.5 kg',
    '1亩等于多少平方米': '666.6667 平方米',
    '1公斤转换成斤': '2 斤',
    '180 deg to rad': '3.1416 rad',
    '1 kwh to kj': '3600 kj',
    '1 gallon to l': '3.7854 l',
    '1 mm to km': '0.000001 km',
    '1e3 m to km': '1 km',
    '1 nmi to km': '1.852 km',
    '491.67 r to c': '0 °C',
    '0 c to k': '273.15 K',
    '1 gib to mib': '1024 MiB',
    '1 gigabyte to megabytes': '1000 MB',
    '1 in in cm': '2.54 cm',
    '2 ha to 亩': '30 亩',
    // 旧写法：结果格式不变
    '10km to miles': '6.2137 miles',
    '5kg to lbs': '11.0231 lbs',
    '1024mb to gb': '1 GB',
    '-40c to f': '-40 °F'
  }
  for (const [query, answer] of Object.entries(cases)) {
    const r = evaluateCalculatorQuery(query, { locale: 'zh-CN' })
    assert.equal(r.type, 'unit', query)
    assert.equal(r.error, undefined, `${query}: ${r.error}`)
    assert.equal(r.formattedAnswer, answer, query)
  }
  const r = evaluateCalculatorQuery('3斤 to kg')
  assert.deepEqual(r.unitSource, { categoryId: 'mass', unitId: 'jin', value: 3 })
  assert.match(r.details, /MASS/)
  // px/rem 与进制不属于度量衡，不提供单位看板来源
  assert.equal(evaluateCalculatorQuery('32px to rem').unitSource, undefined)
  assert.equal(evaluateCalculatorQuery('255 to hex').unitSource, undefined)
})

test('[异常] 内联换算：单位类型不一致、低于绝对零度、畸形数字给出明确错误，不认识的单位不当作换算', () => {
  const mismatch = evaluateCalculatorQuery('5 kg to m', { locale: 'zh-CN' })
  assert.equal(mismatch.type, 'unit')
  assert.match(mismatch.error, /单位类型不一致.*MASS.*LENGTH/)
  assert.match(evaluateCalculatorQuery('5 kg to m', { locale: 'en-US' }).error, /Cannot convert between different unit types/)
  assert.match(evaluateCalculatorQuery('-500 c to k').error, /绝对零度/)
  assert.match(evaluateCalculatorQuery('-1 k to c').error, /绝对零度/)
  assert.match(evaluateCalculatorQuery('1.2.3 斤 to kg').error, /数字格式不正确/)
  assert.notEqual(evaluateCalculatorQuery('3 days to hours').type, 'unit')
  assert.notEqual(evaluateCalculatorQuery('1 foo to bar').type, 'unit')
})

test('单位看板：默认长度分类以米为基准列出全部单位，复制带单位结果、纯数值与换算等式', async () => {
  const view = await mount(UnitBoardCommand)
  try {
    assert.equal(view.tree().props.navigationTitle, '单位换算')
    assert.equal(view.tree().props.searchBarAccessory.props.value, 'length')
    assert.equal(view.item('unit-kilometer').props.title, '0.001 km')
    assert.equal(view.item('unit-meter').props.accessories[0].text, '基准单位')
    await view.search('1500')
    assert.equal(view.item('unit-kilometer').props.title, '1.5 km')
    await view.run(view.item('unit-kilometer'), '复制结果（1.5 km）')
    assert.equal(host.clipboard.text, '1.5 km')
    await view.run(view.item('unit-kilometer'), '复制纯数值')
    assert.equal(host.clipboard.text, '1.5')
    await view.run(view.item('unit-kilometer'), '复制换算等式')
    assert.equal(host.clipboard.text, '1500 m = 1.5 km')
  } finally {
    view.unmount()
  }
})

test('单位看板：切换分类、设为基准单位、调整小数位数、算式输入与“数值 + 单位”直接切换基准', async () => {
  const view = await mount(UnitBoardCommand)
  try {
    await view.dropdown('mass')
    assert.equal(view.item('unit-gram').props.title, '1000 g')
    assert.equal(view.item('unit-jin').props.title, '2 斤')
    await view.run(view.item('unit-jin'), '设为基准单位（斤）')
    assert.equal(view.item('unit-kilogram').props.title, '0.5 kg')
    assert.equal(view.item('unit-liang').props.title, '10 两')

    await view.dropdown('length')
    await view.search('1')
    await view.run(view.item('unit-inch'), '保留 2 位小数')
    assert.equal(view.item('unit-inch').props.title, '39.37 in')
    await view.run(view.item('unit-inch'), '保留 6 位小数')
    assert.equal(view.item('unit-inch').props.title, '39.370079 in')

    await view.search('3*4')
    assert.equal(view.item('unit-centimeter').props.title, '1200 cm')

    // 输入“5 kg”：直接以千克为基准换算质量单位，下拉同步显示质量
    await view.search('5 kg')
    assert.equal(view.tree().props.searchBarAccessory.props.value, 'mass')
    assert.equal(view.item('unit-pound').props.title, '11.023113 lb')
    await view.search('1 平方公里')
    assert.equal(view.item('unit-mu').props.title, '1500 亩')
  } finally {
    view.unmount()
  }
})

test('[异常] 单位看板：非法输入与低于绝对零度显示错误行且不可复制，重置后恢复', async () => {
  const view = await mount(UnitBoardCommand)
  try {
    await view.search('abc')
    const err = view.item('unit-input-error')
    assert.match(err.props.title, /请输入有效的数值或算式/)
    assert.ok(!view.items().some((i) => String(i.props.id).startsWith('unit-meter')))
    await view.run(err, '重置为 1')
    assert.equal(view.item('unit-meter').props.title, '1 m')

    await view.dropdown('temp')
    await view.search('-300')
    assert.match(view.item('unit-input-error').props.title, /绝对零度/)
    assert.ok(!view.actions(view.item('unit-input-error')).some((a) => /复制/.test(a.props.title)))
    await view.search('100')
    assert.equal(view.item('unit-fahrenheit').props.title, '212 °F')
    assert.equal(view.item('unit-kelvin').props.title, '373.15 K')

    // 超出范围的单位行不提供复制
    await view.dropdown('length')
    await view.search('1e308')
    const overflow = view.item('unit-millimeter')
    assert.equal(overflow.props.title, '超出数值范围')
    assert.ok(!view.actions(overflow).some((a) => /复制/.test(a.props.title)))
  } finally {
    view.unmount()
  }
})

test('i18n: 英文模式下单位看板无中文残留（含市制单位）', async () => {
  setRuntimeLocale('en-US')
  const view = await mount(() => UnitBoardCommand({ categoryId: 'mass' }))
  try {
    assert.equal(view.tree().props.navigationTitle, 'Unit Converter')
    assert.equal(view.item('unit-jin').props.title, '2 jin')
    assert.ok(!/[\u4e00-\u9fa5]/.test(view.text()), `en-US unit board should not contain CJK: ${view.text()}`)
  } finally {
    view.unmount()
  }
})

test('主计算器联动：换算结果可在单位看板查看全部单位，根动作可打开看板，calc-unit 列出单位分类入口', async () => {
  const main = await mount(CalculatorCommand)
  try {
    await main.search('3斤 to kg')
    const result = main.item('calc-success')
    assert.equal(result.props.title, '= 1.5 kg')
    await main.run(result, '在单位看板中查看全部单位…')
    const board = await mountPushed(host)
    assert.equal(board.tree().props.searchBarAccessory.props.value, 'mass')
    assert.equal(board.item('unit-gram').props.title, '1500 g')
    assert.equal(board.item('unit-jin').props.accessories[0].text, '基准单位')
    board.unmount()

    await main.search('32px to rem')
    assert.ok(!main.actions(main.item('calc-success')).some((a) => a.props.title === '在单位看板中查看全部单位…'))

    await main.run(null, '单位换算看板…')
    const blank = await mountPushed(host)
    assert.equal(blank.tree().props.navigationTitle, '单位换算')
    blank.unmount()
  } finally {
    main.unmount()
  }

  const unit = await mount(calcUnit)
  try {
    const cats = unit.items().filter((i) => String(i.props.id).startsWith('unit-cat-'))
    assert.equal(cats.length, UNIT_CATEGORIES.length)
    await unit.run(unit.item('unit-cat-area'), '打开面积换算看板')
    const board = await mountPushed(host)
    assert.equal(board.tree().props.searchBarAccessory.props.value, 'area')
    assert.equal(board.item('unit-mu').props.title, '0.0015 亩')
    board.unmount()
    // 输入换算得到结果后分类入口收起，减少干扰
    await unit.search('1km to m')
    assert.ok(!unit.items().some((i) => String(i.props.id).startsWith('unit-cat-')))
  } finally {
    unit.unmount()
  }
})
