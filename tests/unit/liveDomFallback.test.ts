// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { liveField, readHtmlTextOverrides, removeHtmlTextOverride } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { createHtmlProjection } from '../../src/shared/html/htmlFrameAuthoring'
import { markGlxStaticText } from '../../src/shared/html/v2/glxStaticText'
import { jsonListField } from '../../src/shared/html/jsonTextRecords'
import { inlineField } from '../../src/renderer/glx/glxInlineTarget'
import { editorHit } from '../../src/renderer/glx/glxSourceEditing'

it('edits the scalar in a parsed list, retaining its type and closure on cold open', () => {
  const src = `<script id="catalog" type="application/json">{"sizes":[32,48],"other":48}</script>
    <main id="choices"></main><output></output><script>
      const data=JSON.parse(document.getElementById('catalog').textContent)
      for(const n of data.sizes) {
        const el = document.createElement('button')
        el.textContent=n
        el.onclick=()=>document.querySelector('output').value=n+1
        document.getElementById('choices').append(el)
      }
    </script>`
  const selected = observe(open(src).document.querySelectorAll('button')[1])
  const field = liveField(src, selected)!
  expect(field.override).toBe(false)
  const next = field.replace('51')
  expect(next).toContain('{"sizes":[32,51],"other":48}')
  const doc = open(next).document
  doc.querySelectorAll('button')[1].click()
  expect(doc.querySelector('output')!.value).toBe('52')
  expect(jsonListField(src.replace('[32,48]', '[48,48]'), selected.selector, '48')).toBeUndefined()
  expect(jsonListField(src.replace('el.textContent=n', 'el.textContent=n*2'), selected.selector, '48')).toBeUndefined()
})

it('distinguishes a computed reset from an identical HTML initializer', () => {
  const source = '<body><b>0</b><strong>0</strong><script>document.querySelector("b").textContent = String([].length)</script>'
  const win = open(markGlxStaticText(source))
  const proof = win.eval('window.__glxStaticText') as { (text: Node | null): boolean; replaced(text: Node | null): boolean }
  expect(proof.replaced(win.document.querySelector('b')!.firstChild)).toBe(true)
  expect(proof(win.document.querySelector('strong')!.firstChild)).toBe(true)
})

it('ignores obsolete GLX descendants after a subtree redraw but retains static and program text', () => {
  const source = `<html><head></head><body>
    <section><span><strong>0</strong></span></section>
    <aside><b>Ready</b></aside><footer>Ready</footer><main></main>
    <script>
      for (const box of document.querySelectorAll('section')) box.innerHTML = '<span><strong>' + [].length + '</strong></span>'
      document.querySelector('aside').innerHTML = '<b>Ready</b>'
      document.querySelector('main').innerHTML = '<i>Extra</i>'
    </script></body></html>`
  const win = open(markGlxStaticText(source))
  const proof = win.eval('window.__glxStaticText') as { (text: Node): boolean | undefined; replaced(text: Node): boolean }
  const hit = (selector: string) => {
    const el = win.document.querySelector(selector)!, node = el.firstChild!
    const path = []
    for (let p: Element | null = el; p; p = p.parentElement)
      path.unshift({ name: p.localName, index: p.parentElement ? Array.from(p.parentElement.children).indexOf(p) : 0,
        id: p.id, className: p.className })
    return editorHit.parse({ type: 'glx.edit.hit', request: 1, path, box: path, text: node.nodeValue, live: observe(el),
      staticRun: proof(node), replacedRun: proof.replaced(node), display: 'inline', translate: 'none',
      inverse: [1, 0, 0, 1], rect: { x: 0, y: 0, width: 50, height: 20 } })
  }
  const weight = hit('strong')
  expect(weight.replacedRun).toBe(true)
  expect(inlineField(source, weight)).toBeUndefined()
  expect(hit('i').replacedRun).toBe(false)
  expect(inlineField(source, hit('footer'))?.replace('Done')).toBe(source.replace('<footer>Ready', '<footer>Done'))
  expect(inlineField(source, hit('b'))?.replace('Wait')).toBe(source.replace("'<b>Ready</b>'", "'<b>Wait</b>'"))
})

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}
function observe(el: Element) {
  return liveTarget(el, el.firstChild)!
}

it('isolates identical captions when paging reuses a list with nested record labels', async () => {
  const src = `<main></main><script>
    const label = ['Collect','later'].join(' ')
    window.draw = ids => document.querySelector('main').innerHTML = '<div>Heading</div>' +
      ids.map(id => '<div class="entry"><p>' + label + '</p><footer><b>' + id +
        ' · parcel</b><button data-key="' + id + '">Open</button></footer></div>').join('')
    draw(['oak','elm'])
  </script>`
  const target = observe(open(src).document.querySelector('p')!)
  expect(target.guard).toEqual({ up: 1, path: [1, 0], text: 'oak · parcel' })
  const revised = liveField(src, target)!.replace('Dispatch')
  const win = open(revised)
  const lines = () => Array.from(win.document.querySelectorAll('p'), p => p.textContent)
  expect(lines()).toEqual(['Dispatch', 'Collect later'])
  win.draw(['pine', 'ash'])
  await Promise.resolve()
  expect(lines()).toEqual(['Collect later', 'Collect later'])
  win.draw(['oak', 'elm'])
  await Promise.resolve()
  expect(lines()).toEqual(['Dispatch', 'Collect later'])
})

it('reuses the same node across navigation, preserving listeners, current data and separate captions', async () => {
  const src = `<footer><b id="page">1 / 2</b></footer><button id="contact"></button><output>0</output>
    <script>
      const button=document.querySelector("button")
      const label = ["Ask", "now"].join(" ")
      button.replaceChildren(document.createTextNode(label))
      button.onclick=()=>document.querySelector("output").textContent="1"
    </script>`
  const doc = open(src).document
  const target = observe(doc.querySelector('button')!)
  expect(liveField(src, target, { nativeOnly: true })).toBeUndefined()
  const text = 'Hello </script><a>'
  const changed = liveField(src, target)!.replace(text)
  const cold = open(changed).document
  const button = cold.querySelector('button')!
  expect(button.textContent).toBe(text)
  expect(cold.querySelector('a')).toBeNull()
  button.click()
  expect(cold.querySelector('output')!.textContent).toBe('1')
  const query = vi.spyOn(cold, 'querySelectorAll')
  await Promise.resolve()
  query.mockClear()
  const status = cold.querySelector('output')!
  for (let i = 0; i < 100; i++) status.textContent = String(i)
  await Promise.resolve()
  expect(query).not.toHaveBeenCalled()
  cold.querySelector('#page')!.textContent = '2 / 2'
  await Promise.resolve()
  expect(button.textContent).toBe('Ask now')
  const both = liveField(changed, observe(button))!.replace('Next')
  const rows = readHtmlTextOverrides(both)
  expect(rows).toHaveLength(2)
  expect(both.match(/id="gl-live-reader"/g)).toHaveLength(1)
  const final = open(both).document
  expect(final.querySelector('button')!.textContent).toBe(text)
  final.querySelector('#page')!.textContent = '2 / 2'
  await Promise.resolve()
  expect(final.querySelector('button')!.textContent).toBe('Next')
  expect(removeHtmlTextOverride(removeHtmlTextOverride(both, rows[0].id), rows[1].id)).toBe(src)
})

it('keeps distinct original captions on a reused unkeyed host in both the live projection and reader', async () => {
  const src = '<section id="slot"></section><script>const names=["Alpha","Beta"];slot.textContent=names.at(0)</script>'
  const doc = open(src).document
  const projection = createHtmlProjection(doc)
  const slot = doc.querySelector('#slot')!
  let next = src
  for (const caption of ['Alpha', 'Beta']) {
    slot.textContent = caption
    const target = observe(slot)
    const after = 'New ' + caption
    next = liveField(next, target)!.replace(after)
    projection.remember(target, caption, after)
    slot.textContent = after
  }
  expect(new Set(readHtmlTextOverrides(next).map(r => r.id)).size).toBe(2)
  const cold = open(next).document.querySelector('#slot')!
  for (const caption of ['Alpha', 'Beta', 'Gamma']) {
    slot.textContent = cold.textContent = caption
    for (const change of projection.changes.values()) projection.apply(change)
    await Promise.resolve()
    expect(slot.textContent).toBe(caption === 'Gamma' ? caption : 'New ' + caption)
    expect(cold.textContent).toBe(slot.textContent)
  }
})

it('changes only the literal around an interpolated count, including escaping and subsequent updates', () => {
  const src = '<main></main><script>window.show=n=>document.querySelector("main").innerHTML=`<b class="notice">Done: ${n}/20 today</b>`;show(3)</script>'
  const target = observe(open(src).document.querySelector('b')!)
  const field = liveField(src, target)!
  expect(field.override).toBe(false)
  expect(() => field.replace('Done: 9/20 today')).toThrow()
  const saved = field.replace('Read 3/20 <next>')
  expect(readHtmlTextOverrides(saved)).toHaveLength(0)
  const win = open(saved)
  win.eval('show(12)')
  expect(win.document.querySelector('b')!.textContent).toBe('Read 12/20 <next>')
  win.eval('show(20)')
  const next = liveField(saved, observe(win.document.querySelector('b')!))!.replace('Read 20/20 now')
  expect(open(next).document.querySelector('b')!.textContent).toBe('Read 3/20 now')
})

it('distinguishes sibling numbering from counters and never overlays runtime output', () => {
  const src = '<div></div><output>Read 3</output><b id="count">1</b><script>document.querySelector("div").innerHTML=[4,8].map((v,i)=>`<button><i>${i+1}</i> Label</button>`).join("")</script>'
  const doc = open(src).document
  const field = (selector: string) => liveField(src, observe(doc.querySelector(selector)!))
  expect(field('output')).toBeUndefined()
  expect(field('#count')).toBeUndefined()
  const saved = field('i')!.replace('A')
  expect(Array.from(open(saved).document.querySelectorAll('i'), el => el.textContent)).toEqual(['A','2'])
})
