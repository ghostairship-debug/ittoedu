import { invertMatrix, multiplyMatrices, transformPoint, type AffineMatrix, type GeometryPoint } from '../../../core/components/geometry'
import { flowObjectCanWrap, type FlowObjectDrop } from '../../../core/course/courseFlowObjectDrop'
import { componentDefinitionBuiltinKey, componentIsLocked, type ComponentFrame, type CourseProjectV10 } from '../../../shared/contracts/component-platform'
import { resolveFlowObjectWidth } from '../../../shared/flowMediaLayout'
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

/** A pointer over prose is still a free drag. Only the marked paragraph
 * boundary changes the owner. Read current DOM boxes, including scroll. */
export function slideFlowInsertion(project: CourseProjectV10, slideId: string, host: (id: string) => HTMLElement | null,
  sourceId: string, point: GeometryPoint, origin?: SlideFlowPress): Insertion | undefined {
  if (!flowObjectCanWrap(project, sourceId)) return
  const source = project.instances[sourceId]
  if (!source.frame || !origin && !project.instances[slideId].childIds?.includes(sourceId)) return
  for (const bodyId of [...project.instances[slideId].childIds ?? []].reverse()) {
    const body = inlineFlowRegion(project, slideId, bodyId)
    if (!body || origin && origin.bodyId !== bodyId || componentIsLocked(project, bodyId)) continue
    const scroll = host(bodyId)?.querySelector<HTMLElement>('[data-flow-paper-scroll]')
    if (!scroll || !inside(scroll.getBoundingClientRect(), point)) continue
    let nearest: Insertion | undefined, distance = Infinity
    const view = scroll.getBoundingClientRect()
    for (const node of scroll.querySelectorAll<HTMLElement>('[data-component-object][data-component-placement="flow"], [data-flow-block-id]')) {
      const targetId = node.dataset.componentObject ?? node.dataset.flowBlockId
      if (!targetId || !body.childIds?.includes(targetId)) continue
      const target = project.instances[targetId]
      if (componentDefinitionBuiltinKey(project.definitions[target.definitionId]) !== 'guoling.text' || componentIsLocked(project, targetId)) continue
      const line = node.getBoundingClientRect()
      if (!line.width || line.top < view.top || line.top > view.bottom || point.x < line.left || point.x > line.right) continue
      const delta = Math.abs(line.top - point.y)
      if (delta >= distance) continue
      distance = delta
      const x = (point.x - line.left) / line.width
      const wrap = x < .3 ? 'left' : x > .7 ? 'right' : 'both'
      const widthPercent = source.flowLayout?.widthPercent ?? Math.min(48, source.frame.width * 100 / node.offsetWidth)
      const mode = resolveFlowObjectWidth({ wrap, widthPercent }, node.offsetWidth).wrap
      const label = mode === 'none' ? '独占一行' : mode === 'both' ? '双侧绕排' : mode === 'left' ? '图在左侧' : '图在右侧'
      const paper = flowContentClientMatrix(node), viewport = flowContentClientMatrix(scroll)
      if (!paper || !viewport || !body.frame) continue
      const width = node.offsetWidth * widthPercent / 100
      const left = mode === 'left' ? 0 : mode === 'right' ? node.offsetWidth - width : (node.offsetWidth - width) / 2
      const at = transformPoint(invertMatrix(viewport), transformPoint(paper, { x: left, y: mode === 'none' ? 16 : 8 }))
      const scale = width / source.frame.width
      const preview: ComponentFrame = { ...source.frame, transform: [...multiplyMatrices(body.frame.transform, [scale, 0, 0, scale, at.x, at.y])] }
      nearest = { kind: 'line', bodyId, line, label: (source.childIds?.length ? '整组 · ' : '') + label, active: delta <= 10, preview,
        drop: { sourceId, targetId, side: 'before', wrap, widthPercent, fromSlideId: slideId } }
    }
    return nearest
  }
}

export function SlideFlowDropGuide({ preview, mapping }: { preview: SlideFlowPreview; mapping: AffineMatrix }) {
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
