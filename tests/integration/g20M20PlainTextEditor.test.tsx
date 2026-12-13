import { EditorView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { PlainTextDocumentEditor, type PlainTextDocumentEditorHandle } from '../../src/renderer/documentFiles/PlainTextDocumentEditor'
import { LessonDocumentEditor, type LessonDocumentEditorHandle } from '../../src/renderer/documentFiles/LessonDocumentEditor'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { DocumentEvent, DocumentModel } from '../../src/shared/workbench/document'
import { authoringDraftRecoverySchema, type AuthoringDraftRecovery, type DocumentHostAPI } from '../../src/shared/workbench/desktop'

afterEach(cleanup)

it.each(['notes.txt', 'invalid.json', 'comments.jsonc', 'main.ts', 'README'])('mounted %s editor commits exact source through DocumentSession and saves it', async filename => {
  const path = `/lesson/${filename}`, ref = { kind: 'file' as const, path }
  const original = '\ufeffone\r\ntwo\r\n'
  let disk = original, version = 'v1'
  const saveDocument = vi.fn<NonNullable<RecoverableDocumentFilePort['saveDocument']>>(async request => {
    expect(request.expectedVersion?.contentVersion).toBe(version)
    disk = request.source; version = 'v2'
    return { status: 'saved', operationId: request.operationId, version: { contentVersion: version, attachments: [] } }
  })
  const port: RecoverableDocumentFilePort = { openDocument: async () => ({ ref, source: disk, version: { contentVersion: version, attachments: [] }, diagnostics: [] }),
    watchDocument: () => () => {}, saveDocument }
  const model = (source: string): DocumentModel => ({ kind: 'text', source, resources: { assets: {}, components: {} } })
  const listeners = new Set<(event: DocumentEvent) => void>()
  const registry = new DocumentRegistry({ createId: () => crypto.randomUUID(), drivers: [new TextDriver()], bindingKey: binding => binding.path,
    persistence: { append: async () => {}, save: async input => {
      if (input.binding.kind !== 'file' || input.model.kind !== 'text') throw new Error('Expected text file')
      const result = await port.saveDocument({ ref, source: input.model.source, expectedVersion: { contentVersion: input.binding.version!, attachments: [] }, attachments: [], operationId: crypto.randomUUID() })
      if (result.status !== 'saved') throw new Error('Save failed')
      return { ...input.binding, version: result.version.contentVersion }
    } } })
  const authoringDrafts = new Map<string, AuthoringDraftRecovery>()
  const documents: DocumentHostAPI = {
    bootstrapCourse: async () => { throw new Error('unused') }, list: async () => registry.list(),
    create: async () => { throw new Error('unused') },
    open: async () => {
      const session = await registry.open({ kind: 'file', path, version, bindingVersion: 1 }, async () => model(disk))
      session.subscribe(event => { for (const listener of listeners) listener(event) })
      return session.read()
    },
    read: async id => registry.get(id).read(), dispatch: operation => registry.get(operation.documentId).execute(operation),
    readAuthoringDrafts: async id => { registry.get(id); return structuredClone(authoringDrafts.get(id) ?? null) },
    writeAuthoringDrafts: async (id, drafts) => { registry.get(id); authoringDrafts.set(id, structuredClone(authoringDraftRecoverySchema.parse(drafts))) },
    clearAuthoringDrafts: async id => { registry.get(id); authoringDrafts.delete(id) },
    lookup: async (id, operationId) => registry.get(id).lookupOperation(operationId), save: id => registry.save(id),
    saveWithDialog: async () => { throw new Error('unused') }, closeWithDialog: async () => true,
    observeFile: async id => { const binding = registry.get(id).read().binding; if (binding.kind !== 'file') throw new Error('Expected file binding'); return { bindingVersion: binding.bindingVersion, version, model: model(disk) } },
    reconcileFile: async () => { throw new Error('unused') }, close: async () => {}, recoverable: async () => [],
    restore: async () => { throw new Error('unused') }, discardRecovery: async () => {},
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  }
  port.documents = documents
  const handle = createRef<LessonDocumentEditorHandle>()
  render(<LessonDocumentEditor ref={handle} documentRef={ref} port={port} />)
  const box = await screen.findByRole('textbox', { name: '纯文本编辑' })
  const view = EditorView.findFromDOM(box)
  if (!view) throw new Error('CodeMirror did not mount')
  act(() => view.dispatch({ changes: { from: 1, to: 4, insert: 'ONE' } }))
  await waitFor(() => expect(handle.current?.session.committedDocument?.model).toMatchObject({ kind: 'text', source: '\ufeffONE\r\ntwo\r\n' }))
  await act(async () => { expect(await handle.current?.flush()).toBe(true) })
  expect(saveDocument).toHaveBeenCalledOnce()
  expect(disk).toBe('\ufeffONE\r\ntwo\r\n')
  expect(handle.current?.session.committedDocument?.dirty).toBe(false)
})

it('M20-T02 real editor sends a BOM and CRLF preserving draft through its formal port', async () => {
  const source = '\ufeffone\r\ntwo\r\n'
  const draft = vi.fn()
  const ref = createRef<PlainTextDocumentEditorHandle>()
  const props = { source, revision: 1, onDraft: draft, onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(<PlainTextDocumentEditor ref={ref} {...props} />)
  const box = screen.getByRole('textbox', { name: '纯文本编辑' })
  const view = EditorView.findFromDOM(box)
  if (!view) throw new Error('CodeMirror did not mount')
  act(() => view.dispatch({ changes: { from: 1, to: 4, insert: 'ONE' } }))
  expect(ref.current?.flush()).toEqual({ ready: true, source: '\ufeffONE\r\ntwo\r\n' })
  expect(draft).toHaveBeenLastCalledWith('\ufeffONE\r\ntwo\r\n')
  mounted.rerender(<PlainTextDocumentEditor ref={ref} {...props} source={'\ufeffONE\r\ntwo\r\n'} revision={2} />)
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: 'end' } }))
  expect(ref.current?.flush().source).toBe('\ufeffONE\r\ntwo\r\nend')
  mounted.rerender(<PlainTextDocumentEditor ref={ref} {...props} source={source} revision={3} />)
  expect(view.state.doc.toString()).toBe('\ufeffone\ntwo\n')
  expect(ref.current?.flush().source).toBe(source)
})

it('M20-T02 IME completion reconciles visible text against untouched mixed line endings', async () => {
  const source = 'first\r\nsecond\nthird\rrest'
  const draft = vi.fn()
  const ref = createRef<PlainTextDocumentEditorHandle>()
  render(<PlainTextDocumentEditor ref={ref} source={source} revision={1} onDraft={draft} onUndo={() => {}} onRedo={() => {}} />)
  const box = screen.getByRole('textbox', { name: '纯文本编辑' })
  const view = EditorView.findFromDOM(box)
  if (!view) throw new Error('CodeMirror did not mount')
  fireEvent.compositionStart(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 13, to: 18, insert: 'THIRD' } }))
  expect(ref.current?.flush().ready).toBe(false)
  fireEvent.compositionEnd(view.contentDOM)
  await waitFor(() => expect(draft).toHaveBeenLastCalledWith('first\r\nsecond\nTHIRD\rrest'))
  expect(ref.current?.flush()).toEqual({ ready: true, source: 'first\r\nsecond\nTHIRD\rrest' })
})

it('keeps the final IME replacement and never submits a partial draft against the pre-composition source', async () => {
  const source = '首行\r\n正文\n末行', draft = vi.fn()
  const ref = createRef<PlainTextDocumentEditorHandle>()
  render(<PlainTextDocumentEditor ref={ref} source={source} revision={1} onDraft={draft} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))!
  fireEvent.compositionStart(view.contentDOM)
  act(() => view.dispatch({ changes: { from: 3, insert: 'zhong' } }))
  fireEvent.compositionEnd(view.contentDOM)
  // CodeMirror can deliver the final replacement just after compositionend.
  act(() => view.dispatch({ changes: { from: 3, to: 8, insert: '中' } }))
  await act(async () => {})
  expect(draft.mock.calls).toEqual([['首行\r\n中正文\n末行']])
  expect(ref.current?.flush()).toEqual({ ready: true, source: '首行\r\n中正文\n末行' })
})

it('loads optional JSON coloring without changing invalid JSON, BOM, CRLF or the pending draft', async () => {
  const source = '\ufeff{\r\n  // comment\r\n  "value": broken,\r\n}\r\n'
  const draft = vi.fn(), ref = createRef<PlainTextDocumentEditorHandle>()
  const props = { filename: 'settings.jsonc', source, revision: 1, onDraft: draft, onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(<PlainTextDocumentEditor ref={ref} {...props} />)
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))
  if (!view) throw new Error('CodeMirror did not mount')
  await waitFor(() => expect(syntaxTree(view.state).length).toBeGreaterThan(0))
  expect(draft).not.toHaveBeenCalled()
  expect(ref.current?.flush()).toEqual({ ready: true, source })
  const from = view.state.doc.toString().indexOf('broken')
  act(() => view.dispatch({ changes: { from, to: from + 'broken'.length, insert: 'still_broken' } }))
  const edited = source.replace('broken', 'still_broken')
  expect(draft).toHaveBeenLastCalledWith(edited)
  expect(ref.current?.flush().source).toBe(edited)
  mounted.rerender(<PlainTextDocumentEditor ref={ref} {...props} filename="settings.yaml" source={edited} revision={2} />)
  await waitFor(() => expect(syntaxTree(view.state).length).toBe(0))
  expect(ref.current?.flush().source).toBe(edited)
  expect(draft).toHaveBeenCalledOnce()
})
