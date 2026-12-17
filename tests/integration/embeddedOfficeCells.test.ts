// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planOfficeField } from '../../src/core/course/embeddedOfficeFields'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { embeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbook'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const renderOffice: OfficeRenderer = async ({ inspection }, view) => {
  if (inspection.format === 'docx' && view.format === 'docx')
    return inspection.paragraphs.slice((view.start ?? 1) - 1, view.end).map(p => p.text).join('\n')
  if (inspection.format === 'pptx' && view.format === 'pptx')
    return inspection.slides.find(slide => slide.part === view.slidePart)!.shapes.map(shape => shape.text).join('\n')
  throw new Error('原件与视图格式不一致')
}
const office = { embeddedOffice, renderOffice }
function apply(model: Course, edits: ComponentEdit[]) {
  return driver.apply(model, captureComponentOperation(model.project, edits)) as Course
}

it('shares an internal formula across Word and PPT after converting an external field, moving the source, undoing and detaching', async () => {
  const [book, notice, deck] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create',
      sheets: [{ name: '报名', rows: [[18, 23, { formula: 'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
      { type: 'paragraph', text: '去年 40 人，今年 40 人。' }, { type: 'paragraph', text: '仅见全文' },
    ] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '合计 40 人' }] }),
  ])
  const title = inspectOfficeFields(deck.bytes).paragraphs.find(p => p.text.includes('合计 40 人'))!
  const external = applyOfficeFields(deck.bytes, { type: 'bind', paragraphId: title.id, start: title.text.indexOf('40'),
    text: '40', source: { mode: 'live', path: '去年.xlsx', sheet: '去年', cell: 'D2' }, value: '40' })
  const [word, ppt] = await Promise.all([
    embeddedOffice({ id: 'word', format: 'docx', bytes: notice.bytes }),
    embeddedOffice({ id: 'ppt', format: 'pptx', bytes: external.bytes }),
  ])
  let model: Course = { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const page = model.project.rootIds[0]
  const sheet = await planWorkbookInsertion(model, page, { bytes: book.bytes, range: 'A1:C1' }, embeddedWorkbook)
  model = apply(model, sheet.edits)
  const full = await planOfficeInsertion(model, page, {}, word, renderOffice)
  model = apply(model, full.edits)
  const wordId = embeddedOfficeSource(model, full.instanceId).id
  const crop = await planOfficeInsertion(model, page, { assetId: wordId, range: { format: 'docx', start: 1, end: 1 } }, word, renderOffice)
  model = apply(model, crop.edits)
  const slides = await planOfficeInsertion(model, page, {}, ppt, renderOffice)
  model = apply(model, slides.edits)
  const pptId = embeddedOfficeSource(model, slides.instanceId).id
  const ref = { assetId: embeddedSource(model, sheet.instanceId).id, sheet: '报名', cell: 'C1' }
  const version = model.project.assets[ref.assetId].workbookVersion!
  const paragraph = word.fieldInfo!.paragraphs[0]
  model = apply(model, await planOfficeField(model, crop.instanceId, { ...ref, type: 'bind', paragraphId: paragraph.id,
    start: paragraph.text.lastIndexOf('40'), text: '40' }, word.binding.fileVersion, version, embeddedWorkbook, office))
  const prior = ppt.fieldInfo!.fields[0]
  expect(prior.source?.path).toBe('去年.xlsx')
  model = apply(model, await planOfficeField(model, slides.instanceId, { ...ref, type: 'relink', id: prior.id },
    ppt.binding.fileVersion, version, embeddedWorkbook, office))

  const inspect = (m: Course, instanceId: string) => {
    const { version, ...source } = embeddedOfficeSource(m, instanceId)
    return embeddedOffice({ ...source, expectedVersion: version })
  }
  function check(m: Course, total: number, address: typeof ref) {
    const { assets, instances } = m.project
    for (const id of [wordId, pptId]) expect(Object.values(assets[id].officeCells!)).toEqual([address])
    expect(instances[full.instanceId].data).toMatchObject({ html: `去年 40 人，今年 ${total} 人。\n仅见全文` })
    expect(instances[crop.instanceId].data).toMatchObject({ html: `去年 40 人，今年 ${total} 人。` })
    expect(instances[slides.instanceId].data).toMatchObject({ html: expect.stringContaining(`合计 ${total} 人`) })
  }
  check(model, 41, ref)
  const revision = await planEmbeddedWorkbookEdit(model, sheet.instanceId, { format: 'xlsx', edits: [
    { type: 'sheetRename', sheet: '报名', name: '本期' },
    { type: 'insertRows', sheet: '本期', index: 1, count: 1 },
    { type: 'insertColumns', sheet: '本期', index: 1, count: 1 },
    { sheet: '本期', cell: 'C2', value: 27 },
  ] }, embeddedWorkbook, version, office)
  const identity = { documentId: 'field', epoch: 'initial' }
  const session = await DocumentSession.create({ ...identity, model, binding: { kind: 'untitled', suggestedName: '春游.glx' } },
    driver, { async append() {}, async save() { throw new Error('unused') } })
  await expect(session.execute({ ...identity, actor: 'human', operationId: 'edit', baseRevision: 0,
    mutation: { type: 'command', command: captureComponentOperation(model.project, revision.edits) } })).resolves.toMatchObject({ status: 'applied' })
  expect(session.read().undoDepth).toBe(1)
  const saved = driver.load(driver.serialize(session.read().model)) as Course
  check(saved, 45, { ...ref, sheet: '本期', cell: 'D2' })
  await session.execute({ ...identity, actor: 'human', operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  check(session.read().model as Course, 41, ref)
  const [newWord, newPpt] = await Promise.all([inspect(saved, full.instanceId), inspect(saved, slides.instanceId)])
  for (const doc of [newWord, newPpt]) {
    expect(doc.fieldInfo!.fields).toMatchObject([{ value: '45', conflict: false }])
    expect(doc.fieldInfo!.fields[0].source).toBeUndefined()
  }

  const savedVersion = saved.project.assets[ref.assetId].workbookVersion!
  const detached = apply(saved, await planOfficeField(saved, full.instanceId,
    { type: 'unlink', id: newWord.fieldInfo!.fields[0].id }, newWord.binding.fileVersion, savedVersion, embeddedWorkbook, office))
  expect(detached.project.assets[wordId].officeCells).toBeUndefined()
  const after = apply(detached, (await planEmbeddedWorkbookEdit(detached, sheet.instanceId, {
    format: 'xlsx', edits: [{ sheet: '本期', cell: 'C2', value: 28 }],
  }, embeddedWorkbook, savedVersion, office)).edits)
  expect(after.project.instances[crop.instanceId].data).toMatchObject({ html: '去年 40 人，今年 45 人。' })
  expect(after.project.instances[slides.instanceId].data).toMatchObject({ html: expect.stringContaining('合计 46 人') })
}, 60000)
