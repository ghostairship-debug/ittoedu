import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type RefObject } from 'react'
import { invertMatrix, transformPoint, type AffineMatrix } from '../../../shared/affineGeometry'
import { placeHtmlImage, type HtmlImagePlacement } from '../../../shared/html/htmlImagePlacement'
import type { HtmlSourceNode } from '../../../shared/html/htmlSourceStructure'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlElementProbe, PlacedImagePatch } from '../../../shared/workbench/htmlPreview'
import { WORKSPACE_IMAGE_DRAG_TYPE } from '../../lessonWorkspace/workspaceMediaDrag'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { flowImageDropLayout } from '../../../shared/html/paragraphImageLayout'
import { commitHtmlSource } from './commitHtmlSource'
import { readDroppedImage } from './htmlDroppedImage'
import { htmlNodePath } from './htmlEditingTarget'
import type { HtmlPreviewController, HtmlImageDragOrigin, HtmlPreviewGesture, HtmlSelectedTarget, HtmlTargetReport } from './htmlPreviewController'
import { resolveHtmlProbe } from './htmlRegionTargets'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'

type Point = { x: number; y: number }
type Move = { rect: HtmlElementProbe['rect']; grab: Point; start: Point }
  & ({ node: HtmlSourceNode; inlineKey?: undefined } | { node?: undefined; inlineKey: string
    anchor?: { target: HtmlTargetReport; parentToViewport: AffineMatrix; scroll: number } })
type ParagraphDrop = { rect: HtmlElementProbe['rect']; side: 'left' | 'right' | 'both' }
  & ({ paragraph: HtmlSourceNode } | { target: HtmlTargetReport })
type Guide = { point: Point; move?: Move; pending?: boolean; blocked?: boolean; paragraph?: ParagraphDrop }
export type ImageChange = { beforeSource: string; afterSource: string; image: { forward: PlacedImagePatch; reverse: PlacedImagePatch } }

function movingImage(node: HtmlSourceNode | undefined, rect: Move['rect'], start: Point, paragraphFloat?: boolean): Move | undefined {
  if (!node?.address || node.name !== 'img' || !node.attributes.src?.startsWith('data:image/')
    || node.attributes['data-cw-author-key'] || node.attributes.srcset) return
  const style = document.createElement('span').style
  style.cssText = node.attributes.style ?? ''
  if (!paragraphFloat && style.position !== 'absolute' && !['left', 'right'].includes(style.cssFloat) && !style.getPropertyValue('--flow-bilateral')) return
  return { node, rect, start, grab: { x: start.x - rect.x, y: start.y - rect.y } }
}

function imageChange(analysis: HtmlSourceAnalysis, move: Move | undefined, placement: HtmlImagePlacement,
  result: ReturnType<typeof placeHtmlImage>): ImageChange {
  const next = new HtmlSourceAnalysis(result.source)
  const node = next.nodes.find(n => n.name === 'img' && n.address?.from === result.from)
  if (!node) throw new Error('无法将图片放在此处，请换一个落点。')
  const state = (source: HtmlSourceAnalysis, n: HtmlSourceNode) => ({
    attributes: n.attributes, path: htmlNodePath(source.structure.roots, n.key)!,
  })
  const before = move?.node && state(analysis, move.node), after = state(next, node)
  const forward: PlacedImagePatch = { before, after }, reverse: PlacedImagePatch = { before: after, after: before }
  if ('paragraph' in placement) {
    const p = placement.paragraph, updated = next.nodes.find(n => n.children.includes(node))
    if (updated?.name !== 'p') throw new Error('无法在这段文字旁排版，请换一个落点。')
    forward.paragraph = { path: after.path.slice(0, -1), style: updated.attributes.style ?? null }
    reverse.paragraph = { path: forward.paragraph.path, style: p.attributes.style ?? null }
  }
  return { beforeSource: analysis.source, afterSource: result.source, image: { forward, reverse } }
}

/** All image sources use the same viewport hit,
 * displayed guide and document transaction. Never accept markup from a frame. */
export function useHtmlImageDrop({ enabled, frame, broker, analysis, committed, view, scroll, focus, record, issue }: {
  enabled: boolean; frame: RefObject<HTMLIFrameElement | null>; broker: RefObject<HtmlPreviewController | null>
  analysis: HtmlSourceAnalysis; committed: DocumentSnapshot
  view: { left: number; top: number; width: number; height: number; scale: number }
  scroll: { current: { scroll: number } }
  focus(): void
  record(change: ImageChange): () => void
  issue(message: string | null): void
}) {
  const media = useWorkspaceMediaSource()
  const [drag, setDrag] = useState<'tree' | (Move & { pointerId: number })>()
  const hostPoint = useRef<Point | undefined>(undefined)
  const pointer = useRef<Move | undefined>(undefined)
  const serial = useRef(0)
  const [guide, setGuide] = useState<Guide>()
  const reset = () => {
    serial.current++; setDrag(undefined); setGuide(undefined)
    pointer.current = undefined; hostPoint.current = undefined
  }
  useEffect(() => {
    reset()
    if (!enabled) return
    const start = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) setDrag('tree')
    }
    document.addEventListener('dragstart', start)
    document.addEventListener('dragend', reset, true)
    return () => {
      document.removeEventListener('dragstart', start)
      document.removeEventListener('dragend', reset, true)
    }
  }, [enabled, analysis])

  useEffect(() => {
    if (!drag || drag === 'tree') return
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') reset() }
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('blur', reset)
    return () => { window.removeEventListener('keydown', cancel, true); window.removeEventListener('blur', reset) }
  }, [drag])
  const locate = async (point: Point, move?: Move): Promise<ParagraphDrop | undefined> => {
    const hits = await broker.current?.inspect([point], true)
    // A free illustration still has its paragraph as a DOM ancestor. A
    // short move over the original image need not be over its text lane.
    const probe = hits?.find(({ path, rect }) => path.at(-1)?.name === 'p' && (!move?.inlineKey ||
      point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height))
    if (!probe) {
      if (move?.inlineKey && !move.anchor) throw new Error('未能定位原段落，请重新拖入图片。')
      return
    }
    // Use the same reading lanes for source paragraphs and redrawable ones.
    // The actual image is measured again when loaded or resized.
    const laneWidth = probe.rect.width, xRatio = (point.x - probe.rect.x) / laneWidth
    const { wrap } = flowImageDropLayout({ laneWidth, xRatio }, move?.rect.width ?? 0)
    const side = wrap === 'both' ? 'both' : xRatio < .5 ? 'left' : 'right'
    if (move?.inlineKey) {
      // A projected image is owned by its paragraph. Changing sides must
      // neither create a static copy nor overwrite another paragraph's image.
      const target = probe.textTarget
      const owner = target?.geometry?.textBlock?.authorKey ?? target?.authoring?.authorKey
      if (!target || target.bindingStatus !== 'bound' || owner !== move.inlineKey)
        throw new Error('请拖到原段落内。')
      return { target, rect: probe.rect, side }
    }
    const paragraph = resolveHtmlProbe(analysis, probe)
    if (paragraph) return { paragraph, rect: probe.rect, side }
    // A generated paragraph can be recreated on each step. Bind a new image
    // to the text under the drop, never to the current position of that step.
    const target = probe.textTarget
    if (!move && target?.kind === 'text' && target.bindingStatus === 'bound' && target.authoring?.record.kind === 'text')
      return { target, rect: probe.rect, side }
    throw new Error('无法在此段随文插图。请拖到其他段落或空白位置。')
  }
  const preview = (point: Point, move?: Move) => {
    const id = ++serial.current
    setGuide(last => last?.point.x === point.x && last.point.y === point.y && last.move === move
      ? last : { point, move, pending: true })
    void locate(point, move).then(paragraph => {
      if (serial.current === id) setGuide({ point, move, paragraph })
    }).catch(() => { if (serial.current === id) setGuide({ point, move, blocked: true }) })
  }
  const apply = async (point: Point, move?: Move, transfer?: DataTransfer | File) => {
    const current = broker.current
    reset()
    if (!current || point.x < 0 || point.y < 0 || point.x >= view.width || point.y >= view.height) return
    try {
      const y = point.y + scroll.current.scroll
      const [wrap, file] = await Promise.all([locate(point, move), transfer && !move ? readDroppedImage(transfer, media) : undefined])
      if (broker.current !== current) return
      focus()
      const anchor = !wrap && move?.inlineKey ? move.anchor : undefined
      const target = wrap && 'target' in wrap ? wrap.target : anchor?.target
      if (target) {
        const inline = move?.inlineKey ? analysis.authoring.authoringRecords[move.inlineKey]?.overrides.inlineImage : file
        if (!inline || wrap && 'side' in inline && !inline.free && inline.side === wrap.side) return
        const side = wrap?.side ?? ('side' in inline ? inline.side : undefined)
        if (!side) return
        const free = anchor && move ? transformPoint(invertMatrix(anchor.parentToViewport),
          { x: point.x - move.grab.x, y: y - anchor.scroll - move.grab.y }) : undefined
        const { src, alt, width } = inline
        const result = await current.insertInlineImage(target, committed.revision, { src, alt, width, side, ...(free && { free }) })
        if (result.status === 'rejected') throw new Error('未能定位原段落，请重新拖入图片。')
        issue(null)
        return
      }
      const image = move?.node ?? file
      if (!image) return
      const scale = file ? Math.min(1, view.width / file.width) : 1
      const placement = wrap && 'paragraph' in wrap ? wrap : {
        x: Math.max(0, Math.round(point.x - (move?.grab.x ?? file!.width * scale / 2))),
        y: Math.max(0, Math.round(y - (move?.grab.y ?? file!.height * scale / 2))),
        width: move?.rect.width,
      }
      const result = placeHtmlImage(analysis, image, placement)
      if (result.source === analysis.source) return
      const forget = record(imageChange(analysis, move, placement, result))
      try { await commitHtmlSource(committed, result.source) } catch (error) { forget(); throw error }
      issue(null)
    } catch (error) { issue(error instanceof Error ? error.message : String(error)) }
  }
  const gesture = (event: HtmlPreviewGesture, target: HtmlSelectedTarget) => {
    if (!enabled || target.report.kind !== 'image') return false
    if (event.phase === 'start' && target.resolved.status === 'editable') {
      const span = target.resolved.locator.elementSpan
      const node = span && analysis.nodes.find(n => n.name === 'img' && n.address?.from === span.start)
      pointer.current = movingImage(node, target.report.rect, event, target.report.paragraphFloat)
    }
    const move = pointer.current
    if (!move) return false
    if (event.phase === 'cancel') reset()
    else if (Math.hypot(event.x - move.start.x, event.y - move.start.y) >= 3) {
      if (event.phase === 'end') void apply(event, move)
      else preview(event, move)
    } else if (event.phase === 'end') reset()
    return true
  }
  const finish = (point?: Point) => {
    if (!drag || drag === 'tree') return
    if (!point || Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 3) reset()
    else void apply(point, drag)
  }
  const fromPreview = useRef<(origin: HtmlImageDragOrigin, cancelled?: boolean) => void>(() => {})
  fromPreview.current = (origin, cancelled) => {
    if (!enabled) return
    // Chromium can send the final release back to the pressed frame. In
    // that case only use the actual drag position seen by the host overlay.
    if (!origin) { finish(cancelled ? undefined : hostPoint.current); return }
    const { image: { rect, drag, textTarget }, inlineKey, x, y } = origin
    const owner = textTarget?.geometry?.textBlock?.authorKey ?? textTarget?.authoring?.authorKey
    const anchor = inlineKey && drag?.authorKey === inlineKey && owner === inlineKey && textTarget?.bindingStatus === 'bound'
      ? { target: textTarget, parentToViewport: drag.parentToViewport, scroll: scroll.current.scroll } : undefined
    const move = inlineKey && analysis.authoring.authoringRecords[inlineKey]?.overrides.inlineImage
      ? { inlineKey, start: origin, rect, anchor, grab: { x: x - rect.x, y: y - rect.y } }
      : movingImage(resolveHtmlProbe(analysis, origin.image), rect, origin, origin.paragraphFloat)
    hostPoint.current = undefined
    if (move) setDrag({ ...move, pointerId: origin.pointerId })
  }
  const fileDrag = useRef<(point: Point | null, file?: File | null) => void>(() => {})
  fileDrag.current = (point, file) => {
    if (!enabled || drag) return
    if (!point) { reset(); return }
    if (file === undefined) preview(point)
    else if (file === null) { reset(); issue('请一次拖入一张图片。') }
    else void apply(point, undefined, file)
  }
  const local = (event: { currentTarget: Element; clientX: number; clientY: number }) => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - box.left) / view.scale, y: (event.clientY - box.top) / view.scale }
  }
  const receive = (event: ReactDragEvent) => {
    const iframe = frame.current
    if (drag !== 'tree' || !iframe || !event.dataTransfer.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) return
    event.preventDefault()
    event.stopPropagation()
    const point = local(event)
    if (event.type === 'drop') void apply(point, undefined, event.dataTransfer)
    else {
      event.dataTransfer.dropEffect = 'copy'
      preview(point)
    }
  }
  const p = guide?.paragraph, move = guide?.move
  const x = p ? p.rect.x + (p.side === 'right' ? p.rect.width : p.side === 'both' ? p.rect.width / 2 : 0) : (guide?.point.x ?? 0) - (move?.grab.x ?? 0)
  const y = p ? p.rect.y : (guide?.point.y ?? 0) - (move?.grab.y ?? 0)
  return { gesture, fromPreview, fileDrag, overlay: enabled && <>
    {drag && <div className="html-image-drop" style={{ left: view.left, top: view.top, width: view.width * view.scale, height: view.height * view.scale }}
      onPointerMove={event => {
        if (drag === 'tree' || drag.pointerId !== event.pointerId || !event.isTrusted) return
        // The compositor can replay an idle mouse position when capture
        // changes frames. Keep the last pressed point until up or cancel.
        if (!(event.buttons & 1)) return
        event.currentTarget.setPointerCapture(event.pointerId)
        hostPoint.current = local(event)
        preview(hostPoint.current, drag)
      }}
      onPointerUp={event => {
        if (drag !== 'tree' && drag.pointerId === event.pointerId && event.isTrusted) finish(local(event))
      }}
      onPointerCancel={reset}
      onDragOver={receive} onDrop={receive} onDragLeave={() => { serial.current++; setGuide(undefined) }} />}
    {guide && <div className="html-image-drop-guide" style={{ left: view.left + x * view.scale, top: view.top + y * view.scale,
      width: p ? 3 : move ? move.rect.width * view.scale : 10, height: p ? p.rect.height * view.scale : move ? move.rect.height * view.scale : 10 }}>
      {!guide.pending && <span>{guide.blocked ? '此处无法随文插入' : p ? p.side === 'both' ? '双侧绕排' : p.side === 'left' ? '随文靠左' : '随文靠右' : '自由放置'}</span>}
    </div>}
  </> }
}
