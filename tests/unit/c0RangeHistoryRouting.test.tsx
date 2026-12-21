// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MediaFileEditor, type MediaFileEditorHandle } from '../../src/renderer/documentFiles/media/MediaFileEditor'
import type { MediaFileSnapshot } from '../../src/shared/workbench/mediaFiles'
import { mountGlxWorkspace } from '../helpers/mountGlxWorkspace'

vi.mock('electron', () => ({ app: {}, dialog: {} }))
vi.mock('../../src/renderer/documentFiles/media/PdfPagePreview', () => ({ PdfPagePreview: () => null }))
afterEach(cleanup)

async function key(target: HTMLElement, value: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, composed: true, cancelable: true, ...init })
  await act(async () => { target.dispatchEvent(event) })
  return event.defaultPrevented
}

it('routes retained range focus to the current image draft without consuming range, IME or clipboard input', async () => {
  vi.stubGlobal('URL', class extends URL { static createObjectURL() { return 'blob:range' }; static revokeObjectURL() {} })
  onTestFinished(() => { vi.unstubAllGlobals() })
  const snapshot: MediaFileSnapshot = { binding: { path: 'D:/picture.png', fileVersion: '1', bindingVersion: 1 },
    content: { kind: 'image', bytes: new Uint8Array([1]), mimeType: 'image/png', width: 100, height: 100, editable: true } }
  const ref = createRef<MediaFileEditorHandle>()
  const preview = vi.fn(async () => snapshot)
  render(<MediaFileEditor snapshot={snapshot} ref={ref} port={{ preview, save: async () => snapshot, reload: async () => snapshot }} />)
  const draft = () => ref.current!.captureCopyDraft()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '顺时针旋转' })) })
  fireEvent.click(screen.getByRole('button', { name: '调色' }))
  const range = screen.getByRole('slider', { name: '亮度' })
  fireEvent.change(range, { target: { value: '145' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '应用调色' })) })
  range.focus()
  const before = draft()
  expect(before.operations).toHaveLength(2)
  expect(before.operations[1]).toMatchObject({ type: 'image.adjust', brightness: 1.45 })
  expect(await key(range, 'z', { ctrlKey: true })).toBe(true)
  expect(draft()).toEqual({ ...before, operations: before.operations.slice(0, 1) })
  expect(document.activeElement).toBe(range)
  expect(await key(range, 'ArrowRight')).toBe(false)
  expect(await key(range, 'Delete')).toBe(false)
  expect(await key(range, 'v', { ctrlKey: true })).toBe(false)
  expect(await key(range, 'y', { ctrlKey: true, isComposing: true })).toBe(false)
  expect(await key(range, 'y', { ctrlKey: true, keyCode: 229 })).toBe(false)
  expect(draft().operations).toHaveLength(1)
  expect(await key(range, 'y', { ctrlKey: true })).toBe(true)
  expect(draft()).toEqual(before)
  expect(preview).toHaveBeenCalledTimes(4)
})

it('keeps native text undo local and routes only editor shortcuts to the current GLX session', async () => {
  const h = await mountGlxWorkspace()
  const before = h.snapshot()
  await act(async () => { await h.humanWrite('index.html', '<main>新内容</main>') })
  const after = h.snapshot()
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  const editor = screen.getByTitle('撤销').closest<HTMLElement>('.glx-workspace')!
  const main = screen.getByTitle('撤销')
  for (const input of [document.createElement('input'), document.createElement('textarea'), document.createElement('div')]) {
    if (input.tagName === 'DIV') {
      input.setAttribute('contenteditable', 'true'); input.tabIndex = 0
      Object.defineProperty(input, 'isContentEditable', { value: true })
    }
    editor.append(input); input.focus()
    expect(await key(input, 'z', { ctrlKey: true })).toBe(false)
  }
  const host = document.createElement('div'), source = document.createElement('textarea')
  host.attachShadow({ mode: 'open' }).append(source); editor.append(host); source.focus()
  expect(await key(source, 'z', { ctrlKey: true })).toBe(false)
  expect(await key(host, 'z', { ctrlKey: true })).toBe(false)
  main.focus()
  for (const init of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }])
    expect(await key(main, 'z', { ctrlKey: true, ...init })).toBe(false)
  expect(h.owner.read()).toMatchObject({ revision: 1, undoDepth: 1 })
  expect(await key(main, 'z', { ctrlKey: true })).toBe(true)
  await waitFor(() => expect(h.owner.read()).toMatchObject({ documentId: h.documentId, revision: 2, undoDepth: 0, redoDepth: 1 }))
  expect(h.snapshot()).toEqual(before)
  await waitFor(() => expect(screen.getByTitle('重做')).toBeEnabled())
  expect(await key(screen.getByTitle('重做'), 'y', { ctrlKey: true })).toBe(true)
  await waitFor(() => expect(h.owner.read()).toMatchObject({ revision: 3, undoDepth: 1, redoDepth: 0 }))
  expect(h.snapshot()).toEqual(after)
})
