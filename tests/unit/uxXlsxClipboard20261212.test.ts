// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { createXlsxClipboard } from '../../src/renderer/documentFiles/office/xlsxClipboardModel'
import { inputValue, parseTsv } from '../../src/renderer/documentFiles/office/xlsxGridModel'

it('clears the last destination cell when a single-column plain paste ends in blank rows', async () => {
  const snapshot = createXlsxClipboard({
    binding: { path: 'example.xlsx', fileVersion: 'v1', bindingVersion: 1 }, sheet: 'Data', anchor: 'A1',
    cells: [[{ value: '新值', display: '新值' }], [{ value: null, display: '' }], [{ value: null, display: '' }]],
  })
  const rows = parseTsv(snapshot.text)
  expect(rows).toEqual([['新值'], [''], ['']])
  const made = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: 'Data', rows: [['新值', '旧值'], [null, 2], [null, 3], [null, '保留']] }],
  })
  const saved = await applyOfficeContent(made.bytes, { format: 'xlsx', operation: 'edit',
    edits: rows.map(([text], index) => ({ sheet: 'Data', cell: 'B' + (index + 1), value: inputValue(text) })),
  })
  const reopened = inspectOfficeContent(saved.bytes, 'xlsx')
  if (reopened.format !== 'xlsx') throw new Error('Expected XLSX')
  const values = new Map(reopened.sheets[0].cells.map(cell => [cell.cell, cell.value]))
  expect(['B1', 'B2', 'B3', 'B4'].map(ref => values.get(ref) ?? null)).toEqual(['新值', null, null, '保留'])
})
