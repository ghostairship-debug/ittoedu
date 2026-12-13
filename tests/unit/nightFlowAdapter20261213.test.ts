// @vitest-environment node
import { EditorState } from 'prosemirror-state'
import { expect, it } from 'vitest'
import { fromEditorBlock, fromEditorDocument, toEditorDocument } from '../../src/renderer/document/documentAdapter'
import type { DocumentBlock, FlowTextContent } from '../../src/shared/document/content'

const text = (value: string): FlowTextContent => ({ inlines: [{ type: 'text', text: value }] })

it.each([true, false])('retains the caption, merged rows and declared column order with headerEnabled=%s', headerEnabled => {
  const table: Extract<DocumentBlock, { type: 'table' }> = {
    type: 'table', id: 'table', caption: text('说明'), headerEnabled,
    columns: [{ id: 'left', header: text('甲') }, { id: 'right', header: text('乙') }],
    rows: [
      { id: 'r1', cells: { right: { inlines: [] }, left: text('合并') } },
      { id: 'r2', cells: { right: { inlines: [] }, left: { inlines: [] } } },
      { id: 'r3', cells: { right: text('右'), left: text('左') } },
    ],
    merges: [{ rowIds: ['r1', 'r2'], columnIds: ['left', 'right'] }],
  }
  const doc = toEditorDocument({ blocks: [table] })
  const grid = doc.child(0).child(1), first = headerEnabled ? 1 : 0
  expect(doc.child(0).child(0).textContent).toBe('说明')
  if (headerEnabled) expect(grid.child(0).firstChild?.type.name).toBe('table_header')
  expect(grid.child(first).child(0).attrs).toMatchObject({ rowspan: 2, colspan: 2 })
  expect(grid.child(first + 1).childCount).toBe(0)
  expect(grid.child(first + 2).textContent).toBe('左右')
  expect(fromEditorBlock(doc.child(0))).toEqual(table)

  let pos = -1
  doc.descendants((node, offset) => { if (node.attrs.key === 'cell:["r3","right"]') pos = offset + 1 })
  const edited = EditorState.create({ doc }).tr.insertText('新', pos).doc
  const expected = structuredClone(table)
  expected.rows[2].cells.right = text('新右')
  expect(fromEditorDocument(edited)).toEqual({ blocks: [expected] })
})
