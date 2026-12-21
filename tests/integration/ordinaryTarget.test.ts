// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { sourceDocumentVersion } from '../../src/shared/workbench/document'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'

it('keeps partial grants, concurrent manual edits and atomic changes on one effective draft without catalog discovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ordinary-edit-')), path = join(root, 'draft.html')
  const host = new DocumentHostService(join(root, 'journal')), gateway = host.tools
  const catalog = vi.spyOn(gateway, 'describeRun')
  const original = '<h1>甲乙</h1><p>甲乙</p>'
  const patch = { edits: [{ oldText: '甲', newText: '乙' }, { oldText: '乙', newText: '丙' }] }
  try {
    await writeFile(path, original)
    const { documentId } = await host.open(path)
    const session = host.registry.get(documentId)
    const selection = { kind: 'markdown-range' as const, from: 4, to: 6 }
    const tools = structuredClone(gateway.ordinaryTools())
    await gateway.beginRun({ runId: 'selected', actor: 'agent', documents: [{ documentId, writable: [selection] }] })
    const target = await gateway.issueTarget('selected', documentId, selection)
    const call = (name: string, id: string, input: object) => gateway.executeOrdinary('selected', id,
      { name, input: parseOrdinaryInput(name, input) })
    const current = session.read()
    const source = '<header>手改</header>' + original
    expect(await session.execute({ documentId, epoch: current.epoch, baseRevision: current.revision,
      actor: 'human', operationId: 'hand-edit', mutation: { type: 'command', command: { type: 'markdown.replace', source } } }))
      .toMatchObject({ status: 'applied' })
    expect(await call('file.read', 'read', { target })).toMatchObject({ kind: 'read', data: { text: '甲乙' } })
    expect(await call('file.patch', 'expired', { target, ...patch, expectedVersion: sourceDocumentVersion(current) }))
      .toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(await call('file.patch', 'invalid', { target, edits: [...patch.edits, { oldText: '手改', newText: '错误' }] }))
      .toMatchObject({ kind: 'error' })
    expect(session.read()).toMatchObject({ revision: 1, model: { source } })
    expect(await call('file.patch', 'valid', { target, ...patch })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    const edited = source.replace('甲乙', '乙丙')
    expect(session.read()).toMatchObject({ revision: 2, dirty: true, model: { source: edited } })
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await gateway.executeOrdinary('selected', 'rejected', { name: 'tools.load', input: {} })).toMatchObject({ kind: 'error' })
    expect(await gateway.executeOrdinary('selected', 'outside', { name: 'text.replace', input: { target, content: '非法' } })).toMatchObject({ kind: 'error' })
    expect(gateway.ordinaryTools()).toEqual(tools)
    expect(catalog).not.toHaveBeenCalled()
    expect(session.read()).toMatchObject({ revision: 2, model: { source: edited } })
  } finally {
    await gateway.stop('selected')
    await rm(root, { recursive: true, force: true })
  }
})
