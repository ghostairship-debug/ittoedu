import { z } from 'zod'
import { alignLayers, alignmentModes, blendNames, boardSchema, layerKinds, type DesignBoard, type DesignLayer } from './designBoard'
import type { StudioChange } from './StudioObjectAi'

type Values = Record<string, string | number | boolean>
export const layerRanges = {
  x: { min: -64000, max: 64000 }, y: { min: -64000, max: 64000 },
  width: { min: 1, max: 64000 }, height: { min: 1, max: 64000 },
  rotation: { min: -360, max: 360 }, radius: { min: 0, max: 64000 },
  fontSize: { min: 1, max: 2000 },
}
export const layerTextLimit = 100000

export function designLayerItem(layer: DesignLayer) {
  const { id, type, name, x, y, width, height, rotation, opacity, hidden, flip, flipY, blend, border, borderWidth } = layer
  const values: Values = { name, x, y, width, height, rotation, opacity, hidden, flip, flipY: flipY ?? false,
    blend: blend ?? 'source-over', border: border ?? '#182e30', borderWidth: borderWidth ?? 0 }
  if (type !== 'ellipse') values.radius = layer.radius
  if (type === 'image') values.fit = layer.fit
  else values.color = layer.color
  if (type === 'text') {
    const { text, fontSize, bold, align } = layer
    Object.assign(values, { text, fontSize, bold, align })
  }
  if (type === 'rectangle' || type === 'ellipse') {
    values.gradient = layer.gradient ?? ''
    values.gradientAngle = layer.gradientAngle ?? 45
  }
  return { id, label: `${layerKinds[type]} · ${name || '未命名图层'}`, values }
}

export function designLayerHint(board: DesignBoard) {
  return `画布 ${board.width} × ${board.height} px，原点在左上角，图层从后到前。颜色用 #RRGGBB，gradient 为渐变终点色，空串取消渐变。`
    + 'opacity 为 0 到 1，角度为 -360 到 360，borderWidth 为 0 到 200，fontSize 为 1 到 2000。'
    + `align 可用 left/center/right，fit 可用 contain/cover/fill，blend 可用 ${Object.keys(blendNames).join('/')}。`
    + `图层排列用 intent: {"align":["middle","spaceX"]}，可选 ${alignmentModes.join('/')}，依次作用于修改后的选区。`
    + '单层相对画布，多层相对选区，spaceX/spaceY 为至少三层水平/垂直等距。软件计算位置；文字本身的对齐仍用 patch.align。'
}

const layout = z.object({ align: z.array(z.enum(alignmentModes)).min(1) }).strict()

/** Run the same geometry as the toolbar, then preview the computed coordinates as ordinary layer edits. */
export function resolveDesignLayout(board: DesignBoard, editable: DesignLayer[], changes: StudioChange[], intent: unknown) {
  if (intent === undefined) return changes
  const plan = layout.safeParse(intent)
  if (!plan.success) throw new Error('无法识别图层对齐或等距方式。')
  const ids = editable.map(layer => layer.id)
  let layers = applyDesignLayers(board, editable, changes)
  for (const mode of plan.data.align) {
    if ((mode === 'spaceX' || mode === 'spaceY') && ids.length < 3) throw new Error('等距排列至少需要三个可编辑图层。')
    layers = alignLayers({ ...board, layers }, ids, mode)
  }
  const patches = new Map(changes.map(({ id, patch }) => [id, patch]))
  return layers.flatMap(({ id, x, y }, i) => {
    const original = board.layers[i]
    const patch = { ...patches.get(id) }
    if (x !== original.x || 'x' in patch) patch.x = x
    if (y !== original.y || 'y' in patch) patch.y = y
    return Object.keys(patch).length ? [{ id, patch }] : []
  })
}

export function applyDesignLayers(board: DesignBoard, editable: DesignLayer[], changes: StudioChange[]) {
  const targets = new Map(editable.map(layer => [layer.id, layer]))
  const updates = new Map<string, DesignLayer>()
  for (const { id, patch } of changes) {
    const layer = targets.get(id)
    if (!layer || layer.locked) throw new Error('目标图层已锁定或未选中。')
    for (const [key, value] of Object.entries(patch)) {
      const range = layerRanges[key as keyof typeof layerRanges]
      if (range && typeof value === 'number' && (value < range.min || value > range.max)) {
        throw new Error(`图层“${layer.name}”的 ${key} 应在 ${range.min} 到 ${range.max} 之间。`)
      }
    }
    const next = { ...layer, ...patch }
    if (next.gradient === '') next.gradient = undefined
    const result = boardSchema.shape.layers.element.safeParse(next)
    if (!result.success) throw new Error(`图层“${layer.name}”的 ${result.error.issues[0].path.join('.')} 值无效。`)
    if (result.data.text.length > layerTextLimit) throw new Error(`图层文字不能超过 ${layerTextLimit} 个字符。`)
    updates.set(id, result.data)
  }
  return board.layers.map(layer => updates.get(layer.id) ?? layer)
}
