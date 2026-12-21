// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { glxProjectGateway } from '../helpers/glxProjectGateway'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5GQAAAAASUVORK5CYII=', 'base64'))
const evidenceDirectory = process.env.GUOLING_TARGET_RESOLUTION_EVIDENCE_DIR?.trim()
const json = (path: string, value: unknown) => {
  if (!evidenceDirectory) return
  mkdirSync(resolve(evidenceDirectory), { recursive: true })
  writeFileSync(join(evidenceDirectory, path), JSON.stringify(value, null, 2) + '\n', 'utf8')
}

async function fixture() {
  const h = await glxProjectGateway()
  const registry = h.host.registry
  const driver = new MarkdownDriver()
  const source = '保留正文-a\n保留正文-b\n保留正文-untouched'
  const session = await registry.create(driver.load(Buffer.from(source)), 'batch-targets.md')
  const observations: ObservationServicePort = {
    async observe(input): Promise<ObservationResult> {
      return { source: 'isolated-published', identity: { documentId: input.documentId, epoch: input.epoch,
        revision: input.revision, locationId: input.locationId, viewGeneration: 'test-observation' },
      coverage: { width: 1280, height: 720 }, structure: ['iframe · 嵌入内容（只读）'], diagnostics: [], generation: 1,
      image: { resourceId: 'observed-image', mimeType: 'image/png', width: 1, height: 1, byteLength: png.length },
      elements: [{ handle: 'view-iframe-action-readonly', tag: 'iframe', role: 'region', label: '嵌入内容（只读）', text: '',
        editable: false, rect: { x: 10, y: 10, width: 300, height: 120 } }] }
    },
    async readResource() { return { mimeType: 'image/png', bytes: png } },
  }
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { services: { observations } }), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [
    { documentId: h.documentId, writable: [] },
    { documentId: session.documentId, writable: [{ kind: 'document' }] },
  ] })
  const surface = await gateway.issueTarget(runId, h.documentId, { kind: 'course-surface', surfaceId: 'start' })
  const targets = await Promise.all(['保留正文-a', '保留正文-b'].map(text => {
    const from = source.indexOf(text)
    return gateway.issueTarget(runId, session.documentId, { kind: 'markdown-range', from, to: from + text.length })
  }))
  const call = (name: string, input: unknown) => gateway.execute(runId, randomUUID(), { name, input })
  const observation = await call('view.observe', { target: surface })
  expect(observation, JSON.stringify(observation)).toMatchObject({ kind: 'read' })
  if (observation.kind !== 'read') throw new Error('Expected the public view.observe receipt')
  const seen = observation.data as ObservationResult, iframe = seen.elements!.find(element => element.tag === 'iframe')!
  expect(iframe).toMatchObject({ editable: false, handle: expect.any(String) })
  const changes: unknown[] = []
  const unsubscribe = session.subscribe(event => { if (event.type === 'changed') changes.push({ operationId: event.operationId, revision: event.snapshot.revision }) })
  const snapshot = () => {
    const current = session.read()
    if (current.model.kind !== 'markdown') throw new Error('Expected the author manuscript')
    return { ...current, model: current.model }
  }
  return { gateway, runId, session, targets, call, snapshot, observation, iframe, changes, unsubscribe }
}

it.each([0, 1])('keeps batch target-resolution error at item %i and commits both original patches once after replacing only that target', async index => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified', operationIndex: index,
    observation: h.observation, observationHandleIsFormalAuthorTarget: false }, evidence = 'item-' + index + '.json'
  const persist = () => json(evidence, facts)
  try {
    const input = { operations: [
      { name: 'text.replace', input: { target: h.targets[0], content: '人工标题保留-A' } },
      { name: 'text.replace', input: { target: h.targets[1], content: '人工标题保留-B' } },
    ] }
    input.operations[index].input.target = h.iframe.handle
    const originalInput = structuredClone(input), before = h.snapshot(); facts.originalInput = originalInput; facts.before = before; persist()
    const preflight = await h.gateway.preflightBatch(h.runId, input)
    facts.preflight = preflight; facts.afterPreflight = h.snapshot(); persist()
    const expected = { kind: 'error', code: 'invalid-target', data: { operationIndex: index, tool: 'text.replace', inputField: 'target',
      inputPath: ['operations', index, 'input', 'target'], phase: 'target-resolution', commit: 'not_committed' } }
    expect(preflight, 'public preflight returns the indexed actual target diagnostic').toMatchObject(expected)
    expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0); expect(input).toEqual(originalInput)
    const result = await h.call('batch', input)
    facts.execute = result; facts.afterInvalidExecute = h.snapshot(); persist()
    expect(result, 'execution preserves the same target-resolution index and field').toMatchObject(expected)
    expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0); expect(input).toEqual(originalInput)
    const corrected = structuredClone(input); corrected.operations[index].input.target = h.targets[index]
    const originalWithOnlyTargetCorrected = structuredClone(originalInput); originalWithOnlyTargetCorrected.operations[index].input.target = h.targets[index]
    expect(corrected).toEqual(originalWithOnlyTargetCorrected)
    expect(corrected.operations.map(operation => operation.input.content)).toEqual(originalInput.operations.map(operation => operation.input.content))
    const correctedPreflight = await h.gateway.preflightBatch(h.runId, corrected)
    facts.correctedInput = corrected; facts.correctedPreflight = correctedPreflight; persist()
    expect(correctedPreflight).toBeNull(); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    const committed = await h.call('batch', corrected), after = h.snapshot()
    facts.correctedExecute = committed; facts.afterCorrectedExecute = after; facts.changedEvents = h.changes; persist()
    expect(committed, JSON.stringify(committed)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(after.revision).toBe(before.revision + 1); expect(after.undoDepth).toBe(before.undoDepth + 1); expect(after.redoDepth).toBe(0)
    expect(h.changes).toHaveLength(1)
    const expectedText = [...originalInput.operations.map(operation => operation.input.content), '保留正文-untouched'].join('\n')
    expect(after.model).toEqual({ ...before.model, source: expectedText })
    facts.preservation = { originalPropertiesUnchanged: true, invalidPreflightAndExecuteCommittedNothing: true,
      correctedOnlyTarget: true, correctedBatchCommits: 1, correctedBatchHistoryEntries: 1, unrelatedAuthorContentPreserved: true }; persist()
  } finally {
    facts.finishedAt = Date.now(); persist(); h.unsubscribe(); await h.gateway.stop(h.runId)
  }
})

it('reports a direct invalid observation handle at the supplied target path without writing author state', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified',
    shape: 'direct-text.replace', observation: h.observation,
    preflight: { available: false, reason: 'The public Gateway exposes preflightBatch, not a direct text.replace preflight method.' } },
    evidence = 'direct.json', persist = () => json(evidence, facts)
  try {
    const input = { target: h.iframe.handle, content: '保留原直接补丁' }
    const originalInput = structuredClone(input), before = h.snapshot(); facts.input = originalInput; facts.before = before; persist()
    const result = await h.call('text.replace', input)
    facts.execute = result; facts.afterExecute = h.snapshot(); facts.changedEvents = h.changes; persist()
    expect(result).toMatchObject({ kind: 'error', code: 'invalid-target', data: { operationIndex: 0, tool: 'text.replace', inputField: 'target',
      inputPath: ['target'], phase: 'target-resolution', commit: 'not_committed', hint: expect.stringContaining('本次') } })
    expect(input).toEqual(originalInput); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    facts.preservation = { originalPropertiesUnchanged: true, authorStateUnchanged: true, committedChanges: 0, historyChanges: 0 }; persist()
  } finally { facts.finishedAt = Date.now(); persist(); h.unsubscribe(); await h.gateway.stop(h.runId) }
})

it('reports an inherited public batch target at the top-level input path in preflight and execution without committing a valid sibling', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified',
    shape: 'batch-shared-target', observation: h.observation }, evidence = 'shared-target.json', persist = () => json(evidence, facts)
  try {
    const input = { target: h.iframe.handle, operations: [
      { name: 'text.replace', input: { content: '继承定位的原补丁' } },
      { name: 'text.replace', input: { target: h.targets[1], content: '不得部分提交的兄弟' } },
    ] }
    const originalInput = structuredClone(input), before = h.snapshot(); facts.input = originalInput; facts.before = before; persist()
    const expected = { kind: 'error', code: 'invalid-target', data: { operationIndex: 0, tool: 'text.replace', inputField: 'target',
      inputPath: ['target'], phase: 'target-resolution', commit: 'not_committed', hint: expect.stringContaining('本次') } }
    const preflight = await h.gateway.preflightBatch(h.runId, input)
    facts.preflight = preflight; facts.afterPreflight = h.snapshot(); persist()
    expect(preflight).toMatchObject(expected); expect(input).toEqual(originalInput); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    const result = await h.call('batch', input)
    facts.execute = result; facts.afterExecute = h.snapshot(); facts.changedEvents = h.changes; persist()
    expect(result).toMatchObject(expected); expect(input).toEqual(originalInput); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    facts.preservation = { originalPropertiesUnchanged: true, preflightAndExecuteCommittedNothing: true,
      validSiblingNotPartiallyCommitted: true, authorStateUnchanged: true, historyChanges: 0 }; persist()
  } finally { facts.finishedAt = Date.now(); persist(); h.unsubscribe(); await h.gateway.stop(h.runId) }
})
