import { blendNames, designArchiveLimit, designArchiveTooLarge, layerKinds, readDesignArchive, type PackedDesignLayer } from './designArchive'
import type { WorkspaceCourseDiff } from './workspaceCourseDiff'
import { changeList, compareOrder, excerpt, type RecordChange } from './workspaceDiffRows'

export function designSource(bytes: Uint8Array) {
  if (bytes.byteLength > designArchiveLimit) throw new Error(designArchiveTooLarge)
  const { board, assets } = readDesignArchive(new TextDecoder().decode(bytes))
  const layers = new Map(board.layers.map(layer => [layer.id, layer]))
  const names = new Map<string, string>(), counts = new Map<string, number>()
  for (const layer of board.layers) {
    const name = layer.name || layerKinds[layer.type]
    const count = (counts.get(name) ?? 0) + 1
    names.set(layer.id, count === 1 ? name : name + '（' + count + '）')
    counts.set(name, count)
  }
  return { board, names, layers, assets }
}

export function designChanges(before: Uint8Array, after: Uint8Array, label: string, record: RecordChange) {
  const a = designSource(before), b = designSource(after)
  if (a.board.id !== b.board.id) {
    record(label, '更换画板', a.board.name + '（原画板）', b.board.name + '（另一份画板）')
    return
  }
  const size = (item: { width: number; height: number }) => item.width + ' × ' + item.height
  const bg = (board: typeof a.board) => board.transparent ? '透明' : board.background.toLowerCase()
  record(label, '画板名称', a.board.name, b.board.name)
  record(label, '画板尺寸', size(a.board), size(b.board))
  record(label, '画板背景', bg(a.board), bg(b.board))
  compareOrder([...a.layers.keys()], [...b.layers.keys()], a.names, label, '图层顺序（从下到上）', record)
  for (const id of new Set([...a.layers.keys(), ...b.layers.keys()])) {
    const old = a.layers.get(id), item = b.layers.get(id)
    const title = label + ' · ' + (b.names.get(id) ?? a.names.get(id))
    if (!old || !item) {
      const summary = (l: PackedDesignLayer) => l.type === 'text' ? '文字 · ' + l.text : layerKinds[l.type]
      record(title, old ? '移除图层' : '新增图层', old ? summary(old) : '—', item ? summary(item) : '—')
      continue
    }
    const field = (name: string, read: (layer: PackedDesignLayer) => string) => record(title, name, read(old), read(item))
    field('图层名称', l => l.name)
    field('位置', l => '横 ' + l.x + '，纵 ' + l.y)
    field('尺寸', size)
    field('旋转', l => l.rotation + '°')
    field('翻转', l => [l.flip && '水平', l.flipY && '垂直'].filter(Boolean).join('、') || '无')
    field('显示', l => l.hidden ? '隐藏' : '显示')
    field('锁定', l => l.locked ? '锁定' : '可编辑')
    if (old.group !== item.group) record(title, '编组', old.group ? '已编组' : '未编组',
      item.group ? (old.group ? '移至另一组' : '已编组') : '未编组')
    field('不透明度', l => Math.round(l.opacity * 10000) / 100 + '%')
    field('混合模式', l => blendNames[l.blend ?? 'source-over'])
    if (old.type !== item.type) {
      field('图层类型', l => layerKinds[l.type])
      continue
    }
    if (item.type !== 'image') field('颜色', l => l.color.toLowerCase())
    if (item.type === 'text') {
      if (old.text !== item.text) {
        const [left, right] = excerpt(old.text, item.text)
        record(title, '图层文字', left, right)
      }
      field('文字样式', l => [l.fontSize + ' px', l.bold ? '加粗' : '常规', { left: '左对齐', center: '居中', right: '右对齐' }[l.align]].join(' · '))
    } else {
      field('描边', l => l.borderWidth ? (l.border ?? '#182e30').toLowerCase() + ' · ' + l.borderWidth + ' px' : '无')
      if (item.type !== 'ellipse') field('圆角', l => l.radius + ' px')
      if (item.type === 'image') {
        // Image slots are repacked in layer order, so a slot number alone is not an image identity.
        if (a.assets[old.image!] !== b.assets[item.image!]) record(title, '图层图片', '原图', '已换图')
        field('图片适配', l => ({ contain: '完整显示', cover: '裁切填满', fill: '拉伸' })[l.fit])
      } else field('渐变', l => l.gradient ? l.gradient.toLowerCase() + ' · ' + (l.gradientAngle ?? 45) + '°' : '无')
    }
  }
}

export function compareWorkspaceDesigns(before: Uint8Array, after: Uint8Array): WorkspaceCourseDiff {
  const { result, record } = changeList()
  designChanges(before, after, '设计画板', record)
  return result
}
