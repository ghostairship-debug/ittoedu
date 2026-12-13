// @vitest-environment node
import { BorderStyle, Document, Packer, Paragraph, Table, TableCell, TableRow } from 'docx'
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { toWordEditorDocument } from '../../src/renderer/documentFiles/office/wordEditorModel'

function editorBorders(bytes: Uint8Array) {
  const reopened = inspectOfficeContent(bytes, 'docx')
  if (reopened.format !== 'docx') throw new Error('Expected Word')
  const row = toWordEditorDocument(reopened).firstChild!.firstChild!
  return row.content.content.map(cell => cell.attrs.border)
}

it('reads Word start/end cell borders and updates the original edges when hiding borders', async () => {
  const edge = { style: BorderStyle.SINGLE, color: '336699', size: 12 }
  const logical = { top: edge, start: edge, bottom: edge, end: edge }
  const physical = { top: edge, left: edge, bottom: edge, right: edge }
  const conflicting = { ...physical, start: { ...edge, color: 'FF0000' } }
  const cells = [logical, { ...logical, ...physical }, { start: edge }, { ...physical, start: edge }, { ...physical, end: edge }, physical, conflicting]
    .map(borders => new TableCell({ borders, children: [new Paragraph('内容')] }))
  const table = new Table({ rows: [new TableRow({ children: cells })] })
  const original = await Packer.toBuffer(new Document({ sections: [{ children: [table] }] }))
  const visible = { style: 'single', color: edge.color, width: 1.5 }
  expect(editorBorders(original)).toEqual([visible, visible, null, visible, visible, visible, null])

  const hidden = { style: 'none' as const, color: '65758A', width: 0.75 }
  const { bytes } = await applyOfficeContent(original, { format: 'docx', operation: 'edit', edits: [
    { type: 'tableCellStyle', table: 0, row: 0, column: 0, columnCount: 5, border: hidden },
  ] })
  expect(editorBorders(bytes)).toEqual([hidden, hidden, hidden, hidden, hidden, visible, null])
  const pkg = new OfficePackage(bytes)
  const borders = descendants(pkg.xml(pkg.main()), NS.word, 'tcBorders')
  const edges = borders.map(group => children(group, NS.word, '*'))
  expect(edges.map(group => group.map(node => node.localName))).toEqual([
    ['top', 'start', 'bottom', 'end'],
    ['top', 'start', 'left', 'bottom', 'end', 'right'],
    ['top', 'start', 'bottom', 'end'],
    ['top', 'start', 'left', 'bottom', 'right'],
    ['top', 'left', 'bottom', 'end', 'right'],
    ['top', 'left', 'bottom', 'right'],
    ['top', 'start', 'left', 'bottom', 'right'],
  ])
  for (const node of edges.slice(0, 5).flat()) expect(node.getAttributeNS(NS.word, 'val')).toBe('none')
})
