// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { fillRange, rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'

function reopen(bytes: Uint8Array) {
  const view = inspectOfficeContent(bytes, 'xlsx')
  if (view.format !== 'xlsx') throw new Error('Expected XLSX')
  return new Map(view.sheets[0].cells.map(cell => [cell.cell, cell]))
}

async function repeatFill() {
  const { bytes } = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: 'Data', rows: [
      [2, { formula: '$A1*2' }, { formula: '$A1>3' }],
      [5, { formula: '$A2*2' }, { formula: '$A2>3' }],
    ] },
  ] })
  const cells = reopen(bytes)
  expect(cells.get('B2')?.value).toBe(10)
  expect(cells.get('C2')?.value).toBe(true)
  const edits = fillRange(rangeBetween('B1', 'C2'), 'down', ref => ({ formula: cells.get(ref)!.formula! }))
    .map(edit => ({ sheet: 'Data', ...edit }))
  return { bytes, edits }
}

it('keeps the target results and their types on repeated fill with a formatting change', async () => {
  const { bytes, edits } = await repeatFill()
  const result = await applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits: [
    ...edits, { type: 'rangeStyle', sheet: 'Data', range: 'B2:C2', style: { bold: true } },
  ] })
  expect(result.calculation).toBeUndefined()
  const cells = reopen(result.bytes)
  expect(cells.get('B2')).toMatchObject({ formula: '$A2*2', value: 10, style: { bold: true } })
  expect(cells.get('C2')).toMatchObject({ formula: '$A2>3', value: true, style: { bold: true } })
})

it('still recalculates both repeated and changed formulas after an input change', async () => {
  const { bytes, edits } = await repeatFill()
  const result = await applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits: [
    ...edits, { sheet: 'Data', cell: 'A2', value: 7 }, { sheet: 'Data', cell: 'C2', value: { formula: '=$A2*3' } },
  ] })
  expect(result.calculation?.status).toBe('complete')
  const cells = reopen(result.bytes)
  expect(cells.get('B2')).toMatchObject({ formula: '$A2*2', value: 14 })
  expect(cells.get('C2')).toMatchObject({ formula: '$A2*3', value: 21 })
})
