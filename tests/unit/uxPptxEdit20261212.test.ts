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
  { type: 'text', text: 'Practice | Reading', slides: [3, 2] },
  { type: 'replacePhrase', text: 'See Reading | Practice today', slides: [2, 3] },
] as const)('keeps each inline jump on just its own label with $type', async ({ type, text, slides }) => {
  const deck = new PptxGenJS()
  deck.addSlide().addText([
    { text: 'Reading', options: { hyperlink: { slide: 2 }, bold: true } },
    { text: ' | ' },
    { text: 'Practice', options: { hyperlink: { slide: 3 }, italic: true } },
  ], { x: 1, y: 1, w: 6, h: 2 })
  deck.addSlide()
  deck.addSlide()
  const bytes = await deck.write({ outputType: 'uint8array' })
  if (!(bytes instanceof Uint8Array)) throw new Error('Expected PPTX bytes')
  const { part, partVersion, shapes } = inspectPptx(new OfficePackage(bytes)).slides[0]
  const target = { slide: 0, part, partVersion, shapeId: shapes[0].shapeId }
  const saved = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    type === 'text' ? { type, ...target, text } : { type, ...target, from: 'Reading | Practice', to: text },
  ] })
  const reopened = new OfficePackage(saved.bytes), shape = inspectPptx(reopened).slides[0].shapes[0]
  expect(shape.text).toBe(text)
  const links = descendants(reopened.xml(part), NS.drawing, 'hlinkClick')
  expect(links.map(link => [
    textOf(link.parentNode!.parentNode as Element, NS.drawing),
    reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
  ])).toEqual(slides.map(slide => [slide === 2 ? 'Reading' : 'Practice', `ppt/slides/slide${slide}.xml`]))
  expect(shape.runs[0].find(run => run.text === 'Reading')?.style.bold).toBe(true)
  expect(shape.runs[0].find(run => run.text === 'Practice')?.style.italic).toBe(true)
})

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

it('keeps the answer jump on its intact paragraph when inserting a prompt and editing the final line', async () => {
  const deck = new PptxGenJS()
  deck.addSlide().addText([
    { text: '练习题', options: { breakLine: true } },
    { text: '查看答案', options: { hyperlink: { slide: 2 }, bold: true, breakLine: true } },
    { text: '讨论时间 3 分钟', options: { italic: true } },
  ], { x: 1, y: 1, w: 7, h: 4 })
  deck.addSlide().addText('答案：B。', { x: 1, y: 1, w: 5, h: 1 })
  const text = '练习题\n请独立作答\n查看答案\n讨论时间 5 分钟'
  const { reopened, part } = await editAndReopen(deck, text)
  const shape = inspectPptx(reopened).slides[0].shapes[0]
  expect(shape.paragraphs).toEqual(text.split('\n'))
  const jumps = descendants(reopened.xml(part), NS.drawing, 'hlinkClick')
  expect(jumps).toHaveLength(1)
  expect(textOf(jumps[0].parentNode!.parentNode as Element, NS.drawing)).toBe('查看答案')
  expect(reopened.relationships(part).get(jumps[0].getAttributeNS(NS.officeRelationship, 'id')!)).toBe('ppt/slides/slide2.xml')
  expect(shape.runs[2][0].style.bold).toBe(true)
  expect(shape.runs[3][0].style.italic).toBe(true)
})

it.each(['', '第二题'])('retains both answer targets around an optional question "%s" during a multi-line edit', async question => {
  const deck = new PptxGenJS()
  const answer = (slide: number) => ({ text: '查看答案', options: { hyperlink: { slide }, breakLine: true } })
  deck.addSlide().addText([
    { text: '第一题', options: { breakLine: true } }, answer(2),
    ...(question ? [{ text: question, options: { breakLine: true } }] : []), answer(3),
    { text: '讨论时间 3 分钟' },
  ], { x: 1, y: 1, w: 7, h: 4 })
  deck.addSlide()
  deck.addSlide()
  const lines = ['第一题', '请独立作答', '查看答案', question, '查看答案', '讨论时间 5 分钟'].filter(Boolean)
  const { reopened, part } = await editAndReopen(deck, lines.join('\n'))
  expect(inspectPptx(reopened).slides[0].shapes[0].paragraphs).toEqual(lines)
  const targets = descendants(reopened.xml(part), NS.drawing, 'hlinkClick').map(link => ({
    label: textOf(link.parentNode!.parentNode as Element, NS.drawing),
    target: reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
  }))
  expect(targets).toEqual([
    { label: '查看答案', target: 'ppt/slides/slide2.xml' },
    { label: '查看答案', target: 'ppt/slides/slide3.xml' },
  ])
})

it.each([
  { operation: 'renumbering', labels: ['第2课', '第3课', '第4课'], slides: [2, 3] },
  { operation: 'swapping complete lessons', labels: ['第2课', '第1课'], slides: [3, 2] },
])('preserves repeated handout links when $operation in a whole text object', async ({ labels, slides }) => {
  const deck = new PptxGenJS()
  const lesson = (text: string, slide: number) => [
    { text, options: { breakLine: true } },
    { text: '查看讲义', options: { hyperlink: { slide }, breakLine: true, bold: slide === 2 } },
  ]
  deck.addSlide().addText([
    ...lesson('第1课', 2), ...lesson('第2课', 3),
    ...(labels[2] ? [{ text: '第3课', options: { breakLine: true } }, { text: '复习' }] : []),
  ], { x: 1, y: 1, w: 7, h: 5 })
  deck.addSlide()
  deck.addSlide()
  const lines = [labels[0], '查看讲义', labels[1], '查看讲义', ...(labels[2] ? [labels[2], '复习'] : [])]
  const { reopened, part } = await editAndReopen(deck, lines.join('\n'))
  const shape = inspectPptx(reopened).slides[0].shapes[0]
  expect(shape.paragraphs).toEqual(lines)
  expect(shape.runs[slides.indexOf(2) * 2 + 1][0].style.bold).toBe(true)
  expect(descendants(reopened.xml(part), NS.drawing, 'hlinkClick').map(link =>
    reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!)))
    .toEqual(slides.map(slide => `ppt/slides/slide${slide}.xml`))
})

it.each([
  { before: ['Phonics', 'Reading', 'Closing'], after: ['Warm-up', 'Phonics', 'Reading'] },
  { before: ['Warm-up', 'Phonics', 'Reading'], after: ['Phonics', 'Reading', 'Closing'] },
])('moves lesson links across repeated plain durations when changing the schedule to $after', async ({ before, after }) => {
  const deck = new PptxGenJS()
  const schedule = (lessons: string[]) => lessons.join('\n10 min\n')
  const lines = schedule(before).split('\n')
  deck.addSlide().addText(lines.map((text, i) => {
    const slide = text === 'Phonics' ? 2 : text === 'Reading' ? 3 : undefined
    return { text, options: { breakLine: i !== lines.length - 1, ...(slide && { hyperlink: { slide } }) } }
  }), { x: 1, y: 1, w: 7, h: 5 })
  deck.addSlide()
  deck.addSlide()
  const { reopened, part } = await editAndReopen(deck, schedule(after))
  expect(inspectPptx(reopened).slides[0].shapes[0].text).toBe(schedule(after))
  expect(descendants(reopened.xml(part), NS.drawing, 'hlinkClick').map(link => [
    textOf(link.parentNode!.parentNode as Element, NS.drawing),
    reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!),
  ])).toEqual([['Phonics', 'ppt/slides/slide2.xml'], ['Reading', 'ppt/slides/slide3.xml']])
})

it('moves intact paragraphs with their own slide targets and formatting when swapping answers', async () => {
  const deck = new PptxGenJS()
  deck.addSlide().addText([
    { text: '练习题', options: { breakLine: true } },
    { text: '答案 A', options: { hyperlink: { slide: 2 }, bold: true, breakLine: true } },
    { text: '答案 B', options: { hyperlink: { slide: 3 }, italic: true, breakLine: true } },
    { text: '讨论时间 3 分钟' },
  ], { x: 1, y: 1, w: 7, h: 4 })
  deck.addSlide()
  deck.addSlide()
  const text = '练习题\n答案 B\n答案 A\n讨论时间 3 分钟'
  const { reopened, part } = await editAndReopen(deck, text)
  const shape = inspectPptx(reopened).slides[0].shapes[0]
  expect(shape.text).toBe(text)
  expect(shape.runs[1][0].style.italic).toBe(true)
  expect(shape.runs[2][0].style.bold).toBe(true)
  expect(descendants(reopened.xml(part), NS.drawing, 'hlinkClick').map(link =>
    reopened.relationships(part).get(link.getAttributeNS(NS.officeRelationship, 'id')!)))
    .toEqual(['ppt/slides/slide3.xml', 'ppt/slides/slide2.xml'])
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
