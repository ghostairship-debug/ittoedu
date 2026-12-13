import { Hand, Maximize2, Minus, MousePointer2, Plus } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { EDITOR_PAGE_INSETS } from '../../../shared/pageFrame'
import { useCourseNavigationToolbarSlot } from '../../documents/CourseEditorChromeContext'
import './canvasView.css'

const inlineInsets = { ...EDITOR_PAGE_INSETS, top: 12, bottom: 12 }

/** Move the controls and release their space in one render, keeping the canvas mounted. */
export function useCanvasViewBar() {
  const slot = useCourseNavigationToolbarSlot()
  const target = slot?.inlineView && slot.target
  return {
    insets: target ? inlineInsets : EDITOR_PAGE_INSETS,
    render: (bar: ReactNode) => target ? createPortal(bar, target) : bar,
  }
}

/** A temporary editor tool. The surface still owns its camera, scale and gestures. */
export function useCanvasHand(surfaceId: string | null | undefined, editing: boolean, drawing = false) {
  const [hand, setHand] = useState(false)
  useEffect(() => { setHand(false) }, [surfaceId, editing])
  useEffect(() => { if (drawing) setHand(false) }, [drawing])
  useEffect(() => {
    if (!hand) return
    const release = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) setHand(false)
    }
    window.addEventListener('keydown', release)
    return () => window.removeEventListener('keydown', release)
  }, [hand])
  return { hand, setHand }
}

export function CanvasViewControls({ hand, drawing, setHand, zoom, changeZoom, reset, resetLabel = '适合窗口' }: {
  hand: boolean
  drawing?: boolean
  setHand(value: boolean): void
  zoom: number
  changeZoom(delta: number): void
  reset(): void
  resetLabel?: string
}) {
  return <div className="canvas-view-controls" role="group" aria-label="画布视图">
    <button type="button" aria-label="选择工具" title="选择工具 (Esc)" aria-pressed={!hand && !drawing}
      onClick={() => setHand(false)}><MousePointer2 size={16} /></button>
    <button type="button" aria-label="平移画布" title="拖动平移画布，按 Esc 返回选择工具" aria-pressed={hand}
      onClick={() => setHand(!hand)}><Hand size={16} /></button>
    <button type="button" aria-label="缩小画布" title="缩小画布" onClick={() => changeZoom(-0.1)}><Minus size={15} /></button>
    <output aria-label="画布缩放比例">{Math.round(zoom * 100)}%</output>
    <button type="button" aria-label="放大画布" title="放大画布" onClick={() => changeZoom(0.1)}><Plus size={15} /></button>
    <button type="button" aria-label={resetLabel} title={resetLabel} onClick={reset}><Maximize2 size={15} /></button>
  </div>
}
