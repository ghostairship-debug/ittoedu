// @vitest-environment node
import { expect, it, onTestFinished } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { DocumentRegistry } from '../../src/core/documents/DocumentRegistry'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { continueDocumentTargets } from '../../src/main/workbench/execution/continuationTargets'
import type { ToolTarget } from '../../src/shared/workbench/tools'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import type { DocumentCommand } from '../../src/shared/workbench/document'

async function fixture() {
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch',
    model: { kind: 'markdown', source: 'P one tail', resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: 'card.md' } }, new MarkdownDriver(), {
      append: async () => {}, save: async () => { throw new Error('This fixture does not save files') },
    })
  const change = async (command: DocumentCommand, runId?: string) => {
    const result = await session.execute({ documentId: 'doc', epoch: 'epoch', baseRevision: session.read().revision,
      operationId: crypto.randomUUID(), actor: runId ? 'agent' : 'human', ...(runId ? { runId } : {}), mutation: { type: 'command', command } })
    expect(result.status).toBe('applied')
  }
  const text = () => (session.read().model as { source: string }).source
  const tracker = (runId: string, to: number, conversationId = 'card') => {
    const value = new ElementChangeTracker(conversationId, 'doc', { kind: 'markdown-range', from: 2, to }, session, session.read())
    value.bindRun(runId); return value
  }
  return { session, change, text, tracker }
}

it('successive card runs undo and redo in order while preserving unrelated human edits', async () => {
  const f = await fixture(), first = f.tracker('first', 5)
  await f.change({ type: 'markdown.splice', from: 2, to: 5, text: 'second' }, 'first'); first.finish()
  const second = f.tracker('second', 8)
  await f.change({ type: 'markdown.splice', from: 2, to: 8, text: 'third' }, 'second')
  await f.change({ type: 'markdown.splice', from: 2, to: 7, text: 'last' }, 'second'); second.finish()
  await f.change({ type: 'markdown.splice', from: 0, to: 0, text: 'X' })
  expect((await first.revert('a', 'undo')).status).toBe('unavailable')
  expect((await second.revert('b', 'undo')).status).toBe('applied'); expect(f.text()).toBe('XP second tail')
  expect((await first.revert('a', 'undo')).status).toBe('applied'); expect(f.text()).toBe('XP one tail')
  expect((await first.revert('a', 'redo')).status).toBe('applied'); expect(f.text()).toBe('XP second tail')
  expect((await second.revert('b', 'redo')).status).toBe('applied'); expect(f.text()).toBe('XP last tail')
})

it('does not revive a card inverse after a human overwrites its location even if identical text is restored', async () => {
  const f = await fixture(), first = f.tracker('first', 5)
  await f.change({ type: 'markdown.splice', from: 2, to: 5, text: 'second' }, 'first'); first.finish()
  const second = f.tracker('second', 8)
  await f.change({ type: 'markdown.splice', from: 2, to: 8, text: 'last' }, 'second'); second.finish()
  await f.change({ type: 'markdown.splice', from: 2, to: 6, text: 'human' })
  await f.change({ type: 'markdown.splice', from: 2, to: 7, text: 'last' })
  expect((await second.revert('b', 'undo')).status).toBe('unavailable')
  expect((await first.revert('a', 'undo')).status).toBe('unavailable')
  expect(f.text()).toBe('P last tail')
})

it('does not use a different card conversation as inverse provenance', async () => {
  const f = await fixture(), first = f.tracker('first', 5)
  await f.change({ type: 'markdown.splice', from: 2, to: 5, text: 'second' }, 'first'); first.finish()
  const other = f.tracker('other', 8, 'another-card')
  await f.change({ type: 'markdown.splice', from: 2, to: 8, text: 'last' }, 'other'); other.finish()
  expect((await other.revert('b', 'undo')).status).toBe('applied')
  expect((await first.revert('a', 'undo')).status).toBe('unavailable')
})

it('releases an earlier inverse when the later run finishes with no net text change', async () => {
  const f = await fixture(), first = f.tracker('first', 5)
  await f.change({ type: 'markdown.splice', from: 2, to: 5, text: 'second' }, 'first'); first.finish()
  const second = f.tracker('second', 8)
  await f.change({ type: 'markdown.splice', from: 2, to: 8, text: 'temporary' }, 'second')
  await f.change({ type: 'markdown.splice', from: 2, to: 11, text: 'second' }, 'second'); second.finish()
  expect(second.view('b').state).toBe('none')
  expect((await first.revert('a', 'undo')).status).toBe('applied')
  expect(f.text()).toBe('P one tail')
})


it('reverts the exact Markdown fragments in one History operation while preserving human edits in the source gap', async () => {
  const driver = new MarkdownDriver(), registry = new DocumentRegistry({ drivers: [driver], createId: () => crypto.randomUUID(), bindingKey: binding => binding.path,
    persistence: { async append() {}, async save() { throw new Error('No saves') } } })
  const session = await registry.create(driver.load(new TextEncoder().encode('- 甲\n- 乙')), 'fragments.md')
  const target: Extract<ToolTarget, { kind: 'text-selection' }> = { kind: 'text-selection', fragments: [
    { target: { kind: 'markdown-range', from: 2, to: 3 } }, { target: { kind: 'markdown-range', from: 6, to: 7 }, separatorBefore: '\n' },
  ] }
  const gateway = new DocumentToolGateway(registry, [driver], () => crypto.randomUUID())
  await gateway.beginRun({ runId: 'fragment-run', actor: 'agent', documents: [{ documentId: session.documentId, writable: [target] }] })
  const tracker = new ElementChangeTracker('card', session.documentId, target, session, session.read()); tracker.bindRun('fragment-run')
  const handle = await gateway.issueTarget('fragment-run', session.documentId, target)
  expect(await gateway.execute('fragment-run', 'replace', { name: 'text.replace', input: { target: handle, content: '新甲\n新乙' } })).toMatchObject({ kind: 'document-operation', result: { status: 'applied' } })
  tracker.finish()
  expect(session.read()).toMatchObject({ undoDepth: 1, model: { source: '- 新甲\n- 新乙' } })
  let snapshot = session.read()
  await session.execute({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision, operationId: crypto.randomUUID(), actor: 'human',
    mutation: { type: 'command', command: { type: 'markdown.splice', from: 5, to: 6, text: '+' } } })
  expect(tracker.view('submission')).toMatchObject({ state: 'applied', epoch: session.read().epoch, revision: session.read().revision, content: '新甲\n新乙', target: { fragments: [
    { target: { from: 2, to: 4 } }, { target: { from: 7, to: 9 } },
  ] } })
  snapshot = session.read()
  expect(await tracker.revert('submission', 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone', content: '甲\n乙' } })
  expect(session.read()).toMatchObject({ revision: snapshot.revision + 1, undoDepth: snapshot.undoDepth + 1, model: { source: '- 甲\n+ 乙' } })
  snapshot = session.read()
  expect(await tracker.revert('submission', 'redo')).toMatchObject({ status: 'applied', change: { state: 'applied', content: '新甲\n新乙' } })
  expect(session.read()).toMatchObject({ revision: snapshot.revision + 1, undoDepth: snapshot.undoDepth + 1, model: { source: '- 新甲\n+ 新乙' } })
  tracker.dispose()
})

async function glxFixture() {
  const root = await mkdtemp(join(tmpdir(), 'glx-track-'))
  const service = new DocumentHostService(root)
  onTestFinished(async () => {
    await closeTestDocuments(service)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const block = { id: 'chosen', pageId: 'start', path: 'card.html', frame: { x: 40, y: 52, w: 220, h: 80, z: 1 } }
  const snapshot = await service.createGlx(createGlxModel({ title: '同文不同原件', entry: 'index.html', files: {
    'index.html': Buffer.from('<p>原文</p>'),
    'card.html': Buffer.from('<p>原文</p>'),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks: [block], cameras: [], states: [] })),
  } }))
  const session = service.registry.get(snapshot.documentId)
  const agent = createGlxProjectSession(session, { actor: 'agent', runId: 'edit' })
  const human = createGlxProjectSession(session, { actor: 'human' })
  return { agent, human, snapshot, session }
}

it('undoes the selected GLX source without changing a sibling, layout or subsequent unrelated edits', async () => {
  const { session, snapshot, human, agent } = await glxFixture()
  const target = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: 'chosen' }
  const tracker = new ElementChangeTracker('card', session.documentId, target, session, snapshot)
  tracker.bindRun('edit')
  const first = agent.snapshot()
  first.files['card.html'] = '<p>改文</p>'
  await agent.commit(first, agent.revision)
  tracker.finish()
  expect(tracker.view('a')).toMatchObject({ target, state: 'applied', fields: ['原件源码'] })
  const next = human.snapshot()
  next.files['index.html'] = '<p>另一份</p>'
  next.files['card.html'] = '<p>改文</p><i>人工附注</i>'
  next.canvas.blocks[0]!.frame.x = 123
  await human.commit(next, human.revision)
  expect(await tracker.revert('a', 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone' } })
  expect(human.snapshot()).toMatchObject({ files: { 'card.html': '<p>原文</p><i>人工附注</i>', 'index.html': '<p>另一份</p>' },
    canvas: { blocks: [{ frame: { x: 123 } }] } })
  expect(await tracker.revert('a', 'redo')).toMatchObject({ status: 'applied', change: { state: 'applied' } })
  expect(human.snapshot().files['card.html']).toBe('<p>改文</p><i>人工附注</i>')
  const moved = human.snapshot()
  moved.canvas.blocks[0]!.path = 'index.html'
  await human.commit(moved, human.revision)
  expect(await tracker.revert('a', 'undo')).toMatchObject({ status: 'unavailable' })
  expect(human.snapshot().files['index.html']).toBe('<p>另一份</p>')
  tracker.dispose()
})

it('keeps GLX selection as context only and refuses removed blocks or pages on continuation', async () => {
  const { session, snapshot, human, agent } = await glxFixture()
  const reference = { documentId: snapshot.documentId, epoch: snapshot.epoch, revision: snapshot.revision,
    writable: [], glxSelection: { pageId: 'start', blockIds: ['chosen'] } }
  const target = { kind: 'course-surface' as const, surfaceId: 'start' }
  const tracker = new ElementChangeTracker('card', session.documentId, target, session, snapshot)
  tracker.bindRun('edit')
  const first = agent.snapshot()
  first.files['index.html'] = '<p>页内修改</p>'
  await agent.commit(first, agent.revision)
  tracker.finish()
  const resumed = await continueDocumentTargets(session, reference, new Set(['edit']))
  expect(resumed).toEqual({ ...reference, revision: agent.revision })
  expect(await tracker.revert('page', 'undo')).toMatchObject({ status: 'applied' })
  expect(human.snapshot().files['index.html']).toBe('<p>原文</p>')
  const next = human.snapshot()
  next.canvas.blocks = []
  await human.commit(next, human.revision)
  await expect(continueDocumentTargets(session, resumed, new Set(), { followCurrent: true })).rejects.toThrow('重新选择')
  await expect(continueDocumentTargets(session, { ...resumed, glxSelection: { pageId: 'missing', blockIds: [] } }, new Set())).rejects.toThrow('重新选择')
  tracker.dispose()
})
