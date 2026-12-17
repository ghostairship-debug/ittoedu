// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import ExcelJS from 'exceljs'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planEmbeddedWorkbookEdit, planWorkbookBinding, planWorkbookInsertion, planWorkbookLink } from '../../src/core/course/embeddedWorkbook'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { saveIndependentCourseCopy } from '../../src/main/workbench/independentCourseCopy'

const selected = vi.hoisted(() => ({ path: '', profile: '' }))
vi.mock('electron', () => ({ app: { getPath: () => selected.profile },
  dialog: { showSaveDialog: async () => ({ canceled: !selected.path, filePath: selected.path }) } }))

it('saves the current workbook and its interactive program as an independent GLX without saving or rebinding the original', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'glx-independent-'))
  selected.profile = path.join(root, 'profile')
  const original = path.join(root, '原件.glx')
  try {
    const book = new ExcelJS.Workbook()
    const sheet = book.addWorksheet('实报')
    sheet.addRow([1, 3, { formula: 'A1*B1', result: 3 }])
    sheet.getCell('A1').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 2] }
    const bytes = new Uint8Array(await book.xlsx.writeBuffer())
    const driver = new CourseV10Driver(), project = createBlankCourseProjectV10()
    type Course = Extract<DocumentModel, { kind: 'course-v10' }>
    const page = project.rootIds[0]
    let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
    const apply = (edits: ComponentEdit[]) => { model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course }
    const first = await planWorkbookInsertion(model, page, { bytes, range: 'A1:C1' }, run)
    apply(first.edits)
    const id = first.instanceId, source = model.project.instances[id].authoring!.workbook!.assetId
    apply(await planWorkbookLink(model, id, { action: 'link', mode: 'live', path: '已移走.xlsx', bytes }, run))
    const second = await planWorkbookInsertion(model, page, { bytes }, run)
    apply(second.edits)
    apply(await planWorkbookLink(model, second.instanceId, { action: 'link', mode: 'pinned', path: '归档.xlsx', commit: 'abc', bytes }, run))
    model.project.instances.web = { id: 'web', definitionId: WEB_DEFINITION.id, data: { html: '<main>本期试算</main>' },
      authoring: { programLink: { mode: 'live', path: '资料/原件.htm', version: 'one', paths: ['资料/逻辑.js'], adopted: 'one' } } }
    model.project.instances[page].childIds!.push('web')
    apply(await planWorkbookBinding(model, id, 'web', { sheet: '实报', input: 'A1', range: 'C1' }, ['B1'], run))
    await fs.writeFile(original, driver.serialize(model))
    const host = new DocumentHostService(path.join(root, 'journal'))
    const { documentId, epoch, revision } = await host.internalAPI.open(original)
    const { edits } = await planEmbeddedWorkbookEdit(model, id, { format: 'xlsx', edits: [{ sheet: '实报', cell: 'B1', value: 7 }] }, run)
    const command = captureComponentOperation(model.project, edits)
    await expect(host.internalAPI.dispatch({ documentId, epoch, operationId: 'change', actor: 'human', baseRevision: revision,
      mutation: { type: 'command', command } })).resolves.toMatchObject({ status: 'applied' })
    const copy = () => saveIndependentCourseCopy({} as BrowserWindow, host.internalAPI, documentId, epoch)
    selected.path = original
    await expect(copy()).rejects.toMatchObject({ code: 'PROJECT_SAVE_TARGET_EXISTS' })
    selected.path = path.join(root, '独立')
    const saved = await copy()
    expect(saved).toEqual({ path: selected.path + '.glx', detached: 3 })
    const opened = driver.load(await fs.readFile(saved!.path)) as Course
    expect(Object.values(opened.project.assets).every(asset => !asset.workspaceLink)).toBe(true)
    expect(opened.project.instances.web.data).toEqual({ html: '<main>本期试算</main>' })
    expect(opened.project.instances.web.authoring?.programLink).toBeUndefined()
    const totals = (m: Course) => JSON.parse(m.project.instances.web.authoring!.workbookProgram!.values).columns.C1
    expect(totals(opened)).toEqual(['0', '7', '14'])
    const xlsx = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(opened.resources.assets[source]).buffer)
    expect(xlsx.getWorksheet('实报')!.getCell('B1').value).toBe(7)
    const initial = driver.load(await fs.readFile(original)) as Course
    expect(totals(initial)).toEqual(['0', '3', '6'])
    const live = await host.internalAPI.read(documentId)
    expect(live).toMatchObject({ epoch, dirty: true, undoDepth: 1, binding: { path: original } })
    expect((live.model as Course).project.assets[source].workspaceLink?.path).toBe('已移走.xlsx')
    expect((live.model as Course).project.instances.web.authoring?.programLink?.paths).toEqual(['资料/逻辑.js'])
  } finally {
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir())) throw new Error('测试副本超出临时目录')
    await fs.rm(root, { recursive: true, force: true })
  }
}, 30000)
