// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createGlxBytes, createGlxModel, readGlxModel } from '@/core/drivers/GlxV2Driver'
import { modelToProjectData } from '@/core/v2/glxDocumentModel'
import { DEFAULT_SLIDE_CANVAS, isValidSlideCanvas, SLIDE_CANVAS_PRESETS, slideCanvasSchema } from '@/shared/slideCanvas'

describe('M19 Slide canvas contract', () => {
  it('accepts every preset and rejects out-of-range or fractional sizes', () => {
    for (const preset of SLIDE_CANVAS_PRESETS) expect(isValidSlideCanvas({ width: preset.width, height: preset.height })).toBe(true)
    expect(slideCanvasSchema.safeParse({ width: 100, height: 720 }).success).toBe(false)
    expect(slideCanvasSchema.safeParse({ width: 1280.5, height: 720 }).success).toBe(false)
    expect(slideCanvasSchema.safeParse({ width: 1280, height: 9000 }).success).toBe(false)
    expect(slideCanvasSchema.safeParse({ width: 1280, height: 720, depth: 1 }).success).toBe(false)
  })

  it('keeps the selected page dimensions through a real GLX save, with the standard size for new pages', async () => {
    for (const canvas of [undefined, { width: 720, height: 1280 }]) {
      const model = createGlxModel({ title: '画布', canvas })
      const project = modelToProjectData(await readGlxModel(await createGlxBytes(model)))
      expect(project.deck.pages[0]).toMatchObject(canvas ?? DEFAULT_SLIDE_CANVAS)
    }
  })
})
