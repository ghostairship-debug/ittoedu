import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type CompositionEvent, type InputEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { DataGrid, type Column, type ColumnWidths, type DataGridHandle } from 'react-data-grid'
import { placeQuickBar, type QuickBarAnchor, type QuickBarBounds, type QuickBarRect } from '../../editing/quickbar/placeQuickBar'
import { cellName, columnName, parsedMergedRanges, position, rangeBetween, rangeContains, type CellRange } from './xlsxGridModel'
import { XLSX_CLIPBOARD_MIME, type XlsxClipboardSnapshot } from './xlsxClipboardModel'
import { parseXlsxSelectionRange } from '../../../shared/workbench/xlsxSelection'
import { addXlsxGridSelection, extendXlsxGridSelection, singleXlsxGridSelection, xlsxGridSelectionLabel, type XlsxGridSelection, type XlsxSelectionChange } from './xlsxGridSelection'
import type { XlsxCellValidationFeedback } from '../../../shared/workbench/xlsxRules'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import 'react-data-grid/lib/styles.css'
import './xlsxCellGrid.css'

export interface XlsxCellPresentation { display: string; editor: string; formula: boolean; draft?: boolean; validation?: XlsxCellValidationFeedback; style?: Worksheet['cells'][number]['style']; dataBar?: string }
function cellTitle({ display, editor, formula, validation }: XlsxCellPresentation) {
  const details = [formula ? editor : '', validation?.message].filter(Boolean).join(' · ')
  return formula && display !== editor && display.trim() ? display + '\n' + details : details || undefined
}

type CellField = HTMLInputElement | HTMLTextAreaElement
const isCellField = (target: EventTarget | null): target is CellField => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
export interface XlsxCellGridHandle {
  jump(cell: string): void
  selectRange(range: string): void
  editCell(): void
  viewport(): HTMLElement | null
  selectionRect(readText: (cell: string) => string): QuickBarAnchor | null
  barPlacement(anchor: QuickBarRect, bounds: QuickBarBounds, size: { width: number; height: number }, readText: (cell: string) => string): number | 'inline' | undefined
}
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
  onCancelEdit?(cell: string): boolean
  onColumnWidth(column: number, pixels: number): void
  onPaste(text: string, cell: string, internalData?: string): void
  onCopy(range: CellRange, mode: 'copy' | 'cut'): XlsxClipboardSnapshot | null
  onCancelCut(): void
  onComposition(active: boolean): void
  nextInput?: string
  onCommit(advance?: string): Promise<boolean>
  onFill(source: CellRange, target: CellRange, direction: 'down' | 'right'): Promise<boolean>
  onNotice(message: string): void
}
interface GridGesture {
  kind: 'select' | 'fill'; before: XlsxGridSelection; source: CellRange; anchor: string; end: string
  version: string; target: CellRange; direction?: 'down' | 'right'; additive?: boolean
}
const rowHeadingWidth = 56, columnHeadingHeight = 30
const minWidth = 36, maxWidth = 1790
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
  const navigationPending = useRef(false), mounted = useRef(true)
  const composing = useRef<'replace' | 'insert' | null>(null)
  const pendingMove = useRef<{ target: string } | null>(null)
  const gesture = useRef<GridGesture | null>(null)
  const pan = useRef<{ pointer: number; x: number; y: number } | null>(null)
  const plainPaste = useRef(false)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [selection, setSelection] = useState(() => singleXlsxGridSelection(props.selectedCell)), [rawCell, setRawCell] = useState<string | null>(null)
  const [engaged, setEngaged] = useState(false)
  const [dragPreview, setDragPreview] = useState<CellRange | null>(null)
  const rowHeight = useMemo(() => props.rowHeight ? (row: number) => Math.max(2, props.rowHeight!(row)) : 30, [props.rowHeight])
  // Fresh workbook inspections include a new empty array even on unfiltered sheets.
  const hiddenRows = props.hiddenRows?.length ? props.hiddenRows : undefined
  const { rows, rowIndex } = useMemo(() => {
    const rows: number[] = [], hidden = hiddenRows && new Set(hiddenRows)
    const indexes = hidden && new Map<number, number>()
    for (let row = 1; row <= props.rowCount; row++) {
      if (hidden?.has(row)) continue
      indexes?.set(row, rows.length)
      rows.push(row)
    }
    const rowIndex = (row: number) => indexes ? indexes.get(row) : row >= 1 && row <= rows.length ? row - 1 : undefined
    return { rows, rowIndex }
  }, [props.rowCount, hiddenRows])
  const visibleColumns = useMemo(() => Array.from({ length: props.columnCount }, (_, index) => index + 1).filter(column => !props.hiddenColumns?.some(range => column >= range.min && column <= range.max)), [props.columnCount, props.hiddenColumns])
  const columnIndexes = useMemo(() => new Map(visibleColumns.map((column, index) => [column, index + 1])), [visibleColumns])
  const merges = useMemo(() => parsedMergedRanges(props.mergedRanges), [props.mergedRanges])
  const mergeStarts = useMemo(() => new Set(merges.map(merge => merge.first.column)), [merges])
  const cutRange = useMemo(() => parsedMergedRanges(props.cutRange ? [props.cutRange] : [])[0], [props.cutRange])
  const ranges = useMemo(() => selection.areas.map(parseXlsxSelectionRange), [selection.areas])
  const range = ranges[selection.active], nonContiguous = ranges.length > 1, multiple = nonContiguous || selection.anchor !== selection.end
  const paintedRanges = dragPreview ? gesture.current?.additive ? [...ranges, dragPreview] : [dragPreview] : ranges
  const merged = (cell: string) => { const target = position(cell)!; return merges.find(value => rangeContains(value, target)) }
  const input = (cell: string) => grid.current?.element?.querySelector<CellField>(`[data-cell="${cell}"]`)
  const selectionLabel = xlsxGridSelectionLabel(selection.areas)
  const selectionCallback = useRef(props.onSelection); selectionCallback.current = props.onSelection
  useEffect(() => { selectionCallback.current(engaged && !rawCell && !dragPreview ? [...selection.areas] : null) }, [engaged, selection.areas, rawCell, dragPreview])
  useEffect(() => () => selectionCallback.current(null), [])
  function select(cell: string, extend = false, focus = true) {
    const target = position(cell)!
    target.row = rows[rowIndex(target.row) ?? Math.max(0, rows.findIndex(row => row > target.row))] ?? rows[0] ?? 1
    target.column = visibleColumns[(columnIndexes.get(target.column) ?? (visibleColumns.findIndex(column => column > target.column) + 1)) - 1] ?? visibleColumns[0] ?? 1
    cell = cellName(target)
    const changed: XlsxSelectionChange = extend ? extendXlsxGridSelection(selection, cell) : { selection: singleXlsxGridSelection(cell) }
    if (changed.message) props.onNotice(changed.message)
    if (changed.selection === selection) return
    restoreSelection(changed.selection, focus)
  }
  const visibleWidth = (i: number) => Math.max(minWidth, Math.min(maxWidth, widths.get(columnName(visibleColumns[i]))!.width))
  function selectionRect(readText: (cell: string) => string): QuickBarAnchor | null {
    const rect = input(selection.end)?.getBoundingClientRect(), viewport = grid.current?.element
    if (!rect || !viewport) return null
    const bounds = viewport.getBoundingClientRect()
    // Virtualized inputs can remain mounted underneath the sticky headings.
    if (rect.right <= bounds.left + rowHeadingWidth || rect.bottom <= bounds.top + columnHeadingHeight) return null
    // In a filled column both vertical placements can cover values, including
    // the total just recalculated on Enter. Use blank space past the data.
    const index = rowIndex(range.first.row), column = columnIndexes.get(range.first.column)
    if (!multiple && index !== undefined && column && index + 1 < rows.length && !merged(selection.end)) {
      const nearby = rows.slice(Math.max(0, index - 1), index + 2)
      const filled = (row: number, col: number) => readText(cellName({ row, column: col }))
      if ((!index || filled(rows[index - 1], range.first.column)) && filled(rows[index + 1], range.first.column)) {
        let edge = rect.right, right = edge
        for (let i = column; i < visibleColumns.length && edge < bounds.right; i++) {
          edge += visibleWidth(i)
          if (nearby.some(row => filled(row, visibleColumns[i]))) right = edge
        }
        const { left, top, width, height } = rect
        return { left, top, width, height, textRows: [{ left, top, width: right - left, height }] }
      }
    }
    return rect
  }
  function barPlacement(anchor: QuickBarRect, bounds: QuickBarBounds, size: { width: number; height: number }, readText: (cell: string) => string) {
    if (multiple || !size.width) return
    const index = rowIndex(range.first.row), column = columnIndexes.get(range.first.column)
    if (index === undefined || !column) return
    const above = placeQuickBar(anchor, bounds, size)
    if (above.placement === 'beside') return
    const offset = bounds.bottom - bounds.top
    const below = placeQuickBar(anchor, bounds, size, 8, offset)

    // Right-edge clamping can move the bar left of its anchor. Walk only the
    // visible columns its actual width touches, using the same limits as RDG.
    const left = Math.max(above.left, bounds.left + rowHeadingWidth), right = Math.min(above.left + size.width, bounds.right)
    let i = column - 1, x = anchor.left
    while (i > 0 && x > left) x -= visibleWidth(--i)
    const covered: number[] = []
    for (; i < visibleColumns.length && x < right; i++) {
      x += visibleWidth(i)
      if (x > left) covered.push(visibleColumns[i])
    }
    const height = (row: number) => typeof rowHeight === 'number' ? rowHeight : rowHeight(row)
    const occupied = (direction: -1 | 1, top: number) => {
      const bottom = top + size.height
      const visibleTop = Math.max(top, bounds.top + columnHeadingHeight)
      let edge = direction < 0 ? anchor.top : anchor.top + height(rows[index])
      for (let j = index + direction; j >= 0 && j < rows.length; j += direction) {
        if (direction < 0 ? edge <= visibleTop : edge >= bottom) break
        const row = rows[j], next = edge + direction * height(row)
        if (Math.min(edge, next) < bottom && Math.max(edge, next) > visibleTop
          && covered.some(column => readText(cellName({ row, column })))) return true
        edge = next
      }
      return false
    }
    if (above.placement === 'above' && !occupied(-1, above.top)) return
    if (below.placement === 'below' && !occupied(1, below.top)) return offset
    return 'inline' as const
  }
  useImperativeHandle(ref, () => ({ jump: cell => { cancelGesture(undefined, false); select(cell) }, selectRange: value => { cancelGesture(undefined, false); const area = parseXlsxSelectionRange(value); restoreSelection(singleXlsxGridSelection(cellName(area.first), cellName(area.last))); setEngaged(true) }, editCell: () => editRaw(selection.end), viewport: () => grid.current?.element ?? null, barPlacement,
    selectionRect }))
  useLayoutEffect(() => { const target = position(props.selectedCell)!; grid.current?.setActivePosition({ idx: columnIndexes.get(target.column) ?? 1, rowIdx: rowIndex(target.row) ?? 0 }, { shouldFocus: false }) }, [rowIndex, columnIndexes])
  function editRaw(cell: string) {
    cancelGesture(undefined, false)
    if (nonContiguous) { select(cell); props.onNotice('已恢复单区并进入当前单元格编辑。') }
    const merge = merged(cell)
    if (merge && cellName(merge.first) !== cell) { select(cellName(merge.first)); return }
    setRawCell(cell)
    requestAnimationFrame(() => { const field = input(cell); field?.focus(); field?.select() })
  }
  function ownsFocus() {
    const viewport = grid.current?.element, current = document.activeElement
    return !!viewport && !viewport.closest('[hidden],[inert]') &&
      (current === document.body || current === viewport.closest('.office-sheet-editor') || viewport.contains(current))
  }
  // Keep the acknowledged selection until new input actually starts. The next
  // field receives native input (including IME) while the owner is calculating.
  useLayoutEffect(() => {
    const next = props.nextInput
    if (!next || pendingMove.current?.target !== next || !ownsFocus()) return
    const field = input(next)
    if (!field || field.disabled || field.readOnly) return
    field.focus({ preventScroll: true })
    field.select()
  }, [props.nextInput])
  function startInput(cell: string) {
    if (pendingMove.current?.target !== cell || props.nextInput !== cell) return
    pendingMove.current = null
    navigationPending.current = false
    select(cell, false, false)
  }
  function selectForReplacement(cell: string, field: CellField) {
    // First input replaces the formatted display. F2 and drafts keep their native caret.
    if (rawCell === cell || props.cell(cell).draft || field.readOnly) return false
    field.select()
    return true
  }
  function typeInCell(cell: string, field: CellField) {
    if (field.readOnly || field.disabled) return
    cancelGesture(undefined, false)
    startInput(cell)
    setRawCell(cell)
    props.onDraft(cell, field.value)
  }
  async function commitAndSelect(cell: string, target: string, keyboard = false) {
    if (navigationPending.current || props.busy && props.nextInput !== cell || composing.current) return
    const move = { target }
    pendingMove.current = move
    navigationPending.current = true
    const field = input(cell), start = field?.selectionStart, end = field?.selectionEnd
    let accepted = false
    try { accepted = await props.onCommit(keyboard && !multiple && cell !== target && !merged(target) ? target : undefined) }
    finally {
      if (pendingMove.current === move && mounted.current) {
        pendingMove.current = null
        navigationPending.current = false
        if (accepted) select(target, false, ownsFocus())
        else {
          select(cell, false, false); setRawCell(cell)
          if (ownsFocus()) requestAnimationFrame(() => {
            if (!ownsFocus() || pendingMove.current) return
            const field = input(cell)
            field?.focus()
            if (field && start != null && end != null) field.setSelectionRange(start, end)
          })
        }
      }
    }
  }
  function restoreSelection(value: XlsxGridSelection, focus = true) {
    const point = position(value.end)!
    extensionTarget.current = value.end; setRawCell(null); setSelection(value); props.onFocus(value.end)
    grid.current?.setActivePosition({ idx: columnIndexes.get(point.column) ?? 1, rowIdx: rowIndex(point.row) ?? 0 }, { shouldFocus: focus })
    // RDG only scrolls when the requested cell is already active. Our mousedown cancels native focus.
    const field = focus && input(value.end)
    if (field && field.tabIndex === 0 && field !== document.activeElement) field.focus({ preventScroll: true })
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
    if (event.clientX < bounds.left + rowHeadingWidth || event.clientX >= bounds.left + viewport.clientWidth || event.clientY < bounds.top + columnHeadingHeight || event.clientY >= bounds.top + viewport.clientHeight) return null
    const target = document.elementFromPoint(event.clientX, event.clientY), field = target?.closest('.office-xlsx-cell')?.querySelector<CellField>('[data-cell]')
    return field && viewport.contains(field) ? field.dataset.cell ?? null : null
  }
  function fullyVisible(value: CellRange): boolean {
    const viewport = grid.current?.element
    if (!viewport) return false
    const bounds = viewport.getBoundingClientRect()
    return [value.first, value.last].every(point => {
      const field = input(cellName(point)), rect = field?.getBoundingClientRect()
      return !!rect && rect.left >= bounds.left + rowHeadingWidth - 1 && rect.right <= bounds.left + viewport.clientWidth + 1 && rect.top >= bounds.top + columnHeadingHeight - 1 && rect.bottom <= bounds.top + viewport.clientHeight + 1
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
    const field = isCellField(event.target) ? event.target : null
    // Preserve ordinary substring copying while editing a single cell.
    if (!multiple && field && field.selectionStart !== field.selectionEnd) { props.onCancelCut(); return }
    event.preventDefault()
    if (props.busy || navigationPending.current || composing.current || gesture.current) return
    const captured = props.onCopy(range, mode)
    if (captured) { event.clipboardData.setData('text/plain', captured.text); event.clipboardData.setData(XLSX_CLIPBOARD_MIME, captured.data) }
  }
  const widths: ColumnWidths = new Map(visibleColumns.map(column => [columnName(column), { type: 'resized' as const, width: props.columnWidth(column) }]))
  const columns: Column<number>[] = [{ key: 'row', name: '', width: rowHeadingWidth, frozen: true,
    cellClass: row => paintedRanges.some(area => area.first.row <= row && row <= area.last.row) ? 'office-xlsx-row-number is-in-range' : 'office-xlsx-row-number',
    headerCellClass: 'office-xlsx-row-number', renderCell: ({ row }) => row }, ...visibleColumns.map((number): Column<number> => {
    const key = columnName(number)
    return {
      key, name: key, width: props.columnWidth(number), minWidth, maxWidth, resizable: !props.busy && !nonContiguous,
      headerCellClass: paintedRanges.some(area => area.first.column <= number && number <= area.last.column) ? 'is-in-range' : undefined,
      cellClass: row => 'office-xlsx-cell' + (paintedRanges.some(area => rangeContains(area, { row, column: number })) ? ' office-xlsx-cell--selected' : '') + (dragPreview && rangeContains(dragPreview, { row, column: number }) ? ' office-xlsx-cell--preview' : '') + (cutRange && rangeContains(cutRange, { row, column: number }) ? ' office-xlsx-cell--cut' : ''),
      colSpan: !mergeStarts.has(number) ? undefined : args => { if (args.type !== 'ROW') return; const merge = merges.find(value => value.first.column === number && args.row >= value.first.row && args.row <= value.last.row); return merge ? visibleColumns.filter(column => column >= number && column <= merge.last.column).length : undefined },
      renderCell: ({ row, tabIndex }) => {
        const cell = key + row, value = props.cell(cell), merge = merged(cell), subordinate = !!merge && cellName(merge.first) !== cell
        const Field = value.style?.wrapText ? 'textarea' : 'input'
        return <><Field data-cell={cell} aria-label={`${props.sheetName}!${cell}`} className="office-xlsx-cell-input" tabIndex={tabIndex}
          disabled={props.busy && cell !== props.nextInput} readOnly={subordinate || nonContiguous} aria-invalid={value.validation?.state === 'invalid' || undefined} data-validation-state={value.validation?.state}
          title={nonContiguous ? '多区域可批量设置格式；单击恢复单区后编辑内容。' : subordinate ? `合并单元格，请编辑 ${cellName(merge!.first)}` : cellTitle(value)}
          placeholder={subordinate ? `合并：${cellName(merge!.first)}` : undefined}
          value={rawCell === cell ? value.editor : value.display}
          style={{ fontWeight: value.style?.bold ? 700 : undefined, fontStyle: value.style?.italic ? 'italic' : undefined, fontFamily: value.style?.fontFamily, fontSize: value.style?.fontSize ? `${value.style.fontSize}pt` : undefined,
            ...(value.style?.wrapText ? { resize: 'none', whiteSpace: 'pre-wrap', lineBreak: 'anywhere', lineHeight: 1.35 } as const : {}),
            textDecoration: value.style?.underline ? 'underline' : undefined, color: value.style?.color, backgroundColor: value.style?.background, backgroundImage: value.dataBar, textAlign: value.style?.horizontal,
            borderLeft: borderCss(value.style?.border?.left), borderRight: borderCss(value.style?.border?.right), borderTop: borderCss(value.style?.border?.top), borderBottom: borderCss(value.style?.border?.bottom) }}
          onFocus={() => {
            grid.current?.setActivePosition({ idx: columnIndexes.get(number) ?? 1, rowIdx: rowIndex(row) ?? 0 }, { shouldFocus: false })
            if (pendingMove.current?.target !== cell) props.onFocus(cell)
          }}
          // React skips onChange when the first keystroke replaces the selection with the same text.
          // Handle every input once, including an unchanged display, and keep change-only edits.
          onInput={(event: InputEvent<CellField>) => typeInCell(cell, event.currentTarget)}
          onChange={(event: ChangeEvent<CellField>) => { if (event.nativeEvent.type === 'change') typeInCell(cell, event.currentTarget) }}
          onCompositionStart={(event: CompositionEvent<CellField>) => {
            if (nonContiguous) { props.onNotice('请先单击恢复单区，再输入内容。'); return }
            cancelGesture(undefined, false); startInput(cell)
            // Keep the displayed value selected until the first input supplies the draft.
            composing.current = selectForReplacement(cell, event.currentTarget) ? 'replace' : 'insert'
            props.onComposition(true)
          }}
          onCompositionEnd={(event: CompositionEvent<CellField>) => {
            // Chromium can delete the entire replacement before reporting cancellation.
            const cancelled = composing.current === 'replace' && event.data === '' && !event.currentTarget.value
            composing.current = null; props.onComposition(false)
            if (cancelled) { props.onCancelEdit?.(cell); setRawCell(null) }
          }} />
          {engaged && !rawCell && !props.busy && !dragPreview && !subordinate && !nonContiguous && cell === cellName(range.last) && <button type="button" className="office-xlsx-fill-handle" aria-label="拖拽填充内容与公式" title="向下或向右拖动；至少两个数值种子可延伸等差序列，公式按相对引用填充，保留目标格式" tabIndex={-1} onMouseDown={startFill} onClick={event => { event.preventDefault(); event.stopPropagation() }} />}
        </>
      },
    }
  })]
  return <div className={`office-xlsx-grid-shell${dragPreview ? ' office-xlsx-grid-shell--dragging' : ''}`} onFocusCapture={() => setEngaged(true)} onCopy={event => copy(event, 'copy')} onCut={event => copy(event, 'cut')} onPaste={event => {
    const text = event.clipboardData.getData('text/plain'), internal = plainPaste.current ? '' : event.clipboardData.getData(XLSX_CLIPBOARD_MIME); plainPaste.current = false
    if (nonContiguous) { event.preventDefault(); props.onNotice('多区域选择暂不支持粘贴，请先选择一个连续区域。'); return }
    if (props.busy || gesture.current || navigationPending.current) { event.preventDefault(); return }
    if (!internal && !text && !event.clipboardData.types.includes('text/plain')) {
      event.preventDefault()
      props.onNotice('剪贴板中没有可粘贴的文本或单元格，原内容已保留。')
      return
    }
    if (internal || multiple || rawCell !== selection.end || /[\t\r\n]/.test(text) || !isCellField(event.target)) { event.preventDefault(); props.onPaste(text, cellName(range.first), internal) }
  }}
      onPointerDownCapture={event => {
        const viewport = grid.current?.element
        if (event.button !== 1 || gesture.current || !viewport?.contains(event.target as Node)) return
        // Capture on the viewport, since virtual cells can disappear during the drag.
        event.preventDefault(); event.stopPropagation()
        viewport.setPointerCapture(event.pointerId)
        viewport.dataset.panning = 'true'
        pan.current = { pointer: event.pointerId, x: viewport.scrollLeft + event.clientX, y: viewport.scrollTop + event.clientY }
      }}
      onPointerMove={event => {
        const origin = pan.current
        if (origin?.pointer !== event.pointerId) return
        if (!(event.buttons & 4)) { grid.current?.element?.releasePointerCapture(event.pointerId); return }
        grid.current?.element?.scrollTo(origin.x - event.clientX, origin.y - event.clientY)
      }}
      onLostPointerCapture={event => {
        if (pan.current?.pointer !== event.pointerId) return
        pan.current = null
        if (grid.current?.element) delete grid.current.element.dataset.panning
      }}
      onAuxClick={event => { if (event.button === 1) event.preventDefault() }}
  >
    <DataGrid ref={grid} className="office-xlsx-grid" aria-label={props.sheetName || '工作表'} columns={columns} rows={rows} rowKeyGetter={rowKey} rowHeight={rowHeight} headerRowHeight={columnHeadingHeight}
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
        // A rejected batch may include an earlier cell. Let the user return
        // to that draft and fix it without resubmitting the same invalid batch.
        if (rawCell) {
          event.preventDefault(); event.preventGridDefault()
          if (props.cell(cell).draft) { select(cell); input(cell)?.focus() }
          else void commitAndSelect(rawCell, cell)
          return
        }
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
        if (gesture.current || pendingMove.current) return
        if (!column || !row || column.key === 'row') return
        const cell = column.key + row, synchronized = extensionTarget.current === cell
        extensionTarget.current = null
        if (!synchronized && nonContiguous) return
        if (!synchronized) setSelection(singleXlsxGridSelection(cell))
        // Mounting mirrors the parent's active cell into the grid. Echoing
        // that initial address can overwrite a newer explicit reveal.
        if (cell !== props.selectedCell) props.onFocus(cell)
      }}
      onCellKeyDown={(args, event) => {
        if (gesture.current) { event.preventDefault(); event.preventGridDefault(); return }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') plainPaste.current = event.shiftKey
        if (!args.column || args.column.key === 'row') return
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.preventGridDefault(); return }
        const cell = args.column.key + args.row, point = position(cell)!, field = isCellField(event.target) ? event.target : null
        const arrow = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[event.key]
        const nextVisible = (rowOffset: number, columnOffset: number) => cellName({ row: rows[Math.max(0, Math.min(rows.length - 1, (rowIndex(point.row) ?? 0) + rowOffset))] ?? point.row,
          column: visibleColumns[Math.max(0, Math.min(visibleColumns.length - 1, (columnIndexes.get(point.column) ?? 1) - 1 + columnOffset))] ?? point.column })
        if ((event.key === 'Enter' || event.key === 'Tab' || arrow) && (props.busy && (cell !== props.nextInput || arrow) || navigationPending.current)) { event.preventDefault(); event.preventGridDefault(); return }
        if (field && rawCell === cell && event.shiftKey && arrow) { event.preventGridDefault(); return }
        if (event.shiftKey && arrow) { event.preventDefault(); event.preventGridDefault(); select(nextVisible(arrow[0], arrow[1]), true); return }
        if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); event.preventGridDefault(); void commitAndSelect(cell, nextVisible(event.key === 'Enter' ? event.shiftKey ? -1 : 1 : 0, event.key === 'Tab' ? event.shiftKey ? -1 : 1 : 0), true); return }
        if (arrow && (!field || event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); event.preventGridDefault(); void commitAndSelect(cell, nextVisible(arrow[0], arrow[1])); return }
        if (event.key === 'F2') { event.preventDefault(); event.preventGridDefault(); editRaw(cell); return }
        if (event.key === 'Escape') {
          const cancelled = props.onCancelEdit?.(cell)
          if (cancelled || rawCell === cell) { event.preventDefault(); event.preventGridDefault(); event.stopPropagation() }
          props.onCancelCut(); setRawCell(null); setSelection(singleXlsxGridSelection(cell))
          if (nonContiguous) props.onNotice('已恢复单个单元格选择。')
          return
        }
        if (nonContiguous && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) { event.preventDefault(); event.preventGridDefault(); props.onNotice('多区域暂仅支持格式修改；请先单击恢复单区，再编辑或清空内容。'); return }
        if (field && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventGridDefault(); return }
        if ((!props.busy || cell === props.nextInput) && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) {
          if (field) {
            selectForReplacement(cell, field)
            event.preventGridDefault()
            return
          }
          const merge = merged(cell)
          if (merge && cellName(merge.first) !== cell) return
          event.preventDefault(); event.preventGridDefault(); setRawCell(cell); props.onDraft(cell, event.key.length === 1 ? event.key : '')
          requestAnimationFrame(() => { const target = input(cell); target?.focus(); if (target) target.setSelectionRange(target.value.length, target.value.length) })
        }
      }} />
    <div className="office-xlsx-selection-status" aria-live="polite" title={selection.areas.join('；')}>{dragPreview ? `${cellName(dragPreview.first)}:${cellName(dragPreview.last)} · ${gesture.current?.kind === 'fill' ? '填充' : '选择'}预览` : selectionLabel}<span>中键拖动平移 · F2 编辑 · Shift + 单击扩展 · Ctrl/⌘ + 单击增减选区</span></div>
  </div>
})
