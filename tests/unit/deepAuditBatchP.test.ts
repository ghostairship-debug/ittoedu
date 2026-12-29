// @vitest-environment node
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFString } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { editPdfFile } from '../../src/main/workbench/mediaFiles/pdfFileEditing'
import { editImageFile } from '../../src/main/workbench/mediaFiles/imageFileEditing'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { ExecutionChangeReviewService } from '../../src/main/workbench/review/ExecutionChangeReviewService'

describe('deepAuditBatchP', () => {
  it('removes radio /Opt entries alongside deleted widgets so selected option survives', async () => {
    const doc = await PDFDocument.create()
    const p1 = doc.addPage([300, 200])
    const p2 = doc.addPage([300, 200])
    const radio = doc.getForm().createRadioGroup('delivery')
    radio.addOptionToPage('pickup', p1, { x: 10, y: 10, width: 20, height: 20 })
    radio.addOptionToPage('mail', p2, { x: 10, y: 10, width: 20, height: 20 })
    radio.select('mail')
    const input = await doc.save({ updateFieldAppearances: false })
    const edited = await editPdfFile(input, [{ type: 'pdf.delete-page', page: 0 }])
    const reopened = await PDFDocument.load(edited.bytes)
    expect(reopened.getForm().getRadioGroup('delivery').getSelected()).toBe('mail')
  })

  it('clears radio /V when the selected option widget is deleted and keeps dropdown /Opt intact', async () => {
    const doc = await PDFDocument.create()
    const p1 = doc.addPage([300, 200])
    const p2 = doc.addPage([300, 200])
    const radio = doc.getForm().createRadioGroup('choice')
    radio.addOptionToPage('pickup', p1, { x: 10, y: 10, width: 20, height: 20 })
    radio.addOptionToPage('mail', p2, { x: 10, y: 10, width: 20, height: 20 })
    radio.select('pickup')
    const dd = doc.getForm().createDropdown('region')
    dd.setOptions(['north', 'south'])
    dd.addToPage(p1, { x: 40, y: 10, width: 80, height: 20 })
    dd.addToPage(p2, { x: 40, y: 10, width: 80, height: 20 })
    // Scalar /Opt on an unrelated radio field must not throw when deleting a page.
    const scalarRadio = doc.getForm().createRadioGroup('scalar')
    scalarRadio.addOptionToPage('only', p2, { x: 130, y: 10, width: 20, height: 20 })
    scalarRadio.acroField.dict.set(PDFName.of('Opt'), PDFString.of('only'))
    const input = await doc.save({ updateFieldAppearances: false })
    const edited = await editPdfFile(input, [{ type: 'pdf.delete-page', page: 0 }])
    const reopened = await PDFDocument.load(edited.bytes)
    expect(reopened.getForm().getRadioGroup('choice').getSelected()).toBeUndefined()
    expect(reopened.getForm().getDropdown('region').getOptions()).toEqual(['north', 'south'])
  })

  it('handles inherited /FT and /Ff and indirect /FT and /V on radio groups', async () => {
    const doc = await PDFDocument.create()
    const p1 = doc.addPage([300, 200])
    const p2 = doc.addPage([300, 200])
    const radio = doc.getForm().createRadioGroup('nested')
    radio.addOptionToPage('pickup', p1, { x: 10, y: 10, width: 20, height: 20 })
    radio.addOptionToPage('mail', p2, { x: 10, y: 10, width: 20, height: 20 })
    radio.select('mail')
    const rDict = radio.acroField.dict
    const indirectFt = doc.context.register(PDFName.of('Btn'))
    const indirectV = doc.context.register(PDFName.of('1'))
    rDict.delete(PDFName.of('FT'))
    rDict.delete(PDFName.of('Ff'))
    rDict.set(PDFName.of('V'), indirectV)
    const wrapper = doc.context.obj({ T: PDFString.of('grp'), FT: indirectFt, Ff: PDFNumber.of(0x8000), Kids: [radio.acroField.ref] })
    const wrapperRef = doc.context.register(wrapper)
    const fields = doc.catalog.lookup(PDFName.of('AcroForm') as any) as any
    const arr = fields.lookup(PDFName.of('Fields'), PDFArray)
    arr.set(0, wrapperRef)
    const input = await doc.save({ updateFieldAppearances: false })
    const edited = await editPdfFile(input, [{ type: 'pdf.delete-page', page: 0 }])
    const reopened = await PDFDocument.load(edited.bytes)
    const reopenedKids = (reopened.catalog.lookup(PDFName.of('AcroForm') as any) as any).lookup(PDFName.of('Fields'), PDFArray)
    const reopenedWrapper = reopened.context.lookup(reopenedKids.get(0)) as any
    const reopenedRadio = reopened.context.lookup(reopenedWrapper.lookup(PDFName.of('Kids'), PDFArray).get(0)) as any
    expect(reopenedRadio.lookup(PDFName.of('Opt'), PDFArray).size()).toBe(1)
    expect(reopenedRadio.lookup(PDFName.of('V'))?.toString()).toBe('/1')
  })

  it('rejects a queued identical extraction immediately on abort while predecessor is pending', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'batch-r-abort-'))
    try {
      let releaseFirst!: () => void
      const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
      let startedFirst!: () => void
      const firstStarted = new Promise<void>(resolve => { startedFirst = resolve })
      let active = 0, maxActive = 0
      const service = new AttachmentService({
        directory: dir,
        extractor: {
          extract: async () => {
            active++
            maxActive = Math.max(maxActive, active)
            try {
              startedFirst()
              await firstGate
              return {
                material: { version: 1, extractorVersion: 'fixture', format: 'pdf',
                  fragments: [{ id: 't', kind: 'text', text: 'ok', locator: { part: 'page', page: 1 } }], assets: [], gaps: [] },
                pageImages: [], totalPages: 1, selectedPages: { from: 1, to: 1 },
              }
            } finally { active-- }
          },
        },
      })
      const original = await service.receiveBytes({ name: 'q.pdf', bytes: Buffer.from('%PDF-1.4\nfixture'), source: { kind: 'paste' } })
      const first = service.extract(original.id)
      await firstStarted
      const c2 = new AbortController()
      const second = service.extract(original.id, { signal: c2.signal })
      c2.abort(new Error('cancelled-immediately'))
      await expect(second).rejects.toThrow('cancelled-immediately')
      // A third identical request arriving before the first finishes must still wait for the first.
      const third = service.extract(original.id)
      // Allow the third request's asynchronous snapshot read to complete before releasing the first.
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(maxActive).toBe(1)
      releaseFirst()
      expect((await first).id).toBeTruthy()
      expect((await third).id).toBeTruthy()
      expect(maxActive).toBe(1)
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('serializes concurrent identical extractions so cancelling both leaves no orphaned batch', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'batch-q-conc-'))
    try {
      const c1 = new AbortController(), c2 = new AbortController()
      let calls = 0
      const service = new AttachmentService({
        directory: dir,
        extractor: {
          extract: async input => {
            calls++
            if (calls === 1) c1.abort()
            if (calls === 2) c2.abort()
            const from = input.fromPage ?? 1
            const to = Math.min(33, from + (input.maxPages ?? 20) - 1)
            return {
              material: {
                version: 1, extractorVersion: 'fixture', format: 'pdf',
                fragments: [{ id: `t-${from}`, kind: 'text', text: `b-${calls}`, locator: { part: 'page', page: from } }],
                assets: [], gaps: [],
              },
              pageImages: [],
              totalPages: 33,
              selectedPages: { from, to },
            }
          },
        },
      })
      const original = await service.receiveBytes({ name: 'conc.pdf', bytes: Buffer.from('%PDF-1.4\nfixture'), source: { kind: 'paste' } })
      await Promise.allSettled([
        service.extract(original.id, { signal: c1.signal }),
        service.extract(original.id, { signal: c2.signal }),
      ])
      await service.prepareConversationRelease({ version: 1, workspaceId: 'w1', conversationId: 'c1', attachmentIds: [original.id] })
      await service.collectConversationReleases([])
      expect((await fs.readdir(path.join(dir, 'snapshots'))).filter(n => n.endsWith('.json'))).toEqual([])
      expect(await fs.readdir(path.join(dir, 'blobs'))).toEqual([])
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('preserves a populated text field with pre-existing empty /Kids when deleting an unrelated page', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([200, 100])
    doc.addPage([200, 100])
    const field = doc.getForm().createTextField('note')
    field.setText('keep-me')
    field.acroField.dict.set(PDFName.of('Kids'), doc.context.obj([]))
    const input = await doc.save({ updateFieldAppearances: false })
    const edited = await editPdfFile(input, [{ type: 'pdf.delete-page', page: 1 }])
    const reopened = await PDFDocument.load(edited.bytes)
    expect(reopened.getForm().getTextField('note').getText()).toBe('keep-me')
  })

  it('materializes default rotation 0 and MediaBox crop before moving a page into a rotated/cropped parent', async () => {
    const doc = await PDFDocument.create()
    const p1 = doc.addPage([200, 100])
    const p2 = doc.addPage([200, 100])
    const parentRef = p2.node.get(PDFName.of('Parent'))
    const nestedParent = doc.context.obj({
      Type: 'Pages',
      Parent: parentRef,
      Kids: [p2.ref],
      Count: 1,
      Rotate: PDFNumber.of(90),
      CropBox: [0, 0, 50, 50],
    })
    const nestedRef = doc.context.register(nestedParent)
    const rootPages = doc.context.lookup(parentRef) as any
    const kids = rootPages.lookup(PDFName.of('Kids'), PDFArray)
    kids.set(1, nestedRef)
    p2.node.set(PDFName.of('Parent'), nestedRef)
    p1.node.delete(PDFName.of('Rotate'))
    p1.node.delete(PDFName.of('CropBox'))
    const input = await doc.save({ useObjectStreams: false })
    // Move p1 to p2's position (index 1), which reparents p1 under the rotated/cropped /Pages node in place.
    const moved = await editPdfFile(input, [{ type: 'pdf.move-page', from: 0, to: 1 }])
    const reopened = await PDFDocument.load(moved.bytes)
    const movedPage = reopened.getPage(1)
    expect(movedPage.getRotation().angle).toBe(0)
    expect(movedPage.getCropBox()).toEqual({ x: 0, y: 0, width: 200, height: 100 })
    expect(PDFString.of('ok').decodeText()).toBe('ok')
  })

  it('keeps opaque edge pixels at alpha 255 for a 5px horizontal mosaic stroke on a 100x100 PNG', async () => {
    const source = await sharp({ create: { width: 100, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer()
    const edited = await editImageFile(source, [{
      type: 'image.mosaic',
      block: 4,
      strokeWidth: 0.05,
      points: [{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }],
    }])
    const { data } = await sharp(edited.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    let minAlpha = 255
    for (let i = 3; i < data.length; i += 4) if (data[i]! < minAlpha) minAlpha = data[i]!
    expect(minAlpha).toBe(255)
  })

  it('reclaims cancelled partial extraction batches (no progress.result) when owning conversation is removed', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'batch-p-cancel-'))
    try {
      const controller = new AbortController()
      let calls = 0
      const service = new AttachmentService({
        directory: dir,
        extractor: {
          extract: async input => {
            calls++
            if (calls === 2) controller.abort()
            const from = input.fromPage ?? 1
            const to = Math.min(33, from + (input.maxPages ?? 20) - 1)
            return {
              material: {
                version: 1, extractorVersion: 'fixture', format: 'pdf',
                fragments: [{ id: `text-${from}`, kind: 'text', text: `b-${calls}`, locator: { part: 'page', page: from } }],
                assets: [], gaps: [],
              },
              pageImages: [],
              totalPages: 33,
              selectedPages: { from, to },
            }
          },
        },
      })
      const original = await service.receiveBytes({ name: 'cancel.pdf', bytes: Buffer.from('%PDF-1.4\nfixture'), source: { kind: 'paste' } })
      await expect(service.extract(original.id, { signal: controller.signal })).rejects.toThrow()
      expect((await fs.readdir(path.join(dir, 'snapshots'))).filter(n => n.endsWith('.json'))).toHaveLength(2)
      await service.prepareConversationRelease({ version: 1, workspaceId: 'w1', conversationId: 'c1', attachmentIds: [original.id] })
      await service.collectConversationReleases([])
      expect((await fs.readdir(path.join(dir, 'snapshots'))).filter(n => n.endsWith('.json'))).toEqual([])
      expect(await fs.readdir(path.join(dir, 'blobs'))).toEqual([])
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('includes office.deepEdit and office.acceptCandidate draft receipts in change review', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'batch-p-review-'))
    try {
      const service = new ExecutionChangeReviewService({ registry: { list: () => [] }, artifacts: {} } as never, dir)
      const makeTool = (callId: string, name: string) => ({
        origin: 'model' as const,
        callId,
        requestId: 'r1',
        call: { name, input: { path: 'a.docx' } },
        state: 'returned' as const,
        result: { kind: 'read' as const, data: { status: 'draft', applied: true, saved: false, path: 'a.docx' } },
      })
      const page = await service.inspect({
        runId: 'run-p',
        tools: [makeTool('t1', 'office.edit'), makeTool('t2', 'office.deepEdit'), makeTool('t3', 'office.acceptCandidate')],
      } as never)
      expect(page.entries.map(e => [e.name, e.status, e.availability])).toEqual([
        ['office.edit', 'applied', 'conflict'],
        ['office.deepEdit', 'applied', 'conflict'],
        ['office.acceptCandidate', 'applied', 'conflict'],
      ])
    } finally {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })
})
