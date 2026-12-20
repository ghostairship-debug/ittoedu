import { expect, it } from 'vitest'
import { workbookScale } from '../../src/core/course/workbookScale'

const html = `<style>#pool::after { background-size:calc(100% / var(--blocks)) 100% }</style>
<div id="pool"><b class="red"></b><b class="blue"></b><i id="cut"></i></div>
<script>
const total = sheet.cell('A1')
document.querySelector('#pool').style.setProperty('--blocks', total)
document.querySelector('#pool .red').style.width = percent(start / total)
document.querySelector('#pool .blue').style.width = percent(extra / total)
document.getElementById('cut').style.left = percent(min == null ? ratio : min / total)
const verdict = (start + extra) / total > ratio
</script>`

it('rescales the CSS track, both series and reference together without retargeting the business rule', () => {
  const first = workbookScale(html)!.change(120)
  const second = workbookScale(first)!.change(150)
  expect(workbookScale(second)?.maximum).toBe(150)
  expect(second).toContain('const verdict = (start + extra) / total > ratio')
  expect(second).toContain('percent((min == null ? ratio : min / total) * total / Math.max(total, 150))')
  expect(workbookScale(second)!.change()).toBe(html)
})

it('leaves mixed coordinate systems and independently redrawn marks to the author', () => {
  expect(workbookScale(html.replace('extra / total', 'extra / limit'))).toBeUndefined()
  expect(workbookScale(html.replace('min / total', 'min / other'))).toBeUndefined()
  expect(workbookScale(html.replace('class="red"', 'class="green"'))).toBeUndefined()
})

const fixed = `<script>
const rows = [{ total: 15, quota: 17 }]
const ceiling = 18
const cost = 18
for (const r of rows) {
  bar.style.width = r.total / ceiling * 100 + '%'
  marker.style.left = r.quota / ceiling * 100 + '%'
  button.disabled = r.total >= r.quota
}
for (let k=0; k<=ceiling; k+=3) {
  const label = document.createElement('i')
  label.innerText = k
  ruler.append(label)
}
function other(ceiling) { return ceiling >= cost }
</script>`

it('keeps the tick count on a shared program axis and changes neither the business comparison nor a shadowed name', () => {
  const axis = workbookScale(fixed)!
  expect(axis).toMatchObject({ maximum: 18, divisions: 6 })
  const changed = axis.change(30)
  expect(changed).toContain('button.disabled = r.total >= r.quota')
  expect(changed).toContain('function other(ceiling) { return ceiling >= cost }')
  expect(workbookScale(changed)?.maximum).toBe(30)
  const smaller = workbookScale(changed)!.change(12)
  const render = (html: string) => {
    const ruler = [] as { innerText: number }[], marker = { style: {} }, bar = { style: {} }, button = {}
    const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'))
    new Function('document', 'ruler', 'marker', 'bar', 'button', script)({ createElement: () => ({}) },
      { append: (label: typeof ruler[number]) => ruler.push(label) }, marker, bar, button)
    return { ticks: ruler.map(i => i.innerText), marker, bar, button }
  }
  expect(render(changed)).toMatchObject({ ticks: [0, 5, 10, 15, 20, 25, 30], bar: { style: { width: '50%' } } })
  expect(render(smaller)).toMatchObject({ ticks: [0, 3, 6, 9, 12, 15, 18], button: { disabled: false } })
  expect(render(smaller.replace('quota: 17', 'quota: 23'))).toMatchObject({ ticks: [0, 4, 8, 12, 16, 20, 24] })
  expect(workbookScale(smaller)?.change(30)).toBe(changed)
})

it('does not retarget a decision, a data iteration or an independent denominator as a visual scale', () => {
  expect(workbookScale(fixed.replace('r.total >= r.quota', 'r.total >= ceiling'))).toBeUndefined()
  expect(workbookScale(fixed.replace('r.quota / ceiling', 'r.quota / cost'))).toBeUndefined()
  expect(workbookScale(fixed.replace('ruler.append(label)', 'submit(k)'))).toBeUndefined()
  expect(workbookScale(fixed.replace('bar.style.width', 'result'))).toBeUndefined()
  expect(workbookScale(fixed.replace('bar.style', 'if (r.hidden) continue; bar.style'))).toBeUndefined()
  expect(workbookScale(fixed.replace('bar.style', 'if (r.visible) bar.style'))).toBeUndefined()
  expect(workbookScale(fixed + '<script src="rules.js"></script>')).toBeUndefined()
  expect(workbookScale('<body onload="' + fixed.slice(8, -9).replace('<=', '&lt;=') + '">')).toBeUndefined()
  expect(workbookScale(fixed + fixed.replaceAll('ceiling', 'otherMax'))).toBeUndefined()
})
