// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HtmlDocumentEditor, type HtmlDocumentEditorHandle } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { HtmlPreviewRequest } from '../../src/shared/workbench/htmlPreview'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const source = '<section><p>原稿</p></section><section hidden><p>次页</p></section>'
const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 1, model: { kind: 'text', source, resources: { assets: {}, components: {} } },
  binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }

async function preview() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const edits: HtmlPreviewRequest[] = []
  const listeners = new Set<(event: object) => void>()
  const workspaceFiles = async (request: HtmlPreviewRequest) => {
    if (request.type === 'html-preview.open') return { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1,
      bindingVersion: 1, loadId: 'load', url: 'about:blank', localData: [{ name: 'time.csv', path: '/time.csv' }] }
    if (request.type === 'html-preview.resolve-target') return { revision: 1, targets: request.targets.map(({ handle, rawText }) => {
      const start = source.indexOf(rawText)
      return { handle, status: 'editable', locator: { documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1,
        targetKind: 'text', elementSpan: { start: start - 3, end: start + rawText.length + 4 },
        valueSpan: { start, end: start + rawText.length }, expectedRaw: rawText, attributeName: null } }
    }) }
    if (request.type === 'html-preview.edit') { edits.push(request); return { status: 'rejected', reason: 'stale-revision' } }
    return { released: true }
  }
  const documents = { subscribe: (listener: (event: object) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, readAuthoringDrafts: vi.fn(async () => null), writeAuthoringDrafts: vi.fn(async () => {}) }
  vi.stubGlobal('desktopAPI', { workspaceFiles, documents })
  const ref = createRef<HtmlDocumentEditorHandle>()
  const ui = render(<HtmlDocumentEditor ref={ref} tabId="tab" committed={snapshot} source={source}
    onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const frame = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  Object.defineProperties(frame, { offsetWidth: { value: 800 }, offsetHeight: { value: 600 } })
  frame.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  await waitFor(() => {
    fireEvent.load(frame)
    expect(posted).toHaveBeenCalledWith(expect.objectContaining({ type: 'html-preview.init' }), '*')
  })
  let seq = 0
  const receive = (message: { event: string; [key: string]: unknown }) => act(async () => {
    window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { protocol: 1,
      leaseId: 'lease', loadId: 'load', ...(message.event === 'ready' ? {} : { seq: ++seq }), ...message } }))
  })
  const acknowledge = () => {
    const mode = posted.mock.calls.map(([message]) => message).filter(message => message.type === 'html-preview.edit-mode').at(-1)!
    return receive({ event: 'edit-mode-ready', requestId: mode.requestId, enabled: mode.enabled })
  }
  await receive({ event: 'ready', sectionCount: 2, sectionsAmbiguous: false })
  await acknowledge()
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  await acknowledge()
  const edit = (page: number) => receive({ event: 'targets', intent: 'edit', targets: [{ handle: 'field-' + page,
    kind: 'text', domPath: [], sectionOrder: page, rawText: page === 0 ? '原稿' : '次页', attributeName: null,
    rect: { x: 20, y: 20, width: 100, height: 30 }, scriptCreated: false }] })
  await edit(0)
  const input = screen.getByRole('textbox', { name: '编辑此处文字' })
  const nextPage = () => receive({ event: 'page', pageIndex: 1, perPageScroll: 0 })
  return { ref, input, edit, edits, listeners, nextPage, pane: ui.container.querySelector('.html-preview-pane')!, documents }
}

it('keeps a late IME completion on its original HTML page and prepares the final Chinese text for save', async () => {
  const { ref, input, edit, edits, nextPage, pane, documents } = await preview()
  fireEvent.compositionStart(input)
  input.textContent = 'zhong'; fireEvent.input(input)
  await nextPage()
  expect(screen.queryByLabelText('HTML 对象选框')).toBeNull()
  expect(ref.current!.flush().ready).toBe(false)
  fireEvent.keyDown(pane, { key: 'Delete' })
  expect(edits).toEqual([])
  expect(input.isConnected).toBe(true)
  await edit(1)
  input.textContent = '中'; fireEvent.compositionEnd(input, { data: '中' })
  expect(input.isConnected).toBe(false)
  expect(screen.getByRole('textbox', { name: '编辑此处文字' })).toHaveTextContent('次页')
  expect(within(screen.getByRole('toolbar', { name: 'HTML 分页' })).getByRole('button', { name: '完成编辑' })).toBeEnabled()
  await act(async () => {
    expect(await ref.current!.prepare()).toMatchObject({ ready: true, source: source.replace('原稿', '中') })
  })
  expect(documents.writeAuthoringDrafts).toHaveBeenCalled()
  expect(edits).toEqual([])
})

it('retires a non-composing editor immediately while retaining its draft on the old page', async () => {
  const { ref, input, nextPage, edits } = await preview()
  input.textContent = '普通稿'; fireEvent.input(input)
  await nextPage()
  expect(input.isConnected).toBe(false)
  expect(ref.current!.flush()).toMatchObject({ ready: true, source: source.replace('原稿', '普通稿') })
  expect(edits).toEqual([])
})

it('keeps Chinese input until composition ends when the page data changes', async () => {
  const { input, ref, listeners } = await preview()
  fireEvent.compositionStart(input)
  input.textContent = 'wan'; fireEvent.input(input)
  await act(async () => {
    for (const notify of [...listeners]) notify({ type: 'updated', head: { documentId: 't', epoch: 'data',
      binding: { kind: 'file', path: '/time.csv', version: 'old' }, dirty: true, revision: 2 } })
  })
  expect(input.isConnected).toBe(true)
  input.textContent = '晚'; fireEvent.compositionEnd(input, { data: '晚' })
  await act(async () => {
    expect(await ref.current!.prepare()).toMatchObject({ ready: true, source: source.replace('原稿', '晚') })
  })
})
