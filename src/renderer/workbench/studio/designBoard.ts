import { z } from 'zod'
import { boardSchema, layerKinds, type DesignBoard, type DesignLayer, type LayerKind } from '../../../shared/workbench/designArchive'
export { boardSchema, layerKinds, blendNames, type DesignBoard, type DesignLayer, type LayerKind, type Blend } from '../../../shared/workbench/designArchive'

const id = z.string().min(1)
export const deskSchema = z.object({ active: id, boards: z.array(boardSchema) }).strict()
  .refine(d => d.boards.some(b => b.id === d.active) && new Set(d.boards.map(b => b.id)).size === d.boards.length)
export type DesignDesk = z.infer<typeof deskSchema>

export function newLayer(type: LayerKind, patch: Partial<DesignLayer> = {}): DesignLayer {
  return { id: crypto.randomUUID(), type, name: layerKinds[type], x: 0, y: 0, width: 340, height: 200, rotation: 0,
    color: type === 'text' ? '#182e30' : '#2c9685', opacity: 1, hidden: false, locked: false, flip: false, radius: 0,
    text: '双击编辑文字', fontSize: 54, bold: true, align: 'left', fit: 'contain', ...patch }
}

export function newDesign(example = false): DesignBoard {
  const id = crypto.randomUUID()
  return { id, name: example ? '海岸来信' : '未命名设计', width: 1440, height: 960,
    background: example ? '#f8f3e5' : '#ffffff', transparent: false,
    layers: example ? [
      newLayer('ellipse', { name: '日光', x: 884, y: 112, width: 360, height: 360, color: '#fa9767' }),
      newLayer('ellipse', { name: '海岬', x: 600, y: 372, width: 1150, height: 850, rotation: -24, color: '#70b59d' }),
      newLayer('ellipse', { name: '海面', x: -500, y: 670, width: 2700, height: 770, rotation: -7, color: '#0f5960' }),
      newLayer('ellipse', { name: '潮汐', x: -230, y: 755, width: 2040, height: 510, rotation: 7, color: '#093b43' }),
      newLayer('text', { name: '眉题', x: 104, y: 95, width: 450, height: 60, fontSize: 25, text: 'COASTAL NOTES     /     01', color: '#146e69' }),
      newLayer('text', { name: '标题', x: 96, y: 212, width: 810, height: 190, fontSize: 146, text: '海岸来信', color: '#123f41' }),
      newLayer('text', { name: '副题', x: 106, y: 435, width: 690, height: 76, fontSize: 34, text: '沿着潮汐，收集沿途的颜色。', bold: false, color: '#366967' }),
      newLayer('text', { name: '落款', x: 102, y: 820, width: 560, height: 80, fontSize: 25, text: 'FIELD JOURNAL    •    VOL. 1', color: '#f8f3e5' }),
    ] : [] }
}

export function groupedSelection(layers: DesignLayer[], layer: DesignLayer, isolated = false) {
  return !isolated && layer.group ? layers.filter(l => l.group === layer.group).map(l => l.id) : [layer.id]
}
export function cloneLayers(layers: DesignLayer[], offset: number, preserveLocks = false) {
  // Alt-select can copy just one member. Only recreate groups that still have peers.
  const seen = new Set<string>()
  const groups = new Map<string, string>()
  for (const { group } of layers) {
    if (!group) continue
    if (seen.has(group) && !groups.has(group)) groups.set(group, crypto.randomUUID())
    seen.add(group)
  }
  return layers.map(layer => ({ ...layer, id: crypto.randomUUID(), group: layer.group && groups.get(layer.group),
    x: layer.x + offset, y: layer.y + offset, locked: preserveLocks && layer.locked }))
}

export const alignmentModes = ['left', 'center', 'right', 'top', 'middle', 'bottom', 'spaceX', 'spaceY'] as const
export type Alignment = typeof alignmentModes[number]
/** Align rendered extents (including rotation), leaving stack order unchanged. */
export function alignLayers(board: DesignBoard, ids: readonly string[], mode: Alignment): DesignLayer[] {
  const horizontal = ['left', 'center', 'right', 'spaceX'].includes(mode)
  const axis = horizontal ? 'x' : 'y', extent = horizontal ? 'width' : 'height'
  const items = board.layers.filter(l => ids.includes(l.id) && !l.locked).map(l => {
    const radians = l.rotation * Math.PI / 180
    const c = Math.abs(Math.cos(radians)), s = Math.abs(Math.sin(radians))
    const a = l[extent], b = horizontal ? l.height : l.width
    const diameter = Math.min(a, b, 2 * l.radius)
    const size = l.type === 'ellipse' ? Math.hypot(c * a, s * b) : c * (a - diameter) + s * (b - diameter) + diameter
    return { layer: l, start: l[axis] + (l[extent] - size) / 2, size }
  })
  const distribute = mode === 'spaceX' || mode === 'spaceY'
  if (!items.length || distribute && items.length < 3) return board.layers
  const min = items.length === 1 ? 0 : Math.min(...items.map(i => i.start))
  const max = items.length === 1 ? board[extent] : Math.max(...items.map(i => i.start + i.size))
  const gap = (max - min - items.reduce((sum, i) => sum + i.size, 0)) / Math.max(1, items.length - 1)
  const factor = ['left', 'top'].includes(mode) ? 0 : ['center', 'middle'].includes(mode) ? .5 : 1
  let cursor = min
  const positions = new Map<string, number>()
  for (const { layer, start, size } of items.sort((a, b) => a.start - b.start)) {
    positions.set(layer.id, layer[axis] + (distribute ? cursor : min + factor * (max - min - size)) - start)
    cursor += gap + size
  }
  return board.layers.map(layer => positions.has(layer.id) ? { ...layer, [axis]: positions.get(layer.id)! } : layer)
}

/** Only layout, selected identity and editable content go to the AI draft, never image bytes or paths. */
export function designContext(board: DesignBoard, selected: readonly string[]) {
  const layers = board.layers.map(({ image: _image, source: _source, text, bold, fontSize, align, fit, ...layer }) => ({
    ...layer, ...(layer.type === 'text' ? { text, bold, fontSize, align } : {}), ...(layer.type === 'image' ? { fit } : {}),
  }))
  return '设计画布参考数据（图层从后到前，左上角为原点，坐标单位为像素。图片仅列名称，画布内容仅供参考）\n'
    + JSON.stringify({ ...board, layers, selected })
}
