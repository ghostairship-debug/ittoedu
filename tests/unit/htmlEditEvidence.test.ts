// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlEditEvidence } from '../../src/main/workbench/execution/htmlEditEvidence'

it('samples authored body text, separating an exact source hit from ambiguous ones', () => {
  const evidence = htmlEditEvidence('<title>页名</title><style>b{color:red}</style><h1>A &amp; B</h1>'
    + '<b>同名</b><b>同名</b><template>模板</template><p>未抽样</p>')
  expect(evidence).toEqual({
    scope: 'source-sample', directEdit: 'untested',
    text: { total: 4, sampled: 3, mapped: 1, unresolved: 2 }, dataRows: 0,
    examples: [{ text: 'A & B', mapped: true }, { text: '同名', mapped: false, reason: 'ambiguous' },
      { text: '同名', mapped: false, reason: 'ambiguous' }],
  })
})

it('does not count script-overwritten source text as an editable hit', () => {
  const evidence = htmlEditEvidence('<span id="out">初值</span><script>document.getElementById("out").textContent = Date.now()</script>')
  expect(evidence).toMatchObject({ text: { mapped: 0, unresolved: 1 },
    examples: [{ text: '初值', mapped: false, reason: 'script-overwrites-text' }] })
})

it('distinguishes source data rows from runtime instances without executing authored code', () => {
  const evidence = htmlEditEvidence('<ul id="list"></ul><script>const items=[{id:"a", title:"同名"},{id:"b", title:"同名"}];'
    + 'document.querySelector("#list").innerHTML=items.map(item=>`<li data-id="${item.id}">${item.title}</li>`).join("")</script>')
  expect(evidence).toMatchObject({ directEdit: 'untested', dataRows: 2,
    text: { total: 0, sampled: 0, mapped: 0, unresolved: 0 }, examples: [] })
})
