// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import PptxGenJS from 'pptxgenjs'
import sharp from 'sharp'
import { JSDOM } from 'jsdom'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { addGlxPage, importGlxOriginal, insertGlxOriginal, importGlxPptx } from '../../src/main/workbench/glx/GlxInsert'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import { pptxCourseCanvas } from '../../src/renderer/project/pptxCourseCreation'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const directories: string[] = []
const xmlWindow = new JSDOM('').window
beforeAll(() => vi.stubGlobal('DOMParser', xmlWindow.DOMParser))
afterAll(() => { vi.unstubAllGlobals(); xmlWindow.close() })
afterEach(async () => {
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true })
})

async function sourcePptx(withContent: boolean) {
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  const first = pptx.addSlide()
  if (withContent) {
    first.addText('可编辑的中文标题', { x: 1, y: 1, w: 6, h: 1, fontSize: 24 })
    first.addShape(pptx.ShapeType.rect, { x: 1, y: 3, w: 2, h: 1, fill: { color: '2563EB' }, line: { color: '2563EB' } })
  }
  pptx.addSlide()
  return await pptx.write({ outputType: 'uint8array' }) as Uint8Array
}

function nativeSlides(bytes: Uint8Array) {
  const deck = inspectOfficeContent(bytes, 'pptx')
  if (deck.format !== 'pptx') throw new Error('Expected a presentation')
  return deck.slides
}

it.each(['docx', 'pptx'] as const)('imports only the current unsaved %s draft and leaves the disk original alone', async format => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-a0-draft-'))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'owner'))
  const office = new OfficeFileService(host)
  const filename = path.join(directory, '原件.' + format)
  const { bytes } = await applyOfficeContent(undefined, format === 'docx'
    ? { format, operation: 'create', blocks: [{ type: 'paragraph', text: '磁盘原稿' }] }
    : { format, operation: 'create', slides: [{ title: '磁盘原稿' }] })
  await fs.writeFile(filename, bytes)
  const first = await office.bindWorking(filename, true)
  try {
    const { binding } = await office.edit(first, format === 'docx'
      ? { format, operation: 'edit', edits: [{ type: 'paragraph', index: 0, text: '未保存的文字' }] }
      : { format, operation: 'edit', edits: [{ slide: 0, shape: 'title', text: '未保存的文字' }] },
    { actor: 'human' })
    const noPathLookup = async () => { throw new Error('Unexpected disk fallback') }
    await expect(importGlxOriginal(host, { officeDraft: first }, noPathLookup)).rejects.toThrow('草稿已更新')
    const snapshot = await importGlxOriginal(host, { officeDraft: binding }, noPathLookup)
    const original = snapshot.model.resources.assets['files/原件.' + format]
    const inspection = inspectOfficeContent(original, format)
    if (inspection.format === 'docx') expect(inspection.paragraphs[0].text).toBe('未保存的文字')
    else if (inspection.format === 'pptx') expect(inspection.slides[0].shapes.map(shape => shape.text)).toContain('未保存的文字')
    else throw new Error('Wrong original format')
    const target = host.registry.get(snapshot.documentId)
    const placement = { epoch: snapshot.epoch, baseRevision: snapshot.revision, pageId: modelToProjectData(snapshot.model).deck.pages[0].id }
    await expect(insertGlxOriginal(host, target, { officeDraft: first }, placement, noPathLookup)).rejects.toThrow('草稿已更新')
    const placed = await insertGlxOriginal(host, target, { officeDraft: binding }, placement, noPathLookup)
    const project = modelToProjectData(placed.model)
    expect(project.canvas.blocks).toHaveLength(2)
    const second = project.canvas.blocks.at(-1)!
    expect(second.path).not.toBe(project.canvas.blocks[0].path)
    expect(inspectOfficeContent(placed.model.resources.assets[second.path], format)).toEqual(inspection)
    if (format === 'pptx') {
      const converted = await importGlxPptx(host, '旧版转换.pptx', original)
      expect(nativeSlides(converted.model.resources.assets['files/旧版转换.pptx'])).toEqual(nativeSlides(original))
    }
    expect(office.isDraftDirty(filename)).toBe(true)
    expect(await fs.readFile(filename)).toEqual(Buffer.from(bytes))
  } finally {
    await office.closeWorking(filename, true)
    await closeTestDocuments(host)
  }
})

it('embeds the current image rotation and keeps the original untouched', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-image-draft-'))
  directories.push(directory)
  const host = new DocumentHostService(path.join(directory, 'owner'))
  const filename = path.join(directory, '原件.png')
  await sharp({ create: { width: 70, height: 30, channels: 3, background: '#0055bb' } }).png().toFile(filename)
  const binding = await host.artifacts.bind(filename)
  try {
    const snapshot = await importGlxOriginal(host, { mediaDraft: { binding, operations: [{ type: 'image.rotate', degrees: 90 }] } },
      async () => { throw new Error('Unexpected disk fallback') })
    expect(await sharp(snapshot.model.resources.assets['files/原件.png']).metadata()).toMatchObject({ width: 30, height: 70 })
    expect(await sharp(filename).metadata()).toMatchObject({ width: 70, height: 30 })
  } finally { host.artifacts.media.release(binding); await closeTestDocuments(host) }
})

it('keeps the native presentation through GLX page rename, move, delete, undo and independent reopen', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-a0-pages-'))
  directories.push(directory)
  const bytes = await sourcePptx(true)
  const imported = createCourseFromPptx(bytes, '演示导入.pptx', pptxCourseCanvas(bytes))
  const original = 'files/演示导入.pptx'
  const slides = nativeSlides(imported.model.resources.assets[original])
  expect(slides).toHaveLength(2)
  expect(slides[0].shapes).toHaveLength(2)
  expect(slides[0].shapes[0]).toMatchObject({ text: '可编辑的中文标题', editable: expect.arrayContaining(['text']) })
  expect(slides[0].shapes[1]).toMatchObject({ kind: 'shape', editable: expect.arrayContaining(['transform']) })
  expect(slides[1].shapes).toEqual([])
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const cold = new DocumentHostService(path.join(directory, 'cold-recovery'))
  try {
    const { documentId, epoch } = await host.createGlx(imported.model)
    const session = host.registry.get(documentId)
    const read = () => modelToProjectData(session.read().model)
    const first = read().deck.pages[0].id
    const add = async (pageId: string) => {
      await addGlxPage(session, { epoch, pageId, baseRevision: session.readIdentity().revision })
      return read().deck.pages.at(-1)!.id
    }
    const second = await add(first), third = await add(second)
    const order = [third, second, first]
    const moved = await applyProjectEditToSession(session, {
      operationId: 'arrange', expectedRevision: session.readIdentity().revision, operations: [
        { op: 'page.update', pageId: second, patch: { title: '保留空白页' } },
        { op: 'page.move', pageId: third, index: 0 },
        { op: 'page.move', pageId: first, index: 2 },
      ],
    }, { actor: 'human' })
    expect(read().deck.pages.map(page => page.id)).toEqual(order)
    const removed = await applyProjectEditToSession(session, {
      operationId: 'remove', expectedRevision: moved.revision, operations: [{ op: 'page.remove', pageId: first }],
    }, { actor: 'human' })
    expect(read().canvas.blocks).toEqual([])
    expect((await session.execute({ documentId, epoch, baseRevision: removed.revision, actor: 'human',
      operationId: 'undo', mutation: { type: 'undo' } })).status).toBe('applied')
    expect(read().deck.pages.map(page => page.id)).toEqual(order)
    expect(read().canvas.blocks[0]).toMatchObject({ pageId: first, path: original })
    const filename = path.join(directory, '页面管理.glx')
    await host.saveGlx(documentId, filename)
    await closeTestDocuments(host)
    const reopened = await cold.open(filename)
    const { deck, canvas } = modelToProjectData(reopened.model)
    expect(deck.pages.map(page => page.id)).toEqual(order)
    expect(deck.pages[1].title).toBe('保留空白页')
    expect(canvas.blocks).toHaveLength(1)
    expect(canvas.blocks[0]).toMatchObject({ pageId: first, path: original })
    const source = reopened.model.resources.assets[original]
    expect(Buffer.from(source)).toEqual(Buffer.from(bytes))
    expect(nativeSlides(source)).toEqual(slides)
  } finally {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
  }
})

it('retains both blank slides in the editable native package without introducing additional GLX pages', async () => {
  const bytes = await sourcePptx(false)
  const imported = createCourseFromPptx(bytes, '空白演示.pptx', pptxCourseCanvas(bytes))
  const { deck, canvas } = modelToProjectData(imported.model)
  expect(deck.pages).toHaveLength(1)
  expect(canvas.blocks).toHaveLength(1)
  const source = imported.model.resources.assets[canvas.blocks[0].path]
  expect(nativeSlides(source).map(slide => slide.shapes)).toEqual([[], []])
  expect(Buffer.from(source)).toEqual(Buffer.from(bytes))
})
