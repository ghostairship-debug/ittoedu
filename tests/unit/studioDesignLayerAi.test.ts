import { expect, it } from 'vitest'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { applyDesignLayers, designLayerItem, resolveDesignLayout } from '../../src/renderer/workbench/studio/designLayerAi'
import { studioChanges } from '../../src/renderer/workbench/studio/StudioObjectAi'

it('expands layout intents using rotated boundaries after content edits and keeps the original layer selection', () => {
  const first = newLayer('text', { x: 0, y: 5, width: 30 })
  const second = newLayer('rectangle', { x: 110, width: 50 })
  const third = newLayer('ellipse', { x: 220, width: 20, height: 100, rotation: 90 })
  const editable = [first, second, third], locked = newLayer('text', { locked: true })
  const board = { ...newDesign(), layers: [...editable, locked] }
  const sent = { scope: board.id, items: editable.map(designLayerItem) }
  const target = { ...sent, resolve: (changes: Parameters<typeof applyDesignLayers>[2], intent: unknown) =>
    resolveDesignLayout(board, editable, changes, intent) }
  const reply = JSON.stringify({ intent: { align: ['spaceX'] }, changes: [{ id: 1, patch: { text: '新封面', width: 50 } }] })
  const changes = studioChanges(reply, sent, target)
  const result = applyDesignLayers(board, editable, changes)
  expect(result[0]).toMatchObject({ text: '新封面', width: 50, y: 5 })
  expect(result[1].x).toBeCloseTo(90)
  expect(result[3]).toBe(locked)
  expect(second.x).toBe(110)
  expect(() => studioChanges(reply, sent, { ...target, items: sent.items.slice(1) })).toThrow('选区')
  expect(() => resolveDesignLayout(board, [first], [], { align: ['spaceY'] })).toThrow('三个可编辑图层')
  expect(() => resolveDesignLayout(board, editable, [], { align: ['unknown'] })).toThrow('对齐')
})

it('only offers applicable fields and keeps local images and untouched layer properties intact', () => {
  const image = newLayer('image', { image: new Blob(['pixels']), group: 'g' })
  const text = newLayer('text', { text: '标题', x: 56 })
  const shape = newLayer('ellipse', { gradient: '#663300' })
  const locked = newLayer('text', { locked: true })
  const board = { ...newDesign(), layers: [image, text, shape, locked] }
  const { values } = designLayerItem(image)
  expect(values.fit).toBe('contain')
  for (const key of ['id', 'image', 'group', 'type', 'locked', 'text', 'color', 'gradient']) expect(values).not.toHaveProperty(key)
  expect(designLayerItem(shape).values).not.toHaveProperty('radius')
  expect(designLayerItem(text).values).toMatchObject({ text: '标题', borderWidth: 0, blend: 'source-over' })
  const next = applyDesignLayers(board, [image, text, shape], [
    { id: image.id, patch: { fit: 'cover', flipY: true } },
    { id: text.id, patch: { text: '新标题', color: '#123456' } },
    { id: shape.id, patch: { gradient: '' } },
  ])
  expect(next[0].image).toBe(image.image)
  expect(next[0]).toMatchObject({ fit: 'cover', flipY: true, group: 'g' })
  expect(next[1]).toMatchObject({ text: '新标题', x: 56, color: '#123456' })
  expect(next[2].gradient).toBeUndefined()
  expect(next[3]).toBe(locked)
  expect(text.text).toBe('标题')
})

it('rejects invalid or unavailable targets before any layer changes', () => {
  const title = newLayer('text', { text: '原文' }), subtitle = newLayer('text'), locked = newLayer('text', { locked: true })
  const board = { ...newDesign(), layers: [title, subtitle, locked] }
  const edit = (id: string, patch: Record<string, string | number>) => applyDesignLayers(board, [title, subtitle], [
    { id: title.id, patch: { text: '新标题' } }, { id, patch },
  ])
  expect(() => edit(locked.id, { x: 1 })).toThrow('已锁定或未选中')
  for (const [key, value] of Object.entries({ width: 0, rotation: 361, fontSize: 2001, opacity: 1.1,
    borderWidth: -1, color: 'red', align: 'bottom' })) {
    expect(() => edit(subtitle.id, { [key]: value })).toThrow(key)
  }
  expect(title.text).toBe('原文')
})
