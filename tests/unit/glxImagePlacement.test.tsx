// @vitest-environment node
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { linkAuthorizedGlxSource, externalSessions } from '../../src/main/workbench/glx/glxExternalSession'
import { followSource } from '../../src/main/workbench/glx/GlxExternal'
import { act, cleanup, fireEvent, render, renderHook, within } from '@testing-library/react/pure'
import { expect, it, onTestFinished, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { renderGlxImage } from '../../src/shared/workbench/glxImageDisplay'
import { bitmapPlacement } from '../../src/renderer/documentFiles/media/bitmapPlacement'
import { useGlxImageDrop } from '../../src/renderer/glx/useGlxImageDrop'
import { isolateInScene, restoreSceneDifferences, sceneDifferences } from '../../src/renderer/glx/glxSceneEdits'
import { blockVisibleForReader } from '../../src/core/v2/guolingProject'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { acceptsImages, dragImageChoice, droppedMaterials, readImageTransfer } from '../../src/renderer/glx/glxImageTransfer'
import { WORKSPACE_IMAGE_DRAG_TYPE, WORKSPACE_MEDIA_DRAG_TYPE } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceFilesAPI } from '../../src/shared/workbench/workspaceFiles'
import { glxOfficeSession } from '../helpers/glxOfficeSession'
import { deliveryFiles } from '../../src/core/v2/glxDeliveryFiles'
import { glxMaterialUses, unusedGlxMaterials } from '../../src/core/v2/glxMaterialIndex'
import { bitmapEditSource } from '../../src/core/v2/glxImage'
import type { MediaFileOperation } from '../../src/shared/workbench/mediaFiles'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

const original = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="blue"/></svg>'
const placement = { id: 'first', pageId: 'start', path: 'files/a.svg', shared: true, frame: { x: 30, y: 40, w: 200, h: 100, z: 2 } }

it('uses the same off-centre cover position, filters and feather on the bitmap editing surface', () => {
  const block = { ...placement, image: { fit: 'cover' as const, focusY: .26,
    filters: { brightness: 1, contrast: 1.2, saturation: .8, blur: 3, grayscale: .2, feather: .5, featherShape: 'ellipse' as const } } }
  const view = bitmapPlacement(block, { width: 200, height: 200 })
  expect(view.toImage({ x: .5, y: .5 }).y).toBeCloseTo((50 + 26) / 200)
  expect(view.frame.maskImage).toContain('radial-gradient')
  expect(view.appearance.filter).toContain('contrast(1.2) saturate(0.8) grayscale(0.2) blur(3px)')
  const html = renderGlxImage('photo.png', block)
  expect(html).toContain('object-position:50% 26%')
  expect(html).toContain(view.appearance.filter)
  expect(html).toContain(view.frame.maskImage)
})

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

it('keeps replacement, free position and size local to one step and restores the original in place', async () => {
  const h = await setup()
  const edit = (operations: ProjectEditInput['operations']) => operateGlx(h.host, undefined!, { type: 'project',
    documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, operations })
  await edit([{ op: 'state.add', state: { id: 'other', pageId: 'start', name: '共用图片', visibleBlockIds: ['first'] } }])
  const before = h.snapshot()
  const { id, operations } = isolateInScene(before, before.canvas.states[0], before.canvas.blocks[0])
  await edit(operations)
  await operateGlx(h.host, undefined!, { type: 'image', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, pageId: 'start', blockId: id, change: h.change })
  await edit([{ op: 'block.move', blockId: id, x: 11, y: 53 }, { op: 'block.resize', blockId: id, w: 271, h: 60 }])
  const cold = await h.save()
  const [current, other] = cold.canvas.states
  const shown = (state: typeof current) => cold.canvas.blocks.filter(b => blockVisibleForReader(b, state))
  expect(shown(current)).toMatchObject([{ id, frame: { x: 11, y: 53, w: 271, h: 60 } }])
  expect(shown(current)[0].path).toMatch(/\.png$/)
  expect(shown(other)).toEqual([before.canvas.blocks[0]])
  const target = shown(current)[0].path
  const file = join(h.root, 'photo.png')
  await writeFile(file, h.change.bytes)
  const session = await linkAuthorizedGlxSource(h.owner, target, file)
  await writeFile(file, await sharp(h.change.bytes).resize(72, 24).png().toBuffer())
  await followSource(h.owner, externalSessions(h.owner).get(session)!)
  expect(await sharp(h.bytes(target)).metadata()).toMatchObject({ width: 72, height: 24 })
  expect(h.snapshot().files[placement.path]).toBe(original)
  const changed = sceneDifferences(cold, current).filter(row => row.block.id === id)
  expect(changed[0].base?.id).toBe('first')
  await edit(restoreSceneDifferences(cold, current, changed).operations)
  const restored = h.snapshot().canvas
  expect(restored.blocks).toEqual(before.canvas.blocks)
  expect(restored.states[0].visibleBlockIds).toEqual(['first'])
})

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

it('projects a visible mask to source pixels and commits the bitmap and placement as a single GLX edit', async () => {
  const path = 'files/photo.png'
  const first = { ...placement, path, outlets: [{ id: 'go', pageId: 'start' }],
    image: { fit: 'stretch', rotation: 90, flipX: true, crop: { left: .25, right: 0, top: .125, bottom: .125 } } }
  const other = { ...placement, path, id: 'other', image: { fit: 'cover' } }
  const size = { width: 160, height: 160 }
  const source = await sharp({ create: { ...size, channels: 4, background: { r: 88, g: 88, b: 88, alpha: .5 } } }).png().toBuffer()
  const h = await glxOfficeSession({ [path]: Uint8Array.from(source),
    '.guoling/canvas.json': JSON.stringify({ blocks: [first, other], cameras: [], states: [] }) })
  const before = h.snapshot().canvas.blocks
  const view = bitmapPlacement(before[0], size)
  const center = view.toImage({ x: .25, y: .75 })
  expect(center.x).toBeCloseTo(110 / size.width)
  expect(center.y).toBeCloseTo(70 / size.height)
  const rectangles = view.unproject([{ x: .2, y: .7, width: .1, height: .1 }])
  const edit = (replaceShared: boolean) => operateGlx(h.host, undefined!, {
    type: 'image', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start',
    blockId: 'first', replaceShared, change: { kind: 'pixels', operations: [
      { type: 'image.adjust', rectangles, brightness: 1.25, contrast: 1, saturation: 1, hue: 0 },
    ] },
  })
  await edit(false)
  const [changed, untouched] = h.snapshot().canvas.blocks
  expect(changed.path).not.toBe(path)
  expect(changed).toEqual({ ...before[0], path: changed.path })
  expect(untouched).toEqual(before[1])
  expect((await h.history('undo')).files[changed.path]).toBeUndefined()
  expect(h.snapshot().canvas.blocks).toEqual(before)
  await h.history('redo')
  const saved = await h.save()
  const raw = (file: string) => sharp(saved.files[file] as Uint8Array).ensureAlpha().raw().toBuffer()
  const [pixels, pristine] = await Promise.all([raw(changed.path), raw(path)])
  const at = (x: number, y: number) => 4 * (x + y * size.width)
  expect(pixels[at(110, 70)]).toBeGreaterThan(pristine[at(110, 70)])
  expect(pixels[at(110, 70) + 3]).toBe(pristine[at(110, 70) + 3])
  for (const [x, y] of [[103, 70], [110, 76], [40, 120]]) expect(pixels[at(x, y)]).toBe(pristine[at(x, y)])
  await h.history('undo')
  await edit(true)
  expect(h.snapshot().canvas.blocks).toEqual(before)
  const shared = await sharp(h.bytes(path)).ensureAlpha().raw().toBuffer()
  expect(shared[at(110, 70)]).toBe(pixels[at(110, 70)])
})

it('restores the first pixels after a split, shared edit and cold reopen without exposing backups to playback', async () => {
  const path = 'files/blue.png'
  const bytes = await sharp({ create: { width: 100, height: 60, channels: 4, background: '#1655ee' } }).png().toBuffer()
  const blocks = ['first', 'other', 'third'].map(id => ({ ...placement, id, path, rotation: 20 }))
  const h = await glxOfficeSession({ [path]: bytes, '.guoling/canvas.json': JSON.stringify({ blocks, cameras: [], states: [] }) })
  const edit = (blockId: string, replaceShared: boolean, ...operations: MediaFileOperation[]) => operateGlx(h.host, undefined!, {
    type: 'image', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision, pageId: 'start',
    blockId, replaceShared, change: { kind: 'pixels', operations },
  })
  const resize = { type: 'image.resample', width: 50, height: 30 } as const
  const restore = { type: 'image.restore' } as const
  const inspect = async (file: Uint8Array) => {
    const { info, data } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    return [info.width, info.height, ...data.subarray(0, 3)]
  }
  const start = [100, 60, 22, 85, 238]
  await edit('first', false, { type: 'image.recolor', from: '#1655ee', to: '#fd3022', tolerance: 0 }, resize)
  const split = h.snapshot().canvas.blocks[0].path
  expect(await inspect(h.bytes(split))).toEqual([50, 30, 253, 48, 34])
  expect(await inspect(h.bytes(path))).toEqual(start)
  expect(h.snapshot().canvas.bitmapOriginals).toEqual({ [split]: path })
  await edit('other', true, resize)
  const cold = await h.save()
  const backup = cold.canvas.bitmapOriginals![path]!
  expect(cold.canvas.bitmapOriginals).toEqual({ [split]: backup, [path]: backup })
  expect(cold.canvas.blocks).toEqual([{ ...blocks[0], path: split }, ...blocks.slice(1)])
  expect(await inspect(bitmapEditSource(cold, split, [restore]))).toEqual(start)
  expect(await inspect(h.bytes(path))).toEqual([50, 30, 22, 85, 238])
  expect(deliveryFiles(cold, new Set([split, path]))).not.toContain(backup)
  expect(unusedGlxMaterials(glxMaterialUses(cold))).not.toContain(backup)
  const withoutFirst = h.snapshot()
  withoutFirst.canvas.blocks = withoutFirst.canvas.blocks.filter(block => block.id !== 'first')
  await h.session.commit(withoutFirst, h.session.revision)
  await operateGlx(h.host, undefined!, { type: 'materials', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, pageId: 'start', remove: [split] })
  expect(h.snapshot().files[split]).toBeUndefined()
  expect(h.snapshot().canvas.bitmapOriginals).toEqual({ [path]: backup })
  expect(await inspect(h.bytes(backup))).toEqual(start)
  await h.history('undo')
  await h.history('undo')
  expect(h.snapshot().canvas.bitmapOriginals).toEqual(cold.canvas.bitmapOriginals)
  await edit('first', true, restore)
  expect(await inspect(h.bytes(split))).toEqual(start)
  expect(await inspect(h.bytes(path))).toEqual([50, 30, 22, 85, 238])
  await h.history('undo')
  expect(await inspect(h.bytes(split))).toEqual([50, 30, 253, 48, 34])
  await h.history('redo')
  await edit('other', true, restore)
  const restored = await h.save('还原.glx')
  expect(restored.canvas.bitmapOriginals).toBeUndefined()
  expect(restored.files[backup]).toBeUndefined()
  for (const block of restored.canvas.blocks) expect(await inspect(restored.files[block.path] as Uint8Array)).toEqual(start)
})

it('leaves an animated original intact when a pixel edit is requested', async () => {
  const path = 'files/two-frames.gif'
  const gif = await sharp(Buffer.from([255, 0, 0, 0, 255, 0]), {
    raw: { width: 1, height: 2, pageHeight: 1, channels: 3 },
  }).gif().toBuffer()
  const h = await glxOfficeSession({ [path]: Uint8Array.from(gif),
    '.guoling/canvas.json': JSON.stringify({ blocks: [{ ...placement, path }], cameras: [], states: [] }) })
  const baseRevision = h.session.revision
  await expect(operateGlx(h.host, undefined!, {
    type: 'image', documentId: h.documentId, epoch: h.epoch, baseRevision, pageId: 'start', blockId: 'first',
    change: { kind: 'pixels', operations: [{ type: 'image.rotate', degrees: 90 }] },
  })).rejects.toThrow('多帧')
  expect(h.session.revision).toBe(baseRevision)
  expect((await sharp(h.bytes(path), { animated: true }).metadata()).pages).toBe(2)
})

it('avoids covering a title with a picker image but allows an explicit drop on the same spot', async () => {
  const title = { id: 'title', pageId: 'start', path: 'title.html', shared: true,
    frame: { x: 510, y: 328, w: 260, h: 64, z: 1 } }
  const h = await glxOfficeSession({ 'title.html': '<p>湖边观察课</p>',
    '.guoling/canvas.json': JSON.stringify({ blocks: [title], cameras: [], states: [] }) })
  const bytes = await sharp({ create: { width: 400, height: 300, channels: 4, background: 'blue' } }).png().toBuffer()
  const insert = (autoPlace?: boolean) => operateGlx(h.host, undefined!, {
    type: 'image', documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision,
    pageId: 'start', point: { x: 640, y: 360 }, autoPlace,
    change: { kind: 'replace', filename: '湖畔.png', mimeType: 'image/png', bytes: Uint8Array.from(bytes) },
  })
  await insert(true)
  const [heading, image] = h.snapshot().canvas.blocks
  expect(heading.frame).toEqual(title.frame)
  const { x, w } = image.frame
  expect(x + w <= title.frame.x || x >= title.frame.x + title.frame.w).toBe(true)
  expect((await h.history('undo')).canvas.blocks).toHaveLength(1)
  await insert()
  expect(h.snapshot().canvas.blocks.at(-1)?.frame).toMatchObject({ x: 440, y: 210, w: 400, h: 300 })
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

it('文件树混选没有单图提示时仍按当前句柄解析，移除的条目不连带其他文件', async () => {
  const transfer = { getData: () => JSON.stringify({ workspaceId:'selected', ids:['intro.html','old','book.xlsx'] }) } as unknown as DataTransfer
  const files = (async (input: { type:string; entryId?:string }) => {
    if (input.type === 'root') return { workspaceId:'selected' }
    if (input.entryId === 'old') throw new Error('文件已移除')
    return { workspaceId:'selected', kind:'file', entryId:input.entryId, resolvedPath:'/work/' + input.entryId }
  }) as WorkspaceFilesAPI
  expect(await droppedMaterials(transfer,{directory:'/work',files})).toEqual({
    workspacePaths:['/work/intro.html','/work/book.xlsx'], skipped:['文件已移除'],
  })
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
