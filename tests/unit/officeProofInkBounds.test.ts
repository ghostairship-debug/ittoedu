// @vitest-environment node
import { PDFDocument, rgb } from 'pdf-lib'
import { expect, it } from 'vitest'
import { renderProofImages } from '../../src/main/workbench/office/officeProofImages'

it('distinguishes textless Word writing lines from white paper without trimming either page', async () => {
  const doc = await PDFDocument.create()
  const lines = doc.addPage([360, 720])
  for (const y of [612, 648]) {
    lines.drawLine({ start: { x: 36, y }, end: { x: 324, y }, thickness: 0.4, color: rgb(.8, .8, .8) })
  }
  doc.addPage([360, 720])
  const pdf = await doc.save()
  const [ruled, white] = await renderProofImages(pdf, [1, 2], undefined, 'docx')
  for (const page of [ruled, white]) {
    expect(page).toMatchObject({ text: [], width: 700, height: 1400, paperMm: { width: 127, height: 254 } })
  }
  expect(white.inkBoundsMm).toBeNull()
  expect(ruled.inkBoundsMm?.left).toBeCloseTo(12.7, 0)
  expect(ruled.inkBoundsMm?.right).toBeCloseTo(114.3, 0)
  expect(ruled.inkBoundsMm?.top).toBeCloseTo(25.4, 0)
  expect(ruled.inkBoundsMm?.bottom).toBeCloseTo(38.1, 0)
})

it('counts colored fills in the Word estimate and leaves other formats unchanged', async () => {
  const doc = await PDFDocument.create()
  doc.addPage([720, 360]).drawRectangle({ x: 0, y: 0, width: 720, height: 180, color: rgb(1, 1, .9) })
  const pdf = await doc.save()
  const [page] = await renderProofImages(pdf, [1], undefined, 'docx')
  expect(page.paperMm).toEqual({ width: 254, height: 127 })
  expect(page.inkBoundsMm).toEqual({ left: 0, top: 63.5, right: 254, bottom: 127 })
  for (const format of ['xlsx', 'pptx'] as const) {
    const [other] = await renderProofImages(pdf, [1], undefined, format)
    expect(other).not.toHaveProperty('paperMm')
    expect(other).not.toHaveProperty('inkBoundsMm')
  }
})
