import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { XlsxFindBar, XlsxSummaryPanel } from '../../src/renderer/documentFiles/office/XlsxProductivityTools'
import { rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { SheetEdit, Worksheet } from '../../src/shared/workbench/xlsxProductivity'

afterEach(cleanup)

function read(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'xlsx')
  if (result.format !== 'xlsx') throw new Error('Expected a workbook')
  return result.sheets
}

it('keeps selected areas on the original worksheet when another tab takes its old name', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: '明细', rows: [['待核', '待核'], ['待核'], ['待核', { formula: '"待核"' }]] },
    { name: '另表', rows: [['待核', '待核'], ['待核'], ['待核']] },
  ] })
  const before = read(initial.bytes)
  const commit = vi.fn(async (_edits: SheetEdit[]) => true)
  const props = { scope: { sheet: '明细', areas: ['A1', 'A3:B3'] }, showReplace: true, disabled: false, commit,
    onJump: vi.fn(), onClose: vi.fn(), onReplaceChange: vi.fn() }
  const view = render(<XlsxFindBar {...props} sheet={before[0]} sheets={before} />)
  fireEvent.change(screen.getByLabelText('查找内容'), { target: { value: '待核' } })
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '已核' } })
  const renamed = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'sheetRename', sheet: '明细', name: '七月' }, { type: 'sheetRename', sheet: '另表', name: '明细' },
  ] })
  const current = read(renamed.bytes)
  view.rerender(<XlsxFindBar {...props} sheet={current[1]} sheets={current} />)
  expect(screen.getByRole('button', { name: /全部替换/ })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '下一处' }))
  expect(props.onJump).toHaveBeenCalledWith(expect.objectContaining({ sheet: '七月', cell: 'A1' }))
  view.rerender(<XlsxFindBar {...props} sheet={current[0]} sheets={current} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全部替换/ })) })
  const applied = await applyOfficeContent(renamed.bytes, { format: 'xlsx', operation: 'edit', edits: commit.mock.calls[0][0] })
  const [original, other] = read(applied.bytes)
  expect(original.cells.map(cell => cell.value)).toEqual(['已核', '待核', '待核', '已核', '待核'])
  expect(original.cells[4].formula).toBe('"待核"')
  expect(other.cells).toEqual(current[1].cells)
  expect(screen.getByRole('option', { name: /选区/ })).toHaveTextContent('七月')
})

it('does not overwrite new search results when a previous replacement finishes', async () => {
  const sheet: Worksheet = { name: '明细', cells: [{ cell: 'A1', value: '待核' }] }
  let finish!: (ok: boolean) => void
  const pending = new Promise<boolean>(resolve => { finish = resolve })
  render(<XlsxFindBar sheet={sheet} sheets={[sheet]} disabled={false} showReplace commit={() => pending}
    onClose={vi.fn()} onJump={vi.fn()} onReplaceChange={vi.fn()} />)
  const search = screen.getByLabelText('查找内容')
  fireEvent.change(search, { target: { value: '待核' } })
  fireEvent.click(screen.getByRole('button', { name: /全部替换/ }))
  fireEvent.change(search, { target: { value: '' } })
  fireEvent.change(search, { target: { value: '其他' } })
  await act(async () => { finish(true); await pending })
  expect(screen.getByRole('status')).toHaveTextContent('0 处')
})

it('does not transfer a deleted sheet selection to a new sheet reusing its name, XML part and sheet ID', async () => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: '保留', rows: [['记录']] }, { name: '明细', rows: [['待核']] },
  ] })
  const before = read(initial.bytes)
  const props = { scope: { sheet: '明细', areas: ['A1:A2'] }, showReplace: true, disabled: false, commit: vi.fn(),
    onJump: vi.fn(), onClose: vi.fn(), onReplaceChange: vi.fn() }
  const view = render(<XlsxFindBar {...props} sheet={before[1]} sheets={before} />)
  fireEvent.change(screen.getByLabelText('查找内容'), { target: { value: '待核' } })
  const deleted = await applyOfficeContent(initial.bytes, { format: 'xlsx', operation: 'edit', edits: [{ type: 'sheetDelete', sheet: '明细' }] })
  const kept = read(deleted.bytes)
  view.rerender(<XlsxFindBar {...props} sheet={kept[0]} sheets={kept} />)
  const added = await applyOfficeContent(deleted.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'sheetAdd', name: '明细' }, { sheet: '明细', cell: 'A1', value: '待核' },
  ] })
  const after = read(added.bytes)
  expect(after[1]).toMatchObject({ part: before[1].part, sheetId: before[1].sheetId })
  view.rerender(<XlsxFindBar {...props} sheet={after[1]} sheets={after} />)
  expect(screen.getByRole('button', { name: /全部替换/ })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('查找范围'), { target: { value: 'sheet' } })
  expect(screen.getByRole('button', { name: /全部替换/ })).toBeEnabled()
})

it.each([false, true])('keeps a replaced worksheet out of the old selection when only the final snapshot arrives (split batch %s)', async split => {
  const initial = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [
    { name: '保留', rows: [['记录']] }, { name: '明细', rows: [['待核']] },
  ] })
  const before = read(initial.bytes)
  let bytes = initial.bytes
  const commit = async (edits: SheetEdit[]) => {
    bytes = (await applyOfficeContent(bytes, { format: 'xlsx', operation: 'edit', edits })).bytes
    return true
  }
  let replace: Promise<boolean> | undefined
  const props = { scope: { sheet: '明细', areas: ['A1:A2'] }, showReplace: true, disabled: false,
    commit: (edits: SheetEdit[]) => (replace = commit(edits)),
    onJump: vi.fn(), onClose: vi.fn(), onReplaceChange: vi.fn() }
  const view = render(<XlsxFindBar {...props} sheet={before[1]} sheets={before} />)
  fireEvent.change(screen.getByLabelText('查找内容'), { target: { value: '待核' } })
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '误写' } })
  const edits: SheetEdit[] = [{ type: 'sheetDelete', sheet: '明细' }]
  if (split) edits.push({ type: 'replaceText', sheets: ['保留'], oldText: '记录', text: '更新' })
  edits.push({ type: 'sheetAdd', name: '明细' }, { sheet: '明细', cell: 'A1', value: '待核' })
  await commit(edits)
  const after = read(bytes)
  view.rerender(<XlsxFindBar {...props} sheet={after[1]} sheets={after} />)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全部替换/ })); await replace })
  expect(read(bytes)[1].cells[0].value).toBe('待核')
  expect(after[1].sheetId).not.toBe(before[1].sheetId)
  expect(screen.getByRole('button', { name: /全部替换/ })).toBeDisabled()
  expect(after[0].cells[0].value).toBe(split ? '更新' : '记录')
})

it('shows displayed dates and boolean headers in the summary field pickers', () => {
  const sheet: Worksheet = { name: '明细', cells: [
    { cell: 'A1', value: true }, { cell: 'B1', value: 45292, display: '2024-01-01' },
    { cell: 'A2', value: '华北' }, { cell: 'B2', value: 10 },
  ] }
  render(<XlsxSummaryPanel sheet={sheet} sheets={[sheet]} cells={new Map(sheet.cells.map(c => [c.cell, c]))}
    area={rangeBetween('A1', 'B2')} disabled={false} commit={vi.fn()} onCreated={vi.fn()} onClose={vi.fn()} />)
  const fields = screen.getByLabelText('汇总字段')
  expect(fields).toHaveTextContent('B · 2024-01-01')
  expect(fields).toHaveTextContent('A · true')
})
