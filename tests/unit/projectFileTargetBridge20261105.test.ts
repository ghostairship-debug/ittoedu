// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { recipeDefaults } from '../../src/core/course/courseRecipeEdits'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import * as fileProjection from '../../src/core/projectFiles/componentPlatform/projection'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { boundedToolResult, MODEL_DELIVERY_BYTES, modelJsonBytes } from '../../src/core/tools/modelDeliveryBudget'
import * as deliveryBudget from '../../src/core/tools/modelDeliveryBudget'
import { componentSurfaces, resolveComponentPresentation } from '../../src/shared/contracts/component-platform/project'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform/operations'
import type { DurableDocumentState } from '../../src/shared/workbench/document'
import type { ToolResult, ToolTarget } from '../../src/shared/workbench/tools'
import { appendRootContainers, testContainerInstance } from '../helpers/glxWorkFixture'

type Entry = { path: string; type: string; target?: string }
type FileRead = Entry & { revision: number; currentRevision: number; basis: string; content?: string;
  nextOffset?: number; staleSnapshot?: boolean }
type Listing = { files: Entry[]; revision: number; currentRevision: number; nextOffset?: number; staleSnapshot?: boolean }

function data<T>(result: ToolResult): T {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
  if (result.kind !== 'read') throw new Error('Expected a read receipt')
  return result.data as T
}
function target(entry: Entry): string {
  expect(entry.target).toEqual(expect.any(String))
  if (!entry.target) throw new Error('Expected the observed native target')
  return entry.target
}
function applied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
}
function rejected(result: ToolResult) {
  expect(result.kind === 'error' || result.kind === 'document-operation' && result.result.status === 'conflict',
    JSON.stringify(result)).toBe(true)
}

async function fixture(options: { scope?: 'object' | 'read'; count?: number; longContent?: boolean;
  prepareInput?: (documentId: string) => Promise<void> } = {}) {
  const project = createBlankCourseProjectV10('Observed target bridge'), root = testContainerInstance(project, 0)
  root.name = 'First'
  root.container.presentation = { states: [{ id: 'alternate', title: 'Alternate', overrides: {
    a: { style: { color: '#123456' } },
  } }] }
  project.definitions[WEB_DEFINITION.id] = structuredClone(WEB_DEFINITION)
  const ids = ['a', 'b', ...Array.from({ length: options.count ?? 0 }, (_, i) => 'extra-' + i)]
  for (const id of ids) project.instances[id] = { id, definitionId: WEB_DEFINITION.id,
    data: { html: '<p>' + id + ':' + (options.longContent ? '完整中文😀'.repeat(1500) : '完整中文😀'.repeat(30)) + '</p>' },
    frame: { width: 300, height: 140, transform: [1, 0, 0, 1, 30, 40] } }
  root.childIds = ids
  appendRootContainers(project, { id: 'other', title: 'Second', kind: 'slide', childIds: [] })
  const driver = new CourseV10Driver()
  let durable!: DurableDocumentState
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append(state) { durable = structuredClone(state) }, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'bridge.glx')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, { prepareInput: options.prepareInput, componentContent: {
    async source() { throw new Error('No external source requested') },
    async apply() { throw new Error('Native tools must use the canonical Session writer') },
  } })
  const runId = 'bridge'
  const writable: ToolTarget[] = options.scope === 'read' ? [] : options.scope === 'object'
    ? [{ kind: 'course-instance', surfaceId: root.id, instanceId: 'a' }] : [{ kind: 'document' }]
  await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable }] })
  const call = (name: string, input: Record<string, unknown>, run = runId) => gateway.execute(run, randomUUID(), { name, input })
  const snapshot = () => {
    const current = session.read()
    if (current.model.kind !== 'course-v10') throw new Error('Expected V10')
    return { ...current, model: current.model }
  }
  const files = () => componentProjectFiles(snapshot().model.project, snapshot().model.resources)
  const file = (id: string, kind = 'html') => files().find(value => value.kind === kind
    && value.target?.kind === 'instance' && value.target.instanceId === id)!
  const page = () => files().find(value => value.kind === 'structure' && value.target?.kind === 'container'
    && value.target.container.kind === 'surface' && value.target.container.surfaceId === root.id)!
  const human = async (edits: ComponentEdit[]) => {
    const current = snapshot()
    expect(await session.execute({ documentId: current.documentId, epoch: current.epoch, baseRevision: current.revision,
      operationId: randomUUID(), actor: 'human', mutation: { type: 'command',
        command: captureComponentOperation(current.model.project, edits) } })).toMatchObject({ status: 'applied' })
  }
  return { registry, session, gateway, runId, call, snapshot, files, file, page, human, surfaceId: root.id,
    durable: () => structuredClone(durable) }
}

it.each(['file.list', 'file.read'])('%s feeds inspect and a real recipe without an observation bridge', async method => {
  const h = await fixture(), path = h.page().path
  const entry = method === 'file.list'
    ? data<Listing>(await h.call(method, { source: 'project' })).files.find(file => file.path === path)!
    : data<FileRead>(await h.call(method, { source: 'project', path }))
  expect(data(await h.call('inspect', { target: target(entry) }))).toMatchObject({ kind: 'course-surface', writable: true })
  applied(await h.call('surface.recipe', { target: target(entry), recipeId: 'choice-feedback-v1',
    slots: recipeDefaults('choice-feedback-v1') }))
  expect(componentSurfaces(h.snapshot().model.project)).toHaveLength(3)
  expect(h.snapshot().undoDepth).toBe(1)
})

it.each(['file.list', 'file.read'])('%s feeds native object edits through the ordinary atomic writer', async method => {
  const h = await fixture(), path = h.file('a').path, original = h.snapshot().model.project.instances.a.data
  const entry = method === 'file.list'
    ? data<Listing>(await h.call(method, { source: 'project' })).files.find(file => file.path === path)!
    : data<FileRead>(await h.call(method, { source: 'project', path }))
  applied(await h.call('object.update', { target: target(entry), properties: { label: 'Native edit' } }))
  expect(h.snapshot().model.project.instances.a).toMatchObject({ name: 'Native edit', data: original })
  expect(h.snapshot().undoDepth).toBe(1)
})

it.each(['file.list', 'file.read'])('%s preserves explicit read-only selectors even under a writable document grant', async method => {
  const h = await fixture(), path = h.file('a').path
  const project = await h.gateway.issueTarget(h.runId, h.session.documentId,
    { kind: 'course-surface', surfaceId: h.surfaceId }, { readOnly: true })
  const entry = method === 'file.list'
    ? data<Listing>(await h.call(method, { project })).files.find(file => file.path === path)!
    : data<FileRead>(await h.call(method, { project, path }))
  const inspected = data<{ target: string; writable: boolean }>(await h.call('inspect', { target: target(entry) }))
  expect(inspected.writable).toBe(false)
  expect(await h.call('object.update', { target: inspected.target, properties: { label: 'Forbidden' } }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(h.snapshot()).toMatchObject({ revision: 0, undoDepth: 0 })
  const authoring = data<{ authoring: { files: Entry[] } }>(await h.call('read', { target: project, detail: 'object' })).authoring
  const nested = authoring.files.find(file => file.path === path)!
  expect(data(await h.call('inspect', { target: target(nested) }))).toMatchObject({ writable: false })
})

it('does not widen an object grant or manufacture document handles for unrepresented file owners', async () => {
  const h = await fixture({ scope: 'object' }), listing = data<Listing>(await h.call('file.list', { source: 'project' }))
  const a = listing.files.find(file => file.path === h.file('a').path)!
  const b = listing.files.find(file => file.path === h.file('b').path)!
  expect(data(await h.call('inspect', { target: target(a) }))).toMatchObject({ writable: true })
  expect(data(await h.call('inspect', { target: target(b) }))).toMatchObject({ writable: false })
  expect(await h.call('object.update', { target: target(b), properties: { label: 'Forbidden' } }))
    .toMatchObject({ kind: 'error', code: 'not-authorized' })
  for (const entry of listing.files.filter(file => file.path === 'project.json' || file.path.startsWith('global/')
    || file.path.startsWith('components/') || file.path.startsWith('references/') || file.path === 'theme.css'))
    expect(entry.target, entry.path).toBeUndefined()
  expect(h.snapshot().undoDepth).toBe(0)
  applied(await h.call('object.update', { target: target(a), properties: { label: 'Allowed' } }))
  expect(h.snapshot().undoDepth).toBe(1)
})

it('binds old aliases to their observed identities across reorder and explicit natural-path refresh', async () => {
  const h = await fixture(), path = h.file('a').path
  const first = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  await h.human([{ type: 'instance.move', instanceId: 'b', container: { kind: 'surface', surfaceId: h.surfaceId }, index: 0 }])
  const retained = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  expect(retained.content).toContain('a:')
  const oldTarget = data<{ target: string }>(await h.call('inspect', { target: target(first) })).target
  applied(await h.call('object.update', { target: oldTarget, properties: { label: 'Still A' } }))
  expect(h.snapshot().model.project.instances.a.name).toBe('Still A')
  expect(h.snapshot().model.project.instances.b.name).toBeUndefined()
  const refreshed = data<FileRead>(await h.call('file.read', { source: 'project', path, refresh: true }))
  expect(refreshed.content).toContain('b:')
  applied(await h.call('object.update', { target: target(refreshed), properties: { label: 'Now B' } }))
  expect(h.snapshot().model.project.instances.b.name).toBe('Now B')
})

it('requires a fresh content read after human edits and rejects deleted owners without changing History', async () => {
  const h = await fixture(), path = h.file('a').path
  const first = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>Human content</p>' }])
  const before = h.snapshot()
  rejected(await h.call('object.update', { target: target(first), properties: { data: { html: '<p>Stale overwrite</p>' } } }))
  expect(h.snapshot()).toEqual(before)
  const refreshed = data<{ target: string }>(await h.call('inspect', { target: target(first) }))
  // Inspect renews the identity, but cannot claim the model has read the changed source body.
  expect(await h.call('object.update', { target: refreshed.target, properties: { data: { html: '<p>Unreviewed replacement</p>' } } }))
    .toMatchObject({ kind: 'error', code: 'read-basis-changed' })
  expect(h.snapshot()).toEqual(before)
  const reviewed = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  expect(reviewed.content).toContain('Human content')
  applied(await h.call('object.update', { target: target(reviewed), properties: { data: { html: '<p>Reviewed replacement</p>' } } }))
  const current = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  await h.human([{ type: 'instance.remove', instanceId: 'a' }])
  const removed = h.snapshot()
  rejected(await h.call('object.update', { target: target(current), properties: { label: 'Must not retarget B' } }))
  expect(h.snapshot()).toEqual(removed)
  expect(h.snapshot().model.project.instances.b.name).toBeUndefined()
})

it('keeps named-state native edits separate from the base author content', async () => {
  const h = await fixture(), path = h.file('a', 'style').path
  const project = await h.gateway.issueTarget(h.runId, h.session.documentId,
    { kind: 'course-surface', surfaceId: h.surfaceId, stateId: 'alternate' })
  const stateRead = data<FileRead>(await h.call('file.read', { source: 'project', path, project }))
  applied(await h.call('object.update', { target: target(stateRead), properties: { style: { color: '#ff0000' } } }))
  expect(h.snapshot().model.project.instances.a.style?.color).toBeUndefined()
  expect(resolveComponentPresentation(h.snapshot().model.project, h.surfaceId, 'alternate').instances.a.style?.color).toBe('#ff0000')
  const base = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  applied(await h.call('object.update', { target: target(base), properties: { style: { color: '#0000ff' } } }))
  expect(h.snapshot().model.project.instances.a.style?.color).toBe('#0000ff')
  expect(resolveComponentPresentation(h.snapshot().model.project, h.surfaceId, 'alternate').instances.a.style?.color).toBe('#ff0000')
  expect(h.snapshot().undoDepth).toBe(2)
})

it('keeps the original read-page target baseline after a human edit', async () => {
  const h = await fixture({ longContent: true }), path = h.file('a').path
  const first = data<FileRead>(await h.call('file.read', { source: 'project', path, limit: 24 }))
  expect(first.nextOffset).toBeDefined()
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>Human current</p>' }])
  const recording = vi.spyOn(h.gateway as unknown as { recordContentRead(...args: unknown[]): void }, 'recordContentRead')
  const continued = data<FileRead>(await h.call('file.read', { source: 'project', path, offset: first.nextOffset, limit: 24 }))
  expect(continued).toMatchObject({ revision: 0, currentRevision: 1, basis: 'captured', staleSnapshot: true })
  expect(recording).toHaveBeenCalledWith(h.runId, expect.objectContaining({ revision: continued.revision }),
    expect.objectContaining({ kind: 'course-instance', instanceId: 'a' }))
  recording.mockRestore()
  const before = h.snapshot()
  rejected(await h.call('object.update', { target: target(continued), properties: { data: { html: '<p>Old page overwrite</p>' } } }))
  expect(h.snapshot()).toEqual(before)
})

it('registers only handles disclosed by the selected directory page', async () => {
  const h = await fixture({ count: 64 })
  const handles = (h.gateway as unknown as { handles: Map<string, unknown> }).handles
  const registration = vi.spyOn(handles, 'set')
  const page = data<Listing>(await h.call('file.list', { source: 'project', limit: 1000 }))
  expect(page.nextOffset).toBeDefined()
  const registered = registration.mock.calls.map(([id]) => id)
  registration.mockRestore()
  expect(registered).toEqual(page.files.flatMap(file => file.target ? [file.target] : []))
})

it.each(['file.list', 'file.read'])('%s does not publish prepared targets when receipt encoding fails', async method => {
  const h = await fixture(), path = h.file('a').path
  const handles = (h.gateway as unknown as { handles: Map<string, unknown> }).handles
  const registration = vi.spyOn(handles, 'set'), encode = deliveryBudget.modelJsonBytes
  let prepared = 0
  const budget = vi.spyOn(deliveryBudget, 'modelJsonBytes').mockImplementation(value => {
    if (value && typeof value === 'object' && 'target' in value && typeof value.target === 'string') {
      prepared++
      if (method === 'file.read' || prepared === 3) throw new Error('receipt-encoding-probe')
    }
    return encode(value)
  })
  try {
    expect(await h.call(method, method === 'file.read' ? { source: 'project', path } : { source: 'project' }))
      .toMatchObject({ kind: 'error', message: 'receipt-encoding-probe' })
    expect(prepared).toBe(method === 'file.read' ? 1 : 3)
    expect(registration).not.toHaveBeenCalled()
    expect(h.snapshot()).toMatchObject({ revision: 0, undoDepth: 0 })
  } finally { budget.mockRestore(); registration.mockRestore() }
})

it('uses one captured file observation through the complete successful read receipt', async () => {
  let preparations = 0
  const h = await fixture({ prepareInput: async () => {
    if (++preparations > 1) throw new Error('The same read must not drain another document snapshot')
  } })
  const entry = data<FileRead>(await h.call('file.read', { source: 'project', path: h.file('a').path }))
  expect(preparations).toBe(1)
  expect(target(entry)).toEqual(expect.any(String))
})

it('does not publish a native handle if content read recording fails', async () => {
  const h = await fixture(), handles = (h.gateway as unknown as { handles: Map<string, unknown> }).handles
  const recording = vi.spyOn(h.gateway as unknown as { recordContentRead(...args: unknown[]): void }, 'recordContentRead')
    .mockImplementation(() => { throw new Error('content-read-recording-probe') })
  const registration = vi.spyOn(handles, 'set')
  try {
    expect(await h.call('file.read', { source: 'project', path: h.file('a').path }))
      .toMatchObject({ kind: 'error', message: 'content-read-recording-probe' })
    expect(recording).toHaveBeenCalledOnce()
    expect(registration).not.toHaveBeenCalled()
    expect(h.snapshot()).toMatchObject({ revision: 0, undoDepth: 0 })
  } finally { recording.mockRestore(); registration.mockRestore() }
})

it.each(['epoch', 'grant'])('registers neither content dependencies nor handles when %s changes during file preparation', async change => {
  const h = await fixture(), path = h.file('a').path, original = h.durable()
  const handles = (h.gateway as unknown as { handles: Map<string, unknown> }).handles
  const registration = vi.spyOn(handles, 'set')
  const recording = vi.spyOn(h.gateway as unknown as { recordContentRead(...args: unknown[]): void }, 'recordContentRead')
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const prepare = fileProjection.prepareComponentProjectFileSource
  const preparation = vi.spyOn(fileProjection, 'prepareComponentProjectFileSource').mockImplementation(async file => {
    await prepare(file); entered(); await gate
  })
  try {
    const reading = h.call('file.read', { source: 'project', path })
    await started
    if (change === 'epoch') {
      await h.registry.close(h.session.documentId, { discardDirty: true })
      await h.registry.restore(original)
    } else await h.gateway.stopRunDocument(h.runId, h.session.documentId)
    release()
    expect(await reading).toMatchObject({ kind: 'error', code: change === 'epoch' ? 'stale-epoch' : 'not-authorized' })
    expect(recording).not.toHaveBeenCalled()
    expect(registration).not.toHaveBeenCalled()
  } finally { release(); preparation.mockRestore(); recording.mockRestore(); registration.mockRestore() }
})

it('budgets directory handles before delivery and preserves immutable continuation targets', async () => {
  const h = await fixture({ count: 64 }), originalFiles = h.files()
  const firstRaw = await h.call('file.list', { source: 'project', limit: 1000 })
  expect(boundedToolResult('file.list', firstRaw)).toBe(firstRaw)
  expect(modelJsonBytes(firstRaw)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
  const first = data<Listing>(firstRaw)
  expect(first.nextOffset).toBeDefined()
  const withheld = originalFiles.slice(first.nextOffset!).find(file => file.kind === 'html' && file.target?.kind === 'instance')!
  if (withheld.target?.kind !== 'instance') throw new Error('Expected withheld instance')
  const instanceId = withheld.target.instanceId
  rejected(await h.call('object.update', { path: withheld.path, properties: { label: 'Not delivered' } }))
  expect(h.snapshot().undoDepth).toBe(0)
  await h.human([{ type: 'data.set', instanceId, path: ['html'], value: '<p>Human later version</p>' }])
  let offset = first.nextOffset, oldTarget: string | undefined
  const delivered = first.files.map(file => file.path)
  while (offset !== undefined) {
    const raw = await h.call('file.list', { source: 'project', offset, limit: 1000 })
    expect(boundedToolResult('file.list', raw)).toBe(raw)
    expect(modelJsonBytes(raw)).toBeLessThanOrEqual(MODEL_DELIVERY_BYTES)
    const page = data<Listing>(raw)
    expect(page).toMatchObject({ revision: 0, currentRevision: 1, staleSnapshot: true })
    const match = page.files.find(file => file.path === withheld.path)
    if (match) oldTarget = target(match)
    delivered.push(...page.files.map(file => file.path))
    offset = page.nextOffset
  }
  expect(delivered).toEqual(originalFiles.map(file => file.path))
  expect(oldTarget).toEqual(expect.any(String))
  const before = h.snapshot()
  rejected(await h.call('object.update', { target: oldTarget, properties: { data: { html: '<p>Must conflict</p>' } } }))
  expect(h.snapshot()).toEqual(before)
})

it('rejects cross-run and revoked handles, then issues fresh authority only after host reattachment', async () => {
  const h = await fixture(), path = h.file('a').path
  const first = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  await h.gateway.beginRun({ runId: 'other-run', actor: 'agent',
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }] })
  expect(await h.call('inspect', { target: target(first) }, 'other-run')).toMatchObject({ kind: 'error', code: 'invalid-target' })
  await h.gateway.stopRunDocument(h.runId, h.session.documentId)
  await h.gateway.attachRunDocument(h.runId, h.session.documentId, true)
  expect(await h.call('object.update', { target: target(first), properties: { label: 'Expired' } }))
    .toMatchObject({ kind: 'error', code: 'invalid-target' })
  const fresh = data<FileRead>(await h.call('file.read', { source: 'project', path }))
  applied(await h.call('object.update', { target: target(fresh), properties: { label: 'Reattached' } }))
  expect(h.snapshot().undoDepth).toBe(1)
})

it('rejects both old native handles and file reads after the same document is restored in a new epoch', async () => {
  const h = await fixture(), path = h.file('a').path
  const first = data<FileRead>(await h.call('file.read', { source: 'project', path })), original = h.durable()
  await h.registry.close(h.session.documentId, { discardDirty: true })
  const restored = await h.registry.restore(original)
  expect(restored.read().epoch).not.toBe(original.epoch)
  expect(await h.call('inspect', { target: target(first) })).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(await h.call('file.read', { source: 'project', path })).toMatchObject({ kind: 'error', code: 'stale-epoch' })
  expect(restored.read()).toMatchObject({ revision: 0, undoDepth: 0 })
})
