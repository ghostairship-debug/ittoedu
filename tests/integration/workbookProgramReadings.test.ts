// @vitest-environment node
import { runInNewContext } from 'node:vm'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planEmbeddedWorkbookEdit, planWorkbookBinding, planWorkbookInsertion, planWorkbookLink, planWorkbookUnbinding } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resolveComponentPresentation, type ComponentInstance } from '../../src/shared/contracts/component-platform/project'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'

const driver = new CourseV10Driver(), sheet = '活动'
type Course = Extract<DocumentModel, { kind: 'course-v10' }>
function apply(model: Course, edits: ComponentEdit[]) {
  return driver.apply(model, captureComponentOperation(model.project, edits)) as Course
}

async function workbook(place: string, trial = false) {
  const book = new ExcelJS.Workbook(), table = book.addWorksheet(sheet)
  table.addRow(['集合地点', place, 4, { formula: 'C1*2', result: -1 }, '隐藏名单'])
  table.getColumn('E').hidden = true
  if (trial) table.getCell('C1').dataValidation = { type: 'whole', operator: 'between', formulae: [1, 5] }
  return new Uint8Array(await book.xlsx.writeBuffer())
}

async function example(trial = false) {
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  const blank: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const inserted = await planWorkbookInsertion(blank, page, { bytes: await workbook('北门', trial), range: 'A1:D2' }, run)
  const model = apply(blank, inserted.edits), view = inserted.instanceId
  for (const id of trial ? ['reader', 'slider'] : ['reader']) {
    model.project.instances[id] = { id, definitionId: WEB_DEFINITION.id, data: { html: '<main>集合</main>' },
      authoring: { programLink: { path: '活动.html', mode: 'live', paths: [], version: 'v1', adopted: 'v1' } } }
    model.project.instances[page].childIds!.push(id)
  }
  return { model, page, view }
}

function runtime(instance: ComponentInstance) {
  const html = (projectWorkbookRuntime(instance).data as { html: string }).html
  const script = /<script>(.*?)<\/script>/s.exec(html)![1]
  return runInNewContext(script + ';window.workbook.sheet("活动")', { window: {} })
}

it('reads a regular sheet without an integer input, recalculates formulas and keeps old HTML names after moving cells', async () => {
  const { model, view } = await example()
  const bind = (read: string[]) => planWorkbookBinding(model, view, 'reader', { sheet }, read, run)
  await expect(bind([])).rejects.toThrow('至少选择')
  await expect(bind(['E1'])).rejects.toThrow('隐藏')
  const linked = apply(model, await bind([' $b$1 ', 'C1', 'D1', 'B2']))
  const initial = runtime(linked.project.instances.reader)
  expect(initial.trial).toBeUndefined()
  expect([initial.cell('B1'), initial.cell('C1'), initial.cell('D1'), initial.cell('B2')]).toEqual(['北门', 4, 8, null])
  expect(() => initial.cell('A1')).toThrow('没有开放')
  const edited = await planEmbeddedWorkbookEdit(linked, view, { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet, name: '集合' }, { type: 'insertRows', sheet: '集合', index: 1, count: 1 },
    { sheet: '集合', cell: 'B2', value: '东门' }, { sheet: '集合', cell: 'C2', value: 5 },
  ] }, run)
  const reopened = driver.load(driver.serialize(apply(linked, edited.edits))) as Course
  const instance = reopened.project.instances.reader
  expect(instance.authoring?.workbookProgram).toMatchObject({ sheet: '集合', read: ['B2', 'C2', 'D2', 'B3'] })
  expect([runtime(instance).cell('B1'), runtime(instance).cell('D1')]).toEqual(['东门', 10])
  await expect(planWorkbookBinding(reopened, view, 'reader', { sheet: '集合' }, ['B2', 'B1'], run)).rejects.toThrow('原地址 B1')
  await expect(planEmbeddedWorkbookEdit(reopened, view, { format: 'xlsx', edits: [
    { type: 'deleteRows', sheet: '集合', index: 2, count: 1 },
  ] }, run)).rejects.toThrow('B2')
}, 20000)

it('refreshes readings and trials from one snapshot, freezes both on unlink and clears the snapshot on rebind', async () => {
  const { model, page, view } = await example(true)
  let current = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet }, ['B1'], run))
  current = apply(current, await planWorkbookBinding(current, view, 'slider', { sheet, input: 'C1', range: 'D1' }, [], run))
  let calls = 0
  current = apply(current, await planWorkbookLink(current, view, {
    action: 'link', mode: 'live', path: '活动.xlsx', bytes: await workbook('西门', true),
  }, request => { calls++; return run(request) }))
  expect(calls).toBe(1)
  const linked = current.project.instances.reader.authoring!.workbookProgram!
  expect(JSON.parse(linked.values)).toEqual({ name: sheet, cells: { B1: '西门' } })
  for (const id of ['reader', 'slider']) current = apply(current, planWorkbookUnbinding(current, view, id))
  current = apply(current, (await planEmbeddedWorkbookEdit(current, view, { format: 'xlsx',
    edits: [{ sheet, cell: 'B1', value: '南门' }] }, run)).edits)
  const saved = driver.load(driver.serialize(current)) as Course
  const { reader, slider } = saved.project.instances
  expect(reader.authoring?.programLink).toEqual(model.project.instances.reader.authoring?.programLink)
  expect(reader.authoring?.workbookProgram).toBeUndefined()
  expect(reader.data).toEqual(model.project.instances.reader.data)
  expect(runtime(reader).cell('B1')).toBe('西门')
  expect(runtime(slider).trial({ C1: 3 }).D1).toBe('6')
  saved.project.instances[page].container!.presentation = { states: [{ id: 'step', title: '本步', overrides: {
    reader: { authoring: { workbookProgram: { ...linked, values: '{"error":"旧数据"}' } }, data: { html: '<p>新文案</p>' } },
  } }] }
  expect(runtime(resolveComponentPresentation(saved.project, page, 'step').instances.reader).cell('B1')).toBe('西门')
  const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
  expect(JSON.stringify(payload)).toContain('西门')
  expect(JSON.stringify(payload)).not.toMatch(/workbookSnapshot|workbookProgram|隐藏名单|旧数据|活动.xlsx/)
  const rebound = apply(saved, await planWorkbookBinding(saved, view, 'reader', { sheet }, ['B1'], run))
  expect(rebound.project.instances.reader.authoring?.workbookSnapshot).toBeUndefined()
  expect(runtime(rebound.project.instances.reader).cell('B1')).toBe('南门')
}, 20000)
