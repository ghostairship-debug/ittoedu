// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { block, programSession } from '../helpers/glxProgramSession'

it('moves observed GLX blocks in one commit and keeps original paths, data and concurrent author changes', async () => {
  const ids = ['a', 'b', 'neighbor']
  const sources = Object.fromEntries(ids.map(id => [id + '.html', '<b style="color:#123456">人工文字 ' + id + '</b>']))
  const h = await programSession({ 'page.html': '<p>连续正文</p>', ...sources })
  const edit = (expectedRevision: number, operations: ProjectEditInput['operations']) =>
    h.tool('project.edit', { operationId: randomUUID(), expectedRevision, operations })
  const canvas = async () => {
    const result = await h.raw('read', { section: 'canvas' })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return result.data as { revision: number; content: ProjectData['canvas'] }
  }
  const move = (blockId: string, x: number) => ({ op: 'block.move' as const, blockId, x, y: 31 })
  expect(await h.project(ids.map((id, i) => ({ op: 'block.place', block: {
    ...block(id, id + '.html'), frame: { w: 170 + i, h: 70, x: 42 + 200 * i, y: 31, z: i },
  } })))).toMatchObject({ kind: 'read' })
  const original = await canvas()
  for (const item of original.content.blocks) {
    expect((await h.file('read', { path: item.path })).content).toBe(sources[item.path])
  }
  const before = h.owner.read()
  const [a, b, neighbor] = original.content.blocks
  expect(await edit(original.revision, [move(a!.id, 70), move(b!.id, 270), { op: 'block.resize', blockId: a!.id, w: 222, h: 70 }]))
    .toMatchObject({ kind: 'read', data: { revision: original.revision + 1 } })
  expect(h.owner.read().undoDepth).toBe(before.undoDepth + 1)
  expect((await canvas()).content.blocks).toEqual([
    { ...a, frame: { ...a!.frame, x: 70, w: 222 } }, { ...b, frame: { ...b!.frame, x: 270 } }, neighbor,
  ])
  expect((await h.history('undo')).canvas).toEqual(original.content)
  const observed = await canvas()
  await h.author('b.html', '#123456', '#abcdef')
  expect(await edit(observed.revision, [move('b', 265)])).toMatchObject({ kind: 'read' })
  expect((await h.file('read', { path: 'b.html' })).content).toContain('#abcdef')

  const pending = await canvas(), changed = h.snapshot()
  changed.canvas.blocks.find(item => item.id === 'b')!.frame.x = 320
  await h.session.commit(changed, pending.revision)
  const manual = h.owner.read()
  expect(await edit(pending.revision, [move('a', 345), move('b', 888)]))
    .toMatchObject({ kind: 'error', message: expect.stringContaining('project-edit-conflict') })
  expect((await canvas()).content).toEqual(changed.canvas)
  expect(h.owner.read().undoDepth).toBe(manual.undoDepth)
  expect(await edit(manual.revision, [move('page.html', 30)])).toMatchObject({ kind: 'error' })

  const captured = await canvas()
  const reordered = h.snapshot()
  reordered.canvas.blocks = [reordered.canvas.blocks[1]!, reordered.canvas.blocks[0]!, reordered.canvas.blocks[2]!]
  await h.session.commit(reordered, captured.revision)
  expect(await edit(captured.revision, [move('a', 95), move('b', 275)])).toMatchObject({ kind: 'read' })
  const reopened = await h.save()
  expect(reopened.canvas.blocks).toEqual([
    { ...b, frame: { ...b!.frame, x: 275 } }, { ...a, frame: { ...a!.frame, x: 95 } }, neighbor,
  ])
  expect(reopened.files).toEqual({ ...sources, 'b.html': sources['b.html']!.replace('#123456', '#abcdef'), 'page.html': '<p>连续正文</p>' })
})
