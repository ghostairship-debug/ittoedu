import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HtmlDocumentEditor, type HtmlDocumentEditorHandle } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import { CanvasPlainTextEditor } from '../../src/renderer/ui/CanvasPlainTextEditor'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import * as liveEdit from '../../src/shared/html/liveEdit'
import { EditorView } from '@codemirror/view'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const source = '<p>old</p>'
const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
  binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
async function preview(initialSource = source) {
  const workspaceFiles = vi.fn(async (request: { type: string; revision?: number; targets?: Array<{ handle: string }> }) => {
    if (request.type === 'html-preview.open') return { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1,
      loadId: 'load', url: `courseware-preview://${'a'.repeat(32)}.${'a'.repeat(32)}.app/${'a'.repeat(64)}/file/page.html` }
    if (request.type === 'html-preview.resolve-target') return { revision: 1, targets: request.targets!.map(target => ({ handle: target.handle, status: 'editable', locator: {
      documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1, targetKind: 'text', elementSpan: { start: 0, end: source.length },
      valueSpan: { start: 3, end: 6 }, expectedRaw: 'old', attributeName: null,
    } })) }
    if (request.type === 'html-preview.edit') return { status: 'rejected', reason: 'stale-revision' }
    return { released: true }
  })
  const documents = { readAuthoringDrafts: vi.fn(async () => null), writeAuthoringDrafts: vi.fn(async () => {}) }
  const selectImage = vi.fn(async (): Promise<{ name: string; mimeType: string; bytes: Uint8Array } | null> => null)
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles, documents, selectImage } })
  const ref = createRef<HtmlDocumentEditorHandle>()
  const props = { ref, tabId: 'tab', committed: { ...snapshot, model: { kind: 'text' as const, source: initialSource, resources: { assets: {}, components: {} } } },
    source: initialSource, onDraft: vi.fn(), onUndo: vi.fn(), onRedo: vi.fn() }
  const mounted = render(<HtmlDocumentEditor {...props} />)
  const iframe = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  Object.defineProperty(iframe, 'offsetWidth', { configurable: true, value: 800 })
  Object.defineProperty(iframe, 'offsetHeight', { configurable: true, value: 600 })
  vi.spyOn(iframe, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, toJSON() {} })
  const messages = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  let sequence = 0
  const send = (message: { event: string; [key: string]: unknown }) => act(() => { window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow,
    data: { protocol: 1, leaseId: 'lease', loadId: 'load', ...(message.event === 'ready' ? {} : { seq: ++sequence }), ...message } })) })
  const request = () => messages.mock.calls.map(([message]) => message as { type?: string; requestId?: string; enabled?: boolean }).filter(message => message.type === 'html-preview.edit-mode').at(-1)!
  const acknowledge = () => { const value = request(); send({ event: 'edit-mode-ready', requestId: value.requestId, enabled: value.enabled }) }
  send({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false }); acknowledge()
  return { ref, iframe, send, request, acknowledge, documents, workspaceFiles, mounted, props, messages, selectImage }
}

it('finishes editing after a rejected field while retaining its input, and keeps business interaction blocked until the mode ACK', async () => {
  const view = await preview()
  expect(screen.getByRole('button', { name: '编辑' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'field', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x: 20, y: 20, width: 80, height: 20 }, scriptCreated: false,
    selection: { anchor: 1, focus: 1 }, textStyle: { 'font-family': 'Georgia', 'white-space': 'normal' } }] })
  const input = await screen.findByRole('textbox', { name: '编辑此处文字' })
  // Multiline editing preserves the user's line breaks, even over normal HTML text.
  expect(input.style.fontFamily).toBe('Georgia'); expect(input.style.whiteSpace).toBe('pre-wrap')
  input.textContent = 'retained input'; fireEvent.input(input)
  fireEvent.click(within(screen.getByRole('toolbar', { name: 'HTML 分页' })).getByRole('button', { name: '完成编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(false))
  expect(view.iframe.style.pointerEvents).toBe('none')
  view.acknowledge()
  expect(screen.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
  expect(screen.getByRole('button', { name: '编辑' })).toBeEnabled()
  expect(screen.getByRole('textbox', { name: /保留的 HTML 文字草稿/ })).toHaveValue('retained input')
  await act(async () => { await view.ref.current!.prepare() })
  expect(view.documents.writeAuthoringDrafts).toHaveBeenCalled()
})

it('ends mode failure waiting and leaves the source editor available without faking an edit-mode ACK', async () => {
  const view = await preview()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true))
  view.send({ event: 'edit-mode-error', requestId: view.request().requestId, enabled: true, message: '此预览没有完成编辑准备，可重新连接。' })
  expect(screen.queryByText('正在准备编辑模式…')).toBeNull()
  expect(screen.getByRole('button', { name: '重新连接预览' })).toBeEnabled()
  expect(view.iframe.style.pointerEvents).toBe('none')
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  expect(screen.getByRole('textbox', { name: '纯文本编辑' })).toBeTruthy()
})

it('commits the final IME input only once when blur requested completion before compositionend', () => {
  const commit = vi.fn()
  render(<CanvasPlainTextEditor presentation="inline" bounds={{ x: 0, y: 0, width: 120, height: 30 }} label="正文" value="原文"
    onDraftChange={vi.fn()} onCommit={commit} onCancel={vi.fn()} />)
  const input = screen.getByRole('textbox', { name: '正文' })
  fireEvent.compositionStart(input); input.textContent = '中文'; fireEvent.input(input)
  fireEvent.blur(input); expect(commit).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input); fireEvent.blur(input)
  expect(commit).toHaveBeenCalledExactlyOnceWith('中文')
})

it('patches an exact selected text change despite an unrelated malformed tail, without reloading the preview', async () => {
  const original = '<p>old</p><!--unfinished', view = await preview(original)
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'field', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x: 20, y: 20, width: 80, height: 20 }, scriptCreated: false }] })
  await screen.findByRole('textbox', { name: '编辑此处文字' })
  const changed = original.replace('old', 'new')
  view.mounted.rerender(<HtmlDocumentEditor {...view.props} source={changed} committed={{ ...view.props.committed, revision: 2,
    model: { ...view.props.committed.model, source: changed } }} />)
  await waitFor(() => expect(view.messages.mock.calls.map(([message]) => message)).toContainEqual(expect.objectContaining({
    type: 'html-preview.patch', handle: 'field', value: 'new', expected: 'old',
  })))
  expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.open')).toHaveLength(1)
})

it.each(['before', 'after'])('uses the inline edit as the next patch baseline when its snapshot arrives %s the receipt during a source switch', async order => {
  const view = await preview()
  const switchTo = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  switchTo('编辑')
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'field', kind: 'text', domPath: [{ name: 'p', index: 0 }],
    sectionOrder: null, rawText: 'old', attributeName: null, rect: { x: 20, y: 20, width: 80, height: 20 }, scriptCreated: false }] })
  const input = await screen.findByRole('textbox', { name: '编辑此处文字' })
  input.textContent = 'inline'; fireEvent.input(input)
  let release!: () => void
  const receipt = new Promise<void>(resolve => { release = resolve })
  view.workspaceFiles.mockImplementationOnce(async () => {
    await receipt
    return { status: 'applied', revision: 2, patch: { kind: 'text', handle: 'field', value: 'inline' } } as never
  }).mockResolvedValueOnce({ revision: 2, targets: [{ handle: 'field', status: 'editable', locator: {
    revision: 2, targetKind: 'text', valueSpan: { start: 3, end: 9 }, expectedRaw: 'inline',
  } }] } as never)
  const commit = (source: string, revision: number) => view.mounted.rerender(<HtmlDocumentEditor {...view.props} source={source}
    committed={{ ...view.props.committed, revision, model: { ...view.props.committed.model, source } }} />)
  const button = screen.getByRole('button', { name: '源码' })
  await act(async () => button.focus())
  fireEvent.click(button)
  if (order === 'before') commit('<p>inline</p>', 2)
  await act(async () => release())
  if (order === 'after') commit('<p>inline</p>', 2)
  commit('<p>source</p>', 3)
  switchTo('预览')
  expect(view.messages.mock.calls.map(([message]) => message).filter(message => message.type === 'html-preview.patch'))
    .toEqual([expect.objectContaining({ expected: 'old', value: 'inline' }), expect.objectContaining({ expected: 'inline', value: 'source' })])
})

it.each(['static', 'generated'])('saves an active %s title once without re-parsing its pending draft', async kind => {
  const generated = kind === 'generated'
  const initial = generated ? '<main></main><script>document.querySelector("main").innerHTML="<p class=title>old</p>"</script>' : source
  const view = await preview(initial)
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  const authoring = { authorKey: 'title', record: { kind: 'text', overrides: {},
    binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: 'old' } } }
  const live = { tag: 'p', selector: '.title', text: 'old', index: 0, display: 'block', movable: true,
    rotatable: true, translate: 'none', rotate: 'none', scale: 'none' }
  if (generated) view.workspaceFiles.mockResolvedValueOnce({ revision: 1, targets: [{ status: 'editable', handle: 'field',
    locator: { revision: 1, authoring, liveText: 'source', targetKind: 'text', valueSpan: null, expectedRaw: 'old' } }] } as never)
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'field', kind: 'text', domPath: [{ name: 'p', index: 0 }],
    sectionOrder: null, rawText: 'old', attributeName: null, rect: { x: 20, y: 20, width: 80, height: 20 },
    scriptCreated: generated, ...(generated && { live, authoring }) }] })
  const input = await screen.findByRole('textbox', { name: '编辑此处文字' })
  input.textContent = 'new title'; fireEvent.input(input)
  const next = initial.replace('old', 'new title')
  const lookup = vi.spyOn(liveEdit, 'liveField')
  let release!: () => void
  const receipt = new Promise<void>(resolve => { release = resolve })
  view.workspaceFiles.mockImplementationOnce(async () => {
    await receipt
    return { status: 'applied', revision: 2, patch: { kind: 'text', handle: 'field', value: 'new title' } } as never
  }).mockResolvedValueOnce({ revision: 2, targets: [{ handle: 'field', status: 'editable', locator: {
    revision: 2, targetKind: 'text', valueSpan: { start: 3, end: 12 }, expectedRaw: 'new title',
  } }] } as never)
  const save = () => view.ref.current!.prepare()
  let saving!: ReturnType<typeof save>, repeat!: ReturnType<typeof save>
  act(() => { saving = save(); repeat = save() })
  const edits = () => view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.edit')
  expect(edits()).toHaveLength(1)
  expect(edits()[0]![0]).toMatchObject({ target: 'field', change: { kind: 'text', value: 'new title' } })
  view.mounted.rerender(<HtmlDocumentEditor {...view.props} source={next} committed={{ ...view.props.committed, revision: 2,
    model: { ...view.props.committed.model, source: next } }} />)
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => {
    release()
    for (const prepared of await Promise.all([saving, repeat]))
      expect(prepared).toMatchObject({ ready: true, source: next })
  })
  expect(edits()).toHaveLength(1)
  expect(screen.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
  expect(view.messages.mock.calls.map(([message]) => message).filter(message => message.type === 'html-preview.patch'))
    .toEqual([expect.objectContaining({ handle: 'field', expected: 'old', value: 'new title' })])
  expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.open')).toHaveLength(1)
})

it('prepares source typed during the recovery ACK instead of returning the captured old source', async () => {
  const view = await preview()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'field', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x: 20, y: 20, width: 80, height: 20 }, scriptCreated: false }] })
  const input = await screen.findByRole('textbox', { name: '编辑此处文字' })
  input.textContent = 'unapplied field'; fireEvent.input(input)
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  const code = EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))!
  let release!: () => void
  view.documents.writeAuthoringDrafts.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  let preparing!: ReturnType<HtmlDocumentEditorHandle['prepare']>
  act(() => { preparing = view.ref.current!.prepare() })
  await waitFor(() => expect(view.documents.writeAuthoringDrafts).toHaveBeenCalledOnce())
  const latest = '<p>new source typing</p>'
  act(() => { code.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: latest } }) })
  let prepared!: Awaited<typeof preparing>
  await act(async () => { release(); prepared = await preparing })
  expect(prepared).toMatchObject({ ready: true, source: latest })
  expect(code.state.doc.toString()).toBe(latest)
  expect(screen.getByRole('textbox', { name: /保留的 HTML 文字草稿/ })).toHaveValue('unapplied field')
})

it.each([
  { label: 'a left-aligned full-width paragraph', x: 0, width: 800 },
  { label: 'a split heading run beside other text', x: 260, width: 240 },
])('keeps the move action in the existing toolbar for $label without overlaying the document', async ({ x, width }) => {
  const view = await preview()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  const record = { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: 'old' }, overrides: {} }
  view.send({ event: 'targets', targets: [{ handle: 'full-width', kind: 'text', domPath: [], sectionOrder: null,
    rawText: 'old', attributeName: null, rect: { x, y: 20, width, height: 60 }, scriptCreated: false,
    authoring: { authorKey: 'wide-paragraph', record }, geometry: { frame: { width, height: 60, transform: [1, 0, 0, 1, x, 20] },
      parentToInstance: [1, 0, 0, 1, 0, 0], author: {}, boxInsets: { width: 0, height: 0 } } }] })
  // The approved unified selection path moves the selected body itself; it
  // does not put an extra drag control over full-width or split text runs.
  const controls = await screen.findByRole('toolbar', { name: 'HTML 对象快捷工具条' })
  expect(document.querySelector('.html-preview-pane__body')).not.toContainElement(controls)
  expect(screen.queryByRole('button', { name: '移动 HTML 内部对象' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: '编辑此处文字' })).toBeNull()
  for (const [phase, dx, dy] of [['start', 0, 0], ['move', 15, 8], ['end', 30, 12]] as const) {
    view.send({ event: 'gesture', phase, handle: 'full-width', pointerId: 1, x: x + 10 + dx, y: 30 + dy, shift: false, alt: false })
  }
  await waitFor(() => expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.edit')).toHaveLength(1))
  expect(view.workspaceFiles.mock.calls.find(([request]) => request.type === 'html-preview.edit')?.[0]).toMatchObject({
    target: 'full-width', change: { kind: 'geometry', geometry: { translateX: 30, translateY: 12 } },
  })
  expect(screen.getByRole('button', { name: '编辑文字' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '编辑文字' }))
  expect((await screen.findByRole('textbox', { name: '编辑此处文字' })).textContent).toBe('old')
})

it('keeps the HTML image panel open after supported edits and returns to the same selected image on completion', async () => {
  const view = await preview()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  view.send({ event: 'targets', intent: 'edit', targets: [{ handle: 'image-a', kind: 'image', domPath: [], sectionOrder: null,
    rawText: 'old.png', attributeName: 'src', rect: { x: 20, y: 20, width: 80, height: 60 }, scriptCreated: false }] })
  const panel = await screen.findByRole('dialog', { name: '图片简易编辑' })
  expect(screen.queryByRole('toolbar', { name: 'HTML 对象快捷工具条' })).toBeNull()
  view.selectImage.mockResolvedValueOnce({ name: 'next.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) })
  view.workspaceFiles.mockResolvedValueOnce({ status: 'unchanged' } as never)
  fireEvent.click(within(panel).getByRole('button', { name: '替换图片' }))
  await waitFor(() => expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.edit')).toHaveLength(1))
  expect(view.workspaceFiles.mock.calls.find(([request]) => request.type === 'html-preview.edit')?.[0]).toMatchObject({
    target: 'image-a', change: { kind: 'image', name: 'next.png' },
  })
  expect(screen.getByRole('dialog', { name: '图片简易编辑' })).toBe(panel)
  fireEvent.change(within(panel).getByRole('textbox', { name: 'HTML 内容盒宽度' }), { target: { value: '240px' } })
  view.workspaceFiles.mockResolvedValueOnce({ status: 'unchanged' } as never)
  fireEvent.click(within(panel).getByRole('button', { name: '应用属性' }))
  await waitFor(() => expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.edit')).toHaveLength(2))
  expect(screen.getByRole('dialog', { name: '图片简易编辑' })).toBe(panel)
  await waitFor(() => expect(within(panel).getByRole('button', { name: '应用属性' })).toBeEnabled())
  fireEvent.click(within(panel).getByRole('button', { name: '完成' }))
  expect(screen.queryByRole('dialog', { name: '图片简易编辑' })).toBeNull()
  expect(screen.getByRole('button', { name: '编辑图片' })).toBeEnabled()
  expect(view.messages.mock.calls.map(([message]) => message).at(-1)).toMatchObject({
    type: 'html-preview.selection', handle: 'image-a', editing: false,
  })
})

it('discards a late file chooser result after its HTML image is no longer selected', async () => {
  const view = await preview()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await waitFor(() => expect(view.request().enabled).toBe(true)); view.acknowledge()
  const report = { kind: 'image', domPath: [], sectionOrder: null, rawText: 'old.png', attributeName: 'src',
    rect: { x: 20, y: 20, width: 80, height: 60 }, scriptCreated: false }
  view.send({ event: 'targets', intent: 'edit', targets: [{ ...report, handle: 'image-a' }] })
  const panel = await screen.findByRole('dialog', { name: '图片简易编辑' })
  let choose!: (image: { name: string; mimeType: string; bytes: Uint8Array }) => void
  view.selectImage.mockImplementationOnce(() => new Promise(resolve => { choose = resolve }))
  fireEvent.click(within(panel).getByRole('button', { name: '替换图片' }))
  view.send({ event: 'targets', intent: 'select', targets: [{ ...report, handle: 'image-b' }] })
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片简易编辑' })).toBeNull())
  await act(async () => { choose({ name: 'next.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) }) })
  expect(view.selectImage).toHaveBeenCalledOnce()
  expect(view.workspaceFiles.mock.calls.filter(([request]) => request.type === 'html-preview.edit')).toHaveLength(0)
  expect(view.messages.mock.calls.map(([message]) => message).at(-1)).toMatchObject({
    type: 'html-preview.selection', handle: 'image-b', editing: false,
  })
})
