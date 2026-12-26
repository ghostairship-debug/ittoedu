// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import * as targets from '../../src/core/tools/ToolTargets'

const whole = { kind: 'document' } as const
const source = '<h1>东岸</h1>'
afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const driver = new TextDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No disk access') } } })
  const create = () => registry.create(driver.load(Buffer.from(source)), 'lesson.html')
  const session = await create()
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID)
  const { documentId } = session
  await gateway.beginRun({ runId: 'ask', actor: 'agent', documents: [{ documentId, writable: [whole] }] })
  return { create, session, gateway, documentId, footprint: vi.spyOn(targets, 'targetFootprint') }
}

it('shares only the whole-source calculation across fresh handles and still verifies writes against the live document', async () => {
  const { gateway, session, documentId, footprint } = await fixture()
  const initial = await gateway.issueTarget('ask', documentId, whole)
  const [document] = await gateway.currentDocumentFacts('ask')
  const readOnly = await gateway.issueTarget('ask', documentId, whole, { readOnly: true })
  expect(new Set([initial, document!.target, readOnly]).size).toBe(3)
  expect(footprint).toHaveBeenCalledTimes(1)
  await expect(gateway.resolveWholeDocumentHandle('ask', readOnly, 'write')).rejects.toMatchObject({ code: 'not-authorized' })
  expect(await gateway.resolveWholeDocumentHandle('ask', document!.target, 'write')).toMatchObject({ documentId, revision: 0 })
  expect(footprint).toHaveBeenCalledTimes(2)

  const { epoch, revision } = session.read()
  const changed = await session.execute({ documentId, epoch, baseRevision: revision, operationId: randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: '<h1>北岸</h1>' } } })
  expect(changed.status).toBe('applied')
  await expect(gateway.resolveWholeDocumentHandle('ask', initial, 'write')).rejects.toMatchObject({ code: 'target-conflict' })
  footprint.mockClear()
  const [fresh] = await gateway.currentDocumentFacts('ask')
  expect(fresh!.revision).toBe(1)
  expect(footprint).toHaveBeenCalledTimes(1)
  expect(await gateway.resolveWholeDocumentHandle('ask', fresh!.target, 'write')).toMatchObject({ revision: 1 })
})

it('does not reuse another observed source, document, or revoked lease even at the same revision', async () => {
  const { gateway, create, session, documentId, footprint } = await fixture()
  const first = await gateway.issueTarget('ask', documentId, whole)
  const other = session.read()
  other.model.source = '<h1>南岸</h1>'
  const observed = await gateway.issueTarget('ask', documentId, whole, { observed: other })
  expect(footprint).toHaveBeenCalledTimes(2)
  await expect(gateway.resolveWholeDocumentHandle('ask', observed, 'write')).rejects.toMatchObject({ code: 'target-conflict' })

  const sibling = await create()
  await gateway.attachRunDocument('ask', sibling.documentId, false)
  footprint.mockClear()
  await gateway.currentDocumentFacts('ask')
  expect(footprint).toHaveBeenCalledTimes(1)
  await gateway.stopRunDocument('ask', documentId)
  expect(gateway.runtimeCounts('ask').sourceCharacters).toBe(source.length)
  await gateway.attachRunDocument('ask', documentId, false)
  await expect(gateway.resolveWholeDocumentHandle('ask', first, 'read')).rejects.toMatchObject({ code: 'invalid-target' })
  footprint.mockClear()
  const renewed = await gateway.issueTarget('ask', documentId, whole)
  expect(footprint).toHaveBeenCalledTimes(1)
  await expect(gateway.resolveWholeDocumentHandle('ask', renewed, 'write')).rejects.toMatchObject({ code: 'not-authorized' })
  await gateway.stop('ask')
  expect(gateway.runtimeCounts('ask')).toMatchObject({ handles: 0, sourceCharacters: 0 })
})
