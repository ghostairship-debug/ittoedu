import type { LinkageProjectSnapshot, LinkagePlacement, LinkagePlanOperation, OfficeCellReference } from './model'
import { originalReads } from './model'
import type { EmbeddedWorkbookResult, WorkbookReferenceChange } from '../../../shared/workbench/embeddedWorkbook'
import { readCell } from '../../../shared/workbench/officeCellValue'
import { readFieldWorkbook, readShiftedCell } from './officeFields'
import type { WorkbookRunner } from './workbook'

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

export async function bindWorkbookText(model: LinkageProjectSnapshot, caption: string,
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
  const { ref, value } = readShiftedCell(name, reference, workbook, content, notices)
  return { ref, span: workbookTextSpan(caption, ref), value }
}

export function webWorkbookFields(placements: LinkagePlacement[], assetId: string) {
  return placements.flatMap(placement => Object.entries(placement.fields ?? {}).flatMap(([key, field]) =>
    field.reference.assetId === assetId ? [{ placement, key, field: field.reference, text: field.text }] : []))
}

/** Preserve a manual override even when its underlying cell has moved. */
export function refreshWebTextFields(project: LinkageProjectSnapshot | Pick<LinkageProjectSnapshot, 'textStatus'>,
  fields: ReturnType<typeof webWorkbookFields>, workbook: EmbeddedWorkbookResult['snapshot'], content?: WorkbookReferenceChange) {
  const edits: LinkagePlanOperation[] = [], notices: string[] = []
  for (const { placement, key, field, text } of fields) {
    const { id } = placement
    const name = placement.name ?? '网页'
    const { ref, span, value } = refreshWorkbookText(name, field, text ?? '', workbook, content, notices)
    let next = ref, caption = text
    const status = span && text !== undefined && project.textStatus?.(id, key)
    const reason = !span || text === undefined ? '已手改' : status === 'locked' ? '已锁定'
      : status === 'detached' ? '未接回原文' : undefined
    if (reason || !span) {
      notices.push(name + ' · ' + ref.sheet + '!' + ref.cell + ' 的文字' + reason + '，保留当前内容。')
    } else if (value !== span.lastValue || span !== ref.text) {
      next = { ...ref, text: { ...span, lastValue: value } }
      caption = span.prefix + value + span.suffix
    }
    if (next !== field) edits.push({ kind: 'text', placement, key, field: { reference: next, text: caption },
      reads: 'assets' in project ? originalReads(project, field.assetId) : undefined })
  }
  return { edits, notices }
}
