import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { XlsxCellGrid } from '../../src/renderer/documentFiles/office/XlsxCellGrid'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('returns keyboard focus to the already selected cell after leaving the grid', async () => {
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  const hit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200)
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  try {
    const onCommit = vi.fn(async () => true)
    render(<><input aria-label="地址" /><XlsxCellGrid sheetName="Data" selectedCell="A1" rowCount={3} columnCount={3}
      busy={false} gestureVersion="1" cell={() => ({ display: '', editor: '', formula: false })} columnWidth={() => 100}
      onFocus={vi.fn()} onSelection={vi.fn()} onDraft={vi.fn()} onColumnWidth={vi.fn()} onPaste={vi.fn()}
      onCopy={vi.fn()} onCancelCut={vi.fn()} onComposition={vi.fn()} onCommit={onCommit} onFill={vi.fn()} onNotice={vi.fn()} /></>)
    const address = screen.getByLabelText('地址'), cell = screen.getByLabelText('Data!A1')
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => cell })
    address.focus()
    const point = { clientX: 80, clientY: 45, button: 0 }
    fireEvent.mouseDown(cell, { ...point, buttons: 1 })
    fireEvent.mouseUp(cell, point)
    fireEvent.click(cell, point)
    expect(cell).toHaveFocus()
    expect(onCommit).not.toHaveBeenCalled()
    await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Tab' }) })
    expect(screen.getByLabelText('Data!B1')).toHaveFocus()
    expect(onCommit).toHaveBeenCalledTimes(1)
  } finally {
    if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    if (hit) Object.defineProperty(document, 'elementFromPoint', hit)
    else Reflect.deleteProperty(document, 'elementFromPoint')
  }
})
