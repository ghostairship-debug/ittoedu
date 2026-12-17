// @vitest-environment node
import { expect, it } from 'vitest'
import { programDataContext } from '../../src/main/workbench/execution/programDataContext'
import type { ToolTarget } from '../../src/shared/workbench/tools'

function textTarget(baseline: string, scope: Record<string, string> = {}): ToolTarget {
  return { kind: 'course-instance', surfaceId: 's', instanceId: 's', authorField: {
    initialValue: baseline, kind: 'text', scope,
    binding: { kind: 'dom', baseline, path: [{ tag: 'strong', index: 0 }] } } }
}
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
  expect(hits.slice(1).map(h => h.text)).toEqual([display.text])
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
