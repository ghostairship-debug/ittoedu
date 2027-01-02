import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HtmlDocumentEditor, type HtmlDocumentEditorHandle } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('A3: Ctrl+S prepare() flushes focused HtmlTimelineBar track inputs before blur without double-committing on subsequent blur', async () => {
  const initial = '<h1>景色</h1><audio data-at="1" data-volume="0.4" src="rain.wav"></audio>'
  const snapshot: DocumentSnapshot = {
    documentId: 'doc', epoch: 'epoch', revision: 1,
    model: { kind: 'text', source: initial, resources: { assets: {}, components: {} } },
    binding: { kind: 'file', path: '/lesson.html', version: 'v1', bindingVersion: 1 },
    dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0,
  }
  const workspaceFiles = vi.fn(async (request: { type: string }) => {
    if (request.type === 'html-preview.open') return {
      leaseId: 'lease', documentId: 'doc', epoch: 'epoch', revision: 1, bindingVersion: 1,
      loadId: 'load', url: `courseware-preview://${'a'.repeat(32)}.${'a'.repeat(32)}.app/${'a'.repeat(64)}/file/page.html`,
    }
    return { released: true }
  })
  const dispatch = vi.fn(async (_op: { mutation: { command: { source: string } } }) => ({ status: 'applied' as const, revision: 2 }))
  const documents = { readAuthoringDrafts: vi.fn(async () => null), writeAuthoringDrafts: vi.fn(async () => {}), dispatch }
  Object.defineProperty(window, 'desktopAPI', { configurable: true, value: { workspaceFiles, documents } })

  const ref = createRef<HtmlDocumentEditorHandle>()
  render(<HtmlDocumentEditor ref={ref} tabId="tab" committed={snapshot} source={initial}
    onDraft={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const iframe = await screen.findByTitle('HTML 预览') as HTMLIFrameElement
  const messages = vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation(() => {})
  act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      source: iframe.contentWindow,
      data: { protocol: 1, leaseId: 'lease', loadId: 'load', event: 'ready', sectionCount: 0, sectionsAmbiguous: false },
    }))
  })
  const editMode = messages.mock.calls.map(([m]) => m as { type?: string; requestId?: string; enabled?: boolean })
    .filter(m => m.type === 'html-preview.edit-mode').at(-1)!
  act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      source: iframe.contentWindow,
      data: { protocol: 1, leaseId: 'lease', loadId: 'load', seq: 1, event: 'edit-mode-ready', requestId: editMode.requestId, enabled: editMode.enabled },
    }))
  })

  const unregister = workbenchSelection.register('doc', async () => snapshot)
  try {
    fireEvent.click(screen.getByText('声轨 (1)'))
    const field = screen.getByLabelText('起播秒数') as HTMLInputElement
    field.focus()
    fireEvent.change(field, { target: { value: '2.75' } })
    expect(document.activeElement).toBe(field)

    // Ctrl+S invokes prepare() while field is still focused -> commits 2.75 immediately!
    const prepared = await ref.current!.prepare()
    expect(prepared.ready).toBe(true)
    expect(prepared.source).toContain('data-at="2.75"')
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dispatch.mock.calls[0]![0].mutation.command.source).toContain('data-at="2.75"')

    // Subsequent blur must NOT dispatch a second duplicate commit (keeps 1 single undo step)!
    fireEvent.blur(field)
    await Promise.resolve()
    expect(dispatch).toHaveBeenCalledTimes(1)
  } finally {
    unregister()
  }
})
