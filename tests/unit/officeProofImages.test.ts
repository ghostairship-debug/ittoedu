// @vitest-environment node
import { PDFDocument, rgb } from 'pdf-lib'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { renderProofImages } from '../../src/main/workbench/office/officeProofImages'

it('renders one-based print pages with text baselines in the output PNG coordinate space', async () => {
  const doc = await PDFDocument.create()
  const first = doc.addPage([200, 100])
  first.drawText('Heading', { x: 20, y: 70, size: 12 })
  first.drawRectangle({ x: 10, y: 10, width: 10, height: 10, color: rgb(1, 0, 0) })
  doc.addPage([100, 200]).drawText('Second', { x: 25, y: 100, size: 12 })
  const pdf = Buffer.from(await doc.save())
  const images = await renderProofImages(pdf, [2, 1])
  expect(images.map(({ page, width, height }) => [page, width, height])).toEqual([[2, 700, 1400], [1, 1400, 700]])
  expect(images[0].text).toContainEqual({ text: 'Second', x: 175, y: 700 })
  expect(images[1].text).toContainEqual({ text: 'Heading', x: 140, y: 210 })
  const image = sharp(images[1].bytes)
  expect(await image.metadata()).toMatchObject({ format: 'png', width: 1400, height: 700 })
  const pixel = await image.extract({ left: 105, top: 595, width: 1, height: 1 }).removeAlpha().raw().toBuffer()
  expect([...pixel]).toEqual([255, 0, 0])
  await expect(renderProofImages(pdf, [3])).rejects.toThrow('文档共 2 页')
})

it('preserves the caller’s cancellation reason during startup', async () => {
  const controller = new AbortController()
  const result = renderProofImages(new Uint8Array(), [1], controller.signal)
  controller.abort(new Error('cancel proof'))
  await expect(result).rejects.toBe(controller.signal.reason)
})
