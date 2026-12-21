import { expect, vi } from 'vitest'
import { createElement } from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { HtmlSourceEditService } from '../../src/main/workbench/htmlPreview/HtmlSourceEditService'
import { HtmlPreviewPane } from '../../src/renderer/documentFiles/html/HtmlPreviewPane'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'

export const report = { handle: 'title', kind: 'text' as const, domPath: [{ name: 'html', index: 0 }, { name: 'body', index: 1 }, { name: 'p', index: 0 }],
  sectionOrder: null, rawText: 'Hello', attributeName: null, rect: { x: 20, y: 40, width: 200, height: 40 }, scriptCreated: false, bindingStatus: 'bound' as const,
  authoring: { authorKey: 'title-key', record: { kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'title' } }], textIndex: 0, baseline: 'Hello' }, overrides: {} } },
  geometry: { frame: { width: 100, height: 20, transform: [1, 0, 0, 1, 10, 20] as [number, number, number, number, number, number] },
    parentToInstance: [2, 0, 0, 2, 0, 0] as [number, number, number, number, number, number], author: {}, boxInsets: { width: 0, height: 0 } } }

export async function pane(commitDuringStyleResolve = false, source = '<html><body><p id="title">Hello</p></body></html>', beforeAppend?: () => Promise<void>) {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const driver = new TextDriver()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model: driver.load(new TextEncoder().encode(source)),
    binding: { kind: 'file', path: 'sample.html', version: null, bindingVersion: 1 } }, driver,
    { async append(state) { if (state.revision > 0 && beforeAppend) await beforeAppend() }, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  let lease = { leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 0, bindingVersion: 1, loadId: 'load', url: 'about:blank' }
  const service = new HtmlSourceEditService({ async readDocument() { return session.read() }, execute: op => session.execute(op), withFileAccess: work => work() })
  const context = () => ({ lease, tabId: 'tab', entryRealPath: 'sample.html', rootRealPath: '.', bindingPath: 'sample.html', snapshot: session.read() })
  const previous = window.desktopAPI, requests: string[] = []
  let styleApplied = false
  Reflect.set(window, 'desktopAPI', { workspaceFiles: async (request: Parameters<typeof service.edit>[0] | Parameters<typeof service.resolveTarget>[0]) => {
    requests.push(request.type)
    const response = request.type === 'html-preview.resolve-target' ? await service.resolveTarget(request, context()) : await service.edit(request, context())
    if (request.type === 'html-preview.edit' && request.change.kind === 'style') styleApplied = true
    else if (styleApplied && commitDuringStyleResolve) {
      styleApplied = false
      view.rerender(createElement(HtmlPreviewPane, { ...props, committed: session.read() }))
    }
    return response
  } })
  const props = { lease, committed: session.read(), tabId: 'tab', textDrafts: new HtmlTextDrafts(), onUndo() {}, onRedo() {}, onReloadRequest: vi.fn() }
  const view = render(createElement(HtmlPreviewPane, props))
  const iframe = view.getByTitle('HTML 预览') as HTMLIFrameElement
  Object.defineProperty(iframe, 'offsetWidth', { configurable: true, value: 400 }); Object.defineProperty(iframe, 'offsetHeight', { configurable: true, value: 200 })
  iframe.getBoundingClientRect = () => new DOMRect(100, 50, 400, 200)
  const posted = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  let seq = 0
  const receive = (data: Record<string, unknown>) => act(async () => { window.dispatchEvent(new MessageEvent('message', {
    source: iframe.contentWindow, data: { protocol: 1, leaseId: lease.leaseId, loadId: lease.loadId, ...(data.event === 'ready' ? {} : { seq: ++seq }), ...data } })) })
  await receive({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
  const mode = () => posted.mock.calls.map(call => call[0]).filter(value => value.type === 'html-preview.edit-mode').at(-1)!
  await receive({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: false })
  fireEvent.click(view.getByRole('button', { name: '编辑' }))
  await receive({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: true })
  return { view, session, requests, posted, receive, textDrafts: props.textDrafts,
    locateElement(from: number, to: number) {
      const onTargetChange = vi.fn()
      view.rerender(createElement(HtmlPreviewPane, { ...props, target: { revision: 0, source: { kind: 'element', from, to } }, onTargetChange }))
      return onTargetChange
    },
    updateCommitted() { view.rerender(createElement(HtmlPreviewPane, { ...props, committed: session.read() })) },
    async reload() {
      expect(props.onReloadRequest).toHaveBeenCalledTimes(1)
      lease = { ...lease, leaseId: 'next-lease', loadId: 'next-load', revision: session.read().revision }
      view.rerender(createElement(HtmlPreviewPane, { ...props, lease, committed: session.read() }))
      await receive({ event: 'ready', sectionCount: 0, sectionsAmbiguous: false })
      await receive({ event: 'edit-mode-ready', requestId: mode().requestId, enabled: true })
    },
    restore() { view.unmount(); Reflect.set(window, 'desktopAPI', previous) } }
}
