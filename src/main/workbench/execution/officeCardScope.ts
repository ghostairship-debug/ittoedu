import path from 'node:path'
import { docxCardReplacementSchema, docxCardTextRange, officeContentSchemas, xlsxCardMatrixSchema, xlsxCardRectangle } from '../../../core/tools/OfficeContentTools'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import type { ExecutionToolRecord } from '../../../shared/workbench/execution'
import type { ModelToolCall } from '../../../shared/workbench/tools'
import { isOrdinaryTool, ordinaryToolCapability, ordinaryToolEffect } from '../../../core/tools/ordinaryTools'
import { xlsxRangeTransferBounds } from '../../../shared/workbench/xlsxRangeTransfer'
import { cellName } from '../../../shared/workbench/xlsxCoordinates'
import { xlsxSelectionContains, xlsxSelectionCovers, xlsxSelectionRectangles } from '../../../shared/workbench/xlsxSelection'

/** Auxiliary tools use the main run's grants; a strict selection cannot use another writer. */
export function officeCardAuxiliaryAllowed(name: string): boolean {
  // Native Python/local programs run with current-user OS rights. Frozen inputs
  // are not a filesystem sandbox, so these cannot enforce a strict selection.
  if (isOrdinaryTool(name)) return ordinaryToolCapability(name) === 'read' && ordinaryToolEffect(name) === null
  // Only these Office writers are bound to the original selection below.
  return ['office.inspect', 'office.edit', 'office.deepEdit', 'office.acceptCandidate',
    'tools.load', 'context.read', 'task.note', 'task.setMode', 'workflow',
    'file.versions', 'read', 'inspect', 'listChildren', 'course.recipes', 'surface.remix.inspect', 'html.navigate',
    'asset.search', 'media.discover', 'image.search', 'image.preview', 'web.open', 'web.search', 'delegate.readonly'].includes(name)
}

export function validateOfficeCardPath(target: OfficeCardTarget, filename: string) {
  const expected = path.resolve(target.path), actual = path.resolve(filename)
  if (process.platform === 'win32' ? expected.toLowerCase() !== actual.toLowerCase() : expected !== actual)
    throw new Error('此编辑卡仅能操作打开时选中的文件。')
}

export function officeSelectionLocked(card: OfficeCardTarget, tools: readonly ExecutionToolRecord[]) {
  return card.restrictToSelection || tools.some(t => !t.officeSelectionForCall &&
    ['office.edit', 'office.deepEdit', 'office.acceptCandidate'].includes(t.call.name) &&
    (t.call.input as { onlySelection?: boolean })?.onlySelection === true)
}

/** Only this card's own confined writes can advance captured cell coordinates.
 * Matrix shorthand binds this operation even on an otherwise unlocked card. */
export function prepareOfficeCardEdit(card: OfficeCardTarget, tool: ExecutionToolRecord, prior: readonly ExecutionToolRecord[]) {
  const { call } = tool
  if (call.name !== 'office.edit' && call.name !== 'office.deepEdit' && call.name !== 'office.acceptCandidate') return
  const matrix = expandOfficeCardMatrix(card, call)
  const expanded = matrix ?? expandOfficeCardReplacement(card, call)
  if (expanded) call.input = expanded
  const input = officeContentSchemas[call.name].parse(call.input)
  const locked = officeSelectionLocked(card, prior) || input.onlySelection
  if (!locked && !expanded) return
  bindOfficeCardEdit(card, call)
  const selection = card.selection
  const stable = selection?.format === 'xlsx' || selection?.format === 'pptx' && !selection.text
  const last = stable && prior.findLast(t => t.result?.kind === 'read' && t.call.name.startsWith('office.')
    && (t.call.input as { onlySelection?: boolean })?.onlySelection)
  const previous = last && last.result?.kind === 'read'
    ? (last.result.data as { binding?: { fileVersion?: string } }).binding?.fileVersion : undefined
  const cells = selection?.format === 'xlsx' || selection?.format === 'pptx' && selection.tableCells
  const expectedVersion = (stable && !cells && !card.project ? input.expectedVersion : undefined) ?? previous ?? card.fileVersion
  if (input.expectedVersion && input.expectedVersion !== expectedVersion)
    throw new Error(cells ? '表格选区版本已变化。请重新选中要修改的单元格。' : '精确文字选区已变化，请核对原文字范围。')
  if (matrix && !locked) tool.officeSelectionForCall = true
  call.input = { ...input, ...((locked || matrix) && { onlySelection: true }), expectedVersion }
}

/** Expand one actual edit operation before the normal cell scope, version,
 * approval and write checks. Never infer an operation from the reply. */
export function expandOfficeCardMatrix(target: OfficeCardTarget, call: ModelToolCall) {
  const edits = (call.input as { content?: { edits?: unknown[] } } | null)?.content?.edits
  if (call.name !== 'office.edit' || !Array.isArray(edits?.[0])) return
  const area = xlsxCardRectangle(target.selection)
  if (!area) throw new Error('二维数据需要一个明确的 Excel 矩形选区。')
  const input = xlsxCardMatrixSchema.parse(call.input)
  const { first, last, sheet } = area
  const rows = last.row - first.row + 1, columns = last.column - first.column + 1
  const values = input.content.edits
  if (values.length !== rows || values.some(row => row.length !== columns))
    throw new Error(`二维数据须与选区一致，共 ${rows} 行 ${columns} 列。未修改任何单元格。`)
  return { ...input, content: { format: input.content.format, edits: values.flatMap((row, r) => row.map((value, c) => ({
    sheet, cell: cellName({ row: first.row + r, column: first.column + c }), value,
  }))) } }
}

export function expandOfficeCardReplacement(target: OfficeCardTarget, call: ModelToolCall) {
  if (call.name !== 'office.edit' || typeof (call.input as { content?: unknown } | null)?.content !== 'string') return
  const range = docxCardTextRange(target.selection)
  if (!range) throw new Error('直接替换文字需要一个明确的 Word 段内选区。')
  const input = docxCardReplacementSchema.parse(call.input)
  const paragraphs = input.content.split(/\r\n?|\n/).map(text => ({ runs: [{ text }] }))
  return { ...input, path: input.path ?? target.path, content: {
    format: 'docx' as const, edits: [{ type: 'replaceRange' as const, ...range, paragraphs }],
  } }
}

export function bindOfficeCardEdit(target: OfficeCardTarget, call: ModelToolCall, resolved = false): ModelToolCall {
  // Before binding, a short target has only the observed page number. At
  // commit the actual part must match, even for the legacy text operation.
  const selectedSlide = ({ part, slide }: { part?: string; slide: number }) => target.selection?.format === 'pptx'
    && (part === undefined ? !resolved && slide === target.selection.page : part === target.selection.part)
  if (call.name === 'office.acceptCandidate') {
    if (!target.selection) throw new Error('当前引用没有可精确限定的选区。')
    // Actual candidate bytes are checked by the package owner against this frozen selection.
    officeContentSchemas[call.name].parse(call.input)
    return call
  }
  if (call.name === 'office.deepEdit') {
    const { content } = officeContentSchemas[call.name].parse(call.input)
    if ('packagePart' in content) throw new Error('此选区需要使用明确的对象目标，不能直接改整个原生部件。')
    const selection = target.selection
    const native = content.format === 'pptx' ? content.edit : 'native' in content ? content.native : undefined
    if (native?.insert && !native.path.length) throw new Error('该操作会在选区外插入同级对象。')
    if (selection?.format === 'pptx' && content.format === 'pptx' && !selection.text && !selection.tableCells
      && selectedSlide(content.target)
      && selection.shapeIds.includes(content.target.shapeId)) return call
    if (selection?.format === 'xlsx' && content.format === 'xlsx'
      && content.target.sheet === selection.sheet && xlsxSelectionContains(xlsxSelectionRectangles(selection), content.target.cell)) return call
    if (selection?.format === 'docx' && content.format === 'docx'
      && (content.target.kind === 'paragraph' || content.target.kind === 'run')
      && selection.wholeParagraphs?.includes(content.target.paragraph)) return call
    throw new Error('此底层修改无法限定在所选范围，请调整目标。')
  }
  const input = officeContentSchemas['office.edit'].parse(call.input)
  const { content } = input
  const { selection } = target
  if (!selection) throw new Error('当前引用没有可精确限定的选区。')
  if ('field' in content) {
    // Resolve paragraph and field ids against the exact observed package in
    // AgentFileService, where the frozen text and part can be checked together.
    if (selection.format !== content.format) throw new Error('修改超出此卡片的选区。')
    return call
  }
  let matches = false
  if (selection.format === 'docx' && content.format === 'docx') {
    const at = (a: typeof selection.start, b: typeof selection.start) => a.paragraph - b.paragraph || a.offset - b.offset
    matches = content.edits.every(edit => {
      if (edit.type === 'replaceRange') return content.edits.length === 1 && at(edit.start, edit.end) <= 0
        && at(edit.start, selection.start) >= 0 && at(edit.end, selection.end) <= 0
      if (edit.type === 'paragraphStyle' || edit.type === 'paragraph') return selection.wholeParagraphs?.includes(edit.index) === true
      if (edit.type === 'addComment') return edit.from === undefined || edit.to === undefined
        ? selection.wholeParagraphs?.includes(edit.index) === true
        : at({ paragraph: edit.index, offset: edit.from }, selection.start) >= 0
          && at({ paragraph: edit.index, offset: edit.to }, selection.end) <= 0
      return (edit.type === 'textStyle' || edit.type === 'hyperlink') && at({ paragraph: edit.index, offset: edit.from }, selection.start) >= 0
        && at({ paragraph: edit.index, offset: edit.to }, selection.end) <= 0
    })
  } else if (selection.format === 'xlsx' && content.format === 'xlsx') {
    const areas = xlsxSelectionRectangles(selection)
    matches = content.edits.every(edit => {
      if ('type' in edit && edit.type === 'rangeTransfer') {
        const { source, target } = xlsxRangeTransferBounds(edit)
        const inside = (area: typeof source) => xlsxSelectionCovers(areas, area)
        return edit.targetSheet === selection.sheet && inside(target)
          && (edit.mode === 'copy' || edit.sheet === selection.sheet && inside(source))
      }
      if ('type' in edit && edit.type === 'replaceText') return edit.sheets !== 'all'
        && edit.sheets.every(name => name === selection.sheet) && !!edit.areas?.every(area => xlsxSelectionCovers(areas, area))
      if (!('sheet' in edit) || edit.sheet !== selection.sheet) return false
      if ('cell' in edit) return xlsxSelectionContains(areas, edit.cell)
      if (edit.type === 'rangeStyle' || edit.type === 'mergeCells' || edit.type === 'unmergeCells' || edit.type === 'sortRange'
        || edit.type === 'dataValidation' || edit.type === 'conditionalFormat')
        return xlsxSelectionCovers(areas, edit.range)
      // Row/column size, hiding and filtering change cells beyond a bounded cell selection.
      return false
    })
  } else if (selection.format === 'pptx' && content.format === 'pptx') {
    if (content.chartText === 'linked' && content.edits.some(edit => edit.type === 'chartValue'))
      throw new Error('联动更新可能涉及选区外的文字与备注，请在选区内仅修改图表，或在全稿编辑时启用关联。')
    matches = content.edits.every(edit => {
      if (!selectedSlide(edit) || !('shapeId' in edit)
        || !edit.shapeId || !selection.shapeIds.includes(edit.shapeId)) return false
      if (selection.tableCells) return edit.type === 'tableCell' && edit.slide === selection.page
        && selection.tableCells.some(cell => cell.row === edit.row && cell.column === edit.column)
      if (!selection.text) return true
      if (edit.type !== 'runText' && edit.type !== 'textStyle') return false
      const run = selection.text.find(value => value.paragraph === edit.paragraph && value.run === edit.run)
      if (!run) return false
      if (edit.type === 'textStyle') return !run.prefix && !run.suffix
      return edit.text.length >= run.prefix.length + run.suffix.length
        && edit.text.startsWith(run.prefix) && edit.text.endsWith(run.suffix)
    })
  }
  if (!matches) throw new Error('修改超出此卡片的选区，请缩小修改范围。')
  return call
}

export function officeCardProposal(target: OfficeCardTarget, call: ModelToolCall): string {
  const { content, onlySelection } = officeContentSchemas['office.edit'].parse(call.input)
  if ('field' in content) return JSON.stringify(content.field, null, 2)
  if (content.format === 'docx') return content.edits.map(edit => {
    if (edit.type !== 'replaceRange') return JSON.stringify(edit, null, 2)
    const replacement = edit.paragraphs.map(paragraph => paragraph.runs.map(run => run.text).join('')).join('\n')
    const location = edit.start.paragraph === edit.end.paragraph ? `第 ${edit.start.paragraph + 1} 段` : `第 ${edit.start.paragraph + 1}–${edit.end.paragraph + 1} 段`
    return `${location}指定范围改为\n${replacement || '（删除文字）'}`
  }).join('\n\n')
  if (content.format === 'xlsx') return content.edits.map(edit => {
    if (!('cell' in edit)) return JSON.stringify(edit, null, 2)
    const value = edit.value === null ? '（清空）' : typeof edit.value !== 'object' ? String(edit.value)
      : 'time' in edit.value ? edit.value.time : edit.value.formula
    return `${edit.sheet}!${edit.cell} → ${value}`
  }).join('\n')
  const selection = (target.restrictToSelection || onlySelection) && target.selection?.format === 'pptx' ? target.selection : undefined
  return content.edits.map(edit => {
    if (edit.type === 'tableCell')
      return `第 ${edit.slide + 1} 页 · 表格 ${edit.shapeId} 第 ${edit.row + 1} 行第 ${edit.column + 1} 列改为\n${edit.text || '（清空单元格）'}`
    if (edit.type !== 'runText' && edit.type !== 'text') return JSON.stringify(edit, null, 2)
    const span = edit.type === 'runText' && selection?.page === edit.slide && selection.shapeIds.includes(edit.shapeId)
      ? selection.text?.find(value => value.paragraph === edit.paragraph && value.run === edit.run) : undefined
    const replacement = span ? edit.text.slice(span.prefix.length, edit.text.length - span.suffix.length) : edit.text
    return `第 ${edit.slide + 1} 页 · 对象 ${edit.shapeId ?? edit.shape} 的文字改为\n${replacement || '（删除所选文字）'}`
  }).join('\n\n')
}
