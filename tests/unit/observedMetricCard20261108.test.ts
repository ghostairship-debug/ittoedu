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
