// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { applyLinkagePlan, embeddedOfficeSource, officeView, planEmbeddedOfficeEdit, planOfficeLink,
  type LinkageProjectSnapshot } from '../../src/core/office/linkage'
import { applyGuolingLinkage, commitGuolingOffice, wordReference } from '../../src/core/v2/guolingLinkage'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyProjectEditToSession, createGlxProjectSession, modelToProjectData, projectDataToGlxModel } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice as embeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { projectXlsxCalculation } from '../../src/main/workbench/office/xlsxContent'
import { calculateXlsxHeadless } from '../../src/main/workbench/office/xlsxHeadlessCalculation'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { OfficeEditContent } from '../../src/shared/workbench/officeFiles'
import { glxOfficeReader } from '../fixtures/glxOfficeReader'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { launchTestChromium } from '../helpers/launchTestChromium'

const bookId = '原件/报名.xlsx', wordId = '原件/通知.docx', pptId = '原件/汇报.pptx'
const pptView = 'first', otherView = 'second', wordView = 'notice', bookView = 'sheet'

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
  // Two placements share the same presentation. Put it before either of its sources.
  const model = createGlxModel({ title: '汇报', files: { [pptId]: ppt.bytes, [wordId]: word.bytes, [bookId]: book.bytes } })
  const project = modelToProjectData(model)
  project.canvas.blocks = [[pptView, pptId], [otherView, pptId], [wordView, wordId], [bookView, bookId]].map(([id, path], z) =>
    ({ id, path, shared: true, pageId: 'start', frame: { x: z % 2 * 640, y: Math.floor(z / 2) * 360, w: 640, h: 360, z } }))
  project.bindings.publicCells = [{ path: bookId, sheet: '报名', cells: ['A1', 'B1', 'C1'] }]
  const dir = await mkdtemp(join(tmpdir(), 'word-presentation-'))
  const host = new DocumentHostService(join(dir, 'host'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const { documentId, epoch } = await host.createGlx(projectDataToGlxModel(project, model))
  const owner = host.registry.get(documentId)
  const session = createGlxProjectSession(owner, { actor: 'human' })
  const edit = (path: string, content: object) =>
    executeGlxOffice(session, 'office.edit', { path, content }, { expectedRevision: session.revision })
  const bind = (path: string, field: object) => edit(path, { format: path === wordId ? 'docx' : 'pptx', field })
  const cell = { path: bookId, mode: 'live', sheet: '报名', cell: 'C1' }
  const doc = { kind: 'docx', path: wordId, mode: 'live' }
  await bind(wordId, { action: 'relink', id: anchor, source: cell })
  await bind(pptId, { action: 'relink', id: ppt.inspection.fields[0].id, source: { ...doc, target: { kind: 'title' } } })
  const line = (text: string) => ppt.inspection.paragraphs.find(p => p.text.includes(text))!.id
  await bind(pptId, { action: 'bind', paragraphId: line('原文'), start: 0, text: '原文',
    source: { ...doc, target: { kind: 'field', id: anchor } } })
  await bind(pptId, { action: 'bind', paragraphId: line('合计'), start: 3, text: '40', source: cell })
  const browser = await launchTestChromium()
  onTestFinished(() => browser.close())
  const reader = await glxOfficeReader(browser)
  const page = await browser.newPage({ offline: true })
  return { dir, host, owner, documentId, epoch, session, edit, page, ...reader }
}

it('updates direct and indirect readings once, even after the Word placement is removed, and undoes the whole change', async () => {
  const { dir, host, owner, documentId, epoch, session, page, renderOffice } = await fixture()
  await applyProjectEditToSession(owner, { operationId: 'remove', expectedRevision: session.revision,
    operations: [{ op: 'block.remove', blockId: wordView }] }, { actor: 'human' })
  const { revision, undoDepth } = owner.read()
  const refreshes: string[][] = []
  await applyGuolingLinkage(session, { path: bookId, expectedRevision: revision,
    content: { format: 'xlsx', edits: [{ sheet: '报名', cell: 'B1', value: 27 }] } },
  { workbook: projectEmbeddedWorkbook, office: request => {
    if (request.id === pptId && request.fieldEdit?.type === 'refresh') refreshes.push(Object.values(request.fieldEdit.values))
    return embeddedOffice(request)
  } })
  expect(refreshes).toEqual([expect.arrayContaining(['已有 45 人报名。', '45'])])
  expect(owner.read()).toMatchObject({ revision: revision + 1, undoDepth: undoDepth + 1 })
  const file = join(dir, '汇报.glx')
  await host.saveGlx(documentId, file)
  const saved = modelToProjectData(await readGlxModel(file))
  expect(saved.canvas.blocks.some(block => block.path === wordId)).toBe(false)
  expect(inspectOfficeFields(saved.files[pptId] as Uint8Array).fields).toEqual([])
  const check = async (project: ProjectData, total: number) => {
    const word = await embeddedOffice({ id: wordId, format: 'docx', bytes: project.files[wordId] as Uint8Array })
    const sentence = '已有 ' + total + ' 人报名。'
    expect(word.fieldInfo!.paragraphs[1].text).toBe(sentence)
    const rendered: string[] = []
    const { html } = await compileDelivery(project, {
      workbook: { project: bytes => projectXlsxCalculation(new OfficePackage(bytes)), calculate: calculateXlsxHeadless },
      renderOffice: (path, bytes) => { rendered.push(path); return renderOffice(path, bytes) },
    })
    expect(rendered).toEqual([pptId])
    expect(html).not.toContain('SUM(A1:B1)')
    await page.setContent(html)
    expect(await page.locator('[data-block="sheet"] td').allTextContents()).toEqual(['18', String(total - 18), String(total)])
    for (const view of [pptView, otherView]) {
      const text = await page.frameLocator('[data-block="' + view + '"] iframe').locator('svg').first().textContent()
      expect(text).toContain(sentence)
      expect(text).toContain('合计 ' + total + ' 人')
    }
  }
  await check(saved, 45)
  expect((await owner.execute({ documentId, epoch, baseRevision: session.revision, actor: 'human', operationId: 'undo',
    mutation: { type: 'undo' } })).status).toBe('applied')
  await check(session.snapshot(), 41)
}, 45000)


// Feed the same bound originals to the detached planner. It reports recoverable conflicts before GLX decides whether to commit.
async function plannerSnapshot(project: ProjectData, render: Awaited<ReturnType<typeof glxOfficeReader>>['render']) {
  const model: LinkageProjectSnapshot = { assets: {}, bytes: {}, placements: {} }
  for (const path of [pptId, wordId, bookId]) {
    const bytes = model.bytes[path] = project.files[path] as Uint8Array
    const version = resourceContentSha256(bytes)
    model.assets[path] = { id: path, path, filename: path.split('/').at(-1),
      ...(path === bookId ? { workbookVersion: version } : { officeVersion: version, officeCells: {} }) }
    if (path === bookId) continue
    const source = await embeddedOffice({ id: path, format: path === wordId ? 'docx' : 'pptx', bytes })
    const view = officeView(path, source)
    const html = await render(source, view)
    for (const { id } of project.canvas.blocks.filter(block => block.path === path))
      model.placements[id] = { id, officeView: view, html }
  }
  for (const { from, to } of project.bindings.links)
    model.assets[to.path].officeCells![to.field] = from.path === wordId
      ? wordReference(from) : { assetId: from.path, sheet: from.sheet!, cell: from.field }
  return model
}

it('rejects a partial GLX commit and preserves recoverable Word and hand-edited PPT text in the detached plan', async () => {
  const { session, edit, render, page } = await fixture()
  const { revision } = session
  // A paragraph inserted after the title inherits its heading style.
  const ambiguous: OfficeEditContent = { format: 'docx', edits: [
    { type: 'paragraph', index: 0, text: '秋游通知' }, { type: 'insertParagraph', after: 0, text: '请尽快回复。' },
  ] }
  await expect(edit(wordId, ambiguous)).rejects.toThrow('多个非空主标题')
  expect(session.revision).toBe(revision)
  const model = await plannerSnapshot(session.snapshot(), render)
  const display = async (current: LinkageProjectSnapshot, view = pptView) => {
    await page.setContent(current.placements[view].html!)
    return page.locator(view === wordView ? 'body' : 'svg').first().textContent()
  }
  expect(await display(model, wordView)).toContain('春游通知')
  expect(await display(model)).toContain('春游通知')
  const messages: string[] = []
  const notice = (message: string) => messages.push(message)
  const planEdit = async (current: LinkageProjectSnapshot, view: string, content: OfficeEditContent) => {
    const { version, ...source } = embeddedOfficeSource(current, view)
    const next = await embeddedOffice({ ...source, expectedVersion: version, content })
    return applyLinkagePlan(current, await planEmbeddedOfficeEdit(current, view, next, render, version, content,
      undefined, embeddedOffice, notice)).snapshot
  }
  const pending = await planEdit(model, wordView, ambiguous)
  expect(await display(pending, wordView)).toContain('秋游通知')
  expect(await display(pending)).toContain('春游通知')
  expect(messages.join(' ')).toContain('多个非空主标题')
  const fix: OfficeEditContent = { format: 'docx', edits: [{ type: 'paragraphStyle', index: 1, style: { heading: 'Normal' } }] }
  const revised = await planEdit(pending, wordView, fix)
  expect(await display(revised)).toContain('秋游通知')
  expect(await display(revised)).toContain('已有 41 人报名。')
  await edit(wordId, { format: 'docx', edits: [...ambiguous.edits, ...fix.edits] })
  const replacement = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', heading: 'title', text: '秋游安排' }, { type: 'paragraph', text: '没有锚点的另一段。' },
  ] })
  const next = await embeddedOffice({ id: wordId, format: 'docx', bytes: replacement.bytes })
  await expect(commitGuolingOffice(session, session.snapshot(), session.revision, wordId, next, embeddedOffice))
    .rejects.toThrow('移除或重复关联字段')
  expect(session.revision).toBe(revision + 1)
  const current = await plannerSnapshot(session.snapshot(), render)
  expect(await display(current)).toContain('秋游通知')
  expect(await display(current)).toContain('已有 41 人报名。')
  const link = async (base: LinkageProjectSnapshot) => applyLinkagePlan(base, await planOfficeLink(base, wordView, {
    action: 'link', mode: 'live', path: '新通知.docx', bytes: replacement.bytes,
  }, embeddedOffice, render, notice)).snapshot
  const linked = await link(revised)
  expect(await display(linked)).toContain('秋游安排')
  expect(await display(linked)).toContain('已有 41 人报名。')
  expect(messages.join(' ')).toContain('找不到原 Excel 字段')
  const human = await planEdit(revised, pptView, { format: 'pptx', edits: [{ type: 'text', slide: 0, shape: 'title', text: '自行安排' }] })
  const kept = await link(human)
  expect(await display(kept)).toContain('自行安排')
  expect(messages.join(' ')).toContain('已手改')
}, 45000)
