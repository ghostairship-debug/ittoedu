import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'

async function editAndReopen(deck: PptxGenJS, text: string, paragraph?: number) {
  const bytes = await deck.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected PPTX bytes')
  const { part, partVersion, shapes } = inspectPptx(new OfficePackage(bytes)).slides[0]
  const saved = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 0, part, partVersion, shapeId: shapes[0].shapeId, paragraph, text },
  ] })
  return { reopened: new OfficePackage(saved.bytes), part }
}

it.each([
  { scope: 'whole shape', paragraph: undefined, prefix: '前往', label: '下一页', detail: '更新说明' },
  { scope: 'one paragraph', paragraph: 0, prefix: '前往', label: '第 2 页', detail: '查看说明' },
  { scope: 'both sides of the jump', paragraph: undefined, prefix: '请转到', label: '下一页', detail: '核对答案' },
])('keeps the slide jump and soft break when editing $scope', async ({ paragraph, prefix, label, detail }) => {
  const deck = new PptxGenJS()
  deck.addSlide().addText([
    { text: '前往' },
    { text: '下一页', options: { hyperlink: { slide: 2 }, bold: true } },
    { text: '查看说明', options: { italic: true } },
    { text: '补充信息', options: { softBreakBefore: true } },
  ], { x: 1, y: 1, w: 6, h: 2 })
  deck.addSlide()
  const text = `${prefix}${label}${detail}\n补充信息`
  const { reopened, part } = await editAndReopen(deck, text, paragraph)
  const shape = inspectPptx(reopened).slides[0].shapes[0]
  expect(shape.runs[0]).toMatchObject([
    { text: prefix }, { text: label, style: { bold: true } },
    { text: detail, style: { italic: true } }, { text: '补充信息' },
  ])
  expect(shape.paragraphs).toEqual([text])
  const runs = descendants(reopened.xml(part), NS.drawing, 'r')
  const jumps = descendants(reopened.xml(part), NS.drawing, 'hlinkClick')
  expect(jumps).toHaveLength(1)
  expect(jumps[0].parentNode?.parentNode).toBe(runs[1])
  expect(reopened.relationships(part).get(jumps[0].getAttributeNS(NS.officeRelationship, 'id')!)).toBe('ppt/slides/slide2.xml')
})

it('keeps the second jump when the first identically labelled jump is deleted', async () => {
  const deck = new PptxGenJS()
  deck.addSlide().addText([
    { text: '题一' }, { text: '查看', options: { hyperlink: { slide: 2 } } },
    { text: '，题二' }, { text: '查看', options: { hyperlink: { slide: 3 } } }, { text: '。' },
  ], { x: 1, y: 1, w: 6, h: 2 })
  deck.addSlide()
  deck.addSlide()
  const { reopened, part } = await editAndReopen(deck, '题一，题二查看。')
  const runs = descendants(reopened.xml(part), NS.drawing, 'r')
  const links = runs.filter(run => textOf(run, NS.drawing)).flatMap(run =>
    descendants(run, NS.drawing, 'hlinkClick').map(link => ({
      label: textOf(run, NS.drawing),
      target: reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
    })))
  expect(links).toEqual([{ label: '查看', target: 'ppt/slides/slide3.xml' }])
})
