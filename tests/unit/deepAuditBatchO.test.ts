// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { prepareGlxTransfer } from '../../src/core/v2/glxTransfer'
import { sharedPageImport } from '../../src/core/v2/sharedPageImport'
import { buildToc } from '../../src/core/v2/guolingProject'
import { retainScheduleMembers } from '../../src/core/v2/guolingLinkage'
import { originals, prepareExternalMerge } from '../../src/main/workbench/glx/glxExternalMerge'
import { editPdfFile, inspectPdfFile, pdfPagePoint, visiblePdfBox } from '../../src/main/workbench/mediaFiles/pdfFileEditing'
import { MediaFilesService, prepareMediaFileContent } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { placeImage } from '../../src/main/workbench/mediaFiles/imageComposites'
import { editImageFile } from '../../src/main/workbench/mediaFiles/imageFileEditing'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('deepAuditBatchO', () => {
  it('CR-05: complete keyed transfer stays non-partial while subset transfer sets partial', async () => {
    const html = `<main></main><script>
      const stops = ${JSON.stringify([{ key: 'a', title: '甲', text: '1' }, { key: 'b', title: '乙', text: '2' }, { key: 'c', title: '丙', text: '3' }])}
      let at = 0
      function show(to){ at = to; document.querySelector('main').textContent = stops[at].text }
      const next = () => show(at + 1)
      show(0)
    </script>`
    const src = modelToProjectData(createGlxModel({ title: '来源', files: { 'index.html': Buffer.from(html) } }))
    src.deck.pages = sharedPageImport(src.deck.pages[0]!, html, i => 'p' + i)!
    src.deck.toc = buildToc(src.deck.pages)
    const dst = modelToProjectData(createGlxModel({ title: '目标' }))
    const allIds = src.deck.pages.map(p => p.id)

    const source = { documentId: 's', epoch: '1', baseRevision: 1, pageId: src.deck.pages[0]!.id, blockIds: [] }
    const full = await prepareGlxTransfer(src, dst, { source, pageId: dst.deck.pages[0]!.id, pages: allIds }, 'k1')
    const copiedFull = full.next.deck.pages.filter(p => p.view)
    expect(copiedFull).toHaveLength(3)
    expect(copiedFull.some(p => p.view?.partial)).toBe(false)

    const partial = await prepareGlxTransfer(src, dst, { source, pageId: dst.deck.pages[0]!.id, pages: allIds.slice(0, 2) }, 'k2')
    const copiedPartial = partial.next.deck.pages.filter(p => p.view)
    expect(copiedPartial).toHaveLength(2)
    expect(copiedPartial.every(p => p.view?.partial === true)).toBe(true)
  })

  it('CR-04: case-differing schedule member rename drops obsolete casing cleanly', () => {
    const project = modelToProjectData(createGlxModel({
      title: '排期大小写',
      files: { 'schedule.xlsx': Uint8Array.of(1), 'poster.html': Buffer.from('<output id="n">1</output>') },
    }))
    project.bindings.links.push({
      id: 'l1',
      from: { path: 'schedule.xlsx', sheet: '排期', field: 'C2', keyColumn: '场次', keyValue: 'A', valueColumn: '容量' },
      to: { path: 'Poster.html', field: 'n' },
    })
    project.bindings.scheduleGroups = [{
      sourceId: 'sg1', path: 'schedule.xlsx', sheet: '排期', keyColumn: '场次', keyValue: 'A',
      members: [{ path: 'Poster.html', field: 'n', column: '容量' }],
    }]
    const base = originals(project)
    const incoming: Record<string, string | Uint8Array> = { ...base, 'new.html': base['poster.html']! }
    delete incoming['poster.html']
    const plan = prepareExternalMerge({ sessionId: 's1', revision: 1, project, base, incoming })
    const result = plan.apply([])
    retainScheduleMembers(project, result.project, result.moves)
    expect(result.project.bindings.scheduleGroups?.[0]?.members).toEqual([{ path: 'new.html', field: 'n', column: '容量' }])
    expect(result.project.bindings.links[0]?.to.path).toBe('new.html')
  })

  it('BN-01: moving a PDF page preserves inherited rotation and font resources from nested page tree', async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const first = doc.addPage([200, 100])
    const second = doc.addPage([200, 100])
    second.drawText('Inherited', { x: 10, y: 20, font, size: 12 })
    // Move second page's Rotate & Resources up to its parent /Pages node.
    const parent = doc.context.lookup(second.node.get(PDFName.of('Parent'))) as any
    const res = second.node.get(PDFName.of('Resources'))
    parent.set(PDFName.of('Rotate'), PDFNumber.of(90))
    parent.set(PDFName.of('Resources'), res)
    first.node.set(PDFName.of('Rotate'), PDFNumber.of(0))
    second.node.delete(PDFName.of('Rotate'))
    second.node.delete(PDFName.of('Resources'))
    const input = await doc.save({ useObjectStreams: false })
    const moved = await editPdfFile(input, [{ type: 'pdf.move-page', from: 1, to: 0 }])
    const reopened = await PDFDocument.load(moved.bytes)
    expect(reopened.getPage(0).getRotation().angle).toBe(90)
    expect(reopened.getPage(0).node.getInheritableAttribute(PDFName.of('Resources'))).toBeTruthy()
  })

  it('BN-02: deleting a PDF form page removes orphaned widgets and fields while keeping surviving fields', async () => {
    const doc = await PDFDocument.create()
    const p1 = doc.addPage([300, 200])
    const p2 = doc.addPage([300, 200])
    const form = doc.getForm()
    form.createTextField('keepField').addToPage(p1, { x: 10, y: 10, width: 100, height: 20 })
    const email = form.createTextField('email')
    email.setText('secret@example.invalid')
    email.addToPage(p2, { x: 10, y: 10, width: 100, height: 20 })
    const input = await doc.save({ updateFieldAppearances: false })
    const deleted = await editPdfFile(input, [{ type: 'pdf.delete-page', page: 1 }])
    const reopened = await PDFDocument.load(deleted.bytes)
    const names = reopened.getForm().getFields().map(field => field.getName())
    expect(names).toEqual(['keepField'])
  })

  it('BN-03: intersects MediaBox and CropBox for PDF page dimensions and annotation transforms', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([200, 100])
    page.setCropBox(-100, 0, 300, 100)
    const box = visiblePdfBox(page)
    expect(box).toEqual({ x: 0, y: 0, width: 200, height: 100 })
    expect(pdfPagePoint(page, { x: 0, y: 0 })).toEqual([0, 100])
    const info = await inspectPdfFile(await doc.save())
    expect(info.kind === 'pdf' && info.pages[0]).toEqual({ width: 200, height: 100, rotation: 0 })
  })

  it('BN-06: reclaims intermediate extraction batch snapshots and blobs after owning conversation is removed', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'batch-o-bn06-'))
    try {
      let calls = 0
      const service = new AttachmentService({
        directory: dir,
        extractor: {
          extract: async input => {
            calls++
            const from = input.fromPage ?? input.pages?.from ?? 1
            const to = Math.min(33, from + (input.maxPages ?? 20) - 1)
            return {
              material: {
                version: 1, extractorVersion: 'fixture', format: 'pdf',
                fragments: [{ id: `text-${from}`, kind: 'text', text: `batch-${calls}`, locator: { part: 'page', page: from } }],
                assets: [], gaps: [],
              },
              pageImages: [],
              totalPages: 33,
              selectedPages: { from, to },
            }
          },
        },
      })
      const original = await service.receiveBytes({ name: 'book.pdf', bytes: Buffer.from('%PDF-1.4\nfixture'), source: { kind: 'paste' } })
      const combined = await service.extract(original.id)
      const beforeSnaps = (await fs.readdir(path.join(dir, 'snapshots'))).filter(n => n.endsWith('.json'))
      expect(beforeSnaps.length).toBeGreaterThanOrEqual(4)
      await service.prepareConversationRelease({ version: 1, workspaceId: 'w1', conversationId: 'c1', attachmentIds: [original.id, combined.id] })
      await service.collectConversationReleases([])
      const afterSnaps = (await fs.readdir(path.join(dir, 'snapshots'))).filter(n => n.endsWith('.json'))
      const afterBlobs = await fs.readdir(path.join(dir, 'blobs'))
      expect(afterSnaps).toEqual([])
      expect(afterBlobs).toEqual([])
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('BN-07: does not retain a cached ImageFileEditSession when release runs during owner.read', async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()
    const readGate = deferred<Uint8Array>()
    const service = new MediaFilesService({
      read: () => readGate.promise,
      replace: async () => { throw new Error('unused') },
    })
    const binding = { path: 'D:/fixture/img.png', fileVersion: 'v1', bindingVersion: 1 }
    const pending = service.preview(binding, [{ type: 'image.rotate', degrees: 90 }])
    service.release(binding)
    readGate.resolve(png)
    const snapshot = await pending
    expect(snapshot.content.kind).toBe('image')
    expect((service as unknown as { images: Map<string, unknown> }).images.size).toBe(0)
  })

  it('BN-08: rejects an animated PNG overlay even when metadata.pages is undefined', async () => {
    // Minimal two-frame APNG (PNG signature + IHDR + acTL(num_frames=2) + IDAT + IEND)
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ff0000' } }).png().toBuffer()
    const crc = (buf: Buffer) => {
      let c = 0xffffffff
      for (const b of buf) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0) }
      return (c ^ 0xffffffff) >>> 0
    }
    const actlData = Buffer.alloc(8)
    actlData.writeUInt32BE(2, 0)
    actlData.writeUInt32BE(0, 4)
    const typeAndData = Buffer.concat([Buffer.from('acTL'), actlData])
    const len = Buffer.alloc(4); len.writeUInt32BE(8, 0)
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc(typeAndData), 0)
    const apng = Buffer.concat([png.subarray(0, 33), len, typeAndData, checksum, png.subarray(33)])
    await expect(placeImage(
      { type: 'image.place', bytes: apng, rectangle: { x: 0, y: 0, width: 1, height: 1 }, fit: 'contain', opacity: 1 },
      { left: 0, top: 0, width: 2, height: 2 },
    )).rejects.toThrow('单帧')
  })

  it('BN-09: mosaic replaces semi-transparent pixels without inflating alpha', async () => {
    const raw = Buffer.from([
      255, 0, 0, 128,
      0, 0, 255, 128,
    ])
    const source = await sharp(raw, { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer()
    const edited = await editImageFile(source, [{
      type: 'image.mosaic-region',
      block: 2,
      rectangles: [{ x: 0, y: 0, width: 1, height: 1 }],
    }])
    const { data } = await sharp(edited.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    // Both pixels belong to one mosaic block and keep alpha ~128 (never inflated to ~191).
    expect(Math.abs(data[3]! - 128)).toBeLessThanOrEqual(4)
    expect(Math.abs(data[7]! - 128)).toBeLessThanOrEqual(4)
    expect(data[0]).toBe(data[4])
    expect(data[2]).toBe(data[6])
  })

  it('BN-10: recognized PNG containing %PDF-1.7 bytes in metadata stays classified as an image', async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#00ff00' } }).png().toBuffer()
    const textPayload = Buffer.from('Title\0%PDF-1.7')
    const typeAndData = Buffer.concat([Buffer.from('tEXt'), textPayload])
    const len = Buffer.alloc(4); len.writeUInt32BE(textPayload.length, 0)
    let c = 0xffffffff
    for (const b of typeAndData) { c ^= b; for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0) }
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0)
    const crafted = Buffer.concat([png.subarray(0, 33), len, typeAndData, checksum, png.subarray(33)])
    const content = await prepareMediaFileContent(crafted, [])
    expect(content.kind).toBe('image')
  })
})
