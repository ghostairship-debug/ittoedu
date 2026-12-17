// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planOfficeInsertion, type OfficeRenderer } from '../../src/core/course/embeddedOffice'
import { planEmbeddedWorkbookEdit, planWorkbookInsertion } from '../../src/core/course/embeddedWorkbook'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { portableOfficeCopy } from '../../src/main/workbench/portableOfficeCopy'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { OfficeFieldSource } from '../../src/shared/workbench/officeFields'

const bookPath = '来源/报名.xlsx', wordPath = '通知.docx'
const driver = new CourseV10Driver()
type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const apply = (model: Course, edits: ComponentEdit[]) =>
  driver.apply(model, captureComponentOperation(model.project, edits)) as Course
const render: OfficeRenderer = async ({ inspection }) => inspection.format === 'docx'
  ? inspection.paragraphs.map(p => p.text).join(' ') : inspection.format === 'pptx' ? inspection.slides[0].shapes.map(s => s.text).join(' ') : ''

function bind(bytes: Uint8Array, text: string, source: OfficeFieldSource) {
  const paragraph = inspectOfficeFields(bytes).paragraphs.find(p => p.text.includes(text))!
  return applyOfficeFields(bytes, { type: 'bind', paragraphId: paragraph.id,
    start: paragraph.text.indexOf(text), text, value: text, source }).bytes
}

async function fixture(exceptions = false) {
  const [xlsx, docx, pptx] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: '统计', rows: [[18, 23, { formula: 'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '甲班 18 人，乙班 23 人。' },
      { type: 'paragraph', text: '已有 41 人报名。' },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [
      { title: '春游通知', body: ['甲班 18 人，乙班 23 人，共 41 人。', '已有 41 人报名。'] },
    ] }),
  ])
  let word = docx.bytes, deck = pptx.bytes
  for (const [cell, text] of [['A1', '18'], ['B1', '23'], ['C1', '41']]) {
    const ref = { path: bookPath, sheet: '统计', cell, mode: 'live' } as const
    word = bind(word, text, !exceptions ? ref : cell === 'A1' ? { ...ref, mode: 'manual' }
      : cell === 'B1' ? { ...ref, mode: 'pinned', commit: 'a'.repeat(40) } : ref)
    deck = bind(deck, text, ref)
  }
  const anchor = inspectOfficeFields(word).fields[2].id
  const doc = { path: wordPath, kind: 'docx', mode: 'live' } as const
  deck = bind(deck, '春游通知', { ...doc, target: { kind: 'title' } })
  deck = bind(deck, '已有 41 人报名。', { ...doc, target: { kind: 'field', id: anchor } })
  if (exceptions) word = (await applyOfficeContent(word, { operation: 'edit', format: 'docx',
    edits: [{ type: 'paragraph', index: 2, text: '已有 42 人报名。' }] })).bytes
  let model: Course = { kind: 'course-v10', project: createBlankCourseProjectV10(), resources: { assets: {}, components: {} } }
  const page = model.project.rootIds[0]
  async function add(format: 'docx' | 'pptx', path: string, bytes: Uint8Array) {
    const snapshot = await projectEmbeddedOffice({ id: path, format, bytes })
    const { edits, instanceId } = await planOfficeInsertion(model, page, { name: path,
      workspaceLink: { path, version: snapshot.binding.fileVersion, mode: 'live' } }, snapshot, render)
    model = apply(model, edits)
    return model.project.instances[instanceId].authoring!.officeView!.assetId
  }
  // Asset iteration order must not affect Word paragraph resolution.
  const pptId = await add('pptx', '行前说明.pptx', deck), wordId = await add('docx', wordPath, word)
  const book = { path: bookPath, name: '报名.xlsx', bytes: xlsx.bytes, version: resourceContentSha256(xlsx.bytes) }
  const read = vi.fn(async (path: string) => { expect(path).toBe(bookPath); return book })
  return { model, page, pptId, wordId, book, read }
}

it('moves six spreadsheet readings and two Word references into the copy without adding a view or changing the original', async () => {
  const { model, wordId, pptId, read, page } = await fixture()
  const { summary, model: preview } = await portableOfficeCopy(model, read)
  expect(preview).toBe(model)
  expect(summary.skipped).toEqual([])
  const sheet = summary.groups.find(g => g.kind === 'include')!, word = summary.groups.find(g => g.kind === 'embedded')!
  expect(sheet.source).toBe(bookPath)
  expect(sheet.consumers.map(c => c.count)).toEqual([3, 3])
  expect(word.consumers[0].locations.join(' ')).toMatch(/主标题.*所在段/)
  const onlyWord = await portableOfficeCopy(model, read, [word.id])
  expect(onlyWord.converted).toBe(2)
  expect(Object.keys(onlyWord.model.project.assets)).toHaveLength(2)
  expect(inspectOfficeFields(onlyWord.model.resources.assets[pptId]).fields).toHaveLength(3)
  const complete = await portableOfficeCopy(model, read, [word.id, sheet.id])
  expect(complete.converted).toBe(8)
  expect(model.project.assets[wordId].officeCells).toBeUndefined()
  expect(inspectOfficeFields(model.resources.assets[pptId]).fields).toHaveLength(5)
  const saved = driver.load(driver.serialize(complete.model)) as Course
  expect(saved.project.instances).toEqual(model.project.instances)
  const book = Object.values(saved.project.assets).find(a => a.workbookVersion)!
  expect(book.workspaceLink).toBeUndefined()
  for (const id of [wordId, pptId]) expect(inspectOfficeFields(saved.resources.assets[id]).fields).toEqual([])
  expect(Object.values(saved.project.assets[pptId].officeCells!).filter(r => r.assetId === wordId)).toHaveLength(2)
  // Reveal the existing, unplaced workbook and change a precedent of the formula.
  const shown = await planWorkbookInsertion(saved, page, { assetId: book.id }, projectEmbeddedWorkbook)
  const active = apply(saved, shown.edits)
  const changed = await planEmbeddedWorkbookEdit(active, shown.instanceId, {
    format: 'xlsx', edits: [{ sheet: '统计', cell: 'B1', value: 27 }],
  }, projectEmbeddedWorkbook, book.workbookVersion, { embeddedOffice: projectEmbeddedOffice, renderOffice: render })
  const next = apply(active, changed.edits)
  expect(inspectOfficeFields(next.resources.assets[wordId]).paragraphs.at(-1)?.text).toBe('已有 45 人报名。')
  expect(inspectOfficeFields(next.resources.assets[pptId]).paragraphs.map(p => p.text).join('')).toContain('共 45 人。已有 45 人报名。')
}, 25000)

it('requires confirmation of the whole workbook revision, prefers the linked asset and skips multiple matching originals', async () => {
  const { model, page, book, read } = await fixture()
  const first = await portableOfficeCopy(model, read)
  const ids = first.summary.groups.map(g => g.id)
  const { bytes } = await applyOfficeContent(book.bytes, { operation: 'edit', format: 'xlsx',
    edits: [{ sheet: '统计', cell: 'E5', value: '未展示的另一条记录' }] })
  await expect(portableOfficeCopy(model, async () => ({ ...book, bytes, version: resourceContentSha256(bytes) }), ids))
    .rejects.toThrow('重新预览')
  const link = { path: bookPath, version: book.version, mode: 'live' as const }
  const insert = async (m: Course) => apply(m, (await planWorkbookInsertion(m, page,
    { name: book.name, bytes: book.bytes, workspaceLink: link }, projectEmbeddedWorkbook)).edits)
  const single = await insert(model)
  read.mockClear()
  const one = await portableOfficeCopy(single, read)
  expect(one.summary.groups.map(g => g.kind)).toEqual(['embedded', 'embedded'])
  const two = await portableOfficeCopy(await insert(single), read)
  expect(two.summary.groups.map(g => g.source)).toEqual([wordPath])
  expect(two.summary.skipped.reduce((sum, item) => sum + item.count, 0)).toBe(6)
  expect(two.summary.skipped[0].reason).toContain('多份原件')
  expect(read).not.toHaveBeenCalled()
}, 25000)

it('leaves manual, pinned, modified and no-longer-matching text intact while converting the eligible subset', async () => {
  const { model, wordId, pptId, read } = await fixture(true)
  const { summary } = await portableOfficeCopy(model, read)
  const reasons = summary.skipped.map(item => item.reason).join(' ')
  for (const label of ['手动刷新', '固定版本', '手动改写', '与当前文字不同']) expect(reasons).toContain(label)
  const result = await portableOfficeCopy(model, read, summary.groups.map(g => g.id))
  expect(result.converted).toBe(4)
  expect(inspectOfficeFields(result.model.resources.assets[wordId])).toEqual(inspectOfficeFields(model.resources.assets[wordId]))
  expect(inspectOfficeFields(result.model.resources.assets[pptId]).fields).toMatchObject([{ value: '已有 41 人报名。' }])
}, 25000)
