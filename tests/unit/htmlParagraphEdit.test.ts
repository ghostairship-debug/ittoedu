// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { editParagraphSource } from '../../src/shared/html/paragraphEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import type { HtmlPreviewTargetReport } from '../../src/shared/html/preview/contracts'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window.document
}

function run(node: Node, scriptCreated = false): HtmlPreviewTargetReport {
  const domPath: HtmlPreviewTargetReport['domPath'] = []
  for (let el = node.parentElement; el; el = el.parentElement)
    domPath.unshift({ name: el.localName, index: el.parentElement ? [...el.parentElement.children].indexOf(el) : 0 })
  return { domPath, handle: 'text', kind: 'text', rawText: node.nodeValue!, scriptCreated,
    sectionOrder: null, attributeName: null, rect: { x: 0, y: 0, width: 10, height: 10 },
    live: liveTarget(node.parentElement!, node) }
}

it('updates the exact direct and nested runs in one edit without flattening markup or the adjacent action', () => {
  const source = '<p>wind<em>blue<br><b>sky</b></em>wind<button onclick="speak()">▶</button></p>'
  const p = open(source).querySelector('p')!
  const last = run(p.childNodes[2])
  expect(editParagraphSource(source, [
    { run: last, value: 'wind & rain' },
    { run: run(p.querySelector('b')!.firstChild!), value: '<moon>' },
    { run: run(p.firstChild!), value: 'cloud' },
  ])).toBe('<p>cloud<em>blue<br><b>&lt;moon&gt;</b></em>wind &amp; rain<button onclick="speak()">▶</button></p>')
  expect(() => editParagraphSource(source, [{ run: { ...last, live: undefined }, value: 'ambiguous' }])).toThrow()
  expect(() => editParagraphSource(source.replace('wind<button', 'changed<button'), [
    { run: run(p.querySelector('b')!.firstChild!), value: 'ok' }, { run: last, value: 'stale' },
  ])).toThrow()
})

it('keeps generated runs, inline markup and button actions through a redraw and another cold open', async () => {
  const source = `<body><template id="copy"><p class="label">A <b class="mark">red</b> <i>card</i> here<button>▶</button></p></template>
    <main></main><script>function render(){
      const page=document.querySelector('main')
      page.replaceChildren(document.querySelector('template').content.cloneNode(true))
      page.querySelector('button').onclick=()=>{document.body.dataset.clicked='yes';render()}
    }render()</script>`
  const p = open(source).querySelector('p')!
  const next = editParagraphSource(source, [
    { run: run(p.firstChild!, true), value: 'One ' },
    { run: run(p.querySelector('b')!.firstChild!, true), value: 'blue' },
    { run: run(p.childNodes[4], true), value: ' <there>' },
  ])
  const opened = open(next)
  opened.querySelector('button')!.click()
  await Promise.resolve()
  expect(opened.body.dataset.clicked).toBe('yes')
  expect(opened.querySelector('p')!.textContent).toBe('One blue card <there>▶')
  expect(opened.querySelector('.mark')!.textContent).toBe('blue')
  const final = editParagraphSource(next, [
    { run: run(opened.querySelector('.mark')!.firstChild!, true), value: 'green' },
  ])
  expect(open(final).querySelector('p')!.textContent).toBe('One green card <there>▶')
})
