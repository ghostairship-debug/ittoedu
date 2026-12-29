// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createGlxKey } from '../../src/core/glx/container'
import { GlxWorkspace } from '../../src/core/glx/workspace'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { GlxV2Driver } from '../../src/core/drivers/GlxV2Driver'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { applyProjectEditToSession, createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import type { NativeDocumentGrant } from '../../src/shared/workbench/toolPorts'
import type { ToolResult, ToolRunGrant, ToolTarget } from '../../src/shared/workbench/tools'
import { firstPage, opening, otherPage, taskModel } from '../helpers/glxTaskProject'

const releases: Array<() => void> = []
const cleanups: Array<() => Promise<unknown>> = []
function gate() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  releases.push(release)
  return { promise, release }
}
afterEach(async () => {
  releases.splice(0).forEach(release => release())
  await Promise.allSettled(cleanups.splice(0).map(cleanup => cleanup()))
})
function applied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read', data: { status: 'applied' } })
}
function denied(result: ToolResult) {
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'error' })
}

async function fixture(extra: Record<string, Uint8Array> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'native-page-scope-'))
  const driver = new GlxV2Driver(await createGlxKey(), new GlxWorkspace(root))
  let beforeAppend: (() => Promise<void>) | undefined
  let beforeBegin: ((grant: ToolRunGrant) => Promise<void>) | undefined
  let beforeStop: ((runId: string) => Promise<void>) | undefined
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() { await beforeAppend?.() }, async save() { throw new Error('No disk save requested') } } })
  const session = await registry.create(taskModel(800, 'start', extra), 'shared.glx', false, driver)
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID, {
    services: { async beginRun(grant) { await beforeBegin?.(grant) }, stopRun(runId) { return beforeStop?.(runId) },
      observations: { async observe(identity) { return { identity, source: 'isolated-published',
        coverage: { width: 1, height: 1 }, structure: [], diagnostics: [] } },
        async readResource() { throw new Error('No pixels requested') } } },
    glx: { edit: applyProjectEditToSession, session: createGlxProjectSession, source: executeGlxSourceTool,
      office: async () => { throw new Error('No Office tool requested') } } })
  const runs = new Set<string>()
  const begin = async (runId: string, writable: readonly ToolTarget[] = [{ kind: 'document' }], holdHumanEditing = false) => {
    runs.add(runId)
    await gateway.beginRun({ runId, actor: 'agent', documents: [{ documentId: session.documentId, writable }], ...(holdHumanEditing ? { holdHumanEditing } : {}) })
  }
  const snapshot = () => session.read()
  const project = () => modelToProjectData(snapshot().model)
  const pagePath = (surfaceId = 'start') => project().deck.pages.find(page => page.id === surfaceId)!.path
  const call = (runId: string, name: string, input: Record<string, unknown>, callId: string = randomUUID()) =>
    gateway.executeOrdinary(runId, callId, { name, input })
  const patch = (runId: string, newText: string, path = firstPage, oldText = path === firstPage ? '开场' : '旁页私稿', id?: string) =>
    call(runId, 'file.patch', { source: 'project', path, oldText, newText }, id)
  const derive = async (parent = 'parent') => {
    const path = pagePath()
    expect(await call(parent, 'file.read', { source: 'project', path })).toMatchObject({ kind: 'read' })
    return gateway.prepareNativeDocument(parent, { path })
  }
  const child = async (runId: string, delegatedDocument: NativeDocumentGrant, parent = 'parent') => {
    runs.add(runId)
    await gateway.beginRun({ runId, actor: 'agent', delegatedBy: { runId: parent, jobId: 'job-' + runId }, delegatedDocument,
      documents: [{ documentId: session.documentId, writable: delegatedDocument.targets ?? [delegatedDocument.target],
        selection: delegatedDocument.targets ?? [delegatedDocument.target] }] })
  }
  cleanups.push(async () => { beforeAppend = undefined; beforeBegin = undefined; beforeStop = undefined
    await Promise.allSettled([...runs].map(runId => gateway.stop(runId)))
    await registry.close(session.documentId, { discardDirty: true })
    await rm(root, { recursive: true, force: true, maxRetries: 4 }) })
  await begin('parent'); await begin('independent')
  return { root, registry, session, gateway, snapshot, call, derive, child, begin, pagePath, project, patch,
    surfaceId: 'start', delayAppend(work?: () => Promise<void>) { beforeAppend = work },
    delayBegin(work?: (grant: ToolRunGrant) => Promise<void>) { beforeBegin = work },
    delayStop(work?: (runId: string) => Promise<void>) { beforeStop = work } }
}

it('admits disjoint independent generation roots and rejects an overlapping async start before either owner becomes mutually blocked', async () => {
  const h = await fixture(), first = { kind: 'course-surface' as const, surfaceId: h.surfaceId }, second = { ...first, surfaceId: 'other' }
  const entered = gate(), release = gate()
  h.delayBegin(async grant => { if (grant.runId === 'slow-root') { entered.release(); await release.promise } })
  const slow = h.begin('slow-root', [first], true)
  const refused = expect(slow).rejects.toMatchObject({ code: 'write-scope-busy' })
  await entered.promise
  await h.begin('winning-root', [first], true)
  await h.begin('disjoint-root', [second], true)
  release.release(); await refused
  expect(h.gateway.runtimeCounts('slow-root').activeRuns).toBe(0)
  applied(await h.patch('winning-root', 'First owner'))
  applied(await h.patch('disjoint-root', 'Disjoint owner', otherPage))
  await expect(h.begin('whole-root', [{ kind: 'document' }], true)).rejects.toMatchObject({ code: 'write-scope-busy' })
  await h.gateway.stop('winning-root')
  await h.begin('next-root', [first], true)
  applied(await h.patch('next-root', 'Next owner', firstPage, 'First owner'))
  expect(h.snapshot().humanEditingBlocked).toBe(true)
})

it('rejects partially intersecting generation ranges while adjacent exact ranges remain independently writable', async () => {
  const driver = new MarkdownDriver()
  const registry = new DocumentRegistry({ drivers: [driver], createId: randomUUID, bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No save requested') } } })
  const session = await registry.create({ kind: 'markdown', source: 'abcdefghijklmnop', resources: { assets: {}, components: {} } }, 'ranges.md')
  const gateway = new DocumentToolGateway(registry, [driver], randomUUID), runs: string[] = []
  cleanups.push(async () => { await Promise.allSettled(runs.map(runId => gateway.stop(runId))) })
  const range = (from: number, to: number): ToolTarget => ({ kind: 'markdown-range', from, to })
  const begin = async (runId: string, target: ToolTarget) => { runs.push(runId); await gateway.beginRun({ runId, actor: 'agent',
    holdHumanEditing: true, documents: [{ documentId: session.documentId, writable: [target] }] }) }
  await begin('range-left', range(0, 8))
  await expect(begin('partial-overlap', range(4, 12))).rejects.toMatchObject({ code: 'write-scope-busy' })
  await expect(begin('selection-overlap', { kind: 'text-selection', fragments: [{ target: { kind: 'markdown-range', from: 6, to: 10 } }] }))
    .rejects.toMatchObject({ code: 'write-scope-busy' })
  await begin('range-right', range(8, 16))
  for (const [runId, target, content] of [['range-left', range(0, 8), 'ABCDEFGH'], ['range-right', range(8, 16), 'IJKLMNOP']] as const)
    expect(await gateway.execute(runId, randomUUID(), { name: 'text.replace', input: {
      target: await gateway.issueTarget(runId, session.documentId, target), content } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  expect(session.read().model).toMatchObject({ kind: 'markdown', source: 'ABCDEFGHIJKLMNOP' })
})

it('observes either delegated page by path or handle and rejects the third page', async () => {
  const h = await fixture({ 'private.html': Buffer.from('<p>Private</p>') }), paths = [firstPage, otherPage]
  await applyProjectEditToSession(h.session, { operationId: randomUUID(), expectedRevision: h.snapshot().revision,
    operations: [{ op: 'page.add', page: { id: 'private', title: 'Private', path: 'private.html', width: 800, height: 600 } }] }, { actor: 'human' })
  const grouped = await h.gateway.prepareNativeDocument('parent', { path: firstPage, paths })
  await h.child('reader', grouped)
  const observe = (input: Record<string, unknown>) => h.call('reader', 'view.observe', input)
  expect(await observe({})).toMatchObject({ kind: 'read', data: { identity: { locationId: 'start' } } })
  for (const surfaceId of ['start', 'other', 'private']) {
    const target = await h.gateway.issueTarget('reader', h.session.documentId, { kind: 'course-surface', surfaceId }, { readOnly: true })
    for (const input of [{ path: h.pagePath(surfaceId) }, { target }]) {
      const result = await observe(input)
      if (surfaceId === 'private') expect(result).toMatchObject({ kind: 'error', code: 'target-not-found' })
      else expect(result).toMatchObject({ kind: 'read', data: { identity: { locationId: surfaceId } } })
    }
  }
})

it('matches Windows project aliases without folding virtual paths or selecting an ambiguous project', async () => {
  const h = await fixture()
  const open = (path: string) => h.registry.open({ kind: 'file', path, bindingVersion: 1, version: null },
    async () => ({ model: taskModel(), glx: new GlxV2Driver(await createGlxKey(), new GlxWorkspace(h.root)) }))
  const a = await open('D:\\Lessons\\Book.glx'), b = await open('D:\\Other\\Book.glx')
  await h.gateway.beginRun({ runId: 'projects', actor: 'agent', documents: [a, b].map(({ documentId }) => ({ documentId, writable: [] })) })
  try {
    const observe = (project?: string, path = firstPage) => h.call('projects', 'view.observe', { path, project })
    expect(await observe('d:/LESSONS/book.GLX')).toMatchObject({ kind: 'read', data: { identity: { documentId: a.documentId } } })
    expect(await observe(b.documentId)).toMatchObject({ kind: 'read', data: { identity: { documentId: b.documentId } } })
    expect(await observe('d:/lessons/book.glx', firstPage.toUpperCase())).toMatchObject({ kind: 'error' })
    expect(await observe()).toMatchObject({ kind: 'error', code: 'target-required' })
  } finally {
    await h.gateway.stop('projects')
    for (const session of [a, b]) await h.registry.close(session.documentId, { discardDirty: true })
  }
})

it('groups exact pages, rejects an overlapping producer and releases ownership after that child settles', async () => {
  const h = await fixture(), paths = [h.pagePath(), h.pagePath('other')]
  for (const path of paths) expect(await h.call('parent', 'file.read', { source: 'project', path })).toMatchObject({ kind: 'read' })
  const grouped = await h.gateway.prepareNativeDocument('parent', { path: paths[0]!, paths })
  expect(grouped.targets).toEqual([{ kind: 'course-surface', surfaceId: h.surfaceId }, { kind: 'course-surface', surfaceId: 'other' }])
  await h.child('grouped', grouped)
  applied(await h.patch('grouped', 'Grouped second page', otherPage))
  await expect(h.child('overlap', grouped)).rejects.toMatchObject({ code: 'write-scope-busy' })
  denied(await h.patch('parent', 'Concurrent overwrite'))
  await h.gateway.stop('grouped')
  applied(await h.patch('parent', 'Parent after settlement'))
  expect(h.project().files[otherPage]).toContain('Grouped second page')
})

it('projects the live generation grant into Session and UI state, blocks human history writes and unlocks only after cleanup', async () => {
  const h = await fixture(), events: boolean[] = []
  const unwatch = h.session.subscribe(event => {
    if (event.type === 'state') events.push(event.head.humanEditingBlocked === true)
  })
  await h.gateway.beginRun({ runId: 'generation', actor: 'agent', holdHumanEditing: true,
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }] })
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  const human = (id: string) => { const current = h.snapshot(); return h.session.execute({ documentId: current.documentId,
    epoch: current.epoch, baseRevision: current.revision, operationId: id, actor: 'human', mutation: { type: 'undo' } }) }
  const before = h.snapshot()
  expect(await human('human-during-generation')).toMatchObject({ status: 'denied', code: 'generation-in-progress', applied: false })
  expect(h.snapshot().revision).toBe(before.revision)
  applied(await h.patch('generation', 'Agent production'))
  const cleanup = gate()
  h.delayStop(async id => { if (id === 'generation') await cleanup.promise })
  const stopping = h.gateway.stop('generation')
  await Promise.resolve()
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  expect(await human('human-before-settlement')).toMatchObject({ code: 'generation-in-progress' })
  cleanup.release(); await stopping
  expect(h.snapshot().humanEditingBlocked).toBe(false)
  expect(await human('human-after-settlement')).toMatchObject({ status: 'applied' })
  expect(events).toContain(true); expect(events.at(-1)).toBe(false)
  unwatch()
})

it('retains the human guard through a pending Session barrier even when host cleanup rejects early', async () => {
  const h = await fixture()
  await h.begin('failing-cleanup', [{ kind: 'document' }], true)
  const entered = gate(), release = gate()
  h.delayAppend(async () => { entered.release(); await release.promise })
  const writing = h.patch('failing-cleanup', 'Already accepted write')
  await entered.promise
  h.delayStop(() => { throw new Error('fixture host cleanup failed') })
  let done = false
  const stopping = h.gateway.stop('failing-cleanup')
  const refused = expect(stopping).rejects.toThrow('fixture host cleanup failed')
  void stopping.finally(() => { done = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(done).toBe(false)
  expect(h.snapshot().humanEditingBlocked).toBe(true)
  release.release(); await writing; await refused
  expect(h.snapshot().humanEditingBlocked).toBe(false)
})

it('commits concurrent edits to disjoint page originals in the same Session while preserving human text and blocks', async () => {
  const h = await fixture(), grant = await h.derive()
  expect(grant).toMatchObject({ documentId: h.session.documentId, epoch: h.snapshot().epoch,
    target: { kind: 'course-surface', surfaceId: h.surfaceId } })
  await h.child('child', grant)
  const before = h.snapshot(), original = h.project()
  const results = await Promise.all([h.patch('child', 'Child title'), h.patch('parent', 'Parent B', otherPage)])
  results.forEach(applied)
  expect(results).toEqual(expect.arrayContaining([0, 1].map(offset => expect.objectContaining({ data: expect.objectContaining({
    beforeRevision: before.revision + offset, revision: before.revision + offset + 1,
  }) }))))
  applied(await h.patch('child', 'Edited child title', firstPage, 'Child title'))
  applied(await h.patch('independent', 'Independent B', otherPage, 'Parent B'))
  const after = h.snapshot()
  expect(after.documentId).toBe(before.documentId)
  expect(h.project()).toEqual({ ...original, files: { ...original.files, [firstPage]: opening.replace('开场', 'Edited child title'),
    [otherPage]: String(original.files[otherPage]).replace('旁页私稿', 'Independent B') } })
  expect(after.undoDepth).toBe(before.undoDepth + 4)
})

it('preserves a competing edit on the same source and keeps non-page and explicitly pinned writes strict', async () => {
  const h = await fixture()
  const concurrent = await Promise.all([h.patch('parent', 'First'), h.patch('independent', 'Second')])
  expect(concurrent.filter(result => result.kind === 'read')).toHaveLength(1)
  expect(concurrent).toContainEqual(expect.objectContaining({ kind: 'error', code: 'stale-revision' }))
  expect(h.project().files[firstPage]).toBe(opening.replace('开场', concurrent[0]?.kind === 'read' ? 'First' : 'Second'))
  const before = h.snapshot()
  const entered = gate(), release = gate()
  h.delayAppend(async () => { entered.release(); await release.promise })
  const writing = h.patch('parent', 'Other page', otherPage)
  const script = h.patch('independent', 'red', 'pages/theme.css', 'teal')
  const locked = h.gateway.executeOrdinary('independent', 'pinned', { name: 'file.patch', input: {
    source: 'project', path: firstPage, oldText: '<p>', newText: '<h1>' } },
  { documentId: before.documentId, epoch: before.epoch, revision: before.revision })
  await entered.promise
  release.release()
  applied(await writing)
  for (const result of await Promise.all([script, locked])) expect(result).toMatchObject({ kind: 'error', code: 'stale-revision' })
  expect(h.project().files['pages/theme.css']).toContain('teal')
  expect(h.snapshot().undoDepth).toBe(before.undoDepth + 1)
})

it.each(['manual text', 'page identity'])('keeps a hand-edited %s at the same path when a page write was already prepared', async change => {
  const h = await fixture()
  const writer = createGlxProjectSession(h.session, { actor: 'agent', allowPageMerge: true })
  const human = createGlxProjectSession(h.session, { actor: 'human' })
  const proposal = executeGlxSourceTool({
    get revision() { return writer.revision },
    snapshot: writer.snapshot,
    async commit(...args) {
      const project = human.snapshot()
      if (change === 'manual text') project.files[firstPage] = opening + '<footer>手改</footer>'
      else {
        project.deck.pages[0].id = 'new-owner'
        project.deck.toc = [{ pageIds: ['new-owner', 'other'] }]
        project.canvas.blocks[0].pageId = 'new-owner'
      }
      await human.commit(project, human.revision)
      return writer.commit(...args)
    },
  }, { name: 'file.patch', input: { source: 'project', path: firstPage, oldText: '开场', newText: 'Stale edit' } })
  await expect(proposal).rejects.toMatchObject({ code: 'stale-revision' })
  expect(h.snapshot().undoDepth).toBe(1)
  expect(h.project().files[firstPage]).toBe(change === 'manual text' ? opening + '<footer>手改</footer>' : opening)
  expect(h.project().deck.pages[0].id).toBe(change === 'manual text' ? 'start' : 'new-owner')
})

it('does not promote a block, region or read-only parent into page authority and rejects cross-page or shared source writes', async () => {
  const h = await fixture()
  expect(await h.call('parent', 'file.read', { source: 'project', path: 'card.html' })).toMatchObject({ kind: 'read' })
  await expect(h.gateway.prepareNativeDocument('parent', { path: 'card.html' })).rejects.toMatchObject({ code: 'invalid-target' })
  await expect(h.gateway.prepareNativeDocument('parent', { path: h.pagePath(), region: { width: 300, height: 200, transform: [1, 0, 0, 1, 0, 0] } }))
    .rejects.toMatchObject({ code: 'invalid-target' })
  await h.begin('read-only', [])
  expect(await h.call('read-only', 'file.read', { source: 'project', path: h.pagePath() })).toMatchObject({ kind: 'read' })
  await expect(h.gateway.prepareNativeDocument('read-only', { path: h.pagePath() })).rejects.toThrow()
  const readOnly = await h.gateway.issueTarget('parent', h.session.documentId, { kind: 'document' }, { readOnly: true })
  expect(await h.call('parent', 'file.patch', { source: 'project', project: readOnly, path: firstPage,
    oldText: '开场', newText: 'Read-only selector' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  const grant = await h.derive(); await h.child('child', grant)
  await expect(h.gateway.beginRun({ runId: 'widened', actor: 'agent', delegatedBy: { runId: 'parent', jobId: 'widened' }, delegatedDocument: grant,
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }] })).rejects.toMatchObject({ code: 'not-authorized' })
  const before = h.snapshot()
  denied(await h.patch('child', 'Wrong page', otherPage))
  denied(await h.patch('child', 'red', 'pages/theme.css', 'teal'))
  denied(await h.call('child', 'project.edit', { operationId: 'global-write', expectedRevision: before.revision,
    operations: [{ op: 'page.update', pageId: 'other', patch: { title: 'Wrong page' } }] }))
  expect(h.snapshot()).toEqual(before)
})

it('synchronously revokes active and starting descendants during slow cleanup while an unrelated same-document writer stays authorized', async () => {
  const h = await fixture()
  const paths = [h.pagePath(), h.pagePath('other')]
  for (const path of paths) await h.call('parent', 'file.read', { source: 'project', path })
  const grant = await h.gateway.prepareNativeDocument('parent', { path: paths[0]!, paths }); await h.child('child', grant)
  const grandGrant = await h.derive('child'); await h.child('grandchild', grandGrant, 'child')
  await h.call('child', 'file.read', { source: 'project', path: paths[1] })
  const startingGrant = await h.gateway.prepareNativeDocument('child', { path: paths[1]! })
  const preparing = gate(), releaseBegin = gate(), releaseCleanup = gate()
  h.delayBegin(async input => { if (input.runId === 'starting-child') { preparing.release(); await releaseBegin.promise } })
  const starting = h.child('starting-child', startingGrant, 'child')
  const startingRejected = expect(starting).rejects.toMatchObject({ code: 'run-stopped' })
  await preparing.promise
  h.delayStop(async runId => { if (runId === 'parent') await releaseCleanup.promise })
  let stopped = false
  const stop = h.gateway.stop('parent').then(() => { stopped = true })
  try {
    expect(await h.patch('child', 'Too late'))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
    expect(await h.patch('grandchild', 'Also too late'))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
    applied(await h.patch('independent', 'Still allowed', otherPage))
    expect(stopped).toBe(false)
    releaseBegin.release(); await startingRejected
    expect(h.project().files[firstPage]).toBe(opening)
    expect(h.project().files[otherPage]).toContain('Still allowed')
  } finally { releaseBegin.release(); releaseCleanup.release(); await Promise.allSettled([stop, starting]) }
})

it('keeps a canonical operation already in the Session queue and its durable receipt while refusing new child writes after Stop', async () => {
  const h = await fixture(), grant = await h.derive(); await h.child('child', grant)
  const entered = gate(), release = gate(), before = h.snapshot()
  h.delayAppend(async () => { entered.release(); await release.promise })
  const input = { source: 'project', path: firstPage, oldText: '开场', newText: 'Admitted before Stop' }
  const write = h.call('child', 'file.patch', input, 'admitted-before-stop')
  await entered.promise
  const stop = h.gateway.stop('parent')
  try {
    expect(await h.patch('child', 'Not admitted', firstPage, '开场', 'after-stop'))
      .toMatchObject({ kind: 'error', code: 'run-stopped' })
  } finally { release.release() }
  const result = await write; applied(result); await stop
  expect(h.project().files[firstPage]).toContain('Admitted before Stop')
  expect(h.snapshot().undoDepth).toBe(before.undoDepth + 1)
  const committed = h.snapshot()
  expect(await h.call('child', 'file.patch', input, 'admitted-before-stop')).toMatchObject({
    kind: 'read', data: { status: 'applied', documentId: committed.documentId, revision: committed.revision, path: firstPage },
  })
  expect(h.snapshot()).toEqual(committed)
})

it('does not revive an old child grant when the parent document lease is detached and reopened', async () => {
  const h = await fixture(), oldGrant = await h.derive(); await h.child('old-child', oldGrant)
  const original = await h.gateway.issueTarget('parent', h.session.documentId, { kind: 'document' })
  await h.gateway.stopRunDocument('parent', h.session.documentId)
  const detached = h.snapshot()
  expect(await h.patch('old-child', 'Detached authority'))
    .toMatchObject({ kind: 'error', code: 'run-stopped' })
  expect(h.snapshot()).toEqual(detached)
  await h.gateway.completeOpenedDocument('parent', { documentId: h.session.documentId, writable: true })
  const freshGrant = await h.gateway.prepareNativeDocumentResume('parent', {
    documentId: oldGrant.documentId, epoch: oldGrant.epoch, revision: oldGrant.revision, target: oldGrant.target,
    status: 'no-change', commits: [],
  })
  expect(freshGrant.parentLease).not.toBe(oldGrant.parentLease)
  const before = h.snapshot()
  denied(await h.call('parent', 'file.patch', { source: 'project', project: original, path: firstPage,
    oldText: '开场', newText: 'Old parent selector' }))
  expect(await h.patch('old-child', 'Old authority'))
    .toMatchObject({ kind: 'error', code: 'run-stopped' })
  await expect(h.child('replayed-child', oldGrant)).rejects.toMatchObject({ code: 'run-stopped' })
  expect(h.snapshot()).toEqual(before)
  await h.child('fresh-child', freshGrant)
  applied(await h.patch('fresh-child', 'Fresh authority'))
})

it('admits an explicit host user continuation of an isolated candidate after the parent stops without admitting late children or formal writers', async () => {
  const h = await fixture(), oldGrant = await h.derive()
  await h.gateway.stop('parent')
  const candidate = { actor: 'agent' as const, delegatedBy: { runId: 'parent', jobId: 'user-candidate-job' }, documents: [] }
  await expect(h.gateway.beginRun({ ...candidate, runId: 'late-candidate' })).rejects.toMatchObject({ code: 'run-stopped' })
  await h.gateway.beginRun({ ...candidate, runId: 'user-candidate', userInitiatedCandidate: true })
  try {
    expect(h.gateway.runtimeCounts('user-candidate').activeRuns).toBe(1)
    await expect(h.gateway.issueTarget('user-candidate', h.session.documentId, { kind: 'document' }))
      .rejects.toMatchObject({ code: 'not-authorized' })
    await expect(h.gateway.beginRun({ ...candidate, runId: 'user-formal-bypass', userInitiatedCandidate: true,
      documents: [{ documentId: h.session.documentId, writable: [oldGrant.target] }] }))
      .rejects.toMatchObject({ code: 'not-authorized' })
    await expect(h.gateway.beginRun({ ...candidate, runId: 'user-old-grant-bypass', userInitiatedCandidate: true,
      delegatedDocument: oldGrant })).rejects.toMatchObject({ code: 'not-authorized' })
  } finally { await h.gateway.stop('user-candidate') }
})
