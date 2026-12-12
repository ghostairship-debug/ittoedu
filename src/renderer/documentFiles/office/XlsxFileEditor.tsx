import { OfficeRibbon } from './OfficeRibbon'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeEditorHandle } from './officeEditorHandle'
import type { OfficeLeafEditorProps } from './officeLeafEditorProps'
import { xlsxConditionalFormatRuleSchema, xlsxConditionalStyle, xlsxDataValidationRuleSchema, xlsxRuleContains, xlsxValidationFeedback, type XlsxCellValidationFeedback, type XlsxConditionalFormatRule } from '../../../shared/workbench/xlsxRules'
import { XlsxCellGrid, type XlsxCellGridHandle } from './XlsxCellGrid'
import { cellName, columnName, columnWidthCharacters, columnWidthPixels, fillRange, inputValue, parsedMergedRanges, parseTsv, position, rangeBetween, rangeContains, XLSX_DEFAULT_COLUMN_PIXELS, type CellRange } from './xlsxGridModel'
import { createXlsxClipboard, planXlsxClipboardPaste, readXlsxClipboard, settleXlsxClipboardCut, type XlsxPendingCut } from './xlsxClipboardModel'
import { QuickBarButton } from '../../editing/quickbar/SelectionQuickBar'
import { OfficeSelectionTools } from './OfficeSelectionTools'
import { XlsxChartPanel } from './XlsxChartPanel'
import { XlsxChartComposer, XlsxFindBar, XlsxSummaryPanel } from './XlsxProductivityTools'
import { indexWorksheet, quickFormula, quickFunctions, selectionStats, type QuickFunction } from './xlsxProductivity'
import { planXlsxAutoFill } from './xlsxAutoFill'
import { xlsxGridSelectionLabel } from './xlsxGridSelection'
import './officeLeafEditor.css'

type Edit = Extract<OfficeEditContent, { format: 'xlsx' }>['edits'][number]

/** A virtualized grid whose edits patch original worksheet parts through the shared file owner. */
export const XlsxFileEditor = forwardRef<OfficeEditorHandle, OfficeLeafEditorProps>(function XlsxFileEditor({
  snapshot, name, active = true, onEdit, onUndo, onRedo, onDirtyChange, onFocusChange, autoSave, onAutoSaveChange, onSave, onSaveAs,
}, ref) {
  const [toolsOpen, setToolsOpen] = useState(true)
  const drafts = useRef(new Map<string, { sheet: string; cell: string; text: string }>())
  const columnDrafts = useRef(new Map<string, { type: 'columnWidth'; sheet: string; column: number; width: number }>())
  const baseline = useRef<OfficeDocumentSnapshot | null>(null), latest = useRef(snapshot); latest.current = snapshot
  const busyRef = useRef(false), composing = useRef(false), grid = useRef<XlsxCellGridHandle>(null)
  const editVersion = useRef(0)
  const pendingCut = useRef<XlsxPendingCut | null>(null)
  const selectedSheetPart = useRef<string | undefined>(undefined), focusCallback = useRef(onFocusChange); focusCallback.current = onFocusChange
  const [busy, setBusy] = useState(false), [, update] = useState(0), [error, setError] = useState<string | null>(null)
  const [sheetName, setSheetName] = useState(''), [selectedCell, setSelectedCell] = useState('A1'), [addressInput, setAddressInput] = useState('A1')
  const [sheetAction, setSheetAction] = useState<'add' | 'rename' | null>(null), [sheetInput, setSheetInput] = useState('')
  const [selectedRanges, setSelectedRanges] = useState<readonly string[] | null>(null)
  const selectedRange = selectedRanges?.length === 1 ? selectedRanges[0] : null, multipleRanges = (selectedRanges?.length ?? 0) > 1
  const [cutMarker, setCutMarker] = useState<{ sheet: string; range: string } | null>(null), [clipboardStatus, setClipboardStatus] = useState('')
  const [gestureStatus, setGestureStatus] = useState('')
  const [panel, setPanel] = useState<'charts' | 'summary' | null>(null)
  const [find, setFind] = useState<{ replace: boolean; scope?: { sheet: string; areas: readonly string[] } } | null>(null)
  const [rowHeightInput, setRowHeightInput] = useState('22.5'), [columnWidthInput, setColumnWidthInput] = useState('18')
  const [sortHeader, setSortHeader] = useState(true), [filterValue, setFilterValue] = useState('')
  const [fontSizeInput, setFontSizeInput] = useState('11'), [borderColor, setBorderColor] = useState('#000000')
  const [borderLine, setBorderLine] = useState<'thin' | 'medium' | 'thick' | 'dashed' | 'dotted'>('thin')
  const [validationKind, setValidationKind] = useState<'list' | 'number'>('list'), [validationList, setValidationList] = useState('待处理\n进行中\n已完成')
  const [validationMinimum, setValidationMinimum] = useState('0'), [validationMaximum, setValidationMaximum] = useState('100'), [validationWhole, setValidationWhole] = useState(false), [validationBlank, setValidationBlank] = useState(true)
  const [conditionOperator, setConditionOperator] = useState<XlsxConditionalFormatRule['operator']>('greaterThan'), [conditionValue, setConditionValue] = useState('100'), [conditionMaximum, setConditionMaximum] = useState('200')
  const [conditionFill, setConditionFill] = useState('#fff2cc'), [conditionText, setConditionText] = useState('#9c0006'), [conditionUseFill, setConditionUseFill] = useState(true), [conditionUseText, setConditionUseText] = useState(false)
  const view = baseline.current ?? snapshot
  const sheets = view.inspection.format === 'xlsx' ? view.inspection.sheets : []
  const sheet = sheets.find(value => value.name === sheetName) ?? (selectedSheetPart.current ? sheets.find(value => value.part === selectedSheetPart.current) : undefined) ?? sheets[0]
  const chartSheet = snapshot.inspection.format === 'xlsx' ? snapshot.inspection.sheets.find(value => sheet?.part ? value.part === sheet.part : value.name === sheet?.name) : undefined
  if (sheet) selectedSheetPart.current = sheet.part
  const index = useMemo(() => indexWorksheet(sheet), [sheet])
  const { cells, invalid: invalidCells, merged: mergedRanges } = index
  const dirty = drafts.current.size > 0 || columnDrafts.current.size > 0
  const selected = position(selectedCell) ?? { row: 1, column: 1 }
  const rangeRef = selectedRange ?? selectedCell, selectedBounds = parsedMergedRanges([rangeRef])[0] ?? rangeBetween(selectedCell)
  const actionRanges = selectedRanges?.length ? selectedRanges : [selectedCell], rangeLabel = xlsxGridSelectionLabel(actionRanges)
  const singleRangeDisabled = busy || !sheet || multipleRanges
  const rowCount = Math.min(1048576, Math.max(index.rows, selected.row + 30))
  const columnCount = Math.min(16384, Math.max(index.columns, selected.column + 8))
  const statistics = useMemo(() => !dirty && selectedRanges ? selectionStats(index.cells, selectedRanges, index.hidden) : '', [index, selectedRanges, dirty])
  const draftKey = (name: string, cell: string) => JSON.stringify([name, cell])
  const parseInput = (cell: string, text: string) => inputValue(text, cells.get(cell)?.numberFormat)
  const sourceText = (cell: string) => { const value = cells.get(cell); return value?.formula !== undefined ? '=' + value.formula : value?.value === null || value?.value === undefined ? '' : String(value.value) }
  const editorText = (cell: string) => drafts.current.get(draftKey(sheet?.name ?? '', cell))?.text ?? sourceText(cell)
  const displayText = (cell: string) => {
    const pending = drafts.current.get(draftKey(sheet?.name ?? '', cell))
    const original = cells.get(cell)
    return pending?.text ?? original?.display ?? (original?.value !== null && original?.value !== undefined ? String(original.value) : original?.formula ? '=' + original.formula : '')
  }
  const validationFeedback = (cell: string): XlsxCellValidationFeedback | undefined => {
    const pending = drafts.current.get(draftKey(sheet?.name ?? '', cell)), original = cells.get(cell)
    if (!pending && original?.validation) return original.validation
    const input = pending ? parseInput(cell, pending.text) : original?.value ?? null, formula = input !== null && typeof input === 'object'
    const feedback = (sheet?.dataValidations ?? []).filter(rule => xlsxRuleContains(rule.ranges, cell)).map(rule => xlsxValidationFeedback(formula ? null : input, rule, formula || !pending && !!original?.formula && original.value === null))
    return feedback.find(value => value.state === 'invalid') ?? feedback.find(value => value.state === 'unsupported') ?? feedback[0]
  }
  const cellPresentation = (cell: string) => {
    const pending = drafts.current.get(draftKey(sheet?.name ?? '', cell)), original = cells.get(cell), input = pending ? parseInput(cell, pending.text) : original?.value ?? null
    const conditional = typeof input === 'object' && input !== null ? undefined : xlsxConditionalStyle(input, sheet?.conditionalFormats ?? [], cell)
    return { display: displayText(cell), editor: editorText(cell), formula: pending ? typeof input === 'object' && input !== null : original?.formula !== undefined,
      style: { ...original?.style, ...conditional }, validation: validationFeedback(cell) }
  }
  const selectedValidation = sheet?.dataValidations?.find(rule => xlsxRuleContains(rule.ranges, selectedCell)), selectedCondition = sheet?.conditionalFormats?.find(rule => xlsxRuleContains(rule.ranges, selectedCell))
  const selectedFeedback = validationFeedback(selectedCell), listChoices = selectedValidation?.rule?.kind === 'list' ? selectedValidation.rule.values : undefined
  const unknownRules = [...sheet?.dataValidations ?? [], ...sheet?.conditionalFormats ?? []].filter(rule => !rule.supported)
  useEffect(() => {
    const rule = selectedValidation?.rule
    if (!rule) return
    setValidationKind(rule.kind); setValidationBlank(rule.allowBlank !== false)
    if (rule.kind === 'list') setValidationList(rule.values.join('\n'))
    else { setValidationMinimum(String(rule.minimum)); setValidationMaximum(String(rule.maximum)); setValidationWhole(rule.whole ?? false) }
  }, [selectedCell, sheet?.name, JSON.stringify(selectedValidation?.rule)])
  useEffect(() => {
    const rule = selectedCondition?.rule
    if (!rule) return
    setConditionOperator(rule.operator); setConditionValue(String(rule.value)); setConditionMaximum(String(rule.maximum ?? rule.value)); setConditionUseFill(!!rule.fillColor); setConditionUseText(!!rule.fontColor)
    if (rule.fillColor) setConditionFill('#' + rule.fillColor.slice(-6)); if (rule.fontColor) setConditionText('#' + rule.fontColor.slice(-6))
  }, [selectedCell, sheet?.name, JSON.stringify(selectedCondition?.rule)])
  const selectedMerge = mergedRanges.find(value => rangeContains(value, selected))
  const selectedSubordinate = !!selectedMerge && cellName(selectedMerge.first) !== selectedCell
  const originalColumnWidth = (column: number) => { const width = sheet?.columnWidths?.find(value => column >= value.min && column <= value.max)?.width; return width === undefined ? XLSX_DEFAULT_COLUMN_PIXELS : columnWidthPixels(width) }
  const columnWidth = (column: number) => { const pending = columnDrafts.current.get(draftKey(sheet?.name ?? '', String(column))); return pending ? columnWidthPixels(pending.width) : originalColumnWidth(column) }
  const changedOutside = dirty && JSON.stringify(snapshot.binding) !== JSON.stringify(view.binding)
  useEffect(() => { setRowHeightInput(String(sheet?.rowHeights?.find(value => value.row === selected.row)?.height ?? 22.5)); setColumnWidthInput(String(sheet?.columnWidths?.find(value => selected.column >= value.min && selected.column <= value.max)?.width ?? 18)) }, [sheet?.name, sheet?.rowHeights, sheet?.columnWidths, selected.row, selected.column])
  useEffect(() => {
    if (active && sheet) focusCallback.current?.({ sheet: sheet.name, part: sheet.part, ...(multipleRanges ? { ranges: [...selectedRanges!] } : { cell: selectedRange ?? selectedCell }) })
  }, [active, sheet?.name, sheet?.part, selectedCell, selectedRanges])

  function requireSingleArea(action: string): boolean {
    if (!multipleRanges) return true
    setError(`多区域选择暂不支持${action}；请先普通单击或输入地址，选择一个连续区域。`)
    return false
  }
  function setDraft(cell: string, text: string, notify = true) {
    if (!sheet || busyRef.current || !requireSingleArea('编辑单元格内容')) return
    editVersion.current++
    baseline.current ??= latest.current
    const key = draftKey(sheet.name, cell)
    if (text === sourceText(cell)) drafts.current.delete(key); else drafts.current.set(key, { sheet: sheet.name, cell, text })
    if (notify) notifyDrafts()
  }
  function notifyDrafts() { const pending = drafts.current.size > 0 || columnDrafts.current.size > 0; if (!pending) baseline.current = null; onDirtyChange?.(pending); update(value => value + 1) }
  function setColumnWidth(column: number, pixels: number) {
    if (!sheet || busyRef.current || !requireSingleArea('调整列宽')) return
    editVersion.current++
    baseline.current ??= latest.current
    const key = draftKey(sheet.name, String(column))
    if (originalColumnWidth(column) === Math.round(pixels)) columnDrafts.current.delete(key)
    else columnDrafts.current.set(key, { type: 'columnWidth', sheet: sheet.name, column, width: columnWidthCharacters(pixels) })
    notifyDrafts()
  }
  function focus(cell: string) {
    setSelectedCell(cell); setAddressInput(cell)
  }
  async function commit(extra: Edit[] = [], expectedBinding?: OfficeDocumentSnapshot['binding']): Promise<boolean> {
    if (composing.current) { setError('请先完成当前输入，再保存或切换。'); return false }
    const edits: Edit[] = [...drafts.current.values()].map(value => ({ sheet: value.sheet, cell: value.cell, value: parseInput(value.cell, value.text) }))
    edits.push(...columnDrafts.current.values())
    edits.push(...extra)
    if (!edits.length) { setError(null); return true }
    if (busyRef.current) return false
    busyRef.current = true; setBusy(true); setError(null)
    try {
      await onEdit(expectedBinding ?? (baseline.current ?? latest.current).binding, { format: 'xlsx', edits })
      drafts.current.clear(); columnDrafts.current.clear(); baseline.current = null; onDirtyChange?.(false); update(value => value + 1)
      return true
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return false }
    finally { busyRef.current = false; setBusy(false) }
  }
  useImperativeHandle(ref, () => ({ flush: () => commit() }))
  async function history(action: () => Promise<void>) {
    // The shared History owner drains this editor once more before publishing.
    // Its empty flush must succeed; this gate owns shortcut reentrancy instead.
    if (busyRef.current || !await commit() || busyRef.current) return
    busyRef.current = true; setBusy(true); setError(null)
    try { await action() } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { busyRef.current = false; setBusy(false) }
  }
  function openFind(replace = false) {
    if (!sheet) return
    const scope = selectedRanges && (multipleRanges || selectedRange?.includes(':')) ? { sheet: sheet.name, areas: selectedRanges } : undefined
    setFind({ replace, scope })
  }
  function showCell(name: string, ref: string) {
    setSheetName(name); setSelectedRanges(null); focus(ref)
    requestAnimationFrame(() => grid.current?.jump(ref))
  }
  async function summarize(operation: QuickFunction) {
    if (!sheet || busy || !requireSingleArea('快速公式')) return
    if (dirty) { setError('请先按 Enter 确认当前输入，再插入快速公式。'); return }
    try {
      const edit = quickFormula(sheet, cells, selectedBounds, operation)
      if (await commit([edit])) {
        jump(edit.cell)
        // Disabling the formula picker while saving releases focus in Chromium.
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) grid.current?.viewport()?.querySelector<HTMLInputElement>(`[data-cell="${edit.cell}"]`)?.focus({ preventScroll: true })
        })
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  function keydown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || composing.current) return
    const key = event.key.toLowerCase()
    if (event.altKey && key === '=' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); event.stopPropagation(); void summarize('SUM'); return }
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) return
    if (key === 'f' || key === 'h') {
      event.preventDefault(); event.stopPropagation()
      if (find) {
        setFind({ ...find, replace: key === 'h' || find.replace })
        event.currentTarget.querySelector<HTMLInputElement>('.office-xlsx-find input[type=search]')?.select()
      } else openFind(key === 'h')
      return
    }
    if ((event.target as Element).closest('.office-xlsx-find')) return
    if (['b', 'i', 'u'].includes(key) && (event.target as Element).closest('.office-xlsx-grid-shell,.office-sheet-formula')) {
      event.preventDefault(); event.stopPropagation()
      if (!busy) styleSelection(key === 'b' ? { bold: !selectedStyle?.bold } : key === 'i' ? { italic: !selectedStyle?.italic } : { underline: !selectedStyle?.underline })
      return
    }
    if (key === 's') { event.preventDefault(); event.stopPropagation(); void (onSave ?? commit)() }
    if (key === 'z' || key === 'y') { event.preventDefault(); event.stopPropagation(); void history(key === 'y' || event.shiftKey ? onRedo : onUndo) }
    if (key === 'd' || key === 'r') { event.preventDefault(); event.stopPropagation(); void fill(key === 'd' ? 'down' : 'right') }
  }
  function jump(cell: string) {
    if (cell.includes(':')) {
      const range = parsedMergedRanges([cell])[0]
      if (!range) { setError('请输入有效范围，例如 A1:C10。'); return }
      const normalized = `${cellName(range.first)}:${cellName(range.last)}`
      setSelectedRanges([normalized]); focus(cellName(range.last)); requestAnimationFrame(() => grid.current?.selectRange(normalized)); return
    }
    const pos = position(cell)
    if (!pos) { setError('请输入有效单元格地址，例如 A1 或 XFD1048576。'); return }
    const merge = mergedRanges.find(value => rangeContains(value, pos)), target = merge ? cellName(merge.first) : cellName(pos)
    setSelectedRanges(null); focus(target)
    requestAnimationFrame(() => grid.current?.jump(target))
  }
  async function chooseSheet(name: string) {
    if (!await commit()) return
    setSheetName(name); setSelectedRanges(null); setSelectedCell('A1'); setAddressInput('A1')
    const target = sheets.find(value => value.name === name); onFocusChange?.({ sheet: name, cell: 'A1', part: target?.part })
  }
  async function applySheetAction() {
    if (!requireSingleArea('工作表结构调整')) return
    const target = sheetInput.trim()
    if (!target || !sheetAction) return
    if (await commit([sheetAction === 'add' ? { type: 'sheetAdd', name: target } : { type: 'sheetRename', sheet: sheet!.name, name: target }])) {
      setSheetName(target); setSheetAction(null); setSheetInput('')
    }
  }
  function cancelCut() { pendingCut.current = null; setCutMarker(null); setClipboardStatus('') }
  function copyCells(range: CellRange, mode: 'copy' | 'cut') {
    if (!sheet || busyRef.current || !requireSingleArea('复制或剪切')) return null
    if (drafts.current.size || columnDrafts.current.size || composing.current) { setError('请先按 Enter 确认当前输入，再复制或剪切区域。'); return null }
    if ((range.last.row - range.first.row + 1) * (range.last.column - range.first.column + 1) > 20000) { setError('单次复制或剪切最多支持 20,000 个单元格。'); return null }
    try {
      const rows = []
      for (let row = range.first.row; row <= range.last.row; row++) {
        const values = []
        for (let column = range.first.column; column <= range.last.column; column++) { const ref = cellName({ row, column }), original = cells.get(ref); values.push({ value: original?.formula !== undefined ? { formula: original.formula } : original?.value ?? null, display: displayText(ref) }) }
        rows.push(values)
      }
      const captured = createXlsxClipboard({ binding: view.binding, sheet: sheet.name, anchor: cellName(range.first), cells: rows, mode, ...(mode === 'cut' ? { cutToken: crypto.randomUUID() } : {}) })
      const rangeLabel = cellName(range.first) + (cellName(range.first) === cellName(range.last) ? '' : ':' + cellName(range.last))
      pendingCut.current = captured.pendingCut; setCutMarker(mode === 'cut' ? { sheet: sheet.name, range: rangeLabel } : null); setError(null)
      setClipboardStatus(mode === 'cut' ? `已标记剪切 ${sheet.name}!${rangeLabel}；粘贴成功后才清空来源，Esc 可取消。` : `已复制 ${sheet.name}!${rangeLabel} 的内容、公式和单元格样式；区域验证、条件格式、批注与对象保持原位置。`)
      return captured
    } catch { setError('当前区域无法生成完整复制内容，请缩小范围并确认公式已输入。'); return null }
  }
  async function paste(text: string, startCell: string, internalData?: string) {
    if (!sheet || !requireSingleArea('粘贴')) return
    const copied = readXlsxClipboard(internalData)
    if (copied.status === 'invalid') { setError(copied.message); return }
    if (copied.status === 'internal') {
      if (drafts.current.size || columnDrafts.current.size || composing.current) { setError('请先按 Enter 确认当前输入，再重新复制并粘贴区域。'); return }
      const plan = planXlsxClipboardPaste(copied.payload, { binding: view.binding, sheet: sheet.name, cell: startCell }, pendingCut.current)
      if (plan.status === 'blocked') { setError(plan.message); return }
      const accepted = await commit([plan.intent], plan.expectedBinding)
      pendingCut.current = settleXlsxClipboardCut(pendingCut.current, plan, accepted)
      if (accepted) { if (!pendingCut.current) setCutMarker(null); setClipboardStatus(`已${plan.intent.mode === 'cut' ? '移动' : '粘贴'}到 ${sheet.name}!${plan.targetRange}。`); jump(plan.targetRange) }
      return
    }
    cancelCut()
    const start = position(startCell)!
    const values = parseTsv(text)
    if (values.reduce((n, row) => n + row.length, 0) > 20000) { setError('单次粘贴最多支持 20,000 个单元格。'); return }
    if (start.row + values.length - 1 > 1048576 || values.some(row => start.column + row.length - 1 > 16384)) { setError('粘贴范围超出工作表边界。'); return }
    for (let row = 0; row < values.length; row++) for (let column = 0; column < values[row].length; column++) {
      const target = { row: start.row + row, column: start.column + column }, merge = mergedRanges.find(value => rangeContains(value, target))
      if (merge && cellName(merge.first) !== cellName(target)) { setError(`粘贴范围覆盖合并单元格，请先在 ${cellName(merge.first)} 编辑主单元格。`); return }
    }
    for (let row = 0; row < values.length; row++) for (let column = 0; column < values[row].length; column++) setDraft(columnName(start.column + column) + (start.row + row), values[row][column], false)
    notifyDrafts()
  }
  const hasUnsavedChanges = dirty || snapshot.draftDirty
  const sheetIndex = sheet ? sheets.indexOf(sheet) : -1
  function sheetCommand(command: string) {
    if (!requireSingleArea('工作表结构调整')) return
    if (command === 'add' || command === 'rename') {
      setSheetAction(command); setSheetInput(command === 'add' ? '新工作表' : sheet?.name ?? '')
    } else if (sheet) {
      if (command === 'delete') void commit([{ type: 'sheetDelete', sheet: sheet.name }])
      if (command === 'left' || command === 'right') {
        void commit([{ type: 'sheetMove', sheet: sheet.name, index: sheetIndex + (command === 'left' ? -1 : 1) }])
      }
    }
  }
  async function fill(direction: 'down' | 'right') {
    if (!sheet || busyRef.current || !requireSingleArea('向下或向右填充')) return
    try {
      const edits = fillRange(selectedBounds, direction, cell => {
        const pending = drafts.current.get(draftKey(sheet.name, cell))
        if (pending) return parseInput(cell, pending.text)
        const original = cells.get(cell); return original?.formula !== undefined ? { formula: original.formula } : original?.value ?? null
      })
      if (!edits.length) { setError(direction === 'down' ? '向下填充需要选择至少两行。' : '向右填充需要选择至少两列。'); return }
      await commit(edits.map(edit => ({ ...edit, sheet: sheet.name })))
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  async function dragFill(source: CellRange, target: CellRange, direction: 'down' | 'right'): Promise<boolean> {
    if (!sheet || busyRef.current || !requireSingleArea('拖拽填充')) return false
    if (drafts.current.size || columnDrafts.current.size || composing.current) { setError('请先按 Enter 确认当前输入，再拖拽填充。'); return false }
    if ((sheet.hiddenRows ?? []).some(row => row >= target.first.row && row <= target.last.row)
      || (sheet.hiddenColumns ?? []).some(columns => columns.min <= target.last.column && columns.max >= target.first.column)) { setError('拖拽填充范围包含隐藏行或列，请先取消隐藏。'); return false }
    if (mergedRanges.some(merge => merge.first.row <= target.last.row && merge.last.row >= target.first.row && merge.first.column <= target.last.column && merge.last.column >= target.first.column)) { setError('拖拽填充范围包含合并单元格，请先取消合并。'); return false }
    try {
      const plan = planXlsxAutoFill(target, direction, cell => { const original = cells.get(cell); return {
        value: original?.formula !== undefined ? { formula: original.formula } : original?.value ?? null,
        numberFormat: original?.numberFormat, numberFormatId: original?.numberFormatId,
      } }, source)
      if (!plan.edits.length) return false
      const accepted = await commit(plan.edits.map(edit => ({ ...edit, sheet: sheet.name })))
      if (accepted) setGestureStatus(`已填充 ${cellName(target.first)}:${cellName(target.last)}；${plan.message}${plan.mode === 'copy' ? ' 保留目标格式。' : ''}`)
      return accepted
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return false }
  }
  function styleSelection(style: Extract<Edit, { type: 'rangeStyle' }>['style']) { if (sheet) void commit(actionRanges.map(range => ({ type: 'rangeStyle' as const, sheet: sheet.name, range, style }))) }
  async function rangeCommand(type: 'mergeCells' | 'unmergeCells' | 'clear' | 'asc' | 'desc') {
    if (!sheet || !requireSingleArea('合并、排序或清空内容')) return
    if (type === 'mergeCells' || type === 'unmergeCells') { await commit([{ type, sheet: sheet.name, range: rangeRef }]); return }
    if (type === 'asc' || type === 'desc') { await commit([{ type: 'sortRange', sheet: sheet.name, range: rangeRef, column: selected.column, direction: type, header: sortHeader }]); return }
    const { first, last } = selectedBounds
    if ((last.row - first.row + 1) * (last.column - first.column + 1) > 20000) { setError('单次清空最多支持 20,000 个单元格。'); return }
    const edits: Edit[] = []
    for (let row = first.row; row <= last.row; row++) for (let column = first.column; column <= last.column; column++) {
      const cell = cellName({ row, column }), merge = mergedRanges.find(value => rangeContains(value, { row, column }))
      if (merge && cellName(merge.first) !== cell) continue
      edits.push({ sheet: sheet.name, cell, value: null })
    }
    await commit(edits)
  }
  function layoutCommand(action: 'rowHeight' | 'columnWidth' | 'hideRows' | 'hideColumns' | 'showAll') {
    if (!sheet || !requireSingleArea('行列尺寸或隐藏调整')) return
    const { first, last } = selectedBounds, edits: Edit[] = []
    if (last.row - first.row > 20000) { setError('单次行操作最多支持 20,000 行。'); return }
    if (action === 'rowHeight') {
      const height = Number(rowHeightInput); if (!Number.isFinite(height) || height < 0 || height > 409) { setError('行高需介于 0 至 409 磅。'); return }
      for (let row = first.row; row <= last.row; row++) edits.push({ type: 'rowHeight', sheet: sheet.name, row, height })
    }
    if (action === 'columnWidth') {
      const width = Number(columnWidthInput); if (!Number.isFinite(width) || width < 0 || width > 255) { setError('列宽需介于 0 至 255。'); return }
      for (let column = first.column; column <= last.column; column++) edits.push({ type: 'columnWidth', sheet: sheet.name, column, width })
    }
    if (action === 'hideRows') for (let row = first.row; row <= last.row; row++) edits.push({ type: 'rowHidden', sheet: sheet.name, row, hidden: true })
    if (action === 'hideColumns') for (let column = first.column; column <= last.column; column++) edits.push({ type: 'columnHidden', sheet: sheet.name, column, hidden: true })
    if (action === 'showAll') {
      for (const row of sheet.hiddenRows ?? []) edits.push({ type: 'rowHidden', sheet: sheet.name, row, hidden: false })
      for (const range of sheet.hiddenColumns ?? []) for (let column = range.min; column <= range.max; column++) edits.push({ type: 'columnHidden', sheet: sheet.name, column, hidden: false })
    }
    void commit(edits)
  }
  function filterSelection(apply: boolean) {
    if (!sheet || !requireSingleArea('筛选')) return
    const range = sheet.autoFilter?.range ?? rangeRef
    if (!apply) { void commit([{ type: 'autoFilter', sheet: sheet.name, range: null }]); return }
    if (!range.includes(':')) { setError('请选择包含标题行与数据行的范围，再设置筛选。'); return }
    void commit([{ type: 'autoFilter', sheet: sheet.name, range, column: selected.column, values: filterValue.split('\n') }])
  }
  function axisCommand(type: 'insertRows' | 'deleteRows' | 'insertColumns' | 'deleteColumns') {
    if (!sheet || !requireSingleArea('插入或删除行列')) return
    const axis = type.endsWith('Rows') ? 'row' : 'column', index = selectedBounds.first[axis], count = selectedBounds.last[axis] - index + 1
    if (count > 20000) { setError('单次操作最多支持 20,000 行，请缩小选择范围。'); return }
    void commit([{ type, sheet: sheet.name, index, count }])
  }
  const selectedStyle = cells.get(selectedCell)?.style
  useEffect(() => { setFontSizeInput(String(selectedStyle?.fontSize ?? 11)) }, [selectedCell, sheet?.name, selectedStyle?.fontSize])
  function applyFontSize() {
    const fontSize = Number(fontSizeInput)
    if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 409) { setError('字号需介于 1 至 409 磅。'); return }
    styleSelection({ fontSize })
  }
  function applyValidation(clear = false) {
    if (!sheet || !requireSingleArea('设置或清除数据验证')) return
    if (clear) { void commit([{ type: 'dataValidation', sheet: sheet.name, range: rangeRef, rule: null }]); return }
    const rule = xlsxDataValidationRuleSchema.safeParse(validationKind === 'list' ? { kind: 'list', values: validationList.split(/\r?\n/), allowBlank: validationBlank }
      : { kind: 'number', minimum: validationMinimum.trim() ? Number(validationMinimum) : NaN, maximum: validationMaximum.trim() ? Number(validationMaximum) : NaN, whole: validationWhole, allowBlank: validationBlank })
    if (!rule.success) { setError(validationKind === 'list' ? '列表请每行填写一个非空选项，不能包含逗号或非法字符；选项与分隔逗号总长最多为 255 个字符。' : '请填写有限的最小值与最大值，且最大值不小于最小值。'); return }
    void commit([{ type: 'dataValidation', sheet: sheet.name, range: rangeRef, rule: rule.data }])
  }
  function applyCondition(clear = false) {
    if (!sheet || !requireSingleArea('设置或清除条件格式')) return
    if (clear) { void commit([{ type: 'conditionalFormat', sheet: sheet.name, range: rangeRef, rule: null }]); return }
    const rule = xlsxConditionalFormatRuleSchema.safeParse({ operator: conditionOperator, value: conditionValue.trim() ? Number(conditionValue) : NaN,
      ...(conditionOperator === 'between' ? { maximum: conditionMaximum.trim() ? Number(conditionMaximum) : NaN } : {}),
      ...(conditionUseFill ? { fillColor: conditionFill.slice(1) } : {}), ...(conditionUseText ? { fontColor: conditionText.slice(1) } : {}) })
    if (!rule.success) { setError('请填写有效数值；区间上限不得小于起始值，并至少选择底纹或文字颜色。'); return }
    void commit([{ type: 'conditionalFormat', sheet: sheet.name, range: rangeRef, rule: rule.data }])
  }

  return <section className="office-leaf-editor office-sheet-editor" aria-label={`${name} Excel 编辑器`} aria-busy={busy} hidden={!active} onKeyDown={keydown}>
    <OfficeRibbon expanded={toolsOpen} onToggle={() => setToolsOpen(value => !value)} header={<><strong title={name}>{name}</strong><span role="status" className="office-leaf-status">{busy ? '正在处理…' : hasUnsavedChanges ? '有未保存修改' : '已保存'}</span>
      <span className="file-save-pair">
        <button type="button" disabled={busy || !hasUnsavedChanges} onClick={() => void (onSave ?? commit)()}>保存</button>
        {onSaveAs && <button type="button" disabled={busy} onClick={() => void onSaveAs()}>另存为</button>}
      </span>
      {onAutoSaveChange && <label className="office-autosave-toggle"><input type="checkbox" role="switch" checked={autoSave ?? false} onChange={event => onAutoSaveChange(event.target.checked)} />自动保存</label>}
      <button type="button" disabled={busy || (!dirty && !snapshot.history.undoDepth)} onClick={() => void history(onUndo)}>撤销</button>
      <button type="button" disabled={busy || dirty || !snapshot.history.redoDepth} onClick={() => void history(onRedo)}>重做</button>
      <button type="button" title="Ctrl+F 查找 · Ctrl+H 替换" disabled={!sheet} aria-expanded={!!find} onClick={() => find ? setFind(null) : openFind()}>查找与替换</button>
      <select aria-label="快速公式" title="将汇总公式写入选区下方或右侧的空白单元格，Alt+= 求和" disabled={singleRangeDisabled || dirty} value="" onChange={e => void summarize(e.target.value as QuickFunction)}>
        <option value="">∑ 快速公式</option>
        {Object.entries(quickFunctions).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select>
      <button type="button" disabled={!sheet} aria-expanded={panel === 'summary'} onClick={() => setPanel(panel === 'summary' ? null : 'summary')}>交叉汇总</button>
      <button type="button" disabled={!sheet} aria-expanded={panel === 'charts'} onClick={() => setPanel(panel === 'charts' ? null : 'charts')}>工作表图表{chartSheet?.charts?.length ? ` (${chartSheet.charts.length})` : ''}</button>
    </>}>
    <div className="office-xlsx-commandbar" role="toolbar" aria-label="单元格与范围操作">
      <span className="office-xlsx-command-target" title={actionRanges.join('；')}>{rangeLabel}</span>
      <button type="button" disabled={singleRangeDisabled} onClick={() => void fill('down')} title="Ctrl+D">向下填充</button>
      <button type="button" disabled={singleRangeDisabled} onClick={() => void fill('right')} title="Ctrl+R">向右填充</button>
      <button type="button" disabled={singleRangeDisabled} onClick={() => void rangeCommand('clear')}>清空内容</button>
      <select aria-label="字体" disabled={busy || !sheet} value={selectedStyle?.fontFamily ?? 'Calibri'} onChange={event => styleSelection({ fontFamily: event.target.value })}>
        {['Calibri', 'Arial', '微软雅黑', '宋体', 'Times New Roman'].map(value => <option key={value} value={value}>{value}</option>)}
        {selectedStyle?.fontFamily && !['Calibri', 'Arial', '微软雅黑', '宋体', 'Times New Roman'].includes(selectedStyle.fontFamily) && <option value={selectedStyle.fontFamily}>{selectedStyle.fontFamily}</option>}
      </select>
      <label>字号<input aria-label="字号" type="number" min="1" max="409" step="0.5" disabled={busy || !sheet} value={fontSizeInput} onChange={event => setFontSizeInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyFontSize() } }} /></label><button type="button" disabled={busy || !sheet} onClick={applyFontSize}>设置字号</button>
      <button type="button" disabled={busy || !sheet} aria-pressed={selectedStyle?.bold ?? false} onClick={() => styleSelection({ bold: !selectedStyle?.bold })}>加粗</button>
      <button type="button" disabled={busy || !sheet} aria-pressed={selectedStyle?.italic ?? false} onClick={() => styleSelection({ italic: !selectedStyle?.italic })}>斜体</button>
      <button type="button" disabled={busy || !sheet} aria-pressed={selectedStyle?.underline ?? false} onClick={() => styleSelection({ underline: !selectedStyle?.underline })}>下划线</button>
      <label>文字色<input type="color" aria-label="文字颜色" disabled={busy || !sheet} value={selectedStyle?.color ?? '#17212e'} onChange={event => styleSelection({ fontColor: event.target.value.slice(1) })} /></label>
      <label>填充色<input type="color" aria-label="单元格填充颜色" disabled={busy || !sheet} value={selectedStyle?.background ?? '#ffffff'} onChange={event => styleSelection({ fillColor: event.target.value.slice(1) })} /></label>
      <select aria-label="水平对齐" disabled={busy || !sheet} value={selectedStyle?.horizontal ?? 'left'} onChange={event => styleSelection({ horizontal: event.target.value as 'left' | 'center' | 'right' })}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select>
      <select aria-label="数字格式" disabled={busy || !sheet} value={cells.get(selectedCell)?.numberFormat ?? 'General'} onChange={event => styleSelection({ numberFormat: event.target.value })}>
        <option value="General">常规</option><option value="0">整数</option><option value="0.00">两位小数</option><option value="#,##0.00">千位分隔</option><option value="0%">百分比</option><option value="0.00%">百分比两位</option><option value="¥#,##0.00">人民币</option><option value="yyyy-mm-dd">日期</option><option value="@">文本</option>
        {cells.get(selectedCell)?.numberFormat && !['General', '0', '0.00', '#,##0.00', '0%', '0.00%', '¥#,##0.00', 'yyyy-mm-dd', '@'].includes(cells.get(selectedCell)!.numberFormat!) && <option value={cells.get(selectedCell)!.numberFormat}>原有格式</option>}
      </select>
      <label>边框色<input aria-label="边框颜色" type="color" disabled={busy || !sheet} value={borderColor} onChange={event => setBorderColor(event.target.value)} /></label>
      <select aria-label="边框线型" disabled={busy || !sheet} value={borderLine} onChange={event => setBorderLine(event.target.value as typeof borderLine)}><option value="thin">细线</option><option value="medium">中线</option><option value="thick">粗线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select>
      <select aria-label="单元格边框" disabled={busy || !sheet} value="" onChange={event => styleSelection({ border: { preset: event.target.value as 'all' | 'outside' | 'none', color: borderColor.slice(1), line: borderLine } })}><option value="">边框</option><option value="all">所有框线</option><option value="outside">外侧框线</option><option value="none">无框线</option></select>
      <button type="button" disabled={singleRangeDisabled} onClick={() => void rangeCommand('mergeCells')}>合并</button><button type="button" disabled={singleRangeDisabled} onClick={() => void rangeCommand('unmergeCells')}>取消合并</button>
    </div>
    <div className="office-ribbon__groups">
    <details className="office-xlsx-layout-tools"><summary>行列、排序与筛选</summary><div className="office-xlsx-commandbar">
      <label>行高（磅）<input aria-label="行高" type="number" min="0" max="409" step="0.5" value={rowHeightInput} onChange={event => setRowHeightInput(event.target.value)} /></label><button type="button" disabled={singleRangeDisabled} onClick={() => layoutCommand('rowHeight')}>设置行高</button>
      <label>列宽<input aria-label="列宽" type="number" min="0" max="255" step="0.5" value={columnWidthInput} onChange={event => setColumnWidthInput(event.target.value)} /></label><button type="button" disabled={singleRangeDisabled} onClick={() => layoutCommand('columnWidth')}>设置列宽</button>
      <button type="button" disabled={singleRangeDisabled} onClick={() => layoutCommand('hideRows')}>隐藏所选行</button><button type="button" disabled={singleRangeDisabled} onClick={() => layoutCommand('hideColumns')}>隐藏所选列</button><button type="button" disabled={singleRangeDisabled} onClick={() => layoutCommand('showAll')}>显示所有行列</button>
      <select aria-label="插入或删除行列" value="" disabled={singleRangeDisabled} onChange={event => axisCommand(event.target.value as 'insertRows' | 'deleteRows' | 'insertColumns' | 'deleteColumns')}><option value="">插入或删除行列</option><option value="insertRows">在所选行前插入</option><option value="deleteRows">删除所选行</option><option value="insertColumns">在所选列前插入</option><option value="deleteColumns">删除所选列</option></select>
      <label><input type="checkbox" checked={sortHeader} onChange={event => setSortHeader(event.target.checked)} />首行为标题</label><button type="button" disabled={singleRangeDisabled} onClick={() => void rangeCommand('asc')}>按当前列升序</button><button type="button" disabled={singleRangeDisabled} onClick={() => void rangeCommand('desc')}>按当前列降序</button>
      <label>筛选值<input aria-label="筛选匹配值" value={filterValue} onChange={event => setFilterValue(event.target.value)} placeholder="当前列精确匹配（空白可留空）" /></label><button type="button" disabled={singleRangeDisabled} onClick={() => filterSelection(true)}>筛选当前列</button><button type="button" disabled={singleRangeDisabled || !sheet?.autoFilter} onClick={() => filterSelection(false)}>清除筛选</button>
    </div></details>
    <details className="office-xlsx-layout-tools office-xlsx-rules"><summary>数据验证与条件格式</summary>
      <div className="office-xlsx-commandbar" role="group" aria-label="数据验证设置"><strong>数据验证 · {rangeRef}</strong>
        <select aria-label="数据验证类型" disabled={busy || !sheet} value={validationKind} onChange={event => setValidationKind(event.target.value as 'list' | 'number')}><option value="list">列表选择</option><option value="number">数值范围</option></select>
        {validationKind === 'list' ? <label>每行一个选项<textarea aria-label="数据验证列表选项" rows={3} value={validationList} disabled={busy || !sheet} onChange={event => setValidationList(event.target.value)} /></label>
          : <><label>最小值<input aria-label="数据验证最小值" type="number" step="any" value={validationMinimum} disabled={busy || !sheet} onChange={event => setValidationMinimum(event.target.value)} /></label><label>最大值<input aria-label="数据验证最大值" type="number" step="any" value={validationMaximum} disabled={busy || !sheet} onChange={event => setValidationMaximum(event.target.value)} /></label><label><input type="checkbox" checked={validationWhole} disabled={busy || !sheet} onChange={event => setValidationWhole(event.target.checked)} />仅限整数</label></>}
        <label><input type="checkbox" checked={validationBlank} disabled={busy || !sheet} onChange={event => setValidationBlank(event.target.checked)} />允许留空</label>
        <button type="button" disabled={singleRangeDisabled} onClick={() => applyValidation()}>设置数据验证</button><button type="button" disabled={singleRangeDisabled} onClick={() => applyValidation(true)}>清除所选数据验证</button>
      </div>
      <div className="office-xlsx-commandbar" role="group" aria-label="条件格式设置"><strong>条件格式 · {rangeRef}</strong>
        <select aria-label="条件格式条件" disabled={busy || !sheet} value={conditionOperator} onChange={event => setConditionOperator(event.target.value as typeof conditionOperator)}><option value="greaterThan">数值大于</option><option value="lessThan">数值小于</option><option value="equal">数值等于</option><option value="between">数值介于</option></select>
        <input aria-label="条件格式阈值" type="number" step="any" value={conditionValue} disabled={busy || !sheet} onChange={event => setConditionValue(event.target.value)} />
        {conditionOperator === 'between' && <label>至<input aria-label="条件格式上限" type="number" step="any" value={conditionMaximum} disabled={busy || !sheet} onChange={event => setConditionMaximum(event.target.value)} /></label>}
        <label><input type="checkbox" checked={conditionUseFill} disabled={busy || !sheet} onChange={event => setConditionUseFill(event.target.checked)} />底纹<input type="color" aria-label="条件格式底纹颜色" disabled={busy || !sheet || !conditionUseFill} value={conditionFill} onChange={event => setConditionFill(event.target.value)} /></label>
        <label><input type="checkbox" checked={conditionUseText} disabled={busy || !sheet} onChange={event => setConditionUseText(event.target.checked)} />文字色<input type="color" aria-label="条件格式文字颜色" disabled={busy || !sheet || !conditionUseText} value={conditionText} onChange={event => setConditionText(event.target.value)} /></label>
        <button type="button" disabled={singleRangeDisabled} onClick={() => applyCondition()}>设置条件格式</button><button type="button" disabled={singleRangeDisabled} onClick={() => applyCondition(true)}>清除所选条件格式</button>
      </div>
      {(selectedValidation || selectedCondition) && <p className="office-xlsx-rule-summary">{selectedValidation && `数据验证 ${selectedValidation.ranges.join('、')}：${selectedValidation.message} `}{selectedCondition && `条件格式 ${selectedCondition.ranges.join('、')}：${selectedCondition.message}`}</p>}
    </details>
    </div>
    </OfficeRibbon>
    {sheetAction && <form className="office-leaf-toolbar" onSubmit={event => { event.preventDefault(); void applySheetAction() }}><label>工作表名称 <input autoFocus aria-label="工作表名称" value={sheetInput} onChange={event => setSheetInput(event.target.value)} /></label><button type="submit" disabled={singleRangeDisabled}>确定</button><button type="button" onClick={() => setSheetAction(null)}>取消</button></form>}
    {find && sheet && <XlsxFindBar sheet={sheet} sheets={sheets} disabled={busy || dirty} commit={commit} scope={find.scope} showReplace={find.replace}
      onReplaceChange={replace => setFind({ ...find, replace })} onClose={() => setFind(null)} onJump={match => showCell(match.sheet, match.cell)} />}
    <div className="office-sheet-formula"><input aria-label="转到单元格" value={addressInput} onChange={event => setAddressInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); jump(addressInput) } }} /><span aria-hidden="true">fx</span>
      <input aria-label="单元格内容或公式" disabled={busy || !sheet} readOnly={selectedSubordinate || multipleRanges} aria-invalid={selectedFeedback?.state === 'invalid' || undefined} title={multipleRanges ? '多区域仅批量设置格式；请先恢复单区再编辑内容。' : selectedSubordinate ? `合并单元格，请编辑 ${cellName(selectedMerge!.first)}` : selectedFeedback?.message} value={editorText(selectedCell)} onChange={event => setDraft(selectedCell, event.target.value)} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void commit() } }} />
      {listChoices && <select aria-label="当前单元格列表选项" value="" disabled={singleRangeDisabled || selectedSubordinate} onChange={event => { if (sheet && requireSingleArea('修改列表值') && event.target.value !== '') void commit([{ sheet: sheet.name, cell: selectedCell, value: event.target.value === '-1' ? null : listChoices[Number(event.target.value)] }]) }}><option value="">选择列表值…</option>{selectedValidation?.rule?.allowBlank !== false && <option value="-1">留空</option>}{listChoices.map((value, index) => <option key={index} value={index}>{value}</option>)}</select>}
    </div>
    {selectedFeedback && <p className="office-xlsx-validation-feedback" data-state={selectedFeedback.state} role="status">{selectedCell} · {selectedFeedback.state === 'invalid' ? '输入不符合规则：' : selectedFeedback.state === 'unsupported' ? '验证提示：' : '数据验证：'}{selectedFeedback.message}</p>}
    {invalidCells.length > 0 && <p className="office-xlsx-rule-summary">已存单元格中有 {invalidCells.length} 个值不符合数据验证，原值已保留。<button type="button" disabled={busy} onClick={() => jump(invalidCells[0].cell)}>查看首个：{invalidCells[0].cell}</button></p>}
    {unknownRules.length > 0 && <p className="office-xlsx-rule-summary">保留 {unknownRules.length} 条复杂原件规则；与其重叠的规则设置需在原软件中完成。</p>}
    {changedOutside && <p className="office-leaf-message" role="alert">文件已被其他操作更新。当前输入已保留；保存会检查原版本。</p>}
    {error && <p className="office-leaf-message" role="alert">{error}</p>}
    {clipboardStatus && <p className="office-xlsx-rule-summary" role="status">{clipboardStatus}</p>}
    {multipleRanges && <p className="office-xlsx-rule-summary office-xlsx-multi-selection" role="status">多区域模式：格式修改同时应用于各区；复制、剪切、粘贴、填充、合并、排序、筛选、规则和结构调整暂不支持。</p>}
    {gestureStatus && <p className="office-xlsx-rule-summary" role="status">{gestureStatus}</p>}
    {snapshot.diagnostics?.length ? <p className="office-leaf-message" role="status">{snapshot.diagnostics.map(value => value.message).filter((value, index, all) => all.indexOf(value) === index).join(' ')}</p> : null}
    {mergedRanges.length > 0 && <p className="office-leaf-message">合并单元格请在左上角主单元格编辑。</p>}
    <div className="office-xlsx-workarea"><XlsxCellGrid key={sheet?.part ?? sheet?.name ?? ''} ref={grid} sheetName={sheet?.name ?? ''} selectedCell={selectedCell} rowCount={rowCount} columnCount={columnCount} busy={busy} gestureVersion={`${JSON.stringify(snapshot.binding)}:${editVersion.current}`}
      mergedRanges={sheet?.mergedRanges} cutRange={cutMarker?.sheet === sheet?.name ? cutMarker?.range : undefined} columnWidth={columnWidth} onColumnWidth={setColumnWidth} hiddenRows={sheet?.hiddenRows} hiddenColumns={sheet?.hiddenColumns}
      rowHeight={index.rowHeight}
      cell={cellPresentation}
      onFocus={focus} onSelection={setSelectedRanges} onDraft={setDraft} onCopy={copyCells} onCancelCut={cancelCut} onPaste={(text, cell, data) => { void paste(text, cell, data) }} onCommit={() => commit()} onComposition={value => { composing.current = value }} onFill={dragFill} onNotice={setGestureStatus} />
    {panel === 'charts' && sheet && <XlsxChartPanel sheetName={chartSheet?.name ?? sheet.name} charts={chartSheet?.charts ?? []} pendingInput={dirty} onClose={() => setPanel(null)}>
      <XlsxChartComposer sheet={sheet} commit={commit} disabled={singleRangeDisabled || dirty} range={rangeRef} />
    </XlsxChartPanel>}
    {panel === 'summary' && sheet && <XlsxSummaryPanel key={JSON.stringify([sheet.part ?? sheet.name, rangeRef])} sheet={sheet} sheets={sheets} cells={cells} area={selectedBounds} disabled={singleRangeDisabled || dirty}
      commit={commit} onCreated={name => { setPanel(null); showCell(name, 'A1') }} onClose={() => setPanel(null)} />}
    </div>
    <nav className="office-sheet-tabs" aria-label="工作表"><span className="office-leaf-hint">{selectedCell}</span>{sheets.map(value => <button type="button" key={value.part ?? value.name} aria-pressed={value.name === sheet?.name} disabled={busy} onClick={() => void chooseSheet(value.name)}>{value.name}</button>)}
      <select aria-label="工作表操作" value="" disabled={singleRangeDisabled} onChange={event => sheetCommand(event.target.value)}>
        <option value="">工作表操作</option><option value="add">新增工作表</option><option value="rename" disabled={!sheet}>重命名工作表</option>
        <option value="delete" disabled={!sheet || sheets.length < 2}>删除工作表</option>
        <option value="left" disabled={sheetIndex <= 0}>工作表左移</option>
        <option value="right" disabled={sheetIndex < 0 || sheetIndex >= sheets.length - 1}>工作表右移</option>
      </select>
      {statistics && <span className="office-xlsx-stats" aria-label="选区统计">{statistics}</span>}
    </nav>
    <OfficeSelectionTools active={active} selectionKey={`${sheet?.name ?? ''}:${JSON.stringify(selectedRanges)}`}
      viewport={() => grid.current?.viewport() ?? null} measure={() => selectedRanges?.length ? grid.current?.selectionRect() ?? null : null}
      suspended={busy} selection={sheet && selectedRanges?.length ? { scope: 'range', focus: { sheet: sheet.name, part: sheet.part, ...(multipleRanges ? { ranges: [...selectedRanges] } : { range: selectedRanges[0] }) },
        label: `${sheet.name}!${selectedRanges.join('、')}`, editScope: { format: 'xlsx', sheet: sheet.name, ...(multipleRanges ? { ranges: [...selectedRanges] } : { range: selectedRanges[0] }) },
        readEditVersion: () => editVersion.current } : null}>
      {selectedRange && !selectedRange.includes(':') && <QuickBarButton label="编辑单元格" text="编辑单元格" disabled={selectedSubordinate} onClick={() => grid.current?.editCell()} />}
    </OfficeSelectionTools>
  </section>
})
