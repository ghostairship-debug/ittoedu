// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { mergeOfficeContent } from '../../src/main/workbench/office/officeDraftMerge'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectPartRelationships } from '../../src/main/workbench/office/officeNativeDependencies'
import { complexPptxFixture } from '../helpers/officeComplexFixture20261103'
import { applyOfficeObjectEdit } from '../../src/main/workbench/office/officeObjectCompiler'

const directories: string[] = []
function returnedWordBody(base: Uint8Array, returned: Uint8Array) {
  const pkg = new OfficePackage(base), part = 'word/document.xml'
  const doc = pkg.xml(part)
  doc.replaceChild(doc.importNode(new OfficePackage(returned).xml(part).documentElement, true), doc.documentElement)
  descendants(doc, NS.word, 'p').forEach((p, i) =>
    p.setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', '1234567' + i))
  pkg.write(part)
  return pkg.save()
}
afterEach(async () => {
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true })
})

describe('Office draft merge', () => {
  it('merges a delayed AI text edit with a human move of the same shape, then undoes only the AI change', async () => {
    const original = (await applyOfficeContent(undefined, { operation: 'create', format: 'pptx', slides: [{ title: 'Before' }] })).bytes
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'office-draft-merge-'))
    directories.push(directory)
    const filename = path.join(directory, 'presentation.pptx')
    await fs.writeFile(filename, original)
    const service = new OfficeFileService(new DocumentHostService(path.join(directory, 'owner')))
    const binding = await service.bindWorking(filename, true)
    const observed = await service.inspect(binding, 'pptx', { actor: 'ai' })
    if (observed.inspection.format !== 'pptx') throw new Error('expected PPTX')
    const slide = observed.inspection.slides[0]!, shape = slide.shapes.find(value => value.text === 'Before')!
    const target = { slide: 0, part: slide.part, partVersion: slide.partVersion, shapeId: shape.shapeId }
    const human = await service.edit(binding, { operation: 'edit', format: 'pptx', edits: [{ ...target, type: 'transform', x: 81 }] }, { actor: 'human' })
    expect((await service.inspect(binding, 'pptx', { actor: 'ai' })).observedBytes).toEqual(observed.observedBytes)
    await expect(service.inspect(binding, 'pptx')).rejects.toThrow('草稿已更新')
    const ai = await service.edit(binding, { operation: 'edit', format: 'pptx', edits: [{ ...target, type: 'text', text: 'After' }] },
      { actor: 'ai', observedBytes: observed.observedBytes, expectedVersion: binding.fileVersion })
    expect(ai.applied).toBe(true)
    expect(ai.inspection).toMatchObject({ slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: 'After', frame: expect.objectContaining({ x: 81 }) })]) }] })
    expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
    const undone = await service.moveHistory(ai.binding, 'undo')
    expect(await service.readWorking(undone.binding)).toEqual(human.observedBytes)
  }, 25_000)

  it('regenerates an Excel formula cache after both inputs changed independently', async () => {
    const base = (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: 'Sheet1', rows: [[1, 2, { formula: 'SUM(A1:B1)' }]] }] })).bytes
    const edit = (cell: string, value: number) => applyOfficeContent(base, { operation: 'edit', format: 'xlsx', edits: [{ sheet: 'Sheet1', cell, value }] })
    const proposed = await edit('A1', 10), latest = await edit('B1', 20)
    const applied = { code: 'xlsx-selected-inputs', message: '仅采用输入值' }
    proposed.diagnostics.push(applied, { code: 'formula-caches-cleared', message: '旧缓存已清除' })
    const merged = await mergeOfficeContent(base, proposed, latest.bytes)
    expect(merged.diagnostics).toEqual([applied])
    expect(inspectOfficeContent(merged.bytes, 'xlsx')).toMatchObject({ sheets: [{ cells: [
      { cell: 'A1', value: 10 }, { cell: 'B1', value: 20 }, { cell: 'C1', formula: 'SUM(A1:B1)', value: 30 },
    ] }] })
  })

  it('keeps ordinal identity for identical Word paragraphs edited independently', async () => {
    const base = (await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', text: 'Same' }, { type: 'paragraph', text: 'Same' }] })).bytes
    const edit = (index: number) => applyOfficeContent(base, { operation: 'edit', format: 'docx', edits: [{ type: 'paragraph', index, text: 'New' }] })
    const proposed = await edit(0), latest = await edit(1)
    const merged = await mergeOfficeContent(base, proposed, latest.bytes)
    expect(inspectOfficeContent(merged.bytes, 'docx')).toMatchObject({ paragraphs: [{ text: 'New' }, { text: 'New' }] })
  })

  it('keeps a local signature and new Word paragraph IDs, but rejects competing edits to the same gate', async () => {
    const { bytes: base } = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', text: '改至西门集合。' }, { type: 'paragraph', text: '年级组' }] })
    const edit = (index: number, text: string) => applyOfficeContent(base, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index, text }] })
    const returned = await edit(0, '改至东门集合。')
    const pkg = new OfficePackage(returned.bytes), part = 'word/document.xml'
    const root = pkg.xml(part).documentElement
    root.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:w16du', 'http://schemas.microsoft.com/office/word/2023/wordml/word16du')
    root.setAttributeNS('http://schemas.openxmlformats.org/markup-compatibility/2006', 'mc:Ignorable', 'w14 w16du')
    const paragraphs = descendants(pkg.xml(part), NS.word, 'p')
    const w14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
    paragraphs[0]!.setAttributeNS(w14, 'w14:paraId', '1F4F8124')
    paragraphs[1]!.setAttributeNS(w14, 'w14:paraId', '481A054A')
    pkg.write(part)
    const incoming = { ...returned, bytes: pkg.save() }
    const local = await edit(1, '六年级组 陈老师')
    const merged = await mergeOfficeContent(base, incoming, local.bytes)
    expect(new OfficePackage(merged.bytes).xml(part).documentElement.lookupNamespaceURI('w16du')).toBe(root.lookupNamespaceURI('w16du'))
    expect(inspectOfficeContent(merged.bytes, 'docx')).toMatchObject({ paragraphs: [
      { text: '改至东门集合。', paraId: '1F4F8124' }, { text: '六年级组 陈老师', paraId: '481A054A' },
    ] })
    const competing = await edit(0, '改至南门集合。')
    await expect(mergeOfficeContent(base, incoming, competing.bytes)).rejects.toMatchObject({ code: 'office-merge-conflict' })
    const agreed = await applyOfficeContent(local.bytes, { operation: 'edit', format: 'docx',
      edits: [{ type: 'replaceRange', start: { paragraph: 0, offset: 2 }, end: { paragraph: 0, offset: 3 },
        paragraphs: [{ runs: [{ text: '东', style: { bold: false, italic: false, underline: false, strike: false } }] }] }] })
    const refreshed = await mergeOfficeContent(base, incoming, agreed.bytes)
    expect(inspectOfficeContent(refreshed.bytes, 'docx')).toMatchObject({ paragraphs: [
      { text: '改至东门集合。', paraId: '1F4F8124' }, { text: '六年级组 陈老师', paraId: '481A054A' },
    ] })
    const styled = await applyOfficeContent(agreed.bytes, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraphStyle', index: 0, style: { alignment: 'right' } }] })
    await expect(mergeOfficeContent(base, incoming, styled.bytes)).rejects.toMatchObject({ code: 'office-merge-conflict' })

    // Word assigned IDs on save. The local author edited a different range in
    // the same sentence before refreshing, splitting the paragraph into runs.
    const signed = await applyOfficeContent(local.bytes, { operation: 'edit', format: 'docx',
      edits: [{ type: 'replaceRange', start: { paragraph: 0, offset: 4 }, end: { paragraph: 0, offset: 6 },
        paragraphs: [{ runs: [{ text: '签到', style: { bold: false, italic: false, underline: false, strike: false } }] }] }] })
    const combined = await mergeOfficeContent(base, incoming, signed.bytes)
    expect(inspectOfficeContent(combined.bytes, 'docx')).toMatchObject({ paragraphs: [
      { text: '改至东门签到。', paraId: '1F4F8124' }, { text: '六年级组 陈老师', paraId: '481A054A' },
    ] })
  })

  it('keeps the returned Word run formatting when a concurrent edit starts on its boundary', async () => {
    const create = (text: string) => applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', text }] })
    const base = await create('改至西门集合。')
    const local = await applyOfficeContent(base.bytes, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index: 0, text: '改至西门签到。' }] })
    const returned = await applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [{
      type: 'paragraph', runs: [{ text: '改至东门' }, { text: '集合', bold: true, color: 'C00000' }, { text: '。' }],
    }] })
    const combined = await mergeOfficeContent(base.bytes, { ...returned, bytes: returnedWordBody(base.bytes, returned.bytes) }, local.bytes)
    expect(inspectOfficeContent(combined.bytes, 'docx')).toMatchObject({ paragraphs: [{ text: '改至东门签到。',
      runs: [{ text: '改至东门' }, { text: '签到', style: { bold: true, color: 'C00000' } }, { text: '。' }] }] })
  })

  it.each([
    { reason: 'shared context', before: ['甲班去北门集合。', '乙班去北门集合。'],
      edited: ['甲班去北门签到。', '乙班去北门集合。'], saved: ['丙班去北门集合。', '甲班去北门集合。'] },
    { reason: 'reordered headings', before: ['甲班', '周一西门集合。', '乙班', '周二东门集合。'],
      edited: ['甲班', '周一西门签到。', '乙班', '周二东门集合。'], saved: ['乙班', '周一东门集合。', '甲班', '周二西门集合。'] },
  ])('does not assign a newly numbered Word paragraph by position with $reason', async ({ before, edited, saved }) => {
    const create = (texts: string[]) => applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: texts.map(text => ({ type: 'paragraph' as const, text })) })
    const { bytes: base } = await create(before)
    const index = before.findIndex((text, i) => text !== edited[i])
    const local = await applyOfficeContent(base, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index, text: edited[index]! }] })
    const returned = await create(saved)
    await expect(mergeOfficeContent(base, { ...returned, bytes: returnedWordBody(base, returned.bytes) }, local.bytes))
      .rejects.toMatchObject({ code: 'office-merge-conflict', location: expect.stringContaining('word/document.xml') })
  })

  it('does not transfer an edit to the other class when identical directions move with their headings', async () => {
    const create = (names: string[]) => applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: names.map(text => ({ type: 'paragraph' as const, text })) })
    const { bytes } = await create(['一班', '西门', '二班', '西门'])
    const reordered = await create(['二班', '西门', '一班', '西门'])
    const local = await applyOfficeContent(bytes, { operation: 'edit', format: 'docx',
      edits: [{ type: 'paragraph', index: 1, text: '东门' }] })
    await expect(mergeOfficeContent(bytes, reordered, local.bytes)).rejects.toThrow('无法确定并发修改的归属')
    await expect(mergeOfficeContent(bytes, local, reordered.bytes)).rejects.toThrow('无法确定并发修改的归属')
  })

  it('rejects a new reference to a chart dependency that changed since observation', async () => {
    const base = await complexPptxFixture(), part = 'ppt/slides/slide1.xml'
    const proposal = new OfficePackage(base), slide = proposal.xml(part)
    const chart = descendants(slide, NS.slide, 'graphicFrame')[0]!
    const copied = chart.cloneNode(true) as Element
    descendants(copied, NS.slide, 'cNvPr')[0]!.setAttribute('id', '99')
    chart.parentNode!.appendChild(copied)
    proposal.write(part)
    const latest = new OfficePackage(base)
    const relation = inspectPartRelationships(latest, part).find(value => value.type.endsWith('/chart'))!
    const values = latest.xml(relation.part!).getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/chart', 'v')
    values[0]!.textContent = 'Other series'
    latest.write(relation.part!)
    const newReference = proposal.save(), changedChart = latest.save()
    await expect(mergeOfficeContent(base, { format: 'pptx', bytes: newReference, changedParts: [part], diagnostics: [] }, changedChart))
      .rejects.toThrow(`${part}#${relation.id}。 新引用的依赖部件已修改：${relation.part}`)
    await expect(mergeOfficeContent(base, { format: 'pptx', bytes: changedChart, changedParts: [relation.part!], diagnostics: [] }, newReference))
      .rejects.toThrow(`${part}#${relation.id}。 新引用的依赖部件已修改：${relation.part}`)
  })

  it('reallocates Excel shared style indices while preserving both independently formatted cells', async () => {
    const base = (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
      sheets: [{ name: 'Sheet1', rows: [[1, 2]] }] })).bytes
    const proposed = { format: 'xlsx' as const, target: { sheet: 'Sheet1', cell: 'A1' }, style: { numberFormat: '0.00' } }
    const latest = await applyOfficeObjectEdit(base, { format: 'xlsx', target: { sheet: 'Sheet1', cell: 'B1' }, style: { numberFormat: '0.000' } })
    const merged = await mergeOfficeContent(base, await applyOfficeObjectEdit(base, proposed), latest.bytes, proposed)
    expect(inspectOfficeContent(merged.bytes, 'xlsx')).toMatchObject({ sheets: [{ cells: [
      { cell: 'A1', value: 1, display: '1.00' }, { cell: 'B1', value: 2, display: '2.000' },
    ] }] })
    expect((await mergeOfficeContent(base, await applyOfficeObjectEdit(base, proposed), merged.bytes, proposed)).changedParts).toEqual([])
  })
})
