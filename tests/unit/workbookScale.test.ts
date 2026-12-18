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
