import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import type { DocumentPersistence } from '../../src/shared/workbench/document'
import { HtmlDocumentEditor } from '../../src/renderer/documentFiles/html/HtmlDocumentEditor'

afterEach(async () => {
  // Keep the port alive until the editor releases its last preview lease.
  await act(async () => { cleanup() })
  vi.unstubAllGlobals()
})

it.each(['script', 'entry'])('reloads once for a reconciled open script and its disk copy (%s first)', async first => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const driver = new TextDriver(), bytes = (value: string) => new TextEncoder().encode(value)
  const original = 'const limit = 2', disk = 'const limit = 1', merged = disk + '\nconst label = "手改"'
  const create = (name: string, source: string) => DocumentSession.create({ documentId: name, epoch: 'epoch',
    model: driver.load(bytes(source)), saved: true, binding: { kind: 'file', path: '/site/' + name, version: 'old', bindingVersion: 1 } },
  driver, { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const script = await create('main.js', original)
  const source = '<script src="main.js"></script>'
  const entry = (await create('index.html', source)).read()
  entry.model.resources.assets['main.js'] = bytes(original)
  const props = { committed: entry, tabId: 'tab', source, onDraft() {}, onUndo() {}, onRedo() {} }
  const loads: string[] = []
  const workspaceFiles = async ({ type }: { type: string }) => {
    if (type !== 'html-preview.open') return { released: true }
    const current = script.read()
    if (current.model.kind !== 'text') throw new Error('Expected script')
    loads.push(current.model.source)
    const loadId = 'load-' + loads.length
    return { leaseId: loadId, loadId, documentId: entry.documentId, epoch: 'epoch', revision: props.committed.revision,
      bindingVersion: 1, url: `courseware-preview://${loadId}.app/index.html`,
      localScripts: [{ name: 'main.js', path: '/site/main.js', version: 'old' }],
      openScripts: [{ name: 'main.js', documentId: script.documentId, epoch: 'epoch', revision: current.revision,
        source: current.model.source, dirty: current.dirty, undoDepth: current.undoDepth, redoDepth: current.redoDepth }] }
  }
  vi.stubGlobal('desktopAPI', { workspaceFiles, documents: { subscribe: script.subscribe.bind(script), readAuthoringDrafts: async () => null } })
  const view = render(<HtmlDocumentEditor {...props} />)
  const frame = await view.findByTitle('HTML 预览')
  await act(async () => {
    await script.execute({ documentId: script.documentId, epoch: 'epoch', baseRevision: 0, actor: 'human', operationId: 'edit',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: original + '\nconst label = "手改"' } } })
  })
  const updateEntry = () => {
    props.committed = { ...entry, revision: 1, undoHead: { actor: 'external', operationId: 'disk:entry' },
      model: { ...entry.model, resources: { assets: { 'main.js': bytes(disk) }, components: {} } } }
    view.rerender(<HtmlDocumentEditor {...props} />)
  }
  if (first === 'entry') await act(async () => updateEntry())
  else view.rerender(<HtmlDocumentEditor {...props} active={false} />)
  expect(loads).toEqual([original])
  await act(async () => {
    await script.reconcileFile({ epoch: 'epoch', baseRevision: 1, bindingVersion: 1 }, async () => ({
      model: driver.load(bytes(merged)), version: 'new', diskModel: driver.load(bytes(disk)), matchesDisk: false,
    }))
  })
  if (first === 'script') {
    expect(loads).toEqual([original])
    view.rerender(<HtmlDocumentEditor {...props} />)
  }
  await waitFor(() => expect(frame).toHaveAttribute('src', 'courseware-preview://load-2.app/index.html'))
  if (first === 'script') await act(async () => updateEntry())
  expect(loads).toEqual([original, merged])
})

it.each(['discard', 'save-as', 'save', 'undo'] as const)('retires a loaded script draft from the combined save without changing the page reference (%s)', async action => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const driver = new TextDriver(), load = (source: string) => driver.load(new TextEncoder().encode(source))
  const path = '/site/main.js', original = 'const n=1', draft = 'const n=2'
  const file = (path: string) => ({ kind: 'file' as const, path, version: 'disk', bindingVersion: 1 })
  const persistence: DocumentPersistence = { async append() {}, async save({ binding }) {
    if (binding.kind !== 'file') throw new Error('Expected file')
    return { ...binding, version: 'draft' }
  } }
  const script = await DocumentSession.create({ documentId: 'script', epoch: 'script-epoch', model: load(original),
    saved: true, binding: file(path) }, driver, persistence)
  await script.execute({ documentId: script.documentId, epoch: 'script-epoch', baseRevision: 0, actor: 'human',
    operationId: 'edit', mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } } })
  const source = '<script src="main.js"></script>'
  const entry = await DocumentSession.create({ documentId: 'page', epoch: 'epoch', model: load(source),
    saved: true, binding: file('/site/index.html') }, driver, persistence)
  const pending = vi.fn(), loads: string[] = []
  let closed = false
  const workspaceFiles = async ({ type }: { type: string }) => {
    if (type !== 'html-preview.open') return { released: true }
    const current = closed ? null : script.read()
    const opened = current?.binding.kind === 'file' && current.binding.path === path ? current : null
    loads.push(opened?.model.source ?? original)
    const loadId = 'load-' + loads.length
    return { leaseId: loadId, loadId, documentId: 'page', epoch: 'epoch', revision: 0, bindingVersion: 1,
      url: 'courseware-preview://' + loadId + '.app/index.html',
      localScripts: [{ name: 'main.js', path, version: opened?.model.source === draft ? 'draft' : 'disk' }],
      openScripts: opened ? [{ name: 'main.js', documentId: opened.documentId, epoch: opened.epoch, revision: opened.revision,
        source: opened.model.source, dirty: opened.dirty, undoDepth: opened.undoDepth, redoDepth: opened.redoDepth }] : [] }
  }
  const subscribe = (listener: Parameters<DocumentSession['subscribe']>[0]) => closed ? () => {} : script.subscribe(listener)
  vi.stubGlobal('desktopAPI', { workspaceFiles, documents: { subscribe, readAuthoringDrafts: async () => null } })
  const view = render(<HtmlDocumentEditor committed={entry.read()} tabId="tab" source={source}
    onDraft={() => {}} onUndo={() => {}} onRedo={() => {}} onPendingScriptsChange={pending} />)
  const frame = await view.findByTitle('HTML 预览')
  expect(pending).toHaveBeenLastCalledWith(['main.js'])
  await act(async () => {
    if (action === 'discard') closed = await script.close({ discardDirty: true })
    else if (action === 'undo') await script.execute({ documentId: script.documentId, epoch: 'script-epoch', baseRevision: 1,
      actor: 'human', operationId: 'undo', mutation: { type: 'undo' } })
    else await script.save(action === 'save-as' ? file('/site/copy.js') : undefined)
  })
  expect(pending).toHaveBeenLastCalledWith([])
  expect(loads).toEqual([draft])
  if (action === 'save') {
    expect(view.queryByText(/预览仍在运行/)).toBeNull()
  } else {
    fireEvent.click(view.getByRole('button', { name: '重载并采用当前稿' }))
    await waitFor(() => expect(frame).toHaveAttribute('src', 'courseware-preview://load-2.app/index.html'))
    expect(loads).toEqual([draft, original])
  }
  expect(entry.read().model.source).toBe(source)
})

it('refreshes a hidden page when its data changes, ignoring a different file with the same name', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const driver = new TextDriver()
  const source = '<script>fetch("./data/plan.json")</script>'
  const entry = await DocumentSession.create({ documentId: 'page', epoch: 'epoch',
    model: driver.load(new TextEncoder().encode(source)), saved: true,
    binding: { kind: 'file', path: '/site/index.html', version: 'old', bindingVersion: 1 } },
  driver, { async append() {}, async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> } })
  const props = { committed: entry.read(), tabId: 'tab', source, onDraft() {}, onUndo() {}, onRedo() {} }
  const path = '/site/data/plan.json'
  let count = 0
  const workspaceFiles = async ({ type }: { type: string }) => {
    if (type !== 'html-preview.open') return { released: true }
    const loadId = 'load-' + ++count
    return { leaseId: loadId, loadId, documentId: 'page', epoch: 'epoch', revision: 0, bindingVersion: 1,
      url: 'courseware-preview://' + loadId + '.app/index.html', localData: [{ name: 'data/plan.json', path }] }
  }
  const handlers = new Set<(event: object) => void>()
  vi.stubGlobal('desktopAPI', { workspaceFiles, documents: { readAuthoringDrafts: async () => null,
    subscribe: (listener: (event: object) => void) => { handlers.add(listener); return () => handlers.delete(listener) } } })
  const view = render(<HtmlDocumentEditor {...props} />)
  const frame = await view.findByTitle('HTML 预览')
  const changed = (filename: string, saving = false) => act(async () => {
    for (const call of [...handlers]) call({ type: 'updated', head: { documentId: filename, epoch: 'data',
      revision: 1, dirty: true, saving, binding: { kind: 'file', path: filename, version: 'old' } } })
  })
  await changed('/site/plan.json')
  expect(count).toBe(1)
  view.rerender(<HtmlDocumentEditor {...props} active={false} />)
  // A second edit can land while the prior revision is still saving.
  await changed(path, true)
  expect(count).toBe(1)
  view.rerender(<HtmlDocumentEditor {...props} />)
  await waitFor(() => expect(frame).toHaveAttribute('src', 'courseware-preview://load-2.app/index.html'))
  expect(count).toBe(2)
})
