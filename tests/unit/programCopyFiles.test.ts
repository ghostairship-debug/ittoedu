// @vitest-environment node
import { strToU8, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { compareProgramCopies, programCopyFiles, resolvedCopyEdits } from '../../src/renderer/documents/programCopyFiles'
import { commonCopyFiles, recordCopy, type ProgramCopyOrigin } from '../../src/renderer/documents/programCopyHistory'
import { workbookProjectionPath } from '../../src/shared/workbench/workbookRuntime'
import { applyProgramDataEdit, inspectProgramDataRows } from '../../src/shared/html/programDataRows'
import type { ComponentAuthoring } from '../../src/shared/contracts/component-platform'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

const entry = 'index.html'
const pack = (files: Record<string, string>) => zipSync(Object.fromEntries(
  Object.entries(files).map(([path, text]) => [path, strToU8(text)])))

it('keeps an unambiguous member usable when other exported files have forked', () => {
  const file = 'src/name.js', script = 'const name = "West"'
  const first = programCopyFiles(entry, '', pack({ [entry]: 'one', [file]: script, 'former.js': '1' }))
  const second = programCopyFiles(entry, '', pack({ [entry]: 'two', [file]: script, 'new.js': '2' }))
  const common = commonCopyFiles(commonCopyFiles(first, second), second)
  expect(common.get(entry)).toBeNull()
  expect(common.get('former.js')).toBeNull()
  expect(common.get('new.js')).toBeNull()
  const incoming = programCopyFiles(entry, '', pack({
    [entry]: 'changed', [file]: 'const name = "North"', 'former.js': '3', 'new.js': '2',
  }))
  const result = compareProgramCopies(entry, [file, 'new.js'], '', common, incoming, () => script)
  expect(result.comparisons.map(row => row.path)).toEqual([file])
  expect(result.notices).toEqual(['index.html', 'former.js', 'new.js'].map(name => expect.stringContaining(name)))
  expect(resolvedCopyEdits(result.comparisons)).toEqual([{ path: file, before: script, next: 'const name = "North"' }])
  expect(compareProgramCopies(entry, [file], '', common, incoming, () => 'const name = "East"')
    .comparisons[0].plan.conflicts.length).toBeGreaterThan(0)
})

it('keeps distinct exported sources selectable without promoting the last export to the base', () => {
  const origin: ProgramCopyOrigin = { key: ['work', 'project', 'app', entry], revision: 20, saved: 'v', source: 's', epoch: 'e' }
  const packFiles = (text: string) => new Map([[entry, strToU8(text)], ['a.ts', strToU8('common')]])
  const first = recordCopy(origin, undefined, packFiles('first'))
  const next = recordCopy({ ...origin, revision: 21 }, first, packFiles('second'))
  const saved = structuredClone(recordCopy({ ...origin, revision: 22 }, next, packFiles('second')))
  expect(saved.files.get(entry)).toBeNull()
  expect(saved.editions?.map(e => e.revision)).toEqual([22, 20])
  const [latest, older] = saved.editions!
  expect(latest.files.get('a.ts')).toBe(older.files.get('a.ts'))
  const incoming = packFiles('second')
  const run = (files: typeof saved.files) => compareProgramCopies(entry, ['a.ts'], '', files, incoming, () => 'first')
  expect(run(saved.files).comparisons).toEqual([])
  expect(run(latest.files).comparisons).toEqual([])
  expect(resolvedCopyEdits(run(older.files).comparisons)[0].next).toBe('second')
  const legacy = recordCopy(origin, { ...next, editions: undefined }, packFiles('third'))
  expect(legacy.editions?.map(e => e.revision)).toEqual([20])
  expect(legacy.files.get(entry)).toBeNull()
})

it('only protects an unclaimed workbook projection, keeping the authored sibling editable', () => {
  const entry = 'day/index.html', path = 'day/Workbook.json'
  const original = '{"ref":"before"}', changed = '{"ref":"after"}'
  const base = strToU8(original), incoming = strToU8(changed)
  const run = (files: string[]) => compareProgramCopies(entry, files, path, base, incoming, () => original,
    workbookProjectionPath(entry, files))
  expect(resolvedCopyEdits(run([path]).comparisons)).toEqual([{ path, before: original, next: changed }])
  const generated = run(['other/workbook.json'])
  expect(generated.comparisons).toEqual([])
  expect(generated.notices[0]).toContain('工作簿维护')
})

it('merges new display labels with an unsaved amount on the same record', () => {
  const base = 'const rows=[{id:"A",label:"west",amount:1},{id:"B",label:"east",amount:1}];' +
    'const get=k=>rows.find(r=>r.id===k).amount;const featured=rows.map(r=>r.label).join("-")'
  const local = base.replace('amount:1', 'amount:9')
  const incoming = base.replace('west', 'West door').replace('east', 'East door'), path = 'rows.js'
  const { comparisons } = compareProgramCopies(entry, [path], path, strToU8(base), strToU8(incoming), () => local)
  expect(comparisons[0].plan.conflicts).toEqual([])
  const [edit] = resolvedCopyEdits(comparisons)
  expect(edit.next).toBe(incoming.replace('amount:1', 'amount:9'))
  expect(Function(edit.next + ';return [get("A"),get("B"),featured]')()).toEqual([9, 1, 'West door-East door'])
})

it.each([
  'const get=k=>rows.find(r=>r.id===k).amount',
  'const get=k=>rows.find(({id})=>id===k).amount',
  'const match=k=>r=>r.id===k; const get=k=>rows.find(match(k)).amount',
  'const list=rows; const get=k=>list.find(r=>r.id===k).amount',
])('does not let a secondary lookup redirect an edit when reading via %s', read => {
  const source = (a: string, b: string, heading: string) =>
    'const rows=[{id:"A",code:"' + a + '",amount:1},{id:"B",code:"' + b + '",amount:1}];' + read +
    ';const featured=rows.find(r=>r.code==="01").id;const heading="' + heading + '"'
  const base = source('01', '02', 'Before'), local = base.replace('amount:1', 'amount:9')
  const incoming = source('02', '01', 'After'), path = 'rows.js'
  const { comparisons } = compareProgramCopies(entry, [path], path, strToU8(base), strToU8(incoming), () => local)
  expect(comparisons[0].plan.conflicts).toMatchObject([{ resolution: null, label: expect.stringContaining('rows') }])
  const [edit] = resolvedCopyEdits(comparisons)
  expect(edit.next).toBe(local.replace('Before', 'After'))
  expect(Function(edit.next + ';return [get("A"),get("B"),featured,heading]')()).toEqual([9, 1, 'A', 'After'])
})

it.each([
  ['id', 'code', 'index.html'],
  ['code', 'id', 'rows.js'],
])('keeps a direct edit on the record read by %s after swapping %s in %s', (key, other, path) => {
  const kind = path === entry ? 'html' : 'module'
  const wrap = (js: string) => kind === 'html' ? '<script>' + js + '</script>' : js
  const read = 'const pick=k=>data.rows.find(r=>k===r.' + key + ').amount;'
  const shadow = 'function report(data){return data.rows.find(r=>r.' + other + '==="01")}'
  for (const first of [true, false]) {
    const row = (value: string, code: string, order: boolean) => {
      const a = key + ':"' + value + '"', b = other + ':"' + code + '"'
      return '{' + (order ? [a, b] : [b, a]).join(',') + ',amount:1}'
    }
    const source = (rows: string[]) => 'const data={rows:[' + rows.join(',') + ']};' + read + shadow
    const base = wrap(source([row('A', '01', first), row('B', '02', first)]))
    const [list] = inspectProgramDataRows(base, undefined, kind)
    const local = applyProgramDataEdit(base, { kind: 'field', group: list.key, id: list.rows[0].id,
      key: 'amount', value: 9 }, kind)!
    const remote = wrap(source([row('B', '01', !first), row('A', '02', !first)]))
    const { comparisons } = compareProgramCopies(entry, path === entry ? undefined : [path], path,
      strToU8(base), strToU8(remote), () => local)
    expect(comparisons[0].plan.conflicts).toEqual([])
    const [edit] = resolvedCopyEdits(comparisons)
    expect(edit.before).toBe(local)
    if (edit.next === null) throw Error('Expected the edited script')
    const script = edit.next.replace(/^<script>|<\/script>$/g, '')
    expect(Function(script + ';return [pick("A"),pick("B")]')()).toEqual([9, 1])
    expect(edit.next).toBe(remote.replace('amount:1}]', 'amount:9}]'))
  }
})

it('accepts the exported ZIP for a standalone page, without treating another member as its HTML', () => {
  const base = pack({ [entry]: '<p>旧文</p>', 'workbook.json': '{"people":15}' })
  const next = pack({ 'out/new.js': '1', 'out/workbook.json': '{}', 'out/index.html': '<p>新文</p>' })
  const { comparisons, notices } = compareProgramCopies(entry, undefined, '', base, next, path => {
    expect(path).toBe(entry)
    return '<p>旧文</p>'
  }, 'workbook.json')
  expect(resolvedCopyEdits(comparisons)).toEqual([{ path: entry, before: '<p>旧文</p>', next: '<p>新文</p>' }])
  expect(notices.join('')).toContain('new.js')
  expect(notices.join('')).toContain('工作簿')
})

it('selects new dependencies used by the merged modules without selecting other additions or overriding a choice', () => {
  const original = { [entry]: 'original', 'src/start.ts': 'export const n = 1' }
  const returned = { ...original, 'src/start.ts': [
    'import type { Extra } from "./types"',
    'export { n } from "./panel"',
    '// import "../extra.json"',
  ].join('\n'), 'src/panel.tsx': 'import limits from "../limits.json"; export const n = limits.max',
    'src/types.ts': 'export type Extra = string', 'limits.json': '{"max":3}', 'extra.json': '{"max":8}' }
  const { comparisons } = compareProgramCopies(entry, ['src/start.ts'], '', pack(original), pack(returned), () => original['src/start.ts'])
  const picked = () => resolvedCopyEdits(comparisons).map(edit => edit.path).sort()
  expect(picked()).toEqual(['limits.json', 'src/panel.tsx', 'src/start.ts'])
  comparisons.find(item => item.path === 'limits.json')!.selected = false
  expect(picked()).toEqual(['src/panel.tsx', 'src/start.ts'])
})

it('offers a missing member only as an explicit removal alongside a renamed file', () => {
  const html = '<main></main>'
  const old = 'list/morning.json', next = 'list/evening.json', local = '{"start":10}'
  const original = pack({ [entry]: html, [old]: '{"start":8}', 'list/empty.txt': '', 'table.json': '{}' })
  const returned = pack({ [entry]: html, [next]: '{"start":18}' })
  const rows = compareProgramCopies(entry, [old, 'list/empty.txt', 'table.json'], '', original, returned,
    path => path === old ? local : '', 'table.json').comparisons
  expect(resolvedCopyEdits(rows)).toEqual([])
  const removed = rows.find(row => row.path === old)
  expect(removed).toMatchObject({ selected: false, remove: true, initial: '{"start":8}', before: local })
  expect(rows.some(row => row.path === 'table.json' || row.path === entry)).toBe(false)
  const added = rows.find(row => row.path === next)!
  added.selected = true
  expect(resolvedCopyEdits(rows)).toEqual([{ path: next, next: '{"start":18}' }])
  removed!.selected = true
  expect(resolvedCopyEdits(rows)).toContainEqual({ path: old, before: local, next: null })
  const empty = rows.find(row => row.path === 'list/empty.txt')!
  empty.selected = true
  expect(resolvedCopyEdits(rows)).toContainEqual({ path: empty.path, before: '', next: null })
  const partial = compareProgramCopies(entry, [old], '', original, pack({ [next]: '{}' }), () => local)
  expect(partial.comparisons.map(row => row.path)).toEqual([next])
})

it('matches a rewrapped project, preserving local changes and leaving new text for explicit selection', () => {
  const original = { [entry]: '<h1>讲座</h1>', 'src/a.ts': 'export const max = 3',
    'src/b.ts': 'export const max = 3', 'workbook.json': '{"value":4}' }
  const updated = pack({ '回件/index.html': original[entry], '回件/src/a.ts': 'export const max = 1',
    '回件/src/new.json': '{"max":2}', '回件/workbook.json': '{"value":9}' })
  const result = compareProgramCopies(entry, ['src/a.ts', 'src/b.ts'], '', pack(original), updated, path => {
    if (path === 'src/b.ts') return original['src/b.ts']
    expect(path).toBe('src/a.ts')
    return original['src/a.ts'] + '\n// 人工注释'
  }, 'workbook.json')
  expect(result.notices.join('')).toContain('工作簿')
  expect(resolvedCopyEdits(result.comparisons)).toMatchObject([{ path: 'src/a.ts', next: 'export const max = 1\n// 人工注释' }])
  result.comparisons[1]!.selected = true
  expect(resolvedCopyEdits(result.comparisons)[1]).toEqual({ path: 'src/new.json', before: undefined, next: '{"max":2}' })
})

it('retains the single member workflow and does not apply an unchecked conflict', () => {
  const { comparisons } = compareProgramCopies(entry, ['src/main.ts'], 'src/main.ts',
    strToU8('const n = 19'), strToU8('const n = 29'), () => 'const n = 18')
  expect(comparisons[0]!.plan.conflicts[0]!.resolution).toBeNull()
  comparisons[0]!.selected = false
  expect(resolvedCopyEdits(comparisons)).toEqual([])
})

it('merges the authored page separately from the portable replay of a canvas edit', () => {
  const html = '<html><head><title>夏季</title></head><body><main></main></body></html>'
  const copy = (source: string, baseline: string) => strToU8(patchHtmlAuthoringRecords(source, {
    label: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'main', index: 0 }], baseline },
      overrides: { text: '新展览' } },
  }))
  const initial = copy(html, '夏季展览')
  const revised = copy(html.replace('夏季', '秋季'), '秋季展览')
  const current = html.replace('<main>', '<main class="large">')
  const component = 'src/banner.tsx'
  const original = 'export const title = <b>夏季展览</b>'
  const updated = 'export const title = <b>秋季展览</b>'
  const withComponent = (html: Uint8Array, text: string) => zipSync({ [entry]: html, [component]: strToU8(text) })
  const { comparisons } = compareProgramCopies(entry, [component], '', withComponent(initial, original),
    withComponent(revised, updated), path => path === entry ? current : original)
  expect(comparisons[0]!.plan.conflicts).toEqual([])
  const page = { path: entry, before: current, next: current.replace('夏季', '秋季') }
  const label = { path: component, before: original, next: updated,
    rebindings: [{ key: 'label', from: '夏季展览', to: '秋季展览' }] }
  expect(resolvedCopyEdits(comparisons)).toEqual([page, label])
  expect(resolvedCopyEdits(comparisons.map(row => ({ ...row, selected: row.path === entry })))).toEqual([page])
  expect(resolvedCopyEdits(comparisons.map(row => ({ ...row, selected: row.path === component })))).toEqual([label])
  const clash = compareProgramCopies(entry, [], entry, initial, revised, () => html.replace('夏季', '冬季'))
  expect(clash.comparisons[0]!.plan.conflicts[0]!.resolution).toBeNull()
})

const canvasTitle = () => ({
  title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'main', index: 0 }, { tag: 'h1', index: 0 }],
    baseline: '夏季展览' }, overrides: { text: '画布手改标题' } },
} satisfies ComponentAuthoring['records'])

it('keeps a returned ZIP with no known base local until each differing span is chosen', () => {
  const image = '<img src="cw-resource:local">'
  const local = ['<p>未存手改</p>', image, 'const fee = 12;', '<footer>手改尾注</footer>'].join('\n')
  const show = (html: string, number: number, title: string) => strToU8(patchHtmlAuthoringRecords(
    '<script data-guoling-workbook-snapshot>' + number + '</script>' + html.replace('cw-resource:local', 'data:image/png;base64,AAAA'),
    { ...canvasTitle(), title: { ...canvasTitle().title, overrides: { text: title } } }))
  const returned = zipSync({ [entry]: show(local.replace('未存手改', '旧稿').replace('12', '14'), 18, '旧标题'),
    'workbook.json': strToU8('{}'), 'new.js': strToU8('run()') })
  const { comparisons, notices } = compareProgramCopies(entry, ['keep.js'], '', undefined, returned, () => local,
    'workbook.json', canvasTitle(), show(local, 21, '手改标题'))
  expect(notices.join('')).toContain('本地手改')
  expect(comparisons.map(c => c.path)).toEqual([entry, 'new.js'])
  expect(comparisons[1]?.selected).toBe(false)
  const page = comparisons[0]!
  expect(page.changedSnapshot).toBe(true)
  expect(resolvedCopyEdits(comparisons)).toEqual([])
  expect(page.plan.conflicts.map(c => c.remote)).toEqual(['<p>旧稿</p>\n', 'const fee = 14;\n'])
  for (const c of page.plan.conflicts) c.resolution = c.remote.includes('fee') ? c.remote : c.local
  expect(resolvedCopyEdits(comparisons)).toEqual([{ path: entry, before: local, next: local.replace('12', '14') }])
})

it.each([true, false])('does not rebind a retained entry through an unrelated selected file, base present %s', known => {
  const title = '夏季展览', next = '秋季展览'
  const source = (text: string) => '<main></main><script>document.querySelector("main").textContent="' + text + '"</script>'
  const records = (text: string) => ({ label: { kind: 'text' as const,
    binding: { kind: 'dom' as const, path: [{ tag: 'main', index: 0 }], baseline: text }, overrides: { text: '手改标题' } } })
  const files = (text: string) => ({ [entry]: patchHtmlAuthoringRecords(source(text), records(text)),
    'archive.json': JSON.stringify({ past: text }) })
  const { comparisons } = compareProgramCopies(entry, ['archive.json'], '', known ? pack(files(title)) : undefined,
    pack(files(next)), path => path === entry ? source(title) : files(title)['archive.json'],
    undefined, records(title), known ? undefined : strToU8(files(title)[entry]))
  const [page, data] = comparisons
  for (const c of data!.plan.conflicts) c.resolution = c.remote
  const json = { path: 'archive.json', before: files(title)['archive.json'], next: files(next)['archive.json'] }
  page!.selected = false
  expect(resolvedCopyEdits(comparisons)).toEqual([json])
  if (!known) {
    page!.selected = true
    for (const c of page!.plan.conflicts) c.resolution = c.local
    expect(resolvedCopyEdits(comparisons)).toEqual([json])
  }
})

it('follows only accepted TSX changes for a canvas title edited after handoff', () => {
  const page = 'src/Page.tsx', footer = 'src/Footer.tsx'
  const original = { [entry]: '<div id="root"></div>',
    [page]: 'export const Page = () => <main><h1>夏季展览</h1><p>北门</p></main>',
    [footer]: 'export const Footer = () => <footer>周六开放</footer>' }
  const updated = { ...original, [page]: original[page].replace('夏季', '秋季').replace('北门', '南门'),
    [footer]: original[footer].replace('周六', '周日') }
  const records = canvasTitle()
  const { comparisons } = compareProgramCopies(entry, [page, footer], '', pack(original), pack(updated),
    path => original[path as keyof typeof original], undefined, records)
  const accept = (selected?: string) => resolvedCopyEdits(comparisons.map(row => ({ ...row, selected: row.path === selected })))
  expect(accept(page)).toEqual([{ path: page, before: original[page], next: updated[page],
    rebindings: [{ key: 'title', from: '夏季展览', to: '秋季展览' }] }])
  expect(accept(footer)).toEqual([{ path: footer, before: original[footer], next: updated[footer] }])
  expect(accept()).toEqual([])
  expect(records).toEqual(canvasTitle())
})

it('does not guess a canvas rebinding between identical TSX headings', () => {
  const path = 'src/Page.tsx'
  const before = 'export const Page = () => <main><h1>夏季展览</h1><h1>夏季展览</h1></main>'
  const next = before.replace('夏季', '秋季')
  const { comparisons } = compareProgramCopies(entry, [path], path, strToU8(before), strToU8(next),
    () => before, undefined, canvasTitle())
  const notices: string[] = []
  expect(resolvedCopyEdits(comparisons, notices).flatMap(edit => edit.rebindings ?? [])).toEqual([])
  expect(notices.join('')).toContain('画布手改标题')
})

it('follows the rendered JSX label while flagging changes to the container', () => {
  const path = 'src/Page.tsx'
  const before = 'export const Page = () => <main><h1>夏季展览</h1></main>'
  const plan = (heading: string, notices: string[]) => resolvedCopyEdits(compareProgramCopies(entry, [path], path,
    strToU8(before), strToU8('export const Page = () => <main>' + heading + '</main>'),
    () => before, undefined, canvasTitle()).comparisons, notices)
  const notices: string[] = []
  expect(plan('<h1>\n    秋季展览\n  </h1>', notices)[0]?.rebindings?.[0]?.to).toBe('秋季展览')
  expect(notices).toHaveLength(0)
  expect(plan('<section><h1>秋季展览</h1></section>', notices)[0]?.rebindings).toBeUndefined()
  expect(notices.join('')).toContain('画布手改标题')
  const returned = plan('<section><h1>秋季展览</h1></section><h1>夏季展览</h1>', notices)
  expect(returned[0]?.unplaced).toEqual([{ key: 'title', from: '夏季展览' }])
  expect(notices.at(-1)).toContain('在此处恢复手改')
})

it('keeps movement after the caption has already been written into JSX', () => {
  const path = 'src/Label.tsx', before = 'export const Label = () => <h1>夏季展览</h1>'
  const title = { ...canvasTitle().title, overrides: { geometry: { translateX: 15 } } }
  const plan = (body: string, selected = true) => {
    const { comparisons } = compareProgramCopies(entry, [path], path, strToU8(before),
      strToU8('export const Label = () => ' + body), () => before, undefined, { title })
    comparisons[0].selected = selected
    return resolvedCopyEdits(comparisons)
  }
  expect(plan('<h1>秋季展览</h1>')[0].rebindings).toEqual([{ key: 'title', from: '夏季展览', to: '秋季展览' }])
  expect(plan('<h1>秋季展览</h1>', false)).toEqual([])
  expect(plan('<div><h1>秋季展览</h1></div><h1>夏季展览</h1>')[0].unplaced)
    .toEqual([{ key: 'title', from: '夏季展览' }])
  expect(title.overrides).toEqual({ geometry: { translateX: 15 } })
})
