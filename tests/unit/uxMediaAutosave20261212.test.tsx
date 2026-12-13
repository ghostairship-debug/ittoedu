import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRef } from 'react'
import sharp from 'sharp'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'

vi.mock('../../src/renderer/documentFiles/media/PdfPagePreview', () => ({ PdfPagePreview: () => null }))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it.each(['pointerup', 'pointercancel'])('waits for crop %s before autosaving the rotated image', async end => {
  const dir = await mkdtemp(join(tmpdir(), 'media-autosave-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const binding = { path: join(dir, 'image.png'), fileVersion: '1', bindingVersion: 1 }
  await sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).png().toFile(binding.path)
  const service = new MediaFilesService({
    read: target => readFile(target.path),
    replace: async (target, bytes) => { await writeFile(target.path, bytes); return { ...target, fileVersion: '2' } },
  })
  const snapshot = await service.open(binding)
  const save = vi.fn(service.save.bind(service))
  const editor = createRef<MediaFileEditorHandle>()
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:crop' }; static revokeObjectURL() {} })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  render(<MediaFileEditor snapshot={snapshot} ref={editor} port={{
    preview: service.preview.bind(service), save, reload: target => service.open(target),
  }} />)
  fireEvent.click(screen.getByRole('switch', { name: '自动保存' }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '顺时针旋转' }))
    await editor.current!.drain()
  })
  fireEvent.click(screen.getByRole('button', { name: '框选裁剪' }))
  const svg = screen.getByLabelText('拖动选择编辑区域')
  Object.assign(svg, {
    setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 200 }),
  })
  const pointer = (type: string, x: number, y: number, pointerId = 1) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
    fireEvent(svg, Object.assign(event, { pointerId }))
  }
  pointer('pointerdown', 0, 0)
  pointer('pointermove', 50, 200)
  pointer('pointercancel', 0, 0, 2)
  await act(async () => { await vi.advanceTimersByTimeAsync(900) })
  await expect(editor.current!.flush()).resolves.toBe(false)
  expect(save).not.toHaveBeenCalled()
  await act(async () => { pointer(end, 50, 200); await editor.current!.drain() })
  await act(async () => { await vi.advanceTimersByTimeAsync(800); await editor.current!.drain() })
  expect(save).toHaveBeenCalledTimes(1)
  const reopened = await service.open(editor.current!.binding())
  expect(reopened.content).toMatchObject({ width: end === 'pointerup' ? 10 : 20, height: 40 })
})
