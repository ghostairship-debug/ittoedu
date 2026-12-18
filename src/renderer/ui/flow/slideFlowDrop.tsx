import { invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix, type GeometryPoint } from '../../../core/components/geometry'
import { flowObjectCanWrap, prepareFlowObjectDrop, prepareFlowObjectFreeDrop, type FlowObjectDrop } from '../../../core/course/courseFlowObjectDrop'
import { componentDefinitionBuiltinKey, componentIsLocked, type ComponentFrame, type CourseProjectV10 } from '../../../shared/contracts/component-platform'
import { flowImageDropLayout, type FlowImageDrop } from '../../media/flowImageDrop'
import { inlineFlowRegion } from '../../documents/containerEditingContext'
import { flowContentClientMatrix } from './flowParagraphLayout'

export interface SlideFlowPress {
  sourceId: string
  bodyId: string
  frame: ComponentFrame
  grab: GeometryPoint
}
interface Insertion {
  kind: 'line'
  bodyId: string
  drop: FlowObjectDrop
  line: DOMRect
  active: boolean
  label: string
  preview: ComponentFrame
}
export type SlideFlowPreview = Insertion | { kind: 'free'; frame: ComponentFrame }

const inside = (rect: DOMRect, point: GeometryPoint) =>
  point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom

/** Use the visible allocation for the grip, retaining the original affine
 * frame when the user takes the same object back out of the reading order. */
export function slideFlowPress(project: CourseProjectV10, slideId: string, bodyId: string,
  host: HTMLElement | null, point: GeometryPoint): SlideFlowPress | undefined {
  const body = inlineFlowRegion(project, slideId, bodyId)
  if (!body?.frame || !host || !inside(host.getBoundingClientRect(), point)) return
  for (const node of host.querySelectorAll<HTMLElement>('[data-component-placement="flow"]')) {
    const sourceId = node.dataset.componentObject ?? node.dataset.flowBlockId
    if (!sourceId || !body.childIds?.includes(sourceId)) continue
    const source = project.instances[sourceId]
    if (!source?.frame || !flowObjectCanWrap(project, sourceId) || !inside(node.getBoundingClientRect(), point)) continue
    const matrix = flowContentClientMatrix(node)
    if (!matrix) continue
    const local = transformPoint(invertMatrix(matrix), point)
    const frame: ComponentFrame = { ...source.frame, transform: [...multiplyMatrices(body.frame.transform, source.frame.transform)] }
    return { sourceId, bodyId, frame, grab: {
      x: local.x * frame.width / node.offsetWidth, y: local.y * frame.height / node.offsetHeight,
    } }
  }
}

export function slideFlowFreeFrame(press: SlideFlowPress, pointer: GeometryPoint, mapping: AffineMatrix): ComponentFrame {
  const at = transformPoint(invertMatrix(mapping), pointer)
  const [a, b, c, d] = press.frame.transform
  return { ...press.frame, transform: [a, b, c, d, at.x - a * press.grab.x - c * press.grab.y, at.y - b * press.grab.x - d * press.grab.y] }
}

/** Both file and canvas drags use the actual painted paragraph lane.
 * Existing objects change ownership only on the explicit insertion line. */
export function pageFlowParagraph(project: CourseProjectV10, pageId: string, host: (id: string) => HTMLElement | null | undefined,
  point: GeometryPoint, fromFile: boolean, origin?: SlideFlowPress) {
  for (const bodyId of [...project.instances[pageId].childIds ?? []].reverse()) {
    const body = inlineFlowRegion(project, pageId, bodyId)
    if (!body?.frame || origin && origin.bodyId !== bodyId || componentIsLocked(project, bodyId)) continue
    const scroll = host(bodyId)?.querySelector<HTMLElement>('[data-flow-paper-scroll]')
    if (!scroll || !inside(scroll.getBoundingClientRect(), point)) continue
    let nearest: { drop: FlowImageDrop; node: HTMLElement; line: DOMRect; active: boolean } | undefined
    let distance = Infinity
    const view = scroll.getBoundingClientRect()
    for (const node of scroll.querySelectorAll<HTMLElement>('[data-component-object][data-component-placement="flow"], [data-flow-block-id]')) {
      const targetId = node.dataset.componentObject ?? node.dataset.flowBlockId
      if (!targetId || !body.childIds?.includes(targetId)) continue
      const target = project.instances[targetId]
      if (componentDefinitionBuiltinKey(project.definitions[target.definitionId]) !== 'guoling.text' || componentIsLocked(project, targetId)) continue
      const line = node.getBoundingClientRect()
      if (!line.width || line.top > view.bottom || point.x < line.left || point.x > line.right) continue
      const delta = Math.abs(line.top - point.y)
      if (fromFile ? !inside(line, point) && delta > 10 : line.top < view.top) continue
      if (delta >= distance) continue
      distance = delta
      const drop = { bodyId, targetId, xRatio: (point.x - line.left) / line.width, laneWidth: node.offsetWidth }
      nearest = { drop, node, line, active: fromFile || delta <= 10 }
    }
    return nearest && { ...nearest, scroll, frame: body.frame }
  }
}

function slideFlowInsertion(project: CourseProjectV10, slideId: string, host: (id: string) => HTMLElement | null,
  sourceId: string, point: GeometryPoint, origin?: SlideFlowPress): Insertion | undefined {
  const source = project.instances[sourceId]
  if (!source.frame) return
  const lane = pageFlowParagraph(project, slideId, host, point, false, origin)
  if (!lane) return
  const { drop, node, line, active, scroll, frame } = lane
  const { wrap, widthPercent } = flowImageDropLayout(drop, source.frame.width, source.flowLayout?.widthPercent)
  const label = wrap === 'none' ? '独占一行' : wrap === 'both' ? '双侧绕排' : wrap === 'left' ? '图在左侧' : '图在右侧'
  const paper = flowContentClientMatrix(node), viewport = flowContentClientMatrix(scroll)
  if (!paper || !viewport) return
  const width = node.offsetWidth * widthPercent / 100
  const left = wrap === 'left' ? 0 : wrap === 'right' ? node.offsetWidth - width : (node.offsetWidth - width) / 2
  const at = transformPoint(invertMatrix(viewport), transformPoint(paper, { x: left, y: wrap === 'none' ? 16 : 8 }))
  const scale = width / source.frame.width
  const preview: ComponentFrame = { ...source.frame, transform: [...multiplyMatrices(frame.transform, [scale, 0, 0, scale, at.x, at.y])] }
  return { kind: 'line', bodyId: drop.bodyId, line, label: (source.childIds?.length ? '整组 · ' : '') + label, active, preview,
    drop: { sourceId, targetId: drop.targetId, side: 'before', wrap, widthPercent, fromSlideId: slideId } }
}

/** Keep a free drag free until it reaches an insertion line. Once a wrapped
 * object is grabbed, never turn a missed line into a move of the whole body. */
export function pageFlowDrag(project: CourseProjectV10, pageId: string, id: string, host: (id: string) => HTMLElement | null,
  point: GeometryPoint, fromHandle: boolean) {
  const press = !fromHandle && project.instances[id].container?.kind === 'flow'
    ? slideFlowPress(project, pageId, id, host(id), point) : undefined
  const sourceId = press?.sourceId ?? id
  if (!press && (!project.instances[pageId]?.childIds?.includes(sourceId) || !flowObjectCanWrap(project, sourceId))) return
  return {
    press,
    move(pointer: GeometryPoint, mapping: AffineMatrix, alt?: boolean): SlideFlowPreview | undefined {
      if (press) {
        const rect = host(press.bodyId)?.getBoundingClientRect()
        if (rect && !inside(rect, pointer)) return { kind: 'free', frame: slideFlowFreeFrame(press, pointer, mapping) }
      }
      if (!alt) return slideFlowInsertion(project, pageId, host, sourceId, pointer, press)
    },
    drop(preview?: SlideFlowPreview) {
      if (preview?.kind === 'line' && preview.active)
        return { edits: prepareFlowObjectDrop(project, preview.bodyId, preview.drop), selectId: preview.bodyId }
      if (preview?.kind === 'free' && press)
        return { edits: prepareFlowObjectFreeDrop(project, sourceId, { kind: 'instance', instanceId: pageId }, preview.frame), selectId: sourceId }
    },
  }
}

export function SlideFlowDropGuide({ preview, mapping }: { preview: SlideFlowPreview | Pick<Insertion, 'kind' | 'active' | 'line' | 'label'>; mapping: AffineMatrix }) {
  const active = preview.kind === 'free' || preview.active
  const color = active ? '#087967' : '#335b92'
  return <div data-slide-flow-drop={preview.kind} data-active={active} style={{ position: 'fixed', pointerEvents: 'none', zIndex: 30,
    ...(preview.kind === 'free' ? { left: 0, top: 0, width: preview.frame.width, height: preview.frame.height, transformOrigin: '0 0',
      transform: 'matrix(' + multiplyMatrices(mapping, preview.frame.transform).join(',') + ')', border: (2 / mapping[0]) + 'px dashed ' + color, background: '#08796716' }
      : { left: preview.line.left, top: preview.line.top - 2, width: preview.line.width, borderTop: (active ? '4px solid ' : '2px dashed ') + color }) }}>
    <span style={{ position: 'absolute', left: '50%', bottom: '100%', transform: 'translateX(-50%)',
      background: color, color: 'white', borderRadius: 4, padding: '4px 10px', whiteSpace: 'nowrap', fontSize: 13 }}>
      {preview.kind === 'free' ? '移出正文 · 自由放置' : preview.active ? '松开随文放置 · ' + preview.label : '拖到虚线随文放置 · ' + preview.label}
    </span>
  </div>
}
