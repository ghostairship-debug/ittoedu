import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { XlsxSummaryPanel } from '../../src/renderer/documentFiles/office/XlsxProductivityTools'
import { rangeBetween } from '../../src/renderer/documentFiles/office/xlsxGridModel'
import type { Worksheet } from '../../src/shared/workbench/xlsxProductivity'

afterEach(cleanup)

it.each([900, null])('warns about formula preview caches and submits the source fields for recalculation (cached %s)', value => {
  const sheet: Worksheet = { name: 'Main', cells: [
    { cell: 'A1', value: '区域' }, { cell: 'B1', value: '金额' },
    { cell: 'A2', value: '南' }, { cell: 'B2', value, formula: '1+1' },
  ] }
  const commit = vi.fn().mockResolvedValue(true)
  render(<XlsxSummaryPanel sheet={sheet} sheets={[sheet]} cells={new Map(sheet.cells.map(cell => [cell.cell, cell]))}
    area={rangeBetween('A1', 'B2')} disabled={false} commit={commit} onCreated={vi.fn()} onClose={vi.fn()} />)
  expect(screen.getByRole('status')).toHaveTextContent('写入前会重新计算公式')
  fireEvent.click(screen.getByRole('button', { name: '写入新工作表' }))
  expect(commit).toHaveBeenCalledWith([{ type: 'crossSummary', sheet: 'Main', range: 'A1:B2', groupColumn: 1, valueColumn: 2, method: 'sum' }])
})
