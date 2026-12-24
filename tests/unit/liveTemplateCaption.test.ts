// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveField, readHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { captionAroundNumber } from '../../src/shared/html/liveLiteral'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

function edit(source: string, selector: string, value: string) {
  const el = open(source).document.querySelector(selector)!
  const field = liveField(source, liveTarget(el, el.firstChild))
  expect(field).toMatchObject({ linkedNumber: true, override: false })
  return field!.replace(value)
}

it('changes the shared label in a conditional row while retaining the fallback and every calculation', () => {
  const source = `<main></main><script>
    function render(row) {
      return \`<p id="job-\${row.id}"><b class="state">\${row.left ? 'Pending ' + row.left + ' items' : 'Pending 0 items'}</b></p>\`
    }
    window.draw = n => document.querySelector('main').innerHTML =
      [{id:'a',left:n},{id:'b',left:8},{id:'c',left:0}].map(render).join('')
    draw(5)
  </script>`
  const next = edit(source, '#job-a b', 'Still 5 files')
  expect(readHtmlTextOverrides(next)).toHaveLength(0)
  const win = open(next)
  win.draw(3)
  expect(Array.from(win.document.querySelectorAll('b'), b => b.textContent))
    .toEqual(['Still 3 files', 'Still 8 files', 'Pending 0 items'])
  expect(() => edit(source, '#job-a b', 'Pending 7 items')).toThrow('程序生成的数字')
  expect(captionAroundNumber(source, { selector: '#job-c > .state', text: 'Pending 0 items', tag: 'b' })).toBeUndefined()
})

it('binds the selected record text separately from a shared label and leaves the operand live', () => {
  const source = `<section></section><script>
    const rows = {first: { name: 'Oak', n: 3 }, second: { name: 'Oak', n: 3 }}
    const read = item => item.n - 1
    for (const [key, item] of Object.entries(rows)) {
      const area = document.createElement('article')
      area.className = 'row ' + key
      area.innerHTML = '<b>' + item.name + ' has ' + read(item) + ' tasks</b>'
      area.onclick = () => document.title = item.name
      document.querySelector('section').append(area)
    }
  </script>`
  const changed = edit(source, '.second b', 'Elm has 2 tasks')
  const win = open(changed)
  expect(win.document.querySelector('.first b')!.textContent).toBe('Oak has 2 tasks')
  win.document.querySelector<HTMLElement>('.second')!.click()
  expect(win.document.title).toBe('Elm')
  const renamed = edit(changed, '.first b', 'Oak • 2 entries')
  expect(open(renamed).document.querySelector('.second b')!.textContent).toBe('Elm • 2 entries')
  expect(captionAroundNumber(source, { selector: '.row > b', tag: 'b', text: 'Oak has 2 tasks' })).toBeUndefined()
  expect(() => edit(source, '.first b', 'Oak has 0 tasks')).toThrow('程序生成的数字')
})

it('edits a host with a conditional suffix and child elements without touching the program', () => {
  const source = `<main id="stage"></main><script>
    const stage = document.getElementById('stage')
    window.draw = (n, extra) => {
      stage.innerHTML = \`Reached \${n}/9 goals\${extra ? ' &amp; 2 awards' : ''}<i class="pin">+</i>\`
    }
    draw(3, false)
  </script>`
  const saved = edit(source, 'main', "It's <done> 3/9 targets")
  const win = open(saved)
  win.draw(5, true)
  const main = win.document.querySelector('main')!
  expect(main.firstChild!.nodeValue).toBe("It's <done> 5/9 targets & 2 awards")
  expect(main.childElementCount).toBe(1)
  const revised = edit(saved.replace('draw(3, false)', 'draw(5, true)'), 'main', "It's <done> 5/9 targets & 2 extras")
  const other = open(revised)
  expect(other.document.querySelector('main')!.textContent).toBe("It's <done> 5/9 targets & 2 extras+")
  other.draw(4, false)
  expect(other.document.querySelector('main')!.textContent).toBe("It's <done> 4/9 targets+")
  const multiple = source.replace('draw(3, false)', 'stage.textContent = window.name; draw(3, false)')
  expect(captionAroundNumber(multiple, { tag: 'main', selector: '#stage', text: 'Reached 3/9 goals' })).toBeUndefined()
})
