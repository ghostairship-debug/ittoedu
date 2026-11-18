import { expect, it } from 'vitest'
import { flowMenuPaperPlacement } from '../../src/renderer/ui/flow/flowMenuPaperPlacement'
import type { FlowMenuPageCapture } from '../../src/renderer/document/flowWorkspaceRegistry'

const page: Extract<FlowMenuPageCapture, { ok: true }> = {
  ok: true, documentId: 'doc', projectId: 'project', revision: 3,
  locationId: 'location', surfaceId: 'surface', generation: 2,
  selectedBlockId: 'previous', selectionSignature: '{}', paperWidth: 800, bodyWidth: 728,
  paperViewport: { x: 45, y: 740, width: 700, height: 500 },
  paragraphRects: [{ blockId: 'previous', depth: 1, x: 100, y: 80, width: 650, height: 32 }],
}

it('places the object in the scrolled paper viewport, independently of the selected paragraph', () => {
  const preferred = { width: 280, height: 120 }
  const frame = flowMenuPaperPlacement(page, preferred)
  expect(frame).toEqual({ mode: 'absolute', x: 81, y: 768, width: 280, height: 120 })
  expect(flowMenuPaperPlacement({ ...page, selectedBlockId: null, paragraphRects: [] }, preferred)).toEqual(frame)
})

it('keeps the object origin visible even when the viewport is smaller than the preferred object', () => {
  const preferred = { width: 280, height: 120 }
  expect(flowMenuPaperPlacement({ ...page, paperViewport: { x: 40, y: 900, width: 180, height: 90 } }, preferred))
    .toEqual({ mode: 'absolute', x: 76, y: 900, width: 108, height: 120 })
})
