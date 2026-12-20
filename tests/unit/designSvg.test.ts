import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { exportDesignSvg, mergeDesignSvg, readDesignSvg } from '../../src/renderer/workbench/studio/designSvg'

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 10, alphabeticBaseline: -7, actualBoundingBoxDescent: 3 }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => { vi.restoreAllMocks() })

describe('Editable SVG drawings', () => {
  it('exports a fitted line as one editable text and keeps a returned move separate from the fit', async () => {
    const title = newLayer('text', { text: '来北馆听风', width: 48, height: 14, fontSize: 10, x: 75 })
    const board = { ...newDesign(), layers: [title] }
    const base = await exportDesignSvg(board)
    const drawing = strFromU8(unzipSync(base)['drawing.svg'])
    const element = new DOMParser().parseFromString(drawing, 'image/svg+xml').querySelector('text')!
    expect(element.children).toHaveLength(0)
    expect(element.getAttribute('textLength')).toBe('48')
    expect(element.getAttribute('lengthAdjust')).toBe('spacingAndGlyphs')
    element.setAttribute('x', '38')
    const moved = strToU8(new XMLSerializer().serializeToString(element.ownerDocument))
    expect((await mergeDesignSvg(board, base, moved)).layers).toEqual([{ ...title, x: 38 }])
  })

  it('reads ordinary vector objects without author markers, scripts or external fetches', () => {
    const { board, issues } = readDesignSvg(strToU8(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="5 10 410 300">
      <g id="logo" opacity=".8"><circle cx="15" cy="20" r="10" fill="#a45"/>
      <rect x="25" y="40" width="200" height="50" fill="#abcdef"/></g>
      <text x="30" y="65" font-size="20">第二组 &amp; 第三组</text>
      <image href="https://invalid.example/banner.png" width="30" height="40"/>
      <script>throw Error()</script>
    </svg>`))
    expect(board).toMatchObject({ width: 410, height: 300, transparent: true, layers: [
      { type: 'ellipse', x: 0, y: 0, group: 'logo', opacity: .8, color: '#aa4455' },
      { type: 'rectangle', x: 20, y: 30, group: 'logo', opacity: .8, width: 200, height: 50 },
      { type: 'text', text: '第二组 & 第三组', fontSize: 20, y: 35 },
    ] })
    expect(issues).toHaveLength(2)
  })

  it('applies individual external edits by layer while preserving local, locked and workbook fields', async () => {
    const board = newDesign()
    board.layers = [
      newLayer('text', { name: '地点', text: '小广场', group: 'a', x: 30 }),
      newLayer('text', { name: '场次', text: '上午场', group: 'a' }),
      newLayer('text', { name: '余量', text: '三位' }),
      newLayer('rectangle', { name: '底色', color: '#332211', locked: true }),
    ]
    const base = await exportDesignSvg(board), files = unzipSync(base)
    expect(Object.keys(files)).toEqual(['drawing.svg'])
    const drawing = strFromU8(files['drawing.svg'])
    const incoming = zipSync({ '图层/宣传单.svg': strToU8(drawing.replace('小广场', '南门')
      .replace('上午场', '下午场').replace('三位', '五位').replace('#332211', '#888888')) })
    const [place, time, count, bg] = board.layers
    const current = { ...board, layers: [bg, { ...place, x: 50 }, { ...time, text: '早场' }, count] }
    const result = await mergeDesignSvg(current, base, incoming, id => id === count.id)
    expect(result.changes).toEqual(['地点'])
    expect(result.issues).toHaveLength(3)
    expect(result.layers).toEqual([bg, { ...place, text: '南门', x: 50 }, { ...time, text: '早场' }, count])
    const other = { ...board, id: crypto.randomUUID() }
    await expect(mergeDesignSvg(other, base, incoming)).rejects.toThrow('无法确认')
  })
})
