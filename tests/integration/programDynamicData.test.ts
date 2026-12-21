// @vitest-environment node
import { JSDOM } from 'jsdom'
import { writeProgramValue } from '../../src/shared/html/programDataRows'
import { expect, it } from 'vitest'
import { programDataContext, programValueLocations } from '../../src/shared/html/programDataContext'
import { scanHtmlSource } from '../../src/shared/html/htmlSourceScanner'
import type { HtmlAuthorField } from '../../src/shared/html/preview/contracts'

it('ranks the selected key first and edits only that source row when two captions match', () => {
  const html = `<div id="cards"></div><script>
const inventory = [
 {code:"blue",name:"天空",status:"可用",amount:34},
 {code:"green",name:"青草",status:"可用",amount:11}
]
for(const item of inventory){
 const entry=document.createElement("article")
 entry.dataset.key=item.code
 entry.textContent=item.status
 document.getElementById("cards").append(entry)
}
</script>`
  const field: HtmlAuthorField = { kind: 'text', scope: { 'dom:0:data-key': 'green' },
    binding: { kind: 'dom', baseline: '可用', path: [{ tag: 'article', index: 0 }] } }
  const file = { path: 'entry.html', text: html, kind: 'html' as const }
  const script = scanHtmlSource(html).tokens.find(t => t.rawKind === 'script')!.span
  const result = programDataContext([{ file, start: script.start, text: html.slice(script.start, script.end), css: false }],
    [{ kind: 'text', authorField: field }])
  for (const { offset, text } of result) expect(html.slice(offset, offset + text.length)).toBe(text)
  expect(programValueLocations(html, { ...field, scope: { 'html:frame': 'child' } })).toEqual([])
  const source = result.map(r => r.text).join('\n')
  expect(source).toContain('name:"青草",status:"可用",amount:11')
  expect(source).toContain('entry.textContent=item.status')
  expect(result[0]!.text).toContain('青草')
  expect(result[0]!.text).not.toContain('天空')
  const locations = programValueLocations(html, field)
  expect(locations).toHaveLength(2)
  const selected = locations[0]!
  expect(selected.before).toContain('green')
  const updated = writeProgramValue(html, selected, '已借出')
  const { window } = new JSDOM(updated, { runScripts: 'dangerously' })
  try {
    expect(window.document.querySelector('[data-key="green"]')?.textContent).toBe('已借出')
    expect(window.document.querySelector('[data-key="blue"]')?.textContent).toBe('可用')
  } finally { window.close() }
})
