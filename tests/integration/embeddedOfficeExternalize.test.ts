// @vitest-environment node
import { expect, it } from 'vitest'
import { embeddedOffice } from '../../src/main/workbench/office/embeddedOffice'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, inspectOfficeFields, projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { embeddedOfficeRequestSchema } from '../../src/shared/workbench/embeddedOffice'
import { wordSources } from '../../src/shared/workbench/wordSources'

const source = { path: '报名 (2).xlsx', sheet: '人数', cell: 'B2', mode: 'live' } as const

it('exports a linked Word sentence and its PPT consumer while keeping manual text and removing unrelated tags', async () => {
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '人数 41，原数 32，其他 50' }] })
  const styled = await applyOfficeContent(doc.bytes, { format: 'docx', operation: 'edit',
    edits: [{ type: 'textStyle', index: 0, from: 3, to: 5, style: { bold: true } }] })
  const old = applyOfficeFields(styled.bytes, { type: 'bind', paragraphId: 'p0', start: 9, text: '32',
    value: '32', source: { ...source, path: '旧来源.xlsx', mode: 'pinned', commit: 'b'.repeat(40) } })
  const pkg = new OfficePackage(old.bytes)
  projectEmbeddedFields(pkg, { type: 'bind', id: 'count', paragraphId: 'p0', start: 3, text: '41', value: '41' })
  projectEmbeddedFields(pkg, { type: 'bind', id: 'skip', paragraphId: 'p0', start: 15, text: '50', value: '50' })
  const text = '人数 49，原数 32，其他 50'
  const manual = await applyOfficeContent(pkg.save(), { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] })
  const word = await embeddedOffice(embeddedOfficeRequestSchema.parse({ id: 'doc', format: 'docx', bytes: manual.bytes,
    fieldEdit: { type: 'externalize', links: { count: { source, adoptedVersion: 'exportedBook' } } } }))
  expect(word.fieldInfo!.fields).toMatchObject([{ id: 'count', value: '49', lastValue: '41', conflict: true, source, adoptedVersion: 'exportedBook' }])
  expect(inspectOfficeFields(word.bytes).fields).toEqual(word.fieldInfo!.fields)
  expect(applyOfficeFields(word.bytes, { type: 'refresh', values: { count: '51' } }).conflicts).toEqual(['count'])
  if (word.inspection.format !== 'docx') throw new Error('Expected Word')
  expect(word.inspection.paragraphs[0].runs!.some(run => run.text === '49' && run.style.bold)).toBe(true)
  const target = { kind: 'field', id: 'count' } as const
  expect(wordSources(word.inspection, word.fieldInfo!.fields).value(target)).toBe(text)

  const ppt = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: text }] })
  const slides = new OfficePackage(ppt.bytes)
  const paragraphId = inspectOfficeFields(slides).paragraphs.find(p => p.text === text)!.id
  projectEmbeddedFields(slides, { type: 'bind', id: 'summary', paragraphId, start: 0, text, value: text })
  const link = { source: { kind: 'docx', path: '通知.docx', target, mode: 'live' }, adoptedVersion: word.binding.fileVersion } as const
  const exported = await embeddedOffice(embeddedOfficeRequestSchema.parse({ id: 'deck', format: 'pptx', bytes: slides.save(),
    fieldEdit: { type: 'externalize', links: { summary: link } } }))
  expect(inspectOfficeFields(exported.bytes).fields).toMatchObject([{ id: 'summary', value: text, lastValue: text, ...link }])
  const refresh = applyOfficeFields(exported.bytes, { type: 'refresh', values: { summary: '更新后的通知' } })
  expect(refresh.inspection.fields[0].value).toBe('更新后的通知')
})

it('rejects missing, external and ambiguous ids before modifying the package', async () => {
  const doc = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '41' }] })
  const linked = applyOfficeFields(doc.bytes, { type: 'bind', paragraphId: 'p0', start: 0, text: '41', value: '41', source })
  const id = linked.inspection.fields[0].id, pkg = new OfficePackage(linked.bytes)
  const exportId = (key: string) => projectEmbeddedFields(pkg, { type: 'externalize', links: { [key]: { source } } })
  expect(() => exportId('missing')).toThrow('找不到')
  expect(() => exportId(id)).toThrow('外部关联')
  expect(pkg.changed.size).toBe(0)
  projectEmbeddedFields(pkg, { type: 'convert', id, value: '41' })
  const p = descendants(pkg.xml(pkg.main()), NS.word, 'p')[0]
  p.parentNode!.insertBefore(p.cloneNode(true), p)
  expect(() => exportId(id)).toThrow('重复')
  expect(() => exportId(id + '-2')).toThrow('重复')
  const plain = projectEmbeddedFields(pkg, { type: 'externalize', links: {} })
  expect(plain.fields).toEqual([])
  expect(plain.paragraphs.map(p => p.text)).toEqual(['41', '41'])
})
