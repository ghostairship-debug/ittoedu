// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { TextDriver } from '../../src/core/drivers/TextDriver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { parseOrdinaryInput } from '../../src/core/tools/ordinaryInput'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { MAX_VIEW_CHECK_STEPS } from '../../src/shared/workbench/viewObservation'
import type { DocumentPersistence, DurableDocumentState } from '../../src/shared/workbench/document'
import type { ToolResult, ToolRunGrant, ToolTarget } from '../../src/shared/workbench/tools'

const md = new MarkdownDriver(), text = new TextDriver()
function harness() {
  let sequence = 0
  const states: DurableDocumentState[] = []
  let beforeAppend: (() => Promise<void>) | undefined
  const persistence: DocumentPersistence = {
    async append(state) { await beforeAppend?.(); states.push(structuredClone(state)) },
    async save() { throw new Error('not needed') },
  }
  const registry = new DocumentRegistry({ persistence, drivers: [md, text], createId: () => `id-${++sequence}`, bindingKey: binding => binding.path })
  const gateway = new DocumentToolGateway(registry, [md, text], () => String(++sequence))
  return { registry, gateway, states, persistence, delayAppend(work?: () => Promise<void>) { beforeAppend = work } }
}
const markdown = (text: string) => md.load(new TextEncoder().encode(text))
function status(result: ToolResult) { return result.kind === 'document-operation' ? result.result.status : result.kind }
const replace = (target: string, content: string) => ({ name: 'text.replace', input: { target, content } })
describe('G20 real Registry/Driver tool gateway', () => {
  it('S04-T03 edits the frozen Markdown document, isolates grants and rejects forged targets', async () => {
    const { registry, gateway } = harness()
    const a = await registry.create(markdown('前文 TARGET 后文'), 'a.md')
    const b = await registry.create(markdown('another tab'), 'b.md')
    const target: ToolTarget = { kind: 'markdown-range', from: 3, to: 9 }
    const grant: ToolRunGrant = { runId: 'r', actor: 'agent' as const, documents: [{ documentId: a.documentId, writable: [target] }] }
    await gateway.beginRun(grant)
    ;(grant.documents[0].writable as ToolTarget[]).push({ kind: 'document' })
    const handle = await gateway.issueTarget('r', a.documentId, target)
    const denied = await gateway.issueTarget('r', a.documentId, { kind: 'markdown-range', from: 0, to: 2 })
    expect(await gateway.execute('r', 'denied', replace(denied, 'BAD'))).toMatchObject({ kind: 'error', code: 'not-authorized' })
    expect(await gateway.execute('r', 'forged-handle', replace('t-forged', 'BAD'))).toMatchObject({ kind: 'error', code: 'invalid-target' })
    expect(await gateway.execute('r', 'forged', { name: 'text.replace', input: { target: handle, content: '新文', epoch: 'forged' } })).toMatchObject({ kind: 'error', code: 'invalid-input' })
    expect(status(await gateway.execute('r', 'ok', replace(handle, '新文')))).toBe('applied')
    expect(a.read().model).toMatchObject({ source: '前文 新文 后文' })
    expect(b.read().model).toMatchObject({ source: 'another tab' })
    expect(a.read().undoDepth).toBe(1)
    const plain = await registry.create(text.load(new TextEncoder().encode('甲乙丙')), 'plain.txt')
    await gateway.beginRun({ runId: 'text', actor: 'agent', documents: [{ documentId: plain.documentId, writable: [{ kind: 'document' }] }] })
    const root = await gateway.issueTarget('text', plain.documentId, { kind: 'document' })
    expect(await gateway.execute('text', 'read-text', { name: 'read', input: { target: root } })).toMatchObject({ kind: 'read', data: { text: '甲乙丙' } })
    const range = await gateway.issueTarget('text', plain.documentId, { kind: 'markdown-range', from: 1, to: 2 })
    expect(status(await gateway.execute('text', 'replace-text', replace(range, '丁')))).toBe('applied')
    expect(plain.read().model).toMatchObject({ kind: 'text', source: '甲丁丙' })
    expect(a.read().model).toMatchObject({ source: '前文 新文 后文' })
  })

  it('maps a disjoint human edit, detects overlapping edits, and observes queued input', async () => {
    const { registry, gateway } = harness()
    const session = await registry.create(markdown('abcDEFghi'), 'a.md')
    await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const handle = await gateway.issueTarget('r', session.documentId, { kind: 'markdown-range', from: 3, to: 6 })
    const readonly = await gateway.issueTarget('r', session.documentId, { kind: 'markdown-range', from: 3, to: 6 }, { readOnly: true })
    expect(await gateway.execute('r', 'readonly-denied', replace(readonly, 'BAD'))).toMatchObject({ kind: 'error', code: 'not-authorized' })
    const snapshot = session.read()
    const human = session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, operationId: 'human', actor: 'human', baseRevision: snapshot.revision, mutation: { type: 'command', command: { type: 'markdown.splice', from: 0, to: 1, text: 'long' } } })
    expect(status(await gateway.execute('r', 'replace', replace(handle, 'XYZ')))).toBe('applied')
    await human
    expect(session.read().model).toMatchObject({ source: 'longbcXYZghi' })
    // This task's durable ACK advances its original handle, including the human prefix shift.
    expect(status(await gateway.execute('r', 'ack-continued', replace(handle, 'BAD')))).toBe('applied')
    expect(session.read().model).toMatchObject({ source: 'longbcBADghi' })
    const reissue = await gateway.issueTarget('r', session.documentId, { kind: 'markdown-range', from: 6, to: 9 })
    expect(status(await gateway.execute('r', 'ack-fresh', replace(reissue, 'BAD')))).toBe('unchanged')
    expect(session.read().model).toMatchObject({ source: 'longbcBADghi' })
    const overlap = session.read()
    await session.execute({ documentId: overlap.documentId, epoch: overlap.epoch, operationId: 'human-overlap', actor: 'human',
      baseRevision: overlap.revision, mutation: { type: 'command', command: { type: 'markdown.splice', from: 6, to: 9, text: 'HUMAN' } } })
    expect(await gateway.execute('r', 'overlap', replace(reissue, 'DENIED'))).toMatchObject({ kind: 'error', code: 'target-conflict' })
  })

  it('keeps acknowledged source handles continuous, detects an Undo change and permits a Redo restoring their exact content', async () => {
    const { registry, gateway } = harness()
    const session = await registry.create(markdown('abcDEFghi'), 'undo.md')
    const target: ToolTarget = { kind: 'markdown-range', from: 3, to: 6 }
    await gateway.beginRun({ runId: 'undo-run', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target] }] })
    const handle = await gateway.issueTarget('undo-run', session.documentId, target)
    expect(status(await gateway.execute('undo-run', 'first', replace(handle, 'XYZ')))).toBe('applied')
    expect(status(await gateway.execute('undo-run', 'second', replace(handle, 'DEF')))).toBe('applied')
    expect(session.read().model).toMatchObject({ source: 'abcDEFghi' })
    const beforeUndo = session.read()
    expect((await session.execute({ documentId: beforeUndo.documentId,
      epoch: beforeUndo.epoch, operationId: 'human-undo', actor: 'human', baseRevision: beforeUndo.revision,
      mutation: { type: 'undo' } })).status).toBe('applied')
    expect(await gateway.execute('undo-run', 'changed-by-undo', replace(handle, 'BAD'))).toMatchObject({ kind: 'error', code: 'target-conflict' })
    expect(session.read().model).toMatchObject({ source: 'abcXYZghi' })
    const beforeRedo = session.read()
    await session.execute({ documentId: beforeRedo.documentId, epoch: beforeRedo.epoch, operationId: 'human-redo',
      actor: 'human', baseRevision: beforeRedo.revision, mutation: { type: 'redo' } })
    expect(session.read().model).toMatchObject({ source: 'abcDEFghi' })
    // Restoring the exact acknowledged content preserves the frozen grant and existing handle.
    expect(status(await gateway.execute('undo-run', 'restored-content', replace(handle, 'JKL')))).toBe('applied')
    expect(session.read().model).toMatchObject({ source: 'abcJKLghi' })
  })

  it('makes valid Markdown batches one history entry and cross-document batches zero writes', async () => {
    const { registry, gateway } = harness()
    const a = await registry.create(markdown('aaa bbb ccc'), 'a.md'), b = await registry.create(markdown('ddd'), 'b.md')
    await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [a, b].map(session => ({ documentId: session.documentId, writable: [{ kind: 'document' as const }] })) })
    const handles = await Promise.all([[a, 0, 3], [a, 8, 11], [b, 0, 3]].map(async ([session, from, to]) => gateway.issueTarget('r', (session as typeof a).documentId, { kind: 'markdown-range', from: from as number, to: to as number })))
    expect(await gateway.execute('r', 'cross', { name: 'batch', input: { operations: [replace(handles[0], 'A'), replace(handles[2], 'D')] } })).toMatchObject({ code: 'cross-document-batch' })
    expect(a.read().undoDepth).toBe(0)
    const result = await gateway.execute('r', 'batch', { name: 'batch', input: { operations: [replace(handles[0], 'A'), replace(handles[1], 'C')] } })
    expect(status(result)).toBe('applied')
    expect(a.read().model).toMatchObject({ source: 'A bbb C' })
    expect(a.read().undoDepth).toBe(1)
    if (result.kind !== 'document-operation') throw new Error('result')
    expect(status(await gateway.execute('r', 'continue', replace(result.affected[1], 'CC')))).toBe('applied')
  })

  it('S04-T04 rolls back all three same-document steps when the second is invalid', async () => {
    const { registry, gateway, states } = harness()
    const a = await registry.create(markdown('aaa bbb ccc'), 'a.md')
    const b = await registry.create(markdown('ddd'), 'b.md')
    await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [a, b].map(session => ({ documentId: session.documentId, writable: [{ kind: 'document' as const }] })) })
    const [first, second, third, other] = await Promise.all([
      [a, 0, 3], [a, 4, 7], [a, 8, 11], [b, 0, 3],
    ].map(([session, from, to]) => gateway.issueTarget('r', (session as typeof a).documentId, { kind: 'markdown-range', from: from as number, to: to as number })))
    const before = a.read(), otherBefore = b.read(), durableCount = states.length
    const invalid = await gateway.execute('r', 'invalid-three', { name: 'batch', input: { operations: [
      replace(first, 'A'),
      { name: 'object.update', input: { target: second, properties: { opacity: 0.4 } } },
      replace(third, 'C'),
    ] } })
    expect(invalid.kind).toBe('error')
    expect(a.read()).toEqual(before)
    expect(b.read()).toEqual(otherBefore)
    expect(states).toHaveLength(durableCount)

    const crossDocument = await gateway.execute('r', 'cross-three', { name: 'batch', input: { operations: [
      replace(first, 'A'), replace(other, 'D'), replace(third, 'C'),
    ] } })
    expect(crossDocument).toMatchObject({ kind: 'error', code: 'cross-document-batch' })
    expect(a.read()).toEqual(before)
    expect(b.read()).toEqual(otherBefore)
    expect(states).toHaveLength(durableCount)

    expect(status(await gateway.execute('r', 'valid-three', { name: 'batch', input: { operations: [
      replace(first, 'A'), replace(second, 'B'), replace(third, 'C'),
    ] } }))).toBe('applied')
    const applied = a.read()
    expect(applied.model).toMatchObject({ source: 'A B C' })
    expect(applied.undoDepth).toBe(before.undoDepth + 1)
    expect(applied.revision).toBe(before.revision + 1)
    await a.execute({ documentId: applied.documentId, epoch: applied.epoch, operationId: 'undo-three', actor: 'human', baseRevision: applied.revision, mutation: { type: 'undo' } })
    expect(a.read().model).toEqual(before.model)
  })

  it('waits for durable ACK, returns a lost receipt idempotently and stops later calls', async () => {
    const h = harness()
    const session = await h.registry.create(markdown('before'), 'a.md')
    await h.gateway.beginRun({ runId: 'r', actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
    const target = await h.gateway.issueTarget('r', session.documentId, { kind: 'markdown-range', from: 0, to: 6 })
    let release!: () => void, entered!: () => void
    const enteredPromise = new Promise<void>(resolve => { entered = resolve })
    h.delayAppend(() => { entered(); return new Promise<void>(resolve => { release = resolve }) })
    let completed = false
    const result = h.gateway.execute('r', 'call', replace(target, 'after')).then(value => { completed = true; return value })
    await enteredPromise
    expect(completed).toBe(false)
    expect(session.read().model).toMatchObject({ source: 'before' })
    expect(await h.gateway.lookup('r', 'call', replace(target, 'after'))).toBeNull()
    expect(completed).toBe(false)
    h.delayAppend(); release()
    expect(status(await result)).toBe('applied')
    await h.gateway.stop('r')
    expect(status(await h.gateway.execute('r', 'call', replace(target, 'after')))).toBe('applied')
    expect(session.read().undoDepth).toBe(1)
    expect(await h.gateway.execute('r', 'call', replace(target, 'DIFFERENT'))).toMatchObject({ code: 'operation-payload-mismatch' })
    expect(await h.gateway.execute('r', 'late', replace(target, 'LATE'))).toMatchObject({ code: 'run-stopped' })
    // A new gateway can query the persisted request before the old handle exists.
    const next = harness()
    const restored = await next.registry.restore(h.states.at(-1)!)
    const nextGateway = next.gateway
    const recoveryGrant: ToolRunGrant = { runId: 'r', actor: 'agent', documents: [{ documentId: restored.documentId, writable: [{ kind: 'markdown-range', from: 0, to: 600 }] }] }
    nextGateway.recoverRun(recoveryGrant)
    expect(() => nextGateway.recoverRun(recoveryGrant)).not.toThrow()
    expect(() => nextGateway.recoverRun({ ...recoveryGrant, actor: 'human' })).toThrow('恢复身份')
    expect(() => nextGateway.recoverRun({ ...recoveryGrant, documents: [{ documentId: 'foreign', writable: [] }] })).toThrow('恢复身份')
    await expect(nextGateway.issueTarget('r', restored.documentId, { kind: 'markdown-range', from: 0, to: 5 })).rejects.toMatchObject({ code: 'run-stopped' })
    expect(await nextGateway.execute('r', 'new-after-recovery', replace(target, 'BAD'))).toMatchObject({ code: 'run-stopped' })
    expect(await nextGateway.lookup('r', 'call', replace(target, 'after'))).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(await nextGateway.lookup('r', 'unknown', replace('expired-handle', 'anything'))).toBeNull()
    expect(await nextGateway.lookup('r', 'call', replace(target, 'DIFFERENT'))).toMatchObject({ kind: 'document-operation', result: { status: 'conflict' } })
    expect(restored.read().model).toMatchObject({ source: 'after' })
    expect(status(await nextGateway.execute('r', 'call', replace(target, 'after')))).toBe('applied')
    expect(restored.read().undoDepth).toBe(1)
  })

  it('reads ordinary HTML targets by UTF-16 offset and limit and continues on whole characters', async () => {
    const { registry, gateway } = harness()
    const source = '<p>'.padEnd(21000, '甲') + '乙🌕丙'.padEnd(8155, '丁') + '</p>'
    const session = await registry.create(text.load(new TextEncoder().encode(source)), 'draft.html')
    await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [{ documentId: session.documentId, writable: [] }] })
    const target = await gateway.issueTarget('r', session.documentId, { kind: 'document' })
    const read = (id: string, page: object) => gateway.executeOrdinary('r', id, {
      name: 'file.read', input: parseOrdinaryInput('file.read', { target, view: 'author', ...page }),
    })
    expect(await read('tail', { offset: 21000, limit: 10000 })).toMatchObject({ kind: 'read',
      data: { offset: 21000, text: source.slice(21000), total: 29159, truncated: false, view: 'author' } })
    const first = await read('first', { offset: 21000, limit: 2 })
    expect(first).toMatchObject({ kind: 'read', data: { text: '乙', truncated: true }, nextCursor: expect.any(String) })
    if (first.kind !== 'read') throw new Error('read')
    expect(await read('second', { cursor: first.nextCursor, limit: 1 })).toMatchObject({ data: { offset: 21001, text: '🌕' } })
    expect(await read('split', { offset: 21002 })).toMatchObject({ kind: 'error', code: 'invalid-input' })
    expect(await read('outside', { offset: source.length + 1 })).toMatchObject({ kind: 'error', code: 'invalid-input' })
    expect(() => parseOrdinaryInput('file.read', { target, cursor: first.nextCursor, offset: 0 })).toThrow(/offset.*cursor/)
    const preview = await gateway.previewTarget('r', target, 21002)
    expect(preview.text).toBe(source.slice(0, 21001))
    expect(await read('resume', { cursor: preview.nextCursor, limit: 3 })).toMatchObject({ data: { text: '🌕丙' } })
  })

  it('advertises the enforced view.check step limit and compute.run file inputs to the model', () => {
    const check = ordinaryTools.find(tool => tool.name === 'view.check')!
    expect(check.inputSchema.properties).toMatchObject({ steps: { minItems: 1, maxItems: MAX_VIEW_CHECK_STEPS } })
    const step = { action: 'click', target: { label: '继续' } }
    const steps = Array(MAX_VIEW_CHECK_STEPS).fill(step)
    expect(() => parseOrdinaryInput('view.check', { steps })).not.toThrow()
    expect(() => parseOrdinaryInput('view.check', { steps: [...steps, step] })).toThrow()
    expect(ordinaryTools.find(tool => tool.name === 'compute.run')?.description).toMatch(/sources.*路径.*target.*projectSources/)
  })

  it('returns explicit read pagination, bounded child handles and stale-cursor errors', async () => {
    const { registry, gateway } = harness()
    const session = await registry.create(markdown('x'.repeat(250)), 'a.md')
    await gateway.beginRun({ runId: 'r', actor: 'agent', documents: [{ documentId: session.documentId, writable: [] }] })
    const target = await gateway.issueTarget('r', session.documentId, { kind: 'document' })
    const first = await gateway.execute('r', 'read-1', { name: 'read', input: { target, limit: 1 } })
    expect(first).toMatchObject({ kind: 'read', data: { text: 'x'.repeat(100), truncated: true } })
    if (first.kind !== 'read') throw new Error('read')
    const second = await gateway.execute('r', 'read-2', { name: 'read', input: { target, limit: 1, cursor: first.nextCursor } })
    expect(second).toMatchObject({ data: { offset: 100, text: 'x'.repeat(100) } })
    const children = await gateway.execute('r', 'children', { name: 'listChildren', input: { target, limit: 1 } })
    expect(children).toMatchObject({ kind: 'read', data: [{ kind: 'markdown-range' }] })
    const snapshot = session.read()
    await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision, actor: 'human', operationId: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: 'different' } } })
    expect(await gateway.execute('r', 'read-3', { name: 'read', input: { target, cursor: first.nextCursor } })).toMatchObject({ code: 'stale-cursor' })
  })

})
