import { cleanup, fireEvent, render } from '@testing-library/react'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, expect, it, vi } from 'vitest'
import { RegionPicker, VisualRegionButton, regionCapability, type RegionCapture } from '../../src/renderer/workbench/regions/VisualRegionButton'
import * as geometry from '../../src/renderer/workbench/regions/regionGeometry'
import * as frameSource from '../../src/renderer/workbench/regions/captureRegionFrame'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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
  expect(stage.querySelector(':scope > circle')).toHaveAttribute('cx', '200')
  fireEvent.pointerLeave(stage, pen)
  expect(stage.querySelector(':scope > circle')).toBeNull()
})

it('fits both actions at the edge of a narrow image and keeps redo when the eraser has no ink', () => {
  const bounds = { x: 0, y: 0, width: 240, height: 200 }
  const frame: frameSource.RegionFrame = {
    image: new Image(), bounds, capturedAt: 1, location: { file: 'image.png' },
    anchors: [{ bounds, visible: bounds, candidate: { kind: 'media', id: 'page' },
      media: { kind: 'image', page: 0, current: () => true, autoSave: false, apply: vi.fn() } }],
  }
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(210)
  const ui = render(<RegionPicker frame={frame} close={vi.fn()} disabled={false} allowMediaEdit onPin={vi.fn()} />)
  const svg = ui.getByLabelText('在画面上拖动选择区域')
  svg.setPointerCapture = vi.fn()
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 240, 200)
  const draw = () => {
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 240, clientY: 120 })
  }
  draw()
  const bar = ui.getByText('固定引用').parentElement!
  expect(bar).toContainElement(ui.getByText('AI 修改选区'))
  expect(parseFloat(bar.style.left) + bar.offsetWidth).toBe(236)
  fireEvent.click(ui.getByLabelText('擦除'))
  fireEvent.click(ui.getByLabelText('撤销上一笔'))
  draw()
  expect(ui.getByLabelText('撤销上一笔')).toBeDisabled()
  fireEvent.click(ui.getByLabelText('重做上一笔'))
  expect(ui.getByText(/1 笔/)).toHaveTextContent('40 × 20')
})

it('clears erased pixels from the actual sampling mask, supports repaint and an empty mask', () => {
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas' ? createCanvas(1, 1) : create(tag)) as typeof document.createElement)
  const crop = { x: 20, y: 20, width: 20, height: 20 }
  const ink: geometry.Mark[] = [
    { mode: 'rectangle', start: { x: 20, y: 20 }, end: { x: 40, y: 40 } },
    { mode: 'brush', size: 12, points: [{ x: 30, y: 30 }], erase: true },
  ]
  const gap = { x: 28, y: 28, width: 4, height: 4 }
  expect(geometry.maskSamples(geometry.regionMask(ink, crop).mask, gap)).toEqual([])
  ink.push({ mode: 'brush', size: 6, points: [{ x: 30, y: 30 }] })
  expect(geometry.maskSamples(geometry.regionMask(ink, crop).mask, gap).length).toBeGreaterThan(0)
  ink.push({ mode: 'brush', size: 60, points: [{ x: 30, y: 30 }], erase: true })
  expect(geometry.paintedBounds(ink, { width: 80, height: 80 })).toBeUndefined()
})

it('reserves a stable draft id before PNG encoding, pins and continues, then cancels only the new region', async () => {
  const requests: RegionCapture[] = [], pin = vi.fn(), remove = vi.fn(), close = vi.fn()
  const crop = vi.spyOn(geometry, 'cropRegion').mockImplementation(async (_, __, ___, box) => ({
    bytes: new Uint8Array([42]), mask: { crop: box, rgba: new Uint8ClampedArray(box.width * box.height * 4) },
  }))
  const frame = { image: new Image(), bounds: { x: 40, y: 60, width: 720, height: 300 }, capturedAt: 1, anchors: [],
    location: { file: 'sample', documentId: 'sample', surfaceId: 'a', revision: 1 } }
  const ui = render(<RegionPicker frame={frame} close={close} disabled={false}
    onCapture={request => requests.push(request)} onPin={pin} onRemove={remove} />)
  expect(ui.getByRole('dialog')).toHaveStyle({ left: '40px', top: '60px', width: '720px', height: '300px' })
  const svg = ui.getByLabelText('在画面上拖动选择区域')
  svg.setPointerCapture = vi.fn()
  svg.getBoundingClientRect = () => new DOMRect(40, 60, 720, 300)
  const pen = { pointerId: 1, button: 0, pointerType: 'pen' }
  function draw(x: number) {
    fireEvent.pointerDown(svg, { ...pen, clientX: 40 + x, clientY: 72 })
    fireEvent.pointerUp(svg, { ...pen, clientX: 60 + x, clientY: 98 })
  }
  draw(10)
  expect(requests).toHaveLength(1)
  expect(crop).not.toHaveBeenCalled()
  draw(100)
  expect(requests[0].id).toBe(requests[1].id)
  fireEvent.click(ui.getByRole('button', { name: '固定引用' }))
  expect(pin).toHaveBeenCalledWith(requests[0].id)
  draw(200)
  expect(requests[2].id).not.toBe(requests[0].id)
  fireEvent.pointerDown(svg, { ...pen, clientX: 300, clientY: 80 })
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledOnce()
  expect(remove).toHaveBeenCalledWith(requests[2].id)
  const results = await Promise.all(requests.map(request => request.result))
  expect(results.map(item => item.region.crop.width)).toEqual([20, 110, 20])
})

it('keeps the preview focus on shortcut capture and explains non-visual capabilities before drawing', async () => {
  expect(regionCapability({ canCapture: true }).delivery).toBe('unavailable')
  expect(regionCapability({ canCapture: true, canLocate: true }).delivery).toBe('location')
  expect(regionCapability({ canCapture: true, canReceiveImage: true, imageUnverified: true }).message).toContain('收图能力待确认')
  const release = vi.fn()
  const snapshot = vi.spyOn(frameSource, 'captureRegionFrame').mockResolvedValue({
    image: new Image(), bounds: { x: 22, y: 55, width: 440, height: 300 }, anchors: [], capturedAt: 5,
    location: { documentId: 'test' }, release, sameView: () => true,
  })
  const ui = render(<><input aria-label="仍有焦点"/>
    <VisualRegionButton documents={[]} shortcut disabled={false} canCapture canLocate canReceiveImage={false} report={vi.fn()}/></>)
  const input = ui.getByRole('textbox')
  input.focus()
  expect(ui.getByRole('button', { name: '选区' }).title).toContain('仅文字定位，不含截图')
  fireEvent.keyDown(input, { code: 'KeyX', key: 'X', ctrlKey: true, shiftKey: true })
  await ui.findByRole('dialog')
  expect(input).toHaveFocus()
  expect(snapshot).toHaveBeenCalledOnce()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(release).toHaveBeenCalledOnce()
})
