// @vitest-environment node
import { expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { embeddedOfficeSource, planEmbeddedOfficeEdit, planOfficeInsertion, planOfficeLink, planOfficeView, planPresentationCopy, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { SourceLinkConflict, WorkspaceViewConflict } from '../../src/core/course/embeddedSourceLink'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { buildPublishedCourseV4 } from '../../src/core/publish/componentPlatform/buildPublishedCourseV3'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resolveComponentPresentation } from '../../src/shared/contracts/component-platform/project'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'

const driver = new CourseV10Driver()
type Course = Extract<DocumentModel, {kind: 'course-v10'}>
function blank(): Course {
  return { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
}
function apply(model: Course, edits: ComponentEdit[]) {
  return driver.apply(model, captureComponentOperation(model.project, edits)) as Course
}

// Exercise source ownership and range selection separately from the browser
// renderer. No test-only change to the normal archive, history or publisher.
const render: OfficeRenderer = async ({ inspection }, view) => {
  if (inspection.format === 'docx' && view.format === 'docx')
    return inspection.paragraphs.slice((view.start ?? 1) - 1, view.end).map(p => '<p>' + p.text + '</p>').join('')
  if (inspection.format === 'pptx' && view.format === 'pptx')
    return inspection.slides.find(slide => slide.part === view.slidePart)!.shapes.map(s => '<p>' + s.text + '</p>').join('')
  throw new Error('视图与原件不一致')
}

it('keeps the public paragraph after a Word table is resized or removed and refuses a crop with no surviving paragraph', async () => {
  let model = blank()
  const page = model.project.rootIds[0]
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'table', rows: [['日期', '地点']] },
    { type: 'paragraph', text: '公开通知' }, { type: 'paragraph', text: '内部备注' }, { type: 'paragraph', text: '内部名单' },
  ] })
  const snapshot = await projectEmbeddedOffice({ id: 'notice', format: 'docx', bytes })
  const insert = await planOfficeInsertion(model, page, { range: { format: 'docx', start: 3, end: 3 } }, snapshot, render)
  model = apply(model, insert.edits)
  const id = insert.instanceId
  expect(model.project.instances[id].data).toEqual({ html: '<p>公开通知</p>' })
  const command = async (source: Course, content: OfficeEditContent) => {
    const { version, ...input } = embeddedOfficeSource(source, id)
    const next = await embeddedOffice({ ...input, expectedVersion: version, content })
    return apply(source, await planEmbeddedOfficeEdit(source, id, next, render, version, content))
  }
  const drop: OfficeEditContent = { format: 'docx', edits: [
    { type: 'tableStructure', action: 'deleteRow', table: 0, row: 0, column: 0 },
  ] }
  const shrunk = await command(model, drop)
  const saved = driver.load(driver.serialize(shrunk)) as Course
  expect(saved.project.instances[id].authoring?.officeView).toMatchObject({ start: 1, end: 1 })
  const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
  expect(JSON.stringify(payload)).toContain('公开通知')
  expect(JSON.stringify(payload)).not.toContain('内部')
  const enlarged = await command(model, { format: 'docx', edits: [
    { type: 'tableStructure', action: 'insertRow', table: 0, row: 0, column: 0 },
    { type: 'tableStructure', action: 'insertColumn', table: 0, row: 0, column: 0 },
  ] })
  expect(enlarged.project.instances[id].authoring?.officeView).toMatchObject({ start: 7, end: 7 })
  expect(enlarged.project.instances[id].data).toEqual({ html: '<p>公开通知</p>' })
  const cellOnly = apply(model, await planOfficeView(model, id, { format: 'docx', start: 1, end: 1 }, snapshot, render))
  await expect(command(cellOnly, drop)).rejects.toThrow('显示范围')
  const full = apply(cellOnly, await planOfficeView(cellOnly, id, { format: 'docx' }, snapshot, render))
  expect((await command(full, drop)).project.instances[id].data).toEqual({ html: '<p>公开通知</p><p>内部备注</p><p>内部名单</p>' })
}, 30000)

it('redraws Word crops together, preserves the independent document, and packages only the displayed paragraphs', async () => {
  let model = blank()
  const page = model.project.rootIds[0]
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '内部记录' }, { type: 'paragraph', text: '报名通知' }, { type: 'paragraph', text: '周五出发' }] })
  const snapshot = await projectEmbeddedOffice({ id: 'note', format: 'docx', bytes })
  const range = { format: 'docx' as const, start: 2, end: 2 }
  const first = await planOfficeInsertion(model, page, { range }, snapshot, render)
  model = apply(model, first.edits)
  const original = embeddedOfficeSource(model, first.instanceId)
  const shared = await planOfficeInsertion(model, page, { assetId: original.id }, snapshot, render)
  model = apply(model, shared.edits)
  model = apply(model, await planOfficeView(model, shared.instanceId, { ...range, end: 3 }, snapshot, render))
  const copy = await planOfficeInsertion(model, page, { range }, snapshot, render)
  model = apply(model, copy.edits)
  expect(Object.keys(model.project.assets)).toHaveLength(2)

  const content: OfficeEditContent = { format: 'docx', edits: [
    { type: 'paragraph', index: 1, text: '最新通知' }, { type: 'insertParagraph', after: 0, text: '尚未公布' },
  ] }
  const changed = await projectEmbeddedOffice({ id: original.id, bytes, format: 'docx', content })
  const edits = await planEmbeddedOfficeEdit(model, shared.instanceId, changed, render, original.version, content)
  const command = captureComponentOperation(model.project, edits)
  const late = await planOfficeInsertion(model, page, { assetId: original.id }, snapshot, render)
  expect(() => driver.apply(apply(model, late.edits), command)).toThrow()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model,
    binding: { kind: 'untitled', suggestedName: '春游.glx' } }, driver, { async append() {}, async save() { throw new Error('未使用') } })
  const context = { documentId: 'doc', epoch: 'epoch', actor: 'human' as const }
  await expect(session.execute({ ...context, operationId: 'change', baseRevision: 0, mutation: { type: 'command', command } }))
    .resolves.toMatchObject({ status: 'applied' })
  const current = session.read()
  expect(current.undoDepth).toBe(1)
  const saved = driver.load(driver.serialize(current.model)) as Course
  const { instances } = saved.project
  expect(instances[first.instanceId].data).toEqual({ html: '<p>最新通知</p>' })
  expect(instances[shared.instanceId].data).toEqual({ html: '<p>最新通知</p><p>周五出发</p>' })
  expect(instances[copy.instanceId].data).toEqual({ html: '<p>报名通知</p>' })
  const word = inspectOfficeContent(embeddedOfficeSource(saved, first.instanceId).bytes, 'docx')
  expect(word).toMatchObject({ paragraphs: [{ text: '内部记录' }, { text: '尚未公布' }, { text: '最新通知' }, { text: '周五出发' }] })
  await session.execute({ ...context, operationId: 'undo', baseRevision: 1, mutation: { type: 'undo' } })
  expect((session.read().model as Course).project.instances[shared.instanceId].data).toEqual({ html: '<p>报名通知</p><p>周五出发</p>' })
  const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
  expect(payload.assets).toEqual({})
  expect(JSON.stringify(payload)).not.toMatch(/内部记录|尚未公布|officeView|officeVersion/)
})

it('targets a slide by part, updates the original, and prevents a presentation state from publishing an old view', async () => {
  let model = blank()
  const page = model.project.rootIds[0]
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '准备中' }, { title: '到站' }] })
  const snapshot = await projectEmbeddedOffice({ id: 'slides', format: 'pptx', bytes })
  if (snapshot.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const slide = snapshot.inspection.slides[1]
  const plan = await planOfficeInsertion(model, page, { range: { format: 'pptx', slidePart: slide.part } }, snapshot, render)
  const id = plan.instanceId
  model = apply(model, plan.edits)
  const source = embeddedOfficeSource(model, id)
  const shape = slide.shapes.find(item => item.text === '到站')!
  const content: OfficeEditContent = { format: 'pptx', edits: [
    { type: 'text', slide: 1, part: slide.part, partVersion: slide.partVersion, shapeId: shape.shapeId, text: '抵达' },
  ] }
  const changed = await projectEmbeddedOffice({ ...source, content })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, changed, render, source.version))
  const saved = driver.load(driver.serialize(model)) as Course
  const deck = inspectOfficeContent(embeddedOfficeSource(saved, id).bytes, 'pptx')
  expect(deck).toMatchObject({ slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: '准备中' })]) },
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '抵达' })]) }] })
  saved.project.instances[page].container!.presentation = { states: [{ id: 'step', title: '到达',
    overrides: { [id]: { data: { html: '旧状态' }, authoring: { records: {} } } } }] }
  const state = resolveComponentPresentation(saved.project, page, 'step')
  expect(state.instances[id].authoring?.officeView).toEqual({ assetId: source.id, format: 'pptx', slidePart: slide.part })
  const { payload } = await buildPublishedCourseV4({ project: saved.project, assetBytes: saved.resources.assets })
  expect(payload.assets).toEqual({})
  expect(JSON.stringify(payload)).toContain('抵达')
  expect(JSON.stringify(payload)).not.toMatch(/旧状态|准备中|officeView|officeVersion/)
})

it('moves a shared Word crop with native paragraph IDs, preserves local changes and disconnects without losing the adopted original', async () => {
  let model = blank()
  const page = model.project.rootIds[0], path = '家长/报名.docx'
  const initial = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '通知' }, { type: 'paragraph', text: '甲班' }] })
  const pkg = new OfficePackage(initial.bytes)
  const xml = pkg.xml(pkg.main())
  descendants(xml, NS.word, 'p')[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '1234ABCD')
  pkg.write(pkg.main())
  const bytes = pkg.save(), run = projectEmbeddedOffice
  const snapshot = await run({ id: 'note', format: 'docx', bytes })
  const first = await planOfficeInsertion(model, page, {}, snapshot, render)
  const id = first.instanceId
  model = apply(model, first.edits)
  const assetId = embeddedOfficeSource(model, id).id
  const crop = await planOfficeInsertion(model, page, { assetId, range: { format: 'docx', start: 2, end: 2 } }, snapshot, render)
  model = apply(model, crop.edits)
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'live', path, bytes }, run, render))
  const next = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 1, text: '乙班' }, { type: 'insertParagraph', after: 0, text: '新增标题' }] })
  model = apply(model, await planOfficeLink(model, id, { action: 'refresh', bytes: next.bytes }, run, render))
  expect(model.project.instances[id].data).toEqual({ html: '<p>通知</p><p>新增标题</p><p>乙班</p>' })
  expect(model.project.instances[crop.instanceId].data).toEqual({ html: '<p>乙班</p>' })
  const local = await run({ id: 'note', format: 'docx', bytes: next.bytes,
    content: { format: 'docx', edits: [{ type: 'paragraph', index: 2, text: '人工修改' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, local, render, embeddedOfficeSource(model, id).version))
  await expect(planOfficeLink(model, id, { action: 'refresh', bytes }, run, render)).rejects.toBeInstanceOf(SourceLinkConflict)
  const released = apply(model, await planOfficeLink(model, id, { action: 'unlink' }, run, render))
  const saved = driver.load(driver.serialize(released)) as Course
  expect(saved.project.assets[assetId].workspaceLink).toBeUndefined()
  expect(saved.project.instances[crop.instanceId].data).toEqual({ html: '<p>人工修改</p>' })
})

it('refreshes full Word directly but requires confirmation of the same uncertain crop and revision', async () => {
  let model = blank()
  const page = model.project.rootIds[0], path = '通知.docx', run = projectEmbeddedOffice
  const doc = async (text: string) => (await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '通知' }, { type: 'paragraph', text }] })).bytes
  const bytes = await doc('春游'), initial = await run({ id: 'note', format: 'docx', bytes })
  const first = await planOfficeInsertion(model, page, {}, initial, render)
  const id = first.instanceId
  model = apply(model, first.edits)
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'manual', path, bytes }, run, render))
  const updated = await doc('秋游')
  model = apply(model, await planOfficeLink(model, id, { action: 'refresh', bytes: updated }, run, render))
  model = apply(model, await planOfficeView(model, id, { format: 'docx', start: 2, end: 2 },
    await run({ id: 'note', format: 'docx', bytes: updated }), render))
  const refresh = (bytes: Uint8Array, confirmView?: string) => planOfficeLink(model, id, { action: 'refresh', bytes, confirmView }, run, render)
  const problem = await refresh(bytes).catch((e: WorkspaceViewConflict) => e)
  if (!(problem instanceof WorkspaceViewConflict)) throw new Error('应保留原选段并提示复核。')
  expect(problem.message).toMatch(/秋游.*春游/)
  await expect(refresh(await doc('冬游'), problem.version)).rejects.toBeInstanceOf(WorkspaceViewConflict)
  await expect(refresh((await run({ id: 'blank', format: 'docx' })).bytes, problem.version)).rejects.toThrow('连续段落')
  const refreshed = apply(model, await refresh(bytes, problem.version))
  expect(refreshed.project.instances[id].data).toEqual({ html: '<p>春游</p>' })
  expect(model.project.instances[id].data).toEqual({ html: '<p>秋游</p>' })
})

it('recovers only unambiguous lost links on the same slide after a presentation resave', async () => {
  async function create(returned: boolean) {
    const doc = new PptxGenJS(), slide = doc.addSlide()
    const text = (objectName: string, value: string, y: number) =>
      slide.addText(value, { objectName, x: 1, y, w: 5, h: .5, bold: true, color: '006644' })
    text('报名线', '达到 70% 成行', 1)
    text('甲班', returned ? '24 人' : '23 人', 2)
    text('乙班', '23 人', 3)
    if (returned) text('乙班', '另一个说明', 4)
    text('丙班', '23 人', returned ? 6 : 5)
    const pkg = new OfficePackage(await doc.write({ outputType: 'uint8array' }) as Uint8Array)
    const part = 'ppt/slides/slide1.xml'
    if (returned) {
      descendants(pkg.xml(part), NS.slide, 'cNvPr').forEach((node, i) => node.setAttribute('id', String(i + 100)))
      pkg.write(part)
    }
    return pkg.save()
  }
  const clean = await create(false), returned = await create(true)
  let bytes = clean
  for (const [i, p] of inspectOfficeFields(clean).paragraphs.entries()) {
    const text = i ? '23' : '70%'
    bytes = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: p.text.indexOf(text), text, value: text,
      source: { path: '报名.xlsx', mode: 'live', sheet: '原表', cell: i ? 'C' + i : 'F1' } }).bytes
  }
  const run = projectEmbeddedOffice, snapshot = await run({ id: 'a', format: 'pptx', bytes })
  let model = blank()
  const plan = await planOfficeInsertion(model, model.project.rootIds[0], {}, snapshot, render)
  model = apply(model, plan.edits)
  const id = plan.instanceId
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'manual', path: '行前.pptx', bytes }, run, render))
  const notices: string[] = [], bases: string[] = []
  const refresh = (bytes: Uint8Array, officeBase?: Uint8Array) => planOfficeLink(model, id,
    { action: 'refresh', bytes, officeBase }, run, render, s => notices.push(s), link => bases.push(link.version))
  const unlinked = apply(model, await refresh(clean))
  expect(inspectOfficeFields(embeddedOfficeSource(unlinked, id).bytes).fields).toHaveLength(0)
  expect(bases).toHaveLength(0)
  notices.length = 0
  model = apply(model, await refresh(returned))
  const source = embeddedOfficeSource(model, id)
  const first = model.project.assets[source.id].workspaceLink!.version
  expect(bases).toEqual([first])
  const fields = inspectOfficeFields(source.bytes)
  expect(fields.paragraphs).toEqual(inspectOfficeFields(returned).paragraphs)
  expect(fields.fields).toMatchObject([{ value: '70%', source: { cell: 'F1' } }])
  expect(notices).toHaveLength(3)
  for (const name of ['甲班', '乙班', '丙班']) expect(notices.join(' ')).toContain(name)
  expect(notices.find(message => message.includes('甲班'))).toContain('原表!C1')
  const changed = applyOfficeFields(source.bytes, { type: 'refresh', values: { [fields.fields[0].id]: '65%' } })
  expect(changed.inspection.paragraphs.map(p => p.text)).toEqual(['达到 65% 成行', '24 人', '23 人', '另一个说明', '23 人'])
  const slide = new OfficePackage(changed.bytes).xml('ppt/slides/slide1.xml')
  const runs = descendants(descendants(slide, NS.slide, 'sp')[0], NS.drawing, 'rPr')
  expect(runs).toHaveLength(3)
  expect(runs.every(node => node.getAttribute('b') === '1' && descendants(node, NS.drawing, 'srgbClr')[0]?.getAttribute('val') === '006644')).toBe(true)
  expect(await refresh(returned)).toEqual([])
  const later = new OfficePackage(returned)
  const part = 'ppt/slides/slide1.xml'
  descendants(later.xml(part), NS.drawing, 't').find(text => text.textContent === '24 人')!.textContent = '25 人'
  later.write(part)
  const next = later.save()
  await expect(refresh(next)).rejects.toThrow('工程副本与上次采用的外件有差异')
  await expect(refresh(next, clean)).rejects.toThrow('无法确认 PPT 共同基稿')
  model = apply(model, await refresh(next, returned))
  expect(bases).toEqual([first, model.project.assets[source.id].workspaceLink!.version])
  const follow = inspectOfficeFields(embeddedOfficeSource(model, id).bytes)
  expect(follow.fields).toEqual(fields.fields)
  expect(follow.paragraphs.find(p => p.shapeName === '甲班')?.text).toBe('25 人')
})

it('keeps a placed slide and its own unsaved notes when PowerPoint reassigns both slide and notes paths', async () => {
  let model = blank()
  const run = projectEmbeddedOffice, path = '讲解.pptx'
  const create = async (slides: { title: string; notes: string }[]) =>
    (await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides })).bytes
  const first = { title: '原计划', notes: '等候讨论' }, second = { title: '问答', notes: '主持人开场' }
  const bytes = await create([first, second])
  const snapshot = await run({ format: 'pptx', id: 'deck', bytes })
  if (snapshot.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const [a, b] = snapshot.inspection.slides
  const plan = await planOfficeInsertion(model, model.project.rootIds[0],
    { range: { format: 'pptx', slidePart: a.part } }, snapshot, render)
  const id = plan.instanceId
  model = apply(model, plan.edits)
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'manual', path, bytes }, run, render))
  const received = new OfficePackage(await create([second, { ...first, title: '调整后' }]))
  const ids = descendants(received.xml(received.main()), NS.slide, 'sldId')
  ids[0].setAttribute('id', b.slideId!)
  ids[1].setAttribute('id', a.slideId!)
  received.write(received.main())
  const refresh = (incoming: Uint8Array, officeBase?: Uint8Array) =>
    planOfficeLink(model, id, { action: 'refresh', bytes: incoming, officeBase }, run, render)
  const returned = received.save()
  const adopted = apply(model, await refresh(returned))
  expect(adopted.project.instances[id].authoring?.officeView).toMatchObject({ slidePart: b.part })
  expect(adopted.project.instances[id].data).toMatchObject({ html: expect.stringContaining('调整后') })

  const source = embeddedOfficeSource(model, id)
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '同桌讨论' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, local, render, source.version))
  await expect(refresh(returned)).rejects.toBeInstanceOf(SourceLinkConflict)
  await expect(refresh(returned, returned)).rejects.toThrow('共同基稿')
  const merged = apply(model, await refresh(returned, bytes))
  expect(merged.project.instances[id].authoring?.officeView).toMatchObject({ slidePart: b.part })
  expect(inspectOfficeContent(embeddedOfficeSource(merged, id).bytes, 'pptx')).toMatchObject({
    slides: [{ slideId: b.slideId, notes: second.notes }, { slideId: a.slideId, notes: '同桌讨论' }],
  })
  ids[0].setAttribute('id', a.slideId!)
  received.write(received.main())
  await expect(refresh(received.save(), bytes)).rejects.toThrow('无法确定回件')
})

it('returns an independent presentation to both views without linking it or overriding a competing note', async () => {
  let model = blank()
  const run = projectEmbeddedOffice, page = model.project.rootIds[0]
  const create = async (slides: { title: string; notes: string }[]) =>
    (await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides })).bytes
  const first = { title: '讨论', notes: '先看图' }, last = { title: '答疑', notes: '读问题' }
  const base = await create([first, last])
  const sent = await run({ id: 'deck', format: 'pptx', bytes: base })
  if (sent.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const [a, b] = sent.inspection.slides
  const main = await planOfficeInsertion(model, page, {}, sent, render)
  model = apply(model, main.edits)
  const source = embeddedOfficeSource(model, main.instanceId)
  const extra = await planOfficeInsertion(model, page,
    { assetId: source.id, range: { format: 'pptx', slidePart: b.part } }, sent, render)
  model = apply(model, extra.edits)
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '先算数' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, main.instanceId, local, render, source.version))
  const receive = async (notes: string) => {
    const pkg = new OfficePackage(await create([last, { title: '小组讨论', notes }]))
    const ids = descendants(pkg.xml(pkg.main()), NS.slide, 'sldId')
    ids[0].setAttribute('id', b.slideId!)
    ids[1].setAttribute('id', a.slideId!)
    pkg.write(pkg.main())
    return planPresentationCopy(model, source.id, base, pkg.save(), run, render)
  }
  await expect(receive('先提问')).rejects.toThrow('修改冲突')
  expect(embeddedOfficeSource(model, main.instanceId).version).toBe(local.binding.fileVersion)
  const updated = apply(model, await receive(first.notes))
  expect(updated.project.assets[source.id].workspaceLink).toBeUndefined()
  expect(updated.project.instances[main.instanceId].authoring?.officeView).toMatchObject({ slidePart: b.part })
  expect(updated.project.instances[extra.instanceId].authoring?.officeView).toMatchObject({ slidePart: a.part })
  expect(updated.project.instances[main.instanceId].data).toMatchObject({ html: expect.stringContaining('小组讨论') })
  expect(inspectOfficeContent(embeddedOfficeSource(updated, main.instanceId).bytes, 'pptx')).toMatchObject({
    slides: [{ slideId: b.slideId, notes: last.notes }, { slideId: a.slideId, notes: '先算数' }],
  })
})

it('keeps a local note on its page when a rebuilt return recycles sequential slide IDs', async () => {
  let model = blank()
  const run = projectEmbeddedOffice
  const create = async (...titles: string[]) => (await applyOfficeContent(undefined, {
    format: 'pptx', operation: 'create', slides: titles.map(title => ({ title, notes: '开场' })),
  })).bytes
  const base = await create('分组', '投票')
  const sent = await run({ id: 'deck', format: 'pptx', bytes: base })
  if (sent.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const a = sent.inspection.slides[0]
  const first = await planOfficeInsertion(model, model.project.rootIds[0], {}, sent, render)
  model = apply(model, first.edits)
  const source = embeddedOfficeSource(model, first.instanceId)
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '红队去东门' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, first.instanceId, local, render, source.version))
  const receive = (incoming: Uint8Array) => planPresentationCopy(model, source.id, base, incoming, run, render)
  await expect(receive(await create('投票', '分组'))).rejects.toThrow('原页编号矛盾')
  await expect(receive(await create('投票'))).rejects.toThrow('原页编号矛盾')
  expect(embeddedOfficeSource(model, first.instanceId).version).toBe(local.binding.fileVersion)
  for (const titles of [['分组讨论', '投票'], ['分组讨论'], ['分组讨论', '投票', '休息']]) {
    const updated = apply(model, await receive(await create(...titles)))
    expect(updated.project.instances[first.instanceId].data).toMatchObject({ html: expect.stringContaining('分组讨论') })
    const deck = inspectOfficeContent(embeddedOfficeSource(updated, first.instanceId).bytes, 'pptx')
    if (deck.format !== 'pptx') throw new Error('需要 PPTX')
    expect(deck.slides).toHaveLength(titles.length)
    expect(deck.slides[0].notes).toBe('红队去东门')
  }
})

it('refreshes a PPT placement by slide identity and avoids guessing after a slide replacement or removal', async () => {
  let model = blank()
  const page = model.project.rootIds[0], path = '汇报.pptx', run = projectEmbeddedOffice
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '封面' }, { title: '行程' }] })
  const snapshot = await run({ id: 'slides', format: 'pptx', bytes })
  if (snapshot.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const slide = snapshot.inspection.slides[1]
  const plan = await planOfficeInsertion(model, page, { range: { format: 'pptx', slidePart: slide.part } }, snapshot, render)
  const id = plan.instanceId
  model = apply(model, plan.edits)
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'live', path, bytes }, run, render))
  const changed = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 1, part: slide.part, partVersion: slide.partVersion, shapeId: slide.shapes.find(item => item.text === '行程')!.shapeId, text: '路线' },
  ] })
  const refresh = (bytes: Uint8Array) => planOfficeLink(model, id, { action: 'refresh', bytes }, run, render)
  const adopted = apply(model, await refresh(changed.bytes))
  expect(adopted.project.instances[id].data).toMatchObject({ html: expect.stringContaining('路线') })
  const pkg = new OfficePackage(changed.bytes)
  descendants(pkg.xml(pkg.main()), NS.slide, 'sldId')[1].setAttribute('id', '742')
  pkg.write(pkg.main())
  await expect(refresh(pkg.save())).rejects.toBeInstanceOf(WorkspaceViewConflict)
  await expect(refresh((await run({ id: 'blank', format: 'pptx' })).bytes)).rejects.toThrow('幻灯片')
  await expect(refresh((await run({ id: 'wrong', format: 'docx' })).bytes)).rejects.toThrow()
  const pinned = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'pinned', path, commit: 'a'.repeat(40), bytes }, run, render))
  await expect(planOfficeLink(pinned, id, { action: 'refresh', bytes: changed.bytes }, run, render)).rejects.toThrow('固定')
})
