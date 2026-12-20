// @vitest-environment node
import { expect, it } from 'vitest'
import { expandOfficeCardReplacement } from '../../src/main/workbench/execution/officeCardScope'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'

it('inherits the first selected Word character at a run boundary and leaves caret insertion unchanged', async () => {
  const selected = { text: 'Original.', color: 'A02D24', bold: true }
  const base = await applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
    { type: 'paragraph', runs: [{ text: 'Before. ' }, selected, { text: ' After.' }] },
  ] })
  const start = { paragraph: 0, offset: 8 }, end = { ...start, offset: start.offset + selected.text.length }
  const card = { path: 'sample.docx', bindingVersion: 1, fileVersion: 'office-draft:test',
    selection: { format: 'docx' as const, start, end } }
  const input = expandOfficeCardReplacement(card, { name: 'office.edit', input: { content: 'New.' } })!
  const apply = async (at: typeof start) => {
    const result = await applyOfficeContent(base.bytes, { operation: 'edit', format: 'docx',
      edits: [{ ...input.content.edits[0], end: at }] })
    const doc = inspectOfficeContent(result.bytes, 'docx')
    if (doc.format !== 'docx') throw new Error(doc.format)
    return (doc.paragraphs[0].runs ?? []).filter(run => run.text)
  }
  expect(await apply(end)).toMatchObject([
    { text: 'Before. ' }, { text: 'New.', style: { color: selected.color, bold: true } }, { text: ' After.' },
  ])
  const inserted = await apply(start)
  expect(inserted.map(run => run.text)).toEqual(['Before. ', 'New.', selected.text, ' After.'])
  expect(inserted[1].style?.bold).not.toBe(true)
  expect(inserted[1].style?.color).not.toBe(selected.color)
})
