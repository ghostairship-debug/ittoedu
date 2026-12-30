// @vitest-environment node
import PptxGenJS from 'pptxgenjs'
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'

type Row = [text: string, slide?: number]

async function reorder(rows: Row[], lines: string[]) {
  const deck = new PptxGenJS()
  deck.addSlide().addText(rows.map(([text, slide], i) => ({
    text, options: { breakLine: i < rows.length - 1, ...(slide && { hyperlink: { slide }, bold: slide === 2 }) },
  })), { x: 1, y: 1, w: 7, h: 5 })
  for (const title of ['Phonics', 'Reading', 'Schedule']) deck.addSlide().addText(title, { x: 1, y: 1, w: 7, h: 5 })
  const bytes = await deck.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected PPTX bytes')
  const { part, partVersion, shapes } = inspectPptx(new OfficePackage(bytes)).slides[0]
  const saved = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 0, part, partVersion, shapeId: shapes[0].shapeId, text: lines.join('\n') },
  ] })
  const pkg = new OfficePackage(saved.bytes)
  const shape = inspectPptx(pkg).slides[0].shapes[0]
  expect(shape.paragraphs).toEqual(lines)
  const links = descendants(pkg.xml(part), NS.drawing, 'hlinkClick').map(link => [
    textOf(link.parentNode!.parentNode as Element, NS.drawing),
    pkg.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
  ])
  return { shape, links }
}

it('keeps each lesson jump on its own title when it crosses repeated schedule links', async () => {
  const { shape, links } = await reorder(
    [['Phonics', 2], ['Schedule', 4], ['Reading', 3], ['Schedule', 4], ['Closing']],
    ['Warm-up', 'Schedule', 'Phonics', 'Schedule', 'Reading'],
  )
  expect(links).toEqual([
    ['Schedule', 'ppt/slides/slide4.xml'], ['Phonics', 'ppt/slides/slide2.xml'],
    ['Schedule', 'ppt/slides/slide4.xml'], ['Reading', 'ppt/slides/slide3.xml'],
  ])
  expect(shape.runs[2][0].style.bold).toBe(true)
})

it.each([
  { change: 'an extra introduction', intro: ['Prompt'], detail: [] },
  { change: 'a recurring duration', intro: [], detail: ['10 min'] },
])('keeps each answer with its lesson when swapping sections with $change', async ({ intro, detail }) => {
  const lesson = (title: string, slide: number): Row[] => [
    [title], ...detail.map((text): Row => [text]), ['Answers', slide],
  ]
  const { shape, links } = await reorder([...lesson('Phonics', 2), ...lesson('Reading', 3)],
    [...intro, 'Reading', ...detail, 'Answers', 'Phonics', ...detail, 'Answers'])
  expect(links).toEqual([['Answers', 'ppt/slides/slide3.xml'], ['Answers', 'ppt/slides/slide2.xml']])
  expect(shape.runs.at(-1)![0].style.bold).toBe(true)
})

it.each([
  { change: 'only rooms', first: ['Room 2', 'Phonics', '10 min'], second: ['Room 1', 'Reading', '15 min'], slides: [2, 3] },
  { change: 'only durations', first: ['Room 1', 'Phonics', '15 min'], second: ['Room 2', 'Reading', '10 min'], slides: [2, 3] },
  { change: 'whole lessons with subtitles', first: ['Room 2', 'Reading', '15 min'], second: ['Room 1', 'Phonics', '10 min'], slides: [3, 2] },
])('keeps the right targets when changing $change', async ({ first, second, slides }) => {
  const { links } = await reorder([
    ['Room 1'], ['Phonics'], ['10 min'], ['Answers', 2],
    ['Room 2'], ['Reading'], ['15 min'], ['Answers', 3],
  ], [...first, 'Answers', ...second, 'Answers'])
  expect(links).toEqual(slides.map(slide => ['Answers', `ppt/slides/slide${slide}.xml`]))
})
