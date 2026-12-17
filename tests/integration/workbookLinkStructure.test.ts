// @vitest-environment node
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planOfficeField } from '../../src/core/course/embeddedOfficeFields'
import { embeddedSource, planWorkbookBinding, planWorkbookInsertion, planWorkbookLink } from '../../src/core/course/embeddedWorkbook'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { prepareWorkspaceLink } from '../../src/core/projectFiles/componentPlatform/workspaceOriginal'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { WorkbookStructureEdit } from '../../src/shared/workbench/workbookStructure'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const renderOffice: OfficeRenderer = async ({ inspection }) => inspection.format === 'docx' ? inspection.paragraphs[0].text : ''
const unused = async () => { throw new Error('unexpected document access') }

it('moves GLX readers once across saved workbook edits, even when the old sheet name and cell are reused', async () => {
  const path = '报名.xlsx', sheet = '报名', driver = new CourseV10Driver()
  const [initial, word] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: sheet, rows: [['班级', '计划', '实报'], ['甲', 28, 21], ['乙', 32, 25]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '乙班 25 人' }] }),
  ])
  const version = resourceContentSha256(initial.bytes)
  const project = createBlankCourseProjectV10(), page = project.rootIds[0]
  let model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  function apply(edits: ComponentEdit[]) {
    model = driver.apply(model, captureComponentOperation(model.project, edits)) as Course
  }
  const view = await planWorkbookInsertion(model, page, { bytes: initial.bytes, range: 'A3:C3',
    workspaceLink: { path, mode: 'manual', version } }, run)
  apply(view.edits)
  const instanceId = view.instanceId, assetId = embeddedSource(model, instanceId).id
  model.project.instances.reader = { id: 'reader', definitionId: WEB_DEFINITION.id, data: { html: '<p>实报</p>' } }
  model.project.instances[page].childIds!.push('reader')
  apply(await planWorkbookBinding(model, instanceId, 'reader', { sheet }, ['C3'], run))
  const notice = await embeddedOffice({ id: 'notice', format: 'docx', bytes: word.bytes })
  const doc = await planOfficeInsertion(model, page, {}, notice, renderOffice)
  apply(doc.edits)
  const office = { embeddedOffice, renderOffice }, wordId = embeddedOfficeSource(model, doc.instanceId).id
  apply(await planOfficeField(model, doc.instanceId, { type: 'bind', assetId, sheet, cell: 'C3',
    paragraphId: notice.fieldInfo!.paragraphs[0].id, start: 3, text: '25' }, notice.binding.fileVersion, version, run, office))

  const structure: WorkbookStructureEdit[] = [
    { type: 'insertRows', sheet, index: 2, count: 1 }, { type: 'sheetRename', sheet, name: '本期' }, { type: 'sheetAdd', name: sheet },
  ]
  const { bytes } = await applyOfficeContent(initial.bytes, { operation: 'edit', format: 'xlsx', edits: [
    ...structure, { sheet: '本期', cell: 'C4', value: 27 }, { sheet, cell: 'C3', value: 99 },
  ] })
  const saved = { bytes, version: resourceContentSha256(bytes), path, name: path }
  const plan = await prepareWorkspaceLink(model, { kind: 'asset', path, binding: { kind: 'asset', assetId },
    original: { kind: 'workbook', instanceId } }, { action: 'refresh' }, async request => {
    expect(request).toEqual({ action: 'read', path, workbookFrom: [version] })
    return { ...saved, workbookChanges: { [version]: structure } }
  }, { ...office, document: unused, apply: unused, source: unused,
    embeddedWorkbook: request => { expect(request.content).toBeUndefined(); return run(request) } })
  const identity = { documentId: 'spring', epoch: 'one' }
  const session = await DocumentSession.create({ ...identity, model, binding: { kind: 'untitled', suggestedName: '活动.glx' } },
    driver, { async append() {}, async save() { throw new Error('unused') } })
  await session.execute({ ...identity, actor: 'human', operationId: 'link', baseRevision: 0,
    mutation: { type: 'command', command: captureComponentOperation(model.project, plan.edits) } })
  const { assets, instances } = (session.read().model as Course).project
  expect(assets[assetId].workspaceLink?.version).toBe(saved.version)
  expect(instances[instanceId].authoring?.workbook).toMatchObject({ sheet: '本期', range: 'A4:C4' })
  expect(instances[instanceId].data).toMatchObject({ html: expect.stringContaining('data-cell="C4">27') })
  const reader = instances.reader.authoring!.workbookProgram!
  expect(reader).toMatchObject({ sheet: '本期', read: ['C4'], aliases: { C4: 'C3' } })
  expect(JSON.parse(reader.values)).toEqual({ name: '本期', originalName: sheet, cells: { C3: 27 } })
  expect(Object.values(assets[wordId].officeCells!)).toEqual([{ assetId, sheet: '本期', cell: 'C4' }])
  expect(instances[doc.instanceId].data).toMatchObject({ html: '乙班 27 人' })
  await session.execute({ ...identity, actor: 'human', operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  const restored = (session.read().model as Course).project
  expect(restored.assets[assetId].workspaceLink?.version).toBe(version)
  expect(restored.instances[instanceId].authoring?.workbook?.range).toBe('A3:C3')
  expect(restored.instances[doc.instanceId].data).toMatchObject({ html: '乙班 25 人' })
  expect(JSON.parse(restored.instances.reader.authoring!.workbookProgram!.values).cells).toEqual({ C3: 25 })

  const refresh = (changes: WorkbookStructureEdit[] | null) => planWorkbookLink(model, instanceId, {
    action: 'refresh', ...saved, workbookChanges: { [version]: changes },
  }, run, office)
  await expect(refresh(null)).rejects.toThrow('结构修改记录不完整')
  await expect(refresh([{ type: 'sheetDelete', sheet }, { type: 'sheetAdd', name: sheet }])).rejects.toThrow('C3')
  await expect(refresh([{ type: 'deleteRows', sheet, index: 3, count: 1 }])).rejects.toThrow('C3')
})
