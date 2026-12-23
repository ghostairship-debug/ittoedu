import { describe, expect, it, vi } from 'vitest'
import { captureRegionFrame } from '../../src/renderer/workbench/regions/captureRegionFrame'
import { maskBounds, maskSamples, selectionBounds, type Mask } from '../../src/renderer/workbench/regions/regionGeometry'
import { freezeRegionTargets, resolveRegionTargets } from '../../src/renderer/workbench/regions/regionTargets'
import { visualRegionSchema } from '../../src/shared/workbench/visualRegion'

describe('visual citations', () => {
  it('retains an out-of-sync GLX screenshot as history only when the mask touches that preview', async () => {
    const root = document.createElement('div')
    root.className = 'glx-surface-world'
    const viewport = { x: 0, y: 0, width: 100, height: 40 }
    for (const [index, id] of ['older', 'ready'].entries()) {
      const block = document.createElement('div')
      block.className = 'glx-surface-block'
      block.dataset.blockId = id
      if (!index) block.innerHTML = '<div class="glx-surface-original"><div class="glx-live-host" data-awaiting="true"><iframe class="glx-frame"></iframe></div></div>'
      block.getBoundingClientRect = () => new DOMRect(index * 50, 0, 50, 40)
      root.append(block)
    }
    const anchors = freezeRegionTargets(root, viewport)
    root.querySelector('[data-awaiting]')!.removeAttribute('data-awaiting')
    const read = async (x: number) => ({ revision: 5, ...await resolveRegionTargets(anchors, viewport,
      { crop: { x, y: 5, width: 1, height: 1 }, rgba: new Uint8ClampedArray([0, 0, 0, 255]) }) })
    expect(await read(7)).toMatchObject({ revision: undefined, candidates: [{ id: 'older', role: 'candidate' }] })
    expect(await read(70)).toMatchObject({ revision: 5, candidates: [{ id: 'ready', role: 'hit' }] })
  })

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
    for (const [x, y, name, value] of [[8, 10, 'block-id', 'front'], [40, 40, 'paragraph-index', '1'], [85, 68, 'block-id', 'end']] as const) {
      const node = document.createElement('div')
      if (name === 'block-id') node.className = 'glx-surface-block'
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
  it('captures the visible GLX page and rejects a frame when its state has changed', async () => {
    const host = document.createElement('div')
    host.className = 'lesson-workspace-workbench'
    host.innerHTML = '<div class="lesson-file-tab" hidden></div><div class="lesson-file-tab">' +
      '<div class="glx-workspace" data-active="true" data-document-id="doc" data-revision="4" ' +
      'data-active-page="intro" data-page-index="2" data-state-id="open"></div></div>'
    document.body.append(host)
    const tab = host.lastElementChild!, glx = tab.firstElementChild!
    tab.getBoundingClientRect = () => new DOMRect(10, 20, 500, 300)
    const capture = vi.fn(async () => ({ dataUrl: 'blob:frame', capturedAt: 1 }))
    vi.stubGlobal('desktopAPI', { captureAuthoringObservation: capture })
    vi.stubGlobal('Image', class { async decode() {} })
    try {
      const frame = await captureRegionFrame([])
      expect(frame.location).toMatchObject({ documentId: 'doc', surfaceId: 'intro', stateId: 'open', page: 2, revision: 4 })
      expect(capture).toHaveBeenCalledWith({ x: 10, y: 20, width: 500, height: 300 })
      const stale = captureRegionFrame([])
      glx.setAttribute('data-state-id', 'closed')
      await expect(stale).rejects.toThrow('画面已切换')
    } finally { host.remove(); vi.unstubAllGlobals() }
  })
  it('refuses invalid crops and authorization fields', () => {
    const input = { mode: 'brush', viewport: { width: 10, height: 10 }, crop: { x: 2, y: 4, width: 8, height: 6 }, candidates: [], capturedAt: 1 }
    expect(visualRegionSchema.safeParse(input).success).toBe(true)
    expect(visualRegionSchema.safeParse({ ...input, crop: { ...input.crop, width: 9 } }).success).toBe(false)
    expect(visualRegionSchema.safeParse({ ...input, writable: true }).success).toBe(false)
  })
})
