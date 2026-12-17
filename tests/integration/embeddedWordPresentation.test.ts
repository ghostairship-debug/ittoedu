// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeInsertion, planOfficeLink, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planOfficeField, type OfficeFieldChange } from '../../src/core/course/embeddedOfficeFields'
import { embeddedSource, planEmbeddedWorkbookEdit, planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook as embeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
function apply(model: Course, edits: ComponentEdit[]) {
  return driver.apply(model, captureComponentOperation(model.project, edits)) as Course
}
function display(model: Course, view: string) {
  return (model.project.instances[view].data as { html: string }).html
}
const renderOffice: OfficeRenderer = async ({ inspection }) => {
  if (inspection.format === 'docx') return inspection.paragraphs.map(p => p.text).join('\n')
  if (inspection.format === 'pptx') return inspection.slides[0].shapes.map(s => s.text).join('\n')
  throw new Error('Unexpected document')
}
const office = { embeddedOffice, renderOffice }

async function fixture() {
  const [book, notice, deck] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '报名', rows: [[18, 23, { formula: 'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '已有 41 人报名。' },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: '旧标题', body: ['原文', '合计 40 人'] }] }),
  ])
  const word = applyOfficeFields(notice.bytes, { type: 'bind', paragraphId: 'p1', start: 3, text: '41',
    source: { path: '报名.xlsx', mode: 'live', sheet: '报名', cell: 'C1' }, value: '41' })
  const anchor = word.inspection.fields[0].id
  const title = inspectOfficeFields(deck.bytes).paragraphs.find(p => p.text === '旧标题')!
  const ppt = applyOfficeFields(deck.bytes, { type: 'bind', paragraphId: title.id, start: 0, text: '旧标题', value: '旧标题',
    source: { kind: 'docx', path: '通知.docx', target: { kind: 'title' }, mode: 'live' } })
  const [summary, slides] = await Promise.all([
    embeddedOffice({ id: 'word', format: 'docx', bytes: word.bytes }),
    embeddedOffice({ id: 'ppt', format: 'pptx', bytes: ppt.bytes }),
  ])
  let model: Course = { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const page = model.project.rootIds[0]
  // Place the presentation before its sources. Serialized asset order is not dependency order.
  const first = await planOfficeInsertion(model, page, {}, slides, renderOffice)
  model = apply(model, first.edits)
  const pptView = first.instanceId, pptId = embeddedOfficeSource(model, pptView).id
  const second = await planOfficeInsertion(model, page, { assetId: pptId }, slides, renderOffice)
  model = apply(model, second.edits)
  const placed = await planOfficeInsertion(model, page, {}, summary, renderOffice)
  model = apply(model, placed.edits)
  const wordView = placed.instanceId, wordId = embeddedOfficeSource(model, wordView).id
  const sheet = await planWorkbookInsertion(model, page, { bytes: book.bytes, range: 'A1:C1' }, embeddedWorkbook)
  model = apply(model, sheet.edits)
  const bookView = sheet.instanceId, bookId = embeddedSource(model, bookView).id
  const cell = { assetId: bookId, sheet: '报名', cell: 'C1' }
  const bind = async (view: string, input: Exclude<OfficeFieldChange, { type: 'unlink' }>) => {
    const asset = model.project.assets[input.assetId]
    model = apply(model, await planOfficeField(model, view, input, embeddedOfficeSource(model, view).version,
      asset.workbookVersion ?? asset.officeVersion, asset.workbookVersion ? embeddedWorkbook : undefined, office))
  }
  await bind(wordView, { type: 'relink', id: anchor, ...cell })
  await bind(pptView, { type: 'relinkWord', assetId: wordId, target: { kind: 'title' }, id: ppt.inspection.fields[0].id })
  const line = (text: string) => slides.fieldInfo!.paragraphs.find(p => p.text.includes(text))!.id
  await bind(pptView, { type: 'bindWord', assetId: wordId, target: { kind: 'field', id: anchor },
    paragraphId: line('原文'), start: 0, text: '原文' })
  await bind(pptView, { type: 'bind', ...cell, paragraphId: line('合计'), start: 3, text: '40' })
  return { model, wordView, wordId, pptView, otherView: second.instanceId, pptId, bookView, anchor }
}

it('updates direct and indirect readings once, even after the Word placement is removed, and undoes the whole change', async () => {
  const { model, wordView, wordId, pptView, otherView, pptId, bookView } = await fixture()
  const initial = apply(model, [{ type: 'instance.remove', instanceId: wordView }])
  const revision = await planEmbeddedWorkbookEdit(initial, bookView,
    { format: 'xlsx', edits: [{ sheet: '报名', cell: 'B1', value: 27 }] }, embeddedWorkbook, undefined, office)
  expect(revision.edits.filter(edit => edit.type === 'asset.replace' && edit.asset.id === pptId)).toHaveLength(1)
  const identity = { documentId: 'linked', epoch: 'start' }
  const session = await DocumentSession.create({ ...identity, model: initial, binding: { kind: 'untitled', suggestedName: '汇报.glx' } },
    driver, { async append() {}, async save() { throw new Error('unused') } })
  await session.execute({ ...identity, actor: 'human', operationId: 'change', baseRevision: 0,
    mutation: { type: 'command', command: captureComponentOperation(initial.project, revision.edits) } })
  expect(session.read().undoDepth).toBe(1)
  const saved = driver.load(driver.serialize(session.read().model)) as Course
  const word = await embeddedOffice({ id: wordId, format: 'docx', bytes: saved.resources.assets[wordId] })
  expect(word.fieldInfo!.paragraphs[1].text).toBe('已有 45 人报名。')
  expect(inspectOfficeFields(saved.resources.assets[pptId]).fields).toEqual([])
  for (const view of [pptView, otherView]) {
    expect(display(saved, view)).toContain('已有 45 人报名。')
    expect(display(saved, view)).toContain('合计 45 人')
  }
  await session.execute({ ...identity, actor: 'human', operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  expect(display(session.read().model as Course, pptView)).toContain('已有 41 人报名。')
})

it('propagates Word edits and replacement, preserves a hand-edited title and keeps the sentence if its anchor disappears', async () => {
  const { model, wordView, pptView } = await fixture()
  const messages: string[] = []
  const notice = (message: string) => messages.push(message)
  const edit = async (current: Course, view: string, content: OfficeEditContent) => {
    const { version, ...source } = embeddedOfficeSource(current, view)
    const next = await embeddedOffice({ ...source, expectedVersion: version, content })
    return apply(current, await planEmbeddedOfficeEdit(current, view, next, renderOffice, version, content, undefined, embeddedOffice, notice))
  }
  // A paragraph inserted after a title inherits its heading style.
  const ambiguous = await edit(model, wordView, { format: 'docx', edits: [
    { type: 'paragraph', index: 0, text: '秋游通知' }, { type: 'insertParagraph', after: 0, text: '请尽快回复。' },
  ] })
  expect(display(ambiguous, pptView)).toContain('春游通知')
  expect(messages.join(' ')).toContain('多个非空主标题')
  const revised = await edit(ambiguous, wordView, { format: 'docx', edits: [
    { type: 'paragraphStyle', index: 1, style: { heading: 'Normal' } },
  ] })
  expect(display(revised, pptView)).toContain('秋游通知')
  expect(display(revised, pptView)).toContain('已有 41 人报名。')
  const replacement = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', heading: 'title', text: '秋游安排' }, { type: 'paragraph', text: '没有锚点的另一段。' },
  ] })
  const link = async (current: Course) => apply(current, await planOfficeLink(current, wordView, {
    action: 'link', mode: 'live', path: '新通知.docx', bytes: replacement.bytes,
  }, embeddedOffice, renderOffice, notice))
  const linked = await link(revised)
  expect(display(linked, pptView)).toContain('秋游安排')
  expect(display(linked, pptView)).toContain('已有 41 人报名。')
  expect(messages.join(' ')).toContain('找不到原 Excel 字段')
  const human = await edit(revised, pptView, { format: 'pptx', edits: [{ type: 'text', slide: 0, shape: 'title', text: '自行安排' }] })
  const kept = await link(human)
  expect(display(kept, pptView)).toContain('自行安排')
  expect(messages.join(' ')).toContain('已手改')
})
