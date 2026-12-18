import { useLayoutEffect, useState, type DragEvent } from 'react'
import { flushSync } from 'react-dom'
import { IDENTITY_MATRIX, type GeometryPoint } from '../../../core/components/geometry'
import type { CourseProjectV10 } from '../../../shared/contracts/component-platform'
import { flushFlowWorkspace } from '../../document/flowWorkspaceRegistry'
import { directPageRegion, inlineFlowRegion } from '../../documents/containerEditingContext'
import { FlowWorkspace, type FlowWorkspaceProps } from '../FlowWorkspace'
import { WORKSPACE_IMAGE_DRAG_TYPE } from '../../lessonWorkspace/workspaceMediaDrag'
import { pageFlowParagraph, SlideFlowDropGuide } from './slideFlowDrop'

/** The preview has the rendered image heights. The editor may still be
 * mounting those images when it receives focus, so retain the painted caret. */
function paintedCaret(host: HTMLElement, point: GeometryPoint) {
  const plane = host.closest('.canvas-stage-stack')?.querySelector<HTMLElement>('[data-slide-authoring-hit-plane]')
  const events = plane?.style.pointerEvents
  if (plane) plane.style.pointerEvents = 'none'
  try {
    const doc = host.ownerDocument, caret = doc.caretPositionFromPoint?.(point.x, point.y)
    const block = caret?.offsetNode.parentElement?.closest<HTMLElement>('[data-component-object][data-component-placement="flow"]')
    if (!caret || caret.offsetNode.nodeType !== Node.TEXT_NODE || !block?.dataset.componentObject || !host.contains(block)) return
    const prefix = doc.createRange()
    prefix.selectNodeContents(block)
    prefix.setEnd(caret.offsetNode, caret.offset)
    return { blockId: block.dataset.componentObject, text: block.textContent ?? '', offset: prefix.toString().length }
  } finally {
    if (plane) plane.style.pointerEvents = events ?? ''
  }
}

/** Only replace the selected region's preview. The surrounding page retains
 * its own selection, coordinates, runtime and history throughout the edit. */
export function useInlineFlowEditor({ documentId, project, pageId, selectedIds, context, host, onSelectImageAsset, onStatus }: {
  documentId: string | null; project: CourseProjectV10 | null; pageId: string | null
  selectedIds: readonly string[]; context: string; host(id: string): HTMLElement | null | undefined
  onSelectImageAsset: FlowWorkspaceProps['onSelectImageAsset']; onStatus(message: string): void
}) {
  const [body, setBody] = useState<{ id: string; at: NonNullable<FlowWorkspaceProps['inline']> } | null>(null)
  const [imageLine, setImageLine] = useState<DOMRect>()
  const region = directPageRegion(project, pageId, selectedIds.length === 1 ? selectedIds[0] : null)
  const selectedBody = region?.container?.kind === 'flow' ? region : undefined
  const active = body && body.id === selectedBody?.id ? body : null
  useLayoutEffect(() => { setBody(null) }, [context])
  // Undo, file drops and layer selection can also transfer input ownership.
  useLayoutEffect(() => { if (body && !active) setBody(null) }, [body, active])

  const open = (id: string, client: GeometryPoint, select?: () => void) => {
    if (!inlineFlowRegion(project, pageId, id)) return false
    const scroll = host(id)?.querySelector<HTMLElement>('[data-flow-paper-scroll]')
    const at = { ...client, scrollTop: scroll?.scrollTop, scrollLeft: scroll?.scrollLeft,
      textHit: scroll ? paintedCaret(scroll, client) : undefined }
    // Complete the double-click's focus transfer before the next native key
    // event can reach the previous owner or move the selected frame.
    flushSync(() => { select?.(); setBody({ id, at }) })
    return true
  }
  const flush = (close = false) => {
    if (!active || !documentId) return true
    const result = flushFlowWorkspace(documentId)
    if (!result.ok) { onStatus(result.reason ?? '请先完成当前正文输入'); return false }
    if (close) setBody(null)
    return true
  }
  // The editor owns the caret and local handles. A wrapped graphic retains
  // the same drag as when it was displayed in the page preview.
  const isGraphic = (target: EventTarget | null) => {
    if (!active || !(target instanceof Element) || target.closest('button,[data-component-professional-editor]')) return false
    const id = target.closest<HTMLElement>('[data-inline-flow] [data-flow-block-id][data-component-placement="flow"]')?.dataset.flowBlockId
    return Boolean(id && project?.instances[id]?.frame)
  }
  const imageLane = (event: DragEvent) => {
    if (!project || !pageId || event.altKey || !event.dataTransfer.types.includes(WORKSPACE_IMAGE_DRAG_TYPE)) return
    return pageFlowParagraph(project, pageId, host, { x: event.clientX, y: event.clientY }, true)
  }
  const clearImage = () => setImageLine(undefined)
  const imageGuide = imageLine && <SlideFlowDropGuide mapping={IDENTITY_MATRIX}
    preview={{ kind: 'line', active: true, line: imageLine, label: '按段落宽度排图 · 按 Alt 自由放置' }} />
  const previewImage = (event: DragEvent) => setImageLine(imageLane(event)?.line)
  const editor = active && documentId && project && <FlowWorkspace key={active.id} documentId={documentId}
    project={project} surfaceId={active.id} inline={active.at} onSelectImageAsset={onSelectImageAsset} onStatus={onStatus} />
  return { region, selectedBody, active, open, flush, isGraphic, editor, imageGuide, imageLane, previewImage, clearImage }
}
