// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { testDocumentHosts } from '../helpers/closeTestDocuments'

const temporaryRoots: string[] = []
const hosts = testDocumentHosts()
afterEach(async () => {
  vi.restoreAllMocks()
  await hosts.close()
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(source: string, humanSource: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'g20-observed-file-'))
  temporaryRoots.push(root)
  const filename = path.join(root, 'notes.txt')
  await writeFile(filename, source)
  const host = hosts.track(new DocumentHostService(path.join(root, 'journal')))
  const observed = await host.open(filename)
  const session = host.registry.get(observed.documentId)
  const context = { runId: 'file-run', workspaceRoot: root, permission: 'workspace' as const }
  await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [] })
  const attach = host.tools.attachRunDocument.bind(host.tools)
  vi.spyOn(host.tools, 'attachRunDocument').mockImplementationOnce(async (...args) => {
    const current = session.read()
    const result = await session.execute({ documentId: current.documentId, epoch: current.epoch,
      baseRevision: current.revision, operationId: 'human-change', actor: 'human',
      mutation: { type: 'command', command: { type: 'markdown.replace', source: humanSource } } })
    expect(result.status).toBe('applied')
    return attach(...args)
  })
  return { filename, host, session, context, files: host.agentFiles,
    version: `document:${observed.documentId}:${observed.epoch}:${observed.revision}` }
}

describe('file commit preserves the originally observed document', () => {
  it.each(['write', 'patch'] as const)('rejects overlapping %s after a human edit between version check and attach', async mode => {
    const f = await fixture('before', 'HUMAN!')
    const operation = mode === 'write'
      ? f.files.execute(f.context, 'file.write', { path: f.filename, content: 'AI draft', mode: 'replace', expectedVersion: f.version }, 'ai-write')
      : f.files.execute(f.context, 'file.patch', { path: f.filename, expectedVersion: f.version, oldText: 'before', newText: 'AI draft' }, 'ai-patch')
    await expect(operation).rejects.toThrow(/改变|失效|冲突|修改/)
    expect(f.session.read()).toMatchObject({ revision: 1, model: { source: 'HUMAN!' } })
    await f.host.tools.stop(f.context.runId)
  })

  it('maps a nonoverlapping patch without overwriting the human suffix', async () => {
    const f = await fixture('before tail', 'before HUMAN!')
    const result = await f.files.execute(f.context, 'file.patch', { path: f.filename, oldText: 'before', newText: 'AI' }, 'ai-patch')
    expect(result.data).toMatchObject({ status: 'applied', beforeVersion: f.version })
    expect(f.session.read()).toMatchObject({ revision: 2, model: { source: 'AI HUMAN!' } })
    await f.host.tools.stop(f.context.runId)
  })

  it('does not rebase an explicitly pinned multi-edit over a newer revision', async () => {
    const f = await fixture('before next tail', 'before next HUMAN!')
    await expect(f.files.execute(f.context, 'file.patch', { path: f.filename, expectedVersion: f.version, edits: [
      { oldText: 'before', newText: 'AI' }, { oldText: 'next', newText: 'new' },
    ] }, 'ai-patch')).rejects.toThrow(/改变|失效|冲突|修改|变化/)
    expect(f.session.read()).toMatchObject({ revision: 1, model: { source: 'before next HUMAN!' } })
    await f.host.tools.stop(f.context.runId)
  })
})
