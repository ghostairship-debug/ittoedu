// @vitest-environment jsdom
import { parse, slideToSvgFile } from '@web-ppt/core'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { pptxImportFixture } from '../fixtures/pptxImport'

import { pptxGlx } from '../helpers/pptxGlx'

it('keeps white table text visible on a dark background and overrides only specified run properties', async () => {
  const files = unzipSync(pptxImportFixture())
  const cell = (label: string, attributes = '', children = '') => `<a:tc>
    <a:txBody><a:bodyPr/><a:lstStyle/><a:p>
      <a:pPr><a:defRPr sz="2100" b="1" i="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:pPr>
      <a:r><a:rPr lang="en-US" ${attributes}>${children}</a:rPr><a:t>${label}</a:t></a:r>
    </a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:tcPr>
  </a:tc>`
  const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Header"/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="0" y="0"/><a:ext cx="7620000" cy="762000"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>
      <a:tblPr/><a:tblGrid>${'<a:gridCol w="1905000"/>'.repeat(4)}</a:tblGrid><a:tr h="762000">
        ${cell('Header')}${cell('Size', 'sz="1500"')}${cell('Color', '', '<a:solidFill><a:srgbClr val="FFD700"/></a:solidFill>')}${cell('Regular', 'b="0" i="0"')}
      </a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  const path = 'ppt/slides/slide1.xml'
  files[path] = strToU8(strFromU8(files[path]!).replace('</p:spTree>', table + '</p:spTree>'))

  const deck = await parse(await pptxGlx(zipSync(files)), { edit: true })
  let svg: string
  try { svg = await slideToSvgFile(deck, deck.slides[0], []) }
  finally { deck.dispose?.() }
  const nodes = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('tspan')
  const styles = Array.from(nodes).filter(n => ['Header', 'Size', 'Color', 'Regular'].includes(n.textContent ?? '')).map(n =>
    [n.textContent, n.getAttribute('fill'), Number(n.getAttribute('font-size')), n.getAttribute('font-weight') ?? '400',
      n.getAttribute('font-style') ?? 'normal', n.getAttribute('font-family')?.split(',')[0].replaceAll("'", '')])
  expect.soft(styles).toEqual([
    ['Header', 'rgb(255,255,255)', 28, '700', 'italic', 'Arial'],
    ['Size', 'rgb(255,255,255)', 20, '700', 'italic', 'Arial'],
    ['Color', 'rgb(255,215,0)', 28, '700', 'italic', 'Arial'],
    ['Regular', 'rgb(255,255,255)', 28, '400', 'normal', 'Arial'],
  ])
  // Exclude the grid borders so a bright pixel here comes from the text.
  const pixels = await sharp(Buffer.from(svg)).extract({ left: 4, top: 4, width: 170, height: 60 })
    .removeAlpha().greyscale().raw().toBuffer()
  expect(pixels.some(value => value > 200)).toBe(true)
}, 30_000)
