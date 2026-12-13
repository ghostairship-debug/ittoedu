// @vitest-environment node
import { EditorState } from 'prosemirror-state'
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { toWordEditorDocument, wordTransactionEdits } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordFindMatches, wordSearchHighlights } from '../../src/renderer/documentFiles/office/wordFindReplace'

it('replaces descending hits in styled text and table cells, then reindexes after a paragraph insertion', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', runs: [{ text: '旧旧', bold: true }, { text: '结尾' }] },
    { type: 'table', rows: [['第一格旧', '旧第二格']] },
    { type: 'paragraph', text: '最后旧' },
  ] })
  const source = inspectOfficeContent(bytes, 'docx')
  if (source.format !== 'docx') throw new Error('Expected Word')
  const state = EditorState.create({ doc: toWordEditorDocument(source) })
  const tr = state.tr
  for (const match of [...wordFindMatches(state, '旧', true)].reverse()) tr.insertText('新稿', match.from, match.to)
  tr.insertText('校对', 1)
  tr.insertText('版', 3)
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
    ...wordTransactionEdits(tr),
    { type: 'insertParagraph', after: 0, text: '补段' },
    { type: 'replaceRange', start: { paragraph: 4, offset: 0 }, end: { paragraph: 4, offset: 2 },
      paragraphs: [{ runs: [{ text: '末段' }] }] },
  ] })
  const reopened = inspectOfficeContent(saved.bytes, 'docx')
  if (reopened.format !== 'docx') throw new Error('Expected Word')
  expect(reopened.paragraphs.map(p => p.text)).toEqual(['校对版新稿新稿结尾', '补段', '第一格新稿', '新稿第二格', '末段新稿'])
  expect(reopened.paragraphs[0].runs?.filter(run => run.style.bold).map(run => run.text).join('')).toContain('新稿新稿')
  expect(reopened.tables[0]).toEqual([['第一格新稿', '新稿第二格']])
})

it('finds and replaces a whole phrase overlapping a rejected partial word', async () => {
  const text = '😀 Chad had had enough.'
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text }, { type: 'paragraph', text: 'I HAD had enough.' },
  ] })
  const inspection = inspectOfficeContent(bytes, 'docx')
  if (inspection.format !== 'docx') throw new Error('Expected Word')
  const state = EditorState.create({ doc: toWordEditorDocument(inspection) })
  const matches = wordFindMatches(state, 'had had', false, true)
  expect(matches.map(({ from, to }) => state.doc.textBetween(from, to))).toEqual(['had had', 'HAD had'])
  const highlights = wordSearchHighlights(state, 'had had', false, true).find()
  expect(highlights.map(({ from, to }) => [from, to])).toEqual(matches.map(({ from, to }) => [from, to]))

  const transaction = state.tr
  for (const match of [...matches].reverse()) transaction.insertText('had', match.from, match.to)
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(transaction) })
  expect(inspectOfficeContent(saved.bytes, 'docx')).toMatchObject({
    paragraphs: [{ text: '😀 Chad had enough.' }, { text: 'I had enough.' }],
  })
})
