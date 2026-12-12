import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { DataGrid, type Column, type ColumnWidths, type DataGridHandle } from 'react-data-grid'
import { cellName, columnName, parsedMergedRanges, position, rangeBetween, rangeContains, type CellRange } from './xlsxGridModel'
import { XLSX_CLIPBOARD_MIME, type XlsxClipboardSnapshot } from './xlsxClipboardModel'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { addXlsxGridSelection, extendXlsxGridSelection, singleXlsxGridSelection, xlsxGridSelectionLabel, type XlsxGridSelection, type XlsxSelectionChange } from './xlsxGridSelection'
import type { XlsxCellValidationFeedback } from '../../../shared/workbench/xlsxRules'
import 'react-data-grid/lib/styles.css'
import './xlsxCellGrid.css'

export interface XlsxCellPresentation { display: string; editor: string; formula: boolean; validation?: XlsxCellValidationFeedback; style?: { bold?: boolean; italic?: boolean; color?: string; background?: string; horizontal?: 'left' | 'center' | 'right'; fontFamily?: string; fontSize?: number; underline?: boolean; border?: Partial<Record<'left' | 'right' | 'top' | 'bottom', { style: string; color?: string }>> } }
export interface XlsxCellGridHandle { jump(cell: string): void; selectRange(range: string): void; editCell(): void; viewport(): HTMLElement | null; selectionRect(): DOMRect | null }
interface Props {
  sheetName: string; rowCount: number; columnCount: number; busy: boolean; selectedCell: string; gestureVersion: string
  mergedRanges?: string[]
  cutRange?: string
  hiddenRows?: number[]
  hiddenColumns?: { min: number; max: number }[]
  rowHeight?(row: number): number
  cell(cell: string): XlsxCellPresentation
  columnWidth(column: number): number
  onFocus(cell: string): void
  onSelection(ranges: readonly string[] | null): void
  onDraft(cell: string, text: string): void
  onColumnWidth(column: number, pixels: number): void
  onPaste(text: string, cell: string, internalData?: string): void
  onCopy(range: CellRange, mode: 'copy' | 'cut'): XlsxClipboardSnapshot | null
  onCancelCut(): void
  onComposition(active: boolean): void
  onCommit(): Promise<boolean>
  onFill(source: CellRange, target: CellRange, direction: 'down' | 'right'): Promise<boolean>
  onNotice(message: string): void
}
interface GridGesture {
  kind: 'select' | 'fill'; before: XlsxGridSelection; source: CellRange; anchor: string; end: string
  version: string; target: CellRange; direction?: 'down' | 'right'; additive?: boolean
}
const rowKey = (row: number) => row
function borderCss(edge?: { style: string; color?: string }): string | undefined {
  if (!edge) return undefined
  const width = edge.style === 'thick' || edge.style === 'double' ? 3 : /medium/i.test(edge.style) ? 2 : 1
  const pattern = edge.style === 'double' ? 'double' : /dot/i.test(edge.style) && !/dash/i.test(edge.style) ? 'dotted' : /dash/i.test(edge.style) ? 'dashed' : 'solid'
  return `${width}px ${pattern} ${edge.color ?? '#000000'}`
}
/** RDG owns viewport, focus traversal and resizing. Drafts and durable history stay with the file owner. */
export const XlsxCellGrid = forwardRef<XlsxCellGridHandle, Props>(function XlsxCellGrid(props, ref) {
  const grid = useRef<DataGridHandle>(null), extensionTarget = useRef<string | null>(null)
  const navigationPending = useRef(false), composing = useRef(false), mounted = useRef(true)
  const gesture = useRef<GridGesture | null>(null)
  const plainPaste = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [selection, setSelection] = useState(() => singleXlsxGridSelection(props.selectedCell)), [rawCell, setRawCell] = useState<string | null>(null)
  const [engaged, setEngaged] = useState(false)
  const [dragPreview, setDragPreview] = useState<CellRange | null>(null)
  const rowHeight = useMemo(() => props.rowHeight ? (row: number) => Math.max(2, props.rowHeight!(row)) : 30, [props.rowHeight])
  const rows = useMemo(() => { const hidden = new Set(props.hiddenRows); return Array.from({ length: props.rowCount }, (_, index) => index + 1).filter(row => !hidden.has(row)) }, [props.rowCount, props.hiddenRows])
  const visibleColumns = useMemo(() => Array.from({ length: props.columnCount }, (_, index) => index + 1).filter(column => !props.hiddenColumns?.some(range => column >= range.min && column <= range.max)), [props.columnCount, props.hiddenColumns])
  const rowIndexes = useMemo(() => new Map(rows.map((row, index) => [row, index])), [rows])
  const columnIndexes = useMemo(() => new Map(visibleColumns.map((column, index) => [column, index + 1])), [visibleColumns])
  const merges = useMemo(() => parsedMergedRanges(props.mergedRanges), [props.mergedRanges])
  const cutRange = useMemo(() => parsedMergedRanges(props.cutRange ? [props.cutRange] : [])[0], [props.cutRange])
  const ranges = useMemo(() => selection.areas.map(parseXlsxSelectionRange), [selection.areas])
  const range = ranges[selection.active], nonContiguous = ranges.length > 1, multiple = nonContiguous || selection.anchor !== selection.end
  const paintedRanges = dragPreview ? gesture.current?.additive ? [...ranges, dragPreview] : [dragPreview] : ranges
  const merged = (cell: string) => { const target = position(cell)!; return merges.find(value => rangeContains(value, target)) }
  const input = (cell: string) => grid.current?.element?.querySelector<HTMLInputElement>(`[data-cell="${cell}"]`)
  const selectionLabel = xlsxGridSelectionLabel(selection.areas)
  const selectionCallback = useRef(props.onSelection); selectionCallback.current = props.onSelection
  useEffect(() => { selectionCallback.current(engaged && !rawCell && !dragPreview ? [...selection.areas] : null) }, [engaged, selection.areas, rawCell, dragPreview])
  useEffect(() => () => selectionCallback.current(null), [])
  function select(cell: string, extend = false, focus = true) {
    const target = position(cell)!
    target.row = rows[rowIndexes.get(target.row) ?? Math.max(0, rows.findIndex(row => row > target.row))] ?? rows[0] ?? 1
    target.column = visibleColumns[(columnIndexes.get(target.column) ?? (visibleColumns.findIndex(column => column > target.column) + 1)) - 1] ?? visibleColumns[0] ?? 1
    cell = cellName(target)
    const changed: XlsxSelectionChange = extend ? extendXlsxGridSelection(selection, cell) : { selection: singleXlsxGridSelection(cell) }
    if (changed.message) props.onNotice(changed.message)
    if (changed.selection === selection) return
    extensionTarget.current = cell
    setRawCell(null)
    setSelection(changed.selection)
    props.onFocus(cell)
    grid.current?.setActivePosition({ idx: columnIndexes.get(target.column) ?? 1, rowIdx: rowIndexes.get(target.row) ?? 0 }, { shouldFocus: focus })
  }
  useImperativeHandle(ref, () => ({ jump: cell => { cancelGesture(undefined, false); select(cell) }, selectRange: value => { cancelGesture(undefined, false); const area = parseXlsxSelectionRange(value); restoreSelection(singleXlsxGridSelection(cellName(area.first), cellName(area.last))); setEngaged(true) }, editCell: () => editRaw(selection.end), viewport: () => grid.current?.element ?? null,
    selectionRect: () => input(selection.end)?.getBoundingClientRect() ?? null }))
  useLayoutEffect(() => { const target = position(props.selectedCell)!; grid.current?.setActivePosition({ idx: columnIndexes.get(target.column) ?? 1, rowIdx: rowIndexes.get(target.row) ?? 0 }, { shouldFocus: false }) }, [rowIndexes, columnIndexes])
  function editRaw(cell: string) {
    cancelGesture(undefined, false)
    if (nonContiguous) { select(cell); props.onNotice('已恢复单区并进入当前单元格编辑。') }
    const merge = merged(cell)
    if (merge && cellName(merge.first) !== cell) { select(cellName(merge.first)); return }
    setRawCell(cell)
    requestAnimationFrame(() => { const field = input(cell); field?.focus(); field?.select() })
  }
  async function commitAndSelect(cell: string, target: string) {
    if (navigationPending.current || props.busy || composing.current) return
    navigationPending.current = true
    const field = input(cell), start = field?.selectionStart, end = field?.selectionEnd
    let accepted = false
    try { accepted = await props.onCommit() }
    finally {
      navigationPending.current = false
      if (mounted.current) {
        if (accepted) select(target)
        else {
          select(cell, false, false); setRawCell(cell)
          requestAnimationFrame(() => { const field = input(cell); field?.focus(); if (field && start !== null && start !== undefined && end !== null && end !== undefined) field.setSelectionRange(start, end) })
        }
      }
    }
  }
  function restoreSelection(value: XlsxGridSelection) {
    const point = position(value.end)!
    extensionTarget.current = value.end; setRawCell(null); setSelection(value); props.onFocus(value.end)
    grid.current?.setActivePosition({ idx: columnIndexes.get(point.column) ?? 1, rowIdx: rowIndexes.get(point.row) ?? 0 }, { shouldFocus: true })
  }
  function cancelGesture(message?: string, restore = true) {
    const current = gesture.current
    if (!current) return
    gesture.current = null; setDragPreview(null)
    if (restore) restoreSelection(current.before)
    if (message) props.onNotice(message)
  }
  function hitCell(event: MouseEvent): string | null {
    const viewport = grid.current?.element
    if (!viewport) return null
    const bounds = viewport.getBoundingClientRect()
    if (event.clientX < bounds.left + 56 || event.clientX >= bounds.left + viewport.clientWidth || event.clientY < bounds.top + 30 || event.clientY >= bounds.top + viewport.clientHeight) return null
    const target = document.elementFromPoint(event.clientX, event.clientY), field = target?.closest('.office-xlsx-cell')?.querySelector<HTMLInputElement>('[data-cell]')
    return field && viewport.contains(field) ? field.dataset.cell ?? null : null
  }
  function fullyVisible(value: CellRange): boolean {
    const viewport = grid.current?.element
    if (!viewport) return false
    const bounds = viewport.getBoundingClientRect()
    return [value.first, value.last].every(point => {
      const field = input(cellName(point)), rect = field?.getBoundingClientRect()
      return !!rect && rect.left >= bounds.left + 55 && rect.right <= bounds.left + viewport.clientWidth + 1 && rect.top >= bounds.top + 29 && rect.bottom <= bounds.top + viewport.clientHeight + 1
    })
  }
  function startFill(event: ReactMouseEvent<HTMLButtonElement>) {
    event.preventDefault(); event.stopPropagation()
    if (event.button !== 0 || props.busy || navigationPending.current || composing.current || rawCell) return
    if (nonContiguous) { props.onNotice('多区域选择暂不支持拖拽填充，请先选择一个连续区域。'); return }
    if (event.ctrlKey || event.metaKey) { props.onNotice('添加区域请从单元格开始 Ctrl/Command 拖动；填充柄只处理单个连续区域。'); return }
    if (!fullyVisible(range)) { props.onNotice('填充来源需完整显示在当前网格中；请先调整滚动位置。'); return }
    gesture.current = { kind: 'fill', before: selection, source: range, anchor: cellName(range.first), end: cellName(range.last), version: props.gestureVersion, target: range }
    setDragPreview(range); props.onNotice('向下或向右拖拽预览；至少两个数字构成等差序列时延伸，其他内容重复复制，公式按相对引用调整；目标格式保留。Esc 可取消。')
  }
  function moveGesture(event: MouseEvent) {
    const current = gesture.current
    if (!current) return
    event.preventDefault()
    if (!(event.buttons & 1)) { cancelGesture('拖动已取消，未修改单元格。'); return }
    const cell = hitCell(event)
    if (!cell) { cancelGesture('拖动已停止：超出当前可见网格。请调整滚动位置后重新拖动；未修改单元格。'); return }
    previewGesture(cell)
  }
  function previewGesture(cell: string) {
    const current = gesture.current
    if (!current) return
    if (cell === current.end) return
    const point = position(cell)!
    if (current.kind === 'select') {
      current.end = cell; current.target = rangeBetween(current.anchor, cell); setDragPreview(current.target); return
    }
    const source = current.source
    if (rangeContains(source, point)) { current.end = cell; current.target = source; current.direction = undefined; setDragPreview(source); return }
    if (point.row > source.last.row && point.column >= source.first.column && point.column <= source.last.column) {
      current.direction = 'down'; current.target = { first: source.first, last: { row: point.row, column: source.last.column } }
    } else if (point.column > source.last.column && point.row >= source.first.row && point.row <= source.last.row) {
      current.direction = 'right'; current.target = { first: source.first, last: { row: source.last.row, column: point.column } }
    } else { cancelGesture('填充已取消：请沿选区向下或向右拖动；不支持斜向、向上或向左填充。未修改单元格。'); return }
    if (!fullyVisible(current.target)) { cancelGesture('填充已停止：范围需完整显示在当前网格中；未修改单元格。'); return }
    current.end = cell; setDragPreview(current.target)
  }
  async function finishGesture(event: MouseEvent) {
    let current = gesture.current
    if (!current) return
    event.preventDefault()
    const cell = hitCell(event)
    if (event.button !== 0 || !cell) { cancelGesture('拖动已取消，未修改单元格。'); return }
    previewGesture(cell); current = gesture.current
    if (!current) return
    if (props.busy || composing.current || current.version !== props.gestureVersion) { cancelGesture('输入或工作簿已变化，请重新拖动；未修改单元格。'); return }
    gesture.current = null; setDragPreview(null)
    if (current.kind === 'select') {
      const changed: XlsxSelectionChange = current.additive ? addXlsxGridSelection(current.before, current.anchor, current.end) : { selection: singleXlsxGridSelection(current.anchor, current.end) }
      restoreSelection(changed.selection); setEngaged(true)
      if (changed.message) props.onNotice(changed.message)
      return
    }
    if (!current.direction) { restoreSelection(current.before); props.onNotice('填充已取消，未修改单元格。'); return }
    navigationPending.current = true
    let accepted = false
    try { accepted = await props.onFill(current.source, current.target, current.direction) }
    catch (reason) { props.onNotice(reason instanceof Error ? reason.message : String(reason)) }
    finally {
      navigationPending.current = false
      if (mounted.current) restoreSelection(accepted ? singleXlsxGridSelection(cellName(current.target.first), cellName(current.target.last)) : current.before)
    }
  }
  const gestureHandlers = useRef({ move: moveGesture, finish: finishGesture, cancel: cancelGesture })
  gestureHandlers.current = { move: moveGesture, finish: finishGesture, cancel: cancelGesture }
  useEffect(() => {
    const move = (event: MouseEvent) => gestureHandlers.current.move(event), finish = (event: MouseEvent) => { void gestureHandlers.current.finish(event) }
    const cancel = () => gestureHandlers.current.cancel('拖动已取消，未修改单元格。')
    const key = (event: KeyboardEvent) => { if (gesture.current && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel() } }
    document.addEventListener('mousemove', move); document.addEventListener('mouseup', finish); document.addEventListener('keydown', key, true); document.addEventListener('scroll', cancel, true); window.addEventListener('blur', cancel)
    return () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', finish); document.removeEventListener('keydown', key, true); document.removeEventListener('scroll', cancel, true); window.removeEventListener('blur', cancel); gesture.current = null }
  }, [])
  useEffect(() => { if (gesture.current && (props.busy || gesture.current.version !== props.gestureVersion)) cancelGesture('输入或工作簿已变化，请重新拖动；未修改单元格。') }, [props.busy, props.gestureVersion])
  function copy(event: ClipboardEvent<HTMLDivElement>, mode: 'copy' | 'cut') {
    if (nonContiguous) { event.preventDefault(); props.onNotice('多区域选择暂不支持复制或剪切，请先选择一个连续区域。'); return }
    const field = event.target instanceof HTMLInputElement ? event.target : null
    // Preserve ordinary substring copying while editing a single cell.
    if (!multiple && field && field.selectionStart !== field.selectionEnd) { props.onCancelCut(); return }
    event.preventDefault()
    if (props.busy || navigationPending.current || composing.current || gesture.current) return
    const captured = props.onCopy(range, mode)
    if (captured) { event.clipboardData.setData('text/plain', captured.text); event.clipboardData.setData(XLSX_CLIPBOARD_MIME, captured.data) }
  }
  const widths: ColumnWidths = new Map(visibleColumns.map(column => [columnName(column), { type: 'resized' as const, width: props.columnWidth(column) }]))
  const columns: Column<number>[] = [{ key: 'row', name: '', width: 56, frozen: true, cellClass: 'office-xlsx-row-number', headerCellClass: 'office-xlsx-row-number', renderCell: ({ row }) => row }, ...visibleColumns.map((number): Column<number> => {
    const key = columnName(number)
    return {
      key, name: key, width: props.columnWidth(number), minWidth: 36, maxWidth: 1790, resizable: !props.busy && !nonContiguous,
      cellClass: row => 'office-xlsx-cell' + (paintedRanges.some(area => rangeContains(area, { row, column: number })) ? ' office-xlsx-cell--selected' : '') + (dragPreview && rangeContains(dragPreview, { row, column: number }) ? ' office-xlsx-cell--preview' : '') + (cutRange && rangeContains(cutRange, { row, column: number }) ? ' office-xlsx-cell--cut' : ''),
      colSpan: args => { if (args.type !== 'ROW') return; const merge = merges.find(value => value.first.column === number && args.row >= value.first.row && args.row <= value.last.row); return merge ? visibleColumns.filter(column => column >= number && column <= merge.last.column).length : undefined },
      renderCell: ({ row, tabIndex }) => {
        const cell = key + row, value = props.cell(cell), merge = merged(cell), subordinate = !!merge && cellName(merge.first) !== cell
        return <><input data-cell={cell} aria-label={`${props.sheetName}!${cell}`} className="office-xlsx-cell-input" tabIndex={tabIndex}
          disabled={props.busy} readOnly={subordinate || nonContiguous} aria-invalid={value.validation?.state === 'invalid' || undefined} data-validation-state={value.validation?.state}
          title={nonContiguous ? '多区域可批量设置格式；单击恢复单区后编辑内容。' : subordinate ? `合并单元格，请编辑 ${cellName(merge!.first)}` : [value.formula ? value.editor : '', value.validation?.message ?? ''].filter(Boolean).join(' · ') || undefined}
          placeholder={subordinate ? `合并：${cellName(merge!.first)}` : undefined}
          value={rawCell === cell ? value.editor : value.display}
          style={{ fontWeight: value.style?.bold ? 700 : undefined, fontStyle: value.style?.italic ? 'italic' : undefined, fontFamily: value.style?.fontFamily, fontSize: value.style?.fontSize ? `${value.style.fontSize}pt` : undefined,
            textDecoration: value.style?.underline ? 'underline' : undefined, color: value.style?.color, backgroundColor: value.style?.background, textAlign: value.style?.horizontal,
            borderLeft: borderCss(value.style?.border?.left), borderRight: borderCss(value.style?.border?.right), borderTop: borderCss(value.style?.border?.top), borderBottom: borderCss(value.style?.border?.bottom) }}
          onFocus={() => { grid.current?.setActivePosition({ idx: columnIndexes.get(number) ?? 1, rowIdx: rowIndexes.get(row) ?? 0 }, { shouldFocus: false }); props.onFocus(cell) }}
          onChange={event => { if (!subordinate && !nonContiguous) { cancelGesture(undefined, false); setRawCell(cell); props.onDraft(cell, event.target.value) } }}
          onCompositionStart={() => { if (nonContiguous) { props.onNotice('请先单击恢复单区，再输入内容。'); return } cancelGesture(undefined, false); composing.current = true; setRawCell(cell); props.onComposition(true) }} onCompositionEnd={() => { composing.current = false; props.onComposition(false) }} />
          {engaged && !rawCell && !props.busy && !dragPreview && !subordinate && !nonContiguous && cell === cellName(range.last) && <button type="button" className="office-xlsx-fill-handle" aria-label="拖拽填充内容与公式" title="向下或向右拖动；至少两个数值种子可延伸等差序列，公式按相对引用填充，保留目标格式" tabIndex={-1} onMouseDown={startFill} onClick={event => { event.preventDefault(); event.stopPropagation() }} />}
        </>
      },
    }
  })]
  return <div className={`office-xlsx-grid-shell${dragPreview ? ' office-xlsx-grid-shell--dragging' : ''}`} onFocusCapture={() => setEngaged(true)} onCopy={event => copy(event, 'copy')} onCut={event => copy(event, 'cut')} onPaste={event => {
    const text = event.clipboardData.getData('text/plain'), internal = plainPaste.current ? '' : event.clipboardData.getData(XLSX_CLIPBOARD_MIME); plainPaste.current = false
    if (nonContiguous) { event.preventDefault(); props.onNotice('多区域选择暂不支持粘贴，请先选择一个连续区域。'); return }
    if (props.busy || gesture.current || navigationPending.current) { event.preventDefault(); return }
    if (internal || multiple || rawCell !== selection.end || /[\t\r\n]/.test(text) || !(event.target instanceof HTMLInputElement)) { event.preventDefault(); props.onPaste(text, cellName(range.first), internal) }
  }}>
    <DataGrid ref={grid} className="office-xlsx-grid" aria-label={props.sheetName || '工作表'} columns={columns} rows={rows} rowKeyGetter={rowKey} rowHeight={rowHeight} headerRowHeight={30}
      columnWidths={widths} onColumnWidthsChange={() => { /* Width changes are already staged by onColumnResize. */ }}
      onColumnResize={(column, width) => { const cell = position(column.key + '1'); if (cell && !props.busy && !nonContiguous) props.onColumnWidth(cell.column, width) }}
      onCellMouseDown={({ column, row }, event) => {
        if (props.busy || navigationPending.current || composing.current) { event.preventDefault(); event.preventGridDefault(); return }
        if (column.key === 'row') return
        const additive = event.ctrlKey || event.metaKey
        if (additive && rawCell) { event.preventDefault(); event.preventGridDefault(); props.onNotice('请先按 Enter 确认当前输入，再添加选区。'); return }
        if (event.button !== 0) { event.preventGridDefault(); return }
        const cell = column.key + row
        if (rawCell === cell) { event.preventGridDefault(); return }
        if (rawCell) { event.preventDefault(); event.preventGridDefault(); void commitAndSelect(rawCell, cell); return }
        if (event.shiftKey && !additive) { event.preventDefault(); event.preventGridDefault(); select(column.key + row, true); return }
        event.preventDefault(); event.preventGridDefault(); if (!additive) select(cell); setEngaged(true)
        const source = rangeBetween(cell)
        gesture.current = { kind: 'select', before: selection, source, anchor: cell, end: cell, target: source, version: props.gestureVersion, additive }
        setDragPreview(source)
      }}
      onCellDoubleClick={({ column, row }, event) => {
        if (column.key === 'row') return
        event.preventGridDefault()
        const cell = column.key + row
        // dblclick is a separate event: blocking either mousedown does not
        // authorize leaving an IME composition or an unaccepted input.
        if (props.busy || navigationPending.current || composing.current || event.ctrlKey || event.metaKey
          || rawCell && rawCell !== cell) { event.preventDefault(); return }
        editRaw(cell)
      }}
      onActivePositionChange={({ column, row }) => {
        if (gesture.current) return
        if (!column || !row || column.key === 'row') return
        const cell = column.key + row, synchronized = extensionTarget.current === cell
        extensionTarget.current = null
        if (!synchronized && nonContiguous) return
        if (!synchronized) setSelection(singleXlsxGridSelection(cell))
        props.onFocus(cell)
      }}
      onCellKeyDown={(args, event) => {
        if (gesture.current) { event.preventDefault(); event.preventGridDefault(); return }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') plainPaste.current = event.shiftKey
        if (!args.column || args.column.key === 'row') return
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.preventGridDefault(); return }
        const cell = args.column.key + args.row, point = position(cell)!, field = event.target instanceof HTMLInputElement
        const arrow = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[event.key]
        const nextVisible = (rowOffset: number, columnOffset: number) => cellName({ row: rows[Math.max(0, Math.min(rows.length - 1, (rowIndexes.get(point.row) ?? 0) + rowOffset))] ?? point.row,
          column: visibleColumns[Math.max(0, Math.min(visibleColumns.length - 1, (columnIndexes.get(point.column) ?? 1) - 1 + columnOffset))] ?? point.column })
        if ((event.key === 'Enter' || event.key === 'Tab' || arrow) && (props.busy || navigationPending.current)) { event.preventDefault(); event.preventGridDefault(); return }
        if (field && rawCell === cell && event.shiftKey && arrow) { event.preventGridDefault(); return }
        if (event.shiftKey && arrow) { event.preventDefault(); event.preventGridDefault(); select(nextVisible(arrow[0], arrow[1]), true); return }
        if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); event.preventGridDefault(); void commitAndSelect(cell, nextVisible(event.key === 'Enter' ? event.shiftKey ? -1 : 1 : 0, event.key === 'Tab' ? event.shiftKey ? -1 : 1 : 0)); return }
        if (arrow && (!field || event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); event.preventGridDefault(); void commitAndSelect(cell, nextVisible(arrow[0], arrow[1])); return }
        if (event.key === 'F2') { event.preventDefault(); event.preventGridDefault(); editRaw(cell); return }
        if (event.key === 'Escape') { props.onCancelCut(); setRawCell(null); setSelection(singleXlsxGridSelection(cell)); if (nonContiguous) props.onNotice('已恢复单个单元格选择。') }
        if (nonContiguous && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) { event.preventDefault(); event.preventGridDefault(); props.onNotice('多区域暂仅支持格式修改；请先单击恢复单区，再编辑或清空内容。'); return }
        if (field && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventGridDefault(); return }
        if (!field && !props.busy && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) {
          const merge = merged(cell)
          if (merge && cellName(merge.first) !== cell) return
          event.preventDefault(); event.preventGridDefault(); setRawCell(cell); props.onDraft(cell, event.key.length === 1 ? event.key : '')
          requestAnimationFrame(() => { const target = input(cell); target?.focus(); if (target) target.setSelectionRange(target.value.length, target.value.length) })
        }
      }} />
    <div className="office-xlsx-selection-status" aria-live="polite" title={selection.areas.join('；')}>{dragPreview ? `${cellName(dragPreview.first)}:${cellName(dragPreview.last)} · ${gesture.current?.kind === 'fill' ? '填充' : '选择'}预览` : selectionLabel}<span>Shift + 单击扩展 · Ctrl/Command 添加或移除选区 · 普通单击恢复单区 · F2 编辑</span></div>
  </div>
})
