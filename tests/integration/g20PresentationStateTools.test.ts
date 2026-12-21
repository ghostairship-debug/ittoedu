// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { block, page, programSession } from '../helpers/glxProgramSession'

async function fixture() {
  const h = await programSession({ 'page.html': '<h1>原稿</h1>', 'answer.html': '<b>答案</b>', 'other.html': '旁页' })
  expect(await h.project([
    { op: 'page.add', page: page('other', 'other.html') },
    { op: 'block.place', block: block('answer', 'answer.html') },
    { op: 'state.add', state: { id: 'ask', pageId: 'start', name: '提问', visibleBlockIds: [], initial: true } },
  ])).toMatchObject({ kind: 'read' })
  return h
}

it('renames and adds GLX states, switches the initial view in one history step and duplicates remapped visibility', async () => {
  const h = await fixture(), before = h.snapshot()
  expect(await h.project([
    { op: 'state.update', stateId: 'ask', patch: { name: '猜一猜', initial: false } },
    { op: 'state.add', state: { id: 'show', pageId: 'start', name: '揭晓', initial: true, visibleBlockIds: ['answer'] } },
  ])).toMatchObject({ kind: 'read' })
  const after = h.snapshot()
  expect(after.canvas.states).toMatchObject([{ id: 'ask', name: '猜一猜', initial: false }, { id: 'show', initial: true, visibleBlockIds: ['answer'] }])
  expect((await h.history('undo')).canvas).toEqual(before.canvas)
  expect((await h.history('redo')).canvas).toEqual(after.canvas)
  expect(await h.project([{ op: 'page.duplicate', pageId: 'start', newPageId: 'copy', path: 'copy.html' }])).toMatchObject({ kind: 'read' })
  const saved = await h.save()
  expect(saved.canvas.states.filter(s => s.pageId === 'copy')).toMatchObject([
    { id: 'copy:ask', name: '猜一猜', visibleBlockIds: [] }, { id: 'copy:show', initial: true, visibleBlockIds: ['copy:answer'] },
  ])
  expect(saved.canvas.states.filter(s => s.pageId === 'start')).toEqual(after.canvas.states)
  expect(saved.files['answer.html']).toBe('<b>答案</b>')
})

it('rejects invalid visibility atomically, transfers an initial state to a surviving view and restores both on undo', async () => {
  const h = await fixture(), before = h.snapshot()
  expect(await h.project([
    { op: 'state.update', stateId: 'ask', patch: { name: '意外改动' } },
    { op: 'state.add', state: { id: 'invalid', pageId: 'other', name: '越页', visibleBlockIds: ['answer'] } },
  ])).toMatchObject({ kind: 'error' })
  expect(await h.project([{ op: 'state.add', state: { id: 'duplicate', pageId: 'start', name: '重复', initial: true } }])).toMatchObject({ kind: 'error' })
  expect(h.snapshot()).toEqual(before)
  expect(await h.project([{ op: 'state.add', state: { id: 'show', pageId: 'start', name: '揭晓' } }])).toMatchObject({ kind: 'read' })
  const both = h.snapshot()
  expect(await h.project([{ op: 'state.remove', stateId: 'ask' }])).toMatchObject({ kind: 'read' })
  expect(h.snapshot().canvas.states).toEqual([{ id: 'show', pageId: 'start', name: '揭晓', initial: true }])
  expect((await h.history('undo')).canvas).toEqual(both.canvas)
})

it('rejects stale, read-only and state-only management while preserving manual changes on another page', async () => {
  const h = await fixture(), expectedRevision = h.session.revision
  await h.author('other.html', '旁页', '人工修改')
  const operations = [{ op: 'state.update' as const, stateId: 'ask', patch: { name: '已改名' } }]
  const input = () => ({ operationId: randomUUID(), expectedRevision: h.session.revision, operations })
  expect(await h.tool('project.edit', { ...input(), expectedRevision })).toMatchObject({ kind: 'read' })
  const current = h.snapshot(), staleRevision = h.session.revision
  current.canvas.states[0].name = '手工改名'
  await h.session.commit(current, staleRevision)
  const before = h.snapshot()
  expect(await h.tool('project.edit', { ...input(), expectedRevision: staleRevision })).toMatchObject({ kind: 'error' })
  for (const writable of [[], [{ kind: 'course-surface' as const, surfaceId: 'start', stateId: 'ask' }]]) {
    const runId = randomUUID()
    await h.host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable }] })
    try {
      expect(await h.host.tools.execute(runId, randomUUID(), { name: 'project.edit', input: input() })).toMatchObject({ kind: 'error' })
    } finally { await h.host.tools.stop(runId) }
  }
  expect(h.snapshot()).toEqual(before)
  expect(await h.project(operations)).toMatchObject({ kind: 'read' })
  expect(h.snapshot().canvas.states[0].name).toBe('已改名')
  expect(h.snapshot().files['other.html']).toBe('人工修改')
})
