import { useEffect, useState } from 'react'
import { Expand as ExpandIcon, Grid2X2, Palette, Scaling, SlidersHorizontal } from 'lucide-react'
import type { MediaFileOperation } from '../../../shared/workbench/mediaFiles'
import { FitRow } from '../../ui/FitRow'
import { StudioPopover } from '../../workbench/studio/StudioToolbar'
import { Adjustments, Expand, Resample, useRecolorControls } from './ImageTools'
import '../documentCanvas.css'
import './HtmlPixelTools.css'

type Props = {
  width: number
  height: number
  sample: string
  disabled: boolean
  hasMask: boolean
  apply(operation: MediaFileOperation, local: boolean): void
}

/** Coordinates and mask coverage belong to the canvas. The controls only
 * collect parameters for the native bitmap editor. */
export function HtmlPixelTools({ width, height, sample, disabled, hasMask, apply }: Props) {
  const [from, setFrom] = useState(sample)
  const [block, setBlock] = useState(16)
  const [whole, setWhole] = useState(false)
  useEffect(() => setFrom(sample), [sample])
  useEffect(() => setWhole(false), [hasMask])
  const size = { width, height }
  const selected = (op: MediaFileOperation) => apply(op, hasMask && !whole)
  const canvas = (op: MediaFileOperation) => apply(op, false)
  const recolor = useRecolorControls({ from, setFrom, apply: selected, disabled, hint: '可先用吸管在底图上取色。' })
  const scope = hasMask
    ? <label>作用范围<select aria-label="作用范围" value={whole ? 'all' : 'local'} onChange={e => setWhole(e.target.value === 'all')}>
      <option value="local">仅选区</option><option value="all">整张底图</option>
    </select></label> : <span>未选区时调整整张底图</span>
  const menu = { disabled, className: 'html-pixel-tool' }
  return <FitRow outerClassName="document-toolbar-shell" className="document-toolbar html-pixel-tools" role="toolbar" aria-label="底图像素工具">
    <StudioPopover {...menu} label="调色" button={<><SlidersHorizontal size={14} />调色</>}>
      {scope}
      <Adjustments apply={selected} disabled={disabled} />
    </StudioPopover>
    <StudioPopover {...menu} label="换色" button={<><Palette size={14} />换色</>}>
      {scope}
      {recolor}
    </StudioPopover>
    <StudioPopover {...menu} label="马赛克" button={<><Grid2X2 size={14} />马赛克</>}>
      <label>色块<input aria-label="马赛克色块" type="range" min={2} max={160} value={block}
        onChange={e => setBlock(e.target.valueAsNumber)} /><output>{block}px</output></label>
      <span>{hasMask ? '仅在选区内应用' : '请先框选或涂抹需要打码的区域。'}</span>
      <button type="button" disabled={disabled || !hasMask} onClick={() => {
        // The canvas replaces this extent with the current mask before applying.
        apply({ type: 'image.mosaic-region', block, rectangles: [{ x: 0, y: 0, width: 1, height: 1 }] }, true)
      }}>应用马赛克</button>
    </StudioPopover>
    <span className="document-toolbar__divider" />
    <StudioPopover {...menu} label="扩边" button={<><ExpandIcon size={14} />扩边</>}>
      <Expand size={size} disabled={disabled} apply={canvas} />
    </StudioPopover>
    <StudioPopover {...menu} label="重采样" button={<><Scaling size={14} />重采样</>}>
      <Resample key={width + 'x' + height} size={size} disabled={disabled} apply={canvas} />
    </StudioPopover>
  </FitRow>
}
