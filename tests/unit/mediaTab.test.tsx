import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRef } from 'react'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import { readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'
import { wavFixture } from '../helpers/glxMediaResources'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'

const picker = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ app: {}, dialog: { showOpenDialog: picker } }))

it('shows the original dimensions and releases each media tab preview on editing, undo, redo and close', async () => {
  const bytes = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#fff' } }).png().toBuffer()
  const replace = vi.fn(async () => { throw Error('Unexpected original write') })
  const service = new MediaFilesService({ read: async () => bytes, replace })
  const binding = { path: 'diagram.png', fileVersion: 'original', bindingVersion: 1 }
  const snapshot = await service.open(binding)
  let sequence = 0
  const create = vi.fn(() => 'blob:media-preview-' + ++sequence), revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
  const release = vi.spyOn(service, 'release')
  const editor = createRef<MediaFileEditorHandle>()
  const view = render(<MediaFileEditor ref={editor} snapshot={snapshot} port={{
    preview: service.preview.bind(service), save: service.save.bind(service), reload: service.open.bind(service), release: service.release.bind(service),
  }} />)
  onTestFinished(() => { view.unmount(); vi.unstubAllGlobals() })
  const preview = () => screen.getByRole('img', { name: '当前图片' })
  expect(screen.getByRole('status')).toHaveTextContent('80 × 60')
  expect(preview()).toHaveAttribute('src', 'blob:media-preview-1')
  expect(create).toHaveBeenCalledWith(expect.any(Blob))

  const click = async (name: string) => act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    await editor.current!.drain()
  })
  await click('顺时针旋转')
  expect(preview()).toHaveAttribute('src', 'blob:media-preview-2')
  expect(editor.current!.captureCopyDraft().operations).toEqual([{ type: 'image.rotate', degrees: 90 }])
  await click('撤销')
  expect(screen.getByRole('status')).toHaveTextContent('80 × 60')
  expect(editor.current!.captureCopyDraft().operations).toEqual([])
  await click('重做')
  expect(editor.current!.captureCopyDraft().operations).toEqual([{ type: 'image.rotate', degrees: 90 }])
  expect(preview()).toHaveAttribute('src', 'blob:media-preview-4')
  expect(revoke).not.toHaveBeenCalledWith('blob:media-preview-4')
  await act(async () => view.unmount())
  expect(revoke.mock.calls.flat()).toEqual(create.mock.results.map(result => result.value))
  expect(release).toHaveBeenCalledWith(binding)
  expect(replace).not.toHaveBeenCalled()
})

it('inserts media through the GLX toolbar and reuses originals as separately selectable blocks with undo and save', async () => {
  const user = userEvent.setup()
  const h = await mountGlxWorkspace()
  const selection = () => h.ref.current!.glxSelection!()?.blockIds
  const image = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#abc' } }).png().toBuffer()
  const files = [
    ['diagram.png', image], ['lesson.webm', await readFile('tests/fixtures/r18CommonTasks/materials/motion.webm')], ['rain.wav', wavFixture()],
  ] as const
  for (const [name, bytes] of files) {
    const filename = join(h.root, name)
    await writeFile(filename, bytes)
    picker.mockResolvedValueOnce({ canceled: false, filePaths: [filename] })
    const count = h.snapshot().canvas.blocks.length
    fireEvent.click(screen.getByRole('button', { name: '插入原件' }))
    await waitFor(() => {
      const blocks = h.snapshot().canvas.blocks
      expect(blocks).toHaveLength(count + 1)
      expect(selection()).toEqual([blocks[count].id])
    })
  }
  expect(picker).toHaveBeenCalledTimes(files.length)
  const initial = h.snapshot()
  const originals = initial.canvas.blocks
  if (!screen.queryByLabelText('工程原件')) fireEvent.click(screen.getByTitle('原件与镜头'))
  for (const [index, original] of originals.entries()) {
    const before = h.owner.read().undoDepth
    const source = screen.getByLabelText('工程原件')
    await user.selectOptions(source, original.path)
    expect(source).toHaveValue(original.path)
    await user.click(screen.getByRole('button', { name: '放到本页' }))
    await waitFor(() => {
      const block = h.snapshot().canvas.blocks[originals.length + index]
      expect(block).toMatchObject({ pageId: 'start', shared: true, path: original.path,
        frame: { w: 640, h: original.path.endsWith('.wav') ? 54 : 360 } })
      expect(block.id).not.toBe(original.id)
      expect(selection()).toEqual([block.id])
    })
    expect(h.owner.read().undoDepth).toBe(before + 1)
  }
  const placed = h.snapshot()
  expect(placed.files).toEqual(initial.files)
  expect(placed.manifest.media).toEqual(initial.manifest.media)
  fireEvent.keyDown(screen.getByRole('region', { name: '自由画布' }), { key: 'Delete' })
  await waitFor(() => expect(h.snapshot().canvas.blocks).toEqual(placed.canvas.blocks.slice(0, -1)))
  expect(h.snapshot().manifest.media).toEqual(initial.manifest.media)
  fireEvent.click(screen.getByTitle('撤销'))
  await waitFor(() => expect(h.snapshot().canvas.blocks).toEqual(placed.canvas.blocks))
  await act(async () => { expect(await h.ref.current!.flush()).toBe(true) })
  const reopened = modelToProjectData(await readGlxModel(h.filename, h.host.glx(h.documentId).key))
  expect(reopened.canvas.blocks).toEqual(placed.canvas.blocks)
  const restoredImage = reopened.files[originals[0].path]
  expect(restoredImage instanceof Uint8Array && image.equals(restoredImage)).toBe(true)
  expect(reopened.manifest.media).toEqual(initial.manifest.media)
}, 20_000)
