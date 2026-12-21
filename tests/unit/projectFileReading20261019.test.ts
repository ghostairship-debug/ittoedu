import { testContainerInstance } from '../helpers/glxWorkFixture'
import { componentSurfaces } from '../../src/shared/contracts/component-platform/project'
// @vitest-environment node
import { expect, it } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import { ComponentProjectFileCoordinator, componentProjectFileSchemas, type ComponentProjectSnapshot } from '../../src/core/projectFiles/componentPlatform/coordinator'
import { planContentApply } from '../../src/main/workbench/contentApply/application/plan'
import type { ComponentEdit } from '../../src/shared/contracts/component-platform'
it('introduces only delivered structure object addresses and keeps Session conflict protection', async () => {
  const h = await fixture()
  const files = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
  const page = files.find(file => file.kind === 'structure' && file.target?.kind === 'container'
    && file.target.container.kind === 'surface')!
  await h.read({ path: page.path, full: true })
  const observed = h.coordinator.captureFile('run', h.snapshot(), h.path, true)
  expect(observed.file.target).toEqual({ kind: 'instance', instanceId: 'a' })
  const unlistedSource = files.find(file => file.kind === 'source' && file.target?.kind === 'instance'
    && file.target.instanceId === 'a')!
  expect(() => h.coordinator.captureFile('run', h.snapshot(), unlistedSource.path, true)).toThrow(/尚未观察/)
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>刚刚保存的人工意见</p>' }])
  const captured = h.coordinator.captureFile('run', h.snapshot(), h.path, true)
  expect(captured.snapshot.revision).toBe(0)
  const receipt = await h.session.execute({ documentId: captured.snapshot.documentId, epoch: captured.snapshot.epoch,
    baseRevision: h.snapshot().revision, operationId: 'structure-stale-edit', actor: 'agent',
    mutation: { type: 'command', command: captureComponentOperation(captured.snapshot.model.project, [
      { type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>过时替换</p>' },
    ]) } }, { rebaseComponentExpectations: true })
  expect(receipt.status).toBe('conflict')
  expect(h.snapshot().model.project.instances.a!.data).toMatchObject({ html: '<p>刚刚保存的人工意见</p>' })
})

it('does not introduce children from structure excerpts, queries or only the final continuation', async () => {
  const h = await fixture()
  const page = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(file => file.kind === 'structure' && file.target?.kind === 'container' && file.target.container.kind === 'surface')!
  await h.read({ path: page.path, query: 'objects', limit: 1 })
  expect(() => h.coordinator.captureFile('run', h.snapshot(), h.path, true)).toThrow(/尚未观察/)
  const first = await h.read({ path: page.path, limit: 40 })
  await h.read({ path: page.path, offset: first.nextOffset, full: true })
  expect(() => h.coordinator.captureFile('run', h.snapshot(), h.path, true)).toThrow(/尚未观察/)
  await h.read({ path: page.path, full: true })
  expect(h.coordinator.captureFile('run', h.snapshot(), h.path, true).file.target)
    .toEqual({ kind: 'instance', instanceId: 'a' })
})

it('does not rebind an observed child alias or absorb its unread human values on a later structure read', async () => {
  const h = await fixture()
  const page = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(file => file.kind === 'structure' && file.target?.kind === 'container' && file.target.container.kind === 'surface')!
  await h.read({ path: page.path, full: true })
  await h.human([{ type: 'instance.move', instanceId: 'b', container: { kind: 'surface', surfaceId: h.surfaceId }, index: 0 },
    { type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>人工保留</p>' }])
  await h.read({ path: page.path, full: true })
  const captured = h.coordinator.captureFile('run', h.snapshot(), h.path, true)
  expect(captured.file.target).toEqual({ kind: 'instance', instanceId: 'a' })
  expect(captured.snapshot.revision).toBe(0)
  expect(captured.file.content).toContain('第一处')
  expect(captured.file.content).not.toContain('人工保留')
  expect((await h.read({ refresh: true })).content).toContain('其他对象')
})

async function fixture(html = '<h1>第一处🔎</h1>\n<p>第二处🔎</p>', currentInstance?: string) {
  const project = createBlankCourseProjectV10('Current reads')
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.instances.a = { id: 'a', definitionId: WEB_DEFINITION.id, data: { html } }
  project.instances.b = { id: 'b', definitionId: WEB_DEFINITION.id, data: { html: '<h1>其他对象</h1>' } }
  testContainerInstance(project, 0).childIds = ['a', 'b']
  const session = await DocumentSession.create({ documentId: 'reading', epoch: 'epoch', binding: { kind: 'untitled', suggestedName: 'read.glx' },
    model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } } }, new CourseV10Driver(),
  { async append() {}, async save() { throw new Error('Read fixture must not save') } })
  const snapshot = () => session.read() as ComponentProjectSnapshot
  const coordinator = new ComponentProjectFileCoordinator({ async document() { return snapshot() },
    currentTarget: () => currentInstance ? `only-${currentInstance}` : undefined,
    scope: (_run, selector) => currentInstance && selector === `only-${currentInstance}` ? { kind: 'instance', instanceId: currentInstance } : { kind: 'document' },
    async apply() { throw new Error('Read fixture must not apply') }, async applyBatch() { throw new Error('Invalid inputs must not apply') }, async source() { throw new Error('No external source needed') } })
  let sequence = 0
  const path = componentProjectFiles(project, snapshot().model.resources).find(file => file.kind === 'html' && file.target?.kind === 'instance' && file.target.instanceId === 'a')!.path
  const read = async (input: object) => {
    const result = await coordinator.execute('run', `read-${++sequence}`, 'read', 'query' in input ? 'file.grep' : 'file.read', { source: 'project', path, ...input })
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'read' })
    if (result.kind !== 'read') throw new Error('Expected a project file read')
    return result.data as { basis: 'current' | 'captured'; revision: number; content?: string; nextOffset?: number;
      matches: Array<{ line: number; column: number; offset: number; excerptOffset: number; excerpt: string }> }
  }
  const human = async (edits: ComponentEdit[]) => { const current = snapshot(); await session.execute({ documentId: current.documentId,
    epoch: current.epoch, baseRevision: current.revision, operationId: `human-${++sequence}`, actor: 'human',
    mutation: { type: 'command', command: captureComponentOperation(current.model.project, edits) } }) }
  return { coordinator, session, snapshot, read, human, path, surfaceId: componentSurfaces(project)[0].id }
}

it('finds current unsaved literal content and separates captured continuation from a local current refresh', async () => {
  const h = await fixture(), first = await h.read({ query: '🔎', limit: 1 })
  expect(first).toMatchObject({ basis: 'current', revision: 0, matches: [{ line: 1, column: 8, matchLength: 2 }] })
  expect(first.matches[0].excerpt).toContain('第一处')
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>当前未保存🔎</p>\n<p>当前第二处🔎</p>' }])
  const continuation = await h.read({ query: '🔎', offset: first.nextOffset, limit: 1 })
  expect(continuation).toMatchObject({ basis: 'captured', revision: 0, currentRevision: 1, staleSnapshot: true, matches: [{ line: 2 }] })
  expect(continuation.matches[0].excerpt).toContain('第二处')
  expect(continuation.matches[0].excerpt).not.toContain('当前')
  const current = await h.read({ query: '当前', limit: 1 })
  expect(current).toMatchObject({ basis: 'current', revision: 1, matches: [{ offset: 3 }] })
  const local = await h.read({ offset: current.matches[0].excerptOffset, limit: 12, refresh: true })
  expect(local).toMatchObject({ basis: 'current', revision: 1 })
  expect(local.content).toContain('当前未保存')
  expect(h.snapshot()).toMatchObject({ dirty: true, undoDepth: 1 })
})

it('filters project paths before observation and continues overlapping query terms on one revision', async () => {
  const h = await fixture()
  const page = await h.coordinator.execute('run', 'filter', 'filter', 'file.list', { source: 'project', query: 'THEME.CSS' })
  expect(page).toMatchObject({ kind: 'read', data: { total: 1, files: [{ path: 'theme.css' }] } })
  expect(() => h.coordinator.captureFile('run', h.snapshot(), h.path, true)).toThrow(/尚未观察/)
  const query = ['第一', '第一处', '第二处']
  const first = await h.read({ query, limit: 1 })
  expect(first.matches).toMatchObject([{ query: '第一', offset: 4 }])
  const rest = await h.read({ query, offset: first.nextOffset })
  expect(rest.matches).toMatchObject([{ query: '第一处', offset: 4 }, { query: '第二处' }])
})

it('searches only authorized virtual files and preserves the result version across a human edit', async () => {
  const h = await fixture(undefined, 'a')
  const search = (offset?: number) => h.coordinator.execute('run', 'find-' + offset, 'find', 'file.grep',
    { project: 'only-a', query: ['第一处', '第二处', '其他对象'], limit: offset ? 100 : 1, offset })
  expect(await search()).toMatchObject({ kind: 'read', data: { nextOffset: 1, revision: 0, matches: [
    { path: expect.any(String), query: '第一处' },
  ] } })
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>刚改过</p>' }])
  const page = await search(1)
  expect(page).toMatchObject({ kind: 'read', data: { revision: 0, currentRevision: 1, staleSnapshot: true,
    matches: expect.arrayContaining([expect.objectContaining({ query: '第二处' })]) } })
  expect(JSON.stringify(page)).not.toContain('"query":"其他对象"')
})

it('keeps observed identities on ordinary reads and permits explicit per-file natural-path refresh', async () => {
  const h = await fixture()
  await h.read({})
  await h.human([{ type: 'instance.move', instanceId: 'b', container: { kind: 'surface', surfaceId: h.surfaceId }, index: 0 }])
  expect((await h.read({})).content).toContain('第一处')
  expect((await h.read({ refresh: true })).content).toContain('其他对象')
  const context = await h.coordinator.taskTargetContext('run')
  expect(context).toMatchObject({ path: h.path, target: { kind: 'instance', instanceId: 'b' }, regionStatus: 'current-object' })
})

it('edits one author module after a path reorder, retaining sibling changes and stale-leaf conflicts', async () => {
  const h = await fixture()
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['modules'], value: {
    'first.js': 'export const value = 1;', 'second.js': 'export const value = 11;',
  } }, { type: 'data.set', instanceId: 'b', path: ['modules'], value: { 'first.js': 'export const value = 100;' } }])
  const files = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .filter(file => file.webModule && file.target?.kind === 'instance' && file.target.instanceId === 'a')
  const first = files.find(file => file.webModule!.path === 'first.js')!, second = files.find(file => file.webModule!.path === 'second.js')!
  expect((await h.read({ path: first.path })).content).toBe('export const value = 1;')
  expect((await h.read({ path: second.path })).content).toBe('export const value = 11;')
  await h.human([{ type: 'instance.move', instanceId: 'b', container: { kind: 'surface', surfaceId: h.surfaceId }, index: 0 }])
  expect((await h.read({ path: first.path })).content).toBe('export const value = 1;')
  const apply = (operationId: string, before: number, after: number) => h.coordinator.execute('run', operationId, operationId,
    'project.apply', { path: first.path, edits: [{ old: `value = ${before}`, new: `value = ${after}` }] },
    async (_run, operationId, _digest, baseline, request) => {
      if (request.intent !== 'content') throw new Error('Author module writes use the existing content plan')
      const plan = planContentApply({ project: baseline.model.project, request, createId: () => 'unexpected-new-object' })
      const receipt = await h.session.execute({ documentId: baseline.documentId, epoch: baseline.epoch, operationId,
        baseRevision: h.snapshot().revision, actor: 'agent', mutation: { type: 'command', command: plan.command } },
      { rebaseComponentExpectations: true })
      // The production Gateway's commit subscription performs this same acknowledgement.
      if (receipt.status === 'applied') h.coordinator.acknowledge('run', baseline.documentId, baseline.epoch, receipt.revision, plan.command)
      return { commit: receipt.status === 'applied' ? 'committed' : 'not_committed', usability: 'usable', delivery: 'not_requested',
        input: request, diagnostics: [], insertedIds: [], receipt }
    })
  expect(await apply('module-leaf', 1, 2)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['modules', 'second.js'], value: 'export const value = 12;' }])
  const withSibling = await apply('module-with-sibling', 2, 3)
  expect(withSibling, JSON.stringify(withSibling)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  expect(h.snapshot().model.project.instances.a!.data).toMatchObject({ modules: {
    'first.js': 'export const value = 3;', 'second.js': 'export const value = 12;',
  } })
  expect(h.snapshot().model.project.instances.b!.data).toMatchObject({ modules: { 'first.js': 'export const value = 100;' } })
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['modules', 'first.js'], value: 'export const value = 4;' }])
  const revision = h.snapshot().revision
  expect(await apply('module-stale-leaf', 3, 5)).toMatchObject({ kind: 'error', code: 'target-conflict',
    data: { commit: 'not_committed', path: first.path, currentRevision: revision } })
  expect(h.snapshot().revision).toBe(revision)
  expect(h.snapshot().model.project.instances.a!.data).toMatchObject({ modules: { 'first.js': 'export const value = 4;' } })
})

it('pages an explicit full source request without losing the fixed source, and repairs an absent captured page', async () => {
  const html = `<p>${'内容'.repeat(60_000)}</p>`, h = await fixture(html)
  const result = await h.read({ full: true })
  expect(result.content!.length).toBeLessThan(html.length)
  expect(result).toMatchObject({ complete: false, requestedFull: true, revision: 0 })
  let combined = result.content!, page = result
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>new human source</p>' }])
  while (page.nextOffset !== undefined) {
    page = await h.read({ offset: page.nextOffset, full: true })
    expect(page).toMatchObject({ basis: 'captured', revision: 0, currentRevision: 1, staleSnapshot: true })
    combined += page.content
  }
  expect(combined).toBe(html)
  expect(page).toMatchObject({ complete: false, hasMore: false })
  const missing = await h.coordinator.execute('new-run', 'page', 'page', 'file.read', { source: 'project', path: h.path, offset: 12, limit: 20 })
  expect(missing).toMatchObject({ kind: 'error', code: 'read-page-unavailable', data: { repair: { read: [
    { tool: 'file.read', input: { source: 'project', path: h.path, offset: 12, refresh: true } },
  ] } } })
})

it.each([undefined, 1, 1000])('keeps a content continuation when an unchanged directory is browsed (limit %s)', async limit => {
  const h = await fixture(), first = await h.read({ query: '🔎', limit: 1 })
  expect(first.nextOffset).toBeGreaterThan(0)
  if (limit !== undefined) {
    const listed = await h.coordinator.execute('run', `list-${limit}`, 'list', 'file.list', { source: 'project', limit })
    expect(listed).toMatchObject({ kind: 'read', data: { revision: 0, currentRevision: 0 } })
  }
  const continuation = await h.read({ query: '🔎', offset: first.nextOffset, limit: 1 })
  expect(continuation).toMatchObject({ basis: 'captured', revision: 0, matches: [{ line: 2 }] })
  expect(continuation.matches[0].excerpt).toContain('第二处')
  expect(h.snapshot()).toMatchObject({ revision: 0, undoDepth: 0 })
})

it('keeps a scoped content continuation when its directory returns the same file', async () => {
  const html = '<h1>abcdefghij</h1><p>xyz</p>'
  const h = await fixture(html, 'a'), first = await h.read({ project: 'only-a', limit: 8 })
  expect(await h.coordinator.execute('run', 'scoped-list', 'list', 'file.list', { source: 'project', project: 'only-a', limit: 1000 }))
    .toMatchObject({ kind: 'read' })
  const continuation = await h.read({ project: 'only-a', offset: first.nextOffset, limit: 8 })
  expect(continuation).toMatchObject({ basis: 'captured', revision: 0 })
  expect(first.content! + continuation.content!).toBe(html.slice(0, 16))
})

it('retains an observed object outside a short unchanged directory page', async () => {
  const h = await fixture()
  await h.read({})
  const listed = await h.coordinator.execute('run', 'short-list', 'list', 'file.list', { source: 'project', limit: 1 })
  expect(listed).toMatchObject({ kind: 'read', data: { files: [expect.objectContaining({ path: expect.not.stringMatching(/\.content\.html$/) })] } })
  const observed = h.coordinator.captureFile('run', h.snapshot(), h.path, true)
  expect(observed.file.target).toEqual({ kind: 'instance', instanceId: 'a' })
  expect(observed.file.content).toContain('第一处')
})

it('applies an exact edit after a short directory page and retains Session conflict protection', async () => {
  const h = await fixture()
  await h.human([{ type: 'project.theme.set', theme: { css: ':root { --accent: #112233; }' } }])
  const file = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(value => value.binding?.kind === 'theme')!
  expect(await h.coordinator.execute('run', 'read-theme', 'read', 'file.read', { source: 'project', path: file.path }))
    .toMatchObject({ kind: 'read', data: { content: ':root { --accent: #112233; }' } })
  expect(await h.coordinator.execute('run', 'list-before-edit', 'list', 'file.list', { source: 'project', limit: 1 }))
    .toMatchObject({ kind: 'read', data: { files: [expect.not.objectContaining({ path: file.path })] } })
  const apply = (operationId: string, old: string, next: string) => h.coordinator.execute('run', operationId, operationId,
    'file.patch', { source: 'project', path: file.path, oldText: old, newText: next },
    async (_run, operationId, _digest, baseline, request) => {
      if (request.intent !== 'canonical') throw new Error('Theme edits must use the canonical Session')
      const receipt = await h.session.execute({ documentId: baseline.documentId, epoch: baseline.epoch, operationId,
        baseRevision: baseline.revision, actor: 'agent',
        mutation: { type: 'command', command: captureComponentOperation(baseline.model.project, request.edits) } })
      return { commit: receipt.status === 'applied' ? 'committed' : 'not_committed', usability: 'usable', delivery: 'not_requested',
        input: request, diagnostics: [], insertedIds: [], receipt }
    })
  expect(await apply('exact-theme-edit', '#112233', '#445566'))
    .toMatchObject({ kind: 'read', data: { commit: 'committed', receipt: { status: 'applied' } } })
  expect(h.snapshot().model.project.theme?.css).toBe(':root { --accent: #445566; }')
  await h.coordinator.execute('run', 'reread-theme', 'read', 'file.read', { source: 'project', path: file.path })
  await h.human([{ type: 'project.theme.set', theme: { css: ':root { --accent: #778899; }' } }])
  expect(await apply('stale-theme-edit', '#445566', '#ffffff'))
    .toMatchObject({ kind: 'read', data: { commit: 'not_committed', receipt: { status: 'conflict' } } })
  expect(h.snapshot().model.project.theme?.css).toBe(':root { --accent: #778899; }')
})

it('invalidates old content pages when a fresh directory follows a human revision and path reorder', async () => {
  const h = await fixture(), first = await h.read({ limit: 8 })
  await h.human([{ type: 'instance.move', instanceId: 'b', container: { kind: 'surface', surfaceId: h.surfaceId }, index: 0 }])
  expect(await h.coordinator.execute('run', 'changed-list', 'list', 'file.list', { source: 'project', limit: 1000 }))
    .toMatchObject({ kind: 'read', data: { revision: 1, currentRevision: 1 } })
  expect(await h.coordinator.execute('run', 'old-page', 'read', 'file.read', { source: 'project', path: h.path, offset: first.nextOffset }))
    .toMatchObject({ kind: 'error', code: 'read-page-unavailable' })
  expect((await h.read({ refresh: true })).content).toContain('其他对象')
})

it('reports a fixed directory snapshot as stale after a human edit instead of presenting it as current', async () => {
  const h = await fixture()
  expect(await h.coordinator.execute('run', 'directory-first', 'list', 'file.list', { source: 'project', limit: 1 }))
    .toMatchObject({ kind: 'read', data: { revision: 0, currentRevision: 0, nextOffset: 1 } })
  await h.human([{ type: 'data.set', instanceId: 'a', path: ['html'], value: '<p>目录后的人工修改</p>' }])
  expect(await h.coordinator.execute('run', 'directory-next', 'list', 'file.list', { source: 'project', offset: 1, limit: 1 }))
    .toMatchObject({ kind: 'read', data: { revision: 0, currentRevision: 1, staleSnapshot: true } })
  expect(h.snapshot()).toMatchObject({ revision: 1, dirty: true, undoDepth: 1 })
})

it('never preserves a continuation when a directory is refreshed under a new document epoch', async () => {
  const h = await fixture()
  let epoch = h.snapshot().epoch
  const coordinator = new ComponentProjectFileCoordinator({ async document() { return { ...h.snapshot(), epoch } },
    async apply() { throw new Error('Epoch test must not apply') }, async source() { throw new Error('No external source needed') } })
  expect(await coordinator.execute('run', 'epoch-read', 'read', 'file.read', { source: 'project', path: h.path, limit: 4 }))
    .toMatchObject({ kind: 'read', data: { nextOffset: 4 } })
  epoch = 'reopened-document'
  expect(await coordinator.execute('run', 'epoch-continuation', 'read', 'file.read', { source: 'project', path: h.path, offset: 4 }))
    .toMatchObject({ kind: 'error', code: 'project-changed' })
  expect(await coordinator.execute('run', 'epoch-list', 'list', 'file.list', { source: 'project', limit: 1000 }))
    .toMatchObject({ kind: 'read' })
  expect(await coordinator.execute('run', 'after-epoch-list', 'read', 'file.read', { source: 'project', path: h.path, offset: 4 }))
    .toMatchObject({ kind: 'error', code: 'read-page-unavailable' })
})


it('reports the concrete batch item and local path when content preparation fails', async () => {
  const h = await fixture()
  const path = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(file => file.kind === 'style' && file.target?.kind === 'instance' && file.target.instanceId === 'a')!.path
  const result = await h.coordinator.execute('run', 'bad-style-batch', 'bad-style-batch', 'project.apply', {
    operations: [{ path, content: '[]' }, { path, content: '{' }],
  })
  expect(result).toMatchObject({ kind: 'read', data: { commit: 'not_committed', operations: [
    { kind: 'error', data: { operationIndex: 0, path } }, { kind: 'error', data: { operationIndex: 1, path } },
  ] } })
  expect(h.snapshot().revision).toBe(0)
})

it.each(['file.read', 'project.apply'] as const)('%s repairs a nonexistent path through the current scoped directory', async name => {
  const h = await fixture(undefined, 'a'), project = 'only-a', path = 'pages/01-第 1 页'
  const result = await h.coordinator.execute('run', 'missing-file', 'missing-file', name, name === 'file.read'
    ? { project, path, full: true } : { project, operations: [{ path, content: '<p>Do not guess a target</p>' }] })
  const failure = name === 'file.read' ? result
    : result.kind === 'read' ? (result.data as { operations: { kind: string; data: unknown }[] }).operations[0] : undefined
  expect(failure).toMatchObject({ kind: 'error', data: { repair: { read: [{ tool: 'file.list', input: { source: 'project', project } }] } } })
  if (failure?.kind !== 'error') throw new Error('Expected a missing-path diagnostic')
  const repair = (failure.data as { repair: { read: { tool: string; input: Record<string, unknown> }[] } }).repair.read
  expect(repair).toHaveLength(1)
  expect(componentProjectFileSchemas['file.list'].safeParse(repair[0]!.input).success).toBe(true)
  expect(repair[0]!.input).not.toHaveProperty('path')
  expect(repair[0]!.input).not.toHaveProperty('refresh')
  const located = await h.coordinator.execute('run', 'locate-file', 'locate-file', 'file.list', repair[0]!.input)
  expect(located).toMatchObject({ kind: 'read', data: { files: expect.arrayContaining([expect.objectContaining({ path: h.path })]) } })
  expect(JSON.stringify(located)).not.toContain('其他对象')
  expect(h.snapshot()).toMatchObject({ revision: 0, undoDepth: 0 })
})


it('uses the run exact target before a different recently read object when delegation omits target', async () => {
  const h = await fixture(undefined, 'a')
  const other = componentProjectFiles(h.snapshot().model.project, h.snapshot().model.resources)
    .find(file => file.kind === 'html' && file.target?.kind === 'instance' && file.target.instanceId === 'b')!
  await h.read({ path: other.path })
  expect(await h.coordinator.taskTargetContext('run')).toMatchObject({ project: 'only-a',
    target: { kind: 'instance', instanceId: 'a' }, regionStatus: 'current-object' })
})
