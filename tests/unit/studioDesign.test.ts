import { describe, expect, it, vi } from 'vitest'
import { alignLayers, cloneLayers, designContext, deskSchema, groupedSelection, newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { renderDesign } from '../../src/renderer/workbench/studio/designRender'

describe('Studio design board', () => {
  it('validates persisted boards, unique layer IDs, image sources, selection and finite dimensions', () => {
    const board = newDesign(true)
    const valid = { active: board.id, boards: [board] }
    expect(deskSchema.parse(valid)).toEqual(valid)
    expect(deskSchema.safeParse({ ...valid, active: 'absent' }).success).toBe(false)
    for (const patch of [
      { width: 0 }, { height: Infinity }, { layers: [newLayer('image')] },
      { layers: [board.layers[0], board.layers[0]] }, { layers: [newLayer('text', { x: NaN })] },
    ]) expect(deskSchema.safeParse({ ...valid, boards: [{ ...board, ...patch }] }).success).toBe(false)
  })

  it('copies groups without cross-linking and retains immutable blob data', () => {
    const source = new Blob(['pixels'], { type: 'image/png' })
    const layers = [newLayer('image', { image: source, group: 'a', locked: true }), newLayer('text', { group: 'a' }), newLayer('ellipse')]
    const copies = cloneLayers(layers, 21)
    const all = [...layers, ...copies]
    expect(copies[0].image).toBe(source)
    expect(copies[0].locked).toBe(false)
    expect(cloneLayers(layers, 0, true)[0].locked).toBe(true)
    expect(copies[0].x).toBe(21)
    expect(groupedSelection(all, copies[0])).toEqual(copies.slice(0, 2).map(l => l.id))
    expect(groupedSelection(all, copies[1], true)).toEqual([copies[1].id])
    expect(groupedSelection(all, layers[2])).toEqual([layers[2].id])
  })

  it('aligns rotated extents to the board and distributes unlocked layers without changing stack order', () => {
    const rotated = newLayer('rectangle', { x: 220, width: 20, height: 100, rotation: 90 })
    const left = newLayer('text', { x: 0, width: 30 })
    const middle = newLayer('image', { x: 110, width: 50, image: new Blob(['image']) })
    const locked = newLayer('text', { x: 880, locked: true })
    const board = { ...newDesign(), layers: [rotated, left, middle, locked] }
    const ids = board.layers.map(l => l.id)
    expect(alignLayers(board, [rotated.id], 'left')[0].x).toBeCloseTo(40)
    expect(alignLayers(board, [rotated.id], 'right')[0].x).toBeCloseTo(board.width - 60)
    const spaced = alignLayers(board, ids, 'spaceX')
    expect(spaced.map(l => l.id)).toEqual(ids)
    expect(spaced[2].x).toBeCloseTo(80)
    expect(spaced[3]).toBe(locked)
    expect(board.layers[2].x).toBe(110)
    expect(alignLayers(board, [left.id, locked.id], 'spaceY')).toBe(board.layers)
  })

  it('includes exact selected layer coordinates and text in the AI draft without attaching image data', () => {
    const layers = [newLayer('image', { image: new Blob(['private bytes']), name: 'image.png', x: 1.25, fit: 'cover' }),
      newLayer('text', { text: '中文\nA' })]
    const draft = designContext({ ...newDesign(), layers }, [layers[0].id])
    const data = JSON.parse(draft.split('\n')[1])
    expect(data.layers[0]).not.toHaveProperty('image')
    expect(data.layers[0]).toMatchObject({ x: 1.25, name: 'image.png', fit: 'cover' })
    expect(data.layers[1].text).toEqual('中文\nA')
    expect(data.selected).toEqual([layers[0].id])
  })

  it('keeps CRLF, intentional blank lines and whole graphemes in preview and export, warning only for cropped text', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(),
      clip: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), fillText: vi.fn(),
      measureText: (text: string) => ({ width: [...text].length * 10, actualBoundingBoxDescent: 3 }) }
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
    const title = newLayer('text', { text: '秋天\r\n到啦\r\n\r\n好', width: 20, height: 47, fontSize: 10 })
    const icon = newLayer('text', { text: 'A👩🏽‍🚀e\u0301B', width: 20, height: 80, fontSize: 10 })
    const cut = newLayer('text', { text: '第一\n第二', width: 20, height: 20, fontSize: 10 })
    const board = { ...newDesign(), layers: [title, icon, cut, newLayer('text', { hidden: true, height: 1 })] }
    for (const scale of [.5, 1]) {
      ctx.fillText.mockClear()
      expect(renderDesign(canvas, board, new Map(), scale, scale === 1)).toEqual(new Map<string, string | number>([[icon.id, 'manual'], [cut.id, 25]]))
      expect(ctx.fillText.mock.calls.slice(0, 3)).toEqual([['秋天', 0, 6.5], ['到啦', 0, 19], ['好', 0, 44]])
      expect(ctx.fillText.mock.calls.slice(3).map(([text]) => text)).toEqual(['A', '👩🏽‍🚀', 'e\u0301', 'B', '第一', '第二'])
    }
  })

  it('fits a small single-line overhang in place and preserves existing wrap and height controls', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(),
      clip: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), fillText: vi.fn(),
      measureText: (text: string) => ({ width: text.length * 10, actualBoundingBoxDescent: 3 }) }
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
    const title = newLayer('text', { text: '来北馆听风', width: 48, height: 14, fontSize: 10, align: 'center' })
    const tall = newLayer('text', { ...title, id: 'tall', height: 30 })
    const long = newLayer('text', { ...title, id: 'long', text: '来北馆听风声' })
    const board = { ...newDesign(), layers: [title, tall, long] }
    for (const scale of [.5, 1]) {
      ctx.fillText.mockClear()
      expect(renderDesign(canvas, board, new Map(), scale, scale === 1)).toEqual(new Map([[long.id, 25]]))
      expect(ctx.fillText.mock.calls[0]).toEqual([title.text, 24, 6.5, 48])
      expect(ctx.fillText.mock.calls.slice(1).map(([text]) => text)).toEqual(['来北馆听', '风', '来北馆听', '风声'])
      expect(title).toMatchObject({ width: 48, height: 14, fontSize: 10 })
    }
  })

  it('renders the same clipped image fit and transforms during preview and export, and refuses missing images', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(),
      clip: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() }
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement
    const image = new Blob(['image'])
    const layers = [newLayer('image', { image, flip: true, width: 100, height: 100, fit: 'cover', rotation: 90 }), newLayer('text', { hidden: true })]
    const board = { ...newDesign(), transparent: true, layers }
    const loaded = { naturalWidth: 40, naturalHeight: 20 } as HTMLImageElement
    expect(() => renderDesign(canvas, board, new Map(), 1, true)).toThrow('图片')
    for (const scale of [0.5, 1]) {
      renderDesign(canvas, board, new Map([[image, loaded]]), scale, scale === 1)
      expect(canvas.width).toEqual(scale * board.width)
      expect(ctx.drawImage).toHaveBeenLastCalledWith(loaded, -50, 0, 200, 100)
    }
    expect(ctx.fillRect).not.toHaveBeenCalled()
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2)
    expect(ctx.scale).toHaveBeenCalledWith(-1, 1)
    expect(ctx.restore).toHaveBeenCalledTimes(3)
  })
})
