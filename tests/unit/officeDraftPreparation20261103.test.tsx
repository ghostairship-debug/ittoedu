// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { OfficeDocumentRequest, OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import type { DocxPreviewProgress, DocxPreviewSnapshot } from '../../src/shared/workbench/officePreview'
import type { FileArtifactSaveAsResult } from '../../src/shared/workbench/fileArtifactSaveAs'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const opened = (path: string): OfficeDocumentSnapshot => ({ binding: { path, fileVersion: 'v1', bindingVersion: 1 }, bytes: new Uint8Array(),
  inspection: { format: 'docx', paragraphs: [{ index: 0, text: 'saved' }], tables: [] }, history: { undoDepth: 0, redoDepth: 0, entries: [] } })
async function fixture(saveFileArtifactAs?: () => Promise<FileArtifactSaveAsResult | null>) {
  vi.stubGlobal('desktopAPI', { officeDocument: vi.fn(async (request: { path: string }) => opened(request.path)), saveFileArtifactAs })
  const port = { documents: { subscribe: () => () => {} } } as unknown as RecoverableDocumentFilePort
  const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
  for (const path of ['D:/captured.docx', 'D:/later.docx']) await act(async () => {
    await hook.result.current.openTab({ path, name: path.split('/').at(-1)!, kind: 'word', lesson: null })
  })
  return hook
}
it('captures a background Office draft for GLX after flushing and leaves the active file unchanged', async () => {
  const { result } = await fixture()
  const [first, active] = result.current.tabs
  const binding = { path: first.path, bindingVersion: 2, fileVersion: 'draft-2' }
  const office = vi.fn(async () => ({ ...opened(first.path), binding, draftDirty: true }))
  vi.stubGlobal('desktopAPI', { officeDocument: office })
  act(() => {
    result.current.officeEditorRef(first.id)({ flush: async () => {
      await result.current.editOffice(first.id, first.officeSnapshot!.binding, {
        format: 'docx', edits: [{ type: 'paragraph', index: 0, text: '尚未保存的正文' }],
      })
      result.current.updateDirty(first.id, false)
      return true
    } })
    result.current.updateDirty(first.id, true)
  })
  await act(async () => {
    expect(await result.current.captureOfficeForImport(first.id)).toBeNull()
    const tab = await result.current.captureOfficeForImport(first.id, { background: true })
    expect(tab?.officeSnapshot?.binding).toEqual(binding)
    expect(tab?.officeSnapshot?.draftDirty).toBe(true)
  })
  expect(office).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'office-document.edit' }))
  expect(result.current.activeTab).toBe(active.id)
  act(() => { result.current.officeEditorRef(first.id)({ flush: async () => false }) })
  await act(async () => { expect(await result.current.captureOfficeForImport(first.id, { background: true })).toBeNull() })
  expect(result.current.activeTab).toBe(active.id)
})

it('keeps the latest Word preview and draft when cancelled requests finish out of order', async () => {
  const path = 'D:/waiting.docx'
  const pending: Array<{ requestId: string; finish: (snapshot: DocxPreviewSnapshot) => void }> = []
  const cancel = vi.fn(async () => {})
  let progress!: (event: DocxPreviewProgress) => void
  vi.stubGlobal('desktopAPI', {
    officeDocument: async () => ({ ...opened(path), draftDirty: true }),
    onDocxPreviewProgress: (listener: typeof progress) => { progress = listener },
    cancelDocxPreview: cancel,
    docxPreview: ({ requestId }: { requestId: string }) => new Promise<DocxPreviewSnapshot>(finish => pending.push({ requestId, finish })),
  })
  const port = { documents: { subscribe: () => () => {} } } as unknown as RecoverableDocumentFilePort
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await result.current.openTab({ path, name: 'waiting.docx', kind: 'word', lesson: null }) })
  const tab = () => result.current.tabs[0]
  const id = tab().id
  const snapshot = { binding: opened(path).binding, pdfBytes: new Uint8Array(), sourceSha256: 'current',
    pageCount: 1, pages: [], engine: { name: 'Word', version: '16' }, notices: [] }
  let first!: Promise<unknown>, retry!: Promise<unknown>
  act(() => { first = result.current.reloadDocx(id) })
  act(() => { result.current.cancelDocxPreview(id); retry = result.current.reloadDocx(id) })
  expect(cancel).toHaveBeenCalledWith({ requestId: pending[0].requestId })
  await act(async () => {
    progress({ requestId: pending[1].requestId, message: '排版中' })
    progress({ requestId: pending[0].requestId, message: '旧进度' })
    pending[0].finish({ ...snapshot, sourceSha256: 'old' })
    expect(await first).toBeUndefined()
  })
  expect(tab().docxSnapshot).toBeUndefined()
  expect(tab().docxProgress).toBe('排版中')
  await act(async () => { pending[1].finish(snapshot); expect(await retry).toBe(snapshot) })
  expect(tab().docxProgress).toBeUndefined()
  await act(async () => {
    const refresh = result.current.reloadDocx(id)
    result.current.updateDirty(id, true)
    pending[2].finish({ ...snapshot, sourceSha256: 'superseded' })
    expect(await refresh).toBeUndefined()
  })
  expect(tab().docxSnapshot).toBe(snapshot)
  expect(tab().officeInputDirty).toBe(true)
  expect(tab().dirty).toBe(true)
})
describe('Office input preparation before AI submission', () => {
  it('closes the main draft after a replaced initial open can no longer recreate it', async () => {
    const path = 'D:/pending.docx'
    const openReplies: Array<(snapshot: OfficeDocumentSnapshot) => void> = []
    let mainDraftOpen = false
    const request = vi.fn(async (input: OfficeDocumentRequest) => {
      if (input.type === 'office-document.open') {
        const snapshot = await new Promise<OfficeDocumentSnapshot>(resolve => { openReplies.push(resolve) })
        mainDraftOpen = true
        return snapshot
      }
      if (input.type === 'office-document.close') mainDraftOpen = false
    })
    vi.stubGlobal('desktopAPI', { officeDocument: request })
    const port = { documents: { subscribe: () => () => {} } } as unknown as RecoverableDocumentFilePort
    const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
    let initial!: Promise<void>
    act(() => { initial = hook.result.current.openTab({ path, name: 'pending.docx', kind: 'word', lesson: null }) })
    const tab = hook.result.current.tabs[0]
    await act(async () => {
      const reload = hook.result.current.reloadOffice(tab.id)
      openReplies[1](opened(path))
      await reload
    })
    let closed!: Promise<boolean>
    await act(async () => {
      closed = hook.result.current.closeTab(hook.result.current.tabs[0])
      await Promise.resolve()
    })
    expect(request.mock.calls.map(([input]) => input.type)).toEqual(['office-document.open', 'office-document.open'])
    await act(async () => { openReplies[0](opened(path)); await initial; expect(await closed).toBe(true) })
    expect(mainDraftOpen).toBe(false)
    expect(hook.result.current.tabs).toEqual([])
  })
  it('flushes captured Office files despite native document references being empty and later focus changes', async () => {
    const hook = await fixture(), [first, second] = hook.result.current.tabs
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const flushFirst = vi.fn(async () => { await pending; hook.result.current.updateDirty(first.id, false); return true })
    const flushLater = vi.fn(async () => true)
    act(() => {
      hook.result.current.officeEditorRef(first.id)({ flush: flushFirst })
      hook.result.current.officeEditorRef(second.id)({ flush: flushLater })
      hook.result.current.updateDirty(first.id, true)
    })
    let ready!: Promise<boolean>
    act(() => { ready = hook.result.current.prepareOfficeFiles([first.path]) })
    act(() => hook.result.current.setActiveTab(second.id))
    await act(async () => { release(); expect(await ready).toBe(true) })
    expect(flushFirst).toHaveBeenCalledOnce()
    expect(flushLater).not.toHaveBeenCalled()
    expect(hook.result.current.activeTab).toBe(second.id)
  })
  it('blocks submission and retains dirty input when the file owner refuses a flush', async () => {
    const hook = await fixture(), tab = hook.result.current.tabs[0]
    act(() => {
      hook.result.current.officeEditorRef(tab.id)({ flush: async () => false })
      hook.result.current.updateDirty(tab.id, true)
    })
    await act(async () => { expect(await hook.result.current.prepareOfficeFiles([tab.path])).toBe(false) })
    expect(hook.result.current.tabs.find(item => item.id === tab.id)?.dirty).toBe(true)
    expect(hook.result.current.activeTab).toBe(tab.id)
  })
  it('rejects a new draft in an earlier file while a later captured file is saving', async () => {
    const hook = await fixture(), [first, second] = hook.result.current.tabs
    let release!: () => void, entered!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { entered = resolve })
    act(() => {
      hook.result.current.officeEditorRef(first.id)({ flush: async () => {
        hook.result.current.updateDirty(first.id, false); return true
      } })
      hook.result.current.officeEditorRef(second.id)({ flush: async () => {
        entered(); await waiting; hook.result.current.updateDirty(second.id, false); return true
      } })
      hook.result.current.updateDirty(first.id, true)
      hook.result.current.updateDirty(second.id, true)
    })
    let ready!: Promise<boolean>
    await act(async () => {
      ready = hook.result.current.prepareOfficeFiles([first.path, second.path])
      await started
    })
    act(() => hook.result.current.updateDirty(first.id, true))
    await act(async () => { release(); expect(await ready).toBe(false) })
    expect(hook.result.current.tabs.find(tab => tab.id === first.id)?.dirty).toBe(true)
    expect(hook.result.current.activeTab).toBe(first.id)
  })
  it('does not send the old original when a captured Office tab switches to a saved copy during preparation', async () => {
    const copy = opened('D:/copy.docx')
    const { result } = await fixture(async () => ({ kind: 'office', snapshot: copy }))
    const [first, second] = result.current.tabs
    let finish!: () => void, started!: () => void
    const waiting = new Promise<void>(resolve => { finish = resolve })
    const entered = new Promise<void>(resolve => { started = resolve })
    act(() => {
      result.current.officeEditorRef(second.id)({ flush: async () => { started(); await waiting; return true } })
    })
    await act(async () => {
      const preparing = result.current.prepareOfficeFiles([first.path, second.path])
      await entered
      expect(await result.current.saveOfficeAs(first.id)).toBe(true)
      finish()
      expect(await preparing).toBe(false)
    })
    expect(result.current.tabs[0]).toMatchObject({ id: first.id, path: copy.binding.path })
    expect(result.current.activeTab).toBe(second.id)
  })
})

it('drains input before Save As and keeps the same Office tab bound to the returned copy', async () => {
  const target = 'D:/copy.docx', snapshot = opened(target)
  const saveAs = vi.fn<() => Promise<FileArtifactSaveAsResult | null>>()
    .mockRejectedValueOnce(new Error('没有写入权限')).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ kind: 'office', snapshot: { ...snapshot, binding: { ...snapshot.binding, bindingVersion: 2 } } })
  const hook = await fixture(saveAs), [first, second] = hook.result.current.tabs
  const flush = vi.fn(async () => {
    hook.result.current.updateDirty(first.id, false)
    return true
  })
  act(() => {
    hook.result.current.setActiveTab(first.id)
    hook.result.current.officeEditorRef(first.id)({ flush })
  })
  const failed = vi.fn()
  const copy = () => hook.result.current.saveTab(first.id, true, failed)
  await act(async () => { expect(await copy()).toBe(false) })
  expect(failed).toHaveBeenCalledTimes(1)
  await act(async () => { expect(await copy()).toBe(false) })
  expect(failed).toHaveBeenCalledTimes(1)
  expect(hook.result.current.tabs[0].path).toBe(first.path)
  await act(async () => { expect(await hook.result.current.saveOfficeAs(first.id)).toBe(true) })
  expect(flush.mock.invocationCallOrder[0]).toBeLessThan(saveAs.mock.invocationCallOrder[0])
  expect(saveAs).toHaveBeenCalledWith({ kind: 'office', binding: first.officeSnapshot?.binding, openPaths: [first.path, second.path] })
  expect(hook.result.current.activeTab).toBe(first.id)
  expect(hook.result.current.tabs[0]).toMatchObject({ id: first.id, path: target, name: 'copy.docx', dirty: false })
  expect(hook.result.current.tabs[1].path).toBe(second.path)
  await act(async () => { await hook.result.current.openTab({ path: first.path, name: first.name, kind: 'word', lesson: null }) })
  expect(hook.result.current.tabs).toHaveLength(3)
  expect(hook.result.current.tabs[2]).toMatchObject({ path: first.path, name: first.name })
  expect(hook.result.current.tabs[2].id).not.toBe(first.id)
})
