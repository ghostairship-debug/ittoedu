import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { createRef } from 'react'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { useDocumentCanvas } from '../../src/renderer/documentFiles/DocumentCanvas'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'

vi.mock('../../src/renderer/documentFiles/media/PdfPagePreview', () => ({ PdfPagePreview: () => null }))
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps the previous pan for undo when a narrower crop constrains the displayed offset', () => {
  const initialProps = { width: 800, height: 480 }
  const { result, rerender } = renderHook((size: typeof initialProps) => useDocumentCanvas(size, true), { initialProps })
  const original = { zoom: 2, x: 470, y: 20 }
  act(() => result.current.restoreView(original))
  rerender({ width: 80, height: 130 })
  // The crop is already rendered when the editor captures the view for undo.
  expect(result.current.view).toEqual(original)
})

it('fits only a successful file crop and restores the zoomed view on keyboard undo', async () => {
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:crop' }; static revokeObjectURL() {} })
  const snapshot = { binding: { path: 'fixture.png', fileVersion: '1', bindingVersion: 1 },
    content: { kind: 'image' as const, mimeType: 'image/png', width: 200, height: 100, editable: true, bytes: Uint8Array.of(1) } }
  const cropped = { ...snapshot, content: { ...snapshot.content, width: 100, height: 50 } }
  const preview = vi.fn(async () => cropped).mockRejectedValueOnce(new Error('草稿预览失败'))
  const { container } = render(<MediaFileEditor snapshot={snapshot} port={{ preview, save: async () => cropped, reload: async () => snapshot }} />)
  const page = container.querySelector<HTMLElement>('.media-file-editor__page')!
  const viewport = page.parentElement!
  const overlay = screen.getByLabelText('拖动选择编辑区域')
  Object.assign(overlay, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    getBoundingClientRect: () => new DOMRect(0, 0, 250, 125) })
  const crop = async () => {
    const button = screen.getByRole('button', { name: '框选裁剪' })
    button.focus(); fireEvent.click(button)
    const pointer = (type: string, x: number, y: number) => fireEvent(overlay,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerId: 1 }))
    pointer('pointerdown', 150, 80)
    await act(async () => { pointer('pointerup', 25, 17.5) })
  }
  fireEvent.click(screen.getByRole('button', { name: '放大画布' }))
  expect(page.style.width).toBe('250px')
  await crop()
  expect(page.style.width).toBe('250px')
  await crop()
  expect(viewport).toHaveFocus()
  expect(page.style.width).toBe('100px')
  await act(async () => { fireEvent.keyDown(viewport, { key: 'z', ctrlKey: true }) })
  expect(page.style.width).toBe('250px')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重做' })) })
  expect(page.style.width).toBe('100px')
})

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
