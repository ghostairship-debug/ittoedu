// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { operateWorkspaceOfficeLinks } from '../../src/main/workbench/office/workspaceOfficeLinks'
import type { FileArtifactBinding } from '../../src/shared/workbench/mediaFiles'
import type { OfficeTableTarget } from '../../src/shared/workbench/officeFields'
import { workspaceFilesRequestSchema } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceOfficeLinksRequest } from '../../src/shared/workbench/workspaceOfficeLinks'

const source = { path: '报名.xlsx', sheet: '原表', range: 'A1:C3', mode: 'live' } as const
const rows = [['班级', '人数', '已报名'], ['甲班', 20, 18], ['乙班', 40, 23]]

async function fixture(format: 'docx' | 'pptx') {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'office-range-'))
  onTestFinished(async () => {
    if (path.dirname(path.resolve(home)) === path.resolve(os.tmpdir())) await fs.rm(home, { recursive: true, force: true })
  })
  const root = path.join(home, '工作空间')
  await fs.mkdir(root)
  const host = new DocumentHostService(path.join(home, 'cache')), office = new OfficeFileService(host)
  const { workspaceId } = await host.files.registerRoot(root)
  const file = path.join(root, '行前说明.' + format), workbook = path.join(root, source.path)
  const run = (binding: FileArtifactBinding, request: WorkspaceOfficeLinksRequest['request']) => {
    const input = workspaceFilesRequestSchema.parse({ type: 'workspace-office-links', workspaceId, binding, request })
    if (input.type !== 'workspace-office-links') throw new Error('Unexpected IPC operation')
    return operateWorkspaceOfficeLinks(host.files, input, office, path.join(home, 'versions'))
  }
  const blank = rows.map(row => row.map(() => ''))
  const { bytes } = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: '春游报名' }, { type: 'table', rows: blank }] }
    : { format, operation: 'create', slides: [{ title: '春游报名', table: { rows: blank } }] })
  const view = inspectOfficeContent(bytes, format)
  const target: OfficeTableTarget = view.format === 'pptx'
    ? { format: 'pptx', part: view.slides[0].part, shapeId: view.slides[0].shapes.find(shape => shape.kind === 'table')!.shapeId, row: 0, column: 0 }
    : { format: 'docx', table: 0, row: 0, column: 0 }
  await fs.writeFile(file, bytes)
  const opened = await office.bindWorking(file, true)
  return { office, opened, target, file, workbook, run }
}

it.each(['docx', 'pptx'] as const)('links a 3×3 Excel reading in one %s draft edit, then refreshes and saves real table cells', async format => {
  const { office, opened, target, file, workbook, run } = await fixture(format)
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: source.sheet, rows }] })
  await fs.writeFile(workbook, book.bytes)
  const preview = await run(opened, { action: 'previewRange', source, target })
  expect(preview.changed).toBe(false)
  expect(preview.inspection.fields).toEqual([])
  expect(preview.range?.cells).toMatchObject(rows.flatMap((line, row) => line.map((value, column) =>
    ({ row, column, before: '', value: String(value), cell: 'ABC'[column] + (row + 1) }))))
  const bind = { action: 'bindRange', source, target, version: preview.range!.version } as const
  await expect(run(opened, { ...bind, target: { ...target, column: 1 } })).rejects.toThrow('重新预览')
  const bound = await run(opened, bind)
  expect(bound.changed).toBe(true)
  const fields = bound.inspection.fields
  expect(fields).toHaveLength(9)
  expect(Object.keys(bound.observed!).sort()).toEqual(fields.map(field => field.id).sort())
  expect(inspectOfficeFields(await fs.readFile(file)).fields).toEqual([])
  const undone = await office.moveHistory(bound.binding, 'undo')
  expect(inspectOfficeFields(await office.readWorking(undone.binding)).fields).toEqual([])
  const redone = await office.moveHistory(undone.binding, 'redo')
  const saved = await office.saveWorking(redone.binding)
  expect(inspectOfficeFields(await fs.readFile(file)).fields).toEqual(fields)
  const update = await applyOfficeContent(book.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: source.sheet, cell: 'C3', value: 24 }] })
  await fs.writeFile(workbook, update.bytes)
  const refresh = await run(saved, { action: 'refresh', liveOnly: true, observed: bound.observed })
  expect(refresh.changed).toBe(true)
  expect(refresh.inspection.fields.map(field => field.id)).toEqual(fields.map(field => field.id))
  const current = refresh.inspection.fields.at(-1)!.adoptedVersion
  expect(current).not.toBe(fields.at(-1)!.adoptedVersion)
  expect(refresh.inspection.fields.every(field => field.adoptedVersion === current)).toBe(true)
  const other = await applyOfficeContent(update.bytes, { format: 'xlsx', operation: 'edit',
    edits: [{ sheet: source.sheet, cell: 'D4', value: '其他安排' }] })
  await fs.writeFile(workbook, other.bytes)
  expect((await run(refresh.binding, { action: 'refresh', liveOnly: true, observed: refresh.observed })).changed).toBe(false)
  await office.saveWorking(refresh.binding)
  const doc = inspectOfficeContent(await fs.readFile(file), format)
  const table = doc.format === 'pptx' ? doc.slides[0].shapes.find(shape => shape.kind === 'table')!.cells
    : doc.format === 'docx' ? doc.tables[0] : undefined
  expect(table).toEqual([rows[0], ['甲班', '20', '18'], ['乙班', '40', '24']])
}, 30_000)

it('requires a fresh preview after an Excel save and preserves offsets across merged, blank and hidden cells', async () => {
  const { opened, target, workbook, run } = await fixture('docx')
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
    sheets: [{ name: source.sheet, rows: [['报名', null, '人数'], ['甲', 20, 18], ['乙', null, 0]] }] })
  await fs.writeFile(workbook, book.bytes)
  const preview = await run(opened, { action: 'previewRange', source, target })
  const edited = await applyOfficeContent(book.bytes, { format: 'xlsx', operation: 'edit', edits: [
    { type: 'mergeCells', sheet: source.sheet, range: 'A1:B1' }, { type: 'rowHidden', sheet: source.sheet, row: 2, hidden: true },
  ] })
  await fs.writeFile(workbook, edited.bytes)
  await expect(run(opened, { action: 'bindRange', source, target, version: preview.range!.version })).rejects.toThrow('重新预览')
  const next = await run(opened, { action: 'previewRange', source, target })
  expect(next.range?.cells.map(item => item.reason ?? item.value)).toEqual([
    'Excel 合并单元格', 'Excel 合并单元格', '人数',
    'Excel 已隐藏的行或列', 'Excel 已隐藏的行或列', 'Excel 已隐藏的行或列',
    '乙', 'Excel 空白单元格', '0',
  ])
  const bound = await run(opened, { action: 'bindRange', source, target, version: next.range!.version })
  expect(bound.inspection.fields).toMatchObject(['C1', 'A3', 'C3'].map(cell => ({ source: { cell } })))
  expect(bound.range?.cells.at(-1)).toMatchObject({ row: 2, column: 2, value: '0' })
}, 30_000)

it.each(['docx', 'pptx'] as const)('removes nine selected %s links in one undoable draft edit even after losing the source', async format => {
  const { office, opened, target, file, workbook, run } = await fixture(format)
  const book = await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: source.sheet, rows }] })
  await fs.writeFile(workbook, book.bytes)
  const preview = await run(opened, { action: 'previewRange', source, target })
  const bound = await run(opened, { action: 'bindRange', source, target, version: preview.range!.version })
  const fieldIds = bound.inspection.fields.map(f => f.id)
  expect(fieldIds).toHaveLength(9)
  const request = { action: 'unlinkMany', fieldIds } as const
  await fs.unlink(workbook)
  await expect(run(opened, request)).rejects.toThrow('草稿已更新')
  await expect(run(bound.binding, { ...request, fieldIds: [...fieldIds, 'gone'] })).rejects.toThrow('重新选择')
  const detached = await run(bound.binding, request)
  expect(detached.inspection.fields).toEqual([])
  expect(detached.inspection.paragraphs).toEqual(bound.inspection.paragraphs)
  expect((await office.history(detached.binding)).undoDepth).toBe(2)
  const undone = await office.moveHistory(detached.binding, 'undo')
  expect(inspectOfficeFields(await office.readWorking(undone.binding))).toEqual(bound.inspection)
  const redone = await office.moveHistory(undone.binding, 'redo')
  await office.saveWorking(redone.binding)
  expect(inspectOfficeFields(await fs.readFile(file))).toEqual(detached.inspection)
}, 30_000)
