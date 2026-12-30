// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import type { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionChangeReviewService } from '../../src/main/workbench/review/ExecutionChangeReviewService'
import type { ExecutionRunRecord, ExecutionToolRecord } from '../../src/shared/workbench/execution'

it('reviews several open files and undoes a text edit without copying any open document models', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'review-heads-'))
  try {
    const driver = new TextDriver(), runId = 'review'
    const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
      persistence: { async append() {}, async save() { throw new Error('No disk save expected') } } })
    const review = new ExecutionChangeReviewService({ registry } as DocumentHostService, root)
    const paths = ['first.txt', 'second.txt', 'unrelated.txt'].map(name => path.join(root, name))
    const sessions = await Promise.all(paths.map(filename => registry.open(
      { kind: 'file', path: filename, version: null, bindingVersion: 1 }, async () => driver.load(Buffer.from('original')))))
    const reads = sessions.map(session => vi.spyOn(session, 'read'))
    const tools: ExecutionToolRecord[] = []
    for (const [index, session] of sessions.slice(0, 2).entries()) {
      const callId = 'edit-' + index, name = 'file.patch'
      const { documentId, epoch, revision } = session.readIdentity()
      await review.prepareFileMutation({ name, runId, callId, paths: [paths[index]!] })
      const documentResult = await session.execute({ documentId, epoch, baseRevision: revision, operationId: callId, actor: 'agent',
        runId, mutation: { type: 'command', command: { type: 'markdown.replace', source: 'edited' } } })
      const result = { kind: 'read' as const, data: { documentResult } }
      await review.completeFileMutation({ runId, callId, result })
      tools.push({ callId, providerCallId: callId, requestId: runId, call: { name, input: {} }, state: 'returned', result })
    }
    const run = { runId, tools } as ExecutionRunRecord
    const { entries } = await review.inspect(run)
    expect(entries).toMatchObject(paths.slice(0, 2).map(filename => ({ path: filename, availability: 'ready',
      source: 'host-document', afterVersion: expect.stringMatching(/^document:/) })))
    expect(await review.rollback(run, 'edit-0', { workspaceRoot: root, permission: 'workspace' }))
      .toMatchObject({ status: 'reverted', saved: false })
    for (const read of reads) expect(read).not.toHaveBeenCalled()
    expect(sessions.map(session => session.read().model.source)).toEqual(['original', 'edited', 'original'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
