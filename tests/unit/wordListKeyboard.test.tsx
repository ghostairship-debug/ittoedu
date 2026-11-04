import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { XMLSerializer } from '@xmldom/xmldom'
import { TextSelection } from 'prosemirror-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { wordParagraphs, type WordEdit, type WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'
import type { OfficeDocumentSnapshot } from '../../src/shared/workbench/officeDocument'

const editors: Array<ReturnType<typeof wordKernel.createWordEditor>> = []
afterEach(() => { cleanup(); editors.splice(0).forEach(editor => { if (!editor.view.isDestroyed) editor.destroy() }); document.body.replaceChildren(); vi.restoreAllMocks() })
function inspection(text = '第一项', level = 0): WordInspection {
  return { format: 'docx', tables: [], paragraphs: [{ index: 0, text, style: { list: 'decimal', listLevel: level, alignment: 'right', lineSpacing: 1.5 }, runs: text ? [{ text, style: { bold: true } }] : [], editable: true, structureEditable: true }] }
}
function fixture(value = inspection()) {
  const host = document.createElement('div'); document.body.appendChild(host)
  const options = { changed: vi.fn<(edits: WordEdit[]) => void>(), selection: vi.fn(), composition: vi.fn(), error: vi.fn(), stage: vi.fn(), save: vi.fn(), history: vi.fn() }
  const editor = wordKernel.createWordEditor(host, value, options)
  editor.view.setProps({ handleScrollToSelection: () => true }); editors.push(editor); editor.focusParagraph(0)
  return { host, editor, ...options }
}
function key(editor: ReturnType<typeof wordKernel.createWordEditor>, name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event); return event
}
describe('Word list keyboard through the existing PM edit queue', () => {
  it('changes only the current level, retains the selection and routes history to the shared owner', async () => {
    const f = fixture(), view = f.editor.view, paragraph = wordParagraphs(view.state.doc)[0]
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, paragraph.from, paragraph.to)))
    const selection = view.state.selection.toJSON(), marks = view.state.doc.firstChild!.firstChild!.marks
    expect(key(f.editor, 'Tab').defaultPrevented).toBe(true); await Promise.resolve()
    expect(f.changed).toHaveBeenCalledExactlyOnceWith([{ type: 'paragraphStyle', index: 0, style: { listLevel: 1 } }]); expect(f.stage).toHaveBeenCalledTimes(1)
    expect(view.state.selection.toJSON()).toEqual(selection); expect(view.state.doc.textContent).toBe('第一项'); expect(view.state.doc.firstChild!.firstChild!.marks).toEqual(marks)
    expect(view.state.doc.firstChild!.attrs.style).toEqual({ list: 'decimal', listLevel: 1, alignment: 'right', lineSpacing: 1.5 })
    key(f.editor, 'Tab', { shiftKey: true }); await Promise.resolve()
    expect(f.changed).toHaveBeenLastCalledWith([{ type: 'paragraphStyle', index: 0, style: { listLevel: 0 } }]); expect(f.stage).toHaveBeenCalledTimes(2)
    key(f.editor, 'z', { ctrlKey: true }); expect(f.history).toHaveBeenCalledExactlyOnceWith(false)
    expect(view.state.doc.firstChild!.attrs.style.listLevel).toBe(0)
  })

  it('keeps level boundaries and ordinary paragraphs as no-write operations', async () => {
    const first = fixture(inspection('顶级项', 0)), last = fixture(inspection('最深项', 8))
    expect(key(first.editor, 'Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(key(last.editor, 'Tab').defaultPrevented).toBe(true)
    const ordinary = inspection('普通正文'); ordinary.paragraphs[0].style = {}
    const plain = fixture(ordinary)
    expect(key(plain.editor, 'Tab').defaultPrevented).toBe(false)
    await Promise.resolve()
    for (const f of [first, last, plain]) { expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled(); expect(f.error).not.toHaveBeenCalled() }
  })

  it('exits an empty list item once without inserting another paragraph', async () => {
    const f = fixture(inspection('', 3)), view = f.editor.view
    expect(key(f.editor, 'Enter').defaultPrevented).toBe(true); await Promise.resolve()
    expect(view.state.doc.childCount).toBe(1); expect(view.state.doc.textContent).toBe('')
    expect(view.state.doc.firstChild!.attrs.style).toEqual({ list: 'none', listLevel: 0, alignment: 'right', lineSpacing: 1.5 })
    expect(f.changed).toHaveBeenCalledExactlyOnceWith([{ type: 'paragraphStyle', index: 0, style: { list: 'none', listLevel: 0 } }]); expect(f.stage).toHaveBeenCalledTimes(1)
  })

  it('continues committed Chinese text with one split that inherits original numbering and opaque paragraph properties', async () => {
    let bytes = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '中文已提交' }] })).bytes
    bytes = (await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [{ type: 'paragraphStyle', index: 0, style: { list: 'decimal', listLevel: 2, alignment: 'right' } }] })).bytes
    const original = new OfficePackage(bytes), document = original.xml(original.main()), numbering = original.xml('word/numbering.xml')
    const p = descendants(document, NS.word, 'p')[0], pPr = children(p, NS.word, 'pPr')[0], numId = children(children(pPr, NS.word, 'numPr')[0], NS.word, 'numId')[0]
    const num = children(numbering.documentElement, NS.word, 'num').find(node => node.getAttributeNS(NS.word, 'numId') === numId.getAttributeNS(NS.word, 'val'))!
    const abstractId = children(num, NS.word, 'abstractNumId')[0].getAttributeNS(NS.word, 'val')
    const abstract = children(numbering.documentElement, NS.word, 'abstractNum').find(node => node.getAttributeNS(NS.word, 'abstractNumId') === abstractId)!
    numId.setAttributeNS(NS.word, 'w:val', '42'); num.setAttributeNS(NS.word, 'w:numId', '42')
    children(abstract, NS.word, 'name')[0].setAttributeNS(NS.word, 'w:val', 'Original custom numbering')
    pPr.appendChild(document.createElementNS(NS.word, 'w:contextualSpacing')); original.write(original.main()); original.write('word/numbering.xml'); bytes = original.save()
    const value = inspectOfficeContent(bytes, 'docx'); if (value.format !== 'docx') throw new Error('Expected Word')
    const f = fixture(value); f.editor.focusParagraph(0, '中文已提交'.length)
    key(f.editor, 'Enter'); await Promise.resolve()
    expect(f.error).not.toHaveBeenCalled(); expect(f.changed).toHaveBeenCalledTimes(1); expect(f.stage).toHaveBeenCalledTimes(1)
    expect(wordParagraphs(f.editor.view.state.doc).map(paragraph => [paragraph.node.textContent, paragraph.node.attrs.style.list, paragraph.node.attrs.style.listLevel])).toEqual([['中文已提交', 'decimal', 2], ['', 'decimal', 2]])
    const edits = f.changed.mock.calls[0][0]
    expect(edits).toEqual([{ type: 'replaceRange', start: { paragraph: 0, offset: 5 }, end: { paragraph: 0, offset: 5 }, paragraphs: [{ runs: [] }, { runs: [] }] }])
    const saved = new OfficePackage((await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })).bytes), serializer = new XMLSerializer()
    expect(Array.from(saved.parts['word/numbering.xml'])).toEqual(Array.from(original.parts['word/numbering.xml']))
    for (const paragraph of descendants(saved.xml(saved.main()), NS.word, 'p')) expect(serializer.serializeToString(children(paragraph, NS.word, 'pPr')[0])).toBe(serializer.serializeToString(pPr))
  })

  it('keeps table Tab navigation ahead of list indentation, including both boundary cells', async () => {
    const value = inspection('A', 2)
    value.paragraphs.push({ ...value.paragraphs[0], index: 1, text: 'B', runs: [{ text: 'B', style: {} }] })
    value.tables = [[['A', 'B']]]; value.body = [{ type: 'table', index: 0, simple: true, rows: [[[0], [1]]], paragraphs: [0, 1] }]
    const f = fixture(value), paragraphs = () => wordParagraphs(f.editor.view.state.doc)
    expect(key(f.editor, 'Tab').defaultPrevented).toBe(true)
    expect(f.editor.view.state.selection.from).toBe(paragraphs()[1].from)
    expect(key(f.editor, 'Tab').defaultPrevented).toBe(false)
    key(f.editor, 'Tab', { shiftKey: true }); expect(f.editor.view.state.selection.from).toBe(paragraphs()[0].from)
    expect(key(f.editor, 'Tab', { shiftKey: true }).defaultPrevented).toBe(false)
    await Promise.resolve(); expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled()
    expect(paragraphs().map(paragraph => paragraph.node.attrs.style.listLevel)).toEqual([2, 2])
  })

  it.each(['Tab', 'Enter'])('leaves %s composition confirmation to the browser without a write or preventDefault', async name => {
    const f = fixture(inspection(''))
    expect(key(f.editor, name, { isComposing: true }).defaultPrevented).toBe(false)
    expect(key(f.editor, name, { keyCode: 229 }).defaultPrevented).toBe(false)
    f.editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(key(f.editor, name).defaultPrevented).toBe(false)
    f.editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await Promise.resolve(); expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled()
  })

  it('refuses protected paragraphs, mixed ranges and edit locks without changing projected content', async () => {
    for (const attribute of ['editable', 'structureEditable'] as const) {
      const value = inspection(''); value.paragraphs[0][attribute] = false
      const f = fixture(value), before = f.editor.view.state.doc
      key(f.editor, 'Tab'); key(f.editor, 'Enter')
      expect(f.editor.view.state.doc).toBe(before); expect(f.error).toHaveBeenCalledWith(expect.stringContaining('受保护'))
      expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled()
    }
    const value = inspection(); value.paragraphs.push({ index: 1, text: '受保护文字', editable: false, structureEditable: false })
    const f = fixture(value), ps = wordParagraphs(f.editor.view.state.doc), before = f.editor.view.state.doc
    f.editor.view.dispatch(f.editor.view.state.tr.setSelection(TextSelection.create(before, ps[0].from, ps[1].to)))
    key(f.editor, 'Tab'); expect(f.error).toHaveBeenCalledWith(expect.stringContaining('同一个列表项'))
    expect(f.editor.view.state.doc).toBe(before); expect(f.changed).not.toHaveBeenCalled()
    f.editor.focusParagraph(0); f.editor.setEditable(false); key(f.editor, 'Tab'); key(f.editor, 'Enter')
    await Promise.resolve(); expect(f.editor.view.state.doc).toBe(before); expect(f.changed).not.toHaveBeenCalled(); expect(f.stage).not.toHaveBeenCalled()
  })

  it('submits pending text and a level change once and retains both after an unknown owner outcome', async () => {
    const originalCreate = wordKernel.createWordEditor; let editor!: ReturnType<typeof originalCreate>
    vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => { editor = originalCreate(...args); editor.view.setProps({ handleScrollToSelection: () => true }); return editor })
    const snapshot: OfficeDocumentSnapshot = { binding: { path: 'C:/list.docx', bindingVersion: 1, fileVersion: 'original' }, bytes: new Uint8Array(), history: { undoDepth: 0, redoDepth: 0, entries: [] }, inspection: inspection('已提交') }
    const onEdit = vi.fn(async () => { throw new Error('结果尚未确认；当前输入保留') }), onDirtyChange = vi.fn(), onUndo = vi.fn(), onRedo = vi.fn()
    render(<DocxFileEditor snapshot={snapshot} name="list.docx" onEdit={onEdit} onUndo={onUndo} onRedo={onRedo} onDirtyChange={onDirtyChange} />)
    act(() => { editor.focusParagraph(0, 3); editor.view.dispatch(editor.view.state.tr.insertText('中文')); fireEvent.keyDown(editor.view.dom, { key: 'Tab' }) })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('结果尚未确认'))
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onEdit.mock.calls[0]).toEqual([snapshot.binding, { format: 'docx', edits: [
      { type: 'replaceRange', start: { paragraph: 0, offset: 3 }, end: { paragraph: 0, offset: 3 }, paragraphs: [{ runs: [{ text: '中文', style: { bold: true, italic: false, underline: false, strike: false } }] }] },
      { type: 'paragraphStyle', index: 0, style: { listLevel: 1 } },
    ] }])
    expect(editor.view.state.doc.textContent).toBe('已提交中文'); expect(editor.view.state.doc.firstChild!.attrs.style.listLevel).toBe(1)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true); expect(screen.getByRole('button', { name: /^保存$/ })).toBeEnabled()
    expect(onUndo).not.toHaveBeenCalled(); expect(onRedo).not.toHaveBeenCalled(); await Promise.resolve(); expect(onEdit).toHaveBeenCalledTimes(1)
  })
})
