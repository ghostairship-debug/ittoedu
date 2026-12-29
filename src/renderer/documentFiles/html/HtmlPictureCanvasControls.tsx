import { useEffect, useRef } from 'react'
import { ArrowDown, ArrowUp, Bold, Brush, Circle, Eraser, Eye, EyeOff, Hand, Layers, MousePointer2, MoveUpRight, PenLine, Pipette, Square, SquareDashed, Trash2, Type } from 'lucide-react'
import type { PictureLayer, PictureLayers } from '../../../shared/html/pictureLayers'
import { ImageNumber } from '../../editing/image/ImageEditPanel'
import { StudioPopover } from '../../workbench/studio/StudioToolbar'
import { FitRow } from '../../ui/FitRow'
import { drawingNames } from '../media/pictureDrawing'

export const pictureTools = [
  ['pick', '选择图层', MousePointer2], ['pan', '平移', Hand],
  ['region', '框选', SquareDashed], ['brush', '涂抹选区', Brush], ['erase', '擦除选区', Eraser],
  ['ink', '画笔', PenLine], ['text', '文字标注', Type], ['rect', '矩形标注', Square],
  ['ellipse', '椭圆标注', Circle], ['arrow', '箭头标注', MoveUpRight], ['sample', '吸管取色', Pipette],
] as const
export type PictureTool = typeof pictureTools[number][0]
export function pictureMaskTool(tool: PictureTool) {
  return tool === 'region' || tool === 'brush' || tool === 'erase'
}

export function PictureLayerList({ board, selected, choose, change, disabled }: {
  board: PictureLayers; selected?: string; disabled: boolean
  choose(id: string): void; change(items: PictureLayer[]): void
}) {
  const items = board.items
  const reorder = (index: number, delta: number) => {
    const next = [...items]
    next.splice(index + delta, 0, ...next.splice(index, 1))
    change(next)
  }
  return <StudioPopover label="图层" className="html-picture-layer-list" button={<><Layers size={15} />图层 {items.length}</>}>
    {items.length === 0 && <p>添加文字、图形或画笔后，可在这里调整顺序与可见性。</p>}
    {[...items].reverse().map((layer, offset) => {
      const index = items.length - 1 - offset
      const label = layer.text?.trim() || drawingNames[layer.kind] + ' ' + (index + 1)
      return <div key={layer.id} data-active={selected === layer.id} role="group" aria-label={'图层 ' + label}>
        <button type="button" disabled={disabled} aria-label={(layer.hidden ? '显示' : '隐藏') + label}
          onClick={e => { e.stopPropagation(); change(items.map(item => item.id === layer.id ? { ...item, hidden: !item.hidden } : item)) }}>
          {layer.hidden ? <EyeOff size={14} /> : <Eye size={14} />}</button>
        <button type="button" title={label} onClick={() => choose(layer.id)}>{label}</button>
        <button type="button" title="上移一层" disabled={disabled || index === items.length - 1}
          onClick={e => { e.stopPropagation(); reorder(index, 1) }}><ArrowUp size={14} /></button>
        <button type="button" title="下移一层" disabled={disabled || index === 0}
          onClick={e => { e.stopPropagation(); reorder(index, -1) }}><ArrowDown size={14} /></button>
        <button type="button" title="删除图层" disabled={disabled}
          onClick={e => { e.stopPropagation(); change(items.filter(item => item.id !== layer.id)) }}><Trash2 size={14} /></button>
      </div>
    })}
    <small>底图始终保留</small>
  </StudioPopover>
}

function LayerText({ value, save }: { value: string; save(text: string): void }) {
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (area.current) area.current.value = value }, [value])
  useEffect(() => {
    area.current?.focus({ preventScroll: true })
    area.current?.select()
  }, [])
  return <textarea ref={area} aria-label="标注文字" defaultValue={value} rows={1}
    onBlur={e => { if (e.target.value !== value && e.target.value.trim()) save(e.target.value); else e.target.value = value }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing) return
      if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.value = value; e.currentTarget.blur() }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur() }
    }} />
}

export function LayerControls({ layer, size, change, remove, disabled }: {
  layer: PictureLayer; size: number; disabled: boolean; change(patch: Partial<PictureLayer>): void; remove(): void
}) {
  return <FitRow className="document-toolbar html-picture-row" role="toolbar" aria-label="标注属性">
    <fieldset disabled={disabled} style={{ display: 'contents' }}>
      <input type="color" aria-label="标注颜色" value={layer.color} onChange={e => change({ color: e.target.value })} />
      {layer.kind === 'text' ? <>
        <LayerText key={layer.id} value={layer.text ?? ''} save={text => change({ text })} />
        <ImageNumber label="字号" min={1} max={size} value={size * (layer.fontSize ?? .055)}
          onCommit={value => change({ fontSize: value / size })} />
        <button type="button" aria-label="加粗" aria-pressed={!!layer.bold} onClick={() => change({ bold: !layer.bold })}><Bold size={15} /></button>
      </> : <>
        <ImageNumber label="线宽" min={.5} max={Math.max(1, size / 2)} value={size * layer.strokeWidth}
          onCommit={value => change({ strokeWidth: value / size })} />
        {(layer.kind === 'rect' || layer.kind === 'ellipse') && <label><input type="checkbox" checked={!!layer.fill}
          onChange={e => change({ fill: e.target.checked })} />填充</label>}
      </>}
      <ImageNumber label="不透明度（%）" min={0} max={100} value={100 * layer.opacity}
        onCommit={value => change({ opacity: value / 100 })} />
      <button type="button" title="删除标注" onClick={remove}><Trash2 size={15} /></button>
    </fieldset>
  </FitRow>
}
