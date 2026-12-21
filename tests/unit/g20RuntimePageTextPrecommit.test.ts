import { expect, it } from 'vitest'
import { replacePageCopy } from '../../src/shared/html/pageCopy'

it('edits repeated source text and captions but preserves equal script keys and independently edited fields', () => {
  const html = '<p>原文</p><p>原文</p><p>原文</p><img alt="原文"><script>const key="原文"</script>'
  const record = (index: number, text: string) => ({ kind: 'text' as const, overrides: { text }, binding: {
    kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'p', index }], baseline: '原文' } })
  const records = { first: record(0, '原文'), other: record(2, '有意不同') }
  const result = replacePageCopy({ html }, records, '原文', 'A < B')
  expect(result.sources).toEqual([{ path: ['html'],
    value: '<p>A &lt; B</p><p>A &lt; B</p><p>原文</p><img alt="A &lt; B"><script>const key="原文"</script>' }])
  expect(result.records).toEqual({ other: records.other })
  expect(records.first.overrides.text).toBe('原文')
})

it('writes actual text assignments in a script and module while preserving equal keys and script syntax', () => {
  const html = '<p id="title"></p><script>const key="原文"; document.querySelector("#title").textContent="原文"</script>'
  const modules = { 'main.js': 'document.getElementById("title").innerText="原文"' }
  const result = replacePageCopy({ html, modules }, {}, '原文', '</script>')
  expect(result.sources).toEqual([
    { path: ['html'], value: html.replace('textContent="原文"', 'textContent="\\u003c/script>"') },
    { path: ['modules', 'main.js'], value: 'document.getElementById("title").innerText="\\u003c/script>"' },
  ])
})

it('leaves blank copy, program decisions, templates and unrelated captions alone', () => {
  const html = '<template>甲</template><p> \n </p><img alt="乙"><script>if (key === "甲") work()</script>'
  for (const text of ['甲', ' ']) expect(replacePageCopy({ html }, {}, text, '乙').sources).toEqual([])
})
