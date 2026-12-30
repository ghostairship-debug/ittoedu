// @vitest-environment node
import { DOMParser } from '@xmldom/xmldom'
import { expect, it } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { children, descendants, NS, textOf } from '../../src/main/workbench/office/officePackage'
import { paragraphText, replaceParagraphs, replacePptxPhrase } from '../../src/main/workbench/office/pptxParagraphs'
import { rememberOfficeTargets, resolveOfficeEdit, type OfficeTargets } from '../../src/main/workbench/office/resolveOfficeEdit'
import { officeAgentEditContentSchema } from '../../src/shared/workbench/officeFiles'

function shape(content: string) {
  const body = new DOMParser().parseFromString(
    `<p:txBody xmlns:p="${NS.slide}" xmlns:a="${NS.drawing}" xmlns:r="${NS.officeRelationship}">${content}</p:txBody>`,
    'application/xml').documentElement
  const paragraphs = children(body, NS.drawing, 'p')
  return {
    body, paragraphs,
    change: (from: string, to: string) => replacePptxPhrase(body, paragraphs, from, to),
    text: () => paragraphs.map(paragraphText).join('\n'),
  }
}

it.each([
  { from: 'Answer | ', remaining: 'rId3' },
  { from: ' | Answer', remaining: 'rId2' },
])('preserves the unselected $remaining jump when removing a matching label by range', ({ from, remaining }) => {
  const { body, text, change } = shape('<a:p>' +
    '<a:r><a:rPr><a:hlinkClick r:id="rId2"/></a:rPr><a:t>Answer</a:t></a:r>' +
    '<a:r><a:t> | </a:t></a:r>' +
    '<a:r><a:rPr><a:hlinkClick r:id="rId3"/></a:rPr><a:t>Answer</a:t></a:r></a:p>')
  expect(change(from, '')).toBe(true)
  expect(text()).toBe('Answer')
  const links = descendants(body, NS.drawing, 'hlinkClick')
  expect(links.filter(link => textOf(link.parentNode!.parentNode as Element, NS.drawing))
    .map(link => link.getAttributeNS(NS.officeRelationship, 'id'))).toEqual([remaining])
})

it('moves jumps when the selected phrase covers complete soft lines within a paragraph', () => {
  const { body, text, change } = shape('<a:p><a:r><a:t>Intro</a:t></a:r><a:br/>' +
    '<a:r><a:rPr><a:hlinkClick r:id="rId2"/></a:rPr><a:t>Reading</a:t></a:r><a:br/>' +
    '<a:r><a:rPr><a:hlinkClick r:id="rId3"/></a:rPr><a:t>Practice</a:t></a:r><a:br/>' +
    '<a:r><a:t>Finish</a:t></a:r></a:p>')
  expect(change('Reading\nPractice', 'Practice\nReading')).toBe(true)
  expect(text()).toBe('Intro\nPractice\nReading\nFinish')
  expect(descendants(body, NS.drawing, 'hlinkClick').map(link => link.getAttributeNS(NS.officeRelationship, 'id')))
    .toEqual(['rId3', 'rId2'])
})

it('inherits paragraph and run styles without duplicating actions, cell bindings or unknown extensions', () => {
  const { body, paragraphs, text } = shape(`<a:p>
    <a:pPr algn="r"><a:defRPr><a:hlinkMouseOver r:id="rId8"/></a:defRPr></a:pPr>
    <a:r><a:rPr b="1"><a:hlinkClick r:id="rId4"/><a:extLst><a:ext uri="urn:guoling:office:cell">
      <gl:cell xmlns:gl="urn:guoling:office:cell"/></a:ext></a:extLst></a:rPr><a:t>5</a:t></a:r>
    <a:endParaRPr sz="1400"><a:extLst><a:ext uri="urn:other"/></a:extLst></a:endParaRPr>
  </a:p>`)
  replaceParagraphs(body, paragraphs, '5\n5', false)
  expect(text()).toBe('5\n5')
  expect(descendants(body, 'urn:guoling:office:cell', 'cell')).toHaveLength(1)
  expect(descendants(body, NS.drawing, 'hlinkClick')).toHaveLength(1)
  expect(descendants(body, NS.drawing, 'hlinkMouseOver')).toHaveLength(1)
  const added = paragraphs[1]
  expect(descendants(added, NS.drawing, 'extLst')).toHaveLength(0)
  expect(children(added, NS.drawing, 'pPr')[0].getAttribute('algn')).toBe('r')
  expect(descendants(added, NS.drawing, 'rPr')[0].getAttribute('b')).toBe('1')
  expect(children(added, NS.drawing, 'endParaRPr')[0].getAttribute('sz')).toBe('1400')
  replaceParagraphs(body, paragraphs, '', false)
  expect(children(body, NS.drawing, 'p')).toHaveLength(1)
})

it('refuses to discard unknown extensions and leaves the original paragraphs intact', () => {
  const { body, paragraphs, text } = shape(`<a:p><a:r><a:t>原文</a:t></a:r></a:p>
    <a:p><a:r><a:rPr><a:extLst><a:ext uri="urn:other"/></a:extLst></a:rPr><a:t>保留</a:t></a:r></a:p>`)
  expect(() => replaceParagraphs(body, paragraphs, '覆盖', false)).toThrow(/扩展/)
  expect(text()).toBe('原文\n保留')
  expect(descendants(body, NS.drawing, 'ext')).toHaveLength(1)
})

it('edits the matching run slices only, including a phrase starting directly after a linked label', () => {
  const { body, text, change } = shape(`<a:p>
    <a:r><a:rPr><a:hlinkClick r:id="rId4"/></a:rPr><a:t>手改🔗</a:t></a:r>
    <a:r><a:rPr b="1"/><a:t>试验</a:t></a:r>
    <a:r><a:rPr i="1"/><a:t>阶段（待定）</a:t></a:r>
    <a:fld id="page" type="slidenum"><a:t>3</a:t></a:fld>
  </a:p>`)
  expect(change('试验阶段', ' 复核 & 验收 ')).toBe(true)
  expect(text()).toBe('手改🔗 复核 & 验收 （待定）3')
  const runs = descendants(body, NS.drawing, 'r')
  expect(runs.map(run => textOf(run, NS.drawing))).toEqual(['手改🔗', ' 复核 & 验收 ', '（待定）'])
  expect(descendants(runs[0], NS.drawing, 'hlinkClick')[0].getAttributeNS(NS.officeRelationship, 'id')).toBe('rId4')
  expect(children(runs[1], NS.drawing, 'rPr')[0].getAttribute('b')).toBe('1')
  expect(children(runs[2], NS.drawing, 'rPr')[0].getAttribute('i')).toBe('1')
  expect(change('（待定）', '')).toBe(true)
  expect(() => change('验收 3', '完成')).toThrow(/自动域/)
  expect(text()).toBe('手改🔗 复核 & 验收 3')
  expect(descendants(body, NS.drawing, 'fld')[0].getAttribute('id')).toBe('page')
})

it('uses the full selected text for literal uniqueness and preserves soft breaks and paragraphs', () => {
  const { body, paragraphs, text, change } = shape(`<a:p><a:r><a:t>人人人</a:t></a:r><a:br/>
    <a:r><a:t>数值 3.0</a:t></a:r></a:p><a:p><a:r><a:t>数值 3.0</a:t></a:r></a:p>`)
  expect(() => change('人人', '甲')).toThrow(/不唯一/)
  expect(() => change('数值 3.0', '甲')).toThrow(/不唯一/)
  expect(() => change('数值 3X0', '甲')).toThrow(/未找到/)
  expect(() => change('', '甲')).toThrow(/不能为空/)
  expect(change('人人人', '人人人')).toBe(false)
  expect(replacePptxPhrase(body, [paragraphs[1]], '3.0', '4.0')).toBe(true)
  expect(change('人\n数值 3.0\n数值', '甲\n数值 5.0\n结果')).toBe(true)
  expect(text()).toBe('人人甲\n数值 5.0\n结果 4.0')
  expect(children(body, NS.drawing, 'p')).toHaveLength(2)
  expect(children(paragraphs[0], NS.drawing, 'br')).toHaveLength(1)
})

it('uses the original offsets for both sides of a literal line feed inside one run', () => {
  const { text, change } = shape('<a:p><a:r><a:t>前甲&#10;乙后</a:t></a:r></a:p>')
  expect(() => change('甲\n乙', '合并')).toThrow(/换行/)
  expect(change('甲\n乙', '较长的甲\n新乙')).toBe(true)
  expect(text()).toBe('前较长的甲\n新乙后')
})

it('round-trips a batch by observed slide and shape ID, retaining manual placement and rejecting stale targets', async () => {
  const deck = await applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [
    { title: '现场', body: ['手工批注：样本甲 12 份', '样本乙 6 份'] },
  ] })
  function read(bytes: Uint8Array) {
    const inspection = inspectOfficeContent(bytes, 'pptx')
    if (inspection.format !== 'pptx') throw Error('format')
    const slide = inspection.slides[0]
    return { inspection, slide, shape: slide.shapes.find(shape => shape.name === 'body')! }
  }
  const { slide, shape } = read(deck.bytes)
  const target = { slide: 0, shapeId: shape.shapeId }
  const moved = await applyOfficeContent(deck.bytes, { format: 'pptx', operation: 'edit', edits: [
    { ...target, part: slide.part, partVersion: slide.partVersion, type: 'transform', x: 63, y: 128 },
  ] })
  const observed = read(moved.bytes)
  const targets: OfficeTargets = {}
  rememberOfficeTargets(targets, observed.inspection)
  const edits = await resolveOfficeEdit(officeAgentEditContentSchema.parse({ format: 'pptx', edits: [
    { ...target, type: 'replacePhrase', from: '甲 12', to: '甲 15' },
    { ...target, type: 'replacePhrase', paragraph: 1, from: '乙 6', to: '乙 8' },
  ] }), targets.slides)
  if (edits.format !== 'pptx') throw Error('format')
  const result = await applyOfficeContent(moved.bytes, { operation: 'edit', ...edits })
  expect(result.changedParts).toEqual([slide.part])
  const updated = read(result.bytes).shape
  expect(updated.text).toBe('手工批注：样本甲 15 份\n样本乙 8 份')
  expect(updated.frame).toEqual(observed.shape.frame)
  await expect(applyOfficeContent(result.bytes, { operation: 'edit', ...edits })).rejects.toThrow(/幻灯片内容已改变/)
})
