// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import PptxGenJS from 'pptxgenjs'
import { openEditor } from '@web-ppt/editor'
import { queryTableGrid } from '@web-ppt/edit-core'
import { serializeEditDoc } from '@web-ppt/edit-core/save'
import { PptxTableTools } from '../../src/renderer/documentFiles/office/PptxTableTools'
import { editPptxTable, formatPptxTable, queryPptxTableSelection } from '../../src/renderer/documentFiles/office/pptxCanvasCommands'

afterEach(cleanup)

it.each(['table', 'cells'])('applies white directly to mixed %s including a merged cell and preserves the rest on save', async scope => {
  const ppt = new PptxGenJS()
  const cell = (text: string, color: string) => ({ text, options: { fill: { color } } })
  ppt.addSlide().addTable([
    [cell('第一项', 'A13333'), cell('', 'A13333'), cell('保留', '56789A')],
    [cell('第二项', '3377CC'), cell('原文', '335577'), cell('第三项', '555555')],
  ], { x: 1, y: 1, w: 6, h: 2 })
  const bytes = await ppt.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('PPT fixture expected')
  const session = await openEditor(bytes, { historyLimit: 0 })
  try {
    const editor = session.editor, slide = editor.doc.slideOrder[0], id = editor.doc.slides[slide].children[0]
    const original = editor.effectiveElement(id)
    if (original.kind !== 'table') throw new Error('table expected')
    editor.select({ kind: 'table', id, cells: [{ r: 0, c: 0 }, { r: 0, c: 1 }] })
    editPptxTable(editor, slide, 'merge')
    if (scope === 'table') editor.select({ kind: 'elements', ids: [id], enteredGroup: null })
    else editor.select({ kind: 'table', id, cells: [{ r: 0, c: 1 }, { r: 1, c: 0 }] })
    const selection = queryPptxTableSelection(editor, slide)!
    expect(selection.fill).toBeNull()
    const tools = render(<PptxTableTools selection={selection} onFormat={format => formatPptxTable(editor, slide, format)} />)
    fireEvent.click(tools.getByRole('button', { name: '白色填充' }))
    expect(queryPptxTableSelection(editor, slide)!.fill).not.toBeNull()
    const saved = await serializeEditDoc(editor.doc)
    const next = await openEditor(saved.bytes, { historyLimit: 0 })
    try {
      const tableId = next.editor.doc.slides[next.editor.doc.slideOrder[0]].children[0]
      const table = next.editor.effectiveElement(tableId)
      if (table.kind !== 'table') throw new Error('saved table expected')
      expect(queryTableGrid(next.editor.doc, tableId).merges).toHaveLength(1)
      for (const row of table.rows) expect(row.cells[0].fill).toMatchObject({ type: 'solid', color: 'rgb(255,255,255)' })
      if (scope === 'cells') {
        expect(table.rows[0].cells[2]).toEqual(original.rows[0].cells[2])
        expect(table.rows[1].cells[1]).toEqual(original.rows[1].cells[1])
      } else {
        expect(table.rows[1].cells[2].fill).toMatchObject({ type: 'solid', color: 'rgb(255,255,255)' })
        expect(table.rows[1].cells[2].text).toEqual(original.rows[1].cells[2].text)
      }
    } finally { next.dispose() }
  } finally { session.dispose() }
})
