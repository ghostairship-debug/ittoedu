// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { parse, slideToSvgFile } from '@web-ppt/core'
import { openPptxPackage, xmlAll, xmlFirst } from '../../src/renderer/project/pptxPackage'
import { pptxEditablePathsFixture } from '../fixtures/pptxImport'
import { pptxGlx } from '../helpers/pptxGlx'

const first = 'ppt/slides/slide1.xml'
async function render(edit: (xml: string) => string) {
  const files = unzipSync(pptxEditablePathsFixture())
  files[first] = strToU8(edit(strFromU8(files[first])))
  const bytes = await pptxGlx(zipSync(files))
  const deck = await parse(bytes, { edit: true })
  try {
    const svg = await slideToSvgFile(deck, deck.slides[0], [])
    const result = new DOMParser().parseFromString(svg, 'image/svg+xml')
    return { result, source: openPptxPackage(bytes).xml(first) }
  } finally { deck.dispose?.() }
}

it('renders the full gradient with 64 real source stops and scaled direction on the native path', async () => {
  const stops = Array.from({ length: 64 }, (_, i) => Math.round(10000 + i / 63 * 80000))
  const body = stops.map((pos, i) => '<a:gs pos="' + pos + '"><a:srgbClr val="' + (i ? '112233' : 'ABCDEF') + '"/></a:gs>').join('')
  const { result, source } = await render(xml => xml.replace(/<a:gsLst>[\s\S]*?<\/a:gsLst>/, '<a:gsLst>' + body + '</a:gsLst>')
    .replace('ang="0" scaled="0"', 'ang="2700000" scaled="1"'))
  expect(xmlAll(source, 'gs').map(n => Number(n.getAttribute('pos')))).toEqual(stops)
  const gradient = result.querySelector('linearGradient')!
  expect(gradient.querySelectorAll('stop')).toHaveLength(64)
  const line = xmlFirst(source, 'lin')!
  expect(line.getAttribute('scaled')).toEqual('1')
  expect(line.getAttribute('ang')).toEqual('2700000')
  const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(name => Number(gradient.getAttribute(name)))
  expect(x1 + x2).toBeCloseTo(1)
  expect(y1 + y2).toBeCloseTo(1)
  expect(Math.atan2(y2 - y1, x2 - x1)).toBeCloseTo(Math.PI / 4)
})

it('paints the native cubic outside its frame with point alpha and independent stroke', async () => {
  const { result } = await render(xml => xml.replace('<a:srgbClr val="2563EB"/>',
    '<a:srgbClr val="2563EB"><a:alpha val="20000"/></a:srgbClr>'))
  expect(result.querySelector('image')).toBeNull()
  const curve = result.querySelector('path[d*=" C "]')!
  expect(curve.getAttribute('d')).toBe('M 0 0 C -20 60 220 140 200 200 L 0 200 Z')
  expect(curve.getAttribute('fill')).toMatch(/^url\(#/)
  expect(curve.getAttribute('stroke')).toBe('rgb(18,52,86)')
  expect(result.querySelector('stop')?.getAttribute('stop-color')).toBe('rgba(37,99,235,0.2)')
})

it('preserves source formula geometry and duplicate positions without normalizing away uniform gradient alpha', async () => {
  const { source } = await render(xml => xml.replace('<a:gdLst/>', '<a:gdLst><a:gd name="x" fmla="*/ w 2 3"/></a:gdLst>')
    .replace(/<a:gsLst>[\s\S]*?<\/a:gsLst>/, '<a:gsLst>' + [0, 71001, 71001, 100000]
      .map(p => '<a:gs pos="' + p + '"><a:srgbClr val="000000"><a:alpha val="1999"/></a:srgbClr></a:gs>').join('') + '</a:gsLst>'))
  expect(xmlFirst(source, 'gd')?.getAttribute('fmla')).toBe('*/ w 2 3')
  expect(xmlAll(source, 'gs').map(n => n.getAttribute('pos'))).toEqual(['0', '71001', '71001', '100000'])
  expect(xmlAll(source, 'alpha').map(n => n.getAttribute('val'))).toEqual(Array(4).fill('1999'))
})
