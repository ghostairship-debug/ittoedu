import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import type { OfficeEditorHandle } from '../../src/renderer/documentFiles/office/officeEditorHandle'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

afterEach(cleanup)
function fixture(): OfficeDocumentSnapshot {
  return { binding: { path: 'C:/page-furniture.docx', fileVersion: 'before', bindingVersion: 1 }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] }, inspection: { format: 'docx',
    paragraphs: [{ index: 0, text: 'Body stays intact', runs: [{ text: 'Body stays intact', style: {} }], editable: true, structureEditable: true }], tables: [], body: [{ type: 'paragraph', index: 0 }],
    sections: [{ index: 0, width: 210, height: 297, orientation: 'portrait', margins: { top: 20, bottom: 20, left: 20, right: 20 }, columns: { count: 1, space: 12.7, separator: false, editable: true },
      stories: [{ kind: 'header', variant: 'default', text: 'Header', pageNumber: false, present: true, inherited: false, editable: true, active: true }, { kind: 'footer', variant: 'default', text: 'Footer', pageNumber: true, present: true, inherited: false, editable: true, active: true }] }] } }
}
describe('Word inline page-story draft lifecycle', () => {
  it('flushes an inline header draft through the same owner and exact baseline without touching body text', async () => {
    const original = fixture(), saved = structuredClone(original), ref = createRef<OfficeEditorHandle>(), onDirty = vi.fn()
    saved.binding.bindingVersion = 2; saved.binding.fileVersion = 'after'
    if (saved.inspection.format !== 'docx') throw new Error('Expected Word'); saved.inspection.sections![0].stories![0].text = 'Updated header'
    const onEdit = vi.fn(async () => saved)
    render(<DocxFileEditor ref={ref} snapshot={original} name="page.docx" onEdit={onEdit} onDirtyChange={onDirty} onUndo={vi.fn()} onRedo={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('页眉文字'), { target: { value: 'Updated header' } })
    expect(onDirty).toHaveBeenLastCalledWith(true)
    let result: boolean | undefined
    await act(async () => { result = await ref.current!.flush() })
    expect(result).toBe(true); expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit.mock.calls[0]).toEqual([original.binding, { format: 'docx', edits: [{ type: 'sectionStory', section: 0, kind: 'header', variant: 'default', text: 'Updated header' }] }])
    expect(screen.getByLabelText('页眉文字')).toHaveValue('Updated header'); expect(screen.getByRole('textbox', { name: '第 1 段' })).toHaveTextContent('Body stays intact')
    expect(onDirty).toHaveBeenLastCalledWith(false)
  })
  it('cancels inline edits with Escape and does not create an owner operation on later flush', async () => {
    const original = fixture(), onEdit = vi.fn(async () => original), ref = createRef<OfficeEditorHandle>()
    render(<DocxFileEditor ref={ref} snapshot={original} name="page.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const input = screen.getByLabelText('页眉文字')
    fireEvent.change(input, { target: { value: 'Canceled text' } }); fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('Header')
    await act(async () => { expect(await ref.current!.flush()).toBe(true) })
    expect(onEdit).not.toHaveBeenCalled()
  })
  it('keeps an IME header composition local until composition ends and preserves a failed owner draft', async () => {
    const original = fixture(), onEdit = vi.fn(async () => { throw new Error('Version changed') }), ref = createRef<OfficeEditorHandle>()
    render(<DocxFileEditor ref={ref} snapshot={original} name="page.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
    const input = screen.getByLabelText('页眉文字')
    fireEvent.compositionStart(input); fireEvent.change(input, { target: { value: '中文页眉' } })
    await act(async () => { expect(await ref.current!.flush()).toBe(false) }); expect(onEdit).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)
    await act(async () => { expect(await ref.current!.flush()).toBe(false) })
    expect(onEdit).toHaveBeenCalledTimes(1); expect(input).toHaveValue('中文页眉'); expect(screen.getByRole('alert')).toHaveTextContent('Version changed')
  })
})
