import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { EditorState, TextSelection } from 'prosemirror-state'
import { afterEach, expect, it, vi } from 'vitest'
import { WordTextControls } from '../../src/renderer/documentFiles/office/WordFormattingControls'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { applyWordCopiedFormat, copyWordFormat } from '../../src/renderer/documentFiles/office/wordFormatClipboard'
import { toWordEditorDocument, wordFormatting, wordParagraphs } from '../../src/renderer/documentFiles/office/wordEditorModel'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

function fixture() {
  const doc = toWordEditorDocument({ format: 'docx', tables: [], paragraphs: [
    { index: 0, text: '样本', editable: true, style: { alignment: 'center', bold: true } },
    { index: 1, text: '前甲乙', editable: true, runs: [
      { text: '前甲', style: { fontSize: 16, highlight: 'red' } }, { text: '乙', style: { fontSize: 18, highlight: 'yellow' } },
    ] },
    { index: 2, text: '丙丁', editable: true },
    { index: 3, text: '下一段', editable: true, style: { alignment: 'right' } },
  ] })
  const state = EditorState.create({ doc })
  return { paragraphs: wordParagraphs(doc), select: (anchor: number, head: number) =>
    state.apply(state.tr.setSelection(TextSelection.create(doc, anchor, head))) }
}

it.each([false, true])('keeps the paragraph reached only at its start out of a format paint (reverse %s)', reverse => {
  const { paragraphs: p, select } = fixture()
  const format = copyWordFormat(select(p[0].from, p[0].to))!
  const from = p[1].from + 1, to = p[3].from
  const edits = applyWordCopiedFormat(reverse ? select(to, from) : select(from, to), format)
  expect(edits).toMatchObject([
    { type: 'paragraphStyle', index: 1, style: { alignment: 'center' } },
    { type: 'textStyle', index: 1, from: 1, to: 3, style: { bold: true } },
    { type: 'paragraphStyle', index: 2, style: { alignment: 'center' } },
    { type: 'textStyle', index: 2, from: 0, to: 2, style: { bold: true } },
  ])
})

it('aligns only covered paragraphs and still formats a caret at the next paragraph start', async () => {
  const snapshot: OfficeDocumentSnapshot = {
    binding: { path: 'C:/align.docx', bindingVersion: 1, fileVersion: 'original' }, bytes: new Uint8Array(),
    history: { undoDepth: 0, redoDepth: 0, entries: [] },
    inspection: { format: 'docx', tables: [], paragraphs: ['甲段', '乙段', '丙段'].map((text, index) => ({ index, text, editable: true })) },
  }
  const create = wordKernel.createWordEditor, onEdit = vi.fn(async () => snapshot)
  let editor!: ReturnType<typeof create>
  vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    editor = create(...args)
    editor.view.setProps({ handleScrollToSelection: () => true })
    return editor
  })
  render(<DocxFileEditor name="align.docx" snapshot={snapshot} onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  const { view } = editor, p = wordParagraphs(view.state.doc)
  const align = async (anchor: number, head: number) => {
    act(() => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, anchor, head))) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '居中' })) })
  }
  await align(p[2].from, p[0].from + 1)
  expect(onEdit).toHaveBeenLastCalledWith(snapshot.binding, { format: 'docx', edits: [
    { type: 'paragraphStyle', index: 0, style: { alignment: 'center' } },
    { type: 'paragraphStyle', index: 1, style: { alignment: 'center' } },
  ] })
  await align(p[2].from, p[2].from)
  expect(onEdit).toHaveBeenLastCalledWith(snapshot.binding, { format: 'docx', edits: [
    { type: 'paragraphStyle', index: 2, style: { alignment: 'center' } },
  ] })
})

it('applies an explicitly entered 11pt to a mixed size selection without formatting on focus alone', () => {
  const { paragraphs: p, select } = fixture(), onApply = vi.fn()
  render(<WordTextControls style={wordFormatting(select(p[1].to, p[1].from))} disabled={false} onApply={onApply} />)
  const input = screen.getByLabelText('字号（磅）')
  fireEvent.focus(input)
  fireEvent.blur(input)
  expect(onApply).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '1' } })
  fireEvent.change(input, { target: { value: '11' } })
  fireEvent.blur(input)
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ fontSize: 11 })
})

it.each([['imported', 1], ['mixed', 3]] as const)('can clear %s highlights directly', (_, length) => {
  const { paragraphs: p, select } = fixture(), onApply = vi.fn()
  render(<WordTextControls style={wordFormatting(select(p[1].from, p[1].from + length))} disabled={false} onApply={onApply} />)
  const highlight = screen.getByLabelText('文字高亮')
  expect(highlight).toHaveValue(length === 1 ? 'red' : '')
  fireEvent.change(highlight, { target: { value: 'none' } })
  expect(onApply).toHaveBeenCalledExactlyOnceWith({ highlight: 'none' })
})
