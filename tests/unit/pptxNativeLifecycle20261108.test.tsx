// @vitest-environment jsdom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor, type EditorSession, type SlideEditor, type SlideEditorOptions } from '@web-ppt/editor'
import type { PptxPreviewSnapshot } from '../../src/shared/workbench/officePreview'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import { inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { PptxFileEditor } from '../../src/renderer/documentFiles/office/PptxFileEditor'

const sessions = vi.hoisted(() => [] as EditorSession[])
vi.mock('@web-ppt/editor', async original => {
  const actual = await original<typeof import('@web-ppt/editor')>()
  return { ...actual, openEditor: async (...args: Parameters<typeof actual.openEditor>) => {
    const session = await actual.openEditor(...args); sessions.push(session)
    // Keep actual parsing, commands and serialization. Only canvas paint is stubbed in jsdom.
    session.mount = (container: HTMLElement, options: SlideEditorOptions = {}) => {
      let slideId = options.slideId ?? session.editor.doc.slideOrder[0]
      const element = document.createElement('div'); element.tabIndex = 0; container.append(element)
      return { element, get slideId() { return slideId }, destroyed: false,
        setSlide(id: string) { slideId = id }, setZoom() {}, registerTextUi() { return () => {} },
        queryRunProps() { return null }, destroy() { element.remove() } } as unknown as SlideEditor
    }
    return session
  } }
})
vi.mock('../../src/renderer/documentFiles/office/PptxFilePreview', () => ({ PptxFilePreview: () => null }))

let original: PptxPreviewSnapshot
beforeAll(async () => {
  const ppt = new PptxGenJS(); ppt.layout = 'LAYOUT_WIDE'
  ppt.addSlide().addText('保留人工内容', { x: 1, y: 1, w: 5, h: 1, fontSize: 24 })
  const bytes = await ppt.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture bytes expected')
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('PPT inspection expected')
  original = { binding: { path: 'D:/pointer-lifecycle.pptx', bindingVersion: 1, fileVersion: 'original' }, bytes, inspection,
    history: { undoDepth: 0, redoDepth: 0, entries: [] } }
})
beforeEach(() => {
  sessions.length = 0
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('PPT native composition lifecycle and draft saving', () => {
  it('returns focus on Escape after the SDK closes slide text without taking it from a new input or composition', async () => {
    render(<><input aria-label="其他输入" />
      <PptxFileEditor snapshot={original} name="演示.pptx" onCommit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()}
        onReload={vi.fn()} onDirtyChange={vi.fn()} /></>)
    const surface = screen.getByTestId('pptx-edit-surface')
    await waitFor(() => expect(surface.firstElementChild).not.toBeNull())
    const canvas = surface.firstElementChild!
    const escape = (next?: HTMLElement, isComposing = false) => {
      const text = document.createElement('div')
      text.tabIndex = 0; text.setAttribute('contenteditable', 'true')
      canvas.append(text)
      text.addEventListener('keydown', event => {
        event.preventDefault(); event.stopPropagation()
        text.remove(); next?.focus()
      })
      text.focus()
      fireEvent.keyDown(text, { key: 'Escape', isComposing })
    }
    escape()
    expect(canvas).toHaveFocus()
    const other = screen.getByLabelText('其他输入')
    escape(other)
    expect(other).toHaveFocus()
    escape(undefined, true)
    expect(canvas).not.toHaveFocus()
  })

  it('returns keyboard control after choosing a page or reloading the canvas unless focus moved away', async () => {
    const ppt = new PptxGenJS()
    ppt.addSlide().addText('修改版')
    const bytes = await ppt.write({ outputType: 'uint8array' })
    if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture bytes expected')
    const view = (snapshot: PptxPreviewSnapshot) => <>
      <input aria-label="旁边的输入框" />
      <PptxFileEditor snapshot={snapshot} name="演示.pptx" onCommit={vi.fn()} onUndo={vi.fn()} onRedo={vi.fn()}
        onReload={vi.fn()} onDirtyChange={vi.fn()} />
    </>
    const { rerender } = render(view(original))
    const canvas = () => screen.getByTestId('pptx-edit-surface').firstElementChild
    await waitFor(() => expect(canvas()).not.toBeNull())
    const page = screen.getByRole('button', { name: '幻灯片 1' })
    page.focus()
    fireEvent.click(page)
    const first = canvas()
    expect(first).toHaveFocus()
    rerender(view({ ...original, bytes }))
    await waitFor(() => { expect(canvas()).not.toBe(first); expect(canvas()).toHaveFocus() })
    const second = canvas()
    rerender(view(original))
    const outside = screen.getByLabelText('旁边的输入框')
    outside.focus()
    await waitFor(() => { expect(canvas()).not.toBeNull(); expect(canvas()).not.toBe(second) })
    expect(outside).toHaveFocus()
  })

  it('clears composition when a native compositionend listener synchronously replaces its text editor node', async () => {
    const onCommit = vi.fn(async (_binding: PptxPreviewSnapshot['binding'], bytes: Uint8Array) => ({ ...original, bytes,
      binding: { ...original.binding, fileVersion: 'saved' } }))
    const ref = createRef<OfficeEditorHandle>()
    render(<PptxFileEditor ref={ref} snapshot={original} name="pointer-lifecycle.pptx" onCommit={onCommit}
      onUndo={async () => {}} onRedo={async () => {}} onReload={async () => {}}
      onDirtyChange={() => {}} onFocusChange={() => {}} />)
    await waitFor(() => expect(screen.getByTestId('pptx-edit-surface').firstElementChild).not.toBeNull())
    await act(async () => { await Promise.resolve() })
    const editor = sessions[0].editor, id = editor.doc.slides[editor.doc.slideOrder[0]].children[0]
    act(() => { editor.exec({ type: 'SetXfrm', id, x: 210 }) })
    const mountedChild = screen.getByTestId('pptx-edit-surface').firstElementChild!
    const textEditor = document.createElement('div'); textEditor.contentEditable = 'true'; mountedChild.append(textEditor)
    const replacement = document.createElement('div')
    const nativeEnd = vi.fn(() => textEditor.replaceWith(replacement))
    textEditor.addEventListener('compositionend', nativeEnd)

    fireEvent.compositionStart(textEditor, { data: '你' })
    await act(async () => { expect(await ref.current!.flush()).toBe(false) })
    expect(onCommit).not.toHaveBeenCalled()
    expect(editor.isDirty()).toBe(true)

    fireEvent.compositionEnd(textEditor, { data: '你好' })
    expect(nativeEnd).toHaveBeenCalledOnce()
    expect(textEditor.isConnected).toBe(false)
    expect(screen.getByTestId('pptx-edit-surface').contains(replacement)).toBe(true)
    await act(async () => { expect(await ref.current!.flush()).toBe(true) })
    expect(onCommit).toHaveBeenCalledOnce()
    expect(onCommit.mock.calls[0][0]).toEqual(original.binding)
    expect(editor.isDirty()).toBe(false)
    expect(editor.history.undoCount).toBe(0)

    // Reparse committed PPTX bytes to establish that this draft was really exported.
    const reopened = await openEditor(onCommit.mock.calls[0][1], { historyLimit: 0 })
    try {
      const reopenedSlide = reopened.editor.doc.slideOrder[0]
      const reopenedId = reopened.editor.doc.slides[reopenedSlide].children[0]
      expect(reopened.editor.effectiveElement(reopenedId).x).toBeCloseTo(210)
      const saved = inspectOfficeContent(onCommit.mock.calls[0][1], 'pptx')
      if (saved.format !== 'pptx') throw new Error('Saved PPT expected')
      expect(saved.slides[0].shapes[0].text).toBe('保留人工内容')
    } finally { reopened.dispose() }
  })
})
