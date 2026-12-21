// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createGlxModel, createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { portableOfficeCopy } from '../../src/main/workbench/portableOfficeCopy'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { OfficeFieldSource } from '../../src/shared/workbench/officeFields'
import { editGlxWorkbook } from '../helpers/glxOffice'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const bookPath = '来源/报名.xlsx', wordPath = '通知.docx'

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

  const pptId = '行前说明.pptx', wordId = wordPath
  const model = createGlxModel({ title: '行前说明', files: { [pptId]: deck, [wordId]: word } })
  const book = { path: bookPath, name: '报名.xlsx', bytes: xlsx.bytes, version: resourceContentSha256(xlsx.bytes) }
  const read = vi.fn(async (path: string) => path === bookPath ? book : {
    path: wordPath, name: wordPath, bytes: word, version: resourceContentSha256(word),
  })
  return { model, pptId, wordId, book, read }
}

it('moves six spreadsheet readings and two Word references into the copy without adding a view or changing the original', async () => {
  const { model, wordId, pptId, read } = await fixture()
  const { summary, model: preview } = await portableOfficeCopy(model, read)
  expect(preview).toBe(model)
  expect(summary.skipped).toEqual([])
  const sheet = summary.groups.find(g => g.kind === 'include')!, word = summary.groups.find(g => g.kind === 'embedded')!
  expect(sheet.source).toBe(bookPath)
  expect(sheet.consumers.map(c => c.count)).toEqual([3, 3])
  expect(word.consumers[0].locations.join(' ')).toMatch(/主标题.*所在段/)
  const onlyWord = await portableOfficeCopy(model, read, [word.id])
  expect(onlyWord.converted).toBe(2)
  expect(Object.keys(onlyWord.model.resources.assets).filter(path => /\.(pptx|docx|xlsx)$/i.test(path))).toHaveLength(2)
  expect(inspectOfficeFields(onlyWord.model.resources.assets[pptId]).fields).toHaveLength(3)
  const complete = await portableOfficeCopy(model, read, [word.id, sheet.id])
  expect(complete.converted).toBe(8)
  expect(modelToProjectData(model).bindings.links).toEqual([])
  expect(inspectOfficeFields(model.resources.assets[pptId]).fields).toHaveLength(5)

  const saved = await readGlxModel(await createGlxBytes(complete.model))
  const project = modelToProjectData(saved)
  expect(project.canvas).toEqual(modelToProjectData(model).canvas)
  const book = Object.keys(project.files).find(p => p.endsWith('.xlsx'))!
  for (const id of [wordId, pptId]) expect(inspectOfficeFields(saved.resources.assets[id]).fields).toEqual([])
  expect(project.bindings.links.filter(l => l.from.path === wordId && l.to.path === pptId)).toHaveLength(2)
  const root = await mkdtemp(join(tmpdir(), 'portable-office-'))
  const host = new DocumentHostService(root)
  try {
    const { documentId } = await host.createGlx(saved)
    const next = await editGlxWorkbook(host, documentId, book, [{ sheet: '统计', cell: 'B1', value: 27 }])
    expect(inspectOfficeFields(next.resources.assets[wordId]).paragraphs.at(-1)?.text).toBe('已有 45 人报名。')
    expect(inspectOfficeFields(next.resources.assets[pptId]).paragraphs.map(p => p.text).join('')).toContain('共 45 人。已有 45 人报名。')
  } finally { await closeTestDocuments(host); await rm(root, { recursive: true, force: true }) }
}, 25000)

it('requires confirmation of the whole workbook revision, prefers the linked asset and skips multiple matching originals', async () => {
  const { model, book, read } = await fixture()
  const first = await portableOfficeCopy(model, read)
  const ids = first.summary.groups.map(g => g.id)
  const { bytes } = await applyOfficeContent(book.bytes, { operation: 'edit', format: 'xlsx',
    edits: [{ sheet: '统计', cell: 'E5', value: '未展示的另一条记录' }] })
  await expect(portableOfficeCopy(model, async path => path === book.path ? ({ ...book, bytes, version: resourceContentSha256(bytes) }) : read(path), ids))
    .rejects.toThrow('重新预览')

  const single = createGlxModel({ title: '单一来源', files: { ...model.resources.assets, [book.path]: book.bytes } })
  const one = await portableOfficeCopy(single, read)
  expect(one.summary.groups.map(g => g.kind)).toEqual(['embedded', 'embedded'])
  const double = createGlxModel({ title: '多份来源', files: { ...single.resources.assets, ['files/' + book.path]: book.bytes } })
  const two = await portableOfficeCopy(double, read)
  expect(two.summary.groups.map(g => g.source)).toEqual([wordPath])
  expect(two.summary.skipped.reduce((sum, item) => sum + item.count, 0)).toBe(6)
  expect(two.summary.skipped[0].reason).toContain('多份原件')
  // V2 has no implicit workspace aliases. Verify the entire source before showing it as already included.
  expect(read).toHaveBeenCalledWith(book.path, undefined)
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
