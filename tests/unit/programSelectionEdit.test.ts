// @vitest-environment node
import { beforeAll, expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { readTrialAuthorField } from '../../src/core/course/trialAuthorField'
import { createTrialPresentation } from '../../src/core/course/trialPresentation'
import { programSelectionContext } from '../../src/main/workbench/execution/programSelectionContext'
import { compileProgramEdit, prepareProgramEdit, refreshProgramEdit } from '../../src/main/workbench/execution/programSelectionEdit'
import type { ToolTarget } from '../../src/shared/workbench/tools'

beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })
const source = '<!doctype html><style>.pass{padding:.3em} #late{color:maroon}</style>' +
  '<header>已手改</header><button id="early" class="pass">R&amp;D</button>' +
  '<button id="late" class="pass"><svg></svg>R&amp;D<em>加场</em></button>' +
  '<script>document.querySelector("#late").onclick=enter</script>'
function model(html = source) {
  const project = createBlankProgramProject('展览', () => 'root')
  project.instances.root!.data = { html }
  return { kind: 'course-v10' as const, project, resources: { assets: {}, components: {} } }
}
const target: Extract<ToolTarget, { kind: 'course-instance' }> = { kind: 'course-instance', surfaceId: 'root', instanceId: 'root',
  authorField: { kind: 'text', authorKey: 'late', initialValue: 'R&D', binding: { kind: 'dom', baseline: 'R&D',
    path: [{ tag: 'body', index: 1 }, { tag: 'button', index: 2, attributes: { id: 'late', class: 'pass' } }] } } }
function selected(m = model(), selection = target) {
  const anchor = programSelectionContext(m, { path: 'entry.html' }, [selection], '')!.anchors[0]!
  return prepareProgramEdit(m, selection, anchor)!
}
function apply(html: string, edits: { old: string; new: string }[]) {
  for (const e of edits) {
    expect(html.split(e.old)).toHaveLength(2)
    html = html.replace(e.old, () => e.new)
  }
  return html
}

it('patches the selected text node and native nested CSS in one ordinary file edit, then reopens and removes the local rule', () => {
  const base = selected()
  const text = '<go> && $&'
  const style = 'color:navy; &:hover:not(:disabled){color:#eee} @media(width < 36rem){gap:.8em; & svg{flex:none}}'
  const update = compileProgramEdit(base, { text, style }, model())
  expect(update.path).toBe('entry.html')
  expect(update.edits[0]?.old).toBe('<button id="late" class="pass"><svg></svg>R&amp;D')
  const draft = apply(source, update.edits)
  expect(draft).toContain('<svg></svg>&lt;go&gt; &amp;&amp; $&amp;<em>加场</em>')
  expect(draft).toContain('#late {\n' + style)
  const refreshed = refreshProgramEdit(base, model(draft))!
  expect(refreshed).toMatchObject({ text, style })
  const restyled = apply(draft, compileProgramEdit(refreshed, { style: 'color:tomato' }).edits)
  expect(restyled.match(/data-guoling-local/g)).toHaveLength(1)
  expect(restyled).not.toContain('color:navy')
  const cleared = apply(restyled, compileProgramEdit(refreshProgramEdit(refreshed, model(restyled))!, { style: '' }).edits)
  expect(cleared).toBe(source.replace('</svg>R&amp;D', () => '</svg>&lt;go&gt; &amp;&amp; $&amp;'))
})

it('keeps source edits open but rejects selectors escaping to another object, broken blocks and HTML breakouts in a scoped rule', () => {
  const base = selected()
  for (const style of ['color:red} body{color:orange', '&:hover + button {opacity:0}', ':is(&, body){ color:red }',
    'content:"</STYLE><script></script>"', '&:hover {color:red']) expect(() => compileProgramEdit(base, { style })).toThrow()
  expect(compileProgramEdit(base, { style: '& svg + em{margin-inline-start:.4em}' }).edits.at(-1)?.new).toContain('svg + em')
})

it('keeps the target tag without copying embedded artwork into a caption edit', () => {
  const art = '<svg><path d="M0 0' + ' l1 1'.repeat(600) + '"></path></svg>'
  const page = source.replace('<svg></svg>', art)
  const { edits } = compileProgramEdit(selected(model(page)), { text: '报名' })
  expect(edits[0]!.old).toContain('id="late"')
  expect(JSON.stringify(edits)).not.toContain('l1 1')
  expect(apply(page, edits)).toBe(page.replace('</svg>R&amp;D', '</svg>报名'))
})

it('does not promote a runtime-only caption to a static write after refreshing a style edit', () => {
  const base = selected(model(), { ...target, authorField: { ...target.authorField!, initialValue: '运行中' } })
  expect(base.text).toBeUndefined()
  const styled = apply(source, compileProgramEdit(base, { style: 'background:navy' }, model()).edits)
  const next = refreshProgramEdit(base, model(styled))!
  expect(next.style).toBe('background:navy')
  expect(next.text).toBeUndefined()
})

it('keeps a workbook calculation under the trial owner even if its value is also in the markup', () => {
  const series = { input: 'C3', minimum: 1, maximum: 2, original: 1, cells: [
    { cell: 'B1', values: ['不足', '达标'] }, { cell: 'B2', values: ['50%', '100%'] }],
  decision: { cell: 'B1', reading: 'B2', threshold: { cell: 'F1', label: '完成线', value: .8 }, achieved: [false, true] } }
  const view = createTrialPresentation({ rows: [['项目', '不足'], ['合计', '50%']], coordinates: { rows: [1, 2], columns: [1, 2] } },
    { category: 0, value: 1, headers: 1, reading: 1 }, series)
  const html = '<figure data-trial-table="progress" data-id="progress" data-trial-input="C3"><span id="trial-reading">50%</span>' +
    '<script type="application/json" data-trial-data>' + JSON.stringify(series) + '</script>' +
    '<script type="application/json" data-trial-view>' + JSON.stringify(view) + '</script></figure>'
  const field = { kind: 'text' as const, initialValue: '50%', authorKey: 'reading', scope: { 'dom:1:data-id': 'progress' },
    binding: { kind: 'dom' as const, baseline: '50%', path: [{ tag: 'body', index: 1 }, { tag: 'figure', index: 0 },
      { tag: 'span', index: 0, attributes: { id: 'trial-reading' } }] } }
  expect(readTrialAuthorField(html, field)?.calculated).toBe(true)
  const base = selected(model(html), { ...target, authorField: field })
  expect(base.selector).toBe('#trial-reading')
  expect(base.text).toBeUndefined()
})

it('allows independent human changes, reports real target conflicts and does not write through conditional or overlaid text', () => {
  const base = selected(), changed = model(source.replace('</svg>R&amp;D', '</svg>手改'))
  expect(() => compileProgramEdit(base, { text: '建议' }, changed)).toThrow(/R&D.*手改.*建议/)
  expect(() => compileProgramEdit(base, { style: 'color:red' }, model(source.replace('early', 'late'))))
    .toThrow(expect.objectContaining({ code: 'target-conflict' }))
  const tag = compileProgramEdit(base, { style: 'color:red' }, changed).edits[0]!
  expect(tag.old).toBe('button id="late" class="pass"')
  expect(tag.new).toBe(tag.old)
  expect(() => compileProgramEdit(base, { text: '建议' }, model(source.replace('已手改', '改另一个地方')))).not.toThrow()
  const manual = model()
  manual.project.instances.root!.authoring = { records: { late: { kind: 'text', binding: target.authorField!.binding!,
    overrides: { text: '覆写' } } } }
  expect(selected(manual).text).toBeUndefined()
  expect(() => compileProgramEdit(selected(manual), { text: '改字' })).toThrow(/可写文字句柄/)
  expect(selected(model(), { ...target, authorField: { ...target.authorField!, binding: { ...target.authorField!.binding!,
    textSlot: { separator: ' ', suffix: '人' } } } }).text).toBeUndefined()
})
