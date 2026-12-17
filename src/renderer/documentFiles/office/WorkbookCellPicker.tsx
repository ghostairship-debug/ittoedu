import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Table2 } from 'lucide-react'
import { displayCell } from '../../../shared/workbench/officeCellValue'
import { cellName, columnName, position, rangeBetween, rangeContains, type CellPosition } from '../../../shared/workbench/xlsxCoordinates'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { xlsxAreaLabel } from './xlsxGridSelection'
import './WorkbookCellPicker.css'

interface Props {
  sheet: string
  cells: readonly { cell: string; value: string }[]
  value?: string
  range?: boolean
  onPick(address: string): void
  disabled?: boolean
}

export function worksheetChoices(sheet: Worksheet) {
  const choices: { cell: string; value: string }[] = []
  if (!sheet.state) for (const entry of sheet.cells) {
    const value = displayCell(sheet, entry)
    if (value && !/[\r\n\t]/.test(value)) choices.push({ cell: entry.cell, value })
  }
  return choices
}

export function WorkbookCellPicker(props: Props) {
  const [open, show] = useState(false)
  return <>
    <button type="button" className="workbook-picker-trigger" aria-haspopup="dialog"
      disabled={props.disabled || !props.sheet || !props.cells.length}
      onClick={event => { event.stopPropagation(); show(true) }}>
      <Table2 size={15} />{props.range ? '从表中框选' : '从表中点选'}
    </button>
    {open && createPortal(<PickerDialog key={props.sheet} {...props} close={() => show(false)} />, document.body)}
  </>
}

// Fixed dimensions keep the window independent of the number of empty rows
// between readings. The visible grid is at most 900 by 440 CSS pixels.
const rowHeight = 30, columnWidth = 116, gutter = 64
const rowWindow = 18, columnWindow = 10
function initialSelection(value?: string, range?: boolean) {
  if (!value) return
  try {
    const area = parseXlsxSelectionRange(value.trim())
    if (range || cellName(area.first) === cellName(area.last)) return area
  } catch { /* An unfinished address in the parent is still editable there. */ }
}

function PickerDialog({ sheet, cells, value, range, onPick, disabled, close }: Props & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const data = useMemo(() => {
    const values = new Map<string, string>()
    let rows = 1, columns = 1, first: CellPosition | undefined
    for (const { cell, value } of cells) {
      const point = position(cell)
      if (!point || !value) continue
      values.set(cellName(point), value)
      rows = Math.max(rows, point.row)
      columns = Math.max(columns, point.column)
      if (!first || point.row < first.row || point.row === first.row && point.column < first.column) first = point
    }
    return { rows, columns, values, first: first ?? { row: 1, column: 1 } }
  }, [cells])
  const [selection, select] = useState(() => initialSelection(value, range))
  const [origin, move] = useState({ row: 1, column: 1 })
  const dragging = useRef(false)
  const cursor = selection?.last ?? data.first
  const bounds = selection && rangeBetween(cellName(selection.first), cellName(cursor))
  const address = bounds && xlsxAreaLabel(bounds)
  const reading = data.values.get(cellName(cursor))
  const canUse = !!address && !disabled && (range || !!reading)
  const rows = Math.max(data.rows, cursor.row, selection?.first.row ?? 1)
  const columns = Math.max(data.columns, cursor.column, selection?.first.column ?? 1)
  const width = columns * columnWidth + gutter
  function updateWindow(node: HTMLDivElement) {
    const row = Math.max(1, Math.floor(node.scrollTop / rowHeight))
    const column = Math.max(1, Math.floor(node.scrollLeft / columnWidth))
    move(old => row === old.row && column === old.column ? old : { row, column })
  }
  function reveal({ row, column }: CellPosition) {
    const view = grid.current!
    const x = (column - 1) * columnWidth, y = (row - 1) * rowHeight
    if (view.clientWidth) view.scrollLeft = Math.min(x, Math.max(view.scrollLeft, x + columnWidth + gutter - view.clientWidth))
    if (view.clientHeight) view.scrollTop = Math.min(y, Math.max(view.scrollTop, y + 2 * rowHeight - view.clientHeight))
    updateWindow(view)
  }
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    grid.current!.focus({ preventScroll: true })
    reveal(cursor)
    const release = () => { dragging.current = false }
    window.addEventListener('mouseup', release)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('mouseup', release)
      window.removeEventListener('blur', release)
      node.close()
    }
  }, [])
  function choose(point: CellPosition, extend: boolean) {
    select(previous => ({ first: extend && range ? previous?.first ?? data.first : point, last: point }))
  }
  function confirm() {
    if (canUse && address) { close(); onPick(address) }
  }
  function keydown(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); close(); return }
    if (event.target !== grid.current) return
    let { row, column } = cursor
    switch (event.key) {
      case 'Enter': event.preventDefault(); confirm(); return
      case ' ': break
      case 'ArrowLeft': column--; break
      case 'ArrowRight': column++; break
      case 'ArrowUp': row--; break
      case 'ArrowDown': row++; break
      case 'Home': column = 1; if (event.ctrlKey || event.metaKey) row = 1; break
      case 'End': column = columns; if (event.ctrlKey || event.metaKey) row = rows; break
      default: return
    }
    event.preventDefault()
    const next = { row: Math.max(1, Math.min(row, rows)), column: Math.max(1, Math.min(column, columns)) }
    choose(next, event.shiftKey)
    reveal(next)
  }
  const visibleRows = Array.from({ length: Math.min(rowWindow, rows - origin.row + 1) }, (_, i) => origin.row + i)
  const visibleCols = Array.from({ length: Math.min(columnWindow, columns - origin.column + 1) }, (_, i) => origin.column + i)
  const title = range ? '选择区域' : '选择单元格'
  return <dialog ref={dialog} aria-label={title} className="workbook-picker" style={{ width: Math.max(420, width + 58) }}
    onClick={event => event.stopPropagation()} onKeyDown={keydown}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}>
    <header><strong>{title}</strong><span title={sheet}>{sheet}</span></header>
    <p>{range ? '拖动框选，或按住 Shift 点击另一角。' : '点击有读数的格子。'}可用方向键移动，按 Enter 确认。</p>
    <div ref={grid} role="grid" tabIndex={0} aria-label={sheet} aria-readonly="true" aria-multiselectable={!!range}
      aria-rowcount={rows + 1} aria-colcount={columns + 1} className="workbook-picker__grid"
      aria-activedescendant={visibleRows.includes(cursor.row) && visibleCols.includes(cursor.column) ? prefix + cellName(cursor) : undefined}
      onScroll={event => updateWindow(event.currentTarget)}>
      <div style={{ width, minWidth: '100%', height: (rows + 1) * rowHeight, position: 'relative' }}>
        <div role="row" style={{ height: rowHeight }} className="workbook-picker__head">
          <div role="columnheader" style={{ width: gutter }} />
          {visibleCols.map(column => <div role="columnheader" key={column}
            style={{ left: gutter + (column - 1) * columnWidth, width: columnWidth }}>{columnName(column)}</div>)}
        </div>
        {visibleRows.map(row => <div key={row} role="row" aria-rowindex={row + 1} style={{ top: row * rowHeight, height: rowHeight }}>
          <div role="rowheader" style={{ width: gutter }}>{row}</div>
          {visibleCols.map(column => {
            const point = { row, column }, cell = cellName(point), text = data.values.get(cell)
            return <div key={cell} id={prefix + cell} role="gridcell" aria-colindex={column + 1}
              aria-label={cell + ' ' + (text ?? '空白')} title={cell + (text ? ' · ' + text : '')} data-pick-cell={cell}
              aria-selected={!!bounds && rangeContains(bounds, point)}
              data-cursor={cursor.row === row && cursor.column === column || undefined}
              style={{ left: gutter + (column - 1) * columnWidth, width: columnWidth }}
              onMouseDown={event => {
                if (event.button !== 0) return
                event.preventDefault()
                grid.current!.focus({ preventScroll: true })
                dragging.current = !!range
                choose(point, event.shiftKey)
              }}
              onMouseEnter={() => { if (dragging.current) choose(point, true) }}
              onClick={event => { if (!event.detail) choose(point, event.shiftKey) }}>
              {text}
            </div>
          })}
        </div>)}
      </div>
    </div>
    <div className="workbook-picker__selection" role="status">
      <strong>{address || '尚未选择'}</strong>
      {bounds && <span>{address?.includes(':') ? (bounds.last.row - bounds.first.row + 1) + ' 行 × ' +
        (bounds.last.column - bounds.first.column + 1) + ' 列' : reading ?? '此处没有可用的单行读数'}</span>}
    </div>
    <footer>
      <button type="button" onClick={close}>取消</button>
      <button type="button" disabled={!canUse} onClick={confirm}>使用选区</button>
    </footer>
  </dialog>
}
