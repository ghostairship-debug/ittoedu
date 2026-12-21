// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { publicWriteToolResult } from '../../src/core/tools/publicWriteReceipt'
import { agentFileReceipt, applicationEventFacts, committedFact, modelToolResult } from '../../src/core/tools/modelToolResult'
import { estimateSerializedTokens } from '../../src/core/execution/modelContextBudget'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

it('keeps file write and lookup receipts small for 1KB, 1MB and 5MB originals and preserves undo/redo', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'glx-receipts-'))
  const host = new DocumentHostService(path.join(base, 'host'))
  const sizes: number[] = [], tokens: number[] = []
  try {
    const { documentId, epoch } = await host.createGlx(createGlxModel({ title: '写回执' }))
    const session = host.registry.get(documentId), runId = 'run'
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    const history = async (type: 'undo' | 'redo') => {
      const baseRevision = session.read().revision
      expect(await session.execute({ actor: 'human', operationId: type + '-' + baseRevision,
        documentId, epoch, baseRevision, mutation: { type } })).toMatchObject({ status: 'applied' })
    }
    for (const length of [1024, 1024 ** 2, 5 * 1024 ** 2]) {
      const content = '<p>PAYLOAD_SENTINEL_' + 'x'.repeat(length) + '</p>'
      const filename = 'assets/' + length + '.html'
      const call = { name: 'file.write', input: { source: 'project', path: filename, mode: 'create', content } }
      const before = session.read(), callId = 'create-' + length
      const result = await host.tools.execute(runId, callId, call)
      const projected = modelToolResult(call.name, result)
      expect(committedFact(call.name, projected)).toMatchObject({ documentId, status: 'applied',
        beforeRevision: before.revision, revision: before.revision + 1 })
      expect(projected).toMatchObject({ kind: 'read', data: { path: filename, version: expect.any(String), epoch } })
      expect(await host.tools.lookup(runId, callId, call)).toEqual(result)
      expect(await host.tools.execute(runId, callId, call)).toEqual(result)
      const serialized = JSON.stringify(projected)
      expect(serialized).not.toContain('PAYLOAD_SENTINEL')
      sizes.push(Buffer.byteLength(serialized)); tokens.push(estimateSerializedTokens(serialized))
      const current = session.read()
      expect(current.undoDepth).toBe(before.undoDepth + 1)
      expect(modelToProjectData(current.model).files[filename] === content).toBe(true)
      await history('undo')
      expect(Object.hasOwn(modelToProjectData(session.read().model).files, filename)).toBe(false)
      await history('redo')
      expect(modelToProjectData(session.read().model).files[filename] === content).toBe(true)
      // A later revision does not change a previous write acknowledgement.
      expect(await host.tools.lookup(runId, callId, call)).toEqual(result)
    }
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(128)
    expect(Math.max(...tokens) - Math.min(...tokens)).toBeLessThanOrEqual(128)
    const baseline = session.read()
    const conflict = await host.tools.execute(runId, 'invalid', { name: 'file.patch', input: {
      source: 'project', path: 'index.html', oldText: 'missing', newText: 'PRIVATE_SENTINEL' + 'x'.repeat(2 * 1024 ** 2),
    } })
    expect(applicationEventFacts('file.patch', conflict)).toEqual({ applicationStatus: 'conflict' })
    expect(JSON.stringify(conflict)).not.toContain('PRIVATE_SENTINEL')
    expect(session.read().revision).toBe(baseline.revision)
    await host.tools.stop(runId)
  } finally {
    await closeTestDocuments(host)
    await rm(base, { recursive: true, force: true, maxRetries: 3 })
  }
}, 60_000)

it('keeps source and layout proof without publishing internal fields in direct or nested receipts', () => {
  const core = { documentId: 'document', operationId: 'op', beforeRevision: 1, revision: 2,
    status: 'applied' as const, persistence: 'recoverable' as const, projectSource: { path: 'index.html', version: 'new' },
    projectLayout: { pageCount: 3, overlaps: [], outOfBounds: [] } }
  const internal = { ...core, appliedChanges: { changes: [{ value: 'PRIVATE_SENTINEL' }] } }
  const direct = publicWriteToolResult('file.patch', { kind: 'document-operation', result: internal, affected: [] })
  const image = publicWriteToolResult('image.generate', { kind: 'read', data: { application: { receipt: internal } } })
  const nested = agentFileReceipt('file.patch', { kind: 'read', data: { documentResult: internal,
    operationId: 'op', status: 'applied', beforeVersion: 'old', afterVersion: 'new' } })
  for (const result of [direct, image, nested]) expect(JSON.stringify(result)).not.toContain('PRIVATE_SENTINEL')
  expect(committedFact('file.patch', direct)).toEqual(core)
  expect(committedFact('image.generate', image)).toEqual(core)
  expect(committedFact('file.patch', nested)).toEqual(core)
  expect(internal.appliedChanges.changes[0].value).toBe('PRIVATE_SENTINEL')
})
