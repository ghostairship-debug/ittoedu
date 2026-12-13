import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { shiftFormulaReferences } from '../../src/main/workbench/office/xlsxFormulaReferences'

it('distinguishes mixed quotes in sheet names from formula text and local references', () => {
  const formula = `"A2 ""B2"""&'Lee''s "A2"'!B2&A2`
  const change = { sheet: `Lee's "A2"`, axis: 'column', index: 1, count: 1, deleting: false } as const
  expect(shiftFormulaReferences(formula, 'Summary', change)).toBe(`"A2 ""B2"""&'Lee''s "A2"'!C2&A2`)
  expect(shiftFormulaReferences(formula, 'Summary', { ...change, sheet: 'Summary' })).toBe(`"A2 ""B2"""&'Lee''s "A2"'!B2&B2`)
})

it('keeps a quoted sheet name intact and follows its data when inserting a row', async () => {
  const sheet = '销量 "A1"'
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: sheet, rows: [[7], [13]] },
    { name: '汇总', rows: [[{ formula: `'${sheet}'!$A$2` }]] },
  ] })
  const result = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'insertRows', sheet, index: 2, count: 1 },
  ] })
  const reopened = inspectOfficeContent(result.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[1].cells[0]).toMatchObject({ formula: `'${sheet}'!$A$3`, value: 13 })
})
