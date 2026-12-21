// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { glxProjectGateway, page } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {} }))

it('adds, names, reorders and removes pages through the public Gateway with one history entry per change and enforced read-only authority', async () => {
  const h = await glxProjectGateway({ 'handout.html': '<h1>讲义</h1>', 'tour.html': '<canvas>空间</canvas>' })
  const before = h.snapshot()
  expect((await h.section('deck')).pages).toHaveLength(1)
  expect((await h.change([{ op: 'page.add', page: page('handout') }])).pageCount).toBe(2)
  expect((await h.change([{ op: 'page.add', page: page('tour') }])).pageCount).toBe(3)
  expect(h.owner.read().undoDepth).toBe(2)
  const { pages } = await h.section('deck')
  const [, handout, tour] = pages
  await h.change([{ op: 'page.update', pageId: handout.id, patch: { title: '讲义改名' } }])
  expect((await h.section('deck')).pages[1]).toEqual({ ...handout, title: '讲义改名' })
  expect(await h.tool('file.grep', { source: 'project', path: handout.path, query: '讲义', limit: 1 }))
    .toMatchObject({ kind: 'read', data: { matches: [{ path: handout.path }] } })
  await h.change([{ op: 'page.move', pageId: tour.id, index: 1 }])
  const reordered = h.snapshot()
  expect(reordered.deck.pages.map(p => p.id)).toEqual(['start', 'tour', 'handout'])
  expect(h.owner.read().undoDepth).toBe(4)
  await h.change([{ op: 'page.remove', pageId: handout.id }])
  expect((await h.section('deck')).pages.map(p => p.id)).toEqual(['start', 'tour'])
  expect(h.owner.read().undoDepth).toBe(5)
  expect(h.snapshot().files).toEqual(before.files)
  expect(h.snapshot().manifest).toEqual(before.manifest)
  expect(await h.history('undo')).toEqual(reordered)
  await h.host.tools.beginRun({ runId: 'readonly', actor: 'agent', documents: [{ documentId: h.documentId, writable: [] }],
    fileAccess: { permission: 'read-only', workspaceRoot: h.root } })
  try {
    const call = (name: string, input: object) => h.host.tools.execute('readonly', name, { name, input })
    expect(await call('file.list', { source: 'project' })).toMatchObject({ kind: 'read' })
    expect(await call('project.edit', h.request([{ op: 'page.remove', pageId: tour.id }]))).toMatchObject({ kind: 'error' })
    expect(await call('file.patch', { source: 'project', path: handout.path, oldText: '讲义', newText: '越权' })).toMatchObject({ kind: 'error' })
    expect(h.snapshot()).toEqual(reordered)
  } finally { await h.host.tools.stop('readonly') }
  expect(await h.save()).toEqual(reordered)
})
