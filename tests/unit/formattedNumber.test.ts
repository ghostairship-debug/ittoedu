// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveField } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { liveLiteral } from '../../src/shared/html/liveLiteral'

function page(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window.document
}
function field(source: string, selector: string) {
  const el = page(source).querySelector(selector)!
  return liveField(source, liveTarget(el, el.firstChild!))
}

it('updates only the timed record identified by its key, including all reads of the duration', () => {
  const source = `<main></main><output></output><script>
    const runs = [{key:'a',seconds:111},{key:'b',seconds:111}]
    const mmss = n => \`\${String(Math.floor(n / 60)).padStart(2,'0')}:\${String(n % 60).padStart(2,'0')}\`
    document.querySelector('main').innerHTML = runs.map(row =>
      \`<p data-key="\${row.key}"><span class="duration">\${mmss(row.seconds)}</span></p>\`).join('')
    document.querySelector('output').textContent = runs.reduce((total, row) => total + row.seconds, 0)
  </script>`
  const target = field(source, '[data-key=b] span')
  expect(target).toMatchObject({ linkedNumber: true, override: false })
  const next = target!.replace('02:11')
  const doc = page(next)
  expect(doc.querySelector('main')?.textContent).toBe('01:5102:11')
  expect(doc.querySelector('output')?.textContent).toBe('242')
  expect(() => target!.replace('02:65')).toThrow()
  expect(() => target!.replace('02:05<svg>')).toThrow()
  expect(liveLiteral(next, { tag: 'span', selector: '.duration', text: '02:11' })).toBeUndefined()
  expect(field(source.replace('n % 60', 'n % 61'), '[data-key=a] span')).toBeUndefined()
  expect(field(source.replace('const mmss', 'runs[0].seconds = 87; const mmss'), '[data-key=a] span')).toBeUndefined()
})

it('updates start and length together and does not follow a sorted position or a shared price', () => {
  const source = `<main></main><output></output><script>
    const pad = v => String(v).padStart(2,'0')
    const format = v => pad(Math.floor(v / 60)) + ':' + pad(v % 60)
    const settings = {cost:8}
    const events = [['p','12:30',25,8],['q','11:30',25,8]].map(([key,start,minutes,cost]) => {
      const [h,m] = start.split(':').map(Number)
      const at = h*60 + m
      const end = at + minutes
      return {key,at,cost,period:start+' - '+format(end)}
    }).sort((a,b) => a.at-b.at)
    function card(r) {
      return \`<article id="row-\${r.key}"><time>\${r.period}</time>\${r.cost ? '<i>$'+r.cost+'</i>' : ''}</article>\`
    }
    document.querySelector('main').innerHTML = events.map(card).join('')
    document.querySelector('output').textContent = events[0].cost * 2
  </script>`
  const time = field(source, '#row-p time')
  expect(time).toMatchObject({ linkedNumber: true })
  expect(() => time!.replace('12:30 - 12:15')).toThrow()
  const earlier = time!.replace('11:05 - 11:20')
  const cost = field(earlier, '#row-p i')
  expect(cost).toMatchObject({ linkedNumber: true })
  const doc = page(cost!.replace('$9.5'))
  expect(doc.querySelector('main')?.textContent).toBe('11:05 - 11:20$9.511:30 - 11:55$8')
  expect(doc.querySelector('output')?.textContent).toBe('19')
  expect(field(source.replace("'+r.cost+'", "'+settings.cost+'"), '#row-p i')).toBeUndefined()
})

it('recognizes a duration formatted in an individual info cell and ignores user-input totals', () => {
  const source = `<main></main><output></output><script>
    const config = {minutes:30}
    document.querySelector('main').innerHTML = [['a','Length'], ['b',\`about \${config.minutes} min\`]].map(([k,v]) =>
      \`<b class="cell">\${v}</b>\`).join('')
    document.querySelector('output').textContent = config.minutes * 2
  </script>`
  const cell = field(source, 'b:nth-child(2)')
  expect(cell).toMatchObject({ linkedNumber: true })
  const updated = page(cell!.replace('about 40 min'))
  expect(updated.querySelector('main')?.textContent).toBe('Lengthabout 40 min')
  expect(updated.querySelector('output')?.textContent).toBe('80')
  expect(field(source.replace('config.minutes}', 'config.minutes * window.innerWidth}'), 'b:nth-child(2)')).toBeUndefined()
})

it('follows generated accessible labels to the matching row, even when two amounts are identical', () => {
  const source = `<main></main><script>
    const records = [{name:'East',qty:12}, {name:'West',qty:12}]
    records.forEach(row=>{
      const item = document.createElement('article')
      item.className = 'stock'
      item.setAttribute('aria-label', row.name + ' ' + row.qty + ' units')
      item.innerHTML = \`<b class="quantity">\${row.qty} units</b>\`
      document.querySelector('main').append(item)
    })
  </script>`
  const qty = field(source, '.stock[aria-label="West 12 units"] b')
  expect(qty).toMatchObject({ linkedNumber: true, override: false })
  const updated = qty!.replace('20 units')
  const doc = page(updated)
  expect(doc.querySelector('.stock[aria-label="West 20 units"] b')?.textContent).toBe('20 units')
  expect(doc.querySelector('.stock[aria-label="East 12 units"] b')?.textContent).toBe('12 units')
  expect(field(updated, '.stock[aria-label="West 20 units"] b')).toMatchObject({ linkedNumber: true })
  const template = source.replace("row.name + ' ' + row.qty + ' units'", '`${row.name} ${row.qty} units`')
  expect(field(template, '.stock[aria-label="East 12 units"] b')).toMatchObject({ linkedNumber: true })
  const target = { tag: 'b', selector: '.stock[aria-label="West 12 units"] > .quantity', text: '12 units' }
  expect(liveLiteral(source.replace('row.name +', 'window.name +'), target)).toBeUndefined()
  expect(liveLiteral(source.replace('item.innerHTML', 'item.ariaLabel = window.name; item.innerHTML'), target)).toBeUndefined()
  expect(liveLiteral(source.replace('East','West'), target)).toBeUndefined()
})
