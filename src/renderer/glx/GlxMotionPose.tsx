import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { localTranslationCss } from '../../shared/html/v2/dragHitSync'
import type { ProjectMotionTrack as Track } from '../../shared/html/v2/glxMotionTypes'
import { canWriteFrame, requestInlineHit } from './glxInlineTarget'
import type { EditorHit } from './glxSourceEditing'
import type { TimelineStill } from './glxTimelinePreview'

function owns(track: Track, path: EditorHit['path']) {
  return track.path.every((step, i) => path[i]?.index === step.index && path[i].id === step.id &&
    path[i].name === step.name && !path[i].copy)
}

type Press = {
  id: number; start: DOMPoint; inverse: DOMMatrix; x: number; y: number; ended?: boolean
  task: AbortController; preview?: string; target?: { track: Track; hit: EditorHit; percent: number }
}

/** Keep the timeline's own sampled object active during the drag. Reuse the
 * normal foreground hit and parent axes, never a keyframe's old screen box. */
export function GlxMotionPose({ still, tracks, selected, disabled, pick, report }: {
  still: TimelineStill; tracks: Track[]; selected: Track; disabled: boolean
  pick(track: Track, percent: number, translate?: string): void
  report(message: string): void
}) {
  const { frame, poses } = still
  const active = useRef<Press | undefined>(undefined)
  const [outline, show] = useState<EditorHit['rect']>()
  function cancel() {
    const press = active.current
    press?.task.abort()
    if (press?.preview) frame.contentWindow?.postMessage({ type: 'glx.edit.geometry', selector: press.preview }, '*')
    active.current = undefined
    show(undefined)
  }
  useLayoutEffect(() => cancel, [still, selected, disabled])
  function update(press: Press) {
    if (!press.target || active.current !== press) return
    const { hit, track, percent } = press.target
    const { x, y } = press
    if (!canWriteFrame(frame)) return cancel()
    const [a, b, c, d] = hit.inverse
    const moved = Math.hypot(x, y) >= 2
    const translate = moved ? localTranslationCss(hit.translate, +(x * a + y * c).toFixed(2), +(x * b + y * d).toFixed(2)) : undefined
    if (press.ended) {
      cancel()
      pick(track, percent, translate)
      return
    }
    show({ ...hit.rect, x: hit.rect.x + x, y: hit.rect.y + y })
    press.preview = track.path.map(step => ':nth-child(' + (step.index + 1) + ')').join(' > ')
    frame.contentWindow?.postMessage({ type: 'glx.edit.geometry', selector: press.preview,
      style: translate && { translate } }, '*')
  }
  async function begin(event: PointerEvent<SVGSVGElement>) {
    if (disabled || event.button !== 0 || !event.isPrimary || !canWriteFrame(frame)) return
    event.preventDefault()
    event.stopPropagation()
    cancel()
    report('')
    const svg = event.currentTarget
    svg.setPointerCapture(event.pointerId)
    const inverse = svg.getScreenCTM()!.inverse()
    const start = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse)
    const press: Press = { id: event.pointerId, task: new AbortController(), start, inverse, x: 0, y: 0 }
    active.current = press
    const point = { frame, x: start.x / frame.clientWidth, y: start.y / frame.clientHeight }
    try {
      // A hover-style query does not dismiss the paused timeline sample.
      const front = await requestInlineHit(point, press.task.signal, undefined, true)
      const candidates = tracks.filter((track, i) => poses[i] && front && owns(track, front.path))
      const track = candidates.sort((a, b) => b.path.length - a.path.length || Number(b === selected) - Number(a === selected))[0]
      if (!front || !track) throw new Error('请点选当前预演组中正在显示的动画对象。')
      const hit = owns(track, front.box) && track.path.length === front.box.length ? front
        : await requestInlineHit(point, press.task.signal, undefined, true, track.path)
      if (!hit || !owns(track, hit.box) || hit.box.length !== track.path.length)
        throw new Error('该对象与外层控件共用选框，请在时间轴中修改。')
      const percent = poses[tracks.indexOf(track)]!.percent
      press.target = { hit, track, percent }
      update(press)
    } catch (e) {
      if (active.current === press) { cancel(); report((e as Error).message) }
    }
  }
  function move(event: PointerEvent<SVGSVGElement>, ended = false) {
    const press = active.current
    if (!press || press.id !== event.pointerId || press.ended) return
    const next = new DOMPoint(event.clientX, event.clientY).matrixTransform(press.inverse)
    press.x = next.x - press.start.x
    press.y = next.y - press.start.y
    press.ended = ended
    update(press)
  }
  const box = outline ?? poses[tracks.indexOf(selected)]
  if (!frame.parentElement) return null
  return createPortal(<svg className="glx-time-path glx-time-pose" aria-label="拖动预演对象调整当前帧"
    onPointerDown={begin} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
    onPointerCancel={cancel} onLostPointerCapture={() => { if (!active.current?.ended) cancel() }}>
    {box && <rect x={box.x} y={box.y} width={box.width} height={box.height} />}
  </svg>, frame.parentElement)
}
