import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { TextDriver } from '../../src/core/drivers/TextDriver'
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
