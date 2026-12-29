// @vitest-environment node
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { createRef } from 'react'
import { expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { prepareDocumentWindowClose } from '../../src/main/workbench/documentCloseCoordinator'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import * as workspaceFiles from '../../src/main/workbench/workspaceFilesDesktopService'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { encodeImageTransformPng } from '../../src/shared/imageTransform'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('keeps an admitted image in its original GLX tab, saves it and preserves an unapplied page draft with undo history on close', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'guoling-a0-media-recovery-'))
  const recovery = path.join(directory, 'recovery'), filename = path.join(directory, '带媒体的工程.glx')
  const host = new DocumentHostService(recovery), savedHost = new DocumentHostService(path.join(directory, 'saved'))
  const files = new workspaceFiles.WorkspaceFilesDesktopService(host.files)
  const releaseSessions = () => Promise.all(host.registry.listIdentities().map(({ documentId }) => host.glx(documentId).close(false)))
  let restoredHost: DocumentHostService | undefined
  // Keep Node's byte arrays for Main and mount the actual editors in an isolated DOM.
  const dom = new JSDOM('<!doctype html><body></body>')
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  vi.stubGlobal('Image', dom.window.Image)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const { act, cleanup, fireEvent, render, waitFor, within } = await import('@testing-library/react/pure')
  const { GlxWorkspace } = await import('../../src/renderer/glx/GlxWorkspace')
  let release!: () => void
  const hold = new Promise<void>(done => { release = done })
  try {
    const source = '<!doctype html><meta charset="utf-8"><h1>课堂原稿</h1>'
    const first = await host.createGlx(createGlxModel({ title: '课堂', files: { 'index.html': Buffer.from(source) } }))
    const second = await host.createGlx(createGlxModel({ title: '另一份工程' }))
    await host.saveGlx(second.documentId, path.join(directory, '另一份工程.glx'))
    const image = path.join(directory, '课堂原图.png')
    const bytes = encodeImageTransformPng({ width: 2, height: 1, data: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]) })
    await writeFile(image, bytes)
    const selected = { path: await files.authorizeSelectedFile(image) }
    // Hold the real path check after Main has captured the destination and before reading the original.
    const authorize = vi.spyOn(workspaceFiles, 'assertAuthorizedWorkspacePath').mockImplementation(async name => {
      await hold
      return files.assertAuthorizedPath(name)
    })
    Reflect.set(dom.window, 'desktopAPI', {
      glx: async (request: GlxDesktopRequest) => request.type === 'preview' ? 'about:blank' : operateGlx(host, {} as Electron.BrowserWindow, request),
    })
    const unavailable = async (): Promise<never> => { throw new Error('Unexpected dialog') }
    const api: DocumentHostAPI = { ...host.internalAPI, saveWithDialog: id => host.saveGlx(id, filename),
      closeWithDialog: unavailable, discardRecovery: unavailable, close: unavailable, subscribe: listener => host.subscribeEvents(listener) }
    const editor = createRef<LessonDocumentEditorHandle>(), other = createRef<LessonDocumentEditorHandle>()
    const tabs = (firstActive: boolean) => <>
      <GlxWorkspace ref={editor} active={firstActive} documentId={first.documentId} api={api} onDirtyChange={() => {}} />
      <GlxWorkspace ref={other} active={!firstActive} documentId={second.documentId} api={api} onDirtyChange={() => {}} />
    </>
    const view = render(tabs(true))
    await waitFor(() => expect(view.getAllByRole('region', { name: '自由画布' })).toHaveLength(2))
    const firstTab = view.container.querySelector<HTMLElement>(`[data-document-id="${first.documentId}"]`)!
    const original = within(firstTab)
    // A switch before the picker returns must never turn the new tab into a destination.
    let choose!: (value: typeof selected) => void
    const picking = editor.current!.insertGlx!(() => new Promise<typeof selected>(done => { choose = done }))
    view.rerender(tabs(false))
    await act(async () => { choose(selected); await picking })
    expect(authorize).not.toHaveBeenCalled()
    expect((await host.internalAPI.read(second.documentId)).model).toEqual(second.model)
    view.rerender(tabs(true))

    const pending = editor.current!.insertGlx!(async () => selected)
    await waitFor(() => expect(authorize).toHaveBeenCalledWith(selected.path))
    view.rerender(tabs(false))
    await act(async () => { release(); await pending })
    expect(firstTab.dataset.active).toBe('false')
    expect(other.current!.session.getSnapshot().dirty).toBe(false)
    expect((await host.internalAPI.read(second.documentId)).model).toEqual(second.model)
    const inserted = await host.internalAPI.read(first.documentId)
    const project = modelToProjectData(inserted.model)
    expect(inserted.undoDepth).toBe(1)
    expect(project.canvas.blocks).toHaveLength(1)
    const block = project.canvas.blocks[0]!
    expect(block).toMatchObject({ pageId: project.deck.pages[0].id, path: 'files/课堂原图.png' })
    expect(inserted.model.resources.assets[block.path]).toEqual(bytes)
    await unlink(image)

    view.rerender(tabs(true))
    await act(async () => { expect(await editor.current!.flush()).toBe(true) })
    expect(editor.current!.session.getSnapshot().dirty).toBe(false)
    fireEvent.click(original.getByRole('button', { name: '编辑本页' }))
    const draft = source.replace('课堂原稿', '关闭时保留的中文输入')
    fireEvent.change(original.getByLabelText('原件源码'), { target: { value: draft } })
    expect(editor.current!.session.getSnapshot().dirty).toBe(true)
    expect((await host.internalAPI.read(first.documentId)).dirty).toBe(false)
    const save = vi.fn(() => host.saveGlx(first.documentId))
    await act(async () => {
      expect(await prepareDocumentWindowClose({
        list: () => host.registry.list(),
        drain: async () => { await Promise.all(host.registry.list().map(doc => host.registry.get(doc.documentId).drain())) },
        rendererDirty: async () => editor.current!.session.getSnapshot().dirty || other.current!.session.getSnapshot().dirty,
        confirm: () => 'preserve',
        prepareRenderer: async mode => mode === 'preserve' && await editor.current!.preserveDraft(mode) && await other.current!.preserveDraft(mode),
        save,
      })).toBe(true)
    })
    expect(save).not.toHaveBeenCalled()
    view.unmount()
    // A preserved exit releases readers and keys without discarding the draft.
    await releaseSessions()
    const saved = await savedHost.open(filename)
    expect(saved.model).toEqual(inserted.model)
    restoredHost = new DocumentHostService(recovery)
    const recovered = await restoredHost.internalAPI.recoverable()
    expect(recovered.map(item => item.documentId)).toEqual([first.documentId])
    const restored = await restoredHost.internalAPI.restore(first.documentId)
    expect(restored).toMatchObject({ dirty: true, undoDepth: 2 })
    expect(modelToProjectData(restored.model).files['index.html']).toBe(draft)
    expect(restored.model.resources.assets[block.path]).toEqual(bytes)
    expect(await restoredHost.internalAPI.dispatch({ documentId: restored.documentId, epoch: restored.epoch,
      operationId: crypto.randomUUID(), actor: 'human', baseRevision: restored.revision, mutation: { type: 'undo' } }))
      .toMatchObject({ status: 'applied' })
    const undone = await restoredHost.internalAPI.read(first.documentId)
    expect(undone.model).toEqual(saved.model)
    expect(undone.dirty).toBe(false)
  } finally {
    release()
    cleanup()
    dom.window.close()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    files.dispose()
    if (restoredHost) await closeTestDocuments(restoredHost)
    else await releaseSessions()
    await closeTestDocuments(savedHost)
    if (!path.resolve(directory).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Unexpected fixture directory')
    await rm(directory, { recursive: true, force: true })
  }
}, 30_000)
