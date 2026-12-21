// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inspectOfficeFields, applyOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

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
  const scope = await glxOfficeSession({ '报名.xlsx': book.bytes, '通知.docx': notice.bytes, '简报.pptx': external.bytes })
  const source = { path: '报名.xlsx', sheet: '报名', cell: 'C1', mode: 'live' }
  const paragraph = (await scope.links('通知.docx')).paragraphs.find(p => p.text.includes('今年'))!
  const target = await scope.field('通知.docx', { action: 'bind', source, paragraphId: paragraph.id,
    start: paragraph.text.lastIndexOf('40'), text: '40' })
  const prior = (await scope.links('简报.pptx')).fields[0]
  expect(prior.source?.path).toBe('去年.xlsx')
  await scope.field('简报.pptx', { action: 'relink', id: prior.id, source })
  async function check(project: ProjectData, word: number, ppt: number, sheet: string, field: string) {
    const current = (id: string, format: 'docx' | 'pptx') => projectEmbeddedOffice({ id, format, bytes: project.files[id] as Uint8Array })
    const doc = await current('通知.docx', 'docx'), deck = await current('简报.pptx', 'pptx')
    expect(doc.fieldInfo!.paragraphs.map(p => p.text)).toEqual(['去年 40 人，今年 ' + word + ' 人。', '仅见全文'])
    expect(deck.fieldInfo!.paragraphs.some(p => p.text.includes('合计 ' + ppt + ' 人'))).toBe(true)
    expect(deck.fieldInfo!.fields).toMatchObject([{ value: String(ppt), conflict: false }])
    expect(deck.fieldInfo!.fields[0].source).toBeUndefined()
    for (const l of project.bindings.links) expect(l.from).toEqual({ path: '报名.xlsx', sheet, field })
  }
  await check(scope.snapshot(), 41, 41, '报名', 'C1')
  const before = scope.owner.read().undoDepth
  await scope.edit('报名.xlsx', [
    { type: 'sheetRename', sheet: '报名', name: '本期' },
    { type: 'insertRows', sheet: '本期', index: 1, count: 1 },
    { type: 'insertColumns', sheet: '本期', index: 1, count: 1 },
    { sheet: '本期', cell: 'C2', value: 27 },
  ])
  expect(scope.owner.read().undoDepth).toBe(before + 1)
  await check(await scope.save(), 45, 45, '本期', 'D2')
  await check(await scope.history('undo'), 41, 41, '报名', 'C1')
  await scope.history('redo')
  await scope.field('通知.docx', { action: 'unlink', id: target.links!.fields[0].id })
  expect(scope.snapshot().bindings.links.map(link => link.to.path)).toEqual(['简报.pptx'])
  await scope.edit('报名.xlsx', [{ sheet: '本期', cell: 'C2', value: 28 }])
  await check(scope.snapshot(), 45, 46, '本期', 'D2')
}, 30000)
