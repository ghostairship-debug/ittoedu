import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useDocumentTabsController } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import { LessonWorkspaceShell, type LessonWorkspaceShellHandle } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import { useLessonWorkspaceController } from '../../src/renderer/lessonWorkspace/controller/useLessonWorkspaceController'
import type { RecoverableDocumentFilePort } from '../../src/renderer/documentFiles/documentFileSession'
import type { DocumentModel, DocumentSnapshot } from '../../src/shared/workbench/document'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'

vi.mock('../../src/renderer/lessonWorkspace/view/LessonWorkspaceView', () => ({ LessonWorkspaceView: () => null }))
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function snapshot(documentId: string, model: DocumentModel): DocumentSnapshot {
  return { documentId, epoch: 'epoch', revision: 0, sequence: 0, model, binding: { kind: 'untitled', suggestedName: documentId },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
}
const glxSnapshot = (id: string) => snapshot(id, createGlxModel({ title: id }))
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}
function tabFixture() {
  let count = 0
  const port = { documents: {
    subscribe: () => () => {},
    create: async (model: DocumentModel) => snapshot(`file-${++count}`, model),
    open: async () => snapshot(`file-${++count}`, { kind: 'text', source: '<p>HTML</p>', resources: { assets: {}, components: {} } }),
  } } as unknown as RecoverableDocumentFilePort
  return { port }
}

it('keeps the newly created source when another tab is removed in the same turn', async () => {
  const { port } = tabFixture()
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await result.current.createText('prior') })
  const prior = result.current.activeTab
  await act(async () => {
    await result.current.createMarkdown('current')
    result.current.removeTab(prior)
  })
  expect(result.current.tabs).toMatchObject([{ id: result.current.activeTab, name: 'current.md', path: '' }])
})

it('discards a late Office read after removing its tab and reopening the same path', async () => {
  const { port } = tabFixture()
  const tab = { path: 'D:/slides.pptx', kind: 'presentation' as const, name: 'slides.pptx', lesson: null }
  const slide = (version: number) => ({ binding: { path: tab.path, fileVersion: String(version), bindingVersion: version }, bytes: new Uint8Array() })
  const late = deferred<ReturnType<typeof slide>>()
  vi.stubGlobal('desktopAPI', { pptxPreview: vi.fn().mockResolvedValueOnce(slide(1)).mockReturnValueOnce(late.promise).mockResolvedValueOnce(slide(3)) })
  const { result } = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await result.current.openTab(tab) })
  const id = result.current.activeTab
  let loading!: Promise<unknown>
  await act(async () => {
    loading = result.current.reloadPptx(id)
    result.current.removeTab(id)
    await result.current.openTab(tab)
  })
  await act(async () => {
    late.resolve(slide(2))
    await expect(loading).rejects.toThrow('此载入已被更新的请求取代')
  })
  expect(result.current.tabs).toMatchObject([{ pptxSnapshot: slide(3), officePending: false }])
})

it('creates untitled HTML as a text document and opens another recovered draft of the same name by id', async () => {
  const { port } = tabFixture()
  const create = vi.spyOn(port.documents!, 'create')
  const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await hook.result.current.createHtml() })
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'text' }), '未命名 HTML 网页.html')
  await act(async () => { await hook.result.current.createHtml('演示.HTM') })
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'text' }), '演示.HTM')
  port.documents!.read = async id => ({ ...snapshot(id, create.mock.calls[1]![0]),
    binding: { kind: 'untitled', suggestedName: '演示.HTM' }, dirty: true, recovered: true })
  await act(async () => { await hook.result.current.focusDocument('restored') })
  expect(hook.result.current.activeTab).toBe('restored')
  expect(hook.result.current.tabs.filter(tab => tab.name === '演示.HTM')).toMatchObject([
    { id: 'file-2', path: '' }, { id: 'restored', path: '', dirty: true },
  ])
})

it('uses the host tab identity and actual binding when opening an already edited GLX file', async () => {
  const { port } = tabFixture()
  port.documents!.openForTab = async () => ({ documentId: 'draft', dirty: true, glx: true,
    binding: { kind: 'file', path: 'C:/actual.glx', version: 'v1', bindingVersion: 1 } })
  const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await hook.result.current.openTab({ kind: 'document', path: 'C:/alias.glx', name: 'alias.glx', lesson: null }) })
  expect(hook.result.current.activeTab).toBe('draft')
  expect(hook.result.current.tabs).toMatchObject([{ id: 'draft', documentId: 'draft', name: 'actual.glx',
    path: 'C:/actual.glx', dirty: true, glx: true }])
})

it('keeps an HTML tab selected through background GLX attachment and then honors an explicit tab selection', async () => {
  const { port } = tabFixture()
  const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
  await act(async () => { await hook.result.current.openTab({ kind: 'document', path: 'C:/lesson.html', name: 'lesson.html', lesson: null }) })
  const html = hook.result.current.activeTab, intent = hook.result.current.captureNavigationIdentity()
  act(() => { hook.result.current.attachGlx(glxSnapshot('b'), false) })
  expect(hook.result.current.activeTab).toBe(html)
  expect(hook.result.current.captureNavigationIdentity()).toBe(intent)
  expect(hook.result.current.tabs.find(tab => tab.id === 'b')).toMatchObject({ glx: true, kind: 'document' })
  act(() => hook.result.current.setActiveTab('b'))
  expect(hook.result.current.activeTab).toBe('b')
  expect(hook.result.current.captureNavigationIdentity()).not.toBe(intent)
})

it('preserves the file selected while another GLX focus read fails', async () => {
  const { port } = tabFixture(), reading = deferred<DocumentSnapshot>()
  port.documents!.read = () => reading.promise
  const hook = renderHook(() => useDocumentTabsController({ documentPort: port }))
  const focus = hook.result.current.focusDocument('b')
  await act(async () => { await hook.result.current.createText('keep') })
  const file = hook.result.current.activeTab
  await act(async () => { reading.reject(new Error('closed')); await expect(focus).rejects.toThrow('closed') })
  expect(hook.result.current.activeTab).toBe(file)
})

it('reads current navigation through a stable shell getter and invalidates it on remount', async () => {
  const f = tabFixture(), ref = createRef<LessonWorkspaceShellHandle>()
  const props = { lessonOperation: vi.fn(async () => ({ recent: [] })), documentPort: f.port }
  const view = render(<LessonWorkspaceShell {...props} ref={ref} />)
  await act(async () => { await Promise.resolve() })
  const getter = ref.current!.captureNavigationIdentity, original = getter()
  view.rerender(<LessonWorkspaceShell {...props} ref={ref} />)
  expect(ref.current!.captureNavigationIdentity).toBe(getter)
  expect(getter()).toBe(original)
  await act(async () => { await ref.current!.openFile('C:/lesson.html') })
  expect(getter()).not.toBe(original)
  const beforeUnmount = getter()
  view.unmount()
  render(<LessonWorkspaceShell {...props} ref={ref} />)
  await act(async () => { await Promise.resolve() })
  expect(ref.current!.captureNavigationIdentity).not.toBe(getter)
  expect(ref.current!.captureNavigationIdentity()).not.toBe(beforeUnmount)
})

function workspaceFixture(before?: () => Promise<void>) {
  const { port } = tabFixture()
  const lessonOperation = async (request: { operation: string; directory?: string }) => request.operation === 'open-workspace'
    ? { directory: request.directory } : { recent: [], lessons: [], projects: [] }
  const hook = renderHook(() => {
    const tabs = useDocumentTabsController({ documentPort: port })
    const workspace = useLessonWorkspaceController({ lessonOperation, tabs, onBeforeWorkspaceChange: before })
    return { tabs, workspace }
  })
  return { port, ...hook }
}

it('keeps the latest file prompt through an earlier completion and leaves a background open in chat', async () => {
  const { result, port } = workspaceFixture()
  const first = deferred<DocumentSnapshot>(), second = deferred<DocumentSnapshot>()
  const open = vi.spyOn(port.documents!, 'open').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const file = (name: string) => ({ name, path: 'C:/' + name, kind: 'file' as const })
  await act(async () => { await result.current.tabs.createText('current') })
  const active = result.current.tabs.activeTab
  let a!: Promise<void>, b!: Promise<void>
  act(() => { a = result.current.workspace.actions.openFile(file('一.html')) })
  act(() => { b = result.current.workspace.actions.openFile(file('二.html')) })
  const model: DocumentModel = { kind: 'text', source: '初稿', resources: { assets: {}, components: {} } }
  await act(async () => { first.resolve(snapshot('first', model)); await a })
  expect(result.current.workspace.state.openingFile).toEqual(file('二.html'))
  expect(result.current.workspace.state.busy).toBe(false)
  expect(result.current.tabs.activeTab).toBe(active)
  act(() => {
    result.current.workspace.actions.setMobilePane('chat')
    result.current.workspace.actions.backgroundOpen()
  })
  expect(result.current.workspace.state.openingFile).toBeUndefined()
  expect(result.current.workspace.state.busy).toBe(false)
  await act(async () => { second.resolve(snapshot('second', model)); await b })
  expect(result.current.workspace.state.mobilePane).toBe('chat')
  expect(result.current.tabs.activeTab).toBe(active)
  expect(result.current.tabs.tabs.map(t => t.id)).toEqual([active, 'first', 'second'])
  expect(open).toHaveBeenCalledTimes(2)
})

it('names the failed file after continuing in the background', async () => {
  const { result, port } = workspaceFixture()
  const read = deferred<DocumentSnapshot>()
  vi.spyOn(port.documents!, 'open').mockReturnValueOnce(read.promise)
  await act(async () => { await Promise.resolve() })
  let opening!: Promise<void>
  act(() => { opening = result.current.workspace.actions.openFile({ name: '封面.md', path: 'C:/封面.md', kind: 'file' }) })
  act(() => { result.current.workspace.actions.backgroundOpen() })
  await act(async () => { read.reject(new Error('文件已移动')); await opening })
  expect(result.current.workspace.state.error).toContain('封面.md')
  expect(result.current.workspace.state.error).toContain('文件已移动')
  expect(result.current.tabs.tabs).toHaveLength(0)
})

it.each(['new', 'open'] as const)('foreground %s selects the GLX once without replacing an ordinary file', async operation => {
  const glx = vi.fn(async () => glxSnapshot('new-project'))
  vi.stubGlobal('desktopAPI', { glx })
  const { result } = workspaceFixture()
  await act(async () => { await result.current.tabs.createText('notes') })
  const before = Number(result.current.tabs.captureNavigationIdentity())
  await act(async () => {
    if (operation === 'new') await result.current.workspace.actions.newStandaloneProject()
    else await result.current.workspace.actions.openFile({ name: 'opened.glx', path: 'opened.glx', kind: 'file' })
  })
  expect(glx).toHaveBeenCalledExactlyOnceWith(operation === 'new' ? { type: 'new' } : { type: 'open', path: 'opened.glx' })
  expect(result.current.tabs.activeTab).toBe('new-project')
  expect(result.current.tabs.tabs).toMatchObject([{ name: 'notes.txt' }, { glx: true }])
  expect(Number(result.current.tabs.captureNavigationIdentity())).toBe(before + 1)
})

it.each(['focus', 'workspace', 'unchanged'])('checks the initial GLX focus read against later %s navigation', async phase => {
  const { result, port } = workspaceFixture(), reading = deferred<DocumentSnapshot>()
  port.documents!.read = vi.fn(() => reading.promise)
  act(() => { result.current.tabs.attachGlx(glxSnapshot('a'), true) })
  const focusing = result.current.tabs.focusDocument('b')
  expect(port.documents!.read).toHaveBeenCalledTimes(1)
  if (phase === 'workspace') await act(async () => { await result.current.workspace.actions.openWorkspace('C:/new-workspace') })
  if (phase === 'focus') act(() => { result.current.tabs.setActiveTab('a') })
  await act(async () => { reading.resolve(glxSnapshot('b')); expect(await focusing).toBe(phase === 'unchanged') })
  expect(result.current.tabs.activeTab).toBe(phase === 'unchanged' ? 'b' : 'a')
})

it.each(['open', 'new'] as const)('honors later tab navigation during %s input preparation', async operation => {
  const prepared = deferred<void>(), before = vi.fn(() => prepared.promise)
  const glx = vi.fn(async () => glxSnapshot('first'))
  vi.stubGlobal('desktopAPI', { glx })
  const { result } = workspaceFixture(before)
  let opening!: Promise<void | boolean>
  act(() => {
    opening = operation === 'new' ? result.current.workspace.actions.newStandaloneProject()
      : result.current.workspace.actions.openFile({ name: 'first.glx', path: 'first.glx', kind: 'file' })
  })
  await waitFor(() => expect(before).toHaveBeenCalledOnce())
  await act(async () => { await result.current.tabs.createText('last.txt') })
  const foreground = result.current.tabs.activeTab
  await act(async () => { prepared.resolve(); await opening })
  expect(glx).toHaveBeenCalledTimes(operation === 'open' ? 1 : 0)
  expect(result.current.tabs.tabs.some(tab => tab.id === 'first')).toBe(operation === 'open')
  expect(result.current.tabs.activeTab).toBe(foreground)
})

it.each(['unsupported', 'cancelled'] as const)('leaves the current document and lesson intact for an %s project', async outcome => {
  const glx = vi.fn(async () => { if (outcome === 'unsupported') throw new Error('暂不支持旧版 .glx 文件，请打开 GLX v2 工程。') })
  vi.stubGlobal('desktopAPI', { glx })
  const { result } = workspaceFixture()
  await act(async () => { await result.current.tabs.createText('current.txt') })
  const previous = result.current.tabs.activeTab
  await act(async () => { await result.current.workspace.actions.openFile({ name: 'old.glx', path: 'old.glx', kind: 'file' }) })
  expect(result.current.tabs.activeTab).toBe(previous)
  expect(result.current.tabs.tabs).toHaveLength(1)
  if (outcome === 'unsupported') expect(result.current.workspace.state.error).toContain('暂不支持旧版')
  else expect(result.current.workspace.state.error).toBeNull()
})
