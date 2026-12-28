import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { createCanvas } from '@napi-rs/canvas'
import { afterEach, expect, it, vi } from 'vitest'
import { RegionPicker, VisualRegionButton, regionCapability, type RegionCapture } from '../../src/renderer/workbench/regions/VisualRegionButton'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import * as trial from '../../src/renderer/workbench/regions/captureTouchTrial'
import * as geometry from '../../src/renderer/workbench/regions/regionGeometry'
import * as frameSource from '../../src/renderer/workbench/regions/captureRegionFrame'
import { RegionDraft } from '../../src/renderer/workbench/attachments/RegionDraft'
import type { InputAttachmentReference } from '../../src/shared/workbench/attachments'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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
  const ui = render(<RegionPicker frame={frame} close={vi.fn()} disabled={false} allowMediaEdit onCapture={vi.fn()} />)
  const svg = ui.getByLabelText('在画面上拖动选择区域')
  svg.setPointerCapture = vi.fn()
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 240, 200)
  const draw = () => {
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 240, clientY: 120 })
  }
  draw()
  const bar = ui.getByText('引用截图').parentElement!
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

it('collects one confirmed picture per selection, then cancels only the unfinished region', async () => {
  const requests: RegionCapture[] = [], close = vi.fn(), finish = vi.fn()
  const crop = vi.spyOn(geometry, 'cropRegion').mockImplementation(async (_, __, ___, box) => ({
    bytes: new Uint8Array([42]), mask: { crop: box, rgba: new Uint8ClampedArray(box.width * box.height * 4) },
  }))
  const frame = { image: new Image(), bounds: { x: 40, y: 60, width: 720, height: 300 }, capturedAt: 1, anchors: [],
    location: { file: 'sample', documentId: 'sample', surfaceId: 'a', revision: 1 } }
  const ui = render(<RegionPicker frame={frame} close={close} disabled={false}
    onCapture={request => requests.push(request)} onFinish={finish} />)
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
  draw(100)
  expect(requests).toHaveLength(0)
  fireEvent.click(ui.getByRole('button', { name: '引用并继续' }))
  expect(requests).toHaveLength(1)
  expect(crop).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(finish).not.toHaveBeenCalled()
  draw(200)
  fireEvent.click(ui.getByRole('button', { name: '引用并继续' }))
  expect(requests[1].id).not.toBe(requests[0].id)
  draw(230)
  fireEvent.pointerDown(svg, { ...pen, clientX: 300, clientY: 80 })
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(close).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
  expect(finish).toHaveBeenCalledOnce()
  const results = await Promise.all(requests.map(request => request.result))
  expect(results.map(item => item.region.crop.width)).toEqual([110, 20])
})

it('keeps the preview focus on shortcut capture and explains non-visual capabilities before drawing', async () => {
  expect(regionCapability({ canCapture: true }).delivery).toBe('unavailable')
  expect(regionCapability({ canCapture: true, canLocate: true }).delivery).toBe('location')
  expect(regionCapability({ canCapture: true, canReceiveImage: true })).toMatchObject({ delivery: 'image', message: '将截图和位置加入输入框' })
  const release = vi.fn()
  const snapshot = vi.spyOn(frameSource, 'captureRegionFrame').mockResolvedValue({
    image: new Image(), bounds: { x: 22, y: 55, width: 440, height: 300 }, anchors: [], capturedAt: 5,
    location: { documentId: 'test', surfaceId: 'p1' }, release, sameView: () => true,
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
  const stage = ui.getByLabelText('在画面上拖动选择区域')
  stage.setPointerCapture = vi.fn()
  stage.getBoundingClientRect = () => new DOMRect(22, 55, 440, 300)
  fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 40, clientY: 80 })
  fireEvent.pointerUp(stage, { pointerId: 1, button: 0, clientX: 40, clientY: 80 })
  expect(ui.queryByRole('alert')).toBeNull()
  fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 40, clientY: 80 })
  fireEvent.pointerUp(stage, { pointerId: 1, button: 0, clientX: 240, clientY: 140 })
  expect(ui.getByRole('button', { name: '引用位置' })).toBeVisible()
  expect(ui.queryByRole('button', { name: '引用截图' })).toBeNull()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(release).toHaveBeenCalledOnce()
})

it('only attaches a touch trial on request for the focused HTML document in an image-capable draft', async () => {
  const current = { documentId: 'html1', format: 'html', path: 'lesson.html', active: true, revision: 3 }
  vi.spyOn(officeFocus, 'current').mockReturnValue(current)
  const region = { documentId: current.documentId, mode: 'rectangle' as const, revision: 2, capturedAt: 1,
    viewport: { width: 390, height: 844 }, crop: { x: 0, y: 0, width: 390, height: 844 }, candidates: [] }
  const capture = vi.spyOn(trial, 'captureTouchTrial').mockResolvedValue({ bytes: new Uint8Array([1]), region })
  const pending: RegionCapture[] = []
  const button = (images: boolean) => <VisualRegionButton documents={[]} disabled={false} canCapture canLocate
    canReceiveImage={images} onCapture={r => pending.push(r)} report={vi.fn()} />
  const ui = render(button(false))
  fireEvent.click(ui.getByRole('button', { name: '选择选区工具' }))
  expect(ui.queryByText('截取触摸试用')).toBeNull()
  ui.rerender(button(true))
  fireEvent.click(ui.getByRole('button', { name: '选择选区工具' }))
  expect(capture).not.toHaveBeenCalled()
  fireEvent.click(ui.getByRole('menuitem', { name: '截取触摸试用' }))
  expect(pending).toHaveLength(1)
  expect(pending[0]!.delivery).toBe('image')
  await expect(pending[0]!.result).resolves.toMatchObject({ region })
  expect(capture).toHaveBeenCalledWith(current)
})

it('cancels a slow capture with Escape and releases the late frame without opening the picker', async () => {
  const release = vi.fn(), report = vi.fn()
  let complete!: (frame: Awaited<ReturnType<typeof frameSource.captureRegionFrame>>) => void
  const capture = vi.spyOn(frameSource, 'captureRegionFrame').mockImplementation(() => new Promise(resolve => { complete = resolve }))
  const ui = render(<VisualRegionButton documents={[]} shortcut disabled={false} canCapture canReceiveImage report={report} />)
  const button = ui.getByRole('button', { name: '选区' })
  fireEvent.click(button)
  await waitFor(() => expect(capture).toHaveBeenCalledOnce())
  fireEvent.keyDown(window, { key: 'Escape', isComposing: true })
  expect(button).toHaveAttribute('aria-busy', 'true')
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(button).toBeEnabled()
  complete({ image: new Image(), bounds: { x: 0, y: 0, width: 640, height: 480 }, capturedAt: 1,
    location: {}, anchors: [], release, sameView: () => true })
  await waitFor(() => expect(release).toHaveBeenCalledOnce())
  expect(ui.queryByRole('dialog')).toBeNull()
  expect(report).not.toHaveBeenCalled()
})

it('keeps each numbered picture with its source and actions when removing the middle picture', () => {
  vi.stubGlobal('desktopAPI', { captureAuthoringObservation: vi.fn() })
  function Composer() {
    const [attachments, setAttachments] = useState([1, 2, 3].map<InputAttachmentReference>(number => ({
      attachmentId: 'image' + number, representationId: 'png', delivery: 'inline',
      region: { id: 'mark' + number, number, file: '湖岸.html', originMessage: 'previous', capturedAt: 1, mode: 'rectangle',
        viewport: { width: 800, height: 450 }, crop: { x: number * 20, y: 15, width: 30, height: 60 }, candidates: [] },
    })))
    return <RegionDraft label="输入" owner="draft" text="" documents={[]} canReceiveImage
      attachments={attachments} onChange={setAttachments} report={vi.fn()} onInsert={vi.fn()} />
  }
  const ui = render(<Composer />)
  const picture = (token: string) => within(ui.getByRole('group', { name: '选区 ' + token + ' 湖岸.html · 仅作画面参考' }))
  fireEvent.click(picture('③').getByRole('button', { name: '固定引用 ③' }))
  fireEvent.click(picture('②').getByRole('button', { name: '移除选区 ②' }))
  expect(ui.queryByRole('group', { name: /选区 ②/ })).toBeNull()
  expect(picture('①').getByRole('button', { name: '固定引用 ①' })).toHaveAttribute('aria-pressed', 'false')
  expect(picture('③').getByRole('button', { name: '取消固定 ③' })).toHaveAttribute('aria-pressed', 'true')
  expect(picture('③').getByTitle('更新截图 ③')).toBeEnabled()
  expect(picture('③').getByTitle('移除选区 ③')).toBeEnabled()
  expect(picture('③').getByTitle('回看 ③ 湖岸.html · 仅作画面参考')).toBeEnabled()
})

it.each(['移除选区 ①', '清空选区'])('returns to the draft caret after %s when no number needs correction', label => {
  const text = '改为号字，保留蓝色。'
  function Composer() {
    const input = useRef<HTMLTextAreaElement>(null)
    const [attachments, setAttachments] = useState<InputAttachmentReference[]>([{
      attachmentId: 'image', representationId: 'png', delivery: 'inline',
      region: { id: 'mark', number: 1, originMessage: 'previous', capturedAt: 1, mode: 'rectangle',
        viewport: { width: 800, height: 450 }, crop: { x: 20, y: 15, width: 30, height: 60 }, candidates: [] },
    }])
    return <>
      <RegionDraft label="输入" owner="draft" text={text} documents={[]} canReceiveImage
        inputRef={input} attachments={attachments} onChange={setAttachments} report={vi.fn()} onInsert={vi.fn()}
        onFocusInput={() => input.current?.focus({ preventScroll: true })} />
      <textarea ref={input} defaultValue={text} />
    </>
  }
  const ui = render(<Composer />)
  const input = ui.getByRole('textbox') as HTMLTextAreaElement
  const remove = ui.getByRole('button', { name: label })
  input.focus()
  input.setSelectionRange(2, 2)
  remove.focus()
  fireEvent.click(remove)
  expect(remove).not.toBeInTheDocument()
  expect(input).toHaveFocus()
  expect(input).toHaveValue(text)
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2])
})

it('returns to the composer on one click, keeps the previous picture on a cancelled retake and hides only capture when no file is open', async () => {
  const receive = vi.fn(async () => ({ id: 'png', representations: [{ id: 'original', kind: 'image' }] }))
  const readThumbnail = vi.fn(async () => ({ bytes: new Uint8Array([42]), mediaType: 'image/png' }))
  vi.stubGlobal('desktopAPI', { captureAuthoringObservation: vi.fn(), attachments: { receive, readThumbnail } })
  const report = vi.fn(), release = vi.fn(), focusInput = vi.fn()
  const capture = vi.spyOn(frameSource, 'captureRegionFrame').mockResolvedValue({
    image: new Image(), bounds: { x: 20, y: 60, width: 560, height: 240 }, anchors: [], capturedAt: 5,
    location: { documentId: 'test', surfaceId: 'p1', revision: 1 }, release, sameView: () => true,
  })
  vi.spyOn(geometry, 'cropRegion').mockImplementation(async (_, __, ___, box) => ({
    bytes: new Uint8Array([42]), mask: { crop: box, rgba: new Uint8ClampedArray(box.width * box.height * 4) },
  }))
  function Composer({ open }: { open: boolean }) {
    const input = useRef<HTMLTextAreaElement>(null)
    const [attachments, setAttachments] = useState<InputAttachmentReference[]>([])
    return <>
      <RegionDraft label="输入" owner="test" text="原草稿" shortcut documents={[]} canCapture={open} canReceiveImage
        inputRef={input} attachments={attachments} onChange={setAttachments} report={report} onInsert={vi.fn()}
        onFocusInput={() => { input.current?.focus(); focusInput() }} />
      <textarea ref={input} defaultValue="原草稿" />
    </>
  }
  const ui = render(<Composer open />)
  const input = ui.getByRole('textbox')
  async function draw() {
    const stage = await ui.findByLabelText('在画面上拖动选择区域')
    stage.setPointerCapture = vi.fn()
    stage.getBoundingClientRect = () => new DOMRect(20, 60, 560, 240)
    fireEvent.pointerDown(stage, { pointerId: 1, button: 0, clientX: 40, clientY: 80 })
    fireEvent.pointerUp(stage, { pointerId: 1, button: 0, clientX: 140, clientY: 130 })
  }
  fireEvent.click(ui.getByRole('button', { name: '选区' }))
  await draw()
  fireEvent.click(ui.getByRole('button', { name: '引用截图' }))
  expect(ui.queryByRole('dialog')).toBeNull()
  expect(input).toHaveFocus()
  expect(input).toHaveValue('原草稿')
  expect(ui.getByText('正在生成截图…')).toBeVisible()
  expect(release).not.toHaveBeenCalled()
  expect(focusInput).toHaveBeenCalledOnce()
  await waitFor(() => expect(readThumbnail).toHaveBeenCalledOnce())
  expect(release).toHaveBeenCalledOnce()
  expect(focusInput).toHaveBeenCalledOnce()
  fireEvent.click(ui.getByRole('button', { name: '更新截图 ①' }))
  await draw()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(receive).toHaveBeenCalledOnce()
  ui.rerender(<Composer open={false} />)
  expect(ui.queryByRole('button', { name: '选区' })).toBeNull()
  expect(ui.queryByRole('button', { name: '更新截图 ①' })).toBeNull()
  expect(ui.getByRole('button', { name: '移除选区 ①' })).toBeVisible()
  fireEvent.keyDown(input, { code: 'KeyX', key: 'X', ctrlKey: true, shiftKey: true })
  expect(capture).toHaveBeenCalledTimes(2)
  expect(report).not.toHaveBeenCalled()
})
