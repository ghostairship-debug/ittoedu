// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { openEditor } from '@web-ppt/editor'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { openPptxPackage, xmlAll, xmlFirst } from '../../src/renderer/project/pptxPackage'
import { pptxGlx } from '../helpers/pptxGlx'
import { pptxImportFixture, pptxInheritanceFixture, pptxCommonMappingFixture, pptxEditablePathsFixture } from '../fixtures/pptxImport'

const first = 'ppt/slides/slide1.xml'
async function exportAfterEdit(input: Uint8Array) {
  const bytes = await pptxGlx(input)
  const inspection = inspectOfficeContent(bytes, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('需要演示文稿')
  const shape = inspection.slides[0].shapes.find(s => s.text && s.kind === 'shape')!
  const { bytes: edited } = await applyOfficeContent(bytes, {
    operation: 'edit', format: 'pptx', edits: [{ type: 'text', slide: 0, shapeId: shape.shapeId, text: '已编辑' }],
  })
  const reopened = openPptxPackage(await pptxGlx(edited))
  expect(reopened.xml(first).documentElement.textContent).toContain('已编辑')
  return reopened
}

it('exports an editable cubic path, gradient, adjusted braces and a callout outside its bounds after a text edit', async () => {
  const slide = (await exportAfterEdit(pptxEditablePathsFixture(true))).xml(first)
  const curve = xmlFirst(slide, 'cubicBezTo')!
  expect(xmlAll(curve, 'pt').map(t => [t.getAttribute('x'), t.getAttribute('y')]))
    .toEqual([['-100', '300'], ['1100', '700'], ['1000', '1000']])
  expect(xmlAll(xmlFirst(slide, 'gradFill')!, 'srgbClr').map(c => c.getAttribute('val'))).toEqual(['2563EB', 'FBBF24'])
  const presets = xmlAll(slide, 'prstGeom'), name = (n: Element) => n.getAttribute('prst')
  expect(presets.filter(n => name(n) === 'leftBrace').map(n => xmlFirst(n, 'gd')!.getAttribute('fmla')))
    .toEqual(['val 7694', 'val 7819', 'val 8066'])
  const callout = presets.find(n => name(n) === 'wedgeRoundRectCallout')!
  expect(xmlAll(callout, 'gd').map(n => n.getAttribute('fmla'))).toEqual(['val 1815', 'val -104602', 'val 16667'])
  expect(xmlAll(slide, 'pic')).toHaveLength(0)
})

it('retains flipped text, mixed subscript runs and their colors when saving in the native editor', async () => {
  const files = unzipSync(pptxImportFixture())
  const mixed = ['女', '1', '男', '2'].map((t, i) =>
    '<a:r><a:rPr sz="3200"' + (i % 2 ? ' baseline="-25000"' : '') + '><a:solidFill><a:srgbClr val="123456"/></a:solidFill></a:rPr><a:t>' + t + '</a:t></a:r>').join('')
  files[first] = strToU8(strFromU8(files[first]).replace('<a:xfrm>', '<a:xfrm flipH="1" flipV="1">').replace(/<a:r>[\s\S]*?<\/a:r>/, mixed))
  const session = await openEditor(await pptxGlx(zipSync(files)))
  let output: Uint8Array
  try { output = await session.editor.save() } finally { session.dispose() }
  const slide = openPptxPackage(output).xml(first)
  const frame = xmlFirst(slide, 'xfrm')!
  expect(['flipH', 'flipV'].map(key => frame.getAttribute(key))).toEqual(['1', '1'])
  const runs = xmlAll(slide, 'r')
  expect(runs.map(r => xmlFirst(r, 't')?.textContent).join('')).toBe('女1男2')
  expect(runs.map(r => xmlFirst(r, 'rPr')?.getAttribute('baseline'))).toEqual([null, '-25000', null, '-25000'])
  expect(runs.every(r => xmlFirst(r, 'srgbClr')?.getAttribute('val') === '123456')).toBe(true)
})

it('round-trips group typography, adjustable rounded geometry and independent dashed borders', async () => {
  const session = await openEditor(await pptxGlx(pptxCommonMappingFixture()))
  let output: Uint8Array
  try { output = await session.editor.save() } finally { session.dispose() }
  const pkg = openPptxPackage(output), slide = pkg.xml(first)
  expect(xmlFirst(slide, 'grpSp')?.textContent).toContain('树状图')
  const rounded = xmlAll(slide, 'prstGeom').find(s => s.getAttribute('prst') === 'roundRect')!
  expect(xmlFirst(rounded, 'gd')?.getAttribute('fmla')).toEqual('val 25000')
  expect(xmlAll(slide, 'prstDash').map(n => n.getAttribute('val'))).toEqual(['sysDash', 'sysDot'])
  expect(xmlFirst(pkg.xml('ppt/slideMasters/slideMaster1.xml'), 'latin')?.getAttribute('typeface')).toBe('Arial')
})

it('keeps source layout and master relationships, local tables and slide order across native reordering', async () => {
  const session = await openEditor(await pptxGlx(await pptxInheritanceFixture()))
  let bytes: Uint8Array
  try {
    const editor = session.editor
    editor.exec({ type: 'MoveSlide', id: editor.doc.slideOrder[1], at: { after: null } })
    bytes = await editor.save()
  } finally { session.dispose() }
  const data = inspectOfficeContent(await pptxGlx(bytes), 'pptx')
  if (data.format !== 'pptx') throw new Error('需要演示文稿')
  const pkg = openPptxPackage(bytes)
  expect(data.slides.map(s => s.shapes.find(n => n.text.includes('页标题'))?.text))
    .toEqual(['第2页标题', '第1页标题', '第3页标题', '第4页标题'])
  expect(xmlFirst(pkg.xml(data.slides[1].part), 'tbl')?.textContent).toContain('平均分成两份')
  expect(xmlFirst(pkg.xml(data.slides[0].part), 'tbl')).toBeUndefined()
  const layouts = data.slides.map(s => pkg.relationships(s.part).find(r => r.type.endsWith('/slideLayout'))!.target)
  expect(layouts[1]).toBe(layouts[2])
  expect(layouts[1]).not.toBe(layouts[0])
  expect(pkg.xml(data.slides[3].part).documentElement.getAttribute('showMasterSp')).toEqual('0')
})

it('keeps horizontal, vertical and reversed line endpoints and arrows as editable PPTX objects', async () => {
  const { default: PptxGenJS } = await import('pptxgenjs')
  const pptx = new PptxGenJS()
  pptx.layout = 'LAYOUT_WIDE'
  const slide = pptx.addSlide()
  slide.addText('原题', { x: 1, y: 0, w: 2, h: 0.5 })
  slide.addShape(pptx.ShapeType.line, { x: 1, y: 1, w: 4, h: 0, line: { color: '2563EB', width: 2, endArrowType: 'triangle' } })
  slide.addShape(pptx.ShapeType.line, { x: 1, y: 2, w: 0, h: 3, line: { color: '000000', width: 1, dashType: 'dash' } })
  slide.addShape(pptx.ShapeType.line, { x: 3, y: 2, w: 3, h: 2, flipH: true, line: { color: 'FF0000', width: 2, beginArrowType: 'oval', endArrowType: 'stealth' } })
  const pkg = await exportAfterEdit(await pptx.write({ outputType: 'uint8array' }) as Uint8Array)
  const lines = xmlAll(pkg.xml(first), 'sp').filter(t => xmlFirst(t, 'prstGeom')?.getAttribute('prst') === 'line')
  const points = lines.map(line => {
    const frame = xmlFirst(line, 'xfrm')!
    const [x, y, w, h] = ['x', 'y', 'cx', 'cy'].map(k => Number(xmlFirst(frame, k.length === 1 ? 'off' : 'ext')?.getAttribute(k)) / 9525)
    return frame.hasAttribute('flipH') ? [x + w, y, x, y + h] : [x, y, x + w, y + h]
  })
  expect(points).toEqual([[96, 96, 480, 96], [96, 192, 96, 480], [576, 192, 288, 384]])
  expect(xmlFirst(lines[0], 'tailEnd')?.getAttribute('type')).toEqual('triangle')
  expect(xmlFirst(lines[1], 'prstDash')?.getAttribute('val')).toEqual('dash')
  expect(xmlFirst(lines[2], 'headEnd')?.getAttribute('type')).toEqual('oval')
  expect(xmlFirst(lines[2], 'tailEnd')?.getAttribute('type')).toEqual('stealth')
})
