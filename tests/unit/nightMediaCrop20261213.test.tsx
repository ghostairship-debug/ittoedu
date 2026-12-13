import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'

vi.mock('../../src/renderer/documentFiles/media/PdfPagePreview', () => ({ PdfPagePreview: () => null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each(['hide', 'blur'])('cancels a captured crop on %s without changing earlier edits', async interruption => {
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:crop' }; static revokeObjectURL() {} })
  const snapshot = { binding: { path: 'fixture.png', fileVersion: '1', bindingVersion: 1 },
    content: { kind: 'image' as const, mimeType: 'image/png', width: 200, height: 100, editable: true, bytes: Uint8Array.of(1) } }
  const editor = createRef<MediaFileEditorHandle>()
  const port = { preview: vi.fn(async () => snapshot), save: async () => snapshot, reload: async () => snapshot }
  const tab = (hidden: boolean) => <div hidden={hidden}><MediaFileEditor ref={editor} snapshot={snapshot} port={port} /></div>
  const ui = render(tab(false))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '水平翻转' })) })
  fireEvent.click(screen.getByRole('button', { name: '框选裁剪' }))
  const svg = screen.getByLabelText('拖动选择编辑区域')
  Object.assign(svg, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    getBoundingClientRect: () => new DOMRect(0, 0, svg.closest('[hidden]') ? 0 : 200, svg.closest('[hidden]') ? 0 : 100) })
  const pointer = (type: string, clientX: number, clientY: number) =>
    fireEvent(svg, Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY }), { pointerId: 1 }))
  pointer('pointerdown', 40, 20)
  pointer('pointermove', 100, 50)
  if (interruption === 'hide') ui.rerender(tab(true))
  else fireEvent.blur(window)
  await act(async () => { pointer('pointerup', 120, 60) })
  expect(editor.current!.captureCopyDraft().operations).toEqual([{ type: 'image.flip', direction: 'horizontal' }])
  expect(port.preview).toHaveBeenCalledOnce()
})

it('drops a crop started on a rotated image when undo changes the image before pointerup', async () => {
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:crop' }; static revokeObjectURL() {} })
  let bytes: Uint8Array = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).png().toBuffer()
  const service = new MediaFilesService({
    read: async () => bytes,
    replace: async (binding, saved) => { bytes = saved; return { ...binding, fileVersion: '2' } },
  })
  const snapshot = await service.open({ path: 'fixture.png', fileVersion: '1', bindingVersion: 1 })
  const editor = createRef<MediaFileEditorHandle>()
  render(<MediaFileEditor ref={editor} snapshot={snapshot} port={{
    preview: service.preview.bind(service), save: service.save.bind(service), reload: service.open.bind(service),
  }} />)
  const click = async (name: string) => act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await editor.current!.drain()
  })
  await click('顺时针旋转')
  await click('框选裁剪')
  const svg = screen.getByLabelText('拖动选择编辑区域')
  Object.assign(svg, {
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 200 }),
  })
  const pointer = (type: string, x: number, y: number) => {
    fireEvent(svg, Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerId: 1 }))
  }
  pointer('pointerdown', 0, 0)
  pointer('pointermove', 50, 200)
  fireEvent.keyDown(screen.getByRole('button', { name: '框选裁剪' }), { key: 'z', ctrlKey: true })
  await act(async () => { pointer('pointerup', 50, 200); await editor.current!.drain() })
  expect(editor.current!.captureCopyDraft().operations).toEqual([])
  expect(screen.getByRole('button', { name: '重做' })).toBeEnabled()

  await click('重做')
  pointer('pointerdown', 0, 0)
  await act(async () => { pointer('pointerup', 50, 200); await editor.current!.drain() })
  await act(async () => { expect(await editor.current!.flush()).toBe(true) })
  expect((await service.open(editor.current!.binding())).content).toMatchObject({ width: 10, height: 40 })
})
