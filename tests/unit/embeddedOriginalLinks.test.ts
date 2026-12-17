import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planEmbeddedWorkbookEdit } from '../../src/core/course/embeddedWorkbook'
import { SourceLinkConflict, usedOriginalIds } from '../../src/core/course/embeddedSourceLink'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { changeOfficeLink, insertEmbeddedOffice, projectLinkedOffice } from '../../src/renderer/composition/embeddedOffice'
import { changeWorkbookLink } from '../../src/renderer/composition/embeddedWorkbook'
import * as preview from '../../src/renderer/composition/officePreview'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function notice(prefix: string) {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: prefix + ' 20 人' }] })
  return projectEmbeddedOffice({ id: 'word', format: 'docx', bytes,
    fieldEdit: { type: 'bind', id: 'count', paragraphId: 'p0', start: prefix.length + 1, text: '20', value: '20' } })
}

it('follows two independent copies of invisible Excel → Word originals into PPT, with one undo per workspace save', async () => {
  vi.stubGlobal('desktopAPI', { embeddedOffice: projectEmbeddedOffice, embeddedWorkbook: projectEmbeddedWorkbook })
  vi.spyOn(preview, 'buildEmbeddedOfficeHtml').mockImplementation(async ({ inspection }) => {
    if (inspection.format !== 'pptx') throw new Error('只有演示文稿有视图。')
    return inspection.slides[0].shapes.map(s => s.text).join('')
  })
  const [book, prior, next, slides] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[20]] }] }),
    notice('共有'), notice('本期'),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '共有 20 人' }] }),
  ])
  const [changed, deck] = await Promise.all([
    applyOfficeContent(book.bytes, { format: 'xlsx', operation: 'edit', edits: [{ sheet: '报名', cell: 'A1', value: 25 }] }),
    projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: slides.bytes }),
  ])
  const field = deck.fieldInfo!.paragraphs.find(p => p.text === '共有 20 人')!
  const ppt = await projectEmbeddedOffice({ id: 'ppt', format: 'pptx', bytes: deck.bytes,
    fieldEdit: { type: 'bind', id: 'statement', paragraphId: field.id, start: 0, text: field.text, value: field.text } })
  const project = createBlankCourseProjectV10(), assets: Record<string, Uint8Array> = {}
  const workbookVersion = resourceContentSha256(book.bytes)
  for (const copy of ['a', 'b', 'unused']) {
    const x = 'book-' + copy, w = 'word-' + copy, p = 'ppt-' + copy
    project.assets[x] = { id: x, path: 'workbooks/' + x + '.xlsx', workbookVersion,
      workspaceLink: { mode: 'live', path: '报名.xlsx', version: workbookVersion } }
    project.assets[w] = { id: w, path: 'office/' + w + '.docx', officeVersion: prior.binding.fileVersion,
      workspaceLink: { mode: 'live', path: '通知.docx', version: prior.binding.fileVersion },
      officeCells: { count: { assetId: x, sheet: '报名', cell: 'A1' } } }
    project.assets[p] = { id: p, path: 'office/' + p + '.pptx', officeVersion: ppt.binding.fileVersion,
      officeCells: { statement: { assetId: w, target: { kind: 'field', id: 'count' } } } }
    assets[x] = book.bytes; assets[w] = prior.bytes; assets[p] = ppt.bytes
  }
  // A detached presentation still records its old source. Its stale field
  // should not be rewritten just because another placement uses that Word.
  project.assets.detached = { ...project.assets['ppt-a'], id: 'detached', path: 'office/detached.pptx' }
  assets.detached = ppt.bytes
  const h = await createV10StoreHost(project, { assets, components: {} })
  const { kernel, first, bridge } = h
  const target = () => kernel.captureTarget()
  try {
    const views: string[] = []
    for (const copy of ['a', 'b']) views.push(await insertEmbeddedOffice(kernel, target(), { format: 'pptx', assetId: 'ppt-' + copy }))
    const shown = () => views.map(id => (h.model().project.instances[id].data as { html: string }).html)
    const before = first.read().undoDepth
    expect(usedOriginalIds(h.model().project)).toEqual(new Set(['book-a', 'book-b', 'word-a', 'word-b', 'ppt-a', 'ppt-b']))
    const word = { action: 'refresh' as const, bytes: next.bytes }
    const sheet = { action: 'refresh' as const, bytes: changed.bytes }
    await expect(changeOfficeLink(kernel, target(), { assetId: 'word-unused' }, word, () => true)).rejects.toThrow('无使用位置')
    await expect(changeWorkbookLink(kernel, target(), { assetId: 'book-unused' }, sheet, () => true)).rejects.toThrow('无使用位置')
    for (const copy of ['a', 'b']) await changeOfficeLink(kernel, target(), { assetId: 'word-' + copy }, word, () => true, 'word-save')
    expect(shown()).toEqual(['本期 20 人', '本期 20 人'])
    expect(first.read().undoDepth).toBe(before + 1)
    await bridge.undo()
    expect(shown()).toEqual(['共有 20 人', '共有 20 人'])
    await bridge.redo()
    for (const copy of ['a', 'b']) await changeWorkbookLink(kernel, target(), { assetId: 'book-' + copy }, sheet, () => true, 'book-save')
    expect(first.read().undoDepth).toBe(before + 2)
    expect(shown()).toEqual(['本期 25 人', '本期 25 人'])
    expect(h.model().project.assets.detached.officeVersion).toBe(ppt.binding.fileVersion)
    expect(Object.keys(h.model().project.instances)).toHaveLength(3)
    await bridge.undo()
    expect(shown()).toEqual(['本期 20 人', '本期 20 人'])
    await bridge.redo()
    const a = { assetId: 'book-a' }
    const plan = await planEmbeddedWorkbookEdit(target(), a, { format: 'xlsx', edits: [{ sheet: '报名', cell: 'A1', value: 26 }] },
      projectEmbeddedWorkbook, h.model().project.assets[a.assetId].workbookVersion, projectLinkedOffice)
    await kernel.editCaptured(kernel.capture(plan.edits, target()))
    expect(shown()).toEqual(['本期 26 人', '本期 25 人'])
    await expect(changeWorkbookLink(kernel, target(), a, sheet, () => true)).rejects.toBeInstanceOf(SourceLinkConflict)
    await expect(changeOfficeLink(kernel, target(), { assetId: 'word-a' }, word, () => true)).rejects.toBeInstanceOf(SourceLinkConflict)
    const pending = target()
    await kernel.edit([{ type: 'instance.remove', instanceId: views[1] }])
    await expect(changeWorkbookLink(kernel, pending, { assetId: 'book-b' },
      { action: 'refresh', bytes: book.bytes }, () => true)).rejects.toThrow()
    expect(h.model().project.assets['book-b'].workbookVersion).toBe(resourceContentSha256(changed.bytes))
  } finally { bridge.dispose() }
}, 20000)
