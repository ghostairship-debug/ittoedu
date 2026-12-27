import { attachMarkdownRendererHost } from '../helpers/markdownRendererHost'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import type { DocumentEvent, DocumentModel } from '../../src/shared/workbench/document'
import { authoringDraftRecoverySchema, type AuthoringDraftRecovery, type DocumentHostAPI } from '../../src/shared/workbench/desktop'
import type { DocumentFileRef } from '../../src/shared/document/ports'
import { EditorView } from '@codemirror/view'
import { TextSelection } from 'prosemirror-state'
import * as documentEditorSession from '../../src/renderer/document/editorSession'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef, StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LessonDocumentEditor, type LessonDocumentEditorHandle } from '../../src/renderer/documentFiles/LessonDocumentEditor'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { OpenDocumentResult } from '../../src/shared/document/ports'

function attachTextRendererHost(port: RecoverableDocumentFilePort, fixedRef: DocumentFileRef) {
  const listeners = new Set<(event: DocumentEvent) => void>()
  const authoringDrafts = new Map<string, AuthoringDraftRecovery>()
  const model = (source: string): DocumentModel => ({ kind: 'text', source, resources: { assets: {}, components: {} } })
  const registry = new DocumentRegistry({
    createId: () => crypto.randomUUID(), drivers: [new TextDriver()], bindingKey: binding => binding.path.replace(/\\/g, '/').toLowerCase(),
    persistence: {
      append: async () => {},
      save: async input => {
        if (input.binding.kind !== 'file' || input.model.kind !== 'text') throw new Error('Expected bound text')
        const disk = await port.openDocument(fixedRef)
        if (disk.version.contentVersion !== input.binding.version) throw new Error('File changed')
        const result = await port.saveDocument({ ref: fixedRef, source: input.model.source, expectedVersion: disk.version, attachments: [], operationId: crypto.randomUUID() })
        if (result.status !== 'saved') throw new Error('File save failed')
        return { ...input.binding, version: result.version.contentVersion }
      },
    },
  })
  const documents: DocumentHostAPI = {
    list: async () => registry.list(),
    create: async (initial, name) => (await registry.create(initial, name)).read(),
    open: async filename => {
      const disk = await port.openDocument(fixedRef)
      return (await registry.open({ kind: 'file', path: filename, version: disk.version.contentVersion, bindingVersion: 1 }, async () => model(disk.source))).read()
    },
    read: async id => registry.get(id).read(),
    readAuthoringDrafts: async id => { registry.get(id); return structuredClone(authoringDrafts.get(id) ?? null) },
    writeAuthoringDrafts: async (id, drafts) => { registry.get(id); authoringDrafts.set(id, structuredClone(authoringDraftRecoverySchema.parse(drafts))) },
    clearAuthoringDrafts: async id => { registry.get(id); authoringDrafts.delete(id) },
    dispatch: operation => registry.get(operation.documentId).execute(operation),
    lookup: async (id, operationId) => registry.get(id).lookupOperation(operationId),
    save: id => registry.save(id),
    saveWithDialog: async () => { throw new Error('unused') },
    closeWithDialog: async () => true,
    observeFile: async id => {
      const current = registry.get(id).read()
      if (current.binding.kind !== 'file') throw new Error('Expected bound document')
      const disk = await port.openDocument(fixedRef)
      return { bindingVersion: current.binding.bindingVersion, version: disk.version.contentVersion, model: model(disk.source) }
    },
    reconcileFile: input => registry.get(input.documentId).reconcileFile(input, async () => { throw new Error('unused') }),
    close: async (id, discardDirty) => { await registry.close(id, { discardDirty }); authoringDrafts.delete(id) },
    recoverable: async () => [],
    restore: async () => { throw new Error('unused') },
    discardRecovery: async () => {},
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  const registryDocuments = documents
  const wrapped: DocumentHostAPI = { ...registryDocuments, dispatch: async operation => {
    const result = await registry.get(operation.documentId).execute(operation)
    const snapshot = registry.get(operation.documentId).read()
    for (const listener of listeners) listener({ type: 'changed', snapshot, operationId: operation.operationId })
    return result
  }, save: async id => {
    const saved = await registry.save(id)
    for (const listener of listeners) listener({ type: 'changed', snapshot: saved })
    return saved
  } }
  port.documents = wrapped
  return wrapped
}

afterEach(cleanup)
describe('LessonDocumentEditor mounted shared core', () => {
  it.each(['text', 'markdown'] as const)('focuses a new blank %s once without taking focus on later tab switches', async kind => {
    const ref = { kind: 'file' as const, path: kind === 'text' ? '笔记.txt' : '笔记.md' }
    const port: RecoverableDocumentFilePort = { openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn() }
    const documents = kind === 'text' ? attachTextRendererHost(port, ref) : attachMarkdownRendererHost(port, ref).documents
    const draft = await documents.create({ kind, source: '', resources: { assets: {}, components: {} } }, ref.path)
    const view = (active: boolean) => <><input aria-label="消息" />
      <LessonDocumentEditor documentRef={ref} documentId={draft.documentId} port={port} active={active} />
    </>
    const ui = render(view(true))
    expect(await screen.findByRole('textbox', { name: kind === 'text' ? '纯文本编辑' : '正文编辑' })).toHaveFocus()
    const chat = screen.getByLabelText('消息')
    act(() => chat.focus())
    ui.rerender(view(false)); ui.rerender(view(true))
    expect(chat).toHaveFocus()
  })
  it('follows the reading block after a hidden Markdown tab reflows without overriding a newer jump', async () => {
    const ref = { kind: 'file' as const, path: '观察手册.md' }
    const port: RecoverableDocumentFilePort = { openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn() }
    const { documents } = attachMarkdownRendererHost(port, ref)
    const draft = await documents.create({ kind: 'markdown', source: '开头\n\n果实落点\n\n下一课', resources: { assets: {}, components: {} } }, ref.path)
    const view = (active: boolean) => <div hidden={!active}><LessonDocumentEditor documentRef={ref} documentId={draft.documentId} port={port} active={active} /></div>
    const ui = render(view(true))
    const body = await screen.findByRole('textbox', { name: '正文编辑' })
    const pane = body.closest<HTMLElement>('.lesson-document-editor__markdown-body')!
    const [first, middle, last] = Array.from(body.children)
    let width = 520
    Object.defineProperty(pane, 'clientWidth', { get: () => width })
    pane.getBoundingClientRect = () => new DOMRect(0, 100, width, 400)
    first.getBoundingClientRect = () => new DOMRect(0, 160, width, 40)
    middle.getBoundingClientRect = () => new DOMRect(0, (width === 520 ? 1280 : 680) - pane.scrollTop, width, 70)
    last.getBoundingClientRect = () => new DOMRect(0, 420, width, 40)
    pane.scrollTop = 1000
    ui.rerender(view(false)); width = 750; ui.rerender(view(true))
    expect(pane.scrollTop).toBe(400)
    expect(middle.getBoundingClientRect().top).toBe(280)
    ui.rerender(view(false)); width = 520; pane.scrollTop = 105; ui.rerender(view(true))
    expect(pane.scrollTop).toBe(105)
  })
  it('uses canonical Markdown resource keys for a lesson subdirectory image', async () => {
    const ref = { kind: 'lesson' as const, lessonId: 'lesson', lessonDirectory: '/lesson', relativePath: 'sub/plan.md' }
    const port: RecoverableDocumentFilePort = {
      openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn(),
    }
    const host = attachMarkdownRendererHost(port, ref)
    const initial = await host.documents.create({ kind: 'markdown', source: '![本地图](image.png)', resources: { assets: { 'image.png': new Uint8Array([1, 2]) }, components: {} } }, 'plan.md')
    render(<LessonDocumentEditor documentRef={ref} documentId={initial.documentId} port={port} />)
    expect(await screen.findByRole('img', { name: '本地图' })).toHaveAttribute('src', expect.stringContaining('blob:'))
    expect(screen.queryByText('正在读取图示…')).not.toBeInTheDocument()
  })
  it('saves and closes editable raw Markdown even when its layout projection is unsupported', async () => {
    const ref = { kind: 'file' as const, path: '/lesson/raw.md' }
    let disk: OpenDocumentResult = { ref, source: '<div>完整原始课文</div>', version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] }
    const save = vi.fn<RecoverableDocumentFilePort['saveDocument']>(async request => {
      disk = { ...disk, source: request.source, version: { contentVersion: `v${Number(disk.version.contentVersion.slice(1)) + 1}`, attachments: [] } }
      return { status: 'saved', operationId: request.operationId, version: disk.version }
    })
    const port: RecoverableDocumentFilePort = { openDocument: async () => disk, watchDocument: () => () => {}, saveDocument: save }
    const host = attachMarkdownRendererHost(port, ref)
    vi.spyOn(host.documents, 'saveWithDialog').mockImplementation(id => host.documents.save(id))
    const close = vi.spyOn(host.documents, 'closeWithDialog').mockImplementation(async id => { await host.documents.save(id); await host.documents.close(id); return true })
    const handle = createRef<LessonDocumentEditorHandle>()
    render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
    fireEvent.click(await screen.findByRole('button', { name: '源码' }))
    const box = await screen.findByRole('textbox', { name: '正文源文编辑' })
    const view = EditorView.findFromDOM(box)
    if (!view) throw new Error('源文编辑器尚未挂载')
    act(() => view.dispatch({ changes: { from: 0, insert: '# 新标题\n\n' } }))
    const source = '# 新标题\n\n<div>完整原始课文</div>'
    await waitFor(() => expect(handle.current!.session.getSnapshot().source).toBe(source))
    await act(async () => { expect(await handle.current!.flush()).toBe(true) })
    expect(save.mock.calls.at(-1)![0].source).toBe(source)
    await act(async () => { expect(await handle.current!.saveAs()).toBe(true) })
    await act(async () => { expect(await handle.current!.preserveDraft()).toBe(true) })
    await act(async () => { expect(await handle.current!.close()).toBe(true) })
    expect(close).toHaveBeenCalled()
    expect(disk.source).toBe(source)
  })
  it('opens once through StrictMode replay and releases its watcher on real unmount', async () => {
    const ref = { kind: 'lesson' as const, lessonId: 'lesson', lessonDirectory: '/lesson', relativePath: 'strict.md' }
    const stop = vi.fn()
    const port: RecoverableDocumentFilePort = {
      openDocument: vi.fn(async () => ({ ref, source: '严格模式真实正文', version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] })),
      watchDocument: vi.fn(() => stop), saveDocument: vi.fn(),
    }
    const host = attachMarkdownRendererHost(port, ref)
    const open = vi.spyOn(host.documents, 'open')
    const view = render(<StrictMode><LessonDocumentEditor documentRef={ref} port={port} /></StrictMode>)
    await waitFor(() => expect(document.querySelector('.ProseMirror')?.textContent).toBe('严格模式真实正文'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(host.listeners.size).toBe(1)
    view.unmount()
    await waitFor(() => expect(host.listeners.size).toBe(0))
  })
  it('renders the real layout editor and explicitly adopts the external conflict', async () => {
    const ref = { kind: 'file' as const, path: '/lesson/plan.md' }
    let disk: OpenDocumentResult = { ref, source: '原稿', version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] }
    const port: RecoverableDocumentFilePort = {
      openDocument: async () => disk, watchDocument: () => () => {}, saveDocument: vi.fn(),
    }
    attachMarkdownRendererHost(port, ref)
    const handle = createRef<LessonDocumentEditorHandle>()
    render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
    await screen.findByRole('button', { name: '源码' })
    await act(async () => {
      handle.current!.session.edit('教师稿')
      await handle.current!.session.drain()
      disk = { ...disk, source: '磁盘稿', version: { contentVersion: 'v2', attachments: [] } }
      expect(await handle.current!.session.flush()).toBe(false)
    })
    fireEvent.click(await screen.findByRole('button', { name: '此处采用磁盘稿' }))
    await waitFor(() => expect(document.querySelector('.ProseMirror')?.textContent).toBe('磁盘稿'))
    expect(port.saveDocument).not.toHaveBeenCalled()
  })
  it('presents a local conflict choice and saves both independent changes', async () => {
    const ref = { kind: 'file' as const, path: '/lesson/plan.md' }
    let disk: OpenDocumentResult = { ref, source: 'A原始\nB原始\nC原始', version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] }
    const save = vi.fn<RecoverableDocumentFilePort['saveDocument']>(async request => {
      disk = { ...disk, source: request.source, version: { contentVersion: 'v3', attachments: [] } }
      return { status: 'saved', operationId: request.operationId, version: disk.version }
    })
    const port: RecoverableDocumentFilePort = { openDocument: async () => disk, watchDocument: () => () => {}, saveDocument: save,  }
    attachMarkdownRendererHost(port, ref)
    const handle = createRef<LessonDocumentEditorHandle>()
    render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
    await screen.findByRole('button', { name: '源码' })
    await act(async () => {
      handle.current!.session.edit('A教师\nB本地\nC原始')
      await handle.current!.session.drain()
      disk = { ...disk, source: 'A磁盘\nB原始\nC外部', version: { contentVersion: 'v2', attachments: [] } }
      expect(await handle.current!.session.flush()).toBe(false)
    })
    fireEvent.click(await screen.findByRole('button', { name: '此处采用磁盘稿' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save.mock.calls[0]![0].source).toBe('A磁盘\nB本地\nC外部')
    expect(screen.queryByRole('button', { name: '采用磁盘稿' })).not.toBeInTheDocument()
  })
  it('keeps TXT source through view changes and saves formatting as text that reopens visually', async () => {
    const ref = { kind: 'file' as const, path: '/lesson/light-format.txt' }
    const original = 'alpha beta\n\nraw * a_b\n'
    let disk: OpenDocumentResult = { ref, source: original, version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] }
    const save = vi.fn<RecoverableDocumentFilePort['saveDocument']>(async request => {
      disk = { ...disk, source: request.source, version: { contentVersion: 'v2', attachments: [] } }
      return { status: 'saved', operationId: request.operationId, version: disk.version }
    })
    const port: RecoverableDocumentFilePort = { openDocument: async () => disk, watchDocument: () => () => {}, saveDocument: save }
    attachTextRendererHost(port, ref)
    const factory = vi.spyOn(documentEditorSession, 'createLayoutEditor')
    const handle = createRef<LessonDocumentEditorHandle>()
    try {
      const mounted = render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
      await screen.findByRole('textbox', { name: '纯文本编辑' })
      fireEvent.click(screen.getByRole('button', { name: '启用轻量格式' }))
      await screen.findByRole('button', { name: /^粗体$/ })
      fireEvent.click(screen.getByRole('button', { name: '查看纯文本' }))
      await screen.findByRole('textbox', { name: '纯文本编辑' })
      expect(handle.current!.session.getSnapshot().source).toBe(original)
      expect(handle.current!.session.getSnapshot().dirty).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: '启用轻量格式' }))
      const bold = await screen.findByRole('button', { name: /^粗体$/ })
      const editor = factory.mock.results.at(-1)!.value as ReturnType<typeof documentEditorSession.createLayoutEditor>
      act(() => { editor.view.focus(); editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 1, 6))) })
      fireEvent.click(bold)
      act(() => editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc, 7, 11))))
      fireEvent.click(screen.getByRole('button', { name: /^斜体$/ }))
      await act(async () => { expect(await handle.current!.flush()).toBe(true) })
      expect(disk.source).toBe('**alpha** *beta*\n\nraw * a_b\n')
      mounted.unmount()
      await waitFor(() => expect(handle.current).toBeNull())
      attachTextRendererHost(port, ref)
      render(<LessonDocumentEditor documentRef={ref} port={port} />)
      await screen.findByRole('button', { name: '查看纯文本' })
      expect(document.querySelector('.ProseMirror')?.textContent).toContain('alpha beta')
    } finally {
      factory.mockRestore()
      window.localStorage.removeItem('workbench.textFormatting:/lesson/light-format.txt')
    }
  })
  it('renders a plain text editor, becomes dirty, and saves without Markdown tools', async () => {
    const ref = { kind: 'file' as const, path: '/lesson/notes.txt' }
    let disk: OpenDocumentResult = { ref, source: '原文', version: { contentVersion: 'v1', attachments: [] }, diagnostics: [] }
    const save = vi.fn<RecoverableDocumentFilePort['saveDocument']>(async request => {
      disk = { ...disk, source: request.source, version: { contentVersion: 'v2', attachments: [] } }
      return { status: 'saved', operationId: request.operationId, version: disk.version }
    })
    const port: RecoverableDocumentFilePort = { openDocument: async () => disk, watchDocument: () => () => {}, saveDocument: save }
    attachTextRendererHost(port, ref)
    const handle = createRef<LessonDocumentEditorHandle>()
    render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
    const box = await screen.findByRole('textbox', { name: '纯文本编辑' })
    const undo = screen.getByRole('button', { name: '撤销' }), redo = screen.getByRole('button', { name: '重做' })
    const autoSave = screen.getByRole('switch', { name: '自动保存' })
    expect(autoSave).not.toBeChecked()
    expect(undo).toBeDisabled(); expect(redo).toBeDisabled()
    expect(screen.queryByRole('button', { name: '源码' })).not.toBeInTheDocument()
    const view = EditorView.findFromDOM(box)
    if (!view) throw new Error('纯文本编辑器尚未挂载')
    act(() => { view.dispatch({ changes: { from: view.state.doc.length, insert: '增' } }) })
    await waitFor(() => expect(handle.current!.session.getSnapshot().dirty).toBe(true))
    await waitFor(() => expect(undo).toBeEnabled())
    fireEvent.click(undo)
    await waitFor(() => expect(handle.current!.session.getSnapshot().source).toBe('原文'))
    expect(redo).toBeEnabled()
    fireEvent.click(redo)
    await waitFor(() => expect(handle.current!.session.getSnapshot().source).toBe('原文增'))
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save).toHaveBeenCalled()
    expect(save.mock.calls[0]![0].source).toBe('原文增')
    expect(handle.current!.session.committedDocument?.model).toMatchObject({ kind: 'text', source: '原文增' })
    fireEvent.click(autoSave)
    expect(handle.current!.session.getSnapshot().autoSave).toBe(true)
  })
})
