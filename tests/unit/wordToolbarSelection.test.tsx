import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CellSelection } from 'prosemirror-tables'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'

afterEach(() => { cleanup(); vi.restoreAllMocks(); window.getSelection()?.removeAllRanges() })
function fixture(table = false): OfficeDocumentSnapshot {
  const texts = table ? ['A1', 'B1', 'A2', 'B2'] : ['Link text']
  return { binding: { path: 'C:/toolbar-selection.docx', fileVersion: 'original', bindingVersion: 1 }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] },
    inspection: { format: 'docx', paragraphs: texts.map((text, index) => ({ index, text, runs: [{ text, style: {} }], editable: true, structureEditable: true })),
      tables: table ? [[['A1', 'B1'], ['A2', 'B2']]] : [],
      body: table ? [{ type: 'table', index: 0, rows: [[[0], [1]], [[2], [3]]], paragraphs: [0, 1, 2, 3], simple: true }] : [{ type: 'paragraph', index: 0 }] } }
}
function kernelCapture() {
  const original = wordKernel.createWordEditor
  let kernel!: ReturnType<typeof original>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => { kernel = original(...args); kernel.view.setProps({ handleScrollToSelection: () => true }); return kernel })
  return () => kernel
}
function nativeRange(paragraph: HTMLElement, from: number, to: number) {
  const text = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT).nextNode()!, range = document.createRange(); range.setStart(text, from); range.setEnd(text, to)
  const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
}
describe('Word toolbar selection handoff', () => {
  it('synchronizes a formatted heading selection on navigation keyup before focus can discard the native range', async () => {
    const getKernel = kernelCapture(), original = fixture()
    if (original.inspection.format !== 'docx') throw new Error('Expected Word')
    original.inspection.paragraphs[0] = { index: 0, text: '人工起草年度计划', editable: true, structureEditable: true,
      style: { heading: 'Heading1', list: 'decimal', lineSpacing: 1.5 }, runs: [{ text: '人工起草年度计划', style: { fontFamily: '宋体', fontSize: 18, color: '336699' } }] }
    const onEdit = vi.fn(async () => ({ ...original, binding: { ...original.binding, bindingVersion: 2, fileVersion: 'linked' } }))
    render(<DocxFileEditor snapshot={original} name="heading.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const view = getKernel().view, input = screen.getByLabelText('链接地址'), paragraph = screen.getByRole('textbox', { name: '第 1 段' })
    act(() => {
      view.focus(); nativeRange(paragraph, 0, 8)
      expect(view.state.selection.empty).toBe(true)
      fireEvent.keyUp(view.dom, { key: 'End', shiftKey: true })
      expect([view.state.selection.from, view.state.selection.to]).toEqual([1, 9])
      window.getSelection()!.removeAllRanges()
      input.focus()
    })
    fireEvent.change(input, { target: { value: 'https://example.com/plan' } })
    expect(screen.getByRole('button', { name: '设置链接', hidden: true })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '设置链接', hidden: true }))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([original.binding, { format: 'docx', edits: [{ type: 'hyperlink', index: 0, from: 0, to: 8, url: 'https://example.com/plan' }] }])
  })
  it('captures an unreported DOM selection before URL focus and applies the link to that exact range', async () => {
    const getKernel = kernelCapture(), original = fixture(), onEdit = vi.fn(async () => ({ ...original, binding: { ...original.binding, bindingVersion: 2, fileVersion: 'linked' } }))
    render(<DocxFileEditor snapshot={original} name="fixture.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const view = getKernel().view, input = screen.getByLabelText('链接地址'), paragraph = screen.getByRole('textbox', { name: '第 1 段' })
    act(() => {
      view.focus(); nativeRange(paragraph, 0, 4)
      expect(view.state.selection.empty).toBe(true)
      input.focus()
    })
    fireEvent.change(input, { target: { value: 'https://example.com/project' } })
    expect(screen.getByRole('button', { name: '设置链接', hidden: true })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '设置链接', hidden: true }))
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1))
    expect(onEdit.mock.calls[0]).toEqual([original.binding, { format: 'docx', edits: [{ type: 'hyperlink', index: 0, from: 0, to: 4, url: 'https://example.com/project' }] }])
  })
  it('retains a rectangular table CellSelection when focus enters a toolbar input', () => {
    const getKernel = kernelCapture(), original = fixture(true)
    render(<DocxFileEditor snapshot={original} name="table.docx" onEdit={vi.fn(async () => original)} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const view = getKernel().view, cells: number[] = []
    view.state.doc.descendants((node, pos) => { if (node.type.name === 'table_cell') cells.push(pos) })
    act(() => { view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cells[0], cells[1]))); screen.getByLabelText('链接地址').focus() })
    expect(view.state.selection).toBeInstanceOf(CellSelection)
    expect(screen.getByRole('button', { name: '合并所选单元格', hidden: true })).toBeEnabled()
  })
})
