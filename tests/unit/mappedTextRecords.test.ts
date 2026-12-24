// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { markTextOrigins } from '../../src/shared/html/htmlTextOrigin'
import { observeInlineText, observedTextField, observedTextSetup } from '../../src/shared/html/observedText'

function open(source: string, editor = true) {
  const html = editor ? '<script>' + observedTextSetup + '</script>' + observeInlineText(markTextOrigins(source)) : source
  const { window } = new JSDOM(html, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const get = (selector: string) => window.document.querySelector<HTMLElement>(selector)!
  function field(selector: string) {
    const node = get(selector).firstChild!
    const hit = window.__guolingText.lookup(node)
    return hit && observedTextField(source, hit, node.textContent!)
  }
  return { get, field, window }
}

it('keeps the projected name through a literal key list, omitting only an actually empty prefix', () => {
  const html = '<main></main><script>const items={a:{name:"北"},b:{name:"南"}}, marks={b:true};' +
    'document.querySelector("main").innerHTML=["a","b"].map(k=>`<b>${marks[k]?"✓ ":""}${items[k].name}</b>`).join("")</script>'
  const page = open(html)
  const updated = page.field('b:first-child')!.replace('西')
  expect(open(updated, false).get('main').textContent).toBe('西✓ 南')
  expect(page.field('b:last-child')).toBeFalsy()
})

it('tracks identical factory arguments by returned object and leaves derived labels alone', () => {
  const html = '<main></main><script>function create(title,n){return {name:title, left: 10-n}}' +
    'const rows={a:create("海报",2),b:create("海报",4)};' +
    'for(const item of Object.values(rows).reverse()){const div=document.createElement("div");' +
    'div.innerHTML="<b>"+item.name+"</b><i>"+item.left+"</i>";document.querySelector("main").append(div)}</script>'
  const page = open(html)
  const after = page.field('div:first-child b')!.replace('晚场')
  expect(after).toContain('a:create("海报",2),b:create("晚场",4)')
  expect(page.field('div:first-child i')).toBeFalsy()
  expect(open(after, false).get('main').textContent).toBe('晚场6海报8')
})

it('preserves the parent and child identities through a global assignment and alias', () => {
  const html = `<h2></h2><b></b><script>
    window.manifest = { title: 'Volume', pieces: [{ caption:'Volume' }] }
  </script><script>
    const ref = window.manifest
    document.querySelector('h2').textContent = ref.title
    document.querySelector('b').textContent = ref.pieces[0].caption
  </script>`
  const title = open(html).field('h2')!.replace('Cover')
  const caption = open(title).field('b')!.replace('Page')
  const cold = open(caption, false)
  expect(cold.get('h2').textContent).toBe('Cover')
  expect(cold.get('b').textContent).toBe('Page')
})

it('writes the original tuple after sorting, including markup with icons and void elements', () => {
  const html = `<main></main><script>
    let invocations = 0
    const samples = [['b','Ink',3],['a','Ink',4]].map(([ref, paint, n]) => {
      const total = n * 2
      return { code: ref, shade: paint, total }
    }).sort((x,y) => x.code.localeCompare(y.code))
    function strip(row) {
      invocations++
      return \`<section id="\${row.code}"><svg><path d="M0 0h2"/><g/></svg><span>\${row.shade}</span><br><i>\${row.total}</i></section>\`
    }
    document.querySelector('main').innerHTML = samples.map(strip).join(' ')
    function change() { samples[0].shade = 'Ink' }
  </script>`
  const { field, window } = open(html)
  expect(window.eval('invocations')).toBe(2)
  expect(field('i')).toBeUndefined()
  const edited = field('#a span')!.replace('A < B & C')
  expect(edited).not.toContain('__guolingText')
  const cold = open(edited, false)
  expect(cold.get('#a span').textContent).toBe('A < B & C')
  expect(cold.get('#b span').textContent).toBe('Ink')
  expect(cold.get('#a i').textContent).toBe('8')
  expect(cold.window.eval('samples[0].shade')).toBe('A &lt; B &amp; C')
  window.eval('change()')
  expect(field('#a span')).toBeUndefined()
})

it('observes inline map renderers without treating reassigned destructured values as source data', () => {
  const html = `<main></main><script>
    const list = [['wool']].map(([material]) => {
      return { material }
    })
    document.querySelector('main').innerHTML = list.map(x => \`<b>\${x.material}</b>\`).join('')
  </script>`
  expect(open(html).field('b')?.key).toBe('material')
  expect(open(html.replace('return { material }', 'material = "wool"; return { material }')).field('b')).toBeUndefined()
})
