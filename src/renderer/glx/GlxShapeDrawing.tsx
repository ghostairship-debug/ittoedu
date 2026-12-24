import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { drawShape, type Point, type ShapeName } from '../ui/svgShapes'
import { alignVertex } from '../ui/svgVertices'
import { surfaceLocalPoint, turn } from './glxSurfaceGeometry'

function targets(page: HTMLElement) {
  return Array.from(page.querySelectorAll<HTMLElement>('.glx-surface-block:not([hidden])')).flatMap(block => {
    const x = parseFloat(block.style.left), y = parseFloat(block.style.top)
    const w = parseFloat(block.style.width), h = parseFloat(block.style.height)
    const center = { x:x+w/2, y:y+h/2 }
    return [center, { x,y }, { x:x+w,y }, { x,y:y+h }, { x:x+w, y:y+h }, { x:center.x,y }, { x:center.x,y:y+h },
      { x,y:center.y }, { x:x+w, y:center.y }].map(p => turn(p,Number(block.dataset.rotation || 0),center))
  })
}

export function GlxShapeDrawing({ page, kind, cancel, place }: {
  page: HTMLElement; kind: ShapeName; cancel(): void
  place(point: Point, drawing?: ReturnType<typeof drawShape>): void
}) {
  const viewport = page.closest('.glx-surface-viewport')!
  const gesture = useRef<{ pointer:number; start:Point; targets?:Point[] }>(undefined)
  const [drawing, preview] = useState<ReturnType<typeof drawShape>>()
  const overlay = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { overlay.current?.focus({ preventScroll:true }) }, [])
  const zoom = () => Number(page.parentElement?.dataset.zoom || 1)
  function position(event: PointerEvent) {
    const local = surfaceLocalPoint(page,event)
    const point = { x:local.x*page.offsetWidth, y:local.y*page.offsetHeight }
    if (!event.shiftKey) return point
    const drag = gesture.current
    if (drag) drag.targets ??= [...targets(page),drag.start]
    return alignVertex(point,drag?.targets ?? targets(page),8/zoom())
  }
  function draw(event: PointerEvent, done: boolean) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    const { start } = drag, end = position(event)
    const drawing = Math.hypot(end.x-start.x,end.y-start.y)*zoom() >= 3 ? drawShape(kind,start,end) : undefined
    if (done) { gesture.current = undefined; place(start,drawing) }
    else preview(drawing)
  }
  return <>
    {createPortal(<div ref={overlay} tabIndex={-1} role="region" aria-label={'拖绘'+kind}
      style={{ position:'absolute',inset:0,zIndex:100,cursor:'crosshair',touchAction:'none',outline:'none' }}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); cancel() } }}
      onContextMenu={event => { event.preventDefault(); cancel() }}
      onPointerDown={event => {
        if (gesture.current || event.button !== 0) return
        gesture.current = { pointer:event.pointerId,start:position(event) }
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={event => draw(event,false)} onPointerUp={event => draw(event,true)}
      onLostPointerCapture={event => { if (gesture.current?.pointer === event.pointerId) cancel() }}>
      <button type="button" style={{position:'absolute',top:12,left:'50%',transform:'translateX(-50%)',whiteSpace:'nowrap',
        border:0,borderRadius:7,padding:'8px 12px',background:'#174842',color:'white',cursor:'pointer'}}
        onPointerDown={e => e.stopPropagation()} onClick={cancel}>拖绘{kind} · 按住 Shift 对齐 · 取消 (Esc)</button>
    </div>,viewport)}
    {drawing && createPortal(<img alt="" src={'data:image/svg+xml,'+encodeURIComponent(drawing.source)}
      style={{ position:'absolute',zIndex:2147483647,pointerEvents:'none',left:drawing.frame.x,top:drawing.frame.y,
        width:drawing.frame.w,height:drawing.frame.h }} />,page)}
  </>
}
