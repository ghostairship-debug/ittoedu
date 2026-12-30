// @vitest-environment jsdom
import { createElement, createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import { saveDocumentWithDialog } from '../../src/main/workbench/documentSaveDialog'
import { explorerContextCommands, type ExplorerCommandPorts } from '../../src/renderer/lessonWorkspace/view/explorerCommands'
import { HtmlDocumentEditor, type HtmlDocumentEditorHandle } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import { workspaceFilesRequestSchema, type WorkspaceFilesAPI, type WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { EditorView } from '@codemirror/view'

const native = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: { showSaveDialog: native.showSaveDialog } }))
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('opens a restored HTML draft without a path and carries its page into the first file preview', async () => {
  const source = '<section>第一页</section><section>第二页</section>'
  const committed: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 2, dirty: true,
    saving: false, recoverable: true, recovered: true, undoDepth: 1, redoDepth: 0,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: '演示.htm' } }
  const workspaceFiles = vi.fn(async (input: WorkspaceFilesRequest) => {
    const request = workspaceFilesRequestSchema.parse(input)
    if (request.type !== 'html-preview.open') return { released: true }
    const { expectedBindingVersion: bindingVersion, documentId, epoch } = request
    // Main rebinds the unchanged live draft, retaining the lease and frame.
    return { documentId, epoch, bindingVersion, revision: 2, leaseId: 'lease-0', loadId: 'load-0',
      url: 'courseware-preview://preview-0.app/page.htm' }
  })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const props = { tabId: 'tab', committed, source, onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(createElement(HtmlDocumentEditor, props))
  const send = (frame: HTMLIFrameElement, version: number, body: object) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
      data: { protocol: 1, leaseId: `lease-${version}`, loadId: `load-${version}`, ...body } }))
  })
  const ready = { event: 'ready', sectionCount: 2, sectionsAmbiguous: false }
  const draft = await screen.findByTitle<HTMLIFrameElement>('HTML 预览')
  expect(workspaceFiles).toHaveBeenCalledWith({ type: 'html-preview.open', tabId: 'tab', documentId: 'doc', epoch: 'epoch', expectedBindingVersion: 0 })
  send(draft, 0, ready)
  send(draft, 0, { event: 'page', seq: 1, pageIndex: 1, perPageScroll: 34 })
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, active: false }))
  mounted.rerender(createElement(HtmlDocumentEditor, props))
  expect(screen.getByTitle('HTML 预览')).toBe(draft)
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, committed: { ...committed, dirty: false,
    binding: { kind: 'file', path: '/lesson/演示.htm', version: 'v1', bindingVersion: 1 } } }))
  await waitFor(() => expect(workspaceFiles).toHaveBeenLastCalledWith({ type: 'html-preview.open', tabId: 'tab',
    documentId: 'doc', epoch: 'epoch', expectedBindingVersion: 1, liveDraft: { loadId: 'load-0', revision: 2 } }))
  expect(screen.getByTitle('HTML 预览')).toBe(draft)
  expect(draft.getAttribute('src')).toBe('courseware-preview://preview-0.app/page.htm')
  expect(workspaceFiles).not.toHaveBeenCalledWith({ type: 'html-preview.release', tabId: 'tab', leaseId: 'lease-0' })
  mounted.unmount()
  await waitFor(() => expect(workspaceFiles).toHaveBeenLastCalledWith({ type: 'html-preview.release', tabId: 'tab', leaseId: 'lease-0' }))
})

it('starts HTML in an isolated preview and keeps its iframe when switching to source', async () => {
  const workspaceFiles = vi.fn(async (request: { type: string }) => request.type === 'html-preview.open'
    ? { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, loadId: 'load', url: `courseware-preview://${'a'.repeat(32)}.${'a'.repeat(32)}.app/${'a'.repeat(64)}/file/page.html` }
    : { released: true })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const committed = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source: '<p>hello</p>', resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  const mounted = render(createElement(HtmlDocumentEditor, { tabId: 'tab', committed, source: '<p>hello</p>', onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }))
  const frame = await screen.findByTitle('HTML 预览')
  expect(mounted.container.querySelector('.cm-editor')).toBeNull()
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms')
  expect(frame.getAttribute('src')).toBe(`courseware-preview://${'a'.repeat(32)}.${'a'.repeat(32)}.app/${'a'.repeat(64)}/file/page.html`)
  expect((frame.closest('.html-document-editor__preview') as HTMLElement | null)?.hidden).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  expect((frame.closest('.html-document-editor__preview') as HTMLElement | null)?.hidden).toBe(true)
  const sourceEditor = () => screen.getByRole('textbox', { name: '纯文本编辑' })
  expect(document.activeElement).toBe(sourceEditor())
  act(() => EditorView.findFromDOM(sourceEditor())!.dispatch({ selection: { anchor: 8, head: 3 } }))
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  expect(screen.getByTitle('HTML 预览')).toBe(frame)
  expect(mounted.container.querySelector('.cm-editor')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  expect(document.activeElement).toBe(sourceEditor())
  expect(EditorView.findFromDOM(sourceEditor())!.state.selection.main).toMatchObject({ anchor: 8, head: 3 })
  mounted.unmount(); cleanup()
})

it('dismisses the preview menu before exiting pan mode and leaves IME Escape alone', async () => {
  const source = '<p>湖岸观察</p>'
  const committed = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  const workspaceFiles = async (request: { type: string }) => request.type === 'html-preview.open'
    ? { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, loadId: 'load', url: 'courseware-preview://pan.app/page.html' }
    : { released: true }
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  render(createElement(HtmlDocumentEditor, { tabId: 'tab', committed, source, onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }))
  const pan = await screen.findByRole('button', { name: '平移画布' })
  fireEvent.click(pan)
  const more = screen.getByLabelText('预览更多操作')
  fireEvent.click(more)
  const reload = screen.getByRole('button', { name: '重新加载预览' })
  reload.focus()
  fireEvent.keyDown(reload, { key: 'Escape', isComposing: true })
  expect(more.closest('details')?.open).toBe(true)
  expect(pan).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(reload, { key: 'Escape' })
  expect(more.closest('details')?.open).toBe(false)
  expect(more).toHaveFocus()
  expect(pan).toHaveAttribute('aria-pressed', 'true')
  fireEvent.keyDown(more, { key: 'Escape' })
  expect(pan).toHaveAttribute('aria-pressed', 'false')

  fireEvent.click(more)
  reload.focus()
  expect(more.closest('details')?.open).toBe(true)
  pan.focus()
  expect(more.closest('details')?.open).toBe(false)
  expect(pan).toHaveFocus()
  expect(reload).toHaveAccessibleDescription(/重置.*进度/)
})

it('keeps source input through view changes and mounts the latest canonical source only on demand', async () => {
  const original = '<p>original</p>', draft = '<p>source draft</p>', updated = '<p>visual edit</p>'
  const committed = (source: string, revision = 1) => ({ documentId: 'doc', epoch: 'epoch', revision,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } }) as DocumentSnapshot
  const workspaceFiles = vi.fn(async (request: { type: string }) => request.type === 'html-preview.open'
    ? { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, loadId: 'load', url: 'courseware-preview://source-demand.app/page.html' }
    : { released: true })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const ref = createRef<HtmlDocumentEditorHandle>(), onDraft = vi.fn()
  const props = { ref, tabId: 'tab', committed: committed(original), source: original, onDraft, onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(createElement(HtmlDocumentEditor, props))
  await screen.findByTitle('HTML 预览')
  expect(mounted.container.querySelector('.cm-editor')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  const source = screen.getByRole('textbox', { name: '纯文本编辑' })
  const editor = EditorView.findFromDOM(source)!
  act(() => editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: draft } }))
  expect(onDraft).toHaveBeenLastCalledWith(draft)
  fireEvent.compositionStart(source)
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  expect(screen.getByRole('textbox', { name: '纯文本编辑' })).toBe(source)
  expect(ref.current!.flush().ready).toBe(false)
  fireEvent.compositionEnd(source)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  expect(onDraft).toHaveBeenLastCalledWith(draft)
  expect(mounted.container.querySelector('.cm-editor')).toBeNull()
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: draft }))
  expect(ref.current!.flush()).toMatchObject({ ready: true, source: draft })
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: updated, committed: committed(updated, 2) }))
  expect(mounted.container.querySelector('.cm-editor')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  expect(EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))!.state.doc.toString()).toBe(updated)
  expect(ref.current!.flush()).toMatchObject({ ready: true, source: updated })
})

it('keeps the running page and the source caret when editing the second matching caption from source', async () => {
  const original = '<html><head></head>\r\n<body><p id="a">已记录</p><p id="b">已记录</p></body></html>'
  const draft = original.replace('id="b">已记录', 'id="b">待复核')
  const first = original.indexOf('已记录'), edited = draft.indexOf('待复核')
  let revision = 1, opens = 0
  const workspaceFiles = vi.fn(async (request: { type: string }) => {
    if (request.type === 'html-preview.resolve-target') return { revision, targets: [{ handle: 'first', status: 'editable',
      locator: { documentId: 'doc', epoch: 'epoch', revision, bindingVersion: 1, targetKind: 'text', attributeName: null,
        elementSpan: { start: original.indexOf('<p'), end: first + 7 }, valueSpan: { start: first, end: first + 3 }, expectedRaw: '已记录' } }] }
    if (request.type !== 'html-preview.open') return { released: true }
    return { leaseId: 'lease-' + ++opens, documentId: 'doc', epoch: 'epoch', revision, bindingVersion: 1, loadId: 'load-' + opens,
      url: 'courseware-preview://generation-' + opens + '.app/page.html' }
  })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const onDraft = vi.fn(), onTargetSource = vi.fn()
  const view = (source: string, accepted: string) => createElement(HtmlDocumentEditor, { tabId: 'tab', source, onDraft, onTargetSource,
    onUndo: vi.fn(), onRedo: vi.fn(), committed: { documentId: 'doc', epoch: 'epoch', revision,
      model: { kind: 'text', source: accepted, resources: { assets: {}, components: {} } },
      binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot })
  const mounted = render(view(original, original))
  const frame = await screen.findByTitle<HTMLIFrameElement>('HTML 预览')
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { protocol: 1,
    leaseId: 'lease-1', loadId: 'load-1', event: 'ready', sectionCount: 0, sectionsAmbiguous: false } })) })
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { protocol: 1,
    leaseId: 'lease-1', loadId: 'load-1', event: 'targets', seq: 1, intent: 'select', targets: [{ handle: 'first', kind: 'text',
      domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }], sectionOrder: null,
      rawText: '已记录', attributeName: null, rect: { x: 10, y: 60, width: 42, height: 18 }, scriptCreated: false }] } })) })
  await waitFor(() => expect(onTargetSource).toHaveBeenLastCalledWith({ revision, from: first, to: first + 3 }))
  const editor = () => EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))!
  const switchTo = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  switchTo('源码')
  const code = editor(), from = code.state.doc.toString().lastIndexOf('已记录')
  act(() => code.dispatch({ changes: { from, to: from + 3, insert: '待复核' }, selection: { anchor: from + 3 } }))
  expect(onDraft).toHaveBeenCalledWith(draft)
  mounted.rerender(view(draft, original))
  expect(onTargetSource).toHaveBeenLastCalledWith(null)
  revision++
  mounted.rerender(view(draft, draft))
  switchTo('预览')
  await act(async () => {})
  expect(posted).toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.patch', expected: '已记录',
    value: '待复核', attributes: { id: 'b' } }), '*')
  expect.soft(opens).toBe(1)
  switchTo('源码')
  expect.soft(editor().state.selection.main.head).toBe(from + 3)
  expect(onTargetSource).toHaveBeenLastCalledWith({ revision, from: edited + 3, to: edited + 3 })
})

it('reloads a changed HTML source with a fresh lease while keeping the view and releasing the latest lease on close', async () => {
  let revision = 1, opens = 0
  const workspaceFiles = vi.fn(async (request: { type: string; leaseId?: string }) => {
    if (request.type !== 'html-preview.open') return { released: true }
    opens++
    return { leaseId: `lease-${opens}`, documentId: 'doc', epoch: 'epoch', revision, bindingVersion: 1,
      loadId: `load-${opens}`, url: `courseware-preview://generation-${opens}.app/page.html` }
  })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const snapshot = (source: string) => ({ documentId: 'doc', epoch: 'epoch', revision,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } }) as DocumentSnapshot
  const props = { tabId: 'tab', committed: snapshot('<p>first</p>'), source: '<p>first</p>',
    onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(createElement(HtmlDocumentEditor, props))
  const frame = await screen.findByTitle<HTMLIFrameElement>('HTML 预览')
  await waitFor(() => expect(frame.getAttribute('src')).toBe('courseware-preview://generation-1.app/page.html'))
  const send = (version: number, body: object) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
      data: { protocol: 1, leaseId: `lease-${version}`, loadId: `load-${version}`, ...body } }))
  })
  const ready = { event: 'ready', sectionCount: 2, sectionsAmbiguous: false }
  send(1, ready)
  send(1, { event: 'page', seq: 1, pageIndex: 1, perPageScroll: 34 })
  // Text-only changes now patch in place. A structural change requires a fresh load.
  revision = 2
  const changed = '<section>first</section><section>second</section>'
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, committed: snapshot(changed), source: changed }))
  await waitFor(() => expect(frame.getAttribute('src')).toBe('courseware-preview://generation-2.app/page.html'))
  expect(screen.getByTitle('HTML 预览')).toBe(frame)
  expect(opens).toBe(2)
  const messages = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  send(2, ready)
  expect(messages).toHaveBeenCalledWith({ type: 'html-preview.restore', loadId: 'load-2', index: 1, scroll: 34 }, '*')
  mounted.unmount()
  await waitFor(() => expect(workspaceFiles).toHaveBeenCalledWith({ type: 'html-preview.release', leaseId: 'lease-2', tabId: 'tab' }))
})

it('clears a superseded preview failure after rapid source edits but reports the latest failure', async () => {
  let rejectOld!: (reason: Error) => void, opens = 0
  const workspaceFiles = vi.fn(async (request: { type: string }) => {
    if (request.type !== 'html-preview.open') return { released: true }
    opens++
    if (opens === 2) return new Promise((_, reject) => { rejectOld = reject })
    if (opens === 4) throw new Error('当前稿缺少入口')
    return { leaseId: 'lease-' + opens, documentId: 'doc', epoch: 'epoch', revision: opens, bindingVersion: 1,
      loadId: 'load-' + opens, url: 'courseware-preview://generation-' + opens + '.app/page.html' }
  })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const editor = (revision: number) => {
    const source = '<script>let n=' + revision + '</script>'
    const committed = { documentId: 'doc', epoch: 'epoch', revision,
      model: { kind: 'text', source, resources: { assets: {}, components: {} } },
      binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
    return createElement(HtmlDocumentEditor, { tabId: 'tab', source, committed, onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() })
  }
  const mounted = render(editor(1))
  const frame = await screen.findByTitle('HTML 预览')
  mounted.rerender(editor(2))
  await waitFor(() => expect(opens).toBe(2))
  mounted.rerender(editor(3))
  await act(async () => rejectOld(new Error('旧版本已变化')))
  await waitFor(() => expect(frame.getAttribute('src')).toContain('generation-3'))
  expect(screen.queryByText('重试预览')).toBeNull()
  mounted.rerender(editor(4))
  expect(await screen.findByRole('alert')).toHaveTextContent('当前稿缺少入口')
  expect(opens).toBe(4)
})

async function editingFrame(frame: HTMLIFrameElement, leaseId = 'lease', loadId = 'load', resume = false) {
  Object.defineProperty(frame, 'offsetWidth', { configurable: true, value: 800 })
  Object.defineProperty(frame, 'offsetHeight', { configurable: true, value: 600 })
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
  const messages = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  let seq = 0
  const send = (message: { event: string; [key: string]: unknown }) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow,
      data: { protocol: 1, leaseId, loadId, ...(message.event === 'ready' ? {} : { seq: ++seq }), ...message } }))
  })
  const acknowledge = async (enabled: boolean) => {
    const request = () => messages.mock.calls.map(([message]) => message as { type?: string; requestId?: string; enabled?: boolean })
      .filter(message => message.type === 'html-preview.edit-mode').at(-1)
    await waitFor(() => expect(request()).toMatchObject({ enabled, requestId: expect.any(String) }))
    send({ event: 'edit-mode-ready', requestId: request()!.requestId, enabled })
  }
  fireEvent.load(frame)
  send({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
  if (!resume) {
    await acknowledge(false)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  }
  await acknowledge(true)
  return (handle: string) => {
    send({ event: 'targets', intent: 'edit', targets: [{ handle, kind: 'text',
      domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
      sectionOrder: null, rawText: 'old', attributeName: null, rect: { x: 0, y: 0, width: 40, height: 20 }, scriptCreated: false }] })
    return screen.findByRole('textbox', { name: '编辑此处文字' })
  }
}

function typeInline(input: HTMLElement, value: string) {
  input.textContent = value
  fireEvent.input(input)
}

it('retains light-edit input through hiding, source view and reload, including typing between optimistic save and ACK', async () => {
  const original = '<p>old</p>'
  const snapshot = (source: string, revision = 1) => ({ documentId: 'doc', epoch: 'epoch', revision,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } }) as DocumentSnapshot
  const lease = { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1,
    loadId: 'load', url: `courseware-preview://${'a'.repeat(32)}.${'a'.repeat(32)}.app/${'a'.repeat(64)}/file/page.html` }
  const replacement = { ...lease, leaseId: 'lease-2', loadId: 'load-2', url: lease.url.replace('page.html', 'replacement.html') }
  let opens = 0
  const workspaceFiles = vi.fn(async (request: { type: string; revision?: number; targets?: Array<{ handle: string }> }) => {
    if (request.type === 'html-preview.open') return ++opens === 1 ? lease : replacement
    if (request.type === 'html-preview.resolve-target') return { revision: request.revision, targets: [{
      handle: request.targets![0].handle, status: 'editable', locator: { documentId: 'doc', epoch: 'epoch',
        revision: request.revision, bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: 10 },
        valueSpan: { start: 3, end: 6 }, expectedRaw: 'old', attributeName: null } }] }
    return { released: true }
  })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const ref = createRef<HtmlDocumentEditorHandle>()
  const props = { ref, active: true, tabId: 'tab', committed: snapshot(original), source: original,
    onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn(), onPendingDraftChange: vi.fn() }
  const mounted = render(createElement(HtmlDocumentEditor, props))
  const frame = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  const edit = await editingFrame(frame)
  typeInline(await edit('first-frame'), 'new < & >')
  await waitFor(() => expect(props.onPendingDraftChange).toHaveBeenLastCalledWith(true))
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, active: false }))
  mounted.rerender(createElement(HtmlDocumentEditor, props))
  expect((await edit('first-frame')).textContent).toBe('new < & >')
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  fireEvent.click(screen.getByRole('button', { name: '预览' }))
  expect((await edit('first-frame')).textContent).toBe('new < & >')
  fireEvent.click(screen.getByLabelText('预览更多操作'))
  fireEvent.click(screen.getByRole('button', { name: '重新加载预览' }))
  expect(screen.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
  await waitFor(() => expect(frame.getAttribute('src')).toBe(replacement.url))
  const editAgain = await editingFrame(frame, replacement.leaseId, replacement.loadId, true)
  const input = await editAgain('replacement-frame')
  expect(input.textContent).toBe('new < & >')
  expect(props.onDraft).not.toHaveBeenCalled()
  expect(workspaceFiles.mock.calls.some(([request]) => request.type === 'html-preview.edit')).toBe(false)
  fireEvent.compositionStart(input)
  expect(ref.current!.flush().ready).toBe(false)
  fireEvent.compositionEnd(input)
  let flushed!: ReturnType<HtmlDocumentEditorHandle['flush']>
  act(() => { flushed = ref.current!.flush() })
  expect(flushed).toEqual({ ready: true, source: '<p>new &lt; &amp; &gt;</p>',
    sourceChangeHints: [{ from: 3, to: 6, inserted: 'new &lt; &amp; &gt;'.length }] })
  expect(props.onPendingDraftChange).toHaveBeenLastCalledWith(true)
  // session.edit publishes source before the canonical snapshot/ACK has changed.
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: flushed.source }))
  expect(props.onPendingDraftChange).toHaveBeenLastCalledWith(true)
  typeInline(screen.getByRole('textbox', { name: '编辑此处文字' }), 'typed after save')
  let newer!: ReturnType<HtmlDocumentEditorHandle['flush']>
  act(() => { newer = ref.current!.flush() })
  expect(newer).toEqual({ ready: true, source: '<p>typed after save</p>',
    sourceChangeHints: [{ from: 3, to: flushed.source.length - 4, inserted: 'typed after save'.length }] })
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: newer.source, committed: snapshot(flushed.source, 2) }))
  expect(screen.queryByText(/原文字已变化，草稿仍保留/)).toBeNull()
  expect(props.onPendingDraftChange).toHaveBeenLastCalledWith(true)
  // The output stays the same. This flush now starts from the second optimistic source.
  act(() => { expect(ref.current!.flush()).toEqual({ ...newer,
    sourceChangeHints: [{ from: 3, to: newer.source.length - 4, inserted: 'typed after save'.length }] }) })
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: newer.source, committed: snapshot(newer.source, 3) }))
  await waitFor(() => expect(props.onPendingDraftChange).toHaveBeenLastCalledWith(false))
  mounted.unmount(); cleanup()
})

it('keeps a conflicting draft accessible when its source text changes and blocks flush until it is handled', async () => {
  const workspaceFiles = vi.fn(async (request: { type: string }) => request.type === 'html-preview.open'
    ? { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, loadId: 'load', url: 'courseware-preview://app/file/page.html' }
    : { revision: 1, targets: [{ handle: 'text', status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: 10 }, valueSpan: { start: 3, end: 6 }, expectedRaw: 'old', attributeName: null } }] })
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles } })
  const committed = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source: '<p>old</p>', resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson/page.html', version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  const ref = createRef<HtmlDocumentEditorHandle>()
  const props = { ref, tabId: 'tab', committed, source: '<p>old</p>', onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(createElement(HtmlDocumentEditor, props))
  const frame = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  const edit = await editingFrame(frame)
  typeInline(await edit('text'), 'my draft')
  const changed = '<p>external</p>'
  mounted.rerender(createElement(HtmlDocumentEditor, { ...props, source: changed,
    committed: { ...committed, revision: 2, model: { ...committed.model, source: changed } } as DocumentSnapshot }))
  expect(await screen.findByText(/原文字已变化，草稿仍保留/)).toBeTruthy()
  expect((screen.getByRole('textbox', { name: '保留的 HTML 文字草稿：old' }) as HTMLTextAreaElement).value).toBe('my draft')
  expect(ref.current!.flush()).toEqual({ ready: false, source: changed })
  fireEvent.click(screen.getByRole('button', { name: '放弃这份草稿' }))
  expect(ref.current!.flush()).toEqual({ ready: true, source: changed })
  mounted.unmount(); cleanup()
})

it('opens an HTML file in the workbench on double click and keeps system opening explicit', async () => {
  const onFile = vi.fn(), operation = vi.fn().mockResolvedValue({ opened: true })
  const files = vi.fn(async (request: WorkspaceFilesRequest) => {
    if (request.type === 'root') return { workspaceId: 'space', rootEntryId: 'root', resolvedPath: '/lesson' }
    if (request.type === 'watch') return { workspaceId: 'space', watching: true }
    if (request.type === 'list') return { entries: [{ status: 'accessible', entryId: 'html', name: 'page.htm', kind: 'file' }] }
    if (request.type === 'resolve') return { workspaceId: 'space', entryId: request.entryId, kind: 'file', resolvedPath: '/lesson/page.htm' }
    throw new Error(`unexpected ${request.type}`)
  }) as unknown as WorkspaceFilesAPI
  render(createElement(WorkspaceFilesTree, { directory: '/lesson', files, operation, onFile, onDirectory: vi.fn() }))
  const row = await screen.findByRole('button', { name: 'page.htm' })
  fireEvent.doubleClick(row)
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: 'page.htm', kind: 'file', path: '/lesson/page.htm' }))
  expect(operation).not.toHaveBeenCalled()
  fireEvent.contextMenu(row)
  fireEvent.click(within(screen.getByRole('menu', { name: '文件菜单' })).getByRole('menuitem', { name: '使用系统默认应用打开' }))
  await waitFor(() => expect(operation).toHaveBeenCalledWith({ operation: 'open-external', path: '/lesson/page.htm' }))
  cleanup()
})

it('creates an HTML file through the existing file service request and opens its tab', async () => {
  const onFile = vi.fn()
  const requests: WorkspaceFilesRequest[] = []
  const files = (async (request: WorkspaceFilesRequest) => {
    requests.push(request)
    if (request.type === 'root') return { workspaceId: 'space', rootEntryId: 'root', resolvedPath: '/lesson' }
    if (request.type === 'watch') return { workspaceId: 'space', watching: true }
    if (request.type === 'list') return { entries: [] }
    if (request.type === 'create-text') return { status: 'success', items: [{ status: 'success', targetPath: `/lesson/${request.name}` }] }
    throw new Error(`unexpected ${request.type}`)
  }) as WorkspaceFilesAPI
  render(createElement(WorkspaceFilesTree, { directory: '/lesson', files, onFile, onDirectory: vi.fn() }))
  await screen.findByRole('tree', { name: '工作空间文件' })
  fireEvent.click(screen.getByLabelText('新建文件或文件夹'))
  expect(screen.queryByRole('menuitem', { name: '新建 HTML 文档' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: '新建 TXT 文档' }))
  const name = await screen.findByRole('textbox', { name: '文件名称' })
  expect((name as HTMLInputElement).value).toBe('新建文本文档.txt')
  fireEvent.change(name, { target: { value: '新建 HTML 文档.html' } })
  fireEvent.click(screen.getByRole('button', { name: '确认' }))
  await waitFor(() => expect(requests).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'create-text', name: '新建 HTML 文档.html' })])))
  await waitFor(() => expect(onFile).toHaveBeenCalledWith({ name: '新建 HTML 文档.html', kind: 'file', path: '/lesson/新建 HTML 文档.html' }))
  cleanup()
})

it('offers system opening without replacing the HTML import action', () => {
  const ports: ExplorerCommandPorts = { create: vi.fn(), importGlx: vi.fn(), openExternal: vi.fn(),
    rename: vi.fn(), copy: vi.fn(), cut: vi.fn(), paste: vi.fn(), copyTo: vi.fn(), moveTo: vi.fn(), trash: vi.fn(), copyPath: vi.fn(), reveal: vi.fn() }
  const commands = explorerContextCommands({ blocked: null, selected: 1, externalFile: true, clipboard: 0 }, ports)
  commands.find(item => item.id === 'file.open-external')?.run()
  commands.find(item => item.id === 'file.import-glx')?.run()
  expect(ports.openExternal).toHaveBeenCalledOnce()
  expect(ports.importGlx).toHaveBeenCalledOnce()
  expect(explorerContextCommands({ blocked: null, selected: 1, externalFile: false, clipboard: 0 }, ports).some(item => item.id === 'file.open-external')).toBe(false)
})

it.each(['page.html', 'page.htm', 'notes.txt', 'main.js', 'theme.css', 'data.csv'])('Save As keeps the current text extension for %s', async name => {
  const filename = `/lesson/${name}`
  const snapshot = { model: { kind: 'text', source: '', resources: { assets: {}, components: {} } }, binding: { kind: 'file', path: filename, version: 'v1', bindingVersion: 1 } } as DocumentSnapshot
  const saveToPath = vi.fn().mockResolvedValue(snapshot)
  const identity = { kind: snapshot.model.kind, binding: snapshot.binding }
  const documents = { registry: { get: () => ({ drainIdentity: async () => identity }) }, saveToPath } as unknown as DocumentHostService
  native.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: filename })
  await saveDocumentWithDialog({} as BrowserWindow, documents, 'doc', true)
  const options = native.showSaveDialog.mock.lastCall?.[1]
  expect(options.defaultPath).toBe(filename)
  expect(options.filters[0].extensions).toEqual([name.split('.').pop()])
  expect(saveToPath).toHaveBeenCalledWith('doc', filename, true, undefined, undefined, undefined)
})
