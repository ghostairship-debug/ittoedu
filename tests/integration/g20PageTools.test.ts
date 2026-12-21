// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { block, page, programSession } from '../helpers/glxProgramSession'

const files = {
  'start.html': '<h1>首页</h1>',
  'demo.html': '<button onclick="this.textContent=42">揭晓</button>',
  'notes.md': '# 讲义',
  'card.html': '<input name="quiz"><output>待答</output>',
}

it('adds standard GLX pages and sets size, chapter and navigation in one reversible transaction', async () => {
  const h = await programSession(files)
  const before = h.snapshot()
  expect(await h.project([
    { op: 'page.add', page: page('demo', 'demo.html') },
    { op: 'page.add', page: page('notes', 'notes.md') },
    { op: 'page.update', pageId: 'start', patch: { title: '开场', width: 1440, height: 810, nextPageId: 'notes' }, showToc: true },
    { op: 'page.update', pageId: 'demo', patch: { chapterPath: ['演示', '提问'] } },
  ])).toMatchObject({ kind: 'read' })
  const after = h.snapshot()
  expect(after.deck.pages[0]).toMatchObject({ title: '开场', width: 1440, height: 810, nextPageId: 'notes' })
  expect(after.deck.pages[1].chapterPath).toEqual(['演示', '提问'])
  expect(after.deck.showToc).toBe(true)
  expect(after.files).toEqual(files)
  expect((await h.history('undo')).deck).toEqual(before.deck)
  expect((await h.history('redo')).deck).toEqual(after.deck)
  expect((await h.save()).deck).toEqual(after.deck)
})

it('duplicates authored interactivity and independent files with local camera, state and block identities', async () => {
  const h = await programSession(files)
  expect(await h.project([
    { op: 'page.add', page: page('demo', 'demo.html') },
    { op: 'block.place', block: { ...block('quiz', 'card.html', 'demo'), shared: false } },
    { op: 'camera.add', camera: { id: 'zoom', pageId: 'demo', name: '聚焦', blockId: 'quiz' } },
    { op: 'state.add', state: { id: 'show', pageId: 'demo', name: '答题', visibleBlockIds: ['quiz'] } },
  ])).toMatchObject({ kind: 'read' })
  const before = h.snapshot()
  expect(await h.project([{ op: 'page.duplicate', pageId: 'demo', newPageId: 'copy', path: 'copy.html' }])).toMatchObject({ kind: 'read' })
  const copy = h.snapshot()
  const duplicated = copy.canvas.blocks.find(b => b.pageId === 'copy')!
  expect(duplicated.path).not.toBe('card.html')
  expect(copy.files[duplicated.path]).toBe(files['card.html'])
  expect(copy.files['copy.html']).toBe(files['demo.html'])
  expect(copy.canvas.cameras.find(c => c.pageId === 'copy')).toMatchObject({ blockId: duplicated.id, sourceIds: ['zoom'] })
  expect(copy.canvas.states.find(s => s.pageId === 'copy')).toMatchObject({ visibleBlockIds: [duplicated.id], sourceIds: ['show'] })
  expect((await h.history('undo')).files).toEqual(before.files)
  expect((await h.history('redo')).canvas).toEqual(copy.canvas)
  await h.file('patch', { path: duplicated.path, oldText: '待答', newText: '仅副本' })
  const reopened = await h.save()
  expect(reopened.files['card.html']).toBe(files['card.html'])
  expect(reopened.files[duplicated.path]).toContain('仅副本')
})

it('moves and renames stable page IDs, removes only the selected page and reverses navigation changes', async () => {
  const h = await programSession(files)
  expect(await h.project([
    { op: 'page.add', page: page('demo', 'demo.html') },
    { op: 'page.update', pageId: 'demo', patch: { nextPageId: 'start' } },
    { op: 'block.place', block: block('card', 'card.html') },
  ])).toMatchObject({ kind: 'read' })
  const before = h.snapshot()
  expect(await h.project([
    { op: 'page.move', pageId: 'demo', index: 0 },
    { op: 'page.update', pageId: 'demo', patch: { title: '演示' } },
  ])).toMatchObject({ kind: 'read' })
  const moved = h.snapshot()
  expect(moved.deck.pages).toMatchObject([{ id: 'demo', title: '演示' }, { id: 'start' }])
  expect(await h.project([{ op: 'page.remove', pageId: 'start' }])).toMatchObject({ kind: 'read' })
  const after = h.snapshot()
  expect(after.deck.pages.map(p => p.id)).toEqual(['demo'])
  expect(after.deck.pages[0].nextPageId).toBeUndefined()
  expect(after.manifest.entry).toBe('demo.html')
  expect(after.canvas.blocks).toEqual([])
  expect(after.files).toEqual(files)
  expect((await h.history('undo')).deck).toEqual(moved.deck)
  expect((await h.history('undo')).deck).toEqual(before.deck)
  expect(h.snapshot().canvas).toEqual(before.canvas)
})

it('rejects last-page removal, stale destructive edits, partial batches and readonly writes', async () => {
  const h = await programSession(files)
  expect(await h.project([{ op: 'page.remove', pageId: 'start' }])).toMatchObject({ kind: 'error' })
  expect(await h.project([
    { op: 'page.add', page: page('demo', 'demo.html') },
    { op: 'page.update', pageId: 'missing', patch: { title: '失败' } },
  ])).toMatchObject({ kind: 'error' })
  expect(h.owner.read().undoDepth).toBe(0)
  expect(await h.project([{ op: 'page.add', page: page('demo', 'demo.html') }])).toMatchObject({ kind: 'read' })
  const expectedRevision = h.session.revision
  const human = h.snapshot()
  human.deck.pages[1].title = '人工修改标题'
  await h.session.commit(human, expectedRevision)
  const before = h.snapshot()
  const remove = { operationId: randomUUID(), expectedRevision, operations: [{ op: 'page.remove', pageId: 'demo' }] }
  expect(await h.tool('project.edit', remove)).toMatchObject({ kind: 'error' })
  const runId = randomUUID()
  await h.host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable: [] }] })
  try {
    expect(await h.host.tools.execute(runId, randomUUID(), { name: 'project.edit', input: {
      ...remove, operationId: randomUUID(), expectedRevision: h.session.revision,
    } })).toMatchObject({ kind: 'error' })
  } finally { await h.host.tools.stop(runId) }
  expect(h.snapshot()).toEqual(before)
})
