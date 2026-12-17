import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkbookCellPicker, worksheetChoices } from '../../src/renderer/documentFiles/office/WorkbookCellPicker'
import type { Worksheet } from '../../src/shared/workbench/xlsxProductivity'

const sheet: Worksheet = {
  name: '报名', hiddenRows: [2], hiddenColumns: [{ min: 2, max: 2 }],
  cells: [{ cell: 'A1', value: '班级' }, { cell: 'A2', value: '隐藏行' }, { cell: 'B1', value: '隐藏列' },
    { cell: 'A3', value: 0 }, { cell: 'C3', value: 0.65, display: '65%' }, { cell: 'D3', value: '多\n行' }],
}
const cells = worksheetChoices(sheet)
const button = (name: string) => screen.getByRole('button', { name })
const cell = (address: string) => document.querySelector<HTMLElement>('[data-pick-cell="' + address + '"]')!
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('uses display text, preserves zero and commits only the chosen visible coordinate', () => {
  expect(cells).toEqual([{ cell: 'A1', value: '班级' }, { cell: 'A3', value: '0' }, { cell: 'C3', value: '65%' }])
  expect(worksheetChoices({ ...sheet, state: 'hidden' })).toEqual([])
  const onPick = vi.fn()
  render(<WorkbookCellPicker sheet={sheet.name} cells={cells} onPick={onPick} />)
  expect(screen.queryByRole('grid')).toBeNull()
  fireEvent.click(button('从表中点选'))
  fireEvent.click(cell('B1'))
  expect(button('使用选区')).toBeDisabled()
  fireEvent.click(cell('C3'))
  expect(cell('C3')).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('status')).toHaveTextContent('C365%')
  expect(onPick).not.toHaveBeenCalled()
  fireEvent.click(button('使用选区'))
  expect(onPick).toHaveBeenCalledExactlyOnceWith('C3')
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('normalizes reverse drags across empty positions, extends by keyboard and cancels only the inner dialog', () => {
  const outer = vi.fn(), onPick = vi.fn()
  render(<dialog open aria-label="关联 Excel" onCancel={outer} onKeyDown={outer}>
    <WorkbookCellPicker sheet={sheet.name} cells={cells} range value="$C$3" onPick={onPick} />
  </dialog>)
  fireEvent.click(button('从表中框选'))
  const dialog = screen.getByRole('dialog', { name: '选择区域' })
  expect(dialog.parentElement).toBe(document.body)
  expect(cell('C3')).toHaveAttribute('aria-selected', 'true')
  fireEvent.mouseDown(cell('C3'), { button: 0 })
  fireEvent.mouseEnter(cell('A1'))
  fireEvent.mouseUp(cell('A1'))
  expect(screen.getByRole('status')).toHaveTextContent('A1:C3')
  expect(cell('B2')).toHaveAttribute('aria-selected', 'true')
  fireEvent.keyDown(screen.getByRole('grid'), { key: 'Escape' })
  expect(screen.queryByRole('grid')).toBeNull()
  fireEvent.click(button('从表中框选'))
  fireEvent(screen.getByRole('dialog', { name: '选择区域' }), new Event('cancel', { bubbles: true, cancelable: true }))
  expect(screen.queryByRole('grid')).toBeNull()
  expect(outer).not.toHaveBeenCalled()
  expect(onPick).not.toHaveBeenCalled()
  fireEvent.click(button('从表中框选'))
  const grid = screen.getByRole('grid')
  fireEvent.keyDown(grid, { key: 'ArrowLeft', shiftKey: true })
  fireEvent.keyDown(grid, { key: 'ArrowUp', shiftKey: true })
  fireEvent.keyDown(grid, { key: 'Enter' })
  expect(onPick).toHaveBeenCalledExactlyOnceWith('B2:C3')
  expect(screen.getByRole('dialog', { name: '关联 Excel' })).toBeVisible()
})

it('windows both axes of a sparse large worksheet and never truncates the available readings', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ cell: 'A' + (i + 1), value: i }))
  const choices = worksheetChoices({ name: '大表', cells: [...rows, { cell: 'Z1000', value: '最后一格' }] })
  expect(choices).toHaveLength(501)
  const onPick = vi.fn()
  render(<WorkbookCellPicker sheet="大表" cells={choices} onPick={onPick} />)
  fireEvent.click(button('从表中点选'))
  expect(document.querySelectorAll('[data-pick-cell]').length).toBeLessThan(250)
  expect(cell('Z1000')).toBeNull()
  fireEvent.scroll(screen.getByRole('grid'), { target: { scrollTop: 30 * 995, scrollLeft: 116 * 21 } })
  fireEvent.click(cell('Z1000'))
  expect(screen.getByRole('status')).toHaveTextContent('最后一格')
  fireEvent.click(button('取消'))
  expect(onPick).not.toHaveBeenCalled()
})
