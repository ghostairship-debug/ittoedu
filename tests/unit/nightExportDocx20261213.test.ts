// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createDocxListCounter } from '../../src/shared/workbench/docxFormatting'
import { independentWordLists, inspectWord } from '../helpers/nativeWordFixture'

it('keeps independent list instances including zero and signed multiline cells through a native DOCX edit', async () => {
  const bytes = independentWordLists()
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit',
    edits: [{ type: 'tableCell', table: 0, row: 0, column: 0, text: '金额' }] })
  const reopened = inspectWord(saved.bytes)
  const counter = createDocxListCounter()
  expect(reopened.paragraphs.flatMap(p => p.numbering
    ? [[p.numbering.numId, counter(p.numbering, p.style?.list === 'decimal'), p.text]] : []))
    .toEqual([['1', 7, '第七题'], ['1', 8, '第八题'], ['2', 1, '重新开始'], ['3', 0, '从零计数']])
  const pkg = new OfficePackage(saved.bytes)
  const numbers = descendants(pkg.xml('word/numbering.xml'), NS.word, 'startOverride')
  expect(numbers.map(value => value.getAttributeNS(NS.word, 'val'))).toEqual(['7', '1', '0'])
  expect(reopened.tables[0]).toEqual([['金额'], ['0\n-2.50']])
})

it('writes the selected emoji and digit colors across a Windows newline without coloring adjacent characters', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '🙂x\r\n第2行' }] })
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: [
    { type: 'textStyle', index: 0, from: 0, to: '🙂'.length, style: { color: 'ff0000' } },
    { type: 'textStyle', index: 1, from: 1, to: 2, style: { color: '00aa00' } },
  ] })
  expect(inspectWord(saved.bytes).paragraphs.map(p => p.text)).toEqual(['🙂x', '第2行'])
  const pkg = new OfficePackage(saved.bytes)
  const runs = descendants(pkg.xml(pkg.main()), NS.word, 'r')
  const wordsIn = (color: string) => runs.filter(run => descendants(run, NS.word, 'color')[0]?.getAttributeNS(NS.word, 'val')?.toLowerCase() === color).map(run => run.textContent)
  expect(wordsIn('ff0000')).toEqual(['🙂'])
  expect(wordsIn('00aa00')).toEqual(['2'])
})
