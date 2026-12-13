import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createCanvas } from '@napi-rs/canvas'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib'
import { createRef, StrictMode, useLayoutEffect } from 'react'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'
import { elementCards } from '../../src/renderer/workbench/elementCards/elementCardController'
import { mediaRegionProposal } from '../../src/renderer/workbench/regions/MediaRegionAi'
import { RegionPicker } from '../../src/renderer/workbench/regions/VisualRegionButton'
import { freezeRegionTargets, resolveRegionTargets } from '../../src/renderer/workbench/regions/regionTargets'
import { mediaMaskRectangles, regionMask } from '../../src/renderer/workbench/regions/regionGeometry'
import type { ExecutionSendInput } from '../../src/shared/workbench/executionDesktop'

vi.mock('../../src/renderer/documentFiles/media/PdfPagePreview', () => ({
  PdfPagePreview: ({ onReady }: { onReady(ready: boolean): void }) => {
    useLayoutEffect(() => { onReady(true) }, [onReady])
    return null
  },
}))
const original = window.desktopAPI
beforeEach(() => {
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:media' }; static revokeObjectURL() {} })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
    tag === 'canvas' ? createCanvas(1, 1) : create(tag)) as typeof document.createElement)
  elementCards.setWorkspace('media')
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  window.desktopAPI = original
  elementCards.setWorkspace(null)
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

// Only the model transport is simulated. The original picker, frozen editor target,
// card controller, history, masks, image decoder and PDF annotations run together.
function model(reply: string) {
  const conversation = { workspaceId: 'media', conversationId: 'local', revision: 1, messages: [] }
  const send = vi.fn(async (request: ExecutionSendInput) => ({
    conversation: { ...conversation, messages: [{ role: 'assistant', runId: 'run', text: reply }] },
    submission: { state: 'accepted', submissionId: request.submissionId, runId: 'run' },
    run: { runId: 'run', status: 'completed' },
  }))
  window.desktopAPI = {
    execution: { createConversation: async () => conversation, conversation: async () => conversation, send,
      subscribe: () => () => {}, deleteConversation: async () => {} },
    executionSettings: { read: async () => ({
      profile: { revision: 1, roles: { conversation: { connectionId: 'test', model: 'fixture' } } },
      connections: [{ connection: { id: 'test', revision: 1, billing: { kind: 'token-plan' } }, hasCredential: true }],
    }) },
  } as unknown as typeof window.desktopAPI
  return send
}

async function openEditor(initial: Uint8Array) {
  let bytes = initial
  const binding = { path: 'private-path', fileVersion: '1', bindingVersion: 1 }
  const service = new MediaFilesService({ read: async () => bytes,
    replace: async (source, data) => { bytes = data; return { ...source, fileVersion: '2' } } })
  const snapshot = await service.open(binding), editor = createRef<MediaFileEditorHandle>()
  const save = vi.fn(service.save.bind(service))
  const ui = render(<StrictMode><MediaFileEditor ref={editor} snapshot={snapshot} port={{
    preview: service.preview.bind(service), save, reload: service.open.bind(service),
  }} /></StrictMode>)
  const page = ui.container.querySelector<HTMLElement>('.media-file-editor__page')!
  // A 100 px page zoomed and panned 20 px left of the frozen viewport.
  page.getBoundingClientRect = () => new DOMRect(20, 60, 100, 100)
  const bounds = { x: 40, y: 50, width: 100, height: 120 }
  const frame = () => ({
    anchors: freezeRegionTargets(ui.container, bounds), image: Object.assign(new Image(), { src: 'blob:region' }), bounds, capturedAt: 1,
    location: { documentId: 'test', file: 'test', surfaceId: 'a', stateId: 'b', revision: 1 },
  })
  const step = async (name: string) => act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await editor.current!.drain()
  })
  return { editor, save, frame, step, ui, reopen: () => service.open(editor.current!.binding()) }
}

async function propose(frame: ReturnType<Awaited<ReturnType<typeof openEditor>>['frame']>, reply: string) {
  const send = model(reply), close = vi.fn(), add = vi.fn()
  const picker = render(<StrictMode><RegionPicker frame={frame} close={close} disabled={false} allowMediaEdit add={add}/></StrictMode>)
  const svg = screen.getByLabelText('在画面上拖动选择区域')
  svg.getBoundingClientRect = () => new DOMRect(0, 0, 100, 120)
  svg.setPointerCapture = vi.fn()
  const mark = (x: number, y: number) => {
    fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: x, clientY: y })
    fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: x + 10, clientY: y + 10 })
  }
  mark(10, 20); mark(55, 70)
  fireEvent.click(screen.getByText('AI 修改选区'))
  fireEvent.change(screen.getByLabelText('AI 修改要求'), { target: { value: '处理选中区域' } })
  fireEvent.click(screen.getByText('发送'))
  const button = await screen.findByText('应用到选区')
  expect(send.mock.calls[0][0]).toMatchObject({ documents: [], attachments: [], permission: 'read-only' })
  expect(send.mock.calls[0][0].text).not.toMatch(/private-path|rectangles|fileVersion/)
  expect(add).not.toHaveBeenCalled()
  return { button, close, picker }
}

it('proposes only an intent, applies both patches in a single undo step and saves only when asked', async () => {
  const pixels = Buffer.alloc(100 * 100 * 3)
  for (let i = 0; i < 10000; ++i) pixels.fill(i % 2 * 255, i * 3, i * 3 + 3)
  const source = await sharp(pixels, { raw: { width: 100, height: 100, channels: 3 } }).png().toBuffer()
  const { editor, save, step, frame, reopen } = await openEditor(source)
  const original = frame()
  const { button, close, picker } = await propose(original, '{"intent":"mosaic","strength":"strong"}')
  const operations = () => editor.current!.captureCopyDraft().operations
  expect(operations()).toEqual([])
  await act(async () => { fireEvent.click(button); await editor.current!.drain() })
  expect(close).toHaveBeenCalled()
  picker.unmount()
  expect(operations()).toEqual([{ type: 'image.mosaic-region', block: 32, rectangles: [
    { x: .3, y: .1, width: .1, height: .1 }, { x: .75, y: .6, width: .1, height: .1 },
  ] }])
  expect(original.anchors[0].media!.current()).toBe(false)
  await step('撤销')
  expect(operations()).toEqual([])
  await step('重做')
  expect(save).not.toHaveBeenCalled()
  await step('保存')
  const result = await sharp((await reopen()).content.bytes).removeAlpha().raw().toBuffer()
  for (const [x, y] of [[34, 15], [80, 65]]) expect(result[(100 * y + x) * 3]).toBeGreaterThan(90)
  for (const [x, y] of [[54, 40], [26, 15], [40, 15]]) expect(result[(100 * y + x) * 3]).toBe(0)
})

it('preserves PDF page identity, rotation and crop in one native multi-quad highlight, refusing stale replies', async () => {
  const pdf = await PDFDocument.create()
  pdf.addPage([100, 100])
  const second = pdf.addPage([200, 200])
  second.setCropBox(10, 20, 100, 100); second.setRotation(degrees(90))
  const { step, frame, editor, reopen } = await openEditor(await pdf.save())
  await step('下一页')
  const stale = await propose(frame(), '{"intent":"highlight"}')
  await step('上一页')
  fireEvent.click(stale.button)
  expect(screen.getByRole('alert')).toHaveTextContent('重新框选')
  expect(editor.current!.captureCopyDraft().operations).toEqual([])
  await act(async () => { fireEvent.click(screen.getByLabelText('关闭 AI 卡')) })
  stale.picker.unmount()
  await step('下一页')
  const fresh = await propose(frame(), '{"intent":"highlight","color":"#00ff00"}')
  await act(async () => { fireEvent.click(fresh.button); await editor.current!.drain() })
  fresh.picker.unmount()
  expect(editor.current!.captureCopyDraft().operations).toMatchObject([{ page: 1, color: '#00ff00' }])
  await step('撤销')
  expect(editor.current!.captureCopyDraft().operations).toEqual([])
  await step('重做'); await step('保存')
  const result = await PDFDocument.load((await reopen()).content.bytes)
  expect(result.getPage(0).node.Annots()?.size() ?? 0).toBe(0)
  const annots = result.getPage(1).node.Annots()!
  expect(annots.size()).toBe(1)
  const highlight = result.context.lookup(annots.get(0), PDFDict)
  expect(highlight.lookup(PDFName.of('Subtype'), PDFName).asString()).toBe('/Highlight')
  expect(highlight.lookup(PDFName.of('QuadPoints'), PDFArray).asArray().map(x => (x as PDFNumber).asNumber()))
    .toEqual([20, 50, 20, 60, 30, 50, 30, 60, 70, 95, 70, 105, 80, 95, 80, 105])
})

it('keeps citations inert, clips a brush to the visible portion and rejects model-provided targets', async () => {
  const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'white' } }).png().toBuffer()
  const { frame, ui } = await openEditor(png)
  const frozen = frame(), { media, visible, bounds } = frozen.anchors[0]
  render(<RegionPicker frame={frozen} close={vi.fn()} add={vi.fn()} disabled={false} />)
  expect(screen.queryByText('AI 修改选区')).toBeNull()
  const { mask } = regionMask([{ mode: 'brush', size: 20, points: [{ x: 0, y: 20 }] }], { x: 0, y: 10, width: 10, height: 20 })
  const rectangles = mediaMaskRectangles(mask, visible, bounds)
  expect(rectangles.length).toBeGreaterThan(1)
  expect(rectangles.every(rect => rect.x === .2)).toBe(true)
  expect(rectangles[0].width).toBeLessThan(.1)
  const reference = await resolveRegionTargets(frozen.anchors, frozen.bounds, mask)
  expect(reference).toEqual({ candidates: [{ kind: 'media', id: 'page', cropPermille: { x: 200, y: 0, width: 100, height: 200 } }] })
  expect(mediaRegionProposal('{"intent":"mosaic","page":0}', media!, [])).toBeUndefined()
  expect(mediaRegionProposal('{"intent":"highlight"}', media!, [])).toBeUndefined()
  ui.unmount()
  expect(media!.current()).toBe(false)
})
