// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookInsertion, planWorkbookLink,
  WorkbookLinkConflict, type WorkbookLinkInput } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { readGlxWorkbook, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { SheetEdit } from '../../src/shared/workbench/xlsxProductivity'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver(), sheet = '报名', path = '活动/原始统计.glx'
const blank = (): Course => ({ kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } })
const apply = (model: Course, edits: ComponentEdit[]) => driver.apply(model, captureComponentOperation(model.project, edits)) as Course
const edit = async (model: Course, id: string, ...edits: SheetEdit[]) =>
  apply(model, (await planEmbeddedWorkbookEdit(model, id, { format: 'xlsx', edits }, run)).edits)

it('follows a specific saved workbook across branches, pins an older revision and keeps an independent copy', async () => {
  const source = blank(), target = blank()
  const bytes = await createXlsx({ operation: 'create', format: 'xlsx',
    sheets: [{ name: sheet, rows: [['班级', '预计', '实报'], ['甲', 30, 21], ['乙', 32, 25]] }] })
  const first = await planWorkbookInsertion(source, source.project.rootIds[0], { bytes, name: '实报.xlsx' }, run)
  const insert = { type: 'insertRows', sheet, index: 2, count: 1 } as const
  const base = await edit(apply(source, first.edits), first.instanceId, insert, { type: 'sheetRename', sheet, name: sheet })
  const initial = driver.serialize(base), [embedded] = workspaceEmbeddedWorkbooks(initial)
  const book = readGlxWorkbook(initial, embedded)
  expect(book.workbookMoves).toEqual([insert])
  const options = { ...book, range: 'C4' }
  const table = await planWorkbookInsertion(target, target.project.rootIds[0], { ...options,
    workspaceLink: { path, mode: 'live', version: book.version, embedded } }, run)
  let current = apply(target, table.edits)
  const id = table.instanceId, assetId = embeddedSource(current, id).id
  const copy = await planWorkbookInsertion(current, current.project.rootIds[0], options, run)
  current = apply(current, copy.edits)
  const independent = embeddedSource(current, copy.instanceId).id
  const asset = () => current.project.assets[assetId]
  const update = async (input: WorkbookLinkInput) => {
    current = apply(current, await planWorkbookLink(current, id, input, request => {
      expect(request.content).toBeUndefined()
      return run(request)
    }))
  }
  const check = (cell: string, value: number, name = sheet) => {
    const view = current.project.instances[id]
    expect(view.authoring?.workbook).toMatchObject({ sheet: name, range: cell })
    expect(view.data).toMatchObject({ html: expect.stringContaining('data-cell="' + cell + '">' + value) })
  }
  const changed = await edit(base, first.instanceId,
    { type: 'insertColumns', sheet, index: 2, count: 1 }, { type: 'sheetRename', sheet, name: '本期' },
    { sheet: '本期', cell: 'D4', value: 27 })
  const newer = readGlxWorkbook(driver.serialize(changed), embedded)
  expect(newer.workbookMoves).toHaveLength(3)
  await update({ action: 'refresh', ...newer })
  current = driver.load(driver.serialize(current)) as Course
  check('D4', 27, '本期')
  expect(current.project.assets[independent].workspaceLink).toBeUndefined()
  expect(current.project.instances[copy.instanceId].data).toMatchObject({ html: expect.stringContaining('data-cell="C4">25') })
  await update({ action: 'link', path, embedded, mode: 'pinned', commit: 'a'.repeat(40), ...book })
  check('C4', 25)
  await expect(update({ action: 'refresh', ...newer })).rejects.toThrow('固定')
  await update({ action: 'link', path, embedded, mode: 'live', ...newer })
  check('D4', 27, '本期')
  // The author went back to the base and saved a different edit.
  const branch = await edit(base, first.instanceId, { ...insert, count: 2 }, { sheet, cell: 'C6', value: 31 })
  const incoming = readGlxWorkbook(driver.serialize(branch), embedded)
  await update({ action: 'refresh', ...incoming })
  check('C6', 31)
  expect(asset().workspaceLink?.workbookBase?.moves).toEqual(incoming.workbookMoves)
  current = await edit(current, id, insert)
  await expect(update({ action: 'refresh', ...newer })).rejects.toBeInstanceOf(WorkbookLinkConflict)
  check('C7', 31)
  await update({ action: 'refresh', ...newer, overwrite: true })
  check('D4', 27, '本期')

  // Two distinct assets can share the exact XLSX zip entry, but not its history.
  const sibling = await planWorkbookInsertion(changed, changed.project.rootIds[0], { bytes: newer.bytes, name: embedded.name }, run)
  const archive = driver.serialize(apply(changed, sibling.edits))
  const other = workspaceEmbeddedWorkbooks(archive).find(item => item.assetId !== embedded.assetId)!
  const ownMoves = asset().workbookMoves
  await update({ action: 'link', path, embedded: other, mode: 'live', ...readGlxWorkbook(archive, other) })
  check('D4', 27, '本期')
  expect(asset().workbookMoves).toEqual(ownMoves)
  await update({ action: 'mode', mode: 'manual' })
  await update({ action: 'relocate', from: path, to: '迁移后.glx' })
  expect(asset().workspaceLink).toEqual({ path: '迁移后.glx', mode: 'manual', embedded: other, version: newer.version,
    workbookBase: { moves: [], localCount: ownMoves!.length } })
  await update({ action: 'unlink' })
  expect(asset().workspaceLink).toBeUndefined()
  check('D4', 27, '本期')
})
