import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import { WordDocumentOutline } from '../../src/renderer/documentFiles/office/WordDocumentNavigation'
import { wordParagraphs } from '../../src/renderer/documentFiles/office/wordEditorModel'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
function fixture(): OfficeDocumentSnapshot {
  return { binding: { path: 'C:/outline.docx', bindingVersion: 1, fileVersion: 'original' }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] }, inspection: { format: 'docx', tables: [],
    paragraphs: ['首个自定义标题', 'Body paragraph', '深层标题'].map((text, index) => ({ index, text, runs: [{ text, style: {} }], editable: true, structureEditable: true })),
    body: [0, 1, 2].map(index => ({ type: 'paragraph' as const, index })), outline: [{ index: 0, level: 0 }, { index: 2, level: 4 }] } }
}
function captureKernel() {
  const original = wordKernel.createWordEditor; let kernel!: ReturnType<typeof original>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => { kernel = original(...args); kernel.view.setProps({ handleScrollToSelection: () => true }); return kernel })
  return () => kernel
}
describe('Word outline navigation and caret break controls', () => {
  it('provides keyboard and filtered heading navigation with the current heading identified', () => {
    const onNavigate = vi.fn()
    render(<WordDocumentOutline entries={[{ index: 0, level: 0, text: '总览' }, { index: 4, level: 4, text: '第五级标题' }]} sections={[]} paragraph={5} onNavigate={onNavigate} onSection={vi.fn()} onClose={vi.fn()} />)
    const first = screen.getByRole('button', { name: '定位标题：总览' }), second = screen.getByRole('button', { name: '定位标题：第五级标题' })
    expect(second).toHaveAttribute('aria-current', 'location'); first.focus(); fireEvent.keyDown(first, { key: 'ArrowDown' }); expect(second).toHaveFocus()
    fireEvent.click(second); expect(onNavigate).toHaveBeenCalledWith(4)
    fireEvent.change(screen.getByLabelText('筛选大纲标题'), { target: { value: '第五级' } }); expect(screen.queryByRole('button', { name: '定位标题：总览' })).toBeNull()
  })

  it('uses the original paragraph index for navigation and publishes an exact caret page-break request', async () => {
    const getKernel = captureKernel(), original = fixture(), onEdit = vi.fn(async () => original)
    render(<DocxFileEditor snapshot={original} name="outline.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '定位标题：深层标题' }))
    const view = getKernel().view, paragraphs = wordParagraphs(view.state.doc)
    expect(view.state.selection.from).toBe(paragraphs[2].from)
    act(() => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, paragraphs[1].from + 4))); view.focus() })
    fireEvent.keyDown(view.dom, { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([original.binding, { format: 'docx', edits: [{ type: 'insertBreak', index: 1, offset: 4, kind: 'page' }] }])
  })
})
