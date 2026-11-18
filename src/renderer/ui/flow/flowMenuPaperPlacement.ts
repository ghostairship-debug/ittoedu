import { MIN_NODE_SIZE } from '../../../shared/constants'
import type { LayerFrame } from '../../../shared/courseProjectTypes'
import { componentSurface } from '../../../shared/contracts/component-platform/project'
import type { CourseInsertionOptions } from '../../../core/course/courseElementInsertion'
import type { CapturedCourseTarget } from '../../documents/CourseV10DocumentBridge'
import { captureFlowMenuPage, type FlowMenuPageCapture } from '../../document/flowWorkspaceRegistry'

type CapturedPage = Extract<FlowMenuPageCapture, { ok: true }>

/** A new free object starts inside the visible paper, independently of reading selection. */
export function flowMenuPaperPlacement(capture: CapturedPage, preferred: { width: number; height: number }): LayerFrame {
  const visible = capture.paperViewport ?? { x: 0, y: 24, width: capture.paperWidth, height: preferred.height + 56 }
  const width = Math.min(preferred.width, Math.max(MIN_NODE_SIZE, visible.width - 72))
  return { mode: 'absolute', x: visible.x + Math.min(36, Math.max(0, visible.width - width)),
    y: visible.y + Math.min(28, Math.max(0, visible.height - preferred.height)), width, height: preferred.height }
}

export function flowCanvasInsertionPlacement(target: CapturedCourseTarget): CourseInsertionOptions {
  if (!target.surfaceId || componentSurface(target.project, target.surfaceId)?.kind !== 'flow') return {}
  const capture = captureFlowMenuPage()
  const visible = capture.ok && capture.documentId === target.documentId && capture.surfaceId === target.surfaceId
    && (!capture.epoch || capture.epoch === target.epoch) ? capture.paperViewport : null
  return { destination: 'paper', x: visible ? visible.x + Math.min(36, visible.width / 4) : 36,
    y: visible ? visible.y + Math.min(28, visible.height / 4) : 52 }
}
