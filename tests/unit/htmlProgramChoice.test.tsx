import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('keeps the chosen program row across a draft rerender and commits only the intended data field', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const source = `<p id="caption">开场</p><script>
    const levels = [{quote:"开场"},{quote:"第二夜"},{quote:"星夜"}]
    let level = 0
    const caption = document.getElementById("caption")
    function render() { caption.textContent = levels[level].quote }
    function hint() { caption.textContent = "提示" }
    function advance() { level = (level + 1) % levels.length; render() }
    render()
  </script>`
  const snapshot: DocumentSnapshot = { documentId: 'doc', epoch: 'epoch', revision: 0,
    model: { kind: 'text', source, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'page.html' }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  const lease = { leaseId: 'lease', loadId: 'load', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 0, url: 'about:blank' }
  const authoring = { authorKey: 'caption', record: { kind: 'text', overrides: {}, binding: { kind: 'dom', textIndex: 0,
    baseline: '第二夜', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'caption' } }] } } }
  const dispatch = vi.fn(async () => ({ status: 'applied', revision: 1 }))
  vi.stubGlobal('desktopAPI', { documents: { dispatch }, workspaceFiles: async () => ({ revision: 0,
    targets: [{ status: 'editable', handle: 'row', locator: { authoring, revision: 0, valueSpan: null } }] }) })
  const drafts = new HtmlTextDrafts()
  const pane = () => <HtmlPreviewPane lease={{ ...lease }} committed={{ ...snapshot, model: { ...snapshot.model } }}
    tabId="tab" textDrafts={drafts} onUndo={() => {}} onRedo={() => {}} />
  const ui = render(pane())
  const frame = ui.getByTitle('HTML 预览') as HTMLIFrameElement
  const posted = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => {})
  let seq = 0
  const receive = (event: string, data: object) => act(async () => { window.dispatchEvent(new MessageEvent('message', {
    source: frame.contentWindow, data: { protocol: 1, leaseId: 'lease', loadId: 'load', event, ...(event === 'ready' ? {} : { seq: ++seq }), ...data },
  })) })
  await receive('ready', { sectionCount: 0, sectionsAmbiguous: false })
  const mode = () => posted.mock.calls.map(call => call[0]).filter(value => value.type === 'html-preview.edit-mode').at(-1)!
  await receive('edit-mode-ready', { requestId: mode().requestId, enabled: false })
  fireEvent.click(ui.getByRole('button', { name: '编辑' }))
  await receive('edit-mode-ready', { requestId: mode().requestId, enabled: true })
  await receive('targets', { intent: 'edit', targets: [{ handle: 'row', kind: 'text', rawText: '第二夜', attributeName: null,
    domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }], sectionOrder: null,
    rect: { x: 20, y: 20, width: 90, height: 30 }, scriptCreated: true, bindingStatus: 'bound', authoring }] })
  fireEvent.click(ui.getByRole('button', { name: '选择程序数据' }))
  fireEvent.click(ui.getByRole('button', { name: /第 2 项.*quote/ }))
  expect(dispatch).not.toHaveBeenCalled()
  const input = ui.getByRole('textbox', { name: '编辑此处文字' })
  input.textContent = '新台词'
  fireEvent.input(input)
  ui.rerender(pane())
  expect(ui.getByText('程序数据 · quote')).toBeInTheDocument()
  fireEvent.click(ui.getByRole('toolbar', { name: 'HTML 对象快捷工具条' }).querySelector('[aria-label="完成编辑"]')!)
  await waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ mutation: { type: 'command', command: {
    type: 'markdown.replace', source: source.replace('第二夜', '新台词'),
  } } }))
})
