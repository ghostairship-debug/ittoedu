import type { OfficeCellReference } from '../../shared/contracts/component-platform/project'
import { shiftEmbeddedWorkbookRef, type EmbeddedWorkbookResult, type WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { readCell, readLinkedCell } from '../../shared/workbench/officeCellValue'
import { readFieldWorkbook } from './embeddedOfficeFields'
import type { WorkbookRunner } from './embeddedWorkbook'

export type WorkbookTextSelection = {
  type: 'bind'; start: number; text: string; assetId: string; sheet: string; cell: string
}

// Follow a single addition to the surrounding copy only if it leaves the
// original caption intact and cannot put the value at two different offsets.
// An equal ending in a rewritten sentence is not evidence of the old field.
export function workbookTextSpan(currentText: string, reference: OfficeCellReference) {
  const text = reference.text
  if (!text) return
  const { prefix, lastValue, suffix } = text
  const before = prefix + lastValue + suffix
  if (currentText === before) return text
  const added = currentText.length - before.length
  if (added <= 0 || !lastValue) return
  let left = 0, right = before.length
  while (left < before.length && before[left] === currentText[left]) left++
  while (right && before[right - 1] === currentText[right - 1 + added]) right--
  // The insertion may start anywhere in [right, left]. Require the
  // neighbouring character too, to avoid splitting a longer number.
  if (right > left) return
  if (right > prefix.length + lastValue.length) return { ...text, suffix: currentText.slice(prefix.length + lastValue.length) }
  if (left < prefix.length) return { ...text, prefix: currentText.slice(0, prefix.length + added) }
}

export async function bindWorkbookText(model: Parameters<typeof readFieldWorkbook>[0], caption: string,
  change: WorkbookTextSelection, run: WorkbookRunner, version?: string) {
  const { start, text, assetId, sheet } = change
  if (!Number.isInteger(start) || start < 0 || !text || !caption.startsWith(text, start))
    throw new Error('文字与选区不一致，请重新选择。')
  const workbook = await readFieldWorkbook(model, assetId, run, version)
  const ref = { assetId, sheet, cell: change.cell.trim().toUpperCase() }
  const lastValue = readCell(workbook.inspection.sheets, ref)
  const prefix = caption.slice(0, start), suffix = caption.slice(start + text.length)
  return { ...ref, text: { prefix, suffix, lastValue } }
}

export function refreshWorkbookText(name: string, reference: OfficeCellReference, caption: string,
  workbook: EmbeddedWorkbookResult['snapshot'], content: WorkbookReferenceChange | undefined, notices: string[]) {
  let ref = reference
  if (content) {
    const location = shiftEmbeddedWorkbookRef({ sheet: ref.sheet, range: ref.cell }, content)
    if (!location) throw new Error('「' + name + '」正在使用 ' + ref.sheet + '!' + ref.cell + '。请先更换来源或断开该字段。')
    if (location.sheet !== ref.sheet || location.range !== ref.cell)
      ref = { ...ref, sheet: location.sheet, cell: location.range }
  }
  let value: string
  try { value = readLinkedCell(workbook.inspection.sheets, ref, notices) }
  catch (error) {
    throw new Error(name + ' · ' + ref.sheet + '!' + ref.cell + ' · ' + (error instanceof Error ? error.message : String(error)))
  }
  const span = workbookTextSpan(caption, ref)
  return { ref, span, value }
}
