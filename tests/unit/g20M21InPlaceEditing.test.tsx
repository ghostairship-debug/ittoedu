// @vitest-environment node
import { JSDOM } from 'jsdom'
import sharp from 'sharp'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react/pure'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GlxImageEditor } from '../../src/renderer/glx/GlxImageEditor'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import type { GlxImageChange } from '../../src/shared/workbench/glxImageDisplay'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

beforeEach(() => {
  const dom = new JSDOM()
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  for (const key of ['HTMLElement', 'MutationObserver', 'Node'] as const) vi.stubGlobal(key, dom.window[key])
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { cleanup(); window.close(); vi.unstubAllGlobals() })

const photo = { id: 'photo', pageId: 'start', path: 'files/original.svg', shared: true,
  frame: { x: 40, y: 60, w: 640, h: 360, z: 1 } }
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="blue"/></svg>'

async function openPhoto() {
  const scope = await glxOfficeSession({ [photo.path]: svg,
    '.guoling/canvas.json': JSON.stringify({ blocks: [photo], cameras: [], states: [] }) })
  const bytes = await sharp({ create: { width: 32, height: 20, channels: 4, background: 'green' } }).png().toBuffer()
  const replacement = { name: 'new.png', mimeType: 'image/png', bytes: Uint8Array.from(bytes) }
  const selectImage = vi.fn(async () => replacement)
  Reflect.set(window, 'desktopAPI', { selectImage })
  const current = document.createElement('div')
  current.dataset.active = 'true'
  const stage = document.createElement('div'), element = document.createElement('div')
  stage.className = 'glx-stage'
  element.className = 'glx-surface-block'
  element.dataset.blockId = photo.id
  stage.getBoundingClientRect = () => new window.DOMRect(0, 0, 1000, 800)
  element.getBoundingClientRect = () => new window.DOMRect(120, 130, 320, 180)
  current.append(stage); stage.append(element)
  const root = { current }
  const block = () => scope.snapshot().canvas.blocks[0]!
  const onChange = vi.fn(async (change: GlxImageChange) => {
    await operateGlx(scope.host, undefined!, { type: 'image', documentId: scope.documentId, epoch: scope.epoch,
      baseRevision: scope.session.revision, pageId: photo.pageId, blockId: photo.id, change })
  })
  const draw = () => <GlxImageEditor root={root} block={block()} revision={scope.session.revision}
    file={scope.snapshot().files[block().path]!} onChange={onChange} onSource={vi.fn()} onClose={vi.fn()} />
  const view = render(draw())
  const refresh = () => view.rerender(draw())
  const button = (name: string) => view.getByRole('button', { name })
  const apply = async (action: () => void) => {
    const count = onChange.mock.calls.length
    await act(async () => {
      action()
      await Promise.resolve()
      await onChange.mock.results[count]?.value
    })
    expect(onChange).toHaveBeenCalledTimes(count + 1)
    refresh()
  }
  return { ...scope, view, block, selectImage, apply, button, root, onChange, refresh, replacement }
}

it('keeps named guides in the project and previews a locked crop without writing or replacing the source', async () => {
  const { view, block, root, apply, button, owner, save, history } = await openPhoto()
  fireEvent.click(view.getByText('图片安全区（0）'))
  await apply(() => fireEvent.click(button('添加安全区')))
  expect(root.current.querySelector('.glx-image-safe-guide')?.textContent).toBe('安全区 1')
  const before = owner.read()
  fireEvent.click(button('裁剪'))
  expect(root.current.querySelector('.glx-image-cropping')).not.toBeNull()
  fireEvent.click(button('锁定比例'))
  const left = view.getByRole('slider', { name: '裁剪左边' })
  left.setPointerCapture = vi.fn()
  const pointer = (type: string, clientX: number) => fireEvent(left,
    Object.assign(new window.MouseEvent(type, { bubbles: true, clientX, clientY: 220 }), { pointerId: 1 }))
  pointer('pointerdown', 120); pointer('pointerup', 184)
  const box = view.getByTestId('image-crop-box')
  expect(parseFloat(box.style.width)).toBeCloseTo(256)
  expect(parseFloat(box.style.height)).toBeCloseTo(144)
  fireEvent.click(button('预览'))
  expect(box.querySelector('.glx-image-safe-guide')).toBeNull()
  expect(view.getByRole('dialog').querySelector('img')?.style.width).toBe('125%')
  expect(owner.read().revision).toBe(before.revision)
  await apply(() => fireEvent.click(button('完成')))
  expect(root.current.querySelector('.glx-image-cropping')).toBeNull()
  const reopened = await save()
  expect(reopened.canvas.blocks[0].image?.safeAreas?.[0]).toMatchObject({ label: '安全区 1', width: .8 })
  expect(reopened.canvas.blocks[0].frame).toMatchObject({ w: 512, h: 288 })
  expect(reopened.files[photo.path]).toBe(svg)
  await history('undo')
  expect(block().frame).toEqual(photo.frame)
})

it('M21 changes image fit, cancels a crop, then crops in place as one undoable edit at half scale', async () => {
  const { view, block, apply, button, owner, history, onChange } = await openPhoto()
  const panel = within(view.getByRole('dialog', { name: '图片简易编辑' }))
  expect(panel.getAllByRole('button', { name: '替换图片' })).toHaveLength(1)
  const fit = panel.getByRole('combobox', { name: '图片显示方式' }) as HTMLSelectElement
  expect([...fit.options].map(option => option.value)).toEqual(['contain', 'cover', 'stretch'])
  expect(fit.value).toBe('contain')
  await apply(() => fireEvent.change(fit, { target: { value: 'cover' } }))
  expect(block().image?.fit).toBe('cover')
  const before = owner.read()
  fireEvent.click(button('裁剪'))
  expect(view.queryByRole('dialog', { name: '图片简易编辑' })).toBeNull()
  fireEvent.keyDown(view.getByRole('dialog', { name: '裁剪图片' }), { key: 'Escape' })
  expect(view.queryByRole('dialog', { name: '裁剪图片' })).toBeNull()
  expect(owner.read().revision).toBe(before.revision)
  expect(onChange).toHaveBeenCalledTimes(1)
  fireEvent.click(button('裁剪'))
  const right = view.getByRole('slider', { name: '裁剪右边' })
  right.setPointerCapture = vi.fn()
  const pointer = (type: string, clientX: number) => fireEvent(right,
    Object.assign(new window.MouseEvent(type, { bubbles: true, clientX, clientY: 200 }), { pointerId: 1 }))
  pointer('pointerdown', 440); pointer('pointermove', 410); pointer('pointerup', 410)
  expect(view.getByTestId('image-crop-box').style.width).toBe('290px')
  await apply(() => fireEvent.click(button('完成')))
  expect(block().frame).toEqual({ ...photo.frame, w: 580 })
  expect(block().image?.crop).toEqual({ left: 0, top: 0, right: 30 / 320, bottom: 0 })
  expect(owner.read()).toMatchObject({ revision: before.revision + 1, undoDepth: before.undoDepth + 1 })
  await history('undo')
  expect(block().frame).toEqual(photo.frame)
  expect(block().image).toMatchObject({ fit: 'cover', crop: { right: 0 } })
})

it('M21 keeps the image frame and settings across replacement, GLX reopen and a single undo', async () => {
  const { button, block, owner, apply, history, save, selectImage, replacement } = await openPhoto()
  await apply(() => fireEvent.click(button('水平翻转')))
  const before = block(), depth = owner.read().undoDepth
  await apply(() => fireEvent.click(button('替换图片')))
  expect(selectImage).toHaveBeenCalledTimes(1)
  expect(block().path).not.toBe(before.path)
  expect(block()).toMatchObject({ frame: before.frame, image: { flipX: true } })
  expect(owner.read().undoDepth).toBe(depth + 1)
  const reopened = await save()
  expect(reopened.canvas.blocks[0]).toEqual(block())
  expect([...reopened.files[block().path]!]).toEqual([...replacement.bytes])
  expect(reopened.files[before.path]).toBe(svg)
  await history('undo')
  expect(block()).toEqual(before)
})

it('M21 drops a stale crop and never applies a picker result after leaving the image', async () => {
  const { view, button, refresh, history, apply, onChange, root, owner, selectImage } = await openPhoto()
  await apply(() => fireEvent.click(button('水平翻转')))
  fireEvent.click(button('裁剪'))
  await history('undo')
  refresh()
  expect(view.queryByRole('dialog', { name: '裁剪图片' })).toBeNull()
  expect(view.getByRole('alert').textContent).toContain('工程已改变')
  const before = owner.read()
  await act(async () => {
    fireEvent.click(button('替换图片'))
    root.current.dataset.active = 'false'
  })
  expect(selectImage).toHaveBeenCalledTimes(1)
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(owner.read()).toEqual(before)
})
