import { copyElements, isElementDescendantOf, outermostSelectedElementIds, queryRunProps, queryTableGrid, slideOfElement, writableLayerSiblingIds } from '@web-ppt/edit-core'
import type { AlignEdge, Command, Editor, ElementClipboardPayload, ElementId, ElementLayerTarget, ParagraphPropertyInput, RunPropertiesState, RunPropertyOverrides, Selection, SetCellPropsCommand, SlideId, TableCellRef, TextRange } from '@web-ppt/edit-core'
import type { TableRow } from '@web-ppt/core'
import type { PptxTableCell } from '../../../shared/workbench/fileContext'

/** These helpers only compose SDK commands; the existing File owner still commits bytes/history. */
export function pptxSelectionIds(editor: Editor, slideId: SlideId, selection: Selection = editor.selection): ElementId[] {
  const ids = selection.kind === 'elements' ? selection.ids : selection.kind === 'none' ? [] : [selection.id]
  return outermostSelectedElementIds(editor.doc, ids.filter(id => editor.doc.elements[id] && slideOfElement(editor.doc, id) === slideId))
}

function writable(editor: Editor, id: ElementId): boolean {
  for (let record = editor.doc.elements[id]; record; record = editor.doc.elements[record.parent]) {
    if (record.meta.locked || record.meta.hiddenByUser || record.meta.editable === 'none') return false
  }
  return true
}

export function pptxObjectSelection(editor: Editor, slideId: SlideId, selection: Selection = editor.selection): ElementId[] {
  return selection.kind === 'elements' ? pptxSelectionIds(editor, slideId, selection).filter(id => writable(editor, id)) : []
}

function objectTextTargets(editor: Editor, slideId: SlideId): { id: ElementId; range: TextRange }[] {
  return pptxObjectSelection(editor, slideId).flatMap(id => {
    const element = editor.effectiveElement(id)
    if (element.kind !== 'shape' || !element.text?.paragraphs.length) return []
    const p = element.text.paragraphs.length - 1, runs = element.text.paragraphs[p].runs, r = Math.max(0, runs.length - 1)
    return [{ id, range: { from: { p: 0, r: 0, off: 0 }, to: { p, r, off: runs[r]?.text.length ?? 0 } } }]
  })
}

/** The view API requires an active text caret. Object selection formats complete text bodies. */
export function queryPptxObjectRunProps(editor: Editor, slideId: SlideId): RunPropertiesState | null {
  const states = objectTextTargets(editor, slideId).map(({ id, range }) => queryRunProps(editor.doc, id, range))
  if (!states.length) return null
  return Object.fromEntries(Object.entries(states[0]).map(([key, state]) => {
    const mixed = states.some(value => value[key as keyof RunPropertiesState].mixed || value[key as keyof RunPropertiesState].value !== state.value)
    return [key, { value: mixed ? null : state.value, mixed }]
  })) as unknown as RunPropertiesState
}

export type PptxTextFormat = { kind: 'run'; props: RunPropertyOverrides }
  | { kind: 'paragraph'; props: ParagraphPropertyInput } | { kind: 'clear' }
export function formatPptxObjectText(editor: Editor, slideId: SlideId, format: PptxTextFormat): boolean {
  const commands: Command[] = objectTextTargets(editor, slideId).map(target => format.kind === 'clear'
    ? { type: 'ClearFormat', ...target } : format.kind === 'run'
      ? { type: 'SetRunProps', ...target, props: format.props } : { type: 'SetParaProps', ...target, props: format.props })
  if (!commands.length) return false
  editor.transaction(tx => tx.exec(...commands), '设置文字格式')
  return true
}

export function pptxFocus(editor: Editor, slideId: SlideId, table?: ReturnType<typeof queryPptxTableSelection>) {
  const part = editor.doc.slides[slideId]?.origin?.part
  const shapeIds = pptxSelectionIds(editor, slideId).flatMap(id => {
    const origin = editor.doc.elements[id]?.meta.origin
    // Inherited layout/master objects are not writable slide-shape references.
    return origin && part && origin.part === part && !editor.doc.elements[id]?.meta.inherited ? [String(origin.spid)] : []
  })
  const selection = editor.selection
  const tableCells = shapeIds.length === 1 && (selection.kind === 'table' || selection.kind === 'text' && selection.cell)
    ? (table === undefined ? queryPptxTableSelection(editor, slideId) : table)?.tableCells : undefined
  return { page: editor.doc.slideOrder.indexOf(slideId), part, shapeIds, ...(tableCells ? { tableCells } : {}) }
}

function elementSelection(editor: Editor, ids: ElementId[]): Selection {
  if (!ids.length) return { kind: 'none' }
  // The SDK also uses the entered group as the destination for duplicate and paste.
  const parent = editor.doc.elements[ids[0]].parent
  const enteredGroup = editor.doc.elements[parent]?.src.kind === 'group' && ids.every(id => editor.doc.elements[id].parent === parent)
    ? parent : null
  return { kind: 'elements', ids, enteredGroup }
}

/** The SDK keeps typed text in its document. Promote the caret to its own
 * shape only for object animation, never a table cell to its entire table. */
export function pptxTextShapeSelection(editor: Editor, slideId: SlideId): Selection | undefined {
  const selection = editor.selection
  if (selection.kind === 'text' && !selection.cell && editor.doc.elements[selection.id]?.src.kind === 'shape')
    return elementSelection(editor, pptxSelectionIds(editor, slideId))
}

/** Resolve against this canvas before changing slides or disturbing the current selection. */
export function pptxOriginSelection(editor: Editor, slideId: SlideId, shapeIds: readonly string[], tableCells?: readonly PptxTableCell[],
  shapeKind?: 'shape' | 'table'): Selection {
  const part = editor.doc.slides[slideId]?.origin?.part, wanted = new Set(shapeIds)
  const kind = tableCells?.length ? 'table' : shapeKind
  const matches = Object.values(editor.doc.elements).filter(record => record.meta.origin?.part === part
    && wanted.has(String(record.meta.origin?.spid)) && slideOfElement(editor.doc, record.id) === slideId
    && (!kind || record.src.kind === kind))
  // Never turn one selected object into a multi-selection on reload.
  if (new Set(matches.map(item => item.meta.origin?.spid)).size !== matches.length) return { kind: 'none' }
  const ids = matches.map(item => item.id)
  if (ids.length === 1 && tableCells?.length && editor.doc.elements[ids[0]].src.kind === 'table') {
    const grid = queryTableGrid(editor.doc, ids[0])
    if (tableCells.every(({ row, column }) => grid.rows[row] && grid.columns[column])) {
      return { kind: 'table', id: ids[0], cells: tableCells.map(({ row, column }) => ({ r: row, c: column })) }
    }
  }
  return elementSelection(editor, ids)
}

export function restorePptxSelection(editor: Editor, slideId: SlideId, shapeIds: readonly string[], tableCells?: readonly PptxTableCell[],
  shapeKind?: 'shape' | 'table'): void {
  editor.select(pptxOriginSelection(editor, slideId, shapeIds, tableCells, shapeKind))
}

export function selectPptxContextTarget(editor: Editor, slideId: SlideId, targetId: ElementId | null): void {
  if (!targetId || slideOfElement(editor.doc, targetId) !== slideId) { editor.select({ kind: 'none' }); return }
  const selected = pptxSelectionIds(editor, slideId)
  if (selected.some(id => id === targetId || isElementDescendantOf(editor.doc, targetId, id))) return
  const enteredGroup = editor.selection.kind === 'elements' ? editor.selection.enteredGroup : null
  let id = targetId
  while (editor.doc.elements[id]?.parent !== slideId && editor.doc.elements[id]?.parent !== enteredGroup) {
    const parent = editor.doc.elements[id]?.parent
    if (!parent || !editor.doc.elements[parent]) break
    id = parent
  }
  editor.select(elementSelection(editor, writable(editor, id) ? [id] : []))
}

export function selectAllPptxObjects(editor: Editor, slideId: SlideId): void {
  const ids = editor.doc.slides[slideId].children.filter(id => writable(editor, id))
  editor.select(ids.length ? { kind: 'elements', ids, enteredGroup: null } : { kind: 'none' })
}

export function copyPptxObjects(editor: Editor, slideId: SlideId): ElementClipboardPayload | null {
  const ids = pptxObjectSelection(editor, slideId)
  if (!ids.length) return null
  const payload = copyElements(editor.doc, ids), tables = clipboardTables(editor, slideId)
  if (!tables.length) return payload
  // SDK 0.5 materializes the edited table grid but leaves append-row templates
  // in source-column order. Project only these derived clipboard templates;
  // the live model, OOXML roots, resources and copy provenance stay unchanged.
  return { ...payload, records: Object.fromEntries(Object.entries(payload.records).map(([key, record]) => {
    if (record.src.kind !== 'table' || !record.src.editInfo?.tableRowAppend) return [key, record]
    const source = tables.find(table => table.meta.origin?.spid === record.meta.sourceSpid)
    if (!source || source.src.kind !== 'table') return [key, record]
    const columns = queryTableGrid(editor.doc, source.id).columns, originalColumns = source.src.colWidths.length
    const project = (row: TableRow): TableRow => ({ ...row, cells: columns.map(column => {
      const index = column.source ?? source.ovr.tableColumns?.[column.id]?.template ?? originalColumns - 1
      const cell = row.cells[index]
      if (!cell) throw new Error('表格列的复制模板已失效，请保存后重新打开原件。')
      return structuredClone(cell)
    }) })
    const append = record.src.editInfo.tableRowAppend
    return [key, { ...record, src: { ...record.src, editInfo: { ...record.src.editInfo, tableRowAppend: {
      ...(append.previousLast ? { previousLast: project(append.previousLast) } : {}),
      regular: [project(append.regular[0]), project(append.regular[1])],
      last: [project(append.last[0]), project(append.last[1])],
    } } } }]
  })) }
}

function clipboardTables(editor: Editor, slideId: SlideId) {
  const roots = pptxObjectSelection(editor, slideId)
  return Object.values(editor.doc.elements).filter(record => record.src.kind === 'table'
    && (record.ovr.tableColumns || record.ovr.tableRemovedColumns)
    && roots.some(id => id === record.id || isElementDescendantOf(editor.doc, record.id, id)))
}
export function pptxClipboardNeedsTableProjection(editor: Editor, slideId: SlideId): boolean {
  return clipboardTables(editor, slideId).length > 0
}

export function pastePptxObjects(editor: Editor, slideId: SlideId, payload: ElementClipboardPayload, enteredGroup: ElementId | null = null): void {
  if (!editor.doc.slides[slideId]) throw new Error('粘贴目标页已不存在。')
  if (enteredGroup && (!editor.doc.elements[enteredGroup] || slideOfElement(editor.doc, enteredGroup) !== slideId)) {
    throw new Error('粘贴目标组合已改变，请重新选择目标。')
  }
  editor.exec({ type: 'PasteElements', payload, at: { parentId: enteredGroup ?? slideId, x: payload.bounds.left + 10, y: payload.bounds.top + 10 } })
}

export function deletePptxObjects(editor: Editor, slideId: SlideId): void {
  const ids = pptxObjectSelection(editor, slideId)
  if (ids.length) editor.transaction(tx => {
    tx.exec(...ids.map(id => ({ type: 'RemoveElement' as const, id }))); tx.select({ kind: 'none' })
  }, '删除对象')
}

/** Preserve selected runs as blocks while composing the SDK's public layer commands. */
export function pptxLayerCommands(editor: Editor, slideId: SlideId, to: ElementLayerTarget): Command[] {
  const ids = pptxObjectSelection(editor, slideId), first = editor.doc.elements[ids[0]]
  if (!first) return []
  if (ids.some(id => editor.doc.elements[id]?.parent !== first.parent || editor.doc.elements[id]?.meta.origin?.part !== first.meta.origin?.part)) {
    throw new Error('请选中同一层级内的对象。')
  }
  const siblings = writableLayerSiblingIds(editor.doc, first), chosen = new Set(ids)
  let ordered = siblings.filter(id => chosen.has(id))
  if (to === 'back') ordered.reverse()
  if (to === 'forward') ordered.reverse()
  if (to === 'forward' || to === 'backward') {
    const unselected = siblings.map((id, index) => chosen.has(id) ? -1 : index).filter(index => index >= 0)
    const edge = to === 'forward' ? unselected.at(-1) : unselected[0]
    ordered = edge === undefined ? [] : ordered.filter(id => to === 'forward' ? siblings.indexOf(id) < edge : siblings.indexOf(id) > edge)
  }
  return ordered.map(id => ({ type: 'SetZ', id, to }))
}

export function arrangePptxObjects(editor: Editor, slideId: SlideId, action: string): void {
  const ids = pptxObjectSelection(editor, slideId)
  if (!ids.length) return
  let commands: Command[] = []
  if (['front', 'back', 'forward', 'backward'].includes(action)) commands = pptxLayerCommands(editor, slideId, action as ElementLayerTarget)
  else if (['left', 'center', 'right', 'top', 'middle', 'bottom'].includes(action)) commands = [{ type: 'AlignElements', ids, edge: action as AlignEdge }]
  else if (action === 'horizontal' || action === 'vertical') commands = [{ type: 'DistributeElements', ids, axis: action }]
  else if (action === 'rotate') commands = ids.map(id => ({ type: 'SetXfrm', id, rot: (editor.effectiveElement(id).rot ?? 0) + 15 }))
  else if (action === 'flipH' || action === 'flipV') commands = ids.map(id => ({ type: 'SetFlip', id,
    ...(action === 'flipH' ? { h: !editor.effectiveElement(id).flipH } : { v: !editor.effectiveElement(id).flipV }),
  }))
  if (commands.length) editor.transaction(tx => tx.exec(...commands), '排列对象')
}

export function insertPptxShape(editor: Editor, slideId: SlideId, preset: string, text = false): ElementId | undefined {
  const before = new Set(Object.keys(editor.doc.elements))
  const { width, height } = editor.doc.meta
  editor.exec({ type: 'AddShape', slideId, preset, rect: { x: width * .12, y: height * .16, w: width * .3, h: text ? height * .13 : height * .24 } })
  const id = Object.keys(editor.doc.elements).find(value => !before.has(value))
  // AddShape allocates its identity in an isolated SDK transaction. Its ID is only
  // available after exec returns. Both synchronous steps reach one deferred File commit.
  if (id && text) editor.exec(
    { type: 'SetFill', id, fill: { type: 'none' } }, { type: 'SetStroke', id, stroke: { type: 'none' } },
    { type: 'EditText', id, ops: [{ type: 'replace', from: { p: 0, r: 0, off: 0 }, to: { p: 0, r: 0, off: 0 }, text: '双击编辑文字' }] },
    // The default accent shape can inherit white text. A transparent text box
    // starts with a readable 24 pt style instead of carrying that fill contrast.
    { type: 'SetRunProps', id, range: { from: { p: 0, r: 0, off: 0 }, to: { p: 0, r: 0, off: '双击编辑文字'.length } }, props: { color: '#202124', size: 32 } },
  )
  return id
}

export type PptxTableAction = 'addRow' | 'addColumn' | 'removeRow' | 'removeColumn' | 'merge' | 'split'

/** Resolve visible selection indices to stable grid identities before issuing commands. */
export function queryPptxTableSelection(editor: Editor, slideId: SlideId) {
  const ids = pptxSelectionIds(editor, slideId), id = ids[0], selection = editor.selection
  if (ids.length !== 1 || editor.doc.elements[id]?.src.kind !== 'table' || !writable(editor, id)) return null
  const grid = queryTableGrid(editor.doc, id), element = editor.effectiveElement(id)
  if (element.kind !== 'table') return null
  const selected = selection.kind === 'table' ? selection.cells : selection.kind === 'text' && selection.cell ? [selection.cell] : []
  const indices = selected.length ? selected : grid.rows.flatMap((_, r) => grid.columns.map((_, c) => ({ r, c })))
  if (indices.some(({ r, c }) => !Number.isInteger(r) || !Number.isInteger(c) || !grid.rows[r] || !grid.columns[c])) return null
  const merges = grid.merges.map(merge => ({
    fromRow: grid.rows.findIndex(row => row.id === merge.from.row), toRow: grid.rows.findIndex(row => row.id === merge.to.row),
    fromColumn: grid.columns.findIndex(column => column.id === merge.from.column), toColumn: grid.columns.findIndex(column => column.id === merge.to.column),
  }))
  const cells = new Map<string, { ref: TableCellRef; r: number; c: number }>(), rows = new Set<number>(), columns = new Set<number>()
  for (const point of indices) {
    const merge = merges.find(value => point.r >= value.fromRow && point.r <= value.toRow && point.c >= value.fromColumn && point.c <= value.toColumn)
    const r = merge?.fromRow ?? point.r, c = merge?.fromColumn ?? point.c
    // A merged cell's placeholder cannot be formatted on its own. Target its
    // anchor once, and use the complete visible cell for row/column sizing.
    for (let row = r; row <= (merge?.toRow ?? r); row++) rows.add(row)
    for (let column = c; column <= (merge?.toColumn ?? c); column++) columns.add(column)
    cells.set(r + ':' + c, { ref: { row: grid.rows[r].id, column: grid.columns[c].id }, r, c })
  }
  const anchors = [...cells.values()]
  const values = anchors.map(({ r, c }) => element.rows[r]?.cells[c])
  const common = <T,>(items: T[]): T | null => items.length && items.every(value => value === items[0]) ? items[0] : null
  const heightScale = element.rows.reduce((total, row) => total + row.height, 0) / grid.rows.reduce((total, row) => total + row.height, 0)
  const widthScale = element.colWidths.reduce((total, width) => total + width, 0) / grid.columns.reduce((total, column) => total + column.width, 0)
  return { id, cells: anchors.map(cell => cell.ref), wholeTable: !selected.length,
    tableCells: selected.length ? anchors.map(({ r, c }) => ({ row: r, column: c })) : undefined,
    heightScale, widthScale,
    rows: [...rows].sort((a, b) => a - b).map(row => ({ ...grid.rows[row], height: element.rows[row].height })),
    columns: [...columns].sort((a, b) => a - b).map(column => ({ ...grid.columns[column], width: element.colWidths[column] })),
    fill: common(values.map(cell => cell?.fill?.type === 'solid' ? cell.fill.color : null)),
    vAlign: common(values.map(cell => cell?.vAlign ?? 'top')),
  }
}

export type PptxTableFormat = { kind: 'cells'; props: SetCellPropsCommand['props'] }
  | { kind: 'rowHeight' | 'columnWidth'; value: number } | { kind: 'equalRows' | 'equalColumns' }

export function formatPptxTable(editor: Editor, slideId: SlideId, format: PptxTableFormat): void {
  const selected = queryPptxTableSelection(editor, slideId)
  if (!selected) return
  const { id, cells, rows, columns } = selected
  let commands: Command[]
  if (format.kind === 'cells') commands = cells.map(cell => ({ type: 'SetCellProps', id, cell, props: format.props }))
  else if (format.kind === 'rowHeight' || format.kind === 'equalRows') {
    const height = format.kind === 'rowHeight' ? format.value : rows.reduce((total, row) => total + row.height, 0) / rows.length
    commands = rows.map(row => ({ type: 'SetRowHeight', id, row: row.id, height: height / selected.heightScale }))
  } else {
    const width = format.kind === 'columnWidth' ? format.value : columns.reduce((total, column) => total + column.width, 0) / columns.length
    commands = columns.map(column => ({ type: 'SetColumnWidth', id, column: column.id, width: width / selected.widthScale }))
  }
  if (commands.length) editor.transaction(tx => tx.exec(...commands), '设置表格格式')
}

export function editPptxTable(editor: Editor, slideId: SlideId, action: PptxTableAction): void {
  const selection = editor.selection, [id] = pptxSelectionIds(editor, slideId)
  if (!id || editor.doc.elements[id]?.src.kind !== 'table') return
  const grid = queryTableGrid(editor.doc, id)
  const cells = selection.kind === 'table' ? selection.cells : selection.kind === 'text' && selection.cell ? [selection.cell] : []
  const cell = cells[0], row = cell && grid.rows[cell.r]?.id, column = cell && grid.columns[cell.c]?.id
  if (action === 'addRow') editor.exec({ type: 'InsertRow', id })
  else if (action === 'addColumn') editor.exec({ type: 'InsertColumn', id })
  else if (action === 'removeRow' && row) editor.exec({ type: 'RemoveRow', id, row })
  else if (action === 'removeColumn' && column) editor.exec({ type: 'RemoveColumn', id, column })
  else if (action === 'split' && row && column) editor.exec({ type: 'SplitCell', id, cell: { row, column } })
  else if (action === 'merge' && cells.length > 1) {
    const rows = cells.map(cell => cell.r), columns = cells.map(cell => cell.c)
    editor.exec({ type: 'MergeCells', id,
      from: { row: grid.rows[Math.min(...rows)].id, column: grid.columns[Math.min(...columns)].id },
      to: { row: grid.rows[Math.max(...rows)].id, column: grid.columns[Math.max(...columns)].id },
    })
  }
}
