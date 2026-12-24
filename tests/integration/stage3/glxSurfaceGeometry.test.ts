// @vitest-environment node
import { expect, it } from 'vitest'
import type { ProjectData } from '../../../src/core/v2/guolingProject'
import { changes, distributeBlocks, dragBlocks, moveLayers, visualFrame } from '../../../src/renderer/glx/glxSurfaceGeometry'
import { blockScale } from '../../../src/shared/workbench/glxBlockDisplay'

type Block = ProjectData['canvas']['blocks'][number]
function card(id: string, x: number, z = 1): Block {
  return { id, path: 'card.html', pageId: 'one', shared: true, frame: { x, y: 20, w: 60, h: 40, z } }
}

it('shows adjacent guides without moving or resizing to them, and supports explicit Shift constraints', () => {
  const shape = card('shape', 10)
  const move = (tolerance: number, shift: boolean) => dragBlocks([shape], { x: 32, y: 9 }, undefined,
    [{ x: 100, y: 30, w: 160, h: 80 }], tolerance, shift)
  const guided = move(4, false)
  expect(guided.blocks[0].frame).toMatchObject({ x: 42, y: 29 })
  expect(guided.guides.map(g => [g.axis, g.at])).toEqual([['x', 100], ['y', 30]])
  expect(move(0, false)).toEqual({ blocks: guided.blocks, guides: [] })
  expect(move(4, true).blocks[0].frame).toMatchObject({ x: 42, y: 20 })
  const east = dragBlocks([shape], { x: 31, y: 5 }, 'e', [{ x: 100, y: 30, w: 160, h: 80 }], 4, false)
  expect(east.blocks[0].frame).toMatchObject({ x: 10, y: 20, w: 91, h: 40 })
  expect(east.guides.map(g => [g.axis, g.at])).toEqual([['x', 100]])
  expect(dragBlocks([shape], { x: -30, y: -3 }, 'nw', [], 4, true).blocks[0].frame)
    .toMatchObject({ x: -20, y: 0, w: 90, h: 60 })
  const rotated = { ...shape, rotation: 90 }
  const resized = dragBlocks([rotated], { x: 0, y: 16 }, 'e', [], 4, false).blocks[0]
  expect(visualFrame(resized).y).toBeCloseTo(visualFrame(rotated).y)
  expect(resized.frame.w).toBeCloseTo(76)
})

it('Shift-resizes a single embedded page without changing its layout viewport or the source of subsequent scales', () => {
  const original = card('web', 0)
  const resize = (item: Block, shift: boolean, x = 30) =>
    dragBlocks([item], { x, y: 0 }, 'e', [], 0, shift).blocks[0]
  const reflow = resize(original, false)
  expect(reflow.frame).toMatchObject({ w: 90, h: 40 })
  expect(blockScale(reflow)).toBeUndefined()
  expect(changes([original], [resize(original, true, 0)])).toEqual([])
  const scaled = resize(original, true)
  expect(blockScale(scaled)).toMatchObject({ width: 60, height: 40, transform: 'scale(1.5,1.5)' })
  expect(changes([original], [scaled])).toEqual([
    { op: 'block.update', blockId: 'web', patch: { fit: 'scale', sourceWidth: 60, sourceHeight: 40 } },
    { op: 'block.move', blockId: 'web', x: 0, y: 10 },
    { op: 'block.resize', blockId: 'web', w: 90, h: 60 },
  ])
  expect(blockScale(resize(scaled, true))).toMatchObject({ width: 60, height: 40, transform: 'scale(2,2)' })
})

it('equalizes gaps between groups without redistributing their members', () => {
  const a = card('a', 0), b = card('b', 180), c = card('c', 260), d = card('d', 340)
  b.groupId = c.groupId = 'together'
  expect(distributeBlocks([d, b, c, a], 'x')).toEqual([
    { op: 'block.move', blockId: 'b', x: 130, y: 20 },
    { op: 'block.move', blockId: 'c', x: 210, y: 20 },
  ])
})

it('moves a selection one visible layer and preserves hidden global ordering on other pages', () => {
  const a = card('a', 0, 0), b = card('b', 60, 1), c = card('c', 120, 2), d = card('d', 180, 3)
  for (const item of [a, b, c, d]) item.global = { mode: 'all', layer: 'back' }
  c.global = { mode: 'only', pageIds: ['two'], layer: 'back' }
  const local = card('local', 240, 1)
  const page = [a, b, d, local]
  const all = [a, b, c, d, local]
  expect(moveLayers(all, [a, b], 'up', page)).toEqual([
    { op: 'block.move', blockId: 'c', x: 120, y: 20, z: 0 },
    { op: 'block.move', blockId: 'd', x: 180, y: 20, z: 1 },
    { op: 'block.move', blockId: 'a', x: 0, y: 20, z: 2 },
    { op: 'block.move', blockId: 'b', x: 60, y: 20, z: 3 },
  ])
  expect(moveLayers(all, [d], 'up', page)).toEqual([])
  expect(moveLayers(all, [local], 'down', page)).toEqual([])
})
