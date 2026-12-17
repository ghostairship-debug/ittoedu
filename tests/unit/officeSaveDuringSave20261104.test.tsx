// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { MediaArtifactBindingChanged } from '../../src/shared/workbench/mediaFiles'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

test('a tool save acknowledges only the matching Office draft and leaves later input in place', async () => {
  const book = { path: 'book.xlsx', bindingVersion: 2, fileVersion: 'office-draft:book:edit' }
  const deck = { path: 'deck.pptx', bindingVersion: 4, fileVersion: 'office-draft:deck:edit' }
  const bytes = new Uint8Array([1])
  const officeDocument = vi.fn(async () => ({ binding: book, bytes, inspection: { format: 'xlsx', sheets: [] }, draftDirty: true }))
  const pptxPreview = vi.fn(async () => ({ binding: deck, bytes, inspection: { format: 'pptx', slides: [] }, draftDirty: true }))
  let notify!: (change: MediaArtifactBindingChanged) => void
  vi.stubGlobal('desktopAPI', { officeDocument, pptxPreview,
    onMediaArtifactBindingChanged(listener: typeof notify) { notify = listener; return () => {} } })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: {} as never }))
  await act(async () => { await result.current.openTab({ path: book.path, name: book.path, kind: 'spreadsheet', lesson: null }) })
  await act(async () => { await result.current.openTab({ path: deck.path, name: deck.path, kind: 'presentation', lesson: null }) })
  const id = result.current.tabs[0].id
  const saved = (binding: typeof book) => notify({ before: binding, binding, officeDraftSave: true })
  act(() => {
    notify({ before: { ...book, fileVersion: 'disk-1' }, binding: { ...book, fileVersion: 'disk-2' }, officeDraftSave: true })
    saved({ ...book, fileVersion: 'office-draft:book:earlier' })
  })
  expect(result.current.tabs[0].officeSnapshot?.draftDirty).toBe(true)
  act(() => { result.current.updateDirty(id, true); saved(book) })
  const [current, other] = result.current.tabs
  expect(current).toMatchObject({ dirty: true, officeInputDirty: true, officeSnapshot: { binding: book, draftDirty: false } })
  expect(current.officeSnapshot?.bytes).toBe(bytes)
  expect(other.pptxSnapshot?.draftDirty).toBe(true)
  act(() => { result.current.updateDirty(id, false); saved(deck) })
  expect(result.current.tabs.map(tab => tab.dirty)).toEqual([false, false])
  expect(result.current.tabs[1].pptxSnapshot?.draftDirty).toBe(false)
  expect(officeDocument).toHaveBeenCalledTimes(1)
  expect(pptxPreview).toHaveBeenCalledTimes(1)
})

test('a tool save overlapping the preceding draft refresh leaves the newly saved content visible', async () => {
  const before = { path: 'note.docx', bindingVersion: 1, fileVersion: 'office-draft:word:initial' }
  const binding = { ...before, bindingVersion: 2, fileVersion: 'office-draft:word:edit' }
  const inspection = { format: 'docx', paragraphs: [] }
  let notify!: (change: MediaArtifactBindingChanged) => void, finish!: () => void
  const officeDocument = vi.fn()
    .mockResolvedValueOnce({ binding: before, inspection, draftDirty: false })
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ binding, inspection, draftDirty: true }) }))
    .mockResolvedValue({ binding, inspection, draftDirty: false })
  vi.stubGlobal('desktopAPI', { officeDocument,
    onMediaArtifactBindingChanged(listener: typeof notify) { notify = listener; return () => {} } })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: {} as never }))
  await act(async () => { await result.current.openTab({ path: before.path, name: before.path, kind: 'word', lesson: null }) })
  act(() => notify({ before, binding }))
  await act(async () => { notify({ before: binding, binding, officeDraftSave: true }); finish() })
  expect(result.current.tabs[0]).toMatchObject({ dirty: false, officePending: false, officeStale: false, officeSnapshot: { binding, draftDirty: false } })
})

test('a second save drains edits made during the first disk save', async () => {
  const binding = (n: number) => ({ path: 'book.xlsx', bindingVersion: n, fileVersion: `v${n}` })
  const snapshot = (n: number, draftDirty: boolean) => ({ binding: binding(n),
    inspection: { format: 'xlsx', sheets: [] }, history: { undoDepth: 0, redoDepth: 0, entries: [] }, draftDirty })
  let finishFirst!: () => void, saves = 0
  const officeDocument = vi.fn((request: { type: string }) => {
    if (request.type === 'office-document.open') return Promise.resolve(snapshot(1, true))
    if (request.type === 'office-document.edit') return Promise.resolve(snapshot(3, true))
    if (request.type === 'office-document.save') {
      if (++saves === 1) return new Promise(resolve => { finishFirst = () => resolve(snapshot(2, false)) })
      return Promise.resolve(snapshot(4, false))
    }
    throw new Error(`unexpected request ${request.type}`)
  })
  vi.stubGlobal('desktopAPI', { officeDocument })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: {} as never }))
  await act(async () => { await result.current.openTab({ path: 'book.xlsx', name: 'book.xlsx', kind: 'spreadsheet', lesson: null }) })
  const id = result.current.tabs[0].id
  let suffix = false
  act(() => result.current.officeEditorRef(id)({ flush: async () => {
    if (suffix) {
      suffix = false
      await result.current.editOffice(id, binding(2), { format: 'xlsx', edits: [{ type: 'sheetAdd', name: 'Later' }] })
      result.current.updateDirty(id, false)
    }
    return true
  } }))
  let first!: Promise<boolean>, second!: Promise<boolean>
  act(() => { first = result.current.saveOffice(id) })
  await waitFor(() => expect(saves).toBe(1))
  act(() => { suffix = true; result.current.updateDirty(id, true); second = result.current.saveOffice(id) })
  await act(async () => { finishFirst(); expect(await first).toBe(false); expect(await second).toBe(true) })
  expect(saves).toBe(2)
  expect(officeDocument).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'office-document.save', binding: binding(3) }))
  expect(result.current.tabs[0].dirty).toBe(false)
})

test('a second save drains pending history even if the first save reports a clean snapshot', async () => {
  const binding = (n: number) => ({ path: 'book.xlsx', bindingVersion: n, fileVersion: `v${n}` })
  const snapshot = (n: number, draftDirty: boolean) => ({ binding: binding(n), inspection: { format: 'xlsx', sheets: [] },
    history: { undoDepth: 1, redoDepth: 1, entries: [] }, draftDirty })
  let finishSave!: () => void, finishHistory!: () => void
  const officeDocument = vi.fn((request: { type: string }) => {
    if (request.type === 'office-document.open') return Promise.resolve(snapshot(1, true))
    if (request.type === 'office-document.save') return new Promise(resolve => { finishSave = () => resolve(snapshot(2, false)) })
    throw new Error(`unexpected request ${request.type}`)
  })
  vi.stubGlobal('desktopAPI', { officeDocument })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: {} as never }))
  await act(async () => { await result.current.openTab({ path: 'book.xlsx', name: 'book.xlsx', kind: 'spreadsheet', lesson: null }) })
  const id = result.current.tabs[0].id
  const flush = vi.fn().mockResolvedValueOnce(true).mockImplementationOnce(() => new Promise<boolean>(resolve => { finishHistory = () => resolve(true) }))
  act(() => result.current.officeEditorRef(id)({ flush }))
  let first!: Promise<boolean>, second!: Promise<boolean>, secondDone = false
  act(() => { first = result.current.saveOffice(id) })
  await waitFor(() => expect(finishSave).toBeTypeOf('function'))
  act(() => { second = result.current.saveOffice(id).then(value => { secondDone = true; return value }) })
  await act(async () => { finishSave(); await first; await Promise.resolve() })
  expect(flush).toHaveBeenCalledTimes(2)
  expect(secondDone).toBe(false)
  await act(async () => { finishHistory(); expect(await second).toBe(true) })
})
