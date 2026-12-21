// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { formalCreationReviewContent } from '../../src/core/tools/creationReviewScope'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const sourceText = 'window.launch = () => "step"'
const first = 'pages/first.html', second = 'pages/second.html'

async function fixture(crossPage = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'glx-formal-review-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }))
  const host = new DocumentHostService(directory), gateway = host.tools
  const pages = [first, second].map((path, i) => ({ id: i ? 'b' : 'a', title: path, path, width: 1280, height: 720 }))
  const opened = await host.createGlx(createGlxModel({ title: 'Formal review', entry: first, files: {
    '.guoling/deck.json': Buffer.from(JSON.stringify({ pages, toc: [{ pageIds: ['a', 'b'] }] })),
    [first]: Buffer.from('<link rel="stylesheet" href="theme.css"><main>First</main><script src="main.js"></script>'
      + (crossPage ? '<iframe src="second.html"></iframe>' : '')),
    [second]: Buffer.from('<main>Second</main><script src="private.js"></script>'),
    'pages/main.js': Buffer.from(sourceText), 'pages/theme.css': Buffer.from('main{color:blue}'),
    'pages/private.js': Buffer.from('window.secret = "sibling"'),
  } }))
  const session = host.registry.get(opened.documentId), snapshot = () => session.read()
  cleanups.push(async () => {
    await gateway.stop('parent')
    await host.operate({ type: 'close', documentId: opened.documentId, discardDirty: true })
  })
  await gateway.beginRun({ runId: 'parent', actor: 'agent',
    documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const contexts = new Map([[first, { documentId: session.documentId, epoch: snapshot().epoch, path: first,
    target: { kind: 'container', container: { kind: 'page', pageId: 'a' } } }]])
  let serial = 0
  const command = (change: (data: ReturnType<typeof modelToProjectData>) => void) => {
    const { documentId, epoch } = snapshot(), operationId = 'human-command-' + ++serial
    return session.executeGlx({ documentId, epoch, actor: 'human', operationId, requestDigest: operationId }, current => {
      const data = modelToProjectData(current.model)
      change(data)
      return projectDataToGlxModel(data, current.model)
    })
  }
  const history = (type: 'undo' | 'redo') => {
    const before = snapshot()
    return session.execute({ documentId: before.documentId, epoch: before.epoch, baseRevision: before.revision,
      actor: 'human', operationId: 'human-history-' + ++serial, mutation: { type } })
  }
  const updateFirst = (callId: string) => gateway.executeOrdinary('parent', callId, { name: 'file.patch',
    input: { source: 'project', path: first, oldText: 'First', newText: 'Updated' } })
  return { gateway, snapshot, contexts, command, history, updateFirst }
}

it('keeps the reviewed page and shared inputs read-only while another page and a new page remain writable', async () => {
  const h = await fixture(), before = h.snapshot()
  const held = await h.gateway.holdCreationReview('parent', 'candidate-a', h.contexts)
  expect(held).toHaveLength(1)
  expect(held[0]).toMatchObject({ context: { storage: 'document', path: first, revision: before.revision },
    sources: [], glx: { snapshot: { documentId: before.documentId, epoch: before.epoch, revision: before.revision } } })
  expect(h.snapshot()).toEqual(before)
  expect(await h.updateFirst('blocked-author-write')).toMatchObject({ kind: 'error', code: 'creation-review-pending' })

  for (const change of [
    (data: ReturnType<typeof modelToProjectData>) => { data.files['pages/theme.css'] = 'main{color:red}' },
    (data: ReturnType<typeof modelToProjectData>) => { data.files['pages/main.js'] = 'window.launch = null' },
    (data: ReturnType<typeof modelToProjectData>) => { data.deck.pages[0]!.width = 960 },
    (data: ReturnType<typeof modelToProjectData>) => { data.deck.pages.reverse() },
  ]) {
    expect(await h.command(change)).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
    expect(h.snapshot()).toEqual(before)
  }

  expect(await h.command(data => {
    data.files[second] = 'Second lesson completed'
    data.files['pages/new.html'] = '<p>New independent page</p>'
    data.deck.pages.push({ ...data.deck.pages[1]!, id: 'new-page', path: 'pages/new.html' })
    data.deck.toc[0]!.pageIds.push('new-page')
  })).toMatchObject({ status: 'applied', revision: before.revision + 1 })
  const changed = modelToProjectData(h.snapshot().model)
  expect(changed.files[first]).toEqual(modelToProjectData(before.model).files[first])
  expect(changed.files[second]).toBe('Second lesson completed')
  expect(changed.deck.pages.map(page => page.id)).toContain('new-page')
  expect(h.gateway.creationReviewSnapshots('parent', 'candidate-a').get(first)).toEqual(held[0]!.glx.snapshot)

  h.gateway.releaseCreationReview('parent', 'candidate-a')
  expect(h.gateway.creationReviewSnapshots('parent', 'candidate-a').size).toBe(0)
  expect(await h.updateFirst('released-author-write')).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(modelToProjectData(h.snapshot().model).files[first]).toContain('Updated')
})

it('protects transitive rendering dependencies without granting the reviewer another page or its private sources', async () => {
  const h = await fixture(true), before = h.snapshot()
  await h.gateway.holdCreationReview('parent', 'candidate-source', h.contexts)
  const files = formalCreationReviewContent(before.model, 'a').sources
  expect(files['pages/main.js']).toBe(sourceText)
  expect(files[second]).toBeUndefined()
  expect(files['pages/private.js']).toBeUndefined()
  for (const key of [second, 'pages/main.js', 'pages/private.js']) {
    expect(await h.command(data => { data.files[key] = 'changed' })).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
    expect(h.snapshot()).toEqual(before)
  }
  h.gateway.releaseCreationReview('parent', 'candidate-source')
  expect(await h.command(data => { data.files[second] = 'Second lesson completed' })).toMatchObject({ status: 'applied' })
  expect(modelToProjectData(h.snapshot().model).files[second]).toBe('Second lesson completed')
})

it('rejects History changes without side effects while review is pending and allows human Undo after stop', async () => {
  const h = await fixture(), before = h.snapshot()
  expect(await h.command(data => { data.deck.pages[0]!.width = 900 })).toMatchObject({ status: 'applied' })
  await h.gateway.holdCreationReview('parent', 'candidate-a', h.contexts)
  const held = h.snapshot()
  expect(held.undoDepth).toBe(1)
  expect(await h.history('undo')).toMatchObject({ status: 'denied', code: 'creation-review-pending' })
  expect(h.snapshot()).toEqual(held)
  await h.gateway.stop('parent')
  const stopped = h.snapshot()
  expect(stopped.undoDepth).toBe(held.undoDepth)
  expect(stopped.redoDepth).toBe(held.redoDepth)
  expect(await h.history('undo')).toMatchObject({ status: 'applied' })
  expect(modelToProjectData(h.snapshot().model)).toEqual(modelToProjectData(before.model))
  expect(h.snapshot().undoDepth).toBe(0)
  expect(h.snapshot().redoDepth).toBe(1)
})
