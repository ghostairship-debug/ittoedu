import { expect, it } from 'vitest'
import { pictureLayerSvg, pictureLayersSchema, type PictureLayer } from '../../src/shared/html/pictureLayers'
import { expandDrawing, sourceKind, strokeLayer } from '../../src/renderer/documentFiles/media/pictureDrawing'

const size = { width: 600, height: 300 }
const layer: PictureLayer = { id: 'note', kind: 'arrow', x: 0, y: 0, width: 0, height: 0,
  color: '#234567', opacity: .85, strokeWidth: .02 }

it('反向箭头与纵向画笔保存局部路径，移动后仍可单独缩放', () => {
  const arrow = strokeLayer(layer, [{ x: 300, y: 120 }, { x: 60, y: 30 }], size)
  expect(arrow.points).toEqual([{ x: 1, y: 1 }, { x: 0, y: 0 }])
  expect(pictureLayerSvg({ ...arrow, x: .25, width: .25 }, 600, 300)).toContain('M300 120L150 30')
  const path = strokeLayer({ ...layer, kind: 'ink' }, [{ x: 100, y: 30 }, { x: 100, y: 60 }], size)
  expect(path.points).toEqual([{ x: 0, y: 0 }, { x: 0, y: 1 }])
  expect(pictureLayerSvg({ ...path, hidden: true }, 600, 300)).toBe('')
})

it('非对称扩边保留各层相对底图的位置、实际字号和笔画宽度，返回新图中的原始区域', () => {
  const text = { ...layer, kind: 'text' as const, text: '图注', bold: true, fontSize: .08,
    x: .1, y: .2, width: .4, height: .1 }
  const { board, expansion } = expandDrawing({ ...size, items: [text] }, {
    type: 'image.expand', top: 90, bottom: 10, left: 200, right: 0, color: '#ffffff', fill: 'mirror',
  })
  const reopened = pictureLayersSchema.parse(JSON.parse(JSON.stringify(board)))
  expect(expansion).toEqual({ top: .225, bottom: .025, left: .25, right: 0 })
  const item = reopened.items[0]!
  expect(item.x * reopened.width).toBeCloseTo(260)
  expect(item.y * reopened.height).toBeCloseTo(150)
  expect(item.fontSize! * reopened.height).toBeCloseTo(24)
  expect(item.strokeWidth * reopened.height).toBeCloseTo(6)
  expect(item.text).toBe('图注')
})

it('SVG 和动画保持原始格式，手动像素操作只提供给静态位图', async () => {
  expect(await sourceKind('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E')).toBe('SVG')
  expect(await sourceKind('data:image/gif;base64,R0lGODlh')).toBe('动画')
  expect(await sourceKind('data:image/jpeg;base64,/9j/')).toBe('位图')
})
