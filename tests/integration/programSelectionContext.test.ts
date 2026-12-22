// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { createGlxProjectSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { programSelectionContext, programSelections } from '../../src/main/workbench/execution/programSelectionContext'
import { childTargets, readTarget } from '../../src/core/tools/ToolTargets'
import { programVerificationSummary, verifyProgramEdit } from '../../src/main/workbench/execution/programEditVerification'
import type { ExecutionToolRecord } from '../../src/shared/workbench/execution'
import { closeTestDocuments } from '../helpers/closeTestDocuments'

const selected = { pageId: 'route', blockIds: ['card'] }
const path = 'cards/card.html'
const parent = '<h1>沿河出发</h1><canvas id="chart"></canvas>'
const child = '<link rel="stylesheet" href="cards.css"><button data-id="green">沿河出发</button><script src="cards.js"></script>'
function scene() {
  const initial = createGlxModel({ title: '行程', entry: 'intro.html', files: {
    'intro.html': Buffer.from(parent), 'route.html': Buffer.from(parent),
    [path]: Buffer.from(child), 'cards/cards.js': Buffer.from('const routes=[{id:"green",title:"沿河出发"}]'),
    'cards/cards.css': Buffer.from('@media (max-width:600px){button{color:green}}'),
    'cards/Card.tsx': Buffer.from('export const First=()=><strong>沿河出发</strong>'),
    'cards/Other.jsx': Buffer.from('export const Other=()=><strong>沿河出发</strong>'),
  } })
  const project = modelToProjectData(initial)
  project.deck.pages.push({ id: 'route', title: '路线', path: 'route.html', width: 900, height: 520 })
  project.deck.toc = [{ pageIds: ['start', 'route'] }]
  const frame = { x: 10, y: 20, w: 240, h: 180, z: 1 }
  project.canvas.blocks = [
    { id: 'other', pageId: 'start', frame, path, shared: true },
    { id: 'card', pageId: 'route', frame, path, shared: true },
  ]
  return projectDataToGlxModel(project, initial)
}

it('uses the actual page and its blocks even when the same source is shared with another page', () => {
  const project = modelToProjectData(scene())
  const summary = programSelectionContext(project, 4, selected)
  expect(summary).toMatchObject({
    pageId: 'route', width: 900, height: 520, revision: 4, selection: ['card'],
    blocks: [{ id: 'card', path, pageId: 'route', shared: true }],
  })
  expect(summary.pages.find(p => p.id === summary.pageId)?.path).toBe('route.html')
  expect(summary).not.toHaveProperty('writable')
  expect(programSelectionContext(project, 4).pageId).toBe('start')
  expect(programSelectionContext(project, 4, { pageId: 'route', blockIds: [] }).selection).toEqual([])
})

it('separates whole-work context from a focused global placement on another page', () => {
  const model = scene(), project = modelToProjectData(model)
  const all = programSelections(project, 5, {})
  expect(all.contexts).toEqual([])
  expect(all.overview?.pages.map(page => page.id)).toEqual(['start', 'route'])
  expect(all.overview).not.toHaveProperty('pageId')
  const asset = programSelections(project, 5, { selection: [{ kind: 'source-asset', path }] })
  expect(asset.overview).toBeUndefined()
  expect(asset.contexts).toEqual([])
  project.canvas.blocks[0]!.global = { layer: 'back', mode: 'all' }
  const hit = { kind: 'course-instance' as const, surfaceId: 'route', instanceId: 'other' }
  const focused = programSelections(project, 6, { selection: [hit] })
  expect(focused.contexts[0]).toMatchObject({ pageId: 'route', selection: ['other'] })
  const shared = projectDataToGlxModel(project, model)
  expect(readTarget(shared, hit)).toMatchObject({ id: 'other', path })
  expect(childTargets(shared, { kind: 'course-surface', surfaceId: 'route' })[0]?.target).toMatchObject(hit)
  project.canvas.blocks[0]!.global = { layer: 'back', mode: 'except', pageIds: ['route'] }
  expect(() => programSelections(project, 7, { selection: [hit] })).toThrow(/选区已改变/)
})

it.each([
  { pageId: 'removed', blockIds: [] },
  { pageId: 'route', blockIds: ['other'] },
  { pageId: 'route', blockIds: ['card', 'removed'] },
])('does not promote a removed or off-page selection to a whole page ($blockIds)', focus => {
  expect(() => programSelectionContext(modelToProjectData(scene()), 8, focus)).toThrow(/页面已移除|选区已改变/)
})

async function fixture(writable: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'glx-selection-'))
  const host = new DocumentHostService(root), runId = randomUUID()
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const { documentId } = await host.createGlx(scene())
  const session = host.registry.get(documentId)
  const human = createGlxProjectSession(session, { actor: 'human' })
  await host.tools.beginRun({ runId, actor: 'agent',
    documents: [{ documentId, glxSelection: selected, writable: writable ? [{ kind: 'document' }] : [] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  const tool = async (name: string, input: object) => {
    const callId = randomUUID()
    const record: ExecutionToolRecord = { callId, requestId: runId, providerCallId: callId, state: 'returned',
      call: { name, input } }
    const before = session.read()
    record.result = await host.tools.execute(runId, callId, record.call)
    verifyProgramEdit(record, before, () => session.read(), selected)
    return record
  }
  return { human, tool }
}

it('reads the unsaved selected HTML, JS, JSX and CSS without turning a search or page selection into a grant', async () => {
  const { human, tool } = await fixture(false)
  const draft = human.snapshot()
  draft.files[path] = child.replace('沿河出发', '手改路线')
  await human.commit(draft, human.revision)
  const revision = human.revision
  const read = await tool('file.read', { source: 'project', path })
  expect(read.result).toMatchObject({ kind: 'read', data: { content: draft.files[path] } })
  const matches = await tool('file.grep', { source: 'project', path: 'cards', query: '沿河出发' })
  if (matches.result?.kind !== 'read') throw new Error(JSON.stringify(matches.result))
  const result = matches.result.data as { matches: { path: string }[] }
  expect(result.matches.map(hit => hit.path).sort()).toEqual(['cards/Card.tsx', 'cards/Other.jsx', 'cards/cards.js'])
  expect((await tool('file.grep', { source: 'project', path: 'cards', query: 'max-width' })).result)
    .toMatchObject({ kind: 'read', data: { matches: [{ path: 'cards/cards.css' }] } })
  const denied = await tool('file.patch', { source: 'project', path, oldText: '手改路线', newText: '覆盖' })
  expect(denied.result).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(programVerificationSummary(denied)).toBe('')
  expect(human.revision).toBe(revision)
  expect(human.snapshot().files[path]).toBe(draft.files[path])
})

it('verifies the actual block source and project relation commits independently of an equal parent caption', async () => {
  const { human, tool } = await fixture(true)
  const updated = await tool('file.patch', { source: 'project', path, oldText: '沿河出发', newText: '沿河散步' })
  expect(updated.result).toMatchObject({ kind: 'read', data: { status: 'applied', verification: { source: {
    selectedPaths: [path], members: { changed: [path], totalChanged: 1 },
  } } } })
  expect(programVerificationSummary(updated)).toContain(path)
  expect(human.snapshot().files).toMatchObject({ 'intro.html': parent, 'route.html': parent, [path]: child.replace('沿河出发', '沿河散步') })
  const move = await tool('project.edit', { operationId: randomUUID(), expectedRevision: human.revision,
    operations: [{ op: 'block.move', blockId: 'card', x: 180, y: 35 }] })
  expect(move.result).toMatchObject({ kind: 'read', data: { status: 'applied', verification: {
    source: { changed: ['画布布局'] },
  } } })
  expect(programVerificationSummary(move)).toContain('画布布局')
  expect(programSelectionContext(human.snapshot(), human.revision, selected).blocks[0]?.frame)
    .toMatchObject({ x: 180, y: 35 })
})
