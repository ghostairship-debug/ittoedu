// @vitest-environment node
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookBinding, planWorkbookInsertion,
  planWorkbookLink, WorkbookLinkConflict } from '../../src/core/course/embeddedWorkbook'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'

const driver = new CourseV10Driver(), path = '统计/报名明细.xlsx'
type Course = Extract<DocumentModel, {kind: 'course-v10'}>
function apply(model: Course, edits: ComponentEdit[]) {
  return driver.apply(model, captureComponentOperation(model.project, edits)) as Course
}

async function workbook(target: number, removeResult = false) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('实报')
  sheet.addRow([2, target, { formula: 'A1*2', result: -1 }])
  sheet.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 3] }
  if (!removeResult) sheet.getCell('D1').value = { formula: 'IF(C1>=B1,"成行","暂缓")', result: '旧' }
  return new Uint8Array(await book.xlsx.writeBuffer())
}

async function linked() {
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const bytes = await workbook(5)
  const first = await planWorkbookInsertion(model, page, { bytes, range: 'A1:B1' }, run)
  model = apply(model, first.edits)
  const view = first.instanceId, asset = embeddedSource(model, view).id
  const second = await planWorkbookInsertion(model, page, { assetId: asset, range: 'C1:D1' }, run)
  model = apply(model, second.edits)
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<main>试算</main>' } }
  model.project.instances[page].childIds!.push('reader')
  model = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet: '实报', input: 'A1', range: 'C1:D1' }, ['B1'], run))
  model = apply(model, await planWorkbookLink(model, view, { action: 'link', mode: 'live', bytes, path }, run))
  return { model, view, asset, other: second.instanceId }
}

it('updates one shared XLSX, both views and the program with one undo, keeps the adopted workbook after reopening and unlinking', async () => {
  const { model, view, asset, other } = await linked()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'one', model,
    binding: { kind: 'untitled', suggestedName: '春游.glx' } }, driver, { async append() {}, async save() { throw new Error('unused') } })
  const command = captureComponentOperation(model.project, await planWorkbookLink(model, other, { action: 'refresh', bytes: await workbook(4) }, run))
  const context = { documentId: 'doc', epoch: 'one', actor: 'human' as const }
  await expect(session.execute({ ...context, operationId: 'refresh', baseRevision: 0, mutation: { type: 'command', command } }))
    .resolves.toMatchObject({ status: 'applied' })
  const current = session.read()
  expect(current.undoDepth).toBe(1)
  const saved = driver.load(driver.serialize(current.model)) as Course
  const { assets, instances } = saved.project
  expect(assets[asset].workspaceLink).toEqual({ path, mode: 'live', version: assets[asset].workbookVersion })
  expect(instances[view].data).toMatchObject({ html: expect.stringContaining('data-cell="B1">4') })
  expect(instances[other].data).toMatchObject({ html: expect.stringContaining('成行') })
  const values = (m: Course) => JSON.parse(m.project.instances.reader.authoring!.workbookProgram!.values)
  expect(values(saved).columns.D1[2]).toBe('成行')
  expect(values(model).columns.D1[2]).toBe('暂缓')
  await session.execute({ ...context, operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  const undone = session.read().model as Course
  expect(values(undone).columns.D1[2]).toBe('暂缓')
  expect(undone.project.assets[asset].workspaceLink).toEqual(model.project.assets[asset].workspaceLink)
  const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
  expect(JSON.stringify(payload)).not.toMatch(/workspaceLink|报名明细|workbookVersion/)
  const detached = apply(saved, await planWorkbookLink(saved, view, { action: 'unlink' }, run))
  expect(detached.project.assets[asset].workspaceLink).toBeUndefined()
  expect(values(detached).columns.D1[2]).toBe('成行')
  const extracted = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(detached.resources.assets[asset]).buffer)
  expect(extracted.getWorksheet('实报')!.getCell('B1').value).toBe(4)
}, 30000)

it('preserves local edits and the last usable source across a conflict, missing formula, pin and independent copy', async () => {
  const { model, asset, view } = await linked()
  const mode = await planWorkbookLink(model, view, { action: 'mode', mode: 'manual' }, run)
  const manual = apply(model, mode)
  expect(manual.project.assets[asset].workspaceLink?.mode).toBe('manual')
  const broken = await workbook(4, true)
  await expect(planWorkbookLink(manual, view, { action: 'refresh', bytes: broken }, run)).rejects.toThrow('D1')
  const local = apply(manual, (await planEmbeddedWorkbookEdit(manual, view, { format: 'xlsx',
    edits: [{ sheet: '实报', cell: 'B1', value: 7 }] }, run)).edits)
  expect(local.project.assets[asset].workspaceLink?.version).toBe(manual.project.assets[asset].workbookVersion)
  const bytes = await workbook(3)
  await expect(planWorkbookLink(local, view, { action: 'refresh', bytes }, run)).rejects.toBeInstanceOf(WorkbookLinkConflict)
  const pin = await planWorkbookLink(local, view, { action: 'link', path: '新表.xlsx', mode: 'pinned', commit: 'abc', bytes, overwrite: true }, run)
  const pinned = apply(local, pin)
  expect(pinned.project.assets[asset].workspaceLink).toMatchObject({ mode: 'pinned', path: '新表.xlsx', commit: 'abc' })
  await expect(planWorkbookLink(pinned, view, { action: 'refresh', bytes: broken }, run)).rejects.toThrow('固定')
  const copy = await planWorkbookInsertion(pinned, pinned.project.rootIds[0], { bytes: pinned.resources.assets[asset] }, run)
  const copied = apply(pinned, copy.edits)
  expect(copied.project.assets[embeddedSource(copied, copy.instanceId).id].workspaceLink).toBeUndefined()
}, 30000)
