import { useRef, useState, type PointerEvent } from 'react'
import { RotateCw } from 'lucide-react'
import { previewGlxGeometry } from './glxGeometryPreview'
import type { HtmlSourceStructure } from '../../shared/html/htmlSourceStructure'
import type { FreeResizeHandle } from '../../shared/html/authorTransform'
import type { EditorHit } from './glxSourceEditing'
import { resizeHit, type InlineResize } from './glxResizeHit'
import './GlxResizeHandle.css'

interface Props {
  frame?: HTMLIFrameElement
  hit: EditorHit
  source: string
  tree: HtmlSourceStructure
  scale: number
  onCommit(next: string): void
  onError(message: string): void
}

type Handle = FreeResizeHandle | 'rotate'
const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'rotate']
const side = { nw: '左上', n: '上', ne: '右上', e: '右', se: '右下', s: '下', sw: '左下', w: '左' }

export function GlxResizeHandle({ frame, hit, tree, source, scale, onCommit, onError }: Props) {
  const start = useRef<{ id: number; x: number; y: number; handle: Handle } | null>(null)
  const [preview, setPreview] = useState<InlineResize>()
  const { rect, resize } = hit
  if (!resize || 'issue' in resize || !rect.width || !rect.height || hit.liveBox?.movable === false || ['body', 'html'].includes(hit.box.at(-1)!.name)) return null
  const pivot = resize
  const west = pivot.x > rect.x + rect.width * .75, north = pivot.y > rect.y + rect.height * .75
  const primary = (north ? 'n' : 's') + (west ? 'w' : 'e')
  const position = (handle: Handle) => ({
    x: rect.x + (handle === 'rotate' || handle.includes('e') ? rect.width : handle.includes('w') ? 0 : rect.width / 2),
    y: rect.y + (handle === 'rotate' ? 0 : handle.includes('s') ? rect.height : handle.includes('n') ? 0 : rect.height / 2),
  })
  const boxResize = (handle: Handle) => handle.length === 1 && pivot.size
  const dimension = (handle: Handle, delta: number): InlineResize => {
    const size = pivot.size!, horizontal = handle === 'e' || handle === 'w'
    const kind = horizontal ? 'width' : 'height', factor = horizontal ? size.sx : size.sy
    const value = Math.max(1, size[kind] + delta / factor)
    return { kind, value, shift: handle === 'w' || handle === 'n' ? (size[kind] - value) * factor : 0 }
  }
  const transform = (event: PointerEvent): InlineResize | undefined => {
    const initial = start.current!
    const { handle } = initial
    const x = event.clientX - initial.x, y = event.clientY - initial.y
    if (Math.hypot(x, y) < 3) return
    const origin = position(handle)
    if (handle === 'rotate') {
      const [a, b, c, d] = hit.inverse
      const angle = (u: number, v: number) => Math.atan2(b * u + d * v, a * u + c * v)
      const layer = event.currentTarget.parentElement!.getBoundingClientRect()
      const ax = initial.x - layer.left - pivot.x * scale, ay = initial.y - layer.top - pivot.y * scale
      const radians = angle(ax + x, ay + y) - angle(ax, ay)
      const degrees = Math.atan2(Math.sin(radians), Math.cos(radians)) * 180 / Math.PI
      return { kind: 'rotate', degrees: event.shiftKey ? Math.round(degrees / 15) * 15 : +degrees.toFixed(2) }
    }
    if (boxResize(handle)) return dimension(handle, (handle === 'w' ? -x : handle === 'n' ? -y : handle === 'e' ? x : y) / scale)
    // A side handle on an image should keep the opposite side fixed. A
    // corner on top of the author's CSS origin also needs a nonzero lever.
    const opposite = handle.length === 1 || Math.hypot(origin.x - pivot.x, origin.y - pivot.y) * scale < 4
    const anchor = opposite ? { x: 2 * rect.x + rect.width - origin.x, y: 2 * rect.y + rect.height - origin.y } : pivot
    const dx = (origin.x - anchor.x) * scale, dy = (origin.y - anchor.y) * scale
    return { kind: 'scale', ratio: Math.max(.01, 1 + (x * dx + y * dy) / (dx * dx + dy * dy)),
      ...(opposite && { anchor }) }
  }
  const finish = () => {
    if (start.current && frame) previewGlxGeometry(frame, hit)
    start.current = null
    setPreview(undefined)
  }
  const apply = (action: InlineResize) => {
    try {
      const next = resizeHit(source, tree, hit, action)
      if (next !== source) onCommit(next)
    } catch (error) { onError(error instanceof Error ? error.message : '无法调整所选对象。') }
  }
  const guide = { ...rect }
  if (preview?.kind === 'scale') {
    const anchor = preview.anchor ?? pivot
    guide.x = anchor.x + (rect.x - anchor.x) * preview.ratio
    guide.y = anchor.y + (rect.y - anchor.y) * preview.ratio
    guide.width *= preview.ratio; guide.height *= preview.ratio
  } else if (preview && 'shift' in preview) {
    const horizontal = preview.kind === 'width'
    guide[horizontal ? 'x' : 'y'] += preview.shift
    guide[preview.kind] += (preview.value - pivot.size![preview.kind]) * (horizontal ? pivot.size!.sx : pivot.size!.sy)
  }
  return <>
    {preview && <div className="glx-resize-guide" style={{
      left: guide.x * scale, top: guide.y * scale, width: guide.width * scale, height: guide.height * scale,
      transformOrigin: (pivot.x - rect.x) * scale + 'px ' + (pivot.y - rect.y) * scale + 'px',
      transform: preview.kind === 'rotate' ? 'rotate(' + preview.degrees + 'deg)' : undefined }}>
      <span>{preview.kind === 'scale' ? Math.round(preview.ratio * 100) + '%' : preview.kind === 'rotate'
        ? preview.degrees + '°' : Math.round(preview.value) + ' px'}</span>
    </div>}
    {handles.map(handle => {
      const rotate = handle === 'rotate', point = position(handle)
      if (rotate && hit.liveBox?.rotatable === false) return null
      // The second press of a double click on the first or last letter must
      // reach the same object even after its handles become visible.
      const gap = hit.inline ? 9 : 0
      const x = point.x * scale + (rotate ? 23 + gap : handle.includes('w') ? -gap : handle.includes('e') ? gap : 0)
      const y = point.y * scale + (handle.includes('n') ? -gap : handle.includes('s') ? gap : 0)
      const label = rotate ? '旋转所选元素' : handle === primary ? '等比缩放所选元素'
        : boxResize(handle) ? '调整' + side[handle] + '边界' : '从' + side[handle] + '侧等比缩放'
      return <button key={handle} type="button" className="glx-resize-handle" aria-label={label}
        data-turn={rotate || undefined} title={rotate ? '拖动旋转，按住 Shift 每次 15°' : label + '，方向键微调'}
        style={{ left: 'clamp(8px,' + x + 'px,100% - 8px)',
          top: 'clamp(8px,' + y + 'px,100% - 8px)',
          cursor: rotate ? 'grab' : handle + '-resize' }}
        onPointerDown={event => {
          event.stopPropagation()
          if (event.button !== 0 || !event.isPrimary || start.current) return
          event.currentTarget.setPointerCapture(event.pointerId)
          start.current = { id: event.pointerId, x: event.clientX, y: event.clientY, handle }
        }}
        onPointerMove={event => {
          if (start.current?.id !== event.pointerId) return
          const action = transform(event)
          setPreview(action)
          if (frame) previewGlxGeometry(frame, hit, action)
        }}
        onPointerCancel={finish} onLostPointerCapture={finish}
        onPointerUp={event => {
          event.stopPropagation()
          if (start.current?.id !== event.pointerId) return
          const action = transform(event)
          finish()
          if (action) apply(action)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') { finish(); return }
          if (!event.key.startsWith('Arrow')) return
          event.preventDefault(); event.stopPropagation()
          const step = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? 1 : -1
          apply(rotate ? { kind: 'rotate', degrees: step * (event.shiftKey ? 15 : 1) }
            : boxResize(handle) ? dimension(handle, step * (event.shiftKey ? 10 : 1))
            : { kind: 'scale', ratio: step > 0 ? 1.05 : 1 / 1.05 })
        }}
        onClick={event => {
          if (!event.detail) apply(rotate ? { kind: 'rotate', degrees: 15 }
            : boxResize(handle) ? dimension(handle, 1) : { kind: 'scale', ratio: 1.05 })
        }}>{rotate && <RotateCw size={13} />}</button>
    })}
  </>
}
