// @vitest-environment node
import { expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyLinkagePlan, embeddedOfficeSource, LinkageConflictError, officeView, planEmbeddedOfficeEdit, planOfficeLink,
  planOfficeView, planPresentationCopy, SourceLinkConflict, WorkspaceViewConflict, type LinkagePlanOperation,
  type LinkageProjectSnapshot, type OfficeRenderer, type OfficeViewRange } from '../../src/core/office/linkage'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { state, type ProjectData } from '../../src/core/v2/guolingProject'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { EmbeddedOfficeSnapshot } from '../../src/shared/workbench/embeddedOffice'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'

function blank(): LinkageProjectSnapshot {
  return { assets: {}, bytes: {}, placements: {} }
}
function apply(model: LinkageProjectSnapshot, edits: LinkagePlanOperation[]) {
  return applyLinkagePlan(model, edits).snapshot
}

// Isolate range tracking from visual rendering, which is exercised in the browser integration tests.
const render: OfficeRenderer = async ({ inspection }, view) => {
  if (inspection.format === 'docx' && view.format === 'docx')
    return inspection.paragraphs.slice((view.start ?? 1) - 1, view.end).map(p => '<p>' + p.text + '</p>').join('')
  if (inspection.format === 'pptx' && view.format === 'pptx')
    return inspection.slides.find(slide => slide.part === view.slidePart)!.shapes.map(s => '<p>' + s.text + '</p>').join('')
  throw new Error('视图与原件不一致')
}

async function place(model: LinkageProjectSnapshot, id: string, snapshot: EmbeddedOfficeSnapshot,
  { assetId = id + '.' + snapshot.inspection.format, range }: { assetId?: string; range?: OfficeViewRange } = {}) {
  if (!model.assets[assetId]) model = apply(model, [{ kind: 'add', bytes: snapshot.bytes,
    asset: { id: assetId, path: assetId, filename: assetId, officeVersion: snapshot.binding.fileVersion } }])
  const view = officeView(assetId, snapshot, range)
  const placement = { id, officeView: view, html: await render(snapshot, view) }
  return { ...model, placements: { ...model.placements, [id]: placement } }
}

async function reopen(model: LinkageProjectSnapshot) {
  const glx = createGlxModel({ title: '春游', files: model.bytes })
  const data = modelToProjectData(glx)
  data.canvas.blocks = Object.values(model.placements).map(({ id, officeView }, z) => ({
    id, path: officeView!.assetId, shared: true, pageId: 'start', frame: { x: 0, y: z * 180, w: 640, h: 180, z },
  }))
  return modelToProjectData(await readGlxModel(await createGlxBytes(projectDataToGlxModel(data, glx))))
}

// V2 persists complete Office originals and the desktop reader renders the entire file.
// Supply each range explicitly here to test the planner's selected content in isolation.
async function publishSelection(project: ProjectData, model: LinkageProjectSnapshot, id: string) {
  const view = model.placements[id].officeView!
  const blocks = project.canvas.blocks.filter(block => block.id === id)
  const { html } = await compileDelivery({ ...project, canvas: { ...project.canvas, blocks } }, {
    renderOffice: async (path, bytes) => {
      expect(path).toBe(view.assetId)
      const source = await projectEmbeddedOffice({ id: path, format: view.format, bytes })
      return render(source, view)
    },
  })
  expect(html).not.toMatch(/officeView|officeVersion|application\/vnd.openxmlformats|ppt\/slides/)
  return html
}

it('keeps the public paragraph after a Word table is resized or removed and refuses a crop with no surviving paragraph', async () => {
  let model = blank()
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'table', rows: [['日期', '地点']] },
    { type: 'paragraph', text: '公开通知' }, { type: 'paragraph', text: '内部备注' }, { type: 'paragraph', text: '内部名单' },
  ] })
  const snapshot = await projectEmbeddedOffice({ id: 'notice', format: 'docx', bytes })
  const id = 'notice'
  model = await place(model, id, snapshot, { range: { format: 'docx', start: 3, end: 3 } })
  expect(model.placements[id].html).toBe('<p>公开通知</p>')
  const command = async (source: LinkageProjectSnapshot, content: OfficeEditContent) => {
    const { version, ...input } = embeddedOfficeSource(source, id)
    const next = await embeddedOffice({ ...input, expectedVersion: version, content })
    return apply(source, await planEmbeddedOfficeEdit(source, id, next, render, version, content))
  }
  const drop: OfficeEditContent = { format: 'docx', edits: [
    { type: 'tableStructure', action: 'deleteRow', table: 0, row: 0, column: 0 },
  ] }
  const shrunk = await command(model, drop)
  expect(shrunk.placements[id].officeView).toMatchObject({ start: 1, end: 1 })
  const saved = await reopen(shrunk)
  const html = await publishSelection(saved, shrunk, id)
  expect(html).toContain('公开通知')
  expect(html).not.toContain('内部')
  const enlarged = await command(model, { format: 'docx', edits: [
    { type: 'tableStructure', action: 'insertRow', table: 0, row: 0, column: 0 },
    { type: 'tableStructure', action: 'insertColumn', table: 0, row: 0, column: 0 },
  ] })
  expect(enlarged.placements[id].officeView).toMatchObject({ start: 7, end: 7 })
  expect(enlarged.placements[id].html).toBe('<p>公开通知</p>')
  const cellOnly = apply(model, await planOfficeView(model, id, { format: 'docx', start: 1, end: 1 }, snapshot, render))
  await expect(command(cellOnly, drop)).rejects.toThrow('显示范围')
  const full = apply(cellOnly, await planOfficeView(cellOnly, id, { format: 'docx' }, snapshot, render))
  expect((await command(full, drop)).placements[id].html).toBe('<p>公开通知</p><p>内部备注</p><p>内部名单</p>')
}, 30000)

it('redraws Word crops together, preserves the independent document, and packages only the displayed paragraphs', async () => {
  let model = blank()
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '内部记录' }, { type: 'paragraph', text: '报名通知' }, { type: 'paragraph', text: '周五出发' }] })
  const snapshot = await projectEmbeddedOffice({ id: 'note', format: 'docx', bytes })
  const range = { format: 'docx' as const, start: 2, end: 2 }
  const first = 'first', shared = 'shared', copy = 'copy'
  model = await place(model, first, snapshot, { range })
  const original = embeddedOfficeSource(model, first)
  model = await place(model, shared, snapshot, { assetId: original.id })
  model = apply(model, await planOfficeView(model, shared, { ...range, end: 3 }, snapshot, render))
  model = await place(model, copy, snapshot, { range })
  expect(Object.keys(model.assets)).toHaveLength(2)

  const content: OfficeEditContent = { format: 'docx', edits: [
    { type: 'paragraph', index: 1, text: '最新通知' }, { type: 'insertParagraph', after: 0, text: '尚未公布' },
  ] }
  const changed = await projectEmbeddedOffice({ id: original.id, bytes, format: 'docx', content })
  const edits = await planEmbeddedOfficeEdit(model, shared, changed, render, original.version, content)
  const late = await place(model, 'late', snapshot, { assetId: original.id })
  expect(() => apply(late, edits)).toThrow(LinkageConflictError)
  const { snapshot: current, undo } = applyLinkagePlan(model, edits)
  expect(current.placements[first].html).toBe('<p>最新通知</p>')
  expect(current.placements[shared].html).toBe('<p>最新通知</p><p>周五出发</p>')
  expect(current.placements[copy].html).toBe('<p>报名通知</p>')
  const saved = await reopen(current)
  const word = inspectOfficeContent(saved.files[original.id] as Uint8Array, 'docx')
  expect(word).toMatchObject({ paragraphs: [{ text: '内部记录' }, { text: '尚未公布' }, { text: '最新通知' }, { text: '周五出发' }] })
  const previous = undo(current)
  expect(previous.placements[shared].html).toBe('<p>报名通知</p><p>周五出发</p>')
  expect(embeddedOfficeSource(previous, first).version).toBe(original.version)
  for (const id of [first, shared, copy]) {
    const html = await publishSelection(saved, current, id)
    expect(html).toContain(id === copy ? '报名通知' : '最新通知')
    expect(html.includes('周五出发')).toBe(id === shared)
    expect(html).not.toMatch(/内部记录|尚未公布/)
  }
})

it('targets a slide by part, updates the original, and prevents a presentation state from publishing an old view', async () => {
  let model = blank()
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '准备中' }, { title: '到站' }] })
  const snapshot = await projectEmbeddedOffice({ id: 'slides', format: 'pptx', bytes })
  if (snapshot.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const slide = snapshot.inspection.slides[1]
  const id = 'slides'
  model = await place(model, id, snapshot, { range: { format: 'pptx', slidePart: slide.part } })
  const source = embeddedOfficeSource(model, id)
  const shape = slide.shapes.find(item => item.text === '到站')!
  const content: OfficeEditContent = { format: 'pptx', edits: [
    { type: 'text', slide: 1, part: slide.part, partVersion: slide.partVersion, shapeId: shape.shapeId, text: '抵达' },
  ] }
  const changed = await projectEmbeddedOffice({ ...source, content })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, changed, render, source.version))
  const saved = await reopen(model)
  const deck = inspectOfficeContent(saved.files[source.id] as Uint8Array, 'pptx')
  expect(deck).toMatchObject({ slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: '准备中' })]) },
    { shapes: expect.arrayContaining([expect.objectContaining({ text: '抵达' })]) }] })
  const step = { id: 'step', pageId: 'start', name: '到达', initial: true, visibleBlockIds: [id] }
  expect(state.safeParse({ ...step, overrides: { [id]: { data: { html: '旧状态' } } } }).success).toBe(false)
  saved.canvas.states.push(step)
  expect(model.placements[id].officeView).toEqual({ assetId: source.id, format: 'pptx', slidePart: slide.part })
  const html = await publishSelection(saved, model, id)
  expect(html).toContain('抵达')
  expect(html).not.toMatch(/旧状态|准备中/)
})

it('moves a shared Word crop with native paragraph IDs, preserves local changes and disconnects without losing the adopted original', async () => {
  let model = blank()
  const path = '家长/报名.docx'
  const initial = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '通知' }, { type: 'paragraph', text: '甲班' }] })
  const pkg = new OfficePackage(initial.bytes)
  const xml = pkg.xml(pkg.main())
  descendants(xml, NS.word, 'p')[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '1234ABCD')
  pkg.write(pkg.main())
  const bytes = pkg.save(), run = projectEmbeddedOffice
  const snapshot = await run({ id: 'note', format: 'docx', bytes })
  const id = 'notice', crop = 'crop'
  model = await place(model, id, snapshot)
  const assetId = embeddedOfficeSource(model, id).id
  model = await place(model, crop, snapshot, { assetId, range: { format: 'docx', start: 2, end: 2 } })
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'live', path, bytes }, run, render))
  const next = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit',
    edits: [{ type: 'paragraph', index: 1, text: '乙班' }, { type: 'insertParagraph', after: 0, text: '新增标题' }] })
  model = apply(model, await planOfficeLink(model, id, { action: 'refresh', bytes: next.bytes }, run, render))
  expect(model.placements[id].html).toBe('<p>通知</p><p>新增标题</p><p>乙班</p>')
  expect(model.placements[crop].html).toBe('<p>乙班</p>')
  const local = await run({ id: 'note', format: 'docx', bytes: next.bytes,
    content: { format: 'docx', edits: [{ type: 'paragraph', index: 2, text: '人工修改' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, local, render, embeddedOfficeSource(model, id).version))
  await expect(planOfficeLink(model, id, { action: 'refresh', bytes }, run, render)).rejects.toBeInstanceOf(SourceLinkConflict)
  const released = apply(model, await planOfficeLink(model, id, { action: 'unlink' }, run, render))
  expect(released.assets[assetId].workspaceLink).toBeUndefined()
  expect(released.placements[crop].html).toBe('<p>人工修改</p>')
  const saved = await reopen(released)
  expect(await publishSelection(saved, released, crop)).toContain('人工修改')
})

it('refreshes full Word directly but requires confirmation of the same uncertain crop and revision', async () => {
  let model = blank()
  const path = '通知.docx', run = projectEmbeddedOffice
  const doc = async (text: string) => (await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '通知' }, { type: 'paragraph', text }] })).bytes
  const bytes = await doc('春游'), initial = await run({ id: 'note', format: 'docx', bytes })
  const id = 'notice'
  model = await place(model, id, initial)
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
  expect(refreshed.placements[id].html).toBe('<p>春游</p>')
  expect(model.placements[id].html).toBe('<p>秋游</p>')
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
  const id = 'brief'
  model = await place(model, id, snapshot)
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
  const first = model.assets[source.id].workspaceLink!.version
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
  expect(bases).toEqual([first, model.assets[source.id].workspaceLink!.version])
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
  const id = 'talk'
  model = await place(model, id, snapshot, { range: { format: 'pptx', slidePart: a.part } })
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
  expect(adopted.placements[id].officeView).toMatchObject({ slidePart: b.part })
  expect(adopted.placements[id].html).toContain('调整后')

  const source = embeddedOfficeSource(model, id)
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '同桌讨论' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, id, local, render, source.version))
  await expect(refresh(returned)).rejects.toBeInstanceOf(SourceLinkConflict)
  await expect(refresh(returned, returned)).rejects.toThrow('共同基稿')
  const merged = apply(model, await refresh(returned, bytes))
  expect(merged.placements[id].officeView).toMatchObject({ slidePart: b.part })
  expect(inspectOfficeContent(embeddedOfficeSource(merged, id).bytes, 'pptx')).toMatchObject({
    slides: [{ slideId: b.slideId, notes: second.notes }, { slideId: a.slideId, notes: '同桌讨论' }],
  })
  ids[0].setAttribute('id', a.slideId!)
  received.write(received.main())
  await expect(refresh(received.save(), bytes)).rejects.toThrow('无法确定回件')
})

it('returns an independent presentation to both views without linking it or overriding a competing note', async () => {
  let model = blank()
  const run = projectEmbeddedOffice
  const create = async (slides: { title: string; notes: string }[]) =>
    (await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides })).bytes
  const first = { title: '讨论', notes: '先看图' }, last = { title: '答疑', notes: '读问题' }
  const base = await create([first, last])
  const sent = await run({ id: 'deck', format: 'pptx', bytes: base })
  if (sent.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const [a, b] = sent.inspection.slides
  const main = 'main', extra = 'extra'
  model = await place(model, main, sent)
  const source = embeddedOfficeSource(model, main)
  model = await place(model, extra, sent, { assetId: source.id, range: { format: 'pptx', slidePart: b.part } })
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '先算数' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, main, local, render, source.version))
  const receive = async (notes: string) => {
    const pkg = new OfficePackage(await create([last, { title: '小组讨论', notes }]))
    const ids = descendants(pkg.xml(pkg.main()), NS.slide, 'sldId')
    ids[0].setAttribute('id', b.slideId!)
    ids[1].setAttribute('id', a.slideId!)
    pkg.write(pkg.main())
    return planPresentationCopy(model, source.id, base, pkg.save(), run, render)
  }
  await expect(receive('先提问')).rejects.toThrow('修改冲突')
  expect(embeddedOfficeSource(model, main).version).toBe(local.binding.fileVersion)
  const updated = apply(model, await receive(first.notes))
  expect(updated.assets[source.id].workspaceLink).toBeUndefined()
  expect(updated.placements[main].officeView).toMatchObject({ slidePart: b.part })
  expect(updated.placements[extra].officeView).toMatchObject({ slidePart: a.part })
  expect(updated.placements[main].html).toContain('小组讨论')
  expect(inspectOfficeContent(embeddedOfficeSource(updated, main).bytes, 'pptx')).toMatchObject({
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
  const first = 'first'
  model = await place(model, first, sent)
  const source = embeddedOfficeSource(model, first)
  const local = await run({ ...source, content: { format: 'pptx', edits: [{ type: 'notes', slide: 0,
    part: a.part, partVersion: a.partVersion, notesPart: a.notesPart!, notesVersion: a.notesVersion!, text: '红队去东门' }] } })
  model = apply(model, await planEmbeddedOfficeEdit(model, first, local, render, source.version))
  const receive = (incoming: Uint8Array) => planPresentationCopy(model, source.id, base, incoming, run, render)
  await expect(receive(await create('投票', '分组'))).rejects.toThrow('原页编号矛盾')
  await expect(receive(await create('投票'))).rejects.toThrow('原页编号矛盾')
  expect(embeddedOfficeSource(model, first).version).toBe(local.binding.fileVersion)
  for (const titles of [['分组讨论', '投票'], ['分组讨论'], ['分组讨论', '投票', '休息']]) {
    const updated = apply(model, await receive(await create(...titles)))
    expect(updated.placements[first].html).toContain('分组讨论')
    const deck = inspectOfficeContent(embeddedOfficeSource(updated, first).bytes, 'pptx')
    if (deck.format !== 'pptx') throw new Error('需要 PPTX')
    expect(deck.slides).toHaveLength(titles.length)
    expect(deck.slides[0].notes).toBe('红队去东门')
  }
})

it('refreshes a PPT placement by slide identity and avoids guessing after a slide replacement or removal', async () => {
  let model = blank()
  const path = '汇报.pptx', run = projectEmbeddedOffice
  const { bytes } = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create',
    slides: [{ title: '封面' }, { title: '行程' }] })
  const snapshot = await run({ id: 'slides', format: 'pptx', bytes })
  if (snapshot.inspection.format !== 'pptx') throw new Error('需要 PPTX')
  const slide = snapshot.inspection.slides[1]
  const id = 'summary'
  model = await place(model, id, snapshot, { range: { format: 'pptx', slidePart: slide.part } })
  model = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'live', path, bytes }, run, render))
  const changed = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 1, part: slide.part, partVersion: slide.partVersion, shapeId: slide.shapes.find(item => item.text === '行程')!.shapeId, text: '路线' },
  ] })
  const refresh = (bytes: Uint8Array) => planOfficeLink(model, id, { action: 'refresh', bytes }, run, render)
  const adopted = apply(model, await refresh(changed.bytes))
  expect(adopted.placements[id].html).toContain('路线')
  const pkg = new OfficePackage(changed.bytes)
  descendants(pkg.xml(pkg.main()), NS.slide, 'sldId')[1].setAttribute('id', '742')
  pkg.write(pkg.main())
  await expect(refresh(pkg.save())).rejects.toBeInstanceOf(WorkspaceViewConflict)
  await expect(refresh((await run({ id: 'blank', format: 'pptx' })).bytes)).rejects.toThrow('幻灯片')
  await expect(refresh((await run({ id: 'wrong', format: 'docx' })).bytes)).rejects.toThrow()
  const pinned = apply(model, await planOfficeLink(model, id, { action: 'link', mode: 'pinned', path, commit: 'a'.repeat(40), bytes }, run, render))
  await expect(planOfficeLink(pinned, id, { action: 'refresh', bytes: changed.bytes }, run, render)).rejects.toThrow('固定')
})
