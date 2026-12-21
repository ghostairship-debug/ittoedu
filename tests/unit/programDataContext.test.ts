// @vitest-environment node
import { expect, it } from 'vitest'
import { programDataContext, programValueLocations } from '../../src/shared/html/programDataContext'
import { writeProgramCell, writeProgramValue } from '../../src/shared/html/programDataRows'
import type { ToolTarget } from '../../src/shared/workbench/tools'

function textTarget(baseline: string, scope: Record<string, string> = {}): Extract<ToolTarget, { kind: 'course-instance' }> {
  return { kind: 'course-instance', surfaceId: 's', instanceId: 's', authorField: {
    initialValue: baseline, kind: 'text', scope,
    binding: { kind: 'dom', baseline, path: [{ tag: 'strong', index: 0 }] } } }
}

it('keeps the actual visible value when unrelated data happens to match an element attribute', () => {
  const target = textTarget('12', { 'dom:1:data-key': '7' })
  const price = 'const actual={name:"茉莉",n:12};'
  const extra = Array.from({ length: 6 }, (_, index) => 'const extra' + index + '={code:7,count:0};').join('')
  for (const source of [price + extra, extra + price]) {
    const page = script('bill.html', source + 'document.querySelector("strong").textContent=actual.n')
    const values = programValueLocations(page.file.text, target.authorField!)
    expect(values.map(v => v.label)).toEqual(['actual.n'])
    expect(programDataContext([page], [target])[0]?.text).toContain('n:12')
    expect(writeProgramValue(page.file.text, values[0]!, 16)).toBe(page.file.text.replace('n:12', 'n:16'))
  }
})

it('retains parent and nested matches after a signed number is selected again', () => {
  const page = '<script>const actual={n:-2,backup:{code:7,n:-2}}</script>'
  const locations = programValueLocations(page, textTarget('-2', { 'dom:1:data-key': '7' }).authorField!)
  expect(locations.map(m => m.label)).toEqual(['actual.backup.n', 'actual.n'])
  expect(writeProgramValue(page, locations[1]!, 5)).toBe(page.replace('n:-2', 'n:5'))
})

it('keeps equal numbers separate and edits only the source location the author picked', () => {
  const html = '<strong>12</strong><script>const stock={a:{name:"桂花",price:12,units:12},b:{name:"玫瑰",price:12}}</script>'
  const matches = programValueLocations(html, textTarget('12').authorField!)
  expect(matches.map(m => m.label)).toEqual(['stock.a.price', 'stock.a.units', 'stock.b.price'])
  const units = matches[1]!
  expect(units.before).toContain('桂花')
  expect(writeProgramValue(html, units, 15)).toBe(html.replace('units:12', 'units:15'))
  expect(programValueLocations(html, textTarget('12', { 'html:frame': 'child' }).authorField!)).toEqual([])
})

it('ranks the same key first for a person and the assistant without discarding a peer', () => {
  const source = script('work.html', 'let list=[{id:1,title:"咖啡"},{id:2,title:"咖啡"}]')
  const target = textTarget('咖啡', { 'dom:0:data-key': '2' })
  const locations = programValueLocations(source.file.text, target.authorField!)
  expect(locations).toHaveLength(2)
  expect(locations[1]?.before).toContain('id:1')
  const hit = programDataContext([source], [target])[0]!, picked = locations[0]!
  expect(hit.offset + hit.text.indexOf('"咖啡"')).toBe(picked.start)
  const changed = writeProgramValue(source.file.text, picked, '午茶</script>')
  expect(changed.match(/<\/script>/g)).toHaveLength(1)
  expect(programValueLocations(changed, textTarget('午茶</script>').authorField!)[0]?.before).toContain('id:2')
})
function script(path: string, text: string) {
  const prefix = path.endsWith('.html') ? '<p>📦</p><script>' : ''
  return { text, css: false, start: prefix.length,
    file: { path, kind: prefix ? 'html' as const : 'js' as const, text: prefix + text + (prefix ? '</script>' : '') } }
}

it('shows the keyed row and related consuming expressions across files, in exact source coordinates', () => {
  const data = script('data.js', 'export const stock=[{code:11,caption:"可用",free:90},{code:12,caption:"可用",free:50,held:7}]')
  const display = script('main.html', 'for(const row of stock){card.dataset.key=row.code;t.textContent=row.caption;q.textContent=row.free-row.held;}')
  const hits = programDataContext([display, data], [textTarget('可用', { 'dom:1:data-key': '12' })])
  expect(hits[0]).toMatchObject({ place: 'stock', text: '{code:12,caption:"可用",free:50,held:7}', status: expect.stringContaining('候选') })
  expect(hits.slice(1).map(h => h.text)).toEqual(['{code:11,caption:"可用",free:90}', display.text])
  for (const hit of hits) expect(hit.file.text.slice(hit.offset, hit.offset + hit.text.length)).toBe(hit.text)
})

it('includes a short computation applied to the visible field and the declaration path without asserting a data binding', () => {
  const data = script('config.js', 'window.shifts={hours:[{start:"04:20",label:"early"},{start:"14:30",label:"late"}]};')
  const logic = script('main.js', 'function tag(s){return "From "+s} out.textContent=tag(entry.start);')
  const hits = programDataContext([logic, data], [textTarget('14:30')])
  expect(hits).toHaveLength(2)
  expect(hits[0]).toMatchObject({ place: 'window.shifts.hours', text: data.text, status: expect.stringContaining('候选') })
  expect(hits[1]).toMatchObject({ text: logic.text, status: expect.stringContaining('完整脚本') })
})

it('keeps scalar defaults, the alias and a complete calculation with downstream DOM writes in a longer program', () => {
  const data = script('tariff.js', 'window.RATES={currency:"CHF",tax:0.08,products:[{name:"雪松",price:9},{name:"松果",price:5}]};')
  const render = 'function paint(i){const unit=rules.products[i]; title.textContent=unit.name;'
    + 'const net=unit.price*count; const amount=net*(1+rules.tax); total.textContent=rules.currency+amount.toFixed(2)}'
  const app = script('main.html', 'const rules=window.RATES;const unrelated="' + 'x'.repeat(2800) + '";' + render)
  const hits = programDataContext([data, app], [textTarget('松果')])
  expect(hits.map(hit => hit.text)).toEqual([data.text, render, 'rules=window.RATES'])
  expect(programDataContext([data], [textTarget('松果', { 'dom:0:data-key': '5' })])[0]?.text).toBe(data.text)
  for (const { file, offset, text } of hits) expect(file.text.slice(offset, offset + text.length)).toBe(text)
})

it('treats values without independent keys as candidates, does not infer a row from DOM order or parse comments as facts', () => {
  const js = script('deck.js', '// {name:"海盐"}\nwindow.menu=[{ name:"海\\u76d0", n:4 },{ name:"海盐", n:6 }];')
  const hits = programDataContext([js, script('extra.js', 'function broken(')], [textTarget('海盐')])
  expect(hits).toHaveLength(2)
  expect(hits.every(h => h.place === 'window.menu' && h.status.includes('多处匹配'))).toBe(true)
  expect(programDataContext([js], [textTarget('海盐', { 'document:path': 'nested' })])).toEqual([])
})

it('keeps the record evidence small and usable for an unkeyed value after an unrelated embedded image', () => {
  const js = script('deck.js', 'const cards=[{ image:"' + 'x'.repeat(1800) + '", date:`06:50`, score:44 }];')
  const [hit] = programDataContext([js], [textTarget('06:50')])
  expect(hit?.text).toContain('date:`06:50`, score:44')
  expect(hit?.text.length).toBeLessThan(500)
  expect(hit?.status).toContain('节选')
})

it('shows the actual declaration uses and keeps equal choices separate across functions', () => {
  const html = '<script>function live(){const n=30;return n>=32} function old(){const n=30;return n}</script>'
  const values = programValueLocations(html, textTarget('30').authorField!)
  expect(values.map(item => item.label)).toEqual(['live · n', 'old · n'])
  expect(values[0].uses).toEqual(['return n>=32'])
  expect(values[1].uses).toEqual(['return n'])
  expect(values[0].canReadCell).toBe(true)
  const result = writeProgramCell(html, values[0], { sheet: '报名', cell: 'B3' }, 33)
  expect(result).toContain('const n=window.workbook ? window.workbook.sheet("报名").cell("B3") : 33;return n>=32')
  expect(result).toContain('function old(){const n=30;return n}')
})

it('only offers workbook expressions where the page can see the global window', () => {
  const field = textTarget('30').authorField!
  const code = 'function withRange({window}){const n=30;return n} const item={prior:30}'
  expect(programValueLocations(code, field, 'main.js').map(item => [item.label, item.canReadCell]))
    .toEqual([['item.prior', true], ['withRange · n', false]])
  expect(programValueLocations('import window from "./week.js"; const n=30', field, 'main.js')[0].canReadCell).toBe(false)
  expect(programValueLocations('try {} catch(window) {const n=30}', field, 'main.js')[0].canReadCell).toBe(false)
})
