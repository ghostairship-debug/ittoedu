// @vitest-environment node
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createGlxBytes, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createCourseFromPptx } from '../../src/main/workbench/pptxImport/pptxCourseCreation'
import { pptxCourseCanvas } from '../../src/renderer/project/pptxCourseCreation'
import { pptxImportFixture } from '../fixtures/pptxImport'

const xmlWindow = new JSDOM('').window
beforeAll(() => vi.stubGlobal('DOMParser', xmlWindow.DOMParser))
afterAll(() => { vi.unstubAllGlobals(); xmlWindow.close() })

/** The fixture with another page size. */
function withPageSize(bytes: Uint8Array, cx: number, cy: number): Uint8Array {
  const files = unzipSync(bytes)
  files['ppt/presentation.xml'] = strToU8(strFromU8(files['ppt/presentation.xml']!).replace(/<p:sldSz[^>]*\/>/, `<p:sldSz cx="${cx}" cy="${cy}"/>`))
  return zipSync(files)
}

it('preserves the original presentation ratio for standard and custom dimensions', () => {
  const fixture = pptxImportFixture()
  expect(pptxCourseCanvas(fixture)).toEqual({ width: 1280, height: 720 })
  expect(pptxCourseCanvas(withPageSize(fixture, 9144000, 6858000))).toEqual({ width: 1024, height: 768 })
  expect(pptxCourseCanvas(withPageSize(fixture, 6858000, 12192000))).toEqual({ width: 720, height: 1280 })
  expect(pptxCourseCanvas(withPageSize(fixture, 12000000, 6000000))).toEqual({ width: 1280, height: 640 })
})

it('keeps a single full-canvas PPTX original and its media through GLX save and reopen', async () => {
  const bytes = withPageSize(pptxImportFixture({ image: true }), 9144000, 6858000)
  const project = createCourseFromPptx(bytes, join('课件', '第一课.PPTX'), pptxCourseCanvas(bytes))
  expect(project.suggestedName).toBe('第一课.glx')
  expect(project.issues).toEqual([])
  const model = await readGlxModel(await createGlxBytes(project.model))
  const { deck, canvas, manifest } = modelToProjectData(model)
  expect(manifest.title).toBe('第一课')
  expect(deck.pages).toHaveLength(1)
  expect(deck.pages[0]).toMatchObject({ width: 1024, height: 768 })
  expect(canvas.blocks).toHaveLength(1)
  expect(canvas.blocks[0]).toMatchObject({ path: 'files/第一课.PPTX', pageId: deck.pages[0].id,
    frame: { x: 0, y: 0, w: 1024, h: 768 } })
  expect(canvas.states).toHaveLength(0)
  expect(canvas.cameras).toHaveLength(0)
  const original = model.resources.assets[canvas.blocks[0].path]
  expect(Buffer.from(original)).toEqual(Buffer.from(bytes))
  const pptx = unzipSync(original)
  expect(strFromU8(pptx['ppt/slides/_rels/slide1.xml.rels'])).toContain('../media/image.png')
  expect(pptx['ppt/media/image.png'].byteLength).toBeGreaterThan(0)
})
