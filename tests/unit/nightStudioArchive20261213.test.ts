import { expect, it } from 'vitest'
import { packDesign, unpackDesign } from '../../src/renderer/workbench/studio/designArchive'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

it('embeds repeated imports once while retaining independent layers and distinct images of the same size', async () => {
  const png = (base64: string) => new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' })
  const black = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const white = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vS8AAAAASUVORK5CYII='
  const board = newDesign()
  board.layers = [
    newLayer('image', { image: png(black), x: 10, source: { kind: 'agent-result', title: '原始插图' } }),
    newLayer('image', { image: png(black), x: 20, hidden: true, locked: true }),
    newLayer('image', { image: png(white), x: 30 }),
  ]
  const file = new Blob([await packDesign(board)])
  expect(JSON.parse(await file.text()).assets).toHaveLength(2)
  const { layers } = await unpackDesign(file)
  expect(layers.map(l => l.x)).toEqual([10, 20, 30])
  expect(layers[1]).toMatchObject({ hidden: true, locked: true })
  expect(layers[0].image).toBe(layers[1].image)
  expect(layers[0].source).toEqual({ kind: 'agent-result', title: '原始插图' })
  expect(layers[1].source).toBeUndefined()
  expect(layers[2].image).not.toBe(layers[0].image)
})
