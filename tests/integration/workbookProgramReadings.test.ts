// @vitest-environment node
import { runInNewContext } from 'node:vm'
import ExcelJS from 'exceljs'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planEmbeddedWorkbookEdit, planProgramWorkbook, planWorkbookBinding, planWorkbookInsertion, planWorkbookLink, planWorkbookUnbinding } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { linkedWorkbookCells, matchingWorkbookCells, workbookCellContext } from '../../src/renderer/course/programCellReadings'
import { selectedWorkbookSource } from '../../src/core/projectFiles/componentPlatform/projection'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resolveComponentPresentation, type ComponentInstance } from '../../src/shared/contracts/component-platform/project'
import type { DocumentModel } from '../../src/shared/workbench/document'
import { portableWorkbookHtml, projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'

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

function runtime(instance: ComponentInstance, name = sheet) {
  const html = (projectWorkbookRuntime(instance).data as { html: string }).html
  const script = /<script>(.*?)<\/script>/s.exec(html)![1]
  return runInNewContext(script + ';window.workbook.sheet(' + JSON.stringify(name) + ')', { window: {} })
}

it('detaches only the chosen workbook and refuses ambiguous sheet names before replacing readings', async () => {
  const { model, view } = await example()
  const one = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet }, ['B1'], run))
  const source = { name: '行程.xlsx', bytes: await workbook('码头') }
  await expect(planProgramWorkbook(one, source, 'reader', { sheet }, ['B1'], run, true)).rejects.toThrow('工作表名')
  const route = new ExcelJS.Workbook()
  route.addWorksheet('路线').getCell('B1').value = '码头'
  source.bytes = new Uint8Array(await route.xlsx.writeBuffer())
  const both = apply(one, await planProgramWorkbook(one, source, 'reader', { sheet: '路线' }, ['B1'], run, true))
  const second = { assetId: both.project.instances.reader.authoring!.workbookProgram!.others![0].assetId }
  const detached = apply(both, planWorkbookUnbinding(both, view, 'reader'))
  const edited = await planEmbeddedWorkbookEdit(detached, second, { format: 'xlsx', edits: [{ sheet: '路线', cell: 'B1', value: '书亭' }] }, run)
  const current = apply(detached, edited.edits)
  expect(runtime(current.project.instances.reader, '路线').cell('B1')).toBe('书亭')
  expect(runtime(current.project.instances.reader).cell('B1')).toBe('北门')
  expect(matchingWorkbookCells(current.project, current.project.instances.reader, '北门')).toEqual([])
  const frozen = apply(current, planWorkbookUnbinding(current, second, 'reader'))
  expect(frozen.project.instances.reader.authoring?.workbookProgram).toBeUndefined()
  expect(runtime(frozen.project.instances.reader).cell('B1')).toBe('北门')
  expect(runtime(frozen.project.instances.reader, '路线').cell('B1')).toBe('书亭')
})

it('keeps standalone readings usable, then supersedes the exported snapshot when relinked to a different range', () => {
  const markup = '<!doctype html><!-- <head> --><html><head><meta charset="utf-8"><title>活动</title></head><body>演示</body></html>'
  const original = JSON.stringify({ name: sheet, cells: { B1: '北门</script>', C1: 4 },
    input: 'C1', minimum: 3, maximum: 4, original: 4, columns: { D1: ['6', '8'] } })
  const { html, notice } = portableWorkbookHtml(markup, original)
  expect(html.indexOf('charset=')).toBeLessThan(html.indexOf('<script'))
  expect(notice).toContain('快照')
  const source = /<script [^>]*>(.*?)<\/script>/s.exec(html)![1]
  const reader = runInNewContext(source + ';window.workbook.sheet("活动")', { window: {} })
  expect(reader.cell('B1')).toBe('北门</script>')
  expect(reader.trial({ C1: 3 }).D1).toBe('6')
  const values = JSON.stringify({ name: sheet, cells: { C1: 9 } })
  const current = { id: 'page', definitionId: WEB_DEFINITION.id, data: { html },
    authoring: { workbookProgram: { assetId: 'book', sheet, read: ['C1'], values } } }
  expect(runtime(current).cell('C1')).toBe(9)
  expect(JSON.stringify(projectWorkbookRuntime(current).data)).not.toContain('北门')
  expect(portableWorkbookHtml(html, values).html).not.toContain('北门')
  expect(portableWorkbookHtml(html, '{"error":"已删除"}').html).toBe(markup)
})

it('shows visible edge text at current coordinates only in the local matching-cell inspector', () => {
  const cells = [{ cell: 'A2', value: '晨场' }, { cell: 'B1', value: '余座' }, { cell: 'C1', value: '票价' }]
  const describe = workbookCellContext([{ name: sheet, cells }, { name: '后台', state: 'hidden', cells },
    { name: '另表', hiddenRows: [2], hiddenColumns: [{ min: 2, max: 2 }], mergedRanges: ['C1:D1'], cells }])
  expect(describe({ sheet, cell: 'B2' })).toBe('A2 晨场 · B1 余座')
  expect(describe({ sheet, cell: 'C2' })).toBe('A2 晨场 · C1 票价')
  expect(describe({ sheet, cell: 'C1' })).toBe('')
  expect(describe({ sheet: '后台', cell: 'B2' })).toBe('')
  expect(describe({ sheet: '另表', cell: 'B2' })).toBe('')
  expect(describe({ sheet: '另表', cell: 'C2' })).toBe('')
})

it('keeps two visible sheets of one workbook separate across a rename, row insertion and offline export', async () => {
  const { model, page } = await example()
  const book = new ExcelJS.Workbook()
  book.addWorksheet(sheet).getCell('B2').value = 52
  const hall = book.addWorksheet('Hall West')
  hall.getCell('B2').value = 106
  hall.getCell('D2').value = '内部数据'
  hall.getColumn('D').hidden = true
  const inserted = await planWorkbookInsertion(model, page, { bytes: new Uint8Array(await book.xlsx.writeBuffer()) }, run)
  const prepared = apply(model, inserted.edits)
  const bind = (refs: string[]) => planWorkbookBinding(prepared, inserted.instanceId, 'reader', { sheet }, refs, run)
  await expect(bind(['B2', "'Hall West'!D2"])).rejects.toThrow('隐藏')
  const otherOnly = apply(prepared, await bind(["'Hall West'!B2"]))
  const rename = await planEmbeddedWorkbookEdit(otherOnly, inserted.instanceId, { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet, name: '集合' },
  ] }, run)
  const renamed = apply(otherOnly, rename.edits).project.instances.reader!.authoring!.workbookProgram!
  expect(renamed.sheet).toBe('集合')
  expect(renamed.sheetAlias).toBe(sheet)
  const other = portableWorkbookHtml('<output></output>', renamed.values).html
  const otherScript = /<script [^>]*>(.*?)<\/script>/s.exec(other)![1]
  expect(runInNewContext(otherScript + ';window.workbook.sheet("Hall West").cell("B2")', { window: {} })).toBe(106)
  const linked = apply(prepared, await bind(['B2', "'Hall West'!$b$2"]))
  const shifted = await planEmbeddedWorkbookEdit(linked, inserted.instanceId, { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet: 'Hall West', name: '展厅' }, { type: 'insertRows', sheet: '展厅', index: 2, count: 1 },
    { sheet: '展厅', cell: 'B2', value: 11 }, { sheet: '展厅', cell: 'B3', value: 108 },
    { sheet, cell: 'B2', value: 53 },
  ] }, run)
  const reopened = driver.load(driver.serialize(apply(linked, shifted.edits))) as Course
  const link = reopened.project.instances.reader!.authoring!.workbookProgram!
  expect(link.read).toEqual(['B2', '展厅!B3'])
  const sources = linkedWorkbookCells(reopened.project, reopened.project.instances.reader)
  expect(sources.map(cell => [cell.address, cell.value])).toEqual([['活动!B2', 53], ['展厅!B3', 108]])
  const hits = (text: string) => matchingWorkbookCells(reopened.project, reopened.project.instances.reader, text)
  expect(hits('合计 108 人').map(item => item.current)).toEqual([{ sheet: '展厅', cell: 'B3' }])
  expect(hits('合计 1080 人，53.5 人')).toEqual([])
  expect(hits('53 / 108').map(item => item.address).sort()).toEqual(['展厅!B3', '活动!B2'])
  const { html } = portableWorkbookHtml('<output></output>', link.values)
  const source = /<script [^>]*>(.*?)<\/script>/s.exec(html)![1]
  const api = runInNewContext(source + ';window.workbook', { window: {} })
  expect(api.sheet('活动').cell('B2')).toBe(53)
  expect(api.sheet('Hall West').cell('B2')).toBe(108)
  expect(() => api.sheet('Hall West').cell('D2')).toThrow('没有开放')
  expect(html).not.toContain('内部数据')
})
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
  const selected = selectedWorkbookSource(reopened, 'reader')
  expect(selected).toMatchObject({ sheet: '集合', sheetAlias: '活动', program: expect.stringMatching(/\.content\.html$/),
    path: selectedWorkbookSource(reopened, view)!.path, read: ['B2', 'C2', 'D2', 'B3'], aliases: { B2: 'B1' } })
  expect(JSON.stringify(selected)).not.toMatch(/东门|隐藏名单/)
  expect([runtime(instance).cell('B1'), runtime(instance).cell('D1')]).toEqual(['东门', 10])
  await expect(planWorkbookBinding(reopened, view, 'reader', { sheet: '集合' }, ['B2', 'B1'], run)).rejects.toThrow('原地址 B1')
  await expect(planEmbeddedWorkbookEdit(reopened, view, { format: 'xlsx', edits: [
    { type: 'deleteRows', sheet: '集合', index: 2, count: 1 },
  ] }, run)).rejects.toThrow('B2')
}, 20000)

it('keeps independent trials alive and marks only unavailable readings with their last known result and time', async () => {
  const { model, view } = await example(true)
  let current = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet }, ['C1', 'D1', 'B2'], run))
  current = apply(current, await planWorkbookBinding(current, view, 'slider', { sheet, input: 'C1', range: 'D1' }, [], run))
  const binding = (id: string) => current.project.instances[id].authoring!.workbookProgram!
  const at = binding('reader').calculatedAt?.D1
  expect(at).toMatch(/^\d{4}-/)
  const trialAt = binding('slider').calculatedAt?.trial
  async function update(cell: string, formula: string) {
    const plan = await planEmbeddedWorkbookEdit(current, view, { format: 'xlsx', edits: [{ sheet, cell, value: { formula } }] }, run)
    current = driver.load(driver.serialize(apply(current, plan.edits))) as Course
    return plan.snapshot
  }
  await update('K3', 'CELL("contents",C1)')
  expect(runtime(current.project.instances.reader).cell('D1')).toBe(8)
  expect(runtime(current.project.instances.reader).cell('B2')).toBeNull()
  expect(runtime(current.project.instances.slider).trial({ C1: 3 }).D1).toBe('6')
  expect(binding('reader').calculatedAt?.D1).toBe(at)
  expect(binding('slider').calculatedAt?.trial).toBe(trialAt)
  const external = "'[1]Other sheet'!B3-C1"
  const failed = await update('D1', external)
  expect(failed.inspection.sheets[0].cells.find(cell => cell.cell === 'D1')).toMatchObject({ value: null, formula: external })
  expect(failed.diagnostics?.some(item => item.code === 'formula-reference-not-supported')).toBe(true)
  const report = JSON.parse(binding('reader').values)
  expect(report).toMatchObject({ pending: { D1: 8 }, cells: { C1: 4, B2: null } })
  expect(report.cells).not.toHaveProperty('D1')
  expect(report.error).toContain(at)
  const slider = JSON.parse(binding('slider').values)
  expect(slider).not.toHaveProperty('columns')
  expect(slider.lastTrial.columns.D1[3]).toBe('8')
  expect(slider.error).toContain(trialAt)
  expect(projectWorkbookRuntime(current.project.instances.slider).data).toMatchObject({ html: expect.stringContaining('试算待更新') })
  expect(current.project.instances.slider.data).toEqual(model.project.instances.slider.data)
  const { payload } = await buildPublishedCourseV4({ project: current.project, assetBytes: current.resources.assets })
  const published = JSON.stringify(payload)
  expect(published).toContain('上次结果 8')
  expect(published).toContain(at)
  expect(published).toContain('历史结果不代表当前判断')
  expect(published).not.toMatch(/隐藏名单|lastTrial|window\.workbook/)
  await update('D1', 'C1*3')
  expect(runtime(current.project.instances.reader).cell('D1')).toBe(12)
  expect(runtime(current.project.instances.slider).trial({ C1: 3 }).D1).toBe('9')
  expect(binding('reader').calculatedAt?.D1).not.toBe(at)
}, 30000)

it('preserves a moved address and old value without making up time for a legacy reading', async () => {
  const { model, view } = await example()
  let current = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet }, ['D1'], run))
  delete current.project.instances.reader.authoring!.workbookProgram!.calculatedAt
  current = apply(current, (await planEmbeddedWorkbookEdit(current, view, { format: 'xlsx', edits: [
    { type: 'insertRows', sheet, index: 1, count: 1 }, { sheet, cell: 'D2', value: { formula: '[1]Quota!A2' } },
  ] }, run)).edits)
  current = apply(current, (await planEmbeddedWorkbookEdit(current, view, { format: 'xlsx', edits: [
    { sheet, cell: 'B2', value: '南门' },
  ] }, run)).edits)
  const link = current.project.instances.reader.authoring!.workbookProgram!
  const { notice } = portableWorkbookHtml('<main>原文</main>', link.values)
  expect(notice).toMatch(/活动!D2（网页 活动!D1）\s*待更新/)
  expect(notice).toContain('上次结果 8，上次时间未记录')
  expect(link.calculatedAt).toBeUndefined()
}, 15000)

it('refreshes readings and trials from one snapshot, freezes both on unlink and clears the snapshot on rebind', async () => {
  const { model, page, view } = await example(true)
  let current = apply(model, await planWorkbookBinding(model, view, 'reader', { sheet }, ['B1'], run))
  current = apply(current, await planWorkbookBinding(current, view, 'slider', { sheet, input: 'C1', range: 'D1' }, [], run))
  const incoming = await workbook('西门', true)
  const previous = current.resources.assets[current.project.instances[view].authoring!.workbook!.assetId]
  const reads: string[] = []
  current = apply(current, await planWorkbookLink(current, view, {
    action: 'link', mode: 'live', path: '活动.xlsx', bytes: incoming,
  }, request => {
    // The old sheet is needed to check for moved labels. Only the new
    // calculation supplies both the ordinary reading and the trial.
    reads.push(request.bytes === incoming && request.selection ? 'incoming + trial'
      : request.bytes === previous && !request.selection ? 'prior labels' : 'unexpected')
    return run(request)
  }))
  expect(reads).toEqual(['incoming + trial', 'prior labels'])
  const linked = current.project.instances.reader.authoring!.workbookProgram!
  expect(JSON.parse(linked.values)).toEqual({ name: sheet, cells: { B1: '西门' } })
  for (const id of ['reader', 'slider']) current = apply(current, planWorkbookUnbinding(current, view, id))
  current = apply(current, (await planEmbeddedWorkbookEdit(current, view, { format: 'xlsx',
    edits: [{ sheet, cell: 'B1', value: '南门' }] }, run)).edits)
  const saved = driver.load(driver.serialize(current)) as Course
  const { reader, slider } = saved.project.instances
  expect(reader.authoring?.programLink).toEqual(model.project.instances.reader.authoring?.programLink)
  expect(reader.authoring?.workbookProgram).toBeUndefined()
  expect(selectedWorkbookSource(saved, 'reader')).toBeUndefined()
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
