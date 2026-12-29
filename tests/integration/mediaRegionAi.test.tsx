import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createCanvas } from '@napi-rs/canvas'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib'
import { createRef, StrictMode, useLayoutEffect } from 'react'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { editImageFile } from '../../src/main/workbench/mediaFiles/imageFileEditing'
import { parseProject } from '../../src/core/v2/guolingProject'
import { GlxBitmapEditor } from '../../src/renderer/glx/GlxBitmapEditor'
import { bitmapProposal } from '../../src/renderer/glx/glxBitmapAssistant'
import { bitmapPlacement, paintedBitmapRuns } from '../../src/renderer/documentFiles/media/bitmapPlacement'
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
    ...window.desktopAPI,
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
  const region = within(screen.getByRole('dialog', { name: 'AI 修改选区' }))
  fireEvent.change(region.getByLabelText('AI 修改要求'), { target: { value: '处理选中区域' } })
  fireEvent.click(region.getByText('发送'))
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

it('brightens only the two user-selected areas without accepting model-supplied geometry', async () => {
  const source = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#555555' } }).png().toBuffer()
  const { editor, step, frame, reopen } = await openEditor(source)
  const selected = frame()
  expect(mediaRegionProposal('{"intent":"brighten","rectangles":[]}', selected.anchors[0].media!, [])).toBeUndefined()
  const { button, picker } = await propose(selected, '{"intent":"brighten","brightness":1.35}')
  await act(async () => { fireEvent.click(button); await editor.current!.drain() })
  picker.unmount()
  expect(editor.current!.captureCopyDraft().operations).toMatchObject([{ type: 'image.adjust', brightness: 1.35 }])
  await step('保存')
  const result = await sharp((await reopen()).content.bytes).removeAlpha().raw().toBuffer()
  for (const [x, y] of [[34, 15], [80, 65]]) expect(result[(100 * y + x) * 3]).toBeGreaterThan(85)
  for (const [x, y] of [[54, 40], [26, 15], [40, 15]]) expect(result[(100 * y + x) * 3]).toBe(85)
})

it('clips the projected mask to the tilted placement and excludes corners hidden by a rounded crop', () => {
  const size = { width: 200, height: 200 }
  const view = (cornerRadius: number, rotation = 45) => bitmapPlacement({
    id: 'first', pageId: 'A', shared: true, path: 'image.png', rotation,
    frame: { x: 0, y: 0, w: 80, h: 80, z: 1 },
    image: { fit: 'stretch', rotation: 90, flipX: true, cornerRadius,
      crop: { left: .25, top: .25, right: .25, bottom: .25 } },
  }, size)
  const tip = [{ x: .4, y: 0, width: .2, height: .1 }]
  const rectangular = view(0)
  expect(rectangular.unproject([{ x: 0, y: 0, width: .15, height: .15 }])).toEqual([])
  const corner = rectangular.unproject(tip)
  expect(corner.length).toBeGreaterThan(0)
  expect(corner.every(run => run.x >= .25 && run.y >= .25 && run.x + run.width <= .75 && run.y + run.height <= .75)).toBe(true)
  const rounded = view(32)
  expect(rounded.unproject(tip)).toEqual([])
  expect(view(32, 0).unproject([{ x: 0, y: 0, width: .05, height: .05 }])).toEqual([])
  expect(paintedBitmapRuns([{ x: .27, y: .27 }], .04, size, rounded)).toEqual([])
  expect(paintedBitmapRuns([{ x: .5, y: .5 }], .04, size, rounded).length).toBeGreaterThan(0)
})

async function openGlxImage(shared: boolean, jpg = false) {
  const path = jpg ? 'photo.jpg' : 'photo.png'
  const photo = sharp({ create: { width: 160, height: 160, channels: 3, background: '#606060' } })
  const bytes = Uint8Array.from(await (jpg ? photo.jpeg() : photo.png()).toBuffer())
  const replacement = jpg ? { 'cutout.png': Uint8Array.from(await sharp({
    create: { width: 320, height: 160, channels: 4, background: 'transparent' },
  }).png().toBuffer()) } : {}
  const project = parseProject({
    manifest: { title: '图片', schemaVersion: 2, projectId: 'image', entry: 'A.html' },
    deck: { pages: [{ id: 'A', title: 'A', path: 'A.html', width: 600, height: 600 }],
      toc: [{ pageIds: ['A'] }], ...(shared && { background: { image: path } }) },
    files: { [path]: bytes, ...replacement, 'A.html': '<h1>编辑</h1>' }, bindings: { links: [] },
    canvas: { cameras: [], states: [], blocks: [{ id: 'first', pageId: 'A', shared: true, path,
      frame: { x: 0, y: 0, w: 80, h: 80, z: 1 }, image: { fit: 'stretch', rotation: 90, flipX: true,
        crop: { left: .25, top: .125, right: 0, bottom: .125 } } }] },
  })
  window.desktopAPI = { ...window.desktopAPI, mediaFiles: async request => {
    if (request.type !== 'media-file.preview-image') throw new Error('GLX 图片不可写入独立文件')
    return { binding: request.binding, content: await editImageFile(request.bytes, request.operations, undefined, 'allow-png') }
  } }
  const onChange = vi.fn(), onClose = vi.fn(), dirty = vi.fn()
  const ui = render(<StrictMode><GlxBitmapEditor documentId="image-project" block={project.canvas.blocks[0]} project={project} bytes={bytes} revision={4}
    onChange={onChange} onClose={onClose} onDirtyChange={dirty} onSave={vi.fn()} onPlacement={vi.fn()}
    canUndo={false} canRedo={false} onUndo={vi.fn()} onRedo={vi.fn()} /></StrictMode>)
  await screen.findByRole('region', { name: '图片查看与编辑' })
  return { ui, onChange, onClose, dirty }
}

it('edits an unshared bitmap in its current file without prompting or requesting a fork', async () => {
  const { onClose, onChange } = await openGlxImage(false)
  await act(async () => { fireEvent.click(screen.getByLabelText('顺时针旋转')) })
  expect(screen.queryByLabelText('选择修改范围')).toBeNull()
  fireEvent.click(screen.getByText('返回画布'))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(onChange).toHaveBeenCalledWith({ kind: 'pixels', operations: [{ type: 'image.rotate', degrees: 90 }] }, 'first', true)
})

it('keeps GLX AI edits and gestures on one draft, invalidating a suggestion made before a manual edit', async () => {
  const send = model('{"summary":"调亮图片","edit":{"type":"image.adjust","brightness":1.4}}')
  const { onChange } = await openGlxImage(false)
  const panel = within(screen.getByLabelText('图片助手与素材'))
  const submit = () => {
    fireEvent.change(panel.getByLabelText('AI 修改要求'), { target: { value: '适当调亮' } })
    fireEvent.click(panel.getByText('发送'))
  }
  submit()
  await panel.findByText('应用修改')
  expect(send.mock.calls[0][0].text).toContain('当前原图 160 × 160')
  fireEvent.click(screen.getByLabelText('顺时针旋转'))
  await panel.findByText('用当前稿重提')
  expect(panel.queryByText('应用修改')).toBeNull()
  submit()
  fireEvent.click(await panel.findByText('应用修改'))
  await panel.findByText('已应用，可撤销')
  fireEvent.click(screen.getByLabelText('撤销'))
  await screen.findByText('1 项编辑尚未保存')
  fireEvent.click(screen.getByLabelText('重做'))
  await screen.findByText('2 项编辑尚未保存')
  fireEvent.click(screen.getByText('返回画布'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  expect(onChange.mock.calls[0][0].operations).toEqual([
    { type: 'image.rotate', degrees: 90 }, { type: 'image.adjust', brightness: 1.4, contrast: 1, saturation: 1, hue: 0 },
  ])
})

it('clips a GLX recolour proposal to the real mask and replaces transparent pixels without overlaying the old image', async () => {
  const size = { width: 2, height: 1, channels: 4 as const }
  const bytes = await sharp({ create: { ...size, background: 'red' } }).png().toBuffer()
  const proposal = bitmapProposal({ type: 'image.recolor', from: '#ff0000', to: '#00ff00', tolerance: 2,
    rectangles: [{ x: 0, y: 0, width: 1, height: 1 }] }, [{ x: .5, y: 0, width: .5, height: 1 }])
  const coloured = await editImageFile(bytes, [proposal])
  expect([...await sharp(coloured.bytes).raw().toBuffer()]).toEqual([255, 0, 0, 255, 0, 255, 0, 255])
  const candidate = await sharp({ create: { ...size, background: 'transparent' } }).png().toBuffer()
  const replacement = { type: 'image.replace-pixels', bytes: candidate } as const
  const next = await editImageFile(bytes, [proposal, replacement])
  expect([...await sharp(next.bytes).raw().toBuffer()]).toEqual(Array(8).fill(0))
  const jpeg = await sharp(bytes).jpeg().toBuffer()
  const expanded = await editImageFile(jpeg, [{ ...replacement, expansion: { left: 1, right: 1, top: 1, bottom: 1 } }], undefined, 'allow-png')
  expect(expanded).toMatchObject({ mimeType: 'image/png', width: 4, height: 3 })
  expect((await editImageFile(jpeg, [replacement])).mimeType).toBe('image/jpeg')
})

it('projects a directly drawn GLX selection and keeps a full-resolution original swap undoable within its chosen scope', async () => {
  const { ui, onChange } = await openGlxImage(true, true)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  const page = ui.container.querySelector<HTMLElement>('.media-file-editor__page')!
  page.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  fireEvent.click(screen.getByText('AI 框选'))
  const svg = screen.getByLabelText('拖动选择编辑区域')
  Object.assign(svg, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  fireEvent.pointerDown(svg, { pointerId: 1, button: 0, clientX: 10, clientY: 20 })
  fireEvent.pointerUp(svg, { pointerId: 1, button: 0, clientX: 20, clientY: 30 })
  expect(screen.getByText('photo.jpg · 选区')).toBeVisible()
  fireEvent.click(screen.getByText('替换图片'))
  fireEvent.change(screen.getByLabelText('选择工程图片'), { target: { value: 'cutout.png' } })
  fireEvent.click(await screen.findByText('只改此处'))
  await screen.findByText('1 项编辑尚未保存')
  expect(screen.getByTitle('cutout.png')).toBeVisible()
  expect(screen.getByText('320 × 160')).toBeVisible()
  fireEvent.click(screen.getByLabelText('撤销'))
  await screen.findByText('160 × 160')
  fireEvent.click(screen.getByLabelText('重做'))
  await screen.findByText('1 项编辑尚未保存')
  expect(confirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('返回画布'))
  await waitFor(() => expect(onChange).toHaveBeenCalledOnce())
  expect(onChange.mock.calls[0]).toMatchObject([{ kind: 'replace', filename: 'cutout.png', mimeType: 'image/png' }, 'first', false])
  expect(await sharp(onChange.mock.calls[0][0].bytes).metadata()).toMatchObject({ width: 320, height: 160 })
})

it('projects AI masks into the GLX original, asking about a shared background only upon application', async () => {
  const { ui, onChange, onClose, dirty } = await openGlxImage(true)
  const page = ui.container.querySelector<HTMLElement>('.media-file-editor__page')!
  page.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  const bounds = { x: 0, y: 0, width: 100, height: 120 }
  const { button, picker } = await propose({
    anchors: freezeRegionTargets(ui.container, bounds), image: new Image(), bounds, capturedAt: 1,
    location: { documentId: 'd', file: 'p.glx', surfaceId: 'A', stateId: '', revision: 4 },
  }, '{"intent":"brighten"}')
  expect(screen.queryByLabelText('选择修改范围')).toBeNull()
  await act(async () => { fireEvent.click(button) })
  picker.unmount()
  expect(onChange).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('只改此处')) })
  fireEvent.click(screen.getByText('返回画布'))
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  expect(dirty).toHaveBeenLastCalledWith(false)
  const [change, id, all] = onChange.mock.calls[0]
  expect([id, all]).toEqual(['first', false])
  expect(change.operations[0].rectangles).toHaveLength(2)
  expect(change.operations[0].rectangles[0].x).toBeCloseTo(.275)
  expect(change.operations[0].rectangles[0].y).toBeCloseTo(.325)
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
