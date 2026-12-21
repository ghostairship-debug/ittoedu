// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { block, glxProjectGateway, page } from '../helpers/glxProjectGateway'

vi.mock('electron', () => ({ app: {} }))

it('keeps observed page IDs and paths through unrelated human edits and partial listings, never targeting a same-titled replacement', async () => {
  const h = await glxProjectGateway({ 'a.html': 'A', 'b.html': 'B', 'current.html': 'C', 'card.html': '手工' })
  await h.human([{ op: 'block.place', block: block('original', 'card.html') }])
  const receipt = await h.change(['a', 'b'].map(id => ({ op: 'page.add', page: page(id, '第二页') })))
  const targets = (await h.section('deck')).pages.slice(1)
  await h.human([{ op: 'block.move', blockId: 'original', x: 34, y: 83 },
    { op: 'page.update', pageId: 'start', patch: { title: '保留人工命名' } }])
  await h.human([{ op: 'block.move', blockId: 'original', x: 40, y: 60 }])
  const partial = async () => expect(await h.tool('file.list', { source: 'project', query: 'index', limit: 1 }))
    .toMatchObject({ kind: 'read', data: { files: [{ path: 'index.html' }] } })
  await partial()
  const before = h.owner.read()
  for (const p of targets) {
    expect((await h.readSource(p.path)).content).toBe(p.id.toUpperCase())
    await h.change([{ op: 'block.place', block: block('note-' + p.id, 'card.html', p.id) }], receipt.revision)
  }
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 2)
  expect((await h.section('deck')).pages[0].title).toBe('保留人工命名')
  expect((await h.section('canvas')).blocks.map(b => b.pageId)).toEqual(['start', 'a', 'b'])
  await h.human([{ op: 'page.remove', pageId: 'b' }, { op: 'page.remove', pageId: 'a' },
    { op: 'page.add', page: page('current', '第二页') }])
  await partial()
  const after = h.snapshot()
  for (const p of targets) expect(await h.tool('project.edit', h.request([
    { op: 'block.place', block: block('stale', 'card.html', p.id) },
  ], receipt.revision))).toMatchObject({ kind: 'error' })
  expect(h.snapshot()).toEqual(after)
  const replacement = (await h.section('deck')).pages[1]
  await h.change([{ op: 'block.place', block: block('fresh', 'card.html', replacement.id) }])
  expect(h.snapshot().canvas.blocks.at(-1)).toEqual(block('fresh', 'card.html', 'current'))
})
