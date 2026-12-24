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

it('follows an indexed renderer table only at a rendered invocation and keeps repeated helper arguments separate', () => {
  const html = `<main id="paper"></main><script>
    const heading = (title) => \`<header class="mast"><h2>\${title}</h2></header>\`
    const sheets = []
    sheets[1] = () => heading('Second')
    sheets[0] = () => heading('First <em>edition</em>') + '<p class="intro">Keep this</p>'
    function unused() {
      const sheets = [() => heading('Second')]
      return sheets[0]()
    }
    window.draw = index => document.getElementById('paper').innerHTML = sheets[index]()
    draw(1)
  </script>`
  const edited = change(html, '.mast h2', 'Only this <sheet>')
  expect(edited).toBe(html.replace("heading('Second')", "heading('Only this &lt;sheet&gt;')"))
  const win = page(edited)
  expect(win.document.querySelector('h2')?.textContent).toBe('Only this <sheet>')
  win.draw(0)
  expect(win.document.querySelector('em')?.textContent).toBe('edition')
  expect(win.document.querySelector('.intro')?.textContent).toBe('Keep this')
  const target = { tag:'h2', selector:'.mast > h2', text:'Second' }
  expect(liveLiteral(html.replace('sheets[index]()', 'sheets[0]()'), target)).toBeUndefined()
  expect(liveLiteral(html.replace('First <em>edition</em>', 'Second'), target)).toBeUndefined()
  expect(liveLiteral(html.replace('First <em>edition</em>', 'Second').replace('sheets[index]()', 'sheets[1]()'), target)?.from)
    .toBe(html.indexOf("heading('Second')") + "heading('".length)
  for (const mutation of ['sheets.reverse()', 'sheets[1] = () => heading("Other")', 'const alias = sheets; alias.pop()'])
    expect(liveLiteral(html.replace('draw(1)', mutation + ';draw(1)'), target)).toBeUndefined()
  expect(liveLiteral(html.replace('sheets[1] =', 'if (window.name) sheets[1] ='), target)).toBeUndefined()
})

it('retains a table anchor through map and join, editing the displayed property without changing its namesake', () => {
  const html = `<main></main><script>
    const rows = [{label:"Leaf",icon:"Leaf"},{label:"Oak",icon:"Oak"}]
    const panels = [() => '<p class="empty">Nothing</p>']
    panels[1] = () => \`<div class="roster"><table><tbody>\${rows.map(row =>
      \`<tr><td>\${row.label}</td></tr>\`).join('')}</tbody></table></div>\`
    document.querySelector('main').innerHTML = panels[1]()
  </script>`
  const edited = change(html, '.roster td', 'Lime')
  expect(edited).toBe(html.replace('label:"Leaf"', 'label:"Lime"'))
  expect(page(edited).document.querySelector('tbody')?.textContent).toBe('LimeOak')
  const target = { tag:'td', selector:'.roster > table > tbody > tr:nth-child(1) > td', text:'Leaf' }
  expect(liveLiteral(html.replace('label:"Oak"', 'label:"Leaf"'), target)).toBeUndefined()
  expect(liveLiteral(html.replace('row.label', 'row.icon'), target)?.from).toBe(html.indexOf('icon:"Leaf"') + 'icon:"'.length)
  const plain = html.replace(' class="roster"', '')
  expect(change(plain, 'td', 'Lime')).toBe(plain.replace('label:"Leaf"', 'label:"Lime"'))
  const keyed = html.replace('<td>', '<td data-value="${row.label}">')
  const cell = page(keyed).document.querySelector('td')!
  const keyedField = liveLiteral(keyed, { ...liveTarget(cell,cell.firstChild!)!, text:'Leaf' })
  expect(keyedField?.shared).toBe(true)
  expect(keyedField?.replace('Lime')).toBe(keyed)
})

it('pairs a static caption with its own call arguments, refusing a computed caption with the same control key', () => {
  const html = `<main></main><script>
    const button = (action,caption,style='chip') =>
      \`<button class="\${style}" data-command="\${action}">\${caption}</button>\`
    const panels = []
    panels[0] = () => button('open', 'Again', 'chip active') + button('reset', 'Again')
    panels[1] = () => button('answer', document.title || 'Again')
    window.choose = i => document.querySelector('main').innerHTML = panels[i]()
    choose(0)
  </script>`
  const text = (source:string, selector:string) => liveLiteral(source, { tag:'button', selector, text:'Again' })
  const open = 'button.chip.active[data-command="open"]'
  const edit = text(html, open)
  expect(edit?.shared).toBe(false)
  expect(edit?.replace('Go')).toBe(html.replace("'open', 'Again'", "'open', 'Go'"))
  expect(text(html,'button.chip.active')).toBeUndefined()
  expect(text(html,'button.chip[data-command="answer"]')).toBeUndefined()
  expect(text(html.replace("'answer'", "'open'"), open)).toBeUndefined()
  expect(text(html.replace("'answer'", "window.name"), open)).toBeUndefined()
  expect(text(html.replace("'answer'", "'open'"), 'button.chip[data-command="reset"]')?.replace('Retry'))
    .toContain("button('reset', 'Retry')")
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

it('edits the exact keyed row and column, keeping numeric values and numeric-looking text distinct', () => {
  const html = `<main></main><script>
    const rows = [{label:'A',age:'12',score:12},{label:'B',age:'12',score:12}]
    const fields = ['age','score']
    const encode = x => String(x).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
    const shown = (r,c) => !r || !c
    document.querySelector('main').innerHTML = rows.map((p,r) =>
      \`<div>\${fields.map((k,c) => \`<button data-row="\${r}" data-col="\${c}">\${shown(r,c) ? encode(p[k]) : '?'}</button>\`).join('')}</div>\`).join('')
    window.points = () => rows[0].score + 1
  </script>`
  const age = '[data-row="1"][data-col="0"]'
  const score = '[data-row="0"][data-col="1"]'
  const revised = change(html, age, '17')
  expect(revised).toBe(html.replace("label:'B',age:'12'", "label:'B',age:'17'"))
  const edited = change(revised, score, '-3.5')
  expect(edited).toBe(revised.replace('score:12', 'score:-3.5'))
  expect(page(edited).points()).toBe(-2.5)
  expect(() => local(edited, score)!.replace('7 points')).toThrow('数值字段')
  expect(page(change(edited, score, '7')).points()).toBe(8)
  const probe = (source:string, selector:string, text:string) => liveLiteral(source, { selector:'button' + selector, tag:'button', text })
  expect(probe(html, '[data-row="1"][data-col="1"]', '?')).toBeUndefined()
  expect(probe(html.replace('encode(p[k])', 'encode(p[k] + 1)'), score, '13')).toBeUndefined()
  expect(probe(html.replace("'<':'&lt;'", "'<':'&gt;'"), score, '12')).toBeUndefined()
  expect(probe(html.replace('encode(p[k])', 'r'), score, '0')).toBeUndefined()
})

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

it('associates numeric object fields with their own keyed row even when labels and totals match', () => {
  const html = `<main></main><script>
    const items = {red:{used:4},gold:{used:4}}
    for (const [key,item] of Object.entries(items)) {
      const cell = document.createElement('div')
      cell.className = 'meter ' + key
      cell.innerHTML = '<span>Used <b>' + item.used + '</b></span><i>' + (8 - item.used) + '</i>'
      document.querySelector('main').append(cell)
    }
  </script>`
  const edited = change(html, '.gold b', '5')
  expect(edited).toBe(html.replace('gold:{used:4}', 'gold:{used:5}'))
  const labeled = html.replace("'<span>Used <b>'", "'<span>Used <b> / limit '")
  expect(change(labeled, '.gold b', ' / limit 12')).toBe(labeled.replace('gold:{used:4}', 'gold:{used:12}'))
  expect(page(edited).document.querySelector('main')?.textContent).toBe('Used 44Used 53')
  const probe = (source:string, tag:string) => liveLiteral(source, { selector:'.meter.gold > ' + tag, tag, text:'4' })
  expect(probe(html, 'i')).toBeUndefined()
  expect(probe(html.replace('const cell', 'item.used++; const cell'), 'b')).toBeUndefined()
  expect(probe(html.replace('for (const', 'items.gold.used = 7; for (const'), 'b')).toBeUndefined()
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
