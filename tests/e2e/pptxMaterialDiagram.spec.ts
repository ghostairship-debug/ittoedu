import { expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import PptxGenJS from 'pptxgenjs'
import sharp from 'sharp'
import { diagramPng } from '../fixtures/r19LessonMaterials'
import { launchM20, closeM20 } from './helpers/g20M20Harness'

test('an explicit PPTX image read shows the selected diagram and keeps the original picture available', async ({}, info) => {
  const deck = new PptxGenJS()
  deck.layout = 'LAYOUT_16x9'
  const rect = { x: 1, y: 1, w: 3, h: 2 }
  deck.addSlide().addShape(deck.ShapeType.rect, { ...rect, fill: { color: 'EE0000' } })
  const slide = deck.addSlide()
  slide.addShape(deck.ShapeType.rect, { ...rect, fill: { color: '006644' } })
  slide.addImage({ x: 6, y: 1, w: 1, h: 1, data: 'data:image/png;base64,' + Buffer.from(diagramPng()).toString('base64') })
  const bytes = await deck.write({ outputType: 'uint8array' }) as Uint8Array
  const workspace = info.outputPath('workspace')
  mkdirSync(workspace, { recursive: true })
  const { app } = await launchM20({ workspace, directory: info.outputDir, profile: info.outputPath('profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  try {
    const result = await app.evaluate(async ({ app }, input) => {
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json')
      const { attachmentsDesktopService } = load('./dist-electron/main/workbench/attachments/attachmentsDesktopService.js') as
        typeof import('../../src/main/workbench/attachments/attachmentsDesktopService')
      const { readRunMaterial, readMaterialImageSource } = load('./dist-electron/main/workbench/execution/MaterialReadTools.js') as
        typeof import('../../src/main/workbench/execution/MaterialReadTools')
      const { attachments } = await attachmentsDesktopService()
      const source = await attachments.receiveBytes({ name: 'diagram.pptx', bytes: Uint8Array.from(input), source: { kind: 'drop' } })
      const pages = { from: 2, to: 2 }
      const excerpt = await attachments.extract(source.id, { pages, images: 'auto' })
      const ids = new Set([excerpt.id])
      const read = async (cursor?: string) => {
        const result = await readRunMaterial(attachments, ids, 'slide-test', 'material.read',
          { attachmentId: excerpt.id, representation: 'image', pages, cursor }, async () => { throw new Error('No file grant') })
        if (!('sections' in result.data) || 'media' in result.data) throw new Error('Expected an image page')
        const { sections, nextCursor } = result.data
        const first = sections[0], reference = first?.image
        if (!reference || typeof reference !== 'object' || !('resourceId' in reference)
          || typeof reference.resourceId !== 'string' || !cursor && !nextCursor) throw new Error(JSON.stringify(result.data))
        const image = await readMaterialImageSource(attachments, ids, reference.resourceId)
        return { location: first.location, bytes: Buffer.from(image.bytes).toString('base64'), nextCursor }
      }
      const drawn = await read()
      if (!drawn.nextCursor) throw new Error('The original picture is missing')
      return { automatic: excerpt.representations.filter(rep => rep.kind === 'image').map(rep => rep.width), drawn, original: await read(drawn.nextCursor) }
    }, Array.from(bytes))
    expect(result.automatic).toEqual([32])
    expect(result.drawn.location).toMatchObject({ part: 'ppt/slides/slide2.xml', slide: 2, view: 'slide-preview' })
    const png = sharp(Buffer.from(result.drawn.bytes, 'base64'))
    const { width, height } = await png.metadata()
    const pixel = await png.extract({ left: Math.round(width! / 5), top: Math.round(height! / 3), width: 1, height: 1 }).removeAlpha().raw().toBuffer()
    expect([...pixel]).toEqual([0, 102, 68])
    expect(result.original.location).toMatchObject({ part: 'ppt/slides/slide2.xml', slide: 2 })
    expect((await sharp(Buffer.from(result.original.bytes, 'base64')).metadata()).width).toBe(32)
  } finally { await closeM20(app) }
})
