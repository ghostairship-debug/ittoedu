// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { observeInlineText, observedTextField, observedTextPatch, observedTextSetup } from '../../src/shared/html/observedText'

function open(source: string, editor = true) {
  const html = editor ? '<script>' + observedTextSetup + '</script>' + observeInlineText(markTextOrigins(source)) : source
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const get = (selector: string) => window.document.querySelector<HTMLElement>(selector)!
  const hit = (selector: string) => window.__guolingText.lookup(get(selector).firstChild)
  return { get, window, hit }
}

it('edits only the clicked JSON record after reversing and combining identical items, preserving computed suffixes', () => {
  const src = `<main></main>
    <script type="application/json" id="inventory">
      {"rows":[{"code":1,"caption":"Ink"},{"code":2,"caption":"Ink"}]}
    </script>
    <script>
      const find = key => document.getElementById(key)
      const contents = JSON.parse(find('inventory').textContent)
      const label = (text, color='blue') => {
        const el = document.createElement('span')
        el.style.color = color
        el.textContent = text
        return el
      }
      const pinned = {caption:'Ink'}
      const queue = [pinned, ...contents.rows.reverse()]
      let count = 0
      function update() { contents.rows[0].caption = "Ink" }
      function render(current) {
        const host = document.querySelector('main')
        host.replaceChildren()
        queue.forEach(item => host.append(label(item.caption + (++count && current === item.code ? ' (sold)' : ''))))
      }
      render(1)
    </script>`
  const { window, hit } = open(src)
  const target = 'span:nth-child(2)'
  expect(window.eval('count')).toBe(3)
  expect(hit('span:last-child')).toBeUndefined()
  const field = observedTextField(src, hit(target), 'Ink')!
  expect(field.key).toBe('caption')
  const value = 'Ink </script> & "sun"'
  const next = field.replace(value)
  expect(next).not.toContain('__guolingText')
  expect(observedTextPatch(src, next)).toBeUndefined()
  const cold = open(next, false)
  const data = JSON.parse(cold.get('#inventory').textContent!)
  expect(data.rows.map((r: { caption: string }) => r.caption)).toEqual(['Ink', value])
  expect(cold.get('main').textContent).toBe('Ink' + value + 'Ink (sold)')
  cold.window.eval('render(2)')
  expect(cold.get(target).textContent).toBe(value + ' (sold)')
  window.eval('update()')
  expect(observedTextField(src, hit(target), 'Ink')).toBeUndefined()
})

it('uses a direct ID selector and leaves ambiguous or unrelated data blocks alone', () => {
  const data = '<script type="application/json" id="menu">[{"note":"lime"}]</script>'
  const code = `<p></p><script>
    const rows = JSON.parse(document.querySelector('#menu').textContent)
    document.querySelector('p').textContent = (rows.length > 1 ? 'first: ' : '') + rows[0].note
  </script>`
  const src = data + code
  const edited = observedTextField(src, open(src).hit('p'), 'lime')!.replace('mint')
  expect(open(edited, false).get('p').textContent).toBe('mint')
  expect(open(data + src).hit('p')).toBeUndefined()
  const unrelated = data + '<script>const f = x => { document.title.textContent = x }; f("lime")</script>'
  expect(observeInlineText(unrelated)).toBe(unrelated)
})
