// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { documentNumberField } from '../../src/shared/html/documentNumberField'
import { liveField } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'

function browser(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

function edit(source: string, selector: string, value: string) {
  const el = browser(source).document.querySelector(selector)!
  const field = liveField(source, liveTarget(el, el.firstChild))
  expect(field?.override).toBe(false)
  expect(field && 'linkedNumber' in field && field.linkedNumber).toBe(true)
  return field!.replace(value)
}

it('edits the bound numeric const and its text while a computed counter remains live', () => {
  const html = `<b id="level"></b><i id="seen"></i><script>
    const cap = 2
    ;(() => {
      const cap = 2
      const level = document.getElementById('level')
      level.textContent = 'Reach ' + cap + ' points'
      const marks = []
      window.add = () => {
        marks.push(1)
        document.querySelector('#seen').textContent = 'You have ' + marks.length + ' points'
        return marks.length >= cap
      }
      add()
    })()
  </script>`
  const revised = edit(html, '#level', 'Get 3 stars')
  expect(revised).toContain("level.textContent = 'Get ' + cap + ' stars'")
  expect(revised).toContain('const cap = 2')
  expect(() => edit(revised, '#seen', 'You have 5 points')).toThrow('程序生成的数字')
  const final = edit(revised, '#seen', 'Total 1 stars')
  const win = browser(final)
  expect(win.document.querySelector('#level')?.textContent).toBe('Get 3 stars')
  expect(win.add()).toBe(false)
  expect(win.add()).toBe(true)
  expect(win.document.querySelector('#seen')?.textContent).toBe('Total 3 stars')
})

it('retains signs and string types and escapes both script and template delimiters', () => {
  const html = `<p id="temp"></p><b id="code"></b><script>
    const threshold = -2.5, pin = '03'
    document.querySelector('#temp').textContent = \`Low \${threshold} °C\`
    document.getElementById('code').textContent = 'Box ' + pin
    window.read = () => [threshold, pin]
  </script>`
  const text = "It's \`${cold}\` -4.75 </script>"
  const revised = edit(edit(html, '#temp', text), '#code', 'Shelf 004 left')
  const win = browser(revised)
  expect(win.read()).toEqual([-4.75, '004'])
  expect(win.document.querySelector('#temp')?.textContent).toBe(text)
  expect(win.document.querySelector('#code')?.textContent).toBe('Shelf 004 left')
  expect(browser(edit(revised, '#code', 'Rack 11 right')).read()).toEqual([-4.75, '11'])
  expect(() => edit(revised, '#temp', 'Cold 0002 °C')).toThrow('数值字段')
})

it('keeps multiple computed values live when replacing their surrounding labels', () => {
  const html = `<b id="pair"></b><b id="span"></b><b id="alarm"></b><script>
    const get = id => document.getElementById(id)
    window.refresh = (n, time) => {
      get('pair').textContent = "Made " + n + " pieces, sold " + (n-1) + " pieces"
      get('span').textContent = \`From \${n} to \${n+2}, max 90\`
      get('alarm').textContent = (time || "09:30") + " opens"
    }
    refresh(4)
  </script>`
  const revised = edit(edit(edit(html, '#pair', 'Built 4, shipped 3 today'),
    '#span', 'Range 4 through 6 of 90'), '#alarm', 'Starts at 09:30')
  const win = browser(revised)
  win.refresh(8, '12:45')
  expect(win.document.body.firstChild?.textContent).toBe('Built 8, shipped 7 today')
  expect(win.document.getElementById('span')?.textContent).toBe('Range 8 through 10 of 90')
  expect(win.document.getElementById('alarm')?.textContent).toBe('Starts at 12:45')
  expect(() => edit(html, '#pair', 'Made 5 pieces, sold 3 pieces')).toThrow('程序生成的数字')
  expect(documentNumberField(html, '#span', 'From 4 to 6, max 80')).toBeUndefined()
})

it('rejects a different active value, shadowed IDs, multiple writes and an unlabelled computed total', () => {
  const html = `<p id="score"></p><script>
    const base = 2
    document.getElementById("score").textContent = "Best " + base
  </script>`
  const match = (source: string, value = 'Best 2') => documentNumberField(source, '#score', value)
  expect(match(html, 'Best 4')).toBeUndefined()
  expect(match('<b id="score"></b>' + html)).toBeUndefined()
  expect(match(html + '<script>document.querySelector("p#score").innerText = window.name</script>')).toBeUndefined()
  expect(match(html.replace('"Best " + base', 'base * 3'), '6')).toBeUndefined()
  const calculated = match(html.replace('base = 2', 'base = 1 + 1'))
  expect(() => calculated!.replace('Best 3')).toThrow('程序生成的数字')
  const sum = html.replace('"Best " + base', 'base + 1 + " items"')
  const revised = edit(sum, '#score', 'Left 3 items').replace('base = 2', 'base = 4')
  expect(browser(revised).document.querySelector('#score')?.textContent).toBe('Left 5 items')
})
