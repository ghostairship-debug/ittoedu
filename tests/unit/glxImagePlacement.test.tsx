// @vitest-environment node
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { act, cleanup, fireEvent, render, renderHook, within } from '@testing-library/react/pure'
import { expect, it, onTestFinished, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { renderGlxImage } from '../../src/shared/workbench/glxImageDisplay'
import { useGlxImageDrop } from '../../src/renderer/glx/useGlxImageDrop'
import { acceptsImages, dragImageChoice, readImageTransfer } from '../../src/renderer/glx/glxImageTransfer'
import { WORKSPACE_IMAGE_DRAG_TYPE, WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const original = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="blue"/></svg>'
const placement = { id: 'first', pageId: 'start', path: 'files/a.svg', shared: true, frame: { x: 30, y: 40, w: 200, h: 100, z: 2 } }

async function setup() {
  const second = { ...placement, id: 'second', rotation: 90, outlets: [{ id: 'return', pageId: 'start' }],
    image: { fit: 'cover', alt: '说明 "A" <B>', focusX: 0, focusY: 1 } }
  const session = await glxOfficeSession({ [placement.path]: original,
    '.guoling/canvas.json': JSON.stringify({ blocks: [placement, second, { ...placement, id: 'fixed', locked: true }],
      cameras: [], states: [{ id: 'custom', pageId: 'start', name: '分支', visibleBlockIds: ['first'] }] }) })
  const png = await sharp({ create: { width: 36, height: 80, channels: 4, background: 'blue' } }).png().toBuffer()
  const change = { kind: 'replace', filename: '替换.png', mimeType: 'image/png', bytes: Uint8Array.from(png) }
  return { ...session, change }
}

it('changes one cropped placement, undoes it and explicitly rebinds only unlocked placements in one edit', async () => {
  const h = await setup()
  const edit = (props: object) => operateGlx(h.host, undefined!, { type: 'image', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, pageId: 'start', blockId: 'second', ...props })
  await edit({ change: { kind: 'crop', crop: { left: .25, top: 0, bottom: 0, right: 0 } } })
  const [first, cropped, fixed] = h.snapshot().canvas.blocks
  expect(cropped.frame).toEqual({ x: 55, y: 65, w: 150, h: 100, z: 2 })
  const depth = h.owner.read().undoDepth
  await edit({ change: h.change })
  const [before, changed] = h.snapshot().canvas.blocks
  expect(before).toEqual(first)
  expect(changed.path).not.toBe(cropped.path)
  expect(changed).toEqual({ ...cropped, path: changed.path })
  expect(h.owner.read().undoDepth).toBe(depth + 1)
  expect((await h.history('undo')).canvas.blocks[1]).toEqual(cropped)
  await edit({ change: h.change, replaceShared: true })
  const saved = await h.save()
  const [one, two, skipped] = saved.canvas.blocks
  expect(one.path).not.toBe(first.path)
  expect(two).toEqual({ ...cropped, path: one.path })
  expect(skipped).toEqual(fixed)
  expect(saved.files[first.path]).toBe(original)
  const image = JSDOM.fragment(renderGlxImage('photo.png', two)).querySelector('img')!
  expect(image.alt).toBe(cropped.image!.alt)
  expect(image.style.objectPosition).toBe('0% 100%')
})

it('drops at the scaled pointer, offers to replace on an image, and leaves input paste alone', async () => {
  const h = await setup()
  const dom = new JSDOM()
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  for (const key of ['HTMLElement', 'Element', 'Node', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement',
    'innerWidth', 'innerHeight'] as const) vi.stubGlobal(key, dom.window[key])
  onTestFinished(() => { cleanup(); dom.window.close(); vi.unstubAllGlobals() })
  const glx = vi.fn((data: unknown) => operateGlx(h.host, undefined!, data))
  Reflect.set(window, 'desktopAPI', { glx })
  const root = { current: document.createElement('div') }
  root.current.innerHTML = '<div class="glx-surface-viewport"><div class="glx-surface-page" data-page-id="start"><div class="glx-surface-block" data-block-id="first"></div></div></div><input>'
  document.body.append(root.current)
  const project = h.snapshot(), page = project.deck.pages[0]
  const area = root.current.querySelector<HTMLElement>('.glx-surface-page')!
  area.getBoundingClientRect = () => new window.DOMRect(20, 10, page.width / 2, page.height / 2)
  const error = vi.fn(), onSelect = vi.fn()
  const promises: Promise<unknown>[] = []
  const hook = renderHook(() => useGlxImageDrop({ active: true, root, project, pageId: page.id, stateId: 'custom',
    snapshot: h.owner.read(), track: task => { promises.push(task); return task }, receive: vi.fn(), onError: error, onSelect }))
  function Overlay() { return hook.result.current.overlay }
  const overlay = render(<Overlay />)
  const transfer = { types: ['Files'], files: [{ type: 'image/png', name: '截图.png', arrayBuffer: async () => h.change.bytes.buffer }] }
  const drop = (element: Element) => fireEvent(element, Object.assign(new window.MouseEvent('drop',
    { clientX: 220, clientY: 160, bubbles: true, cancelable: true }), { dataTransfer: transfer }))
  await act(async () => {
    fireEvent.paste(root.current.querySelector('input')!, { clipboardData: transfer })
    drop(area.firstElementChild!)
    await Promise.all(promises)
  })
  overlay.rerender(<Overlay />)
  expect(glx).not.toHaveBeenCalled()
  expect(within(document.body).getByRole('button', { name: '替换此图' })).toBeTruthy()
  await act(async () => {
    fireEvent.click(within(document.body).getByRole('button', { name: '另放一张' }))
    await Promise.all(promises)
  })
  const added = h.snapshot().canvas.blocks.at(-1)!
  expect(added.name).toBe('截图.png')
  expect(added.frame).toMatchObject({ x: 382, y: 260, w: 36, h: 80 })
  expect(onSelect).toHaveBeenCalledWith([added.id])
  expect(h.snapshot().canvas.states[0].visibleBlockIds).toContain(added.id)
  await act(async () => {
    fireEvent.paste(area, { clipboardData: transfer })
    await Promise.all(promises)
  })
  expect(glx).toHaveBeenCalledTimes(2)
  expect(h.snapshot().canvas.blocks.at(-1)?.frame).toMatchObject({ x: 382, y: 260 })
  expect(error.mock.calls.flat().filter(Boolean)).toEqual([])
})

it('resolves tree handles in the active workspace and requests the full result only at drop', async () => {
  const bytes = Uint8Array.of(3, 4, 5)
  const image = { name: '门店.png', mimeType: 'image/png', mediaKind: 'image', bytes }
  const entry = { workspaceId: 'ours', entryId: 'image', kind: 'file', resolvedPath: 'D:/test/门店.png' }
  const files = vi.fn().mockResolvedValueOnce({ workspaceId: 'ours' }).mockResolvedValueOnce(entry)
    .mockResolvedValueOnce({ ...entry, ...image }).mockResolvedValueOnce({ workspaceId: 'other' })
  const media = { directory: 'D:/test', files: files as unknown as WorkspaceFilesAPI }
  const data = new Map<string, string>([[WORKSPACE_IMAGE_DRAG_TYPE, '1'], [WORKSPACE_MEDIA_DRAG_TYPE,
    JSON.stringify({ version: 1, workspaceId: 'ours', entryIds: ['image'] })]])
  const transfer = { get types() { return Array.from(data.keys()) },
    setData: (key: string, value: string) => data.set(key, value), getData: (key: string) => data.get(key) } as unknown as DataTransfer
  expect(acceptsImages(transfer)).toBe(true)
  await expect(readImageTransfer(transfer, media)).resolves.toMatchObject({ kind: 'replace', filename: image.name, bytes })
  await expect(readImageTransfer(transfer, media)).rejects.toThrow('不属于当前工作空间')
  const readChoice = vi.fn().mockResolvedValue(image)
  vi.stubGlobal('window', { desktopAPI: { imageResults: { readChoice } } })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const ref = { kind: 'workspace' as const, workspaceId: 'ours', resourceId: 'result' }
  data.clear()
  dragImageChoice(transfer, { ref, kind: 'agent', width: 240, height: 120 })
  expect(readChoice).not.toHaveBeenCalled()
  await expect(readImageTransfer(transfer, media)).resolves.toMatchObject({ kind: 'replace', bytes })
  expect(readChoice).toHaveBeenCalledWith(ref, false)
})
