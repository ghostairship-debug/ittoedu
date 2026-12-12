import { describe, expect, it } from 'vitest'
import { maskBounds, maskSamples, selectionBounds, type Mask } from '../../src/renderer/workbench/regions/regionGeometry'
import { freezeRegionTargets, resolveRegionTargets } from '../../src/renderer/workbench/regions/regionTargets'
import { visualRegionSchema } from '../../src/shared/workbench/visualRegion'

describe('visual citations', () => {
  it('clips the pen radius and reverse rectangles to the frozen viewport', () => {
    expect(selectionBounds([{ mode: 'rectangle', start: { x: 8, y: 9.3 }, end: { x: 3, y: 4 } },
      { mode: 'brush', size: 6, points: [{ x: 1, y: 1 }] }], { width: 20, height: 20 })).toEqual({ x: 0, y: 0, width: 8, height: 10 })
    expect(selectionBounds([], { width: 20, height: 20 })).toBeUndefined()
  })
  it('does not select objects or probe iframe positions in the gaps of a freehand stroke', async () => {
    const mask: Mask = { crop: { x: 8, y: 10, width: 80, height: 60 }, rgba: new Uint8ClampedArray(80 * 60 * 4) }
    mask.rgba[3] = mask.rgba[mask.rgba.length - 1] = 255
    expect(maskBounds(mask, { x: 20, y: 21, width: 50, height: 40 })).toBeUndefined()
    expect(maskSamples(mask, mask.crop)).toEqual([{ x: 8.5, y: 10.5 }, { x: 87.5, y: 69.5 }])
    const root = document.createElement('div')
    for (const [x, y, name, value] of [[8, 10, 'component-instance', 'front'], [40, 40, 'paragraph-index', '1'], [85, 68, 'flow-block-id', 'end']] as const) {
      const node = document.createElement('div')
      node.setAttribute('data-' + name, value); node.textContent = 'private body'
      node.getBoundingClientRect = () => new DOMRect(x + 50, y + 100, 10, 10)
      root.append(node)
    }
    const viewport = { x: 50, y: 100, width: 100, height: 100 }
    const frozen = freezeRegionTargets(root, viewport)
    root.replaceChildren()
    const result = await resolveRegionTargets(frozen, viewport, mask)
    expect(result.candidates.map(item => item.id)).toEqual(['front', 'end'])
    expect(result.candidates[0].cropPermille).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(JSON.stringify(result)).not.toContain('private body')
  })
  it('refuses invalid crops and authorization fields', () => {
    const input = { mode: 'brush', viewport: { width: 10, height: 10 }, crop: { x: 2, y: 4, width: 8, height: 6 }, candidates: [], capturedAt: 1 }
    expect(visualRegionSchema.safeParse(input).success).toBe(true)
    expect(visualRegionSchema.safeParse({ ...input, crop: { ...input.crop, width: 9 } }).success).toBe(false)
    expect(visualRegionSchema.safeParse({ ...input, writable: true }).success).toBe(false)
  })
})
