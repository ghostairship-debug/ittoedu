// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { sourceDocumentVersion } from '../../src/shared/workbench/document'

async function fixture(name: string) {
  const root = await mkdtemp(path.join(tmpdir(), 'opened-source-'))
  const host = new DocumentHostService(path.join(root, 'recovery'))
  const file = path.join(root, name)
  await writeFile(file, 'original')
  const opened = await host.open(file)
  const context = { runId: 'read', workspaceRoot: root, permission: 'workspace' as const }
  const session = host.registry.get(opened.documentId)
  const read = (input = {}) => host.agentFiles.execute(context, 'file.read', { path: name, ...input }, 'read')
  const cleanup = async () => {
    await host.operate({ type: 'close', documentId: opened.documentId, discardDirty: true })
    await rm(root, { recursive: true, force: true })
  }
  return { host, file, opened, session, context, read, cleanup }
}

it('reads the external revision into the same clean session before paging and saving a later edit', async () => {
  const { host, file, opened, session, context, read, cleanup } = await fixture('signup.html')
  try {
    await writeFile(file, 'new text')
    const first = (await read({ limit: 3 })).data as { nextCursor: string }
    expect(first).toMatchObject({ text: 'new', dirty: false, nextCursor: expect.any(String) })
    const current = session.read()
    expect(current).toMatchObject({ documentId: opened.documentId, epoch: opened.epoch,
      revision: opened.revision + 1, dirty: false, model: { source: 'new text' } })
    expect(first).toMatchObject({ version: sourceDocumentVersion(current) })
    const observe = vi.spyOn(host, 'observeFile')
    expect((await read({ cursor: first.nextCursor })).data).toMatchObject({ text: ' text', version: sourceDocumentVersion(current) })
    expect(observe).not.toHaveBeenCalled()
    await writeFile(file, 'next revision')
    expect((await read()).data).toMatchObject({ text: 'next revision' })
    await expect(read({ cursor: first.nextCursor })).rejects.toThrow('版本已改变')
    await host.tools.beginRun({ runId: context.runId, actor: 'agent', documents: [
      { documentId: opened.documentId, writable: [{ kind: 'document' }] },
    ] })
    await host.agentFiles.execute(context, 'file.patch', { path: file, oldText: 'next', newText: 'edited',
      expectedVersion: sourceDocumentVersion(session.read()) }, 'patch')
    await host.internalAPI.save(opened.documentId)
    expect(await readFile(file, 'utf8')).toBe('edited revision')
  } finally { await host.tools.stop(context.runId); await cleanup() }
})

it('preserves pending input and keeps confirmed human edits separate from the external revision', async () => {
  const { host, file, opened, session, read, cleanup } = await fixture('entry.js')
  const { documentId, epoch, revision } = opened
  try {
    await writeFile(file, 'external')
    const draft = { kind: 'source' as const, projectId: documentId, documentId, epoch, key: 'source', payload: 'typing' }
    await host.writeAuthoringDrafts(documentId, { advanced: [draft] })
    await expect(read()).rejects.toThrow('手工输入')
    expect(await host.readAuthoringDrafts(documentId)).toMatchObject({ advanced: [draft] })
    expect(session.read().revision).toBe(revision)
    await host.clearAuthoringDrafts(documentId)
    host.setDocumentInputPreparer(async () => {
      host.setDocumentInputPreparer(undefined)
      await session.execute({ documentId, epoch, baseRevision: revision, operationId: 'typing', actor: 'human',
        mutation: { type: 'command', command: { type: 'markdown.replace', source: 'human' } } })
    })
    expect((await read()).data).toMatchObject({ text: 'human', dirty: true })
    expect(session.read().binding).toEqual(opened.binding)
    await expect(host.internalAPI.save(documentId)).rejects.toThrow('已改变')
    expect(await readFile(file, 'utf8')).toBe('external')
  } finally { await cleanup() }
})

it('uses the same current source for workspace search and materials', async () => {
  const { host, file, context, session, cleanup } = await fixture('site.css')
  try {
    await writeFile(file, 'body{color:red}')
    const hits = await host.agentFiles.execute(context, 'file.grep', { path: file, query: 'red' }, 'search')
    expect(hits.data).toMatchObject({ matches: [{ version: sourceDocumentVersion(session.read()) }] })
    await writeFile(file, 'body{color:blue}')
    const material = await host.agentFiles.readCurrentMaterial(context, file)
    expect(new TextDecoder().decode(material.bytes)).toBe('body{color:blue}')
    expect(material.version).toBe(sourceDocumentVersion(session.read()))
  } finally { await cleanup() }
})
