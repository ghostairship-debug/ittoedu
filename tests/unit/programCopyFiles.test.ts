// @vitest-environment node
import { rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxWorkingCopyBridge } from '../../src/main/workbench/external/GlxWorkingCopyBridge'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'
import { applyProgramDataEdit, inspectProgramDataRows } from '../../src/shared/html/programDataRows'
import { planProgramScriptMerge } from '../../src/shared/html/programScriptMerge'

const entry = 'index.html'
const original = '<main><h1 id="title">夏季展览</h1><p id="entrance">北门</p></main>'

function workspace(files: Record<string, string> = {}) {
  const project = createGlxModel({ title: '展览', entry, files: {
    [entry]: Buffer.from(original), ...Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])),
  } })
  const session = new ProjectEditSession(modelToProjectData(project))
  async function checkout() {
    const copy = await GlxWorkingCopyBridge.materialize(session)
    onTestFinished(() => copy.release())
    return copy
  }
  function change(path: string, next: string) {
    const project = session.snapshot()
    project.files[path] = next
    session.commit(project, session.revision)
  }
  return { session, checkout, change }
}

it('uses the base of each checkout when separate proposals and human drafts modify different members', async () => {
  const { session, checkout, change } = workspace({ 'theme.css': 'body{color:red}' })
  const first = await checkout()
  const human = original.replace('夏季', '秋季')
  change(entry, human)
  const second = await checkout()
  await writeFile(join(first.root, entry), original.replace('北门', '南门'))
  await writeFile(join(second.root, 'theme.css'), 'body{color:navy}')
  expect(await first.merge()).toMatchObject({ status: 'applied', paths: [entry] })
  expect(await second.merge()).toMatchObject({ status: 'applied', paths: ['theme.css'] })
  expect(session.snapshot().files).toEqual({ [entry]: human.replace('北门', '南门'), 'theme.css': 'body{color:navy}' })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files).toEqual({ [entry]: human.replace('北门', '南门'), 'theme.css': 'body{color:red}' })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files[entry]).toBe(human)
})

it('keeps both versions of a renamed member when its local counterpart has unsaved changes', async () => {
  const old = 'list/morning.json', next = 'list/evening.json'
  const { session, checkout, change } = workspace({ [old]: '{"start":8}' })
  const copy = await checkout()
  change(old, '{"start":10}')
  await rename(join(copy.root, old), join(copy.root, next))
  await writeFile(join(copy.root, next), '{"start":18}')
  const report = await copy.merge()
  if (report.status !== 'conflict') throw new Error('Expected a conflict on deletion')
  expect(report.conflicts).toMatchObject([{ path: old, reason: 'create-delete', base: '{"start":8}', human: '{"start":10}' }])
  expect(report.pending).toContainEqual({ path: next, external: '{"start":18}' })
  expect(session.snapshot().files).toEqual({ [entry]: original, [old]: '{"start":10}' })
})

it('keeps the entire return pending if a heading conflicts, including independent TSX and JS changes', async () => {
  const page = 'src/Page.tsx'
  const jsx = 'export const Page = () => <main><h1>夏季展览</h1><h1>夏季展览</h1></main>'
  const { session, checkout, change } = workspace({ [page]: jsx })
  const copy = await checkout()
  const human = original.replace('夏季', '春季')
  change(entry, human)
  const incoming = original.replace('夏季', '秋季')
  await writeFile(join(copy.root, entry), incoming)
  await writeFile(join(copy.root, page), jsx.replace('夏季', '秋季'))
  await writeFile(join(copy.root, 'extra.js'), 'export const value=4')
  const report = await copy.merge()
  if (report.status !== 'conflict') throw new Error('Expected conflicting edits to the same heading')
  expect(report.conflicts).toMatchObject([{ path: entry, reason: 'same-field', base: original, human, external: incoming }])
  expect(report.pending).toContainEqual({ path: page, external: jsx.replace('夏季', '秋季') })
  expect(report.pending).toContainEqual({ path: 'extra.js', external: 'export const value=4' })
  expect(session.snapshot().files).toEqual({ [entry]: human, [page]: jsx })
})

it('preserves a human drag when an incoming label changes and keeps new source dependencies in the same undo step', async () => {
  const { session, checkout, change } = workspace({ 'start.js': 'export const value=1' })
  const copy = await checkout()
  const moved = original.replace('id="title"', 'id="title" style="translate:15px 0"')
  change(entry, moved)
  await writeFile(join(copy.root, entry), original.replace('夏季', '秋季'))
  await writeFile(join(copy.root, 'start.js'), 'export {value} from "./panel.js"')
  await writeFile(join(copy.root, 'panel.js'), 'export const value=2')
  const checked: string[] = []
  const result = await copy.merge(async paths => { checked.push(...paths) })
  expect(result.status).toBe('applied')
  expect(checked.sort()).toEqual([entry, 'panel.js', 'start.js'])
  expect(session.snapshot().files).toEqual({
    [entry]: moved.replace('夏季', '秋季'), 'start.js': 'export {value} from "./panel.js"', 'panel.js': 'export const value=2',
  })
  expect(session.undo()).toBe(true)
  expect(session.snapshot().files).toEqual({ [entry]: moved, 'start.js': 'export const value=1' })
})

it('merges new display labels with an unsaved amount on the same record', () => {
  const base = 'const rows=[{id:"A",label:"west",amount:1},{id:"B",label:"east",amount:1}];' +
    'const get=k=>rows.find(r=>r.id===k).amount;const featured=rows.map(r=>r.label).join("-")'
  const local = base.replace('amount:1', 'amount:9')
  const incoming = base.replace('west', 'West door').replace('east', 'East door')
  const plan = planProgramScriptMerge(base, local, incoming)
  expect(plan.conflicts).toEqual([])
  const next = mergedDocumentSource(plan)
  expect(next).toBe(incoming.replace('amount:1', 'amount:9'))
  expect(Function(next + ';return [get("A"),get("B"),featured]')()).toEqual([9, 1, 'West door-East door'])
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
  const incoming = source('02', '01', 'After')
  const plan = planProgramScriptMerge(base, local, incoming)
  expect(plan.conflicts).toMatchObject([{ resolution: null, label: expect.stringContaining('rows') }])
  const next = mergedDocumentSource(plan)
  expect(next).toBe(local.replace('Before', 'After'))
  expect(Function(next + ';return [get("A"),get("B"),featured,heading]')()).toEqual([9, 1, 'A', 'After'])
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
    const plan = planProgramScriptMerge(base, local, remote, kind)
    expect(plan.conflicts).toEqual([])
    const next = mergedDocumentSource(plan)
    const script = next.replace(/^<script>|<\/script>$/g, '')
    expect(Function(script + ';return [pick("A"),pick("B")]')()).toEqual([9, 1])
    expect(next).toBe(remote.replace('amount:1}]', 'amount:9}]'))
  }
})
