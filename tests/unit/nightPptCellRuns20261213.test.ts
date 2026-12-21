// @vitest-environment jsdom
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { parse } from '@web-ppt/core'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { pptxGlx } from '../helpers/pptxGlx'
import { pptxImportFixture } from '../fixtures/pptxImport'

const elements = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name))

it('keeps paragraph defaults and local run overrides through table editing and editable PPTX export', async () => {
  const files = unzipSync(pptxImportFixture())
  const run = (text: string) => `<a:r><a:rPr lang="zh-CN"/><a:t>${text}</a:t></a:r>`
  const paragraph = (rgb: string, text: string) => `<a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill></a:defRPr></a:pPr>${run(text)}</a:p>`
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Mixed"/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="0" y="0"/><a:ext cx="7620000" cy="4000500"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
    <a:tblPr/><a:tblGrid><a:gridCol w="5715000"/><a:gridCol w="1905000"/></a:tblGrid>
    <a:tr h="2857500"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p/>
      <a:p><a:pPr algn="ctr"><a:defRPr sz="2100" b="1" i="1"><a:solidFill><a:srgbClr val="CC0000"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:pPr>
        ${run('甲😀')}<a:r><a:rPr b="0" i="0" u="sng" strike="sngStrike"><a:solidFill><a:srgbClr val="008800"/></a:solidFill>
        <a:highlight><a:srgbClr val="FFF000"/></a:highlight></a:rPr><a:t>乙</a:t></a:r><a:br/>${run('丙')}</a:p>
      <a:p/><a:p><a:pPr algn="ctr"><a:defRPr sz="1500"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:latin typeface="Georgia"/></a:defRPr></a:pPr>
        ${run('丁')}</a:p><a:p/>
    </a:txBody><a:tcPr anchor="ctr"><a:solidFill><a:srgbClr val="EEEEEE"/></a:solidFill></a:tcPr></a:tc>
    <a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run('一般')}</a:p></a:txBody><a:tcPr/></a:tc></a:tr>
    <a:tr h="1143000"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph('AA1122', '😀')}${paragraph('123456', '锚点')}</a:txBody><a:tcPr/></a:tc>
    <a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/>${paragraph('557799', '补充')}</a:txBody><a:tcPr/></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const path = 'ppt/slides/slide1.xml'
  files[path] = strToU8(strFromU8(files[path]).replace('</p:spTree>', table + '</p:spTree>'))

  const source = await pptxGlx(zipSync(files), 'Mixed')
  const inspection = inspectOfficeContent(source, 'pptx')
  if (inspection.format !== 'pptx') throw new Error('需要可编辑的演示文稿')
  const slide = inspection.slides[0]
  const target = slide.shapes.find(shape => shape.kind === 'table')!
  const lines = ['', '甲😀乙', '丙', '', '丁', '']
  expect(target.cells![0]).toEqual([lines.join('\n'), '一般'])
  const edits = [lines.join('\n').replace('乙', '乙改'), '改后'].map((text, column) => ({ type: 'tableCell' as const,
    slide: 0, part: slide.part, partVersion: slide.partVersion, shapeId: target.shapeId, row: 0, column, text }))
  const changed = await applyOfficeContent(source, { format: 'pptx', operation: 'edit', edits })
  const original = await pptxGlx(changed.bytes)
  const deck = await parse(original, { edit: true })
  try {
    const table = deck.slides[0].elements.find(item => item.kind === 'table')!
    const [mixed, plain] = table.rows[0].cells
    expect(mixed.fill).toMatchObject({ color: 'rgb(238,238,238)' })
    expect(mixed.vAlign).toBe('middle')
    expect(mixed.text!.paragraphs[1].align).toBe('center')
    expect(plain.text!.paragraphs[0].runs[0].text).toBe('改后')
    const paragraphs = mixed.text!.paragraphs
    expect(paragraphs.map(p => p.runs.map(r => r.text).join('')).join('\n')).toBe(lines.join('\n').replace('乙', '乙改'))
    const runs = paragraphs.flatMap(p => p.runs.filter(r => r.text.trim()))
    expect(runs.map(r => [r.text, r.color, r.size, r.fonts[0], r.b, r.i])).toEqual([
      ['甲😀', 'rgb(204,0,0)', 28, 'Arial', true, true], ['乙改', 'rgb(0,136,0)', 28, 'Arial', false, false],
      ['丙', 'rgb(204,0,0)', 28, 'Arial', true, true], ['丁', 'rgb(0,0,0)', 20, 'Georgia', false, false],
    ])
    expect(runs[1]).toMatchObject({ highlight: 'rgb(255,240,0)', strike: true, u: true })
    const [merged, continuation] = table.rows[1].cells
    expect(merged.colSpan).toBe(2)
    expect(continuation.merged).toBe(true)
    expect([merged, continuation].flatMap(c => c.text!.paragraphs.flatMap(p => p.runs.map(r => [r.text, r.color])))).toEqual([
      ['😀', 'rgb(170,17,34)'], ['锚点', 'rgb(18,52,86)'], ['补充', 'rgb(85,119,153)'],
    ])
  } finally { deck.dispose?.() }
  const xml = new DOMParser().parseFromString(strFromU8(unzipSync(original)[path]), 'application/xml')
  expect(elements(xml, 'br')).toHaveLength(1)
  expect(elements(elements(xml, 'tc')[2], 'tcPr')).toHaveLength(1)
}, 30000)
