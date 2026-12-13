// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TableMergeControls } from '../../src/renderer/ui/properties/TableMergeControls'

afterEach(cleanup)

it('连续调整合并区域的两个角后，按表格顺序提交所选行列', () => {
  const table = {
    rows: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }],
    columns: [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }],
  }
  const onMerge = vi.fn()
  const ui = render(<TableMergeControls table={table} onMerge={onMerge} onSplit={vi.fn()} />)
  fireEvent.click(ui.getByText('合并与拆分单元格'))
  fireEvent.change(ui.getByLabelText('起始行'), { target: { value: '2' } })
  fireEvent.change(ui.getByLabelText('起始列'), { target: { value: '2' } })
  fireEvent.change(ui.getByLabelText('结束行'), { target: { value: '1' } })
  fireEvent.click(ui.getByText('合并所选区域'))
  expect(onMerge).toHaveBeenCalledExactlyOnceWith({ rowIds: ['r2', 'r3'], columnIds: ['c2', 'c3'] })
})
