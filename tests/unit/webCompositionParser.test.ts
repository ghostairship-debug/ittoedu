// @vitest-environment node
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'

const nodes = (html: string) => flattenHtmlSourceNodes(inspectHtmlSource(html).roots)

describe('HTML source composition', () => {
  it('edits one nested JSON value without rounding sibling IDs, or closing the data script', () => {
    const html = '<script type="application/json">{"id":9007199254740993, "cards":[{"name":"Same"}, {"name": "Same"}]}</script>'
    const target = inspectHtmlSource(html).data[0]!.address
    const edit = applyHtmlSourceEdit(html, { type: 'data', target, path: ['cards', 1, 'name'], value: 'New </script>' })
    expect(edit).toMatchObject({ ok: true, source: html.replace('"Same"}]', '"New \\u003c/script>"}]') })
    expect(applyHtmlSourceEdit(html, { type: 'data', target, path: ['cards', 3, 'name'], value: 'X' })).toMatchObject({ ok: false })
  })

  it('locates CSS, HTML/SVG, template contents and JSON without assigning editor identities', () => {
    const css = '.cards{display:grid;grid-template-columns:2fr 3fr;gap:24px}@media(max-width:600px){.cards{display:block}}'
    const html = `<!--before--><!DOCTYPE html><html lang="zh"><head><style>${css}</style></head><body>
      <main class="cards"><p title="a &amp; b">A &lt; B</p><img src="photo.svg" alt="示意图"></main>
      <svg viewBox="0 0 120 80"><use xlink:href="#arrow"/></svg>
      <template><p>尚未显示</p><script>runOnlyAfterInstantiation()</script></template>
      <script type="application/json" id="chart">{"title":"观察次数","values":[3,5]}</script>
      <script type="application/ld+json">{"description":"onload is ordinary data"}</script>
    </body></html><!--after-->`
    const { rules, data } = inspectHtmlSource(html)
    expect(rules).toMatchObject([
      { selector: '.cards', context: [], declarations: 'display:grid;grid-template-columns:2fr 3fr;gap:24px' },
      { selector: '.cards', context: ['@media(max-width:600px)'], declarations: 'display:block' },
    ])
    const elements = nodes(html)
    expect(elements.find(n => n.name === 'p')).toMatchObject({ attributes: { title: 'a & b' }, children: [{ value: 'A < B' }] })
    expect(elements.find(n => n.name === 'template')!.children.map(n => n.name)).toEqual(['p', 'script'])
    const chart = data.find(d => d.name === 'chart')!
    expect(chart.value).toEqual({ title: '观察次数', values: [3, 5] })
    const result = applyHtmlSourceEdit(html, { type: 'data', target: chart.address, path: ['values', 0], value: 7 })
    if (!result.ok) throw new Error(result.message)
    expect(result.source).toContain('<!--before--><!DOCTYPE html>')
    expect(result.source).toContain('<!--after-->')
    expect(result.source).toContain(css)
    expect(result.source).toContain('xlink:href="#arrow"')
    expect(result.source).not.toContain('data-courseware-')
    const { window } = new JSDOM(result.source)
    try {
      const svg = window.document.querySelector('svg')!
      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
      expect(svg.getAttribute('viewBox')).toBe('0 0 120 80')
      expect(window.document.querySelector('img')!.getAttribute('src')).toBe('photo.svg')
      expect(JSON.parse(window.document.querySelector('#chart')!.textContent!)).toEqual({ title: '观察次数', values: [7, 5] })
    } finally { window.close() }
  })

  it('retains runnable sources, leaves executable text out of editable JSON and keeps native disclosure controls', () => {
    const html = '<style>@keyframes move{to{transform:translateX(80px)}}</style>' +
      '<script>window.answer=42</script><script type="module" src="./lesson.js"></script>' +
      '<button onclick="reveal()">Reveal</button><svg><a xlink:href="javascript:reveal()">Reveal</a></svg>' +
      '<iframe srcdoc="&lt;script&gt;reveal()&lt;/script&gt;"></iframe>' +
      '<script type="application/json">{"script":"ordinary data"}</script><details><summary>Reveal</summary>Answer</details>'
    const { rules, data } = inspectHtmlSource(html)
    expect(rules[0]).toMatchObject({ selector: 'to', context: ['@keyframes move'] })
    expect(data.map(d => d.value)).toEqual([{ script: 'ordinary data' }])
    expect(nodes(html).filter(n => n.sourceOnly)).toHaveLength(2)
    expect(nodes(html).find(n => n.name === 'iframe')!.attributes.srcdoc).toBe('<script>reveal()</script>')
    const closure = extractHtmlResources({ html, siblingFiles: new Map([['lesson.js', Buffer.from('export const a=42')]]) })
    expect(closure.modules?.['lesson.js']).toContain('export const a=42')
    expect(closure.html).toContain('onclick="reveal()"')
    expect(closure.html).toContain('<details><summary>Reveal</summary>Answer</details>')
  })

  it('re-locates authors’ own IDs after insertion and reorder and rejects expired addresses', () => {
    const original = '<main><h1>Title</h1><article id="alpha"><p>Original</p></article><article id="beta"><p>Other</p></article><footer>End</footer></main>'
    const alpha = (text: string) => nodes(text).find(n => n.attributes.id === 'alpha')!
    const old = alpha(original).children[0].children[0].address!
    const revised = original.replace('<h1>Title', '<aside>New</aside><h1>Changed title')
    const move = applyHtmlSourceEdit(revised, { type: 'move', target: alpha(revised).address!,
      parent: nodes(revised).find(n => n.name === 'main')!.address!, index: 3 })
    if (!move.ok) throw new Error(move.message)
    expect(applyHtmlSourceEdit(move.source, { type: 'text', target: old, text: 'Lost' })).toMatchObject({ ok: false, reason: 'source-changed' })
    const edit = applyHtmlSourceEdit(move.source, { type: 'text', target: alpha(move.source).children[0].children[0].address!, text: 'Revised' })
    if (!edit.ok) throw new Error(edit.message)
    expect(edit.source).toContain('<article id="beta"><p>Other</p></article><article id="alpha"><p>Revised</p></article>')
    expect(edit.source).not.toMatch(/data-courseware-|data-guoling-/)
    expect(alpha(original).children[0].children[0].value).toBe('Original')
  })
})
