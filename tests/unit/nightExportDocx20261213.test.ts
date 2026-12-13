// @vitest-environment node
import { expect, it } from 'vitest'
import { importFlowDocument } from '../../src/main/workbench/office/flowDocumentImport'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { buildFlowDocx, buildFlowDocxFromPlan } from '../../src/renderer/export/course/flowDocx'
import { buildFlowPrintPlan } from '../../src/renderer/export/course/flowPrintPlan'
import { buildFlowDocxFromPlan as assemble } from '../../src/renderer/export/docxAssembly'
import { plainDocumentText } from '../../src/shared/document/content'
import type { PublishedFlowSurface } from '../../src/shared/publishedCourseTypes'

const text = (value: string) => ({ inlines: [{ type: 'text' as const, text: value }] })
const surface: PublishedFlowSurface = {
  id: 'lesson', type: 'flow', title: '练习', layout: { readingWidth: 760, wideContentWidth: 960 }, surfaceLayerItems: [],
  blocks: [
    { id: 'a', type: 'list', ordered: true, start: 7, items: [{ id: 'a1', content: text('第七题') }, { id: 'a2', content: text('第八题') }] },
    { id: 'b', type: 'list', ordered: true, items: [{ id: 'b1', content: text('重新开始') }] },
    { id: 't', type: 'table', columns: [{ id: 'n', header: text('数值') }], rows: [{ id: 'r', cells: { n: text('0\r\n-2.50') } }] },
    { id: 'c', type: 'list', ordered: true, start: 0, items: [{ id: 'c1', content: text('从零计数') }] },
  ],
}

it.each([
  ['published Flow', () => buildFlowDocx(surface)],
  ['print plan', () => buildFlowDocxFromPlan(buildFlowPrintPlan(surface))],
  ['document assembly', () => assemble(buildFlowPrintPlan(surface))],
] as const)('%s keeps independent list starts, including zero, through DOCX reopen', async (_, build) => {
  const { bytes } = build()
  const reopened = await importFlowDocument('练习.docx', bytes)
  expect(reopened.blocks.flatMap(block => block.type === 'list'
    ? [{ start: block.start ?? 1, items: block.items.map(item => plainDocumentText(item.content)) }] : []))
    .toEqual([{ start: 7, items: ['第七题', '第八题'] }, { start: 1, items: ['重新开始'] }, { start: 0, items: ['从零计数'] }])
  const pkg = new OfficePackage(bytes)
  const numbers = descendants(pkg.xml('word/numbering.xml'), NS.word, 'startOverride')
  expect(numbers.map(value => value.getAttributeNS(NS.word, 'val'))).toEqual(['7', '1', '0'])
  const table = reopened.blocks.find(block => block.type === 'table')!
  expect(plainDocumentText(table.rows[0].cells[table.columns[0].id])).toBe('0\n-2.50')
})

it('uses text-box character positions across line breaks and supplementary characters', () => {
  const { bytes } = buildFlowDocx({ ...surface, surfaceLayerItems: [{
    bodyPlane: 'overlay', visibility: { mode: 'all', locationIds: [] },
    item: {
      layerItemId: 'note', kind: 'native', visible: true, order: 1, rotation: 0, opacity: 1, hitPolicy: 'auto',
      playbackInitialVisibility: 'inherit', frame: { mode: 'absolute', x: 30, y: 50, width: 240, height: 90 },
      content: { nativeType: 'text', data: {
        text: '🙂x\r\n第2行',
        runs: [{ start: 0, end: 1, style: { color: '#ff0000' } }, { start: 5, end: 6, style: { color: '#00aa00' } }],
        style: {
          fontFamily: 'Microsoft YaHei', fontSize: 16, color: '#000000', bold: false, italic: false, underline: false,
          strike: false, emphasis: false, highlightColor: null, align: 'center', verticalAlign: 'middle', writingMode: 'horizontal',
          lineSpacing: 1.5, letterSpacing: 0, padding: 8, overflow: 'auto-height', backgroundColor: '#ffffff', backgroundOpacity: 1, cornerRadius: 0,
        },
      } },
    },
  }] })
  const pkg = new OfficePackage(bytes), box = descendants(pkg.xml(pkg.main()), NS.word, 'txbxContent')[0]!
  const runs = descendants(box, NS.word, 'r')
  const wordsIn = (color: string) => runs.filter(run => descendants(run, NS.word, 'color')[0]?.getAttributeNS(NS.word, 'val')?.toLowerCase() === color).map(run => run.textContent)
  expect(wordsIn('ff0000')).toEqual(['🙂'])
  expect(wordsIn('00aa00')).toEqual(['2'])
})
