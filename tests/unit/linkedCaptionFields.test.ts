// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveField } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { tableOutputLabel } from '../../src/shared/html/tableOutputLabel'
import { documentNumberField } from '../../src/shared/html/documentNumberField'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}

function observe(source: string, selector: string) {
  const node = open(source).document.querySelector(selector)!
  return liveTarget(node, node.firstChild)!
}

it('edits the linked category cell, not a stale reading or a second row with the same title', () => {
  const src = `<table><tr><th>West</th><td>28%</td></tr><tr><th>West</th><td id="picked">28%</td></tr></table>
    <output for="picked"></output><script>
    const cell = document.getElementById('picked')
    window.draw = pct => {
      cell.textContent = pct + '%'
      document.querySelector('output').textContent = cell.previousElementSibling.textContent + ' ' + cell.textContent
    }
    draw(45)
    </script>`
  const target = observe(src, 'output')
  const field = liveField(src, target)!
  expect(field.override).toBe(false)
  expect(() => field.replace('East 50%')).toThrow(/读数/)
  const changed = field.replace('A & B <test> 45%')
  const win = open(changed)
  expect(Array.from(win.document.querySelectorAll('th'), t => t.textContent)).toEqual(['West', 'A & B <test>'])
  win.draw(67)
  expect(win.document.querySelector('output')?.textContent).toBe('A & B <test> 67%')
  expect(tableOutputLabel(src.replace('<th>West</th><td id', '<th>West</th><td>West</td><td id'), target)).toBeUndefined()
  expect(tableOutputLabel(src.replace('for="picked"', 'for="other"'), target)).toBeUndefined()
  expect(tableOutputLabel(src.replace('for="picked"', 'for="picked other"'), target)).toBeUndefined()
  expect(tableOutputLabel(src + '<p id="picked"></p>', target)).toBeUndefined()
})

it('writes only fixed template wording while selections and computed values continue to change', () => {
  const src = `<strong id="line"></strong><script>
    window.update = (size, kind, region) => {
      document.getElementById('line').textContent = \`\${size * 3} kg / \${kind} @ \${region} now\`
    }
    update(4, 'rice', 'West')
  </script>`
  const field = liveField(src, observe(src, '#line'))!
  expect(field.override).toBe(false)
  expect(() => field.replace('13 kg / rice @ West now')).toThrow(/联动/)
  expect(() => field.replace('12 kg / flour @ West now')).toThrow(/联动/)
  const updated = field.replace('Pack 12 kg of rice for West! </script> ` ${order}')
  const win = open(updated)
  win.update(6, 'grain', 'South')
  expect(win.document.querySelector('#line')?.textContent).toBe('Pack 18 kg of grain for South! </script> ` ${order}')
  expect(documentNumberField(src, '#line', '12 kg / rice @ barn @ West now')).toBeUndefined()
})
