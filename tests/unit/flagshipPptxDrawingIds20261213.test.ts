// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { openEditor } from '@web-ppt/editor'
import { queryElementLink } from '@web-ppt/edit-core'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { pptxGlx } from '../helpers/pptxGlx'

async function fixture(grouped: boolean) {
  const { default: PptxGenJS } = await import('pptxgenjs')
  const deck = new PptxGenJS(), slide = deck.addSlide()
  slide.addText('title', { x: 1, y: 0, w: 3, h: 1 })
  slide.addText('subtitle', { x: 1, y: 1, w: 3, h: 1 })
  for (const [i, text] of ['near', 'far'].entries())
    slide.addTable([[{ text }]], { x: 1, y: 2 + i, w: 3, h: 1 })
  deck.addSlide().addText('详情', { x: 1, y: 1, w: 3, h: 1 })
  const files = unzipSync(await deck.write({ outputType: 'uint8array' }) as Uint8Array)
  const path = 'ppt/slides/slide1.xml', rels = 'ppt/slides/_rels/slide1.xml.rels'
  // Give the fixture distinct source IDs. PptxGenJS numbers tables independently.
  let id = 0
  let xml = strFromU8(files[path]).replace(/<p:cNvPr id="\d+"/g, () => '<p:cNvPr id="' + ++id + '"')
  if (grouped) {
    xml = xml.replace(/<p:cNvPr id="2"[^>]*>/, tag =>
      tag.replace(/\/?>$/, '>') + '<a:hlinkClick r:id="jump" action="ppaction://hlinksldjump"/>' + (tag.endsWith('/>') ? '</p:cNvPr>' : ''))
      .replace('</p:sp>', `</p:sp><p:grpSp><p:nvGrpSpPr><p:cNvPr id="101" name="details"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
        <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="5000000" cy="4000000"/>
        <a:chOff x="0" y="0"/><a:chExt cx="5000000" cy="4000000"/></a:xfrm></p:grpSpPr>`)
      .replace('</p:spTree>', '</p:grpSp></p:spTree>')
    files[rels] = strToU8(strFromU8(files[rels]).replace('</Relationships>',
      '<Relationship Id="jump" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"/></Relationships>'))
  }
  files[path] = strToU8(xml)
  return pptxGlx(zipSync(files))
}

it.each([false, true])('can edit each GLX original table and title independently, with grouped links = %s', async grouped => {
  const bytes = await fixture(grouped)
  const read = (source: Uint8Array) => {
    const report = inspectOfficeContent(source, 'pptx')
    if (report.format !== 'pptx') throw Error('Expected PPTX')
    return report.slides[0]
  }
  const { part, partVersion, shapes } = read(bytes)
  const target = (value: string) => ({ slide: 0, part, partVersion,
    shapeId: shapes.find(shape => shape.text === value || shape.cells?.[0]?.[0] === value)!.shapeId })
  const changed = await applyOfficeContent(bytes, { format: 'pptx', operation: 'edit', edits: [
    { ...target('near'), type: 'tableCell', row: 0, column: 0, text: '181' },
    { ...target('title'), type: 'text', text: '校样' },
  ] })
  const reopened = await pptxGlx(changed.bytes)
  const saved = read(reopened).shapes
  expect(new Set(saved.map(s => s.shapeId)).size).toBe(saved.length)
  expect(saved.map(s => s.text)).toEqual(expect.arrayContaining(['校样', 'subtitle']))
  expect(saved.filter(s => s.cells).map(s => s.cells![0][0])).toEqual(['181', 'far'])
  if (grouped) {
    const session = await openEditor(reopened)
    try {
      const doc = session.editor.doc, [first, next] = doc.slideOrder
      expect(queryElementLink(doc, [doc.slides[first].children[0]]).value).toEqual({ kind: 'slide', slideId: next })
    } finally { session.dispose() }
  }
})
