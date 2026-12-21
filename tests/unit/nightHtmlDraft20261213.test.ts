// @vitest-environment node
import { expect, it } from 'vitest'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { extractHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const source = '<html><head></head><body><p>课堂练习</p></body></html>'
function staticDraft(value: string, baseline = source) {
  const original = '课堂练习', from = baseline.indexOf(original)
  return { source: baseline, original, from, to: from + original.length, value }
}

it.each(['课堂', '练习', ''])('keeps the shortened input "%s" until the complete text node is committed', value => {
  const drafts = new HtmlTextDrafts()
  drafts.restore([staticDraft(value)])
  drafts.reconcile(source)
  expect(drafts.read()).toHaveLength(1)
  const shifted = source.replace('<body>', '<body class="lesson">')
  drafts.reconcile(shifted)
  expect(drafts.prepare(shifted)).toEqual({ ready: true, source: shifted.replace('课堂练习', value) })
  drafts.reconcile(shifted.replace('课堂练习', value))
  expect(drafts.read()).toHaveLength(0)
  const recovered = new HtmlTextDrafts()
  recovered.restore([staticDraft(value)])
  recovered.reconcile(shifted.replace('课堂练习', value))
  expect(recovered.read()).toHaveLength(0)
})

it.each(['另一份内容', 'a >'])('does not acknowledge a deletion when the source contains "%s"', replacement => {
  const drafts = new HtmlTextDrafts()
  drafts.restore([staticDraft('')])
  const changed = source.replace('课堂练习', replacement)
  drafts.reconcile(changed)
  expect(drafts.read()[0]).toMatchObject({ value: '', issue: expect.any(String) })
  expect(drafts.prepare(changed, [], true).source).toBe(changed)
})

it.each(['X', '课堂练习'])('keeps a deletion when a line break is added after "%s"', original => {
  const drafts = new HtmlTextDrafts()
  drafts.restore([{ original, value: '', source: `<p>${original}</p>`, from: 3, to: 3 + original.length }])
  const changed = `<p>${original}<br></p>`
  drafts.reconcile(changed)
  expect(drafts.read()[0]?.value).toBe('')
  expect(drafts.prepare(changed, [], true).source).toBe('<p><br></p>')
})

it('tracks the static field across a script edit and a second edit during a mixed save', () => {
  const mixed = source.replace('<body>', '<body><p id="item"></p><script>document.getElementById("item").textContent="动态"</script>')
  const drafts = new HtmlTextDrafts()
  drafts.restore([staticDraft('第一稿 & 练习', mixed), { source: mixed, original: '动态', value: '更新动态', from: 0, to: 0,
    authoring: { authorKey: 'item', record: { kind: 'text', overrides: {},
      binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'item' } }], textIndex: 0, baseline: '动态' } } } }])
  const first = drafts.prepare(mixed)
  expect(first.ready).toBe(true)
  expect(first.source).toContain('textContent="更新动态"')
  drafts.changeRetained(drafts.read()[0]!.id, '第二稿')
  const optimistic = drafts.prepare(first.source)
  expect(optimistic.source.includes('<p>第二稿</p>')).toBe(true)
  drafts.reconcile(first.source)
  const retained = drafts.read()[0]!
  expect(first.source.slice(retained.from, retained.to)).toBe('第一稿 &amp; 练习')
  const next = extractHtmlAuthoringRecords(drafts.prepare(first.source).source)
  expect(next.source).toBe(mixed.replace('课堂练习', '第二稿').replace('动态', '更新动态'))
  expect(next.authoringRecords).toEqual({})
})

it('keeps alternatives from different revisions separate after they map to the same HTML field', () => {
  const drafts = new HtmlTextDrafts()
  drafts.restore([staticDraft('一稿'), staticDraft('二稿', '<!doctype html>' + source)])
  drafts.reconcile(source)
  expect(drafts.prepare(source, [], true).source).toBe(source)
  expect(drafts.read().filter(item => item.issue).map(item => item.value)).toEqual(['一稿', '二稿'])
  drafts.discard(drafts.read()[0]!.id)
  expect(drafts.prepare(source).source).toBe(source.replace('课堂练习', '二稿'))
})

it('includes an older set of alternatives when checking the latest revision of the same field', () => {
  const drafts = new HtmlTextDrafts(), current = '<!doctype html>' + source
  drafts.restore([staticDraft('甲'), staticDraft('乙'), staticDraft('丙', current)])
  expect(drafts.prepare(current, [], true).source).toBe(current)
  drafts.reconcile(current)
  expect(drafts.prepare(current, [], true).source).toBe(current)
  expect(drafts.read().filter(item => item.alternative).map(item => item.value)).toEqual(['甲', '乙', '丙'])
  drafts.discard(drafts.read()[0]!.id)
  expect(drafts.prepare(current, [], true).source).toBe(current)
})

it('applies only one copy of the same text recovered from different revisions', () => {
  const drafts = new HtmlTextDrafts(), current = '<!doctype html>' + source
  drafts.restore([staticDraft('相同内容'), staticDraft('相同内容', current)])
  expect(drafts.prepare(current)).toEqual({ ready: true, source: current.replace('课堂练习', '相同内容') })
  drafts.reconcile(current)
  expect(drafts.read()).toHaveLength(1)
  expect(drafts.prepare(current)).toEqual({ ready: true, source: current.replace('课堂练习', '相同内容') })
})

it('keeps a binding conflict if another candidate moves to the current source', () => {
  const drafts = new HtmlTextDrafts()
  const record = { kind: 'text' as const, overrides: {}, binding: { kind: 'dom' as const,
    path: [{ tag: 'p', index: 0 }], textIndex: 0, baseline: '课堂练习' } }
  drafts.restore([{ ...staticDraft('原绑定'), sourceAuthoring: { authorKey: 'field', record } }, staticDraft('单独文字')])
  const records = { field: { ...record, binding: { ...record.binding, baseline: '新字段', textIndex: 1 } } }
  const current = `<script id="cw-html-authoring-records" type="application/json">${JSON.stringify({ version: 1, records })}</script>` + source
  const saved = drafts.prepare(current, [], true)
  expect(saved.source.includes('原绑定')).toBe(false)
  expect(drafts.read().find(draft => draft.value === '原绑定')?.issue).toBeTruthy()
})
