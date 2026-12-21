// @vitest-environment node
import { glxDocumentDriver } from '../helpers/glxDocumentDriver'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { describe, expect, it } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { createMarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { documentHostRequestSchema } from '../../src/shared/workbench/desktop'
import type { DocumentModel, DocumentOperation, DocumentPersistence, DurableDocumentState } from '../../src/shared/workbench/document'

function persistence() {
  const states: DurableDocumentState[] = []
  let fail = false
  const port: DocumentPersistence = {
    async append(state) { if (fail) throw new Error('disk full'); states.push(structuredClone(state)) },
    async save(input) { return input.binding as Extract<typeof input.binding, { kind: 'file' }> },
  }
  return { port, states, fail: () => { fail = true } }
}
const model: DocumentModel = { kind: 'markdown', source: 'before', resources: { assets: {}, components: {} } }
async function setup() {
  const wal = persistence()
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model,
    binding: { kind: 'untitled', suggestedName: 'test.md' } }, createMarkdownDriver(), wal.port)
  return { session, wal }
}
function edit(session: DocumentSession, operationId: string, source: string, head?: string): DocumentOperation {
  const current = session.read()
  return { documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
    operationId, actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source },
      ...(head ? { amendHistory: { expectedTopOperationId: head } } : {}) } }
}
function history(session: DocumentSession, operationId: string, type: 'undo' | 'redo'): DocumentOperation {
  return { ...edit(session, operationId, ''), mutation: { type } }
}

describe('strict document history amendment', () => {
  it('amends GLX content and binary resources in one Undo/Redo and durable recovery entry', async () => {
    const wal = persistence(), driver = await glxDocumentDriver()
    const original = createGlxModel({ title: 'Initial', files: { 'assets/image.bin': Uint8Array.from([1, 2, 3]) } })
    const session = await DocumentSession.create({ documentId: 'course', epoch: 'e1', model: original,
      binding: { kind: 'untitled', suggestedName: 'test.glx' } }, driver, wal.port)
    const source = JSON.stringify({ ...JSON.parse(original.source), title: 'Edited' })
    const first: DocumentOperation = { ...edit(session, 'edit', source), historyGroup: 'logical-edit' }
    expect(await session.execute(first)).toMatchObject({ status: 'applied' })
    const resources = session.read().model.resources
    resources.assets['assets/copied.bin'] = Uint8Array.from(resources.assets['assets/image.bin']!)
    const amend: DocumentOperation = { ...edit(session, 'amend', source),
      mutation: { type: 'command', command: { type: 'markdown.replace', source, resources }, amendHistory: { expectedTopOperationId: 'edit' } } }
    const receipt = await session.execute(amend)
    expect(receipt).toMatchObject({ status: 'applied', beforeRevision: 1, revision: 2 })
    expect(session.read()).toMatchObject({ undoDepth: 1, redoDepth: 0, undoHead: { operationId: 'amend', actor: 'human' } })
    const persisted = wal.states.at(-1)!
    expect(persisted.past[0]!.historyGroup).toBe('logical-edit')
    expect(persisted.past[0]!.effects).toHaveLength(2)
    const count = wal.states.length
    expect(await session.execute(amend)).toEqual(receipt)
    expect(wal.states).toHaveLength(count)
    await driver.close(false)
    const restored = await DocumentSession.restore(persisted, 'e2', driver, wal.port)
    await restored.execute(history(restored, 'undo', 'undo'))
    expect(restored.read().model.source).toBe(original.source)
    expect(restored.read().model.resources.assets['assets/image.bin']).toEqual(original.resources.assets['assets/image.bin'])
    expect(restored.read().model.resources.assets['assets/copied.bin']).toBeUndefined()
    await restored.execute(history(restored, 'redo', 'redo'))
    expect(restored.read().model).toMatchObject({ source, resources })
  })

  it.each(['document', 'epoch', 'revision', 'head', 'actor', 'run', 'redo'] as const)('rejects %s mismatch without model, resources, history, or WAL changes', async kind => {
    const { session, wal } = await setup()
    await session.execute(edit(session, 'first', 'edited'))
    if (kind === 'redo') {
      await session.execute(edit(session, 'second', 'later'))
      await session.execute(history(session, 'undo', 'undo'))
    }
    const request = edit(session, 'amend', 'bad', 'first')
    if (kind === 'document') request.documentId = 'other'
    if (kind === 'epoch') request.epoch = 'other'
    if (kind === 'revision') request.baseRevision--
    if (kind === 'head' && request.mutation.type === 'command') request.mutation.amendHistory!.expectedTopOperationId = 'other'
    if (kind === 'actor') request.actor = 'external'
    if (kind === 'run') request.runId = 'other'
    const before = session.read(), count = wal.states.length
    expect(await session.execute(request)).toMatchObject({ status: 'conflict', applied: false })
    expect(session.read()).toEqual(before)
    expect(wal.states).toHaveLength(count)
  })

  it('does not fall back to historyGroup push after a serially earlier writer changes the head', async () => {
    const { session, wal } = await setup()
    await session.execute(edit(session, 'first', 'edited'))
    const late = edit(session, 'amend', 'fallback', 'first')
    const earlier = session.execute(edit(session, 'second', 'new edit'))
    const amend = session.execute(late)
    expect(await earlier).toMatchObject({ status: 'applied' })
    expect(await amend).toMatchObject({ status: 'conflict', code: 'stale-revision' })
    expect(session.read()).toMatchObject({ undoDepth: 2, model: { source: 'new edit' } })
    expect(wal.states.at(-1)!.operations.map(value => value.operationId)).toEqual(['first', 'second'])
  })

  it('amends an unchanged history head after a no-op and leaves no-op amendments unchanged', async () => {
    const { session } = await setup()
    await session.execute(edit(session, 'first', 'edited'))
    await session.execute(edit(session, 'noop', 'edited'))
    expect(await session.execute(edit(session, 'amend', 'fallback', 'first'))).toMatchObject({ status: 'applied' })
    const revision = session.read().revision
    expect(await session.execute(edit(session, 'noop-amend', 'fallback', 'amend'))).toMatchObject({ status: 'unchanged', revision })
    expect(session.read()).toMatchObject({ undoDepth: 1, undoHead: { operationId: 'amend' } })
    await session.execute(history(session, 'undo', 'undo'))
    expect(session.read().model).toMatchObject({ source: 'before' })
  })

  it('does not publish a candidate or alter history if the amendment WAL append fails', async () => {
    const { session, wal } = await setup()
    await session.execute(edit(session, 'first', 'edited'))
    const before = session.read(), count = wal.states.length
    wal.fail()
    expect(await session.execute(edit(session, 'amend', 'fallback', 'first'))).toMatchObject({ status: 'failed', code: 'recovery-write-failed' })
    expect(session.read()).toEqual(before)
    expect(wal.states).toHaveLength(count)
  })

  it('accepts only the strict command amendment envelope over desktop IPC', async () => {
    const { session } = await setup()
    const request = edit(session, 'amend', 'fallback', 'first')
    expect(documentHostRequestSchema.safeParse({ type: 'dispatch', operation: request }).success).toBe(true)
    for (const mutation of [
      { ...request.mutation, amendHistory: { expectedTopOperationId: '' } },
      { ...request.mutation, amendHistory: { expectedTopOperationId: 'first', extra: true } },
      { type: 'undo', amendHistory: { expectedTopOperationId: 'first' } },
    ]) expect(documentHostRequestSchema.safeParse({ type: 'dispatch', operation: { ...request, mutation } }).success).toBe(false)
  })
})
