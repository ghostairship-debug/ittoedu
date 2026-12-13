import { expect, it } from 'vitest'
import { cloneLayers, deskSchema, groupedSelection, newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

it('copies an Alt-isolated member as a standalone layer while keeping other selected groups intact', () => {
  const a = newLayer('rectangle', { group: 'title' }), b = newLayer('text', { group: 'title' })
  const c = newLayer('ellipse', { group: 'badge' }), d = newLayer('text', { group: 'badge' })
  const board = { ...newDesign(), layers: [a, c, b, d] }
  const selected = [...groupedSelection(board.layers, a, true), ...groupedSelection(board.layers, c)]
  const copies = cloneLayers(board.layers.filter(layer => selected.includes(layer.id)), 29)
  const next = { ...board, layers: [...board.layers, ...copies] }
  const restored = deskSchema.parse({ active: board.id, boards: [next] }).boards[0].layers
  const [solo, badge, caption] = restored.slice(board.layers.length)
  expect(solo.group).toBeUndefined()
  expect(groupedSelection(restored, badge)).toEqual([badge.id, caption.id])
  expect(groupedSelection(restored, a)).toEqual([a.id, b.id])
  expect(groupedSelection(restored, c)).toEqual([c.id, d.id])
})
