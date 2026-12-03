import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import TimestampCommand, {
  tzWorld,
  getTimePeriod,
  isDaylightSavingTime,
  parseZonedDateTime,
  parseWorldReferenceInput,
  formatMeetingSummary,
  FAVORITES_STORAGE_KEY
} from '../dist/index.js'
import { parseTimeInput, formatCompactDateTime } from '../dist/logic.js'

const host = createHost()

test.beforeEach(() => {
  host.reset()
  host.toasts.length = 0
  setRuntimeLocale('zh-CN')
})

test('16 位微秒与 19 位纳秒时间戳自动识别并保持 BigInt 零精度丢失', async () => {
  const us = parseTimeInput('1700000000123456')
  assert.equal(us.valid, true)
  assert.equal(us.detectedPrecision, 'microseconds')
  assert.equal(us.unixSeconds, 1700000000)
  assert.equal(us.unixMilliseconds, 1700000000123)
  assert.equal(us.unixMicroseconds, '1700000000123456')
  assert.equal(us.unixNanoseconds, '1700000000123456000')
  assert.equal(us.utcIso, '2023-11-14T22:13:20.123Z')

  const ns = parseTimeInput('1700000000123456789')
  assert.equal(ns.valid, true)
  assert.equal(ns.detectedPrecision, 'nanoseconds')
  assert.equal(ns.unixSeconds, 1700000000)
  assert.equal(ns.unixMilliseconds, 1700000000123)
  assert.equal(ns.unixMicroseconds, '1700000000123456')
  assert.equal(ns.unixNanoseconds, '1700000000123456789')

  // 17 位与 20 位超长数字应拒绝
  assert.equal(parseTimeInput('17000000000000000').valid, false)
  assert.equal(parseTimeInput('17000000000000000000').valid, false)

  // UI 复制微秒与纳秒精确值
  const view = await mount(TimestampCommand)
  try {
    await view.search('1700000000123456789')
    assert.equal(view.item('item-us').props.title, '1700000000123456')
    assert.equal(view.item('item-ns').props.title, '1700000000123456789')
    await view.run(view.item('item-ns'), '复制纳秒级时间戳')
    assert.equal(host.clipboard.text, '1700000000123456789')
    await view.run(view.item('item-us'), '复制微秒级时间戳')
    assert.equal(host.clipboard.text, '1700000000123456')
  } finally {
    view.unmount()
  }
})

test('日期加减偏移算式解析：支持 now +/-、简写 +/-、基准时间 +/- 与月末安全夹紧', () => {
  const ref = new Date('2026-06-15T10:00:00.000Z')

  const plus7d = parseTimeInput('now + 7d', ref)
  assert.equal(plus7d.valid, true)
  assert.equal(plus7d.detectedPrecision, 'expression')
  assert.equal(plus7d.utcIso, '2026-06-22T10:00:00.000Z')

  const minus3h = parseTimeInput('now - 3h', ref)
  assert.equal(minus3h.valid, true)
  assert.equal(minus3h.utcIso, '2026-06-15T07:00:00.000Z')

  const shorthand = parseTimeInput('+45m', ref)
  assert.equal(shorthand.valid, true)
  assert.equal(shorthand.utcIso, '2026-06-15T10:45:00.000Z')

  const chained = parseTimeInput('now + 1d - 2h + 30m', ref)
  assert.equal(chained.valid, true)
  assert.equal(chained.utcIso, '2026-06-16T08:30:00.000Z')

  const fromUnix = parseTimeInput('1700000000 + 30m', ref)
  assert.equal(fromUnix.valid, true)
  assert.equal(fromUnix.unixSeconds, 1700001800)

  const fromIso = parseTimeInput('2026-06-01T00:00:00Z + 2w', ref)
  assert.equal(fromIso.valid, true)
  assert.equal(fromIso.utcIso, '2026-06-15T00:00:00.000Z')

  // 月末夹紧：2026-01-31 + 1mo -> 2026-02-28，不溢出到 3 月
  const monthClamp = parseTimeInput('2026-01-31 08:00:00 + 1mo', ref)
  assert.equal(monthClamp.valid, true)
  assert.equal(monthClamp.localDateTime, '2026-02-28 08:00:00')

  // 紧凑文件名时间戳输出
  assert.equal(monthClamp.compactDateTime, formatCompactDateTime(monthClamp.date))
  assert.equal(monthClamp.compactDateTime, '20260228_080000')

  // 非法算式拒绝
  for (const bad of ['now +', 'now + 5x', '+7', 'abc + 1d']) {
    assert.equal(parseTimeInput(bad, ref).valid, false, bad)
  }
})

test('昼夜/工作时段识别与南北半球夏令时 (DST) 精准检测', () => {
  assert.equal(getTimePeriod(9), 'work')
  assert.equal(getTimePeriod(17), 'work')
  assert.equal(getTimePeriod(8), 'day')
  assert.equal(getTimePeriod(18), 'day')
  assert.equal(getTimePeriod(21), 'day')
  assert.equal(getTimePeriod(22), 'night')
  assert.equal(getTimePeriod(0), 'night')
  assert.equal(getTimePeriod(5), 'night')

  // 北半球（纽约、伦敦）：7 月 DST，1 月非 DST
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'America/New_York'), true)
  assert.equal(isDaylightSavingTime(new Date('2026-01-15T12:00:00Z'), 'America/New_York'), false)
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'Europe/London'), true)
  assert.equal(isDaylightSavingTime(new Date('2026-01-15T12:00:00Z'), 'Europe/London'), false)

  // 南半球（悉尼）：1 月 DST，7 月非 DST
  assert.equal(isDaylightSavingTime(new Date('2026-01-15T12:00:00Z'), 'Australia/Sydney'), true)
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'Australia/Sydney'), false)

  // 无夏令时地区：恒为 false
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'Asia/Shanghai'), false)
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'Asia/Tokyo'), false)
  assert.equal(isDaylightSavingTime(new Date('2026-07-01T12:00:00Z'), 'UTC'), false)
})

test('夏令时边界校验：拦截春季跳过无效时段，秋季回拨确定性取较早时刻', async () => {
  // 2026-03-08 02:30 在 America/New_York 被夏令时跳过（01:59 -> 03:00）
  assert.equal(parseZonedDateTime('2026-03-08T02:30:00', 'America/New_York'), null)

  const gapResult = parseWorldReferenceInput('2026-03-08 02:30', 'America/New_York')
  assert.equal(gapResult.ok, false)
  assert.match(gapResult.error, /夏令时/)

  // 2026-11-01 01:30 在 America/New_York 出现两次，取较早一次 (EDT UTC-4 -> 05:30Z)
  const fallbackDate = parseZonedDateTime('2026-11-01T01:30:00', 'America/New_York')
  assert.ok(fallbackDate)
  assert.equal(fallbackDate.toISOString(), '2026-11-01T05:30:00.000Z')

  // 表单实测拦截 DST 无效时间
  const view = await mount(tzWorld)
  try {
    await view.dropdown('America/New_York')
    await view.run(null, '换算指定时间…')
    const form = await mountPushed(host)
    try {
      await form.fill('time', '2026-03-08 02:30')
      await form.run(null, '换算时间')
      assert.ok(form.field('time').props.error, 'DST 跳过时段应拦截报错')
      assert.equal(host.pushed.length, 1, '校验失败不应关闭表单')
    } finally {
      form.unmount()
    }
  } finally {
    view.unmount()
  }
})

test('世界时钟收藏置顶持久化至 LocalStorage，重开保持顺序且零假收藏', async () => {
  // 首次打开：无收藏时不渲染「已收藏城市」分组
  const view1 = await mount(tzWorld)
  try {
    await tick()
    assert.doesNotMatch(view1.text(), /已收藏城市/)

    // 收藏纽约与伦敦
    await view1.run(view1.item('America/New_York'), '收藏并置顶城市')
    await view1.run(view1.item('Europe/London'), '收藏并置顶城市')
    assert.match(view1.text(), /已收藏城市 \(2\)/)

    // 校验已写入 LocalStorage
    assert.ok(host.storage.has(FAVORITES_STORAGE_KEY))
    assert.deepEqual(JSON.parse(JSON.parse(host.storage.get(FAVORITES_STORAGE_KEY))), [
      'America/New_York',
      'Europe/London'
    ])

    // 伦敦移至收藏首位
    await view1.run(view1.item('Europe/London'), '移到收藏首位')
    assert.deepEqual(JSON.parse(JSON.parse(host.storage.get(FAVORITES_STORAGE_KEY))), [
      'Europe/London',
      'America/New_York'
    ])
  } finally {
    view1.unmount()
  }

  // 重新挂载后自动恢复收藏顺序且不重复展示同一时区
  const view2 = await mount(tzWorld)
  try {
    await tick()
    assert.match(view2.text(), /已收藏城市 \(2\)/)
    const ids = view2.items().map((item) => item.props.id)
    assert.equal(ids[0], 'Europe/London')
    assert.equal(ids[1], 'America/New_York')
    assert.equal(new Set(ids).size, ids.length, '收藏城市不应在底部列表中重复出现')

    // 取消收藏
    await view2.run(view2.item('Europe/London'), '取消收藏')
    assert.match(view2.text(), /已收藏城市 \(1\)/)
  } finally {
    view2.unmount()
  }
})

test('[异常] LocalStorage 读写故障时如实提示错误并回滚收藏状态', async () => {
  host.faults.storageWrite = new Error('disk full')
  const view = await mount(tzWorld)
  try {
    await tick()
    await view.run(view.item('America/New_York'), '收藏并置顶城市')
    assert.doesNotMatch(view.text(), /已收藏城市/, '写入失败后必须回滚状态')
    assert.equal(host.lastToast().style, 'FAILURE')
  } finally {
    host.faults.storageWrite = null
    view.unmount()
  }
})

test('世界时钟顶栏一键复制多时区会议汇总、+1h/-1h 步进与顶栏双向视图切换', async () => {
  // 先预置收藏：上海、伦敦、旧金山
  host.storage.set(
    FAVORITES_STORAGE_KEY,
    JSON.stringify(JSON.stringify(['Europe/London', 'America/Los_Angeles']))
  )

  const fixedDate = new Date('2026-06-15T09:00:00.000Z')
  const summaryZh = formatMeetingSummary(
    fixedDate,
    [
      { zone: 'Asia/Shanghai', title: '北京 / 上海' },
      { zone: 'Europe/London', title: '伦敦' },
      { zone: 'America/Los_Angeles', title: '旧金山' }
    ],
    'Asia/Shanghai',
    'zh-CN'
  )
  assert.match(summaryZh, /多时区会议时间对照（基准：北京 \/ 上海）/)
  assert.match(summaryZh, /UTC\+08:00 · 办公时段/)
  assert.match(summaryZh, /UTC\+01:00 DST · 办公时段/)
  assert.match(summaryZh, /UTC-07:00 DST · 夜间/)

  setRuntimeLocale('en-US')
  const summaryEn = formatMeetingSummary(
    fixedDate,
    [
      { zone: 'Asia/Shanghai', title: 'Beijing / Shanghai' },
      { zone: 'Europe/London', title: 'London' }
    ],
    'Asia/Shanghai',
    'en-US'
  )
  assert.match(summaryEn, /Meeting Time Across Timezones/)
  assert.ok(!/[\u4e00-\u9fa5]/.test(summaryEn), 'en-US 会议汇总不应含中文')
  setRuntimeLocale('zh-CN')

  // 顶栏按钮：时间戳转换 -> 切世界时钟 -> 复制会议汇总 -> 切回时间戳转换
  const tsView = await mount(TimestampCommand)
  try {
    const wcBtn = tsView.tree().props.filterBar.actions.find((a) => a.id === 'switch-world-clock')
    assert.ok(wcBtn, '时间戳主视图顶栏应有「世界时钟」切换按钮')
    wcBtn.onAction()
    assert.equal(host.pushed.length, 1)

    const wcView = await mountPushed(host)
    try {
      await tick()
      // 验证城市右侧展示时段标签与 DST 标签
      const london = wcView.item('Europe/London')
      assert.ok(
        london.props.accessories.some((acc) => ['办公时段', '白天', '夜间'].includes(acc.tag)),
        `伦敦右侧应展示时段标签，实际: ${JSON.stringify(london.props.accessories)}`
      )

      // 点击顶栏「复制会议汇总」
      const copyBtn = wcView.tree().props.filterBar.actions.find((a) => a.id === 'copy-meeting-summary')
      assert.ok(copyBtn, '世界时钟顶栏应有「复制会议汇总」按钮')
      copyBtn.onAction()
      await tick()
      assert.match(host.clipboard.text, /多时区会议时间对照/)
      assert.match(host.clipboard.text, /Europe\/London/)
      assert.match(host.clipboard.text, /America\/Los_Angeles/)

      // +1h 步进切换到换算时刻模式
      await wcView.run(null, '基准时间 +1 小时')
      assert.match(wcView.tree().props.filterBar.summaryText, /换算时刻/)

      // 点击顶栏「时间戳转换」返回主视图
      const backBtn = wcView.tree().props.filterBar.actions.find((a) => a.id === 'switch-timestamp')
      assert.ok(backBtn, '世界时钟顶栏应有「时间戳转换」切换按钮')
      backBtn.onAction()
      assert.equal(host.pushed.length, 0)
    } finally {
      wcView.unmount()
    }
  } finally {
    tsView.unmount()
  }
})
