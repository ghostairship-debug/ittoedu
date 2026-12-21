// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { prepareProjectEdit } from '../../src/core/v2/projectEdit'
import { openTaskProject, taskModel } from '../helpers/glxTaskProject'

it('detaches mutable metadata and retains unrelated source originals when preparing an accepted GLX change', () => {
  const original = modelToProjectData(taskModel(800, 'start', { 'cover.png': new Uint8Array([0, 1, 2]) }))
  const result = prepareProjectEdit(original, 5, { operationId: 'move', expectedRevision: 5,
    operations: [{ op: 'block.move', blockId: 'card', x: 88, y: 77 }] })
  expect(result.next.canvas.blocks[0].frame).toMatchObject({ x: 88, y: 77 })
  expect(original.canvas.blocks[0].frame).toMatchObject({ x: 10, y: 20 })
  expect(result.next.files['cover.png']).toBe(original.files['cover.png'])
  result.next.deck.pages[1].title = '独立副本'
  expect(original.deck.pages[1].title).toBe('旁页')
})

it('rejects an invalid later operation without publishing partial metadata or history and undoes the successful retry once', async () => {
  const { run, session, tools, close } = await openTaskProject()
  try {
    const before = session.read()
    const move = { op: 'block.move', blockId: 'card', x: 70, y: 90 }
    const edit = (operations: unknown[]) => tools.execute(run, randomUUID(), { name: 'project.edit', input: {
      operationId: randomUUID(), expectedRevision: before.revision, operations,
    } })
    const failed = await edit([move, { op: 'block.remove', blockId: 'missing' }])
    expect(failed).toMatchObject({ kind: 'error' })
    expect(session.read()).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth, model: before.model })
    expect(await edit([move, { op: 'page.update', pageId: 'start', patch: { nextPageId: 'other' } }])).toMatchObject({ kind: 'read' })
    const applied = session.read()
    expect(applied.undoDepth).toBe(before.undoDepth + 1)
    expect(modelToProjectData(applied.model).deck.pages[0].nextPageId).toBe('other')
    expect(await session.execute({ documentId: applied.documentId, epoch: applied.epoch, actor: 'human',
      operationId: randomUUID(), baseRevision: applied.revision, mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect(session.read().model).toEqual(before.model)
  } finally { await close() }
})
