// @vitest-environment node
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { programSession } from '../helpers/glxProgramSession'
import type { createDomAuthoring } from '../../src/shared/html/preview/authoringDom'
import { authorSpotIsSvgText } from '../../src/shared/html/inlineGraphic'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { domTextFormatView, domTextStylePatch } from '../../src/renderer/editing/quickbar/domTextFormatting'

it('paints only the chosen HTML and SVG text runs after GLX save and reopen', async () => {
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>'
    + '<p id="p" style="color:#172331;-webkit-text-fill-color:#172331">First <em>neighbor</em> Last</p>'
    + '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 220">'
    + '<path id="arrow" d="M20 90L440 90" stroke="#172331"/>'
    + '<text id="roof" x="20" y="40" fill="#276e57">屋顶/走道</text>'
    + '<text x="200" y="140" fill="#276e57">未硬化土壤</text>'
    + '<text x="310" y="190" fill="#276e57">可能地表流动</text></svg></body></html>'
  const h = await programSession({ 'index.html': html })
  const script = await build({ entryPoints: ['src/shared/html/preview/authoringDom.ts'],
    bundle: true, write: false, format: 'iife', globalName: 'FormatProbe' })
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    await page.setContent(html)
    await page.addScriptTag({ content: script.outputFiles[0]!.text })
    const fields = await page.evaluate(() => {
      const api = (window as unknown as { FormatProbe: { createDomAuthoring: typeof createDomAuthoring } }).FormatProbe
      const authoring = api.createDomAuthoring(document.body, { records: () => ({}) })
      try {
        return authoring.scan().map(({ authorKey, record, initialValue, textStyle, bindingStatus, geometry }) =>
          ({ authorKey, record, initialValue, textStyle, bindingStatus, editableStyle: Boolean(geometry) }))
      } finally { authoring.dispose() }
    })
    function format(value: string, text: string, svg: boolean) {
      const field = fields.find(row => row.initialValue === value)!
      expect(field).toMatchObject({ bindingStatus: 'bound', editableStyle: true })
      const { record, textStyle = {} } = field
      expect(authorSpotIsSvgText({ binding: record.binding })).toBe(svg)
      const view = domTextFormatView(value, textStyle, svg)
      expect(view.style.color).toBe(svg ? 'rgb(39, 110, 87)' : 'rgb(23, 35, 49)')
      const style = domTextStylePatch(textStyle, svg, view, { style: { color: '#d2266b', fontFamily: 'SimSun',
        bold: true, ...(svg ? { fontSize: 28, italic: true } : { align: 'center', lineSpacing: 4 }) } })
      return { [field.authorKey]: { ...record, overrides: { text, style } } }
    }
    const suffix = fields.find(row => row.initialValue === ' Last')!
    const changed = patchHtmlAuthoringRecords(html, {
      ...format('First ', 'Changed ', false),
      [suffix.authorKey]: { ...suffix.record, overrides: { text: ' End' } },
      ...format('屋顶/走道', '屋顶与走道', true),
    })
    await h.file('patch', { path: 'index.html', oldText: html, newText: changed })
    const saved = (await h.save()).files['index.html']
    expect(typeof saved).toBe('string')
    expect(saved).not.toMatch(/cw-html-authoring-records|data-cw-author-key/)
    await page.setContent(String(saved))
    const paint = await page.evaluate(() => {
      const paragraph = document.querySelector('p')!
      const first = paragraph.firstChild!
      const front = getComputedStyle(first.nodeType === Node.TEXT_NODE ? paragraph : first as Element)
      const neighbor = getComputedStyle(paragraph.querySelector('em')!)
      const roof = document.querySelector('#roof')!, label = getComputedStyle(roof)
      return {
        text: paragraph.textContent,
        front: [front.color, front.webkitTextFillColor, front.fontWeight, front.fontFamily],
        neighbor: [neighbor.color, neighbor.webkitTextFillColor, neighbor.fontWeight],
        parent: [getComputedStyle(paragraph).color, getComputedStyle(paragraph).textAlign, paragraph.style.lineHeight],
        label: [roof.namespaceURI, roof.textContent, label.fill, label.fontFamily, label.fontWeight, label.fontStyle, label.fontSize],
        neighbors: [...document.querySelectorAll('svg text')].slice(1).map(node => [node.textContent, getComputedStyle(node).fill]),
        path: document.querySelector('#arrow')!.getAttribute('d'),
      }
    })
    expect(paint).toEqual({
      text: 'Changed neighbor End',
      front: ['rgb(210, 38, 107)', 'rgb(210, 38, 107)', '700', 'SimSun'],
      neighbor: ['rgb(23, 35, 49)', 'rgb(23, 35, 49)', '400'],
      parent: ['rgb(23, 35, 49)', 'center', expect.stringContaining('4px')],
      label: ['http://www.w3.org/2000/svg', '屋顶与走道', 'rgb(210, 38, 107)', 'SimSun', '700', 'italic', '28px'],
      neighbors: [['未硬化土壤', 'rgb(39, 110, 87)'], ['可能地表流动', 'rgb(39, 110, 87)']],
      path: 'M20 90L440 90',
    })
    expect((await h.history('undo')).files['index.html']).toBe(html)
  } finally { await browser.close() }
})

it('keeps the original entity spelling and styles a later run once, including SVG siblings', () => {
  const html = '<html><body><p>甲<em>乙</em>丙 &amp; 丁</p><svg><text x="15">甲<tspan>乙</tspan></text></svg></body></html>'
  const body = { tag: 'body', index: 1 }, p = { tag: 'p', index: 0 }
  const run = (path: typeof body[], baseline: string, textIndex: number, color: string) => ({
    kind: 'text' as const, binding: { kind: 'dom' as const, path, baseline, textIndex }, overrides: { style: { color } },
  })
  const next = patchHtmlAuthoringRecords(html, {
    late: run([body, p], '丙 & 丁', 1, 'red'),
    svg: run([body, { tag: 'svg', index: 1 }, { tag: 'text', index: 0 }], '甲', 0, 'blue'),
  })
  expect(next).toContain('<text x="15"><tspan style="color: blue;">甲</tspan><tspan>乙</tspan></text>')
  const edited = patchHtmlAuthoringRecords(next, { again: run([body, p, { tag: 'span', index: 1 }], '丙 & 丁', 0, 'green') })
  expect(edited).toContain('<p>甲<em>乙</em><span style="color: green;">丙 &amp; 丁</span></p>')
})
