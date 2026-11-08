// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { observedMetricCard } from '../e2e/helpers/observedMetricCard20261108'

beforeEach(() => {
  // Static DOM association test; jsdom supplies no layout engine.
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
})
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })
const read = (html: string, labelPattern = '总成本', value = '1800', unitPattern = '元') => {
  document.body.innerHTML = '<section id="results">' + html + '</section>'
  return observedMetricCard(document.getElementById('results')!, { labelPattern, value, unitPattern,
    otherLabelPatterns: ['总成本', '每日节水'].filter(label => label !== labelPattern) })
}

it.each(['-96', '−96', '-96.00', '− 96.00', '196', '96.5', '0.96'])('rejects %s when the expected quantity is positive 96', display => {
  const result = read('<div><span>预算余量</span><b>' + display + '元</b></div>', '预算余量', '96')
  expect(result.matched).toBe(false)
  expect(result.reason).toBe('value-mismatch')
})

it.each([
  ['96', '96'], ['+96', '96'], ['96.00', '96'],
  ['-96', '-96'], ['−96', '-96'], ['-96.00', '-96'], ['−96', '−96'],
])('matches the signed quantity %s against %s', (display, expected) => {
  expect(read('<div>预算余量：' + display + '元</div>', '预算余量', expected).matched).toBe(true)
})

it.each(['96', '+96', '-196', '−96.5'])('rejects %s when the expected quantity is negative 96', display => {
  const result = read('<div><span>预算余量</span><b>' + display + '元</b></div>', '预算余量', '-96')
  expect(result.matched).toBe(false)
  expect(result.reason).toBe('value-mismatch')
})

it.each(['-￥96', '−¥96', '￥-96', '¥−96', '-￥96.00', '−¥ 96.00'])('rejects the negative currency prefix %s for positive 96', display => {
  for (const html of ['<div>预算余量：' + display + '</div>', '<div><span>预算余量</span><b>' + display + '</b></div>']) {
    expect(read(html, '预算余量', '+96', '(?:元|[¥￥])'))
      .toMatchObject({ matched: false, reason: 'value-mismatch' })
  }
})

it.each([
  ['￥96', '96'], ['+￥96', '96'], ['￥+96', '96'],
  ['-￥96', '-96'], ['−¥96', '-96'], ['￥-96', '-96'], ['¥−96', '-96'], ['-￥96.00', '-96'],
])('matches currency prefix %s with the signed expectation %s', (display, expected) => {
  for (const html of ['<div>预算余量：' + display + '</div>', '<div><span>预算余量</span><b>' + display + '</b></div>']) {
    expect(read(html, '预算余量', expected, '(?:元|[¥￥])').matched).toBe(true)
  }
})

it.each(['￥96', '+￥96', '￥+96'])('rejects the positive currency prefix %s for negative 96', display => {
  expect(read('<div>预算余量：' + display + '</div>', '预算余量', '-96', '(?:元|[¥￥])'))
    .toMatchObject({ matched: false, reason: 'value-mismatch' })
})

// Exact rendered budget result from metric-read-failure-1794156557332.json.
// The status sentence mentions the metric but its 1200 is the budget remainder.
const finalBudgetResult = '<h3>预算实验结果</h3><div id="status" class="status" style="background: rgb(221, 244, 236); color: rgb(20, 125, 101);">可行</div>'
  + '<div class="kpis"><div class="kpi"><div class="l">总成本</div><div class="v" id="cost">1,800 元</div></div>'
  + '<div class="kpi"><div class="l">每日节水</div><div class="v" id="save">420 升/日</div></div>'
  + '<div class="kpi"><div class="l">行动后每日用水</div><div class="v" id="after">8,580 升/日</div></div>'
  + '<div class="kpi"><div class="l">总体节水率</div><div class="v" id="rate">4.67%</div></div>'
  + '<div class="kpi"><div class="l">估算回本天数</div><div class="v" id="payback">857.14 天</div></div></div>'
  + '<div id="feedback" class="hint">预算余量 1,200 元。总成本未超过可用预算。</div>'
  + '<div class="small">教学假设用于练习预算推理；不代表真实成本、节水效果或工程预测。</div>'

it('reads the final budget cost card without treating its remainder feedback sentence as another metric label', () => {
  expect(read(finalBudgetResult)).toMatchObject({ matched: true, cards: [{ text: '总成本1,800 元', valueMatched: true, unitMatched: true }] })
})

it.each([
  ['<div>总成本：999元</div>', 'value-mismatch'],
  ['<div>总成本为999元</div>', 'value-mismatch'],
  ['<div>总成本（升）：1800</div>', 'unit-mismatch'],
])('still rejects an explicit wrong inline card alongside the correct card and explanatory feedback: %s', (card, reason) => {
  expect(read(finalBudgetResult + card)).toMatchObject({ matched: false, reason })
})

it.each([
  '<div><small>总成本</small><strong>1,800 元</strong></div>',
  '<div><span>1,800</span><small> 元总成本</small></div>',
])('reads the exact value and unit in either label/value order: %s', html => {
  expect(read(html)).toMatchObject({ matched: true, cards: [{ valueMatched: true, unitMatched: true }] })
})

it('does not borrow an equal expected value from either neighbouring metric', () => {
  expect(read('<div><strong>1800元</strong><small>总成本</small></div><div><small>每日节水</small><strong>999升</strong></div>', '每日节水', '1800', '升'))
    .toMatchObject({ matched: false, reason: 'value-mismatch', cards: [{ text: '每日节水999升' }] })
  expect(read('<div><small>总成本</small><strong>999元</strong></div><div><strong>1800升</strong><small>每日节水</small></div>'))
    .toMatchObject({ matched: false, reason: 'value-mismatch', cards: [{ text: '总成本999元' }] })
})

it('rejects a shared numeric container containing another metric label', () => {
  expect(read('<div><small>总成本</small><small>每日节水</small><strong>1800元 1800升</strong></div>'))
    .toMatchObject({ matched: false, reason: 'multiple-metrics-in-container', cards: [] })
})

it('checks the unit in the same observed card', () => {
  expect(read('<div><small>总成本</small><strong>1800升</strong></div>'))
    .toMatchObject({ matched: false, reason: 'unit-mismatch' })
})

it('keeps a longer reduction label separate from its monthly-cost neighbour', () => {
  document.body.innerHTML = '<section><div><small>30日费用</small><strong>150元</strong></div><div><strong>96元</strong><small>减少30日费用</small></div></section>'
  expect(observedMetricCard(document.querySelector('section')!, { labelPattern: '30日费用', otherLabelPatterns: ['减少30日费用'], value: '150', unitPattern: '元' }))
    .toMatchObject({ matched: true, cards: [{ text: '30日费用150元' }] })
})

it('reads liters and yuan paired with the same visible reduction-row label', () => {
  document.body.innerHTML = '<section><div><small>30日费用</small><strong>150元</strong></div><div class="change"><span>相对全部未修复减少：</span><b><span>19,200</span> 升</b><b><span>96</span> 元</b></div></section>'
  const root = document.querySelector('section')!, labelPattern = '相对(?:全部|全)未修复减少'
  expect(observedMetricCard(root, { labelPattern, otherLabelPatterns: ['30日费用'], value: '19200', unitPattern: '升' })).toMatchObject({ matched: true })
  expect(observedMetricCard(root, { labelPattern, otherLabelPatterns: ['30日费用'], value: '96', unitPattern: '元' })).toMatchObject({ matched: true })
})

it('does not swap units or borrow a reduction quantity from a neighbouring card', () => {
  document.body.innerHTML = '<section><div><small>30日费用</small><strong>96元</strong></div><div><span>相对全部未修复减少：</span><b>19,200元</b><b>96升</b></div></section>'
  const root = document.querySelector('section')!, labelPattern = '相对(?:全部|全)未修复减少'
  expect(observedMetricCard(root, { labelPattern, otherLabelPatterns: ['30日费用'], value: '19200', unitPattern: '升' })).toMatchObject({ matched: false, reason: 'unit-mismatch' })
  expect(observedMetricCard(root, { labelPattern, otherLabelPatterns: ['30日费用'], value: '96', unitPattern: '元' })).toMatchObject({ matched: false, reason: 'unit-mismatch' })
})

it('reads the actual reduction row with a period qualifier and slash-separated quantities without swapping units', () => {
  const labelPattern = '相对(?:全部|全)未修复(?:状态)?减少(?:[（(]30日漏量[／/]费用[）)])?'
  const row = (value: string) => {
    document.body.innerHTML = '<section><div><small>30日费用</small><b>96元</b></div><div><b>' + value
      + '</b><small>相对全部未修复状态减少（30日漏量 / 费用）</small></div></section>'
    return document.querySelector('section')!
  }
  const actual = row('19,200 升 / 96.00 元')
  expect(observedMetricCard(actual, { labelPattern, otherLabelPatterns: ['30日费用'], value: '19200', unitPattern: '升' })).toMatchObject({ matched: true })
  expect(observedMetricCard(actual, { labelPattern, otherLabelPatterns: ['30日费用'], value: '96', unitPattern: '元' })).toMatchObject({ matched: true })
  const swapped = row('19,200 元 / 96.00 升')
  expect(observedMetricCard(swapped, { labelPattern, otherLabelPatterns: ['30日费用'], value: '19200', unitPattern: '升' })).toMatchObject({ matched: false })
  expect(observedMetricCard(swapped, { labelPattern, otherLabelPatterns: ['30日费用'], value: '96', unitPattern: '元' })).toMatchObject({ matched: false })
})

it('reads a shared fee statement separately from a liters-only reduction card and rejects the wrong fee', () => {
  const labelPattern = '相(?:对|较)(?:全部|全)未修复(?:状态)?减少'
  const observe = (fee: number) => {
    document.body.innerHTML = '<section><div><span>相对全部未修复减少</span><b>19,200 升/30日</b></div>'
      + '<div><span>30日费用</span><b>96元</b></div><div>相较全部未修复，减少 19,200 升 / ' + fee + '.00 元（30日）。</div></section>'
    return observedMetricCard(document.querySelector('section')!, { labelPattern, otherLabelPatterns: ['30日费用'], value: '96', unitPattern: '元', sharedRow: true })
  }
  expect(observe(96)).toMatchObject({ matched: true })
  expect(observe(95)).toMatchObject({ matched: false, reason: 'value-mismatch' })
})

it.each([
  ['96.00', '元', true, 'matched'],
  ['95.00', '元', false, 'value-mismatch'],
  ['96.00', '升', false, 'unit-mismatch'],
])('reads the actual monthly fee-first reduction label without borrowing value/unit: %s %s', (fee, unit, matched, reason) => {
  // Actual metric-read-failure-1794156975828.json result HTML; only the fee/unit
  // parameters vary in the two negative cases. Monthly cost is a separate card.
  document.body.innerHTML = '<section><h2>漏损实验结果</h2><div class="big">随输入与修复状态即时更新 · 30日总量按每日×30计算</div>'
    + '<div class="metrics"><div class="metric"><span>每日总漏量</span><b id="mDaily">1,000</b> <small>升/日</small></div>'
    + '<div class="metric"><span>30日总漏量</span><b id="m30">30,000</b> <small>升/30日</small></div>'
    + '<div class="metric"><span>30日费用</span><b id="mCost">150.00</b> <small>元/30日</small></div>'
    + '<div class="metric"><span>相对全未修复减少</span><b id="mSaved">19,200</b> <small>升/30日</small></div></div>'
    + '<div class="delta">相对全未修复状态，30日费用减少 <b id="mSavedCost">' + fee + '</b> ' + unit + '。</div>'
    + '<div class="formula">计算：场所日漏量=max(0,实测−正常)×持续小时；修复选中时该处漏量=0。30日费用=30日总漏量×单位水费。</div>'
    + '<div class="actions"><button class="reset" id="reset" type="button">重置漏损实验</button>'
    + '<span class="status" id="status" role="status">已修复 1 处 · 保留原输入用于比较</span></div></section>'
  const labelPattern = '(?:减少(?:的)?(?:30日)?费用|30日(?:减少|节省)(?:的)?费用|(?:减少|节省)(?:的)?费用|(?:30日)?费用(?:减少|节省))'
  expect(observedMetricCard(document.querySelector('section')!, { labelPattern, value: '96', unitPattern: '(?:元|[¥￥])',
    otherLabelPatterns: ['每日总漏量', '30日总漏量', '30日费用', '相对(?:全部|全)未修复减少'] }))
    .toMatchObject({ matched, reason })
})
