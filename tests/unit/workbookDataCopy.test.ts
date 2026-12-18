// @vitest-environment node
import { expect, it } from 'vitest'
import { compareWorkbookData } from '../../src/core/course/workbookDataCopy'

it('uses the published addresses of moved readings without assigning a shared price to the neighbouring gate', () => {
  const name = '场次'
  const old = JSON.stringify({ name, cells: { B2: 20, G2: 20, D2: 3 }, columns: { I2: ['true'] } })
  const next = JSON.stringify({ name, cells: { B2: 18, G2: 26, D2: 999, F2: '外部' }, columns: { I2: ['false'] } })
  const plan = compareWorkbookData({
    sheet: name, assetId: 'book', read: ['B3', 'G3', 'D3'], aliases: { B3: 'B2', G3: 'G2', D3: 'D2' }, values: old,
  }, [{ name, cells: [
    { cell: 'A3', value: '东门' }, { cell: 'B3', value: 21 }, { cell: 'G3', value: 20 },
    { cell: 'D3', value: 4, formula: '容量-实报' },
  ] }], old, next)
  expect(plan.changes).toMatchObject([
    { cell: 'B3', current: 21, base: 20, value: 18, conflict: true },
    { cell: 'G3', value: 26, conflict: false, label: '网页 场次!G2 → 原表 场次!G3' },
  ])
  expect(plan.skipped).toEqual([expect.stringContaining('试算'), expect.stringContaining('公式'), expect.stringContaining('F2')])
})
