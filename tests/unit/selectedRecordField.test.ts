// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { liveTarget } from '../../src/shared/html/liveTarget'
import { liveField, readHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { selectedRecordField } from '../../src/shared/html/selectedRecordField'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window
}
function observe(win: ReturnType<typeof open>, selector: string, index = 0) {
  const el = win.document.querySelector(selector)!
  return liveTarget(el, Array.from(el.childNodes).filter(node => node.nodeType === 3)[index])!
}

const options = `<select id="size"><option value="s">S</option><option value="m">M</option></select>
  <select id="other"><option value="m">irrelevant</option></select>
  <strong id="qty">7</strong><output id="total"></output><script>
    const settings = {s:{count:7}, m:{count:7}}
    const read = id => document.getElementById(id)
    window.refresh = size => {
      read('size').value = size
      const chosen = settings[read('size').value]
      read('qty').textContent = chosen.count
      read('total').textContent = chosen.count * 3
    }
    refresh('s')
  </script>`

it('writes the selected option even when two options share a value, and keeps calculations linked', () => {
  const win = open(options)
  win.refresh('m')
  const hit = observe(win, '#qty')
  const field = liveField(options, hit)!
  expect(field.override).toBe(false)
  expect(() => field.replace('8A')).toThrow('数值')
  const next = field.replace('8')
  expect(readHtmlTextOverrides(next)).toHaveLength(0)
  const cold = open(next)
  expect(cold.document.querySelector('#total')?.textContent).toBe('21')
  cold.refresh('m')
  expect(cold.document.querySelector('#total')?.textContent).toBe('24')
  expect(cold.document.querySelector('#qty')?.textContent).toBe('8')
  expect(selectedRecordField(next,hit)).toBeUndefined()
  expect(selectedRecordField(options,{...hit,selectValues:undefined})).toBeUndefined()
  expect(selectedRecordField(options.replace('chosen.count\n', 'chosen.count+0\n'),hit)).toBeUndefined()
  expect(selectedRecordField(options.replace("refresh('s')", "settings.m.count = 7; refresh('s')"),hit)).toBeUndefined()
  expect(selectedRecordField(options+'<script>document.getElementById("qty").textContent="7"</script>',hit)).toBeUndefined()
})

const menu = `<div id="caption" aria-live="polite"></div><script>
  const table = [['Base','Blue'],['Base','Red']]
  const labels = ids => ids.map((choice, i) => table[i][choice])
  window.show = ids => {
    let names = labels(ids)
    document.getElementById('caption').innerHTML = names[0] + '<span> + </span>' + names[1]
  }
  window.warning = () => document.getElementById('caption').innerHTML = 'Base'
  show([0,0])
</script>`

it('traces selected values only within their projected row, across redraw and a second writer', () => {
  const win = open(menu)
  const target = observe(win,'#caption',1)
  const field = liveField(menu,target)!
  expect(field.override).toBe(false)
  expect(field.replace('Pearl & Jade')).toContain("'Pearl & Jade'")
  const next = field.replace('Gold & <br>')
  expect(readHtmlTextOverrides(next)).toHaveLength(0)
  const cold = open(next)
  const node = cold.document.querySelector('#caption')!
  expect(node.textContent).toBe('Base + Gold & <br>')
  expect(node.querySelector('br')).toBeNull()
  expect(selectedRecordField(next,observe(cold,'#caption',1))?.value).toBe('Gold & <br>')
  cold.show([1,1])
  expect(node.textContent).toBe('Blue + Red')
  const revised = liveField(next,observe(cold,'#caption',0))!.replace('Mint')
  const again = open(revised)
  again.show([1,0])
  expect(again.document.querySelector('#caption')!.textContent).toBe('Mint + Gold & <br>')
  win.warning()
  expect(selectedRecordField(menu,observe(win,'#caption'))).toBeUndefined()
})

it('does not pick a data literal by text when the source row, writer or selected value is ambiguous', () => {
  const target = observe(open(menu),'#caption',1)
  for (const variant of [
    menu.replace("'Red'", "'Base'"), menu.replace('table[i]', 'table[1-i]'),
    menu.replace('let names = labels(ids)', "let names = labels(ids); names[1] = 'Base'"),
    menu.replace("innerHTML = 'Base'", "innerHTML = 'Other<i> </i>Base'"),
  ]) expect(selectedRecordField(variant, target)).toBeUndefined()
})
