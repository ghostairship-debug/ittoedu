// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { currentEmbeddedSource, embeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbook'
import { advanceOfficeDraft, openOfficeDraft } from '../../src/main/workbench/office/OfficeDrafts'
import type { OfficeFileHost } from '../../src/main/workbench/office/OfficeFileService'
import { embeddedWorkbookCell, shiftEmbeddedWorkbookRef, shiftEmbeddedWorkbookSelection } from '../../src/shared/workbench/embeddedWorkbook'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'

const id = 'bus'
const selection = { sheet: '原表', input: 'C3', range: 'H1:I4' }

it('copies the unsaved draft without saving or aliasing the open document', async () => {
  const unexpected = async () => { throw new Error('不应访问磁盘') }
  const host: OfficeFileHost = { artifacts: { bind: unexpected, read: unexpected, replace: unexpected }, files: { createFile: unexpected } }
  const path = '报名.xlsx'
  expect(await currentEmbeddedSource(host, path)).toBeUndefined()
  const draft = openOfficeDraft(host.artifacts, { path, fileVersion: 'saved', bindingVersion: 1 })
  advanceOfficeDraft(host.artifacts, draft, Uint8Array.of(23), true)
  const source = await currentEmbeddedSource(host, path)
  expect(source?.[0]).toBe(23)
  source![0] = 27
  expect(draft.bytes?.[0]).toBe(23)
  expect(draft.dirty).toBe(true)
})

it('reads current formula values from the embedded bytes and exports edits and trials from one revision', async () => {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet(selection.sheet)
  sheet.addRows([['班级', '人数', '报名', null, '成行线', .7], ['甲班', 20, 18], ['乙班', 40, 23]])
  sheet.getCell('C3').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 40] }
  sheet.getCell('I1').value = { formula: 'IF(I4>=$F$1,"成行","暂缓")', result: '旧判定' }
  sheet.getCell('I4').value = { formula: 'SUM(C2:C3)/SUM(B2:B3)', result: .7 }
  sheet.getCell('I4').numFmt = '0.0%'
  const bytes = new Uint8Array(await book.xlsx.writeBuffer())
  const opened = await embeddedWorkbook({ id, name: '报名.xlsx', bytes })
  const read = (snapshot: typeof opened.snapshot, cell: string) => embeddedWorkbookCell(snapshot, '原表', cell)
  expect(read(opened.snapshot, 'I1')?.value).toBe('暂缓')
  expect(read(opened.snapshot, '$I$4')?.display).toBe('68.3%')
  const updated = await embeddedWorkbook({ id, name: '报名.xlsx', bytes: opened.snapshot.bytes, expectedVersion: opened.snapshot.binding.fileVersion, selection, content: {
    format: 'xlsx', edits: [{ sheet: '原表', cell: 'F1', value: .65 }],
  } })
  expect(updated.snapshot.binding.fileVersion).not.toBe(opened.snapshot.binding.fileVersion)
  expect(read(updated.snapshot, 'I1')?.value).toBe('成行')
  expect(updated.series?.decision?.achieved.indexOf(true)).toBe(21)
  expect(updated.series?.cells[0].values[23]).toBe('成行')
  await expect(embeddedWorkbook({ id, bytes: updated.snapshot.bytes, expectedVersion: opened.snapshot.binding.fileVersion,
    content: { format: 'xlsx', edits: [{ sheet: '原表', cell: 'F1', value: .7 }] } })).rejects.toThrow('重新读取')
  const changed = await embeddedWorkbook({ id, bytes: updated.snapshot.bytes, selection, content: {
    format: 'xlsx', edits: [{ sheet: '原表', cell: 'I1', value: { formula: 'IF(I4>=$F$1,"已成行","待定")' } }],
  } })
  expect(changed.series?.cells[0].values[23]).toBe('已成行')
  const extracted = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(changed.snapshot.bytes).buffer)
  expect(extracted.getWorksheet('原表')!.getCell('I1').value).toEqual({ formula: 'IF(I4>=$F$1,"已成行","待定")', result: '已成行' })
  expect(extracted.getWorksheet('原表')!.getCell('C3').value).toBe(23)
}, 30000)

it('creates a real blank workbook and keeps its edit even if an optional trial has lost its input', async () => {
  const { snapshot } = await embeddedWorkbook({ id })
  const sheet = snapshot.inspection.sheets[0].name
  const result = await embeddedWorkbook({ id, bytes: snapshot.bytes, selection: { ...selection, sheet },
    content: { format: 'xlsx', edits: [{ sheet, cell: 'A1', value: '出发' }] } })
  expect(result.series).toBeUndefined()
  expect(result.trialError).toContain('C3')
  expect(embeddedWorkbookCell(result.snapshot, sheet, 'A1')?.value).toBe('出发')
}, 15000)

it('moves the trial and displayed references together and never rebinds deleted targets by name', () => {
  const edit: OfficeEditContent = { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet: '原表', name: '报名' },
    { type: 'insertColumns', sheet: '报名', index: 2, count: 1 },
    { type: 'deleteRows', sheet: '报名', index: 2, count: 1 },
  ] }
  expect(shiftEmbeddedWorkbookSelection(selection, edit)).toEqual({ sheet: '报名', input: 'D2', range: 'I1:J3' })
  expect(shiftEmbeddedWorkbookRef({ sheet: '原表', range: '$F$1' }, edit)?.range).toBe('$G$1')
  expect(shiftEmbeddedWorkbookRef({ sheet: '原表', range: 'B2' }, edit)).toBeUndefined()
  expect(shiftEmbeddedWorkbookSelection(selection, { format: 'xlsx', edits: [
    { type: 'sheetDelete', sheet: '原表' }, { type: 'sheetAdd', name: '原表' },
  ] })).toBeUndefined()
})
