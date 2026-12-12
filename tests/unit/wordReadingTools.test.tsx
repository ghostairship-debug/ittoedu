import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { EditorState, TextSelection } from 'prosemirror-state'
import { afterEach, expect, it, vi } from 'vitest'
import { DocxFileEditor } from '../../src/renderer/documentFiles/office/DocxFileEditor'
import { toWordEditorDocument, wordParagraphs, wordSelectedParagraphs, type WordInspection } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordFindMatches } from '../../src/renderer/documentFiles/office/wordFindReplace'
import { wordStatistics } from '../../src/renderer/documentFiles/office/wordStatistics'

const fixture: WordInspection = {
  format: 'docx',
  paragraphs: ['İ Foo foo food [x] 😀', '中文正文', 'foo'].map((text, index) => ({ index, text, editable: index !== 2 })),
  tables: [],
}
afterEach(cleanup)

it('finds literal Unicode words using original offsets, highlights without editing, and ignores protected text', () => {
  const editor = EditorState.create({ doc: toWordEditorDocument(fixture) })
  const matches = wordFindMatches(editor, 'foo', false, true)
  expect(matches.map(({ from, to }) => editor.doc.textBetween(from, to))).toEqual(['Foo', 'foo'])
  expect(wordFindMatches(editor, 'foo', true, true)).toHaveLength(1)
  expect(wordFindMatches(editor, '[x]', false)).toHaveLength(1)
  expect(wordFindMatches(editor, '\uDE00', false)).toHaveLength(0)
  expect(wordFindMatches(editor, '😀', false)).toHaveLength(1)
  const { from, to } = wordParagraphs(editor.doc)[1]
  const range = editor.apply(editor.tr.setSelection(TextSelection.create(editor.doc, from, to)))
  expect(wordSelectedParagraphs(range).map(item => item.index)).toEqual([1])
  expect(wordParagraphs(range.doc)).toBe(wordParagraphs(editor.doc))
  expect(wordStatistics(editor.doc)).toEqual({ characters: 22, paragraphs: 3 })
  const changed = range.apply(range.tr.insertText('果铃'))
  expect(wordStatistics(changed.doc)).toEqual({ characters: 20, paragraphs: 3 })
  expect(wordStatistics(editor.doc).characters).toBe(22)
})

it('uses only view decorations for search and clears them on Escape', () => {
  const onEdit = vi.fn()
  const { container } = render(<DocxFileEditor snapshot={{ inspection: fixture, binding: { path: '文稿.docx', fileVersion: 'one', bindingVersion: 1 }, bytes: new Uint8Array(),
    history: { undoDepth: 0, redoDepth: 0, entries: [] } }} name="文稿.docx" onEdit={onEdit} onUndo={vi.fn()} onRedo={vi.fn()} />)
  expect(screen.getByLabelText('正文字符统计')).toHaveTextContent('22 字符 · 3 段')
  fireEvent.click(screen.getByRole('button', { name: '查找替换' }))
  const input = screen.getByLabelText('查找文字')
  fireEvent.change(input, { target: { value: 'foo' } })
  expect(container.querySelectorAll('.office-word-search-hit')).toHaveLength(3)
  fireEvent.click(screen.getByLabelText('全字匹配'))
  expect(container.querySelectorAll('.office-word-search-hit')).toHaveLength(2)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(container.querySelectorAll('.office-word-search-hit')).toHaveLength(0)
  expect(screen.queryByLabelText('查找文字')).toBeNull()
  const editor = container.querySelector('.office-word-prosemirror')!
  fireEvent.keyDown(editor, { key: 'f', ctrlKey: true })
  expect(screen.getByLabelText('查找文字')).toBeVisible()
  editor.addEventListener('keydown', event => event.preventDefault(), { once: true })
  fireEvent.keyDown(editor, { key: 'Escape' })
  expect(screen.queryByLabelText('查找文字')).toBeNull()
  expect(onEdit).not.toHaveBeenCalled()
})
