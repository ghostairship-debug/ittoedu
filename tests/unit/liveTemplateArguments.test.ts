// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveLiteral } from '../../src/shared/html/liveLiteral'
import { liveField } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'

function page(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

function change(source: string, selector: string, value: string, index = 0) {
  const el = page(source).document.querySelector(selector)!
  const text = [...el.childNodes].filter(n => n.nodeType === 3)[index]
  const field = liveField(source, liveTarget(el, text))
  expect(field?.override).toBe(false)
  return field!.replace(value)
}

it('follows called page renderers to individual rich text fragments without editing other pages', () => {
  const html = `<main></main><script>
    function heading(title, note='') {
      return \`<header class="banner"><h2>\${title}</h2>\${note ? \`<p class="note">\${note}</p>\` : ''}</header>\`
    }
    function first(){return heading('Alpha<br class="thin">One','A &amp; B<br>Next')}
    function second(){return heading('Beta')}
    function sample(){return heading('Alpha<br>One')}
    window.draw = i => document.querySelector('main').innerHTML = [first,second][i]()
    draw(0)
  </script>`
  const edited = change(change(html, 'h2', 'Two < 3', 1), '.note', 'A & C')
  const win = page(edited)
  expect(win.document.querySelector('h2')?.textContent).toBe('AlphaTwo < 3')
  expect(win.document.querySelector('h2 > br.thin')).toBeTruthy()
  expect(win.document.querySelector('.note')?.textContent).toBe('A & CNext')
  win.draw(1)
  expect(win.document.querySelector('h2')?.textContent).toBe('Beta')
  const probe = (source: string) => liveLiteral(source, { tag: 'h2', selector: '.banner > h2', text: 'One' })
  expect(probe(html.replace("heading('Beta')", "heading('One')"))).toBeUndefined()
  expect(probe(html.replace("heading('Beta')", 'heading(document.title)'))).toBeUndefined()
})

it('maps tuple columns and a second literal table indexed by the same iteration', () => {
  const html = `<main></main><script>
    const items = [['aa','Twin'],['bb','Twin']]
    const labels = ['Red','Blue']
    document.querySelector('main').innerHTML = items.map(([key,title],i) =>
      \`<article class="card \${i === 1 ? 'chosen' : ''}" data-id="\${key}"><b>\${title}</b><i>\${labels[i]}</i></article>\`).join('')
  </script>`
  const edited = change(change(html, '.chosen > b', 'New'), '.chosen > i', 'Green')
  expect(page(edited).document.querySelector('main')?.textContent).toBe('TwinRedNewGreen')
  const mutable = html.replace('</script>', 'labels.reverse()</script>')
  expect(liveLiteral(mutable, { selector: '.card.chosen > i', tag: 'i', text: 'Blue' })).toBeUndefined()
})

it('recognizes a program-added class only with a matching fixed class and keeps computed output intact', () => {
  const html = `<main id="output"></main><script>
    const byId = id => document.getElementById(id)
    byId("output").innerHTML = "left" + "<small>with</small>" + "right" + "<small>and</small>"
    document.body.insertAdjacentHTML("beforeend", '<aside class="chip"><b>Name</b></aside>')
    document.querySelector("aside").classList.toggle("hot", true)
  </script>`
  const edited = change(change(html, '.chip.hot > b', 'Title'), 'small:nth-child(2)', 'plus')
  const doc = page(edited).document
  expect(doc.querySelector('main')?.textContent).toBe('leftwithrightplus')
  expect(doc.querySelector('aside')?.textContent).toBe('Title')
  expect(liveLiteral(html, { selector: '.hot > b', tag: 'b', text: 'Name' })).toBeUndefined()
})

function local(source: string, selector: string, index = 0) {
  const el = page(source).document.querySelector(selector)!
  const text = [...el.childNodes].filter(n => n.nodeType === 3)[index]
  return liveField(source, liveTarget(el, text))
}

it('ties the fixed leading run to an object key while preserving computed sibling runs on reorder', () => {
  const html = `<main></main><script>
    const records = {north:{n:2}, south:{n:4}}
    for (const [key,record] of Object.entries(records)) {
      const cell = document.createElement('article')
      cell.className = 'card ' + key
      cell.innerHTML = '<header><i>' + record.n + '</i><small>Fee <strong>' + record.n + '</strong>' + String(window.name || 'Fee') + '</small></header>'
      document.querySelector('main').append(cell)
    }
  </script>`
  const field = local(html, '.north small')
  expect(field?.override).toBe(true)
  const edited = field!.replace('Cost ')
  const next = local(edited, '.south small')!.replace('Price ')
  const reordered = next.replace('north:{n:2}, south:{n:4}', 'south:{n:7}, north:{n:3}')
  const doc = page(reordered).document
  expect(doc.querySelector('.north small')?.textContent).toBe('Cost 3Fee')
  expect(doc.querySelector('.south small')?.textContent).toBe('Price 7Fee')
  expect(local(html, '.north small', 1)).toBeUndefined()
  const state = html.replace("'card ' + key", "'card ' + (record.n < 3 ? 'active' : 'idle')")
  expect(local(state, '.active small')).toBeUndefined()
})

it('recognizes a fixed fragment inside a priced branch under a record ID, never an index', () => {
  const html = `<main></main><script>
    const offers = [{id:"aa",amount:10}, {id:"bb",amount:20}, {id:"cc",amount:0}]
    function render(item, i) {
      return \`<article id="offer-\${item.id}"><div class="cost">\${item.amount ? '<b>$' + item.amount + '<small> each</small></b>' : '<em>Free</em>'}</div></article>\`
    }
    document.querySelector('main').innerHTML = offers.map(render).join('')
  </script>`
  const field = local(html, '#offer-bb small')
  expect(field?.override).toBe(true)
  const doc = page(field!.replace(' per seat')).document
  expect(doc.querySelector('main')?.textContent).toBe('$10 each$20 per seatFree')
  expect(local(html.replace('offer-${item.id}', 'offer-${i}'), '#offer-1 small')).toBeUndefined()
})
