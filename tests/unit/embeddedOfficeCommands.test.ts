import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { workspaceEmbeddedInventory } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import {
  changeOfficeLink, commitEmbeddedOffice, editEmbeddedOffice, extractEmbeddedOffice, insertEmbeddedOffice,
  inspectEmbeddedOffice, readEmbeddedOffice, setOfficeView,
} from '../../src/renderer/composition/embeddedOffice'
import { embeddedOfficeRequestSchema, type EmbeddedOfficeRequest, type ExtractOfficeRequest } from '../../src/shared/workbench/embeddedOffice'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

afterEach(() => vi.unstubAllGlobals())

function editor() {
  const extract = vi.fn(async (_file: ExtractOfficeRequest) => true)
  vi.stubGlobal('desktopAPI', {
    // IPC receives typed arrays in the receiver's realm. jsdom's structuredClone uses Node's realm.
    embeddedOffice: (request: EmbeddedOfficeRequest) => projectEmbeddedOffice(embeddedOfficeRequestSchema.parse({
      ...request, bytes: request.bytes && Uint8Array.from(request.bytes),
      replacement: request.replacement && Uint8Array.from(request.replacement),
    })),
    extractOffice: extract,
  })
  return extract
}

it('flushes Word to its original GLX after switching tabs, updating shared views in one undo and leaving a copy alone', async () => {
  const extract = editor()
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel, bridge, first } = h
  try {
    const format = 'docx'
    const id = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, name: '通知.docx' })
    const blank = await readEmbeddedOffice(kernel, id)
    const initial = await editEmbeddedOffice(kernel, id, blank.binding, { format, edits: [
      { type: 'paragraph', index: 0, text: '通知' }, { type: 'insertParagraph', after: 0, text: '周五去春游' },
    ] })
    const assetId = h.model().project.instances[id].authoring!.officeView!.assetId
    const owner = { documentId: first.documentId, epoch: first.read().epoch, assetId }
    const shared = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, assetId })
    await setOfficeView(kernel, shared, { format, start: 2, end: 2 })
    const copy = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, copyOf: assetId })
    const html = (key: string) => (h.model().project.instances[key].data as { html: string }).html
    expect(html(shared)).not.toContain('通知')
    const depth = first.read().undoDepth
    const other = await bridge.create(h.model())
    await editEmbeddedOffice(kernel, id, initial.binding, { format, edits: [{ type: 'paragraph', index: 1, text: '周六去春游' }] }, owner)
    expect(kernel.readView().activeDocumentId).toBe(other.documentId)
    expect(h.registry.get(other.documentId).read().undoDepth).toBe(0)
    expect(first.read().undoDepth).toBe(depth + 1)
    expect(html(id)).toContain('周六去春游')
    expect(html(shared)).toContain('周六去春游')
    expect(html(copy)).toContain('周五去春游')
    await bridge.undo(owner.documentId)
    expect(html(shared)).toContain('周五去春游')
    await bridge.redo(owner.documentId)
    const driver = new CourseV10Driver(), archive = driver.serialize(h.model())
    const { internal } = workspaceEmbeddedInventory(archive)
    expect(internal.find(item => item.id === assetId)?.views.map(view => view.instanceId)).toEqual(expect.arrayContaining([id, shared]))
    expect(internal.find(item => item.id !== assetId)?.views.map(view => view.instanceId)).toEqual([copy])
    const reopened = driver.load(archive)
    if (reopened.kind !== 'course-v10') throw new Error('需要 GLX')
    const read = (key: string) => (reopened.project.instances[key].data as { html: string }).html
    expect(read(id)).toContain('通知')
    expect(read(shared)).not.toContain('通知')
    expect(read(shared)).toContain('周六去春游')
    expect(read(copy)).toContain('周五去春游')
    await extractEmbeddedOffice(kernel, id, owner)
    const file = extract.mock.calls[0][0]
    expect(file.name).toBe('通知.docx')
    expect(inspectOfficeContent(file.bytes, format)).toMatchObject({ paragraphs: [{ text: '通知' }, { text: '周六去春游' }] })
    await expect(readEmbeddedOffice(kernel, copy, owner)).rejects.toThrow('已切换')
  } finally { bridge.dispose() }
})

it('accepts PowerPoint canvas bytes and rejects a late revision even when the same slide is displayed', async () => {
  editor()
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  try {
    const format = 'pptx', name = '行程.pptx'
    const { bytes } = await applyOfficeContent(undefined, { format, operation: 'create', slides: [{ title: '到站' }] })
    const prepared = await inspectEmbeddedOffice(format, name, bytes)
    const { inspection } = prepared
    if (inspection.format !== format) throw new Error('需要演示文稿')
    const slide = inspection.slides[0]
    const id = await insertEmbeddedOffice(h.kernel, h.kernel.captureTarget(),
      { name, format, prepared, range: { format, slidePart: slide.part } })
    const { binding } = await readEmbeddedOffice(h.kernel, id)
    const updated = await applyOfficeContent(bytes, { format, operation: 'edit',
      edits: [{ type: 'text', slide: 0, part: slide.part, partVersion: slide.partVersion,
        shapeId: slide.shapes.find(shape => shape.text === '到站')!.shapeId, text: '集合' }] })
    await commitEmbeddedOffice(h.kernel, id, binding, updated.bytes)
    await expect(commitEmbeddedOffice(h.kernel, id, binding, bytes)).rejects.toThrow('已改变')
    const current = await readEmbeddedOffice(h.kernel, id)
    expect(current.inspection).toMatchObject({ slides: [{ shapes: expect.arrayContaining([expect.objectContaining({ text: '集合' })]) }] })
  } finally { h.bridge.dispose() }
})

it('adopts a workspace Word revision once for both views, discards a late refresh and keeps the full source on unlink', async () => {
  const extract = editor()
  const h = await createV10StoreHost(createBlankCourseProjectV10())
  const { kernel, bridge, first } = h
  try {
    const format = 'docx', path = '通知/集合.docx'
    const source = await applyOfficeContent(undefined, { format, operation: 'create',
      blocks: [{ type: 'paragraph', text: '八点集合' }] })
    const updated = await applyOfficeContent(source.bytes, { format, operation: 'edit',
      edits: [{ type: 'paragraph', index: 0, text: '九点集合' }] })
    const firstId = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, bytes: source.bytes })
    const assetId = h.model().project.instances[firstId].authoring!.officeView!.assetId
    const secondId = await insertEmbeddedOffice(kernel, kernel.captureTarget(), { format, assetId })
    const html = () => [firstId, secondId].map(id => (h.model().project.instances[id].data as { html: string }).html)
    await changeOfficeLink(kernel, kernel.captureTarget(), firstId, { action: 'link', path, mode: 'live', bytes: source.bytes }, () => true)
    const depth = first.read().undoDepth
    const refresh = { action: 'refresh', bytes: updated.bytes } as const
    await expect(changeOfficeLink(kernel, kernel.captureTarget(), secondId, refresh, () => false)).rejects.toThrow('已切换')
    expect(first.read().undoDepth).toBe(depth)
    expect(await changeOfficeLink(kernel, kernel.captureTarget(), secondId, refresh, () => true)).toBe(true)
    expect(first.read().undoDepth).toBe(depth + 1)
    expect(html()).toEqual([expect.stringContaining('九点集合'), expect.stringContaining('九点集合')])
    await bridge.undo()
    expect(html()).toEqual([expect.stringContaining('八点集合'), expect.stringContaining('八点集合')])
    await bridge.redo()
    await changeOfficeLink(kernel, kernel.captureTarget(), firstId, { action: 'unlink' }, () => true)
    expect(h.model().project.assets[assetId].workspaceLink).toBeUndefined()
    await extractEmbeddedOffice(kernel, secondId)
    expect(inspectOfficeContent(extract.mock.calls[0][0].bytes, format)).toMatchObject({ paragraphs: [{ text: '九点集合' }] })
  } finally { bridge.dispose() }
})
