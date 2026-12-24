import type { ProjectData } from '../../core/v2/guolingProject'

type Camera = ProjectData['canvas']['cameras'][number]
type Rect = NonNullable<Camera['viewport']>
type Block = ProjectData['canvas']['blocks'][number]
export type LensSource = Pick<Block,'frame'|'fit'|'sourceWidth'|'sourceHeight'|'rotation'|'webView'>

export function lensSource(block?: Block): LensSource | undefined {
  if (!block) return
  const {frame,fit,sourceWidth,sourceHeight,rotation,webView} = block
  return {frame,fit,sourceWidth,sourceHeight,rotation,webView}
}

/** Transform the local HTML box into the original page's coordinates,
 * including document scaling and rotation around the placement centre. */
export function webLens(rect: Rect, factor: number, source?: LensSource) {
  const frame = source?.frame
  const view = source?.webView, zoom = view?.zoom ?? 1
  const sx = zoom * (source?.fit === 'scale' && source.sourceWidth ? source.frame.w / source.sourceWidth : 1)
  const sy = zoom * (source?.fit === 'scale' && source.sourceHeight ? source.frame.h / source.sourceHeight : 1)
  const ax = (frame?.w ?? 0)/2, ay = (frame?.h ?? 0)/2
  const dx = (rect.x+rect.w/2)*sx-ax - (view ? (zoom-1)*ax*2*view.x : 0)
  const dy = (rect.y+rect.h/2)*sy-ay - (view ? (zoom-1)*ay*2*view.y : 0)
  const angle = (source?.rotation ?? 0)*Math.PI/180
  const c = Math.cos(angle), s = Math.sin(angle)
  const w = (Math.abs(c)*rect.w*sx + Math.abs(s)*rect.h*sy)*factor
  const h = (Math.abs(s)*rect.w*sx + Math.abs(c)*rect.h*sy)*factor
  return { x:(frame?.x ?? 0)+ax+dx*c-dy*s-w/2, y:(frame?.y ?? 0)+ay+dx*s+dy*c-h/2, w, h }
}

// Mounted only for a selected web close-up. No scrolling, clicking or
// guessing another element when a key disappears or becomes ambiguous.
export function watchLens(doc: Document, selector: string, emit: (rect: Rect | null) => void) {
  const win = doc.defaultView!
  let target: Element | undefined, token = 0
  let last: Rect | null = null
  function queue() { if (!token) token = win.requestAnimationFrame(measure) }
  const size = new ResizeObserver(queue)
  function measure() {
    token = 0
    let matches
    try { matches = doc.querySelectorAll(selector) } catch { return }
    const node = matches.length === 1 ? matches[0] : undefined
    if (target !== node) {
      size.disconnect()
      if (node) size.observe(node)
      target = node
    }
    const box = node?.getBoundingClientRect()
    const rect = box?.width && box.height ? {x:box.x,y:box.y,w:box.width,h:box.height} : null
    if (rect?.x === last?.x && rect?.y === last?.y && rect?.w === last?.w && rect?.h === last?.h) return
    last = rect
    emit(rect)
  }
  const changes = new MutationObserver(queue)
  changes.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,characterData:true})
  win.addEventListener('scroll',queue,true)
  win.addEventListener('resize',queue)
  doc.addEventListener('transitionend',queue,true)
  doc.addEventListener('animationend',queue,true)
  measure()
  return () => {
    if (token) win.cancelAnimationFrame(token)
    size.disconnect()
    changes.disconnect()
    win.removeEventListener('scroll',queue,true)
    win.removeEventListener('resize',queue)
    doc.removeEventListener('transitionend',queue,true)
    doc.removeEventListener('animationend',queue,true)
  }
}

export function visibleAtZoom(band: Block['zoomBand'], scale: number) {
  return !band || (band.side === 'near' ? scale >= band.at : scale < band.at)
}
