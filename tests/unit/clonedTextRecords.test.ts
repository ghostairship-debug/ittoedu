// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { observeInlineText, observedTextField, observedTextSetup } from '../../src/shared/html/observedText'

function open(src: string, editor = true) {
  const html = editor ? '<script>' + observedTextSetup + '</script>' + observeInlineText(src) : src
  const { window } = new JSDOM(html, {
    runScripts: 'dangerously',
    beforeParse(w) { w.structuredClone = structuredClone },
  })
  onTestFinished(() => window.close())
  const get = (sel: string) => window.document.querySelector(sel)!
  function field(sel: string) {
    const node = get(sel).firstChild!
    const hit = window.__guolingText.lookup(node)
    return hit && observedTextField(src, hit, node.textContent!)
  }
  return { get, window, field }
}

it('keeps the actual nested records after cloning, without evaluating getters twice or freezing readings', () => {
  const src = `<b></b><i></i><span></span><small></small>
    <script>
      let count = 0
      const model = () => ({
        heading:'Route', stops:[{alias:'Oak'},{alias:'Oak'}],
        get distance() { count++; return 32 }
      })
      const input = model()
      input.loop = input
      const data = structuredClone(input)
      data.stops.reverse()
      function put(sel,text) { document.querySelector(sel).textContent = text }
      put('b',data.heading || 'Default')
      document.querySelector('i').textContent = data.stops[0].alias ?? 'unknown'
      document.querySelector('span').textContent = data.stops[1].alias
      document.querySelector('small').textContent = data.distance.toFixed(1)
      function update() { data.stops[0].alias = 'Oak' }
    </script>`
  const { field, window } = open(src)
  expect(window.eval('count')).toBe(1)
  expect(window.eval('data.loop === data')).toBe(true)
  expect(field('b')?.key).toBe('heading')
  expect(field('small')).toBeUndefined()
  const next = field('i')!.replace('Elm')
  expect(next).not.toContain('__guolingText')
  const cold = open(next, false)
  expect(cold.get('i').textContent).toBe('Elm')
  expect(cold.get('span').textContent).toBe('Oak')
  expect(cold.window.eval('input.stops[1].alias')).toBe('Elm')
  window.eval('update()')
  expect(field('i')).toBeUndefined()
  expect(field('span')?.key).toBe('alias')
})

it('keeps separate source keys registered on one object and shares local dirtiness across those keys', () => {
  const { window } = open('<p></p>')
  const trace = window.__guolingText
  const input = { title:'Book', chapter:'Wood' }
  trace.record(input, 1, ['title'])
  trace.record(input, 2, ['chapter'])
  const clone = trace.copy(input, structuredClone(input))
  expect(trace.get(clone, 'title').record.id).toBe(1)
  expect(trace.get(clone, 'chapter').record.id).toBe(2)
  trace.touch(clone, 'title')
  expect(trace.get(clone, 'title').record.dirty.has('title')).toBe(true)
  expect(trace.get(input, 'title').record.dirty.size).toBe(0)
})
