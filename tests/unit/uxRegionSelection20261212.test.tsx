import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RegionPicker } from '../../src/renderer/workbench/regions/VisualRegionButton'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

it('keeps turns between coalesced pen samples in a scaled freehand region', () => {
  Object.assign(HTMLDialogElement.prototype, { showModal() {}, close() {} })
  const image = new Image()
  image.src = 'blob:region'
  const frame = { image, bounds: { x: 40, y: 30, width: 240, height: 200 }, capturedAt: 1, anchors: [],
    location: { file: 'sample', documentId: 'sample', surfaceId: 'a', stateId: 'b', revision: 1 } }
  const ui = render(<RegionPicker frame={frame} close={vi.fn()} add={vi.fn()} disabled={false} />)
  fireEvent.click(ui.getByText('自由涂抹'))
  const stage = ui.getByLabelText('在画面上拖动选择区域')
  stage.setPointerCapture = vi.fn()
  stage.getBoundingClientRect = () => new DOMRect(10, 20, 120, 100)
  const pen = { bubbles: true, pointerId: 1, pointerType: 'pen', button: 0 }
  fireEvent.pointerDown(stage, { ...pen, clientX: 30, clientY: 100 })
  const move = new PointerEvent('pointermove', { ...pen, clientX: 110, clientY: 100 })
  Object.defineProperty(move, 'getCoalescedEvents', { value: () => [
    { clientX: 70, clientY: 40 }, { clientX: 110, clientY: 100 },
  ] })
  fireEvent(stage, move)
  fireEvent.pointerUp(stage, { ...pen, clientX: 110, clientY: 100 })
  expect(stage.querySelector('mask polyline')).toHaveAttribute('points', '40,160 120,40 200,160')
  expect(ui.getByText(/1 笔/)).toHaveTextContent('204 × 164')
})
