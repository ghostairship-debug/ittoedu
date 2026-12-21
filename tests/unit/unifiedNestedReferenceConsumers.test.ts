// @vitest-environment node
import { expect, it } from 'vitest'
import { block, programSession } from '../helpers/glxProgramSession'

it('removes a grouped block through the gateway, repairs camera and state references, and preserves history and the original file', async () => {
  const h = await programSession({ 'page.html': '首页', 'a.html': '<p>甲</p>', 'b.html': '<p>乙</p>' })
  expect(await h.project([
    { op: 'block.place', block: block('a', 'a.html') }, { op: 'block.place', block: block('b', 'b.html') },
    { op: 'block.group', groupId: 'group', blockIds: ['a', 'b'] },
    { op: 'camera.add', camera: { id: 'one', pageId: 'start', name: '保留', blockId: 'a' } },
    { op: 'camera.add', camera: { id: 'two', pageId: 'start', name: '移除', blockId: 'b' } },
    { op: 'state.add', state: { id: 'show', pageId: 'start', name: '揭晓', visibleBlockIds: ['a', 'b'] } },
  ])).toMatchObject({ kind: 'read' })
  const before = h.snapshot()
  expect(await h.project([{ op: 'block.remove', blockId: 'b' }])).toMatchObject({ kind: 'read' })
  const after = h.snapshot()
  expect(after.canvas.blocks.map(b => b.id)).toEqual(['a'])
  expect(after.canvas.cameras.map(c => c.id)).toEqual(['one'])
  expect(after.canvas.states[0].visibleBlockIds).toEqual(['a'])
  expect(after.files).toEqual(before.files)
  expect((await h.history('undo')).canvas).toEqual(before.canvas)
  expect((await h.history('redo')).canvas).toEqual(after.canvas)
  const saved = await h.save()
  expect(saved.canvas).toEqual(after.canvas)
  expect(saved.files['b.html']).toBe('<p>乙</p>')
})
