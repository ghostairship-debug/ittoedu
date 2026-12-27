// @vitest-environment node
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { assembledPage, EffectivePageDraftStore, resolveEffectivePageDraft, unresolvedPageResources } from '../../src/main/workbench/execution/effectivePageDraft'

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
  return { action, write, sources, bindings, read, remaining: () => unresolvedPageResources(record, drafts),
    preview: (...batch: ExecutionToolRecord[]) => assembledPage(record, drafts, batch, read, id => bindings.get(id)) }
}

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
