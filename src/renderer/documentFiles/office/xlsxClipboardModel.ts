import { z } from 'zod'
import type { FileArtifactBinding } from '../../../shared/workbench/mediaFiles'
import type { OfficeCellValue } from '../../../shared/workbench/officeFiles'
import type { XlsxRangeTransferEdit } from '../../../shared/workbench/xlsxRangeTransfer'
import { cellName, position, rangeBetween, serializeTsv, XLSX_COLUMN_LIMIT, XLSX_ROW_LIMIT, type CellRange } from './xlsxGridModel'

export const XLSX_CLIPBOARD_MIME = 'application/x-guoling-xlsx-cells+json'
const maximumCells = 20000, maximumPayloadLength = 16 * 1024 * 1024
const address = z.string().transform(value => value.trim().toUpperCase()).refine(value => !!position(value), '单元格地址无效。')
const rawValue = z.union([z.string(), z.number().finite(), z.boolean(), z.null(), z.object({ formula: z.string().min(1) }).strict()])
const clipboardSchema = z.object({
  version: z.literal(1), mode: z.enum(['copy', 'cut']),
  source: z.object({ workbookId: z.string().min(1), version: z.string().min(1), fileVersion: z.string().min(1), sheet: z.string().min(1).max(31), anchor: address }).strict(),
  cells: z.array(z.array(z.object({ value: rawValue, display: z.string() }).strict()).min(1)).min(1),
  cutToken: z.string().min(1).max(256).optional(),
}).strict().superRefine((value, context) => {
  const width = value.cells[0]?.length ?? 0, anchor = position(value.source.anchor)
  const issue = (message: string) => context.addIssue({ code: z.ZodIssueCode.custom, message })
  if (value.cells.some(row => row.length !== width)) issue('复制范围必须是完整矩形。')
  if (value.cells.length * width > maximumCells) issue('单次复制最多支持 20,000 个单元格，请缩小选择范围。')
  if (anchor && (anchor.row + value.cells.length - 1 > XLSX_ROW_LIMIT || anchor.column + width - 1 > XLSX_COLUMN_LIMIT)) issue('复制范围超出工作表边界。')
  if ((value.mode === 'cut') !== (value.cutToken !== undefined)) issue('剪切凭据与操作类型不匹配。')
})

export type XlsxClipboardPayload = z.infer<typeof clipboardSchema>
export interface XlsxClipboardCell { value: OfficeCellValue; display: string }
export interface XlsxPendingCut { token: string; data: string }
export interface XlsxClipboardSnapshot { payload: XlsxClipboardPayload; data: string; text: string; pendingCut: XlsxPendingCut | null }
export interface XlsxClipboardTarget { binding: FileArtifactBinding; sheet: string; cell: string }
export type XlsxClipboardRead = { status: 'external' } | { status: 'invalid'; message: string } | { status: 'internal'; payload: XlsxClipboardPayload }
export type XlsxClipboardPastePlan = {
  status: 'transfer'; intent: XlsxRangeTransferEdit; expectedBinding: FileArtifactBinding; sourceRange: string; targetRange: string; cutReceipt: XlsxPendingCut | null
} | { status: 'blocked'; code: 'invalid' | 'other-workbook' | 'stale' | 'cut-source' | 'overlap' | 'bounds'; message: string }

/** Include the shared draft generation, not only the physical file's hash. */
export function xlsxClipboardVersion(binding: FileArtifactBinding): string {
  return JSON.stringify({ path: binding.path, fileVersion: binding.fileVersion, bindingVersion: binding.bindingVersion })
}

/** Capture a shared-draft inspection after pending input has been flushed.
 * Native styles, including omitted/default properties and asymmetric borders,
 * remain referenced by source + version; they are never reduced to style patches.
 * Raw values/formulas and display text are separate so external TSV keeps its
 * familiar spelling without turning internal formulas into their cached values. */
export function createXlsxClipboard(input: {
  binding: FileArtifactBinding; sheet: string; anchor: string; cells: readonly (readonly XlsxClipboardCell[])[]; mode?: 'copy' | 'cut'; cutToken?: string
}): XlsxClipboardSnapshot {
  const payload = clipboardSchema.parse({ version: 1, mode: input.mode ?? 'copy',
    source: { workbookId: input.binding.path, version: xlsxClipboardVersion(input.binding), fileVersion: input.binding.fileVersion, sheet: input.sheet, anchor: input.anchor },
    cells: input.cells, ...(input.cutToken === undefined ? {} : { cutToken: input.cutToken }),
  })
  const data = JSON.stringify(payload)
  if (data.length > maximumPayloadLength) throw new Error('复制内容过大，请缩小选择范围。')
  return { payload, data, text: serializeTsv(payload.cells.map(row => row.map(cell => cell.display))),
    pendingCut: payload.mode === 'cut' ? { token: payload.cutToken!, data } : null }
}

/** An absent custom format leaves the existing external TSV path untouched.
 * A malformed internal format is explicit failure, not a lossy TSV fallback. */
export function readXlsxClipboard(data: string | null | undefined): XlsxClipboardRead {
  if (!data) return { status: 'external' }
  if (data.length > maximumPayloadLength) return { status: 'invalid', message: '复制内容过大，请缩小选择范围。' }
  try {
    const parsed = clipboardSchema.safeParse(JSON.parse(data))
    return parsed.success ? { status: 'internal', payload: parsed.data } : { status: 'invalid', message: '内部复制数据不完整或版本不受支持，请重新复制。' }
  } catch { return { status: 'invalid', message: '内部复制数据无法读取，请重新复制。' } }
}

function rangeText(range: CellRange): string {
  const first = cellName(range.first), last = cellName(range.last)
  return first === last ? first : first + ':' + last
}
function overlaps(a: CellRange, b: CellRange): boolean {
  return a.first.row <= b.last.row && a.last.row >= b.first.row && a.first.column <= b.last.column && a.last.column >= b.first.column
}

/** Produce one native transfer intent for the existing shared owner. This does
 * not authorize a write or clear any cells: the owner still validates the exact
 * binding and OOXML dependencies, then performs transfer + cut clearing in one
 * transaction. Formula relocation and full style copying belong to that writer.
 * Never append this plan after edits that changed its captured source. */
export function planXlsxClipboardPaste(payload: XlsxClipboardPayload, target: XlsxClipboardTarget, pendingCut?: XlsxPendingCut | null): XlsxClipboardPastePlan {
  const parsed = clipboardSchema.safeParse(payload)
  if (!parsed.success) return { status: 'blocked', code: 'invalid', message: '内部复制数据不完整，请重新复制。' }
  const source = parsed.data.source, mode = parsed.data.mode, anchor = position(target.cell)
  if (!anchor || !target.sheet || target.sheet.length > 31) return { status: 'blocked', code: 'bounds', message: '粘贴位置无效，请选择有效单元格。' }
  if (source.workbookId !== target.binding.path) return { status: 'blocked', code: 'other-workbook', message: '内部完整格式复制暂只支持同一工作簿；跨工作簿请使用纯文本粘贴。' }
  if (source.version !== xlsxClipboardVersion(target.binding) || source.fileVersion !== target.binding.fileVersion) return { status: 'blocked', code: 'stale', message: '工作簿在复制后已变化，请重新复制再粘贴。' }
  const data = JSON.stringify(parsed.data)
  if (mode === 'cut' && (!pendingCut || pendingCut.token !== parsed.data.cutToken || pendingCut.data !== data)) return { status: 'blocked', code: 'cut-source', message: '此剪切已过期或不是当前编辑器发起，请重新剪切。' }
  const rows = parsed.data.cells.length, columns = parsed.data.cells[0].length
  const end = { row: anchor.row + rows - 1, column: anchor.column + columns - 1 }
  if (end.row > XLSX_ROW_LIMIT || end.column > XLSX_COLUMN_LIMIT) return { status: 'blocked', code: 'bounds', message: '粘贴范围超出工作表边界。' }
  const start = position(source.anchor)!, sourceBounds = rangeBetween(source.anchor, cellName({ row: start.row + rows - 1, column: start.column + columns - 1 }))
  const targetBounds = rangeBetween(cellName(anchor), cellName(end))
  if (mode === 'cut' && source.sheet.toLowerCase() === target.sheet.toLowerCase() && overlaps(sourceBounds, targetBounds)) return { status: 'blocked', code: 'overlap', message: '剪切目标与原范围重叠，请选择不重叠的目标。' }
  const sourceRange = rangeText(sourceBounds), targetRange = rangeText(targetBounds)
  return { status: 'transfer', sourceRange, targetRange,
    expectedBinding: { path: target.binding.path, fileVersion: target.binding.fileVersion, bindingVersion: target.binding.bindingVersion },
    intent: { type: 'rangeTransfer', mode, sheet: source.sheet, range: sourceRange, targetSheet: target.sheet, targetCell: cellName(anchor), sourceVersion: source.fileVersion },
    cutReceipt: mode === 'cut' ? { token: parsed.data.cutToken!, data } : null }
}

/** A failed/blocked paste leaves the local cut available for a safe retry. An
 * older async completion must not consume a newer cut made while it was pending. */
export function settleXlsxClipboardCut(pending: XlsxPendingCut | null, plan: XlsxClipboardPastePlan, succeeded: boolean): XlsxPendingCut | null {
  if (!succeeded || plan.status !== 'transfer' || !plan.cutReceipt || !pending) return pending
  return pending.token === plan.cutReceipt.token && pending.data === plan.cutReceipt.data ? null : pending
}
