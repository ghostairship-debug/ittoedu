// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { TEXT_DEFINITION } from '../../src/components/text/adapters'
import { createTextComponentData } from '../../src/components/text/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import type { ObservationResult, ObservationServicePort } from '../../src/shared/workbench/toolPorts'
import type { ToolResult } from '../../src/shared/workbench/tools'

const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5GQAAAAASUVORK5CYII=', 'base64'))
const frame = (x: number, y: number) => ({ width: 300, height: 80, transform: [1, 0, 0, 1, x, y] as [number, number, number, number, number, number] })
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8')
const evidenceDirectory = (() => {
  const requested = process.env.GUOLING_TARGET_RESOLUTION_EVIDENCE_DIR?.trim()
  if (requested) { mkdirSync(resolve(requested), { recursive: true }); return resolve(requested) }
  const base = resolve('output/creation-followup-20261108'); mkdirSync(base, { recursive: true })
  return mkdtempSync(join(base, 'target-resolution-unit-'))
})()

async function fixture() {
  const project = createBlankCourseProjectV10('Batch target diagnostics'), rootId = project.rootIds[0]
  project.definitions[TEXT_DEFINITION.id] = structuredClone(TEXT_DEFINITION)
  for (const [index, id] of ['a', 'b', 'untouched'].entries()) project.instances[id] = { id, definitionId: TEXT_DEFINITION.id,
    name: '人工-' + id, data: JSON.parse(JSON.stringify(createTextComponentData('保留正文-' + id))), frame: frame(40, 40 + index * 120) }
  project.instances[rootId].childIds = ['a', 'b', 'untouched']
  const driver = new CourseV10Driver(), registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID,
    bindingKey: binding => binding.path, persistence: { async append() {}, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'batch-targets.glx')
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
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { services: { observations }, componentContent: {
    async source() { throw new Error('No external source requested') }, async apply() { throw new Error('Use the canonical Session writer') },
  } }), runId = randomUUID()
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable: [{ kind: 'document' }] }] })
  const surface = await gateway.issueTarget(runId, session.documentId, { kind: 'course-surface', surfaceId: rootId })
  const targets = await Promise.all(['a', 'b'].map(instanceId => gateway.issueTarget(runId, session.documentId,
    { kind: 'course-instance', surfaceId: rootId, instanceId })))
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
    if (current.model.kind !== 'course-v10') throw new Error('Expected a formal GLX author model')
    return { ...current, model: current.model }
  }
  return { gateway, runId, session, targets, call, snapshot, observation, iframe, changes, unsubscribe }
}

it.each([0, 1])('keeps batch target-resolution error at item %i and commits both original patches once after replacing only that target', async index => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified', operationIndex: index,
    observation: h.observation, observationHandleIsFormalAuthorTarget: false }, evidence = join(evidenceDirectory, 'item-' + index + '.json')
  const persist = () => json(evidence, facts)
  try {
    const input = { operations: [
      { name: 'object.update', input: { target: h.targets[0], properties: { label: '人工标题保留-A', frame: { x: 72, y: 91, width: 300, height: 80 } } } },
      { name: 'object.update', input: { target: h.targets[1], properties: { label: '人工标题保留-B', frame: { x: 416, y: 211, width: 300, height: 80 } } } },
    ] }
    input.operations[index].input.target = h.iframe.handle
    const originalInput = structuredClone(input), before = h.snapshot(); facts.originalInput = originalInput; facts.before = before; persist()
    const preflight = await h.gateway.preflightBatch(h.runId, input)
    facts.preflight = preflight; facts.afterPreflight = h.snapshot(); persist()
    const expected = { kind: 'error', code: 'invalid-target', data: { operationIndex: index, tool: 'object.update', inputField: 'target',
      inputPath: ['operations', index, 'input', 'target'], phase: 'target-resolution', commit: 'not_committed' } }
    // Soft diagnostic checks retain the entire old-source behavior, including
    // the later corrected atomic commit. Session/state checks remain hard.
    expect.soft(preflight, 'public preflight returns the indexed actual target diagnostic').toMatchObject(expected)
    expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0); expect(input).toEqual(originalInput)
    const result = await h.call('batch', input)
    facts.execute = result; facts.afterInvalidExecute = h.snapshot(); persist()
    expect.soft(result, 'execution preserves the same target-resolution index and field').toMatchObject(expected)
    expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0); expect(input).toEqual(originalInput)
    const corrected = structuredClone(input); corrected.operations[index].input.target = h.targets[index]
    const originalWithOnlyTargetCorrected = structuredClone(originalInput); originalWithOnlyTargetCorrected.operations[index].input.target = h.targets[index]
    expect(corrected).toEqual(originalWithOnlyTargetCorrected)
    expect(corrected.operations.map(operation => operation.input.properties)).toEqual(originalInput.operations.map(operation => operation.input.properties))
    const correctedPreflight = await h.gateway.preflightBatch(h.runId, corrected)
    facts.correctedInput = corrected; facts.correctedPreflight = correctedPreflight; persist()
    expect(correctedPreflight).toBeNull(); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    const committed = await h.call('batch', corrected), after = h.snapshot()
    facts.correctedExecute = committed; facts.afterCorrectedExecute = after; facts.changedEvents = h.changes; persist()
    expect(committed, JSON.stringify(committed)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
    expect(after.revision).toBe(before.revision + 1); expect(after.undoDepth).toBe(before.undoDepth + 1); expect(after.redoDepth).toBe(0)
    expect(h.changes).toHaveLength(1)
    const expectedProject = structuredClone(before.model.project)
    for (const [operationIndex, instanceId] of ['a', 'b'].entries()) {
      const properties = originalInput.operations[operationIndex].input.properties
      expectedProject.instances[instanceId].name = properties.label
      expectedProject.instances[instanceId].frame = { width: properties.frame.width, height: properties.frame.height,
        transform: [1, 0, 0, 1, properties.frame.x, properties.frame.y] }
    }
    expectedProject.revision = after.model.project.revision
    expect(after.model.project).toEqual(expectedProject); expect(after.model.resources).toEqual(before.model.resources)
    expect(after.model.project.instances.untouched).toEqual(before.model.project.instances.untouched)
    facts.preservation = { originalPropertiesUnchanged: true, invalidPreflightAndExecuteCommittedNothing: true,
      correctedOnlyTarget: true, correctedBatchCommits: 1, correctedBatchHistoryEntries: 1, unrelatedAuthorContentPreserved: true }; persist()
  } finally {
    facts.finishedAt = Date.now(); persist(); h.unsubscribe(); await h.gateway.stop(h.runId)
  }
})

it('reports a direct invalid observation handle at the supplied target path without writing author state', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified',
    shape: 'direct-object.update', observation: h.observation,
    preflight: { available: false, reason: 'The public Gateway exposes preflightBatch, not a direct object.update preflight method.' } },
    evidence = join(evidenceDirectory, 'direct.json'), persist = () => json(evidence, facts)
  try {
    const input = { target: h.iframe.handle, properties: { label: '保留原直接补丁', frame: { x: 72, y: 91, width: 300, height: 80 } } }
    const originalInput = structuredClone(input), before = h.snapshot(); facts.input = originalInput; facts.before = before; persist()
    const result = await h.call('object.update', input)
    facts.execute = result; facts.afterExecute = h.snapshot(); facts.changedEvents = h.changes; persist()
    expect(result).toMatchObject({ kind: 'error', code: 'invalid-target', data: { operationIndex: 0, tool: 'object.update', inputField: 'target',
      inputPath: ['target'], phase: 'target-resolution', commit: 'not_committed', hint: expect.stringContaining('本次') } })
    expect(input).toEqual(originalInput); expect(h.snapshot()).toEqual(before); expect(h.changes).toHaveLength(0)
    facts.preservation = { originalPropertiesUnchanged: true, authorStateUnchanged: true, committedChanges: 0, historyChanges: 0 }; persist()
  } finally { facts.finishedAt = Date.now(); persist(); h.unsubscribe(); await h.gateway.stop(h.runId) }
})

it('reports an inherited public batch target at the top-level input path in preflight and execution without committing a valid sibling', async () => {
  const h = await fixture(), facts: Record<string, any> = { phase: process.env.GUOLING_TARGET_RESOLUTION_PHASE ?? 'unspecified',
    shape: 'batch-shared-target', observation: h.observation }, evidence = join(evidenceDirectory, 'shared-target.json'), persist = () => json(evidence, facts)
  try {
    const input = { target: h.iframe.handle, operations: [
      { name: 'object.update', input: { properties: { label: '继承定位的原补丁', frame: { x: 72, y: 91, width: 300, height: 80 } } } },
      { name: 'object.update', input: { target: h.targets[1], properties: { label: '不得部分提交的兄弟', frame: { x: 416, y: 211, width: 300, height: 80 } } } },
    ] }
    const originalInput = structuredClone(input), before = h.snapshot(); facts.input = originalInput; facts.before = before; persist()
    const expected = { kind: 'error', code: 'invalid-target', data: { operationIndex: 0, tool: 'object.update', inputField: 'target',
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
