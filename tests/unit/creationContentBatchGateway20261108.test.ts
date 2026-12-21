// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, onTestFinished } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { glxProjectGateway, page } from '../helpers/glxProjectGateway'
import { firstPage, opening, openTaskProject, otherPage } from '../helpers/glxTaskProject'

it('repairs a failed middle edit under a page grant without an intermediate partial write or any sibling-page mutation', async () => {
  const h = await openTaskProject([{ kind: 'course-surface', surfaceId: 'start' }])
  onTestFinished(h.close)
  const before = h.session.read(), original = modelToProjectData(before.model)
  const patch = (middle: string) => h.tools.executeOrdinary(h.run, randomUUID(), { name: 'file.patch', input: {
    source: 'project', path: firstPage, edits: [
      { oldText: '<p>', newText: '<h1>' }, { oldText: middle, newText: 'First draft' }, { oldText: '</p>', newText: '</h1>' },
    ],
  } })
  expect(await patch('wrong old text')).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(h.session.read()).toEqual(before)
  expect(await patch('开场')).toMatchObject({ kind: 'read', data: {
    path: firstPage, status: 'applied', beforeRevision: before.revision, revision: before.revision + 1,
  } })
  const after = h.session.read(), updated = modelToProjectData(after.model)
  expect(updated.files[firstPage]).toBe(opening.replace('<p>开场</p>', '<h1>First draft</h1>'))
  expect(updated.files[otherPage]).toBe(original.files[otherPage])
  expect(after.undoDepth).toBe(before.undoDepth + 1)
})

it('rejects a missing middle page with no phantom IDs or History, then settles the repaired relationship batch only once', async () => {
  const h = await glxProjectGateway({ 'new.html': '<h1>Candidate</h1>' }), before = h.owner.read()
  const request = (pageId: string) => h.request([
    { op: 'page.add', page: page('new') },
    { op: 'page.update', pageId, patch: { title: 'First draft' } },
    { op: 'page.move', pageId: 'new', index: 0 },
  ])
  const failed = await h.tool('project.edit', request('missing'))
  expect(failed).toMatchObject({ kind: 'error' })
  expect(failed).not.toHaveProperty('data.revision')
  expect(h.owner.read()).toEqual(before)
  const corrected = request('new')
  const committed = await h.tool('project.edit', corrected)
  expect(committed).toMatchObject({ kind: 'read', data: { status: 'applied', operationId: corrected.operationId,
    documentId: h.documentId, beforeRevision: before.revision, revision: before.revision + 1, pageCount: 2 } })
  expect(await h.tool('project.edit', corrected)).toEqual(committed)
  expect(h.snapshot().deck.pages[0]).toMatchObject({ id: 'new', title: 'First draft' })
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
})

it('adds a complete new page from its authored HTML without a prior target and preserves that file on layout undo', async () => {
  const h = await glxProjectGateway()
  const draft = '<h1>First draft</h1>'
  expect(await h.tool('file.write', { source: 'project', path: 'new.html', content: draft, mode: 'create' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied', path: 'new.html' } })
  const before = h.owner.read()
  await h.change([{ op: 'page.add', page: page('new', 'New page') }])
  expect(h.snapshot().deck.pages.at(-1)).toMatchObject({ id: 'new', title: 'New page', path: 'new.html' })
  expect(h.snapshot().files['new.html']).toBe(draft)
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
  expect(await h.history('undo')).toEqual(modelToProjectData(before.model))
})

it('edits the initial program entry as an original without replacing the owner or other resources', async () => {
  const h = await glxProjectGateway({ 'scripts/main.js': 'setup()' }), before = h.snapshot(), head = h.owner.read()
  const html = '<main>Program body</main><script src="scripts/main.js"></script>'
  const entry = before.manifest.entry
  const { version } = await h.readSource(entry)
  expect(await h.write(entry, html, version)).toMatchObject({ kind: 'read', data: { status: 'applied', path: entry } })
  expect(h.snapshot()).toEqual({ ...before, files: { ...before.files, [entry]: html } })
  expect(h.owner.read().undoDepth).toBe(head.undoDepth + 1)
})
