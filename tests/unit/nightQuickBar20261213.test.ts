import { createElement as h } from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { placeQuickBar, rotatedBoundingBox, unionBoxes } from '../../src/renderer/editing/quickbar/placeQuickBar'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'
import { CourseEditorChromeContext } from '../../src/renderer/documents/CourseEditorChromeContext'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { NativeSelectionContext } from '../../src/renderer/workbench/NativeSelectionContext'
import { SlideLayerSelectionOverlay } from '../../src/renderer/ui/workspaces/SlideLayerSelectionOverlay'

it('keeps the selected object toolbar in the canvas when panning past either vertical edge', () => {
  const bounds = { left: 300, right: 1260, top: 120, bottom: 820 }
  const bar = { width: 320, height: 34 }
  const place = (top: number) => placeQuickBar({ left: 450, top, width: 240, height: 80 }, bounds, bar, 8, 34)
  expect(place(-40)).toEqual({ left: 450, top: bounds.top + 8, placement: 'below' })
  expect(place(950)).toEqual({ left: 450, top: bounds.bottom - 8 - bar.height, placement: 'above' })
})

it('keeps the design toolbar above equivalent layer bounds at the exact fit threshold', () => {
  const landscape = { left: 100, top: 52, width: 400, height: 80 }
  const portrait = { left: 260, top: -108, width: 80, height: 400 }
  const view = { left: 0, top: 0, right: 1040, bottom: 640 }
  for (const rotation of [0, 180, -90, 270]) {
    const layer = rotation % 180 ? portrait : landscape
    const anchor = unionBoxes([rotatedBoundingBox({ ...layer, rotation })])!
    expect(placeQuickBar(anchor, view, { width: 320, height: 36 })).toEqual({ left: 100, top: 8, placement: 'above' })
  }
})

it('leaves the actual rotation handle reachable after a half-turn near the top edge', async () => {
  const host = await createCourseDocumentHost(), store = () => useEditorStore.getState()
  try {
    await store().connectCourseDocuments(host.api)
    store().setEditingScope('scene')
    store().addTextNode()
    await store().drainCourseDocument()
    const view = store().courseView, documentId = view.activeDocumentId!, instanceId = view.selectedInstanceIds[0]!
    // jsdom has no layout. Read the handle coordinates produced by the selection overlay.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'MAIN') return new DOMRect(0, 0, 800, 500)
      return new DOMRect(...[this.style.left, this.style.top, this.style.width, this.style.height].map(value => parseFloat(value) || 0))
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(34)
    const canvas = (flipped: boolean) => h(CourseEditorChromeContext.Provider, { value: { documentId } },
      h('main', null,
        h(NativeSelectionContext, { documentId, revision: view.snapshot!.revision, surfaceId: view.surfaceId, itemIds: [instanceId], enabled: true,
          bounds: () => ({ left: 100, top: 10, width: 200, height: 100 }) }),
        h(SlideLayerSelectionOverlay, { scale: 1, targets: [{ instanceId, preserveAspectRatio: false, ancestors: [], parentToSurface: [1, 0, 0, 1, 0, 0],
          parent: { kind: 'surface', surfaceId: view.surfaceId! }, frame: { width: 200, height: 100, transform: flipped ? [-1, 0, 0, -1, 300, 110] : [1, 0, 0, 1, 100, 10] } }] })))
    const ui = render(canvas(false))
    const bar = (await screen.findByRole('toolbar', { name: '选中对象快捷工具' })).parentElement!
    expect(bar.style.top).toBe('118px')
    ui.rerender(canvas(true))
    const handle = ui.container.querySelector('[data-handle="rotate"]')!.getBoundingClientRect()
    expect(handle.top).toBe(134)
    expect(parseFloat(bar.style.top)).toBe(handle.bottom + 8)
  } finally { cleanup(); vi.restoreAllMocks(); store().courseBridge.dispose() }
})

it('only moves a flipped bar for a handle in its path, falling back inside if needed', () => {
  const anchor = { left: 100, top: 10, width: 600, height: 100, rotationHandles: [{ left: 396, top: 134, width: 8, height: 8 }] }
  const bounds = { left: 0, right: 800, top: 0, bottom: 180 }
  expect(placeQuickBar(anchor, bounds, { width: 200, height: 34 }, 8, 34)).toMatchObject({ top: 118, placement: 'below' })
  expect(placeQuickBar(anchor, bounds, { width: 320, height: 34 }, 8, 34)).toMatchObject({ top: 18, placement: 'inside' })
})
