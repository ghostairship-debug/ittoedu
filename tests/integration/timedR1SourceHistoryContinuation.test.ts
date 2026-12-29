// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { testDocumentHosts } from '../helpers/closeTestDocuments'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import type { ExecutionDocumentReference } from '../../src/shared/workbench/executionDesktop'
import type { DocumentResources } from '../../src/shared/workbench/document'

const hosts = testDocumentHosts()
const roots: string[] = []
afterEach(async () => {
  await hosts.close()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep + 'timed-r1-source-')) throw new Error('Unexpected fixture root')
    await fs.rm(root, { recursive: true, force: true })
  }
})

async function fixture(source = 'TARGET\nrest', extension = 'md', from = 0, to = 6) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'timed-r1-source-')); roots.push(root)
  const filename = path.join(root, `source.${extension}`), recovery = path.join(root, 'recovery')
  await fs.writeFile(filename, source)
  const host = hosts.track(new DocumentHostService(recovery)), opened = await host.open(filename)
  const session = host.registry.get(opened.documentId)
  const target = { kind: 'markdown-range' as const, from, to }
  const reference: ExecutionDocumentReference = { documentId: opened.documentId, epoch: opened.epoch,
    revision: opened.revision, writable: [target], selection: [target] }
  const replace = async (source: string, historyGroup?: string, resources?: DocumentResources) => {
    const current = session.read()
    const result = await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch,
      operationId: randomUUID(), actor: 'human', baseRevision: current.revision,
      ...(historyGroup ? { historyGroup } : {}),
      mutation: { type: 'command', command: { type: 'markdown.replace', source, ...(resources ? { resources } : {}) } } })
    expect(result.status).toBe('applied')
  }
  const history = async (type: 'undo' | 'redo') => {
    const current = session.read()
    expect(await host.internalAPI.dispatch({ documentId: current.documentId, epoch: current.epoch,
      operationId: randomUUID(), actor: 'human', baseRevision: current.revision, mutation: { type } })).toMatchObject({ status: 'applied' })
  }
  const continueCurrent = () => continueDocumentTargets(session, reference, new Set())
  return { root, filename, recovery, host, opened, session, target, reference, replace, history, continueCurrent }
}

async function restoreForAuthorizedContinuation(f: Awaited<ReturnType<typeof fixture>>) {
  const restarted = hosts.track(new DocumentHostService(f.recovery))
  const restored = await restarted.internalAPI.restore(f.opened.documentId)
  const session = restarted.registry.get(restored.documentId)
  expect(restored.documentId).toBe(f.reference.documentId)
  expect(restored.epoch).not.toBe(f.reference.epoch)
  await expect(continueDocumentTargets(session, f.reference, new Set())).rejects.toThrow('原文档会话已改变')
  expect(await restarted.internalAPI.dispatch({ documentId: f.reference.documentId, epoch: f.reference.epoch,
    operationId: 'stale-restored-write', baseRevision: restored.revision, actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.replace', source: 'must not apply' } } }))
    .toMatchObject({ status: 'conflict', code: 'stale-epoch', applied: false })
  expect(session.read()).toEqual(restored)
  // Explicitly authorize the restored session while retaining the exact original
  // ranges and revision, so their mapping still comes from the durable history.
  return { session, reference: { ...f.reference, epoch: restored.epoch } }
}

it('releases suspended source text on stop while preserving the original write receipt', async () => {
  const f = await fixture(), gateway = f.host.tools, runId = 'history', documentId = f.opened.documentId
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [f.target] }] })
  const target = await gateway.issueTarget(runId, documentId, f.target)
  const call = { name: 'text.replace', input: { target, content: 'CHANGED' } }
  const receipt = await gateway.execute(runId, 'write', call)
  expect(receipt).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  await f.history('undo')
  const run = gateway['runs'].get(runId)!
  expect(run.historySuspended?.get(documentId)).toMatchObject([{ source: 'CHANGED\nrest' }])
  await gateway.stop(runId)
  expect(run.historySuspended?.size).toBe(0)
  expect(run.authorizedTargets.size).toBe(0)
  expect(await gateway.lookup(runId, 'write', call)).toEqual({ ...receipt, affected: [] })
  expect(f.session.read().model).toMatchObject({ source: 'TARGET\nrest' })
})

it('continues a source selection through a disjoint disk reconciliation after reauthorizing the recovered session', async () => {
  const f = await fixture()
  await fs.writeFile(f.filename, 'TARGET\nrest!')
  const disk = await f.host.observeFile(f.opened.documentId)
  const adopted = await f.host.reconcileFile({ documentId: f.opened.documentId, epoch: f.opened.epoch,
    baseRevision: f.opened.revision, bindingVersion: disk.bindingVersion, version: disk.version, choice: 'disk' })
  expect(adopted).toMatchObject({ revision: 1, dirty: false, undoDepth: 1 })
  // Explicit restore reads the actual durable receipt, even though the adopted file is clean.
  const restored = await restoreForAuthorizedContinuation(f)
  const continued = await continueDocumentTargets(restored.session, restored.reference, new Set())
  expect(continued.writable).toEqual([f.target])
  expect(continued.selection).toEqual(continued.writable)
})

it('continues an unchanged source selection when disk text is inserted exactly at its start', async () => {
  const f = await fixture()
  await fs.writeFile(f.filename, 'HEADER\nTARGET\nrest')
  const disk = await f.host.observeFile(f.opened.documentId)
  await f.host.reconcileFile({ documentId: f.opened.documentId, epoch: f.opened.epoch,
    baseRevision: f.opened.revision, bindingVersion: disk.bindingVersion, version: disk.version, choice: 'disk' })
  const continued = await f.continueCurrent()
  expect(continued.writable).toEqual([{ kind: 'markdown-range', from: 7, to: 13 }])
  expect(continued.selection).toEqual(continued.writable)
  expect(f.session.read()).toMatchObject({ revision: 1, dirty: false, undoDepth: 1 })
})
it('continues a plain-text selection through coalesced human typing after reauthorizing the recovered session', async () => {
  const f = await fixture('TARGET\nrest', 'txt')
  await f.replace('TARGET\nrest!', 'typing')
  await f.replace('TARGET\nrest!!', 'typing')
  expect(f.session.read()).toMatchObject({ revision: 2, undoDepth: 1 })
  const restored = await restoreForAuthorizedContinuation(f)
  expect((await continueDocumentTargets(restored.session, restored.reference, new Set())).writable).toEqual([f.target])
})

it('continues a source selection through Undo, Redo and a new branch without relying on retained redo models', async () => {
  const f = await fixture()
  await f.replace('TARGET\nrest!')
  await f.history('undo')
  expect((await f.continueCurrent()).writable).toEqual([f.target])
  await f.history('redo')
  expect((await f.continueCurrent()).writable).toEqual([f.target])
  await f.history('undo')
  await f.replace('TARGET\nbranch')
  expect(f.session.read()).toMatchObject({ revision: 5, undoDepth: 1, redoDepth: 0, model: { source: 'TARGET\nbranch' } })
  expect((await f.continueCurrent()).writable).toEqual([f.target])
})

it('keeps source ranges traceable across resource-only commits and their undo without losing resources', async () => {
  const f = await fixture()
  await f.replace('TARGET\nrest', undefined, { assets: { 'assets/pixel.bin': new Uint8Array([3, 7]) }, components: {} })
  expect((await f.continueCurrent()).writable).toEqual([f.target])
  expect(f.session.read().model.resources.assets['assets/pixel.bin']).toEqual(new Uint8Array([3, 7]))
  await f.history('undo')
  expect((await f.continueCurrent()).writable).toEqual([f.target])
  expect(f.session.read().model.resources.assets).toEqual({})
})

it('still rejects overlapping and ambiguous repeated-source changes instead of guessing a range', async () => {
  const overlap = await fixture()
  await overlap.replace('CHANGED\nrest')
  await expect(overlap.continueCurrent()).rejects.toThrow(/重叠|范围/)
  const ambiguous = await fixture('AAAA', 'md', 1, 3)
  await ambiguous.replace('AAAAA')
  await expect(ambiguous.continueCurrent()).rejects.toThrow(/重复文字|范围映射不唯一/)
})
