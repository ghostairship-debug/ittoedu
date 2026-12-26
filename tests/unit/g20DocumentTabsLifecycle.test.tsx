import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createMarkdownTestHost } from '../helpers/markdownDocumentHost'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import { DocumentFileSession, type RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { distinguishTabNames } from '../../src/renderer/lessonWorkspace/view/workspaceFileLabels'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

const hosts = testDocumentHosts()
const roots: string[] = []
afterEach(async () => {
  cleanup()
  try { await hosts.close() } finally { vi.unstubAllGlobals() }
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-tabs-')); roots.push(root)
  const h = hosts.track(createMarkdownTestHost(root))
  const unavailable = async (): Promise<never> => { throw new Error('Legacy file path must not be used for an untitled document') }
  const port: RecoverableDocumentFilePort = { documents: h.documents, openDocument: unavailable, saveDocument: unavailable, watchDocument: () => () => {},  }
  return { ...h, root, port }
}
it('M02 creates distinct untitled Markdown sessions and cancels first-save/close without disk IO or lost drafts', async () => {
  const h = await fixture()
  const snapshot = await h.documents.create({ kind: 'markdown', source: '', resources: { assets: {}, components: {} } }, 'new.md')
  const observe = vi.spyOn(h.documents, 'observeFile')
  const save = vi.spyOn(h.documents, 'saveWithDialog').mockResolvedValue(null)
  h.documents.closeWithDialog = vi.fn(async () => false)
  const session = new DocumentFileSession({ kind: 'file', path: 'new.md' }, h.port, snapshot.documentId)
  await session.open(); session.edit('未保存中文 draft'); await session.drain()
  expect(observe).not.toHaveBeenCalled()
  expect(await session.flush()).toBe(false)
  expect(session.getSnapshot().source).toBe('未保存中文 draft')
  expect(await session.close()).toBe(false)
  expect((await h.documents.read(snapshot.documentId)).dirty).toBe(true)
  const filename = path.join(h.root, 'saved.md')
  save.mockImplementation(id => h.documents.save(id, filename))
  expect(await session.flush()).toBe(true)
  expect(session.documentId).toBe(snapshot.documentId)
  expect(session.ref).toEqual({ kind: 'file', path: filename })
  expect(await fs.readFile(filename, 'utf8')).toBe('未保存中文 draft')
  h.documents.closeWithDialog = async id => { await h.documents.close(id); return true }
  expect(await session.close()).toBe(true)
})
it('M02 tabs use DocumentId for untitled siblings and a late GLX activation cannot steal Markdown selection', async () => {
  const h = await fixture()
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer.prototype).constructor)
  const glx = await h.host.createGlx(createGlxModel({ title: 'same' }))
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: h.port }))
  await act(async () => { await result.current.createMarkdown('same'); await result.current.createMarkdown('same') })
  const documents = result.current.tabs.filter(tab => tab.kind === 'document')
  expect(documents).toHaveLength(2)
  expect(documents[0].id).not.toBe(documents[1].id)
  expect(documents.every(tab => tab.id === tab.documentId && tab.path === '')).toBe(true)
  vi.spyOn(h.documents, 'read').mockImplementationOnce(async () => { await wait; return glx })
  let focusing!: Promise<void | boolean>
  act(() => {
    result.current.attachGlx(glx, true)
    focusing = result.current.focusDocument(glx.documentId)
    result.current.setActiveTab(documents[0].id)
  })
  await act(async () => { release(); expect(await focusing).toBe(false) })
  expect(result.current.activeTab).toBe(documents[0].id)
  expect(await result.current.closeTab(result.current.tabs.find(tab => tab.id === glx.documentId && tab.glx)!)).toBe(false)
  expect(result.current.tabs.some(tab => tab.id === glx.documentId && tab.glx)).toBe(true)
})
it('follows only the current editor and preserves same-batch rebinding and sibling edits', async () => {
  const h = await fixture()
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: h.port }))
  await act(async () => { await result.current.createText(); await result.current.createText() })
  const original = result.current.tabs, id = original[0]!.id, sibling = original[1]!.id
  const bind = result.current.editorRef(id)
  function editor() {
    let notify!: () => void
    const stop = vi.fn()
    const session = { documentId: id, subscribe(listener: () => void) { notify = listener; return stop } }
    const handle = { session } as unknown as NonNullable<Parameters<typeof bind>[0]>
    return { handle, session, stop, notify: () => notify() }
  }
  const first = editor(), next = editor()
  act(() => { bind(first.handle); first.notify(); first.notify() })
  expect(result.current.tabs).toBe(original)
  act(() => {
    bind(next.handle)
    next.session.documentId = 'temporary'; next.notify()
    result.current.updateDirty(sibling, true)
    next.session.documentId = id; next.notify()
    first.session.documentId = 'obsolete'; first.notify()
  })
  expect(first.stop).toHaveBeenCalledTimes(1)
  expect(result.current.tabs.map(tab => tab.documentId)).toEqual([id, sibling])
  expect(result.current.tabs[1]!.dirty).toBe(true)
  act(() => { next.session.documentId = 'replacement'; next.notify() })
  expect(result.current.tabs[0]!.documentId).toBe('replacement')
  act(() => { bind(null); next.session.documentId = 'detached'; next.notify() })
  expect(next.stop).toHaveBeenCalledTimes(1)
  expect(result.current.tabs[0]!.documentId).toBe('replacement')
})
it('distinguishes HTML choices only while their untitled names collide', async () => {
  const h = await fixture()
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: h.port }))
  const labels = () => distinguishTabNames(result.current.tabs)
  const open = async (title: string) => {
    const draft = await h.host.createHtmlDraft(`<h1>${title}</h1>`, { assets: {}, components: {} }, undefined, () => true)
    await act(async () => { await result.current.focusDocument(draft.documentId, title) })
    return draft.documentId
  }
  const b = await open('课堂乙')
  expect(labels()).toEqual(['未命名.html'])
  await open('课堂甲')
  await open('课堂乙')
  expect(labels()).toEqual(['课堂乙 (1) / 未命名.html', '课堂甲 / 未命名.html', '课堂乙 (2) / 未命名.html'])
  expect((await h.documents.read(b)).binding).toEqual({ kind: 'untitled', suggestedName: '未命名.html' })
  const filename = path.join(h.root, '我自己取名.html')
  await act(async () => { await h.documents.save(b, filename) })
  expect(labels()).toEqual(['我自己取名.html', '课堂甲 / 未命名.html', '课堂乙 / 未命名.html'])
})
