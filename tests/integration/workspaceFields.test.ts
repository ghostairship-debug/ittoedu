// @vitest-environment node
import { expect, it } from 'vitest'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { NS, OfficePackage, descendants } from '../../src/main/workbench/office/officePackage'
import { applyOfficeFields, hasOfficeFields, inspectOfficeFields, projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { officeSourceLabel, type OfficeWordSource } from '../../src/shared/workbench/officeFields'
import { complexPptxFixture } from '../helpers/officeComplexFixture20261103'

const source = { path: '数据/报名 & 费用.xlsx', sheet: '汇总', cell: 'F1', mode: 'manual' } as const

it('keeps the selected Word occurrence linked across edits, refresh, a manual override and unlink', async () => {
  const original = await createDocx({ format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: '去年 70%，今年 70%。' }, { type: 'paragraph', text: '不动' },
  ] })
  const { bytes } = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [
    { type: 'textStyle', index: 0, from: 10, to: 12, style: { bold: true } },
  ] })
  const first = inspectOfficeFields(bytes).paragraphs[0]
  const selection = { type: 'bind', paragraphId: first.id, start: first.text.lastIndexOf('70%'), text: '70%', source, value: '75%' } as const
  expect(() => applyOfficeFields(bytes, { ...selection, start: 1 })).toThrow(/选区/)
  expect(() => applyOfficeFields(bytes, { ...selection, source: { ...source, path: '../名单.xlsx' } })).toThrow()
  const linked = applyOfficeFields(bytes, selection)
  expect(hasOfficeFields(new OfficePackage(linked.bytes))).toBe(true)
  const { id } = linked.inspection.fields[0]
  const insertion = await applyOfficeContent(linked.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'insertParagraph', after: -1, text: '新标题' },
  ] })
  const live = applyOfficeFields(insertion.bytes, { type: 'mode', id, mode: 'live', value: '100%' })
  const reopened = inspectOfficeFields(live.bytes)
  expect(reopened.paragraphs.map(p => p.text)).toEqual(['新标题', '去年 70%，今年 100%。', '不动'])
  expect(reopened.fields).toMatchObject([{ id, source: { ...source, mode: 'live' }, lastValue: '100%', conflict: false }])
  const word = inspectOfficeContent(live.bytes, 'docx')
  if (word.format !== 'docx') throw new Error('Word expected')
  expect(word.paragraphs[1].runs?.some(r => r.style.bold && r.text.includes('0'))).toBe(true)
  const human = await applyOfficeContent(live.bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 1, text: '去年 70%，今年 95%。' },
  ] })
  const refused = applyOfficeFields(human.bytes, { type: 'refresh', values: { [id]: '80%' } })
  expect(refused).toMatchObject({ changed: false, conflicts: [id], inspection: { fields: [{ value: '95%', conflict: true }] } })
  const attempted = applyOfficeFields(human.bytes, { type: 'relink', id, source: { ...source, cell: 'G2' }, value: '80%' })
  expect(attempted).toMatchObject({ changed: false, conflicts: [id], inspection: { fields: [{ source: { cell: 'F1' }, value: '95%' }] } })
  const detached = applyOfficeFields(human.bytes, { type: 'unlink', id })
  expect(inspectOfficeFields(detached.bytes).fields).toEqual([])
  expect(detached.inspection.paragraphs[1].text).toBe('去年 70%，今年 95%。')
})

it('pins the selected field to a Git revision, changes its source and drops the pin when following live values', async () => {
  const original = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '实报 41' }] })
  const p = inspectOfficeFields(original).paragraphs[0]
  const linked = applyOfficeFields(original, { type: 'bind', paragraphId: p.id, start: 3, text: '41', source, value: '41' })
  const { id } = linked.inspection.fields[0]
  const target = { ...source, path: '归档/报名.xlsx', mode: 'pinned' } as const
  expect(() => applyOfficeFields(linked.bytes, { type: 'relink', id, source: target, value: '40' })).toThrow(/固定版本/)
  const pinned = { ...target, commit: 'a'.repeat(40) }
  const fixed = applyOfficeFields(linked.bytes, { type: 'relink', id, source: pinned, value: '40' })
  expect(inspectOfficeFields(fixed.bytes).fields[0]).toMatchObject({ id, source: pinned, value: '40' })
  const live = applyOfficeFields(fixed.bytes, { type: 'mode', mode: 'live', id, value: '45' })
  expect(inspectOfficeFields(live.bytes).fields[0].source).toEqual({ ...target, mode: 'live' })
  expect(live.inspection.paragraphs[0].text).toBe('实报 45')
})

it('updates only requested PowerPoint fields, keeps layout and supports an independent manual edit', async () => {
  const bytes = await complexPptxFixture()
  const p = inspectOfficeFields(bytes).paragraphs.find(p => p.text === 'Complex original title')!
  expect(p).toMatchObject({ slide: 0, paragraph: 0 })
  const first = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: 0, text: 'Complex', source, value: '41' })
  const second = applyOfficeFields(first.bytes, { type: 'bind', paragraphId: p.id, start: 3, text: 'original', source: { ...source, cell: 'F2' }, value: '41' })
  const [a, b] = inspectOfficeFields(second.bytes).fields
  const changed = applyOfficeFields(second.bytes, { type: 'refresh', values: { [b.id]: '42' } })
  expect(changed.inspection.paragraphs[0].text).toBe('41 42 title')
  expect(applyOfficeFields(changed.bytes, { type: 'refresh', values: { [b.id]: '42' } }).changed).toBe(false)
  const human = await applyOfficeContent(changed.bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 0, shape: 'title', text: '99 42 title' },
  ] })
  const refreshed = applyOfficeFields(human.bytes, { type: 'refresh', values: { [a.id]: '43', [b.id]: '44' } })
  expect(refreshed.conflicts).toEqual([a.id])
  const detached = applyOfficeFields(refreshed.bytes, { type: 'unlink', id: a.id })
  expect(inspectOfficeFields(detached.bytes).fields).toMatchObject([{ id: b.id, value: '44' }])
  expect(detached.inspection.paragraphs[0].text).toBe('99 44 title')
  const pkg = new OfficePackage(detached.bytes)
  expect(descendants(pkg.xml('ppt/slides/slide1.xml'), NS.slide, 'timing')).toHaveLength(1)
  expect(detached.inspection.paragraphs.at(-1)?.text).toBe('Untouched second page')
})

it('keeps Word references distinct from cell links through a same-value relink and refresh in PowerPoint', async () => {
  const bytes = await complexPptxFixture()
  const p = inspectOfficeFields(bytes).paragraphs[0]
  const title: OfficeWordSource = { kind: 'docx', path: '汇报/通知.docx', mode: 'pinned', commit: 'a'.repeat(40), target: { kind: 'title' } }
  const bound = applyOfficeFields(bytes, { type: 'bind', paragraphId: p.id, start: 0, text: 'Complex', source: title, value: '春游' })
  const id = bound.inspection.fields[0].id
  const mixed = applyOfficeFields(bound.bytes, { type: 'bind', paragraphId: p.id, start: 3, text: 'original', source, value: '75%' })
  expect(inspectOfficeFields(mixed.bytes).fields.map(field => officeSourceLabel(field.source))).toEqual(['文档主标题', '汇总!F1'])
  const following = applyOfficeFields(mixed.bytes, { type: 'mode', id, mode: 'live', value: '春游' })
  expect(following.inspection.fields[0].source).toEqual({ kind: 'docx', path: title.path, mode: 'live', target: title.target })
  expect(() => projectEmbeddedFields(new OfficePackage(following.bytes), { type: 'convertMany', values: { [id]: '春游' } })).toThrow(/Excel/)
  const paragraph: OfficeWordSource = { kind: 'docx', path: title.path, mode: 'live', target: { kind: 'paragraph', paraId: 'B2147843' } }
  const moved = applyOfficeFields(following.bytes, { type: 'relink', id, source: paragraph, value: '春游' })
  expect(moved.changed).toBe(true)
  expect(officeSourceLabel(inspectOfficeFields(moved.bytes).fields[0].source)).toBe('段落 B2147843')
  const first = applyOfficeFields(moved.bytes, { type: 'relink', id, source: { ...paragraph, target: { kind: 'field', id: 'a' } }, value: '春游' })
  const next = applyOfficeFields(first.bytes, { type: 'relink', id, source: { ...paragraph, target: { kind: 'field', id: 'b' } }, value: '春游' })
  const refreshed = applyOfficeFields(next.bytes, { type: 'refresh', values: { [id]: '春游延期' } })
  const reopened = inspectOfficeFields(refreshed.bytes)
  expect(reopened.fields[0].source).toMatchObject({ target: { kind: 'field', id: 'b' } })
  expect(officeSourceLabel(reopened.fields[0].source)).toBe('关联字段所在段落')
  expect(reopened.paragraphs[0].text).toBe('春游延期 75% title')
  const detached = applyOfficeFields(refreshed.bytes, { type: 'unlink', id })
  expect(inspectOfficeFields(detached.bytes).fields).toMatchObject([{ source }])
})

it('marks both copies of a pasted Word field ambiguous while leaving unrelated original ids usable', async () => {
  const bytes = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '共 41 人' }] })
  const p = inspectOfficeFields(bytes).paragraphs[0]
  const selection = { type: 'bind', paragraphId: p.id, start: 2, text: '41', source, value: '41' } as const
  expect(() => applyOfficeFields(bytes, { ...selection, source: { kind: 'docx', mode: 'live', path: '通知.docx', target: { kind: 'title' } } })).toThrow(/演示文稿/)
  const linked = applyOfficeFields(bytes, selection)
  const id = linked.inspection.fields[0].id
  const pkg = new OfficePackage(linked.bytes), part = pkg.main()
  const para = descendants(pkg.xml(part), NS.word, 'p')[0]
  const copy = para.cloneNode(true) as Element
  para.parentNode!.insertBefore(copy, para)
  const literal = para.cloneNode(true) as Element
  const tag = descendants(literal, NS.word, 'tag')[0]
  tag.setAttributeNS(NS.word, 'w:val', tag.getAttributeNS(NS.word, 'val')!.replace(id, id + '-2'))
  para.parentNode!.insertBefore(literal, para.nextSibling)
  pkg.write(part)
  const fields = inspectOfficeFields(pkg.save()).fields
  expect(fields.map(f => f.duplicateId)).toEqual([true, true, undefined])
  expect(fields[2].id).toBe(id + '-2')
  expect(new Set(fields.map(f => f.id)).size).toBe(3)
})

it('moves only the selected Excel links together, retaining handwritten values, history pins and prior readings', async () => {
  const bytes = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '41 42 43 44' }] })
  const paragraphId = inspectOfficeFields(bytes).paragraphs[0].id
  let draft = bytes
  for (const [i, mode] of (['live', 'manual', 'pinned', 'live'] as const).entries()) {
    const text = String(41 + i)
    draft = applyOfficeFields(draft, { type: 'bind', paragraphId, start: i * 3, text, value: text,
      source: { ...source, cell: 'F' + (i + 1), mode, ...(mode === 'pinned' && { commit: 'b'.repeat(40) }) },
      adoptedVersion: 'prior-' + i }).bytes
  }
  const human = await applyOfficeContent(draft, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: '99 42 43 44' }] })
  const before = inspectOfficeFields(human.bytes)
  const [a, b, pin] = before.fields
  const move = { type: 'relocate', from: process.platform === 'win32' ? source.path.toUpperCase() : source.path,
    to: '正式数据/每日统计.xlsx', fieldIds: [a.id, b.id] } as const
  const relocate = (fieldIds: string[], from = move.from, to: string = move.to) =>
    applyOfficeFields(human.bytes, { ...move, fieldIds, from, to })
  expect(() => relocate([a.id, pin.id])).toThrow(/固定版本/)
  expect(() => relocate([a.id, 'missing'])).toThrow(/字段或原路径/)
  expect(() => relocate([a.id], '不同目录/表.xlsx')).toThrow(/字段或原路径/)
  expect(() => relocate([a.id], move.from, '改为通知.docx')).toThrow()
  const revised = relocate([...move.fieldIds])
  expect(revised.changed).toBe(true)
  expect(inspectOfficeFields(revised.bytes)).toEqual({
    ...before, fields: before.fields.map((field, i) => i < 2 ? { ...field, source: { ...field.source, path: move.to } } : field),
  })
  expect(revised.inspection.fields[0]).toMatchObject({ value: '99', lastValue: '41', conflict: true, adoptedVersion: 'prior-0' })
})

it('detaches only the requested external fields, preserving manual text, pinned readings and internal references', async () => {
  const bytes = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '41 42 43 44' }] })
  const pkg = new OfficePackage(bytes), paragraphId = inspectOfficeFields(pkg).paragraphs[0].id
  projectEmbeddedFields(pkg, { type: 'bind', paragraphId, start: 9, text: '44', id: 'internal', value: '44' })
  let draft = pkg.save()
  for (const [i, mode] of (['live', 'manual', 'pinned'] as const).entries()) {
    const text = String(41 + i)
    draft = applyOfficeFields(draft, { type: 'bind', paragraphId, start: i * 3, text, value: text,
      source: { ...source, mode, ...(mode === 'pinned' && { commit: 'a'.repeat(40) }) } }).bytes
  }
  const human = await applyOfficeContent(draft, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: '99 42 43 44' }] })
  const [conflict, keep, pin] = inspectOfficeFields(human.bytes).fields
  expect(conflict.conflict).toBe(true)
  const unlink = (fieldIds: string[]) => applyOfficeFields(human.bytes, { type: 'unlinkMany', fieldIds })
  expect(() => unlink([conflict.id, 'internal'])).toThrow('重新选择')
  const detached = unlink([pin.id, conflict.id])
  expect(detached.inspection.fields).toEqual([keep])
  expect(detached.inspection.paragraphs[0].text).toBe('99 42 43 44')
  expect(projectEmbeddedFields(new OfficePackage(detached.bytes)).fields.map(f => f.id)).toEqual([keep.id, 'internal'])
})
