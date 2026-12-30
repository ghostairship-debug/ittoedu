// @vitest-environment node
import PptxGenJS from 'pptxgenjs'
import { strFromU8, strToU8 } from 'fflate'
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, OfficePackage, textOf } from '../../src/main/workbench/office/officePackage'
import { inspectPptx } from '../../src/main/workbench/office/pptxContent'

type Row = [text: string, slide?: number]

async function reorder(rows: Row[], lines: string[], softBefore: number[] = []) {
  const deck = new PptxGenJS()
  deck.addSlide().addText(rows.map(([text, slide], i) => ({
    text: text.replaceAll('\n', '[br]'),
    options: { breakLine: i < rows.length - 1, ...(slide && { hyperlink: { slide }, bold: slide === 2 }) },
  })), { x: 1, y: 1, w: 7, h: 5 })
  for (const title of ['Phonics', 'Reading', 'Schedule']) deck.addSlide().addText(title, { x: 1, y: 1, w: 7, h: 5 })
  const bytes = await deck.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected PPTX bytes')
  const source = new OfficePackage(bytes)
  if (rows.some(([text]) => text.includes('\n'))) {
    // PptxGenJS normally emits separate paragraphs for newlines.
    const slide = 'ppt/slides/slide1.xml'
    source.setBinary(slide, strToU8(strFromU8(source.parts[slide]).replaceAll('[br]', '</a:t></a:r><a:br/><a:r><a:t>')))
  }
  if (softBefore.length) {
    // Keep each input line's real hyperlink and styling, with Shift+Enter between lines.
    const part = 'ppt/slides/slide1.xml', xml = source.xml(part)
    const paragraphs = descendants(xml, NS.drawing, 'p')
    let owner = paragraphs[0]
    for (const [i, paragraph] of paragraphs.entries()) {
      if (!softBefore.includes(i)) {
        owner = paragraph
        const props = children(owner, NS.drawing, 'pPr')[0] ?? owner.insertBefore(xml.createElementNS(NS.drawing, 'a:pPr'), owner.firstChild)
        props.setAttribute('lvl', String(i))
        continue
      }
      const end = children(owner, NS.drawing, 'endParaRPr')[0] ?? null
      owner.insertBefore(xml.createElementNS(NS.drawing, 'a:br'), end)
      for (const run of children(paragraph, NS.drawing, 'r')) owner.insertBefore(run, end)
      paragraph.parentNode!.removeChild(paragraph)
    }
    source.write(part)
  }
  const input = source.save()
  const { part, partVersion, shapes } = inspectPptx(source).slides[0]
  const saved = await applyOfficeContent(input, { format: 'pptx', operation: 'edit', edits: [
    { type: 'text', slide: 0, part, partVersion, shapeId: shapes[0].shapeId, text: lines.join('\n') },
  ] })
  const pkg = new OfficePackage(saved.bytes)
  const shape = inspectPptx(pkg).slides[0].shapes[0]
  expect(shape.paragraphs).toEqual(lines)
  const links = descendants(pkg.xml(part), NS.drawing, 'hlinkClick').map(link => [
    textOf(link.parentNode!.parentNode as Element, NS.drawing),
    pkg.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
  ])
  const levels = descendants(pkg.xml(part), NS.drawing, 'p').map(p => children(p, NS.drawing, 'pPr')[0]?.getAttribute('lvl'))
  return { shape, links, levels }
}

it('moves styled links with their lines inside a single paragraph', async () => {
  const { shape, links } = await reorder([['Phonics', 2], ['Reading', 3]], ['Reading\nPhonics'], [1])
  expect(links).toEqual([['Reading', 'ppt/slides/slide3.xml'], ['Phonics', 'ppt/slides/slide2.xml']])
  expect(shape.runs[0].at(-1)!.style.bold).toBe(true)
})

it('moves all four jumps across soft and paragraph breaks even when intact paragraphs also move', async () => {
  const { links } = await reorder([
    ['Phonics', 2], ['Reading', 3], ['Writing', 4], ['Home', 1],
  ], ['Reading\nHome', 'Writing', 'Phonics'], [1])
  expect(links).toEqual([
    ['Reading', 'ppt/slides/slide3.xml'], ['Home', 'ppt/slides/slide1.xml'],
    ['Writing', 'ppt/slides/slide4.xml'], ['Phonics', 'ppt/slides/slide2.xml'],
  ])
})

it('keeps repeated jumps with their lessons when the footer is reordered too', async () => {
  const { links } = await reorder([
    ['Course'], ['Phonics'], ['Answers', 2], ['Reading'], ['Answers', 3], ['Warmup'], ['Recap'],
  ], ['Course\nReading', 'Answers', 'Phonics', 'Answers', 'Recap', 'Warmup'], [1])
  expect(links).toEqual([['Answers', 'ppt/slides/slide3.xml'], ['Answers', 'ppt/slides/slide2.xml']])
})

it('moves an intact jump with a renamed sibling across a soft break', async () => {
  const { links } = await reorder([['Phonics', 2], ['Reading', 3]], ['Reading\nPhonics I'], [1])
  expect(links).toEqual([['Reading', 'ppt/slides/slide3.xml'], ['Phonics I', 'ppt/slides/slide2.xml']])
})

it.each([
  { title: true, linked: true },
  { title: false, linked: false },
])('keeps whole lesson paragraphs when a different paragraph reorders soft lines (%s)', async ({ title, linked }) => {
  const intro: Row[] = title ? [['Answers']] : []
  const { shape, links, levels } = await reorder([
    ...intro, ['Phonics'], ['Answers', 2], ['Reading'], ['Answers', linked ? 3 : undefined], ['Warmup'], ['Recap'],
  ], [...(title ? ['Answers'] : []), 'Reading\nAnswers', 'Phonics\nAnswers', 'Recap\nWarmup'],
  [1, 3, 5].map(i => i + intro.length))
  expect(shape.paragraphs).toEqual([...(title ? ['Answers'] : []), 'Reading\nAnswers', 'Phonics\nAnswers', 'Recap\nWarmup'])
  expect(shape.runs[intro.length + 1].at(-1)?.style.bold).toBe(true)
  expect(levels.slice(intro.length)).toEqual([2, 0, 4].map(i => String(i + intro.length)))
  expect(links).toEqual([...(linked ? [['Answers', 'ppt/slides/slide3.xml']] : []), ['Answers', 'ppt/slides/slide2.xml']])
})

it('moves a linked and an unlinked answer with their lessons inside a single paragraph', async () => {
  const { shape, links } = await reorder([
    ['Phonics'], ['Answers', 2], ['Reading'], ['Answers'],
  ], ['Reading\nAnswers\nPhonics\nAnswers'], [1, 2, 3])
  expect(links).toEqual([['Answers', 'ppt/slides/slide2.xml']])
  expect(shape.runs[0].at(-1)?.style.bold).toBe(true)
})

it('can rename the menu while reordering its soft lines, including a jump to the current slide', async () => {
  const { shape, links } = await reorder([
    ['Menu'], ['Home', 1], ['Reading', 3],
  ], ['Reading menu\nReading\nHome'], [1, 2])
  expect(shape.paragraphs).toEqual(['Reading menu\nReading\nHome'])
  expect(links).toEqual([['Reading', 'ppt/slides/slide3.xml'], ['Home', 'ppt/slides/slide1.xml']])
})

it.each([
  { softBefore: [1, 2, 3, 4], expected: ['Course\nReading\nAnswers\nPhonics\nAnswers'] },
  { softBefore: [1], expected: ['Course\nReading', 'Answers', 'Phonics', 'Answers'] },
])('keeps answer jumps with their questions across soft breaks at $softBefore', async ({ softBefore, expected }) => {
  const { links } = await reorder([
    ['Course'], ['Phonics'], ['Answers', 2], ['Reading'], ['Answers', 3],
  ], expected, softBefore)
  expect(links).toEqual([['Answers', 'ppt/slides/slide3.xml'], ['Answers', 'ppt/slides/slide2.xml']])
})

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
  { change: 'a fixed menu heading', intro: ['Course map'], footer: [], prefix: '' },
  { change: 'an unrelated soft break', intro: [], footer: ['Note\nFooter'], prefix: '' },
  { change: 'multi-line titles sharing their first line', intro: [], footer: [], prefix: 'Lesson\n' },
])('keeps answer destinations when swapping lessons with $change', async ({ intro, footer, prefix }) => {
  const plain = (text: string): Row => [text]
  const first = prefix + 'Phonics', second = prefix + 'Reading'
  const { links } = await reorder([
    ...intro.map(plain), [first], ['Answers', 2], [second], ['Answers', 3], ...footer.map(plain),
  ], [...intro, second, 'Answers', first, 'Answers', ...footer])
  expect(links).toEqual([['Answers', 'ppt/slides/slide3.xml'], ['Answers', 'ppt/slides/slide2.xml']])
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
