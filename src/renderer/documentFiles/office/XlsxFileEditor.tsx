import { DismissibleError } from '../../ui/DismissibleError'
import { OfficeRibbon, RibbonButton, RibbonGroup, RibbonRow, RibbonFileActions } from './OfficeRibbon'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowDownAZ, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowRightToLine, ArrowUpAZ, ArrowUpToLine, Baseline, Bold,
  ChartColumnBig, Check, Columns3, Divide, Eraser, Eye, FilePenLine, FilePlus2, FilterX, Grid2x2, Hash, Italic,
  ListFilter, ListFilterPlus, PaintBucket, Rows3, Search, Sigma, TableCellsMerge, TableCellsSplit, TableProperties, Underline,
} from 'lucide-react'
import { FitRow } from '../../ui/FitRow'
import { resourceContentSha256Async } from '../../../shared/resourceContent'
import { displayCell } from '../../../shared/workbench/officeCellValue'
import type { WorkspaceCellTarget } from '../../../shared/workbench/workspaceLinks'
import type { OfficeEditContent } from '../../../shared/workbench/officeFiles'
import type { OfficeDocumentSnapshot } from '../../../shared/workbench/officeDocument'
import type { OfficeEditorHandle } from './officeEditorHandle'
import type { OfficeLeafEditorProps } from './officeLeafEditorProps'
import { xlsxConditionalFormatRuleSchema, xlsxConditionalStyle, xlsxDataValidationRuleSchema, xlsxRuleContains, xlsxValidationFeedback, type XlsxCellValidationFeedback, type XlsxConditionalFormatRule } from '../../../shared/workbench/xlsxRules'
import { XlsxCellGrid, type XlsxCellGridHandle } from './XlsxCellGrid'
import { xlsxDataBarBackgrounds } from './xlsxDataBars'
import { cellName, columnName, columnWidthCharacters, columnWidthPixels, fillRange, inputValue, parsedMergedRanges, parseTsv, position, rangeBetween, rangeContains, XLSX_DEFAULT_COLUMN_PIXELS, type CellRange } from './xlsxGridModel'
import { createXlsxClipboard, planXlsxClipboardPaste, readXlsxClipboard, settleXlsxClipboardCut, type XlsxPendingCut } from './xlsxClipboardModel'
import { QuickBarButton } from '../../editing/quickbar/SelectionQuickBar'
import { OfficeSelectionTools } from './OfficeSelectionTools'
import { XlsxChartPanel } from './XlsxChartPanel'
import { XlsxChartComposer, XlsxFindBar, XlsxSummaryPanel } from './XlsxProductivityTools'
import { indexWorksheet, quickFormula, quickFunctions, selectionStats, type QuickFunction } from './xlsxProductivity'
import type { Worksheet } from '../../../shared/workbench/xlsxProductivity'
import { planXlsxAutoFill } from './xlsxAutoFill'
import { xlsxGridSelectionLabel } from './xlsxGridSelection'
import { usePropertyDraftFlush } from '../../ui/properties/PropertyControls'
import './officeLeafEditor.css'
import './xlsxFileEditor.css'
import './xlsxRibbon.css'

type Edit = Extract<OfficeEditContent, { format: 'xlsx' }>['edits'][number]
type EmbeddedView = {
  bindingKey: string; sheet: string; cell: string; openingInput?: { text: string; submit: boolean }
  onRangeAction?(action: 'place' | 'links' | 'trials', sheet: string, ranges: readonly string[]): void
}
type RevealCell = WorkspaceCellTarget & { handled(): void }

/** Register only GLX-owned inputs. File tabs already have their own flush owner. */
function EmbeddedDraft({ flush, port }: { flush(): Promise<boolean>; port: Parameters<typeof usePropertyDraftFlush>[1] }) {
  usePropertyDraftFlush(flush, port)
  return null
}

const formulaIcons = { SUM: Sigma, AVERAGE: Divide, COUNT: Hash, MAX: ArrowUpToLine, MIN: ArrowDownToLine, SUBTOTAL: ListFilterPlus }
type SheetPosition = { cell: string; left: number; top: number }
const sheetKey = (sheet: Worksheet) => sheet.part ? JSON.stringify([sheet.part, sheet.sheetId]) : sheet.name

/** A virtualized grid whose edits patch original worksheet parts through the shared file owner. */
export const XlsxFileEditor = forwardRef<OfficeEditorHandle, OfficeLeafEditorProps & { embedded?: EmbeddedView; revealCell?: RevealCell }>(function XlsxFileEditor({
  snapshot, name, active = true, onEdit, onUndo, onRedo, onDirtyChange, onFocusChange, retrySaveAs, autoSave, onAutoSaveChange, onSave, onSaveAs, embedded, revealCell,
}, ref) {
  const [toolsOpen, setToolsOpen] = useState(!embedded)
  const [toolTab, setToolTab] = useState('开始')
  type CellDraft = { sheet: string; cell: string; text: string }
  const drafts = useRef(new Map<string, CellDraft>())
  const cellEntry = useRef<{ key: string; before?: CellDraft; baseline: OfficeDocumentSnapshot | null } | null>(null)
  const columnDrafts = useRef(new Map<string, { type: 'columnWidth'; sheet: string; column: number; width: number }>())
  const baseline = useRef<OfficeDocumentSnapshot | null>(null), latest = useRef(snapshot); latest.current = snapshot
  const busyRef = useRef(false), composing = useRef(false), grid = useRef<XlsxCellGridHandle>(null)
  const formulaRow = useRef<HTMLDivElement>(null)
  const handledReveal = useRef<RevealCell | undefined>(undefined)
  const [workspaceJump, setWorkspaceJump] = useState<RevealCell>()
  const inFlight = useRef<Promise<boolean> | undefined>(undefined)
  const [nextInput, setNextInput] = useState<string>()
  const savingInput = useRef<CellDraft | undefined>(undefined)
  const resumeFocus = useRef<{ frame: HTMLElement; field: HTMLElement } | null>(null)
  const editVersion = useRef(0)
  const pendingCut = useRef<XlsxPendingCut | null>(null)
  const selectedSheetPart = useRef<string | undefined>(undefined), focusCallback = useRef(onFocusChange); focusCallback.current = onFocusChange
  const sheetPositions = useRef(new Map<string, SheetPosition>())
  const tabReturn = useRef<SheetPosition | undefined>(undefined)
  const [applying, setApplying] = useState(false), [committing, setCommitting] = useState(false)
  const [, update] = useState(0), [error, setError] = useState<string | null>(null)
  // The grid can accept the next input while commands wait for the entire save queue.
  const busy = applying || committing
  const [sheetName, setSheetName] = useState(embedded?.sheet ?? ''), [selectedCell, setSelectedCell] = useState(embedded?.cell ?? 'A1'), [addressInput, setAddressInput] = useState(embedded?.cell ?? 'A1')
  const [sheetAction, setSheetAction] = useState<'add' | 'rename' | null>(null), [sheetInput, setSheetInput] = useState('')
  const [selectedRanges, setSelectedRanges] = useState<readonly string[] | null>(null)
  const [awaitingInput, setAwaitingInput] = useState(false)
  const selectedRange = selectedRanges?.length === 1 ? selectedRanges[0] : null, multipleRanges = (selectedRanges?.length ?? 0) > 1
  const singleCellSelected = !!selectedRange && !selectedRange.includes(':')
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
  // Deleted sheets can have their part and sheetId reused by a new sheet.
  useEffect(() => {
    const keys = new Set(sheets.map(sheetKey))
    for (const key of sheetPositions.current.keys()) if (!keys.has(key)) sheetPositions.current.delete(key)
  }, [sheets])
  const sheet = sheets.find(value => value.name === sheetName) ?? (selectedSheetPart.current ? sheets.find(value => value.part === selectedSheetPart.current) : undefined) ?? sheets[0]
  const chartSheet = snapshot.inspection.format === 'xlsx' ? snapshot.inspection.sheets.find(value => sheet?.part ? value.part === sheet.part : value.name === sheet?.name) : undefined
  if (sheet) selectedSheetPart.current = sheet.part
  const index = useMemo(() => indexWorksheet(sheet), [sheet])
  const barBackgrounds = useMemo(() => xlsxDataBarBackgrounds(sheet), [sheet])
  const { cells, invalid: invalidCells, merged: mergedRanges } = index
  const dirty = drafts.current.size > 0 || columnDrafts.current.size > 0
  const hasUnsavedChanges = dirty || snapshot.draftDirty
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
  const measureSelection = () => selectedRanges?.length ? grid.current?.selectionRect(editorText) ?? null : null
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
    return { display: displayText(cell), editor: editorText(cell), draft: !!pending, formula: pending ? typeof input === 'object' && input !== null : original?.formula !== undefined,
      style: { ...original?.style, ...conditional }, dataBar: pending ? undefined : barBackgrounds.get(cell), validation: validationFeedback(cell) }
  }
  const selectedValidation = sheet?.dataValidations?.find(rule => xlsxRuleContains(rule.ranges, selectedCell)), selectedCondition = sheet?.conditionalFormats?.find(rule => xlsxRuleContains(rule.ranges, selectedCell))
  const selectedFeedback = validationFeedback(selectedCell), listChoices = selectedValidation?.rule?.kind === 'list' ? selectedValidation.rule.values : undefined
  const unknownRules = [...sheet?.dataValidations ?? [], ...sheet?.conditionalFormats ?? []].filter(rule => !rule.supported)
  useEffect(() => {
    const rule = selectedValidation?.rule
    if (!rule) return
    setValidationKind(rule.kind); setValidationBlank(rule.allowBlank !== false)
    if (rule.kind === 'list') setValidationList(rule.values.join('\n'))
    else { setValidationMinimum(String(rule.minimum)); setValidationMaximum(String(rule.maximum ?? '')); setValidationWhole(rule.whole ?? false) }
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
  function typeCell(cell: string, text: string) {
    if (!sheet || busyRef.current && cell !== nextInput || multipleRanges) return
    const key = draftKey(sheet.name, cell)
    if (cellEntry.current?.key !== key) cellEntry.current = { key, before: drafts.current.get(key), baseline: baseline.current }
    setDraft(cell, text)
  }
  function cancelEdit(cell: string) {
    const edit = cellEntry.current
    if (!sheet || !edit || edit.key !== draftKey(sheet.name, cell) || busyRef.current && cell !== nextInput || composing.current) return false
    // A cell may already have a pending value from another action. Escape
    // cancels only the current input, leaving the rest of the worksheet intact.
    if (edit.before) { drafts.current.set(edit.key, edit.before); baseline.current ??= edit.baseline }
    else drafts.current.delete(edit.key)
    cellEntry.current = null; editVersion.current++; notifyDrafts()
    return true
  }
  function setDraft(cell: string, text: string, notify = true) {
    if (!sheet || busyRef.current && cell !== nextInput || !requireSingleArea('编辑单元格内容')) return
    editVersion.current++
    baseline.current ??= latest.current
    const key = draftKey(sheet.name, cell)
    // While saving, returning to the old value is an edit relative to the
    // submitted prefix, even if it matches the last displayed snapshot.
    const saving = savingInput.current
    if (text === sourceText(cell) && !(saving?.sheet === sheet.name && saving.cell === cell)) drafts.current.delete(key)
    else drafts.current.set(key, { sheet: sheet.name, cell, text })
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
    if (cell !== selectedCell) cellEntry.current = null
    setSelectedCell(cell); setAddressInput(cell)
  }
  function beginBusy() {
    const field = document.activeElement
    const frame = grid.current?.viewport()?.closest<HTMLElement>(embedded ? '.embedded-workbook' : '.office-sheet-editor')
    if (frame && field instanceof HTMLElement && field !== frame && frame.contains(field) &&
      (embedded || field.matches('.office-xlsx-cell-input, .office-sheet-formula input')))
      resumeFocus.current = { frame, field }
    busyRef.current = true; setApplying(true); setError(null)
  }
  function canAdvanceDrafts(accepted: OfficeDocumentSnapshot, saved?: CellDraft) {
    if (accepted.inspection.format !== 'xlsx' || !sheet) return false
    const updated = accepted.inspection.sheets.find(item => sheetKey(item) === sheetKey(sheet))
    if (!updated || updated.name !== sheet.name) return false
    for (const draft of drafts.current.values()) {
      if (draft.sheet !== sheet.name) return false
      if (saved?.cell === draft.cell) continue
      const before = cells.get(draft.cell), after = updated.cells.find(value => value.cell === draft.cell)
      if (before?.formula !== after?.formula || before?.formula === undefined && (before?.value ?? null) !== (after?.value ?? null)) return false
    }
    return true
  }
  function commandReady() {
    if (!inFlight.current && !busyRef.current) return true
    setError('工作簿正在提交修改或保存，请完成后重试。')
    return false
  }
  function commit(extra: Edit[] = [], expectedBinding?: OfficeDocumentSnapshot['binding'], advance?: string, save?: () => Promise<boolean>): Promise<boolean> {
    const pending = inFlight.current
    if (extra.length && !commandReady()) return Promise.resolve(false)
    if (pending && embedded) return pending
    if (composing.current) { setError('请先完成当前输入，再保存或切换。'); return Promise.resolve(false) }
    // Capture only the entries confirmed so far. Later keystrokes stay in the
    // same draft map and cannot be submitted or cleared by an earlier receipt.
    const confirmed = new Map(drafts.current)
    const field = save && document.activeElement instanceof HTMLElement && grid.current?.viewport()?.contains(document.activeElement)
      ? document.activeElement.dataset.cell : undefined
    const current = field && sheet ? confirmed.get(draftKey(sheet.name, field)) : undefined
    const saving = current !== savingInput.current ? current : undefined
    if (saving) { savingInput.current = saving; cellEntry.current = null }
    if (field && !embedded) setNextInput(field)
    else if (advance && !embedded && sheet && !confirmed.has(draftKey(sheet.name, advance))) setNextInput(advance)
    else setNextInput(undefined)
    const submit = async () => {
      if (!await apply(extra, expectedBinding, confirmed, saving)) return false
      return save ? save() : true
    }
    const action = (pending ? pending.then(ok => ok && submit()) : submit()).finally(() => {
      if (saving && savingInput.current === saving) savingInput.current = undefined
      if (inFlight.current !== action) return
      inFlight.current = undefined
      setCommitting(false)
      setNextInput(undefined)
    })
    inFlight.current = action
    setCommitting(true)
    return action
  }
  async function apply(extra: Edit[], expectedBinding: OfficeDocumentSnapshot['binding'] | undefined, confirmed: Map<string, CellDraft>, saving?: CellDraft): Promise<boolean> {
    const edits: Edit[] = []
    for (const [key, value] of confirmed) {
      if (drafts.current.get(key) !== value && saving !== value) continue
      edits.push({ sheet: value.sheet, cell: value.cell, value: parseInput(value.cell, value.text) })
    }
    edits.push(...columnDrafts.current.values())
    edits.push(...extra)
    if (!edits.length) { cellEntry.current = null; setError(null); return true }
    if (busyRef.current) return false
    beginBusy()
    try {
      const accepted = await onEdit(expectedBinding ?? (baseline.current ?? latest.current).binding, { format: 'xlsx', edits })
      for (const [key, value] of confirmed) if (drafts.current.get(key) === value) drafts.current.delete(key)
      columnDrafts.current.clear()
      if (cellEntry.current && confirmed.has(cellEntry.current.key)) cellEntry.current = null
      // A receipt can also contain edits merged by the owner. Keep the
      // observed version for its three-way merge if a later target changed.
      if (!drafts.current.size) baseline.current = null
      else if (canAdvanceDrafts(accepted, saving)) baseline.current = accepted
      notifyDrafts()
      return true
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return false }
    finally { busyRef.current = false; setApplying(false) }
  }
  useImperativeHandle(ref, () => ({ flush: () => commit(), flushForSave: save => commit([], undefined, undefined, save) }))
  useLayoutEffect(() => {
    if (!resumeFocus.current) return
    const { frame, field } = resumeFocus.current
    const current = document.activeElement
    // Disabled cells release focus in Chromium. Keep keys inside the workbook
    // until both the command and any worksheet refresh have finished.
    if (applying || !active) {
      if (current === document.body || current === field && field.matches(':disabled')) frame.focus({ preventScroll: true })
      return
    }
    resumeFocus.current = null
    if (current !== frame && current !== document.body) return
    const target = field.dataset.cell && (!field.isConnected || field.dataset.cell !== selectedCell)
      ? grid.current?.viewport()?.querySelector<HTMLElement>(`[data-cell="${selectedCell}"]`) : field
    target?.focus({ preventScroll: true })
  }, [applying, active, selectedCell])
  useLayoutEffect(() => {
    if (!active) return
    if (!embedded && (revealCell || snapshot.draftDirty || snapshot.history.undoDepth || snapshot.history.redoDepth ||
      sheets.length !== 1 || !sheet || sheet.cells.length || sheet.state || index.hidden.has(1) ||
      sheet.hiddenColumns?.some(range => range.min <= 1 && range.max >= 1))) return
    const openingCell = embedded?.cell ?? 'A1'
    const entry = embedded?.openingInput
    // An opening edit belongs to the exact displayed address, even if an
    // outside click has already moved the caret and requested a flush.
    const acceptsEntry = embedded && sheet?.name === embedded.sheet && !sheet.state && !selectedSubordinate &&
      !index.hidden.has(selected.row) && !sheet.hiddenColumns?.some(range => range.min <= selected.column && selected.column <= range.max)
    if (entry && acceptsEntry) setDraft(openingCell, entry.text)
    const enter = () => {
      const viewport = grid.current?.viewport()
      if (!viewport) return false
      // Hand off only from this opening panel. Never reclaim a formula bar or document caret.
      if (document.activeElement !== document.body && (!embedded || document.activeElement !== viewport.closest('.embedded-workbook'))) return
      grid.current?.jump(openingCell)
      const field = viewport.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-cell="${openingCell}"]`)
      if (!field) return false
      // Keyboard readiness alone should not put floating tools over A2.
      if (!embedded) setAwaitingInput(true)
      field.focus({ preventScroll: true })
    }
    const ready = enter()
    if (entry?.submit && acceptsEntry) void commit()
    if (ready !== false) return
    // Off-screen cells may need a virtual grid scroll before their input mounts.
    const frame = requestAnimationFrame(enter)
    return () => cancelAnimationFrame(frame)
  }, [])
  async function history(action: () => Promise<void>) {
    // The shared History owner drains this editor once more before publishing.
    // Its empty flush must succeed; this gate owns shortcut reentrancy instead.
    if (busyRef.current || !await commit() || busyRef.current) return
    beginBusy()
    try { await action() } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { busyRef.current = false; setApplying(false) }
  }
  function openFind(replace = false) {
    if (!sheet) return
    const scope = selectedRanges && (multipleRanges || selectedRange?.includes(':')) ? { sheet: sheet.name, areas: selectedRanges } : undefined
    setFind({ replace, scope })
  }
  function switchSheet(name: string, cell: string, restore?: SheetPosition) {
    const viewport = grid.current?.viewport()
    if (sheet && sheet.name !== name && viewport) {
      sheetPositions.current.set(sheetKey(sheet), { cell: selectedCell, left: viewport.scrollLeft, top: viewport.scrollTop })
    }
    tabReturn.current = restore
    setSheetName(name); setSelectedRanges(null); focus(cell)
  }
  function showCell(name: string, ref: string) {
    switchSheet(name, ref)
    requestAnimationFrame(() => grid.current?.jump(ref))
  }
  useEffect(() => {
    if (!revealCell || !active || embedded || handledReveal.current === revealCell) return
    let cancelled = false
    const editing = () => hasUnsavedChanges || sheetAction || composing.current || busyRef.current
    const finish = (version?: string) => {
      if (cancelled) return
      handledReveal.current = revealCell
      const { sheet: name, cell } = revealCell
      const target = sheets.find(item => item.name === name && !item.state)
      const entry = target?.cells.find(item => item.cell === cell)
      const point = position(cell)
      if (editing())
        setError('工作簿有未保存的修改或正在编辑。已保留当前选区，请处理后再定位。')
      else if (!version || version !== revealCell.version)
        setError('工作簿版本已变化，请刷新文件关联后再定位。')
      else if (!target || !entry || !point || !displayCell(target, entry) ||
        parsedMergedRanges(target.mergedRanges).some(range => rangeContains(range, point) && cellName(range.first) !== cell))
        setError(`无法定位 ${name}!${cell}，请核对工作表和单元格是否仍可见且有内容。`)
      else {
        setError(null); switchSheet(name, cell)
        setWorkspaceJump(revealCell)
      }
      revealCell.handled()
    }
    // An open Office draft has a session token, even when its bytes match the saved file.
    const version = snapshot.binding.fileVersion
    if (!editing() && version.startsWith('office-draft:'))
      void resourceContentSha256Async(snapshot.bytes).then(finish, () => finish())
    else finish(version)
    return () => { cancelled = true }
  }, [revealCell, active, embedded, snapshot, hasUnsavedChanges, sheetAction, sheets])
  // A sheet switch remounts the virtualized grid. Jump only after its new ref is installed.
  useLayoutEffect(() => {
    const saved = tabReturn.current, viewport = grid.current?.viewport()
    tabReturn.current = undefined
    if (!saved || !viewport) return
    viewport.scrollLeft = saved.left
    viewport.scrollTop = saved.top
  }, [sheet?.name])
  useLayoutEffect(() => {
    if (!workspaceJump) return
    setWorkspaceJump(undefined)
    if (!active || sheet?.name !== workspaceJump.sheet || selectedCell !== workspaceJump.cell) return
    grid.current?.jump(selectedCell)
    // The same cell can still be active beneath a sticky heading after manual scrolling.
    grid.current?.viewport()?.querySelector(`[data-cell="${selectedCell}"]`)?.closest('.office-xlsx-cell')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [workspaceJump, active, sheet?.name, selectedCell])
  async function summarize(operation: QuickFunction) {
    if (!sheet || !commandReady() || !requireSingleArea('快速公式')) return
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
      styleSelection(key === 'b' ? { bold: !selectedStyle?.bold } : key === 'i' ? { italic: !selectedStyle?.italic } : { underline: !selectedStyle?.underline })
      return
    }
    if (key === 's' && !embedded) { event.preventDefault(); event.stopPropagation(); void (onSave ?? commit)() }
    if (key === 'z' || key === 'y') {
      // The editor frame holds grid focus while a command temporarily disables a cell.
      if (event.target !== event.currentTarget && !(event.target as Element).closest('.office-xlsx-grid-shell, [data-workbook-history]')) return
      event.preventDefault(); event.stopPropagation(); void history(key === 'y' || event.shiftKey ? onRedo : onUndo)
    }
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
    if (!await commit() || name === sheet?.name) return
    const target = sheets.find(value => value.name === name)
    if (!target) return
    const saved = sheetPositions.current.get(sheetKey(target))
    switchSheet(name, saved?.cell ?? 'A1', saved)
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
    if (mode === 'cut' && !requireVisibleRange(range, '剪切')) return null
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
      if (!requireVisibleRange(parsedMergedRanges([plan.targetRange])[0], '粘贴')) return
      const accepted = await commit([plan.intent], plan.expectedBinding)
      pendingCut.current = settleXlsxClipboardCut(pendingCut.current, plan, accepted)
      if (accepted) { if (!pendingCut.current) setCutMarker(null); setClipboardStatus(`已${plan.intent.mode === 'cut' ? '移动' : '粘贴'}到 ${sheet.name}!${plan.targetRange}。`); jump(plan.targetRange) }
      return
    }
    cancelCut()
    const start = position(startCell)!
    const values = parseTsv(text)
    if (values.reduce((n, row) => n + row.length, 0) > 20000) { setError('单次粘贴最多支持 20,000 个单元格。'); return }
    const last = { row: start.row + values.length - 1, column: start.column + values.reduce((width, row) => Math.max(width, row.length), 0) - 1 }
    if (last.row > 1048576 || last.column > 16384) { setError('粘贴范围超出工作表边界。'); return }
    if (!requireVisibleRange({ first: start, last }, '粘贴')) return
    for (let row = 0; row < values.length; row++) for (let column = 0; column < values[row].length; column++) {
      const target = { row: start.row + row, column: start.column + column }, merge = mergedRanges.find(value => rangeContains(value, target))
      if (merge && cellName(merge.first) !== cellName(target)) { setError(`粘贴范围覆盖合并单元格，请先在 ${cellName(merge.first)} 编辑主单元格。`); return }
    }
    for (let row = 0; row < values.length; row++) for (let column = 0; column < values[row].length; column++) setDraft(columnName(start.column + column) + (start.row + row), values[row][column], false)
    setError(null)
    notifyDrafts()
  }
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
  function requireVisibleRange(target: CellRange, action: '填充' | '粘贴' | '剪切') {
    const inside = (row: number) => row >= target.first.row && row <= target.last.row
    if (sheet?.hiddenRows?.some(inside)
      || sheet?.hiddenColumns?.some(columns => columns.min <= target.last.column && columns.max >= target.first.column)) {
      const filter = sheet.autoFilter && parsedMergedRanges([sheet.autoFilter.range])[0]
      const filtered = filter && sheet.hiddenRows?.some(row => inside(row) && row >= filter.first.row && row <= filter.last.row)
      setError(filtered ? `${action}范围包含筛选区域中的隐藏行，请先清除筛选。如果仍有隐藏行，请再取消隐藏。`
        : `${action}范围包含隐藏行或列，请先取消隐藏。`)
      return false
    }
    return true
  }
  async function fill(direction: 'down' | 'right') {
    if (!sheet || !commandReady() || !requireSingleArea('向下或向右填充') || !requireVisibleRange(selectedBounds, '填充')) return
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
    if (!sheet || !commandReady() || !requireSingleArea('拖拽填充')) return false
    if (drafts.current.size || columnDrafts.current.size || composing.current) { setError('请先按 Enter 确认当前输入，再拖拽填充。'); return false }
    if (!requireVisibleRange(target, '填充')) return false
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
      : { kind: 'number', minimum: validationMinimum.trim() ? Number(validationMinimum) : NaN, maximum: validationMaximum.trim() ? Number(validationMaximum) : undefined, whole: validationWhole, allowBlank: validationBlank })
    if (!rule.success) { setError(validationKind === 'list' ? '列表请每行填写一个非空选项，不能包含逗号或非法字符；选项与分隔逗号总长最多为 255 个字符。' : '请填写最小值。最大值留空表示无上限，填写时不能小于最小值。'); return }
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

  const beginInput = awaitingInput ? () => setAwaitingInput(false) : undefined
  return <section className="office-leaf-editor office-sheet-editor" tabIndex={-1} aria-label={`${name} Excel 编辑器`} aria-busy={busy} hidden={!active}
    onKeyDown={keydown} onPointerDownCapture={beginInput} onKeyDownCapture={beginInput}>
    {embedded && <EmbeddedDraft flush={() => commit()} port={{
      hasDirty: () => drafts.current.size > 0 || columnDrafts.current.size > 0,
      inFlight: () => inFlight.current,
      isComposing: () => composing.current,
      readDraft: () => ({ bindingKey: embedded.bindingKey, label: '工作簿输入', kind: 'structured', composing: composing.current,
        baseline: (baseline.current ?? latest.current).binding.fileVersion,
        raw: JSON.stringify({ cells: [...drafts.current.values()], columns: [...columnDrafts.current.values()] }) }),
      restoreDraft: record => {
        if (record.baseline !== latest.current.binding.fileVersion) { setError('上次输入对应的内嵌工作簿已变化，原输入已保留。'); return false }
        try {
          const held = JSON.parse(record.raw)
          if (!Array.isArray(held.cells) || !Array.isArray(held.columns)) return false
          for (const cell of held.cells) drafts.current.set(draftKey(cell.sheet, cell.cell), cell)
          for (const col of held.columns) columnDrafts.current.set(draftKey(col.sheet, String(col.column)), col)
          baseline.current = latest.current; notifyDrafts()
          return true
        } catch { return false }
      },
    }} />}
    <OfficeRibbon label="表格功能区" activeTab={toolTab} onTabChange={setToolTab} expanded={toolsOpen} onToggle={() => setToolsOpen(value => !value)}
      header={<RibbonFileActions name={name} retrySaveAs={retrySaveAs} busy={busy} dirty={!!hasUnsavedChanges}
        onSave={() => void (onSave ?? commit)()} onSaveAs={onSaveAs} autoSave={autoSave} onAutoSaveChange={onAutoSaveChange}
        onUndo={() => void history(onUndo)} onRedo={() => void history(onRedo)}
        undoDisabled={busy || (!dirty && !snapshot.history.undoDepth)} redoDisabled={busy || dirty || !snapshot.history.redoDepth} />}
      tabs={[
        { label: '开始', className: 'office-xlsx-commandbar office-xlsx-ribbon office-xlsx-format', toolbarLabel: '单元格与范围操作', content: <>
          <RibbonGroup label="字体">
            <RibbonRow>
              <select aria-label="字体" title={selectedStyle?.fontFamily ?? 'Calibri'} disabled={busy || !sheet} value={selectedStyle?.fontFamily ?? 'Calibri'} onChange={event => styleSelection({ fontFamily: event.target.value })}>
                {['Calibri', 'Arial', '微软雅黑', '宋体', 'Times New Roman'].map(value => <option key={value} value={value}>{value}</option>)}
                {selectedStyle?.fontFamily && !['Calibri', 'Arial', '微软雅黑', '宋体', 'Times New Roman'].includes(selectedStyle.fontFamily) && <option value={selectedStyle.fontFamily}>{selectedStyle.fontFamily}</option>}
              </select>
              <input aria-label="字号" title="字号（磅）" type="number" min="1" max="409" step="0.5" disabled={busy || !sheet} value={fontSizeInput} onChange={event => setFontSizeInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyFontSize() } }} />
              <RibbonButton icon={Check} label="设置字号" disabled={busy || !sheet} onClick={applyFontSize} />
            </RibbonRow>
            <RibbonRow>
              <RibbonButton icon={Bold} label="加粗" title="加粗 · Ctrl+B" disabled={busy || !sheet} aria-pressed={selectedStyle?.bold ?? false} onClick={() => styleSelection({ bold: !selectedStyle?.bold })} />
              <RibbonButton icon={Italic} label="斜体" title="斜体 · Ctrl+I" disabled={busy || !sheet} aria-pressed={selectedStyle?.italic ?? false} onClick={() => styleSelection({ italic: !selectedStyle?.italic })} />
              <RibbonButton icon={Underline} label="下划线" title="下划线 · Ctrl+U" disabled={busy || !sheet} aria-pressed={selectedStyle?.underline ?? false} onClick={() => styleSelection({ underline: !selectedStyle?.underline })} />
              <label className="office-xlsx-color" title="文字颜色"><Baseline size={16} aria-hidden="true" /><input type="color" aria-label="文字颜色" disabled={busy || !sheet} value={selectedStyle?.color ?? '#17212e'} onChange={event => styleSelection({ fontColor: event.target.value.slice(1) })} /></label>
              <label className="office-xlsx-color" title="单元格填充颜色"><PaintBucket size={16} aria-hidden="true" /><input type="color" aria-label="单元格填充颜色" disabled={busy || !sheet} value={selectedStyle?.background ?? '#ffffff'} onChange={event => styleSelection({ fillColor: event.target.value.slice(1) })} /></label>
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="边框">
            <RibbonRow>
              <label className="office-xlsx-color" title="边框颜色"><Grid2x2 size={15} aria-hidden="true" /><input aria-label="边框颜色" type="color" disabled={busy || !sheet} value={borderColor} onChange={event => setBorderColor(event.target.value)} /></label>
              <select aria-label="边框线型" disabled={busy || !sheet} value={borderLine} onChange={event => setBorderLine(event.target.value as typeof borderLine)}><option value="thin">细线</option><option value="medium">中线</option><option value="thick">粗线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select>
            </RibbonRow>
            <RibbonRow>
              <select aria-label="单元格边框" disabled={busy || !sheet} value="" onChange={event => styleSelection({ border: { preset: event.target.value as 'all' | 'outside' | 'none', color: borderColor.slice(1), line: borderLine } })}><option value="">边框</option><option value="all">所有框线</option><option value="outside">外侧框线</option><option value="none">无框线</option></select>
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="对齐与数字">
            <RibbonRow>
              <select aria-label="水平对齐" disabled={busy || !sheet} value={selectedStyle?.horizontal ?? 'left'} onChange={event => styleSelection({ horizontal: event.target.value as 'left' | 'center' | 'right' })}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select>
            </RibbonRow>
            <RibbonRow>
              <select aria-label="数字格式" disabled={busy || !sheet} value={cells.get(selectedCell)?.numberFormat ?? 'General'} onChange={event => styleSelection({ numberFormat: event.target.value })}>
                <option value="General">常规</option><option value="0">整数</option><option value="0.00">两位小数</option><option value="#,##0.00">千位分隔</option><option value="0%">百分比</option><option value="0.00%">百分比两位</option><option value="¥#,##0.00">人民币</option><option value="yyyy-mm-dd">日期</option><option value="@">文本</option>
                {cells.get(selectedCell)?.numberFormat && !['General', '0', '0.00', '#,##0.00', '0%', '0.00%', '¥#,##0.00', 'yyyy-mm-dd', '@'].includes(cells.get(selectedCell)!.numberFormat!) && <option value={cells.get(selectedCell)!.numberFormat}>原有格式</option>}
              </select>
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="单元格">
            <RibbonRow>
              <RibbonButton icon={TableCellsMerge} label="合并" disabled={singleRangeDisabled} onClick={() => void rangeCommand('mergeCells')} />
              <RibbonButton icon={TableCellsSplit} label="取消合并" disabled={singleRangeDisabled} onClick={() => void rangeCommand('unmergeCells')} />
            </RibbonRow>
            <RibbonRow>
              <RibbonButton icon={ArrowDownToLine} label="向下填充" title="向下填充 · Ctrl+D" disabled={singleRangeDisabled} onClick={() => void fill('down')} />
              <RibbonButton icon={ArrowRightToLine} label="向右填充" title="向右填充 · Ctrl+R" disabled={singleRangeDisabled} onClick={() => void fill('right')} />
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="编辑">
            <RibbonButton icon={Eraser} label="清空内容" caption="清空" disabled={singleRangeDisabled} onClick={() => void rangeCommand('clear')} />
            <RibbonButton label="查找与替换" caption="查找" title="Ctrl+F 查找 · Ctrl+H 替换" icon={Search} disabled={!sheet} aria-expanded={!!find} onClick={() => find ? setFind(null) : openFind()} />
          </RibbonGroup>
        </> },
        { label: '插入', className: 'office-xlsx-commandbar office-xlsx-ribbon', toolbarLabel: '插入表格内容', content: <>
          <RibbonGroup label="数据分析">
            <RibbonButton icon={ChartColumnBig} label={`工作表图表 (${chartSheet?.charts?.length ?? 0})`}
              caption={chartSheet?.charts?.length ? `图表 (${chartSheet.charts.length})` : '图表'} disabled={!sheet}
              aria-expanded={panel === 'charts'} onClick={() => setPanel(panel === 'charts' ? null : 'charts')} />
            <RibbonButton icon={TableProperties} label="交叉汇总" caption="交叉汇总" disabled={!sheet}
              aria-expanded={panel === 'summary'} onClick={() => setPanel(panel === 'summary' ? null : 'summary')} />
          </RibbonGroup>
          <RibbonGroup label="行列">
            <RibbonButton icon={Rows3} label="在所选行前插入" caption="插入行" disabled={singleRangeDisabled} onClick={() => axisCommand('insertRows')} />
            <RibbonButton icon={Columns3} label="在所选列前插入" caption="插入列" disabled={singleRangeDisabled} onClick={() => axisCommand('insertColumns')} />
          </RibbonGroup>
        </> },
        { label: '公式', className: 'office-xlsx-commandbar office-xlsx-ribbon', toolbarLabel: '公式操作', content:
          <RibbonGroup label="快速公式">
            {(Object.keys(quickFunctions) as QuickFunction[]).map(operation => <RibbonButton key={operation}
              icon={formulaIcons[operation]} label={quickFunctions[operation]} caption={quickFunctions[operation]}
              title={`${quickFunctions[operation]}（${operation}）· 写入选区下方或右侧的空白单元格${operation === 'SUM' ? ' · Alt+=' : ''}`}
              disabled={singleRangeDisabled || dirty} onClick={() => void summarize(operation)} />)}
          </RibbonGroup> },
        { label: '数据', className: 'office-xlsx-commandbar office-xlsx-ribbon office-xlsx-data', toolbarLabel: '数据操作', content: <>
          <RibbonGroup label="排序">
            <RibbonRow>
              <RibbonButton icon={ArrowDownAZ} label="按当前列升序" disabled={singleRangeDisabled} onClick={() => void rangeCommand('asc')} />
              <RibbonButton icon={ArrowUpAZ} label="按当前列降序" disabled={singleRangeDisabled} onClick={() => void rangeCommand('desc')} />
            </RibbonRow>
            <RibbonRow><label><input type="checkbox" checked={sortHeader} onChange={event => setSortHeader(event.target.checked)} />首行为标题</label></RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="筛选">
            <RibbonRow><input aria-label="筛选匹配值" value={filterValue} onChange={event => setFilterValue(event.target.value)} placeholder="匹配值" title="按当前列精确匹配，空白可留空" /></RibbonRow>
            <RibbonRow>
              <RibbonButton icon={ListFilter} label="筛选当前列" disabled={singleRangeDisabled} onClick={() => filterSelection(true)} />
              <RibbonButton icon={FilterX} label="清除筛选" disabled={singleRangeDisabled || !sheet?.autoFilter} onClick={() => filterSelection(false)} />
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="数据验证">
            <div className="office-ribbon__stack">
              <RibbonRow>
                <select aria-label="数据验证类型" disabled={busy || !sheet} value={validationKind} onChange={event => setValidationKind(event.target.value as 'list' | 'number')}><option value="list">列表选择</option><option value="number">数值范围</option></select>
                {validationKind === 'number' && <>
                  <input aria-label="数据验证最小值" placeholder="最小值" type="number" step="any" value={validationMinimum} disabled={busy || !sheet} onChange={event => setValidationMinimum(event.target.value)} />
                  至
                  <input aria-label="数据验证最大值" placeholder="无上限" title="最大值留空表示无上限" type="number" step="any" value={validationMaximum} disabled={busy || !sheet} onChange={event => setValidationMaximum(event.target.value)} />
                </>}
              </RibbonRow>
              <RibbonRow>
                <label><input type="checkbox" checked={validationBlank} disabled={busy || !sheet} onChange={event => setValidationBlank(event.target.checked)} />允许留空</label>
                {validationKind === 'number' && <label><input type="checkbox" checked={validationWhole} disabled={busy || !sheet} onChange={event => setValidationWhole(event.target.checked)} />仅限整数</label>}
                <RibbonButton icon={Check} label="设置数据验证" title={`设置数据验证 · ${rangeRef}`} disabled={singleRangeDisabled} onClick={() => applyValidation()} />
                <RibbonButton icon={Eraser} label="清除所选数据验证" disabled={singleRangeDisabled} onClick={() => applyValidation(true)} />
              </RibbonRow>
            </div>
            {validationKind === 'list' && <textarea aria-label="数据验证列表选项" title="每行一个选项" placeholder="每行一个选项" rows={3} value={validationList} disabled={busy || !sheet} onChange={event => setValidationList(event.target.value)} />}
          </RibbonGroup>
          <RibbonGroup label="条件格式">
            <RibbonRow>
              <select aria-label="条件格式条件" disabled={busy || !sheet} value={conditionOperator} onChange={event => setConditionOperator(event.target.value as typeof conditionOperator)}><option value="greaterThan">数值大于</option><option value="lessThan">数值小于</option><option value="equal">数值等于</option><option value="between">数值介于</option></select>
              <input aria-label="条件格式阈值" type="number" step="any" value={conditionValue} disabled={busy || !sheet} onChange={event => setConditionValue(event.target.value)} />
              {conditionOperator === 'between' && <label>至<input aria-label="条件格式上限" type="number" step="any" value={conditionMaximum} disabled={busy || !sheet} onChange={event => setConditionMaximum(event.target.value)} /></label>}
            </RibbonRow>
            <RibbonRow>
              <label><input type="checkbox" checked={conditionUseFill} disabled={busy || !sheet} onChange={event => setConditionUseFill(event.target.checked)} />底纹</label>
              <input type="color" aria-label="条件格式底纹颜色" disabled={busy || !sheet || !conditionUseFill} value={conditionFill} onChange={event => setConditionFill(event.target.value)} />
              <label><input type="checkbox" checked={conditionUseText} disabled={busy || !sheet} onChange={event => setConditionUseText(event.target.checked)} />文字色</label>
              <input type="color" aria-label="条件格式文字颜色" disabled={busy || !sheet || !conditionUseText} value={conditionText} onChange={event => setConditionText(event.target.value)} />
              <RibbonButton icon={Check} label="设置条件格式" title={`设置条件格式 · ${rangeRef}`} disabled={singleRangeDisabled} onClick={() => applyCondition()} />
              <RibbonButton icon={Eraser} label="清除所选条件格式" disabled={singleRangeDisabled} onClick={() => applyCondition(true)} />
            </RibbonRow>
          </RibbonGroup>
        </> },
        { label: '工作表', className: 'office-xlsx-commandbar office-xlsx-ribbon', toolbarLabel: '工作表与行列操作', content: <>
          <RibbonGroup label="管理工作表">
            <RibbonButton icon={FilePlus2} label="新增工作表" caption="新增" disabled={singleRangeDisabled} onClick={() => sheetCommand('add')} />
            <RibbonButton icon={FilePenLine} label="重命名工作表" caption="重命名" disabled={singleRangeDisabled} onClick={() => sheetCommand('rename')} />
            <RibbonButton icon={ArrowLeft} label="工作表左移" caption="左移" disabled={singleRangeDisabled || sheetIndex <= 0} onClick={() => sheetCommand('left')} />
            <RibbonButton icon={ArrowRight} label="工作表右移" caption="右移" disabled={singleRangeDisabled || sheetIndex < 0 || sheetIndex >= sheets.length - 1} onClick={() => sheetCommand('right')} />
          </RibbonGroup>
          <RibbonGroup label="行列尺寸">
            <RibbonRow>
              <label title="行高（磅）">行高<input aria-label="行高" type="number" min="0" max="409" step="0.5" value={rowHeightInput} onChange={event => setRowHeightInput(event.target.value)} /></label>
              <RibbonButton icon={Check} label="设置行高" disabled={singleRangeDisabled} onClick={() => layoutCommand('rowHeight')} />
            </RibbonRow>
            <RibbonRow>
              <label>列宽<input aria-label="列宽" type="number" min="0" max="255" step="0.5" value={columnWidthInput} onChange={event => setColumnWidthInput(event.target.value)} /></label>
              <RibbonButton icon={Check} label="设置列宽" disabled={singleRangeDisabled} onClick={() => layoutCommand('columnWidth')} />
            </RibbonRow>
          </RibbonGroup>
          <RibbonGroup label="行列设置">
            <RibbonRow>
              <select aria-label="插入或删除行列" value="" disabled={singleRangeDisabled} onChange={event => axisCommand(event.target.value as 'insertRows' | 'deleteRows' | 'insertColumns' | 'deleteColumns')}><option value="">插入或删除行列</option><option value="insertRows">在所选行前插入</option><option value="deleteRows">删除所选行</option><option value="insertColumns">在所选列前插入</option><option value="deleteColumns">删除所选列</option></select>
            </RibbonRow>
            <RibbonRow>
              <RibbonButton icon={Rows3} label="隐藏所选行" disabled={singleRangeDisabled} onClick={() => layoutCommand('hideRows')} />
              <RibbonButton icon={Columns3} label="隐藏所选列" disabled={singleRangeDisabled} onClick={() => layoutCommand('hideColumns')} />
              <RibbonButton icon={Eye} label="显示所有行列" disabled={singleRangeDisabled} onClick={() => layoutCommand('showAll')} />
            </RibbonRow>
          </RibbonGroup>
        </> },
      ]} />
    {sheetAction && <form className="office-leaf-toolbar" onSubmit={event => { event.preventDefault(); void applySheetAction() }}><label>工作表名称 <input autoFocus aria-label="工作表名称" value={sheetInput} onChange={event => setSheetInput(event.target.value)} /></label><button type="submit" disabled={singleRangeDisabled}>确定</button><button type="button" onClick={() => setSheetAction(null)}>取消</button></form>}
    {find && sheet && <XlsxFindBar sheet={sheet} sheets={sheets} disabled={busy || dirty} commit={commit} scope={find.scope} showReplace={find.replace}
      onReplaceChange={replace => setFind({ ...find, replace })} onClose={() => setFind(null)} onJump={match => showCell(match.sheet, match.cell)} />}
    <div ref={formulaRow} className="office-sheet-formula"><input aria-label="转到单元格" title={`转到单元格或范围 · 当前选区 ${rangeLabel}`} value={addressInput} onChange={event => setAddressInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); jump(addressInput) } }} /><span aria-hidden="true">fx</span>
      <input aria-label="单元格内容或公式" data-workbook-history disabled={applying || !sheet} readOnly={selectedSubordinate || multipleRanges} aria-invalid={selectedFeedback?.state === 'invalid' || undefined} title={multipleRanges ? '多区域仅批量设置格式；请先恢复单区再编辑内容。' : selectedSubordinate ? `合并单元格，请编辑 ${cellName(selectedMerge!.first)}` : selectedFeedback?.message} value={editorText(selectedCell)} onChange={event => typeCell(selectedCell, event.target.value)} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }} onKeyDown={event => {
        if (event.nativeEvent.isComposing || composing.current || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Enter') { event.preventDefault(); void commit() }
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); cancelEdit(selectedCell); grid.current?.jump(selectedCell)
        }
      }} />
      {listChoices && <select aria-label="当前单元格列表选项" value="" disabled={singleRangeDisabled || selectedSubordinate} onChange={event => { if (sheet && requireSingleArea('修改列表值') && event.target.value !== '') void commit([{ sheet: sheet.name, cell: selectedCell, value: event.target.value === '-1' ? null : listChoices[Number(event.target.value)] }]) }}><option value="">选择列表值…</option>{selectedValidation?.rule?.allowBlank !== false && <option value="-1">留空</option>}{listChoices.map((value, index) => <option key={index} value={index}>{value}</option>)}</select>}
    </div>
    {changedOutside && <DismissibleError className="office-leaf-message" message="文件已被其他操作更新。当前输入已保留，保存会检查原版本。" />}
    <DismissibleError className="office-leaf-message" message={error} onDismiss={() => setError(null)} />
    <div className="office-xlsx-workarea"><XlsxCellGrid key={sheet?.part ?? sheet?.name ?? ''} ref={grid} sheetName={sheet?.name ?? ''} selectedCell={selectedCell} rowCount={rowCount} columnCount={columnCount} busy={applying} nextInput={applying && active ? nextInput : undefined} gestureVersion={`${JSON.stringify(snapshot.binding)}:${editVersion.current}`}
      mergedRanges={sheet?.mergedRanges} cutRange={cutMarker?.sheet === sheet?.name ? cutMarker?.range : undefined} columnWidth={columnWidth} onColumnWidth={setColumnWidth} hiddenRows={sheet?.hiddenRows} hiddenColumns={sheet?.hiddenColumns}
      rowHeight={index.rowHeight}
      cell={cellPresentation}
      onFocus={focus} onSelection={setSelectedRanges} onDraft={typeCell} onCancelEdit={cancelEdit} onCopy={copyCells} onCancelCut={cancelCut} onPaste={(text, cell, data) => { void paste(text, cell, data) }} onCommit={advance => commit([], undefined, advance)} onComposition={value => { composing.current = value }} onFill={dragFill} onNotice={setGestureStatus} />
    {panel === 'charts' && sheet && <XlsxChartPanel sheetName={chartSheet?.name ?? sheet.name} charts={chartSheet?.charts ?? []} pendingInput={dirty} onClose={() => setPanel(null)}>
      <XlsxChartComposer sheet={sheet} commit={commit} disabled={singleRangeDisabled || dirty} range={rangeRef} />
    </XlsxChartPanel>}
    {panel === 'summary' && sheet && <XlsxSummaryPanel key={JSON.stringify([sheet.part ?? sheet.name, rangeRef])} sheet={sheet} sheets={sheets} cells={cells} area={selectedBounds} disabled={singleRangeDisabled || dirty}
      commit={commit} onCreated={name => { setPanel(null); showCell(name, 'A1') }} onClose={() => setPanel(null)} />}
    </div>
    {/* Selection feedback must not move the rows under a pointer between clicks. */}
    <div className="office-xlsx-notices">
      {toolsOpen && toolTab === '数据' && (selectedValidation || selectedCondition) && <p className="office-xlsx-rule-summary">{selectedValidation && `数据验证 ${selectedValidation.ranges.join('、')}：${selectedValidation.message} `}{selectedCondition && `条件格式 ${selectedCondition.ranges.join('、')}：${selectedCondition.message}`}</p>}
    {selectedFeedback && <p className="office-xlsx-validation-feedback" data-state={selectedFeedback.state} role="status">{selectedCell} · {selectedFeedback.state === 'invalid' ? '输入不符合规则：' : selectedFeedback.state === 'unsupported' ? '验证提示：' : '数据验证：'}{selectedFeedback.message}</p>}
    {invalidCells.length > 0 && <p className="office-xlsx-rule-summary">已存单元格中有 {invalidCells.length} 个值不符合数据验证，原值已保留。<button type="button" disabled={busy} onClick={() => jump(invalidCells[0].cell)}>查看首个：{invalidCells[0].cell}</button></p>}
    {unknownRules.length > 0 && <p className="office-xlsx-rule-summary">保留 {unknownRules.length} 条复杂原件规则；与其重叠的规则设置需在原软件中完成。</p>}
    {clipboardStatus && <p className="office-xlsx-rule-summary" role="status">{clipboardStatus}</p>}
    {multipleRanges && <p className="office-xlsx-rule-summary office-xlsx-multi-selection" role="status">多区域模式：格式修改同时应用于各区；复制、剪切、粘贴、填充、合并、排序、筛选、规则和结构调整暂不支持。</p>}
    {gestureStatus && <p className="office-xlsx-rule-summary" role="status">{gestureStatus}</p>}
    {snapshot.diagnostics?.length ? <p className="office-leaf-message" role="status">{snapshot.diagnostics.map(value => value.message).filter((value, index, all) => all.indexOf(value) === index).join(' ')}</p> : null}
    {mergedRanges.length > 0 && <p className="office-leaf-message">合并单元格请在左上角主单元格编辑。</p>}
    </div>
    <nav className="office-sheet-tabs" aria-label="工作表">
      <FitRow className="office-xlsx-tablist">{sheets.map(value => <button type="button" key={value.part ?? value.name} aria-pressed={value.name === sheet?.name} disabled={busy} onClick={() => void chooseSheet(value.name)}>{value.name}</button>)}</FitRow>
      <select aria-label="工作表操作" value="" disabled={singleRangeDisabled} onChange={event => sheetCommand(event.target.value)}>
        <option value="">工作表操作</option><option value="add">新增工作表</option><option value="rename" disabled={!sheet}>重命名工作表</option>
        <option value="delete" disabled={!sheet || sheets.length < 2}>删除工作表</option>
        <option value="left" disabled={sheetIndex <= 0}>工作表左移</option>
        <option value="right" disabled={sheetIndex < 0 || sheetIndex >= sheets.length - 1}>工作表右移</option>
      </select>
      {statistics && <span className="office-xlsx-stats" aria-label="选区统计" title={statistics}>{statistics}</span>}
    </nav>
    <OfficeSelectionTools active={active && !awaitingInput} selectionKey={`${sheet?.name ?? ''}:${JSON.stringify(selectedRanges)}`}
      viewport={() => grid.current?.viewport() ?? null} measure={measureSelection} placementKey={`${snapshot.binding.bindingVersion}:${editVersion.current}`}
      aboveOffset={singleCellSelected ? (anchor, bounds, size) => {
        const placement = grid.current?.barPlacement(anchor, bounds, size, editorText)
        if (placement !== 'inline') return placement
        if (!embedded && formulaRow.current) return { inlineHost: formulaRow.current }
      } : undefined}
      suspended={busy} selection={sheet && (embedded || selectedRanges?.length) ? { scope: 'range', focus: { sheet: sheet.name, part: sheet.part, ...(multipleRanges ? { ranges: [...actionRanges] } : { range: actionRanges[0] }) },
        label: `${sheet.name}!${actionRanges.join('、')}`, editScope: { format: 'xlsx', sheet: sheet.name, ...(multipleRanges ? { ranges: [...actionRanges] } : { range: actionRanges[0] }) },
        readEditVersion: () => editVersion.current } : null}>
      {singleCellSelected && <QuickBarButton label="编辑单元格" text="编辑单元格" icon={<FilePenLine className="office-xlsx-edit-icon" size={14} />} disabled={selectedSubordinate} onClick={() => grid.current?.editCell()} />}
      {sheet && embedded?.onRangeAction && <>
        <QuickBarButton label="放置所选表区" text="放到画布" onClick={() => embedded.onRangeAction?.('place', sheet.name, actionRanges)} />
        <QuickBarButton label="用选区生成原生图表" text="图表" disabled={singleRangeDisabled}
          onClick={() => setPanel('charts')} />
        <QuickBarButton label="选区联动与使用处" text="联动" disabled={singleRangeDisabled}
          onClick={() => embedded.onRangeAction?.('links', sheet.name, actionRanges)} />
        <QuickBarButton label="使用原格试算" text="试算" disabled={singleRangeDisabled || rangeRef.includes(':')}
          onClick={() => embedded.onRangeAction?.('trials', sheet.name, actionRanges)} />
      </>}
    </OfficeSelectionTools>
  </section>
})
