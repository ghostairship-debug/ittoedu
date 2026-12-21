import { nanoid } from 'nanoid'
import type { CourseProjectV10, OfficeCellReference, OfficeWordReference } from '../../shared/contracts/component-platform/project'
import type { DocumentResources } from '../../shared/workbench/document'
import type { EmbeddedOfficeFieldEdit } from '../../shared/workbench/embeddedOffice'
import { shiftEmbeddedWorkbookRef, type EmbeddedWorkbookResult } from '../../shared/workbench/embeddedWorkbook'
import { rangeReadings, readCell, readLinkedCell } from '../../shared/workbench/officeCellValue'
import type { OfficeTableTarget } from '../../shared/workbench/officeFields'
import { wordSources } from '../../shared/workbench/wordSources'
import type { WorkbookReferenceChange } from '../../shared/workbench/embeddedWorkbook'
import { embeddedOfficeAsset, embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeReadings, type OfficeReadings,
  type OfficeRunner, type OfficeRenderer } from './embeddedOffice'
import type { WorkbookRunner } from './embeddedWorkbook'
import type { EmbeddedSourceAddress } from './embeddedSourceLink'

type Model = { project: CourseProjectV10; resources: DocumentResources }
export type OfficeProjection = {
  embeddedOffice?: OfficeRunner
  renderOffice?: OfficeRenderer
  renderDesign?: (bytes: Uint8Array) => Promise<string>
  notice?: (message: string) => void
}
export type OfficeFieldChange =
  | ({ type: 'bind'; paragraphId: string; start: number; text: string } & Omit<OfficeCellReference, 'text'>)
  | ({ type: 'relink'; id: string } & Omit<OfficeCellReference, 'text'>)
  | ({ type: 'bindWord'; paragraphId: string; start: number; text: string } & OfficeWordReference)
  | ({ type: 'relinkWord'; id: string } & OfficeWordReference)
  | { type: 'bindRange'; assetId: string; sheet: string; range: string; target: OfficeTableTarget }
  | { type: 'convertMany'; assetId: string; fields: Array<{ id: string; sheet: string; cell: string }> }
  | { type: 'unlink'; id: string }

export async function readFieldWorkbook(model: Model, id: string, run: WorkbookRunner, expected?: string) {
  const asset = model.project.assets[id], bytes = model.resources.assets[id]
  if (!asset?.workbookVersion || !bytes) throw new Error('内嵌工作簿已移除，请重新选择。')
  if (expected && asset.workbookVersion !== expected) throw new Error('工作簿已改变，请重新选择单元格。')
  return (await run({ id, name: asset.filename, bytes, expectedVersion: asset.workbookVersion })).snapshot
}

export async function readFieldWord(model: Model, id: string, run: OfficeRunner, expected?: string) {
  const { version, ...source } = embeddedOfficeAsset(model, id)
  if (source.format !== 'docx') throw new Error('请选择内嵌 Word 文档。')
  if (expected && expected !== version) throw new Error('Word 文档已改变，请重新选择文字。')
  const snapshot = await run({ ...source, expectedVersion: version })
  if (snapshot.inspection.format !== 'docx') throw new Error('原件不是 Word 文档。')
  return { ...snapshot, inspection: snapshot.inspection }
}

/** A binding is an explicit choice. In particular, opening a Word document
 * that mentions a similarly named file never guesses an internal source. */
export async function planOfficeField(model: Model, address: EmbeddedSourceAddress, change: OfficeFieldChange,
  expectedVersion: string, sourceVersion: string | undefined, runWorkbook: WorkbookRunner | undefined, host: OfficeProjection) {
  const source = embeddedOfficeSource(model, address)
  if (source.version !== expectedVersion) throw new Error('文档内容已改变，请重新选择文字。')
  if (!host.embeddedOffice || !host.renderOffice) throw new Error('当前环境无法更新文档视图。')
  const cells = { ...model.project.assets[source.id].officeCells }
  let fieldEdit: EmbeddedOfficeFieldEdit
  if (change.type === 'unlink') {
    fieldEdit = { type: 'unlink', id: change.id }
    delete cells[change.id]
  } else if (change.type === 'bindWord' || change.type === 'relinkWord') {
    if (source.format !== 'pptx') throw new Error('请在演示文稿中引用 Word 文字。')
    const { assetId, target } = change
    const word = await readFieldWord(model, assetId, host.embeddedOffice, sourceVersion)
    const value = wordSources(word.inspection, word.fieldInfo?.fields).value(target)
    const id = change.type === 'bindWord' ? nanoid() : change.id
    cells[id] = { assetId, target }
    fieldEdit = change.type === 'bindWord'
      ? { type: 'bind', id, paragraphId: change.paragraphId, start: change.start, text: change.text, value }
      : { type: 'convert', id, value }
  } else {
    if (!runWorkbook) throw new Error('当前环境无法读取内嵌工作簿。')
    const { assetId } = change
    const workbook = await readFieldWorkbook(model, assetId, runWorkbook, sourceVersion)
    const read = (id: string, sheet: string, cell: string) => {
      const reference = { assetId, sheet, cell: cell.trim().toUpperCase() }
      cells[id] = reference
      return readCell(workbook.inspection.sheets, reference)
    }
    if (change.type === 'bindRange') {
      fieldEdit = { type: 'bindRange', target: change.target, rows: rangeReadings(workbook.inspection.sheets, change) }
    } else if (change.type === 'convertMany') {
      fieldEdit = { type: 'convertMany', values: Object.fromEntries(change.fields.map(({ id, sheet, cell }) =>
        [id, read(id, sheet, cell)])) }
    } else {
      const id = change.type === 'bind' ? nanoid() : change.id
      const value = read(id, change.sheet, change.cell)
      fieldEdit = change.type === 'bind'
        ? { type: 'bind', id, paragraphId: change.paragraphId, start: change.start, text: change.text, value }
        : { type: 'convert', id, value }
    }
  }
  const { version, ...original } = source
  const snapshot = await host.embeddedOffice({ ...original, expectedVersion: version, fieldEdit })
  if (change.type === 'bindRange') {
    const range = snapshot.fieldInfo?.range ?? []
    const skipped = range.filter(item => !item.fieldId)
    const count = range.length - skipped.length
    const reasons = skipped.slice(0, 5).map(item => item.cell + ' ' + item.reason).join('、')
    if (!count) throw new Error('所选区域没有可关联的单元格。' + reasons)
    for (const { fieldId, cell } of range) {
      if (fieldId) cells[fieldId] = { assetId: change.assetId, sheet: change.sheet, cell }
    }
    if (skipped.length) host.notice?.(`已关联 ${count} 格，跳过 ${skipped.length} 格。` + reasons)
  }
  return planEmbeddedOfficeEdit(model, address, snapshot, host.renderOffice, version, undefined, cells, host.embeddedOffice, host.notice)
}

/** Compose the actual OOXML replacements into the workbook's own operation.
 * A document may be displayed in many places. Update its source only once. */
export async function planWorkbookFields(model: Model, workbookId: string, workbook: EmbeddedWorkbookResult['snapshot'],
  content: WorkbookReferenceChange | undefined, host?: OfficeProjection) {
  const readings: OfficeReadings = new Map(), notices: string[] = []
  for (const asset of Object.values(model.project.assets)) {
    if (!asset.officeVersion || !asset.officeCells || !Object.values(asset.officeCells).some(cell => cell.assetId === workbookId)) continue
    const name = asset.filename ?? asset.path
    const cells = { ...asset.officeCells }, values: Record<string, string> = Object.create(null)
    for (const [id, ref] of Object.entries(cells)) {
      if (ref.assetId !== workbookId || 'target' in ref) continue
      let cell = ref
      if (content) {
        const location = shiftEmbeddedWorkbookRef({ sheet: ref.sheet, range: ref.cell }, content)
        if (!location) throw new Error('「' + name + '」正在使用 ' + ref.sheet + '!' + ref.cell + '。请先更换来源或断开该字段。')
        cell = { assetId: workbookId, sheet: location.sheet, cell: location.range }
        cells[id] = cell
      }
      try { values[id] = readLinkedCell(workbook.inspection.sheets, cell, notices) }
      catch (error) {
        throw new Error(name + ' · ' + cell.sheet + '!' + cell.cell + ' · ' +
          (error instanceof Error ? error.message : String(error)))
      }
    }
    readings.set(asset.id, { cells, values })
  }
  const result = await planOfficeReadings(model, readings, host?.embeddedOffice, host?.renderOffice)
  return { edits: result.edits, notices: [...result.notices, ...notices] }
}
