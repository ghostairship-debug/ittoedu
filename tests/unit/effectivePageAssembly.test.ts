// @vitest-environment node
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { compileWorkflowPlan } from '../../src/core/tools/WorkflowIntent'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { creationPlan } from '../../src/main/workbench/execution/creationEntry'
import { assembledPage, EffectivePageDraftStore, referencedPageFiles, resolveEffectivePageDraft, unresolvedPageResources, workflowFileSaves, workflowPageSaves } from '../../src/main/workbench/execution/effectivePageDraft'
import { writtenPages } from '../../src/main/workbench/execution/ordinaryReply'
import { createWorkflow } from '../../src/main/workbench/execution/workflowGraph'

const workspaceRoot = path.resolve('assembly-fixture')
const file = (name: string) => path.resolve(workspaceRoot, name)

function fixture() {
  const tools: ExecutionToolRecord[] = []
  const record = { input: { workspaceRoot }, tools } as ExecutionRunRecord
  const drafts = new EffectivePageDraftStore()
  const sources = new Map<string, string>()
  const bindings = new Map<string, string>()
  const read = vi.fn(async (name: string) => sources.get(name))
  const action = (name: string, input: unknown, result: ExecutionToolRecord['result']) => {
    const callId = String(tools.length)
    const tool: ExecutionToolRecord = { callId, providerCallId: callId, requestId: 'request',
      state: 'returned', call: { name, input }, result }
    tools.push(tool)
    return tool
  }
  function write(name: string, source: string) {
    const target = file(name)
    sources.set(target, source)
    const tool = action('file.write', { mode: 'create', path: '.', name, content: source },
      { kind: 'read', data: { saved: true, path: target } })
    if (name.endsWith('.html')) resolveEffectivePageDraft({ store: drafts,
      callId: tool.callId, path: target, source, receipt: tool.result })
    return tool
  }
  return { record, action, write, sources, bindings, read, remaining: () => unresolvedPageResources(record, drafts),
    preview: (...batch: ExecutionToolRecord[]) => assembledPage(record, drafts, batch, read, (id, expected) =>
      !expected || expected.epoch === 'original' && expected.bindingVersion === 1 ? bindings.get(id) : undefined) }
}

it('assembles only the published terminal HTML of a files request and follows its actual dependencies', async () => {
  const { record, action, sources, preview, remaining, write } = fixture()
  const files = [{ path: 'sketch.html', task: '原型' }, { path: 'app.js', task: '脚本' },
    { path: 'show.htm', task: '成稿', after: ['sketch.html', 'app.js'] }]
  const request = action('workflow', { files, finish: false }, { kind: 'read', data: {} })
  const workflow = createWorkflow(compileWorkflowPlan(creationPlan(request.call.input, ['做一个互动网页'], [], record).plan))
  record.workflow = workflow
  const saves = workflow.definition.nodes.flatMap(node => {
    workflow.nodes[node.id]!.status = 'succeeded'
    if (node.kind !== 'tool') return []
    const { destination } = node.call.input as { destination: string }
    const save = action(node.call.name, node.call.input, { kind: 'read', data: { status: 'written',
      sourceKind: 'delegation', sourceId: 'delegate-job@' + destination, path: file(destination),
      version: 'sha256:' + String(files.findIndex(f => f.path === destination)).repeat(64) } })
    save.origin = 'host'
    workflow.nodes[node.id]!.callId = save.callId
    return [save]
  })
  expect(workflowFileSaves(record)).toEqual([])
  workflow.status = 'completed'
  const entry = file('show.htm')
  expect(workflowFileSaves(record)).toEqual(saves)
  expect(workflowFileSaves(record)[1]?.result).toMatchObject({ data: { path: file('app.js'), version: 'sha256:' + '1'.repeat(64) } })
  expect(workflowPageSaves(record)).toEqual([saves[2]])
  expect(writtenPages(record)).toEqual([entry])
  expect(await preview(...saves)).toBe(entry)
  sources.set(entry, '<script type="module" src="app.js"></script>')
  sources.set(file('app.js'), 'import "./data.js"')
  expect(await preview(write('notes.txt', 'app.js'))).toBeUndefined()
  expect(await preview(write('data.js', 'document.title="Ready"'))).toBe(entry)
  action('view.observe', { path: entry }, { kind: 'read', data: {
    observationIssues: [{ kind: 'image-load-failed', target: 'cover.png' }],
  } })
  expect(await remaining()).toEqual(['show.htm（cover.png）'])

  const receipt = saves[2]!.result!
  saves[2]!.result = { kind: 'error', code: 'save-failed', message: '未保存' }
  expect(workflowFileSaves(record)).toEqual(saves.slice(0, 2))
  expect(writtenPages(record)).toEqual([])
  expect(await preview(...saves)).toBeUndefined()
  saves[2]!.result = receipt
  request.call.input = { action: 'start', plan: {} }
  expect(workflowFileSaves(record)).toEqual([])
  expect(writtenPages(record)).toEqual([])
  expect(await preview(...saves)).toBeUndefined()
})

it.each([0, 1])('settles a late cover only in the reassembled viewport (revision %i)', async revision => {
  const { write, preview, action, remaining } = fixture()
  const path = file('page.html')
  const page = write('page.html', '<img src="cover.svg" alt="封面">')
  expect(await preview(page)).toBe(path)
  const identity = { documentId: 'entry', epoch: 'session', revision: 0 }
  const desktop = { width: 1200, height: 800 }, mobile = { width: 390, height: 844 }
  function observe(issue?: string, extra = {}, assembled = true) {
    const tool = action(assembled ? 'view.observe' : 'view.check', { path, detail: 'state' }, { kind: 'read', data: {
      identity, readyState: 'complete', viewport: desktop, ...extra,
      ...(issue && { observationIssues: [{ kind: 'image-load-failed', target: issue }] }),
    } })
    if (assembled) {
      tool.origin = 'host'
      tool.requestId = tool.callId
      tool.callId += ':assembled'
    }
  }
  observe('封面')
  expect(await remaining()).toEqual(['page.html（封面）'])
  const cover = write('cover.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>')
  expect(await preview(cover)).toBe(path)
  observe(undefined, { identity: { ...identity, epoch: 'other' } })
  observe(undefined, { identity: { ...identity, revision }, dirty: true })
  observe(undefined, { readyState: 'loading' })
  observe(undefined, { viewport: mobile })
  expect(await remaining()).toEqual(['page.html（封面）'])
  if (revision) {
    observe('手动检查', {}, false)
    observe('手机', { viewport: mobile })
  }
  observe(undefined, { identity: { ...identity, revision } })
  expect(await remaining()).toEqual(revision ? ['page.html（手动检查、手机）'] : [])
})

it('clears mobile and desktop assembly failures independently across dependency revisions', async () => {
  const { write, action, remaining } = fixture()
  write('page.html', '<img src="cover.svg">')
  function observe(mobile: boolean, revision: number, issue?: string) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1200, height: 800 }
    const tool = action('view.observe', { path: file('page.html'), viewport }, { kind: 'read', data: {
      identity: { documentId: 'entry', epoch: 'session', revision }, readyState: 'complete', viewport,
      ...(issue && { observationIssues: [{ kind: 'image-load-failed', target: issue }] }),
    } })
    tool.origin = 'host'
    tool.requestId = tool.callId
    tool.callId += mobile ? ':assembled:mobile' : ':assembled'
  }
  observe(true, 0, '手机')
  observe(false, 0)
  expect(await remaining()).toEqual(['page.html（手机）'])
  write('cover.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')
  observe(true, 1)
  expect(await remaining()).toEqual([])
  observe(false, 1, '桌面')
  observe(true, 1, '手机')
  observe(true, 1)
  expect(await remaining()).toEqual(['page.html（桌面）'])
  observe(false, 0)
  expect(await remaining()).toEqual(['page.html（桌面）'])
  observe(false, 2)
  expect(await remaining()).toEqual([])
})

it('previews the actual new page independently of sibling order, mixed calls and optional missing files', async () => {
  const { action, write, read, preview } = fixture()
  const css = write('style.css', 'body { color: orange }')
  expect(await preview(css)).toBeUndefined()
  const page = write('cover.html', '<link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="later.png">')
  const list = action('file.list', {}, { kind: 'read', data: {} })
  expect(await preview(list, page)).toBe(file('cover.html'))
  expect(read).not.toHaveBeenCalled()
  const js = write('app.js', 'document.title="Ready"')
  expect(await preview(js, list)).toBe(file('cover.html'))
  expect(read.mock.calls).toEqual([[file('cover.html')]])
  expect(await preview(write('other.txt', 'app.js'))).toBeUndefined()
  expect(await preview(write('later.png', ''))).toBe(file('cover.html'))
})

it('follows the live entry and its script, including unsaved edits, rather than the old disk graph', async () => {
  const { action, write, preview, sources, bindings } = fixture()
  write('cover.html', '<script src="old.js"></script>')
  sources.set(file('cover.html'), '<script src="lib/load.js"></script>')
  sources.set(file('lib/load.js'), 'fetch("./current.json")')
  const patch = action('file.patch', { path: 'lib/load.js' }, { kind: 'read', data: {
    path: file('lib/load.js'), dirty: true, saved: false, status: 'applied',
    documentResult: { status: 'applied', documentId: 'script', operationId: 'edit',
      beforeRevision: 1, revision: 2, persistence: 'recoverable' } } })
  expect(await preview(patch)).toBe(file('cover.html'))
  expect(await preview(write('old.js', ''))).toBeUndefined()
  expect(await preview(write('lib/current.json', '[]'))).toBeUndefined()
  expect(await preview(write('current.json', '[42]'))).toBe(file('cover.html'))
  // A target handle routes through the document gateway, without a path in the receipt.
  bindings.set('script', file('lib/load.js'))
  sources.set(file('lib/load.js'), 'fetch("./new.json")')
  const gatewayPatch = action('file.patch', { target: 'open-editor' }, { kind: 'document-operation', affected: [],
    result: { status: 'applied', documentId: 'script', operationId: 'edit-again',
      beforeRevision: 2, revision: 3, persistence: 'recoverable' } })
  expect(await preview(gatewayPatch)).toBe(file('cover.html'))
  expect(await preview(write('new.json', '[53]'))).toBe(file('cover.html'))
})

it('does not reload after an unchanged or failed operation, nor pick a winner for shared changes', async () => {
  const { action, write, preview, read } = fixture()
  const html = '<script src="shared.js"></script>'
  const first = write('a.html', html), second = write('b.html', html)
  expect(await preview(first, second)).toBeUndefined()
  const failed = action('file.patch', { path: 'a.html' }, { kind: 'error', code: 'version-conflict', message: 'changed' })
  const unchanged = action('file.patch', { path: 'a.html' },
    { kind: 'read', data: { status: 'unchanged', path: file('a.html'), saved: true } })
  expect(await preview(failed, unchanged)).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  expect(await preview(write('shared.js', ''))).toBeUndefined()
  const edited = action('file.patch', { path: 'a.html' },
    { kind: 'read', data: { status: 'written', path: file('a.html'), saved: true } })
  expect(await preview(edited)).toBe(file('a.html'))
})

it('refreshes a typed module tree when a late data source matches the unsaved branch', async () => {
  const { write, preview, sources } = fixture()
  const app = write('src/app.tsx', 'import rows from "../old.csv"; export const App = () => <p>{rows.length}</p>')
  expect(await preview(app)).toBeUndefined()
  const page = write('deck.html', '<script type="module" src="./src/app.tsx"></script>')
  expect(await preview(page)).toBe(file('deck.html'))
  sources.set(file('src/app.tsx'), 'import rows from "../revised.csv"; export const App = () => <p>{rows.length}</p>')
  expect(await preview(write('old.csv', 'name\nYesterday'))).toBeUndefined()
  expect(await preview(write('revised.csv', 'name\nToday'))).toBe(file('deck.html'))
})

it('matches newly supplied images in an actual dynamic image directory without reading other files there', async () => {
  const { write, preview, read } = fixture()
  write('poster.html', '<script src="lib/paint.js"></script>')
  write('lib/paint.js', 'function show(name){ const brush = new Image(); brush.src = "./paint/" + name + ".svg" }')
  expect(await preview(write('paint/notes.txt', 'unrelated'))).toBeUndefined()
  expect(await preview(write('paint/sub/other.svg', '<svg/>'))).toBeUndefined()
  expect(await preview(write('paint/color.svg', '<svg/>'))).toBe(file('poster.html'))
  expect(new Set(read.mock.calls.flat())).toEqual(new Set([file('poster.html'), file('lib/paint.js')]))
})

it('collects all linked writes for delivery, including indirect imports, without the independent note', async () => {
  const { write, read } = fixture()
  write('src/charts.ts', 'import { colors } from "./palette.ts"; export const ink: string = colors[0]')
  write('src/palette.ts', 'export const colors = ["red"]')
  const files = ['src/charts.ts', 'src/palette.ts', 'notes.txt'].map(file)
  const { linked } = await referencedPageFiles('<script type="module" src="src/charts.ts"></script>',
    workspaceRoot, read, files)
  expect(linked).toEqual(new Set(files.slice(0, 2)))
})

it('keeps the author’s current view through unrelated writes, then refreshes once for a late dependency', async () => {
  const { write, preview, action, bindings } = fixture()
  const page = write('show.html', '<script src="later.js"></script>')
  bindings.set('page', file('show.html'))
  const view = action('view.check', { target: 'current' }, { kind: 'read', data: {
    identity: { documentId: 'page', epoch: 'original', revision: 0 },
  } })
  const note = write('author.txt', 'Instructions')
  expect(await preview(page, view, note)).toBeUndefined()
  const script = write('later.js', 'window.ready=true')
  expect(await preview(page, view, note, script)).toBe(file('show.html'))
})

it('can resume an existing project only at the HTML binding the author actually viewed', async () => {
  const { write, preview, action, bindings, sources } = fixture()
  bindings.set('page', file('show.html'))
  sources.set(file('show.html'), '<script src="first.js"></script>')
  expect(await preview(write('first.js', ''))).toBeUndefined()
  const observe = (bindingVersion: number) => action('view.observe', { path: 'show.html' }, { kind: 'read', data: {
    source: 'isolated-html-preview', identity: { documentId: 'page', epoch: 'original', revision: 0, bindingVersion },
  } })
  observe(0)
  sources.set(file('show.html'), '<script src="second.js"></script>')
  expect(await preview(write('second.js', ''))).toBeUndefined()
  observe(1)
  sources.set(file('show.html'), '<script src="current.js"></script>')
  expect(await preview(write('current.js', ''))).toBe(file('show.html'))
  bindings.set('page', file('redirected.html'))
  sources.set(file('redirected.html'), '<script src="other.js"></script>')
  expect(await preview(write('other.js', ''))).toBeUndefined()
})

it('reuses a completed preview on save only for the same edit and no intervening dependency change', async () => {
  const { write, action, preview } = fixture()
  const path = file('show.html')
  write('show.html', '<script src="numbers.js"></script>')
  const identity = { documentId: 'entry', epoch: 'first', revision: 2 }
  const view = (readyState = 'complete') => action('view.observe', { path }, { kind: 'read', data: {
    identity, readyState, dirty: true,
  } })
  const save = (revision = 2) => action('file.save', {}, { kind: 'read', data: {
    path, documentId: 'entry', epoch: 'first', currentRevision: revision, savedRevision: revision, dirty: false, status: 'saved',
  } })
  expect(await preview(save())).toBe(path)
  view('loading')
  expect(await preview(save())).toBe(path)
  view()
  expect(await preview(save())).toBeUndefined()
  view()
  expect(await preview(write('numbers.js', 'const n=6'), save())).toBe(path)
  view()
  expect(await preview(save(3))).toBe(path)
})
