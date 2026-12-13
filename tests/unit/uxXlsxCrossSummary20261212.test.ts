// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import { crossSummary, indexWorksheet, summaryEdits } from '../../src/renderer/documentFiles/office/xlsxProductivity'

it('keeps missing row and column keys separate from literal blank labels in saved summaries', async () => {
  const source = await applyOfficeContent(undefined, {
    operation: 'create', format: 'xlsx', sheets: [{ name: '明细', rows: [
      ['区域', '项目', '金额'],
      [null, '（空白）', 10],
      ['（空白）', null, 20],
      [null, '（空白）', 5],
    ] }],
  })
  const data = inspectOfficeContent(source.bytes, 'xlsx')
  if (data.format !== 'xlsx') throw new Error('Expected XLSX')
  const sheet = data.sheets[0]
  const rows = crossSummary(sheet, indexWorksheet(sheet).cells, rangeBetween('A1', 'C4'), 1, 2, 3, 'sum')
  expect(rows).toEqual([
    ['区域', '（空白）', '（空白单元格）'],
    ['（空白单元格）', 15, null],
    ['（空白）', null, 20],
  ])
  const { edits } = summaryEdits(rows, [sheet.name])
  const saved = await applyOfficeContent(source.bytes, { operation: 'edit', format: 'xlsx', edits })
  const reopened = inspectOfficeContent(saved.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  expect(reopened.sheets[1].cells.map(({ cell, value }) => [cell, value])).toEqual([
    ['A1', '区域'], ['B1', '（空白）'], ['C1', '（空白单元格）'],
    ['A2', '（空白单元格）'], ['B2', 15], ['A3', '（空白）'], ['C3', 20],
  ])
})
